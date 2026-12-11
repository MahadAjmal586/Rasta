from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlmodel import Session

from app.core.db import get_session
from app.core.errors import AppError, NotConfiguredError
from app.core.geo import LatLng, in_service_area
from app.models.transit import Journey
from app.repositories import incidents as incident_repo
from app.services.osm_maps import OsmMaps, get_maps
from app.services.reroute import DrivePlan, plan_drive
from app.services.transit_graph import Avoid, TransitNetwork, get_network

router = APIRouter(prefix="/routes", tags=["routes"])


class RouteIn(BaseModel):
    origin: LatLng
    destination: LatLng


def _check_area(body: RouteIn) -> None:
    for p in (body.origin, body.destination):
        if not in_service_area(p.lat, p.lng):
            raise AppError("out_of_area", "Routing is available within Islamabad and Rawalpindi only", 422)


@router.post("/drive", response_model=DrivePlan)
async def drive(
    body: RouteIn,
    session: Session = Depends(get_session),
    maps: OsmMaps | None = Depends(get_maps),
) -> DrivePlan:
    _check_area(body)
    if maps is None:
        raise NotConfiguredError("Maps service")
    return await plan_drive(maps, body.origin, body.destination, incident_repo.list_active(session))


@router.post("/transit", response_model=Journey)
def transit(
    body: RouteIn,
    session: Session = Depends(get_session),
    net: TransitNetwork = Depends(get_network),
) -> Journey:
    _check_area(body)
    avoid = [
        Avoid(i.lat, i.lng, i.radius_m, i.area_name)
        for i in incident_repo.list_active(session)
        if i.kind in ("closure", "protest", "flooding")
    ]
    return net.journey(
        body.origin.lat, body.origin.lng, body.destination.lat, body.destination.lng, avoid=avoid
    )
