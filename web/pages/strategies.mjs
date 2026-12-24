// Strategies and probes.
import { formatMoney as money, formatQty as qty, strategyName } from "../ui-model.mjs";
import { state } from "../core/state.mjs";
import { esc, num, pct, signCls, venueName } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { emptyState } from "../components/ui.mjs";
import { unchanged } from "./records.mjs";

// Green is for a strategy that passed every gate. A running probe is violet and says what it is.
export const strategyStatus = (s) => s.probe && s.status !== "retired" ? `<span class="status probe">${s.status === "active" ? "forward test" : esc(s.status)}</span>` : `<span class="status ${esc(s.status)}">${esc(s.status)}</span>`;
export async function renderStrategies(body, version, quiet) {
  const st = await api("/api/strategies");
  if (version !== state.tabVersion || unchanged(st, version, quiet)) return;
  if (!st.length) { body.innerHTML = emptyState("Nothing live yet.", "A strategy goes live when an experiment passes every gate. A probe goes live when an idea made money on its sealed test but missed a gate; you can also start one from any experiment."); return; }
  st.sort((a, b) => (a.status === "retired") - (b.status === "retired"));  // what trades now comes first
  body.innerHTML = `<div class="tbl-scroll"><table class="tbl stack-tbl"><thead><tr><th>Strategy</th><th>Holding now</th><th>Status</th><th class="r">Allocation</th><th class="r">Live return</th>
    <th class="r">Sealed-test return</th><th class="r">Fills</th><th class="r">Avg slippage</th></tr></thead><tbody>
    ${st.map((s) => `<tr class="clickable" data-strat="${s.id}"><td class="hyp"><b><a href="#" data-strat="${s.id}">${esc(strategyName(s.name))} v${s.version}</a></b>${s.probe ? ' <span class="probe-chip">probe</span>' : ""}<div class="muted" style="font-size:14px">${venueName(s.venue)}, exp #${s.experiment_id}</div>
        <div class="sym-list" title="${esc(s.symbols.map((x) => x.symbol).join(", "))}">Trades ${symbolSummary(s.symbols)}</div></td>
      <td data-label="Holding now">${holdingCell(s.symbols)}</td>
      <td data-label="Status">${strategyStatus(s)}</td>
      <td class="r num" data-label="Allocation">${money(s.allocation)}<div class="muted cell-sub">approved ${money(s.approved_allocation)}</div></td>
      <td class="r num ${signCls(s.live.return)}" data-label="Live return">${s.live.fills === 0 ? "No fills yet" : pct(s.live.return)}<div class="muted cell-sub">${s.live.days_live}d live</div></td>
      <td class="r num" data-label="Sealed-test return">${pct(s.expectations?.test?.total_return)}</td><td class="r num" data-label="Fills">${s.live.fills}</td>
      <td class="r num" data-label="Avg slippage">${s.live.avg_slippage_bps == null ? "–" : num(s.live.avg_slippage_bps, 1) + " bp"}</td></tr>`).join("")}</tbody></table></div>`;
}

function symbolSummary(syms, max = 4) {
  const names = syms.map((x) => x.symbol);
  return esc(names.slice(0, max).join(", ")) + (names.length > max ? ` <span class="muted">+${names.length - max} more</span>` : "");
}
function holdingCell(syms) {
  const held = syms.filter((x) => x.qty), pend = syms.filter((x) => x.pending);
  if (!held.length && !pend.length) return `<span class="muted">cash</span>`;
  return held.map((x) => `<div><b>${esc(x.symbol)}</b> <span class="num muted">${qty(x.qty)} worth ${money(x.value)}${x.qty < 0 ? " short" : ""}</span></div>`).join("") +
    pend.filter((x) => !(x.qty && ["buy", "short"].includes(x.pending))).map((x) => `<div class="muted">${esc(x.pending)} ${esc(x.symbol)} pending</div>`).join("");
}
