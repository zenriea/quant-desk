// The building: every page of the desk is a room, drawn in plain rectangles like the people on the trading floor.
// It only draws. What each room shows comes from buildingState(), so nothing in it is made up.
import { drawPerson, PERSON_H, personWidth, tone } from "./floor.mjs";

// Top to bottom. A level holds one or two rooms; the lift runs down the right-hand side.
export const LEVELS = [["time", "market"], ["journal", "research"], ["pipeline"], ["floor"], ["performance", "strategies"], ["overview", "orders"], ["limits", "system"], ["graveyard"]];
export const GROUND = 6;  // levels from here down are under the street
export const ROOM_H = 46;
const SHAFT = 15;

export const WALL = { time: "#d78f86", market: "#79b4d2", journal: "#dfb04c", research: "#74bfa0", pipeline: "#e2895a", floor: "#4fa39f", performance: "#a3bd5b",
  strategies: "#e6c069", overview: "#ecd08a", orders: "#d59bb0", limits: "#8a9cb0", system: "#c27f56", graveyard: "#73876d" };
const rgb = (hex) => hex.match(/[0-9a-f]{2}/gi).map((v) => parseInt(v, 16));
export const mix = (a, b, k) => { const x = rgb(a), y = rgb(b); return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, "0")).join(""); };

const DAY = { night: false, sky: ["#a9dde0", "#bfe6e2", "#d6efe6"], city: "#93c9cd", city2: "#7db8bf", pane: "#c9ebe8", brick: "#c5654b", brickD: "#a94f3a", slab: "#f7f1df", slabD: "#cfc5a8",
  soil: "#7a5a44", soilD: "#684a38", stone: "#96755c", street: "#4b5b60", grass: "#6fa65a", shaft: "#31474e", cable: "#5d747b", lamp: "#ffd76a", dim: 0 };
const NIGHT = { night: true, sky: ["#0b1d24", "#0e2830", "#15363d"], city: "#143038", city2: "#1b3d45", pane: "#e2b95c", brick: "#7d3f35", brickD: "#632f29", slab: "#23434a", slabD: "#15313a",
  soil: "#2c2521", soilD: "#231d1a", stone: "#3c322c", street: "#223138", grass: "#335c40", shaft: "#0a171b", cable: "#2d464d", lamp: "#ffcf5a", dim: .42 };
export const palette = (theme) => theme === "light" ? DAY : NIGHT;
// The colors the people and their desks need.
const PEOPLE = { shadow: "#00000030", chair: "#39505a", desk0: "#8f6844", desk1: "#7c5a3e", desk2: "#5f717a", desk3: "#9a5f45", metal: "#5c6f78", screen: "#10262c", screenOff: "#24383f", glass: "#cfe9e6aa",
  steam: "#ffffff99", dim: "#5f7f85", neutral: "#dfeae6", good: "#7fe08d", bad: "#ff8a76", probe: "#f3a6ff" };

const spare = typeof document === "undefined" ? null : document.createElement("canvas");
function person(ctx, x, y, who, f) {
  const w = personWidth(who.role);
  if (spare.width !== w || spare.height !== PERSON_H) { spare.width = w; spare.height = PERSON_H; }
  drawPerson(spare.getContext("2d"), who, f, PEOPLE);
  ctx.drawImage(spare, Math.round(x), Math.round(y));
}

// ../holiday.mjs hangs its lights here while Christmas is switched on.
let decor = null;
export const decorateWith = (parts) => { decor = parts; };

// One room, `w` wide and ROOM_H high, at x, y. `f` counts frames; null is the still picture.
export function drawRoom(ctx, key, x0, y0, w, st, f, p) {
  const H = ROOM_H, t = f ?? 0, base = WALL[key], wall = p.dim ? mix(base, "#0d2026", p.dim) : base, low = tone(wall, .86), line = tone(wall, .7), hi = mix(wall, "#ffffff", p.night ? .1 : .3);
  const r = (x, y, ww, h, c) => { ctx.fillStyle = c; ctx.fillRect(x0 + Math.round(x), y0 + Math.round(y), Math.round(ww), Math.round(h)); };
  const disc = (cx, cy, rad, c) => { for (let y = -rad; y <= rad; y++) { const half = Math.floor(Math.sqrt(rad * rad - y * y + rad * .6)); r(cx - half, cy + y, half * 2 + 1, 1, c); } };
  const needle = (cx, cy, len, turn, c) => { for (let i = 0; i <= len; i++) r(cx + Math.sin(turn) * i, cy - Math.cos(turn) * i, 1, 1, c); };
  const WOOD = p.night ? "#6d4c36" : "#9a6b48", WOODD = tone(WOOD, .75), STEEL = p.night ? "#5d727a" : "#7e949b", STEELD = tone(STEEL, .7), PAPER = p.night ? "#d9d3bd" : "#fbf7e9", INK = "#17313a";
  const off = !st.alive, cold = off || st.halt;
  const lampAt = (x, len = 7) => { r(x, 0, 1, len, STEELD); r(x - 4, len, 9, 2, STEELD); r(x - 3, len + 2, 7, 2, off ? STEELD : p.lamp); if (p.night && !off) { ctx.globalAlpha = .1; for (let i = 0; i < 4; i++) r(x - 6 - i * 4, len + 4 + i * 8, 13 + i * 8, 8, p.lamp); ctx.globalAlpha = 1; } };
  const plant = (x, y = H - 3) => { const g = p.night ? "#3f7550" : "#4f8f55"; r(x + 2, y - 6, 6, 6, "#b5654a"); r(x + 1, y - 7, 8, 1, "#cf7a5c"); r(x + 4, y - 15, 2, 8, g); r(x, y - 13, 4, 2, g); r(x + 6, y - 16, 4, 2, g); r(x + 1, y - 17, 3, 3, g); r(x + 6, y - 12, 3, 2, g); };
  r(0, 0, w, H, wall); r(0, H - 15, w, 12, low); r(0, H - 16, w, 1, line); r(0, H - 3, w, 3, tone(wall, .55)); r(0, 0, w, 1, hi);

  const rooms = {
    // The clock shows this computer's time; the calendar shows today.
    time() {
      for (let x = 6; x < w - 4; x += 12) r(x, 3, 1, 26, low);
      const cx = Math.round(w * .42), cy = 21, turn = (v) => v * Math.PI * 2;
      disc(cx, cy, 17, tone(wall, .55)); disc(cx, cy, 15, PAPER);
      for (let i = 0; i < 12; i++) r(cx + Math.sin(turn(i / 12)) * 13, cy - Math.cos(turn(i / 12)) * 13, i % 3 ? 1 : 2, i % 3 ? 1 : 2, INK);
      needle(cx, cy, 7, turn(((st.hour % 12) + st.minute / 60) / 12), INK); needle(cx, cy, 11, turn(st.minute / 60), INK); r(cx - 1, cy - 1, 2, 2, "#c5503c");
      const gx = w - 20, spin = Math.floor(t / 3) % 2;
      for (const [x, y, s] of [[gx, 14, 6], [gx + 9, 25, 4]]) { disc(x, y, s, STEEL); for (const [a, b] of spin ? [[1, 1], [-1, 1], [1, -1], [-1, -1]] : [[0, 1.3], [0, -1.3], [1.3, 0], [-1.3, 0]]) r(x + a * s - 1, y + b * s - 1, 3, 3, STEEL); disc(x, y, 1, wall); }
      r(3, H - 13, 11, 10, WOOD); r(4, H - 11, 9, 1, WOODD); r(4, H - 7, 9, 1, WOODD); r(5, H - 17, 7, 4, PAPER); r(5, H - 17, 7, 1, "#c5503c");
    },
    // Two boards for the two markets: up, down or closed.
    market() {
      disc(w * .32, 15, 13, tone(wall, .62)); disc(w * .32, 15, 11, p.sky[0]);
      if (p.night) for (let i = 0; i < 7; i++) r(w * .32 - 9 + (i * 7) % 18, 7 + (i * 5) % 14, 1, 1, "#e8efe4"); else { disc(w * .32 - 4, 12, 3, "#fff3bf"); r(w * .32 + 1, 18, 8, 2, "#ffffff"); }
      const x = Math.round(w * .32) - 4; for (let i = 0; i < 15; i++) r(x + i * .8, 33 - i, 5, 4, i > 11 ? "#c9a24f" : STEEL); r(x + 2, 33, 3, 10, STEELD); r(x - 3, H - 5, 13, 2, STEELD); r(x - 5, 34, 4, 4, INK);
      [st.stocks, st.crypto].forEach((m, i) => {
        const bx = w - 38 + i * 18, c = !m.open ? STEEL : m.change > 0 ? PEOPLE.good : m.change < 0 ? PEOPLE.bad : PEOPLE.neutral;
        r(bx, 8, 16, 14, STEELD); r(bx + 1, 9, 14, 12, off ? PEOPLE.screenOff : PEOPLE.screen);
        if (off) return;
        if (!m.open || !m.change) { r(bx + 5, 14, 6, 2, c); return; }
        for (let k = 0; k < 5; k++) r(bx + 8 - k, m.change > 0 ? 12 + k : 18 - k, k * 2 + 1, 1, c);
      });
      r(w - 40, H - 15, 36, 3, WOOD); r(w - 38, H - 12, 2, 9, WOODD); r(w - 8, H - 12, 2, 9, WOODD); r(w - 32, H - 18, 8, 3, "#c5503c"); r(w - 22, H - 17, 9, 2, PAPER);
    },
    // The analyst's study. They sit here when they are not in the lab or on the floor.
    journal() {
      const sw = Math.min(46, Math.round(w * .36)), books = ["#b5503c", "#3f7f86", "#e8d9a8", "#5b7a4a", "#2f4f5a", "#c98a3c"];
      r(2, 3, sw, H - 6, WOODD); for (let s = 0; s < 4; s++) { r(4, 5 + s * 10, sw - 4, 8, tone(WOODD, .7)); for (let x = 5, i = s * 3; x < sw - 1; i++) { const bw = 2 + (i * 7) % 2, bh = 5 + (i * 5) % 3; r(x, 13 + s * 10 - bh, bw, bh, books[(i * 5 + s) % 6]); x += bw + (i % 6 === 5 ? 3 : 0); } }
      const px = sw + Math.max(2, (w - sw - 80) / 2 + 1);
      lampAt(Math.min(w - 8, sw + 9), 5);
      if (st.where === "journal" && w - sw >= 60) person(ctx, x0 + Math.min(px, w - 80), y0 - 1, st.analyst, f);
      else { r(sw + 10, H - 16, w - sw - 18, 3, WOOD); r(sw + 13, H - 13, 3, 10, WOODD); r(w - 14, H - 13, 3, 10, WOODD); r(sw + 18, H - 23, 14, 7, INK); r(sw + 20, H - 26, 10, 4, PAPER); r(sw + 36, H - 18, 10, 2, PAPER); }
    },
    // One jar on the shelf per tested idea, newest last. Green passed every gate; a bubbling one is being tested.
    research() {
      const { passed, failed, running, per } = jars(st, w), n = passed + failed, cols = Math.floor((w - 8) / 6);
      for (let s = 0; s < 3; s++) { r(3, 10 + s * 9, w - 6, 1, WOODD); }
      for (let i = 0; i < Math.min(n, cols * 3); i++) {
        const s = Math.floor(i / cols), x = 4 + (i % cols) * 6, y = 4 + s * 9, ok = i >= Math.min(n, cols * 3) - passed;
        r(x + 1, y, 3, 1, WOODD); r(x, y + 1, 5, 5, p.night ? "#33525a" : "#d9efe8"); r(x + 1, y + 3 - (i % 3 === 0 ? 1 : 0), 3, 3 + (i % 3 === 0 ? 1 : 0), ok ? "#3fae5a" : ["#a9826b", "#8d8f86", "#b39a7a"][i % 3]);
      }
      r(3, H - 13, w - 6, 3, PAPER); r(3, H - 10, w - 6, 7, tone(PAPER, .82));
      if (st.where === "research" && w >= 88) person(ctx, x0 + w - 84, y0 - 1, st.analyst, f);
      const bx = 10; r(bx, H - 21, 3, 4, "#d9efe8"); r(bx - 2, H - 17, 7, 4, "#d9efe8"); r(bx - 1, H - 16, 5, 3, running ? "#ffb03a" : "#79b8c9");
      if (running && !cold) for (let i = 0; i < 3; i++) r(bx + (i * 3 + t) % 3, H - 23 - (t * 2 + i * 4) % 10, 1, 1, "#ffb03a");
      r(bx + 12, H - 19, 2, 6, STEELD); r(bx + 9, H - 21, 5, 2, STEELD); r(bx + 9, H - 14, 8, 1, STEELD);
    },
    // One arch per gate. The heap in front of each is how many recent ideas stopped there.
    pipeline() {
      const gates = st.gates.slice(0, Math.max(4, Math.floor((w - 26) / 15))), step = (w - 26) / Math.max(1, gates.length), most = Math.max(1, ...gates.map((g) => g.n));
      r(0, H - 6, w, 3, tone(wall, .7));
      gates.forEach((g, i) => {
        const x = Math.round(4 + i * step), aw = Math.min(17, Math.floor(step) - 1);
        r(x, 9, aw, H - 12, PAPER); r(x + 1, 7, aw - 2, 2, PAPER); r(x + 3, 6, aw - 6, 1, PAPER); r(x + 3, 13, aw - 6, H - 16, tone(wall, .42)); r(x + 4, 12, aw - 8, 1, tone(wall, .42));
        r(x + aw / 2 - 1, 3, 3, 3, cold ? STEELD : g.n ? "#e2523c" : "#4fc06a");
        const heap = Math.ceil(g.n / most * 9);
        for (let k = 0; k < heap; k++) { const row = Math.floor(k / 3); r(x + 3 + (k % 3) * 3 + row, H - 6 - row * 2, 4, 2, k % 2 ? "#fffdf4" : "#e6dcc0"); }
      });
      // The way out: a lit door for the ideas that passed.
      const ex = w - 20; r(ex, 5, 17, H - 8, WOODD); r(ex + 2, 8, 13, H - 11, st.passed ? "#ffe28a" : tone(wall, .45)); r(ex + 11, 26, 2, 2, INK);
      if (st.running && !cold) { const at = (t * 2) % (w - 24); r(at + 2, H - 14 - (t % 2), 8, 9, "#fffdf4"); r(at + 3, H - 12 - (t % 2), 5, 1, INK); r(at + 3, H - 10 - (t % 2), 4, 1, INK); r(at + 3, H - 5, 1, 2, INK); r(at + 7, H - 5, 1, 2, INK); }
    },
    // Everyone with paper money to look after.
    floor() {
      for (let x = 6; x + 26 < w - 2; x += 38) { r(x, 4, 28, 17, PAPER); r(x + 1, 5, 26, 15, p.sky[1]); for (let i = 0; i < 5; i++) { const bh = 4 + (i * 7 + x) % 8; r(x + 1 + i * 5, 20 - bh, 4, bh, p.city2); if (p.night) r(x + 2 + i * 5, 21 - bh, 1, 1, p.pane); } r(x + 14, 4, 1, 17, PAPER); }
      const team = [...st.team, ...(st.where === "floor" ? [st.analyst] : [])], width = (q) => personWidth(q.role), total = team.reduce((a, q) => a + width(q), 0);
      const free = [...team]; let sum = total; while (free.length > 1 && sum > w + free.length * 6) sum -= width(free.pop());
      const gap = free.length > 1 ? Math.min(8, (w - 4 - sum) / (free.length - 1)) : 0; let x = Math.max(2, (w - sum - gap * (free.length - 1)) / 2);
      for (const q of free) { person(ctx, x0 + x, y0, q, f); x += width(q) + gap; }
      if (!free.length) for (let k = 8; k + 40 < w; k += 52) { r(k, H - 15, 44, 2, WOOD); r(k + 3, H - 13, 3, 10, WOODD); r(k + 38, H - 13, 3, 10, WOODD); }
    },
    // The scoreboard: one bar per book, its result minus its own benchmark. The desk's own bar is yellow.
    performance() {
      const bw = Math.round(w * .56), books = st.books, most = Math.max(.001, ...books.map((b) => Math.abs(b.excess ?? 0)));
      r(4, 4, bw, 25, STEELD); r(5, 5, bw - 2, 23, off ? PEOPLE.screenOff : PEOPLE.screen); r(8, 29, 2, H - 32, STEELD); r(bw - 3, 29, 2, H - 32, STEELD);
      if (!off) { r(6, 16, bw - 4, 1, PEOPLE.dim); const s = Math.max(2, (bw - 6) / Math.max(1, books.length)); books.forEach((b, i) => { if (b.excess == null) return; const h = Math.max(1, Math.round(Math.abs(b.excess) / most * 9)); r(7 + i * s, b.excess >= 0 ? 16 - h : 17, Math.max(1, s - 1), h, b.desk ? p.lamp : "#7fa3a8"); }); }
      const px = bw + Math.max(5, (w - bw - 34) / 2); r(px + 10, H - 15, 11, 12, PAPER); r(px, H - 10, 10, 7, tone(PAPER, .85)); r(px + 21, H - 8, 10, 5, tone(PAPER, .75)); r(px + 15, H - 12, 1, 6, INK);
      const c = "#e0ab3c"; r(px + 12, H - 25, 7, 5, c); r(px + 10, H - 25, 11, 2, c); r(px + 15, H - 20, 1, 3, c); r(px + 13, H - 17, 5, 2, c);
      for (let k = 0; k < w; k += 9) { r(k, 1, 7, 1, tone(wall, .6)); r(k + 2, 2, 3, 2, ["#c5503c", PAPER, "#3f7f86"][(k / 9) % 3]); }
    },
    // A filing room: one hanging card per live strategy (green) and probe (pink).
    strategies() {
      const cab = Math.min(40, w * .36); for (let k = 0; k < 2; k++) { const x = w - cab + k * (cab / 2); r(x, 10, cab / 2 - 2, H - 13, STEEL); for (let s = 0; s < 3; s++) { r(x + 2, 13 + s * 10, cab / 2 - 6, 7, STEELD); r(x + cab / 4 - 3, 16 + s * 10, 4, 1, PAPER); } }
      const bw = w - cab - 8; r(3, 4, bw, 26, WOODD); r(5, 6, bw - 4, 22, mix("#b98a5c", "#0d2026", p.dim));
      const cards = [...Array(st.strategies).fill("#3fae5a"), ...Array(st.probes).fill("#d06fd8")], fit = Math.floor((bw - 6) / 9);
      cards.slice(0, fit * 2).forEach((c, i) => { const x = 7 + (i % fit) * 9, y = 8 + Math.floor(i / fit) * 10; r(x, y, 7, 8, PAPER); r(x, y, 7, 2, c); r(x + 1, y + 4, 4, 1, "#9aa79f"); r(x + 1, y + 6, 3, 1, "#9aa79f"); });
      plant(6); r(20, H - 11, bw - 22, 2, WOOD); r(22, H - 9, 2, 6, WOODD); r(bw - 6, H - 9, 2, 6, WOODD);
    },
    // The lobby. The big screen is the account's own recorded line.
    overview() {
      for (let x = 0; x < w; x += 8) r(x, H - 3, 4, 3, tone(wall, .8));
      r(3, 8, 20, H - 11, WOODD); r(5, 10, 7, H - 13, p.night ? "#274a52" : "#c9ebe8"); r(14, 10, 7, H - 13, p.night ? "#274a52" : "#c9ebe8"); r(11, 26, 1, 5, p.lamp); r(14, 26, 1, 5, p.lamp);
      const sx = 30, sw = w - 42; r(sx, 4, sw, 21, STEELD); r(sx + 1, 5, sw - 2, 19, off ? PEOPLE.screenOff : PEOPLE.screen);
      if (!off && st.curve.length > 1) { const lo = Math.min(...st.curve), span = Math.max(...st.curve) - lo || 1; let prev = null;
        for (let i = 0; i < sw - 6; i++) { const v = st.curve[Math.round(i * (st.curve.length - 1) / (sw - 7))], y = 22 - Math.round((v - lo) / span * 14); const top = prev == null ? y : Math.min(y, prev); r(sx + 3 + i, top, 1, Math.max(1, prev == null ? 1 : Math.abs(y - prev)), p.lamp); prev = y; } }
      r(sx + 6, H - 14, sw - 14, 2, PAPER); r(sx + 8, H - 12, sw - 18, 9, WOOD); r(sx + 8, H - 9, sw - 18, 1, WOODD); r(sx + 12, H - 17, 4, 3, p.lamp); plant(w - 12);
    },
    // Pigeonholes: one parcel per open position, and a letter in the tray per order still waiting.
    orders() {
      const cols = Math.max(4, Math.floor((w - 30) / 10)); r(3, 4, cols * 10 + 1, 28, WOODD);
      for (let i = 0; i < cols * 3; i++) { const x = 4 + (i % cols) * 10, y = 5 + Math.floor(i / cols) * 9; r(x, y, 9, 8, tone(WOODD, .62)); if (i < st.positions) { r(x + 1, y + 2, 7, 6, "#c99a62"); r(x + 4, y + 2, 1, 6, "#f0dcb0"); } }
      r(3, H - 12, w - 6, 2, PAPER); r(5, H - 10, w - 10, 7, WOOD); const tx = cols * 10 + 8; r(tx, H - 14, w - tx - 5, 2, STEELD);
      for (let i = 0; i < Math.min(6, st.orders); i++) { r(tx + 1, H - 17 - i * 3, 10, 3, PAPER); r(tx + 9, H - 16 - i * 3, 1, 1, "#c5503c"); }
      if (w - tx > 16) { r(tx + 1, 8, 12, 12, STEEL); disc(tx + 7, 14, 4, PAPER); needle(tx + 7, 14, 3, .6, INK); }
    },
    // Two dials: how much of the exposure limit and of the drawdown limit is used.
    limits() {
      for (let y = 4; y < H - 16; y += 8) for (let x = (y / 8) % 2 ? 2 : 7; x < w - 3; x += 14) r(x, y, 12, 1, low);
      const cx = Math.round(w * .27); disc(cx, 23, 18, STEELD); disc(cx, 23, 16, STEEL); disc(cx, 23, 9, STEELD); disc(cx, 23, 7, STEEL); for (const a of [0, 1, 2]) for (let i = -6; i <= 6; i++) r(cx + Math.cos(a * 2.09 + .5) * i, 23 + Math.sin(a * 2.09 + .5) * i, 2, 2, PAPER);
      for (let i = 0; i < 8; i++) r(cx + Math.cos(i * .785) * 14, 23 + Math.sin(i * .785) * 14, 1, 1, PAPER);
      if (!st.operator) return shutter();
      [st.exposure, st.drawdown].forEach((v, i) => { const dx = Math.round(w * .62 + i * Math.min(27, w * .24)), c = v >= 100 ? "#e2523c" : v >= 80 ? "#e8963a" : "#3fae5a"; disc(dx, 16, 11, STEELD); disc(dx, 16, 9, PAPER); for (let k = -8; k <= 8; k += 2) r(dx + Math.sin(k * .2) * 8, 16 - Math.cos(k * .2) * 8, 1, 1, k > 4 ? "#e2523c" : INK); needle(dx, 16, 6, (Math.min(100, v) / 100 - .5) * 3.4, INK); r(dx - 5, 30, 11, 3, INK); r(dx - 4, 31, 9 * Math.min(1, v / 100), 1, c); });
    },
    // The engine room: racks blink while the worker runs, and the tank fills with this month's AI spend.
    system() {
      r(0, 5, w, 3, STEEL); r(0, 8, w, 1, STEELD); r(18, 8, 3, 6, STEEL);
      r(6, 14, 28, H - 17, STEELD); r(8, 13, 24, 2, STEEL); r(8, 16, 24, H - 20, STEEL); r(12, 27, 16, 10, INK); if (!cold) { r(14, 31 + t % 2, 4, 6 - t % 2, "#ff9d3a"); r(18, 29 + (t + 1) % 3, 5, 8 - (t + 1) % 3, "#ffcf5a"); r(23, 32 - t % 2, 3, 5 + t % 2, "#ff7a3a"); }
      disc(20, 20, 3, PAPER); needle(20, 20, 2, cold ? -1.4 : .7, INK);
      if (!st.operator) return shutter();
      const tx = 40; r(tx, 12, 10, H - 15, STEELD); r(tx + 1, 13, 8, H - 17, "#cfe6e4"); const full = Math.round((H - 17) * Math.min(1, st.spend / 100)); r(tx + 1, H - 4 - full, 8, full, st.spend >= 100 ? "#e2523c" : "#3f9bb0");
      for (let x = 56, k = 0; x + 14 < w - 2; x += 17, k++) { r(x, 12, 15, H - 15, INK); for (let s = 0; s < 6; s++) { r(x + 2, 14 + s * 5, 11, 3, "#2b4a54"); r(x + 3, 15 + s * 5, 1, 1, off ? "#5a2b26" : (t + s * 3 + k) % 5 ? "#7fe08d" : "#ffcf5a"); r(x + 6, 15 + s * 5, 5, 1, "#456a74"); } }
    },
    // One stone per idea that failed or was retired.
    graveyard() {
      r(0, 0, w, H, p.soilD); for (let i = 0; i < w / 5; i++) r((i * 37) % w, (i * 13) % 30, 3, 2, p.soil); r(0, H - 8, w, 8, tone(p.soilD, .75)); r(0, H - 9, w, 1, p.grass); for (let x = 3; x < w; x += 7) r(x, H - 10, 1, 1, p.grass);
      const n = Math.min(Math.floor((w - 24) / 9) * 2, st.graves), row = Math.ceil(n / 2);
      for (let i = 0; i < n; i++) { const back = i < n - row, x = back ? 9 + i * 9 : 5 + (i - (n - row)) * 9, h = 9 + (i * 5) % 4, y = back ? H - 24 : H - 10, c = back ? mix("#8f9d95", p.soilD, .45) : "#9fb0a6"; r(x, y - h + 1, 7, h, c); r(x + 1, y - h, 5, 1, c); if (i % 3 === 0) { r(x + 3, y - h + 3, 1, 4, tone(c, .6)); r(x + 2, y - h + 4, 3, 1, tone(c, .6)); } else { r(x + 2, y - h + 3, 3, 1, tone(c, .6)); r(x + 2, y - h + 5, 3, 1, tone(c, .6)); } if (back) r(x - 1, y + 1, 9, 1, tone(p.soilD, .8)); }
      const cx = w - 12; r(cx, H - 22, 1, 12, STEELD); r(cx - 2, H - 26, 5, 5, off ? STEELD : p.lamp); r(cx - 3, H - 27, 7, 1, STEELD);
    },
  };
  function shutter() { r(0, 0, w, H - 3, STEELD); for (let y = 2; y < H - 3; y += 4) r(0, y, w, 1, STEEL); r(w / 2 - 14, 15, 28, 13, "#c5503c"); r(w / 2 - 12, 20, 24, 3, PAPER); }
  rooms[key]();
  decor?.room(key, r, w, H, t, p);
  // The lights: out when the worker is, red when the desk is stopped.
  if (off || st.halt) { ctx.globalAlpha = off ? .5 : .26; r(0, 0, w, H, off ? "#0a161a" : "#d3301f"); ctx.globalAlpha = 1; if (st.halt && !off) r(w - 8, 2, 4, 3, t % 4 < 2 ? "#ff5a45" : "#7d2018"); }
}

export function jars(st, w) {
  const room = Math.floor((w - 8) / 6) * 3, all = st.passed + st.failed, per = Math.max(1, Math.ceil(all / room));
  const passed = st.passed ? Math.max(1, Math.round(st.passed / per)) : 0;
  return { per, passed, failed: Math.max(0, Math.ceil(all / per) - passed), running: st.running };
}

// Where every room, its sign and the lift go. `sign` is the height of the strip above a room that carries its name.
export function plan(W, { sign = 18, sky = 48, side = 3 } = {}) {
  const inner = W - side * 2 - SHAFT - 1, half = Math.floor((inner - 2) / 2), rooms = {}, stops = {};
  let y = sky;
  LEVELS.forEach((level, i) => {
    if (i === GROUND) y += 4;
    level.forEach((key, k) => { const w = level.length === 1 ? inner : k ? inner - half - 2 : half; rooms[key] = { x: side + (k ? half + 2 : 0), y, w, h: sign + ROOM_H }; stops[key] = y + sign; });
    y += sign + ROOM_H;
  });
  return { W, H: y + 5, sign, sky, side, rooms, stops, shaft: { x: W - side - SHAFT, w: SHAFT }, street: rooms.limits.y - 4 };
}

// The whole house. `lift` is where the lift car is, in the same pixels as `plan`.
export function drawBuilding(ctx, pl, st, f, theme, lift) {
  const p = palette(theme), { W, H, side, sky, sign, street } = pl, t = f ?? 0;
  const r = (x, y, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };
  const ball = (cx, cy, rad, c) => { for (let y = -rad; y <= rad; y++) { const half = Math.floor(Math.sqrt(rad * rad - y * y + rad * .6)); r(cx - half, cy + y, half * 2 + 1, 1, c); } };
  const band = Math.ceil(street / 3); p.sky.forEach((c, i) => r(0, i * band, W, band, c));
  if (p.night) { for (let i = 0; i < 26; i++) if ((t + i * 5) % 60 > 3) r((i * 53) % W, (i * 29) % (sky + 6), 1, 1, "#e9efe2"); ball(W - 24, 13, 7, "#f3ead0"); ball(W - 28, 11, 6, p.sky[0]); }
  else { ball(W - 24, 14, 8, "#fff0a8"); for (const [x, y] of [[10, 10], [W * .45, 5]]) { const d = Math.floor(t / 14) % 12; r(x + d, y, 18, 3, "#ffffff"); r(x + 4 + d, y - 2, 9, 2, "#ffffff"); } }
  for (let x = 0, i = 0; x < W; i++) { const bw = 9 + (i * 7) % 9, bh = 10 + (i * 13) % 24; r(x, sky - bh + 6, bw, bh + street, i % 2 ? p.city : p.city2); for (let yy = sky - bh + 9; yy < sky; yy += 4) for (let xx = x + 2; xx < x + bw - 2; xx += 3) if ((xx * 3 + yy) % 5 < 2) r(xx, yy, 1, 2, p.pane); x += bw; }
  // street and earth
  r(0, street, W, H - street, p.soil); for (let i = 0; i < 40; i++) r((i * 41) % W, street + 8 + (i * 31) % (H - street - 10), 3 + i % 3, 2, i % 2 ? p.stone : p.soilD); r(0, street, W, 4, p.street);
  // shell
  const top = pl.rooms.time.y; r(side - 3, top - 3, W - side * 2 + 6, street - top + 3, p.brick);
  for (let y = top; y < street; y += 4) for (const x of [side - 3, W - side]) r(x + ((y / 4) % 2 ? 1 : 0), y, 2, 1, p.brickD);
  r(side - 3, top - 5, W - side * 2 + 6, 4, p.slabD); r(side - 3, top - 6, W - side * 2 + 6, 2, p.slab);
  // the roof: tank, aerial and the sign that never goes out
  r(W - side - 36, top - 24, 20, 14, "#a06a45"); r(W - side - 38, top - 26, 24, 2, "#7f5236"); r(W - side - 34, top - 10, 2, 5, "#5b4636"); r(W - side - 20, top - 10, 2, 5, "#5b4636"); for (let y = top - 21; y < top - 11; y += 4) r(W - side - 36, y, 20, 1, "#7f5236");
  paperSign(ctx, side + 6, top - 6, st, p, t);
  decor?.roof(r, W, top, side, sky, t);
  // lift
  r(pl.shaft.x - 1, top, SHAFT + 1, H - top - 5, p.shaft); r(pl.shaft.x + 7, top, 1, H - top - 5, p.cable);
  for (const y of Object.values(pl.stops)) r(pl.shaft.x + 1, y + ROOM_H - 2, SHAFT - 2, 1, p.cable);
  for (const [key, b] of Object.entries(pl.rooms)) { r(b.x - 1, b.y, b.w + 2, sign, p.slab); r(b.x - 1, b.y + sign - 1, b.w + 2, 1, p.slabD); drawRoom(ctx, key, b.x, b.y + sign, b.w, st, f, p); }
  r(0, street, side, 4, p.street); r(side - 3, street, W - side * 2 + 6, 4, p.street);
  if (lift != null) { const x = pl.shaft.x + 1, y = Math.round(lift) + 14; r(x, y, SHAFT - 2, ROOM_H - 16, "#c9a24f"); r(x + 1, y + 2, SHAFT - 4, ROOM_H - 20, st.alive ? "#fff1bd" : "#5b6d72"); r(x + 6, y + 2, 1, ROOM_H - 20, "#c9a24f"); r(x + 5, y - 3, 3, 3, "#c9a24f"); }
}

// Letters for the roof sign, five high.
const GLYPH = { P: "e0/90/e0/80/80", A: "60/90/f0/90/90", E: "f0/80/e0/80/f0", R: "e0/90/e0/a0/90", M: "88/d8/a8/88/88", O: "60/90/90/90/60", N: "90/d0/b0/90/90", Y: "88/88/70/20/20", S: "70/80/60/10/e0", T: "f8/20/20/20/20", D: "e0/90/90/90/e0", L: "80/80/80/80/f0" };
const WIDE = { M: 5, Y: 5, T: 5 };
function paperSign(ctx, x, base, st, p, t) {
  const words = st.sign.split(" "), r = (a, b, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(a, b, w, h); }, s = 2;
  const width = (text) => [...text].reduce((a, ch) => a + ((WIDE[ch] || 4) + 1) * s, -s), wide = width(words.join("")) + 10;
  const y = base - 24; for (const lx of [x + 4, x + wide / 2, x + wide - 2]) { r(lx, y + 12, 1, 12, "#5b6d72"); r(lx - 2, base - 3, 5, 1, "#5b6d72"); } r(x - 4, y - 5, wide + 8, 19, p.night ? "#0a1a1f" : "#17313a"); r(x - 4, y - 5, wide + 8, 1, "#5b6d72");
  let at = x; const lit = st.halt ? "#ff6a55" : "#ffcf5a", flick = p.night && t % 97 === 5;
  words.forEach((word, wi) => { for (const ch of word) { const rows = (GLYPH[ch] || "00").split("/"); rows.forEach((hex, ry) => { const bits = parseInt(hex, 16); for (let cx = 0; cx < 5; cx++) if (bits & (128 >> cx)) r(at + cx * s, y + ry * s, s, s, flick && wi ? tone(lit, .5) : lit); }); at += ((WIDE[ch] || 4) + 1) * s; } at += 6; });
}
