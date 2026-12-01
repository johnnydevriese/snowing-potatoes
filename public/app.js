/* Snowing Potatoes — renders data/forecast.json, no build step. */
const RESORT_COLORS = { bogus: "#0E5FA8", soldier: "#0E7C5B", sunvalley: "#C2540A" };
const AVY_BG = { low: "#1E7A46", moderate: "#E5B800", considerable: "#E07B00", high: "#C22E2E", extreme: "#12212F", "no rating": "#8A99A8" };
const FLAG = {
  "all-snow": ["All snow", "#0E7C5B", "#E2F1E9"],
  mixed: ["Mixed rain/snow", "#92600A", "#F8EDDA"],
  rain: ["Rain likely", "#B4232A", "#F8E2E2"],
  none: ["Dry", "#3D5469", "#EDF1F4"],
  unknown: ["Unknown", "#3D5469", "#EDF1F4"],
};

let DATA = null;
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
  if (ft === null || ft === undefined) return "#8A99A8";
  if (ft <= base) return "#0E7C5B";
  if (ft <= summit) return "#92600A";
  return "#B4232A";
}

function maxGust(hours) {
  const gusts = hours.slice(0, 48).map((h) => h.gust_kph).filter((v) => v !== null && v !== undefined);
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
    const avy = Object.entries(r.avalanche || {}).map(([zone, a]) => {
      if (!a || !a.danger) return "";
      const color = AVY_BG[(a.danger || "").toLowerCase()] || "#8A99A8";
      const fgTxt = a.danger.toLowerCase() === "moderate" ? "#12212F" : "#fff";
      return `<a href="${a.link || "#"}" target="_blank" rel="noopener" title="${(a.travel_advice || "").replace(/"/g, "&quot;")}"
        class="inline-block text-[12px] font-bold px-2 py-[3px] rounded-md" style="background:${color};color:${fgTxt}">${zone} · ${a.danger}</a>`;
    }).join("");
    return `
    <article class="surface rounded-xl p-5">
      <div class="flex items-baseline justify-between gap-2">
        <h2 class="font-extrabold text-[19px] tracking-tight">
          <span class="inline-block w-2.5 h-2.5 rounded-full mr-1.5" style="background:${RESORT_COLORS[r.id]}"></span>${r.name}
        </h2>
        <span class="inline-flex items-center gap-1.5 text-[12px] font-bold px-2 py-[3px] rounded-full whitespace-nowrap" style="background:${bg};color:${fg}">
          <span class="w-1.5 h-1.5 rounded-full" style="background:${fg}"></span>${label}
        </span>
      </div>
      <p class="text-[13px] tnum mt-0.5" style="color:#3D5469">Base ${r.base_ft.toLocaleString()}′ · Summit ${r.summit_ft.toLocaleString()}′</p>
      <div class="flex items-end gap-5 mt-3">
        <div>
          <p class="text-[44px] leading-none font-bold tracking-tight tnum font-mono" style="color:${c.snow_24h_in ? "#0E5FA8" : "#12212F"}">${fmt(c.snow_24h_in, "″")}</p>
          <p class="text-[13px] font-semibold mt-1" style="color:#3D5469">new in 24h</p>
        </div>
        <dl class="grid grid-cols-2 gap-x-6 gap-y-2 text-[14px] pb-0.5 tnum ml-auto text-right">
          <div><dt class="text-[12px] font-semibold" style="color:#3D5469">Temp</dt><dd class="font-bold font-mono">${fmt(c.temp_f, "°F")}</dd></div>
          <div><dt class="text-[12px] font-semibold" style="color:#3D5469">Base</dt><dd class="font-bold font-mono">${fmt(c.depth_in, "″")}</dd></div>
          <div><dt class="text-[12px] font-semibold" style="color:#3D5469">48h</dt><dd class="font-bold font-mono">${fmt(c.snow_48h_in, "″")}</dd></div>
          <div><dt class="text-[12px] font-semibold" style="color:#3D5469">Gusts</dt><dd class="font-bold font-mono">${fmt(gust, " mph")}</dd></div>
        </dl>
      </div>
      <div class="mt-3 pt-3 text-[13px] tnum space-y-1" style="border-top:1px solid #EDF1F4">
        <p><span style="color:#3D5469">Snow quality </span><span class="font-bold font-mono">${snowWord(c.density_pct)}</span></p>
        <p><span style="color:#3D5469">Projected 48h </span><span class="font-bold font-mono">${fmt(r.projected_48h.low_in, "″")} – ${fmt(r.projected_48h.high_in, "″")}</span></p>
        <p><span style="color:#3D5469">Freezing level </span>
          <span class="font-bold font-mono" style="color:${freezeColor(h.freeze_48h_min_ft, r.base_ft, r.summit_ft)}">${h.freeze_48h_min_ft?.toLocaleString() ?? "—"}</span><span style="color:#3D5469"> – </span><span class="font-bold font-mono" style="color:${freezeColor(h.freeze_48h_max_ft, r.base_ft, r.summit_ft)}">${h.freeze_48h_max_ft?.toLocaleString() ?? "—"}′</span></p>
      </div>
      ${avy ? `<div class="mt-3 flex flex-wrap gap-1.5">${avy}</div>` : ""}
    </article>`;
  }).join("");
}

function renderToggles() {
  const el = document.getElementById("chart-toggles");
  el.innerHTML = DATA.resorts.map((r) => `
    <button data-resort="${r.id}" aria-pressed="${activeResorts.has(r.id)}"
      class="chip inline-flex items-center gap-1.5 text-[13px] font-bold px-3 py-1.5 rounded-full border" style="border-color:#DCE4EB;background:#fff">
      <span class="dot w-2 h-2 rounded-full" style="background:${RESORT_COLORS[r.id]}"></span>${r.name.split(" ")[0]}
    </button>`).join("");
  el.querySelectorAll("button").forEach((btn) => btn.addEventListener("click", () => {
    const id = btn.dataset.resort;
    if (activeResorts.has(id) && activeResorts.size === 1) return; // keep at least one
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
      type: "bar", backgroundColor: col + "2E", hoverBackgroundColor: col + "55",
      borderWidth: 0, yAxisID: "y1", barPercentage: 0.9, categoryPercentage: 0.9,
    });
  }
  if (chart) chart.destroy();
  Chart.defaults.font.family = '"IBM Plex Mono", ui-monospace, Menlo, monospace';
  chart = new Chart(document.getElementById("freezeChart"), {
    type: "line",
    data: { labels, datasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { onClick: null, labels: { color: "#12212F", boxWidth: 22, boxHeight: 8, font: { size: 12, weight: "700", family: '"IBM Plex Sans", sans-serif' }, padding: 16,
        filter: (item) => DATA.resorts.some((r) => r.name === item.text) } } },
      scales: {
        x: { ticks: { color: "#3D5469", maxTicksLimit: window.innerWidth < 640 ? 6 : 12, font: { size: 11 } }, grid: { color: "#EDF1F4" } },
        y: { title: { display: true, text: "feet", color: "#3D5469", font: { size: 11, weight: "700" } },
             ticks: { color: "#12212F", font: { size: 11 } }, grid: { color: "#E6ECF1" } },
        y1: { position: "right", title: { display: true, text: "mm", color: "#3D5469", font: { size: 11, weight: "700" } },
              ticks: { color: "#8A99A8", font: { size: 11 } }, grid: { display: false }, suggestedMax: 2 },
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
        ? `<p class="text-[12px] font-semibold mb-1" style="color:#3D5469">Corridor call · ${b.provider}</p><div class="whitespace-pre-wrap">${b.text}</div>`
        : `<p style="color:#3D5469">No AI briefing in this build — the raw NWS discussions carry the full picture. Set <code>GEMINI_API_KEY</code> in repo secrets to enable the corridor call.</p>`;
    } else {
      const afd = DATA.afds[tab] || {};
      body.innerHTML = afd.text
        ? `<p class="text-[12px] font-semibold mb-1" style="color:#3D5469">Issued ${afd.issued ?? "unknown"}</p><pre class="afd text-[13px] leading-relaxed font-mono">${afd.text.replace(/</g, "&lt;")}</pre>`
        : `<p class="font-semibold" style="color:#B4232A">Discussion unavailable: ${afd.error ?? "unknown error"}</p>`;
    }
  }
  btns.forEach((b) => b.addEventListener("click", () => show(b.dataset.tab)));
  show("briefing");
}

function renderSnotel() {
  document.getElementById("snotel").innerHTML = DATA.resorts.map((r) => `
    <tr><td colspan="6" class="!pt-3 !pb-1 text-[12px] font-extrabold tracking-wide" style="color:${RESORT_COLORS[r.id]}">${r.name}</td></tr>
    ${r.snotel.map((s) => `
    <tr class="font-medium">
      <td><span class="font-bold">${s.label}</span> <span class="text-[12px]" style="color:#3D5469">#${s.triplet.split(":")[0]}</span>
        ${s.error ? `<span class="block text-[12px] font-semibold" style="color:#B4232A">Sensor error</span>` : ""}</td>
      <td class="text-right font-bold">${fmt(s.depth_in, "″")}</td>
      <td class="text-right">${fmt(s.temp_f, "°F")}</td>
      <td class="text-right font-bold" style="color:${s.snow_24h_in ? "#0E5FA8" : "#12212F"}">${fmt(s.snow_24h_in, "″")}</td>
      <td class="text-right font-bold">${fmt(s.snow_48h_in, "″")}</td>
      <td class="text-right">${snowWord(s.density_pct)}</td>
    </tr>`).join("")}`).join("");
}

fetch("data/forecast.json")
  .then((r) => r.json())
  .then((data) => {
    DATA = data;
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
