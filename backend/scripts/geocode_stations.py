"""One-off: resolve station names in data/transit/lines.json to coordinates via OpenStreetMap Nominatim.

Writes data/transit/stations.json. Run manually (respects Nominatim's 1 req/s policy):
    python -I backend/scripts/geocode_stations.py
Stations that cannot be resolved are listed under "unresolved" and are NOT given invented coordinates.
"""

from __future__ import annotations

import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / "data" / "transit"
NOMINATIM = "https://nominatim.openstreetmap.org/search"
USER_AGENT = "twincities-transit-hackathon/0.1"
# Extra search phrasings for stop names Nominatim does not know under their everyday name.
QUERY_HINTS: dict[str, list[str]] = {
    "Kashmir Highway": ["Kashmir Highway Metro Bus Station"],
    "Gulberg Greens": ["Gulberg Greens Islamabad", "Gulberg Islamabad"],
    "Lahore High Court Rawalpindi Bench": ["Lahore High Court Rawalpindi", "High Court Rawalpindi"],
    "Tramri Chowk": ["Tramri Islamabad", "Tramri"],
    "Kuri Road": ["Kuri Road Islamabad Expressway", "Kuri Road Islamabad"],
    "Kuri Road Rawalpindi": ["Kuri Road Rawalpindi"],
    "G-7/G-8": ["G-8 Markaz", "Sitara Market"],
    "CDA": ["CDA Headquarters", "Capital Development Authority"],
    "Foreign Office": ["Ministry of Foreign Affairs Islamabad"],
    "Shahdara": ["Shahdara Islamabad"],
    "Malpur": ["Malpur Islamabad"],
    "Sohan": ["Sohan Islamabad", "Sohan Chowk"],
    "Fazaia Colony": ["Fazaia Colony Islamabad"],
    "Faisal Masjid": ["Faisal Mosque"],
    "PIMS Gate": ["PIMS Islamabad"],
    "Quaid-e-Azam University": ["Quaid-i-Azam University"],
    "COMSATS University": ["COMSATS University Islamabad"],
    "Islamabad Medical Complex": ["Islamabad Medical Complex NESCOM"],
    "Rawat": ["Rawat Rawalpindi", "Rawat"],
    "Saidpur Village": ["Saidpur Village Islamabad", "Saidpur"],
    "Nilore": ["Nilore Islamabad", "Nilore"],
    "B-17": ["B-17 Islamabad", "Multi Gardens B-17"],
    "Taxila": ["Taxila"],
    "Jilani Stop": ["Jilani Stop Islamabad", "Jilani Islamabad"],
    "17 Meel": ["Satra Meel", "17 Meel Islamabad"],
    "Media Town": ["Media Town Rawalpindi", "Media Town Islamabad"],
    "Golra Sharif": ["Golra Sharif", "Golra Shareef"],
    "Noon I-16": ["Noon Islamabad", "I-16 Islamabad"],
    "Fateh Jang": ["Fateh Jang"],
    "Humak": ["Humak Islamabad", "Humak"],
    "Arri Syedan": ["Arri Syedan", "Ari Syedan"],
}
VIEWBOX = "72.55,33.95,73.50,33.35"  # west,north,east,south
# Names whose Nominatim matches were checked by hand and found wrong: leave unresolved rather than guess.
DO_NOT_GEOCODE = {"CDA", "IESCO", "Islamabad Medical Complex", "Park Enclave"}
TRANSIT_TYPES = {"bus_station", "bus_stop", "station", "platform", "stop_position"}


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def tokens(name: str) -> set[str]:
    stop = {"metro", "bus", "station", "stop", "chowk", "road", "the", "of"}
    return {t for t in re.findall(r"[a-z0-9]+", name.lower()) if t not in stop and len(t) > 1}


def search(q: str) -> list[dict]:
    url = f"{NOMINATIM}?" + urllib.parse.urlencode(
        {"format": "jsonv2", "limit": 10, "viewbox": VIEWBOX, "bounded": 1, "q": q}
    )
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=20) as resp:
        result = json.load(resp)
    time.sleep(1.1)
    return result


def resolve(name: str, metro: bool) -> dict | None:
    want = tokens(name)
    variants = (
        [f"{name} Metro Bus Station", f"Metro Bus {name}", f"{name} Metro Station", name]
        if metro
        else [name, f"{name} Rawalpindi", f"{name} Islamabad"]
    )
    variants = QUERY_HINTS.get(name, []) + variants
    fallback = None
    for q in variants:
        for r in search(q):
            rname = (r.get("name") or "").lower()
            if want and not (want & tokens(rname)) and name not in QUERY_HINTS:
                continue
            hit = {
                "lat": round(float(r["lat"]), 6),
                "lng": round(float(r["lon"]), 6),
                "matched_name": r.get("name"),
                "coord_source": f"osm:{r['osm_type']}/{r['osm_id']}",
            }
            if metro and "metro" in rname and r.get("type") in TRANSIT_TYPES:
                return {**hit, "approximate": False}
            if not metro:
                return {**hit, "approximate": r.get("type") not in TRANSIT_TYPES}
            fallback = fallback or {**hit, "approximate": True}
    return fallback


def main() -> int:
    lines = json.loads((DATA / "lines.json").read_text())["lines"]
    existing = {}
    out_path = DATA / "stations.json"
    if out_path.exists():
        existing = {s["id"]: s for s in json.loads(out_path.read_text())["stations"]}
    stations: dict[str, dict] = {}
    unresolved: list[str] = []
    for line in lines:
        metro = line["mode"] == "metro"
        for name in line["stations"]:
            sid = slug(name)
            if sid in stations:
                continue
            if sid in existing:
                stations[sid] = existing[sid]
                continue
            hit = None if name in DO_NOT_GEOCODE else resolve(name, metro)
            if hit is None:
                unresolved.append(name)
                print(f"UNRESOLVED {name}", file=sys.stderr)
                continue
            stations[sid] = {"id": sid, "name": name, **hit}
            print(f"ok {name} -> {hit['matched_name']} {hit['lat']},{hit['lng']} approx={hit['approximate']}")
    out_path.write_text(
        json.dumps(
            {"stations": list(stations.values()), "unresolved": unresolved}, indent=2, ensure_ascii=False
        )
    )
    print(f"wrote {len(stations)} stations, {len(unresolved)} unresolved")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
