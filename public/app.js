/* Snowing Potatoes — Ferrari instrument cluster. Live data: forecast.json + ridges.json. No build step. */
const RESORT_INK = { bogus: "#8fa9c4", soldier: "#6fa8a0", brundage: "#a9bd9c", tamarack: "#d9bc84", sunvalley: "#d9887c" };
const SHORT_NAME = { bogus: "Bogus", soldier: "Soldier", brundage: "Brundage", tamarack: "Tamarack", sunvalley: "Baldy" };

let DATA = null, RIDGES = {}, chart = null, currentSelection = "C"; // C = corridor best
let sweepGen = 0, lastLitSegments = 0;
const REDUCED = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const SPRING = "transform 1.6s cubic-bezier(0.22, 1.32, 0.36, 1)";
const STORM_ARC_LEN = 151; // must match the arc's stroke-dasharray in index.html
const activeResorts = new Set(["bogus", "soldier", "brundage", "tamarack", "sunvalley"]);
const resortColor = (id) => RESORT_INK[id] || "#a1a1aa";
const fmt = (v, s = "") => (v === null || v === undefined ? "—" : `${v}${s}`);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const snum = (v) => { const r = Math.round(v); return (r >= 0 ? "+" : "") + r; };

function snowWord(pct) {
  if (pct === null || pct === undefined) return "—";
  if (pct < 8) return `${pct}% · Blower`;
  if (pct <= 11) return `${pct}% · Light`;
  if (pct <= 14) return `${pct}% · Dense`;
  return `${pct}% · Concrete`;
}

/* Index of the HRRR hour nearest the data build time (hours are Boise wall time). */
function boiseOffsetMinutes(date) {
  try {
    const dtf = new Intl.DateTimeFormat("en-US", { timeZone: "America/Boise", hour12: false,
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const p = Object.fromEntries(dtf.formatToParts(date).map((x) => [x.type, x.value]));
    const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, (+p.hour) % 24, +p.minute, +p.second);
    return Math.round((asUTC - date.getTime()) / 60000);
  } catch (e) { return -420; } // MST fallback
}
function nowIndex(hours) {
  if (!hours || !hours.length) return 0;
  try {
    const gen = new Date(DATA.generated_at_utc).getTime();
    const offMs = boiseOffsetMinutes(new Date(gen)) * 60000;
    let best = 0, bestDt = Infinity;
    hours.forEach((h, i) => {
      const m = /^(\d+)-(\d+)-(\d+)T(\d+):(\d+)/.exec(h.t || "");
      if (!m) return;
      const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - offMs;
      const dt = Math.abs(utc - gen);
      if (dt < bestDt) { bestDt = dt; best = i; }
    });
    return best;
  } catch (e) { return 0; }
}
function currentFreeze(hours) {
  const i = nowIndex(hours);
  for (const h of (hours || []).slice(i, i + 6)) {
    if (h.freeze_ft !== null && h.freeze_ft !== undefined) return h.freeze_ft;
  }
  for (const h of (hours || []).slice(0, 12)) {
    if (h.freeze_ft !== null && h.freeze_ft !== undefined) return h.freeze_ft;
  }
  return null;
}
function currentWind(hours) {
  const hs = hours || [], i = nowIndex(hours);
  let mph = null, dir = null;
  for (const h of hs.slice(i, i + 3)) {
    if (h.wind_kph !== null && h.wind_kph !== undefined) {
      mph = Math.round(h.wind_kph * 0.621371);
      dir = h.wind_dir_deg ?? null;
      break;
    }
  }
  const g = hs.slice(i, i + 48).map((h) => h.gust_kph).filter((v) => v !== null && v !== undefined);
  return { mph, dirDeg: dir, gustMph: g.length ? Math.round(Math.max(...g) * 0.621371) : null };
}
function summitTempF(r) {
  const hs = (r.hrrr && r.hrrr.hours) || [];
  const h = hs[nowIndex(hs)];
  if (h && h.temp_c !== null && h.temp_c !== undefined) return Math.round(h.temp_c * 9 / 5 + 32);
  return r.current ? r.current.temp_f : null;
}
function relTime(iso) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return ["just now", 0];
  if (mins < 60) return [`${mins} min ago`, mins];
  const h = Math.floor(mins / 60);
  return [h === 1 ? "1 hr ago" : `${h} hrs ago`, mins];
}
const CARDINALS = ["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"];
const cardinal16 = (deg) => CARDINALS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];

/* Uphill bearing (base -> summit) from USGS 3DEP transects; null when unknown. */
const ridgeCache = {};
function ridgeBearing(id) {
  if (id in ridgeCache) return ridgeCache[id];
  const e = RIDGES[id];
  let b = null;
  if (e && e.base_pt && e.summit_pt) {
    const r = Math.PI / 180, la1 = e.base_pt[0], lo1 = e.base_pt[1], la2 = e.summit_pt[0], lo2 = e.summit_pt[1];
    const dLo = (lo2 - lo1) * r;
    const y = Math.sin(dLo) * Math.cos(la2 * r);
    const x = Math.cos(la1 * r) * Math.sin(la2 * r) - Math.sin(la1 * r) * Math.cos(la2 * r) * Math.cos(dLo);
    b = (Math.atan2(y, x) / r + 360) % 360;
  }
  ridgeCache[id] = b;
  return b;
}
/* Decompose the wind-toward vector: x = cross-ridge (right of uphill), h = head (+upslope). */
function windComponents(mph, fromDeg, resortId) {
  const toward = (((fromDeg + 180) % 360) + 360) % 360;
  const ax = ridgeBearing(resortId);
  if (ax === null) {
    const t = toward * Math.PI / 180;
    return { x: mph * Math.sin(t), h: mph * Math.cos(t), mode: "cardinal" };
  }
  const d = (toward - ax) * Math.PI / 180;
  return { x: mph * Math.sin(d), h: mph * Math.cos(d), mode: "ridge" };
}

function polarToCartesian(cx, cy, radius, angleInDegrees) {
  const a = ((angleInDegrees - 90) * Math.PI) / 180.0;
  return { x: cx + radius * Math.cos(a), y: cy + radius * Math.sin(a) };
}
function describeArc(cx, cy, radius, startAngle, endAngle) {
  const start = polarToCartesian(cx, cy, radius, endAngle);
  const end = polarToCartesian(cx, cy, radius, startAngle);
  const largeArcFlag = endAngle - startAngle <= 180 ? "0" : "1";
  return ["M", start.x, start.y, "A", radius, radius, 0, largeArcFlag, 0, end.x, end.y].join(" ");
}

/* Build dial markings once: ticks, numerals, halo segments. */
function initGaugeMarkings() {
  // Center tachometer: 0–20", sweep -125°..125°
  const snowTicks = document.getElementById("snow-ticks");
  let html = "";
  for (let i = 0; i <= 40; i++) {
    const val = i * 0.5, frac = val / 20, angle = -125 + frac * 250;
    const isMajor = Number.isInteger(val) && val % 2 === 0;
    const isMid = Number.isInteger(val) && !isMajor;
    const p1 = polarToCartesian(200, 200, 178, angle);
    const p2 = polarToCartesian(200, 200, isMajor ? 162 : isMid ? 169 : 173, angle);
    const zone = val >= 12 ? ["#6cb8ff", "rgba(108,184,255,0.45)"]
      : val >= 6 ? ["#ffd23f", "rgba(255,210,63,0.45)"]
      : ["#ff6a45", "rgba(255,106,69,0.45)"];
    const c = (isMajor || isMid) ? zone[0] : zone[1];
    html += `<line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" stroke="${c}" stroke-width="${isMajor ? 2.1 : 1}" stroke-linecap="round" />`;
    if (isMajor) {
      const lp = polarToCartesian(200, 200, 143, angle);
      const tc = val >= 12 ? "#6cb8ff" : val >= 6 ? "#ffd23f" : "#ff6a45";
      html += `<text x="${lp.x.toFixed(1)}" y="${(lp.y + 5).toFixed(1)}" text-anchor="middle" fill="${tc}" font-size="14.5" font-weight="600" class="mono">${val}</text>`;
    }
  }
  snowTicks.innerHTML = html;

  // Halo: 14 segments over -108°..108°
  const halo = document.getElementById("freezing-halo-segments");
  html = "";
  const segCount = 14, step = 216 / segCount;
  for (let s = 0; s < segCount; s++) {
    const d = describeArc(220, 220, 206, -108 + s * step + 1.3, -108 + (s + 1) * step - 1.3);
    html += `<path id="halo-seg-${s}" d="${d}" fill="none" stroke="#5ce1e6" stroke-width="6.5" stroke-linecap="round" style="transition: stroke 0.5s ease, opacity 0.5s ease;" />`;
  }
  halo.innerHTML = html;

  // Left dial, left scale: DEPTH 0–100", top -> bottom via 9 o'clock (0°..-170°)
  const depthG = document.getElementById("depth-ticks");
  html = "";
  for (let v = 0; v <= 100; v += 5) {
    const angle = -(v / 100) * 170, labeled = v % 20 === 0;
    const p1 = polarToCartesian(150, 150, 130, angle);
    const p2 = polarToCartesian(150, 150, labeled ? 117 : 123, angle);
    const deep = v >= 80;
    html += `<line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" stroke="${deep ? "#6cb8ff" : labeled ? "#e4e4e7" : "rgba(255,255,255,0.42)"}" stroke-width="${labeled ? 1.9 : 1}" stroke-linecap="round" />`;
    if (labeled) {
      const lp = polarToCartesian(150, 150, 103, angle);
      html += `<text x="${lp.x.toFixed(1)}" y="${(lp.y + 4).toFixed(1)}" text-anchor="middle" fill="${deep ? "#6cb8ff" : "#f4f4f6"}" font-size="11" font-weight="600" class="mono">${v}</text>`;
    }
  }
  depthG.innerHTML = html;

  // Left dial, right scale: BULK DENSITY 0–40%, top -> bottom via 3 o'clock (0°..170°)
  const densityG = document.getElementById("density-ticks");
  html = "";
  for (let v = 0; v <= 40; v += 2) {
    const angle = (v / 40) * 170, labeled = v % 10 === 0;
    const p1 = polarToCartesian(150, 150, 130, angle);
    const p2 = polarToCartesian(150, 150, labeled ? 117 : 123, angle);
    const wet = v >= 30;
    html += `<line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" stroke="${wet ? "#e8c547" : labeled ? "#a8bdd6" : "rgba(255,255,255,0.42)"}" stroke-width="${labeled ? 1.9 : 1}" stroke-linecap="round" />`;
    if (labeled && v !== 0) { // shared "0" already drawn at top by the depth scale
      const lp = polarToCartesian(150, 150, 103, angle);
      html += `<text x="${lp.x.toFixed(1)}" y="${(lp.y + 4).toFixed(1)}" text-anchor="middle" fill="${wet ? "#f0d365" : "#a8bdd6"}" font-size="11" font-weight="600" class="mono">${v}</text>`;
    }
  }
  densityG.innerHTML = html;

  // Right dial: crosshair ticks + ring labels, repainted per render by paintWindScale().
  paintWindScale(45);

}

/* Wind-dial full scale: smallest multiple of 15 mph that fits every resort's
   current sustained wind. Calm days get a sensitive 15 mph dial; rare 40+
   blows still fit. Shared across resorts so dot positions stay comparable
   when switching mountains. Gusts don't set the scale — the dot shows
   sustained wind only (gusts are text in the readout). */
function currentWindScale() {
  let m = 0;
  for (const r of DATA.resorts) {
    const w = currentWind((r.hrrr && r.hrrr.hours) || []);
    if (w.mph !== null && w.mph !== undefined) m = Math.max(m, w.mph);
  }
  return Math.max(15, Math.ceil(m / 15) * 15);
}

let windScalePainted = 0;
/* Repaint wind-dial ticks + ring labels for a full-scale of `max` mph.
   Rings sit at max/3 and 2*max/3 (r=36/72) plus the outer max ring (r=108),
   so the outer labels always advertise the current scale. */
function paintWindScale(max) {
  if (max === windScalePainted) return;
  windScalePainted = max;
  const px = 108 / max;
  let tick = 15;
  for (const c of [1, 2, 5, 10, 15]) { if (c * px >= 9) { tick = c; break; } }
  let html = "";
  for (let m = tick; m < max; m += tick) {
    for (const sgn of [1, -1]) {
      const x = (150 + sgn * m * px).toFixed(1), y = (150 + sgn * m * px).toFixed(1);
      html += `<line x1="${x}" y1="147" x2="${x}" y2="153" stroke="rgba(147,178,219,0.30)" stroke-width="1" />`;
      html += `<line x1="147" y1="${y}" x2="153" y2="${y}" stroke="rgba(147,178,219,0.30)" stroke-width="1" />`;
    }
  }
  document.getElementById("wind-axis-ticks").innerHTML = html;
  const rings = [max / 3, (2 * max) / 3, max];
  html = "";
  for (const rv of rings) {
    const t = String(Math.round(rv)), o = rv * px;
    html += `<text x="${(150 + o).toFixed(1)}" y="147" text-anchor="middle">${t}</text>`;
    html += `<text x="${(150 - o).toFixed(1)}" y="147" text-anchor="middle">-${t}</text>`;
    html += `<text x="157" y="${(150 - o + 3).toFixed(1)}" text-anchor="middle">${t}</text>`;
    html += `<text x="157" y="${(150 + o + 3).toFixed(1)}" text-anchor="middle">-${t}</text>`;
  }
  document.getElementById("wind-graduations").innerHTML = html;
}

function resortById(id) { return DATA.resorts.find((r) => r.id === id) || DATA.resorts[0]; }
function primaryStation(r) { return (r.snotel && r.snotel[0]) || {}; }

/* Auto-select the highest-scoring corridor mountain when 'C' is active. */
function getBestCorridorId() {
  let best = DATA.resorts[0].id, bestScore = -Infinity;
  for (const r of DATA.resorts) {
    const c = r.current || {};
    const s24 = c.snow_24h_in || 0;
    const proj = (r.projected_48h && r.projected_48h.high_in) || 0;
    const frz = currentFreeze((r.hrrr && r.hrrr.hours) || []);
    const rainPenalty = frz !== null && frz > r.base_ft ? 14 : 0;
    const score = s24 * 2 + proj * 0.8 - rainPenalty;
    if (score > bestScore) { bestScore = score; best = r.id; }
  }
  return best;
}
const activeResort = () => resortById(currentSelection === "C" ? getBestCorridorId() : currentSelection);

function initHintsToggle() {
  const btn = document.getElementById("hints-toggle");
  if (!btn) return;
  let saved = "on";
  try { saved = localStorage.getItem("hintsMode") || "on"; } catch (e) { /* private mode */ }
  const apply = (mode) => {
    document.body.classList.toggle("hints-dim", mode === "dim");
    btn.textContent = mode === "dim" ? "HINTS: DIM" : "HINTS: ON";
    btn.setAttribute("aria-pressed", String(mode === "on"));
    try { localStorage.setItem("hintsMode", mode); } catch (e) { /* private mode */ }
  };
  apply(saved === "dim" ? "dim" : "on");
  btn.addEventListener("click", () => {
    apply(document.body.classList.contains("hints-dim") ? "on" : "dim");
  });
}

/* ——— Terrain telemetry layer ———
   Header instrumentation: a faceted per-resort ridgeline profile with a live
   freezing-level horizon, plus a ghosted contour watermark. Freeze mapping
   always uses the resort's live base/summit elevations from forecast.json.
   The ridge stroke is open-bottomed: it terminates onto the base horizon
   line, and only the invisible shade clip closes along it. */

// Faceted ridgeline elevation fractions (0 = base, 1 = summit), left→right.
const TERRAIN_PROFILES = {
  brundage: [0,.25,.48,.68,.82,.91,.96,1,.96,.90,.81,.70,.60,.57,0],
  bogus: [0,.30,.55,.68,.72,.65,.56,.54,.60,.72,.85,1,.85,.45,0],
  soldier: [0,.13,.27,.41,.55,.69,.83,1,.85,.70,.56,.43,.30,.16,0],
  tamarack: [0,.55,.85,1,.96,.92,.87,.82,.77,.71,.65,.58,.50,.40,0],
  sunvalley: [0,.14,.28,.42,.56,.70,.84,1,.86,.72,.58,.44,.30,.15,0],
};
const TOPO = { x0: 4, x1: 248, yTop: 8, yBase: 52 };

function ridgePoints(fracs) {
  const n = fracs.length - 1;
  return fracs.map((f, i) => [
    TOPO.x0 + (TOPO.x1 - TOPO.x0) * (i / n),
    TOPO.yBase - f * (TOPO.yBase - TOPO.yTop),
  ]);
}
/* Crisp straight facets; endpoints land exactly on the base horizon. */
function ridgePathD(pts) {
  return "M" + pts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" L");
}
/* Map a freezing-level altitude onto the profile. Out-of-range levels report
   a state instead of a line position — no floating dashed lines. */
function freezeYFor(freezeFt, baseFt, summitFt) {
  if (freezeFt === null || freezeFt === undefined) return { y: TOPO.yBase, state: "none" };
  if (freezeFt < baseFt) return { y: TOPO.yBase, state: "below" };
  if (freezeFt > summitFt) return { y: TOPO.yTop, state: "above" };
  const span = Math.max(1, summitFt - baseFt);
  return { y: TOPO.yBase - ((freezeFt - baseFt) / span) * (TOPO.yBase - TOPO.yTop), state: "in" };
}

function paintRidge(r, freezeFt) {
  const fracs = TERRAIN_PROFILES[r.id] || TERRAIN_PROFILES.bogus;
  const pts = ridgePoints(fracs);
  const d = ridgePathD(pts);
  document.getElementById("topo-ridge-path").setAttribute("d", d);
  document.getElementById("topo-clip-path").setAttribute("d",
    `${d} L ${TOPO.x1} ${TOPO.yBase} L ${TOPO.x0} ${TOPO.yBase} Z`);
  document.getElementById("topo-tick-summit").textContent = `${r.summit_ft.toLocaleString()}'`;
  document.getElementById("topo-tick-base").textContent = `${r.base_ft.toLocaleString()}'`;
  const { y, state } = freezeYFor(freezeFt, r.base_ft, r.summit_ft);
  const line = document.getElementById("topo-freeze-line");
  const snowRect = document.getElementById("topo-snow-rect");
  const flag = document.getElementById("topo-flag");
  const live = freezeFt === null || freezeFt === undefined ? "—" : `${freezeFt.toLocaleString()}'`;
  if (state === "in") {
    line.style.display = "";
    line.setAttribute("y1", y.toFixed(1)); line.setAttribute("y2", y.toFixed(1));
    snowRect.setAttribute("fill", "url(#topo-cyan-grad)");
    snowRect.setAttribute("height", Math.max(0, y).toFixed(1));
    flag.textContent = "";
  } else {
    line.style.display = "none";
    if (state === "below") {
      snowRect.setAttribute("fill", "rgba(92,225,230,0.14)");
      snowRect.setAttribute("height", String(TOPO.yBase));
      flag.setAttribute("fill", "#5CE1E6");
      flag.textContent = `SNOW TO BASE (${live})`;
    } else if (state === "above") {
      snowRect.setAttribute("height", "0");
      flag.setAttribute("fill", "rgba(255,106,69,0.9)");
      flag.textContent = `FREEZE ABOVE SUMMIT (${live})`;
    } else {
      snowRect.setAttribute("height", "0");
      flag.setAttribute("fill", "#71717a");
      flag.textContent = "FREEZE LVL —";
    }
  }
  document.getElementById("topo-ridge-svg").setAttribute("aria-label",
    `${r.name} elevation profile, freezing level ${freezeFt === null ? "unknown" : freezeFt.toLocaleString() + " feet"}`);
}

/* Ghosted contour watermark: baked 100 ft Terrarium-tile contours per resort
   (see scripts/bake_contours.py), with seeded synthetic rings as the offline
   fallback so the header never renders bare. */
const TOPO_BG = {
  bogus:     { lobes: [[380, 100, 80, 36], [820, 100, 110, 44]], rings: 5, gx: 26, gy: 9 },
  soldier:   { lobes: [[600, 100, 60, 44]], rings: 7, gx: 18, gy: 8 },
  brundage:  { lobes: [[600, 100, 170, 46]], rings: 5, gx: 34, gy: 9 },
  tamarack:  { lobes: [[600, 100, 300, 30]], rings: 6, gx: 30, gy: 9 },
  sunvalley: { lobes: [[600, 100, 90, 56]], rings: 6, gx: 24, gy: 11 },
};
function hashStr(s) {
  let h = 2166136261;
  for (const ch of s) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function topoRingD(cx, cy, rx, ry, rnd) {
  const p1 = rnd() * Math.PI * 2, p2 = rnd() * Math.PI * 2, N = 30;
  let d = "";
  for (let i = 0; i <= N; i++) {
    const t = (i / N) * Math.PI * 2;
    const w = 1 + 0.10 * Math.sin(3 * t + p1) + 0.06 * Math.sin(5 * t + p2);
    d += (i === 0 ? "M" : "L") + (cx + rx * w * Math.cos(t)).toFixed(1) + " " + (cy + ry * w * Math.sin(t)).toFixed(1);
  }
  return d + " Z";
}
function topoBgPaths(resortId) {
  const cfg = TOPO_BG[resortId] || TOPO_BG.bogus;
  const rnd = mulberry32(hashStr(resortId));
  const out = [];
  for (const [cx, cy, rx, ry] of cfg.lobes)
    for (let i = 0; i < cfg.rings; i++)
      out.push(topoRingD(cx, cy, rx + i * cfg.gx, ry + i * cfg.gy, rnd));
  return out;
}
let CONTOURS = {};
function paintTopoBg(resortId) {
  const g = document.getElementById("topo-bg-g");
  const c = CONTOURS[resortId];
  if (c && c.mid) {
    let html = `<path d="${c.mid}" fill="none" stroke="rgba(255,255,255,0.035)" stroke-width="0.75" stroke-linejoin="round" stroke-linecap="round"/>`;
    html += `<path d="${c.idx}" fill="none" stroke="rgba(255,255,255,0.065)" stroke-width="1.25" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (c.labels && c.labels.length) {
      html += `<g font-size="8" fill="rgba(255,255,255,0.09)" text-anchor="middle">` +
        c.labels.map((l) => `<text x="${l.x}" y="${l.y}" transform="rotate(${l.a} ${l.x} ${l.y})" dominant-baseline="central">${l.t}</text>`).join("") +
        `</g>`;
    }
    g.innerHTML = html;
  } else {
    g.innerHTML = topoBgPaths(resortId)
      .map((d) => `<path d="${d}" fill="none" stroke="rgba(255,255,255,0.045)" stroke-width="1"/>`).join("");
  }
}

let terrainGen = 0;
function paintTerrain(r, freezeFt) {
  paintRidge(r, freezeFt);
  paintTopoBg(r.id);
}
/* Cross-fade the terrain layer on resort switches (250ms ease out, repaint,
   250ms ease in); instant when reduced-motion is on or no sweep plays. */
function renderTerrain(r, freezeFt, animate) {
  const els = [document.getElementById("topo-ridge-svg"),
    document.getElementById("topo-bg-svg")];
  if (!animate || REDUCED) {
    terrainGen++;
    paintTerrain(r, freezeFt);
    els.forEach((el) => { el.style.opacity = "1"; });
    return;
  }
  const gen = ++terrainGen;
  els.forEach((el) => { el.style.opacity = "0"; });
  setTimeout(() => {
    if (gen !== terrainGen) return;
    paintTerrain(r, freezeFt);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (gen !== terrainGen) return;
      els.forEach((el) => { el.style.opacity = "1"; });
    }));
  }, 250);
}

/* Render the full cluster, halo state, and split-header telemetry from live data. */
function renderDashboard(sweep = false) {
  const r = activeResort();
  const c = r.current || {}, st = primaryStation(r);
  const hours = (r.hrrr && r.hrrr.hours) || [];
  const snow24 = c.snow_24h_in ?? null;
  const hrrr48 = (r.hrrr && r.hrrr.snow_48h_in) ?? 0;
  const storm72 = Math.round((snow24 || 0) + hrrr48);
  const freezeFt = currentFreeze(hours);
  const depth = c.depth_in ?? st.depth_in ?? null;
  const swe = st.swe_in ?? null;
  const bulkDensity = (depth !== null && depth > 0 && swe !== null) ? Math.round((swe / depth) * 100) : null;
  const avg10 = st.history ? st.history.avg_10y_in : null;
  const pctNorm = depth !== null && avg10 ? Math.round((depth / avg10) * 100) : null;
  const wind = currentWind(hours);

  document.getElementById("selector-mode-hint").textContent = currentSelection === "C" ? "AUTO" : "LOCK";
  document.querySelectorAll(".gear-btn").forEach((b) => b.classList.toggle("active", b.dataset.mtn === currentSelection));

  // Split header: mountain identity paints now; summit + freeze numbers tween with the sweep.
  const summitF = summitTempF(r);
  document.getElementById("dash-mtn-title").textContent = r.name.toUpperCase();
  document.getElementById("dash-elev-sub").textContent = `${r.base_ft.toLocaleString()}' – ${r.summit_ft.toLocaleString()}'`;
  renderTerrain(r, freezeFt, sweep);
  const freezeEl = document.getElementById("tele-freeze");
  const nums = { snow24, storm: storm72, depth, density: bulkDensity, swe, pctNorm,
    summit: summitF, freeze: freezeFt, wind, comp: null };

  // Halo: rain = red, mix = yellow, snow = blue.
  const hasFreeze = freezeFt !== null;
  const isHighFreeze = hasFreeze && freezeFt >= r.summit_ft - 300;
  const isBaseMix = hasFreeze && freezeFt > r.base_ft && !isHighFreeze;
  let haloPrimary = "#5ce1e6", litCount = 14;
  if (isHighFreeze) { haloPrimary = "#ff4518"; litCount = 4; }
  else if (isBaseMix) { haloPrimary = "#ffd23f"; litCount = 9; }
  freezeEl.style.color = !hasFreeze ? "#71717a" : isHighFreeze ? "#ff4518" : isBaseMix ? "#ffd23f" : "#5ce1e6";
  freezeEl.style.fontWeight = isHighFreeze || isBaseMix ? "600" : "500";
  document.getElementById("halo-ambient-glow").style.backgroundColor = haloPrimary;
  document.getElementById("left-rim-halo").setAttribute("stroke", haloPrimary);
  lastLitSegments = litCount;
  for (let s = 0; s < 14; s++) {
    const seg = document.getElementById(`halo-seg-${s}`);
    if (s < litCount) {
      seg.setAttribute("stroke", haloPrimary);
      seg.setAttribute("opacity", "0.95");
    } else {
      seg.setAttribute("stroke", "rgba(255,255,255,0.08)");
      seg.setAttribute("opacity", "0.45");
    }
  }

  // Center tachometer needle, hero readout, 72h arc
  const cappedSnow = clamp(snow24 || 0, 0, 20);
  const snowAngle = (-125 + (cappedSnow / 20) * 250).toFixed(1);
  const stormFrac = clamp(storm72 / 24, 0, 1);
  const stormOff = (STORM_ARC_LEN * (1 - stormFrac)).toFixed(1);
  const prog = document.getElementById("storm-72h-progress");
  prog.setAttribute("stroke-dashoffset", stormOff);
  prog.setAttribute("stroke", "#5ce1e6");
  const stormLabel = document.getElementById("storm-72h-label");
  stormLabel.setAttribute("fill", "#5ce1e6");

  // Right telemetry rail: NWS short forecast + freeze regime, both live.
  // Segments hide when their data is missing so lone separators never dangle.
  const regime = !hasFreeze ? ["FRZ —", "#71717a"]
    : isHighFreeze ? ["HIGH FREEZE", "#ff4518"]
    : isBaseMix ? ["BASE MIX", "#ffd23f"] : ["ALL SNOW", "#5ce1e6"];
  const p0 = (r.nws && r.nws.periods_48h && r.nws.periods_48h[0]) || {};
  const hasShort = !!p0.short;
  const hasTemp = hasShort && p0.temp_f !== null && p0.temp_f !== undefined;
  const isDay = p0.daytime === true ? true
    : p0.daytime === false ? false : !/night|evening/i.test(p0.name || "");
  const fcShort = document.getElementById("tele-fc-short");
  fcShort.textContent = hasShort ? p0.short : "";
  fcShort.hidden = !hasShort;
  const fcTempLabel = document.getElementById("tele-fc-temp-label");
  fcTempLabel.textContent = isDay ? "High" : "Low";
  fcTempLabel.hidden = !hasTemp;
  const fcTemp = document.getElementById("tele-fc-temp");
  fcTemp.textContent = hasTemp ? `${p0.temp_f}°F` : "";
  fcTemp.hidden = !hasTemp;
  document.getElementById("tele-dot-1").hidden = !hasTemp;
  document.getElementById("tele-dot-2").hidden = !hasShort;
  const rg = document.getElementById("tele-regime");
  rg.textContent = regime[0];
  rg.style.color = regime[1];

  // Left dual instrument: depth needle (left scale) + bulk-density needle (right scale)
  const depthAngle = (-(clamp(depth || 0, 0, 100) / 100) * 170).toFixed(1);
  const densityAngle = ((clamp(bulkDensity || 0, 0, 40) / 40) * 170).toFixed(1);
  const packSub = document.getElementById("snowpack-external-sub");
  packSub.style.color = pctNorm === null ? "#71717a" : pctNorm >= 100 ? "#4cd964" : "#e8c547";

  // Right G instrument: wind-toward vector as crosswind / head components.
  // Only the active axis/quadrant lights up; inactive axes stay dimmed.
  const setAxis = (id, label, state) => {
    const el = document.getElementById(id);
    el.textContent = label;
    el.setAttribute("fill", state === "lit" ? "#ffd23f" : state === "mid" ? "#a1a1aa" : "#52525b");
    el.setAttribute("opacity", state === "lit" ? "1" : state === "mid" ? "0.75" : "0.55");
  };
  const paintWindAxes = (mode, comp) => {
    const labels = mode === "ridge" ? ["HEAD", "TAIL", "−X", "+X"] : ["N", "S", "W", "E"];
    if (!comp) {
      setAxis("wind-axis-top", labels[0], "dim");
      setAxis("wind-axis-bottom", labels[1], "dim");
      setAxis("wind-axis-left", labels[2], "dim");
      setAxis("wind-axis-right", labels[3], "dim");
      return;
    }
    const hPair = comp.h >= 1 ? ["lit", "dim"] : comp.h <= -1 ? ["dim", "lit"] : ["mid", "mid"];
    const xPair = comp.x >= 1 ? ["dim", "lit"] : comp.x <= -1 ? ["lit", "dim"] : ["mid", "mid"];
    setAxis("wind-axis-top", labels[0], hPair[0]);
    setAxis("wind-axis-bottom", labels[1], hPair[1]);
    setAxis("wind-axis-left", labels[2], xPair[0]);
    setAxis("wind-axis-right", labels[3], xPair[1]);
  };
  let windDx = 0, windDy = 0;
  const scaleMax = currentWindScale();
  paintWindScale(scaleMax);
  if (wind.mph === null || wind.mph < 1 || wind.dirDeg === null) {
    paintWindAxes(ridgeBearing(r.id) === null ? "cardinal" : "ridge", null);
  } else {
    const comp = windComponents(wind.mph, wind.dirDeg, r.id);
    const k = 108 / scaleMax, mag = Math.hypot(comp.x, comp.h) || 1;
    const sc = Math.min(1, scaleMax / mag) * k;
    windDx = comp.x * sc; windDy = -comp.h * sc;
    paintWindAxes(comp.mode, comp);
    nums.comp = comp;
  }

  // Pointers + numbers: full sweep up from zero when switching areas, direct set otherwise.
  const targets = { snowAngle, depthAngle, densityAngle, windDx, windDy, stormOff };
  if (sweep && !REDUCED) sweepPointers(targets, nums);
  else {
    sweepGen++; // invalidate any in-flight sweep; latest render wins
    stopCounts();
    clearHaloDelays();
    paintFinalNumbers(nums);
    settlePointers(targets);
  }

  renderIntel(r);
  if (window.syncRadarSelection) window.syncRadarSelection(currentSelection, r.id);
}

function settlePointers(t) {
  const snowN = document.getElementById("snow-needle");
  const depN = document.getElementById("depth-needle");
  const densityN = document.getElementById("density-needle");
  const dot = document.getElementById("wind-vector-dot");
  const line = document.getElementById("wind-vector-line");
  [snowN, depN, densityN, dot].forEach((n) => { n.style.transition = SPRING; });
  line.style.transition = "all 1.6s cubic-bezier(0.22, 1.32, 0.36, 1)";
  snowN.style.transform = `rotate(${t.snowAngle}deg)`;
  depN.style.transform = `rotate(${t.depthAngle}deg)`;
  densityN.style.transform = `rotate(${t.densityAngle}deg)`;
  dot.style.transform = `translate(${t.windDx.toFixed(1)}px, ${t.windDy.toFixed(1)}px)`;
  line.setAttribute("x2", (150 + t.windDx).toFixed(1));
  line.setAttribute("y2", (150 + t.windDy).toFixed(1));
}

function clearHaloDelays() {
  for (let s = 0; s < 14; s++) document.getElementById(`halo-seg-${s}`).style.transitionDelay = "";
}

/* Cluster number tweens: one shared rAF loop drives every counting readout so a
   resort switch plays a single synchronized show. stopCounts() cancels all
   pending tweens; every render stops before starting, so rapid switching never
   overlaps. REDUCED callers paint finals instantly and never start tweens. */
let countGen = 0, countRaf = 0;
const activeCounts = [];
const COUNT_DUR = 1500;
function stopCounts() {
  countGen++;
  activeCounts.length = 0;
  if (countRaf) { cancelAnimationFrame(countRaf); countRaf = 0; }
}
function countUp(render, dur = COUNT_DUR) {
  activeCounts.push({ render, t0: performance.now(), dur, gen: countGen });
  if (!countRaf) countRaf = requestAnimationFrame(tickCounts);
}
function tickCounts(now) {
  countRaf = 0;
  for (const c of activeCounts.splice(0)) {
    if (c.gen !== countGen) continue; // superseded by a newer render
    const p = Math.min(1, (now - c.t0) / c.dur);
    c.render(1 - Math.pow(1 - p, 3), p >= 1);
    if (p < 1) activeCounts.push(c);
  }
  if (activeCounts.length) countRaf = requestAnimationFrame(tickCounts);
}

/* Animated number painters. Each takes the render's number bundle plus eased
   progress e (0..1); done=true snaps to the exact final strings. */
function paintHero(o, e, done) {
  const el = document.getElementById("snow-24h-val");
  el.textContent = (o.snow24 === null || done)
    ? (o.snow24 === null ? "—" : `${o.snow24}`)
    : `${Math.round(o.snow24 * e * 10) / 10}`;
}
function paintStorm(o, e, done) {
  document.getElementById("storm-72h-label").textContent =
    done ? `${o.storm} in` : `${Math.round(o.storm * e)} in`;
}
function paintPackReadout(o, e, done) {
  const d = (o.depth === null || done)
    ? (o.depth === null ? "—" : o.depth + "″")
    : `${Math.round(o.depth * e)}″`;
  const g = (o.density === null || done)
    ? (o.density === null ? "—%" : o.density + "%")
    : `${Math.round(o.density * e)}%`;
  document.getElementById("snowpack-external-readout").textContent = `${d} DEPTH · ${g} DENSE`;
}
function paintPackSub(o, e, done) {
  const s = (o.swe === null || done)
    ? (o.swe === null ? "SWE —" : `${o.swe}″ SWE`)
    : `${Math.round(o.swe * e * 10) / 10}″ SWE`;
  const n = o.pctNorm === null ? "10Y MEDIAN —"
    : done ? `${o.pctNorm}% OF 10Y AVG` : `${Math.round(o.pctNorm * e)}% OF 10Y AVG`;
  document.getElementById("snowpack-external-sub").textContent = `${s} · ${n}`;
}
function paintTeleNums(o, e, done) {
  document.getElementById("tele-summit").textContent = (o.summit === null || done)
    ? (o.summit === null ? "—" : `${o.summit}°F`)
    : `${Math.round(o.summit * e)}°F`;
  document.getElementById("tele-freeze").textContent = (o.freeze === null || done)
    ? (o.freeze === null ? "—" : `${o.freeze.toLocaleString()}'`)
    : `${Math.round(o.freeze * e).toLocaleString()}'`;
}
function paintWindReadout(o, e, done) {
  const el = document.getElementById("wind-external-readout");
  const w = o.wind;
  if (w.mph === null) { el.textContent = "— MPH"; return; }
  if (w.mph < 1) { el.textContent = "CALM"; return; }
  const mph = done ? w.mph : Math.round(w.mph * e);
  if (w.dirDeg === null) { el.textContent = `${mph} MPH · DIR —`; return; }
  const gust = w.gustMph !== null && w.gustMph > w.mph ? ` · GST ${w.gustMph}` : "";
  el.textContent = `${mph} MPH ${cardinal16(w.dirDeg)}${gust}`;
}
function paintWindVector(o, e, done) {
  const el = document.getElementById("wind-external-vector");
  const w = o.wind, c = o.comp;
  if (w.mph === null) { el.textContent = "X — · H —"; return; }
  if (w.mph < 1 || !c) {
    el.textContent = w.mph !== null && w.mph < 1 ? "X +0 · H +0" : "X — · H —";
    return;
  }
  const x = done ? c.x : c.x * e, h = done ? c.h : c.h * e;
  el.textContent = c.mode === "ridge"
    ? `X ${snum(x)} · H ${snum(h)}`
    : `E ${snum(x)} · N ${snum(h)}`;
}
const CLUSTER_PAINTERS = [paintHero, paintStorm, paintPackReadout, paintPackSub,
  paintTeleNums, paintWindReadout, paintWindVector];
const paintZeroNumbers = (o) => CLUSTER_PAINTERS.forEach((p) => p(o, 0, false));
const paintFinalNumbers = (o) => CLUSTER_PAINTERS.forEach((p) => p(o, 1, true));
/* Count every nonzero number up from zero; static fields (nulls, zeros) paint once. */
function countClusterNumbers(o) {
  stopCounts();
  const w = o.wind;
  const live = [
    o.snow24 !== null && o.snow24 !== 0,
    o.storm !== 0,
    (o.depth || 0) !== 0 || (o.density || 0) !== 0,
    (o.swe || 0) !== 0 || (o.pctNorm || 0) !== 0,
    (o.summit || 0) !== 0 || (o.freeze || 0) !== 0,
    w.mph !== null && w.mph >= 1,
    !!o.comp && (o.comp.x !== 0 || o.comp.h !== 0),
  ];
  CLUSTER_PAINTERS.forEach((p, i) => {
    if (live[i]) countUp((e, done) => p(o, e, done));
    else p(o, 1, true);
  });
}

/* Cluster sweep: needles drop to zero, numbers zero out, wind dot re-centers,
   halo cascades — then everything rises together into the new area. */
function sweepPointers(t, nums) {
  const gen = ++sweepGen;
  stopCounts();
  const fast = "transform 0.45s cubic-bezier(0.3, 0.7, 0.4, 1)";
  const snowN = document.getElementById("snow-needle");
  const depN = document.getElementById("depth-needle");
  const densityN = document.getElementById("density-needle");
  const dot = document.getElementById("wind-vector-dot");
  const line = document.getElementById("wind-vector-line");
  [snowN, depN, densityN, dot].forEach((n) => { n.style.transition = fast; });
  line.style.transition = "all 0.45s cubic-bezier(0.3, 0.7, 0.4, 1)";
  snowN.style.transform = "rotate(-125deg)";
  depN.style.transform = "rotate(0deg)";
  densityN.style.transform = "rotate(0deg)";
  dot.style.transform = "translate(0px, 0px)";
  line.setAttribute("x2", "150"); line.setAttribute("y2", "150");
  document.getElementById("storm-72h-progress").setAttribute("stroke-dashoffset", String(STORM_ARC_LEN));
  paintZeroNumbers(nums);
  for (let s = 0; s < 14; s++) {
    document.getElementById(`halo-seg-${s}`).style.transitionDelay = s < lastLitSegments ? `${s * 48}ms` : "0ms";
  }
  setTimeout(() => {
    if (gen !== sweepGen) return;
    settlePointers(t);
    document.getElementById("storm-72h-progress").setAttribute("stroke-dashoffset", t.stormOff);
    countClusterNumbers(nums);
    setTimeout(() => { if (gen === sweepGen) clearHaloDelays(); }, 1400);
  }, 480);
}

function avyBadge(zone, a) {
  if (!a || !a.danger) return "";
  const lvl = (a.danger || "").toLowerCase();
  const cls = lvl === "low" ? "sage" : lvl === "moderate" ? "mustard"
    : lvl === "extreme" ? "plain" : lvl === "no rating" ? "plain" : "red";
  const tip = (a.travel_advice || "").replace(/"/g, "&quot;");
  return `<a class="badge ${cls}" href="${a.link || "#"}" target="_blank" rel="noopener" title="${tip}">${zone} · ${a.danger}</a>`;
}

function renderIntel(r) {
  const el = document.getElementById("intel-line");
  const avy = Object.entries(r.avalanche || {}).map(([zone, a]) => avyBadge(zone, a)).join("");
  el.innerHTML = avy;
  el.style.display = avy ? "" : "none";
}

/* ——— Enhanced Forecast Panel ——— */
function renderEnhanced() {
  const r = activeResort();
  const enhanced = r.enhanced;
  const panel = document.getElementById("enhanced-panel");
  const content = document.getElementById("enhanced-content");
  
  if (!enhanced || enhanced.error) {
    panel.style.display = "none";
    return;
  }
  
  panel.style.display = "";
  
  const ensemble = enhanced.ensemble_48h || {};
  const precip = enhanced.precip_partition || {};
  const elevBands = enhanced.elevation_bands;
  const nowcast = enhanced.nowcast || {};
  const windLoading = enhanced.wind_loading || {};
  const snowQuality = enhanced.snow_quality || {};
  
  let html = '<div class="enh-grid">';
  
  // 1. Ensemble Forecast Card
  if (ensemble.models) {
    const confClass = ensemble.confidence || "medium";
    html += `
      <div class="enh-card">
        <h4 class="enh-card-title"><span class="icon">🌐</span> Ensemble Forecast (48h)</h4>
        <div class="enh-metric">
          <span class="enh-label">Mean</span>
          <span class="enh-value">${ensemble.mean_in || "—"}″</span>
        </div>
        <div class="enh-metric">
          <span class="enh-label">Range</span>
          <span class="enh-value">${ensemble.min_in || "—"}–${ensemble.max_in || "—"}″</span>
        </div>
        <div class="enh-metric">
          <span class="enh-label">Spread</span>
          <span class="enh-value">${ensemble.spread_in || "—"}″</span>
        </div>
        <div class="enh-metric">
          <span class="enh-label">Confidence</span>
          <span class="enh-badge ${confClass}">${confClass}</span>
        </div>
        <div style="margin-top: 8px; font: 400 10px var(--mono); color: var(--text-faint);">
          ${ensemble.model_count || 0} models · ${Object.keys(ensemble.models || {}).join(", ")}
        </div>
      </div>`;
  }
  
  // 2. Precipitation Phase Card
  if (precip.total_snow_mm_swe !== undefined || precip.total_rain_mm !== undefined) {
    const totalSnow = precip.total_snow_mm_swe || 0;
    const totalRain = precip.total_rain_mm || 0;
    const total = totalSnow + totalRain;
    const snowPct = total > 0 ? (totalSnow / total * 100) : 0;
    const rainPct = total > 0 ? (totalRain / total * 100) : 0;
    
    html += `
      <div class="enh-card">
        <h4 class="enh-card-title"><span class="icon">❄️</span> Precipitation Phase</h4>
        <div class="enh-split">
          <div class="enh-split-snow" style="width: ${snowPct}%"></div>
          <div class="enh-split-rain" style="width: ${rainPct}%"></div>
        </div>
        <div class="enh-metric">
          <span class="enh-label">Snow</span>
          <span class="enh-value snow">${snowPct.toFixed(0)}% · ${totalSnow.toFixed(1)}mm SWE</span>
        </div>
        <div class="enh-metric">
          <span class="enh-label">Rain</span>
          <span class="enh-value rain">${rainPct.toFixed(0)}% · ${totalRain.toFixed(1)}mm</span>
        </div>
      </div>`;
  }
  
  // 3. Elevation Bands Card
  if (elevBands) {
    html += `
      <div class="enh-card">
        <h4 class="enh-card-title"><span class="icon">⛰️</span> Elevation Bands</h4>
        <div class="enh-elevation">
          <div class="enh-elev-row">
            <span class="enh-elev-name">Summit (${elevBands.summit_ft?.toLocaleString()}′)</span>
            <span class="enh-elev-phase ${elevBands.summit}">${elevBands.summit}</span>
          </div>
          <div class="enh-elev-row">
            <span class="enh-elev-name">Mid (${elevBands.mid_ft?.toLocaleString()}′)</span>
            <span class="enh-elev-phase ${elevBands.mid}">${elevBands.mid}</span>
          </div>
          <div class="enh-elev-row">
            <span class="enh-elev-name">Base (${elevBands.base_ft?.toLocaleString()}′)</span>
            <span class="enh-elev-phase ${elevBands.base}">${elevBands.base}</span>
          </div>
        </div>
        <div style="margin-top: 8px; font: 400 10px var(--mono); color: var(--text-faint);">
          Freeze level: ${elevBands.freeze_ft?.toLocaleString() || "—"}′
        </div>
      </div>`;
  }
  
  // 4. Nowcast Card
  if (nowcast.next_6h_in !== undefined) {
    const trendClass = nowcast.trend || "stable";
    html += `
      <div class="enh-card">
        <h4 class="enh-card-title"><span class="icon">⏱️</span> Nowcast</h4>
        <div class="enh-nowcast">
          <div class="enh-nowcast-label">Next 6 hours</div>
          <div class="enh-nowcast-value">${nowcast.next_6h_in || 0}″</div>
          <div class="enh-nowcast-label">Next 12 hours: ${nowcast.next_12h_in || 0}″</div>
          <div class="enh-trend ${trendClass}">
            ${trendClass === "snowing" ? "❄️" : trendClass === "melting" ? "🌡️" : "➡️"} ${trendClass}
          </div>
        </div>
        <div style="margin-top: 8px; font: 400 10px var(--mono); color: var(--text-faint); text-align: center;">
          Obs rate: ${nowcast.observed_rate_in_hr || 0}″/hr · Conf: ${nowcast.confidence || "—"}
        </div>
      </div>`;
  }
  
  // 5. Wind Loading Card
  if (windLoading.risk_level) {
    const riskClass = windLoading.risk_level === "high" ? "high-wind" : windLoading.risk_level;
    html += `
      <div class="enh-card">
        <h4 class="enh-card-title"><span class="icon">💨</span> Wind Loading</h4>
        <div class="enh-metric">
          <span class="enh-label">Risk</span>
          <span class="enh-badge ${riskClass}">${windLoading.risk_level}</span>
        </div>
        <div class="enh-metric">
          <span class="enh-label">Wind</span>
          <span class="enh-value">${windLoading.wind_mph || 0} mph</span>
        </div>
        <div class="enh-metric">
          <span class="enh-label">Gusts</span>
          <span class="enh-value">${windLoading.gust_mph || 0} mph</span>
        </div>
        <div style="margin-top: 8px; font: 400 10px var(--mono); color: var(--text-muted);">
          ${windLoading.advisory || ""}
        </div>
        ${windLoading.factors && windLoading.factors.length ? `
          <div style="margin-top: 6px; font: 400 9px var(--mono); color: var(--text-faint);">
            ${windLoading.factors.join(" · ")}
          </div>` : ""}
      </div>`;
  }
  
  // 6. Snow Quality Card
  if (snowQuality.quality) {
    html += `
      <div class="enh-card">
        <h4 class="enh-card-title"><span class="icon">🏂</span> Snow Quality</h4>
        <div class="enh-metric">
          <span class="enh-label">Condition</span>
          <span class="enh-badge ${snowQuality.quality}">${snowQuality.icon} ${snowQuality.quality}</span>
        </div>
        <div class="enh-metric">
          <span class="enh-label">Density</span>
          <span class="enh-value">${snowQuality.density_pct || "—"}%</span>
        </div>
        <div class="enh-metric">
          <span class="enh-label">Temp</span>
          <span class="enh-value">${snowQuality.temp_f || "—"}°F</span>
        </div>
        <div style="margin-top: 8px; font: 400 10px var(--mono); color: var(--text-muted);">
          ${snowQuality.description || ""}
        </div>
      </div>`;
  }
  
  html += '</div>';
  content.innerHTML = html;
}

function renderUpdated() {
  const [ago, mins] = relTime(DATA.generated_at_utc);
  const dt = new Date(DATA.generated_at_utc);
  document.getElementById("updated").textContent = "Updated " + ago;
  try {
    document.getElementById("updatedSub").textContent =
      dt.toLocaleString("en-US", { timeZone: "America/Boise", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " MT";
  } catch (e) { /* keep default sub */ }
  document.getElementById("statusDot").className = "status-dot " + (mins < 180 ? "ok" : mins < 720 ? "stale" : "bad");
}

function renderSnotel() {
  const activeId = activeResort().id;
  const fmtBest = (b) => (b && b.in != null ? `${b.in}″ <span class="station-id">(${b.year})</span>` : "—");
  const fmtNorm = (depth, avg10) => {
    if (depth == null || !avg10 || avg10 <= 0) return "—";
    const pct = Math.round((depth / avg10) * 100);
    const w = clamp(Math.round((pct / 150) * 100), 4, 100);
    const cls = pct >= 100 ? "norm-good" : pct >= 85 ? "" : "norm-low";
    return `<span class="norm-cell ${cls}"><span class="norm-bar"><span class="norm-fill" style="width:${w}%"></span></span><span>${pct}%</span></span>`;
  };
  const fmtDensity = (s) => {
    const word = snowWord(s.density_pct);
    if (s.slr == null) return word;
    return `<span>${s.slr}:1 · ${word}</span>`;
  };
  document.getElementById("snotel").innerHTML = DATA.resorts.map((r) => {
    const frz = currentFreeze((r.hrrr && r.hrrr.hours) || []);
    const meta = `BASE ${r.base_ft.toLocaleString()}' – SUMMIT ${r.summit_ft.toLocaleString()}' · FRZ ${frz === null ? "—" : frz.toLocaleString() + "'"}`;
    return `
    <tr class="group"><td colspan="12" style="color:${resortColor(r.id)}">${r.name}<span class="gmeta">${meta}</span></td></tr>
    ${r.snotel.map((s) => {
      const h = s.history || {};
      const active = r.id === activeId ? " active-row" : "";
      return `
    <tr class="data${active}" data-mtn="${r.id}">
      <td><strong>${s.label}</strong> <span class="station-id">#${s.triplet.split(":")[0]}</span>
        ${s.error ? `<span class="err">Sensor error</span>` : ""}</td>
      <td class="r"><strong>${fmt(s.depth_in, "″")}</strong></td>
      <td class="r">${fmt(s.swe_in, "″")}</td>
      <td class="r">${fmt(s.temp_f, "°F")}</td>
      <td class="r"><strong>${fmt(s.snow_24h_in, "″")}</strong></td>
      <td class="r"><strong>${fmt(s.snow_48h_in, "″")}</strong></td>
      <td class="r">${fmtDensity(s)}</td>
      <td class="r">${fmt(h.y1_in, "″")}</td>
      <td class="r">${fmt(h.avg_5y_in, "″")}</td>
      <td class="r">${fmt(h.avg_10y_in, "″")}</td>
      <td class="r">${fmtNorm(s.depth_in, h.avg_10y_in)}</td>
      <td class="r">${fmtBest(h.best)}</td>
    </tr>`;
    }).join("")}`;
  }).join("");
  document.querySelectorAll("#snotel tr.data").forEach((row) => {
    row.addEventListener("click", () => {
      currentSelection = row.dataset.mtn;
      renderDashboard(true);
      renderSnotel();
      renderEnhanced();
    });
  });
}

function renderToggles() {
  const el = document.getElementById("chartToggles");
  el.innerHTML = DATA.resorts.map((r) => `
    <button data-resort="${r.id}" aria-pressed="${activeResorts.has(r.id)}" class="btn chip${activeResorts.has(r.id) ? " btn-primary" : ""}">
      <span class="cdot" style="background:${resortColor(r.id)}"></span>${SHORT_NAME[r.id] || r.name.split(" ")[0]}
    </button>`).join("");
  el.querySelectorAll("button").forEach((btn) => btn.addEventListener("click", () => {
    const id = btn.dataset.resort;
    if (activeResorts.has(id) && activeResorts.size === 1) return;
    activeResorts.has(id) ? activeResorts.delete(id) : activeResorts.add(id);
    const on = activeResorts.has(id);
    btn.setAttribute("aria-pressed", String(on));
    btn.classList.toggle("btn-primary", on);
    renderChart();
  }));
}

function renderChart() {
  const shown = DATA.resorts.filter((r) => activeResorts.has(r.id));
  const ref = shown[0] || DATA.resorts[0];
  const labels = ref.hrrr.hours.map((h) => (h.t.length > 13 ? h.t.slice(5, 13).replace("T", " ") : h.t));
  const grid = "rgba(255,255,255,0.08)", tick = "#71717a", legend = "#e4e4e7", bars = "rgba(232,197,71,0.20)";
  const datasets = [];
  for (const r of shown) {
    const col = resortColor(r.id);
    datasets.push({ label: r.name, data: r.hrrr.hours.map((h) => h.freeze_ft),
      borderColor: col, borderWidth: 1.5, pointRadius: 0, tension: 0.3, yAxisID: "y" });
    datasets.push({ label: `${r.name} base`, data: labels.map(() => r.base_ft),
      borderColor: col, borderDash: [2, 4], borderWidth: 1, pointRadius: 0, yAxisID: "y" });
    datasets.push({ label: `${r.name} summit`, data: labels.map(() => r.summit_ft),
      borderColor: col, borderDash: [7, 4], borderWidth: 1, pointRadius: 0, yAxisID: "y" });
    datasets.push({ label: `${r.name} precip`, data: r.hrrr.hours.map((h) => h.precip_mm),
      type: "bar", backgroundColor: bars, borderWidth: 0, yAxisID: "y1", barPercentage: 0.9, categoryPercentage: 0.9 });
  }
  if (chart) chart.destroy();
  Chart.defaults.font.family = '"Inter", -apple-system, sans-serif';
  chart = new Chart(document.getElementById("freezeChart"), {
    type: "line",
    data: { labels, datasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { onClick: null, labels: { color: legend, boxWidth: 18, boxHeight: 2,
        font: { size: 10, weight: "600" }, padding: 14,
        filter: (item) => DATA.resorts.some((r) => r.name === item.text) } } },
      scales: {
        x: { ticks: { color: tick, maxTicksLimit: window.innerWidth < 640 ? 6 : 10, font: { size: 10 } }, grid: { color: grid } },
        y: { title: { display: true, text: "feet", color: tick, font: { size: 11 } },
             ticks: { color: tick, font: { size: 11 } }, grid: { color: grid } },
        y1: { position: "right", title: { display: true, text: "mm", color: tick, font: { size: 11 } },
              ticks: { color: tick, font: { size: 11 } }, grid: { display: false }, suggestedMax: 2 },
      },
    },
  });
}

function renderTabs() {
  const btns = document.querySelectorAll("#tabs .btn");
  const body = document.getElementById("tabBody");
  function show(tab) {
    btns.forEach((b) => b.classList.toggle("btn-primary", b.dataset.tab === tab));
    if (tab === "briefing") {
      const b = DATA.briefing;
      body.innerHTML = b
        ? `<p class="tab-meta">Corridor call · ${b.provider}</p><p class="briefing-prose">${b.text}</p>`
        : `<p class="briefing-prose" style="color:#a1a1aa">No corridor call in this build.</p>`;
    } else {
      const afd = DATA.afds[tab] || {};
      body.innerHTML = afd.text
        ? `<p class="tab-meta">Issued ${afd.issued ?? "unknown"}</p><pre class="afd-pre">${afd.text.replace(/</g, "&lt;")}</pre>`
        : `<p class="briefing-prose" style="color:#ff6a45">Discussion unavailable: ${afd.error ?? "unknown error"}</p>`;
    }
  }
  btns.forEach((b) => b.addEventListener("click", () => show(b.dataset.tab)));
  show("briefing");
}

function renderAll() {
  renderUpdated(); renderDashboard(true); renderSnotel();
  renderToggles(); renderChart(); renderTabs(); renderEnhanced();
}

document.querySelectorAll(".gear-btn").forEach((b) => {
  b.addEventListener("click", () => {
    currentSelection = b.dataset.mtn;
    if (DATA) { renderDashboard(true); renderSnotel(); renderEnhanced(); }
  });
});
// Storm-scope pins lock the cluster to a resort.
window.selectResortFromRadar = (id) => {
  if (!DATA || !DATA.resorts.some((r) => r.id === id)) return;
  currentSelection = id;
  renderDashboard(true);
  renderSnotel();
  renderEnhanced();
};
initHintsToggle();

Promise.all([
  fetch("data/forecast.json").then((r) => { if (!r.ok) throw new Error(`forecast.json ${r.status}`); return r.json(); }),
  fetch("data/ridges.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
  fetch("data/contours.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
]).then(([data, ridges, contours]) => {
    DATA = data; RIDGES = ridges || {};
    CONTOURS = (contours && contours.resorts) || {};
    document.getElementById("loader").hidden = true;
    document.getElementById("content").hidden = false;
    initGaugeMarkings();
    renderAll();
    if (window.initStormScope) window.initStormScope(DATA.resorts);
    setInterval(renderUpdated, 60000);
    let rzT = null;
    window.addEventListener("resize", () => {
      clearTimeout(rzT);
      rzT = setTimeout(() => { if (DATA) renderChart(); }, 250);
    });
  })
  .catch((e) => {
    document.getElementById("statusDot").className = "status-dot bad";
    document.getElementById("updated").textContent = "Couldn't load data";
    document.getElementById("updatedSub").textContent = String(e).slice(0, 80);
  });
