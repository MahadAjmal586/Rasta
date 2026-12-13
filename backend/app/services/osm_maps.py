"""Keyless OpenStreetMap maps backend: OSRM (routing), Photon (search as you type) and Nominatim (geocoding).

Place results are dicts with displayName / location / formattedAddress / rating keys, consumed by the
trip planner, geocoder and agent tools.

OSRM routes use typical (free-flow) road speeds: there is no live-traffic signal. Blockage-aware rerouting
still works (it is computed from reported incidents, not from traffic). OSM places carry no ratings or
review counts, so rating-based filters treat them as unrated.
"""

from __future__ import annotations

import logging
import math
import re
import time
from functools import lru_cache
from typing import Any

import httpx
import polyline as polyline_codec
from pydantic import BaseModel

from app.core.config import get_settings
from app.core.errors import UpstreamError
from app.core.geo import TWIN_CITIES_BBOX, LatLng, in_service_area
from app.core.http import async_client

log = logging.getLogger(__name__)

CACHE_TTL_S = 60
_M_PER_DEG_LAT = 111_320.0
CITY_CENTRE = LatLng(lat=33.66, lng=73.05)  # between Islamabad and Rawalpindi: the default search bias

# Islamabad sectors are typed every way: "f8", "F 8", "g11/2". OSM spells them "F-8", "G-11/2".
_SECTOR = re.compile(r"\b([a-iA-I])\s*-?\s*(\d{1,2})(?:\s*/\s*(\d))?\b")
# What people call places versus what OSM calls them.
_ALIASES = {
    "pc hotel": "Pearl Continental",
    "pc rawalpindi": "Pearl Continental",
    "pindi stadium": "Rawalpindi Cricket Stadium",
    "pindi cricket stadium": "Rawalpindi Cricket Stadium",
    "katchery": "Kachehri",
    "kutchery": "Kachehri",
    "kachery": "Kachehri",
    "airport": "Islamabad International Airport",
    "new airport": "Islamabad International Airport",
    "isb airport": "Islamabad International Airport",
    "secretariat": "Pak Secretariat",
    "jinnah super": "Jinnah Super Market",
    "super market": "Super Market",
    "pims hospital": "Pakistan Institute of Medical Sciences",
    "daewoo": "Daewoo Express Terminal",
}
# Photon types that are never what someone searching for a destination means.
_SKIP_TYPES = {"construction", "proposed", "disused", "abandoned"}


def normalize_query(q: str) -> str:
    """Tidy a typed query: sector names in OSM's spelling, common nicknames replaced."""
    q = " ".join(q.split())
    for nick, real in _ALIASES.items():
        q = re.sub(rf"\b{re.escape(nick)}\b", real, q, flags=re.IGNORECASE)

    def sector(m: re.Match) -> str:
        sub = f"/{m.group(3)}" if m.group(3) else ""
        return f"{m.group(1).upper()}-{m.group(2)}{sub}"

    return _SECTOR.sub(sector, q)


class RouteOption(BaseModel):
    index: int
    description: str = ""
    duration_s: int
    static_duration_s: int | None = None
    distance_m: int
    encoded_polyline: str
    path: list[tuple[float, float]]
    via_detour: bool = False


def _secs(v: float | int | None) -> int | None:
    return int(round(v)) if v is not None else None


class OsmMaps:
    """OpenStreetMap-backed maps client. No API key required."""

    def __init__(self, client: httpx.AsyncClient | None = None):
        s = get_settings()
        self.osrm_url = s.osrm_url.rstrip("/")
        self.nominatim_url = s.nominatim_url.rstrip("/")
        self.photon_url = s.photon_url.rstrip("/")
        self.client = client or async_client(timeout=12, headers={"User-Agent": s.maps_user_agent})
        self._cache: dict[str, tuple[float, Any]] = {}

    async def _get(self, service: str, url: str, params: dict) -> Any:
        key = url + repr(sorted(params.items()))
        hit = self._cache.get(key)
        if hit and time.monotonic() - hit[0] < CACHE_TTL_S:
            return hit[1]
        try:
            resp = await self.client.get(url, params=params)
        except httpx.HTTPError as exc:
            raise UpstreamError(service, str(exc)) from exc
        if resp.status_code != 200:
            raise UpstreamError(service, f"HTTP {resp.status_code}: {resp.text[:200]}")
        data = resp.json()
        self._cache[key] = (time.monotonic(), data)
        return data

    # ---- Routing (OSRM) ----------------------------------------------------
    async def compute_routes(
        self,
        origin: LatLng,
        destination: LatLng,
        *,
        alternatives: bool = True,
        via: list[LatLng] | None = None,
    ) -> list[RouteOption]:
        pts = [origin, *(via or []), destination]
        coords = ";".join(f"{p.lng},{p.lat}" for p in pts)
        url = f"{self.osrm_url}/route/v1/driving/{coords}"
        params = {
            "overview": "full",
            "geometries": "polyline",  # precision 5, matches polyline_codec default
            # OSRM only returns alternatives for simple origin->destination requests
            "alternatives": "true" if (alternatives and not via) else "false",
            "steps": "false",
        }
        data = await self._get("osrm_routes", url, params)
        if data.get("code") != "Ok":
            return []
        out: list[RouteOption] = []
        for i, r in enumerate(data.get("routes", [])):
            enc = r.get("geometry", "")
            summaries = [leg.get("summary", "") for leg in r.get("legs", []) if leg.get("summary")]
            dur = _secs(r.get("duration")) or 0
            out.append(
                RouteOption(
                    index=i,
                    description=" / ".join(summaries),
                    duration_s=dur,
                    static_duration_s=dur,  # no live traffic: free-flow == static
                    distance_m=int(round(r.get("distance", 0))),
                    encoded_polyline=enc,
                    path=polyline_codec.decode(enc) if enc else [],
                    via_detour=bool(via),
                )
            )
        return out

    # ---- Geocoding / place search (Nominatim) ------------------------------
    def _viewbox(self, bias: LatLng | None, radius_m: float) -> tuple[str, str]:
        if bias:
            dlat = radius_m / _M_PER_DEG_LAT
            dlng = radius_m / (_M_PER_DEG_LAT * max(0.1, abs(math.cos(math.radians(bias.lat)))))
            w, e = bias.lng - dlng, bias.lng + dlng
            s, n = bias.lat - dlat, bias.lat + dlat
        else:
            s, w, n, e = TWIN_CITIES_BBOX
        # Nominatim viewbox order: left(lon),top(lat),right(lon),bottom(lat)
        return f"{w},{n},{e},{s}", "1"

    @staticmethod
    def _as_place(r: dict) -> dict | None:
        try:
            lat, lng = float(r["lat"]), float(r["lon"])
        except (KeyError, ValueError, TypeError):
            return None
        if not in_service_area(lat, lng):
            return None
        name = r.get("name") or (r.get("display_name", "").split(",")[0])
        return {
            "id": f"osm:{r.get('osm_type', 'n')}:{r.get('osm_id', f'{lat:.5f},{lng:.5f}')}",
            "displayName": {"text": name or "Unnamed"},
            "location": {"latitude": lat, "longitude": lng},
            "rating": None,
            "userRatingCount": None,
            "priceLevel": None,
            "formattedAddress": r.get("display_name", name),
            "types": [r["type"]] if r.get("type") else [],
        }

    async def _search(self, query: str, viewbox: str, bounded: str, limit: int) -> list[dict]:
        data = await self._get(
            "osm_places",
            f"{self.nominatim_url}/search",
            {
                "q": query,
                "format": "jsonv2",
                "limit": str(max(1, min(limit, 40))),
                "countrycodes": "pk",
                "viewbox": viewbox,
                "bounded": bounded,
                "addressdetails": "0",
                # English names where OSM has them (falls back to the local Urdu name otherwise)
                "accept-language": "en",
            },
        )
        rows = data if isinstance(data, list) else []
        return [p for r in rows if (p := self._as_place(r))]

    async def text_search(
        self,
        query: str,
        *,
        bias: LatLng | None = None,
        radius_m: float = 3000,
        min_rating: float | None = None,  # unused: OSM has no ratings (kept for interface parity)
        max_results: int = 20,
    ) -> list[dict]:
        viewbox, bounded = self._viewbox(bias, radius_m)
        return await self._search(query, viewbox, bounded, max_results)

    async def _photon(self, query: str, bias: LatLng | None, limit: int) -> list[dict]:
        """Photon search inside the twin cities, nearest-first around the user (or the city centre)."""
        s, w, n, e = TWIN_CITIES_BBOX
        at = bias or CITY_CENTRE
        data = await self._get(
            "osm_places",
            f"{self.photon_url}/api/",
            {
                "q": query,
                "limit": str(limit),
                "lat": f"{at.lat:.5f}",
                "lon": f"{at.lng:.5f}",
                "bbox": f"{w},{s},{e},{n}",
                "lang": "en",
            },
        )
        out: list[dict] = []
        for f in (data or {}).get("features", []):
            props = f.get("properties") or {}
            try:
                lng, lat = f["geometry"]["coordinates"][:2]
            except (KeyError, TypeError, ValueError):
                continue
            name = props.get("name")
            if not name or not in_service_area(lat, lng) or props.get("osm_value") in _SKIP_TYPES:
                continue
            # A short address people recognise: street, sector/area, city. Not the whole admin chain.
            where = [props.get(k) for k in ("street", "district", "locality", "city")]
            ctx = []
            for part in where:
                if part and part != name and part not in ctx:
                    ctx.append(part)
            out.append({"name": name, "lat": lat, "lng": lng, "context": ", ".join(ctx[:3])})
        return out

    async def autocomplete(self, text: str, bias: LatLng | None = None) -> list[dict]:
        """Places as the user types. Photon handles partial words and typos; Nominatim covers when it's down."""
        from app.services.place_index import get_place_index  # local import: the index loads data files

        index = get_place_index()
        query = normalize_query(text)
        local = index.search(text) or index.search(query)
        strong = [
            {"name": p.name, "lat": p.lat, "lng": p.lng, "context": p.detail} for p, sc in local if sc >= 0.97
        ]
        weak = [
            {"name": p.name, "lat": p.lat, "lng": p.lng, "context": p.detail} for p, sc in local if sc < 0.97
        ]

        rows: list[dict] = []
        try:
            rows = await self._photon(query, bias, 10)
        except UpstreamError as exc:
            log.warning("photon failed, using nominatim: %s", exc)
        if not rows:
            # Nominatim only matches whole, correctly spelled words: repair the query first.
            fixed = index.repair(query)
            viewbox, bounded = self._viewbox(bias, 30000)
            try:
                found = await self._search(fixed, viewbox, bounded, 8)
            except UpstreamError as exc:
                log.warning("nominatim failed too: %s", exc)
                found = []
            for r in found:
                loc = r["location"]
                full = r["formattedAddress"] or ""
                rows.append(
                    {
                        "name": r["displayName"]["text"],
                        "lat": loc["latitude"],
                        "lng": loc["longitude"],
                        "context": ", ".join(p.strip() for p in full.split(",")[1:4]),
                    }
                )
        rows = strong + rows + (weak if not rows else [])
        out: list[dict] = []
        kept: list[dict] = []
        for r in rows:
            # OSM often has the same place twice (a point and a building): keep one per name and spot.
            first = r["name"].lower().split()[0]
            if any(
                (k["name"].lower() == r["name"].lower() or k["name"].lower().split()[0] == first)
                and abs(k["lat"] - r["lat"]) < 0.002
                and abs(k["lng"] - r["lng"]) < 0.002
                for k in kept
            ):
                continue
            kept.append(r)
            # Encode coordinates in the id so place_location needs no second request.
            pid = f"geo:{r['lat']:.6f},{r['lng']:.6f}"
            text_out = f"{r['name']}, {r['context']}" if r["context"] else r["name"]
            out.append({"place_id": pid, "text": text_out})
            if len(out) == 6:
                break
        return out

    async def place_location(self, place_id: str) -> dict:
        if place_id.startswith("geo:"):
            try:
                lat_s, lng_s = place_id[4:].split(",", 1)
                return {"place_id": place_id, "name": "", "lat": float(lat_s), "lng": float(lng_s)}
            except (ValueError, IndexError) as exc:
                raise UpstreamError("osm_places", f"bad place_id: {place_id}") from exc
        raise UpstreamError("osm_places", f"unknown place_id: {place_id}")

    async def geocode(self, address: str) -> tuple[float, float, str] | None:
        s, w, n, e = TWIN_CITIES_BBOX
        rows = await self._search(address, f"{w},{n},{e},{s}", "1", 5)
        for p in rows:
            loc = p["location"]
            return loc["latitude"], loc["longitude"], p["formattedAddress"] or address
        return None


@lru_cache
def get_maps() -> OsmMaps:
    """The maps backend (OpenStreetMap: OSRM + Nominatim). No API key needed."""
    log.info("maps.provider=osm")
    return OsmMaps()
