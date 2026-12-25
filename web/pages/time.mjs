// The time machine: one past moment, its account figures and what was on record then.
import { formatMoney as money, formatQty as qty, journalPresentation, rewindSummary, sideName, strategyName } from "../ui-model.mjs";
import { $, state } from "../core/state.mjs";
import { plural, t } from "../core/i18n.mjs";
import { cap, dt, esc, LOCALE, pct, px, rich, signCls, technical } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { EXP_STATUS, fail, figures, moreButton, spark, stateBox } from "../components/ui.mjs";
import { focusRow, redraw } from "./records.mjs";
import { PROBE_CHIP } from "./strategies.mjs";

export let timeAt = null, timeRun = 0, timeView = null, timeTimer = null, timeLoad = null, timeSteps = Promise.resolve(), timePicks = 0;
const FIRST = 5, MORE = 24, longer = {};  // how many rows a list shows once more were asked for; stays while the moment changes
const timeRow = (title, note, value = "") => `<li><b>${title}</b>${value ? `<span class="num">${value}</span>` : ""}${note ? `<span class="note">${note}</span>` : ""}</li>`;
const about = $(".time-about");
const CONFIDENCE = { low: t("low confidence"), medium: t("medium confidence"), high: t("high confidence") };
function timeLabel() {
  $("#time-at").textContent = new Date(timeAt * 1000).toLocaleString(LOCALE, { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" });
  $("#time-slider").setAttribute("aria-valuetext", $("#time-at").textContent);
}
// While a moment loads, the figures on screen still belong to the one before it.
const timeBusy = (on) => document.querySelectorAll("#time-now, #time-figures, #time-grid").forEach((el) => el.setAttribute("aria-busy", on));
export const travel = (at) => timeLoad = loadTime(at);
// Loads and shows one moment. While the slider moves, only the newest answer counts.
async function loadTime(at) {
  clearTimeout(timeTimer); timeTimer = null;
  timeAt = at;
  timeLabel(); timeBusy(true);
  if (!timeView) $("#time-grid").innerHTML = stateBox("loading", t("Loading this moment…"));
  const run = ++timeRun;
  try {
    const r = await api(`/api/rewind?at=${at}`);
    if (run !== timeRun) return;
    timeView = r;
    renderTime(r);
  } catch (err) {
    if (run !== timeRun) return;
    if (!timeView) { timeBusy(false); $("#time-grid").innerHTML = stateBox("error", t("This moment could not be loaded."), err.message, "time"); return; }
    renderTime(timeView);  // back to the moment the figures belong to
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
  const a = r.account;
  $("#time-figures").innerHTML = a ? figures([[t("Account value"), money(a.equity), t("recorded {when}", { when: dt(a.at) })], [t("Cash"), money(a.cash)], [t("Invested"), money(a.gross)],
    [t("Since the start"), `<span class="${signCls(a.return)}">${pct(a.return)}</span>`, a.benchmark_return == null ? "" : `${esc(a.benchmark)} ${pct(a.benchmark_return)}`]]) : "";
  redraw($("#time-grid"), `<div>${panel("holdings", r)}${panel("beliefs", r)}</div><div>${panel("strategies", r)}${panel("research", r)}</div><div>${panel("orders", r)}${panel("journal", r)}</div>`);
  $("#time-grid").lastElementChild.append(about);  // under the shortest column
}
// Each list gives its heading, its rows and what an empty one says.
const LISTS = {
  holdings: (r) => [t("Holdings"), r.positions.map((p) => timeRow(esc(p.symbol), `${p.mark == null ? t("{qty}, no recorded price yet", { qty: qty(p.qty) })
    : t("{qty} at {price}", { qty: qty(p.qty), price: `$${px(p.mark)}` })}, ${p.strategy === "Idle cash" ? t("Idle cash") : esc(strategyName(p.strategy))}`, money(p.value))), t("Nothing was held.")],
  orders: (r) => [t("Open orders"), r.orders.map((o) => timeRow(t("{side} {symbol}", { side: esc(cap(sideName(o.side))), symbol: esc(o.symbol) }), t("Order #{id}", { id: o.id }), t("{filled} of {total} filled", { filled: qty(o.filled), total: qty(o.qty) }))), t("No order was waiting.")],
  strategies(r) {
    const live = r.strategies.filter((s) => s.status !== "retired"), retired = r.strategies.length - live.length;
    return [t("Strategies and probes"), [...live.map((s) => timeRow(`${esc(strategyName(s.name))}${s.probe ? PROBE_CHIP : ""}`,
      s.status === "waiting" ? t("#{id}, waiting for money", { id: s.id }) : s.allocation ? t("#{id}, live with {value}", { id: s.id, value: money(s.allocation) }) : t("#{id}, live", { id: s.id }), s.pnl == null ? "" : money(s.pnl, 2))),
      ...(retired ? [timeRow(plural(retired, "1 retired by then", "{n} retired by then"))] : [])], t("None had been approved yet.")];
  },
  research: ({ research: { tested, passed, latest } }) => [`${t("Research")} <small>${t("{tested} tested, {passed} passed", { tested, passed })}</small>`,
    latest.map((e) => timeRow(esc(e.title), `#${e.id}, ${e.status === "finished" ? t("Finished") : esc(EXP_STATUS[e.status] ?? cap(e.status))}`, e.test_return == null ? "" : pct(e.test_return))), t("Nothing had been tested yet.")],
  beliefs: (r) => [t("What the analyst believed"), r.beliefs.map((b) => timeRow(esc(b.statement),
    `${{ NASDAQ: t("Stocks"), CRYPTO: t("Crypto") }[b.venue] ?? t("Both markets")}, ${CONFIDENCE[b.confidence] ?? esc(b.confidence)}`)), t("No beliefs yet.")],
  journal: (r) => [t("Latest in the journal"), r.journal.map((j) => `<li><details id="time-entry-${j.id}"><summary>${rich(journalPresentation(j).title)}<time class="num">${dt(j.ts)}</time></summary>
    <p>${rich(j.body) || t("No more was written.")}</p>${technical([j.title, j.body])}</details></li>`), t("Nothing had been written yet.")],
};
function panel(name, r) {
  const [title, rows, empty] = LISTS[name](r), shown = Math.min(longer[name] ?? FIRST, rows.length);
  return `<section class="time-${name}"><h3>${title}</h3>${rows.length ? `<ul>${rows.slice(0, shown).join("")}</ul>${moreButton(name, shown, rows.length, MORE)}` : `<p class="muted">${empty}</p>`}</section>`;
}
$("#time-grid").addEventListener("click", (e) => {
  const name = e.target.closest("[data-more]")?.dataset.more;
  if (name) { const from = longer[name] ?? FIRST; longer[name] = from + MORE; renderTime(timeView); focusRow($(`.time-${name} ul`), from); }
  else if (e.target.closest("[data-retry]")) { $("#time").focus({ preventScroll: true }); travel(timeAt); }
});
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
