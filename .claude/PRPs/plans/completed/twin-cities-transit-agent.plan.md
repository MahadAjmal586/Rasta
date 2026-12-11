# Plan: Twin Cities Transit & Travel Agent (Islamabad + Rawalpindi) — Hackathon MVP

## Summary
An agentic mobile + web app for Islamabad/Rawalpindi that (1) shows all government public transport (Metrobus Red/Orange/Green/Blue lines, electric feeder buses, women-only/pink buses where they exist), (2) ingests and pushes road-block / VIP-movement / accident alerts, (3) recomputes routes around blockages, (4) plans multi-day tours with landmarks and restaurants, and (5) lets users download an offline map with the layers they choose. Backend is Python (FastAPI + Gemini function-calling agent); frontend is a single Expo React Native codebase targeting Android, iOS and web. Visual style: light green / white / cream, clean, no AI-generated imagery.

## User Story
As a commuter or visitor in Islamabad/Rawalpindi,
I want one app that knows every government bus/metro line, warns me about blocked roads, reroutes me, and plans my sightseeing days,
So that I can move around the twin cities quickly and confidently, even without internet.

## Problem → Solution
Transit info is scattered (news posts, police social accounts, word of mouth); closures surface on WhatsApp/Instagram after you are already stuck; Google Maps has no idea a container blockade is up; tourists have no local itinerary tool →
One app: verified transit catalogue + live incident feed (official sources + crowd reports + opt-in WhatsApp bot) + incident-aware routing + AI tour planner + user-curated offline map.

## Metadata
- **Complexity**: XL (greenfield, 2 apps, 3 external APIs, agent) — scoped down to an MVP
- **Source PRD**: N/A (free-form request)
- **PRD Phase**: N/A
- **Estimated Files**: ~45
- **Deadline assumption**: "12 date" read as **12 Dec 2026** (4 days from 8 Dec). If it means 12 days, keep the same order and use the buffer for polish + Phase 2 items.

---

## Decisions (from user Q&A)

| Topic | Decision |
|---|---|
| Frontend | **Expo (React Native) + Expo Router**, TypeScript, one codebase → Android / iOS / web |
| Backend | **Python 3.13 + FastAPI** (project already has a 3.13 `.venv`) |
| LLM | **Google Gemini API** via the `google-genai` SDK, function calling. Model ID from env `GEMINI_MODEL` (check the current Flash model in AI Studio; e.g. `gemini-flash-latest`) |
| Online maps | Google Maps Platform: Maps SDK (mobile), Maps JavaScript API (web), **Routes API** (`computeRoutes`), **Places API (New)**, Geocoding API |
| Offline maps | **MapLibre React Native** + free OpenStreetMap vector tiles (OpenFreeMap style), downloaded as an offline pack for the twin-cities bounding box |
| Incident sources | Official/public feeds (news RSS, official Instagram accounts via the Graph API), in-app crowd reports, opt-in WhatsApp bot, Google traffic-aware ETAs |

### Not doing: scraping private WhatsApp groups
The user also ticked "scrape WhatsApp/Instagram anyway". This plan **does not include scraping private WhatsApp groups**. It would harvest other people's private messages without their consent, it breaks WhatsApp's terms, and the scraper account would get banned during the demo. The same signal comes in legitimately through:
- **The opt-in WhatsApp bot.** Group admins or members **forward** an alert to the app's number; only forwarded text is stored, never sender identities.
- **Public Instagram posts** from official accounts (Islamabad/Rawalpindi Traffic Police, the transit operator, news outlets), read with the official Instagram Graph API *Business Discovery* endpoint. That endpoint returns public posts of business/creator accounts.

Every source is a pluggable `IncidentSource` adapter (Task 6), so a new legitimate feed can be added later without touching the pipeline.

---

## UX Design

### Before
```
┌─────────────────────────────────────────────┐
│ Commuter: checks 3 WhatsApp groups + Insta  │
│ → guesses if Faizabad / Srinagar Hwy open   │
│ → Google Maps says 20 min, reality: blocked │
│ Tourist: googles "things to do Islamabad",  │
│ builds itinerary by hand, no offline map    │
└─────────────────────────────────────────────┘
```

### After
```
┌──────────── Bottom tab bar (5 tabs) ─────────────┐
│ [Map]  [Alerts•3]  [Route]  [Trip]  [Offline]    │
└──────────────────────────────────────────────────┘
Map:     colored metro lines + stations + e-bus routes,
         line filter chips, tap station → lines, hours, fare
Alerts:  live cards (severity color, area, source, age),
         "Report blockage" FAB, push notification on new HIGH
Route:   From / To / mode (car | transit) → route on map;
         if blocked → red banner "Blocked at Faizabad"
         + alternative routes ranked by ETA
Trip:    days / start date / end date / interests / budget
         → AI itinerary day-by-day, map with numbered stops,
         restaurants near each cluster
Offline: "Download Islamabad + Rawalpindi (~60 MB)"
         + checklist of layers to save (transit, hospitals,
         police, petrol, ATMs, mosques, my trip, saved places)
Floating "Ask" button → chat with the agent (all tools)
```

### Interaction Changes
| Touchpoint | Before | After | Notes |
|---|---|---|---|
| Transit lookup | News articles | Map + line list | Seeded data, `verified` flag per line |
| Road block info | WhatsApp rumours | Alerts tab + push | Deduped, severity, expiry |
| Rerouting | Manual | Auto-detect + alternatives | Routes API alternatives + detour waypoints |
| Tour planning | Manual googling | Form → itinerary | Gemini + Places API |
| Offline | None | Download pack + chosen layers | Mobile only; web shows "use the app" |
| Assistant | None | Chat FAB | Gemini agent with all tools |

---

## Mandatory Reading

Greenfield project. Only `main.py` (empty) and `.venv` (Python 3.13.5) exist; Node 22.23 / npm 10.9 are installed. There are no codebase files to read. Read these docs first instead:

| Priority | Source | Why |
|---|---|---|
| P0 | https://ai.google.dev/gemini-api/docs/function-calling | Agent tool loop (`google-genai`) |
| P0 | https://developers.google.com/maps/documentation/routes/compute_route_directions | `computeRoutes`, `computeAlternativeRoutes`, intermediates, field mask |
| P0 | https://maplibre.org/maplibre-react-native/docs/setup/getting-started | Expo config plugin, dev build, OfflineManager |
| P1 | https://developers.google.com/maps/documentation/places/web-service/text-search | Places (New) Text Search + field masks |
| P1 | https://docs.expo.dev/router/introduction/ | Tabs layout, platform-specific files |
| P1 | https://docs.expo.dev/push-notifications/overview/ | Expo push tokens |
| P2 | https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/business_discovery | Public posts of official accounts |
| P2 | https://developers.facebook.com/docs/whatsapp/cloud-api/guides/set-up-webhooks (or Twilio WhatsApp Sandbox) | Opt-in forward bot |
| P2 | https://wiki.openstreetmap.org/wiki/Overpass_API | Pull Metrobus stations/route geometry |

## External Documentation — key insights

```
KEY_INSIGHT: Use the google-genai SDK (`from google import genai`; `genai.Client()`); google-generativeai is legacy.
APPLIES_TO: backend/app/agent/*
GOTCHA: Model IDs change often; read GEMINI_MODEL from env, never hard-code.

KEY_INSIGHT: Routes API v2 needs the header `X-Goog-FieldMask` (e.g. routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.description). Without it you get an error.
APPLIES_TO: services/google_routes.py
GOTCHA: routingPreference TRAFFIC_AWARE only works with travelMode DRIVE. TRANSIT mode is weak in Pakistan, so transit routing uses our own line graph (Task 8).

KEY_INSIGHT: There is no "avoid this road" parameter. Strategy: ask for computeAlternativeRoutes=true, drop routes whose polyline passes within R metres of an active incident, and if none survive, add detour intermediates (`via: true`) offset ~1.5 km perpendicular on either side of the incident.
APPLIES_TO: services/reroute.py

KEY_INSIGHT: Google Maps ToS forbids caching Google tiles/content for offline use, so offline = OSM via MapLibre.
APPLIES_TO: Offline tab
GOTCHA: MapLibre RN needs an Expo **dev build** (`npx expo run:android` / EAS), NOT Expo Go. v11 requires the New Architecture and RN ≥ 0.80. PMTiles streaming works, but PMTiles are NOT cached by offline packs. Use a normal vector style URL (OpenFreeMap `https://tiles.openfreemap.org/styles/liberty`) with OfflineManager.createPack over a bbox, zoom 10–16.

KEY_INSIGHT: react-native-maps does not support web. Use platform files: `MapView.native.tsx` (react-native-maps, PROVIDER_GOOGLE) and `MapView.web.tsx` (@vis.gl/react-google-maps).
APPLIES_TO: app/components/map/*

KEY_INSIGHT (transit facts, from news Feb–Jun 2026, verify before demo):
 - Metrobus: Red Line (Saddar Rawalpindi ↔ Pak Secretariat), Orange Line (Peshawar Morr ↔ New Islamabad Airport), Green Line (Peshawar Morr ↔ Bhara Kahu), Blue Line (Peshawar Morr ↔ Gulberg/Rawat side).
 - Islamabad electric feeder buses: ~160 buses on ~21 routes (Feb 2026), extended to Rawat; 20 more routes announced for 2026-27.
 - Rawalpindi electric buses: 10 routes / 80 buses planned (Nov 2025), e.g. Railway Station ↔ LHC Rawalpindi Bench, Koral Chowk ↔ Fawara Chowk, Umar Baig Chowk ↔ Mandi Mor, Faizabad ↔ Tramri Chowk; only some routes were running at last report.
 - "Pink" women-only bus: could not be confirmed for the twin cities → include only if verified; show `verified:false` badge otherwise.
APPLIES_TO: data/transit/*.json (Task 3)
```

---

## Architecture

```
                ┌────────────── Expo app (Android / iOS / Web) ──────────────┐
                │ Map · Alerts · Route · Trip · Offline · Ask(chat)          │
                │ react-native-maps / @vis.gl google maps (online)           │
                │ MapLibre RN + OpenFreeMap + expo-sqlite layers (offline)   │
                └───────────────▲──────────────────────────┬─────────────────┘
                     REST + SSE │                          │ crowd reports
┌───────────────────────────────┴──────────────────────────▼─────────────────┐
│ FastAPI backend                                                             │
│  routers: /transit /alerts /routes /trips /agent/chat /offline/layers       │
│           /webhooks/whatsapp                                                │
│  agent/   Gemini orchestrator + tools (transit, alerts, route, places, trip)│
│  ingest/  scheduler (APScheduler, every 5 min)                              │
│           sources: rss_news · instagram_official · whatsapp_forward · crowd │
│           → extractor (Gemini JSON schema) → geocode → dedupe → store       │
│           → notifier (Expo push for HIGH severity, SSE for web)             │
│  services/ google_routes · google_places · geocode · reroute · transit_graph│
│  db: SQLite via SQLModel (Postgres later)                                   │
└─────────────────────────────────────────────────────────────────────────────┘
```

**Alternatives considered:** Flutter (rejected, user chose Expo); a separate Next.js web app (rejected, twice the work); a LangChain agent framework (rejected, the plain Gemini function-calling loop is simpler and easier to debug in 4 days); Postgres/PostGIS (deferred, SQLite + haversine is enough for an MVP).

---

## Conventions to establish (greenfield — "Patterns to Mirror")

No existing code exists, so these are the patterns every new file must follow.

### NAMING_CONVENTION
```python
# backend: snake_case modules/functions, PascalCase Pydantic/SQLModel classes
# backend/app/services/google_routes.py
async def compute_routes(origin: LatLng, destination: LatLng, *, alternatives: bool = True) -> list[RouteOption]: ...
```
```ts
// app: PascalCase components, camelCase hooks prefixed "use", kebab-case route files
// app/src/components/AlertCard.tsx, app/src/hooks/useAlerts.ts, app/app/(tabs)/trip.tsx
export function AlertCard({ alert }: { alert: Incident }) { ... }
```

### ERROR_HANDLING
```python
# backend/app/core/errors.py
class AppError(Exception):
    def __init__(self, code: str, message: str, status: int = 400):
        self.code, self.message, self.status = code, message, status

class UpstreamError(AppError):   # Google / Gemini / IG failures
    def __init__(self, service: str, detail: str):
        super().__init__("upstream_error", f"{service}: {detail}", 502)

# registered in main.py → JSON {"error": {"code": ..., "message": ...}}
```
Rules: never swallow exceptions; external calls use `httpx.AsyncClient(timeout=10)` and raise `UpstreamError`. If an ingest source fails, log it and skip that source for this run only; the other sources still run.

### LOGGING_PATTERN
```python
import logging
log = logging.getLogger(__name__)
log.info("ingest.run source=%s fetched=%d new=%d", source.name, fetched, new)
```
Use `event.name key=value` style. Never log API keys, phone numbers or raw WhatsApp sender IDs.

### DATA ACCESS (repository)
```python
# backend/app/repositories/incidents.py
def list_active(session: Session, *, now: datetime) -> list[Incident]:
    return session.exec(select(Incident).where(Incident.expires_at > now)).all()
```

### SERVICE / TOOL PATTERN (agent)
```python
# backend/app/agent/tools.py — each tool = plain typed function + docstring (Gemini reads it)
def get_active_incidents(area: str | None = None) -> list[dict]:
    """Return active road closures/accidents in Islamabad/Rawalpindi, optionally filtered by area name."""
```

### TEST_STRUCTURE
```python
# backend/tests/test_reroute.py — pytest, external APIs mocked with respx
def test_route_crossing_incident_is_flagged(sample_route, faizabad_incident):
    assert route_is_blocked(sample_route, [faizabad_incident], radius_m=300)
```

### UI THEME (single source of truth)
```ts
// app/src/theme.ts
export const colors = {
  cream: '#FAF6EC',      // app background
  white: '#FFFFFF',      // cards, sheets
  mint: '#DCEFE2',       // chips, selected states
  green: '#8CC7A1',      // accents, active tab
  greenDark: '#2F6B47',  // text on light green / primary buttons (AA contrast)
  ink: '#1F2A24',        // body text
  muted: '#6B7A70',
  danger: '#C8553D', warning: '#E0A43B', // incident severity only
};
export const radius = { sm: 8, md: 14, lg: 22 };
export const space = (n: number) => n * 4;
```
Rules: no AI-generated illustrations or stock hero images. Use `lucide-react-native` icons, map-first layouts and plain typography (Inter via expo-font). Metro line colors keep their official red/orange/green/blue, because those carry meaning.

---

## Files to Change

| File | Action | Justification |
|---|---|---|
| `main.py` | DELETE/UPDATE | Replace with `backend/` package (or make it `uvicorn` launcher) |
| `backend/pyproject.toml` | CREATE | deps: fastapi, uvicorn[standard], sqlmodel, httpx, google-genai, polyline, apscheduler, feedparser, pydantic-settings, exponent-server-sdk; dev: pytest, pytest-asyncio, respx, ruff |
| `backend/.env.example` | CREATE | GOOGLE_MAPS_SERVER_KEY, GEMINI_API_KEY, GEMINI_MODEL, IG_ACCESS_TOKEN, IG_USER_ID, WHATSAPP_VERIFY_TOKEN, WHATSAPP_TOKEN, DATABASE_URL |
| `backend/app/main.py` | CREATE | App factory, CORS, error handlers, routers, scheduler startup |
| `backend/app/core/{config,errors,db}.py` | CREATE | Settings, AppError, SQLModel engine |
| `backend/app/models/{transit,incident,trip,device}.py` | CREATE | SQLModel tables + Pydantic DTOs |
| `backend/app/repositories/{transit,incidents,devices}.py` | CREATE | Data access |
| `backend/app/services/google_routes.py` | CREATE | computeRoutes wrapper |
| `backend/app/services/google_places.py` | CREATE | Places (New) text search |
| `backend/app/services/geocode.py` | CREATE | Area name → lat/lng (gazetteer first, then Google Geocoding, bounded to twin cities) |
| `backend/app/services/reroute.py` | CREATE | Blocked-route detection + detours |
| `backend/app/services/transit_graph.py` | CREATE | Station graph, nearest station, transit journey (BFS with transfers) |
| `backend/app/services/trip_planner.py` | CREATE | Itinerary builder |
| `backend/app/ingest/sources/{base,rss_news,instagram_official,whatsapp_forward,crowd}.py` | CREATE | Pluggable sources |
| `backend/app/ingest/{extractor,pipeline,notifier}.py` | CREATE | Gemini extraction, dedupe, push |
| `backend/app/agent/{tools,orchestrator,prompts}.py` | CREATE | Gemini agent |
| `backend/app/routers/{transit,alerts,routes,trips,agent,offline,webhooks}.py` | CREATE | HTTP API |
| `backend/data/transit/{lines,stations}.json` | CREATE | Seed transit data |
| `backend/data/gazetteer.json` | CREATE | Known chowks/landmarks → coords (Faizabad, Zero Point, Kutchery, Murree Rd, Srinagar Hwy, D-Chowk…) |
| `backend/data/attractions.json` | CREATE | Curated fallback POIs |
| `backend/scripts/fetch_osm_transit.py` | CREATE | Overpass → stations/line geometry |
| `backend/tests/*` | CREATE | Unit tests |
| `app/` (Expo project) | CREATE | `npx create-expo-app@latest app` |
| `app/app.config.ts` | CREATE | Google Maps keys, MapLibre plugin, notifications plugin |
| `app/app/_layout.tsx`, `app/app/(tabs)/{_layout,index,alerts,route,trip,offline}.tsx`, `app/app/ask.tsx` | CREATE | Screens |
| `app/src/theme.ts`, `app/src/api/client.ts`, `app/src/types.ts` | CREATE | Shared |
| `app/src/components/map/MapView.{native,web}.tsx` | CREATE | Google map per platform |
| `app/src/components/map/OfflineMap.{native,web}.tsx` | CREATE | MapLibre (native) / notice (web) |
| `app/src/components/{AlertCard,LineChip,StationSheet,RouteCard,ItineraryDay,LayerToggle,ChatBubble}.tsx` | CREATE | UI |
| `app/src/hooks/{useAlerts,useTransit,usePushToken,useOfflineLayers}.ts` | CREATE | Data hooks |
| `README.md` | CREATE | Setup + demo script |

## NOT Building (MVP)

- Scraping private WhatsApp groups (see Decisions)
- User accounts / login (anonymous device ID only)
- Real-time bus GPS positions (no public feed exists; show schedules/headways)
- Ticketing, card top-up or payments
- Turn-by-turn voice navigation
- Offline routing (offline = map + saved layers only)
- Offline download on the web build (web shows a notice; PWA later)
- Urdu UI (structure strings for i18n, ship English first)
- Admin moderation dashboard (crowd reports auto-expire + vote threshold instead)

---

## Step-by-Step Tasks

### Day 1 — Backend foundation + transit data

#### Task 1: Scaffold backend
- **ACTION**: Create `backend/` with pyproject, settings, the app factory and a health route.
- **IMPLEMENT**: `pydantic-settings` `Settings` reads `.env`; `create_app()` adds CORS (`*` for dev), the AppError handler, and `GET /health`. Run with `uvicorn app.main:app --reload --app-dir backend`.
- **MIRROR**: ERROR_HANDLING, LOGGING_PATTERN
- **IMPORTS**: `fastapi`, `pydantic_settings.BaseSettings`, `sqlmodel.SQLModel, create_engine, Session`
- **GOTCHA**: Use the existing `.venv` (Python 3.13); `pip install -e backend[dev]`. Add `.env` to `.gitignore`.
- **VALIDATE**: `curl localhost:8000/health` → `{"status":"ok"}`

#### Task 2: Models
- **ACTION**: Define the tables.
- **IMPLEMENT**:
  - `TransitLine(id, name, mode: metro|ebus|feeder|women_only, operator, color, fare_pkr, hours, headway_min, polyline: list[[lat,lng]], verified: bool, source_url)`
  - `Station(id, name, lat, lng, line_ids: list[str])` (JSON column)
  - `Incident(id, kind: closure|accident|vip_movement|protest|construction|flooding|other, severity: low|medium|high, title, summary, area_name, lat, lng, radius_m, source, source_url, confidence: float, upvotes, downvotes, created_at, expires_at, fingerprint)`
  - `Device(id, expo_push_token, created_at)`
- **MIRROR**: NAMING_CONVENTION
- **GOTCHA**: Store `expires_at` (default: accidents 2h, closures 6h, VIP 1h) so stale alerts disappear on their own.
- **VALIDATE**: `pytest tests/test_models.py` creates and queries an in-memory SQLite.

#### Task 3: Transit seed data + loader
- **ACTION**: Build `data/transit/lines.json` and `stations.json`; load them at startup.
- **IMPLEMENT**: `scripts/fetch_osm_transit.py` queries Overpass for `relation[route=bus]` in bbox `33.45,72.80,33.80,73.30` where network/name matches Metro/Metrobus/electric. It writes stations and polylines, and a human then hand-checks names. Hand-add line metadata (color, fare, hours, operator, `source_url`, `verified`). Feeder/e-bus routes with no OSM geometry get endpoint stops only and `verified:false`.
- **GOTCHA**: OSM may be incomplete for new e-bus routes. Never invent coordinates; mark them unverified. Overpass is rate-limited, so run the script once and commit the JSON.
- **VALIDATE**: `GET /transit/lines` returns ≥ 4 metro lines; each station has lat in [33.4, 33.9] and lng in [72.8, 73.4].

#### Task 4: Transit API + graph
- **ACTION**: `/transit/lines`, `/transit/lines/{id}`, `/transit/stations/nearest?lat&lng`, `/transit/journey?from_lat&from_lng&to_lat&to_lng`.
- **IMPLEMENT**: `transit_graph.py` builds an adjacency list from ordered stations per line, plus transfer edges between stations within 250 m. Journey = walk to the nearest station (≤ 1.5 km) → BFS fewest-transfers path → walk from the last station. Return legs with line color.
- **GOTCHA**: The same physical station (e.g. Peshawar Morr) appears on several lines; merge by name+distance.
- **VALIDATE**: test: Saddar → Pak Secretariat = one Red Line leg.

### Day 2 — Incidents pipeline + rerouting

#### Task 5: Geocoding gazetteer
- **ACTION**: `services/geocode.py`
- **IMPLEMENT**: Look up the lowercased area name in `gazetteer.json` (≈60 chowks/roads/sectors such as "faizabad", "zero point", "d-chowk", "kutchery", "murree road", "srinagar highway", "expressway", "6th road", "saddar", "g-9", "f-6" and so on). On a miss, call Google Geocoding with `bounds` set to the twin-cities bbox plus `region=pk`, and reject results outside the bbox.
- **VALIDATE**: test "Faizabad interchange" → ~33.664, 73.084.

#### Task 6: Incident sources (adapters)
- **ACTION**: `ingest/sources/base.py`: `class IncidentSource(Protocol): name: str; async def fetch(self) -> list[RawItem]` where `RawItem(text, url, published_at, source)`.
- **IMPLEMENT**:
  - `rss_news.py`: `feedparser` over a configurable list of news RSS feeds (Islamabad/Rawalpindi sections). Keep only items from the last 12h that match keywords (`blocked|closed|container|protest|accident|diversion|traffic|VIP|route`).
  - `instagram_official.py`: Graph API `GET /{IG_USER_ID}?fields=business_discovery.username({handle}){media.limit(10){caption,permalink,timestamp}}` for a configurable list of official handles. Skip silently when `IG_ACCESS_TOKEN` is unset.
  - `whatsapp_forward.py`: no polling. `POST /webhooks/whatsapp` (Meta Cloud API, or the Twilio sandbox for a faster hackathon setup) pushes message text into the pipeline and replies "Thanks, we'll verify". The handler drops sender numbers before storage.
  - `crowd.py`: `POST /alerts/report {lat,lng,kind,note}` → an incident with `confidence=0.4` and `source="crowd"`. Votes go through `POST /alerts/{id}/vote`. It is shown publicly once upvotes ≥ 2 or confidence ≥ 0.6.
- **GOTCHA**: The Meta WhatsApp Cloud API needs a Meta app and a test number, which takes about an hour. If blocked, use the Twilio WhatsApp Sandbox. The IG Business Discovery endpoint needs *your own* IG Business account linked to a Facebook Page.
- **VALIDATE**: each source has a unit test with recorded fixtures (respx).

#### Task 7: Extraction + pipeline + notifier
- **ACTION**: `ingest/extractor.py`, `pipeline.py`, `notifier.py`; APScheduler job every 5 min.
- **IMPLEMENT**: Gemini call with `response_mime_type="application/json"` and `response_schema=ExtractedIncident` (is_incident, kind, severity, area_name, road_names[], summary, expected_duration_min). Then: skip when `is_incident=false`, geocode, and compute `fingerprint = kind + rounded(lat,lng,3) + date-hour`. Within 2h, a matching fingerprint or a match within 500 m increments the existing incident's confidence instead of inserting. New `high` incidents → Expo push to all devices (`exponent_server_sdk`), plus an SSE event on `/alerts/stream`.
- **GOTCHA**: Cap Gemini calls per run (e.g. 30) to stay within free-tier limits. Hash `RawItem.url` so the same post is never re-processed. Text is often Urdu or Roman Urdu; say so in the prompt.
- **VALIDATE**: fixture "Faizabad se Murree Road container laga diye gaye, traffic band" → closure/high/Faizabad.

#### Task 8: Routes + rerouting
- **ACTION**: `services/google_routes.py`, `services/reroute.py`, `POST /routes/plan {origin, destination, mode: drive|transit}`.
- **IMPLEMENT**:
  - drive: `computeRoutes` with `travelMode=DRIVE`, `routingPreference=TRAFFIC_AWARE`, `computeAlternativeRoutes=true`, field mask `routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.description,routes.legs.steps.navigationInstruction`.
  - Decode polylines (`polyline` lib), then call `route_is_blocked(route, incidents, radius_m=max(incident.radius_m, 300))` using point-to-segment haversine distance.
  - If every route is blocked: compute 2 detour points 1.5 km perpendicular to the origin→destination bearing at the incident, and request each with `intermediates=[{via:true, location}]`. Return the fastest unblocked route.
  - Response: `{ primary, alternatives[], blocked_by: Incident[], reason }`.
  - transit: reuse `transit_graph` journey; flag legs whose segment geometry crosses an incident.
- **GOTCHA**: The Routes API bills per request, so cache identical requests for 60s. Set API-key restrictions in the Cloud Console.
- **VALIDATE**: unit test with a mocked Routes response + Faizabad incident → `primary` ≠ the blocked route, and `blocked_by` is non-empty.

### Day 3 — Agent, trip planner, app shell

#### Task 9: Trip planner
- **ACTION**: `services/google_places.py`, `services/trip_planner.py`, `POST /trips/plan`.
- **IMPLEMENT**: Input `{start_date, end_date, days?, start_location?, interests[], budget: low|mid|high, pace: relaxed|normal|packed}`. `days = (end - start) + 1` must be in 1..10, and a mismatch with `days` → 422. Gather candidates with Places Text Search ("tourist attractions in Islamabad", "… in Rawalpindi", "restaurants near {cluster}"; field mask `places.id,places.displayName,places.location,places.rating,places.userRatingCount,places.priceLevel,places.regularOpeningHours`), merged with `attractions.json` (Faisal Mosque, Pakistan Monument, Lok Virsa, Daman-e-Koh, Pir Sohawa, Saidpur Village, Rawal Lake, Lake View Park, Shakarparian, Centaurus, Raja Bazaar, Ayub Park, Taxila day-trip…). Group them into k = days clusters with simple k-means on lat/lng. Gemini orders the stops and writes short notes into a structured `Itinerary` schema: days[] → stops[] (time, place_id, name, lat, lng, duration_min, note) + lunch/dinner (rating ≥ 4.2, userRatingCount ≥ 100, within 2 km of the cluster).
- **GOTCHA**: Validate every place_id the LLM returns against the candidate set, and drop invented ones. Check opening days (e.g. Lok Virsa closures).
- **VALIDATE**: test with mocked Places → 2-day plan, every stop id in candidates, 2 meals/day.

#### Task 10: Gemini agent
- **ACTION**: `agent/tools.py`, `orchestrator.py`, `POST /agent/chat {messages[], location?}` (streamed via SSE).
- **IMPLEMENT**: Tools: `list_transit_lines`, `find_nearest_station`, `plan_transit_journey`, `get_active_incidents`, `plan_drive_route`, `search_places`, `plan_trip`. Loop: send history + tools, execute returned function calls (parallel where possible) and append the results, with at most 6 iterations. System prompt: twin-cities scope, cite incident sources, say "unverified" for `verified:false` lines, reply in the user's language (English/Urdu/Roman Urdu).
- **GOTCHA**: Tool outputs must be small JSON (truncate polylines to point counts). Never let the model invent fares/hours; they must come from tools.
- **VALIDATE**: test with a mocked Gemini client returning a function call → the tool executes and the final text is returned.

#### Task 11: Expo app scaffold + theme + navigation
- **ACTION**: `npx create-expo-app@latest app` (TypeScript, Expo Router) and add the 5 tabs + the `ask` modal.
- **IMPLEMENT**: `theme.ts` (above); `api/client.ts` with `EXPO_PUBLIC_API_URL`; `types.ts` mirroring backend DTOs. Install `react-native-maps`, `@vis.gl/react-google-maps`, `@maplibre/maplibre-react-native`, `expo-location`, `expo-notifications`, `expo-sqlite`, `lucide-react-native`, `@tanstack/react-query`.
- **GOTCHA**: MapLibre and Google Maps on native need a **dev build**: `npx expo prebuild` then `npx expo run:android`. Expo Go will crash. Put API keys in `app.config.ts` from env, never in source. Use a restricted *client* key for the app and a separate *server* key for the backend.
- **VALIDATE**: `npx tsc --noEmit` is clean; `npx expo start --web` shows the 5 tabs on a cream background.

### Day 4 — Screens, offline, polish, demo

#### Task 12: Map tab (transit)
- **IMPLEMENT**: Platform `MapView` draws line polylines in their official colors and station markers; a horizontal `LineChip` filter row; tapping a station opens `StationSheet` (lines, hours, fare, "Directions from here"); the "Locate me" button uses expo-location. Incident markers (red/amber circles) are overlaid.
- **VALIDATE**: manual check: 4 metro lines visible and filters toggle them.

#### Task 13: Alerts tab
- **IMPLEMENT**: `useAlerts` (react-query, refetch 60s; web also subscribes to SSE); `AlertCard` (severity strip color, kind icon, area, "12 min ago", source badge, 👍/👎 votes); a "Report" FAB → bottom sheet with map pin + kind + note. `usePushToken` registers the device at `POST /devices`.
- **VALIDATE**: posting a crowd report from one client → it appears on another after 2 upvotes.

#### Task 14: Route tab
- **IMPLEMENT**: From/To fields (Places Autocomplete on web; on native, a backend `/places/autocomplete` proxy so the server key stays hidden), car/transit toggle, results via `RouteCard`s. When `blocked_by` is non-empty, show a danger banner "Blocked near Faizabad: showing alternative (+7 min)". Draw the primary route in greenDark and alternatives in grey.
- **VALIDATE**: seed a Faizabad incident → Rawalpindi Saddar → Blue Area returns an alternative route avoiding it.

#### Task 15: Trip tab
- **IMPLEMENT**: Form (date pickers for start/end with days auto-computed, interest chips: history, nature, food, shopping, religious, family; budget; pace) → `ItineraryDay` accordions plus a map with numbered markers per day. "Save to offline map" button.
- **VALIDATE**: a 2-day plan renders within 20s, with a loading skeleton and no spinner-only screen.

#### Task 16: Offline tab
- **IMPLEMENT (native)**: First the app asks "Do you want an offline map?" (stored preference). If yes: a layer checklist via `LayerToggle` (Transit lines & stations, Hospitals, Police stations, Petrol pumps, ATMs, Mosques, Pharmacies, My trip, Saved places) → `GET /offline/layers?types=...` returns GeoJSON, which is saved to expo-sqlite. `OfflineManager.createPack({ name:'twin-cities', styleURL: OPENFREEMAP_LIBERTY, bounds:[[72.80,33.45],[73.30,33.80]], minZoom:10, maxZoom:16 })` with a progress bar, then `OfflineMap.native.tsx` renders MapLibre + the saved GeoJSON layers. NetInfo switches automatically to offline mode.
- **IMPLEMENT (web)**: `OfflineMap.web.tsx` shows "Offline maps are available in the mobile app" + QR/link.
- **BACKEND**: `/offline/layers` gets POIs for the requested amenity types from a pre-fetched Overpass snapshot (`data/osm_pois.geojson`, made by an extension of the Task 3 script), plus transit.
- **GOTCHA**: Estimate pack size before downloading (zoom 16 over this bbox can be 100MB+; offer "City core only, z≤15"). Respect OpenFreeMap usage: one region download per user, no bulk scraping.
- **VALIDATE**: airplane mode → the map still pans and zooms, and the chosen layers are visible.

#### Task 17: Ask (agent chat) + polish + README
- **IMPLEMENT**: Chat modal with streamed replies and tool-activity chips ("Checking alerts…"). Empty states, error toasts, consistent 14px radius cards on white over cream. README with setup, keys, the demo script, and the incident-source policy.
- **VALIDATE**: full manual demo script below.

---

## Testing Strategy

### Unit Tests (backend, pytest + respx)
| Test | Input | Expected Output | Edge Case? |
|---|---|---|---|
| journey_single_line | Saddar → Secretariat | 1 Red Line leg | |
| journey_transfer | Saddar → Airport | Red → Orange at Peshawar Morr (verify interchange) | ✓ |
| nearest_station_too_far | point in Murree | 404 / walk > 1.5 km | ✓ |
| route_blocked_detection | polyline through Faizabad + incident | True | |
| reroute_all_blocked | 2 alternatives both blocked | detour via point used | ✓ |
| extractor_roman_urdu | "Faizabad band hai" | closure/Faizabad | ✓ |
| extractor_non_incident | "Cricket match today" | is_incident=false | ✓ |
| dedupe_nearby | 2 reports 200 m apart in 30 min | 1 incident, confidence ↑ | ✓ |
| incident_expiry | expires_at past | not in /alerts | ✓ |
| trip_days_mismatch | start/end = 3 days, days=2 | 422 | ✓ |
| trip_no_hallucinated_places | LLM returns unknown id | dropped | ✓ |
| whatsapp_webhook_strips_sender | payload with phone | no phone stored | ✓ |
| agent_tool_loop_cap | model loops forever | stops at 6, returns fallback | ✓ |

### Edge Cases Checklist
- [ ] Empty input (blank From/To, no interests)
- [ ] Location permission denied → manual pick on map
- [ ] Gemini/Google quota exceeded → graceful message, cached data still shown
- [ ] No network → app switches to offline map, alerts show "last updated"
- [ ] Location outside twin cities → friendly "service area" message
- [ ] Duplicate WhatsApp forwards of the same alert

---

## Validation Commands

```bash
# Backend
source .venv/bin/activate
pip install -e "backend[dev]"
ruff check backend && ruff format --check backend
pytest backend -q
uvicorn app.main:app --app-dir backend --reload   # then: curl localhost:8000/health

# App
cd app
npx tsc --noEmit
npx expo export -p web          # web build must succeed
npx expo run:android            # dev build (MapLibre/Google Maps native)
```
EXPECT: zero lint/type errors, all tests pass, web export succeeds, Android dev build launches.

### Manual demo script
- [ ] Map tab: show 4 metro lines + e-bus routes, tap Faizabad station
- [ ] Send a WhatsApp forward "Faizabad pe containers, Murree Road band" → push notification within 1 scheduler run (or trigger `POST /ingest/run` for the demo)
- [ ] Route tab: Saddar → Blue Area → banner + alternative route
- [ ] Trip tab: 2 days, history + food → itinerary with restaurants
- [ ] Ask: "Metro se airport kaise jaun?" → transit journey answer
- [ ] Offline tab: pick layers, download, airplane mode, map still works

## Acceptance Criteria
- [ ] All 8 requested capabilities demoable (transit info, alerts, reroute, trip guide, online+offline with chosen layers, mobile + web, clean UI, green/white/cream theme)
- [ ] All validation commands pass
- [ ] No API keys in source control
- [ ] Unverified transit data clearly labelled

## Completion Checklist
- [ ] Code follows the conventions above
- [ ] AppError/UpstreamError used for all failures
- [ ] Logging in `event key=value` style, no PII
- [ ] Theme only from `theme.ts`, no hard-coded colors in components
- [ ] No AI-generated imagery
- [ ] README documents incident-source policy

## Risks
| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Transit data incomplete/out of date (new e-bus routes) | High | Medium | OSM + news sources, `verified` flag, `source_url` per line |
| Meta WhatsApp / IG API setup takes too long | High | Medium | Twilio WhatsApp sandbox; IG adapter optional; RSS + crowd always work; demo `POST /ingest/run` |
| MapLibre RN native build issues (New Arch) | Medium | High | Do the dev build on Day 3 morning, not Day 4; fallback: offline layers drawn on cached react-native-maps with OSM `UrlTile` |
| Google API billing/quota | Medium | Medium | Free credit, restricted keys, 60s route cache, field masks |
| Gemini hallucinating places/fares | Medium | Medium | Tools are the only source of facts; validate IDs |
| 4-day deadline | High | High | Strict day order; cut Instagram adapter and transit `blocked leg` flagging first |

## Notes
- If the deadline is actually 12 days, add after Day 4: Urdu UI, PWA offline for web, Postgres+PostGIS, admin moderation, deploy (Render/Fly for backend, EAS for app).
- Real-time bus positions would need operator cooperation (no open GTFS-RT feed found).
- Pink/women-only buses: no confirmation found for the twin cities. Add the line only once a source is found.
