// Account figures, what the analyst does now, and beliefs.
import { displayedActivity, equityInRange, formatMoney as money, limitUsage, readable } from "../ui-model.mjs";
import { $, state } from "../core/state.mjs";
import { ago, authorLabel, cap, esc, pct, rich, signCls, until } from "../core/format.mjs";
import { outlineIcon, researchIcon } from "../components/ui.mjs";
import { renderEquityComparison } from "./equity.mjs";

export function renderKPIs(s) {
  const a = s.account;
  // With nothing invested the four tiles only say "$0": shrink them to a strip so the verdict leads.
  $("#kpis").classList.toggle("compact", !a.gross && !s.positions.length && !s.open_orders.length);
  const usage = limitUsage(a.exposure, s.limits.max_gross_pct), drawdown = limitUsage(a.drawdown, s.limits.max_drawdown_pct);
  const track = (value) => `<div class="metric-track ${value >= 100 ? "bad" : value >= 80 ? "warn" : ""}" aria-hidden="true"><span style="width:${value}%"></span></div>`;
  const k = [
    ["Account equity", money(a.equity), `${money(a.cash)} available cash`, '<rect x="3" y="5" width="18" height="15" rx="3"/><path d="M3 9h18m-5 5h2"/>', ""],
    ["Net P&L", `<span class="${signCls(a.pnl)}">${money(a.pnl)}</span>`, `<span class="${signCls(a.return)}">${pct(a.return)}</span> since inception`, '<path d="m3 17 6-6 4 4 8-10m-6 0h6v6"/>', ""],
    ["Gross exposure", pct(a.exposure, 1, false), `${money(a.gross)} / ${pct(s.limits.max_gross_pct, 0, false)} limit`, '<path d="M4 20V10m5 10V4m6 16v-7m5 7V7"/>', track(usage)],
    ["Current drawdown", `<span class="${a.drawdown < 0 ? "down" : ""}">${pct(a.drawdown, 2, false)}</span>`, `Halt at −${(s.limits.max_drawdown_pct * 100).toFixed(1)}%`, '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/>', track(drawdown)],
  ];
  $("#kpis").innerHTML = k.map(([l, v, sub, icon, meter]) => `<div class="kpi"><div class="label">${l}${outlineIcon(icon)}</div><div class="value">${v}</div><div class="sub">${sub}</div>${meter}</div>`).join("");
  $("#performance-stats").innerHTML = `
    <div class="performance-stat"><div class="label">vs. benchmarks at the same exposure</div><div class="value" id="equity-matched">–</div><small id="equity-matched-note"></small></div>
    <div class="performance-stat"><div class="label">vs. ${esc(a.benchmark_symbol)} fully invested</div><div class="value" id="equity-difference">–</div><small id="equity-comparison"></small></div>
    <div class="performance-stat"><div class="label">Fees paid</div><div class="value">${money(a.fees_paid, 2)}</div><small>${s.counts.fills} fills · ${s.counts.orders} orders</small></div>
    <div class="performance-stat"><div class="label">Crypto exposure</div><div class="value">${money(a.crypto_gross)}</div><small>Equity high-water mark ${money(a.peak)}</small></div>
    ${a.idle.value || a.idle.pnl ? `<div class="performance-stat" id="idle-stat"><div class="label">Strategies' own P&amp;L</div><div class="value ${signCls(a.pnl - a.idle.pnl)}">${money(a.pnl - a.idle.pnl, 2)}</div>
      <small>Idle cash in ${esc(a.idle.symbol)}: ${money(a.idle.value)} held, ${money(a.idle.pnl, 2)} P&amp;L, not counted here</small></div>` : ""}`;
  renderEquityComparison(equityInRange(state.equityRows, state.equityRange, Date.now() / 1000));
}

export const actionTime = (n) => n.at == null ? "" :
  `<span class="muted num">${until(n.at) === "now" ? "now" : "in " + until(n.at)}</span>`;
export function renderNow(s) {
  const a = displayedActivity(s);
  const nexts = (a.next_actions || []).slice(0, 4);
  $("#now").innerHTML = `
    <div class="now-activity act-${esc(a.activity || "starting")}">${esc(cap(a.activity || "starting"))}</div>
    <div class="now-detail">${esc(readable(a.detail))}${a.updated_at ? ` <span class="muted">· ${ago(a.updated_at)}</span>` : ""}</div>
    ${s.open_orders.length && !s.controls.emergency_stop ? `<div class="now-orders"><b>${s.open_orders.length}</b> open order${s.open_orders.length > 1 ? "s" : ""} waiting for a fill</div>` : ""}
    <ul class="next-list">${nexts.map((n) => `<li><span>${esc(readable(n.what))}</span>${actionTime(n)}</li>`).join("")}</ul>`;
}

function evidenceLinks(ev) {
  return (ev || []).map((r) => {
    const [t, id] = String(r).split(":");
    if (t === "experiment") return `<a href="#" data-exp="${esc(id)}">${esc(readable(r))}</a>`;
    if (t === "strategy") return `<a href="#" data-strat="${esc(id)}">${esc(readable(r))}</a>`;
    if (t === "order") return `<a href="#" data-order="${esc(id)}">${esc(readable(r))}</a>`;
    return esc(readable(r));
  }).join(", ");
}
export function renderBeliefs(s) {
  if (!s.beliefs.length) {
    $("#beliefs").innerHTML = `<div class="belief-placeholder"><span class="empty-symbol">${researchIcon}</span><div><b>Evidence before conviction.</b><p>No evidence-backed beliefs yet. A thesis only appears here when it cites an experiment, strategy, or trade record. Until then, the desk stays open-minded.</p></div></div>`;
    return;
  }
  $("#beliefs").innerHTML = s.beliefs.slice(0, 3).map((b) => `<div class="belief">
    <div><span class="conf">${esc(b.confidence)}</span>${rich(b.statement)}</div>
    <div class="evidence muted">Evidence: ${evidenceLinks(b.evidence)} · ${esc(b.venue || "")} · ${authorLabel(b.author)} · ${ago(b.ts)}</div></div>`).join("");
}
