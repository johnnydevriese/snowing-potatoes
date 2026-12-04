#!/usr/bin/env python3
"""One-off: bake authentic 100 ft topographic contours per resort -> public/data/contours.json.

Fetches Terrarium elevation tiles (AWS Open Data, no key) over a 3-mile box
around each summit, traces iso-elevation lines with marching squares
(matplotlib), simplifies, and bakes static SVG path data so the frontend has
zero runtime API overhead.

Output per resort: intermediate-contour path soup, index-contour path soup
(every 4th level), and 2-3 inline elevation labels placed on broken index
contours. Coordinates are uniform-scale meters (true shapes, y-down) in a
1200x1200 viewBox the header displays with slice (no distortion).
"""
import json
import math
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import requests
from PIL import Image

CENTERS = {
    # id: (lat, lon, summit_ft sanity reference)
    "brundage": (45.0056, -116.1544, 7640),
    "bogus": (43.7644, -116.1036, 7582),
    "soldier": (43.4856, -114.8317, 7177),  # ski summit; Smoky Dome nearby is higher
    "tamarack": (44.6714, -116.1228, 7700),
    "sunvalley": (43.6797, -114.4094, 9150),
}
HALF_M = 1.5 * 1609.344  # 3-mile box
ZOOM = 13
GRID = 220  # contour grid cells across the box
INTERVAL_FT = 100
INDEX_EVERY = 4  # index = multiples of 400 ft
DP_TOL_M = 7.0  # Douglas-Peucker tolerance, meters
SVG = 1200
TILE_URL = "https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png"
OUT = Path(__file__).resolve().parent.parent / "public" / "data" / "contours.json"


def lon2px(lon, z):
    return (lon + 180.0) / 360.0 * 2**z * 256


def lat2py(lat, z):
    r = math.radians(lat)
    return (1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * 2**z * 256


def fetch_tile(z, x, y):
    last = None
    for attempt in range(4):
        try:
            r = requests.get(TILE_URL.format(z=z, x=x, y=y), timeout=30)
            r.raise_for_status()
            return np.asarray(Image.open(__import__("io").BytesIO(r.content)).convert("RGB"))
        except Exception as exc:  # noqa: BLE001 - tile fetch is retried
            last = exc
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"tile {z}/{x}/{y} failed: {last}")


def bbox_grid(lat, lon):
    """Elevation grid (feet, rows north->south) over the 3-mile box."""
    dlat = HALF_M / 111320.0
    dlon = HALF_M / (111320.0 * math.cos(math.radians(lat)))
    lo, hi = lon - dlon, lon + dlon
    bt, tp = lat - dlat, lat + dlat
    x0, x1 = int(lon2px(lo, ZOOM) // 256), int(lon2px(hi, ZOOM) // 256)
    y0, y1 = int(lat2py(tp, ZOOM) // 256), int(lat2py(bt, ZOOM) // 256)
    rows = []
    for ty in range(y0, y1 + 1):
        row = np.concatenate([fetch_tile(ZOOM, tx, ty) for tx in range(x0, x1 + 1)], axis=1)
        rows.append(row)
    mosaic = np.concatenate(rows, axis=0).astype(np.float32)
    elev_m = mosaic[:, :, 0] * 256.0 + mosaic[:, :, 1] + mosaic[:, :, 2] / 256.0 - 32768.0
    ox, oy = x0 * 256, y0 * 256
    crop = elev_m[
        int(lat2py(tp, ZOOM) - oy) : int(math.ceil(lat2py(bt, ZOOM) - oy)),
        int(lon2px(lo, ZOOM) - ox) : int(math.ceil(lon2px(hi, ZOOM) - ox)),
    ]
    small = np.asarray(Image.fromarray(crop).resize((GRID, GRID), Image.BILINEAR), dtype=np.float32)
    return small * 3.28084  # feet


def blur(z):
    zp = np.pad(z, 1, mode="edge")
    return sum(zp[i : i + z.shape[0], j : j + z.shape[1]] for i in range(3) for j in range(3)) / 9.0


def dp_mask(pts, tol):
    """Iterative Douglas-Peucker; returns kept indices for an (N,2) array."""
    n = len(pts)
    if n < 3:
        return [0, n - 1] if n == 2 else [0]
    keep = bytearray(n)
    keep[0] = keep[n - 1] = 1
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]
        bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        denom = math.hypot(dx, dy)
        dmax, imax = 0.0, -1
        seg = pts[a + 1 : b]
        if denom == 0:
            dd = np.hypot(seg[:, 0] - ax, seg[:, 1] - ay)
        else:
            dd = np.abs(dy * seg[:, 0] - dx * seg[:, 1] + bx * ay - by * ax) / denom
        if len(dd):
            imax = int(np.argmax(dd)) + a + 1
            dmax = float(dd[imax - a - 1])
        if dmax > tol:
            keep[imax] = 1
            stack.append((a, imax))
            stack.append((imax, b))
    return [i for i, k in enumerate(keep) if k]


def fmt(v):
    s = f"{v:.1f}"
    return s.rstrip("0").rstrip(".") if "." in s else s


def main():
    scale = SVG / (2 * HALF_M)  # svg units per meter
    xm = np.linspace(-HALF_M, HALF_M, GRID)
    ym = np.linspace(-HALF_M, HALF_M, GRID)  # ascending: south->north
    resorts = {}
    for rid, (lat, lon, summit_ft) in CENTERS.items():
        z = blur(blur(bbox_grid(lat, lon)))
        zmin, zmax = float(z.min()), float(z.max())
        levels = list(range(int(math.ceil(zmin / INTERVAL_FT)) * INTERVAL_FT,
                            int(math.floor(zmax / INTERVAL_FT)) * INTERVAL_FT + 1, INTERVAL_FT))
        assert len(levels) >= 8, f"{rid}: only {len(levels)} levels ({zmin:.0f}..{zmax:.0f} ft)"
        fig = plt.figure()
        ax = fig.add_subplot(111)
        cs = ax.contour(xm, ym, z[::-1, :], levels=levels)
        plt.close(fig)
        segs_by_level = cs.allsegs  # meters, y-up

        def to_svg(pts):
            return [(SVG / 2 + x * scale, SVG / 2 - y * scale) for x, y in pts]

        # Simplify everything; collect index-level candidates for labels.
        simplified = []  # (elev, pts_svg, closed)
        for elev, segs in zip(levels, segs_by_level):
            for seg in segs:
                pts = np.asarray(seg, dtype=float)
                if len(pts) < 4:
                    continue
                closed = math.hypot(*(pts[0] - pts[-1])) < 1e-6
                work = pts[:-1] if closed else pts
                keep = dp_mask(work, DP_TOL_M)
                if len(keep) < (4 if closed else 2):
                    continue
                simp = work[keep]
                simplified.append((elev, to_svg(simp), closed))

        index_levels = {lv for lv in levels if lv % (INTERVAL_FT * INDEX_EVERY) == 0}
        assert len(index_levels) >= 2, f"{rid}: no index levels in {levels[0]}..{levels[-1]}"

        # Label anchors: longest index contours crossing the central band the
        # header slice actually shows (|y-600| <= 60), spread across x so the
        # callouts read in the wide strip. Prefer distinct elevations.
        def arclen(pts):
            d = [0.0]
            for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
                d.append(d[-1] + math.hypot(x1 - x0, y1 - y0))
            return d

        cand = []
        for i, (elev, pts, _closed) in enumerate(simplified):
            if elev not in index_levels or len(pts) < 6:
                continue
            s = arclen(pts)
            if s[-1] < 140:
                continue
            k = min(range(len(pts)), key=lambda k: abs(pts[k][1] - SVG / 2))
            if abs(pts[k][1] - SVG / 2) > 60 or s[k] < 30 or s[-1] - s[k] < 30:
                continue
            cand.append((s[-1], i, k))
        cand.sort(reverse=True)
        labels, used_x, used_elev = [], [], set()

        def try_add(allow_repeat):
            for _length, i, k in cand:
                if len(labels) >= 3:
                    return
                elev, pts, _closed = simplified[i]
                if not allow_repeat and elev in used_elev:
                    continue
                if any(e["entry"] == i for e in labels):
                    continue
                s = arclen(pts)
                ax_, ay_ = pts[k]
                if any(abs(ax_ - ux) < 260 for ux in used_x):
                    continue
                lo = max(0, next((j for j in range(k, -1, -1) if s[k] - s[j] >= 20), 0))
                hi = min(len(pts) - 1, next((j for j in range(k, len(s)) if s[j] - s[k] >= 20), len(s) - 1))
                ang = math.degrees(math.atan2(pts[hi][1] - pts[lo][1], pts[hi][0] - pts[lo][0]))
                if ang > 90:
                    ang -= 180
                elif ang < -90:
                    ang += 180
                used_x.append(ax_)
                used_elev.add(elev)
                labels.append({"entry": i, "x": ax_, "y": ay_, "target": s[k],
                               "angle": round(ang, 1), "text": str(elev)})

        try_add(False)
        try_add(True)
        assert len(labels) >= 2, f"{rid}: only {len(labels)} label candidates"

        # Emit path soup with real gaps around labels.
        GAP = 17.0  # svg units each side of the anchor
        by_entry_label = {lab["entry"]: lab for lab in labels}
        mid_parts, idx_parts = [], []

        def emit(pts, elev):
            if len(pts) < 2:
                return
            part = "M" + "L".join(f"{fmt(x)} {fmt(y)}" for x, y in pts)
            (idx_parts if elev in index_levels else mid_parts).append(part)

        for i, (elev, pts, closed) in enumerate(simplified):
            lab = by_entry_label.get(i)
            if lab is None:
                emit(pts + ([pts[0]] if closed else []), elev)
                continue
            s = arclen(pts)
            pre = [p for p, d in zip(pts, s) if d <= lab["target"] - GAP]
            post = [p for p, d in zip(pts, s) if d >= lab["target"] + GAP]
            if closed and pre and post:
                # Ring becomes a C-shape: bridge the wrap so one gap only.
                emit(post + pre, elev)
            else:
                emit(pre, elev)
                emit(post, elev)
        # Sanity: summit must read near its official elevation.
        assert zmax > summit_ft - 900, f"{rid}: max {zmax:.0f} far below summit {summit_ft}"
        assert zmin < summit_ft, f"{rid}: degenerate range"
        mid, idx = " ".join(mid_parts), " ".join(idx_parts)
        resorts[rid] = {
            "mid": mid,
            "idx": idx,
            "labels": [{"x": round(l["x"], 1), "y": round(l["y"], 1),
                        "a": l["angle"], "t": l["text"]} for l in labels],
            "stats": {"min_ft": round(zmin), "max_ft": round(zmax),
                      "levels": len(levels), "index_levels": len(index_levels)},
        }
        kb = (len(mid) + len(idx)) / 1024
        print(f"{rid}: {zmin:.0f}..{zmax:.0f} ft, {len(levels)} levels, "
              f"{len(index_levels)} index, {len(labels)} labels, {kb:.0f} KB", flush=True)

    OUT.write_text(json.dumps({
        "meta": {"box_mi": 3, "interval_ft": INTERVAL_FT, "index_every": INDEX_EVERY,
                 "viewBox": f"0 0 {SVG} {SVG}",
                 "source": "Terrarium terrain tiles (AWS Open Data)",
                 "generated": datetime.now(timezone.utc).isoformat(timespec="seconds")},
        "resorts": resorts,
    }))
    print(f"wrote {OUT} ({OUT.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    sys.exit(main())
