#!/usr/bin/env python3
"""Forecast verification and bias tracking.

Logs each hour's forecast and compares it to observed SNOTEL data 24-48h later.
Computes running bias to identify systematic over/under-forecasting.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

VERIFICATION_PATH = Path(__file__).resolve().parent.parent / "public" / "data" / "forecast_verification.json"

# How many hours forward to verify (24h or 48h forecasts)
VERIFICATION_HOURS = [24, 48]

# Maximum age of verification records to keep (days)
MAX_AGE_DAYS = 30


def load_verification_log() -> dict:
    """Load existing verification log."""
    if VERIFICATION_PATH.exists():
        try:
            return json.loads(VERIFICATION_PATH.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"forecasts": [], "biases": {}}


def save_verification_log(log: dict) -> None:
    """Save verification log, pruning old entries."""
    # Prune old forecasts
    cutoff = datetime.now(timezone.utc) - timedelta(days=MAX_AGE_DAYS)
    log["forecasts"] = [
        f for f in log["forecasts"]
        if datetime.fromisoformat(f["timestamp"]) > cutoff
    ]
    VERIFICATION_PATH.parent.mkdir(parents=True, exist_ok=True)
    VERIFICATION_PATH.write_text(json.dumps(log, indent=2), encoding="utf-8")


def log_forecast(resort_id: str, forecast_data: dict, timestamp: datetime) -> None:
    """Log a forecast for later verification.
    
    Stores the predicted 24h/48h snowfall so we can compare to observations later.
    """
    log = load_verification_log()
    
    # Extract key forecast values
    projected = forecast_data.get("projected_48h", {})
    enhanced = forecast_data.get("enhanced", {})
    ensemble = enhanced.get("ensemble_48h", {})
    nowcast = enhanced.get("nowcast", {})
    
    record = {
        "timestamp": timestamp.isoformat(),
        "resort_id": resort_id,
        "forecast_24h_in": projected.get("low_in"),  # Use low estimate for 24h
        "forecast_48h_in": projected.get("high_in"),
        "ensemble_mean_48h_in": ensemble.get("mean_in"),
        "ensemble_spread_48h_in": ensemble.get("spread_in"),
        "nowcast_6h_in": nowcast.get("next_6h_in"),
        "nowcast_12h_in": nowcast.get("next_12h_in"),
        "verified": False,
        "observed_24h_in": None,
        "observed_48h_in": None,
        "error_24h_in": None,
        "error_48h_in": None,
    }
    
    log["forecasts"].append(record)
    save_verification_log(log)


def verify_forecasts(current_snotel: dict) -> dict:
    """Compare logged forecasts to current observations.
    
    For each unverified forecast old enough (24h+), compute the error.
    """
    log = load_verification_log()
    now = datetime.now(timezone.utc)
    
    biases = {r_id: {"24h": [], "48h": []} for r_id in current_snotel.keys()}
    
    for record in log["forecasts"]:
        if record["verified"]:
            continue
        
        forecast_time = datetime.fromisoformat(record["timestamp"])
        age_hours = (now - forecast_time).total_seconds() / 3600
        
        resort_id = record["resort_id"]
        if resort_id not in current_snotel:
            continue
        
        snotel = current_snotel[resort_id]
        observed_24h = snotel.get("snow_24h_in")
        observed_48h = snotel.get("snow_48h_in")
        
        # Verify 24h forecasts (forecast is at least 24h old)
        if age_hours >= 24 and not record["verified"]:
            if record["forecast_24h_in"] is not None and observed_24h is not None:
                error = observed_24h - record["forecast_24h_in"]
                record["observed_24h_in"] = observed_24h
                record["error_24h_in"] = round(error, 1)
                biases[resort_id]["24h"].append(error)
            
        # Verify 48h forecasts (forecast is at least 48h old)
        if age_hours >= 48:
            if record["forecast_48h_in"] is not None and observed_48h is not None:
                error = observed_48h - record["forecast_48h_in"]
                record["observed_48h_in"] = observed_48h
                record["error_48h_in"] = round(error, 1)
                biases[resort_id]["48h"].append(error)
            record["verified"] = True
    
    # Compute running bias statistics
    bias_stats = {}
    for resort_id, b in biases.items():
        stats = {}
        for window in ["24h", "48h"]:
            errors = b[window]
            if errors:
                mean_error = sum(errors) / len(errors)
                stats[window] = {
                    "mean_error_in": round(mean_error, 2),
                    "count": len(errors),
                    "bias": "over" if mean_error < -1 else "under" if mean_error > 1 else "good",
                }
        bias_stats[resort_id] = stats
    
    # Update log
    log["biases"] = bias_stats
    save_verification_log(log)
    
    return bias_stats


def get_bias_adjustment(resort_id: str, window: str = "48h") -> float:
    """Get bias correction factor for a resort.
    
    Returns a multiplier to apply to forecasts (e.g., 0.8 means forecasts
    are running 20% high and should be scaled down).
    """
    log = load_verification_log()
    biases = log.get("biases", {}).get(resort_id, {})
    
    if window not in biases:
        return 1.0  # No adjustment
    
    stats = biases[window]
    if stats["count"] < 5:  # Need minimum sample size
        return 1.0
    
    mean_error = stats["mean_error_in"]
    # If we consistently over-forecast (negative error = observed < forecast),
    # we should scale down. Error = observed - forecast, so:
    # - Negative error means forecast was too high -> scale down
    # - Positive error means forecast was too low -> scale up
    
    # Get typical forecast magnitude (approximate)
    # This is a simplified correction
    if abs(mean_error) < 0.5:
        return 1.0  # Good enough
    
    # Approximate: if mean error is -2" on a 10" forecast, scale by 0.8
    # This is rough but better than nothing
    typical_forecast = 10.0  # inches
    correction = 1.0 + (mean_error / typical_forecast)
    
    # Clamp to reasonable range
    return max(0.5, min(1.5, correction))


def main():
    """Run verification and print bias report."""
    print("Forecast Verification Report")
    print("=" * 50)
    
    log = load_verification_log()
    print(f"\nTotal forecasts logged: {len(log['forecasts'])}")
    print(f"Verified: {sum(1 for f in log['forecasts'] if f['verified'])}")
    print(f"Unverified: {sum(1 for f in log['forecasts'] if not f['verified'])}")
    
    biases = log.get("biases", {})
    if biases:
        print("\nBias Statistics:")
        for resort_id, stats in biases.items():
            print(f"\n  {resort_id}:")
            for window, s in stats.items():
                if s:
                    print(f"    {window}: {s['bias']} bias "
                          f"({s['mean_error_in']:+.1f} in, n={s['count']})")
    else:
        print("\nNo bias data yet (need 24-48h of forecasts to verify)")


if __name__ == "__main__":
    main()
