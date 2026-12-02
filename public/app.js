/* Snowing Potatoes — Saddle-Shop UI. Data: forecast.json + ridges.json, no build step. */
const SPR = window.SaddleSprites;
const RESORT_INK = {
  light: { bogus: "#4a6688", soldier: "#4f6d5a", sunvalley: "#c1493a" },
  dark: { bogus: "#9db1cb", soldier: "#9db083", sunvalley: "#e07a6a" },
};
const FLAG_BADGE = {
  "all-snow": ["sage", "All snow"],
  mixed: ["mustard", "Mixed rain/snow"],
  rain: ["red", "Rain likely"],
  none: ["denim", "Dry"],
  unknown: ["plain", "Unknown"],
};
const FIRE_LEVELS = [
  [0, "off", "Clear"], [2, "low", "Embers"], [6, "medium", "Campfire"],
  [10, "high", "Bonfire"], [16, "xhigh", "Wildfire"], [Infinity, "max", "Inferno"],
];
const RIDGE_LO = 5000, RIDGE_HI = 9500;

let DATA = null, RIDGES = null, chart = null;
const activeResorts = new Set(["bogus", "soldier", "sunvalley"]);
const stopFires = [];
const resortColor = (id) => RESORT_INK[SPR.isDark() ? "dark" : "light"][id];
const fmt = (v, s = "") => (v === null || v === undefined ? "—" : `${v}${s}`);

function snowWord(pct) {
  if (pct === null || pct === undefined) return "—";
  if (pct < 8) return `${pct}% · Blower`;
  if (pct <= 11) return `${pct}% · Light`;
  if (pct <= 14) return `${pct}% · Dense`;
  return `${pct}% · Concrete`;
}
/* Freezing-range readout color: sage below base, amber mid-hill, red above summit. */
function freezeVar(ft, base, summit) {
  if (ft === null || ft === undefined) return "var(--faint)";
  if (ft <= base) return "var(--green)";
  if (ft <= summit) return "var(--amber)";
  return "var(--red)";
}
/* Ridgeline FL overlay family: [line var, pill bg var, pill ink var]. */
function flTheme(fl, base, summit) {
  if (fl <= base + 200) return ["var(--green)", "var(--sage-bg)", "var(--sage-ink)", "var(--sage-line)"];
  if (fl >= summit - 300) return ["var(--red)", "var(--red-bg)", "var(--red-ink)", "var(--red-line)"];
  return ["var(--amber)", "var(--mustard-bg)", "var(--mustard-ink)", "var(--mustard-line)"];
}
function currentFreeze(hours) {
  for (const h of (hours || []).slice(0, 12)) {
    if (h.freeze_ft !== null && h.freeze_ft !== undefined) return h.freeze_ft;
  }
  return null;
}
function maxGust(hours) {
  const g = (hours || []).slice(0, 48).map((h) => h.gust_kph).filter((v) => v !== null && v !== undefined);
  return g.length ? Math.round(Math.max(...g) * 0.621371) : null;
}
function fireFor(inches) {
  const v = inches || 0;
  for (const [cap, level, label] of FIRE_LEVELS) {
    if (v <= cap) return [level, label];
  }
  return ["max", "Inferno"];
}
function relTime(iso) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return ["just now", 0];
  if (mins < 60) return [`${mins} min ago`, mins];
  const h = Math.floor(mins / 60);
  return [h === 1 ? "1 hr ago" : `${h} hrs ago`, mins];
}

function syntheticProfile(id, base, summit) {
  const out = [];
  for (let i = 0; i < 25; i++) {
    const t = i / 24;
    let e;
    if (id === "bogus") e = Math.min(base + (summit - base) * Math.pow(t, 1.1) + 230 * Math.exp(-Math.pow((t - 0.58) / 0.12, 2)), summit + 30);
    else if (id === "soldier") e = base + (summit - base) * Math.pow(t, 0.7);
    else e = base + (summit - base) * Math.pow(t, 1.12);
    out.push(Math.round(e));
  }
  out[0] = base;
  out[24] = summit;
  return out;
}

function ridgeSVG(r, samples, freezeFt) {
  const W = 320, H = 148, L = 6, R = 52, T = 12, B = 10;
  const pw = W - L - R, ph = H - T - B;
  const X = (i) => L + (i / (samples.length - 1)) * pw;
  const Y = (e) => T + (1 - (Math.min(RIDGE_HI, Math.max(RIDGE_LO, e)) - RIDGE_LO) / (RIDGE_HI - RIDGE_LO)) * ph;
  const yBot = T + ph;
  let ridge = "";
  samples.forEach((e, i) => { ridge += `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(e).toFixed(1)}`; });
  const fill = `${ridge}L${X(samples.length - 1).toFixed(1)},${yBot}L${X(0).toFixed(1)},${yBot}Z`;
  const tick = (elev) => {
    const y = Y(elev).toFixed(1);
    return `<line x1="${W - R + 2}" y1="${y}" x2="${W - R + 9}" y2="${y}" style="stroke:var(--ink-muted)" stroke-width="1"/>` +
      `<text x="${W - R + 13}" y="${(+y + 3).toFixed(1)}" font-size="9.5" style="fill:var(--faint)" font-family="Courier Prime,monospace">${elev.toLocaleString()}'</text>`;
  };
  let overlay = "";
  if (freezeFt !== null) {
    const yFl = T + (1 - (Math.min(RIDGE_HI, Math.max(RIDGE_LO, freezeFt)) - RIDGE_LO) / (RIDGE_HI - RIDGE_LO)) * ph;
    const [line, bg, ink, bd] = flTheme(freezeFt, r.base_ft, r.summit_ft);
    const label = `FL ${Math.round(freezeFt).toLocaleString()}'`;
    const pillW = label.length * 6.2 + 14, pillH = 17;
    const px = L + pw - pillW - 4, py = Math.min(Math.max(yFl - pillH / 2, T), T + ph - pillH);
    overlay =
      `<rect x="${L}" y="${T}" width="${pw}" height="${Math.max(0, yFl - T).toFixed(1)}" style="fill:var(--denim-line)" opacity="0.22" clip-path="url(#ridge-c-${r.id})"/>` +
      `<line x1="${L}" y1="${yFl.toFixed(1)}" x2="${L + pw}" y2="${yFl.toFixed(1)}" style="stroke:${line}" stroke-width="1.5" stroke-dasharray="5 4"/>` +
      `<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${pillW.toFixed(1)}" height="${pillH}" rx="8" style="fill:${bg};stroke:${bd}" stroke-width="1"/>` +
      `<text x="${(px + 7).toFixed(1)}" y="${(py + 12).toFixed(1)}" font-size="9.5" font-weight="bold" style="fill:${ink}" font-family="Courier Prime,monospace">${label}</text>`;
  }
  return `<svg viewBox="0 0 ${W} ${H}" class="ridge" role="img" aria-label="${r.name} elevation profile">
    <defs><clipPath id="ridge-c-${r.id}"><path d="${fill}"/></clipPath></defs>
    <path d="${fill}" style="fill:var(--ink)" opacity="0.10"/>
    ${overlay}
    <path d="${ridge}" fill="none" style="stroke:var(--ink-soft)" stroke-width="1.25" stroke-linejoin="round"/>
    ${tick(r.summit_ft)}${tick(r.base_ft)}
  </svg>`;
}

function avyBadge(zone, a) {
  if (!a || !a.danger) return "";
  const lvl = (a.danger || "").toLowerCase();
  const cls = lvl === "low" ? "sage" : lvl === "moderate" ? "mustard"
    : lvl === "extreme" ? "plain" : lvl === "no rating" ? "plain" : "red";
  return `<a class="badge ${cls}" href="${a.link || "#"}" target="_blank" rel="noopener" title="${(a.travel_advice || "").replace(/"/g, "&quot;")}">${zone} · ${a.danger}</a>`;
}

function renderUpdated() {
  const [ago, mins] = relTime(DATA.generated_at_utc);
  const dt = new Date(DATA.generated_at_utc);
  document.getElementById("updated").textContent = "Updated " + ago;
  document.getElementById("updatedSub").textContent =
    dt.toLocaleString("en-US", { timeZone: "America/Boise", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " MT";
  document.getElementById("statusDot").className = "status-dot " + (mins < 180 ? "ok" : mins < 720 ? "stale" : "bad");
}

function getPowderThreshold() {
  return Number(localStorage.getItem("powderThreshold") || 6);
}

function isPowderHit(s24, s48, thresh = getPowderThreshold()) {
  return (s24 != null && s24 >= thresh) || (s48 != null && s48 >= thresh);
}

function renderPowderBanner() {
  const thresh = getPowderThreshold();
  document.querySelectorAll("#thresholdBar .btn").forEach((b) => {
    const active = Number(b.dataset.thresh) === thresh;
    b.classList.toggle("btn-primary", active);
    b.setAttribute("aria-pressed", String(active));
  });

  const hits = DATA.resorts.filter((r) => {
    const c = r.current || {};
    const p48 = r.projected_48h || {};
    return isPowderHit(c.snow_24h_in, c.snow_48h_in, thresh) || isPowderHit(null, p48.high_in, thresh);
  });

  const banner = document.getElementById("powderBanner");
  if (!hits.length) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  const names = hits.map((r) => r.name).join(", ");
  document.getElementById("powderBannerText").innerHTML =
    `<span class="mono">POWDER DAY (${thresh}″+)</span> — ${names}`;
  SPR.drawPowderBadge(document.getElementById("powderBannerIcon"), thresh >= 12 ? "big" : "pow", 20);
}

function renderCards() {
  stopFires.splice(0).forEach((stop) => stop());
  const thresh = getPowderThreshold();
  document.getElementById("cards").innerHTML = DATA.resorts.map((r) => {
    const c = r.current, h = r.hrrr;
    const hit = isPowderHit(c.snow_24h_in, c.snow_48h_in, thresh) || isPowderHit(null, r.projected_48h?.high_in, thresh);
    const [badgeCls, badgeLabel] = FLAG_BADGE[r.precip_flag.level] || FLAG_BADGE.unknown;
    const gust = maxGust(h.hours || []);
    const fl = currentFreeze(h.hours || []);
    const samples = (RIDGES && RIDGES[r.id] && RIDGES[r.id].samples) || syntheticProfile(r.id, r.base_ft, r.summit_ft);
    const [fireLevel, fireLabel] = fireFor(r.projected_48h.high_in);
    const avy = Object.entries(r.avalanche || {}).map(([zone, a]) => avyBadge(zone, a)).join("");
    return `
    <article class="resort-card${hit ? " powder-hit" : ""}">
      <div class="resort-head">
        <h3 class="resort-name"><span class="resort-dot" style="background:${resortColor(r.id)}"></span>${r.name}</h3>
        ${hit ? `<span class="powder-tag"><canvas data-pow-badge="${thresh >= 12 ? "big" : "pow"}" width="12" height="12" aria-hidden="true"></canvas>POWDER</span>` : ""}
        <span class="badge ${badgeCls}"><span class="bdot"></span>${badgeLabel}</span>
      </div>
      <p class="resort-elev">Base ${r.base_ft.toLocaleString()}′ · Summit ${r.summit_ft.toLocaleString()}′</p>
      ${ridgeSVG(r, samples, fl)}
      <div class="hero-row">
        <div>
          <div class="hero-snow tnum">${fmt(c.snow_24h_in, "″")}</div>
          <div class="hero-cap">new in 24h</div>
        </div>
        <dl class="hero-stats">
          <div><dt>Temp</dt><dd class="tnum">${fmt(c.temp_f, "°F")}</dd></div>
          <div><dt>Base</dt><dd class="tnum">${fmt(c.depth_in, "″")}</dd></div>
          <div><dt>48h</dt><dd class="tnum">${fmt(c.snow_48h_in, "″")}</dd></div>
          <div><dt>Gusts</dt><dd class="tnum">${fmt(gust, " mph")}</dd></div>
        </dl>
      </div>
      <ul class="ledger tnum">
        <li><span class="k">Snow quality</span><span class="v">${snowWord(c.density_pct)}</span></li>
        <li><span class="k">Projected 48h</span><span class="v">${fmt(r.projected_48h.low_in, "″")} – ${fmt(r.projected_48h.high_in, "″")}</span></li>
        <li><span class="k">Freezing level</span><span class="v"><span style="color:${freezeVar(h.freeze_48h_min_ft, r.base_ft, r.summit_ft)}">${h.freeze_48h_min_ft?.toLocaleString() ?? "—"}</span> – <span style="color:${freezeVar(h.freeze_48h_max_ft, r.base_ft, r.summit_ft)}">${h.freeze_48h_max_ft?.toLocaleString() ?? "—"}′</span></span></li>
      </ul>
      <div class="fire-row"><canvas data-fire="${fireLevel}" width="12" height="12" aria-hidden="true"></canvas><span>Storm · ${fireLabel}</span></div>
      ${avy ? `<div class="avy-row">${avy}</div>` : ""}
    </article>`;
  }).join("");
  document.querySelectorAll("[data-fire]").forEach((cv) => stopFires.push(SPR.startFire(cv, cv.dataset.fire)));
  document.querySelectorAll("[data-pow-badge]").forEach((cv) => SPR.drawPowderBadge(cv, cv.dataset.powBadge, 14));
}

function renderToggles() {
  const el = document.getElementById("chartToggles");
  el.innerHTML = DATA.resorts.map((r) => `
    <button data-resort="${r.id}" aria-pressed="${activeResorts.has(r.id)}" class="btn chip">
      <span class="cdot" style="background:${resortColor(r.id)}"></span>${r.name.split(" ")[0]}
    </button>`).join("");
  el.querySelectorAll("button").forEach((btn) => btn.addEventListener("click", () => {
    const id = btn.dataset.resort;
    if (activeResorts.has(id) && activeResorts.size === 1) return;
    activeResorts.has(id) ? activeResorts.delete(id) : activeResorts.add(id);
    const on = activeResorts.has(id);
    btn.setAttribute("aria-pressed", on);
    btn.classList.toggle("btn-primary", on);
    renderChart();
  }));
  el.querySelectorAll("button").forEach((btn) => {
    if (btn.getAttribute("aria-pressed") === "true") btn.classList.add("btn-primary");
  });
}

function renderChart() {
  const dark = SPR.isDark();
  const shown = DATA.resorts.filter((r) => activeResorts.has(r.id));
  const ref = shown[0] || DATA.resorts[0];
  const labels = ref.hrrr.hours.map((h) => (h.t.length > 13 ? h.t.slice(5, 13).replace("T", " ") : h.t));
  const grid = dark ? "rgba(239,231,214,0.08)" : "rgba(59,47,43,0.10)";
  const tick = dark ? "#a39487" : "#6c574c";
  const legend = dark ? "#efe7d6" : "#3b2f2b";
  const bars = dark ? "rgba(239,231,214,0.16)" : "rgba(59,47,43,0.18)";
  const datasets = [];
  for (const r of shown) {
    const col = resortColor(r.id);
    datasets.push({ label: r.name, data: r.hrrr.hours.map((h) => h.freeze_ft),
      borderColor: col, borderWidth: 2, pointRadius: 0, tension: 0.25, yAxisID: "y" });
    datasets.push({ label: `${r.name} base`, data: labels.map(() => r.base_ft),
      borderColor: col, borderDash: [3, 4], borderWidth: 1.25, pointRadius: 0, yAxisID: "y" });
    datasets.push({ label: `${r.name} summit`, data: labels.map(() => r.summit_ft),
      borderColor: col, borderDash: [9, 4], borderWidth: 1.25, pointRadius: 0, yAxisID: "y" });
    datasets.push({ label: `${r.name} precip`, data: r.hrrr.hours.map((h) => h.precip_mm),
      type: "bar", backgroundColor: bars, borderWidth: 0, yAxisID: "y1", barPercentage: 0.9, categoryPercentage: 0.9 });
  }
  if (chart) chart.destroy();
  Chart.defaults.font.family = '"Courier Prime", ui-monospace, Menlo, monospace';
  chart = new Chart(document.getElementById("freezeChart"), {
    type: "line",
    data: { labels, datasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { onClick: null, labels: { color: legend, boxWidth: 22, boxHeight: 8,
        font: { size: 12, weight: "700", family: '"Vesper Libre", Georgia, serif' }, padding: 16,
        filter: (item) => DATA.resorts.some((r) => r.name === item.text) } } },
      scales: {
        x: { ticks: { color: tick, maxTicksLimit: window.innerWidth < 640 ? 6 : 12, font: { size: 11 } }, grid: { color: grid } },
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
        ? `<p class="disc-meta">Corridor call · ${b.provider}</p><p class="briefing-prose">${b.text}</p>`
        : `<p class="briefing-prose" style="color:var(--ink-muted)">No AI briefing in this build — the raw NWS discussions carry the full picture. Set <span style="font-family:var(--mono)">GEMINI_API_KEY</span> in repo secrets to enable the corridor call.</p>`;
    } else {
      const afd = DATA.afds[tab] || {};
      body.innerHTML = afd.text
        ? `<p class="disc-meta">Issued ${afd.issued ?? "unknown"}</p><pre class="afd-pre">${afd.text.replace(/</g, "&lt;")}</pre>`
        : `<p class="briefing-prose" style="color:var(--red)">Discussion unavailable: ${afd.error ?? "unknown error"}</p>`;
    }
  }
  btns.forEach((b) => b.addEventListener("click", () => show(b.dataset.tab)));
  show("briefing");
}

function renderSnotel() {
  const thresh = getPowderThreshold();
  const fmtBest = (b) => (b && b.in != null ? `${b.in}″ <span class="station-id">(${b.year})</span>` : "—");
  const fmtNorm = (depth, avg10) => {
    if (depth == null || !avg10 || avg10 <= 0) return "—";
    const pct = Math.round((depth / avg10) * 100);
    const cls = pct >= 110 ? "pill-good" : pct >= 85 ? "pill-mid" : "pill-low";
    return `<span class="pill ${cls}">${pct}%</span>`;
  };
  const fmtDensity = (s) => {
    const word = snowWord(s.density_pct);
    if (s.slr == null) return word;
    const q = s.slr >= 15 ? "blower" : s.slr <= 9 ? "wet" : "pack";
    return `<span class="crystal-cell"><canvas data-crystal="${q}" width="10" height="10" aria-hidden="true"></canvas><span>${s.slr}:1 ${word}</span></span>`;
  };
  document.getElementById("snotel").innerHTML = DATA.resorts.map((r) => `
    <tr class="group"><td colspan="12" style="color:${resortColor(r.id)}">${r.name}</td></tr>
    ${r.snotel.map((s) => {
      const h = s.history || {};
      const hit = isPowderHit(s.snow_24h_in, s.snow_48h_in, thresh);
      return `
    <tr class="data${hit ? " powder-hit" : ""}">
      <td><strong>${s.label}</strong> <span class="station-id mono">#${s.triplet.split(":")[0]}</span>
        ${s.error ? `<span class="err" style="display:block">Sensor error</span>` : ""}</td>
      <td class="r mono"><strong>${fmt(s.depth_in, "″")}</strong></td>
      <td class="r mono">${fmt(s.swe_in, "″")}</td>
      <td class="r mono">${fmt(s.temp_f, "°F")}</td>
      <td class="r mono"><strong>${fmt(s.snow_24h_in, "″")}</strong></td>
      <td class="r mono"><strong>${fmt(s.snow_48h_in, "″")}</strong></td>
      <td class="r mono">${fmtDensity(s)}</td>
      <td class="r mono">${fmt(h.y1_in, "″")}</td>
      <td class="r mono">${fmt(h.avg_5y_in, "″")}</td>
      <td class="r mono">${fmt(h.avg_10y_in, "″")}</td>
      <td class="r mono">${fmtNorm(s.depth_in, h.avg_10y_in)}</td>
      <td class="r mono">${fmtBest(h.best)}</td>
    </tr>`;
    }).join("")}`).join("");
  document.querySelectorAll("[data-crystal]").forEach((cv) => SPR.drawCrystal(cv, cv.dataset.crystal, 12));
}

function renderAll() {
  renderUpdated(); renderPowderBanner(); renderCards(); renderToggles(); renderChart(); renderTabs(); renderSnotel();
}

document.querySelectorAll("#thresholdBar .btn").forEach((b) => {
  b.addEventListener("click", () => {
    localStorage.setItem("powderThreshold", b.dataset.thresh);
    if (DATA) {
      renderPowderBanner();
      renderCards();
      renderSnotel();
    }
  });
});

SPR.initEmblem(document.getElementById("emblem"), document.getElementById("brandLockup"));
const stopHorse = SPR.startHorse(document.getElementById("horse"));

Promise.all([
  fetch("data/forecast.json").then((r) => r.json()),
  fetch("data/ridges.json").then((r) => r.json()).catch(() => null),
])
  .then(([data, ridges]) => {
    DATA = data;
    RIDGES = ridges;
    stopHorse();
    document.getElementById("loader").hidden = true;
    document.getElementById("content").hidden = false;
    renderAll();
    setInterval(renderUpdated, 60000);
    let rzT = null;
    window.addEventListener("resize", () => {
      clearTimeout(rzT);
      rzT = setTimeout(() => { if (DATA) renderChart(); }, 250);
    });
    SPR.onThemeChange(() => { if (DATA) { renderCards(); renderToggles(); renderChart(); renderSnotel(); } });
  })
  .catch((e) => {
    stopHorse();
    document.getElementById("statusDot").className = "status-dot bad";
    document.getElementById("updated").textContent = "Couldn't load data";
    document.getElementById("updatedSub").textContent = String(e).slice(0, 80);
  });
