import json
from collections.abc import AsyncIterator

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from sqlmodel import Session

from app.agent.orchestrator import Agent, ChatRequest
from app.agent.tools import build_tools
from app.core.db import get_engine
from app.core.errors import AppError, NotConfiguredError
from app.services.geocode import Geocoder, get_geocoder
from app.services.llm import GeminiLLM, get_llm
from app.services.osm_maps import OsmMaps, get_maps
from app.services.transit_graph import TransitNetwork, get_network
from app.services.trip_planner import TripPlanner, get_trip_planner

router = APIRouter(prefix="/agent", tags=["agent"])


def get_agent(
    llm: GeminiLLM | None = Depends(get_llm),
    net: TransitNetwork = Depends(get_network),
    geocoder: Geocoder = Depends(get_geocoder),
    maps: OsmMaps | None = Depends(get_maps),
    planner: TripPlanner = Depends(get_trip_planner),
) -> Agent:
    if llm is None:
        raise NotConfiguredError("Gemini (GEMINI_API_KEY)")
    tools = build_tools(
        network=net,
        geocoder=geocoder,
        session_factory=lambda: Session(get_engine()),
        maps=maps,
        planner=planner,
    )
    return Agent(llm, tools)


@router.post("/chat")
async def chat(body: ChatRequest, stream: bool = True, agent: Agent = Depends(get_agent)):
    if not stream:
        tools_used, answer = [], ""
        async for ev in agent.run(body):
            if ev["type"] == "tool":
                tools_used.append(ev["name"])
            else:
                answer = ev["text"]
        return {"answer": answer, "tools": tools_used}

    async def events() -> AsyncIterator[str]:
        try:
            async for ev in agent.run(body):
                yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
        except AppError as exc:
            yield f"data: {json.dumps({'type': 'error', 'text': exc.message})}\n\n"
        yield 'data: {"type": "done"}\n\n'

    return StreamingResponse(events(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})
