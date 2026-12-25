// The building beside every page: the menu, drawn from live records. ../building.mjs draws it.
import { buildingState } from "../ui-model.mjs";
import { drawBuilding, drawRoom, palette, plan, ROOM_H } from "../building.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { api } from "../core/api.mjs";
import { t } from "../core/i18n.mjs";

export const compact = matchMedia("(max-width: 900px)");  // below this the building is behind the Lift button
const still = matchMedia("(prefers-reduced-motion: reduce)");
const canvas = $("#house-canvas"), banner = $("#room-canvas"), house = $("#house");
// Until the first update, and signed out, nothing is known about the desk: the building is dark and its rooms are empty.
const NOBODY = { sign: t("PAPER MONEY"), alive: false, halt: false, stopped: false, paused: false, operator: true, hour: new Date().getHours(), minute: new Date().getMinutes(), stocks: { open: false, change: 0 }, crypto: { open: false, change: 0 },
  analyst: null, where: null, team: [], passed: 0, failed: 0, running: false, gates: [], books: [], curve: [], strategies: 0, probes: 0, positions: 0, orders: 0, exposure: 0, drawdown: 0, spend: 0, graves: 0 };
let layout = null, scale = 1, facts = NOBODY, lift = null, timer = null, open = false;
const theme = () => document.documentElement.dataset.theme;
const here = () => document.documentElement.dataset.room || "overview";

// On a phone the building stands in the lobby, under the chart. Everywhere else it is beside the page or a sheet above it.
export function placeHouse(sheet = open) {
  open = sheet;
  const inLobby = compact.matches && !open && here() === "overview";
  if (inLobby && house.parentElement === $("#app")) $("#performance-card").after(house);
  else if (!inLobby && house.parentElement !== $("#app")) $(".lift-bar").after(house);
  house.classList.toggle("open", open && compact.matches);
  measure();
}
let measured = "";
function measure() {
  const width = house.clientWidth, wide = $("#dashboard").clientWidth;
  const size = () => [width, wide, $("#desk-menu").offsetHeight, compact.matches].join();
  if (size() === measured) return;  // resizing a canvas clears it, so every room would be drawn again
  measureHouse(width);
  measured = size();  // the menu is as tall as the building just made it
  if (wide) {
    const k = 2;
    banner.width = Math.ceil(wide * (compact.matches ? 1 : .48) / k); banner.height = ROOM_H;  // beside the title, above it on a phone
    banner.style.width = `${banner.width * k}px`; banner.style.height = `${ROOM_H * k}px`;
  }
  paint(true);
}
function measureHouse(width) {
  if (!width) return;  // folded away behind the Lift button
  scale = width >= 420 ? 2 : 1;  // the lobby of a wide window, or a tablet
  const W = Math.floor(width / scale);
  layout = plan(W, scale === 2 ? { sign: 12, sky: compact.matches ? 44 : 74, side: 7 } : { sign: compact.matches ? 24 : 19, sky: compact.matches ? 78 : 92, side: 3 });
  canvas.width = W; canvas.height = layout.H;
  canvas.style.width = `${W * scale}px`; canvas.style.height = `${layout.H * scale}px`;
  house.style.setProperty("--sign", `${layout.sign * scale}px`);
  house.style.setProperty("--house-h", `${layout.H * scale}px`);
  for (const link of $("#rooms").children) {
    const b = layout.rooms[link.dataset.nav];
    for (const [k, v] of [["left", b.x], ["top", b.y], ["width", b.w], ["height", b.h]]) link.style[k] = `${v * scale}px`;
  }
  house.style.setProperty("--house-total", `${$("#desk-menu").offsetHeight}px`);
}
// `frame` counts eighths of a second; the lift moves in between. Reduced motion gets one still picture with the lift in place.
// `all` also draws what is scrolled out of sight, so it is right when it scrolls in.
function paint(all = false) {
  const frame = still.matches ? null : Math.floor(performance.now() / 125);
  if (all || seen(banner)) drawRoom(banner.getContext("2d"), here(), 0, 0, banner.width, facts, frame, palette(theme()));
  if (!layout) return false;
  const goal = layout.stops[here()];
  const gap = goal - (lift ?? goal);
  lift = still.matches || Math.abs(gap) < 1.5 ? goal : lift + Math.sign(gap) * Math.min(Math.abs(gap), Math.max(1.5, Math.abs(gap) * .16));
  if (all || seen(canvas)) drawBuilding(canvas.getContext("2d"), layout, facts, frame, theme(), lift);
  return lift !== goal;
}
function seen(el) {
  const box = el.getBoundingClientRect();
  return box.width > 0 && box.bottom > 0 && box.top < innerHeight;
}
// Runs only while someone can see it, and never with reduced motion.
function animate() {
  clearTimeout(timer); timer = null;
  if (document.hidden || still.matches || $("#app").classList.contains("hidden")) return;
  const moving = paint();
  timer = setTimeout(animate, moving ? 40 : 125);
}
// New figures, a new page or a new theme.
export function renderHouse() {
  if (state.s) facts = buildingState(state.s, state.equityRows, state.research, { operator: isOperator() });
  paint(true);
  if (!timer) animate();
}
export async function loadResearchTotals() {
  state.research = await api("/api/research/summary");
  renderHouse();
}
document.addEventListener("visibilitychange", animate);
still.addEventListener("change", () => { paint(true); animate(); });
compact.addEventListener("change", () => placeHouse(false));
new ResizeObserver(() => measure()).observe(house);
new ResizeObserver(() => measure()).observe($("#dashboard"));
state.charts.house = { theme: () => { paint(true); drawGate(); } };

export function drawGate() {
  const gate = $("#login-canvas"), box = gate.parentElement;
  if (!box.clientWidth) return;
  const k = box.clientWidth < 500 ? 1 : 2, W = Math.floor(box.clientWidth / k), pl = plan(W, { sign: 8, sky: 60, side: 7 });
  gate.width = W; gate.height = pl.H; gate.style.width = `${W * k}px`; gate.style.height = `${pl.H * k}px`;
  drawBuilding(gate.getContext("2d"), pl, NOBODY, null, theme(), pl.stops.overview);
}
new ResizeObserver(drawGate).observe($("#login-canvas").parentElement);

// What each room counts, for the dialog under the building.
export const ROOM_RULES = [
  [t("Time machine"), t("The clock shows this computer's time.")],
  [t("Market"), t("One board for stocks, one for crypto: up, down or closed.")],
  [t("Journal"), t("The analyst sits here unless a test is running (then: Research) or an order was just filled (then: Trading floor).")],
  [t("Research"), t("One jar per tested idea, or per few ideas once the shelves are full. Green passed every gate.")],
  [t("Gates"), t("One arch per gate. The heap in front of it is how many ideas it has stopped.")],
  [t("Trading floor"), t("One desk per live strategy or probe, as many as fit.")],
  [t("Scoreboard"), t("One bar per simulated account, against its own benchmark. The yellow bar is this desk.")],
  [t("Strategies"), t("Green cards are live strategies, pink cards are probes.")],
  [t("Lobby"), t("The screen draws the paper account's own recorded value.")],
  [t("Orders"), t("One parcel per open position, one letter per order still waiting.")],
  [t("Limits"), t("Two dials: how much of the exposure and drawdown limits is used.")],
  [t("System"), t("The racks blink while the worker runs. The tank fills with this month's AI spend.")],
  [t("Graveyard"), t("One stone per idea that failed or strategy that was retired.")],
  [t("The lights"), t("Out when the worker is offline, red when a stop or halt is on.")],
];
