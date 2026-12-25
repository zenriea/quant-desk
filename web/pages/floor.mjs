// The trading floor view. ../floor.mjs draws it.
import { FLOOR_MOVES, floorCast, floorMarkets } from "../ui-model.mjs";
import { drawFreeDesk, drawPerson, drawWall, PERSON_H, personWidth } from "../floor.mjs";
import { $, state } from "../core/state.mjs";
import { t } from "../core/i18n.mjs";
import { dt, esc, LOCALE, pct } from "../core/format.mjs";
import { cssVar } from "../components/ui.mjs";
import { RIVAL, updatePipelineSection } from "./pipeline.mjs";

const shownName = (p) => p.role === "rival" ? RIVAL[p.name]?.[0] ?? p.name : p.name;
const MOOD = { stopped: t("Stopped"), offline: t("Away"), asleep: t("Asleep"), paused: t("On a break"), trading: t("Busy trading"), researching: t("Researching"), testing: t("Testing"),
  celebrating: t("Celebrating"), panicking: t("Panicking"), watching: t("Watching") };
const ROLE = { NASDAQ: { strategy: t("stocks strategy"), probe: t("stocks probe"), rival: t("stocks rival") }, CRYPTO: { strategy: t("crypto strategy"), probe: t("crypto probe"), rival: t("crypto rival") } };
// Who sits in each of the four lists in #floor-rooms, in page order, and what an empty one says.
const FLOOR_ROOMS = [[(p) => p.role === "analyst"], [(p) => ["strategy", "probe"].includes(p.role), t("No strategy or probe is live, so these desks are empty.")],
  ...["NASDAQ", "CRYPTO"].map((venue) => [(p) => p.role === "rival" && p.venue === venue, t("The comparison books start with the next market update.")])];
const lower = (text) => text.toLocaleLowerCase(LOCALE);
const stillFloor = matchMedia("(prefers-reduced-motion: reduce)");
const floorDesks = new Map();  // key -> { el, person }: desks stay mounted, so an update never drops keyboard focus
let floorTimer = null, floorFrame = 0, floorColors = {}, floorNoted = null;
$("#floor-key").innerHTML = `<p class="secondary">${t("Everything here follows stored records and moves nothing. The first rule that fits wins.")}</p><dl>${[
  [MOOD.stopped, t("An emergency stop, the drawdown limit or an integrity halt is on. Rivals stop with the floor here, but their simulated books keep updating.")],
  [MOOD.offline, t("The worker is offline.")], [MOOD.asleep, t("Their market is closed.")],
  [MOOD.trading, t("An order is open, or one filled in the last 15 minutes.")], [`${MOOD.researching}, ${lower(MOOD.testing)}`, t("The analyst's recorded activity.")],
  [MOOD.celebrating, t("Their own result rose {move} or more in about a day.", { move: pct(FLOOR_MOVES.own, 0, false) })],
  [MOOD.panicking, t("Stocks fell {stocks} or crypto fell {crypto} in about a day, or their own result fell {own}.", { stocks: pct(FLOOR_MOVES.NASDAQ, 1, false), crypto: pct(FLOOR_MOVES.CRYPTO, 0, false), own: pct(FLOOR_MOVES.own, 0, false) })],
  [MOOD.paused, t("The agent is paused. Rivals carry on.")], [MOOD.watching, t("None of the above.")]].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
export function renderFloor(s = state.s) {
  if (!s || $("#dashboard").dataset.view !== "floor") return;
  const cast = floorCast(s, state.equityRows), markets = floorMarkets(s, state.equityRows);
  const reading = (name, { open, move }, note = open ? t("open") : t("closed")) => `<div><dt>${esc(name)} <span>${note}</span></dt>
    <dd class="${!move?.change ? "" : move.change < 0 ? "fell" : "rose"}">${move ? pct(move.change) : "–"}</dd><dd class="since">${move ? t("since {when}", { when: dt(move.since) }) : t("no recent reading")}</dd></div>`;
  updatePipelineSection("#floor-board", reading(t("Stocks {symbol}", { symbol: s.account.benchmark_symbol }), markets.NASDAQ) + reading(t("Crypto {symbol}", { symbol: "BTC" }), markets.CRYPTO) + reading(t("Your desk"), markets.desk, t("equity")));
  for (const [key, { el }] of floorDesks) if (!cast.some((p) => p.key === key)) { el.remove(); floorDesks.delete(key); }
  document.querySelectorAll("#floor-rooms ul").forEach((list, room) => {
    const [belongs, empty] = FLOOR_ROOMS[room], people = cast.filter(belongs);
    const free = !people.length || room === 0 ? 0 : (columns(list) - people.length % columns(list)) % columns(list);
    if (!people.length) { if (!list.querySelector(".muted")) list.innerHTML = `<li class="muted">${empty}</li>`; return; }
    list.querySelector(".muted")?.remove();
    people.forEach((person, i) => {
      let desk = floorDesks.get(person.key);
      if (!desk) {
        const el = document.createElement("li"), w = personWidth(person.role);
        el.innerHTML = `<a class="floor-desk"><canvas width="${w}" height="${PERSON_H}" style="--w:${w}" aria-hidden="true"></canvas><b></b><span></span></a>`;
        el.querySelector("b").textContent = shownName(person);
        floorDesks.set(person.key, desk = { el });
        for (const [on, off] of [["focus", "blur"], ["pointerenter", "pointerleave"]]) {
          el.firstChild.addEventListener(on, () => { floorNoted = person.key; floorNote(); });
          el.firstChild.addEventListener(off, () => { floorNoted = null; floorNote(); });
        }
      }
      desk.person = person;
      const link = desk.el.firstChild, exp = person.experiment;
      link.className = `floor-desk ${person.mood} ${person.role}`;
      link.href = person.id ? `#strategy-${person.id}` : person.role === "rival" ? "#performance" : exp ? `#experiment-${exp}` : "#journal";
      for (const [k, v] of Object.entries({ strat: person.id, nav: person.role === "rival" ? "performance" : person.role === "analyst" && !exp ? "journal" : null, exp, league: person.role === "rival" ? "1" : null })) {
        if (v) link.dataset[k] = v; else delete link.dataset[k];
      }
      link.setAttribute("aria-label", `${shownName(person)}, ${floorRole(person)}. ${MOOD[person.mood]}. ${person.why}`);
      if (link.lastChild.textContent !== MOOD[person.mood]) link.lastChild.textContent = MOOD[person.mood];
      if (list.children[i] !== desk.el) list.insertBefore(desk.el, list.children[i] || null);
    });
    const spare = list.querySelectorAll(".floor-free");
    for (let i = free; i < spare.length; i++) spare[i].remove();
    for (let i = spare.length; i < free; i++) list.insertAdjacentHTML("beforeend", `<li class="floor-free" aria-hidden="true"><canvas width="48" height="${PERSON_H}" style="--w:48"></canvas></li>`);
  });
  floorNote();
  paintFloor();
}
const columns = (list) => getComputedStyle(list).gridTemplateColumns.split(" ").length;
const floorRole = (p) => ROLE[p.venue]?.[p.role] ?? t("runs the desk");
// The person pointed at or focused, else how many people are in each mood.
function floorNote() {
  const p = floorDesks.get(floorNoted)?.person;
  if (!p) {
    const moods = [...floorDesks.values()].map((desk) => desk.person.mood);
    $("#floor-note").textContent = Object.entries(MOOD).map(([k, label]) => [moods.filter((m) => m === k).length, lower(label)]).filter(([n]) => n).map(([n, label]) => `${n} ${label}`).join(", ");
    return;
  }
  const opens = p.id ? t("Opens the strategy record.") : p.role === "rival" ? t("Opens the benchmark comparisons.") : p.experiment ? t("Opens experiment #{id}.", { id: p.experiment }) : t("Opens the journal.");
  $("#floor-note").innerHTML = `<b>${esc(shownName(p))}</b>: ${esc(MOOD[p.mood])}. ${esc(p.why)} <span class="muted">${opens}</span>`;
}
function paintFloor() {
  // Whole screen pixels for every drawn one: the wall is a little wider than the floor sheet rather than squeezed into it.
  const wall = $("#floor-wall"), box = wall.parentElement, scale = parseInt(getComputedStyle(box).getPropertyValue("--px"), 10), h = Math.round(box.clientHeight / scale), w = Math.ceil(box.clientWidth / scale);
  if (!h) return;
  const board = $("#floor-board"), left = Math.floor(board.offsetLeft / scale), right = Math.ceil((board.offsetLeft + board.offsetWidth) / scale);
  floorColors = Object.fromEntries(["wall", "wallEdge", "skirting", "frame", "sill", "day", "night", "cloud", "cityDay", "cityNight", "paneDay", "shadow", "chair", "desk0", "desk1", "desk2", "desk3",
    "metal", "screen", "screenOff", "glass", "steam", "dim", "neutral", "good", "bad", "probe"].map((k) => [k, cssVar(`--fl-${k}`)]));
  wall.width = w; wall.height = h; wall.style.width = `${w * scale}px`; wall.style.height = `${h * scale}px`;
  drawWall(wall.getContext("2d"), w, h, [[0, left], [right, w]], state.s.sessions.NASDAQ.open, floorColors);
  document.querySelectorAll(".floor-free canvas").forEach((canvas) => drawFreeDesk(canvas.getContext("2d"), floorColors));
  drawFloor();
}
function drawFloor() {
  for (const { el, person } of floorDesks.values()) drawPerson(el.querySelector("canvas").getContext("2d"), person, stillFloor.matches ? null : floorFrame, floorColors);
}
// Runs only while someone can see it, and never with reduced motion.
export function animateFloor() {
  clearInterval(floorTimer); floorTimer = null;
  if ($("#dashboard").dataset.view !== "floor" || document.hidden || stillFloor.matches) return;
  floorTimer = setInterval(() => { floorFrame++; drawFloor(); }, 160);
}
document.addEventListener("visibilitychange", animateFloor);
stillFloor.addEventListener("change", () => { animateFloor(); renderFloor(); });
new ResizeObserver(() => renderFloor()).observe($("#floor-scene"));
state.charts.floor = { theme: () => renderFloor() };
// A rival's record is its row in the benchmark comparisons.
$("#floor-rooms").addEventListener("click", (event) => {
  if (!event.target.closest("[data-league]")) return;
  setTimeout(() => { $("#league-heading").scrollIntoView({ block: "start" }); $("#league-heading").focus({ preventScroll: true }); });
});
