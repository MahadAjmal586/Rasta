"""Pluggable incident sources. Only legitimate inputs: public news RSS, public posts of official Instagram
accounts (Graph API Business Discovery), and messages people deliberately forward to the opt-in WhatsApp bot
(handled by the webhook router, which calls the pipeline directly). No private-group scraping."""

from __future__ import annotations

import calendar
import hashlib
import html
import logging
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Protocol

import feedparser
import httpx

from app.core.db import utcnow
from app.core.http import async_client

log = logging.getLogger(__name__)

MAX_AGE = timedelta(hours=12)
GRAPH_URL = "https://graph.facebook.com/v21.0"
USER_AGENT = "twincities-transit-hackathon/0.1"

TRAFFIC_WORDS = re.compile(
    r"block|closed|closure|container|protest|dharna|accident|collision|diversion|divert|traffic|vip|"
    r"route|sealed|band\b|march|rally|flood|road|chowk|interchange|بند|ٹریفک|حادثہ|دھرنا|کنٹینر",
    re.IGNORECASE,
)
TWIN_CITY_WORDS = re.compile(
    r"islamabad|rawalpindi|pindi|\bisb\b|\brwp\b|twin cities|faizabad|murree road|srinagar|expressway|"
    r"zero point|d-?chowk|red zone|blue area|اسلام آباد|راولپنڈی",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class RawItem:
    text: str
    source: str  # rss | instagram | whatsapp
    url: str | None = None
    published_at: datetime | None = None

    @property
    def key(self) -> str:
        basis = self.url or self.text.strip().lower()
        return hashlib.sha256(f"{self.source}:{basis}".encode()).hexdigest()[:32]


def is_relevant(text: str) -> bool:
    return bool(TRAFFIC_WORDS.search(text) and TWIN_CITY_WORDS.search(text))


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html.unescape(text or ""))).strip()


class IncidentSource(Protocol):
    name: str

    async def fetch(self) -> list[RawItem]: ...


class RssNewsSource:
    name = "rss"

    def __init__(self, feeds: list[str], client: httpx.AsyncClient | None = None):
        self.feeds = feeds
        self.client = client or async_client(timeout=10, headers={"User-Agent": USER_AGENT})

    async def fetch(self) -> list[RawItem]:
        items: list[RawItem] = []
        cutoff = utcnow() - MAX_AGE
        for url in self.feeds:
            try:
                resp = await self.client.get(url)
                resp.raise_for_status()
            except httpx.HTTPError as exc:
                log.warning("ingest.rss_failed feed=%s error=%s", url, exc)
                continue
            for e in feedparser.parse(resp.content).entries:
                published = None
                if getattr(e, "published_parsed", None):
                    published = datetime.fromtimestamp(calendar.timegm(e.published_parsed), UTC)
                    if published < cutoff:
                        continue
                text = _clean(f"{e.get('title', '')}. {e.get('summary', '')}")[:1500]
                if is_relevant(text):
                    items.append(RawItem(text=text, source="rss", url=e.get("link"), published_at=published))
        return items


class InstagramOfficialSource:
    """Public posts of official/business accounts via the Instagram Graph API Business Discovery endpoint."""

    name = "instagram"

    def __init__(
        self, access_token: str, ig_user_id: str, handles: list[str], client: httpx.AsyncClient | None = None
    ):
        self.token, self.user_id, self.handles = access_token, ig_user_id, handles
        self.client = client or async_client(timeout=10)

    async def fetch(self) -> list[RawItem]:
        if not (self.token and self.user_id and self.handles):
            return []
        items: list[RawItem] = []
        cutoff = utcnow() - MAX_AGE
        for handle in self.handles:
            fields = (
                f"business_discovery.username({handle}){{media.limit(10){{caption,permalink,timestamp}}}}"
            )
            try:
                resp = await self.client.get(
                    f"{GRAPH_URL}/{self.user_id}", params={"fields": fields, "access_token": self.token}
                )
                resp.raise_for_status()
            except httpx.HTTPError as exc:
                log.warning("ingest.instagram_failed handle=%s error=%s", handle, type(exc).__name__)
                continue
            media = resp.json().get("business_discovery", {}).get("media", {}).get("data", [])
            for m in media:
                ts = datetime.strptime(m["timestamp"], "%Y-%m-%dT%H:%M:%S%z").astimezone(UTC)
                caption = _clean(m.get("caption", ""))[:1500]
                if ts >= cutoff and is_relevant(f"{caption} islamabad"):  # official twin-city accounts
                    items.append(
                        RawItem(text=caption, source="instagram", url=m.get("permalink"), published_at=ts)
                    )
        return items
