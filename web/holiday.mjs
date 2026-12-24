// Christmas on the building: snow on the roof, lights along the ceilings and a tree in the lobby. Loaded only when it is switched on.
// The falling snow on the page, its lights and its colors are CSS: "Christmas" in app.css. Nothing here stands for a figure.
import { decorateWith } from "./building.mjs";
import { state } from "./core/state.mjs";

const BULBS = ["#e2523c", "#ffcf5a", "#4fc06a", "#79b8f0"], SNOW = "#f4fafd", SHADE = "#cfe0ea";
// A wire with a bulb every eight pixels. One in four rests at a time.
function lights(r, w, t) {
  for (let x = 2, i = 0; x < w - 2; x += 8, i++) {
    r(x, 1, 3, 1, "#24413a"); r(x + 3, 2, 3, 1, "#24413a"); r(x + 6, 1, 2, 1, "#24413a");
    r(x + 3, 3, 2, 2, (Math.floor(t / 6) + i) % 4 ? BULBS[i % 4] : "#5b5148");
  }
}
function tree(r, x, base, t, p) {
  const green = p.night ? "#2f7a4a" : "#2f8a50", dark = p.night ? "#22603a" : "#24703f";
  r(x + 6, base - 3, 3, 3, "#7f5236");
  for (let i = 0; i < 9; i++) { const half = 1 + i % 3 + Math.floor(i / 3) * 2; r(x + 7 - half, base - 21 + i * 2, half * 2 + 1, 2, i % 3 === 2 ? dark : green); }
  r(x + 6, base - 24, 3, 3, "#ffcf5a");
  [[6, 17], [9, 13], [4, 10], [10, 7], [6, 5], [2, 4]].forEach(([dx, up], i) => r(x + dx, base - up, 1, 1, (Math.floor(t / 5) + i) % 3 ? BULBS[i % 4] : SNOW));
}
const DECOR = {
  room(key, r, w, H, t, p) {
    if (key === "graveyard") { r(0, H - 10, w, 2, SNOW); for (let x = 4; x < w; x += 11) r(x, H - 11, 5, 1, SNOW); return; }
    if (key !== "pipeline" && key !== "performance" && key !== "system") lights(r, w, t);
    if (key === "overview") tree(r, w - 16, H - 2, t, p);
  },
  // `top` is the roof line; `tank` where the water tank stands.
  roof(r, W, top, side, sky, t) {
    r(side - 3, top - 8, W - side * 2 + 6, 3, SNOW); r(side - 3, top - 5, W - side * 2 + 6, 1, SHADE);
    for (let x = side; x < W - side - 6; x += 13) { r(x, top - 9, 7, 1, SNOW); r(x + 3, top - 4, 1, 1 + x % 3, SNOW); }
    r(W - side - 38, top - 28, 24, 3, SNOW); r(W - side - 35, top - 29, 16, 1, SNOW);
    for (let i = 0; i < Math.round(W / 9); i++) r((i * 47 + Math.floor(t / (5 + i % 3))) % W, (i * 31 + Math.floor(t * (1 + i % 3) / 3)) % (sky - 6), 1 + i % 2, 1 + i % 2, SNOW);
  },
};
export function decorate(on) {
  decorateWith(on ? DECOR : null);
  state.charts.house?.theme();
}
