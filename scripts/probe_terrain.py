#!/usr/bin/env python3
"""One-off: probe USGS 3DEP EPQS on a grid around each resort to find true base/summit points."""
import time
import requests

CENTERS = {
    "bogus": (43.7647, -116.1036),
    "soldier": (43.4836, -114.8286),
    "sunvalley": (43.6550, -114.4092),
}

def elev(lat, lon):
    r = requests.get("https://epqs.nationalmap.gov/v1/json",
                     params={"x": lon, "y": lat, "units": "Feet", "output": "json"},
                     timeout=30)
    r.raise_for_status()
    return float(r.json()["value"])

for name, (clat, clon) in CENTERS.items():
    print(f"=== {name} center {clat},{clon} (5x5 grid, step 0.008 deg ~0.55mi) ===")
    print("lat\\lon: " + " ".join(f"{clon + (j - 2) * 0.008:+.4f}" for j in range(5)))
    for i in range(5):
        lat = clat + (2 - i) * 0.008
        row = []
        for j in range(5):
            lon = clon + (j - 2) * 0.008
            try:
                row.append(f"{elev(lat, lon):7.0f}")
            except Exception as e:
                row.append("   FAIL")
            time.sleep(0.25)
        print(f"{lat:+.4f}: " + " ".join(row))
    print()
