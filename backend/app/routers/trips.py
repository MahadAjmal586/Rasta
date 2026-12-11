from fastapi import APIRouter, Depends

from app.models.trip import Itinerary, TripRequest
from app.services.trip_planner import TripPlanner, get_trip_planner

router = APIRouter(prefix="/trips", tags=["trips"])


@router.post("/plan", response_model=Itinerary)
async def plan_trip(body: TripRequest, planner: TripPlanner = Depends(get_trip_planner)) -> Itinerary:
    return await planner.plan(body)
