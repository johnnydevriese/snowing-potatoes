#!/usr/bin/env python3
"""One-off: sample base->summit terrain transects via USGS 3DEP EPQS -> public/data/ridges.json.

Samples long lines, then auto-trims to the window whose endpoints best match the
official base/summit elevations. Prints profiles for inspection.
"""
import json
import sys
import time
from pathlib import Path

import requests

LINES = {
    # id: (start_lat, start_lon, end_lat, end_lon, base_ft, summit_ft)
    "bogus": (43.7520, -116.1090, 43.7790, -116.0810, 6150, 7582),
    "soldier": (43.4800, -114.8240, 43.4920, -114.8580, 5756, 7177),
    "sunvalley": (43.6680, -114.3550, 43.6550, -114.4092, 5750, 9150),
}
N = 41
OUT = 25


def elev(lat, lon):
    r = requests.get(
        "https://epqs.nationalmap.gov/v1/json",
        params={"x": lon, "y": lat, "units": "Feet", "output": "json"},
        timeout=30,
    )
    r.raise_for_status()
    return float(r.json()["value"])


def resample(vals, n):
    if len(vals) == n:
        return vals
    out = []
    for i in range(n):
        pos = i / (n - 1) * (len(vals) - 1)
        lo, hi = int(pos), min(int(pos) + 1, len(vals) - 1)
        frac = pos - lo
        out.append(round(vals[lo] * (1 - frac) + vals[hi] * frac))
    return out


result = {}
only = set(sys.argv[1:])
for rid, (la0, lo0, la1, lo1, base_e, sum_e) in LINES.items():
    if only and rid not in only:
        continue
    pts = [(la0 + (la1 - la0) * i / (N - 1), lo0 + (lo1 - lo0) * i / (N - 1)) for i in range(N)]
    vals = []
    for i, (la, lo) in enumerate(pts):
        try:
            vals.append(elev(la, lo))
        except Exception as exc:
            print(f"{rid}[{i}] FAILED: {exc}")
            vals.append(vals[-1] if vals else base_e)
        time.sleep(0.2)
    print(f"--- {rid} raw: min {min(vals):.0f} max {max(vals):.0f}")
    print("   ", " ".join(f"{v:.0f}" for v in vals))

    i_base = min(range(0, N // 3), key=lambda i: abs(vals[i] - base_e))
    i_sum = min(range(2 * N // 3, N), key=lambda i: abs(vals[i] - sum_e))
    assert i_sum > i_base, f"{rid}: bad window {i_base}..{i_sum}"
    window = vals[i_base : i_sum + 1]
    final = resample(window, OUT)
    # Pin base to official; keep the measured summit (truthful terrain —
    # Soldier's USGS high point reads ~200 ft under the marketed lift top).
    final[0] = base_e
    final[-1] = round(vals[i_sum])
    (la_b, lo_b), (la_s, lo_s) = pts[i_base], pts[i_sum]
    print(f"--- {rid} window [{i_base}..{i_sum}]: base {vals[i_base]:.0f} @ {la_b:.4f},{lo_b:.4f} "
          f"-> summit {vals[i_sum]:.0f} @ {la_s:.4f},{lo_s:.4f}")
    result[rid] = {
        "samples": final,
        "base_pt": [round(la_b, 4), round(lo_b, 4)],
        "summit_pt": [round(la_s, 4), round(lo_s, 4)],
        "source": "USGS 3DEP EPQS",
    }

path = Path(__file__).resolve().parent.parent / "public" / "data" / "ridges.json"
merged = json.loads(path.read_text()) if path.exists() else {}
merged.update(result)
path.write_text(json.dumps(merged, indent=1))
print(f"wrote {path} ({', '.join(result)})")
