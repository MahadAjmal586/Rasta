"""Small geodesy helpers (good enough at city scale)."""

import math

from pydantic import BaseModel, Field

EARTH_R = 6_371_000.0
# south, west, north, east
TWIN_CITIES_BBOX = (33.45, 72.80, 33.80, 73.30)


class LatLng(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


def in_service_area(lat: float, lng: float) -> bool:
    s, w, n, e = TWIN_CITIES_BBOX
    return s <= lat <= n and w <= lng <= e


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_R * math.asin(math.sqrt(a))


def _to_xy(lat: float, lng: float, lat0: float) -> tuple[float, float]:
    x = math.radians(lng) * EARTH_R * math.cos(math.radians(lat0))
    y = math.radians(lat) * EARTH_R
    return x, y


def point_segment_distance_m(p: tuple[float, float], a: tuple[float, float], b: tuple[float, float]) -> float:
    """Distance from point p to segment a-b; all (lat, lng). Local equirectangular projection."""
    lat0 = p[0]
    px, py = _to_xy(*p, lat0)
    ax, ay = _to_xy(*a, lat0)
    bx, by = _to_xy(*b, lat0)
    dx, dy = bx - ax, by - ay
    seg2 = dx * dx + dy * dy
    t = 0.0 if seg2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / seg2))
    cx, cy = ax + t * dx, ay + t * dy
    return math.hypot(px - cx, py - cy)


def nearest_on_polyline(
    p: tuple[float, float], line: list[tuple[float, float]]
) -> tuple[tuple[float, float], float]:
    """Closest point to p on the polyline (all (lat, lng)) and its distance in metres."""
    if not line:
        return p, math.inf
    if len(line) == 1:
        return line[0], haversine_m(p[0], p[1], line[0][0], line[0][1])
    lat0 = p[0]
    px, py = _to_xy(*p, lat0)
    best, best_d = line[0], math.inf
    for a, b in zip(line, line[1:], strict=False):
        ax, ay = _to_xy(*a, lat0)
        bx, by = _to_xy(*b, lat0)
        dx, dy = bx - ax, by - ay
        seg2 = dx * dx + dy * dy
        t = 0.0 if seg2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / seg2))
        d = math.hypot(px - (ax + t * dx), py - (ay + t * dy))
        if d < best_d:
            best_d, best = d, (a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]))
    return best, best_d


def distance_to_polyline_m(p: tuple[float, float], line: list[tuple[float, float]]) -> float:
    if not line:
        return math.inf
    if len(line) == 1:
        return haversine_m(p[0], p[1], line[0][0], line[0][1])
    return min(point_segment_distance_m(p, line[i], line[i + 1]) for i in range(len(line) - 1))


def bearing_deg(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lng2 - lng1)
    x = math.sin(dl) * math.cos(p2)
    y = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def offset_point(lat: float, lng: float, bearing: float, distance_m: float) -> tuple[float, float]:
    d = distance_m / EARTH_R
    b = math.radians(bearing)
    p1, l1 = math.radians(lat), math.radians(lng)
    p2 = math.asin(math.sin(p1) * math.cos(d) + math.cos(p1) * math.sin(d) * math.cos(b))
    l2 = l1 + math.atan2(math.sin(b) * math.sin(d) * math.cos(p1), math.cos(d) - math.sin(p1) * math.sin(p2))
    return math.degrees(p2), math.degrees(l2)
