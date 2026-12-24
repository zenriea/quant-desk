// Pixel art for the trading floor, drawn with plain rectangles. It only draws: moods and figures come from floorCast().
const SKIN = [["#f0c8a4", "#d3a27c"], ["#dba57c", "#b98058"], ["#a9714c", "#875636"], ["#74492f", "#593521"]];
const HAIR = ["#2b2422", "#5a3b28", "#b98d4f", "#7d7f86", "#8a4030"];
const SHIRT = ["#8f4a4a", "#4a6d8f", "#5d8a6b", "#a8803f", "#6a5a8f", "#4d8791", "#a0607a"];
const STYLES = ["short", "long", "bun", "curly", "bald", "side", "mohawk", "ponytail", "bob"];
// The twelve rivals. A style keeps its theme in both markets: stock rivals wear business dress, crypto rivals wear what they like.
// [skin, hair, style, outfit, shirt, accent, hat, glasses, thing on the desk, desk front, desk color, habit]
const RIVALS = {
  "NASDAQ-Equal weight": [2, "#7d7f86", "bun", "suit", "#4a6590", "#c2a25a", null, true, "scale", 0, 0, 0],
  "NASDAQ-20-day trend": [0, "#b98d4f", "side", "waistcoat", "#dfe4ea", "#4f7a60", null, false, "ruler", 1, 2, 3],
  "NASDAQ-Weekly momentum": [1, "#8a4030", "short", "double", "#80475f", "#e0b45c", null, false, "trophy", 5, 1, 2],
  "NASDAQ-Dip buyer": [3, "#2b2422", "bald", "bowtie", "#3f7079", "#d98a6a", null, false, "dip", 3, 3, 1],
  "NASDAQ-Breakout chaser": [1, "#5a3b28", "curly", "pinstripe", "#5d6375", "#c65a4e", null, false, "rocket", 2, 0, 2],
  "NASDAQ-Low volatility": [0, "#a9abb1", "long", "pearls", "#6d7550", "#f1ece0", null, true, "bonsai", 4, 2, 1],
  "CRYPTO-Equal weight": [3, "#2b2422", "afro", "stripes", "#dfe4ea", "#4a6d8f", null, false, "blocks", 5, 3, 3],
  "CRYPTO-20-day trend": [1, "#5a3b28", "long", "hoodie", "#46705a", "#c9d1da", "beanie", false, "calendar", 2, 2, 0],
  "CRYPTO-Weekly momentum": [2, "#2b2422", "short", "tee", "#a0508a", "#e9d9a3", "cap", false, "stopwatch", 0, 1, 1],
  "CRYPTO-Dip buyer": [0, "#8a4030", "bob", "hawaii", "#4fa0a8", "#f0d78a", "snorkel", false, "duck", 4, 0, 2],
  "CRYPTO-Breakout chaser": [2, "#c65a4e", "mohawk", "leather", "#3c3f4a", "#c65a4e", null, false, "flag", 3, 1, 3],
  "CRYPTO-Low volatility": [1, "#2b2422", "ponytail", "turtleneck", "#6f8578", "#b9c7b4", "headphones", false, "teapot", 1, 3, 0],
};
export const PERSON_H = 46;
export const personWidth = (role) => role === "analyst" ? 80 : 48;
const tones = new Map();
export function tone(hex, by) {  // a darker (by < 1) or lighter shade of the same color
  const key = hex + by;
  if (!tones.has(key)) tones.set(key, "#" + hex.match(/[0-9a-f]{2}/gi).map((v) => Math.min(255, Math.round(parseInt(v, 16) * by)).toString(16).padStart(2, "0")).join(""));
  return tones.get(key);
}

// The same person always looks the same, and no two on the floor look alike: ids step through lists of
// 9, 7, 5 and 4, which only line up again after 1,260 strategies.
function lookOf({ role, name, venue, id }) {
  if (role === "analyst") return { skin: SKIN[1], hair: HAIR[0], style: "side", glasses: true, outfit: "suit", shirt: "#6f8fb8", accent: "#2f3b4d", front: 0, wood: 0, habit: 0, phase: 0 };
  const rival = RIVALS[`${venue}-${name}`];
  if (rival) {
    const [skin, hair, style, outfit, shirt, accent, hat, glasses, prop, front, wood, habit] = rival;
    return { skin: SKIN[skin], hair, style, outfit, shirt, accent, hat, glasses, prop, front, wood, habit, phase: front * 5 + habit * 3 + wood * 7 };
  }
  const i = id || name.length, probe = role === "probe", color = SHIRT[i % 7];
  return { skin: SKIN[i % 4], hair: HAIR[i % 5], style: STYLES[i % 9], outfit: probe ? "coat" : ["suit", "cardigan", "stripes", "turtleneck"][(i >> 2) % 4], shirt: probe ? "#d5dbe2" : color,
    accent: probe ? color : "#e3e6ea", glasses: i % 3 === 0, prop: probe ? ["tubes", "microscope", "flask"][i % 3] : ["mug", "cactus", "lamp", "books", "fishbowl"][i % 5], front: i % 6, wood: (i >> 1) % 4, habit: (i + (i >> 2)) % 4, phase: i * 5 };
}

// `frame` counts up while the floor is animated; null draws the still pose.
export function drawPerson(ctx, person, frame, c) {
  const { mood, role, curve, move } = person, look = lookOf(person), wide = role === "analyst", W = personWidth(role), ox = wide ? 20 : 0, habit = look.habit;
  const f = frame == null ? 0 : frame + look.phase;
  ctx.clearRect(0, 0, W, PERSON_H);
  const raw = (x, y, w, h, color) => { ctx.fillStyle = color; ctx.fillRect(x, y, w, h); };
  const beat = f % 2, slow = Math.floor(f / 4) % 2, lazy = Math.floor(f / 7) % 4;
  const panic = mood === "panicking", party = mood === "celebrating", hiding = panic && habit === 1;
  const sway = panic ? [0, 1, 0, -1][f % 4] : party && habit === 2 ? [-1, 0, 1, 0][(f >> 1) % 4] : 0, hop = party && habit !== 2 ? [0, 1, 2, 1][f % 4] : 0;
  const p = (x, y, w, h, color) => raw(x + ox + sway, y - hop, w, h, color);  // the person
  const s = (x, y, w, h, color) => raw(x + ox, y, w, h, color);               // things that stay put
  const [skin, skinDark] = look.skin, { shirt, accent, hair } = look, shade = tone(shirt, .76), INK = "#1c2027", PAPER = "#e8e3d6", GREY = "#c9d1da";

  raw(2, 43, W - 4, 2, c.shadow);
  s(12, 17, 16, 14, c.chair); s(13, 16, 14, 1, c.chair);
  if (mood === "asleep" && habit % 2) { torso(); head(16, 10); s(11, 21, 3, 9, shade); s(26, 21, 3, 9, shade); }  // leaning back
  else if (mood === "asleep") sleeper();
  else if (hiding) head(15, 20);
  else if (mood !== "offline") { torso(); head(15, 8); arms(); }
  desk();
  if (!["asleep", "offline"].includes(mood)) hands();
  monitor(W - 18, true);
  if (wide) monitor(3, false);
  if (wide && mood === "testing") prop("flask", ox + 4); else if (look.prop) prop(look.prop, ox + 2);
  if (panic) sweat();
  if (party) confetti();
  if (mood === "asleep") snore();

  function torso() {
    p(18, 17, 4, 3, skinDark); p(14, 19, 12, 1, shirt); p(13, 20, 14, 11, shirt); p(13, 29, 14, 2, shade);
    const wear = {
      suit() { p(18, 19, 4, 4, "#e3e6ea"); p(19, 20, 2, 5, accent); p(17, 20, 1, 6, shade); p(22, 20, 1, 6, shade); p(24, 23, 2, 1, accent); },
      cardigan() { p(18, 19, 4, 11, accent); p(17, 20, 1, 10, shade); p(22, 20, 1, 10, shade); for (const y of [22, 25, 28]) p(23, y, 1, 1, PAPER); },
      pinstripe() { for (const x of [14, 16, 24, 26]) p(x, 20, 1, 11, tone(shirt, 1.35)); p(18, 19, 4, 5, "#e3e6ea"); p(19, 20, 2, 6, accent); p(17, 20, 1, 6, shade); p(22, 20, 1, 6, shade); p(24, 22, 2, 2, accent); },
      waistcoat() { p(15, 20, 10, 11, accent); p(18, 19, 4, 4, shirt); p(19, 20, 2, 5, "#2f3b4d"); p(15, 20, 1, 11, tone(accent, .7)); p(24, 20, 1, 11, tone(accent, .7)); for (const y of [26, 28, 30]) p(20, y, 1, 1, "#e0b45c"); },
      double() { p(17, 19, 6, 4, "#e3e6ea"); p(19, 20, 2, 4, "#2f3b4d"); p(16, 20, 1, 5, shade); p(23, 20, 1, 5, shade); for (const y of [25, 28]) { p(17, y, 1, 1, accent); p(22, y, 1, 1, accent); } p(24, 23, 2, 1, "#e3e6ea"); },
      bowtie() { p(17, 19, 6, 9, "#e3e6ea"); p(17, 20, 2, 2, accent); p(21, 20, 2, 2, accent); p(19, 20, 2, 1, tone(accent, .7)); p(16, 20, 1, 9, INK); p(23, 20, 1, 9, INK); p(20, 24, 1, 1, INK); p(20, 26, 1, 1, INK); },
      pearls() { p(17, 19, 6, 6, accent); for (const [x, y] of [[17, 19], [18, 20], [19, 21], [20, 21], [21, 20], [22, 19]]) p(x, y, 1, 1, "#b9c3d6"); p(16, 20, 1, 7, shade); p(23, 20, 1, 7, shade); p(20, 27, 1, 1, "#e0b45c"); p(24, 22, 2, 2, "#e0b45c"); },
      stripes() { for (const y of [21, 24, 27]) p(13, y, 14, 1, accent); },
      hoodie() { p(14, 17, 12, 3, shade); p(18, 18, 4, 2, skinDark); p(17, 21, 1, 4, accent); p(22, 21, 1, 4, accent); p(16, 26, 8, 3, shade); },
      tee() { p(17, 19, 6, 1, skinDark); p(17, 22, 6, 5, accent); p(19, 23, 2, 3, shirt); },
      hawaii() { p(18, 19, 4, 3, skin); for (const [x, y] of [[14, 21], [16, 25], [23, 23], [25, 27], [20, 27], [14, 28]]) { p(x, y, 2, 1, accent); p(x, y + 1, 1, 1, "#e7f1ee"); } },
      leather() { p(17, 19, 6, 7, "#d5d8de"); p(16, 19, 2, 6, tone(shirt, 1.5)); p(22, 19, 2, 6, tone(shirt, 1.5)); p(20, 25, 1, 6, "#aab0ba"); p(24, 26, 2, 1, "#aab0ba"); },
      turtleneck() { p(17, 17, 6, 3, shirt); p(17, 18, 6, 1, shade); p(13, 25, 14, 1, shade); },
      coat() { p(18, 19, 4, 12, accent); p(17, 20, 1, 11, shade); p(22, 20, 1, 11, shade); p(24, 23, 2, 2, accent); },
    };
    wear[look.outfit]();
  }
  function hairOn(x, y) {
    const { style } = look;
    if (style === "bald") { p(x + 1, y + 1, 8, 1, skin); return; }
    if (style === "mohawk") { p(x + 1, y + 1, 8, 1, skin); p(x + 3, y - 3, 4, 5, hair); p(x + 4, y - 4, 2, 1, hair); return; }
    if (style === "afro") { p(x - 1, y - 3, 12, 6, hair); p(x - 2, y - 2, 14, 7, hair); p(x + 1, y + 4, 8, 2, skin); return; }
    p(x + 1, y, 8, 1, hair); p(x, y + 1, 10, 2, hair); p(x, y + 3, 1, 2, hair); p(x + 9, y + 3, 1, 2, hair);
    if (style === "long") { p(x - 1, y + 2, 2, 10, hair); p(x + 9, y + 2, 2, 10, hair); }
    if (style === "bun") { p(x + 3, y - 3, 4, 3, hair); p(x + 4, y - 4, 2, 1, hair); }
    if (style === "curly") { p(x - 1, y, 2, 5, hair); p(x + 9, y, 2, 5, hair); p(x + 1, y - 1, 3, 1, hair); p(x + 6, y - 1, 3, 1, hair); }
    if (style === "side") p(x + 1, y + 3, 5, 1, hair);
    if (style === "ponytail") { p(x + 10, y + 2, 2, 2, hair); p(x + 11, y + 4, 2, 6, hair); }
    if (style === "bob") { p(x - 1, y + 1, 2, 8, hair); p(x + 9, y + 1, 2, 8, hair); p(x + 1, y + 3, 8, 1, hair); }
  }
  function hatOn(x, y) {
    if (look.hat === "beanie") { p(x + 1, y - 2, 8, 3, "#b0574f"); p(x, y + 1, 10, 2, "#c97a6c"); p(x + 4, y - 3, 2, 1, PAPER); }
    if (look.hat === "cap") { p(x + 1, y - 1, 8, 2, "#d08a3f"); p(x, y + 1, 10, 2, "#d08a3f"); p(x - 3, y + 2, 4, 1, "#a96c2d"); }
    if (look.hat === "snorkel") { p(x + 1, y - 1, 8, 4, "#e08a3f"); p(x + 2, y, 6, 2, "#a8d8e8"); p(x + 11, y - 3, 1, 9, "#e08a3f"); p(x + 11, y - 4, 1, 2, "#e7f1ee"); }
    if (look.hat === "headphones") { p(x, y - 1, 10, 1, "#4a5160"); p(x - 1, y, 1, 4, "#4a5160"); p(x + 10, y, 1, 4, "#4a5160"); p(x - 2, y + 4, 2, 4, "#d98a6a"); p(x + 10, y + 4, 2, 4, "#d98a6a"); }
  }
  function head(x, y) {
    p(x + 1, y + 2, 8, 8, skin); p(x, y + 5, 1, 2, skinDark); p(x + 9, y + 5, 1, 2, skinDark); p(x + 2, y + 10, 6, 1, skinDark);
    if (look.style === "bald") { p(x + 1, y + 7, 8, 3, hair); p(x + 3, y + 7, 4, 2, skin); }
    hairOn(x, y); hatOn(x, y);
    const blink = (f % 23 === 5 && !panic && !party) || mood === "asleep";
    if (panic) {
      p(x + 2, y + 4, 2, 3, "#fff"); p(x + 6, y + 4, 2, 3, "#fff"); p(x + 3 - (slow && hiding ? 1 : 0), y + 5, 1, 1, INK); p(x + 7 - (slow && hiding ? 1 : 0), y + 5, 1, 1, INK);
      p(x + 4, y + 8, 2, habit === 3 ? 3 : 2, "#5d2426");
    } else if (party) {
      p(x + 2, y + 5, 2, 1, INK); p(x + 6, y + 5, 2, 1, INK); p(x + 3, y + 7, 4, 2, "#7c2f31"); p(x + 3, y + 7, 4, 1, "#fff");
    } else {
      const down = ["watching", "researching", "testing"].includes(mood) && slow ? 1 : 0;
      for (const eye of [x + 3, x + 6]) p(eye, y + 5 + (blink ? 1 : down), 1, blink ? 1 : 2 - down, blink ? skinDark : INK);
      if ((mood === "trading" && beat) || (mood === "asleep" && slow)) p(x + 4, y + 8, 2, 1, "#5d2426"); else p(x + 4, y + 8, 2, 1, skinDark);
    }
    if (look.glasses && !panic) { p(x + 2, y + 4, 3, 1, INK); p(x + 5, y + 4, 3, 1, INK); p(x + 2, y + 7, 3, 1, "#1c202755"); p(x + 5, y + 7, 3, 1, "#1c202755"); }
  }
  function arms() {
    const up = (x, y) => { p(x, y + 3, 3, 20 - y, shirt); p(x, y, 3, 3, skin); }, rest = (x) => p(x, 21, 3, 9, shade);
    if (party) {
      if (habit === 1) { up(27, beat ? 5 : 9); rest(11); }
      else if (habit === 2) { up(slow ? 10 : 8, slow ? 6 : 13); up(slow ? 29 : 27, slow ? 13 : 6); }
      else if (habit === 3) { p(11, 20, 3, 5, shirt); p(26, 20, 3, 5, shirt); p(12, 24, 6 - beat, 2, shirt); p(22 + beat, 24, 6 - beat, 2, shirt); p(17 - beat * 2, 22, 3, 4, skin); p(20 + beat * 2, 22, 3, 4, skin); }  // clapping
      else { up(10, 8); up(27, 8); }
    } else if (panic) {
      if (habit === 2) { up(8, beat ? 4 : 10); up(29, beat ? 10 : 4); }
      else if (habit === 3) { p(10, 19, 4, 6, shirt); p(26, 19, 4, 6, shirt); p(13, 14, 2, 5, skin); p(25, 14, 2, 5, skin); }
      else { p(9, 15, 3, 8, shirt); p(28, 15, 3, 8, shirt); p(11, 11, 3, 4, skin); p(26, 11, 3, 4, skin); }
    } else if (mood === "trading") {
      p(26, 17, 3, 6, shirt); p(25, 13, 2, 4, skin); p(26, 10, 2, 6, INK);
      if (beat) up(9, 10); else { p(8, 16, 5, 3, shirt); p(6, 14, 3, 3, skin); }
    } else { rest(11); if (mood !== "watching" || habit !== 1) rest(26); }
  }
  function hands() {
    if (hiding) { p(12, 29, 4, 3, skin); p(24, 29, 4, 3, skin); return; }
    if (mood === "testing" || (mood === "watching" && habit === 0)) {
      s(15, 30, 10, 2, c.metal); p(13, 29 - (slow ? beat : 0), 4, 2, skin); p(23, 29 - (slow ? 1 - beat : 0), 4, 2, skin);
    } else if (mood === "watching" && habit === 1) {  // chin on hand
      p(12, 29, 4, 2, skin); p(26, 22, 3, 8, shade); p(24, 20, 3, 5, shirt); p(22, 17, 4, 3, skin);
    } else if (mood === "paused" || (mood === "watching" && habit === 2)) {  // a hot drink
      const y = mood === "watching" && lazy === 1 ? 15 : 22;
      p(13, 29, 4, 2, skin); p(19, y, 5, 5, GREY); p(24, y + 1, 1, 3, GREY); p(23, y + 2, 3, 3, skin);
      if (y === 22) { p(20 + slow, 19, 1, 2, c.steam); p(22 - slow, 17, 1, 2, c.steam); }
    } else if (mood === "watching") {  // taking notes
      p(15, 28, 10, 3, PAPER); p(16, 29, 3 + lazy, 1, "#8d93a0"); p(12, 29, 3, 2, skin); p(22 + beat * slow, 26, 1, 3, "#d3b665"); p(23, 28, 4, 3, skin);
    } else if (mood === "researching") {
      p(13, 22, 14, 9, PAPER); p(20, 22, 1, 9, "#bdb6a4");
      for (const y of [24, 26, 28]) { p(14, y, 5, 1, "#8d93a0"); p(22, y, lazy ? 4 : 2, 1, "#8d93a0"); }
      p(12, 26, 2, 3, skin); p(26, 26, 2, 3, skin);
    } else if (mood === "stopped") { p(12, 25, 16, 3, shade); p(14, 26, 3, 2, skin); p(23, 25, 3, 2, skin); }
  }
  function sleeper() {
    const y = 20 - Math.floor(f / 6) % 2;
    s(13, y + 3, 14, 9, shade); s(8, 27, 24, 4, shirt); s(8, 29, 3, 2, skin); s(29, 29, 3, 2, skin);
    s(15, y + 2, 10, 7, skin); s(15, y + 2, 10, 4, ["bald", "mohawk"].includes(look.style) ? skin : hair);
    hairOn(15, y); hatOn(15, y);
    s(17, y + 7, 2, 1, skinDark); s(21, y + 7, 2, 1, skinDark);
  }
  function desk() {
    const base = c[`desk${look.wood}`], top = tone(base, 1.3), edge = tone(base, .78), books = ["#8f4a4a", "#4a6d8f", "#a8803f", "#5d8a6b", "#6a5a8f"];
    raw(1, 31, W - 2, 2, top);
    if (look.front === 2) { raw(3, 33, 3, 10, base); raw(W - 6, 33, 3, 10, base); raw(6, 33, W - 12, 2, edge); raw(6, 39, W - 12, 1, edge); return; }  // open table
    raw(2, 33, W - 4, 10, base); raw(2, 33, W - 4, 1, edge);
    if (look.front === 0) { raw(5, 36, 9, 5, edge); raw(6, 37, 7, 3, base); raw(9, 38, 1, 1, top); }
    if (look.front === 1) for (const y of [35, 39]) { raw(W - 17, y, 12, 3, edge); raw(W - 12, y + 1, 2, 1, top); }
    if (look.front === 3) for (let x = 6; x < W - 4; x += 5) raw(x, 34, 1, 9, edge);
    if (look.front === 4) { raw(5, 35, W - 10, 7, edge); for (let x = 6, i = 0; x < W - 9; x += 3, i++) if (i % 5 !== 3) raw(x, 36 + i % 2, 2, 6 - i % 2, books[i % 5]); }
    if (look.front === 5) { raw(5, 35, W / 2 - 6, 7, edge); raw(W / 2 + 1, 35, W / 2 - 6, 7, edge); raw(W / 2 - 3, 38, 1, 2, top); raw(W / 2 + 2, 38, 1, 2, top); }
  }
  function monitor(x, main) {
    raw(x, 15, 16, 13, c.metal); raw(x + 6, 28, 4, 2, c.metal); raw(x + 4, 30, 8, 1, c.metal);
    const off = mood === "offline" || mood === "asleep";
    raw(x + 1, 16, 14, 11, off ? c.screenOff : c.screen);
    if (off) return;
    if (mood === "stopped") { raw(x + 5, 19, 6, 6, c.bad); return; }
    if (!main) {  // the analyst's second screen is scenery: lines of notes, or a test running
      for (let i = 0; i < 4; i++) raw(x + 2, 18 + i * 2, 3 + (i * 5 + (mood === "testing" || mood === "researching" ? f >> 2 : 0)) % 9, 1, i % 2 ? c.dim : c.neutral);
      return;
    }
    if (curve.length < 2) { if (slow) raw(x + 2, 24, 2, 1, c.dim); return; }
    // the person's own recorded line, squeezed into 12 columns
    const at = Array.from({ length: 12 }, (_, i) => curve[Math.round(i * (curve.length - 1) / 11)][1]);
    const lo = Math.min(...at), span = Math.max(...at) - lo, color = !move || Math.abs(move.change) < 5e-5 ? c.neutral : move.change < 0 ? c.bad : role === "probe" ? c.probe : c.good;
    let prev = null;
    at.forEach((v, i) => {
      const y = 25 - Math.round(span ? (v - lo) / span * 8 : 4), top = prev == null ? y : Math.min(y, prev + Math.sign(y - prev));
      raw(x + 2 + i, top, 1, prev == null ? 1 : Math.max(1, Math.abs(y - prev)), color); prev = y;
    });
  }
  function prop(kind, x) {
    const q = (dx, y, w, h, color) => raw(x + dx, y, w, h, color), GOLD = "#c2a25a";
    const things = {
      mug() { q(2, 27, 4, 4, GREY); q(6, 28, 1, 2, GREY); q(3, 27, 2, 1, "#5a3b28"); },
      cactus() { q(1, 28, 6, 3, "#a0604a"); q(3, 21, 2, 7, "#5f8f56"); q(1, 23, 2, 1, "#5f8f56"); q(1, 21, 1, 3, "#5f8f56"); q(6, 22, 1, 3, "#5f8f56"); q(5, 24, 2, 1, "#5f8f56"); q(3, 20, 2, 1, "#d98a9a"); },
      lamp() { q(1, 30, 6, 1, c.metal); q(3, 22, 1, 8, c.metal); q(1, 19, 7, 3, "#a8803f"); q(2, 22, 5, 1, "#f0d78a"); },
      books() { q(0, 28, 9, 3, "#4a6d8f"); q(1, 25, 8, 3, "#8f4a4a"); q(0, 22, 7, 3, "#a8803f"); q(7, 29, 1, 1, PAPER); q(2, 26, 1, 1, PAPER); q(5, 23, 1, 1, PAPER); },
      fishbowl() { q(1, 23, 7, 7, c.glass); q(0, 25, 9, 4, c.glass); q(1, 26, 7, 3, "#4a86a0"); q(3 + slow, 27, 2, 1, "#e08a3f"); q(2, 30, 5, 1, c.metal); },
      tubes() { q(0, 26, 9, 1, c.metal); q(0, 30, 9, 1, c.metal); q(1, 23, 2, 7, c.glass); q(1, 26, 2, 4, accent); q(6, 24, 2, 6, c.glass); q(6, 27, 2, 3, "#c28a4a"); },
      microscope() { q(0, 30, 8, 1, c.metal); q(5, 22, 2, 8, c.metal); q(2, 19, 2, 6, GREY); q(3, 21, 3, 2, c.metal); q(1, 27, 5, 1, GREY); q(2, 26, 2, 1, accent); },
      flask() {
        const liquid = wide ? "#4fae8b" : accent;
        q(2, 20, 3, 4, c.glass); q(1, 24, 5, 2, c.glass); q(0, 26, 7, 5, c.glass); q(1, 27, 5, 3, liquid);
        if (mood === "testing") { q(2 + beat, 25 - f % 3, 1, 1, "#8fe0c2"); q(4 - beat, 21 - f % 4, 1, 1, "#8fe0c2"); q(3, 16 - f % 3, 1, 1, "#8fe0c2"); }
      },
      scale() { q(4, 21, 1, 9, GOLD); q(2, 30, 5, 1, GOLD); q(0, 22, 9, 1, GOLD); q(-1, 25, 4, 1, "#d8bd78"); q(6, 25, 4, 1, "#d8bd78"); q(0, 23, 1, 2, c.dim); q(8, 23, 1, 2, c.dim); },
      blocks() { ["#4a6d8f", "#a8803f", "#5d8a6b"].forEach((color, i) => { for (const y of [28, 25, 22]) { q(i * 3, y, 3, 3, color); q(i * 3, y, 3, 1, tone(color, 1.3)); } }); },
      ruler() { for (let i = 0; i < 8; i++) q(i, 29 - i, 2, 2, "#d3b665"); for (let i = 1; i < 7; i += 2) q(i + 1, 29 - i, 1, 1, "#4a3f25"); },
      calendar() { q(0, 22, 9, 9, PAPER); q(0, 22, 9, 2, "#b0574f"); for (let i = 0; i < 9; i++) q(1 + (i % 3) * 3, 25 + Math.floor(i / 3) * 2, 1, 1, i === 7 ? "#b0574f" : "#8d93a0"); },
      trophy() { q(1, 21, 7, 4, "#e0b45c"); q(0, 22, 9, 1, "#e0b45c"); q(2, 25, 5, 1, "#e0b45c"); q(4, 26, 1, 3, GOLD); q(2, 29, 5, 2, "#5a3b28"); q(2, 22, 1, 2, "#f6e3ae"); },
      stopwatch() { q(4, 20, 1, 2, c.metal); q(1, 22, 7, 7, GREY); q(0, 24, 9, 3, GREY); q(2, 23, 5, 5, "#f5f7fa"); q(4, 23, 1, 3, "#b0574f"); q(4, 25, 1 + slow, 1, "#b0574f"); q(2, 29, 5, 2, c.metal); },
      dip() { q(0, 28, 9, 3, "#8a5a4a"); q(1, 27, 7, 1, "#9cbf6a"); q(4, 23, 1, 4, "#e0b45c"); q(3, 24, 3, 2, "#e0b45c"); },
      duck() { q(0, 27, 8, 4, "#e8c04f"); q(0, 26, 2, 1, "#e8c04f"); q(4, 22, 4, 5, "#e8c04f"); q(8, 24, 2, 1, "#d9803f"); q(6, 23, 1, 1, INK); q(2, 28, 3, 1, "#c79f35"); },
      rocket() { q(3, 20, 2, 2, "#c65a4e"); q(2, 22, 4, 6, "#d5dbe2"); q(3, 23, 2, 2, "#4a7ba0"); q(1, 26, 1, 3, "#c65a4e"); q(6, 26, 1, 3, "#c65a4e"); q(3, 28, 2, 3, "#e0a13c"); },
      flag() { q(0, 29, 9, 2, "#6b7686"); q(1, 27, 7, 2, "#7d8896"); q(3, 25, 4, 2, GREY); q(4, 18, 1, 7, c.metal); q(5, 18, 4, 3 - slow, "#c65a4e"); },
      bonsai() { q(1, 29, 7, 2, "#7a4b3a"); q(4, 25, 1, 4, "#6a4a32"); q(1, 22, 7, 3, "#5f8f56"); q(3, 20, 4, 2, "#6fa565"); q(0, 24, 3, 2, "#6fa565"); },
      teapot() { q(1, 26, 6, 5, "#a86f5c"); q(2, 25, 4, 1, "#a86f5c"); q(3, 24, 2, 1, "#7a4b3a"); q(7, 27, 2, 1, "#a86f5c"); q(8, 26, 1, 1, "#a86f5c"); q(0, 27, 1, 3, "#a86f5c"); q(8 + slow, 22, 1, 2, c.steam); },
    };
    things[kind]();
  }
  function sweat() {
    const y = hiding ? 18 : 7;
    p(12, y + f % 4, 1, 2, "#7cc4ee"); p(27, y + (f + 2) % 4, 1, 2, "#7cc4ee");
    if (habit === 2) for (const [x, k] of [[2, 0], [34, 5]]) { const t = (f + k) % 10, dx = t % 4 < 2 ? 0 : 1; s(x + dx, 12 - t, 4, 3, PAPER); s(x + 1 + dx, 13 - t, 2, 1, "#8d93a0"); }
  }
  function confetti() {
    ["#e0b45c", "#6fb3d9", "#c678a8", "#6fbf7a", "#e0b45c", "#d98a6a", "#6fb3d9"].forEach((color, i) => s(3 + i * 6, (i * 7 + f) % 20, 1 + i % 2, 1, color));
  }
  function snore() {
    const z = (x, y, n) => { s(x, y, n, 1, c.neutral); for (let i = 1; i < n - 1; i++) s(x + n - 1 - i, y + i, 1, 1, c.neutral); s(x, y + n - 1, n, 1, c.neutral); };
    const step = Math.floor(f / 6) % 3;
    z(28, 11, 3); if (step > 0) z(31, 6, 4); if (step > 1) z(35, 0, 5);
  }
}

// A desk nobody uses, so a half-full row still reads as a row.
export function drawFreeDesk(ctx, c) {
  ctx.clearRect(0, 0, 48, PERSON_H);
  for (const [x, y, w, h, color] of [[2, 43, 44, 2, c.shadow], [1, 31, 46, 2, tone(c.desk1, 1.3)], [3, 33, 3, 10, c.desk1], [42, 33, 3, 10, c.desk1], [6, 33, 36, 2, tone(c.desk1, .78)]]) { ctx.fillStyle = color; ctx.fillRect(x, y, w, h); }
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
    else { if (i === 0) for (const [dy, dx, w] of [[0, 2, 2], [1, 1, 2], [2, 0, 3], [3, 0, 3], [4, 1, 5], [5, 2, 3]]) raw(x + 6 + dx, y + 3 + dy, w, 1, "#f3ead0"); for (let k = 0; k < 7; k++) raw(x + (k * 23 + i * 11) % 52, y + (k * 7 + i * 3) % 10, 1, 1, "#aeb9cc"); }
    for (let b = 0, bx = 0; bx < 54; b++) {
      const bw = 6 + (b * 5 + i * 3) % 6, bh = 8 + (b * 11 + i * 7) % (height - 14), width = Math.min(bw, 54 - bx);
      raw(x + bx, y + height - bh, width, bh, open ? c.cityDay : c.cityNight);
      for (let wy = 2; wy < bh - 1; wy += 3) for (let wx = 1; wx < width - 1; wx += 2) if ((wx * 7 + wy * 5 + b * 3 + i) % 4 === 0) raw(x + bx + wx, y + height - bh + wy, 1, 1, open ? c.paneDay : "#d9b765");
      bx += bw + 1;
    }
    raw(x + 26, y, 1, height, c.frame); raw(x - 3, y + height + 1, 60, 2, c.sill);
  });
}
