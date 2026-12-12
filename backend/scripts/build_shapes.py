"""One-off: build road-following shapes for every transit line in data/transit/lines.json.

Writes data/transit/shapes.json. Run manually after geocode_stations.py:
    python -I backend/scripts/build_shapes.py [line_id ...]
A line with "osm_relation" takes its path from that OpenStreetMap route relation (the mapped bus path).
Every other line is routed along real roads through its stops, in order, with OSRM, one leg at a time.
Lines with fewer than two located stops get no shape (the app falls back to straight segments).
"""

from __future__ import annotations

import json
import math
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / "data" / "transit"
OVERPASS = "https://overpass-api.de/api/interpreter"
OSRM = "https://router.project-osrm.org/route/v1/driving/"
# Walking profile (FOSSGIS): ignores one-way rules, so it cannot loop through a U-turn. Last resort for a leg.
OSRM_FOOT = "https://routing.openstreetmap.de/routed-foot/route/v1/foot/"
USER_AGENT = "twincities-transit-hackathon/0.1"
SIMPLIFY_M = 8.0

Pt = tuple[float, float]  # (lng, lat)


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def _get(url: str, data: bytes | None = None, tries: int = 5) -> dict:
    wait = 10
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=120) as resp:
                return json.load(resp)
        except Exception as e:  # noqa: BLE001 - public servers are flaky; retry with backoff
            if attempt == tries - 1:
                raise
            print(f"  retry in {wait}s ({e})", file=sys.stderr)
            time.sleep(wait)
            wait *= 2
    raise RuntimeError("unreachable")


def _m(a: Pt, b: Pt) -> float:
    lat = math.radians((a[1] + b[1]) / 2)
    return math.hypot((b[0] - a[0]) * 111_320 * math.cos(lat), (b[1] - a[1]) * 110_540)


def relation_path(rel_id: int) -> list[Pt]:
    q = f"[out:json][timeout:120];rel({rel_id});out geom;"
    rel = _get(OVERPASS, urllib.parse.urlencode({"data": q}).encode())["elements"][0]
    ways = [
        [(p["lon"], p["lat"]) for p in m["geometry"]]
        for m in rel["members"]
        if m["type"] == "way" and not m.get("role", "").startswith(("platform", "stop")) and m.get("geometry")
    ]
    if not ways:
        return []
    path = list(ways[0])
    if len(ways) > 1:
        nxt = ways[1]
        if min(_m(path[0], nxt[0]), _m(path[0], nxt[-1])) < min(_m(path[-1], nxt[0]), _m(path[-1], nxt[-1])):
            path.reverse()
    for way in ways[1:]:
        if _m(path[-1], way[-1]) < _m(path[-1], way[0]):
            way = way[::-1]
        path.extend(way[1:] if _m(path[-1], way[0]) < 1 else way)
    return path


def _bearing(a: Pt, b: Pt) -> int:
    lat1, lat2 = math.radians(a[1]), math.radians(b[1])
    dl = math.radians(b[0] - a[0])
    x = math.sin(dl) * math.cos(lat2)
    y = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(dl)
    return int((math.degrees(math.atan2(x, y)) + 360) % 360)


def _leg(a: Pt, b: Pt) -> tuple[list[Pt], str]:
    """Road path from stop a to stop b. Stops sit on a median busway or on one side of a dual carriageway, so the
    plain nearest-road snap often lands on the wrong side and the route loops through a U-turn. Try a few snaps,
    including one that only accepts roads heading towards b, and keep the shortest. If every option is still a
    loop, draw that leg straight rather than invent a detour."""
    direct = _m(a, b)
    coords = f"{a[0]:.6f},{a[1]:.6f};{b[0]:.6f},{b[1]:.6f}"
    head = _bearing(a, b)
    variants = [
        "",
        f"&bearings={head},60;{head},60&radiuses=150;150",
        f"&bearings={head},90;{head},90&radiuses=250;250",
    ]
    best: list[Pt] = []
    for extra in variants:
        try:
            res = _get(f"{OSRM}{coords}?overview=full&geometries=geojson{extra}", tries=1)
        except Exception:  # noqa: BLE001 - NoSegment etc. come back as HTTP 400
            res = {}
        time.sleep(1.0)  # public demo server: at most one request a second
        if res.get("code") != "Ok":
            continue
        path = [(p[0], p[1]) for p in res["routes"][0]["geometry"]["coordinates"]]
        if not best or length_m(path) < length_m(best):
            best = path
        if best and length_m(best) <= direct * 1.35 + 150:
            break  # good enough; save requests
    if not best or length_m(best) > direct * 1.35 + 150:
        try:
            res = _get(f"{OSRM_FOOT}{coords}?overview=full&geometries=geojson", tries=2)
            time.sleep(1.0)
            if res.get("code") == "Ok":
                foot = [(p[0], p[1]) for p in res["routes"][0]["geometry"]["coordinates"]]
                if not best or length_m(foot) < length_m(best):
                    best = foot
        except Exception:  # noqa: BLE001
            pass
    if not best or length_m(best) > direct * 2.5 + 400:
        return [a, b], "straight"
    # Start and end exactly at the stops so the dots sit on the line.
    return [a, *best, b], "road"


def road_path(points: list[Pt]) -> tuple[list[Pt], int]:
    """Route through the stops in order, one leg at a time. Returns the path and how many legs fell back to straight."""
    path: list[Pt] = []
    straight = 0
    for a, b in zip(points, points[1:], strict=False):
        if _m(a, b) < 5:
            continue
        leg, how = _leg(a, b)
        straight += how == "straight"
        path.extend(leg if not path else leg[1:])
    if len(path) < 2:
        raise RuntimeError("OSRM found no route")
    return path, straight


def trim_to_stops(path: list[Pt], stops: list[Pt]) -> list[Pt]:
    """Cut a relation path (often both directions) down to first stop -> last stop."""
    if len(stops) < 2 or len(path) < 2:
        return path

    def earliest_near(target: Pt, start: int) -> int:
        d = [_m(p, target) for p in path[start:]]
        best = min(d)
        return start + next(k for k, x in enumerate(d) if x <= best + 150)

    i = earliest_near(stops[0], 0)
    j = earliest_near(stops[-1], i + 1) if i + 1 < len(path) else i
    return path[i : j + 1] if j - i >= 1 else path


def simplify(pts: list[Pt], tol_m: float) -> list[Pt]:
    """Douglas-Peucker with a tolerance in metres."""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        a, b = pts[i], pts[j]
        ab = _m(a, b)
        best, idx = 0.0, -1
        for k in range(i + 1, j):
            ak, bk = _m(a, pts[k]), _m(b, pts[k])
            if ab == 0:
                d = ak
            else:
                s = (ab + ak + bk) / 2
                d = 2 * math.sqrt(max(s * (s - ab) * (s - ak) * (s - bk), 0.0)) / ab
            if d > best:
                best, idx = d, k
        if best > tol_m:
            keep[idx] = True
            stack += [(i, idx), (idx, j)]
    return [p for p, k in zip(pts, keep, strict=True) if k]


def length_m(pts: list[Pt]) -> float:
    return sum(_m(a, b) for a, b in zip(pts, pts[1:], strict=False))


def through_points(line: dict, stations: dict) -> list[Pt]:
    """Points the road shape must pass, in line order: every stop with a surveyed position, plus the "shape_via"
    stops. Stops marked approximate are left out (their pin is a rough guess); the backend snaps them onto the line."""
    via = set(line.get("shape_via", []))
    located = [n for n in line["stations"] if slug(n) in stations]
    ends = {located[0], located[-1]} if located else set()  # the line must reach both terminals
    pts = []
    for n in located:
        st = stations[slug(n)]
        if not st.get("approximate") or n in via or n in ends:
            pts.append((st["lng"], st["lat"]))
    if len(pts) < 2:  # everything is approximate: use them all rather than nothing
        pts = [
            (stations[slug(n)]["lng"], stations[slug(n)]["lat"])
            for n in line["stations"]
            if slug(n) in stations
        ]
    return pts


def main() -> int:
    lines = json.loads((DATA / "lines.json").read_text())["lines"]
    stations = {s["id"]: s for s in json.loads((DATA / "stations.json").read_text())["stations"]}
    only = set(sys.argv[1:])
    out_path = DATA / "shapes.json"
    shapes = json.loads(out_path.read_text())["shapes"] if out_path.exists() else {}
    for line in lines:
        if only and line["id"] not in only:
            continue
        stops = [
            (stations[slug(n)]["lng"], stations[slug(n)]["lat"])
            for n in line["stations"]
            if slug(n) in stations
        ]
        try:
            if line.get("osm_relation"):
                path = trim_to_stops(relation_path(line["osm_relation"]), stops)
                source = f"osm:relation/{line['osm_relation']}"
            elif len(stops) >= 2:
                path, n_straight = road_path(through_points(line, stations))
                source = "osrm:driving" + (f" ({n_straight} straight legs)" if n_straight else "")
            else:
                print(f"skip {line['id']}: {len(stops)} located stop(s)")
                shapes.pop(line["id"], None)
                continue
        except Exception as e:  # noqa: BLE001
            print(f"FAILED {line['id']}: {e}", file=sys.stderr)
            continue
        straight = length_m(stops)
        path = simplify(path, SIMPLIFY_M)
        road = length_m(path)
        shapes[line["id"]] = {
            "source": source,
            "length_m": round(road),
            "coordinates": [[round(lng, 5), round(lat, 5)] for lng, lat in path],
        }
        flag = "  <-- check" if straight and road / straight > 1.8 else ""
        print(
            f"ok {line['id']}: {source}, {len(path)} pts, {road / 1000:.1f} km (stops {straight / 1000:.1f} km){flag}"
        )
    out_path.write_text(
        json.dumps(
            {
                "_comment": "Generated by scripts/build_shapes.py: [lng, lat] road paths per line id. "
                "Map data (c) OpenStreetMap contributors, ODbL.",
                "shapes": shapes,
            },
            ensure_ascii=False,
        )
    )
    print(f"wrote {len(shapes)} shapes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
