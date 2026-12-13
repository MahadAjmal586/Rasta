"""Offline, typo-tolerant search over the places we already know (sectors, chowks, roads, landmarks, stations).

Used by place autocomplete so search still answers when the free online search services are slow, down or
rate-limiting us, and to repair spelling ("faisl masjid", "centorus") before a query goes to Nominatim, which
only matches whole, correctly spelled words.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from difflib import SequenceMatcher, get_close_matches
from functools import lru_cache

from app.core.config import DATA_DIR

# Words people type in place searches here that our own place names may not contain.
COMMON_WORDS = (
    "mall market markaz masjid mosque park chowk hospital university college school road avenue highway "
    "phase town sector bazaar bazar stadium museum hotel restaurant station terminal airport lake village "
    "colony plaza tower centre center giga comsats nust daewoo centaurus monal bahria defence islamabad "
    "rawalpindi pindi metro bus stop gate super jinnah fatima"
).split()


# Same thing, different word: compared as one.
_SAME = {"masjid": "mosque", "bazar": "bazaar", "center": "centre", "chowk": "chowk"}
# Words that describe a place rather than name it: a search may add them ("katchery chowk").
_GENERIC = {
    "chowk",
    "road",
    "station",
    "stop",
    "metro",
    "bus",
    "market",
    "markaz",
    "the",
    "near",
    "islamabad",
    "rawalpindi",
}


def _norm(text: str) -> str:
    text = text.lower().replace("-", " ")
    text = re.sub(r"[^a-z0-9 ]+", " ", text)
    return " ".join(_SAME.get(w, w) for w in text.split())


def short_address(address: str | None, name: str) -> str:
    """'The Centaurus Mall, Street 61, F-8/4, جی-8/3, اسلام آباد, …' -> 'Street 61, F-8/4'."""
    parts: list[str] = []
    for raw in (address or "").split(","):
        part = raw.strip()
        if not part or not part.isascii() or part.isdigit() or _norm(name) in _norm(part):
            continue
        if part not in parts:
            parts.append(part)
    return ", ".join(parts[:3])


@dataclass(frozen=True)
class Known:
    name: str
    lat: float
    lng: float
    keys: tuple[str, ...]  # normalised name and aliases
    detail: str = ""


class PlaceIndex:
    def __init__(self, places: list[Known]):
        self.places = places
        vocab = set(COMMON_WORDS)
        for p in places:
            for k in p.keys:
                vocab.update(w for w in k.split() if len(w) >= 3 and not w.isdigit())
        self.vocab = sorted(vocab)

    @classmethod
    def load(cls) -> PlaceIndex:
        places: list[Known] = []

        def read(name: str, key: str) -> list[dict]:
            path = DATA_DIR / name
            return json.loads(path.read_text()).get(key, []) if path.exists() else []

        for e in read("gazetteer.json", "places"):
            keys = {_norm(e["name"]), *(_norm(a) for a in e.get("aliases", []))}
            places.append(Known(e["name"], e["lat"], e["lng"], tuple(k for k in keys if k)))
        for e in read("attractions.json", "places"):
            if e.get("lat") is None:
                continue
            # "Fatima Jinnah Park (F-9)" is also found as "Fatima Jinnah Park"
            bare = re.sub(r"\s*\([^)]*\)", "", e["name"])
            keys = {_norm(e["name"]), _norm(bare)}
            places.append(
                Known(e["name"], e["lat"], e["lng"], tuple(keys), short_address(e.get("address"), e["name"]))
            )
        for e in read("transit/stations.json", "stations"):
            if e.get("lat") is None:
                continue
            keys = {_norm(e["name"]), _norm(f"{e['name']} station")}
            places.append(Known(e["name"], e["lat"], e["lng"], tuple(keys), "Metro / bus station"))
        return cls(places)

    @staticmethod
    def _score(q: str, key: str) -> float:
        if key == q:
            return 1.0
        if key.startswith(q):
            return 0.97
        qw, kw = q.split(), key.split()
        # every typed word starts a word of the name ("jinnah sup" -> "jinnah super market")
        if all(any(k.startswith(w) for k in kw) for w in qw):
            return 0.93
        # word by word, allowing a typo in each and extra generic words ("jinah park", "katchery chowk")
        named = [w for w in qw if w not in _GENERIC] or qw
        if all(any(k.startswith(w) or SequenceMatcher(None, w, k).ratio() >= 0.8 for k in kw) for w in named):
            return 0.88
        # typos: compare with the same-length start of the name, and with the whole name
        head = key[: len(q) + 1]
        return max(SequenceMatcher(None, q, head).ratio(), SequenceMatcher(None, q, key).ratio())

    def search(self, query: str, limit: int = 4, cutoff: float = 0.8) -> list[tuple[Known, float]]:
        q = _norm(query)
        if len(q) < 2:
            return []
        scored = []
        for p in self.places:
            best = max(self._score(q, k) for k in p.keys)
            if best >= cutoff:
                scored.append((p, best))
        scored.sort(key=lambda t: (-t[1], len(t[0].name)))
        out: list[tuple[Known, float]] = []
        for p, sc in scored:
            # the same place from the gazetteer, the attractions and the stations: keep one
            if any(
                _norm(o.name) == _norm(p.name) or (abs(o.lat - p.lat) < 0.003 and abs(o.lng - p.lng) < 0.003)
                for o, _ in out
            ):
                continue
            out.append((p, sc))
            if len(out) == limit:
                break
        return out

    def repair(self, query: str) -> str:
        """Fix misspelt words and finish the last, half-typed one, so a whole-word search can match."""
        words = query.split()
        out = []
        for i, w in enumerate(words):
            low = _norm(w)
            if not low or low.isdigit() or low in self.vocab or re.fullmatch(r"[a-i] ?\d+.*", low):
                out.append(w)
                continue
            last = i == len(words) - 1
            starts = [v for v in self.vocab if v.startswith(low)] if last and len(low) >= 2 else []
            if starts:
                out.append(min(starts, key=len))  # "mal" -> "mall", "ph" -> "phase"
                continue
            close = get_close_matches(low, self.vocab, n=1, cutoff=0.75) if len(low) >= 4 else []
            out.append(close[0] if close else w)
        return " ".join(out)


@lru_cache
def get_place_index() -> PlaceIndex:
    return PlaceIndex.load()
