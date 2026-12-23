// The time machine.
import { formatMoney as money, formatQty as qty, journalPresentation, rewindSummary, strategyName } from "../ui-model.mjs";
import { $, state } from "../core/state.mjs";
import { cap, dt, esc, LOCALE, pct, px, rich, technical } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { EXP_STATUS, fail, spark } from "../components/ui.mjs";
import { MARKET_NAME } from "./market.mjs";

export let timeAt = null, timeRun = 0, timeView = null, timeTimer = null, timeLoad = null, timeSteps = Promise.resolve(), timePicks = 0;
const timeRow = (title, note, value = "") => `<li><div><b>${title}</b>${note ? `<span>${note}</span>` : ""}</div>${value ? `<span class="num">${value}</span>` : ""}</li>`;
const TIME_STATUS = { live: "Live", waiting: "Waiting for money", retired: "Retired" };
function timeLabel() {
  $("#time-at").textContent = new Date(timeAt * 1000).toLocaleString(LOCALE, { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" });
  $("#time-slider").setAttribute("aria-valuetext", $("#time-at").textContent);
}
// While a moment loads, the figures on screen still belong to the one before it.
const timeBusy = (on) => document.querySelectorAll("#time-now, #time-grid").forEach((el) => el.setAttribute("aria-busy", on));
export const travel = (at) => timeLoad = loadTime(at);
// Loads and shows one moment. While the slider moves, only the newest answer counts.
async function loadTime(at) {
  clearTimeout(timeTimer); timeTimer = null;
  timeAt = at;
  timeLabel(); timeBusy(true);
  const run = ++timeRun;
  try {
    const r = await api(`/api/rewind?at=${at}`);
    if (run !== timeRun) return;
    timeView = r;
    renderTime(r);
  } catch (err) {
    if (run !== timeRun) return;
    if (timeView) renderTime(timeView);  // back to the moment the figures belong to
    else { $("#time-at").textContent = ""; timeBusy(false); }
    if (err.message !== "login required") fail(err);
  }
}
// The account line stops at the chosen moment, so it cannot give away what came next.
export function renderTimeLine(r) {
  const line = state.equityRows.filter((e) => e.ts <= r.at - 60);
  $("#time-line").style.width = `${(r.at - r.start) / (r.now - r.start || 1) * 100}%`;
  $("#time-line").innerHTML = line.length > 1 ? spark(line.map((e) => [e.ts, e.equity / line[0].equity - 1]), "") : "";
}
function renderTime(r) {
  const slider = $("#time-slider"), local = new Date((r.at - new Date(r.at * 1000).getTimezoneOffset() * 60) * 1000).toISOString().slice(0, 16);
  timeAt = r.at; timeBusy(false);
  slider.min = r.start; slider.max = r.now; slider.value = r.at; slider.disabled = false;
  timeLabel();
  if (document.activeElement !== $("#time-exact")) $("#time-exact").value = local;
  // Not disabled at the ends: a disabled button would drop the keyboard focus.
  for (const step of ["earlier", "later"]) $(`[data-step="${step}"]`).setAttribute("aria-disabled", r[step] == null);
  renderTimeLine(r);
  $("#time-summary").textContent = rewindSummary(r);
  const a = r.account, panel = (title, rows, empty) => `<section><h3>${title}</h3>${rows.length ? `<ul>${rows.join("")}</ul>` : `<p class="muted">${empty}</p>`}</section>`;
  const live = r.strategies.filter((s) => s.status !== "retired"), retired = r.strategies.length - live.length;
  $("#time-grid").innerHTML = panel("Account", a ? [timeRow("Account value", `recorded ${dt(a.at)}`, money(a.equity)), timeRow("Cash", "", money(a.cash)), timeRow("Invested", "", money(a.gross)),
      timeRow("Since the start", a.benchmark_return == null ? "" : `${esc(a.benchmark)} ${pct(a.benchmark_return)}`, pct(a.return))] : [], "No account record yet.") +
    panel("Holdings", r.positions.map((p) => timeRow(esc(p.symbol), `${qty(p.qty)} at ${p.mark == null ? "no recorded price yet" : "$" + px(p.mark)} · ${esc(strategyName(p.strategy))}`, money(p.value))), "Nothing was held.") +
    panel("Strategies and probes", [...live.map((s) => timeRow(esc(strategyName(s.name)), `${s.probe ? "Probe" : "Strategy"} #${s.id} · ${TIME_STATUS[s.status]}${s.allocation ? ` with ${money(s.allocation)}` : ""}`, s.pnl == null ? "" : money(s.pnl, 2))),
      ...(retired ? [timeRow(`${retired} retired by then`, "")] : [])], "None had been approved yet.") +
    panel("Open orders", r.orders.map((o) => timeRow(`${cap(esc(o.side))} ${esc(o.symbol)}`, `Order #${o.id}`, `${qty(o.filled)} of ${qty(o.qty)} filled`)), "No order was waiting.") +
    panel(`Research <small>${r.research.tested} tested, ${r.research.passed} passed</small>`, r.research.latest.map((e) => timeRow(esc(e.title), `#${e.id} · ${esc(EXP_STATUS[e.status] || cap(e.status))}`, e.test_return == null ? "" : pct(e.test_return))), "Nothing had been tested yet.") +
    panel("What the analyst believed", r.beliefs.map((b) => timeRow(esc(b.statement), `${MARKET_NAME[b.venue] || "Both markets"} · ${esc(b.confidence)} confidence`)), "No beliefs yet.") +
    `<section class="time-journal"><h3>Latest in the journal</h3>${r.journal.length ? `<ul>${r.journal.map((j) => `<li><time class="num">${dt(j.ts)}</time><details><summary>${rich(journalPresentation(j).title)}</summary><p>${rich(j.body) || "No more was written."}</p>${technical([j.title, j.body])}</details></li>`).join("")}</ul>` : '<p class="muted">Nothing had been written yet.</p>'}</section>`;
}
$("#time-slider").addEventListener("input", (e) => {
  timeAt = +e.target.value; timeLabel(); timeBusy(true); timeRun++; timePicks++;
  clearTimeout(timeTimer); timeTimer = setTimeout(() => travel(timeAt), 120);
});
$("#time-exact").addEventListener("change", (e) => { const at = Date.parse(e.target.value) / 1000; if (at) { timePicks++; travel(at); } });
$("#time-controls").addEventListener("submit", (e) => e.preventDefault());
$("#time-controls").addEventListener("click", (e) => {
  const step = e.target.closest("[data-step]")?.dataset.step, picks = timePicks;
  // One after the other: a step starts from the moment chosen last, so it waits until that one has loaded.
  // Choosing another moment meanwhile drops the steps still waiting.
  if (step) timeSteps = timeSteps.then(async () => {
    if (picks !== timePicks) return;
    if (timeTimer) travel(timeAt);
    await timeLoad;
    if (picks === timePicks && timeView?.[step] != null) await travel(timeView[step]);
  });
});
