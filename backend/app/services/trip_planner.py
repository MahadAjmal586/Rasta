"""Multi-day itinerary builder.

Deterministic core (candidate places -> k-means day clusters -> nearest-neighbour order -> schedule) so the
plan is always valid; Gemini (optional) only re-orders stops within a day and writes notes. Place IDs coming
back from the model are checked against the candidate set, so it cannot invent places.
"""

from __future__ import annotations

import json
import logging
import math
import re
from datetime import timedelta
from functools import lru_cache
from pathlib import Path

from pydantic import BaseModel

from app.core.config import DATA_DIR
from app.core.geo import LatLng, haversine_m, in_service_area
from app.models.trip import DayPlan, Itinerary, Place, Stop, Travel, TripRequest
from app.services.llm import JsonModel, get_llm
from app.services.osm_maps import OsmMaps, get_maps
from app.services.transit_graph import TransitNetwork, get_network, line_label

log = logging.getLogger(__name__)

STOPS_PER_DAY = {"relaxed": 2, "normal": 3, "packed": 5}
DAY_START = {"relaxed": (10, 0), "normal": (9, 30), "packed": (8, 30)}
WALK_MAX_M = 1200  # closer than this: walk
WALK_M_PER_MIN = 75
TAXI_M_PER_MIN = 300  # ~18 km/h in city traffic, on a road ~1.3x the straight line
TAXI_PICKUP_MIN = 6
ROAD_FACTOR = 1.3
TRANSIT_SLOWER_OK = (
    1.6  # take the metro/bus if it is at most this much slower than a taxi (it costs far less)
)
LUNCH_FROM = 12 * 60 + 30
MEAL_MIN = 60
DINNER_AT = 19 * 60 + 30
MEAL_RADIUS_M = 2500
MIN_RESTAURANT_RATING = 4.2
MIN_RESTAURANT_REVIEWS = 100
INTEREST_QUERIES = {
    "history": "historical places",
    "nature": "parks and viewpoints",
    "religious": "famous mosques and shrines",
    "shopping": "popular markets and malls",
    "culture": "museums and cultural sites",
    "family": "family parks and attractions",
    "food": "famous food streets",
}
PRICE_OK = {
    "low": {None, "PRICE_LEVEL_FREE", "PRICE_LEVEL_INEXPENSIVE", "PRICE_LEVEL_MODERATE"},
    "mid": {None, "PRICE_LEVEL_INEXPENSIVE", "PRICE_LEVEL_MODERATE", "PRICE_LEVEL_EXPENSIVE"},
    "high": {None, "PRICE_LEVEL_MODERATE", "PRICE_LEVEL_EXPENSIVE", "PRICE_LEVEL_VERY_EXPENSIVE"},
}


# ---- LLM schema (lists only: Gemini response_schema does not support dict fields) ----
class _StopNote(BaseModel):
    place_id: str
    note: str


class _DayEdit(BaseModel):
    day: int
    area_name: str
    order: list[str]
    notes: list[_StopNote]


class _PlanEdit(BaseModel):
    days: list[_DayEdit]
    tips: list[str]


def _norm(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


def _from_place(p: dict, category: str, tags: list[str]) -> Place | None:
    loc = p.get("location")
    if not loc or not in_service_area(loc["latitude"], loc["longitude"]):
        return None
    return Place(
        id=p["id"],
        name=p.get("displayName", {}).get("text", "Unnamed"),
        lat=loc["latitude"],
        lng=loc["longitude"],
        category=category,  # type: ignore[arg-type]
        rating=p.get("rating"),
        user_ratings=p.get("userRatingCount"),
        price_level=p.get("priceLevel"),
        address=p.get("formattedAddress"),
        tags=tags,
    )


def score(p: Place) -> float:
    if p.rating is None:
        return 3.0  # curated fallback places: decent default
    return p.rating * math.log10(10 + (p.user_ratings or 0))


def kmeans(places: list[Place], k: int, iters: int = 20) -> list[list[Place]]:
    """Deterministic k-means on lat/lng with farthest-point initialisation."""
    if k <= 1 or len(places) <= k:
        return [places] if k <= 1 else [[p] for p in places] + [[] for _ in range(k - len(places))]
    centers = [(places[0].lat, places[0].lng)]
    while len(centers) < k:
        far = max(places, key=lambda p: min(haversine_m(p.lat, p.lng, c[0], c[1]) for c in centers))
        centers.append((far.lat, far.lng))
    groups: list[list[Place]] = []
    for _ in range(iters):
        groups = [[] for _ in range(k)]
        for p in places:
            i = min(range(k), key=lambda j: haversine_m(p.lat, p.lng, centers[j][0], centers[j][1]))
            groups[i].append(p)
        new = [
            (sum(p.lat for p in g) / len(g), sum(p.lng for p in g) / len(g)) if g else centers[i]
            for i, g in enumerate(groups)
        ]
        if new == centers:
            break
        centers = new
    return groups


def balance(groups: list[list[Place]], cap: int) -> list[list[Place]]:
    """Move places out of over-full days into the nearest day that still has room (keeps days geographically tight
    while avoiding a packed day next to an empty one)."""
    groups = [g[:] for g in groups]

    def centroid(g: list[Place]) -> tuple[float, float] | None:
        return (sum(p.lat for p in g) / len(g), sum(p.lng for p in g) / len(g)) if g else None

    for _ in range(sum(len(g) for g in groups)):
        over = next((g for g in groups if len(g) > cap), None)
        room = [g for g in groups if len(g) < cap]
        if over is None or not room:
            break
        best: tuple[float, Place, list[Place]] | None = None
        for p in over:
            for g in room:
                c = centroid(g) or (p.lat, p.lng)
                d = haversine_m(p.lat, p.lng, c[0], c[1])
                if best is None or d < best[0]:
                    best = (d, p, g)
        assert best is not None
        _, p, target = best
        over.remove(p)
        target.append(p)
    return groups


def nearest_neighbour_order(places: list[Place], start: tuple[float, float] | None) -> list[Place]:
    if not places:
        return []
    remaining = places[:]
    cur = start or (remaining[0].lat, remaining[0].lng)
    out = []
    while remaining:
        nxt = min(remaining, key=lambda p: haversine_m(cur[0], cur[1], p.lat, p.lng))
        remaining.remove(nxt)
        out.append(nxt)
        cur = (nxt.lat, nxt.lng)
    return out


def _hhmm(minutes: int) -> str:
    minutes = max(0, min(minutes, 23 * 60 + 59))
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def _fmt_m(m: float) -> str:
    return f"{round(m / 10) * 10:.0f} m" if m < 1000 else f"{m / 1000:.1f} km"


class TripPlanner:
    def __init__(
        self,
        curated: list[Place],
        maps: OsmMaps | None = None,
        llm: JsonModel | None = None,
        network: TransitNetwork | None = None,
    ):
        self.curated = curated
        self.maps = maps
        self.llm = llm
        self.network = network

    def travel(self, a: tuple[float, float], b: tuple[float, float]) -> Travel:
        """Walk when close; otherwise metro/bus when it is not much slower than a taxi; otherwise taxi."""
        d = haversine_m(a[0], a[1], b[0], b[1])
        if d <= WALK_MAX_M:
            return Travel(
                mode="walk",
                distance_m=round(d),
                minutes=max(1, round(d / WALK_M_PER_MIN)),
                summary=f"Walk {_fmt_m(d)}",
            )
        road = d * ROAD_FACTOR
        taxi_min = round(road / TAXI_M_PER_MIN + TAXI_PICKUP_MIN)
        taxi = Travel(
            mode="taxi", distance_m=round(road), minutes=taxi_min, summary=f"Taxi or rickshaw, {_fmt_m(road)}"
        )
        if self.network is None:
            return taxi
        try:
            j = self.network.journey(a[0], a[1], b[0], b[1])
        except Exception:  # noqa: BLE001 - no station nearby / no route: a taxi it is
            return taxi
        rides = [leg for leg in j.legs if leg.type == "ride"]
        if not rides or j.total_minutes > taxi_min * TRANSIT_SLOWER_OK:
            return taxi
        parts = []
        for leg in rides:
            line = self.network.lines.get(leg.line_id or "")
            name = line_label(line) if line else (leg.line_name or "Bus")
            n = len(leg.stops) - 1
            parts.append(f"{name}: {leg.from_name} to {leg.to_name} ({n} stop{'' if n == 1 else 's'})")
        return Travel(
            mode="transit",
            distance_m=round(sum(leg.distance_m for leg in j.legs)),
            minutes=round(j.total_minutes),
            summary=" then ".join(parts),
            line_ids=[leg.line_id for leg in rides if leg.line_id],
        )

    @classmethod
    def load(cls, path: Path | None = None) -> TripPlanner:
        path = path or DATA_DIR / "attractions.json"
        raw = json.loads(path.read_text())["places"] if path.exists() else []
        return cls([Place(**p) for p in raw], get_maps(), get_llm(), get_network())

    async def candidates(self, req: TripRequest) -> list[Place]:
        interests = set(req.interests) or set(INTEREST_QUERIES)
        found = [p for p in self.curated if p.category == "attraction" and (set(p.tags) & interests)]
        if self.maps:
            for interest in sorted(interests):
                for city in ("Islamabad", "Rawalpindi"):
                    try:
                        raw = await self.maps.text_search(
                            f"{INTEREST_QUERIES[interest]} in {city}", max_results=10
                        )
                    except Exception as exc:
                        log.warning("trip.places_failed interest=%s error=%s", interest, exc)
                        continue
                    found += [p for r in raw if (p := _from_place(r, "attraction", [interest]))]
        uniq: dict[str, Place] = {}
        for p in sorted(found, key=score, reverse=True):
            dup = any(
                _norm(p.name) == _norm(q.name) or haversine_m(p.lat, p.lng, q.lat, q.lng) < 150
                for q in uniq.values()
            )
            if not dup and (p.user_ratings is None or p.user_ratings >= 50):
                uniq[p.id] = p
        return list(uniq.values())

    async def restaurants_near(self, lat: float, lng: float, budget: str) -> list[Place]:
        if self.maps:
            try:
                raw = await self.maps.text_search(
                    "best restaurants",
                    bias=LatLng(lat=lat, lng=lng),
                    radius_m=MEAL_RADIUS_M,
                    min_rating=MIN_RESTAURANT_RATING,
                    max_results=10,
                )
                out = [p for r in raw if (p := _from_place(r, "restaurant", ["food"]))]
                out = [
                    p
                    for p in out
                    if (p.user_ratings or 0) >= MIN_RESTAURANT_REVIEWS
                    and p.price_level in PRICE_OK[budget]
                    and haversine_m(lat, lng, p.lat, p.lng) <= MEAL_RADIUS_M * 1.5
                ]
                if out:
                    return sorted(out, key=score, reverse=True)
            except Exception as exc:
                log.warning("trip.restaurants_failed error=%s", exc)
        curated = [p for p in self.curated if p.category == "restaurant"]
        return sorted(curated, key=lambda p: haversine_m(lat, lng, p.lat, p.lng))

    async def plan(self, req: TripRequest) -> Itinerary:
        days = req.days or 1
        per_day = STOPS_PER_DAY[req.pace]
        cands = await self.candidates(req)
        notes: list[str] = []
        if not cands:
            return Itinerary(
                days=[],
                notes=["No places matched your interests. Try adding more interests."],
                generated_by="rules",
            )
        if len(cands) < days * per_day:
            notes.append("Fewer places matched than the trip length allows; some days are lighter.")
        chosen = cands[: days * per_day]
        clusters = sorted(balance(kmeans(chosen, days), per_day), key=lambda g: -len(g))
        start = (req.start_location.lat, req.start_location.lng) if req.start_location else None

        used_meals: set[str] = set()
        day_plans: list[DayPlan] = []
        for i, group in enumerate(clusters):
            ordered = nearest_neighbour_order(group[:per_day], start)
            day_plans.append(await self._schedule(req, i, ordered, used_meals))

        itinerary = Itinerary(days=day_plans, notes=notes, generated_by="rules")
        if self.llm:
            try:
                itinerary = await self._polish(itinerary, req)
            except Exception as exc:
                log.warning("trip.llm_polish_failed error=%s", exc)
        return itinerary

    def _timed_stops(
        self, req: TripRequest, ordered: list[Place]
    ) -> tuple[list[Stop], str | None, int, float]:
        """Clock the day: travel to each stop, visit it, and fit lunch in once it is past 12:30.
        Returns (stops, lunch time, end of the last visit in minutes, km travelled)."""
        h, m = DAY_START[req.pace]
        clock = h * 60 + m
        here = (req.start_location.lat, req.start_location.lng) if req.start_location else None
        stops: list[Stop] = []
        lunch_at: str | None = None
        km = 0.0
        for p in ordered:
            travel = self.travel(here, (p.lat, p.lng)) if here else None
            if travel:
                clock += travel.minutes
                km += travel.distance_m / 1000
            stops.append(Stop(time=_hhmm(clock), place=p, duration_min=p.visit_min, travel=travel))
            clock += p.visit_min
            here = (p.lat, p.lng)
            if lunch_at is None and clock >= LUNCH_FROM and p is not ordered[-1]:
                lunch_at = _hhmm(clock)
                clock += MEAL_MIN
        if lunch_at is None and ordered:
            lunch_at = _hhmm(max(clock, LUNCH_FROM))
            if clock >= LUNCH_FROM:
                clock += MEAL_MIN
        return stops, lunch_at, clock, round(km, 1)

    async def _schedule(
        self, req: TripRequest, i: int, ordered: list[Place], used_meals: set[str]
    ) -> DayPlan:
        stops, lunch_time, end, km = self._timed_stops(req, ordered)
        lunch = dinner = None
        if ordered:
            clat = sum(p.lat for p in ordered) / len(ordered)
            clng = sum(p.lng for p in ordered) / len(ordered)
            options = [
                r for r in await self.restaurants_near(clat, clng, req.budget) if r.id not in used_meals
            ]
            if options:
                lunch = options[0]
                used_meals.add(lunch.id)
            if len(options) > 1:
                dinner = options[1]
                used_meals.add(dinner.id)
        area = ordered[0].name if ordered else "Free day"
        return DayPlan(
            day=i + 1,
            date=req.start_date + timedelta(days=i),
            area=area,
            stops=stops,
            lunch=lunch,
            dinner=dinner,
            lunch_time=lunch_time if lunch else None,
            dinner_time=_hhmm(max(DINNER_AT, end + 30)) if dinner else None,
            end_time=_hhmm(end) if ordered else None,
            total_km=km,
        )

    async def _polish(self, it: Itinerary, req: TripRequest) -> Itinerary:
        compact = [
            {
                "day": d.day,
                "stops": [
                    {"place_id": s.place.id, "name": s.place.name, "tags": s.place.tags} for s in d.stops
                ],
            }
            for d in it.days
        ]
        prompt = (
            "You are a local tour guide for Islamabad and Rawalpindi. For each day below, return the best visiting "
            "order (use ONLY the given place_id values, each exactly once), a short area_name for the day, one "
            "practical note per stop (timing, dress code, what to try), and up to 4 overall tips. "
            f"Traveller interests: {req.interests or 'general'}, budget: {req.budget}, pace: {req.pace}.\n"
            f"{json.dumps(compact, ensure_ascii=False)}"
        )
        edit: _PlanEdit = await self.llm.generate_json(prompt, _PlanEdit)  # type: ignore[union-attr]
        by_day = {e.day: e for e in edit.days}
        new_days = []
        for d in it.days:
            e = by_day.get(d.day)
            if e is None:
                new_days.append(d)
                continue
            ids = [s.place.id for s in d.stops]
            order = e.order if sorted(e.order) == sorted(ids) else ids  # reject invented/missing ids
            places = {s.place.id: s.place for s in d.stops}
            note_map = {n.place_id: n.note for n in e.notes if n.place_id in places}
            timed, lunch_time, end, km = self._timed_stops(req, [places[i] for i in order])
            stops = [s.model_copy(update={"note": note_map.get(s.place.id, "")[:300]}) for s in timed]
            new_days.append(
                d.model_copy(
                    update={
                        "stops": stops,
                        "area": e.area_name[:60] or d.area,
                        "lunch_time": lunch_time if d.lunch else None,
                        "dinner_time": _hhmm(max(DINNER_AT, end + 30)) if d.dinner else None,
                        "end_time": _hhmm(end),
                        "total_km": km,
                    }
                )
            )
        return Itinerary(
            days=new_days, notes=it.notes + [t[:200] for t in edit.tips[:4]], generated_by="gemini"
        )


@lru_cache
def get_trip_planner() -> TripPlanner:
    return TripPlanner.load()
