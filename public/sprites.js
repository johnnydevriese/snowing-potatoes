/* Saddle-Shop pixel-art sprites: Trail Boss emblem, galloping horse loader, campfire meter. */
window.SaddleSprites = (() => {
  "use strict";

  const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const DARK_Q = matchMedia("(prefers-color-scheme: dark)");
  const isDark = () => DARK_Q.matches;
  const onThemeChange = (fn) => DARK_Q.addEventListener("change", fn);

  function setupCanvas(canvas, cols, rows, cssSize) {
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const pitch = cssSize / cols;
    canvas.style.width = cssSize + "px";
    canvas.style.height = (cssSize * rows) / cols + "px";
    canvas.width = Math.round(cols * pitch * dpr);
    canvas.height = Math.round(rows * pitch * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    return { ctx, pitch };
  }

  function drawCells(canvas, rows, colorFor, pitch, dotScale = 1) {
    const { ctx } = setupCanvas(canvas, rows[0].length, rows.length, parseFloat(canvas.style.width) || canvas.clientWidth || 32);
    const dot = pitch * dotScale;
    const off = (pitch - dot) / 2;
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        const c = colorFor(row[x], x, y);
        if (!c || row[x] === "." || row[x] === " ") continue;
        ctx.fillStyle = c;
        ctx.fillRect(x * pitch + off, y * pitch + off, dot, dot);
      }
    });
    return pitch;
  }

  /* ---------------- Trail Boss emblem (16x16) ---------------- */
  const PALETTE_LIGHT = { O: "#362924", S: "#8c6b4f", T: "#cfa87a", M: "#694d38", B: "#d4a23a", G: "#f6e098", R: "#c1493a", D: "#8a3327", K: "#dec5a3", W: "#b89572", V: "#54443d", C: "#735c4f" };
  const PALETTE_DARK = { O: "#17110e", S: "#b08968", T: "#e4c398", M: "#826148", B: "#e2b65a", G: "#fcecb0", R: "#da6858", D: "#9e4033", K: "#dec5a3", W: "#b89572", V: "#624f45", C: "#866e60" };
  const BASE_FRAME = [
    "................",
    ".....OO..OO.....",
    "....OTSOOTSO....",
    "....OTSSSSMO....",
    "....OSSSSMMO....",
    ".OO.OBBGGBBO.OO.",
    "OTSOOSSSSMMOOTMO",
    ".OTTTTTTTTTTTMO.",
    "..OOOOOOOOOOOO..",
    "....OOOOOOOO....",
    "....OOKKKWOO....",
    "....OORRRROO....",
    "..OOCRRDDRRCOO..",
    ".OCVVOORROOVVVO.",
    ".OVVBVOOOOOVVVO.",
    "..OOOOOOOOOOOO..",
  ];
  const glint = (base, edits) => base.map((row, i) => (edits[i] !== undefined ? edits[i] : row));
  const GLINT_L = glint(BASE_FRAME, { 5: ".OO.OGGBBBBO.OO.", 14: ".OVVGVOOOOOVVVO." });
  const GLINT_R = glint(BASE_FRAME, { 5: ".OO.OBBBBGGO.OO." });
  const EMBLEM_FRAMES = [BASE_FRAME, GLINT_L, BASE_FRAME, GLINT_R];

  function drawEmblem(canvas, frame = 0) {
    const pal = isDark() ? PALETTE_DARK : PALETTE_LIGHT;
    canvas.style.width = "40px";
    drawCells(canvas, EMBLEM_FRAMES[frame], (ch) => pal[ch], 40 / 16, 1);
  }

  function initEmblem(canvas, lockupEl) {
    drawEmblem(canvas, 0);
    onThemeChange(() => drawEmblem(canvas, 0));
    if (REDUCED || !lockupEl) return;
    let timer = null;
    lockupEl.addEventListener("mouseenter", () => {
      if (timer) return;
      let i = 0;
      timer = setInterval(() => {
        i++;
        if (i >= EMBLEM_FRAMES.length) {
          clearInterval(timer);
          timer = null;
          drawEmblem(canvas, 0);
        } else {
          drawEmblem(canvas, i);
        }
      }, 115);
    });
  }

  /* ---------------- Galloping horse loader ---------------- */
  const HORSE_BODY = [
    "             X X",
    "            XXXX",
    "           XXXXXX",
    " XX       XXXX XXX",
    "X  XXXXXXXXXXX",
    "X XXXXXXXXXXXX",
    "  XXXXXXXXXXXX",
    "   XXXXXXXXXX",
  ];
  const HORSE_STRIDE = [
    { lift: 1, legs: ["   XX      XX", "  XX        XX", " XX          XX", " X             X"] },
    { lift: 0, legs: ["    XX     XX", "    X X    X X", "    X  X    X X", "    X"] },
    { lift: 0, legs: ["   XX      XX", "   X X     X X", "   X X     X  X", "  X   X    X"] },
    { lift: 0, legs: ["   XX     XX", "  XX      XX", " X X     XX", "         XX"] },
    { lift: 1, legs: ["    XX    XX", "     XX  XX", "     X   X", ""] },
    { lift: 1, legs: ["    XX     XX", "    X X    X X", "     X X    X", ""] },
  ];
  const HORSE_W = 18, HORSE_H = 14;

  function horseFrame(pose, step) {
    const grid = Array.from({ length: HORSE_H }, () => Array(HORSE_W).fill("."));
    const blit = (rows, top) => rows.forEach((row, y) => {
      for (let x = 0; x < Math.min(HORSE_W, row.length); x++) {
        if (row[x] === "X" && top + y < HORSE_H - 1) grid[top + y][x] = "X";
      }
    });
    const off = pose.lift ? 0 : 1;
    blit(HORSE_BODY, off);
    blit(pose.legs, off + HORSE_BODY.length);
    for (let x = 0; x < HORSE_W; x++) {
      if ((x + step) % 6 < 3) grid[HORSE_H - 1][x] = "X";
    }
    return grid.map((r) => r.join(""));
  }

  function startHorse(canvas, cssWidth = 72) {
    const color = () => getComputedStyle(canvas).color;
    let frame = 0;
    const paint = () => {
      canvas.style.width = cssWidth + "px";
      const rows = horseFrame(HORSE_STRIDE[frame % HORSE_STRIDE.length], frame);
      drawCells(canvas, rows, (ch) => (ch === "X" ? color() : null), cssWidth / HORSE_W, 0.8);
    };
    paint();
    if (REDUCED) return () => {};
    const t = setInterval(() => { frame++; paint(); }, 90);
    return () => clearInterval(t);
  }

  /* ---------------- Campfire intensity meter (12x12) ---------------- */
  const EMPTY_14 = Array(14).fill("..............");
  const snowGrid = (pts) => {
    const g = EMPTY_14.map((r) => r.split(""));
    for (const [x, y, ch] of pts) {
      if (g[y] && g[y][x] !== undefined) g[y][x] = ch;
    }
    return g.map((r) => r.join(""));
  };
  const CAMPFIRE_FRAMES = {
    off: [EMPTY_14],
    low: [
      snowGrid([[3, 3, "S"], [10, 8, "S"]]),
      snowGrid([[3, 4, "S"], [10, 9, "S"]]),
    ],
    medium: [
      snowGrid([[2, 2, "S"], [9, 3, "S"], [5, 7, "S"], [11, 10, "S"], [3, 11, "S"]]),
      snowGrid([[2, 3, "S"], [9, 4, "S"], [5, 8, "S"], [11, 11, "S"], [3, 12, "S"]]),
    ],
    high: [
      snowGrid([[1, 1, "S"], [6, 2, "S"], [11, 1, "S"], [3, 5, "S"], [8, 6, "S"], [12, 7, "S"], [2, 10, "S"], [7, 11, "S"], [11, 12, "S"]]),
      snowGrid([[2, 2, "S"], [7, 3, "S"], [10, 2, "S"], [4, 6, "S"], [9, 7, "S"], [12, 8, "S"], [1, 11, "S"], [6, 12, "S"], [10, 13, "S"]]),
    ],
    xhigh: [
      snowGrid([[1, 0, "S"], [5, 1, "G"], [9, 1, "S"], [12, 2, "S"], [2, 4, "S"], [7, 5, "G"], [11, 5, "S"], [0, 8, "S"], [4, 8, "S"], [9, 9, "G"], [13, 9, "S"], [2, 11, "S"], [6, 12, "S"], [10, 12, "G"], [13, 13, "S"]]),
      snowGrid([[2, 1, "S"], [6, 2, "G"], [10, 2, "S"], [13, 3, "S"], [1, 5, "S"], [8, 6, "G"], [12, 6, "S"], [1, 9, "S"], [5, 9, "S"], [10, 10, "G"], [12, 10, "S"], [3, 12, "S"], [7, 13, "S"], [11, 13, "G"], [0, 13, "S"]]),
    ],
    max: [
      snowGrid([[0, 0, "S"], [4, 0, "G"], [8, 1, "S"], [12, 0, "G"], [2, 2, "S"], [6, 3, "S"], [10, 3, "G"], [13, 4, "S"], [1, 5, "G"], [5, 6, "S"], [9, 6, "S"], [12, 7, "G"], [0, 9, "S"], [3, 9, "S"], [7, 10, "G"], [11, 10, "S"], [2, 12, "S"], [5, 12, "G"], [9, 13, "S"], [13, 12, "G"]]),
      snowGrid([[1, 1, "S"], [5, 1, "G"], [9, 2, "S"], [13, 1, "G"], [3, 3, "S"], [7, 4, "S"], [11, 4, "G"], [0, 5, "S"], [2, 6, "G"], [6, 7, "S"], [10, 7, "S"], [13, 8, "G"], [1, 10, "S"], [4, 10, "S"], [8, 11, "G"], [12, 11, "S"], [3, 13, "S"], [6, 13, "G"], [10, 12, "S"], [0, 13, "G"]]),
    ],
  };
  const FIRE_INTERVAL = { off: 0, low: 720, medium: 420, high: 290, xhigh: 220, max: 165 };

  function fireColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    const dark = isDark();
    return {
      O: dark ? "#17110e" : "#362924",
      H: v("--saddle") || (dark ? "#b08968" : "#8c6b4f"),
      T: dark ? "#e4c398" : "#cfa87a",
      B: v("--amber") || "#d4a23a",
      S: dark ? "#e0f2fe" : "#0284c7",
      G: dark ? "#fcecb0" : "#d4a23a",
    };
  }

  function startFire(canvas, level = "off", cssSize = 24) {
    const frames = CAMPFIRE_FRAMES[level] || CAMPFIRE_FRAMES.off;
    let i = 0;
    const paint = () => {
      canvas.style.width = cssSize + "px";
      const pal = fireColors();
      drawCells(canvas, frames[i % frames.length], (ch) => pal[ch] || null, cssSize / 14, 0.92);
    };
    paint();
    const ms = FIRE_INTERVAL[level] || 0;
    if (REDUCED || !ms || frames.length < 2) return () => {};
    const t = setInterval(() => { i++; paint(); }, ms);
    return () => clearInterval(t);
  }

  /* ---------------- Powder Star / Snowflake Badge (12x12) ---------------- */
  const POWDER_STAR = [
    ".....YY.....",
    "....YGGY....",
    "..Y.YGGY.Y..",
    "..YYGGGGYY..",
    "Y..GGGGGG..Y",
    "YYGGGCCGGGYY",
    "YYGGGCCGGGYY",
    "Y..GGGGGG..Y",
    "..YYGGGGYY..",
    "..Y.YGGY.Y..",
    "....YGGY....",
    ".....YY.....",
  ];

  function drawPowderBadge(canvas, tier = "pow", cssSize = 20) {
    const dark = isDark();
    const pal = tier === "big"
      ? { Y: dark ? "#fcecb0" : "#b87a14", G: dark ? "#e2b65a" : "#d4a23a", C: dark ? "#ffffff" : "#fff4d4" }
      : { Y: dark ? "#93c5fd" : "#2563eb", G: dark ? "#60a5fa" : "#3b82f6", C: dark ? "#e0f2fe" : "#dbeafe" };
    canvas.style.width = cssSize + "px";
    drawCells(canvas, POWDER_STAR, (ch) => pal[ch] || null, cssSize / 12, 0.92);
  }

  /* ---------------- Snow Quality Crystal (10x10) ---------------- */
  const CRYSTAL_GRID = [
    "....CC....",
    ".C..CC..C.",
    "..CCCCCC..",
    "...CCCC...",
    "CCCCCCCCCC",
    "CCCCCCCCCC",
    "...CCCC...",
    "..CCCCCC..",
    ".C..CC..C.",
    "....CC....",
  ];

  const DROPLET_GRID = [
    "....CC....",
    "....CC....",
    "...CCCC...",
    "...CCCC...",
    "..CCCCCC..",
    "..CCCCCC..",
    ".CCCCCCCC.",
    ".CCCCCCCC.",
    "..CCCCCC..",
    "...CCCC...",
  ];

  function drawCrystal(canvas, quality = "pack", cssSize = 12) {
    const dark = isDark();
    const color =
      quality === "blower" ? (dark ? "#7dd3fc" : "#0284c7")
      : quality === "wet" ? (dark ? "#94a3b8" : "#475569")
      : (dark ? "#60a5fa" : "#2563eb");
    const grid = quality === "wet" ? DROPLET_GRID : CRYSTAL_GRID;
    canvas.style.width = cssSize + "px";
    drawCells(canvas, grid, (ch) => (ch === "C" ? color : null), cssSize / 10, 0.9);
  }

  return { initEmblem, startHorse, startFire, drawPowderBadge, drawCrystal, isDark, onThemeChange, REDUCED };
})();
