"""Thin Gemini wrapper (google-genai SDK). Everything above this layer is provider-agnostic and testable with fakes."""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Any, Protocol, TypeVar

from pydantic import BaseModel

from app.core.config import get_settings
from app.core.errors import UpstreamError

log = logging.getLogger(__name__)
T = TypeVar("T", bound=BaseModel)


@dataclass
class ToolCall:
    name: str
    args: dict[str, Any]
    id: str | None = None


@dataclass
class StepResult:
    text: str | None
    calls: list[ToolCall] = field(default_factory=list)
    content: Any = None  # provider-native message to append to history


class JsonModel(Protocol):
    async def generate_json(self, prompt: str, schema: type[T], system: str | None = None) -> T: ...


class ChatModel(Protocol):
    def user_message(self, text: str) -> Any: ...
    def model_message(self, text: str) -> Any: ...
    def tool_results_message(self, calls: list[ToolCall], results: list[Any]) -> Any: ...
    async def step(self, history: list[Any], tools: list[Callable[..., Any]], system: str) -> StepResult: ...


def _retryable(exc: Exception) -> bool:
    """Rate limits, overload and dropped connections are worth another try (or another model)."""
    text = str(exc)
    return any(
        k in text
        for k in (
            "429",
            "RESOURCE_EXHAUSTED",
            "503",
            "UNAVAILABLE",
            "500",
            "INTERNAL",
            "overloaded",
            "connection",
            "Connection",
            "timed out",
            "404",
            "NOT_FOUND",
        )
    )


class GeminiLLM:
    def __init__(self, api_key: str, model: str, client: Any = None, fallback_model: str = ""):
        from google import genai
        from google.genai import types

        from app.core.http import outbound_proxy

        self.model = model
        self.models = [m for m in dict.fromkeys([model, fallback_model]) if m]
        proxy = outbound_proxy()
        http_options = (
            types.HttpOptions(client_args={"proxy": proxy}, async_client_args={"proxy": proxy})
            if proxy
            else None
        )
        self.client = client or genai.Client(api_key=api_key, http_options=http_options)
        self._decl_cache: dict[int, Any] = {}

    async def _generate(self, contents: Any, config: Any) -> Any:
        """Call the configured model; on a rate limit, overload or network blip wait a moment and fall back to the
        next model (each model has its own free-tier quota)."""
        import asyncio

        last: Exception | None = None
        for i, model in enumerate(self.models):
            for attempt in range(2):
                try:
                    return await self.client.aio.models.generate_content(
                        model=model, contents=contents, config=config
                    )
                except Exception as exc:  # SDK raises several error types
                    last = exc
                    if not _retryable(exc):
                        raise UpstreamError("gemini", str(exc)[:200]) from exc
                    log.warning(
                        "gemini.retry model=%s attempt=%d error=%s", model, attempt + 1, str(exc)[:120]
                    )
                    if attempt == 0 and i == 0:
                        await asyncio.sleep(1.5)
                    else:
                        break
        raise UpstreamError("gemini", str(last)[:200]) from last

    async def generate_json(self, prompt: str, schema: type[T], system: str | None = None) -> T:
        from google.genai import types

        resp = await self._generate(
            prompt,
            types.GenerateContentConfig(
                system_instruction=system,
                response_mime_type="application/json",
                response_schema=schema,
                temperature=0.1,
            ),
        )
        if isinstance(resp.parsed, schema):
            return resp.parsed
        try:
            return schema.model_validate_json(resp.text or "")
        except Exception as exc:
            raise UpstreamError("gemini", f"unparseable JSON: {exc}") from exc

    # ---- chat with tools -------------------------------------------------
    def user_message(self, text: str) -> Any:
        from google.genai import types

        return types.Content(role="user", parts=[types.Part.from_text(text=text)])

    def model_message(self, text: str) -> Any:
        from google.genai import types

        return types.Content(role="model", parts=[types.Part.from_text(text=text)])

    def tool_results_message(self, calls: list[ToolCall], results: list[Any]) -> Any:
        from google.genai import types

        return types.Content(
            role="user",
            parts=[
                types.Part.from_function_response(name=c.name, response={"result": r})
                for c, r in zip(calls, results, strict=True)
            ],
        )

    def _declarations(self, tools: list[Callable[..., Any]]) -> list[Any]:
        from google.genai import types

        key = hash(tuple(id(t) for t in tools))
        if key not in self._decl_cache:
            self._decl_cache[key] = [
                types.FunctionDeclaration.from_callable_with_api_option(callable=t) for t in tools
            ]
        return self._decl_cache[key]

    async def step(self, history: list[Any], tools: list[Callable[..., Any]], system: str) -> StepResult:
        from google.genai import types

        config = types.GenerateContentConfig(
            system_instruction=system,
            tools=[types.Tool(function_declarations=self._declarations(tools))],
            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
            temperature=0.3,
        )
        resp = await self._generate(history, config)
        if not resp.candidates or resp.candidates[0].content is None:
            return StepResult(text="Sorry, I couldn't produce an answer. Please rephrase.")
        content = resp.candidates[0].content
        calls = [
            ToolCall(name=fc.name, args=dict(fc.args or {}), id=fc.id) for fc in (resp.function_calls or [])
        ]
        text = None if calls else "".join(p.text for p in (content.parts or []) if getattr(p, "text", None))
        return StepResult(text=text, calls=calls, content=content)


@lru_cache
def get_llm() -> GeminiLLM | None:
    s = get_settings()
    if not s.gemini_api_key:
        log.info("llm.disabled reason=no_gemini_api_key")
        return None
    return GeminiLLM(s.gemini_api_key, s.gemini_model, fallback_model=s.gemini_fallback_model)
