# Hosting Raasta for free

| Part | Free host | Notes |
|---|---|---|
| Backend API (FastAPI) | **Render** free web service | Sleeps after ~15 min idle; first request then takes ~30–60 s |
| Database | **Neon** free Postgres | Render's free disk is wiped on restart, so alerts live here |
| Web app | **Cloudflare Pages** | Static site, never sleeps |
| Android app | Release APK shared via **GitHub Releases** | Play Store would cost a one-time $25 |

Maps (OpenFreeMap tiles, OSRM routing, Nominatim search) are already free public services: no keys.

## 0. Put the code on GitHub

Render and Cloudflare deploy from a GitHub repo. `.gitignore` already keeps secrets out
(`.env` files, `api_a/` credentials, the local SQLite file). Check `git status` before the first commit.

## 1. Database: Neon

1. Sign up at neon.tech → create a project (pick the region closest to your Render region).
2. Copy the connection string (`postgresql://…?sslmode=require`). Tables are created automatically on first start.

## 2. Backend: Render

1. render.com → **New → Blueprint** → pick the repo. It reads `render.yaml` (plain Python, no Docker).
2. When asked, paste:
   - `DATABASE_URL` = the Neon connection string
   - `GEMINI_API_KEY` = your key from aistudio.google.com/apikey
3. When the deploy finishes, open `https://<your-service>.onrender.com/health` → `{"status":"ok",…}`.

`backend/Dockerfile` is an alternative for hosts that need a container (Hugging Face Spaces, Cloud Run, Koyeb).

## 3. Web app: Cloudflare Pages

1. dash.cloudflare.com → **Workers & Pages → Create → Pages → Connect to Git** → pick the repo.
2. Settings:
   - Root directory: `app`
   - Build command: `npx expo export -p web --output-dir dist`
   - Output directory: `dist`
   - Environment variable: `EXPO_PUBLIC_API_URL` = `https://<your-service>.onrender.com`
3. Deploy. `app/public/_redirects` makes links like `/route` work.

## 4. Android: release APK

The development APK loads its code from your computer, so it won't work on other phones.
Build a release APK that points at the hosted backend:

```bash
source .android-env/activate
cd app/android
EXPO_PUBLIC_API_URL=https://<your-service>.onrender.com ./gradlew assembleRelease
# -> app/android/app/build/outputs/apk/release/app-release.apk
```

It's signed with the debug key: fine for sharing the file directly. The Play Store needs your own upload key.

## Limits to know

- Render free sleeps when idle, so news ingestion only runs while it's awake, and the first visitor waits.
- The public OSRM/Nominatim servers are rate-limited: fine for a demo, not for heavy traffic.
- Free tiers change: check each provider's current limits when signing up.
