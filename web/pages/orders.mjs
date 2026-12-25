// Orders, fills and closed trades.
import { formatMoney as money, formatQty as qty, numberFormat, readable, sideName, strategyName } from "../ui-model.mjs";
import { $, state } from "../core/state.mjs";
import { dt, esc, num, pct, px, rich, signCls, technical } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { known, t } from "../core/i18n.mjs";
import { arrow, moreButton, segments, stateBox } from "../components/ui.mjs";
import { pickTrades } from "../trading-model.mjs";
import { focusRow, redraw, renderTab, unchanged } from "./records.mjs";

// shortcut: the newest 200 of each kind; older ones need paging on the server.
const MOST = 200, FIRST = 12;
const view = { deals: "trades", result: "all", symbol: "", sort: "new", shown: FIRST };
const lists = {}, open = new Set();  // the last answers, and the trades that are open

export const STATUS = { intent: t("intent"), submitted: t("submitted"), partially_filled: t("partially filled"), filled: t("filled"), rejected: t("rejected"), cancelled: t("cancelled"), expired: t("expired") };
const status = (key) => `<span class="status ${esc(key)}">${STATUS[key] ?? esc(key.replaceAll("_", " "))}</span>`;
const PROBE = `<span class="probe-chip">${t("Probe")}</span>`;
// The sentence is made by the server; its percentages follow the reader's number format.
const verdict = (text) => esc(known(text)).replace(/([+-]?)(\d+)(\.\d+)?%/g, (_, sign, whole, rest = "") => pct(Number(`${sign}${whole}${rest}`) / 100, Math.max(0, rest.length - 1), !!sign));

// Why it was bought and sold, what it cost and how it compares, from the stored orders and fills.
function story(x) {
  const why = (w) => `${rich(w.text)} <a href="#" data-order="${w.order_id}">${t("Order #{id}", { id: w.order_id })}</a>${w.rules.length ? `<div class="muted cell-sub">${w.rules.map((rule) => `<code>${esc(rule)}</code>`).join("<br>")}</div>` : ""}`;
  const dividends = { amount: money(Math.abs(x.dividends), 2) };
  return `<dl class="story"><dt>${x.short ? t("Why it sold short") : t("Why it bought")}</dt><dd>${why(x.entry)}</dd><dt>${x.short ? t("Why it bought back") : t("Why it sold")}</dt><dd>${why(x.exit)}</dd>
    <dt>${t("Costs")}</dt><dd>${t("{fees} in fees, about {slippage} in spread and slippage.", { fees: money(x.fees, 2), slippage: money(x.slippage, 2) })}${
      !x.dividends ? "" : ` ${x.dividends < 0 ? t("The result includes {amount} of dividends owed to the lender.", dividends) : t("The result includes {amount} of dividends.", dividends)}`}</dd>
    <dt>${t("Against the test")}</dt><dd>${verdict(x.verdict)}</dd></dl>${technical([x.strategy, x.entry.text, x.exit.text, x.verdict]).replace("<details", `<details id="trade-raw-${x.fill_id}"`)}`;
}
const run = (x) => `<a href="#" data-strat="${x.strategy_id}">${esc(strategyName(x.strategy))}</a> ${x.probe ? PROBE : ""} <span class="muted">${t("{from} to {to}", { from: dt(x.opened_at), to: dt(x.closed_at) })}</span>`;
const result = (x) => `<span class="${signCls(x.pnl)}">${arrow(x.pnl)}${money(x.pnl, 2)}</span>`;
// A strategy's drawer shows its trades with their whole story.
export function tradeStories(trades) {
  if (!trades.length) return `<div class="empty compact">${t("No closed trades yet. Each one gets an explanation here once its holding is sold.")}</div>`;
  return `<ul class="story-list">${trades.map((x) => `<li><div class="story-head"><b>${esc(x.symbol)}</b>${x.short ? ` <span class="muted">${t("sold short")}</span>` : ""} <span class="num">${result(x)} (${pct(x.return)})</span></div>
    <div class="cell-sub">${run(x)}</div>${story(x)}</li>`).join("")}</ul>`;
}

function held(seconds) {
  if (seconds < 3600) return t("{n}m", { n: Math.max(1, Math.round(seconds / 60)) });
  const one = numberFormat({ maximumFractionDigits: 1 });
  return seconds < 86400 ? t("{n}h", { n: one.format(seconds / 3600) }) : t("{n}d", { n: one.format(seconds / 86400) });
}
// Class names a1, b1, a2 and b2 are a cell's place in the two lines of a row on a phone. The other cells are left out there.
const table = (name, heads, rows) => `<div class="tbl-scroll"><table class="tbl deal-tbl" aria-label="${name}"><thead><tr>${heads.map(([text, cls = ""]) => `<th scope="col" class="${cls}">${text}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
const PARTS = {
  trades: {
    name: t("Closed trades"), empty: t("No closed trades yet. Each one gets an explanation here once its holding is sold."),
    heads: [[t("Symbol")], [t("Strategy"), "wide"], [t("Result"), "r"], [t("Return"), "r"], [t("Held"), "r"], [t("Closed"), "r"]],
    row: (x) => { const isOpen = open.has(x.fill_id);
      return `<tr class="clickable" data-trade="${x.fill_id}"><td class="a1"><button type="button" class="row-toggle" data-trade-toggle="${x.fill_id}" aria-expanded="${isOpen}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg><b>${esc(x.symbol)}</b><span class="sr-only">${t("why it was traded")}</span></button>${x.short ? ` <span class="muted">${t("sold short")}</span>` : ""}${x.probe ? `<span class="on-phone"> ${PROBE}</span>` : ""}</td>
        <td class="wide"><div><span class="cut" title="${esc(strategyName(x.strategy))}">${esc(strategyName(x.strategy))}</span>${x.probe ? PROBE : ""}</div></td><td class="r num b1">${result(x)}</td><td class="r num b2 ${signCls(x.return)}">${pct(x.return)}</td>
        <td class="r num">${held(x.closed_at - x.opened_at)}</td><td class="r muted a2">${dt(x.closed_at)}</td></tr>${isOpen ? `<tr class="detail-row"><td colspan="6"><p>${run(x)}</p>${story(x)}</td></tr>` : ""}`; },
  },
  orders: {
    name: t("Orders"), empty: t("No orders yet."),
    heads: [["#"], [t("Symbol")], [t("Side")], [t("Quantity"), "r"], [t("Filled"), "r"], [t("Average price"), "r"], [t("Status")], [t("Reason"), "wide"], [t("Created"), "r"]],
    row: (o) => { const note = [REASON[o.reason] ?? esc(readable(o.reason)), o.status_note && o.status_note !== "approved" ? esc(known(readable(o.status_note))) : ""].filter(Boolean).join(": ");
      return `<tr class="clickable" data-order="${o.id}"><td class="num"><a href="#" data-order="${o.id}">${o.id}</a></td><td class="a1"><a href="#" data-order="${o.id}"><b>${esc(o.symbol)}</b></a></td><td class="a2">${esc(sideName(o.side))}</td>
        <td class="r num">${qty(o.qty)}</td><td class="r num">${qty(o.filled_qty)}</td><td class="r num">${px(o.avg_price)}</td><td class="b1">${status(o.status)}</td><td class="wide secondary"><div class="cut" title="${note}">${note}</div></td><td class="r muted b2">${dt(o.created_at)}</td></tr>`; },
    foot: `<p class="muted">${t("An <b>intent</b> is written down with its reason before the risk checks. A <b>fill</b> is a simulated trade against a live quote. They are never the same row.")}</p>`,
  },
  fills: {
    name: t("Fills"), empty: t("No fills yet."),
    heads: [[t("Symbol")], [t("Side")], [t("Quantity"), "r"], [t("Price"), "r"], [t("Fee"), "r"], [t("Spread"), "r"], [t("Impact"), "r"], [t("Price basis"), "wide"], [t("Time"), "r"]],
    row: (f) => { const basis = [f.price_basis, f.notes].filter(Boolean).map((text) => esc(readable(text))).join(", ") || t("Not recorded");
      return `<tr class="clickable" data-order="${f.order_id}"><td class="a1"><a href="#" data-order="${f.order_id}"><b>${esc(f.symbol)}</b><span class="sr-only"> ${t("Order #{id}", { id: f.order_id })}</span></a></td><td class="a2">${esc(sideName(f.side))}</td><td class="r num">${qty(f.qty)}</td><td class="r num b1">${px(f.price)}</td>
        <td class="r num">${money(f.fee, 2)}</td><td class="r num">${f.spread_bps == null ? "–" : `${num(f.spread_bps, 1)} bp`}</td><td class="r num">${f.slippage_bps == null ? "–" : `${num(f.slippage_bps, 1)} bp`}</td><td class="wide secondary"><div class="cut" title="${basis}">${basis}</div></td><td class="r muted b2">${dt(f.ts)}</td></tr>`; },
  },
};
const REASON = { entry: t("entry"), exit: t("exit"), "exit rule": t("exit rule"), flatten: t("closing the position"), reconcile: t("matching the ledger"), "idle cash": t("idle cash") };

function draw() {
  const { deals, result: kind, sort } = view, part = PARTS[deals], list = lists[deals], counts = state.s?.counts || {};
  const count = (n) => n == null ? undefined : n >= MOST ? `${MOST}+` : n;
  const symbols = [...new Set((list || []).map((x) => x.symbol))].sort();
  if (list && !symbols.includes(view.symbol)) view.symbol = "";
  const picked = deals === "trades" ? pickTrades(list || [], view) : { rows: (list || []).filter((x) => !view.symbol || x.symbol === view.symbol) };
  const { rows } = picked, options = (choices, current) => choices.map(([key, text]) => `<option value="${esc(key)}"${key === current ? " selected" : ""}>${esc(text)}</option>`).join("");
  redraw($("#tab-body"), `<section class="section deals"><div class="deals-bar">
      ${segments("deals", t("Show"), [["trades", PARTS.trades.name, count(lists.trades?.length)], ["orders", PARTS.orders.name, counts.orders], ["fills", PARTS.fills.name, counts.fills]], deals)}
      ${deals !== "trades" || !list?.length ? "" : segments("result", t("Result"), [["all", t("All"), picked.all], ["won", t("Winners"), picked.won], ["lost", t("Losers"), picked.lost]], kind)}
      ${symbols.length < 2 ? "" : `<select class="sel" id="deals-symbol" aria-label="${t("Symbol")}"><option value="">${t("All symbols")}</option>${options(symbols.map((x) => [x, x]), view.symbol)}</select>`}
      ${deals !== "trades" || !list?.length ? "" : `<select class="sel" id="deals-sort" aria-label="${t("Order of the list")}">${options([["new", t("Newest first")], ["gain", t("Largest gain first")], ["loss", t("Largest loss first")]], sort)}</select>`}</div>
    ${!list ? stateBox("loading", t("Loading…")) : !list.length ? `<div class="empty">${part.empty}</div>` : !rows.length ? `<div class="empty">${t("No trade fits this choice.")}</div>` : `${table(part.name, part.heads, rows.slice(0, view.shown).map(part.row))}
    <div class="deals-end">${deals === "trades" ? `<p>${t("Together {total} after costs", { total: `<b class="num ${signCls(picked.total)}">${money(picked.total, 2)}</b>` })}</p>` : ""}${moreButton("deals", Math.min(view.shown, rows.length), rows.length, FIRST)}
      ${list.length < MOST ? "" : `<p class="muted">${t("Only the newest {n} are listed.", { n: MOST })}</p>`}</div>${part.foot || ""}`}</section>`);
}
export async function renderOrders(body, version, quiet) {
  const { deals } = view, list = await api(`/api/${deals}?limit=${MOST}`);
  if (version !== state.tabVersion || unchanged([deals, list], version, quiet)) return;
  lists[deals] = list;
  draw();
}

$("#tab-body").addEventListener("click", (e) => {
  if (state.tab !== "orders") return;
  const button = e.target.closest("[data-deals], [data-result], [data-more='deals']"), row = !e.target.closest("a, .detail-row") && e.target.closest("[data-trade]");
  if (row) {
    const id = Number(row.dataset.trade);
    open.has(id) ? open.delete(id) : open.add(id);
    draw();
  } else if (button?.dataset.more) {
    const from = view.shown;
    view.shown += FIRST; draw();
    focusRow($("#tab-body tbody"), from);
  } else if (button) {
    const { deals, result: kind } = button.dataset;
    view.shown = FIRST;
    if (kind) view.result = kind; else view.deals = deals;
    draw();
    if (deals) renderTab({ quiet: true });
  }
});
$("#tab-body").addEventListener("change", (e) => {
  const key = { "deals-symbol": "symbol", "deals-sort": "sort" }[e.target.id];
  if (!key) return;
  view[key] = e.target.value; view.shown = FIRST;
  draw();
});
