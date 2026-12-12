"""Keyless OpenStreetMap maps backend: OSRM (routing) and Nominatim (geocoding + place search).

Place results are dicts with displayName / location / formattedAddress / rating keys, consumed by the
trip planner, geocoder and agent tools.

OSRM routes use typical (free-flow) road speeds: there is no live-traffic signal. Blockage-aware rerouting
still works (it is computed from reported incidents, not from traffic). OSM places carry no ratings or
review counts, so rating-based filters treat them as unrated.
"""

from __future__ import annotations

import logging
import math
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

    async def autocomplete(self, text: str, bias: LatLng | None = None) -> list[dict]:
        viewbox, bounded = self._viewbox(bias, 30000)
        rows = await self._search(text, viewbox, bounded, 6)
        out = []
        for r in rows:
            loc = r["location"]
            # Encode coordinates in the id so place_location needs no second request.
            pid = f"geo:{loc['latitude']:.6f},{loc['longitude']:.6f}"
            out.append({"place_id": pid, "text": r["formattedAddress"] or r["displayName"]["text"]})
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
