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
from app.models.trip import DayPlan, Itinerary, Place, Stop, TripRequest
from app.services.llm import JsonModel, get_llm
from app.services.osm_maps import OsmMaps, get_maps

log = logging.getLogger(__name__)

STOPS_PER_DAY = {"relaxed": 2, "normal": 3, "packed": 5}
DAY_START = {"relaxed": (10, 0), "normal": (9, 30), "packed": (8, 30)}
TRAVEL_MIN = 25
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


class TripPlanner:
    def __init__(self, curated: list[Place], maps: OsmMaps | None = None, llm: JsonModel | None = None):
        self.curated = curated
        self.maps = maps
        self.llm = llm

    @classmethod
    def load(cls, path: Path | None = None) -> TripPlanner:
        path = path or DATA_DIR / "attractions.json"
        raw = json.loads(path.read_text())["places"] if path.exists() else []
        return cls([Place(**p) for p in raw], get_maps(), get_llm())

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

    @staticmethod
    def _timed_stops(req: TripRequest, ordered: list[Place]) -> list[Stop]:
        h, m = DAY_START[req.pace]
        clock = h * 60 + m
        stops: list[Stop] = []
        for p in ordered:
            stops.append(Stop(time=f"{clock // 60:02d}:{clock % 60:02d}", place=p, duration_min=p.visit_min))
            clock += p.visit_min + TRAVEL_MIN
        return stops

    async def _schedule(
        self, req: TripRequest, i: int, ordered: list[Place], used_meals: set[str]
    ) -> DayPlan:
        stops = self._timed_stops(req, ordered)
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
            stops = [
                s.model_copy(update={"note": note_map.get(s.place.id, "")[:300]})
                for s in self._timed_stops(req, [places[i] for i in order])
            ]
            new_days.append(d.model_copy(update={"stops": stops, "area": e.area_name[:60] or d.area}))
        return Itinerary(
            days=new_days, notes=it.notes + [t[:200] for t in edit.tips[:4]], generated_by="gemini"
        )


@lru_cache
def get_trip_planner() -> TripPlanner:
    return TripPlanner.load()
