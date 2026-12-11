"""Tool-calling loop for the 'Ask' assistant."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Callable
from datetime import date
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.agent.tools import call_tool
from app.core.geo import LatLng
from app.services.llm import ChatModel

log = logging.getLogger(__name__)
MAX_STEPS = 6

SYSTEM_PROMPT = """You are "Raasta", a friendly transport and travel assistant for Islamabad and Rawalpindi, Pakistan.
Today is {today}.
Rules:
- Use tools for every fact (lines, stations, fares, hours, incidents, routes, places). Never invent fares, timings,
  station names or places. If a tool returns an error or nothing, say so plainly.
- Use find_place to turn place names into coordinates before routing.
- Lines marked verified=false or stations_complete=false: tell the user the data is not fully confirmed.
- When mentioning incidents, say where the report came from (source) and how recent it is.
- Only cover Islamabad/Rawalpindi; politely decline unrelated requests.
- Reply in the user's language (English, Urdu or Roman Urdu). Keep answers short and practical, with bullet steps
  for journeys."""


class ChatMsg(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(min_length=1, max_length=4000)


class ChatRequest(BaseModel):
    messages: list[ChatMsg] = Field(min_length=1, max_length=30)
    location: LatLng | None = None


class Agent:
    def __init__(self, model: ChatModel, tools: list[Callable[..., Any]], max_steps: int = MAX_STEPS):
        self.model = model
        self.tools = tools
        self.registry = {t.__name__: t for t in tools}
        self.max_steps = max_steps

    async def run(self, req: ChatRequest) -> AsyncIterator[dict[str, Any]]:
        history = []
        for i, m in enumerate(req.messages):
            text = m.text
            if i == len(req.messages) - 1 and m.role == "user" and req.location:
                text += f"\n(My current location: {req.location.lat:.5f}, {req.location.lng:.5f})"
            history.append(
                self.model.user_message(text) if m.role == "user" else self.model.model_message(text)
            )
        system = SYSTEM_PROMPT.format(today=date.today().isoformat())

        for _ in range(self.max_steps):
            step = await self.model.step(history, self.tools, system)
            if not step.calls:
                yield {"type": "answer", "text": step.text or ""}
                return
            history.append(step.content)
            for c in step.calls:
                yield {"type": "tool", "name": c.name}
            results = await asyncio.gather(*(call_tool(self.registry, c.name, c.args) for c in step.calls))
            log.info("agent.tools calls=%s", [c.name for c in step.calls])
            history.append(self.model.tool_results_message(step.calls, list(results)))
        yield {
            "type": "answer",
            "text": "Sorry, I couldn't finish that. Could you ask in a more specific way?",
        }
