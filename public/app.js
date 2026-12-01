/* Snowing Potatoes — renders data/forecast.json + data/ridges.json, no build step. */
const RESORT_COLORS = { bogus: "#38bdf8", soldier: "#34d399", sunvalley: "#fb923c" };
const AVY_BG = { low: "#1E7A46", moderate: "#E5B800", considerable: "#E07B00", high: "#C22E2E", extreme: "#0b0d11", "no rating": "#5B6B7F" };
const FLAG = {
  "all-snow": ["All snow", "#34d399", "rgba(52,211,153,0.12)"],
  mixed: ["Mixed rain/snow", "#fbbf24", "rgba(251,191,36,0.12)"],
  rain: ["Rain likely", "#f87171", "rgba(248,113,113,0.12)"],
  none: ["Dry", "#9AA8BC", "rgba(148,163,184,0.12)"],
  unknown: ["Unknown", "#9AA8BC", "rgba(148,163,184,0.12)"],
};
/* Shared SVG elevation scale so all three cards are visually comparable. */
const RIDGE_LO = 5000, RIDGE_HI = 9500;

let DATA = null;
let RIDGES = null;
let chart = null;
const activeResorts = new Set(["bogus", "soldier", "sunvalley"]);

const fmt = (v, suffix = "") => (v === null || v === undefined ? "—" : `${v}${suffix}`);

function snowWord(pct) {
  if (pct === null || pct === undefined) return "—";
  if (pct < 8) return `${pct}% · Blower`;
  if (pct <= 11) return `${pct}% · Light`;
  if (pct <= 14) return `${pct}% · Dense`;
  return `${pct}% · Concrete`;
}

function freezeColor(ft, base, summit) {
  if (ft === null || ft === undefined) return "#5B6B7F";
  if (ft <= base) return "#34d399";
  if (ft <= summit) return "#fbbf24";
  return "#f87171";
}

/* Freezing-line overlay color: cyan all-snow / amber split / coral summit rain. */
function flColor(fl, base, summit) {
  if (fl <= base + 200) return "#38bdf8";
  if (fl >= summit - 300) return "#f87171";
  return "#fbbf24";
}

function currentFreeze(hours) {
  for (const h of (hours || []).slice(0, 12)) {
    if (h.freeze_ft !== null && h.freeze_ft !== undefined) return h.freeze_ft;
  }
  return null;
}

function maxGust(hours) {
  const gusts = (hours || []).slice(0, 48).map((h) => h.gust_kph).filter((v) => v !== null && v !== undefined);
  if (!gusts.length) return null;
  return Math.round(Math.max(...gusts) * 0.621371);
}

function relTime(iso) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.floor(mins / 60);
  return h === 1 ? "1 hr ago" : `${h} hrs ago`;
}

/* Stylized fallback profiles (used only if ridges.json fails to load). */
function syntheticProfile(id, base, summit) {
  const out = [];
  for (let i = 0; i < 25; i++) {
    const t = i / 24;
    let e;
    if (id === "bogus") {
      e = base + (summit - base) * Math.pow(t, 1.1) + 230 * Math.exp(-Math.pow((t - 0.58) / 0.12, 2));
      e = Math.min(e, summit + 30);
    } else if (id === "soldier") {
      e = base + (summit - base) * Math.pow(t, 0.7);
    } else {
      e = base + (summit - base) * Math.pow(t, 1.12);
    }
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
    const y = Y(elev);
    return `<line x1="${W - R + 2}" y1="${y}" x2="${W - R + 9}" y2="${y}" stroke="rgba(255,255,255,0.35)" stroke-width="1"/>` +
      `<text x="${W - R + 13}" y="${(y + 3).toFixed(1)}" font-size="9.5" fill="#7C8DA3" font-family="JetBrains Mono,monospace">${elev.toLocaleString()}'</text>`;
  };

  let overlay = "";
  if (freezeFt !== null) {
    const yFl = T + (1 - (Math.min(RIDGE_HI, Math.max(RIDGE_LO, freezeFt)) - RIDGE_LO) / (RIDGE_HI - RIDGE_LO)) * ph;
    const col = flColor(freezeFt, r.base_ft, r.summit_ft);
    const label = `FL ${Math.round(freezeFt).toLocaleString()}'`;
    const pillW = label.length * 6.4 + 14, pillH = 17;
    const px = L + pw - pillW - 4, py = Math.min(Math.max(yFl - pillH / 2, T), T + ph - pillH);
    overlay =
      `<rect x="${L}" y="${T}" width="${pw}" height="${Math.max(0, yFl - T).toFixed(1)}" fill="rgba(186,230,253,0.13)" clip-path="url(#ridge-c-${r.id})"/>` +
      `<line x1="${L}" y1="${yFl.toFixed(1)}" x2="${L + pw}" y2="${yFl.toFixed(1)}" stroke="${col}" stroke-width="1.5" stroke-dasharray="5 4" opacity="0.95"/>` +
      `<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${pillW.toFixed(1)}" height="${pillH}" rx="8" fill="rgba(11,13,17,0.88)" stroke="${col}" stroke-width="1"/>` +
      `<text x="${(px + 7).toFixed(1)}" y="${(py + 12).toFixed(1)}" font-size="9.5" font-weight="600" fill="${col}" font-family="JetBrains Mono,monospace">${label}</text>`;
  }

  return `<svg viewBox="0 0 ${W} ${H}" class="w-full h-auto mt-3" role="img" aria-label="${r.name} elevation profile">
    <defs>
      <linearGradient id="ridge-g-${r.id}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="rgba(226,232,240,0.30)"/>
        <stop offset="1" stop-color="rgba(100,116,139,0.10)"/>
      </linearGradient>
      <clipPath id="ridge-c-${r.id}"><path d="${fill}"/></clipPath>
    </defs>
    <path d="${fill}" fill="url(#ridge-g-${r.id})"/>
    ${overlay}
    <path d="${ridge}" fill="none" stroke="rgba(248,250,252,0.75)" stroke-width="1.25" stroke-linejoin="round"/>
    ${tick(r.summit_ft)}${tick(r.base_ft)}
  </svg>`;
}

function renderUpdated() {
  const dt = new Date(DATA.generated_at_utc);
  document.getElementById("updated").textContent = "Updated " + relTime(DATA.generated_at_utc);
  document.getElementById("updated-sub").textContent =
    dt.toLocaleString("en-US", { timeZone: "America/Boise", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " MT";
}

function renderCards() {
  document.getElementById("cards").innerHTML = DATA.resorts.map((r) => {
    const c = r.current, h = r.hrrr;
    const [label, fg, bg] = FLAG[r.precip_flag.level] || FLAG.unknown;
    const gust = maxGust(h.hours || []);
    const fl = currentFreeze(h.hours || []);
    const samples = (RIDGES && RIDGES[r.id] && RIDGES[r.id].samples) || syntheticProfile(r.id, r.base_ft, r.summit_ft);
    const avy = Object.entries(r.avalanche || {}).map(([zone, a]) => {
      if (!a || !a.danger) return "";
      const color = AVY_BG[(a.danger || "").toLowerCase()] || "#5B6B7F";
      const fgTxt = ["moderate", "considerable"].includes((a.danger || "").toLowerCase()) ? "#0b0d11" : "#fff";
      const border = (a.danger || "").toLowerCase() === "extreme" ? "border:1px solid rgba(255,255,255,0.4);" : "";
      return `<a href="${a.link || "#"}" target="_blank" rel="noopener" title="${(a.travel_advice || "").replace(/"/g, "&quot;")}"
        class="inline-block text-[12px] font-semibold px-2 py-[3px] rounded-md whitespace-nowrap" style="background:${color};color:${fgTxt};${border}">${zone} · ${a.danger}</a>`;
    }).join("");
    return `
    <article class="glass rounded-2xl p-5">
      <div class="flex items-baseline justify-between gap-2">
        <h2 class="font-serif text-[26px] tracking-tight">
          <span class="inline-block w-2.5 h-2.5 rounded-full mr-2" style="background:${RESORT_COLORS[r.id]}"></span>${r.name}
        </h2>
        <span class="inline-flex items-center gap-1.5 text-[12px] font-semibold px-2 py-[3px] rounded-full whitespace-nowrap" style="background:${bg};color:${fg}">
          <span class="w-1.5 h-1.5 rounded-full" style="background:${fg}"></span>${label}
        </span>
      </div>
      <p class="text-[12px] tnum mt-0.5 font-mono" style="color:#9AA8BC">Base ${r.base_ft.toLocaleString()}′ · Summit ${r.summit_ft.toLocaleString()}′</p>
      ${ridgeSVG(r, samples, fl)}
      <div class="flex items-end gap-5 mt-3">
        <div>
          <p class="text-[44px] leading-none font-semibold tracking-tight tnum font-mono" style="color:${c.snow_24h_in ? "#38bdf8" : "#EDF1F6"}">${fmt(c.snow_24h_in, "″")}</p>
          <p class="text-[13px] font-medium mt-1" style="color:#9AA8BC">new in 24h</p>
        </div>
        <dl class="grid grid-cols-2 gap-x-6 gap-y-2 text-[14px] pb-0.5 tnum ml-auto text-right">
          <div><dt class="text-[12px] font-medium" style="color:#9AA8BC">Temp</dt><dd class="font-semibold font-mono">${fmt(c.temp_f, "°F")}</dd></div>
          <div><dt class="text-[12px] font-medium" style="color:#9AA8BC">Base</dt><dd class="font-semibold font-mono">${fmt(c.depth_in, "″")}</dd></div>
          <div><dt class="text-[12px] font-medium" style="color:#9AA8BC">48h</dt><dd class="font-semibold font-mono">${fmt(c.snow_48h_in, "″")}</dd></div>
          <div><dt class="text-[12px] font-medium" style="color:#9AA8BC">Gusts</dt><dd class="font-semibold font-mono">${fmt(gust, " mph")}</dd></div>
        </dl>
      </div>
      <div class="mt-3 pt-3 text-[13px] tnum space-y-1" style="border-top:1px solid rgba(255,255,255,0.08)">
        <p><span style="color:#9AA8BC">Snow quality </span><span class="font-semibold font-mono">${snowWord(c.density_pct)}</span></p>
        <p><span style="color:#9AA8BC">Projected 48h </span><span class="font-semibold font-mono">${fmt(r.projected_48h.low_in, "″")} – ${fmt(r.projected_48h.high_in, "″")}</span></p>
        <p><span style="color:#9AA8BC">Freezing level </span>
          <span class="font-semibold font-mono" style="color:${freezeColor(h.freeze_48h_min_ft, r.base_ft, r.summit_ft)}">${h.freeze_48h_min_ft?.toLocaleString() ?? "—"}</span><span style="color:#9AA8BC"> – </span><span class="font-semibold font-mono" style="color:${freezeColor(h.freeze_48h_max_ft, r.base_ft, r.summit_ft)}">${h.freeze_48h_max_ft?.toLocaleString() ?? "—"}′</span></p>
      </div>
      ${avy ? `<div class="mt-3 flex flex-wrap gap-1.5">${avy}</div>` : ""}
    </article>`;
  }).join("");
}

function renderToggles() {
  const el = document.getElementById("chart-toggles");
  el.innerHTML = DATA.resorts.map((r) => `
    <button data-resort="${r.id}" aria-pressed="${activeResorts.has(r.id)}"
      class="chip inline-flex items-center gap-1.5 text-[13px] font-semibold px-3 py-1.5 rounded-full border">
      <span class="dot w-2 h-2 rounded-full" style="background:${RESORT_COLORS[r.id]}"></span>${r.name.split(" ")[0]}
    </button>`).join("");
  el.querySelectorAll("button").forEach((btn) => btn.addEventListener("click", () => {
    const id = btn.dataset.resort;
    if (activeResorts.has(id) && activeResorts.size === 1) return;
    activeResorts.has(id) ? activeResorts.delete(id) : activeResorts.add(id);
    btn.setAttribute("aria-pressed", activeResorts.has(id));
    renderChart();
  }));
}

function renderChart() {
  const shown = DATA.resorts.filter((r) => activeResorts.has(r.id));
  const ref = shown[0] || DATA.resorts[0];
  const labels = ref.hrrr.hours.map((h) => (h.t.length > 13 ? h.t.slice(5, 13).replace("T", " ") : h.t));
  const datasets = [];
  for (const r of shown) {
    const col = RESORT_COLORS[r.id];
    datasets.push({
      label: r.name, data: r.hrrr.hours.map((h) => h.freeze_ft),
      borderColor: col, borderWidth: 2.5, pointRadius: 0, tension: 0.25, yAxisID: "y",
    });
    datasets.push({
      label: `${r.name} base`, data: labels.map(() => r.base_ft),
      borderColor: col, borderDash: [3, 4], borderWidth: 1.25, pointRadius: 0, yAxisID: "y",
    });
    datasets.push({
      label: `${r.name} summit`, data: labels.map(() => r.summit_ft),
      borderColor: col, borderDash: [9, 4], borderWidth: 1.25, pointRadius: 0, yAxisID: "y",
    });
    datasets.push({
      label: `${r.name} precip`, data: r.hrrr.hours.map((h) => h.precip_mm),
      type: "bar", backgroundColor: "rgba(148,163,184,0.28)", hoverBackgroundColor: "rgba(148,163,184,0.5)",
      borderWidth: 0, yAxisID: "y1", barPercentage: 0.9, categoryPercentage: 0.9,
    });
  }
  if (chart) chart.destroy();
  Chart.defaults.font.family = '"JetBrains Mono", ui-monospace, Menlo, monospace';
  chart = new Chart(document.getElementById("freezeChart"), {
    type: "line",
    data: { labels, datasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { onClick: null, labels: { color: "#EDF1F6", boxWidth: 22, boxHeight: 8,
        font: { size: 12, weight: "600", family: "Inter, sans-serif" }, padding: 16,
        filter: (item) => DATA.resorts.some((r) => r.name === item.text) } } },
      scales: {
        x: { ticks: { color: "#7C8DA3", maxTicksLimit: window.innerWidth < 640 ? 6 : 12, font: { size: 11 } }, grid: { color: "rgba(255,255,255,0.05)" } },
        y: { title: { display: true, text: "feet", color: "#7C8DA3", font: { size: 11, weight: "600" } },
             ticks: { color: "#9AA8BC", font: { size: 11 } }, grid: { color: "rgba(255,255,255,0.05)" } },
        y1: { position: "right", title: { display: true, text: "mm", color: "#7C8DA3", font: { size: 11, weight: "600" } },
              ticks: { color: "#5B6B7F", font: { size: 11 } }, grid: { display: false }, suggestedMax: 2 },
      },
    },
  });
}

function renderTabs() {
  const btns = document.querySelectorAll("#tabs button");
  const body = document.getElementById("tab-body");
  function show(tab) {
    btns.forEach((b) => b.setAttribute("aria-pressed", b.dataset.tab === tab));
    if (tab === "briefing") {
      const b = DATA.briefing;
      body.innerHTML = b
        ? `<p class="text-[12px] font-medium font-mono mb-2" style="color:#7C8DA3">Corridor call · ${b.provider}</p><div class="briefing-prose font-serif text-[17px]" style="color:#EDF1F6">${b.text}</div>`
        : `<p style="color:#9AA8BC">No AI briefing in this build — the raw NWS discussions carry the full picture. Set <code class="font-mono">GEMINI_API_KEY</code> in repo secrets to enable the corridor call.</p>`;
    } else {
      const afd = DATA.afds[tab] || {};
      body.innerHTML = afd.text
        ? `<p class="text-[12px] font-medium font-mono mb-2" style="color:#7C8DA3">Issued ${afd.issued ?? "unknown"}</p><pre class="afd text-[13px] leading-relaxed font-mono" style="color:#C7D2E0">${afd.text.replace(/</g, "&lt;")}</pre>`
        : `<p class="font-semibold" style="color:#f87171">Discussion unavailable: ${afd.error ?? "unknown error"}</p>`;
    }
  }
  btns.forEach((b) => b.addEventListener("click", () => show(b.dataset.tab)));
  show("briefing");
}

function renderSnotel() {
  document.getElementById("snotel").innerHTML = DATA.resorts.map((r) => `
    <tr><td colspan="6" class="!pt-3 !pb-1 text-[12px] font-sans font-bold tracking-wide" style="color:${RESORT_COLORS[r.id]}">${r.name}</td></tr>
    ${r.snotel.map((s) => `
    <tr class="data font-medium">
      <td><span class="font-semibold" style="color:#EDF1F6">${s.label}</span> <span class="text-[12px]" style="color:#7C8DA3">#${s.triplet.split(":")[0]}</span>
        ${s.error ? `<span class="block text-[12px] font-semibold" style="color:#f87171">Sensor error</span>` : ""}</td>
      <td class="text-right font-semibold" style="color:#EDF1F6">${fmt(s.depth_in, "″")}</td>
      <td class="text-right" style="color:#C7D2E0">${fmt(s.temp_f, "°F")}</td>
      <td class="text-right font-semibold" style="color:${s.snow_24h_in ? "#38bdf8" : "#EDF1F6"}">${fmt(s.snow_24h_in, "″")}</td>
      <td class="text-right font-semibold" style="color:#EDF1F6">${fmt(s.snow_48h_in, "″")}</td>
      <td class="text-right" style="color:#C7D2E0">${snowWord(s.density_pct)}</td>
    </tr>`).join("")}`).join("");
}

Promise.all([
  fetch("data/forecast.json").then((r) => r.json()),
  fetch("data/ridges.json").then((r) => r.json()).catch(() => null),
])
  .then(([data, ridges]) => {
    DATA = data;
    RIDGES = ridges;
    renderUpdated(); renderCards(); renderToggles(); renderChart(); renderTabs(); renderSnotel();
    setInterval(renderUpdated, 60000);
    let rzT = null;
    window.addEventListener("resize", () => {
      clearTimeout(rzT);
      rzT = setTimeout(() => { if (DATA) renderChart(); }, 250);
    });
  })
  .catch((e) => {
    document.getElementById("updated").textContent = "Couldn't load data";
    document.getElementById("updated-sub").textContent = String(e);
  });
