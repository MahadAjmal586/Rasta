from fastapi import APIRouter, Depends, Query
from sqlmodel import Session

from app.core.db import get_session
from app.models.transit import Journey, Station, TransitLine, TransitLineDetail
from app.repositories import incidents as incident_repo
from app.services.transit_graph import Avoid, TransitNetwork, get_network

router = APIRouter(prefix="/transit", tags=["transit"])
AVOID_KINDS = {"closure", "protest", "flooding"}


def transit_geojson(net: TransitNetwork) -> dict:
    features = []
    for line in net.lines.values():
        if line.path:
            coords = [[lng, lat] for lat, lng in line.path]
        else:
            coords = [[net.stations[s].lng, net.stations[s].lat] for s in line.station_ids]
        if len(coords) >= 2:
            features.append(
                {
                    "type": "Feature",
                    "geometry": {"type": "LineString", "coordinates": coords},
                    "properties": {
                        "kind": "line",
                        "id": line.id,
                        "name": line.name,
                        "mode": line.mode,
                        "color": line.color,
                        "verified": line.verified,
                        "ref": line.ref,
                        "geometry_note": "follows the roads" if line.path else "straight segments between stations",
                    },
                }
            )
    for s in net.stations.values():
        if s.line_ids:
            color = net.lines[s.line_ids[0]].color
            features.append(
                {
                    "type": "Feature",
                    "geometry": {"type": "Point", "coordinates": [s.lng, s.lat]},
                    "properties": {
                        "kind": "station",
                        "id": s.id,
                        "name": s.name,
                        "lines": s.line_ids,
                        "color": color,
                        "approximate": s.approximate,
                    },
                }
            )
    return {"type": "FeatureCollection", "features": features}


@router.get("/lines", response_model=list[TransitLine])
def list_lines(mode: str | None = None, net: TransitNetwork = Depends(get_network)) -> list[TransitLine]:
    return [line for line in net.lines.values() if mode is None or line.mode == mode]


@router.get("/lines/{line_id}", response_model=TransitLineDetail)
def get_line(line_id: str, net: TransitNetwork = Depends(get_network)) -> TransitLineDetail:
    return net.line_detail(line_id)


@router.get("/stations", response_model=list[Station])
def list_stations(net: TransitNetwork = Depends(get_network)) -> list[Station]:
    return [s for s in net.stations.values() if s.line_ids]


@router.get("/stations/nearest")
def nearest_stations(
    lat: float = Query(ge=-90, le=90),
    lng: float = Query(ge=-180, le=180),
    limit: int = Query(3, ge=1, le=10),
    net: TransitNetwork = Depends(get_network),
) -> list[dict]:
    return [{"station": s, "distance_m": round(d)} for s, d in net.nearest(lat, lng, limit=limit)]


@router.get("/journey", response_model=Journey)
def journey(
    from_lat: float,
    from_lng: float,
    to_lat: float,
    to_lng: float,
    net: TransitNetwork = Depends(get_network),
    session: Session = Depends(get_session),
) -> Journey:
    avoid = [
        Avoid(i.lat, i.lng, i.radius_m, i.area_name)
        for i in incident_repo.list_active(session)
        if i.kind in AVOID_KINDS
    ]
    return net.journey(from_lat, from_lng, to_lat, to_lng, avoid=avoid)


@router.get("/geojson")
def geojson(net: TransitNetwork = Depends(get_network)) -> dict:
    return transit_geojson(net)
