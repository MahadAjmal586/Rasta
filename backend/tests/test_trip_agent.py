from datetime import date

import pytest
from pydantic import ValidationError

from app.agent.orchestrator import Agent, ChatMsg, ChatRequest
from app.agent.tools import build_tools
from app.models.trip import Place, TripRequest
from app.services.llm import GeminiLLM, StepResult, ToolCall
from app.services.transit_graph import TransitNetwork
from app.services.trip_planner import TripPlanner, balance, kmeans


# ---- trip planner ---------------------------------------------------------
def test_trip_request_days_mismatch():
    with pytest.raises(ValidationError):
        TripRequest(start_date=date(2026, 12, 12), end_date=date(2026, 12, 14), days=2)


def test_trip_request_too_long():
    with pytest.raises(ValidationError):
        TripRequest(start_date=date(2026, 12, 1), end_date=date(2026, 12, 20))


def test_trip_request_computes_days():
    assert TripRequest(start_date=date(2026, 12, 12), end_date=date(2026, 12, 13)).days == 2


def test_kmeans_splits_far_groups():
    pts = [
        Place(id=str(i), name=str(i), lat=lat, lng=73.0, category="attraction")
        for i, lat in enumerate([33.50, 33.501, 33.502, 33.75, 33.751])
    ]
    groups = kmeans(pts, 2)
    assert sorted(len(g) for g in groups) == [2, 3]


def test_balance_moves_overflow_to_empty_day():
    pts = [
        Place(id=str(i), name=str(i), lat=33.5 + i * 0.001, lng=73.0, category="attraction") for i in range(4)
    ]
    out = balance([pts, []], cap=2)
    assert sorted(len(g) for g in out) == [2, 2]


@pytest.fixture
def planner():
    p = TripPlanner.load()
    p.maps, p.llm = None, None
    return p


async def test_rules_plan_two_days(planner):
    it = await planner.plan(
        TripRequest(
            start_date=date(2026, 12, 12),
            end_date=date(2026, 12, 13),
            interests=["history", "religious"],
            pace="normal",
        )
    )
    assert it.generated_by == "rules" and len(it.days) == 2
    assert all(1 <= len(d.stops) <= 3 for d in it.days)
    ids = [s.place.id for d in it.days for s in d.stops]
    assert len(ids) == len(set(ids))
    assert it.days[0].lunch is not None
    meals = [m.id for d in it.days for m in (d.lunch, d.dinner) if m]
    assert len(meals) == len(set(meals))  # no repeated restaurants


class InventingLLM:
    async def generate_json(self, prompt, schema, system=None):
        return schema(
            days=[
                {
                    "day": 1,
                    "area_name": "Margalla",
                    "order": ["made-up-id"],
                    "notes": [{"place_id": "made-up-id", "note": "fake"}],
                }
            ],
            tips=["Carry water"],
        )


async def test_llm_cannot_invent_places(planner):
    planner.llm = InventingLLM()
    it = await planner.plan(
        TripRequest(start_date=date(2026, 12, 12), end_date=date(2026, 12, 12), interests=["nature"])
    )
    assert it.generated_by == "gemini"
    known = {p.id for p in planner.curated}
    assert all(s.place.id in known and s.note == "" for s in it.days[0].stops)
    assert "Carry water" in it.notes


# ---- agent ------------------------------------------------------------------
class FakeChat:
    def __init__(self, script):
        self.script = list(script)
        self.history_seen = []

    def user_message(self, text):
        return {"role": "user", "text": text}

    def model_message(self, text):
        return {"role": "model", "text": text}

    def tool_results_message(self, calls, results):
        return {"role": "tool", "results": results}

    async def step(self, history, tools, system):
        self.history_seen.append(list(history))
        return (
            self.script.pop(0)
            if self.script
            else StepResult(calls=[ToolCall("find_place", {"query": "x"})], text=None, content={})
        )


@pytest.fixture
def tools(geocoder, session_factory, planner):
    return build_tools(
        network=TransitNetwork.load(),
        geocoder=geocoder,
        session_factory=session_factory,
        maps=None,
        planner=planner,
    )


async def _run(agent, text="How do I get from Saddar to PIMS?"):
    return [ev async for ev in agent.run(ChatRequest(messages=[ChatMsg(role="user", text=text)]))]


async def test_agent_calls_tool_then_answers(tools):
    chat = FakeChat(
        [
            StepResult(
                text=None, calls=[ToolCall("find_place", {"query": "Faizabad"})], content={"role": "model"}
            ),
            StepResult(text="Take the Red Line.", calls=[], content=None),
        ]
    )
    events = await _run(Agent(chat, tools))
    assert events == [
        {"type": "tool", "name": "find_place"},
        {"type": "answer", "text": "Take the Red Line."},
    ]
    tool_msg = chat.history_seen[1][-1]
    assert tool_msg["results"][0]["name"] == "Faizabad"


async def test_agent_tool_error_is_returned_not_raised(tools):
    chat = FakeChat(
        [
            StepResult(
                text=None,
                calls=[
                    ToolCall(
                        "plan_drive_route",
                        {"from_lat": 33.6, "from_lng": 73.0, "to_lat": 33.7, "to_lng": 73.1},
                    )
                ],
                content={},
            ),
            StepResult(text="ok", calls=[]),
        ]
    )
    await _run(Agent(chat, tools))
    assert "error" in chat.history_seen[1][-1]["results"][0]


async def test_agent_unknown_tool_and_step_cap(tools):
    chat = FakeChat([StepResult(text=None, calls=[ToolCall("nope", {})], content={})])
    events = await _run(Agent(chat, tools, max_steps=3))
    assert events[-1]["type"] == "answer" and "couldn't finish" in events[-1]["text"]


def test_gemini_declarations_build_from_tools(tools):
    llm = GeminiLLM(api_key="test-key", model="m", client=object())
    decls = llm._declarations(tools)
    names = {d.name for d in decls}
    assert {"find_place", "plan_transit_journey", "get_active_incidents", "plan_trip"} <= names
