"""Agent tools. Each tool is a typed async function with a docstring (Gemini reads both). Tools return
small JSON-able dicts - never raw polylines - and are the agent's ONLY source of facts."""

from __future__ import annotations

from collections.abc import Callable
from datetime import date
from typing import Any

from sqlmodel import Session

from app.core.errors import AppError, NotConfiguredError
from app.core.geo import LatLng
from app.models.trip import TripRequest
from app.repositories import incidents as incident_repo
from app.services.geocode import Geocoder, normalize
from app.services.osm_maps import OsmMaps
from app.services.reroute import plan_drive
from app.services.transit_graph import Avoid, TransitNetwork
from app.services.trip_planner import TripPlanner


def build_tools(
    *,
    network: TransitNetwork,
    geocoder: Geocoder,
    session_factory: Callable[[], Session],
    maps: OsmMaps | None,
    planner: TripPlanner,
) -> list[Callable[..., Any]]:
    async def list_transit_lines(mode: str = "") -> dict:
        """List government public transport lines in Islamabad/Rawalpindi (Metrobus Red/Orange/Green/Blue lines and
        electric buses). Optional mode filter: 'metro' or 'ebus'. Lines with verified=false are not confirmed."""
        lines = [line for line in network.lines.values() if not mode or line.mode == mode]
        return {
            "lines": [
                {
                    "id": line.id,
                    "name": line.name,
                    "mode": line.mode,
                    "hours": line.hours,
                    "fare_pkr": line.fare_pkr,
                    "verified": line.verified,
                    "stations_complete": line.stations_complete,
                    "stations": [network.stations[s].name for s in line.station_ids],
                    "source": line.source_url,
                }
                for line in lines
            ]
        }

    async def find_place(query: str) -> dict:
        """Find coordinates for a place, chowk, road, sector or landmark in Islamabad/Rawalpindi by name."""
        hit = await geocoder.geocode(query)
        if hit:
            return {"name": hit.name, "lat": hit.lat, "lng": hit.lng}
        station = network.find_station(query)
        if station:
            return {"name": station.name, "lat": station.lat, "lng": station.lng}
        if maps:
            raw = await maps.text_search(query, max_results=1)
            if raw:
                loc = raw[0]["location"]
                return {
                    "name": raw[0]["displayName"]["text"],
                    "lat": loc["latitude"],
                    "lng": loc["longitude"],
                }
        return {"error": f"Could not find '{query}' in Islamabad/Rawalpindi"}

    async def find_nearest_station(lat: float, lng: float) -> dict:
        """Find the 3 nearest metro/bus stations to a coordinate, with walking distance in metres."""
        return {
            "stations": [
                {"name": s.name, "lines": [network.lines[i].name for i in s.line_ids], "distance_m": round(d)}
                for s, d in network.nearest(lat, lng, limit=3)
            ]
        }

    def _avoid() -> list[Avoid]:
        with session_factory() as session:
            return [
                Avoid(i.lat, i.lng, i.radius_m, i.area_name)
                for i in incident_repo.list_active(session)
                if i.kind in ("closure", "protest", "flooding")
            ]

    async def plan_transit_journey(from_lat: float, from_lng: float, to_lat: float, to_lng: float) -> dict:
        """Plan a public-transport journey (walk + metro/bus legs) between two coordinates, avoiding active closures."""
        j = network.journey(from_lat, from_lng, to_lat, to_lng, avoid=_avoid())
        return {
            "total_minutes": j.total_minutes,
            "transfers": j.transfers,
            "warnings": j.warnings,
            "legs": [
                {
                    "type": leg.type,
                    "line": leg.line_name,
                    "from": leg.from_name,
                    "to": leg.to_name,
                    "stops": len(leg.stops),
                    "minutes": leg.minutes,
                    "distance_m": leg.distance_m,
                }
                for leg in j.legs
            ],
        }

    async def get_active_incidents(area: str = "") -> dict:
        """Get current road closures, accidents, VIP movements and protests in Islamabad/Rawalpindi.
        Optional area filter (e.g. 'Faizabad')."""
        with session_factory() as session:
            rows = incident_repo.list_active(session)
        if area:
            key = normalize(area)
            rows = [r for r in rows if key in normalize(r.area_name) or key in normalize(r.title)]
        return {
            "incidents": [
                {
                    "kind": r.kind,
                    "severity": r.severity,
                    "title": r.title,
                    "area": r.area_name,
                    "summary": r.summary,
                    "source": r.source,
                    "source_url": r.source_url,
                    "reported_at": r.created_at.isoformat(),
                }
                for r in rows[:15]
            ]
        }

    async def plan_drive_route(from_lat: float, from_lng: float, to_lat: float, to_lng: float) -> dict:
        """Plan a driving route. Automatically avoids reported blockages and explains any reroute. Travel times
        are typical road speeds (no live traffic)."""
        if maps is None:
            raise NotConfiguredError("Maps service")
        with session_factory() as session:
            incidents = incident_repo.list_active(session)
        plan = await plan_drive(
            maps, LatLng(lat=from_lat, lng=from_lng), LatLng(lat=to_lat, lng=to_lng), incidents
        )
        p = plan.primary
        return {
            "rerouted": plan.rerouted,
            "reason": plan.reason,
            "route": None
            if p is None
            else {
                "via": p.description,
                "minutes": round(p.duration_s / 60),
                "km": round(p.distance_m / 1000, 1),
            },
            "blocked_by": [b.title for b in plan.blocked_by],
        }

    async def search_places(query: str) -> dict:
        """Search restaurants, attractions or any business in Islamabad/Rawalpindi by name or type
        (OpenStreetMap). Ratings are not available."""
        if maps is None:
            raise NotConfiguredError("Maps service")
        raw = await maps.text_search(query, max_results=8)
        return {
            "places": [
                {
                    "name": r.get("displayName", {}).get("text"),
                    "rating": r.get("rating"),
                    "reviews": r.get("userRatingCount"),
                    "address": r.get("formattedAddress"),
                }
                for r in raw
            ]
        }

    async def plan_trip(
        start_date: str, end_date: str, interests: list[str], budget: str = "mid", pace: str = "normal"
    ) -> dict:
        """Plan a sightseeing itinerary. Dates are YYYY-MM-DD. interests: any of history, nature, food, shopping,
        religious, family, culture. budget: low|mid|high. pace: relaxed|normal|packed."""
        req = TripRequest(
            start_date=date.fromisoformat(start_date),
            end_date=date.fromisoformat(end_date),
            interests=interests,
            budget=budget,
            pace=pace,
        )  # type: ignore[arg-type]
        it = await planner.plan(req)
        return {
            "days": [
                {
                    "day": d.day,
                    "date": d.date.isoformat(),
                    "area": d.area,
                    "stops": [
                        f"{s.time} {s.place.name}" + (f" - {s.note}" if s.note else "") for s in d.stops
                    ],
                    "lunch": d.lunch.name if d.lunch else None,
                    "dinner": d.dinner.name if d.dinner else None,
                }
                for d in it.days
            ],
            "tips": it.notes,
        }

    return [
        list_transit_lines,
        find_place,
        find_nearest_station,
        plan_transit_journey,
        get_active_incidents,
        plan_drive_route,
        search_places,
        plan_trip,
    ]


async def call_tool(registry: dict[str, Callable[..., Any]], name: str, args: dict[str, Any]) -> Any:
    fn = registry.get(name)
    if fn is None:
        return {"error": f"unknown tool {name}"}
    try:
        return await fn(**args)
    except AppError as exc:
        return {"error": exc.message}
    except (TypeError, ValueError) as exc:
        return {"error": f"bad arguments: {exc}"}
