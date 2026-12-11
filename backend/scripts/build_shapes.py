"""One-off: build road-following shapes for every transit line in data/transit/lines.json.

Writes data/transit/shapes.json. Run manually after geocode_stations.py:
    python -I backend/scripts/build_shapes.py [line_id ...]
A line with "osm_relation" takes its path from that OpenStreetMap route relation (the mapped bus path).
Every other line is routed along real roads through its stops, in order, with OSRM.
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


def road_path(points: list[Pt]) -> list[Pt]:
    """Route through the stops in order; try with and without U-turns at stops and keep the shorter path."""
    coords = ";".join(f"{lng:.6f},{lat:.6f}" for lng, lat in points)
    best: list[Pt] = []
    for straight in ("false", "true"):
        res = _get(f"{OSRM}{coords}?overview=full&geometries=geojson&continue_straight={straight}")
        time.sleep(1.0)
        if res.get("code") != "Ok":
            continue
        path = [(p[0], p[1]) for p in res["routes"][0]["geometry"]["coordinates"]]
        if not best or length_m(path) < length_m(best):
            best = path
    if not best:
        raise RuntimeError("OSRM found no route")
    return best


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


def main() -> int:
    lines = json.loads((DATA / "lines.json").read_text())["lines"]
    stations = {s["id"]: s for s in json.loads((DATA / "stations.json").read_text())["stations"]}
    only = set(sys.argv[1:])
    out_path = DATA / "shapes.json"
    shapes = json.loads(out_path.read_text())["shapes"] if out_path.exists() else {}
    for line in lines:
        if only and line["id"] not in only:
            continue
        stops = [(stations[slug(n)]["lng"], stations[slug(n)]["lat"]) for n in line["stations"] if slug(n) in stations]
        if line.get("shape") == "straight":  # dedicated corridor with closely spaced stations: no road shape
            shapes.pop(line["id"], None)
            continue
        try:
            if line.get("osm_relation"):
                path = trim_to_stops(relation_path(line["osm_relation"]), stops)
                source = f"osm:relation/{line['osm_relation']}"
            elif len(stops) >= 2:
                # "shape_via": a few well-placed stops to route through when other stop positions are rough
                via = [(stations[slug(n)]["lng"], stations[slug(n)]["lat"]) for n in line.get("shape_via", [])]
                path, source = road_path(via if len(via) >= 2 else stops), "osrm:driving"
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
        print(f"ok {line['id']}: {source}, {len(path)} pts, {road / 1000:.1f} km (stops {straight / 1000:.1f} km){flag}")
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
