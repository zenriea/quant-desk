// Open positions.
import { formatMoney as money, formatQty as qty, sizingText, strategyName } from "../ui-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { ago, dt, esc, exactQty, pct, px, rich, signCls, technical, venueName } from "../core/format.mjs";
import { known, plural, t } from "../core/i18n.mjs";
import { arrow, moreButton } from "../components/ui.mjs";
import { askQuestion } from "./ask.mjs";
import { focusRow, redraw } from "./records.mjs";

// Where a price came from.
const BASIS = { quote_mid: t("quote mid"), last_trade: t("last trade"), bar_close: t("bar close"), degraded_bar: t("degraded: an old bar"), degraded_quote: t("degraded: an old quote"),
  basis_hold: t("no price: prices are being adjusted"), split_refresh: t("no price: a share split is being processed"), none: t("no price") };
const FIRST = 6, openPos = new Set();
let all = false;

function opened(r, key, name) {
  const symbol = esc(r.symbol), amount = qty(r.qty), exits = r.exit_conditions.map((x) => `<li>${rich(known(x))}</li>`).join("");
  // Its own ids keep the technical part open, and the keyboard on it, while the table is drawn again every ten seconds.
  const raw = technical([r.strategy, r.entry_rationale, ...(r.sizing?.reasons || []), ...r.exit_conditions, r.idle ? "" : r.exit_plan], [exactQty(t("Exact quantity"), r.qty)])
    .replace("<details", `<details id="pos-raw:${esc(key)}"`).replace("<summary", `<summary id="pos-raw-toggle:${esc(key)}"`);
  return `<tr class="detail-row"><td colspan="8"><p class="secondary mark-source">${t("{name}, {qty} at {price}, {share} of the account", { name, qty: amount, price: px(r.avg_cost), share: pct(r.weight, 1, false) })}<br>
      ${t("Marked at {price}, {source}, {when} ({time})", { price: px(r.mark), source: BASIS[r.mark_basis] ?? (r.mark_basis ? esc(r.mark_basis.replaceAll("_", " ")) : t("source not recorded")), when: ago(r.mark_as_of), time: dt(r.mark_as_of) })}</p><div class="detail-grid">
      <div><h4>${t("Why I entered (recorded before the fill)")}</h4><div class="pre">${rich(r.entry_rationale || "–")}</div>
        ${r.entry_order_id ? `<div><a href="#" data-order="${r.entry_order_id}">${t("order #{id}", { id: r.entry_order_id })}</a></div>` : ""}</div>
      <div><h4>${t("What would make me exit")}</h4><ul>${exits}</ul>
        ${r.idle ? "" : `<h4>${t("Exit plan")}</h4><div class="pre">${rich(r.exit_plan || "–")}</div>`}
        <div>${isOperator() ? `<button class="btn small" data-askpos="${symbol}">${t("Ask about {symbol}", { symbol })}</button>` : ""}
        ${r.idle ? "" : `<a href="#" data-strat="${r.strategy_id}">${t("strategy record")}</a>`}</div></div>
    </div>${r.sizing ? `<p class="secondary mark-source"><b>${t("Size:")}</b> ${rich(sizingText(r.sizing, r.qty < 0))}</p>` : ""}${raw}</td></tr>`;
}
export function renderPositions(s) {
  const p = s.positions, n = p.length, { gross, short } = s.account;
  $("#pos-summary").textContent = n ? [plural(n, "1 position", "{n} positions"), money(gross), short ? t("{money} of it short", { money: money(short) }) : ""].filter(Boolean).join(", ") : t("All cash");
  if (!n) {
    $("#positions").innerHTML = `<div class="empty compact">${s.strategies.length ? t("All cash. Live strategies are waiting for their entry rules on the next bar close.") : t("All cash. Nothing is live yet; Gates says why.")}</div>`;
    return;
  }
  const first = all || n <= FIRST + 1 ? n : FIRST;  // a button that brings one row takes as much room as the row
  const rows = p.map((r, i) => {
    const key = `${r.strategy_id}:${r.symbol}`, open = openPos.has(key), symbol = esc(r.symbol), name = r.idle ? t("Idle cash") : esc(strategyName(r.strategy));
    return `<tr class="clickable" data-pos="${esc(key)}"${i < first ? "" : " hidden"}>
      <td><button type="button" class="row-toggle" data-pos-toggle="${esc(key)}" aria-expanded="${open}" aria-label="${r.qty < 0 ? t("{symbol}: why it was sold short, and what would close it", { symbol }) : t("{symbol}: why it was bought, and what would close it", { symbol })}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg><b>${symbol}</b></button> <span class="muted cell-sub">${venueName(r.venue)}${r.qty < 0 ? `, ${t("short")}` : ""}</span></td>
      <td class="pos-what"><div><span class="pos-name" title="${name}">${name}</span>${r.probe ? `<span class="probe-chip">${t("Probe")}</span>` : `<span class="pos-live">${r.idle ? t("idle cash") : t("Live")}</span>`}</div></td>
      <td class="r num pos-qty">${qty(r.qty)}</td>
      <td class="r num pos-more">${px(r.avg_cost)}</td>
      <td class="r num pos-mark">${px(r.mark)}</td>
      <td class="r num pos-value">${money(r.value)}</td>
      <td class="r num pos-pnl ${signCls(r.unrealized)}">${arrow(r.unrealized)}${money(r.unrealized, 2)} <span class="pos-pct">${pct(r.unrealized_pct)}</span></td>
      <td class="r num pos-more">${pct(r.weight, 1, false)}</td>
    </tr>${open ? opened(r, key, name) : ""}`;
  }).join("");
  const heads = [[t("Symbol"), ""], [t("Strategy"), "pos-what"], [t("Quantity"), "r pos-qty"], [t("Avg cost"), "r pos-more"], [t("Price now"), "r pos-mark"], [t("Value"), "r pos-value"], [t("Unrealized"), "r pos-pnl"], [t("Weight"), "r pos-more"]];
  redraw($("#positions"), `<table class="tbl"><thead><tr>${heads.map(([text, name]) => `<th scope="col" class="${name}">${text}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>${moreButton("positions", first, n, n)}`);
}
$("#positions").addEventListener("click", (e) => {
  const ask = e.target.closest("[data-askpos]");
  // The question stays in English: the rules engine, which answers without an AI, looks for English words.
  if (ask) { e.stopPropagation(); askQuestion(`Why did you buy ${ask.dataset.askpos}, and what would make you sell it?`); return; }
  if (e.target.closest("[data-more]")) { all = true; renderPositions(state.s); focusRow($("#positions tbody"), FIRST); return; }
  const tr = e.target.closest("[data-pos]");
  if (!tr || e.target.closest("a")) return;
  const k = tr.dataset.pos; openPos.has(k) ? openPos.delete(k) : openPos.add(k); renderPositions(state.s);
  if (e.target.closest("[data-pos-toggle]")) $(`#positions [data-pos-toggle="${CSS.escape(k)}"]`)?.focus();
});
