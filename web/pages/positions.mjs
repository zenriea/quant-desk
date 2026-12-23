// Open positions.
import { formatMoney as money, formatQty as qty, sizingText, strategyName } from "../ui-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { ago, dt, esc, exactQty, pct, px, rich, signCls, technical } from "../core/format.mjs";
import { arrow } from "../components/ui.mjs";
import { askQuestion } from "./ask.mjs";

const openPos = new Set();
export function renderPositions(s) {
  const p = s.positions;
  $("#pos-summary").textContent = p.length ? `${p.length} position${p.length > 1 ? "s" : ""} · ${money(s.account.gross)}${s.account.short ? `, ${money(s.account.short)} of it short` : ""}` : "All cash";
  if (!p.length) {
    $("#positions").innerHTML = `<div class="empty compact">${s.strategies.length ?
      "All cash. Live sleeves are waiting for their entry rules on the next bar close." :
      "All cash. Nothing is live yet; Pipeline says why."}</div>`;
    return;
  }
  const rows = p.map((r, i) => {
    const key = `${r.strategy_id}:${r.symbol}`;
    const open = openPos.has(key);
    return `<tr class="clickable" data-pos="${esc(key)}">
      <td><button type="button" class="row-toggle" data-pos-toggle aria-expanded="${open}" aria-label="${open ? "Hide" : "Show"} why ${esc(r.symbol)} was ${r.qty < 0 ? "sold short" : "bought"} and its exit rules">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg><b>${esc(r.symbol)}</b></button> <span class="muted cell-sub">${esc(r.venue)}${r.qty < 0 ? " · short" : ""}</span></td>
      <td class="pos-what"><div><span class="pos-name" title="${esc(strategyName(r.strategy))}">${esc(strategyName(r.strategy))}</span>${r.probe ? '<span class="probe-chip">probe</span>' : `<span class="pos-live">${r.idle ? "idle cash" : "live"}</span>`}</div></td>
      <td class="r num pos-qty">${qty(r.qty)}</td>
      <td class="r num pos-more">${px(r.avg_cost)}</td>
      <td class="r num pos-mark">${px(r.mark)}</td>
      <td class="r num pos-value">${money(r.value)}</td>
      <td class="r num pos-pnl ${signCls(r.unrealized)}">${arrow(r.unrealized)}${money(r.unrealized, 2)} <span class="pos-pct">${pct(r.unrealized_pct)}</span></td>
      <td class="r num pos-more">${pct(r.weight, 1, false)}</td>
    </tr>
    ${open ? `<tr class="detail-row"><td colspan="8"><p class="secondary mark-source">${esc(strategyName(r.strategy))} · ${qty(r.qty)} at ${px(r.avg_cost)} · ${pct(r.weight, 1, false)} of the account<br>Marked at ${px(r.mark)} · ${esc((r.mark_basis || "basis not recorded").replaceAll("_", " "))} · ${ago(r.mark_as_of)} (${dt(r.mark_as_of)})</p><div class="detail-grid">
      <div><h4>Why I entered (recorded before the fill)</h4><div class="pre">${rich(r.entry_rationale || "–")}</div>
        ${r.entry_order_id ? `<div style="margin-top:6px"><a href="#" data-order="${r.entry_order_id}">order #${r.entry_order_id}</a></div>` : ""}</div>
      <div><h4>What would make me exit</h4><ul style="margin:0;padding-left:18px">${r.exit_conditions.map((x) => `<li>${rich(x)}</li>`).join("")}</ul>
        ${r.idle ? "" : `<h4 style="margin-top:10px">Exit plan</h4><div class="pre">${rich(r.exit_plan || "–")}</div>`}
        <div style="margin-top:8px">${isOperator() ? `<button class="btn small" data-askpos="${esc(r.symbol)}" style="margin-right:8px">Ask about ${esc(r.symbol)}</button>` : ""}
        ${r.idle ? "" : `<a href="#" data-strat="${r.strategy_id}">strategy record</a>`}</div></div>
    </div>${r.sizing ? `<p class="secondary mark-source"><b>Size:</b> ${rich(sizingText(r.sizing, r.qty < 0))}</p>` : ""}${technical([r.strategy, r.entry_rationale, ...(r.sizing?.reasons || []), ...r.exit_conditions, r.idle ? "" : r.exit_plan], [exactQty("Exact quantity", r.qty)])}</td></tr>` : ""}`;
  }).join("");
  const details = () => [...document.querySelectorAll("#positions .detail-row")].map((row) => [row.previousElementSibling.dataset.pos, row.querySelector("details")]);
  const active = document.activeElement, before = details().filter(([, d]) => d?.open || d?.contains(active));
  $("#positions").innerHTML = `<table class="tbl"><thead><tr><th>Symbol</th><th class="pos-what">Strategy</th><th class="r">Qty</th><th class="r pos-more">Avg cost</th>
    <th class="r">Mark</th><th class="r">Value</th><th class="r">Unrealized</th><th class="r pos-more">Weight</th></tr></thead><tbody>${rows}</tbody></table>`;
  // The table is redrawn every ten seconds: a disclosure being read stays open and keeps the keyboard.
  const now = new Map(details());
  for (const [key, old] of before) {
    const d = now.get(key); if (!d) continue;
    d.open = old.open; if (old.contains(active)) d.querySelector("summary").focus({ preventScroll: true });
  }
}
$("#positions").addEventListener("click", (e) => {
  const ask = e.target.closest("[data-askpos]");
  if (ask) { e.stopPropagation(); askQuestion(`Why did you buy ${ask.dataset.askpos}, and what would make you sell it?`); return; }
  const tr = e.target.closest("[data-pos]");
  if (!tr || e.target.closest("a")) return;
  const k = tr.dataset.pos; openPos.has(k) ? openPos.delete(k) : openPos.add(k); renderPositions(state.s);
  if (e.target.closest("[data-pos-toggle]")) $(`#positions [data-pos="${CSS.escape(k)}"] [data-pos-toggle]`)?.focus();
});
