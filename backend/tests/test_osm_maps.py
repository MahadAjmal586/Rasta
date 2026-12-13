"""OsmMaps (OSRM + Nominatim) parsing, with the HTTP layer mocked: no network."""

import httpx
import polyline
import pytest
import respx

from app.core.geo import LatLng
from app.services.osm_maps import OsmMaps

OSRM = "https://router.project-osrm.org"
NOMINATIM = "https://nominatim.openstreetmap.org"
SADDAR, BLUE_AREA = LatLng(lat=33.5975, lng=73.0479), LatLng(lat=33.7100, lng=73.0590)
PATH = [(33.5975, 73.0479), (33.6500, 73.0500), (33.7100, 73.0590)]


@pytest.fixture
def maps(monkeypatch):
    # No local places: these tests are about the online services. The local index has its own tests.
    from app.services import place_index

    monkeypatch.setattr(place_index, "get_place_index", lambda: place_index.PlaceIndex([]))
    return OsmMaps(client=httpx.AsyncClient())


def _osrm(routes):
    return {"code": "Ok", "routes": routes}


@respx.mock
async def test_compute_routes_parses_osrm(maps):
    route = respx.get(url__startswith=f"{OSRM}/route/v1/driving/73.0479,33.5975;73.059,33.71").mock(
        return_value=httpx.Response(
            200,
            json=_osrm(
                [
                    {
                        "duration": 912.4,
                        "distance": 15712.6,
                        "geometry": polyline.encode(PATH),
                        "legs": [{"summary": "Murree Road"}],
                    },
                    {"duration": 1100, "distance": 17000, "geometry": polyline.encode(PATH), "legs": []},
                ]
            ),
        )
    )
    out = await maps.compute_routes(SADDAR, BLUE_AREA)
    assert route.calls.last.request.url.params["alternatives"] == "true"
    assert [r.index for r in out] == [0, 1]
    assert out[0].duration_s == 912 and out[0].static_duration_s == 912
    assert out[0].distance_m == 15713 and out[0].description == "Murree Road"
    assert out[0].path[0] == pytest.approx(PATH[0]) and not out[0].via_detour


@respx.mock
async def test_compute_routes_with_via_disables_alternatives(maps):
    via = LatLng(lat=33.64, lng=73.03)
    route = respx.get(
        url__startswith=f"{OSRM}/route/v1/driving/73.0479,33.5975;73.03,33.64;73.059,33.71"
    ).mock(
        return_value=httpx.Response(
            200, json=_osrm([{"duration": 1560, "distance": 20000, "geometry": polyline.encode(PATH)}])
        )
    )
    out = await maps.compute_routes(SADDAR, BLUE_AREA, alternatives=False, via=[via])
    assert route.calls.last.request.url.params["alternatives"] == "false"
    assert len(out) == 1 and out[0].via_detour


@respx.mock
async def test_compute_routes_no_route(maps):
    respx.get(url__startswith=f"{OSRM}/route").mock(
        return_value=httpx.Response(200, json={"code": "NoRoute"})
    )
    assert await maps.compute_routes(SADDAR, BLUE_AREA) == []


NOMINATIM_ROWS = [
    {
        "lat": "33.7299845",
        "lon": "73.0380352",
        "name": "Faisal Mosque",
        "osm_type": "way",
        "osm_id": 123,
        "display_name": "Faisal Mosque, E-8, Islamabad",
        "type": "place_of_worship",
    },
    # Lahore: outside the service area, must be dropped
    {
        "lat": "31.5880",
        "lon": "74.3100",
        "name": "Badshahi Mosque",
        "osm_type": "way",
        "osm_id": 456,
        "display_name": "Badshahi Mosque, Lahore",
    },
]


@respx.mock
async def test_text_search_place_shape_and_in_area(maps):
    search = respx.get(f"{NOMINATIM}/search").mock(return_value=httpx.Response(200, json=NOMINATIM_ROWS))
    out = await maps.text_search("mosque", max_results=5)
    params = search.calls.last.request.url.params
    assert params["countrycodes"] == "pk" and params["bounded"] == "1" and params["accept-language"] == "en"
    assert len(out) == 1
    p = out[0]
    assert p["id"] == "osm:way:123" and p["displayName"]["text"] == "Faisal Mosque"
    assert p["location"] == {"latitude": 33.7299845, "longitude": 73.0380352}
    assert p["rating"] is None and p["types"] == ["place_of_worship"]


PHOTON = "https://photon.komoot.io"


def _photon_feature(name, lat, lng, **props):
    return {"geometry": {"coordinates": [lng, lat]}, "properties": {"name": name, **props}}


@respx.mock
async def test_autocomplete_uses_photon_and_roundtrips(maps):
    photon = respx.get(f"{PHOTON}/api/").mock(
        return_value=httpx.Response(
            200,
            json={
                "features": [
                    _photon_feature(
                        "Centaurus",
                        33.7077,
                        73.0503,
                        street="Jinnah Avenue",
                        district="F-8",
                        city="Islamabad",
                    ),
                    # the same mall again (a building and a point): shown once
                    _photon_feature("Centaurus", 33.7079, 73.0505, city="Islamabad"),
                    _photon_feature("Half built", 33.70, 73.05, osm_value="construction"),
                    _photon_feature("Badshahi Mosque", 31.588, 74.31),  # Lahore: outside the service area
                ]
            },
        )
    )
    hits = await maps.autocomplete("centau")
    assert hits == [
        {"place_id": "geo:33.707700,73.050300", "text": "Centaurus, Jinnah Avenue, F-8, Islamabad"}
    ]
    assert photon.calls.last.request.url.params["q"] == "centau"
    loc = await maps.place_location(hits[0]["place_id"])
    assert (loc["lat"], loc["lng"]) == (33.7077, 73.0503)


@respx.mock
async def test_autocomplete_falls_back_to_nominatim(maps):
    respx.get(f"{PHOTON}/api/").mock(return_value=httpx.Response(503, text="down"))
    respx.get(f"{NOMINATIM}/search").mock(return_value=httpx.Response(200, json=NOMINATIM_ROWS))
    hits = await maps.autocomplete("Faisal")
    assert hits == [{"place_id": "geo:33.729985,73.038035", "text": "Faisal Mosque, E-8, Islamabad"}]


@pytest.mark.parametrize(
    ("typed", "sent"),
    [
        ("f8 markaz", "F-8 markaz"),
        ("g 11/2", "G-11/2"),
        ("I-8", "I-8"),
        ("pc hotel", "Pearl Continental"),
        ("katchery chowk", "Kachehri chowk"),
        ("bahria town phase 7", "bahria town phase 7"),  # no sector in here
    ],
)
def test_normalize_query(typed, sent):
    from app.services.osm_maps import normalize_query

    assert normalize_query(typed) == sent


@respx.mock
async def test_geocode_first_in_area_hit(maps):
    respx.get(f"{NOMINATIM}/search").mock(return_value=httpx.Response(200, json=NOMINATIM_ROWS[::-1]))
    assert await maps.geocode("mosque") == (33.7299845, 73.0380352, "Faisal Mosque, E-8, Islamabad")


@respx.mock
async def test_upstream_error_raised(maps):
    from app.core.errors import UpstreamError

    respx.get(f"{NOMINATIM}/search").mock(return_value=httpx.Response(429, text="rate limited"))
    with pytest.raises(UpstreamError):
        await maps.geocode("anything")


async def test_bad_place_id_raises(maps):
    from app.core.errors import UpstreamError

    with pytest.raises(UpstreamError):
        await maps.place_location("not-a-geo-id")


@respx.mock
async def test_known_place_answers_even_when_online_search_is_down():
    respx.get(f"{PHOTON}/api/").mock(side_effect=httpx.ConnectError("refused"))
    respx.get(f"{NOMINATIM}/search").mock(return_value=httpx.Response(429, text="slow down"))
    hits = await OsmMaps(client=httpx.AsyncClient()).autocomplete("faisl masjid")
    assert hits and hits[0]["text"].startswith("Faisal Mosque")


@respx.mock
async def test_misspelt_query_is_repaired_for_nominatim():
    respx.get(f"{PHOTON}/api/").mock(return_value=httpx.Response(200, json={"features": []}))
    nom = respx.get(f"{NOMINATIM}/search").mock(return_value=httpx.Response(200, json=[]))
    await OsmMaps(client=httpx.AsyncClient()).autocomplete("giga mal")
    assert nom.calls.last.request.url.params["q"] == "giga mall"
