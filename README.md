# Raasta: Twin Cities Transit & Travel Agent

An agentic transport and travel assistant for **Islamabad and Rawalpindi**, built for mobile (Android/iOS) and web.

| Feature | What it does |
|---|---|
| **Transit** | Metrobus Red / Orange / Green / Blue lines and electric feeder buses on a map, with station info and journey planning. Every line shows a `verified` / `stations_complete` badge, so unconfirmed data is never presented as fact. |
| **Alerts** | Road closures, accidents, VIP movement, protests and flooding, from public news RSS, official Instagram accounts (Graph API), an opt-in WhatsApp forward bot, and in-app crowd reports. Gemini extracts structured incidents from English, Urdu or Roman Urdu text. Reports are deduplicated and expire automatically. HIGH alerts trigger a push notification. |
| **Reroute** | Free OpenStreetMap routing (OSRM), no key needed. If the fastest route passes a reported blockage, the backend switches to an alternative or forces a detour via-point around it. Transit journeys skip blocked segments. |
| **Trip planner** | Takes dates, interests, budget and pace, and returns a day-by-day itinerary (landmarks grouped by area, plus lunch and dinner nearby). Uses the curated OSM list plus OpenStreetMap search (Nominatim). Gemini only reorders stops and writes notes, and cannot invent places. |
| **Offline** | Asks whether you want an offline map, then which layers to keep. Downloads an OpenStreetMap vector-tile pack (MapLibre) for the twin cities and saves the chosen layers on the device. |
| **Ask** | A chat assistant (Gemini function calling) that uses all of the above as tools. |

**Hosting:** everything can run on free tiers (Render + Neon + Cloudflare Pages + a shared APK). See [DEPLOY.md](DEPLOY.md).

## Incident data policy
Only legitimate sources are used. Private WhatsApp groups are **not** scraped: that would harvest people's private messages and break WhatsApp's terms. Instead, anyone can deliberately **forward** an alert to the bot's number, and only the message text is stored, never the sender's number. Instagram data comes only from public posts of official/business accounts, via the official Graph API.

## Layout
```
backend/   FastAPI + SQLModel + Gemini agent + ingestion pipeline (Python 3.12+)
  data/    transit lines/stations, gazetteer, attractions (coordinates from OpenStreetMap/Nominatim)
  scripts/ one-off data builders (geocode_stations.py, geocode_places.py)
app/       Expo (React Native + Expo Router) app for Android, iOS and web
```

## Run the backend
```bash
python -m venv .venv && source .venv/bin/activate
pip install -e "backend[dev]"
cp backend/.env.example backend/.env     # add GEMINI_API_KEY (the only key needed)
uvicorn app.main:app --app-dir backend --reload --host 0.0.0.0 --port 8000
# docs: http://localhost:8000/docs
```
**Maps need no key.** The backend uses free OpenStreetMap services: OSRM for driving routes and Nominatim for geocoding and place search (set `OSRM_URL` / `NOMINATIM_URL` to self-hosted instances for production; the public servers are rate-limited). Routes use typical road speeds (no live traffic). Blockage-aware rerouting still works. Without `GEMINI_API_KEY`, only the Ask assistant returns `503 not_configured`.

Tests and lint:
```bash
cd backend && ../.venv/bin/python -m pytest -q && ../.venv/bin/ruff check .
```

## Run the app
```bash
cd app
cp .env.example .env    # EXPO_PUBLIC_API_URL
npx expo start --web    # web
npx expo run:android    # Android dev build (needed for MapLibre offline maps; Expo Go can't load it)
```
- Android emulator: set `EXPO_PUBLIC_API_URL=http://10.0.2.2:8000`. On a physical phone, use your computer's LAN IP.
- All maps (web, Android, iOS, offline) use MapLibre with free OpenStreetMap tiles from OpenFreeMap: no map key. The phone map needs the development build (`npx expo run:android`); Expo Go can't load MapLibre.

## Demo script
1. **Map**: show the metro lines, tap a station.
2. **Alerts**: run `curl -X POST localhost:8000/webhooks/twilio-whatsapp -d 'Body=Faizabad pe containers, Murree Road band hai'`, or report one in the app and upvote it twice.
3. **Route**: drive from Saddar to Blue Area. A red banner appears with an alternative route.
4. **Trip**: plan 2 days for history and food to get an itinerary with restaurants.
5. **Ask**: "Metro se airport kaise jaun?"
6. **Offline**: pick layers, download, switch to airplane mode. The map still works.

## Data sources
- Transit facts: Dawn, Express Tribune, ProPakistani, Profit (2024–2026), plus Wikipedia for Red Line stations. Each line carries a `source_url`.
- Coordinates: © OpenStreetMap contributors (ODbL), via Nominatim, with manual review. Unresolved stations are listed in `stations.json` and never guessed.
