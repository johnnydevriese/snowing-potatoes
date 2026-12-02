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
  const CAMPFIRE_FRAMES = {
    off: [[
      "            ", "            ", "            ", "            ",
      "            ", "            ", "            ", "            ",
      "     DD     ", "  DD    DD  ", "   DDDDDD   ", " DD  DD  DD ",
    ]],
    low: [
      [
        "            ", "            ", "            ", "            ",
        "            ", "            ", "            ", "     A      ",
        "    RAR     ", "  LLRARRLL  ", "   LLLLLL   ", " LL  DD  LL ",
      ],
      [
        "            ", "            ", "            ", "            ",
        "            ", "            ", "            ", "      A     ",
        "    RRA     ", "  LLRARRLL  ", "   LLLLLL   ", " LL  DD  LL ",
      ],
    ],
    medium: [
      [
        "            ", "            ", "            ", "            ",
        "            ", "     R      ", "    RAR     ", "   RAAAR    ",
        "   RACAR    ", "  LLRARRLL  ", "   LLLLLL   ", " LL  DD  LL ",
      ],
      [
        "            ", "            ", "            ", "            ",
        "            ", "      R     ", "    RAR     ", "   RAACR    ",
        "   RAAAR    ", "  LLRARRLL  ", "   LLLLLL   ", " LL  DD  LL ",
      ],
    ],
    high: [
      [
        "            ", "            ", "        A   ", "            ",
        "     R      ", "    RRA     ", "   RAAAR    ", "  RRACARR   ",
        "  RACCACR   ", "  LLRARRLL  ", "   LLLLLL   ", " LL  DD  LL ",
      ],
      [
        "            ", "        R   ", "            ", "      R     ",
        "    RAR     ", "   RAAAR    ", "  RRACAR    ", "  RAACCAR   ",
        "  RACCACR   ", "  LLRARRLL  ", "   LLLLLL   ", " LL  DD  LL ",
      ],
    ],
    xhigh: [
      [
        "            ", "   A        ", "     R   A  ", "    RAR     ",
        "   RAAAR    ", "  RRAAARR   ", "  RAACCAR   ", " RRAACCARR  ",
        " RRACCCARR  ", "  LLRARRLL  ", "   LLLLLL   ", " LL  DD  LL ",
      ],
      [
        "   R        ", "      R  R  ", "    RAR     ", "   RAAAR    ",
        "  RRACARR   ", "  RAACCAR   ", " RRAACCARR  ", " RRACCCARR  ",
        " RRAACCARR  ", "  LLRARRLL  ", "   LLLLLL   ", " LL  DD  LL ",
      ],
    ],
    max: [
      [
        "  A   R  A  ", "     RAR    ", "    RAAAR   ", "   RRAAARR  ",
        "  RRAACCAR  ", " RRAAACCARR ", " RRACCCCARR ", " RRACCCCARR ",
        " RRAACCCARR ", "  LLRARRLL  ", "   LLLLLL   ", " LL  DD  LL ",
      ],
      [
        "     R      ", " R  RAAAR A ", "   RRAACAR  ", "  RRAAACCAR ",
        " RRAACCCARR ", " RRACCCCARR ", " RRACCCCARR ", " RRAACCCARR ",
        " RRACCCCARR ", "  LLRARRLL  ", "   LLLLLL   ", " LL  DD  LL ",
      ],
    ],
  };
  const FIRE_INTERVAL = { off: 0, low: 720, medium: 420, high: 290, xhigh: 220, max: 165 };

  function fireColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    return { L: v("--saddle"), D: v("--ink-muted"), R: v("--red"), A: v("--amber"), C: "#fff4d4" };
  }

  function startFire(canvas, level = "off", cssSize = 18) {
    const frames = CAMPFIRE_FRAMES[level] || CAMPFIRE_FRAMES.off;
    let i = 0;
    const paint = () => {
      canvas.style.width = cssSize + "px";
      const pal = fireColors();
      drawCells(canvas, frames[i % frames.length], (ch) => pal[ch] || null, cssSize / 12, 0.9);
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
