from datetime import UTC, datetime, timedelta

from sqlmodel import Session, select

from app.core.db import utcnow
from app.core.errors import NotFoundError
from app.core.geo import haversine_m
from app.models.incident import (
    CLEAR_DOWNVOTES,
    STILL_THERE_EXTEND,
    Incident,
    IncidentVoter,
)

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
    dup.expires_at = max(_aware(dup.expires_at), _aware(incoming.expires_at))
    if not dup.source_url and incoming.source_url:
        dup.source_url = incoming.source_url
    dup.updated_at = utcnow()
    session.add(dup)
    session.commit()
    session.refresh(dup)
    return dup, False


def voter_action(session: Session, incident_id: int, voter: str | None) -> str | None:
    if not voter:
        return None
    row = session.get(IncidentVoter, (incident_id, voter))
    return row.action if row else None


def record_voter(session: Session, incident_id: int, voter: str | None, action: str) -> None:
    if not voter:
        return
    row = session.get(IncidentVoter, (incident_id, voter))
    if row is None:
        session.add(IncidentVoter(incident_id=incident_id, voter=voter, action=action))
    else:
        row.action = action
        session.add(row)
    session.commit()


def vote(session: Session, incident_id: int, *, up: bool, voter: str | None = None) -> Incident:
    """Count a "still there" (up) or "cleared" (down) vote. Each voter counts once per incident: voting the same way
    again changes nothing, voting the other way moves their vote. The person who reported it cannot confirm it.
    Enough "cleared" votes take the alert down; a "still there" vote keeps it up a while longer."""
    incident = get(session, incident_id)
    previous = voter_action(session, incident_id, voter)
    action = "up" if up else "down"
    if previous == action or (previous == "report" and up):
        return incident
    if previous == "up":
        incident.upvotes = max(0, incident.upvotes - 1)
    elif previous == "down":
        incident.downvotes = max(0, incident.downvotes - 1)
    now = utcnow()
    if up:
        incident.upvotes += 1
        incident.expires_at = max(_aware(incident.expires_at), now + STILL_THERE_EXTEND)
    else:
        incident.downvotes += 1
        if incident.downvotes >= CLEAR_DOWNVOTES and incident.downvotes > incident.upvotes:
            incident.expires_at = now
    incident.updated_at = now
    session.add(incident)
    session.commit()
    record_voter(session, incident_id, voter, action)
    session.refresh(incident)
    return incident


def _aware(dt: datetime) -> datetime:
    """SQLite hands datetimes back without a timezone; they are stored as UTC."""
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)
