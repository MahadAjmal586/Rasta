# Implementation Report: Raasta — Twin Cities Transit Agent

## Summary
Raasta is an agentic transport assistant for Islamabad and Rawalpindi. It has:
- A FastAPI backend that covers transit data and routing, incident ingestion, rerouting around blockages, a trip planner and a Gemini tool-calling agent.
- An Expo app for Android, iOS and web with five tabs (Map, Alerts, Route, Trip, Offline) and an "Ask" assistant.
- Maps: Google Maps when online (react-native-maps on native, @vis.gl on web). The opt-in offline mode uses MapLibre with OpenStreetMap (OpenFreeMap) tiles.
- Theme: cream, white and light green. No stock or AI imagery; the UI uses lucide icons only.

## Assessment vs Reality

| Metric | Predicted (Plan) | Actual |
|---|---|---|
| Complexity | XL | XL |
| Confidence | 7/10 | Backend fully verified. App type-checks and builds for web, but was not visually tested on a device. |
| Files | ~60 | Backend ~40 (incl. 6 test files, 4 data files). App ~25 source files (~2.8k lines). |

## Tasks Completed

| # | Task | Status | Notes |
|---|---|---|---|
| 1–3 | Backend core, models, DB | Done | |
| 4 | Transit data | Done | Deviated: Nominatim instead of Overpass (IP banned); 4 stations unresolved and left out, never invented |
| 5 | Transit graph / journeys | Done | Added a taxi access leg; only verified lines are routed |
| 6 | Google Maps client | Done | |
| 7 | Rerouting | Done | Perpendicular detour via-points when every route is blocked |
| 8 | Ingest pipeline | Done | RSS + Instagram Graph API + WhatsApp opt-in webhook (Meta and Twilio) + crowd reports |
| 9 | Trip planner | Done | k-means days + Gemini polish; invented place IDs are rejected |
| 10 | Agent + API routers | Done | Route endpoints split into `/routes/drive` and `/routes/transit` |
| 11 | App scaffold/config | Done | Expo SDK 58, expo-router |
| 12 | Map tab | Done | |
| 13 | Alerts tab | Done | Votes, report with map pick, push registration |
| 14 | Route tab | Done | Car/transit toggle, blocked banner, alternatives |
| 15 | Trip tab | Done | |
| 16 | Offline tab | Done | Asks first, then a layer checklist and MapLibre pack download |
| 17 | Ask modal | Done | Uses the non-streaming JSON endpoint (works on native without SSE polyfills) |

## Validation Results

| Level | Status | Notes |
|---|---|---|
| Static analysis | Pass | `ruff check` clean; `tsc --noEmit` 0 errors |
| Unit tests | Pass | 55 backend tests |
| Build | Pass | `expo export -p web` produced 12 bundles |
| Integration | Pass (backend) | Live uvicorn: health, lines, journeys, live RSS ingest, trip plan; CORS checked from the web origin |
| UI / device | Not run | No Chrome on this machine, and Firefox headless screenshots failed. Needs a manual run (`npx expo start --web`, then an Android dev build). |

## Deviations from Plan
- No git repo exists, so no branch was created.
- Overpass was replaced by Nominatim with manual review, because the Overpass endpoints ban this IP.
- Some files were consolidated (`ingest/sources.py`, `services/google_maps.py`, `services/llm.py`, `routers/misc.py`).
- `/routes/plan` was split into `/routes/drive` and `/routes/transit`.
- Transit journeys add a taxi or rickshaw access leg (up to 5 km) when no station is within walking distance.
- Unverified lines (Green, Blue, Rawalpindi e-buses) are drawn dashed and labelled "Unconfirmed", but are not used for routing.
- Private WhatsApp group scraping was declined (privacy and ToS). It is replaced by an opt-in forward bot plus the official Instagram Graph API.
- Offline points of interest (hospitals, pharmacies, police, fuel, ATMs, mosques) come from the downloaded OSM vector tiles, not from backend data.

## Issues Encountered
- SQLModel needs tz-aware datetimes, so `utcnow()` was fixed to return them.
- Several Nominatim matches were wrong (Potohar, N-5, G-10 and others). They were patched or removed.
- App type fixes: the `maplibre-gl` namespace import, the `@types/google.maps` reference, and removing `splash` from `ExpoConfig` (SDK 58).

## Known Limitations / Next Steps
- [ ] Set `GOOGLE_MAPS_SERVER_KEY`, `GEMINI_API_KEY` (backend) and `EXPO_PUBLIC_GOOGLE_MAPS_KEY` (app). Without them, driving routes and the assistant return a clear "not configured" error, and the web map falls back to MapLibre.
- [ ] Run `eas init` so push tokens can be issued.
- [ ] Do a manual UI pass on web and an Android dev build before the 12 Dec demo.
- [ ] Verify the Green/Blue and Rawalpindi e-bus stop lists against official sources, then flip `verified`.
- [ ] `/code-review`, then commit.
