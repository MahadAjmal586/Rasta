from datetime import datetime, timedelta

from sqlmodel import Session, select

from app.core.db import utcnow
from app.core.errors import NotFoundError
from app.core.geo import haversine_m
from app.models.incident import Incident

SEVERITY_RANK = {"low": 0, "medium": 1, "high": 2}
DEDUPE_RADIUS_M = 500
DEDUPE_WINDOW = timedelta(hours=2)


def list_active(
    session: Session, *, now: datetime | None = None, include_unconfirmed: bool = False
) -> list[Incident]:
    now = now or utcnow()
    rows = session.exec(
        select(Incident).where(Incident.expires_at > now).order_by(Incident.created_at.desc())  # type: ignore[attr-defined]
    ).all()
    return [r for r in rows if include_unconfirmed or r.confirmed]


def get(session: Session, incident_id: int) -> Incident:
    incident = session.get(Incident, incident_id)
    if incident is None:
        raise NotFoundError(f"incident {incident_id} not found")
    return incident


def find_duplicate(
    session: Session, *, kind: str, lat: float, lng: float, now: datetime | None = None
) -> Incident | None:
    now = now or utcnow()
    candidates = session.exec(
        select(Incident).where(
            Incident.kind == kind,
            Incident.expires_at > now,
            Incident.created_at > now - DEDUPE_WINDOW,
        )
    ).all()
    near = [(haversine_m(lat, lng, c.lat, c.lng), c) for c in candidates]
    near = [(d, c) for d, c in near if d <= DEDUPE_RADIUS_M]
    return min(near, key=lambda t: t[0])[1] if near else None


def upsert(session: Session, incoming: Incident) -> tuple[Incident, bool]:
    """Insert a new incident, or merge it into an existing nearby one of the same kind. Returns (incident, created)."""
    dup = find_duplicate(session, kind=incoming.kind, lat=incoming.lat, lng=incoming.lng)
    if dup is None:
        session.add(incoming)
        session.commit()
        session.refresh(incoming)
        return incoming, True
    dup.reports += 1
    dup.confidence = min(0.99, max(dup.confidence, incoming.confidence) + 0.15)
    if SEVERITY_RANK.get(incoming.severity, 0) > SEVERITY_RANK.get(dup.severity, 0):
        dup.severity = incoming.severity
    dup.expires_at = max(dup.expires_at, incoming.expires_at)
    if not dup.source_url and incoming.source_url:
        dup.source_url = incoming.source_url
    dup.updated_at = utcnow()
    session.add(dup)
    session.commit()
    session.refresh(dup)
    return dup, False


def vote(session: Session, incident_id: int, *, up: bool) -> Incident:
    incident = get(session, incident_id)
    if up:
        incident.upvotes += 1
    else:
        incident.downvotes += 1
    incident.updated_at = utcnow()
    session.add(incident)
    session.commit()
    session.refresh(incident)
    return incident
