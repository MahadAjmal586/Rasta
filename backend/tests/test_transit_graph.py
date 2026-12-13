import pytest

from app.models.transit import Station, TransitLine
from app.services.transit_graph import Avoid, TransitNetwork


def line(id_, stations, verified=True, headway=4):
    return TransitLine(
        id=id_,
        name=id_.upper(),
        mode="metro",
        operator="x",
        color="#000",
        verified=verified,
        stations_complete=True,
        station_ids=stations,
        headway_min=headway,
    )


@pytest.fixture
def net():
    # A: a1-a2-a3 going north; B: b1-a3x-b3 going east; a3 and a3x are 100 m apart (walk transfer)
    st = {
        "a1": Station(id="a1", name="A1", lat=33.60, lng=73.00, line_ids=["a"]),
        "a2": Station(id="a2", name="A2", lat=33.62, lng=73.00, line_ids=["a"]),
        "a3": Station(id="a3", name="A3", lat=33.64, lng=73.00, line_ids=["a"]),
        "a3x": Station(id="a3x", name="A3X", lat=33.6409, lng=73.0, line_ids=["b"]),
        "b3": Station(id="b3", name="B3", lat=33.6409, lng=73.04, line_ids=["b"]),
    }
    return TransitNetwork([line("a", ["a1", "a2", "a3"]), line("b", ["a3x", "b3"])], st)


def test_single_line(net):
    j = net.journey(33.60, 73.00, 33.64, 73.00)
    rides = [leg for leg in j.legs if leg.type == "ride"]
    assert [r.line_id for r in rides] == ["a"] and rides[0].stops == ["A1", "A2", "A3"]
    assert j.transfers == 0


def test_transfer_with_walk(net):
    j = net.journey(33.60, 73.00, 33.6409, 73.04)
    assert [leg.line_id for leg in j.legs if leg.type == "ride"] == ["a", "b"]
    assert j.transfers == 1


def test_short_trip_is_walk_only(net):
    j = net.journey(33.60, 73.00, 33.603, 73.00)
    assert [leg.type for leg in j.legs] == ["walk"]


def test_no_station_nearby_still_answers_with_a_taxi(net):
    j = net.journey(33.30, 72.50, 33.64, 73.00)
    assert [leg.type for leg in j.legs] == ["taxi"]
    assert j.total_minutes > 0 and any("taxi" in w.lower() for w in j.warnings)


def test_far_destination_gets_taxi_leg(net):
    # ~3 km east of B3: beyond walking range, within taxi range
    j = net.journey(33.60, 73.00, 33.6409, 73.072)
    assert j.legs[-1].type == "taxi"
    assert any("taxi" in w for w in j.warnings)


def test_avoid_blocks_segment(net):
    j = net.journey(33.60, 73.00, 33.6409, 73.04, avoid=[Avoid(33.63, 73.00, 300, "A2-A3")])
    # line a can't pass the block, so it is not ridden through it; the trip is still answered
    assert not any(leg.line_id == "a" and "A3" in leg.stops for leg in j.legs)
    assert any("A2-A3" in w for w in j.warnings)


def test_unconfirmed_line_is_used_with_a_warning(net):
    net.lines["b"] = net.lines["b"].model_copy(update={"verified": False})
    j = net.journey(33.60, 73.00, 33.6409, 73.04)
    assert [leg.line_id for leg in j.legs if leg.type == "ride"] == ["a", "b"]
    assert any("not confirmed" in w for w in j.warnings)


def test_skips_a_walkable_stop_that_no_bus_can_use():
    # "dead" is 300 m from the start but only on a one-stop line; the real line is a short taxi away.
    st = {
        "dead": Station(id="dead", name="Dead", lat=33.6027, lng=73.00, line_ids=["x"]),
        "a1": Station(id="a1", name="A1", lat=33.62, lng=73.00, line_ids=["a"]),
        "a2": Station(id="a2", name="A2", lat=33.70, lng=73.00, line_ids=["a"]),
    }
    net = TransitNetwork([line("x", ["dead"]), line("a", ["a1", "a2"])], st)
    j = net.journey(33.60, 73.00, 33.70, 73.00)
    assert [leg.line_id for leg in j.legs if leg.type == "ride"] == ["a"]
    assert j.legs[0].type == "taxi"


def test_mostly_taxi_trip_becomes_taxi_all_the_way():
    # The only line is a 1 km hop far from both ends: riding it means two long taxi rides.
    st = {
        "p": Station(id="p", name="P", lat=33.65, lng=73.10, line_ids=["a"]),
        "q": Station(id="q", name="Q", lat=33.659, lng=73.10, line_ids=["a"]),
    }
    net = TransitNetwork([line("a", ["p", "q"])], st)
    j = net.journey(33.60, 73.05, 33.61, 73.15)
    assert [leg.type for leg in j.legs] == ["taxi"]


def test_real_data_red_line_saddar_to_secretariat():
    n = TransitNetwork.load()
    j = n.journey(33.5938, 73.0562, 33.7347, 73.0926)
    rides = [leg for leg in j.legs if leg.type == "ride"]
    assert len(rides) == 1 and rides[0].line_id == "red"
    assert rides[0].from_name == "Saddar" and rides[0].to_name == "Pak Secretariat"


def test_real_data_airport_needs_orange():
    j = TransitNetwork.load().journey(33.5938, 73.0562, 33.5560, 72.8374)
    # Red to Faiz Ahmad Faiz, Orange Route 03 to N-5, Orange Route 04 (airport service) to the airport
    assert [leg.line_id for leg in j.legs if leg.type == "ride"] == ["red", "orange-3", "orange"]


def test_ride_follows_line_shape():
    # Line c bends east between its two stops: the ride must use the bend, not the straight hop.
    st = {
        "c1": Station(id="c1", name="C1", lat=33.60, lng=73.00, line_ids=["c"]),
        "c2": Station(id="c2", name="C2", lat=33.64, lng=73.00, line_ids=["c"]),
    }
    bent = [(33.60, 73.00), (33.62, 73.01), (33.64, 73.00)]
    c = line("c", ["c1", "c2"]).model_copy(update={"path": bent})
    net = TransitNetwork([c], st)
    m, seg = net.hop("c", st["c1"], st["c2"])
    assert seg == bent and m > 4500  # straight hop is ~4.4 km
    ride = next(leg for leg in net.journey(33.60, 73.00, 33.64, 73.00).legs if leg.type == "ride")
    assert ride.path == bent
    # a blockage on the bend (not on the straight line) blocks the ride
    j = net.journey(33.60, 73.00, 33.64, 73.00, avoid=[Avoid(33.62, 73.01, 200, "bend")])
    assert not [leg for leg in j.legs if leg.type == "ride"]
