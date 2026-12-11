"""Incident-aware driving routes: detect routes that pass a blockage and find a clear alternative."""

from __future__ import annotations

import logging

from pydantic import BaseModel

from app.core.geo import LatLng, bearing_deg, distance_to_polyline_m, offset_point
from app.models.incident import Incident, IncidentOut
from app.services.osm_maps import OsmMaps, RouteOption

log = logging.getLogger(__name__)

BLOCKING_KINDS = {"closure", "accident", "vip_movement", "protest", "flooding"}
MIN_BLOCK_RADIUS_M = 300
DETOUR_DISTANCES_M = (1500, 3000)


class RouteOut(RouteOption):
    blocked_by: list[int] = []


class DrivePlan(BaseModel):
    primary: RouteOut | None
    alternatives: list[RouteOut]
    blocked_by: list[IncidentOut]
    rerouted: bool
    reason: str = ""


def blocking_incidents(path: list[tuple[float, float]], incidents: list[Incident]) -> list[Incident]:
    hits = []
    for inc in incidents:
        if inc.kind not in BLOCKING_KINDS:
            continue
        radius = max(inc.radius_m, MIN_BLOCK_RADIUS_M)
        if distance_to_polyline_m((inc.lat, inc.lng), path) <= radius:
            hits.append(inc)
    return hits


def _annotate(routes: list[RouteOption], incidents: list[Incident]) -> list[RouteOut]:
    return [
        RouteOut(
            **r.model_dump(),
            blocked_by=[i.id for i in blocking_incidents(r.path, incidents) if i.id is not None],
        )
        for r in routes
    ]


def detour_points(origin: LatLng, destination: LatLng, blocker: Incident, distance_m: float) -> list[LatLng]:
    """Two candidate via-points either side of the blockage, perpendicular to the trip direction."""
    b = bearing_deg(origin.lat, origin.lng, destination.lat, destination.lng)
    pts = [offset_point(blocker.lat, blocker.lng, (b + side) % 360, distance_m) for side in (90, 270)]
    return [LatLng(lat=lat, lng=lng) for lat, lng in pts]


async def plan_drive(
    maps: OsmMaps, origin: LatLng, destination: LatLng, incidents: list[Incident]
) -> DrivePlan:
    routes = _annotate(await maps.compute_routes(origin, destination, alternatives=True), incidents)
    by_id = {i.id: i for i in incidents}
    if not routes:
        return DrivePlan(
            primary=None, alternatives=[], blocked_by=[], rerouted=False, reason="No route found"
        )

    best = routes[0]
    if not best.blocked_by:
        return DrivePlan(primary=best, alternatives=routes[1:], blocked_by=[], rerouted=False)

    blockers = [by_id[i] for i in best.blocked_by]
    blocked_out = [IncidentOut.of(i) for i in blockers]
    where = blockers[0].area_name or blockers[0].title

    clear = sorted((r for r in routes if not r.blocked_by), key=lambda r: r.duration_s)
    if not clear:
        for dist in DETOUR_DISTANCES_M:
            for via in detour_points(origin, destination, blockers[0], dist):
                try:
                    detour = await maps.compute_routes(origin, destination, alternatives=False, via=[via])
                except Exception as exc:  # one failed detour must not sink the plan
                    log.warning("reroute.detour_failed error=%s", exc)
                    continue
                clear.extend(r for r in _annotate(detour, incidents) if not r.blocked_by)
            if clear:
                break
        clear.sort(key=lambda r: r.duration_s)

    if not clear:
        return DrivePlan(
            primary=best,
            alternatives=routes[1:],
            blocked_by=blocked_out,
            rerouted=False,
            reason=f"Every route we found passes the blockage near {where}. Expect delays.",
        )

    primary = clear[0]
    extra_min = round((primary.duration_s - best.duration_s) / 60)
    delta = f"+{extra_min} min" if extra_min > 0 else "no extra time"
    rest = [r for r in routes if r is not primary]
    log.info("reroute.done blocked=%s detour=%s extra_min=%d", where, primary.via_detour, extra_min)
    return DrivePlan(
        primary=primary,
        alternatives=rest,
        blocked_by=blocked_out,
        rerouted=True,
        reason=f"Blocked near {where}: showing an alternative ({delta})",
    )
