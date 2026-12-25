// Account figures, recent events, what the analyst does now, and beliefs.
import { displayedActivity, equityInRange, formatMoney as money, limitUsage, readable, recentEvents } from "../ui-model.mjs";
import { $, state } from "../core/state.mjs";
import { ago, authorLabel, cap, dt, esc, pct, rich, signCls, until, venueName } from "../core/format.mjs";
import { known, plural, t } from "../core/i18n.mjs";
import { researchIcon } from "../components/ui.mjs";
import { renderEquityComparison } from "./equity.mjs";

const KIND = { decision: t("Decision made"), fill: t("Order filled"), risk: t("Risk event"), review: t("Strategy review") };
const ACTIVITY = { starting: t("Getting ready"), researching: t("Looking for an idea"), testing: t("Testing an idea"), deciding: t("Deciding on a test"), trading: t("Running the strategies"),
  reviewing: t("Reviewing the strategies"), waiting: t("Watching the markets"), paused: t("On pause"), stopped: t("Everything stopped"), offline: t("Worker offline") };

export function renderKPIs(s) {
  const a = s.account;
  const usage = limitUsage(a.exposure, s.limits.max_gross_pct), drawdown = limitUsage(a.drawdown, s.limits.max_drawdown_pct);
  const track = (value) => `<div class="metric-track ${value >= 100 ? "bad" : value >= 80 ? "warn" : ""}" aria-hidden="true"><span style="width:${value}%"></span></div>`;
  const signed = (v, d) => `${v > 0 ? "+" : ""}${money(v, d)}`;
  const k = [
    [t("Paper account"), money(a.equity), t("{cash} in cash", { cash: money(a.cash) }), ""],
    [t("Profit or loss"), `<span class="${signCls(a.pnl)}">${signed(a.pnl)}</span>`, t("{return} since the start, after costs", { return: `<span class="${signCls(a.return)}">${pct(a.return)}</span>` }), ""],
    [t("Exposure"), pct(a.exposure, 1, false), t("{money} invested. Limit {limit}", { money: money(a.gross), limit: pct(s.limits.max_gross_pct, 0, false) }), track(usage)],
    [t("Below its peak"), `<span class="${a.drawdown < 0 ? "down" : ""}">${pct(a.drawdown, 2, false)}</span>`, t("Trading halts at {limit}", { limit: pct(-s.limits.max_drawdown_pct, 1) }), track(drawdown)],
  ];
  $("#kpis").innerHTML = k.map(([l, v, sub, meter]) => `<div class="kpi"><div class="label">${l}</div><div class="value">${v}</div><div class="sub">${sub}</div>${meter}</div>`).join("");
  const stat = (label, value, note, { id = "", cls = "", noteId = "" } = {}) => `<div class="performance-stat"><div class="label">${label}</div><div class="value ${cls}"${id && ` id="${id}"`}>${value}</div><small${noteId && ` id="${noteId}"`}>${note}</small></div>`;
  $("#performance-stats").innerHTML = stat(t("vs. benchmarks at the same exposure"), "–", "", { id: "equity-matched", noteId: "equity-matched-note" })
    + stat(t("vs. {symbol} fully invested", { symbol: esc(a.benchmark_symbol) }), "–", "", { id: "equity-difference", noteId: "equity-comparison" })
    + stat(t("Fees paid"), money(a.fees_paid, 2), t("{fills} fills, {orders} orders", s.counts))
    + stat(t("Crypto exposure"), money(a.crypto_gross), t("Highest account value {money}", { money: money(a.peak) }))
    + (a.idle.value || a.idle.pnl ? `<div id="idle-stat">${stat(t("Result of the strategies alone"), signed(a.pnl - a.idle.pnl, 2),
      t("Idle cash in {symbol} is not counted here: {value} held, {pnl} profit or loss", { symbol: esc(a.idle.symbol), value: money(a.idle.value), pnl: signed(a.idle.pnl, 2) }), { cls: signCls(a.pnl - a.idle.pnl) })}</div>` : "");
  renderEquityComparison(equityInRange(state.equityRows, state.equityRange, Date.now() / 1000));
}

// What changed the desk lately. The journal has the rest.
export function renderEvents() {
  const link = (e) => { const r = e.refs || {};
    return r.order_id ? `data-order="${r.order_id}"` : r.experiment_id ? `data-exp="${r.experiment_id}"` : r.strategy_id ? `data-strat="${r.strategy_id}"` : 'data-nav="journal"'; };
  $("#events").innerHTML = recentEvents(state.events).map((e) => { const kind = esc(KIND[e.kind] ?? cap(e.kind)), title = readable(e.title);
    return `<li><span class="kind ${esc(e.kind)}" title="${kind}"><span class="sr-only">${kind}</span></span>
    <a href="#journal" ${link(e)} title="${esc(title)}">${rich(e.title)}</a><time title="${dt(e.ts)}">${ago(e.ts)}</time></li>`; }).join("") || `<li class="muted">${t("Nothing yet. Decisions, trades, reviews and risk events appear here.")}</li>`;
}

export const actionTime = (n) => n.at == null ? "" :
  `<span class="muted num">${until(n.at) === t("now") ? t("now") : t("in {when}", { when: until(n.at) })}</span>`;
export function renderNow(s) {
  const a = displayedActivity(s), activity = a.activity || "starting", waiting = s.controls.emergency_stop ? 0 : s.open_orders.length;
  const nexts = (a.next_actions || []).slice(0, 4);
  $("#now").innerHTML = `
    <div class="now-activity act-${esc(activity)}">${esc(ACTIVITY[activity] ?? cap(activity))}</div>
    <div class="now-detail">${esc(readable(known(a.detail)))}${a.updated_at ? ` <span class="muted">${ago(a.updated_at)}</span>` : ""}</div>
    ${waiting ? `<div class="now-orders">${plural(waiting, "1 open order is waiting for a fill", "{n} open orders are waiting for a fill")}</div>` : ""}
    <ul class="next-list">${nexts.map((n) => `<li><span>${esc(readable(n.what))}</span>${actionTime(n)}</li>`).join("")}</ul>`;
}

const RECORD = { experiment: "exp", strategy: "strat", order: "order" };
function evidenceLinks(ev) {
  return (ev || []).map((r) => {
    const [kind, id] = String(r).split(":"), text = esc(readable(r));
    return Object.hasOwn(RECORD, kind) ? `<a href="#" data-${RECORD[kind]}="${esc(id)}">${text}</a>` : text;
  }).join(", ");
}
export function renderBeliefs(s) {
  if (!s.beliefs.length) {
    $("#beliefs").innerHTML = `<div class="belief-placeholder"><span class="empty-symbol">${researchIcon}</span><div><b>${t("Evidence before conviction.")}</b><p>${t("No beliefs yet. One only appears here when it cites an experiment, a strategy or a trade.")}</p></div></div>`;
    return;
  }
  $("#beliefs").innerHTML = s.beliefs.slice(0, 3).map((b) => `<div class="belief">
    <div><span class="conf">${esc(b.confidence)}</span>${rich(b.statement)}</div>
    <div class="evidence muted">${t("Evidence: {records}", { records: evidenceLinks(b.evidence) })}, ${venueName(b.venue)}, ${authorLabel(b.author)}, ${ago(b.ts)}</div></div>`).join("");
}
