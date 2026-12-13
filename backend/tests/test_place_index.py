"""Offline place search: typos, synonyms, half-typed words, extra generic words."""

import pytest

from app.services.place_index import PlaceIndex, short_address


@pytest.fixture(scope="module")
def ix():
    return PlaceIndex.load()


@pytest.mark.parametrize(
    ("typed", "found"),
    [
        ("faisl masjid", "Faisal Mosque"),
        ("jinah park", "Fatima Jinnah Park (F-9)"),
        ("centorus", "Centaurus Mall"),
        ("katchery chowk", "Katchery"),
        ("fiazabad", "Faizabad"),
        ("raja bazar", "Raja Bazaar"),
        ("shakar", "Shakarparian"),
        ("khana pul", "Khanna Pul"),
    ],
)
def test_finds_known_places_despite_typos(ix, typed, found):
    assert ix.search(typed)[0][0].name == found


def test_same_place_listed_once(ix):
    names = [p.name for p, _ in ix.search("shakarparian")]
    assert names.count("Shakarparian") == 1


@pytest.mark.parametrize(
    ("typed", "fixed"),
    [
        ("giga mal", "giga mall"),
        ("bahria ph", "bahria phase"),
        ("faisl masjid", "faisal masjid"),
        ("F-8 markaz", "F-8 markaz"),
    ],
)
def test_repair(ix, typed, fixed):
    assert ix.repair(typed) == fixed


def test_short_address_drops_urdu_and_repeats():
    a = "The Centaurus Mall, Street 61, F-8/4, جی-8/3, اسلام آباد, 44000, پاکستان"
    assert short_address(a, "Centaurus Mall") == "Street 61, F-8/4"
