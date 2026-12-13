"""In-memory transit network built from data/transit/*.json, with a fewest-minutes journey planner."""

from __future__ import annotations

import heapq
import itertools
import json
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from app.core.config import DATA_DIR
from app.core.errors import NotFoundError
from app.core.geo import haversine_m, nearest_on_polyline, point_segment_distance_m
from app.models.transit import Journey, Leg, Station, TransitLine, TransitLineDetail

WALK_M_PER_MIN = 80.0
RIDE_M_PER_MIN = 420.0  # ~25 km/h average between stops
DWELL_MIN = 0.5
DEFAULT_WAIT_MIN = 5.0
ALIGHT_MIN = 1.0
MAX_ACCESS_WALK_M = 1500.0
MAX_ACCESS_TAXI_M = 10000.0
TAXI_M_PER_MIN = 300.0  # ~18 km/h in city traffic
TAXI_PICKUP_MIN = 5.0
ROAD_FACTOR = 1.3  # roads are longer than the straight line a taxi distance is measured on
# Lines not confirmed by the operator are still used when nothing else gets you there, at this extra cost.
UNVERIFIED_PENALTY_MIN = 8.0
# A bus trip that is mostly taxi rides at both ends is worse than a taxi all the way.
MOSTLY_TAXI_SHARE = 0.6
# Taxi minutes count extra when choosing a route (they cost far more than a bus fare); shown minutes stay real.
TAXI_COST_WEIGHT = 2.0
TRANSFER_WALK_M = 800.0
MIN_WALK_LEG_M = 30.0  # shorter walks are not shown as a step
STOP_SNAP_SLACK_M = (
    60.0  # when placing stops on a line's shape, prefer the earliest point this close to the best
)
# Station dots are moved onto the drawn line so they sit on it. A surveyed position moves only this far
# (further means the shape, not the stop, is off); a stop marked approximate is a rough guess, so it always snaps.
SNAP_SURVEYED_M = 200.0
SNAP_APPROXIMATE_M = 5000.0

LatLng = tuple[float, float]


@dataclass(frozen=True)
class Avoid:
    lat: float
    lng: float
    radius_m: float
    label: str = ""


def line_label(line: TransitLine) -> str:
    """Short name riders use: "Red Line", "Orange O-4", "FR-8A"."""
    if line.mode == "metro":
        base = line.name.split(" (")[0].split(":")[0].replace(" Metrobus", "")
        if base.startswith("Orange Line Route") and line.ref:
            return f"Orange {line.ref}"
        return base
    return line.ref or line.name.split(":")[0]


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def _walk_min(m: float) -> float:
    return m / WALK_M_PER_MIN


def _access_cost(mode: str, m: float) -> float:
    """What reaching a station costs the route search: real minutes, with taxi time weighted."""
    return _access_min(mode, m) * (TAXI_COST_WEIGHT if mode == "taxi" else 1)


def _access_min(mode: str, m: float) -> float:
    return m * ROAD_FACTOR / TAXI_M_PER_MIN + TAXI_PICKUP_MIN if mode == "taxi" else _walk_min(m)


def _polyline_m(pts: list[LatLng]) -> float:
    return sum(haversine_m(a[0], a[1], b[0], b[1]) for a, b in zip(pts, pts[1:], strict=False))


def _stop_indices(path: list[LatLng], stops: list[Station]) -> list[int]:
    """Place each stop, in order, on the shape: never moving backwards along it."""
    out: list[int] = []
    start = 0
    for st in stops:
        d = [haversine_m(st.lat, st.lng, p[0], p[1]) for p in path[start:]]
        if not d:
            out.append(len(path) - 1)
            continue
        best = min(d)
        k = next(i for i, x in enumerate(d) if x <= best + STOP_SNAP_SLACK_M)
        out.append(start + k)
        start += k
    return out


def _line_stop_points(line: TransitLine, stations: dict[str, Station]) -> list[tuple[float, float]]:
    """Each stop placed on this line's own shape (a station shared with another line may sit on that one)."""
    out = []
    for sid in line.station_ids:
        st = stations[sid]
        if len(line.path) >= 2:
            (lat, lng), d = nearest_on_polyline((st.lat, st.lng), line.path)
            if d <= (SNAP_APPROXIMATE_M if st.approximate else SNAP_SURVEYED_M):
                out.append((round(lat, 6), round(lng, 6)))
                continue
        out.append((st.lat, st.lng))
    return out


def _snap_stations_to_lines(lines: list[TransitLine], stations: dict[str, Station]) -> None:
    """Put each station on the nearest road shape among the lines that serve it (see SNAP_* above)."""
    paths = {line.id: line.path for line in lines if len(line.path) >= 2}
    for st in stations.values():
        best: tuple[tuple[float, float], float] | None = None
        for lid in st.line_ids:
            if lid in paths:
                hit = nearest_on_polyline((st.lat, st.lng), paths[lid])
                if best is None or hit[1] < best[1]:
                    best = hit
        if best is None:
            continue
        (lat, lng), d = best
        if d <= (SNAP_APPROXIMATE_M if st.approximate else SNAP_SURVEYED_M):
            st.lat, st.lng = round(lat, 6), round(lng, 6)
    for line in lines:
        line.stop_points = _line_stop_points(line, stations)


class TransitNetwork:
    def __init__(self, lines: list[TransitLine], stations: dict[str, Station]):
        self.lines = {line.id: line for line in lines}
        self.stations = stations
        # (line, from, to) -> road distance and the shape between two consecutive stops
        self._hops: dict[tuple[str, str, str], tuple[float, list[LatLng]]] = {}
        for line in lines:
            ids = [s for s in line.station_ids if s in stations]
            if len(line.path) < 2 or len(ids) < 2:
                continue
            idx = _stop_indices(line.path, [stations[s] for s in ids])
            for i in range(len(ids) - 1):
                a, b = stations[ids[i]], stations[ids[i + 1]]
                seg = [(a.lat, a.lng), *line.path[idx[i] + 1 : idx[i + 1]], (b.lat, b.lng)]
                m = _polyline_m(seg)
                if m > 4 * haversine_m(a.lat, a.lng, b.lat, b.lng) + 500:  # shape and stop order disagree
                    continue
                self._hops[(line.id, a.id, b.id)] = (m, seg)
                self._hops[(line.id, b.id, a.id)] = (m, seg[::-1])
        self._transfers: dict[str, list[tuple[str, float]]] = {sid: [] for sid in stations}
        ids = list(stations)
        for a, b in itertools.combinations(ids, 2):
            sa, sb = stations[a], stations[b]
            d = haversine_m(sa.lat, sa.lng, sb.lat, sb.lng)
            if d <= TRANSFER_WALK_M:
                self._transfers[a].append((b, d))
                self._transfers[b].append((a, d))

    @classmethod
    def load(cls, transit_dir: Path | None = None) -> TransitNetwork:
        transit_dir = transit_dir or DATA_DIR / "transit"
        raw_lines = json.loads((transit_dir / "lines.json").read_text())["lines"]
        stations_path = transit_dir / "stations.json"
        shapes_path = transit_dir / "shapes.json"
        shapes = json.loads(shapes_path.read_text())["shapes"] if shapes_path.exists() else {}
        raw_stations = json.loads(stations_path.read_text())["stations"] if stations_path.exists() else []
        stations = {
            s["id"]: Station(
                id=s["id"],
                name=s["name"],
                lat=s["lat"],
                lng=s["lng"],
                approximate=s.get("approximate", False),
            )
            for s in raw_stations
        }
        lines: list[TransitLine] = []
        for raw in raw_lines:
            station_ids = [slug(n) for n in raw["stations"] if slug(n) in stations]
            all_resolved = len(station_ids) == len(raw["stations"])
            shape = shapes.get(raw["id"], {})
            lines.append(
                TransitLine(
                    **{k: v for k, v in raw.items() if k != "stations"},
                    station_ids=station_ids,
                    path=[(lat, lng) for lng, lat in shape.get("coordinates", [])],
                    path_source=shape.get("source"),
                ).model_copy(update={"stations_complete": raw["stations_complete"] and all_resolved})
            )
            lines[-1].short_name = line_label(lines[-1])
            for sid in station_ids:
                if raw["id"] not in stations[sid].line_ids:
                    stations[sid].line_ids.append(raw["id"])
        _snap_stations_to_lines(lines, stations)
        return cls(lines, stations)

    # ---- lookups -------------------------------------------------------
    def line(self, line_id: str) -> TransitLine:
        if line_id not in self.lines:
            raise NotFoundError(f"line '{line_id}' not found")
        return self.lines[line_id]

    def line_detail(self, line_id: str) -> TransitLineDetail:
        line = self.line(line_id)
        return TransitLineDetail(**line.model_dump(), stations=[self.stations[s] for s in line.station_ids])

    def nearest(
        self, lat: float, lng: float, *, limit: int = 3, max_m: float | None = None
    ) -> list[tuple[Station, float]]:
        scored = sorted(
            ((s, haversine_m(lat, lng, s.lat, s.lng)) for s in self.stations.values() if s.line_ids),
            key=lambda t: t[1],
        )
        if max_m is not None:
            scored = [t for t in scored if t[1] <= max_m]
        return scored[:limit]

    def find_station(self, name: str) -> Station | None:
        key = slug(name)
        if key in self.stations:
            return self.stations[key]
        return next((s for s in self.stations.values() if key in s.id or s.id in key), None)

    # ---- journey planning ----------------------------------------------
    def _neighbors(self, line: TransitLine, sid: str) -> list[str]:
        ids = line.station_ids
        out = []
        for i, x in enumerate(ids):
            if x == sid:
                if i > 0:
                    out.append(ids[i - 1])
                if i < len(ids) - 1:
                    out.append(ids[i + 1])
        return out

    def _routable(self, st: Station) -> bool:
        """A station some line can actually be boarded at (an unconfirmed line counts, at a penalty)."""
        return any(len(self.lines[lid].station_ids) > 1 for lid in st.line_ids)

    def _access(self, lat: float, lng: float) -> list[tuple[Station, str, float]]:
        """Ways to reach the network: walk to any close station, or a taxi/rickshaw to a farther one.

        Both are offered so the search can pick, e.g. a short ride to the Metro over a walk to a stop
        whose only bus goes the wrong way. Only stations a line can be boarded at count.
        """
        near = [
            (s, m) for s, m in self.nearest(lat, lng, limit=40, max_m=MAX_ACCESS_TAXI_M) if self._routable(s)
        ]
        walk = [(s, "walk", m) for s, m in near if m <= MAX_ACCESS_WALK_M][:4]
        # A taxi only to stations too far to walk to: nobody takes a rickshaw to a stop 800 m away.
        taxi = [(s, "taxi", m) for s, m in near if m > MAX_ACCESS_WALK_M][:4]
        return walk + taxi

    def hop(self, line_id: str, a: Station, b: Station) -> tuple[float, list[LatLng]]:
        """Distance and shape of the ride between two consecutive stops: along the road when known."""
        found = self._hops.get((line_id, a.id, b.id))
        if found:
            return found
        return haversine_m(a.lat, a.lng, b.lat, b.lng), [(a.lat, a.lng), (b.lat, b.lng)]

    def _segment_blocked(self, seg: list[LatLng], avoid: list[Avoid]) -> Avoid | None:
        for av in avoid:
            for p, q in zip(seg, seg[1:], strict=False):
                if point_segment_distance_m((av.lat, av.lng), p, q) <= av.radius_m:
                    return av
        return None

    def journey(
        self, o_lat: float, o_lng: float, d_lat: float, d_lng: float, *, avoid: list[Avoid] | None = None
    ) -> Journey:
        avoid = avoid or []
        direct_m = haversine_m(o_lat, o_lng, d_lat, d_lng)
        if direct_m <= MAX_ACCESS_WALK_M * 0.5:
            return self._walk_only(direct_m, ["It's close enough to walk"])
        starts = self._access(o_lat, o_lng)
        ends: dict[str, tuple[str, float]] = {}
        for s, mode, m in self._access(d_lat, d_lng):
            ends[s.id] = (mode, m)
        if not starts or not ends:
            return self._no_transit(direct_m)

        ORIGIN, END = ("__origin__", None), ("__end__", None)
        dist: dict[tuple, float] = {ORIGIN: 0.0}
        parent: dict[tuple, tuple[tuple, dict]] = {}
        heap: list[tuple[float, int, tuple]] = []
        counter = itertools.count()
        blocked_hits: dict[str, Avoid] = {}

        def push(state: tuple, cost: float, prev: tuple, edge: dict) -> None:
            if cost < dist.get(state, float("inf")):
                dist[state] = cost
                parent[state] = (prev, edge)
                heapq.heappush(heap, (cost, next(counter), state))

        for s, mode, d in starts:
            push((s.id, None), _access_cost(mode, d), ORIGIN, {"kind": mode, "m": d})

        while heap:
            cost, _, state = heapq.heappop(heap)
            if cost > dist.get(state, float("inf")):
                continue
            if state == END:
                break
            sid, line_id = state
            st = self.stations[sid]
            if line_id is None:
                for lid in st.line_ids:
                    line = self.lines[lid]
                    if len(line.station_ids) < 2:
                        continue
                    wait = (line.headway_min / 2) if line.headway_min else DEFAULT_WAIT_MIN
                    if not line.verified:
                        wait += UNVERIFIED_PENALTY_MIN
                    push((sid, lid), cost + wait, state, {"kind": "board"})
                for other, m in self._transfers[sid]:
                    push((other, None), cost + _walk_min(m), state, {"kind": "walk", "m": m})
                if sid in ends:
                    mode, m = ends[sid]
                    push(END, cost + _access_cost(mode, m), state, {"kind": mode, "m": m})
            else:
                line = self.lines[line_id]
                for nxt in self._neighbors(line, sid):
                    m, seg = self.hop(line_id, st, self.stations[nxt])
                    hit = self._segment_blocked(seg, avoid)
                    if hit:
                        blocked_hits[hit.label or f"{hit.lat},{hit.lng}"] = hit
                        continue
                    push(
                        (nxt, line_id),
                        cost + m / RIDE_M_PER_MIN + DWELL_MIN,
                        state,
                        {"kind": "ride", "m": m, "seg": seg},
                    )
                push((sid, None), cost + ALIGHT_MIN, state, {"kind": "alight"})

        warnings = [
            f"Avoiding blocked section near {a.label or 'an incident'}" for a in blocked_hits.values()
        ]
        if END not in dist:
            return self._no_transit(direct_m, warnings)

        path: list[tuple[tuple, dict]] = []
        cur = END
        while cur != ORIGIN:
            prev, edge = parent[cur]
            path.append((cur, edge))
            cur = prev
        path.reverse()
        # Real travel time: take back the taxi weighting and the unconfirmed-line penalty the search added.
        real = dist[END]
        for state, edge in path:
            if edge["kind"] == "taxi":
                real -= _access_cost("taxi", edge["m"]) - _access_min("taxi", edge["m"])
            elif edge["kind"] == "board" and not self.lines[state[1]].verified:
                real -= UNVERIFIED_PENALTY_MIN

        if _walk_min(direct_m) <= real:
            return self._walk_only(direct_m, [*warnings, "Walking is faster than taking transit here"])

        taxi_m = sum(edge["m"] for _, edge in path if edge["kind"] == "taxi")
        if taxi_m >= MOSTLY_TAXI_SHARE * direct_m:
            return self._taxi_only(
                direct_m,
                [
                    *warnings,
                    "The bus only covers a small part of this trip, so a taxi all the way is simpler",
                ],
            )
        kinds = [edge["kind"] for _, edge in path]
        if kinds[0] == "taxi":
            warnings.append(
                "No useful stop within walking distance of your start: take a taxi or rickshaw first"
            )
        if kinds[-1] == "taxi":
            warnings.append(
                "No stop within walking distance of your destination: take a taxi or rickshaw at the end"
            )
        boarded = {state[1] for state, edge in path if edge["kind"] == "board"}
        for lid in sorted(boarded):
            line = self.lines[lid]
            if not line.verified:
                warnings.append(f"{line.name} is not confirmed by the operator yet: check before you travel")
        return self._build_journey(path, real, warnings)

    def _no_transit(self, direct_m: float, warnings: list[str] | None = None) -> Journey:
        """No bus connects these places: still answer, with a walk if it's near, otherwise a taxi."""
        warnings = list(warnings or [])
        if direct_m <= MAX_ACCESS_WALK_M * 1.5:
            return self._walk_only(direct_m, [*warnings, "No bus goes this way, but it's walkable"])
        return self._taxi_only(
            direct_m,
            [
                *warnings,
                "No metro or bus route connects these places. Take a taxi or rickshaw (Careem, InDrive, Yango)",
            ],
        )

    def _taxi_only(self, direct_m: float, warnings: list[str]) -> Journey:
        leg = Leg(
            type="taxi",
            from_name="Start",
            to_name="Destination",
            distance_m=round(direct_m * ROAD_FACTOR),
            minutes=round(_access_min("taxi", direct_m), 1),
        )
        return Journey(legs=[leg], total_minutes=leg.minutes, transfers=0, warnings=warnings)

    def _walk_only(self, m: float, warnings: list[str] | None = None) -> Journey:
        leg = Leg(
            type="walk",
            from_name="Start",
            to_name="Destination",
            distance_m=round(m),
            minutes=round(_walk_min(m), 1),
        )
        return Journey(legs=[leg], total_minutes=leg.minutes, transfers=0, warnings=warnings or [])

    def _build_journey(self, path: list[tuple[tuple, dict]], total: float, warnings: list[str]) -> Journey:
        legs: list[Leg] = []
        prev_name = "Start"
        prev_station: Station | None = None
        ride: Leg | None = None
        for (sid, line_id), edge in path:
            kind = edge["kind"]
            here = self.stations.get(sid) if sid not in ("__end__",) else None
            name = here.name if here else "Destination"
            if kind == "walk" and edge["m"] < MIN_WALK_LEG_M:
                pass  # already at the station: no "walk 0 m" step
            elif kind in ("walk", "taxi"):
                legs.append(
                    Leg(
                        type=kind,
                        from_name=prev_name,
                        to_name=name,
                        distance_m=round(edge["m"] * (ROAD_FACTOR if kind == "taxi" else 1)),
                        minutes=round(_access_min(kind, edge["m"]), 1),
                    )
                )
            elif kind == "board":
                line = self.lines[line_id]
                ride = Leg(
                    type="ride",
                    line_id=line.id,
                    line_name=line.name,
                    color=line.color,
                    from_name=name,
                    to_name=name,
                    stops=[name],
                    path=[(here.lat, here.lng)],
                    distance_m=0,
                    minutes=0,
                )
                wait = (line.headway_min / 2) if line.headway_min else DEFAULT_WAIT_MIN
                ride.minutes += wait
            elif kind == "ride" and ride is not None:
                ride.stops.append(name)
                ride.path.extend(edge["seg"][1:])
                ride.to_name = name
                ride.distance_m += round(edge["m"])
                ride.minutes = round(ride.minutes + edge["m"] / RIDE_M_PER_MIN + DWELL_MIN, 1)
            elif kind == "alight" and ride is not None:
                legs.append(ride)
                ride = None
            prev_name = name
            prev_station = here or prev_station
        rides = [leg for leg in legs if leg.type == "ride"]
        return Journey(
            legs=legs, total_minutes=round(total, 1), transfers=max(0, len(rides) - 1), warnings=warnings
        )


@lru_cache
def get_network() -> TransitNetwork:
    return TransitNetwork.load()
