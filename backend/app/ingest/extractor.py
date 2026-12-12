"""Turn free text (English / Urdu / Roman Urdu) into a structured incident. Gemini when configured,
keyword rules otherwise (and as a fallback when the model call fails)."""

from __future__ import annotations

import logging
import re

from pydantic import BaseModel

from app.ingest.sources import RawItem
from app.models.incident import Kind, Severity
from app.services.geocode import Geocoder
from app.services.llm import JsonModel

log = logging.getLogger(__name__)


class ExtractedIncident(BaseModel):
    is_incident: bool
    kind: Kind
    severity: Severity
    area_name: str
    road_names: list[str]
    title: str
    summary: str
    expected_duration_min: int | None = None


SYSTEM = (
    "You extract live road-traffic incidents in Islamabad and Rawalpindi (Pakistan) from short posts. "
    "Posts may be English, Urdu or Roman Urdu (e.g. 'band hai' = closed, 'container laga diye' = containers placed, "
    "'haadsa' = accident, 'dharna' = sit-in). Only set is_incident=true for a CURRENT or UPCOMING disruption to road "
    "traffic in Islamabad/Rawalpindi (closure, accident, VIP movement, protest, construction, flooding). "
    "area_name must be the most specific place named (chowk, interchange, road, sector), as written in English. "
    "severity: high = road fully closed/blocked or major accident; medium = partial/slow; low = minor. "
    "title: max 8 words in English. summary: one English sentence. Never invent places that are not in the text."
)

KIND_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("accident", re.compile(r"accident|collision|crash|overturn|haadsa|hadsa|takkar|حادثہ|ٹکر", re.I)),
    ("vip_movement", re.compile(r"\bvip\b|protocol|vvip|movement", re.I)),
    ("protest", re.compile(r"protest|dharna|sit-?in|rally|long march|jalsa|ehtijaj|احتجاج|دھرنا", re.I)),
    ("flooding", re.compile(r"flood|waterlog|nullah|nala|urban flooding|سیلاب", re.I)),
    ("construction", re.compile(r"construction|repair work|road work|carpeting|excavation|تعمیر", re.I)),
    (
        "closure",
        re.compile(r"block|closed|closure|container|\bband\b|sealed|diversion|divert|بند|کنٹینر", re.I),
    ),
]
HIGH = re.compile(r"container|closed|sealed|blocked|\bband\b|dharna|fatal|major|completely|بند|کنٹینر", re.I)


def rule_extract(item: RawItem, geocoder: Geocoder) -> ExtractedIncident | None:
    text = item.text
    kind = next((k for k, pat in KIND_PATTERNS if pat.search(text)), None)
    place = geocoder.find_in_text(text)
    if kind is None or place is None:
        return None
    severity = "low" if kind == "construction" else ("high" if HIGH.search(text) else "medium")
    title = f"{kind.replace('_', ' ').title()} near {place.name}"
    return ExtractedIncident(
        is_incident=True,
        kind=kind,
        severity=severity,
        area_name=place.name,
        road_names=[],  # type: ignore[arg-type]
        title=title,
        summary=text[:200],
    )


class Extractor:
    def __init__(self, geocoder: Geocoder, llm: JsonModel | None = None):
        self.geocoder = geocoder
        self.llm = llm

    async def extract(self, item: RawItem, *, allow_llm: bool = True) -> ExtractedIncident | None:
        # News feeds are mostly not about traffic. Only posts that mention a disruption go to Gemini; sending every
        # post used up the free daily quota and then the Ask tab failed too.
        if not any(pat.search(item.text) for _, pat in KIND_PATTERNS):
            return None
        if self.llm and allow_llm:
            try:
                res = await self.llm.generate_json(f"Post:\n{item.text}", ExtractedIncident, system=SYSTEM)
                return res if res.is_incident else None
            except Exception as exc:
                log.warning("ingest.llm_extract_failed error=%s; using rules", exc)
        return rule_extract(item, self.geocoder)
