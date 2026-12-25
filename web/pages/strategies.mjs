// Strategies and probes.
import { formatMoney as money, strategyName } from "../ui-model.mjs";
import { $, state } from "../core/state.mjs";
import { plural, t } from "../core/i18n.mjs";
import { day, esc, num, pct, rich, signCls, venueName } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { moreButton, stateBox } from "../components/ui.mjs";
import { focusRow, redraw, unchanged } from "./records.mjs";

export const STRATEGY_STATUS = { active: t("active"), incubating: t("incubating"), retired: t("retired") };
export const PROBE_CHIP = ` <span class="probe-chip">${t("probe")}</span>`;
// Green is for a strategy that passed every gate. A running probe is violet and says what it is.
export const strategyStatus = (s) => s.probe && s.status !== "retired" ? `<span class="status probe">${s.status === "active" ? t("forward test") : STRATEGY_STATUS[s.status] ?? esc(s.status)}</span>`
  : `<span class="status ${esc(s.status)}">${STRATEGY_STATUS[s.status] ?? esc(s.status)}</span>`;
export const pendingText = (side) => ({ buy: t("buy pending"), sell: t("sale pending"), short: t("short sale pending"), cover: t("cover pending") }[side] ?? esc(side));
export const retireReason = (reason) => reason === "operator" ? t("Retired by the operator.") : reason ? rich(reason) : t("No reason recorded.");

const FIRST = 12, MORE = 24;
let rows = [], shown = FIRST;
export async function renderStrategies(body, version, quiet) {
  const st = await api("/api/strategies");
  if (version !== state.tabVersion || unchanged(st, version, quiet)) return;
  rows = st;
  drawStrategies(body);
}
function drawStrategies(body = $("#tab-body")) {
  if (!rows.length) { body.innerHTML = stateBox("empty", t("Nothing live yet."), t("A strategy goes live when an experiment passes every gate. A probe goes live when an idea made money on its sealed test but missed a gate; you can also start one from any experiment.")); return; }
  const retired = rows.filter((s) => s.status === "retired"), live = rows.filter((s) => s.status !== "retired").sort((a, b) => (a.status !== "active") - (b.status !== "active") || a.probe - b.probe);
  redraw(body, `${live.length ? table(live) : stateBox("empty", t("Nothing is live now."), t("The strategies below were retired. The next one goes live when an experiment passes every gate."))}
    ${retired.length ? `<details class="record-details" id="retired-strategies"${live.length ? "" : " open"}><summary>${plural(retired.length, "1 retired", "{n} retired")}</summary>
      ${table(retired.slice(0, shown), true)}${moreButton("retired", Math.min(shown, retired.length), retired.length, MORE)}</details>` : ""}`);
}
function table(list, ended = false) {
  return `<div class="tbl-scroll"><table class="tbl dense stack-tbl"><thead><tr><th>${t("Strategy")}</th><th>${ended ? t("Why it ended") : t("Holding now")}</th><th>${t("Status")}</th><th class="r">${t("Allocation")}</th>
    <th class="r">${t("Live return")}</th><th class="r">${t("Sealed test")}</th><th class="r">${t("Fills")}</th><th class="r">${t("Avg slippage")}</th></tr></thead><tbody>
    ${list.map((s) => `<tr class="clickable" data-strat="${s.id}"><td class="hyp"><a href="#" data-strat="${s.id}">${esc(strategyName(s.name))} v${s.version}</a>${s.probe ? PROBE_CHIP : ""}<div class="muted cell-sub">${venueName(s.venue)}, ${t("experiment #{id}", { id: s.experiment_id })}</div></td>
      <td class="what" data-label="${ended ? t("Why it ended") : t("Holding now")}" title="${t("Trades {symbols}", { symbols: esc(s.symbols.map((x) => x.symbol).join(", ")) })}">${ended && !s.symbols.some((x) => x.qty || x.pending) ? `<div class="two-lines">${retireReason(s.retire_reason)}</div>` : holding(s.symbols)}</td>
      <td class="state" data-label="${t("Status")}">${strategyStatus(s)}${ended ? `<div class="muted cell-sub">${day(s.retired_at)}</div>` : ""}</td>
      <td class="r" data-label="${t("Allocation")}"><span class="num">${money(s.allocation)}</span>${s.allocation === s.approved_allocation ? "" : `<div class="muted cell-sub">${t("{value} approved", { value: money(s.approved_allocation) })}</div>`}</td>
      <td class="r" data-label="${t("Live return")}"><span class="num ${signCls(s.live.return)}">${s.live.fills ? pct(s.live.return) : t("No fills yet")}</span><div class="muted cell-sub">${t("{n} days live", { n: num(s.live.days_live, 0) })}</div></td>
      <td class="r num" data-label="${t("Sealed test")}">${pct(s.expectations?.test?.total_return)}</td><td class="r num" data-label="${t("Fills")}">${s.live.fills}</td>
      <td class="r num" data-label="${t("Avg slippage")}">${s.live.avg_slippage_bps == null ? "–" : t("{n} bp", { n: num(s.live.avg_slippage_bps, 1) })}</td></tr>`).join("")}</tbody></table></div>`;
}
function holding(symbols) {
  const held = symbols.filter((x) => x.qty), pending = symbols.filter((x) => x.pending && !(x.qty && ["buy", "short"].includes(x.pending)));
  const symbol = (x) => `<span class="one-line">${esc(x.symbol)}</span>`;
  const names = [...held.map((x) => symbol(x) + (x.qty < 0 ? ` (${t("short")})` : "")), ...pending.map((x) => `${symbol(x)} (${pendingText(x.pending)})`)];
  return `<div>${held.length ? t("{n} of {total} symbols, {value}", { n: held.length, total: symbols.length, value: `<span class="num">${money(held.reduce((sum, x) => sum + Math.abs(x.value), 0))}</span>` })
    : `${t("Cash")}, ${plural(symbols.length, "watching 1 symbol", "watching {n} symbols")}`}</div><div class="muted cell-sub">${(names.length ? names : symbols.map(symbol)).join(", ")}</div>`;
}
$("#tab-body").addEventListener("click", (e) => {
  if (!e.target.closest("[data-more='retired']")) return;
  const from = shown;
  shown += MORE; drawStrategies(); focusRow($("#retired-strategies tbody"), from);
});
