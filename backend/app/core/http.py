"""Outbound HTTP clients. Every call to Gemini, OSM, news feeds and push goes through here so a proxy applies to all."""

from __future__ import annotations

import os
from typing import Any

import httpx

from app.core.config import get_settings

# Free PythonAnywhere accounts can only reach the internet through this proxy (and only allow-listed hosts).
PYTHONANYWHERE_PROXY = "http://proxy.server:3128"


def outbound_proxy() -> str | None:
    """OUTBOUND_PROXY from settings; on PythonAnywhere, its proxy by default. None means connect directly."""
    configured = get_settings().outbound_proxy.strip()
    if configured:
        return None if configured.lower() == "none" else configured
    if os.environ.get("PYTHONANYWHERE_DOMAIN") or os.environ.get("PYTHONANYWHERE_SITE"):
        return PYTHONANYWHERE_PROXY
    return None


def async_client(**kwargs: Any) -> httpx.AsyncClient:
    proxy = outbound_proxy()
    if proxy:
        kwargs.setdefault("proxy", proxy)
    return httpx.AsyncClient(**kwargs)
