// Orders, fills and closed trades.
import { formatMoney as money, formatQty as qty, readable, strategyName } from "../ui-model.mjs";
import { state } from "../core/state.mjs";
import { dt, esc, num, pct, px, rich, signCls, technical } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { unchanged } from "./records.mjs";

// One closed trade per entry, explained by the server from stored orders and fills.
export function tradeStories(trades) {
  if (!trades.length) return `<div class="empty compact">No closed trades yet. Each one gets an explanation here once its holding is sold.</div>`;
  const why = (w) => `${rich(w.text)} <a href="#" data-order="${w.order_id}">Order #${w.order_id}</a>${w.rules.length ? `<div class="muted cell-sub">${w.rules.map((x) => `<code>${esc(x)}</code>`).join("<br>")}</div>` : ""}`;
  return `<ul class="story-list">${trades.map((t) => `<li><div class="story-head"><b>${esc(t.symbol)}${t.short ? " short" : ""}</b> <span class="num ${signCls(t.pnl)}">${money(t.pnl, 2)} (${pct(t.return)})</span></div>
    <div class="muted cell-sub"><a href="#" data-strat="${t.strategy_id}">${esc(strategyName(t.strategy))}</a>${t.probe ? " · probe" : ""} · ${dt(t.opened_at)} to ${dt(t.closed_at)}</div>
    <dl class="story"><dt>Why it ${t.short ? "sold short" : "bought"}</dt><dd>${why(t.entry)}</dd><dt>Why it ${t.short ? "bought back" : "sold"}</dt><dd>${why(t.exit)}</dd>
    <dt>Costs</dt><dd>${money(t.fees, 2)} fees, about ${money(t.slippage, 2)} spread and slippage${t.dividends ? `; ${money(Math.abs(t.dividends), 2)} dividends ${t.dividends < 0 ? "owed to the lender, " : ""}included in the result` : ""}</dd>
    <dt>Against the test</dt><dd>${rich(t.verdict)}</dd></dl>${technical([t.strategy, t.entry.text, t.exit.text, t.verdict])}</li>`).join("")}</ul>`;
}
export async function renderOrders(body, version, quiet) {
  const [orders, fills, trades] = await Promise.all([api("/api/orders?limit=100"), api("/api/fills?limit=100"), api("/api/trades?limit=20")]);
  if (version !== state.tabVersion || unchanged([orders, fills, trades], version, quiet)) return;
  body.innerHTML = `<h4 class="muted" style="margin:0 0 6px">Closed trades explained</h4>${tradeStories(trades)}
    <div class="secondary" style="font-size:13px;margin-bottom:8px">An <b>intent</b> is recorded with its rationale before risk checks;
    a <b>fill</b> is a simulated execution against a live quote. They are never the same row.</div>
    <h4 class="muted" style="margin:6px 0">Orders</h4>
    ${orders.length ? `<div class="tbl-scroll"><table class="tbl"><thead><tr><th>#</th><th>Created</th><th>Side</th><th>Symbol</th><th class="r">Qty</th><th class="r">Filled</th>
      <th class="r">Avg px</th><th>Status</th><th>Note</th></tr></thead><tbody>${orders.map((o) => `<tr class="clickable" data-order="${o.id}"><td class="num"><a href="#" data-order="${o.id}">${o.id}</a></td>
      <td class="muted" style="white-space:nowrap">${dt(o.created_at)}</td><td>${esc(o.side)}</td><td>${esc(o.symbol)}</td><td class="r num">${qty(o.qty)}</td>
      <td class="r num">${qty(o.filled_qty)}</td><td class="r num">${px(o.avg_price)}</td><td><span class="status ${esc(o.status)}">${esc(o.status.replaceAll("_", " "))}</span></td>
      <td class="secondary" style="font-size:12px">${esc(readable(o.status_note || o.reason))}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">No orders yet.</div>`}
    <h4 class="muted" style="margin:16px 0 6px">Fills</h4>
    ${fills.length ? `<div class="tbl-scroll"><table class="tbl"><thead><tr><th>Time</th><th>Side</th><th>Symbol</th><th class="r">Qty</th><th class="r">Price</th>
      <th class="r">Fee</th><th class="r">Spread</th><th class="r">Impact</th><th>Price basis</th></tr></thead><tbody>${fills.map((f) => `<tr><td class="muted" style="white-space:nowrap">${dt(f.ts)}</td>
      <td>${esc(f.side)}</td><td>${esc(f.symbol)}</td><td class="r num">${qty(f.qty)}</td><td class="r num">${px(f.price)}</td><td class="r num">${money(f.fee, 2)}</td>
      <td class="r num">${f.spread_bps == null ? "–" : num(f.spread_bps, 1) + " bp"}</td><td class="r num">${num(f.slippage_bps, 1)} bp</td>
      <td class="secondary" style="font-size:12px">${esc(readable(f.price_basis))}${f.notes ? " · " + esc(readable(f.notes)) : ""}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">No fills yet.</div>`}`;
}
