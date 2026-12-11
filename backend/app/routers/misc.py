"""Health, device registration, Places proxy, offline layers, opt-in WhatsApp webhooks."""

import logging

from fastapi import APIRouter, BackgroundTasks, Depends, Form, Query, Request
from fastapi.responses import PlainTextResponse, Response
from sqlmodel import Session, select

from app.core.config import get_settings
from app.core.db import get_session, utcnow
from app.core.errors import AppError, NotConfiguredError
from app.core.geo import LatLng
from app.ingest.pipeline import IngestPipeline, get_pipeline
from app.ingest.sources import RawItem
from app.models.device import Device, DeviceIn
from app.repositories import incidents as incident_repo
from app.routers.transit import transit_geojson
from app.services.osm_maps import OsmMaps, get_maps
from app.services.transit_graph import TransitNetwork, get_network
from app.services.trip_planner import TripPlanner, get_trip_planner

log = logging.getLogger(__name__)
router = APIRouter()
MAX_FORWARD_CHARS = 1500


@router.get("/health", tags=["meta"])
def health() -> dict:
    s = get_settings()
    return {
        "status": "ok",
        "maps_provider": "osm",
        "gemini": bool(s.gemini_api_key),
    }


@router.post("/devices", status_code=201, tags=["meta"])
def register_device(body: DeviceIn, session: Session = Depends(get_session)) -> dict:
    if not session.exec(select(Device).where(Device.token == body.token)).first():
        session.add(Device(token=body.token))
        session.commit()
    return {"registered": True}


# ---- Places proxy (keeps the server key off devices) ----------------------
def _maps(maps: OsmMaps | None = Depends(get_maps)) -> OsmMaps:
    if maps is None:
        raise NotConfiguredError("Maps service")
    return maps


@router.get("/places/autocomplete", tags=["places"])
async def autocomplete(
    q: str = Query(min_length=2, max_length=100),
    lat: float | None = None,
    lng: float | None = None,
    maps: OsmMaps = Depends(_maps),
) -> list[dict]:
    bias = LatLng(lat=lat, lng=lng) if lat is not None and lng is not None else None
    return await maps.autocomplete(q, bias)


@router.get("/places/{place_id}", tags=["places"])
async def place(place_id: str, maps: OsmMaps = Depends(_maps)) -> dict:
    return await maps.place_location(place_id)


# ---- Offline layers --------------------------------------------------------
@router.get("/offline/layers", tags=["offline"])
def offline_layers(
    types: str = "transit,incidents,attractions",
    net: TransitNetwork = Depends(get_network),
    planner: TripPlanner = Depends(get_trip_planner),
    session: Session = Depends(get_session),
) -> dict:
    wanted = {t.strip() for t in types.split(",") if t.strip()}
    out: dict = {"generated_at": utcnow().isoformat()}
    if "transit" in wanted:
        out["transit"] = transit_geojson(net)
    if "incidents" in wanted:
        out["incidents"] = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "geometry": {"type": "Point", "coordinates": [i.lng, i.lat]},
                    "properties": {"id": i.id, "kind": i.kind, "severity": i.severity, "title": i.title},
                }
                for i in incident_repo.list_active(session)
            ],
        }
    if "attractions" in wanted:
        out["attractions"] = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "geometry": {"type": "Point", "coordinates": [p.lng, p.lat]},
                    "properties": {"id": p.id, "name": p.name, "category": p.category, "tags": p.tags},
                }
                for p in planner.curated
            ],
        }
    return out


# ---- Opt-in WhatsApp forward bot ------------------------------------------
# People deliberately forward an alert to the bot's number. Only the message text is kept; sender numbers are
# never stored or logged.
async def _ingest_forwards(pipeline: IngestPipeline, texts: list[str]) -> None:
    items = [RawItem(text=t[:MAX_FORWARD_CHARS], source="whatsapp") for t in texts if t.strip()]
    if items:
        new, merged = await pipeline.process_items(items)
        log.info("whatsapp.forwards items=%d new=%d merged=%d", len(items), len(new), merged)


@router.get("/webhooks/whatsapp", tags=["webhooks"])
def whatsapp_verify(
    mode: str = Query("", alias="hub.mode"),
    token: str = Query("", alias="hub.verify_token"),
    challenge: str = Query("", alias="hub.challenge"),
) -> PlainTextResponse:
    expected = get_settings().whatsapp_verify_token
    if mode == "subscribe" and expected and token == expected:
        return PlainTextResponse(challenge)
    raise AppError("forbidden", "verification failed", 403)


@router.post("/webhooks/whatsapp", tags=["webhooks"])
async def whatsapp_meta(
    request: Request, background: BackgroundTasks, pipeline: IngestPipeline = Depends(get_pipeline)
) -> dict:
    payload = await request.json()
    texts = [
        msg.get("text", {}).get("body", "")
        for entry in payload.get("entry", [])
        for change in entry.get("changes", [])
        for msg in change.get("value", {}).get("messages", [])
        if msg.get("type") == "text"
    ]
    background.add_task(_ingest_forwards, pipeline, texts)
    return {"received": len(texts)}


@router.post("/webhooks/twilio-whatsapp", tags=["webhooks"])
async def whatsapp_twilio(
    background: BackgroundTasks,
    Body: str = Form(""),
    pipeline: IngestPipeline = Depends(get_pipeline),  # noqa: N803
) -> Response:
    background.add_task(_ingest_forwards, pipeline, [Body])
    twiml = "<Response><Message>Shukriya! We'll verify this and alert nearby users.</Message></Response>"
    return Response(content=twiml, media_type="application/xml")
