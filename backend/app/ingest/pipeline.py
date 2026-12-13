"""fetch -> extract -> geocode -> dedupe/merge -> store -> notify."""

from __future__ import annotations

import logging
from collections.abc import Callable
from functools import lru_cache

from sqlmodel import Session

from app.core.config import get_settings
from app.core.db import get_engine
from app.core.geo import in_service_area
from app.ingest.extractor import Extractor
from app.ingest.notifier import Notifier
from app.ingest.sources import IncidentSource, InstagramOfficialSource, RawItem, RssNewsSource
from app.models.incident import Incident, IncidentOut, ProcessedItem, default_expiry
from app.repositories import incidents as repo
from app.services.geocode import Geocoder, get_geocoder
from app.services.llm import get_llm

log = logging.getLogger(__name__)

SOURCE_CONFIDENCE = {"instagram": 0.8, "rss": 0.65, "whatsapp": 0.45, "crowd": 0.4}


class IngestPipeline:
    def __init__(
        self,
        sources: list[IncidentSource],
        extractor: Extractor,
        geocoder: Geocoder,
        notifier: Notifier,
        session_factory: Callable[[], Session],
        max_llm_calls: int = 30,
    ):
        self.sources = sources
        self.extractor = extractor
        self.geocoder = geocoder
        self.notifier = notifier
        self.session_factory = session_factory
        self.max_llm_calls = max_llm_calls

    async def run_once(self) -> dict[str, int]:
        stats = {"fetched": 0, "new": 0, "merged": 0}
        items: list[RawItem] = []
        for source in self.sources:
            try:
                got = await source.fetch()
            except Exception as exc:  # one broken source must not stop the others
                log.warning("ingest.source_failed source=%s error=%s", source.name, exc)
                continue
            log.info("ingest.fetch source=%s items=%d", source.name, len(got))
            items += got
        stats["fetched"] = len(items)
        new, merged = await self.process_items(items)
        stats["new"], stats["merged"] = len(new), merged
        log.info("ingest.run fetched=%d new=%d merged=%d", stats["fetched"], stats["new"], merged)
        return stats

    async def process_items(self, items: list[RawItem]) -> tuple[list[IncidentOut], int]:
        created_out: list[IncidentOut] = []
        merged = 0
        llm_calls = 0
        for item in items:
            with self.session_factory() as session:
                if session.get(ProcessedItem, item.key):
                    continue
                session.add(ProcessedItem(key=item.key))
                session.commit()
            allow_llm = llm_calls < self.max_llm_calls
            llm_calls += 1
            ext = await self.extractor.extract(item, allow_llm=allow_llm)
            if ext is None or not ext.is_incident:
                continue
            hit = await self.geocoder.geocode(ext.area_name) or self.geocoder.find_in_text(item.text)
            if hit is None or not in_service_area(hit.lat, hit.lng):
                log.info("ingest.skip reason=no_location area=%s", ext.area_name)
                continue
            incident = Incident(
                kind=ext.kind,
                severity=ext.severity,
                title=ext.title[:120],
                summary=ext.summary[:500],
                area_name=hit.name,
                lat=hit.lat,
                lng=hit.lng,
                radius_m=600 if ext.kind in ("protest", "vip_movement") else 300,
                source=item.source,
                source_url=item.url,
                confidence=SOURCE_CONFIDENCE.get(item.source, 0.5),
                expires_at=default_expiry(ext.kind, ext.expected_duration_min),
            )
            with self.session_factory() as session:
                saved, created = repo.upsert(session, incident)
                out = IncidentOut.of(saved)
            if created:
                created_out.append(out)
            else:
                merged += 1
            await self.notifier.publish(out)
        return created_out, merged


def _session() -> Session:
    return Session(get_engine())


@lru_cache
def get_notifier() -> Notifier:
    return Notifier(_session)


@lru_cache
def get_pipeline() -> IngestPipeline:
    s = get_settings()
    geocoder = get_geocoder()
    sources: list[IncidentSource] = [RssNewsSource(s.rss_feeds)]
    if s.ig_access_token and s.ig_user_id and s.ig_handles:
        sources.append(InstagramOfficialSource(s.ig_access_token, s.ig_user_id, s.ig_handles))
    # Planned: WhatsApp alerts. Raasta will publish a WhatsApp number; tapping it in the app opens a chat
    # with the Raasta bot. A scraper/reader on that number will collect the updates people send in
    # (closures, accidents, protests) and feed them through this pipeline as source="whatsapp", at the
    # lower WhatsApp confidence in SOURCE_CONFIDENCE so they stay unconfirmed until votes or a second
    # source back them up. It reads only what users deliberately send to our number: no private groups.
    return IngestPipeline(
        sources=sources,
        extractor=Extractor(geocoder, get_llm()),
        geocoder=geocoder,
        notifier=get_notifier(),
        session_factory=_session,
        max_llm_calls=s.ingest_max_llm_calls,
    )
