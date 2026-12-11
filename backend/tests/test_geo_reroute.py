import pytest

from app.core.geo import LatLng, distance_to_polyline_m, haversine_m, in_service_area, offset_point
from app.services.osm_maps import RouteOption
from app.services.reroute import blocking_incidents, detour_points, plan_drive
from tests.conftest import make_incident

FAIZABAD = (33.6613, 73.0833)
# straight-ish line Saddar -> Faizabad -> Zero Point
THROUGH_FAIZABAD = [(33.5938, 73.0562), (33.6613, 73.0833), (33.6943, 73.0654)]
# western route via IJP road, ~2 km from Faizabad
AVOIDS_FAIZABAD = [(33.5938, 73.0562), (33.6362, 73.0340), (33.6943, 73.0654)]


def route(i: int, path, minutes: int, via=False) -> RouteOption:
    return RouteOption(
        index=i,
        description=f"r{i}",
        duration_s=minutes * 60,
        distance_m=10000,
        encoded_polyline="",
        path=path,
        via_detour=via,
    )


class FakeMaps:
    def __init__(self, routes, detours=None):
        self.routes, self.detours, self.via_calls = routes, detours or [], []

    async def compute_routes(self, origin, destination, *, alternatives=True, via=None):
        if via:
            self.via_calls.append(via)
            return self.detours[:1] if self.detours else []
        return self.routes


def test_haversine_and_offset_roundtrip():
    lat, lng = offset_point(33.7, 73.05, 90, 1500)
    assert haversine_m(33.7, 73.05, lat, lng) == pytest.approx(1500, rel=0.01)


def test_distance_to_polyline():
    assert distance_to_polyline_m(FAIZABAD, THROUGH_FAIZABAD) < 5
    assert distance_to_polyline_m(FAIZABAD, AVOIDS_FAIZABAD) > 1500


def test_service_area():
    assert in_service_area(33.68, 73.05)
    assert not in_service_area(31.52, 74.35)  # Lahore


def test_blocking_incidents_ignores_non_blocking_kinds():
    closure = make_incident(id=1)
    works = make_incident(id=2, kind="construction")
    assert [i.id for i in blocking_incidents(THROUGH_FAIZABAD, [closure, works])] == [1]


def test_detour_points_are_either_side():
    pts = detour_points(LatLng(lat=33.59, lng=73.05), LatLng(lat=33.70, lng=73.06), make_incident(), 1500)
    assert len(pts) == 2
    for p in pts:
        assert haversine_m(p.lat, p.lng, *FAIZABAD) == pytest.approx(1500, rel=0.02)


async def test_clear_route_kept():
    maps = FakeMaps([route(0, AVOIDS_FAIZABAD, 20)])
    plan = await plan_drive(
        maps, LatLng(lat=33.59, lng=73.05), LatLng(lat=33.69, lng=73.06), [make_incident(id=1)]
    )
    assert plan.primary.index == 0 and not plan.rerouted and plan.blocked_by == []


async def test_blocked_fastest_switches_to_alternative():
    maps = FakeMaps([route(0, THROUGH_FAIZABAD, 18), route(1, AVOIDS_FAIZABAD, 25)])
    plan = await plan_drive(
        maps, LatLng(lat=33.59, lng=73.05), LatLng(lat=33.69, lng=73.06), [make_incident(id=1)]
    )
    assert plan.rerouted and plan.primary.index == 1
    assert [b.id for b in plan.blocked_by] == [1]
    assert "+7 min" in plan.reason


async def test_all_blocked_uses_detour_via_point():
    maps = FakeMaps([route(0, THROUGH_FAIZABAD, 18)], detours=[route(0, AVOIDS_FAIZABAD, 30, via=True)])
    plan = await plan_drive(
        maps, LatLng(lat=33.59, lng=73.05), LatLng(lat=33.69, lng=73.06), [make_incident(id=1)]
    )
    assert plan.rerouted and plan.primary.via_detour
    assert maps.via_calls


async def test_no_clear_route_reports_delay():
    maps = FakeMaps([route(0, THROUGH_FAIZABAD, 18)], detours=[route(0, THROUGH_FAIZABAD, 30, via=True)])
    plan = await plan_drive(
        maps, LatLng(lat=33.59, lng=73.05), LatLng(lat=33.69, lng=73.06), [make_incident(id=1)]
    )
    assert not plan.rerouted and plan.primary.index == 0
    assert "Expect delays" in plan.reason
