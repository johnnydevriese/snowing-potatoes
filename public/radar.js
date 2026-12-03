/* Snowing Potatoes — Storm scope. RainViewer NEXRAD loop + resort pins on a dark Leaflet map.
   Free, keyless, client-side: https://www.rainviewer.com/api.html */
(function () {
  "use strict";

  const RV_API = "https://api.rainviewer.com/public/weather-maps.json";
  const RV_STYLE = "2/1_1"; // color scheme 2, smoothed + snow colors on
  const FRAME_MS = 850;
  const REFRESH_MS = 5 * 60 * 1000;
  const LAYER_OPACITY = 0.65;

  const REDUCED = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const $ = (id) => document.getElementById(id);

  const ICON_PAUSE = '<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="1" y="1" width="3.4" height="10" rx="1"/><rect x="7.6" y="1" width="3.4" height="10" rx="1"/></svg>';
  const ICON_PLAY = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 1.3v9.4c0 .8.9 1.3 1.6.9l7-4.7c.6-.4.6-1.4 0-1.8l-7-4.7c-.7-.4-1.6.1-1.6.9z"/></svg>';

  let map = null, resorts = [];
  let host = "", frames = [], pastCount = 0, layers = [];
  let idx = 0, timer = null, playing = false, built = false, everPlayed = false;

  function boiseClock(ts) {
    try {
      return new Date(ts * 1000)
        .toLocaleString("en-US", { timeZone: "America/Boise", weekday: "short", hour: "numeric", minute: "2-digit", hour12: false })
        .replace(",", "").toUpperCase();
    } catch (e) { return ""; }
  }

  function offsetLabel(i) {
    if (!frames.length || pastCount < 1) return "";
    const mins = Math.round((frames[i].time - frames[pastCount - 1].time) / 60);
    if (mins === 0) return "LATEST";
    return mins > 0 ? `+${mins} MIN` : `${mins} MIN`;
  }

  function setLive(txt, on) {
    $("storm-live-txt").textContent = txt;
    $("storm-live").classList.toggle("playing", !!on);
  }

  function setPlayIcon() {
    const btn = $("storm-play");
    btn.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
    btn.setAttribute("aria-label", playing ? "Pause radar loop" : "Play radar loop");
  }

  function show(i) {
    if (!frames.length) return;
    idx = (i + frames.length) % frames.length;
    layers.forEach((l, k) => l.setOpacity(k === idx ? LAYER_OPACITY : 0));
    $("storm-scrub").value = String(idx);
    $("storm-clock").innerHTML =
      `${boiseClock(frames[idx].time)} MT <span class="off">· ${offsetLabel(idx)}</span>`;
  }

  function step() { show(idx + 1); }

  function play() {
    if (playing || !frames.length) return;
    playing = true;
    everPlayed = true;
    timer = setInterval(step, FRAME_MS);
    setPlayIcon();
    setLive("LIVE", true);
  }

  function pause(held) {
    if (!playing) return;
    playing = false;
    clearInterval(timer);
    timer = null;
    setPlayIcon();
    if (held !== false) setLive("HELD", false);
  }

  function clearLayers() {
    layers.forEach((l) => { try { map.removeLayer(l); } catch (e) {} });
    layers = [];
  }

  function buildLayers() {
    clearLayers();
    layers = frames.map((f) =>
      L.tileLayer(`${host}${f.path}/256/{z}/{x}/{y}/${RV_STYLE}.png`, {
        tileSize: 256, opacity: 0, zIndex: 10, maxNativeZoom: 10, maxZoom: 11,
      }).addTo(map));
    $("storm-scrub").max = String(Math.max(0, frames.length - 1));
  }

  async function loadFrames() {
    const res = await fetch(RV_API);
    if (!res.ok) throw new Error(`RainViewer ${res.status}`);
    const j = await res.json();
    const past = ((j.radar && j.radar.past) || []).slice(-12);
    const nowcast = ((j.radar && j.radar.nowcast) || []).slice(0, 3);
    if (!past.length && !nowcast.length) throw new Error("no frames");
    host = j.host || "https://tilecache.rainviewer.com";
    frames = past.concat(nowcast);
    pastCount = past.length;
    buildLayers();
    $("storm-fallback").hidden = true;
    document.querySelector(".storm-ctl").style.display = "";
    idx = REDUCED || everPlayed ? pastCount - 1 : 0;
    show(idx);
    if (!REDUCED) play(); else { setLive("HELD", false); setPlayIcon(); }
  }

  async function refresh() {
    try { await loadFrames(); }
    catch (e) { /* keep current loop; next refresh retries */ }
  }

  function showFallback() {
    $("storm-fallback").hidden = false;
    document.querySelector(".storm-ctl").style.display = "none";
    setLive("OFFLINE", false);
  }

  function pinTag(r) {
    const s24 = r.current && r.current.snow_24h_in;
    const short = (typeof SHORT_NAME !== "undefined" && SHORT_NAME[r.id]) || r.name.split(" ")[0];
    return `${short} ${s24 === null || s24 === undefined ? "—" : s24 + "″"}`;
  }

  function pinColor(id) {
    return (typeof resortColor === "function" ? resortColor(id) : "#a1a1aa");
  }

  function buildMap() {
    map = L.map("storm-map", {
      zoomControl: true, scrollWheelZoom: false, minZoom: 5, maxZoom: 11,
    });
    map.attributionControl.setPrefix(false);
    const esriAttr = 'Radar <a href="https://www.rainviewer.com/" target="_blank" rel="noopener">RainViewer</a> · Basemap <a href="https://www.esri.com/" target="_blank" rel="noopener">Esri</a>, <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OSM</a>';
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 19, attribution: esriAttr,
    }).addTo(map);
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 19, zIndex: 20, // labels stay crisp above the precip loop (z10)
    }).addTo(map);

    resorts.forEach((r) => {
      const icon = L.divIcon({
        className: "",
        html: `<div class="rs-pin" data-rs="${r.id}"><div class="rs-dot" style="--rc:${pinColor(r.id)}"></div><div class="rs-tag">${pinTag(r)}</div></div>`,
        iconSize: [0, 0],
      });
      L.marker([r.lat, r.lon], { icon, title: r.name, keyboard: true })
        .addTo(map)
        .on("click", () => {
          if (window.selectResortFromRadar) window.selectResortFromRadar(r.id);
        });
    });
    map.fitBounds(L.latLngBounds(resorts.map((r) => [r.lat, r.lon])).pad(0.45));
  }

  function syncSelection(sel, activeId) {
    document.querySelectorAll(".rs-pin").forEach((el) => {
      el.classList.toggle("rs-active", el.dataset.rs === activeId);
    });
  }

  function init(rs) {
    if (built) return;
    built = true;
    resorts = rs || [];
    setPlayIcon();
    if (typeof L === "undefined" || !resorts.length) {
      $("storm-map").style.display = "none";
      document.querySelector(".storm-ctl").style.display = "none";
      const fb = $("storm-fallback");
      fb.innerHTML = "MAP UNAVAILABLE OFFLINE";
      fb.hidden = false;
      setLive("OFFLINE", false);
      return;
    }
    buildMap();
    if (window.__radarActiveId) syncSelection(null, window.__radarActiveId);

    $("storm-play").addEventListener("click", () => (playing ? pause() : play()));
    $("storm-scrub").addEventListener("input", (e) => { pause(false); show(+e.target.value); setLive("HELD", false); });
    $("storm-retry").addEventListener("click", () => { setLive("ACQUIRING", false); loadFrames().catch(showFallback); });
    let resumeOnVisible = false;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) { resumeOnVisible = playing; pause(false); }
      else if (resumeOnVisible && !REDUCED && frames.length) { resumeOnVisible = false; play(); }
    });

    setLive("ACQUIRING", false);
    loadFrames()
      .catch(showFallback)
      .then(() => { setInterval(refresh, REFRESH_MS); });
  }

  window.initStormScope = init;
  window.syncRadarSelection = function (sel, activeId) {
    window.__radarActiveId = activeId;
    if (built && map) syncSelection(sel, activeId);
  };
})();
