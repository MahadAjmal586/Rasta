"""One-off: build data/gazetteer.json (chowks/roads/sectors used to place incidents) and
data/attractions.json (fallback POIs for the trip planner) from OpenStreetMap Nominatim.

    python -I backend/scripts/geocode_places.py
Names that cannot be resolved are skipped and reported - coordinates are never invented.
"""

from __future__ import annotations

import json
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / "data"
URL = "https://nominatim.openstreetmap.org/search"
UA = "twincities-transit-hackathon/0.1"
VIEWBOX = "72.80,33.80,73.30,33.45"

# (query, canonical name, aliases)
GAZETTEER = [
    ("Faizabad Interchange", "Faizabad", ["faizabad interchange", "faizabad chowk", "faiz abad"]),
    ("Zero Point Interchange", "Zero Point", ["zero point interchange"]),
    ("D-Chowk Islamabad", "D-Chowk", ["d chowk", "dchowk", "parliament house"]),
    ("Kutchery Chowk Rawalpindi", "Kutchery Chowk", ["kachehri chowk", "kachery chowk", "katchery chowk"]),
    ("Murree Road Rawalpindi", "Murree Road", ["mari road", "murree rd"]),
    ("Srinagar Highway", "Srinagar Highway", ["kashmir highway", "srinagar hwy"]),
    ("Islamabad Expressway", "Islamabad Expressway", ["expressway", "express way"]),
    ("IJP Road", "IJP Road", ["i j principal road", "ijp"]),
    ("Jinnah Avenue Islamabad", "Jinnah Avenue", ["blue area"]),
    ("Constitution Avenue Islamabad", "Constitution Avenue", ["constitution ave"]),
    ("Aabpara Islamabad", "Aabpara", ["abpara"]),
    ("Saddar Rawalpindi", "Saddar Rawalpindi", ["saddar", "sadar"]),
    ("Mall Road Rawalpindi", "Mall Road", ["the mall rawalpindi"]),
    ("Peshawar Road Rawalpindi", "Peshawar Road", []),
    ("Agha Shahi Avenue", "9th Avenue", ["agha shahi avenue", "ninth avenue"]),
    ("7th Avenue Islamabad", "7th Avenue", ["seventh avenue"]),
    ("Koral Chowk", "Koral Chowk", ["koral"]),
    ("Sohan Islamabad", "Sohan", []),
    ("Khanna Pul", "Khanna Pul", ["khanna bridge", "khana pul"]),
    ("Rawat", "Rawat", []),
    ("Bhara Kahu", "Bhara Kahu", ["barakahu", "bhara kau"]),
    ("Tarnol", "Tarnol", []),
    ("Golra Mor", "Golra Morr", ["golra mor", "golra"]),
    ("Pindora Rawalpindi", "Pindora", ["pindora chungi"]),
    ("Double Road Rawalpindi", "Double Road", []),
    ("Chaklala", "Chaklala", []),
    ("Raja Bazar Rawalpindi", "Raja Bazaar", ["raja bazar"]),
    ("Park Road Islamabad", "Park Road", []),
    ("Lehtrar Road", "Lehtrar Road", []),
    ("Margalla Road Islamabad", "Margalla Road", ["margalla avenue"]),
    ("Club Road Islamabad", "Club Road", []),
    ("Shakarparian", "Shakarparian", []),
    ("Tarlai", "Tarlai", []),
]
for sector in [
    "G-6",
    "G-7",
    "G-8",
    "G-9",
    "G-10",
    "G-11",
    "G-13",
    "F-6",
    "F-7",
    "F-8",
    "F-10",
    "F-11",
    "E-11",
    "I-8",
    "I-9",
    "I-10",
    "H-8",
    "H-9",
]:
    GAZETTEER.append((f"{sector} Islamabad", sector, [sector.replace("-", ""), sector.replace("-", " ")]))

# (query, name, category, tags, visit_min)
ATTRACTIONS = [
    ("Faisal Mosque", "Faisal Mosque", "attraction", ["religious", "history"], 75),
    ("Pakistan Monument", "Pakistan Monument", "attraction", ["history", "culture"], 75),
    ("Lok Virsa Museum", "Lok Virsa Museum", "attraction", ["culture", "history"], 90),
    ("Daman-e-Koh", "Daman-e-Koh", "attraction", ["nature"], 60),
    ("Pir Sohawa", "Pir Sohawa", "attraction", ["nature", "food"], 90),
    ("Saidpur Village", "Saidpur Village", "attraction", ["culture", "food", "history"], 75),
    ("Lake View Park Islamabad", "Lake View Park (Rawal Lake)", "attraction", ["nature", "family"], 90),
    ("Shakarparian Park", "Shakarparian", "attraction", ["nature", "family"], 60),
    ("Centaurus Mall", "Centaurus Mall", "attraction", ["shopping", "family"], 90),
    ("Raja Bazar Rawalpindi", "Raja Bazaar", "attraction", ["shopping", "culture"], 90),
    ("Ayub National Park", "Ayub National Park", "attraction", ["family", "nature"], 90),
    ("Fatima Jinnah Park", "Fatima Jinnah Park (F-9)", "attraction", ["nature", "family"], 60),
    ("Golra Sharif", "Golra Sharif", "attraction", ["religious", "history"], 60),
    ("Bari Imam", "Bari Imam Shrine", "attraction", ["religious"], 45),
    (
        "Pakistan Museum of Natural History",
        "Pakistan Museum of Natural History",
        "attraction",
        ["culture", "family"],
        60,
    ),
    ("Jinnah Super Market", "Jinnah Super Market", "attraction", ["shopping", "food"], 60),
    ("Kohsar Market", "Kohsar Market", "attraction", ["food", "shopping"], 60),
    ("Pakistan Army Museum", "Pakistan Army Museum", "attraction", ["history"], 75),
    ("Taxila Museum", "Taxila Museum", "attraction", ["history", "culture"], 120),
    ("Saddar Bazaar Rawalpindi", "Saddar Bazaar", "attraction", ["shopping", "food"], 60),
    ("Savour Foods Blue Area", "Savour Foods (Blue Area)", "restaurant", ["food", "budget"], 60),
    ("Des Pardes Saidpur", "Des Pardes (Saidpur)", "restaurant", ["food"], 75),
    ("Kabul Restaurant Islamabad", "Kabul Restaurant", "restaurant", ["food", "budget"], 60),
    ("Chaaye Khana Islamabad", "Chaaye Khana", "restaurant", ["food"], 60),
    ("Savour Foods Rawalpindi", "Savour Foods (Rawalpindi)", "restaurant", ["food", "budget"], 60),
]

STOP = {
    "islamabad",
    "rawalpindi",
    "road",
    "the",
    "of",
    "chowk",
    "park",
    "market",
    "museum",
    "mosque",
    "restaurant",
}


def toks(s: str) -> set[str]:
    return {t for t in re.findall(r"[a-z0-9]+", s.lower()) if t not in STOP}


def search(q: str) -> list[dict]:
    url = f"{URL}?" + urllib.parse.urlencode(
        {"format": "jsonv2", "limit": 5, "viewbox": VIEWBOX, "bounded": 1, "q": q}
    )
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=20) as r:
        out = json.load(r)
    time.sleep(1.1)
    return out


def resolve(q: str) -> dict | None:
    want = toks(q)
    for r in search(q):
        if not want or want & toks((r.get("name") or "") + " " + r.get("display_name", "")):
            return r
    return None


def main() -> int:
    gaz, attr, missing = [], [], []
    for q, name, aliases in GAZETTEER:
        r = resolve(q)
        if not r:
            missing.append(q)
            continue
        gaz.append(
            {
                "name": name,
                "aliases": aliases,
                "lat": round(float(r["lat"]), 6),
                "lng": round(float(r["lon"]), 6),
                "osm": f"{r['osm_type']}/{r['osm_id']}",
            }
        )
        print("gaz ok", name, r["lat"], r["lon"])
    for q, name, cat, tags, visit in ATTRACTIONS:
        r = resolve(q)
        if not r:
            missing.append(q)
            continue
        attr.append(
            {
                "id": f"osm-{r['osm_type'][0]}{r['osm_id']}",
                "name": name,
                "category": cat,
                "tags": tags,
                "visit_min": visit,
                "lat": round(float(r["lat"]), 6),
                "lng": round(float(r["lon"]), 6),
                "address": r.get("display_name", "")[:120],
            }
        )
        print("poi ok", name, r["lat"], r["lon"])
    (DATA / "gazetteer.json").write_text(json.dumps({"places": gaz}, indent=2, ensure_ascii=False))
    (DATA / "attractions.json").write_text(
        json.dumps({"places": attr, "unresolved": missing}, indent=2, ensure_ascii=False)
    )
    print(f"gazetteer={len(gaz)} attractions={len(attr)} missing={missing}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
