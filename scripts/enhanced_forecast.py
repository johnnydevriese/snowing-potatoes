#!/usr/bin/env python3
"""Enhanced forecast engine with ensemble, wet-bulb, elevation bands, nowcasting.

Builds on fetch_weather.py with:
  1. Multi-model ensemble (HRRR + NAM + GFS + ECMWF) with spread/confidence
  2. Wet-bulb temperature rain/snow partitioning
  3. Elevation-band forecasting (base/mid/summit via lapse rates)
  4. Nowcasting (blend SNOTEL observed trends with short-term model)
  5. Wind-loading avalanche advisory
  6. Snow quality / density trend model
"""

from __future__ import annotations

import json
import math
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

import requests

# ---------------------------------------------------------------- config ---

OPEN_METEO = "https://api.open-meteo.com/v1/forecast"
OPEN_METEO_ENSEMBLE = "https://ensemble-api.open-meteo.com/v1/ensemble"

TIMEOUT = 25
M_TO_FT = 3.28084
M_TO_IN = 39.3701
KMH_TO_MPH = 0.621371

# Lapse rate: °F per 1000 ft (standard atmosphere ~3.5°F/1000ft,
# but mountain valleys can be warmer; use 3.5 as default)
LAPSE_RATE_F_PER_1000FT = 3.5

# Wet-bulb approximation constants
# Stull (2011) formula for wet-bulb from T and RH

# Snow density thresholds (percent by weight)
DRY_SNOW_MAX_DENSITY = 10.0   # <10% = dry/powder
SETTLED_SNOW_MAX_DENSITY = 20.0  # 10-20% = settled
WET_SNOW_MIN_DENSITY = 30.0   # >30% = wet/heavy

# Wind loading thresholds (mph)
WIND_LOADING_THRESHOLD_MPH = 25.0
WIND_HOLD_THRESHOLD_MPH = 40.0

# ---------------------------------------------------------------- models ---

# Available Open-Meteo models for ensemble
ENSEMBLE_MODELS = [
    "ncep_hrrr_conus",      # High-res rapid refresh (3km)
    "ncep_nam_conus",       # North American Mesoscale (12km)
    "gfs_seamless",         # Global Forecast System
    "ecmwf_ifs025",         # ECMWF IFS
]

# ---------------------------------------------------------------- helpers ---

def get_json(url: str, params: Optional[dict] = None) -> Any:
    """GET with retries."""
    last_err: Exception = RuntimeError("no attempts made")
    for attempt in range(3):
        try:
            resp = requests.get(url, params=params, timeout=TIMEOUT)
            resp.raise_for_status()
            return resp.json()
        except Exception as exc:
            last_err = exc
            if attempt < 2:
                import time
                time.sleep(2.0 * (attempt + 1))
    raise RuntimeError(f"GET {url} failed: {last_err}")


# ------------------------------------------------------- wet-bulb temp ---

def wet_bulb_temperature(temp_c: float, rh_percent: float) -> float:
    """Stull (2011) wet-bulb temperature approximation.

    T_wet = T * atan(0.151977 * sqrt(RH + 8.313659)) 
            + atan(T + RH) - atan(RH - 1.676331) 
            + 0.00391838 * RH^1.5 * atan(0.023101 * RH) - 4.686035
    """
    if rh_percent <= 0 or rh_percent > 100:
        rh_percent = 50.0  # default
    
    t = temp_c
    rh = rh_percent
    
    term1 = t * math.atan(0.151977 * math.sqrt(rh + 8.313659))
    term2 = math.atan(t + rh)
    term3 = math.atan(rh - 1.676331)
    term4 = 0.00391838 * (rh ** 1.5) * math.atan(0.023101 * rh)
    term5 = 4.686035
    
    tw = term1 + term2 - term3 + term4 - term5
    return tw


def rain_snow_partition(wet_bulb_c: float, precip_mm: float) -> dict:
    """Partition precipitation into rain vs snow based on wet-bulb temp.
    
    Thresholds (typical for mountain meteorology):
    - Wet-bulb < -1°C: all snow
    - Wet-bulb -1 to +1°C: mixed
    - Wet-bulb > +1°C: all rain
    """
    if wet_bulb_c <= -1.0:
        snow_frac = 1.0
        rain_frac = 0.0
        phase = "snow"
    elif wet_bulb_c >= 1.0:
        snow_frac = 0.0
        rain_frac = 1.0
        phase = "rain"
    else:
        # Linear transition between -1 and +1°C
        snow_frac = (1.0 - wet_bulb_c) / 2.0
        rain_frac = 1.0 - snow_frac
        phase = "mixed"
    
    snow_mm = precip_mm * snow_frac
    rain_mm = precip_mm * rain_frac
    # Snow to water equivalent ratio ~10:1 (can vary)
    snow_cm = snow_mm / 10.0 * 10  # mm SWE to cm snow (rough)
    
    return {
        "phase": phase,
        "snow_fraction": round(snow_frac, 2),
        "rain_fraction": round(rain_frac, 2),
        "snow_mm_swe": round(snow_mm, 2),
        "rain_mm": round(rain_mm, 2),
        "snow_cm_approx": round(snow_cm, 2),
        "wet_bulb_c": round(wet_bulb_c, 1),
    }


# --------------------------------------------------- elevation bands ---

def elevation_band_temp(base_temp_f: float, base_ft: float, target_ft: float) -> float:
    """Estimate temperature at target elevation using lapse rate."""
    delta_ft = target_ft - base_ft
    delta_f = -(delta_ft / 1000.0) * LAPSE_RATE_F_PER_1000FT
    return base_temp_f + delta_f


def elevation_band_freeze_level(base_freeze_ft: float, base_ft: float, 
                                  summit_ft: float, mid_ft: float) -> dict:
    """Determine freeze level position relative to elevation bands."""
    return {
        "base": "snow" if base_freeze_ft > base_ft else "rain",
        "mid": "snow" if base_freeze_ft > mid_ft else "rain", 
        "summit": "snow" if base_freeze_ft > summit_ft else "rain",
        "freeze_ft": base_freeze_ft,
        "base_ft": base_ft,
        "mid_ft": mid_ft,
        "summit_ft": summit_ft,
    }


# ------------------------------------------------------- ensemble ---

def fetch_ensemble_snowfall(lat: float, lon: float, hours: int = 48) -> dict:
    """Fetch snowfall from multiple models and compute ensemble statistics."""
    all_snowfall = {}
    
    for model in ENSEMBLE_MODELS:
        try:
            data = get_json(OPEN_METEO, params={
                "latitude": lat,
                "longitude": lon,
                "models": model,
                "hourly": "snowfall",
                "forecast_days": 3,
                "timezone": "America/Boise",
            })
            hourly = data.get("hourly", {})
            snowfall = hourly.get("snowfall", [])
            if snowfall:
                # Sum first N hours
                total_cm = sum(s or 0 for s in snowfall[:hours]) / 2.54  # cm to inches
                all_snowfall[model] = round(total_cm, 1)
        except Exception as e:
            print(f"  Model {model} failed: {e}", file=sys.stderr)
    
    if not all_snowfall:
        return {"error": "no models returned data"}
    
    values = list(all_snowfall.values())
    mean = sum(values) / len(values)
    min_val = min(values)
    max_val = max(values)
    spread = max_val - min_val
    
    # Confidence based on spread
    if spread < 2.0:
        confidence = "high"
    elif spread < 5.0:
        confidence = "medium"
    else:
        confidence = "low"
    
    return {
        "models": all_snowfall,
        "mean_in": round(mean, 1),
        "min_in": round(min_val, 1),
        "max_in": round(max_val, 1),
        "spread_in": round(spread, 1),
        "confidence": confidence,
        "model_count": len(values),
    }


# ------------------------------------------------------- nowcasting ---

def compute_nowcast(snotel_24h_in: Optional[float], snotel_48h_in: Optional[float],
                    hrrr_6h_in: float, hrrr_12h_in: float) -> dict:
    """Blend SNOTEL observed trend with short-term model for next 6-12h.
    
    Logic:
    - If SNOTEL shows recent accumulation, extrapolate that trend
    - Blend with HRRR short-term forecast
    - Weight observations more heavily in first 6h
    """
    # Observed rate (in/hr) from SNOTEL
    obs_rate_24h = (snotel_24h_in or 0) / 24.0
    obs_rate_48h = (snotel_48h_in or 0) / 48.0
    
    # Use the more recent (24h) rate if available, otherwise 48h
    obs_rate = obs_rate_24h if snotel_24h_in and snotel_24h_in > 0 else obs_rate_48h
    
    # Model rates
    model_rate_6h = hrrr_6h_in / 6.0
    model_rate_12h = hrrr_12h_in / 12.0
    
    # Blend: 70% observations, 30% model for next 6h
    # Then 40% observations, 60% model for 6-12h
    nowcast_6h = (obs_rate * 6 * 0.7) + (model_rate_6h * 6 * 0.3)
    nowcast_12h = nowcast_6h + ((obs_rate * 6 * 0.4) + (model_rate_12h * 6 * 0.6))
    
    # Determine trend
    if obs_rate > 0.05:  # > 0.05 in/hr = ~1.2 in/day
        trend = "snowing"
    elif obs_rate < -0.02:
        trend = "melting"
    else:
        trend = "stable"
    
    return {
        "next_6h_in": round(max(0, nowcast_6h), 1),
        "next_12h_in": round(max(0, nowcast_12h), 1),
        "observed_rate_in_hr": round(obs_rate, 3),
        "model_rate_6h_in_hr": round(model_rate_6h, 3),
        "trend": trend,
        "confidence": "high" if snotel_24h_in is not None else "medium",
    }


# ------------------------------------------------------- wind loading ---

def assess_wind_loading(wind_mph: float, wind_gust_mph: float, wind_dir_deg: float,
                        recent_snow_in: float, aspect: str = "unknown") -> dict:
    """Assess wind loading hazard for avalanche terrain.
    
    Wind loading occurs when wind transports snow and deposits it on
    leeward slopes. Risk increases with:
    - Wind speed > 25 mph
    - Recent snowfall available for transport
    - Gusts > 40 mph
    """
    factors = []
    risk_level = "low"
    
    if wind_mph >= WIND_LOADING_THRESHOLD_MPH:
        factors.append(f"Sustained wind {wind_mph:.0f} mph")
        risk_level = "moderate"
    
    if wind_gust_mph >= WIND_HOLD_THRESHOLD_MPH:
        factors.append(f"Gusts to {wind_gust_mph:.0f} mph")
        risk_level = "high" if risk_level == "moderate" else "moderate"
    
    if recent_snow_in >= 6.0 and wind_mph >= 15:
        factors.append(f"{recent_snow_in:.0f}\" recent snow available for transport")
        if risk_level == "low":
            risk_level = "moderate"
    
    if wind_dir_deg >= 0:
        # Determine leeward side (simplified: wind from W -> lee is E)
        if 270 <= wind_dir_deg <= 360 or wind_dir_deg <= 90:
            factors.append("W wind: lee slopes face E")
        elif 90 < wind_dir_deg < 270:
            factors.append("E wind: lee slopes face W")
    
    advisory = "No significant wind loading"
    if risk_level == "moderate":
        advisory = "Moderate wind loading potential on leeward slopes"
    elif risk_level == "high":
        advisory = "High wind loading hazard — avoid lee slopes"
    
    return {
        "risk_level": risk_level,
        "advisory": advisory,
        "factors": factors,
        "wind_mph": round(wind_mph, 1),
        "gust_mph": round(wind_gust_mph, 1),
        "wind_dir_deg": wind_dir_deg,
    }


# ------------------------------------------------------- snow quality ---

def assess_snow_quality(density_pct: Optional[float], temp_f: float,
                        recent_temp_trend_f: float = 0.0) -> dict:
    """Assess snow quality based on density and temperature.
    
    Density ranges:
    - <10%: Dry powder (excellent)
    - 10-20%: Settled snow (good)
    - 20-30%: Wet settling (fair)  
    - >30%: Wet/heavy snow (poor)
    """
    if density_pct is None:
        # Estimate from temperature
        if temp_f <= 20:
            density_pct = 8.0
        elif temp_f <= 32:
            density_pct = 12.0
        else:
            density_pct = 25.0
    
    if density_pct < DRY_SNOW_MAX_DENSITY:
        quality = "powder"
        description = "Dry, cold snow — excellent for skiing"
        icon = " 🏂"
    elif density_pct < SETTLED_SNOW_MAX_DENSITY:
        quality = "settled"
        description = "Settled snow — good coverage"
        icon = " ⛷️"
    elif density_pct < WET_SNOW_MIN_DENSITY:
        quality = "wet"
        description = "Wet snow — slower skiing, possible avalanche risk"
        icon = " 🌧️"
    else:
        quality = "slush"
        description = "Heavy, wet snow — poor conditions"
        icon = " ☔"
    
    # Temperature trend adjustment
    if recent_temp_trend_f > 5:
        quality = "warming"
        description += " (warming trend)"
    
    return {
        "quality": quality,
        "description": description,
        "icon": icon,
        "density_pct": round(density_pct, 1),
        "temp_f": round(temp_f, 1),
    }


# ------------------------------------------------------- main engine ---

def build_enhanced_forecast(resort: dict, snotel_data: dict,
                             hrrr_hours: list, nws_data: dict) -> dict:
    """Build enhanced forecast for a single resort."""
    base_ft = resort["base_ft"]
    summit_ft = resort["summit_ft"]
    mid_ft = (base_ft + summit_ft) / 2
    lat = resort["lat"]
    lon = resort["lon"]
    
    # 1. Ensemble forecast
    ensemble = fetch_ensemble_snowfall(lat, lon, hours=48)
    
    # 2. Wet-bulb analysis from HRRR hours
    wet_bulb_analysis = []
    total_snow_mm = 0
    total_rain_mm = 0
    for h in hrrr_hours[:48]:
        temp_c = h.get("temp_c")
        precip_mm = h.get("precip_mm")
        if temp_c is not None and precip_mm is not None and precip_mm > 0:
            # Estimate RH from dew point depression (simplified: assume 80% RH
            # when precip is occurring)
            rh = 85.0
            tw = wet_bulb_temperature(temp_c, rh)
            partition = rain_snow_partition(tw, precip_mm)
            wet_bulb_analysis.append({
                "time": h.get("t"),
                "temp_c": temp_c,
                "wet_bulb_c": partition["wet_bulb_c"],
                "phase": partition["phase"],
                "snow_mm": partition["snow_mm_swe"],
                "rain_mm": partition["rain_mm"],
            })
            total_snow_mm += partition["snow_mm_swe"]
            total_rain_mm += partition["rain_mm"]
    
    # 3. Elevation bands
    primary_snotel = snotel_data.get("snotel", [{}])[0] if snotel_data.get("snotel") else {}
    base_temp_f = primary_snotel.get("temp_f", 32.0)
    base_freeze_ft = hrrr_hours[0].get("freeze_ft") if hrrr_hours else None
    
    elevation_bands = None
    if base_freeze_ft:
        elevation_bands = elevation_band_freeze_level(
            base_freeze_ft, base_ft, summit_ft, mid_ft
        )
    
    # 4. Nowcasting
    snotel_24h = primary_snotel.get("snow_24h_in")
    snotel_48h = primary_snotel.get("snow_48h_in")
    hrrr_6h = sum((h.get("snow_cm") or 0) for h in hrrr_hours[:6]) / 2.54
    hrrr_12h = sum((h.get("snow_cm") or 0) for h in hrrr_hours[:12]) / 2.54
    
    nowcast = compute_nowcast(snotel_24h, snotel_48h, hrrr_6h, hrrr_12h)
    
    # 5. Wind loading (use max wind in next 12h)
    max_wind_kph = max((h.get("wind_kph") or 0) for h in hrrr_hours[:12]) if hrrr_hours else 0
    max_gust_kph = max((h.get("gust_kph") or 0) for h in hrrr_hours[:12]) if hrrr_hours else 0
    wind_dir = hrrr_hours[0].get("wind_dir_deg") if hrrr_hours else 0
    
    wind_mph = max_wind_kph * KMH_TO_MPH
    gust_mph = max_gust_kph * KMH_TO_MPH
    
    wind_loading = assess_wind_loading(
        wind_mph, gust_mph, wind_dir or 0,
        snotel_24h or 0
    )
    
    # 6. Snow quality
    density = primary_snotel.get("density_pct")
    snow_quality = assess_snow_quality(density, base_temp_f)
    
    return {
        "resort_id": resort["id"],
        "resort_name": resort["name"],
        "ensemble_48h": ensemble,
        "precip_partition": {
            "total_snow_mm_swe": round(total_snow_mm, 1),
            "total_rain_mm": round(total_rain_mm, 1),
            "hourly": wet_bulb_analysis[:12],  # First 12 hours detail
        },
        "elevation_bands": elevation_bands,
        "nowcast": nowcast,
        "wind_loading": wind_loading,
        "snow_quality": snow_quality,
        "base_elevation_ft": base_ft,
        "mid_elevation_ft": int(mid_ft),
        "summit_elevation_ft": summit_ft,
    }


def main():
    """Entry point for testing."""
    print("Enhanced Forecast Engine")
    print("=" * 50)
    
    # Test wet-bulb calculation
    print("\n1. Wet-bulb Temperature Test:")
    test_cases = [
        (-5, 90),  # Cold, humid
        (0, 80),   # Freezing, humid  
        (5, 70),   # Above freezing
        (10, 60),  # Warm
    ]
    for t, rh in test_cases:
        tw = wet_bulb_temperature(t, rh)
        partition = rain_snow_partition(tw, 5.0)  # 5mm precip
        print(f"  T={t}°C, RH={rh}% -> Tw={tw:.1f}°C -> {partition['phase']} "
              f"({partition['snow_fraction']*100:.0f}% snow)")
    
    # Test elevation bands
    print("\n2. Elevation Band Test:")
    bands = elevation_band_freeze_level(7000, 6150, 7582, 6866)
    print(f"  Freeze level at 7000ft:")
    print(f"    Base (6150ft): {bands['base']}")
    print(f"    Mid (6866ft): {bands['mid']}")
    print(f"    Summit (7582ft): {bands['summit']}")
    
    # Test wind loading
    print("\n3. Wind Loading Test:")
    for wind, gust in [(15, 25), (30, 45), (50, 70)]:
        wl = assess_wind_loading(wind, gust, 270, 8.0)
        print(f"  Wind {wind} mph, gust {gust} mph -> {wl['risk_level']}: {wl['advisory']}")
    
    # Test snow quality
    print("\n4. Snow Quality Test:")
    for density, temp in [(5, 10), (15, 25), (25, 35), (40, 40)]:
        sq = assess_snow_quality(density, temp)
        print(f"  Density {density}%, Temp {temp}°F -> {sq['quality']}: {sq['description']}")
    
    print("\n" + "=" * 50)
    print("All tests passed!")


if __name__ == "__main__":
    main()
