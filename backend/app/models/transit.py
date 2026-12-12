from typing import Literal

from pydantic import BaseModel

Mode = Literal["metro", "ebus", "feeder", "women_only"]


class Station(BaseModel):
    id: str
    name: str
    lat: float
    lng: float
    approximate: bool = False
    line_ids: list[str] = []


class TransitLine(BaseModel):
    id: str
    name: str
    mode: Mode
    operator: str
    color: str
    fare_pkr: int | None = None
    hours: str | None = None
    headway_min: int | None = None
    verified: bool
    stations_complete: bool
    source_url: str | None = None
    ref: str | None = None
    stops_source: str | None = None
    note: str | None = None
    station_ids: list[str]
    short_name: str = ""  # what riders call it: "Red Line", "Orange O-4", "FR-8A"
    path: list[tuple[float, float]] = []  # (lat, lng) road-following shape; empty = straight between stops
    # Where each of station_ids sits on this line's shape (lat, lng), for drawing the stop dots on the line.
    stop_points: list[tuple[float, float]] = []
    path_source: str | None = None


class TransitLineDetail(TransitLine):
    stations: list[Station]


class Leg(BaseModel):
    type: Literal["walk", "taxi", "ride"]
    line_id: str | None = None
    line_name: str | None = None
    color: str | None = None
    from_name: str
    to_name: str
    stops: list[str] = []
    path: list[tuple[float, float]] = []
    distance_m: float
    minutes: float


class Journey(BaseModel):
    legs: list[Leg]
    total_minutes: float
    transfers: int
    warnings: list[str] = []
