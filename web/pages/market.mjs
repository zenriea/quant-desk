// Market regimes, events and the crash test.
import { formatMoney as money, formatQty as qty, fromDisplay, LIMIT_FIELDS, strategyName, toDisplay, tradeMarkers } from "../ui-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { ago, cap, day, dt, esc, LOCALE, pct, px, signCls, zone, venueName } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { cssVar, fail } from "../components/ui.mjs";
import { dateSpan, themedChartOptions } from "./equity.mjs";
import { renderTab } from "./records.mjs";

export const MARKET_NAME = { NASDAQ: "Stocks", CRYPTO: "Crypto" };
async function loadRegimes(version) {
  const r = await api("/api/regimes");
  if (version !== state.tabVersion) return;
  const now = r.markets.map((m) => `<p><b>${MARKET_NAME[m.venue]}: ${m.label ? esc(m.label) : "not enough history yet"}</b>${m.label ? ` <span class="secondary">since ${day(m.since)}.
    ${esc(m.symbol)} is ${pct(Math.abs(m.vs_average), 1, false)} ${m.vs_average > 0 ? "above" : "below"} its 50-day average. Its recent swings are ${pct(m.swing, 0, false)} a year; ${pct(m.usual_swing, 0, false)} is usual.</span>` : ""}</p>`).join("");
  const cell = (x) => x ? `<span class="${signCls(x.return)}">${pct(x.return)}</span> <span class="muted">${x.days}d</span>` : `<span class="muted">–</span>`;
  $("#regimes").innerHTML = `<h3>Market regime</h3>${now}
    <details class="gate-more"><summary>How this is decided</summary><p class="secondary section-lead">Rising means the last close is above its 50-day average. Volatile means the daily moves of the last 20 days are larger than the past year's median.
      A day is labelled only from days that had already ended. Labels are for reading: they change no trade, and the analyst does not see this table.</p></details>
    ${r.strategies.length ? `<div class="tbl-scroll"><table class="tbl forward-tbl"><caption>Strategy results by regime of their own market</caption><thead><tr><th scope="col">Strategy</th>${r.names.map((n) => `<th scope="col">${esc(cap(n))}</th>`).join("")}</tr></thead>
      <tbody>${r.strategies.map((s) => `<tr><th scope="row"><a href="#" data-strat="${s.id}">${esc(strategyName(s.name))}</a><div class="muted cell-sub">${s.probe ? "Probe" : "Strategy"}, ${venueName(s.venue)}${s.status === "retired" ? ", retired" : ""}</div></th>
        ${r.names.map((n) => `<td class="num">Live ${cell(s.live[n])}<div class="cell-sub">Backtest ${cell(s.test[n])}</div></td>`).join("")}</tr>`).join("")}</tbody></table></div>
      <p class="muted cell-sub">d = days with a result. Backtest is the sealed test the strategy was picked on, so it looks better than live trading usually does.</p>` : `<p class="muted">No strategy has traded yet, so there are no results to split.</p>`}`;
}
// The New York date: an evening report is already the next day further east.
const usDay = (ts) => new Date(ts * 1000).toLocaleDateString(LOCALE, { timeZone: "America/New_York", year: "numeric", month: "short", day: "numeric" });
async function loadEvents(version) {
  const [c, news] = await Promise.all([api("/api/events"), isOperator() ? api("/api/news") : []]);
  if (version !== state.tabVersion) return;
  const left = Math.max(0, Math.ceil((c.fed_next - c.now) / 86400));
  $("#events").innerHTML = `<h3>Earnings, Fed days and news</h3>
    <p><b>${c.fed_next ? `Next Fed decision: ${usDay(c.fed_next)}` : "No Fed dates stored for the coming months"}</b>${c.fed_next ? ` <span class="secondary">in ${left} ${left === 1 ? "day" : "days"}.</span>` : ""}
      ${c.fed_last ? `<span class="secondary">The last one was ${usDay(c.fed_last)}.</span>` : ""}</p>
    <p><b>Latest earnings:</b> ${c.earnings.length ? c.earnings.map((e) => `${esc(e.symbol)} <span class="muted">${usDay(e.ts)}</span>`).join(", ") : `<span class="muted">none stored yet</span>`}</p>
    ${news.length ? `<ul class="notes">${news.map((n) => `<li>${/^https:\/\//.test(n.url || "") ? `<a href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">${esc(n.headline)}</a>` : esc(n.headline)}
      <div class="muted cell-sub">${esc(n.symbols.join(", "))}, ${ago(n.ts)}${n.source ? `, ${esc(n.source)}` : ""}</div></li>`).join("")}</ul>` : isOperator() ? `<p class="muted">No headlines stored yet.</p>` : ""}
    <p class="muted cell-sub">Strategies can use earnings reports and Fed days in their rules. Only the operator and the daily strategy review read headlines.</p>`;
}
const CRASH_FIELDS = [["stocks", "Stocks fall by"], ["crypto", "Crypto falls by"], ["idle_share", "Idle cash in QQQ"]];
function crashForm() {
  const v = state.crash || {}, share = state.s?.account.idle.share;
  return `<p class="secondary section-lead">What a crash would cost with today's holdings, at its lowest point, if nothing were sold on the way down. Try your own numbers, or another share of idle cash in QQQ. This changes no setting.</p>
    <form id="crash-form" novalidate><div class="form-grid">${CRASH_FIELDS.map(([k, label]) => `<div class="field"><label for="crash-${k}">${label}</label>
      <div class="input-unit"><input id="crash-${k}" name="${k}" type="text" inputmode="decimal" autocomplete="off" value="${esc(v[k] ?? "")}" placeholder="${k === "idle_share" ? toDisplay(share, "pct") : "e.g. 30"}" aria-describedby="crash-${k}-err"><span class="unit" aria-hidden="true">%</span></div>
      <div class="field-err" id="crash-${k}-err"></div></div>`).join("")}</div>
      <div class="button-row crash-go"><button class="btn primary" type="submit">Run the test</button></div></form>`;
}
async function loadCrash(form, version = state.tabVersion) {
  const query = new URLSearchParams();
  state.crash = {};
  let bad = null;
  for (const [k] of CRASH_FIELDS) {
    const input = form.elements[k], text = input.value.trim();
    const { value, error } = text ? fromDisplay(text, "pct", k === "idle_share" ? [0, 1] : [0, 0.99]) : {};
    $(`#crash-${k}-err`).textContent = error || "";
    input.setAttribute("aria-invalid", String(!!error));
    if (error) bad ||= input;
    else if (text) { state.crash[k] = text; query.set(k, k === "idle_share" ? value : -value); }
  }
  if (bad) { bad.focus(); return; }
  const r = await api(`/api/crash?${query}`);
  if (version !== state.tabVersion) return;
  const label = (k) => LIMIT_FIELDS.find((f) => f.k === k).label;
  $("#crash-result").innerHTML = `<p class="secondary">${money(r.invested)} of ${money(r.equity)} is invested${r.idle_value ? `, ${money(r.idle_value)} of it idle cash in QQQ` : ""}.</p>
    <div class="tbl-scroll"><table class="tbl forward-tbl crash-tbl"><caption class="sr-only">Estimated loss per scenario</caption><thead><tr><th scope="col">Scenario</th><th scope="col" class="r">Loss</th><th scope="col">Limits reached</th></tr></thead>
    <tbody>${r.scenarios.map((s) => `<tr><th scope="row">${esc(s.name)}<div class="muted cell-sub">${s.start ? `${dateSpan(s.start, s.end)}<br>` : ""}QQQ ${pct(s.stocks, 1)}, BTC ${pct(s.crypto, 1)}</div></th>
      <td class="r num"><span class="${s.loss > 0 ? "down" : ""}">${s.loss < 0 ? "gain " : ""}${money(Math.abs(s.loss))}</span><div class="muted cell-sub">${pct(Math.abs(s.loss_pct), 1, false)}</div>${s.idle_loss > 0 ? `<div class="muted cell-sub"><span class="idle-part">idle QQQ </span>${money(s.idle_loss)}</div>` : ""}</td>
      <td>${s.limits.length ? `<div class="chips">${s.limits.map((k) => `<span class="gchip">${esc(label(k))}</span>`).join("")}</div>` : `<span class="muted">None</span>`}</td></tr>`).join("")}</tbody></table></div>
    <p class="muted cell-sub">Past crashes and the worst stretches replay daily prices${r.since ? ` since ${day(r.since)}` : ""}, each holding with its own moves. Your own numbers count as one sudden fall that hits every holding equally.
      Reaching the daily loss limit stops new trades until the next day, and max drawdown stops them until you reset it. Neither closes anything.${r.scenarios.some((s) => s.name.startsWith("Best")) ? " The best stretches are here because shares sold short lose money when prices rise." : ""}
      ${r.estimated.length ? `Where these have no prices that far back, they move like QQQ or BTC: ${esc(r.estimated.join(", "))}.` : ""}${r.unpriced.length ? ` No price now, so left out: ${esc(r.unpriced.join(", "))}.` : ""}</p>`;
}

export async function renderMarket(body, version) {
  const u = await api("/api/universe");
  if (version !== state.tabVersion) return;
  const all = [...u.NASDAQ, ...u.CRYPTO];
  state.symbol = state.symbol || all[0];
  body.innerHTML = `<div class="section"><div class="market-pick">
    <label class="muted" for="sym">Symbol</label><select class="sel" id="sym">${all.map((s) => `<option ${s === state.symbol ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
    <span id="quote" class="num secondary" ></span></div>
    <div class="chart-tip" id="px-tip"></div><div class="chart-wrap" id="px-chart"></div>
    <div class="muted cell-sub" style="margin-top:6px">Markers show this account's simulated fills. Times are in ${zone(Date.now() / 1000)}. ${state.s?.mode.market_data === "synthetic" ? "Synthetic 15-minute bars for local/demo testing; these are not live market prices." : "Stocks: split/dividend-adjusted 15-minute bars (regular session). Crypto: Coinbase 15-minute bars."}</div></div>
    <div class="section market-section" id="regimes"><h3>Market regime</h3><p class="muted">Loading…</p></div>
    <div class="section market-section" id="events"><h3>Earnings, Fed days and news</h3><p class="muted">Loading…</p></div>
    <div class="section" id="crash"><h3>Crash test</h3>${crashForm()}<div id="crash-result"><p class="muted">Loading…</p></div></div>`;
  $("#crash-form").addEventListener("submit", (e) => { e.preventDefault(); loadCrash(e.target).catch(fail); });
  const part = (sel, load) => load().catch((err) => { if (version === state.tabVersion) $(sel).innerHTML = `<p class="err">${esc(err.message)}</p>`; });
  part("#regimes", () => loadRegimes(version));
  part("#events", () => loadEvents(version));
  part("#crash-result", () => loadCrash($("#crash-form"), version));
  $("#sym").addEventListener("change", (e) => { state.symbol = e.target.value; renderTab(); });
  if (state.charts.px) { state.charts.px.chart.remove(); state.charts.px = null; }
  const chart = LightweightCharts.createChart($("#px-chart"), { ...themedChartOptions(), autoSize: true });
  // Direction is not state: up candles are ink, down candles muted grey (the State-Only Colour Rule).
  const candleColors = () => { const up = cssVar("--text-primary"), dn = cssVar("--text-muted");
    return { upColor: up, downColor: dn, wickUpColor: up, wickDownColor: dn }; };
  const ser = chart.addSeries(LightweightCharts.CandlestickSeries, { ...candleColors(), borderVisible: false });
  state.charts.px = { chart, theme: () => { chart.applyOptions(themedChartOptions()); ser.applyOptions(candleColors()); } };
  const [c, fills] = await Promise.all([api(`/api/candles?symbol=${encodeURIComponent(state.symbol)}&limit=500`), api(`/api/fills?symbol=${encodeURIComponent(state.symbol)}&limit=200`)]);
  if (version !== state.tabVersion) return;
  if (!c.bars.length) { $("#px-tip").textContent = "No bars stored for this symbol (data unavailable)."; return; }
  ser.setData(c.bars);
  // memecoins trade far below $0.01: give the candles enough decimals not to flatten at 0
  const lo = Math.min(...c.bars.map((b) => b.low));
  const prec = lo > 0 && lo < 1 ? Math.min(12, 3 - Math.floor(Math.log10(lo))) : 2;
  ser.applyOptions({ priceFormat: { type: "price", precision: prec, minMove: 10 ** -prec } });
  const times = c.bars.map((b) => b.time);
  const markers = LightweightCharts.createSeriesMarkers(ser, []);
  let drawn = "";
  const drawMarkers = () => {
    const range = chart.timeScale().getVisibleLogicalRange(), width = chart.timeScale().width();
    if (!range || !width) return;
    const marks = tradeMarkers(fills, times, Math.ceil(110 * (range.to - range.from) / width))  // a label is up to about 110 px wide
      .map((m) => ({ time: m.time, text: m.text, position: m.up ? "belowBar" : "aboveBar", shape: m.up ? "arrowUp" : "arrowDown", color: cssVar(m.up ? "--series-1" : "--series-2") }));
    const key = JSON.stringify(marks);
    if (key !== drawn) { drawn = key; markers.setMarkers(marks); }
  };
  state.charts.px.theme = () => { chart.applyOptions(themedChartOptions()); ser.applyOptions(candleColors()); drawMarkers(); };
  chart.timeScale().subscribeVisibleLogicalRangeChange(drawMarkers);
  chart.timeScale().fitContent();
  drawMarkers();
  chart.subscribeCrosshairMove((p) => {
    const d = p && p.time ? p.seriesData.get(ser) : null;
    $("#px-tip").textContent = d ? `${dt(p.time)}  O ${px(d.open)}  H ${px(d.high)}  L ${px(d.low)}  C ${px(d.close)}` : "";
  });
  const q = c.quote;
  $("#quote").textContent = q ? `bid ${px(q.bid)}, ask ${px(q.ask)}, last ${px(q.last)}, ${esc(q.source)}, ${ago(q.ts)}` : "no live quote";
}
