"""Area name -> coordinates. Local gazetteer (OSM-derived chowks/roads/sectors + transit stations) first,
then OpenStreetMap (Nominatim) geocoding restricted to the twin-cities bounding box."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from app.core.config import DATA_DIR
from app.core.geo import in_service_area
from app.services.osm_maps import OsmMaps, get_maps
from app.services.transit_graph import get_network


@dataclass(frozen=True)
class GeoHit:
    lat: float
    lng: float
    name: str
    source: str  # gazetteer | osm


def normalize(text: str) -> str:
    text = text.lower().replace("-", " ")
    text = re.sub(r"[^a-z0-9 ]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


class Geocoder:
    def __init__(self, entries: list[dict], maps: OsmMaps | None = None):
        self.maps = maps
        self._aliases: list[tuple[str, dict]] = []
        for e in entries:
            for alias in {e["name"], *e.get("aliases", [])}:
                key = normalize(alias)
                if key:
                    self._aliases.append((key, e))
        # longest alias first so "murree road" beats "murree"
        self._aliases.sort(key=lambda t: -len(t[0]))

    @classmethod
    def load(cls, path: Path | None = None, maps: OsmMaps | None = None) -> Geocoder:
        path = path or DATA_DIR / "gazetteer.json"
        entries = json.loads(path.read_text())["places"] if path.exists() else []
        try:
            for s in get_network().stations.values():
                entries.append(
                    {
                        "name": s.name,
                        "aliases": [f"{s.name} metro", f"{s.name} station"],
                        "lat": s.lat,
                        "lng": s.lng,
                    }
                )
        except FileNotFoundError:
            pass
        return cls(entries, maps)

    def lookup_local(self, name: str) -> GeoHit | None:
        key = normalize(name)
        for alias, e in self._aliases:
            if alias == key:
                return GeoHit(e["lat"], e["lng"], e["name"], "gazetteer")
        return self.find_in_text(name)

    def find_in_text(self, text: str) -> GeoHit | None:
        """First known place mentioned anywhere in free text (whole-word match)."""
        hay = f" {normalize(text)} "
        for alias, e in self._aliases:
            if f" {alias} " in hay:
                return GeoHit(e["lat"], e["lng"], e["name"], "gazetteer")
        return None

    async def geocode(self, name: str) -> GeoHit | None:
        if not name.strip():
            return None
        hit = self.lookup_local(name)
        if hit:
            return hit
        if self.maps:
            res = await self.maps.geocode(f"{name}, Islamabad Rawalpindi")
            if res and in_service_area(res[0], res[1]):
                return GeoHit(res[0], res[1], res[2], "osm")
        return None


@lru_cache
def get_geocoder() -> Geocoder:
    return Geocoder.load(maps=get_maps())
