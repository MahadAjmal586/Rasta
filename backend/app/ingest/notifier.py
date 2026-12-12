"""Fan-out of new incidents: Server-Sent Events for web clients, Expo push for mobile (HIGH severity)."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable

import httpx
from sqlmodel import Session, select

from app.core.http import async_client
from app.models.device import Device
from app.models.incident import IncidentOut

log = logging.getLogger(__name__)
EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
PUSH_BATCH = 100


class Notifier:
    def __init__(self, session_factory: Callable[[], Session], client: httpx.AsyncClient | None = None):
        self.session_factory = session_factory
        self.client = client or async_client(timeout=10)
        self._subscribers: set[asyncio.Queue[IncidentOut]] = set()

    def subscribe(self) -> asyncio.Queue[IncidentOut]:
        q: asyncio.Queue[IncidentOut] = asyncio.Queue(maxsize=100)
        self._subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[IncidentOut]) -> None:
        self._subscribers.discard(q)

    async def publish(self, incident: IncidentOut) -> None:
        for q in list(self._subscribers):
            if not q.full():
                q.put_nowait(incident)
        if incident.severity == "high" and incident.confirmed:
            await self.push(incident)

    async def push(self, incident: IncidentOut) -> int:
        with self.session_factory() as session:
            tokens = [d.token for d in session.exec(select(Device)).all()]
        sent = 0
        for i in range(0, len(tokens), PUSH_BATCH):
            messages = [
                {
                    "to": t,
                    "title": f"⚠ {incident.title}",
                    "body": incident.summary or incident.area_name,
                    "data": {"incident_id": incident.id},
                    "sound": "default",
                }
                for t in tokens[i : i + PUSH_BATCH]
            ]
            try:
                resp = await self.client.post(EXPO_PUSH_URL, json=messages)
                resp.raise_for_status()
                sent += len(messages)
            except httpx.HTTPError as exc:
                log.warning("notify.push_failed batch=%d error=%s", i // PUSH_BATCH, exc)
        log.info("notify.push incident=%s devices=%d", incident.id, sent)
        return sent
