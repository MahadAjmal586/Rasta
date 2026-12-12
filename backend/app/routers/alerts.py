import asyncio
import json

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from sqlmodel import Session

from app.core.db import get_session
from app.core.errors import AppError
from app.core.geo import in_service_area
from app.ingest.notifier import Notifier
from app.ingest.pipeline import IngestPipeline, get_notifier, get_pipeline
from app.models.incident import CrowdReport, Incident, IncidentOut, VoteIn, default_expiry
from app.repositories import incidents as repo
from app.services.transit_graph import TransitNetwork, get_network

router = APIRouter(tags=["alerts"])
CROWD_CONFIDENCE = 0.4
KIND_LABEL = {
    "closure": "Road closure",
    "accident": "Accident",
    "vip_movement": "VIP movement",
    "protest": "Protest",
    "construction": "Construction",
    "flooding": "Flooding",
    "other": "Disruption",
}
SSE_PING_S = 15


@router.get("/alerts", response_model=list[IncidentOut])
def list_alerts(
    include_unconfirmed: bool = False, session: Session = Depends(get_session)
) -> list[IncidentOut]:
    return [IncidentOut.of(i) for i in repo.list_active(session, include_unconfirmed=include_unconfirmed)]


@router.get("/alerts/stream")
async def stream_alerts(request: Request, notifier: Notifier = Depends(get_notifier)) -> StreamingResponse:
    queue = notifier.subscribe()

    async def events():
        try:
            yield ": connected\n\n"
            while not await request.is_disconnected():
                try:
                    incident = await asyncio.wait_for(queue.get(), timeout=SSE_PING_S)
                except TimeoutError:
                    yield ": ping\n\n"
                    continue
                yield f"event: incident\ndata: {incident.model_dump_json()}\n\n"
        finally:
            notifier.unsubscribe(queue)

    return StreamingResponse(events(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


@router.post("/alerts/report", response_model=IncidentOut, status_code=201)
async def report(
    body: CrowdReport,
    session: Session = Depends(get_session),
    net: TransitNetwork = Depends(get_network),
    notifier: Notifier = Depends(get_notifier),
) -> IncidentOut:
    if not in_service_area(body.lat, body.lng):
        raise AppError("out_of_area", "Reports are only accepted for Islamabad and Rawalpindi", 422)
    dup = repo.find_duplicate(session, kind=body.kind, lat=body.lat, lng=body.lng)
    if dup is not None and dup.id is not None and repo.voter_action(session, dup.id, body.reporter):
        return IncidentOut.of(dup)  # same person again: one report per person
    near = net.nearest(body.lat, body.lng, limit=1, max_m=2000)
    area = near[0][0].name if near else "reported location"
    incident = Incident(
        kind=body.kind,
        severity="high" if body.kind in ("closure", "accident", "protest") else "medium",
        title=f"{KIND_LABEL[body.kind]} near {area}",
        summary=body.note.strip(),
        area_name=area,
        lat=body.lat,
        lng=body.lng,
        source="crowd",
        confidence=CROWD_CONFIDENCE,
        expires_at=default_expiry(body.kind),
    )
    saved, _ = repo.upsert(session, incident)
    out = IncidentOut.of(saved)
    repo.record_voter(session, out.id, body.reporter, "report")
    await notifier.publish(out)
    return out


@router.post("/alerts/{incident_id}/vote", response_model=IncidentOut)
async def vote(
    incident_id: int,
    body: VoteIn,
    session: Session = Depends(get_session),
    notifier: Notifier = Depends(get_notifier),
) -> IncidentOut:
    before = repo.get(session, incident_id).confirmed
    out = IncidentOut.of(repo.vote(session, incident_id, up=body.up, voter=body.voter))
    if out.confirmed and not before:
        await notifier.publish(out)
    return out


@router.post("/ingest/run")
async def run_ingest(pipeline: IngestPipeline = Depends(get_pipeline)) -> dict:
    """Manual trigger (demo / cron). The scheduler also runs this every few minutes."""
    return await pipeline.run_once()


def sse(event: dict) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
