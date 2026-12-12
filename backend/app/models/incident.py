from datetime import datetime, timedelta
from typing import Literal

from pydantic import BaseModel
from pydantic import Field as PField
from sqlmodel import Field, SQLModel

from app.core.db import utcnow

Kind = Literal["closure", "accident", "vip_movement", "protest", "construction", "flooding", "other"]
Severity = Literal["low", "medium", "high"]
Source = Literal["rss", "instagram", "whatsapp", "crowd"]

DEFAULT_TTL_MIN: dict[str, int] = {
    "closure": 360,
    "accident": 120,
    "vip_movement": 60,
    "protest": 360,
    "construction": 1440,
    "flooding": 240,
    "other": 120,
}
CONFIRM_CONFIDENCE = 0.6
CONFIRM_UPVOTES = 2
# "Cleared" votes that outnumber "still there" this many times take the alert down.
CLEAR_DOWNVOTES = 3
# A "still there" vote keeps the alert up at least this long from now.
STILL_THERE_EXTEND = timedelta(minutes=30)


def default_expiry(kind: str, duration_min: int | None = None) -> datetime:
    minutes = duration_min if duration_min and 15 <= duration_min <= 2880 else DEFAULT_TTL_MIN.get(kind, 120)
    return utcnow() + timedelta(minutes=minutes)


class Incident(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    kind: str = Field(index=True)
    severity: str
    title: str
    summary: str = ""
    area_name: str = ""
    lat: float
    lng: float
    radius_m: int = 300
    source: str
    source_url: str | None = None
    confidence: float = 0.5
    reports: int = 1
    upvotes: int = 0
    downvotes: int = 0
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)
    expires_at: datetime = Field(index=True)

    @property
    def confirmed(self) -> bool:
        disputed = self.downvotes >= 3 and self.downvotes > self.upvotes
        return not disputed and (self.confidence >= CONFIRM_CONFIDENCE or self.upvotes >= CONFIRM_UPVOTES)


class IncidentVoter(SQLModel, table=True):
    """One row per person per incident (a random id the app keeps on the device), so nobody counts twice:
    not by voting again, and not by re-reporting their own report."""

    incident_id: int = Field(primary_key=True, foreign_key="incident.id")
    voter: str = Field(primary_key=True, max_length=64)
    action: str  # "report" | "up" | "down"
    created_at: datetime = Field(default_factory=utcnow)


class ProcessedItem(SQLModel, table=True):
    """Idempotency: hash of every raw item already sent through the pipeline."""

    key: str = Field(primary_key=True)
    created_at: datetime = Field(default_factory=utcnow)


class IncidentOut(BaseModel):
    id: int
    kind: str
    severity: str
    title: str
    summary: str
    area_name: str
    lat: float
    lng: float
    radius_m: int
    source: str
    source_url: str | None
    confidence: float
    reports: int
    upvotes: int
    downvotes: int
    created_at: datetime
    expires_at: datetime
    confirmed: bool

    @classmethod
    def of(cls, i: Incident) -> "IncidentOut":
        return cls(**i.model_dump(), confirmed=i.confirmed)


class CrowdReport(BaseModel):
    lat: float = PField(ge=-90, le=90)
    lng: float = PField(ge=-180, le=180)
    kind: Kind
    note: str = PField(default="", max_length=280)
    reporter: str | None = PField(default=None, max_length=64)


class VoteIn(BaseModel):
    up: bool
    voter: str | None = PField(default=None, max_length=64)
