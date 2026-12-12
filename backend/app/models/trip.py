from datetime import date
from typing import Literal

from pydantic import BaseModel, Field, model_validator

from app.core.geo import LatLng

Interest = Literal["history", "nature", "food", "shopping", "religious", "family", "culture"]
MAX_TRIP_DAYS = 10


class TripRequest(BaseModel):
    start_date: date
    end_date: date
    days: int | None = None
    interests: list[Interest] = []
    budget: Literal["low", "mid", "high"] = "mid"
    pace: Literal["relaxed", "normal", "packed"] = "normal"
    start_location: LatLng | None = None

    @model_validator(mode="after")
    def _check_days(self) -> "TripRequest":
        if self.end_date < self.start_date:
            raise ValueError("end_date must be on or after start_date")
        n = (self.end_date - self.start_date).days + 1
        if n > MAX_TRIP_DAYS:
            raise ValueError(f"trips are limited to {MAX_TRIP_DAYS} days")
        if self.days is not None and self.days != n:
            raise ValueError(f"days={self.days} does not match the dates ({n} days)")
        self.days = n
        return self


class Place(BaseModel):
    id: str
    name: str
    lat: float
    lng: float
    category: Literal["attraction", "restaurant"]
    rating: float | None = None
    user_ratings: int | None = None
    price_level: str | None = None
    address: str | None = None
    tags: list[str] = []
    visit_min: int = 90


class Travel(BaseModel):
    """How to get to a stop from the previous one (or from the start point)."""

    mode: Literal["walk", "taxi", "transit"]
    distance_m: int
    minutes: int
    summary: str  # e.g. "Walk 600 m" or "Red Line: Faizabad to PIMS (6 stops)"
    line_ids: list[str] = []


class Stop(BaseModel):
    time: str
    place: Place
    duration_min: int
    note: str = ""
    travel: Travel | None = None


class DayPlan(BaseModel):
    day: int
    date: date
    area: str
    stops: list[Stop]
    lunch: Place | None = None
    dinner: Place | None = None
    lunch_time: str | None = None
    dinner_time: str | None = None
    end_time: str | None = None
    total_km: float = 0


class Itinerary(BaseModel):
    days: list[DayPlan]
    notes: list[str] = Field(default_factory=list)
    generated_by: Literal["gemini", "rules"]
