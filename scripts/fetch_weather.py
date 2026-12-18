#!/usr/bin/env python3
"""Snowing Potatoes ETL pipeline: SNOTEL + NWS + Open-Meteo HRRR + AFD + SNFAC -> forecast.json.

A single flaky sensor or API must never break the build: every fetch is wrapped
in retry/timeout handling. Failed SNOTEL stations carry forward their last good
values (marked stale) instead of blanking the dashboard with nulls.
"""

from __future__ import annotations

import json
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional
from zoneinfo import ZoneInfo

import requests

# Enhanced forecast features
from enhanced_forecast import (
    build_enhanced_forecast,
    fetch_ensemble_snowfall,
    wet_bulb_temperature,
    rain_snow_partition,
    elevation_band_freeze_level,
    compute_nowcast,
    assess_wind_loading,
    assess_snow_quality,
)

# Forecast verification
from forecast_verification import log_forecast, verify_forecasts, get_bias_adjustment

# ---------------------------------------------------------------- config ---

USER_AGENT = "(snowing-potatoes-app, contact@snowingpotatoes.app)"
AWDB_BASE = "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data"
OPEN_METEO = "https://api.open-meteo.com/v1/forecast"
NWS_POINTS = "https://api.weather.gov/points/{lat},{lon}"
AFD_LIST = "https://api.weather.gov/products/types/AFD/locations/{office}"
AVY_URL = "https://api.avalanche.org/v2/public/products/map-layer/SNFAC"

TIMEOUT = 25
RETRIES = 3
BACKOFF = 2.0

M_TO_FT = 3.28084

# To add Tamarack/Brundage later, append entries using SNOTEL #370 and #855.
RESORTS: list[dict[str, Any]] = [
    {
        "id": "bogus",
        "name": "Bogus Basin",
        "base_ft": 6150,
        "summit_ft": 7582,
        "lat": 43.7647,
        "lon": -116.1036,
        "wfo": "BOI",
        "snotel": [
            {"triplet": "978:ID:SNTL", "label": "Bogus Basin (6,340 ft)"},
            {"triplet": "637:ID:SNTL", "label": "Mores Creek Summit (6,100 ft)"},
        ],
        "avy_zones": [],  # no SNFAC coverage; Boise NF has no daily center product
    },
    {
        "id": "soldier",
        "name": "Soldier Mountain",
        "base_ft": 5756,
        "summit_ft": 7177,
        "lat": 43.4836,
        "lon": -114.8286,
        "wfo": "BOI",
        "snotel": [
            {"triplet": "769:ID:SNTL", "label": "Soldier R.S. (5,740 ft)"},
        ],
        "avy_zones": ["Soldier & Wood River Valley Mtns"],
    },
    {
        "id": "brundage",
        "name": "Brundage Mountain",
        "base_ft": 5840,
        "summit_ft": 7640,
        "lat": 45.0044,
        "lon": -116.1544,
        "wfo": "BOI",
        "snotel": [
            {"triplet": "370:ID:SNTL", "label": "Brundage Reservoir (6,280 ft)"},
        ],
        "avy_zones": [],
    },
    {
        "id": "tamarack",
        "name": "Tamarack Resort",
        "base_ft": 4900,
        "summit_ft": 7700,
        "lat": 44.6714,
        "lon": -116.1228,
        "wfo": "BOI",
        "snotel": [
            {"triplet": "855:ID:SNTL", "label": "West Branch (5,590 ft)"},
        ],
        "avy_zones": [],
    },
    {
        "id": "sunvalley",
        "name": "Sun Valley (Baldy)",
        "base_ft": 5750,
        "summit_ft": 9150,
        "lat": 43.6550,
        "lon": -114.4092,
        "wfo": "PIH",
        "snotel": [
            {"triplet": "895:ID:SNTL", "label": "Chocolate Gulch (6,310 ft)"},
            {"triplet": "450:ID:SNTL", "label": "Dollarhide Summit (8,420 ft)"},
            {"triplet": "490:ID:SNTL", "label": "Galena Summit (8,780 ft)"},
        ],
        "avy_zones": ["Galena Summit & Eastern Mtns", "Soldier & Wood River Valley Mtns"],
    },
]

# ---------------------------------------------------------------- helpers ---

def get_json(url: str, params: Optional[dict] = None, use_ua: bool = False) -> Any:
    """GET with retries; raises RuntimeError after exhausting attempts."""
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"} if use_ua else {}
    last_err: Exception = RuntimeError("no attempts made")
    for attempt in range(RETRIES):
        try:
            resp = requests.get(url, params=params, headers=headers, timeout=TIMEOUT)
            resp.raise_for_status()
            return resp.json()
        except Exception as exc:  # noqa: BLE001 - network flakiness is expected
            last_err = exc
            if attempt < RETRIES - 1:
                time.sleep(BACKOFF * (attempt + 1))
    raise RuntimeError(f"GET {url} failed after {RETRIES} tries: {last_err}")


def safe(fn, *args, **kwargs) -> tuple[Any, Optional[str]]:
    """Run fn, returning (result, error_note). Never raises."""
    try:
        return fn(*args, **kwargs), None
    except Exception as exc:  # noqa: BLE001
        return None, str(exc)


# ---------------------------------------------------------------- SNOTEL ---

def fetch_snotel_station(triplet: str, begin: str, end: str) -> dict[str, list]:
    payload = get_json(
        AWDB_BASE,
        params={
            "stationTriplets": triplet,
            "elements": "SNWD,WTEQ,TOBS,PREC",
            "duration": "HOURLY",
            "beginDate": begin,
            "endDate": end,
        },
    )
    series: dict[str, list] = {}
    units: dict[str, str] = {}
    for station in payload or []:
        for block in station.get("data", []):
            el = block.get("stationElement", {})
            code = el.get("elementCode")
            vals = [
                {"t": v.get("date"), "v": v.get("value")}
                for v in block.get("values", [])
                if v.get("value") is not None
            ]
            if code:
                series[code] = vals
                units[code] = el.get("storedUnitCode", "")
    if not series:
        # Unknown triplet (or station with no data): fail loudly so the
        # dashboard flags a sensor error instead of rendering silent nulls.
        raise RuntimeError(f"AWDB returned no data for {triplet}")
    series["_units"] = units  # type: ignore[assignment]
    return series


# AWDB hourly stamps are station-local wall time (verified: fresh stamps lag
# UTC wall-clock by ~7h in December = MST, not UTC). America/Denver tracks
# MST/MDT; even if AWDB stays on standard time year-round, the summer error
# is 1h — immaterial to 24/48h windows.
AWDB_TZ = ZoneInfo("America/Denver")


def parse_awdb_ts(s: str) -> datetime:
    return datetime.strptime(s, "%Y-%m-%d %H:%M").replace(tzinfo=AWDB_TZ)


def value_at_or_before(series: list, target: datetime) -> Optional[float]:
    """Latest value at or before target (series sorted ascending)."""
    best = None
    for pt in series:
        try:
            ts = parse_awdb_ts(pt["t"])
        except (ValueError, TypeError, KeyError):
            continue
        if ts <= target:
            best = pt["v"]
        else:
            break
    return best


# Ultrasonic depth sensors glitch during storms — snow caking the sensor arm
# reads as phantom feet of snow, then sloughs off (Bogus 978 read 12→23→22→14
# in 3 hours on 2026-12-04 with SWE flat). Real hourly snowfall essentially
# never exceeds ~4"/hr in Idaho, so jumps over 6"/hr carry the previous sane
# reading forward instead of poisoning depth and deltas.
SPIKE_IN_PER_HR = 6.0
# SNWD reports integer inches, so sub-inch dithering is noise: accumulation
# only credits rises of more than 1" from the running trough.
ACCUM_DEADBAND_IN = 1.0


def despike_snwd(series: list) -> list:
    """Copy of an hourly SNWD series with >6"/hr jumps carried forward."""
    out = []
    prev = None
    for pt in series:
        v = pt["v"]
        if prev is not None and v is not None and abs(v - prev) > SPIKE_IN_PER_HR:
            out.append({"t": pt["t"], "v": prev})
        else:
            out.append({"t": pt.get("t"), "v": v})
            if v is not None:
                prev = v
    return out


def accumulate(series: list, hours: int, now: datetime) -> Optional[float]:
    """New snow over the trailing window: sum of trough-to-peak rises that
    clear the 1" deadband, so settling can't erase storm totals and sensor
    dither can't invent them. None when the window holds no data."""
    if not series:
        return None
    start = now - timedelta(hours=hours)
    vals = []
    for pt in series:
        try:
            ts = parse_awdb_ts(pt["t"])
        except (ValueError, TypeError, KeyError):
            continue
        if start <= ts <= now and pt["v"] is not None:
            vals.append(float(pt["v"]))
    if not vals:
        return None
    total = 0.0
    trough = peak = vals[0]
    rising = False
    for v in vals[1:]:
        if rising:
            if v >= peak:
                total += v - peak
                peak = v
            elif peak - v > ACCUM_DEADBAND_IN:
                rising = False
                trough = v
        elif v <= trough:
            trough = v
        elif v - trough > ACCUM_DEADBAND_IN:
            rising = True
            total += v - trough
            peak = v
    total = round(total, 1)
    # Clamp sensor noise / settling: sub-0.5" changes read as 0.
    if abs(total) < 0.5:
        return 0.0
    return total if total > 0 else 0.0


def summarize_station(triplet: str, label: str, begin: str, end: str, now: datetime) -> dict:
    out: dict[str, Any] = {"triplet": triplet, "label": label, "error": None}
    try:
        s = fetch_snotel_station(triplet, begin, end)
    except Exception as exc:  # noqa: BLE001
        out["error"] = str(exc)
        return out

    snwd = despike_snwd(s.get("SNWD", []))
    wteq = s.get("WTEQ", [])
    tobs = s.get("TOBS", [])
    units = s.get("_units", {})

    latest_depth = snwd[-1]["v"] if snwd else None
    latest_swe = wteq[-1]["v"] if wteq else None
    # TOBS is stored in degF at these stations, but convert defensively.
    latest_temp_f = tobs[-1]["v"] if tobs else None
    if latest_temp_f is not None and units.get("TOBS") == "degC":
        latest_temp_f = round(latest_temp_f * 9 / 5 + 32, 1)

    d24 = accumulate(snwd, 24, now)
    d48 = accumulate(snwd, 48, now)

    # Conservation of mass: depth gains without SWE gain are sensor noise
    # (wind dither, melt flicker on bare ground), not snow. Cap accumulation
    # by the SWE-implied maximum at 3% density — lighter than any natural
    # snowfall. Stations with no SWE data are never capped.
    def swe_cap(hours: int) -> float:
        w_then = value_at_or_before(wteq, now - timedelta(hours=hours))
        w_now = value_at_or_before(wteq, now)
        if w_then is None or w_now is None:
            return float("inf")
        return max(0.0, w_now - w_then) / 0.03

    def finalize(v: Optional[float], cap: float) -> Optional[float]:
        if v is None:
            return None
        v = round(min(v, cap), 1)
        return 0.0 if abs(v) < 0.5 else v

    d24 = finalize(d24, swe_cap(24))
    d48 = finalize(d48, swe_cap(48))

    # New-snow density from SWE change over depth change.
    density = None
    slr = None
    if wteq and snwd and d24 and d24 >= 0.5:
        w_then = value_at_or_before(wteq, now - timedelta(hours=24))
        w_now = value_at_or_before(wteq, now)
        if w_then is not None and w_now is not None and (w_now - w_then) > 0:
            swe_delta = w_now - w_then
            density = round(swe_delta / d24 * 100, 1)
            slr = round(d24 / swe_delta, 1)

    out.update(
        {
            "depth_in": latest_depth,
            "swe_in": latest_swe,
            "temp_f": latest_temp_f,
            "snow_24h_in": d24,
            "snow_48h_in": d48,
            "density_pct": density,
            "slr": slr,
        }
    )
    try:
        out["history"] = summarize_snotel_history(triplet, now)
    except Exception:  # noqa: BLE001
        out["history"] = None
    return out


_HISTORY_CACHE_PATH = Path(__file__).resolve().parent.parent / "public" / "data" / "snotel_history.json"
_HISTORY_CACHE: Optional[dict[str, Any]] = None


def _load_history_cache() -> dict[str, Any]:
    global _HISTORY_CACHE
    if _HISTORY_CACHE is None:
        if _HISTORY_CACHE_PATH.exists():
            try:
                _HISTORY_CACHE = json.loads(_HISTORY_CACHE_PATH.read_text(encoding="utf-8"))
            except Exception:  # noqa: BLE001
                _HISTORY_CACHE = {}
        else:
            _HISTORY_CACHE = {}
    return _HISTORY_CACHE


def _save_history_cache(cache: dict[str, Any]) -> None:
    _HISTORY_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    _HISTORY_CACHE_PATH.write_text(json.dumps(cache, indent=2), encoding="utf-8")


def summarize_snotel_history(triplet: str, now: datetime) -> dict[str, Any]:
    """Compute 1Y, 5Y avg, 10Y avg, and all-time best SNWD for today's month/day."""
    today_key = now.strftime("%Y-%m-%d")
    cache = _load_history_cache()
    cached = cache.get(triplet)
    if cached and cached.get("as_of") == today_key and "stats" in cached:
        return cached["stats"]

    end_date = (now - timedelta(days=1)).strftime("%Y-%m-%d")
    payload = get_json(
        AWDB_BASE,
        params={
            "stationTriplets": triplet,
            "elements": "SNWD",
            "duration": "DAILY",
            "beginDate": "1980-01-01",
            "endDate": end_date,
        },
    )

    target_m = now.month
    target_d = 28 if (now.month == 2 and now.day == 29) else now.day
    by_year: dict[int, float] = {}

    for station in payload or []:
        for block in station.get("data", []):
            if block.get("stationElement", {}).get("elementCode") != "SNWD":
                continue
            for v in block.get("values", []):
                val = v.get("value")
                d_str = v.get("date", "")
                if val is None or len(d_str) < 10:
                    continue
                try:
                    yr = int(d_str[0:4])
                    mo = int(d_str[5:7])
                    dy = int(d_str[8:10])
                except ValueError:
                    continue
                if yr < now.year and mo == target_m and dy == target_d:
                    by_year[yr] = float(val)

    y1 = by_year.get(now.year - 1)
    vals_5 = [by_year[y] for y in range(now.year - 5, now.year) if y in by_year]
    vals_10 = [by_year[y] for y in range(now.year - 10, now.year) if y in by_year]
    avg_5y = round(sum(vals_5) / len(vals_5), 1) if vals_5 else None
    avg_10y = round(sum(vals_10) / len(vals_10), 1) if vals_10 else None

    best = None
    if by_year:
        best_yr = max(by_year, key=lambda y: (by_year[y], y))
        best = {"in": round(by_year[best_yr], 1), "year": best_yr}

    stats = {
        "y1_in": round(y1, 1) if y1 is not None else None,
        "avg_5y_in": avg_5y,
        "avg_10y_in": avg_10y,
        "best": best,
    }
    cache[triplet] = {"as_of": today_key, "stats": stats}
    _save_history_cache(cache)
    return stats


# ------------------------------------------------------------------ NWS ---

def fetch_nws_point(lat: float, lon: float) -> dict:
    meta = get_json(NWS_POINTS.format(lat=lat, lon=lon), use_ua=True)
    props = meta.get("properties", {})

    forecast, f_err = safe(get_json, props.get("forecast", ""), None, True)
    griddata, g_err = safe(get_json, props.get("forecastGridData", ""), None, True)

    periods = (forecast or {}).get("properties", {}).get("periods", []) if forecast else []

    snow_48h = None
    if periods:
        total = 0.0
        count = 0
        for p in periods[:4]:  # ~48h of 12h periods
            amt = (p.get("snowfallAmount") or {}).get("value")
            if amt is not None:
                total += amt / 25.4  # mm -> in
                count += 1
        snow_48h = round(total, 1) if count else None

    return {
        "office": props.get("cwa"),
        "grid": f"{props.get('gridId')} {props.get('gridX')},{props.get('gridY')}",
        "periods_48h": [
            {
                "name": p.get("name"),
                "temp_f": p.get("temperature"),
                "daytime": p.get("isDaytime"),
                "short": p.get("shortForecast"),
                "snow_in": round((p.get("snowfallAmount") or {}).get("value", 0) / 25.4, 1)
                if (p.get("snowfallAmount") or {}).get("value") is not None
                else None,
            }
            for p in periods[:4]
        ],
        "snow_48h_in": snow_48h,
        "grid_snowfall_mm": ((griddata or {}).get("properties", {}).get("snowfallAmount", {}) or {}).get("values")
        if griddata
        else None,
        "errors": [e for e in (f_err, g_err) if e],
    }


# ------------------------------------------------------------ Open-Meteo ---

def fetch_hrrr(lat: float, lon: float) -> dict:
    data = get_json(
        OPEN_METEO,
        params={
            "latitude": lat,
            "longitude": lon,
            "models": "ncep_hrrr_conus,ncep_nam_conus",
            "hourly": "temperature_2m,precipitation,snowfall,freezing_level_height,"
            "wind_speed_10m,wind_direction_10m,wind_gusts_10m",
            "forecast_days": 3,
            "timezone": "America/Boise",
        },
    )
    hourly = data.get("hourly", {})
    times = hourly.get("time", [])
    n = min(len(times), 72)

    def series(var: str) -> list:
        """HRRR first, NAM fallback; also handles single-model (unsuffixed) keys."""
        hrrr = hourly.get(f"{var}_ncep_hrrr_conus") or []
        nam = hourly.get(f"{var}_ncep_nam_conus") or []
        plain = hourly.get(var) or []
        out = []
        for i in range(n):
            v = hrrr[i] if i < len(hrrr) and hrrr[i] is not None else None
            if v is None and i < len(nam):
                v = nam[i]
            if v is None and i < len(plain):
                v = plain[i]
            out.append(v)
        return out

    s_temp = series("temperature_2m")
    s_precip = series("precipitation")
    s_snow = series("snowfall")
    s_fl = series("freezing_level_height")
    s_wind = series("wind_speed_10m")
    s_wdir = series("wind_direction_10m")
    s_gust = series("wind_gusts_10m")

    hours = []
    for i in range(n):
        fl_m = s_fl[i]
        wdir = s_wdir[i]
        hours.append(
            {
                "t": times[i],
                "temp_c": s_temp[i],
                "precip_mm": s_precip[i],
                "snow_cm": s_snow[i],
                "freeze_ft": round(fl_m * M_TO_FT) if fl_m is not None else None,
                "wind_kph": s_wind[i],
                "wind_dir_deg": round(wdir) % 360 if wdir is not None else None,
                "gust_kph": s_gust[i],
            }
        )
    snow_48 = sum((h["snow_cm"] or 0) for h in hours[:48]) / 2.54
    freezes = [h["freeze_ft"] for h in hours[:48] if h["freeze_ft"] is not None]
    return {
        "hours": hours,
        "snow_48h_in": round(snow_48, 1),
        "freeze_48h_min_ft": min(freezes) if freezes else None,
        "freeze_48h_max_ft": max(freezes) if freezes else None,
    }


# ---------------------------------------------------------------- AFD/avy ---

def fetch_afd(office: str) -> dict:
    listing = get_json(AFD_LIST.format(office=office), use_ua=True)
    graph = listing.get("@graph", [])
    if not graph:
        raise RuntimeError(f"no AFD products for {office}")
    product = get_json(graph[0]["@id"], use_ua=True)
    return {
        "office": office,
        "issued": product.get("issuanceTime"),
        "text": product.get("productText", ""),
    }


def fetch_avalanche() -> dict[str, dict]:
    data = get_json(AVY_URL)
    zones: dict[str, dict] = {}
    for feat in data.get("features", []) or []:
        props = feat.get("properties", {})
        name = props.get("name")
        if name:
            zones[name] = {
                "danger": props.get("danger"),
                "danger_level": props.get("danger_level"),
                "travel_advice": props.get("travel_advice"),
                "link": props.get("link"),
            }
    return zones


# ----------------------------------------------------------------- main ---

def rain_snow_flag(base_ft: int, hours: list[dict]) -> dict:
    """Flag mixed/rain risk when freezing level exceeds base+300 ft during QPF."""
    threshold = base_ft + 300
    wet_hours = [h for h in hours[:48] if (h.get("precip_mm") or 0) >= 0.25]
    above = [h for h in wet_hours if (h.get("freeze_ft") or 0) > threshold]
    if not wet_hours:
        return {"level": "none", "detail": "No precipitation expected in 48h."}
    if not above:
        return {"level": "all-snow", "detail": "Freezing level stays below the base during precip."}
    if len(above) == len(wet_hours):
        return {
            "level": "rain",
            "detail": f"Freezing level above {threshold:,} ft for all {len(wet_hours)} precip hours — rain likely.",
        }
    return {
        "level": "mixed",
        "detail": f"Freezing level above {threshold:,} ft for {len(above)}/{len(wet_hours)} precip hours — mixed rain/snow risk.",
    }


def carry_station(cur: dict, prev: Optional[dict]) -> dict:
    """On fetch failure, reuse the previous run's values (marked stale) when
    it has any — a USDA outage then freezes the last good readings instead of
    blanking every gauge. The error note is kept so the UI stays honest."""
    if not cur.get("error") or not prev or prev.get("depth_in") is None:
        return cur
    carried = dict(cur)
    for k in ("depth_in", "swe_in", "temp_f", "snow_24h_in", "snow_48h_in",
              "density_pct", "slr", "history"):
        carried[k] = prev.get(k)
    carried["stale"] = True
    return carried


def build_resort(cfg: dict, now: datetime, begin: str, end: str, avy: dict,
                 prev_resort: Optional[dict] = None) -> dict:
    snotel = [summarize_station(s["triplet"], s["label"], begin, end, now) for s in cfg["snotel"]]
    prev_by_trip = {s["triplet"]: s for s in (prev_resort or {}).get("snotel", [])}
    snotel = [carry_station(s, prev_by_trip.get(s["triplet"])) for s in snotel]

    # Primary station = first listed; corridor card aggregates depth/temp from it.
    primary = snotel[0] if snotel else {}

    nws, nws_err = safe(fetch_nws_point, cfg["lat"], cfg["lon"])
    hrrr, hrrr_err = safe(fetch_hrrr, cfg["lat"], cfg["lon"])

    hours = (hrrr or {}).get("hours", [])
    flag = rain_snow_flag(cfg["base_ft"], hours) if hours else {"level": "unknown", "detail": "No model data."}

    # 48h projected range: low/high across NWS + HRRR estimates.
    estimates = [
        e
        for e in [(nws or {}).get("snow_48h_in"), (hrrr or {}).get("snow_48h_in")]
        if e is not None
    ]
    proj = {"low_in": min(estimates), "high_in": max(estimates)} if estimates else {"low_in": None, "high_in": None}

    def match_zone(want: str) -> Optional[dict]:
        if want in avy:
            return avy[want]
        # Fallback: case-insensitive substring match against live zone names.
        low = want.lower()
        for name, val in avy.items():
            if low in name.lower() or name.lower() in low:
                return val
        return None

    # Build enhanced forecast with ensemble, wet-bulb, elevation bands, etc.
    enhanced = None
    try:
        resort_cfg = {
            "id": cfg["id"],
            "name": cfg["name"],
            "base_ft": cfg["base_ft"],
            "summit_ft": cfg["summit_ft"],
            "lat": cfg["lat"],
            "lon": cfg["lon"],
        }
        snotel_data = {"snotel": snotel}
        enhanced = build_enhanced_forecast(resort_cfg, snotel_data, hours, nws or {})
    except Exception as e:
        enhanced = {"error": str(e)}

    return {
        "id": cfg["id"],
        "name": cfg["name"],
        "base_ft": cfg["base_ft"],
        "summit_ft": cfg["summit_ft"],
        "lat": cfg["lat"],
        "lon": cfg["lon"],
        "snotel": snotel,
        "current": {
            "temp_f": primary.get("temp_f"),
            "depth_in": primary.get("depth_in"),
            "snow_24h_in": primary.get("snow_24h_in"),
            "snow_48h_in": primary.get("snow_48h_in"),
            "density_pct": primary.get("density_pct"),
        },
        "nws": nws or {"error": nws_err},
        "hrrr": {"snow_48h_in": (hrrr or {}).get("snow_48h_in"),
                 "freeze_48h_min_ft": (hrrr or {}).get("freeze_48h_min_ft"),
                 "freeze_48h_max_ft": (hrrr or {}).get("freeze_48h_max_ft"),
                 "hours": hours,
                 "error": hrrr_err},
        "projected_48h": proj,
        "precip_flag": flag,
        "avalanche": {z: match_zone(z) for z in cfg["avy_zones"]},
        "enhanced": enhanced,
    }


def hourly_window(now: datetime) -> tuple[str, str]:
    """AWDB hourly date bounds are local-midnight [begin 00:00, end 00:00]
    (verified: end=today returns only the midnight record). End must be
    TOMORROW or the entire current day — including live storms — is cut off."""
    begin = (now - timedelta(hours=72)).strftime("%Y-%m-%d")
    end = (now + timedelta(days=1)).strftime("%Y-%m-%d")
    return begin, end


def main() -> int:
    out_path = Path(__file__).resolve().parent.parent / "public" / "data" / "forecast.json"
    now = datetime.now(timezone.utc)
    begin, end = hourly_window(now)

    # Load previous forecast for carry-forward AND verification
    prev_by_id: dict[str, dict] = {}
    if out_path.exists():
        try:
            prev_payload = json.loads(out_path.read_text(encoding="utf-8"))
            prev_by_id = {r["id"]: r for r in prev_payload.get("resorts", [])}
        except Exception:  # noqa: BLE001 - corrupt/missing file: no carry-forward
            prev_by_id = {}
    
    # Run forecast verification against previous observations
    try:
        current_snotel = {
            r_id: {s["triplet"]: s for s in r.get("snotel", [])}
            for r_id, r in prev_by_id.items()
        }
        verify_forecasts(current_snotel)
    except Exception as e:
        print(f"Verification failed (non-fatal): {e}", file=sys.stderr)

    avy, avy_err = safe(fetch_avalanche)
    avy = avy or {}
    afd_boi, boi_err = safe(fetch_afd, "BOI")
    afd_pih, pih_err = safe(fetch_afd, "PIH")

    resorts = [build_resort(cfg, now, begin, end, avy, prev_by_id.get(cfg["id"]))
               for cfg in RESORTS]

    # Log forecasts for later verification
    for resort in resorts:
        try:
            log_forecast(resort["id"], resort, now)
        except Exception as e:
            print(f"Failed to log forecast for {resort['id']}: {e}", file=sys.stderr)

    payload = {
        "generated_at_utc": now.isoformat(),
        "resorts": resorts,
        "afds": {
            "BOI": afd_boi or {"office": "BOI", "error": boi_err},
            "PIH": afd_pih or {"office": "PIH", "error": pih_err},
        },
        "avalanche_error": avy_err,
        "briefing": None,  # filled by synthesize_briefing.py when a key is configured
    }

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2))
    print(f"wrote {out_path} ({out_path.stat().st_size / 1024:.1f} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
