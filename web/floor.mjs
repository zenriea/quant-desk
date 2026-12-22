// Pixel art for the trading floor, drawn with plain rectangles. It only draws: moods and figures come from floorCast().
const SKIN = [["#f0c8a4", "#d3a27c"], ["#dba57c", "#b98058"], ["#a9714c", "#875636"], ["#74492f", "#593521"]];
const HAIR = ["#2b2422", "#5a3b28", "#8c5f35", "#b98d4f", "#7d7f86", "#8a4030"];
const STYLES = ["short", "long", "bun", "curly", "bald", "side"];
// Each rival's jacket and the thing on their desk say how they trade.
const RIVAL = {
  "Equal weight": ["#5f7f9e", "scale"], "20-day trend": ["#5d8a6b", "ruler"], "Weekly momentum": ["#9a6b8f", "cup"],
  "Dip buyer": ["#4d8791", "dip"], "Breakout chaser": ["#a8683f", "rocket"], "Low volatility": ["#7c8a5a", "bonsai"],
};
const darker = (hex) => "#" + hex.match(/[0-9a-f]{2}/g).map((v) => Math.round(parseInt(v, 16) * .75).toString(16).padStart(2, "0")).join("");
export const PERSON_H = 46;
export const personWidth = (role) => role === "analyst" ? 80 : 48;

// The same person always looks the same.
function lookOf({ key, role, name }) {
  let h = 7;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const base = { skin: SKIN[h % 4], hair: HAIR[(h >>> 3) % 6], style: STYLES[(h >>> 7) % 6], glasses: (h >>> 11) % 3 === 0 };
  if (role === "analyst") return { skin: SKIN[1], hair: HAIR[0], style: "side", glasses: true, shirt: "#6f8fb8", shade: "#55749b", tie: "#2f3b4d", prop: null };
  if (role === "rival") { const [shirt, prop] = RIVAL[name] || ["#6b7686", "cup"]; return { ...base, shirt, shade: null, jacket: true, prop }; }
  if (role === "probe") return { ...base, shirt: "#d5dbe2", shade: "#aeb7c2", coat: true, prop: "tube" };
  return { ...base, shirt: "#c4cfdc", shade: "#9aa8b9", tie: ["#8f4a4a", "#4a6d8f", "#6a5a8f"][h % 3], prop: "cup" };
}

export function drawPerson(ctx, person, frame, c) {
  const { mood, role, curve, move } = person, look = lookOf(person), wide = role === "analyst", W = personWidth(role), ox = wide ? 20 : 0;
  ctx.clearRect(0, 0, W, PERSON_H);
  const raw = (x, y, w, h, color) => { ctx.fillStyle = color; ctx.fillRect(x, y, w, h); };
  const beat = frame % 2, slow = Math.floor(frame / 4) % 2;
  const shake = mood === "panicking" ? [0, 1, 0, -1][frame % 4] : 0, hop = mood === "celebrating" ? [0, 1, 2, 1][frame % 4] : 0;
  const p = (x, y, w, h, color) => raw(x + ox + shake, y - hop, w, h, color);  // the person
  const s = (x, y, w, h, color) => raw(x + ox, y, w, h, color);                // things that stay put
  const shade = look.shade || darker(look.shirt);

  raw(2, 43, W - 4, 2, c.shadow);
  // chair
  s(12, 17, 16, 14, c.chair); s(13, 16, 14, 1, c.chair);

  if (mood !== "offline") {
    if (mood === "asleep") sleeper(); else { torso(); head(15, 8); arms(); }
  }

  // desk
  raw(1, 31, W - 2, 2, c.deskTop); raw(2, 33, W - 4, 10, c.desk); raw(2, 33, W - 4, 1, c.deskEdge);
  raw(5, 36, 9, 5, c.deskEdge); raw(6, 37, 7, 3, c.desk); raw(9, 38, 1, 1, c.deskTop);
  if (mood !== "asleep" && mood !== "offline") handsOnDesk();
  monitor(W - 18, true);
  if (wide) monitor(3, false);
  if (wide && mood === "testing") flask(ox + 4); else if (look.prop) prop(look.prop);
  if (mood === "panicking") panic();
  if (mood === "celebrating") confetti();
  if (mood === "asleep") snore();

  function torso() {
    p(18, 17, 4, 3, look.skin[1]);
    p(14, 19, 12, 1, look.shirt); p(13, 20, 14, 11, look.shirt); p(13, 28, 14, 3, shade);
    if (look.tie) { p(18, 19, 4, 1, "#eef1f5"); p(19, 20, 2, 7, look.tie); }
    if (look.coat) { p(18, 19, 4, 12, "#6f8a86"); p(17, 20, 1, 11, shade); p(22, 20, 1, 11, shade); p(24, 23, 2, 1, "#4f9d69"); }
    if (look.jacket) { p(18, 19, 4, 4, "#e3e6ea"); p(19, 21, 2, 3, "#3a414c"); p(17, 20, 1, 5, shade); p(22, 20, 1, 5, shade); p(14, 23, 3, 2, "#e9d9a3"); }
  }
  function head(x, y) {
    const [skin, dark] = look.skin, hair = look.hair;
    p(x + 1, y + 2, 8, 8, skin); p(x, y + 5, 1, 2, dark); p(x + 9, y + 5, 1, 2, dark); p(x + 2, y + 10, 6, 1, dark);
    if (look.style === "bald") { p(x + 1, y + 1, 8, 1, skin); p(x + 1, y + 8, 8, 2, hair); p(x + 3, y + 8, 4, 1, skin); }
    else { p(x + 1, y, 8, 1, hair); p(x, y + 1, 10, 2, hair); p(x, y + 3, 1, 2, hair); p(x + 9, y + 3, 1, 2, hair); }
    if (look.style === "long") { p(x - 1, y + 2, 2, 10, hair); p(x + 9, y + 2, 2, 10, hair); }
    if (look.style === "bun") { p(x + 3, y - 3, 4, 3, hair); }
    if (look.style === "curly") { p(x - 1, y, 2, 5, hair); p(x + 9, y, 2, 5, hair); p(x + 1, y - 1, 3, 1, hair); p(x + 6, y - 1, 3, 1, hair); }
    if (look.style === "side") { p(x + 1, y + 3, 5, 1, hair); }
    const eye = "#1c2027", blink = frame % 23 === 5 && !["panicking", "celebrating"].includes(mood);
    if (mood === "panicking") {
      p(x + 2, y + 4, 2, 3, "#fff"); p(x + 6, y + 4, 2, 3, "#fff"); p(x + 3, y + 5, 1, 1, eye); p(x + 6, y + 5, 1, 1, eye);
      p(x + 4, y + 8, 2, 2, "#5d2426");
    } else if (mood === "celebrating") {
      p(x + 2, y + 5, 2, 1, eye); p(x + 6, y + 5, 2, 1, eye); p(x + 3, y + 7, 4, 2, "#7c2f31"); p(x + 3, y + 7, 4, 1, "#fff");
    } else {
      const down = ["watching", "researching", "testing"].includes(mood) && slow ? 1 : 0;
      p(x + 3, y + 5 + down, 1, blink ? 1 : 2 - down, blink ? dark : eye); p(x + 6, y + 5 + down, 1, blink ? 1 : 2 - down, blink ? dark : eye);
      if (mood === "trading" && beat) p(x + 4, y + 8, 2, 1, "#5d2426"); else p(x + 4, y + 8, 2, 1, dark);
    }
    if (look.glasses && mood !== "panicking") { p(x + 2, y + 4, 3, 1, eye); p(x + 5, y + 4, 3, 1, eye); p(x + 2, y + 7, 3, 1, "#1c202755"); p(x + 5, y + 7, 3, 1, "#1c202755"); }
  }
  function arms() {
    const [skin] = look.skin;
    if (mood === "celebrating") { p(10, 11, 3, 11, look.shirt); p(27, 11, 3, 11, look.shirt); p(10, 8, 3, 3, skin); p(27, 8, 3, 3, skin); }
    else if (mood === "panicking") { p(9, 15, 3, 8, look.shirt); p(28, 15, 3, 8, look.shirt); p(11, 11, 3, 4, skin); p(26, 11, 3, 4, skin); }
    else if (mood === "trading") {
      p(26, 17, 3, 6, look.shirt); p(25, 13, 2, 4, skin); p(26, 10, 2, 6, "#1c2027");
      if (beat) { p(9, 13, 3, 9, look.shirt); p(9, 10, 3, 3, skin); } else { p(8, 16, 5, 3, look.shirt); p(6, 14, 3, 3, skin); }
    } else { p(11, 21, 3, 9, shade); p(26, 21, 3, 9, shade); }
  }
  function handsOnDesk() {
    const [skin] = look.skin;
    if (["watching", "testing"].includes(mood)) {
      s(15, 30, 10, 2, c.metal);
      const tap = mood === "watching" && !slow ? 0 : beat;
      p(13, 29 - tap, 4, 2, skin); p(23, 29 - (tap ? 0 : slow), 4, 2, skin);
    } else if (mood === "researching") {
      const turn = Math.floor(frame / 6) % 4 === 0;
      p(13, 22, 14, 9, "#e8e3d6"); p(20, 22, 1, 9, "#bdb6a4");
      for (const y of [24, 26, 28]) { p(14, y, 5, 1, "#8d93a0"); p(22, y, turn ? 2 : 4, 1, "#8d93a0"); }
      p(12, 26, 2, 3, skin); p(26, 26, 2, 3, skin);
    } else if (mood === "paused") {
      p(13, 29, 4, 2, skin); p(20, 21, 5, 5, "#c9d1da"); p(25, 22, 1, 3, "#c9d1da"); p(24, 24, 3, 3, skin);
      p(21 + slow, 18, 1, 2, c.steam); p(23 - slow, 16, 1, 2, c.steam);
    } else if (mood === "stopped") { p(12, 25, 16, 3, shade); p(14, 26, 3, 2, skin); p(23, 25, 3, 2, skin); }
  }
  function sleeper() {
    const rise = Math.floor(frame / 6) % 2, [skin, dark] = look.skin;
    s(13, 22 - rise, 14, 9, shade); s(8, 27, 24, 4, look.shirt); s(8, 29, 3, 2, skin); s(29, 29, 3, 2, skin);
    s(15, 19 - rise, 10, 6, look.style === "bald" ? skin : look.hair); s(14, 21 - rise, 12, 4, look.style === "bald" ? skin : look.hair);
    s(15, 25 - rise, 10, 3, skin); s(17, 26 - rise, 2, 1, dark); s(21, 26 - rise, 2, 1, dark);
    if (look.style === "bun") s(18, 16 - rise, 4, 3, look.hair);
  }
  function monitor(x, main) {
    raw(x, 15, 16, 13, c.metal); raw(x + 6, 28, 4, 2, c.metal); raw(x + 4, 30, 8, 1, c.metal);
    const off = mood === "offline" || mood === "asleep";
    raw(x + 1, 16, 14, 11, off ? c.screenOff : c.screen);
    if (off) return;
    if (mood === "stopped") { raw(x + 5, 19, 6, 6, c.bad); return; }
    if (!main) {  // the analyst's second screen is scenery: lines of notes, or a test running
      for (let i = 0; i < 4; i++) raw(x + 2, 18 + i * 2, 3 + (i * 5 + (mood === "testing" || mood === "researching" ? frame >> 2 : 0)) % 9, 1, i % 2 ? c.dim : c.neutral);
      return;
    }
    if (curve.length < 2) { if (slow) raw(x + 2, 24, 2, 1, c.dim); return; }
    // the person's own recorded line, squeezed into 12 columns
    const at = Array.from({ length: 12 }, (_, i) => curve[Math.round(i * (curve.length - 1) / 11)][1]);
    const lo = Math.min(...at), span = Math.max(...at) - lo, color = !move || Math.abs(move.change) < 5e-5 ? c.neutral : move.change > 0 ? c.good : c.bad;
    let prev = null;
    at.forEach((v, i) => {
      const y = 25 - Math.round(span ? (v - lo) / span * 8 : 4), top = prev == null ? y : Math.min(y, prev + Math.sign(y - prev));
      raw(x + 2 + i, top, 1, prev == null ? 1 : Math.max(1, Math.abs(y - prev)), color); prev = y;
    });
  }
  function flask(x) {
    raw(x + 2, 20, 3, 4, c.glass); raw(x + 1, 24, 5, 2, c.glass); raw(x, 26, 7, 5, c.glass); raw(x + 1, 27, 5, 3, "#4fae8b");
    raw(x + 2 + beat, 25 - (frame % 3), 1, 1, "#8fe0c2"); raw(x + 4 - beat, 21 - (frame % 4), 1, 1, "#8fe0c2"); raw(x + 3, 16 - (frame % 3), 1, 1, "#8fe0c2");
  }
  function prop(kind) {
    if (kind === "cup") { s(4, 27, 4, 4, "#c9d1da"); s(8, 28, 1, 2, "#c9d1da"); s(5, 27, 2, 1, "#5a3b28"); }
    if (kind === "tube") { s(3, 26, 7, 1, c.metal); s(3, 30, 7, 1, c.metal); s(4, 23, 2, 7, c.glass); s(4, 26, 2, 4, "#4fae8b"); s(7, 24, 2, 6, c.glass); s(7, 27, 2, 3, "#c28a4a"); }
    if (kind === "scale") { s(6, 21, 1, 9, "#c2a25a"); s(4, 30, 5, 1, "#c2a25a"); s(2, 22, 9, 1, "#c2a25a"); s(1, 25, 4, 1, "#d8bd78"); s(8, 25, 4, 1, "#d8bd78"); s(2, 23, 1, 2, c.dim); s(10, 23, 1, 2, c.dim); }
    if (kind === "ruler") { for (let i = 0; i < 8; i++) s(2 + i, 29 - i, 2, 2, "#d3b665"); s(4, 28, 1, 1, "#4a3f25"); s(6, 26, 1, 1, "#4a3f25"); s(8, 24, 1, 1, "#4a3f25"); }
    if (kind === "dip") { s(2, 28, 8, 3, "#8a5a4a"); s(3, 27, 6, 1, "#9cbf6a"); s(6, 23, 1, 4, "#e0b45c"); s(5, 24, 3, 2, "#e0b45c"); }
    if (kind === "rocket") { s(5, 20, 2, 2, "#c65a4e"); s(4, 22, 4, 6, "#d5dbe2"); s(5, 23, 2, 2, "#4a7ba0"); s(3, 26, 1, 3, "#c65a4e"); s(8, 26, 1, 3, "#c65a4e"); s(5, 28, 2, 3, "#e0a13c"); }
    if (kind === "bonsai") { s(3, 29, 7, 2, "#7a4b3a"); s(6, 25, 1, 4, "#6a4a32"); s(3, 22, 7, 3, "#5f8f56"); s(5, 20, 4, 2, "#6fa565"); s(2, 24, 3, 2, "#6fa565"); }
  }
  function panic() {
    p(12, 8 + (frame % 4), 1, 2, "#7cc4ee"); p(27, 7 + ((frame + 2) % 4), 1, 2, "#7cc4ee");
    const fly = (x, k) => { const t = (frame + k) % 10; s(x + (t % 4 < 2 ? 0 : 1), 12 - t, 4, 3, "#e8e3d6"); s(x + 1 + (t % 4 < 2 ? 0 : 1), 13 - t, 2, 1, "#8d93a0"); };
    fly(3, 0); fly(33, 5);
  }
  function confetti() {
    ["#e0b45c", "#6fb3d9", "#c678a8", "#6fbf7a", "#e0b45c", "#d98a6a", "#6fb3d9"].forEach((color, i) => s(3 + i * 6, (i * 7 + frame) % 20, 1 + i % 2, 1, color));
  }
  function snore() {
    const z = (x, y, n) => { s(x, y, n, 1, c.neutral); for (let i = 1; i < n - 1; i++) s(x + n - 1 - i, y + i, 1, 1, c.neutral); s(x, y + n - 1, n, 1, c.neutral); };
    const step = Math.floor(frame / 6) % 3;
    z(26, 15, 3); if (step > 0) z(29, 9, 4); if (step > 1) z(33, 2, 5);
  }
}

// The back wall: windows onto a city that is lit by day while the stock market is open.
// `spans` are the free stretches of wall beside the board; each holds as many whole windows as fit.
export function drawWall(ctx, w, h, spans, open, c) {
  const raw = (x, y, width, height, color) => { ctx.fillStyle = color; ctx.fillRect(x, y, width, height); };
  raw(0, 0, w, h, c.wall); raw(0, h - 4, w, 4, c.skirting); raw(0, h - 5, w, 1, c.wallEdge);
  const windows = spans.flatMap(([from, to]) => { const n = Math.floor((to - from) / 64), step = (to - from) / n;
    return Array.from({ length: n }, (_, k) => Math.round(from + k * step + (step - 54) / 2)); });
  windows.forEach((x, i) => {
    const y = 5, height = h - 16;
    raw(x - 1, y - 1, 56, height + 2, c.frame);
    raw(x, y, 54, height, open ? c.day : c.night);
    if (open) { if (i === 0) raw(x + 6, y + 4, 5, 5, "#f0d78a"); raw(x + 25, y + 5, 12, 2, c.cloud); raw(x + 28, y + 3, 6, 2, c.cloud); }
    else { if (i === 0) { raw(x + 6, y + 4, 5, 5, "#d9dde6"); raw(x + 8, y + 3, 4, 4, c.night); } for (let k = 0; k < 7; k++) raw(x + (k * 23 + i * 11) % 52, y + (k * 7 + i * 3) % 10, 1, 1, "#aeb9cc"); }
    for (let b = 0, bx = 0; bx < 54; b++) {
      const bw = 6 + (b * 5 + i * 3) % 6, bh = 8 + (b * 11 + i * 7) % (height - 14), width = Math.min(bw, 54 - bx);
      raw(x + bx, y + height - bh, width, bh, open ? c.cityDay : c.cityNight);
      for (let wy = 2; wy < bh - 1; wy += 3) for (let wx = 1; wx < width - 1; wx += 2) if ((wx * 7 + wy * 5 + b * 3 + i) % 4 === 0) raw(x + bx + wx, y + height - bh + wy, 1, 1, open ? c.paneDay : "#d9b765");
      bx += bw + 1;
    }
    raw(x + 26, y, 1, height, c.frame); raw(x - 3, y + height + 1, 60, 2, c.sill);
  });
}
