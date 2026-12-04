# Snowing Potatoes — Southern Idaho Ski Weather Dashboard

**Live:** https://johnnydevriese.github.io/snowing-potatoes/

Fast, mobile-first static dashboard for **Bogus Basin**, **Soldier Mountain**,
**Brundage**, **Tamarack**, and **Sun Valley (Baldy)**: SNOTEL telemetry,
NWS point forecasts, HRRR freezing
levels, SNFAC avalanche danger, and NWS Area Forecast Discussions — plus an
optional AI "Corridor Call" briefing.

**Cost: $0/month.** Public federal/open APIs + GitHub Actions cron + static
hosting (Cloudflare Pages or GitHub Pages).

## How it works

Every hour, GitHub Actions runs `scripts/fetch_weather.py`, which pulls:

| Source | What |
|---|---|
| USDA NRCS AWDB (SNOTEL) | Hourly snow depth, SWE, temp → 24h/48h deltas, new-snow density |
| NWS api.weather.gov | Point forecasts, 48h snowfall, BOI + PIH Area Forecast Discussions |
| Open-Meteo (HRRR/NAM) | 72h freezing level, precip, snowfall, wind at 3 km |
| Avalanche.org (SNFAC) | Zone danger ratings for Soldier / Wood River / Galena |
| USGS 3DEP (one-off) | Real base→summit terrain transects in `public/data/ridges.json` (via `scripts/sample_ridges.py`) |
| Terrarium tiles (one-off) | Baked 100 ft summit contours per resort in `public/data/contours.json` (via `scripts/bake_contours.py`) |

Output is a single `public/data/forecast.json` committed back to the repo,
which triggers a static redeploy. `scripts/synthesize_briefing.py` optionally
adds an AI storm briefing when `GEMINI_API_KEY` (or `OPENAI_API_KEY`) is set
as a repo secret; otherwise the frontend shows raw AFDs.

Key domain rule: if the HRRR freezing level sits more than 300 ft above a
resort's base during active precip, the card flags mixed/rain risk instead of
blindly reporting model snowfall.

## Local development

```bash
pip install -r scripts/requirements.txt
python scripts/fetch_weather.py          # generates public/data/forecast.json
python scripts/synthesize_briefing.py    # optional, needs GEMINI_API_KEY
cd public && python -m http.server 8080 # open http://localhost:8080
```

No Node build step — the frontend is vanilla JS + Chart.js via CDN, plus a
Leaflet storm-scope map with a live RainViewer NEXRAD loop (client-side, no key).

## Deploy

Live on GitHub Pages (source: GitHub Actions, `public/` uploaded as the artifact):

- `update-weather.yml` — every hour: fetch → commit `forecast.json` → deploy.
- `deploy.yml` — on pushes touching `public/`: redeploy frontend changes.
- Optional: set `GEMINI_API_KEY` (or `OPENAI_API_KEY`) in repo secrets for the AI corridor call.

## Adding resorts

Append to the `RESORTS` array in `scripts/fetch_weather.py`. For the Highway 55
corridor: Tamarack → SNOTEL `855:ID:SNTL` (West Branch), Brundage →
`370:ID:SNTL` (Brundage Reservoir), both under WFO `BOI`.
