from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = BACKEND_DIR / "data"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BACKEND_DIR / ".env", extra="ignore")

    database_url: str = f"sqlite:///{BACKEND_DIR / 'twincities.db'}"
    cors_origins: list[str] = ["*"]

    # Maps: free, keyless OpenStreetMap services. Point these at your own OSRM / Nominatim instance for
    # production use; the public demo servers below are rate-limited and best-effort.
    osrm_url: str = "https://router.project-osrm.org"
    nominatim_url: str = "https://nominatim.openstreetmap.org"
    # Photon: OSM search built for search-as-you-type (partial words, typos). Nominatim is the fallback.
    photon_url: str = "https://photon.komoot.io"
    # Nominatim's usage policy requires a descriptive User-Agent. Keep it generic (no personal data).
    maps_user_agent: str = "Raasta-TwinCities-Transit/1.0 (OpenStreetMap-based; non-commercial)"

    # Proxy for every outbound request (Gemini, OSM, news feeds, push). Empty: auto (PythonAnywhere's proxy when
    # running there, otherwise direct). "none" forces direct connections.
    outbound_proxy: str = ""

    # Gemini
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.5-flash-lite"
    # Used when the main model is rate-limited or unavailable (separate free-tier quota).
    gemini_fallback_model: str = "gemini-2.5-flash"

    # Incident ingestion
    enable_scheduler: bool = True
    ingest_interval_min: int = 5
    ingest_max_llm_calls: int = 30
    rss_feeds: list[str] = [
        "https://www.dawn.com/feeds/home",
        "https://tribune.com.pk/feed/home",
    ]
    # Instagram Graph API (Business Discovery) - public posts of official accounts only
    ig_access_token: str = ""
    ig_user_id: str = ""
    ig_handles: list[str] = []
    # Opt-in WhatsApp forward bot (Meta Cloud API webhook verify token)
    whatsapp_verify_token: str = ""


@lru_cache
def get_settings() -> Settings:
    return Settings()
