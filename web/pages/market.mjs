// Prices, events, market regimes and the crash test.
import { formatMoney as money, fromDisplay, LIMIT_FIELDS, strategyName, toDisplay, tradeMarkers } from "../ui-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { ago, cap, day, dt, esc, LOCALE, pct, px, signCls, venueName, zone } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { t } from "../core/i18n.mjs";
import { cssVar, moreButton, stateBox } from "../components/ui.mjs";
import { dateSpan, fitChart, themedChartOptions } from "./equity.mjs";

export const MARKET_NAME = { NASDAQ: t("Stocks"), CRYPTO: t("Crypto") };
const names = (list) => esc(list.join(", "));
// Long lists open a few rows at a time. The answers are kept, so opening one asks for nothing.
const STEP = { news: 3, regimes: 3 };
const shown = { ...STEP }, answers = {};

/* ------------------------------------------------------------------ prices */
async function loadChart() {
  const { tabVersion, symbol } = state, box = $("#px-chart");
  const current = () => tabVersion === state.tabVersion && symbol === state.symbol;
  const replace = (html) => {
    state.charts.px?.chart.remove(); state.charts.px = null;
    $("#px-tip").textContent = ""; box.innerHTML = html;
    if (html) { box.removeAttribute("role"); box.removeAttribute("aria-label"); }
    else { box.setAttribute("role", "img"); box.setAttribute("aria-label", t("Price chart of {symbol}", { symbol })); }
  };
  $("#quote").textContent = ""; replace(stateBox("loading", t("Loading…")));  // never one symbol's price under another's name
  let c, fills;
  try { [c, fills] = await Promise.all([api(`/api/candles?symbol=${encodeURIComponent(symbol)}&limit=500`), api(`/api/fills?symbol=${encodeURIComponent(symbol)}&limit=200`)]); }
  catch (err) { if (current()) replace(stateBox("error", t("The prices could not be loaded"), err.message, "chart")); return; }
  if (!current()) return;
  const q = c.quote;
  $("#quote").textContent = q ? `${t("bid {bid}, ask {ask}, last {last}", { bid: px(q.bid), ask: px(q.ask), last: px(q.last) })}, ${q.source === "synthetic" ? t("synthetic") : q.source}, ${ago(q.ts)}` : t("no live quote");
  replace(c.bars.length ? "" : stateBox("empty", t("No prices stored for {symbol}", { symbol })));
  if (!c.bars.length) return;
  const chart = LightweightCharts.createChart(box, { ...themedChartOptions(), autoSize: true });
  // Direction is not state: up candles are ink, down candles muted grey (the State-Only Colour Rule).
  const candleColors = () => { const up = cssVar("--text-primary"), dn = cssVar("--text-muted");
    return { upColor: up, downColor: dn, wickUpColor: up, wickDownColor: dn }; };
  // memecoins trade far below $0.01: give the candles enough decimals not to flatten at 0
  const lo = Math.min(...c.bars.map((b) => b.low));
  const precision = lo > 0 && lo < 1 ? Math.min(12, 3 - Math.floor(Math.log10(lo))) : 2;
  const ser = chart.addSeries(LightweightCharts.CandlestickSeries, { ...candleColors(), borderVisible: false, priceFormat: { type: "price", precision, minMove: 10 ** -precision } });
  ser.setData(c.bars);
  const times = c.bars.map((b) => b.time), markers = LightweightCharts.createSeriesMarkers(ser, []);
  let drawn = "";
  const drawMarkers = () => {
    const range = chart.timeScale().getVisibleLogicalRange(), width = chart.timeScale().width();
    if (!range || !width) return;
    const marks = tradeMarkers(fills, times, Math.ceil(110 * (range.to - range.from) / width))  // a label is up to about 110 px wide
      .map((m) => ({ time: m.time, text: m.text, position: m.up ? "belowBar" : "aboveBar", shape: m.up ? "arrowUp" : "arrowDown", color: cssVar(m.up ? "--series-1" : "--series-2") }));
    const key = JSON.stringify(marks);
    if (key !== drawn) { drawn = key; markers.setMarkers(marks); }
  };
  state.charts.px = { chart, theme: () => { chart.applyOptions(themedChartOptions()); ser.applyOptions(candleColors()); drawMarkers(); } };
  chart.timeScale().subscribeVisibleLogicalRangeChange(drawMarkers);
  fitChart(chart, box);
  drawMarkers();
  chart.subscribeCrosshairMove((p) => {
    const d = p?.time ? p.seriesData.get(ser) : null;
    $("#px-tip").textContent = d ? `${dt(p.time)}  ${t("O {open}  H {high}  L {low}  C {close}", { open: px(d.open), high: px(d.high), low: px(d.low), close: px(d.close) })}` : "";
  });
}

/* ------------------------------------------------------------------ Fed days, earnings and news: each loads, fails and ages by itself */
// The New York date: an evening report is already the next day further east.
const usDay = (ts, options = { year: "numeric" }) => new Date(ts * 1000).toLocaleDateString(LOCALE, { timeZone: "America/New_York", month: "short", day: "numeric", ...options });
const NOT_HERE = { demo: ["off", t("Demo data, not downloaded"), t("This desk runs on demo data, so it downloads nothing.")], keys: ["off", t("Not set up here"), t("News comes from Alpaca, and this desk has no Alpaca keys.")] };
// Not set up, failing, out of date and still waiting are different things, and none of them is an empty list.
function sourceNote(s) {
  if (s.off) return NOT_HERE[s.off];
  if (s.failing) return ["error", t("The download is failing"), t("The desk tries again every few minutes.")];
  if (s.old) return ["old", t("This may be out of date"), t("Nothing newer has been downloaded since {when}.", { when: dt(s.ok_at) })];
  return s.ok_at ? null : ["empty", t("Waiting for the first download"), ""];
}
function drawSource(name, s, rows, empty) {
  const note = sourceNote(s), [kind, title, detail] = note || [];
  $(`#market-${name}-when`).innerHTML = kind === "off" ? title : s.ok_at ? `<span class="${note ? "late" : ""}">${t("Updated {when}", { when: ago(s.ok_at) })}</span>` : "";
  $(`#market-${name}`).innerHTML = (rows ? rows + (note && kind !== "off" ? `<p class="source-note ${kind}"><b>${title}.</b> ${detail}</p>` : "")
    : note ? stateBox(kind, title, detail, kind === "error" ? name : "") : stateBox("empty", empty))
    + (s.error ? `<details class="gate-more"><summary>${t("What went wrong")}</summary><p class="pre">${esc(s.error)}</p></details>` : "");
}
function fedDays(c) {
  if (!c.fed_next) return stateBox("error", t("The list of Fed days has run out"),
    t("The last date in it was {day}. The dates are typed in by hand, so new ones have to be added. Until then, rules that use Fed days get no value.", { day: usDay(c.fed_end) }));
  const left = c.fed_in_days === 0 ? t("today") : c.fed_in_days === 1 ? t("tomorrow") : t("in {n} days", { n: c.fed_in_days });
  return `<dl class="fed-days"><div><dt>${t("Next decision")}</dt><dd><b>${usDay(c.fed_next)}</b> <b class="fed-left">${left}</b></dd></div>
    ${c.fed_after.length ? `<div><dt>${t("After that")}</dt><dd>${c.fed_after.map((ts) => `<span>${usDay(ts, {})}</span>`).join(" ")}</dd></div>` : ""}
    ${c.fed_last ? `<div><dt>${t("Last decision")}</dt><dd>${usDay(c.fed_last)}</dd></div>` : ""}</dl>
    ${c.fed_after.length < 3 ? `<p class="source-note old"><b>${t("The list ends on {day}.", { day: usDay(c.fed_end) })}</b> ${t("Later dates have not been added yet.")}</p>` : ""}`;
}
async function loadCalendar(version) {
  const c = await api("/api/events");
  if (version !== state.tabVersion) return;
  $("#market-fed").innerHTML = fedDays(c);
  drawSource("earnings", c.sources.earnings, c.earnings.length ? `<ul class="reports">${c.earnings.map((e) => `<li><b>${esc(e.symbol)}</b> <span class="muted">${usDay(e.ts, c.now - e.ts > 300 * 86400 ? undefined : {})}</span></li>`).join("")}</ul>` : "",
    t("No earnings reports stored yet"));
  // The feed is licensed: a viewer is told why it is missing, and whether it works.
  if (!isOperator()) drawSource("news", c.sources.news, stateBox("off", t("Only the operator can read the headlines"), t("Their license does not allow them on a public page.")));
}
function drawNews() {
  const { items, source } = answers.news;
  drawSource("news", source, items.length ? `<ul class="headlines">${items.slice(0, shown.news).map((n) => `<li>${/^https:\/\//.test(n.url || "") ? `<a href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">${esc(n.headline)}</a>` : esc(n.headline)}
    <span class="muted cell-sub">${names(n.symbols)}, ${ago(n.ts)}${n.source ? `, ${esc(n.source)}` : ""}</span></li>`).join("")}</ul>${moreButton("news", Math.min(shown.news, items.length), items.length, STEP.news)}` : "",
  t("No headlines about the desk's symbols in the last week"));
}
async function loadNews(version) {
  const news = await api("/api/news");
  if (version !== state.tabVersion) return;
  answers.news = news;
  drawNews();
}

/* ------------------------------------------------------------------ regimes */
const REGIME = { "rising, calm": t("rising, calm"), "rising, volatile": t("rising, volatile"), "falling, calm": t("falling, calm"), "falling, volatile": t("falling, volatile") };
const regime = (name) => REGIME[name] ?? esc(name);
function drawRegimes() {
  const r = answers.regimes;
  const cell = (x) => `<td class="r num">${x ? `<span class="${signCls(x.return)}">${pct(x.return)}</span> <small class="muted">${t("{n}d", { n: x.days })}</small>` : `<span class="muted">–</span>`}</td>`;
  const known = r.strategies.filter((s) => r.names.some((n) => s.live[n] || s.test[n])), without = r.strategies.filter((s) => !known.includes(s));
  const link = (s) => `<a href="#" data-strat="${s.id}">${esc(strategyName(s.name))}</a>`;
  $("#regimes-body").innerHTML = `<div class="regime-now">${r.markets.map((m) => `<p><b>${MARKET_NAME[m.venue]}: ${m.label ? regime(m.label) : t("not enough history yet")}</b>${m.label ? ` <span class="muted">${t("since {day}", { day: day(m.since) })}</span><br>
      <span class="secondary">${m.vs_average > 0 ? t("{symbol} is {gap} above its 50-day average.", { symbol: esc(m.symbol), gap: pct(Math.abs(m.vs_average), 1, false) })
        : t("{symbol} is {gap} below its 50-day average.", { symbol: esc(m.symbol), gap: pct(Math.abs(m.vs_average), 1, false) })}
      ${t("Recent swings: {swing} a year, usually {usual}.", { swing: pct(m.swing, 0, false), usual: pct(m.usual_swing, 0, false) })}</span>` : ""}</p>`).join("")}</div>
    ${known.length ? `<div class="tbl-scroll"><table class="tbl regime-tbl"><caption class="sr-only">${t("Strategy results by regime of their own market")}</caption><thead><tr><th scope="col">${t("Strategy")}</th>${r.names.map((n) => `<th scope="col" class="r">${cap(regime(n))}</th>`).join("")}</tr></thead>
      ${known.slice(0, shown.regimes).map((s) => `<tbody><tr><th scope="rowgroup" colspan="5">${link(s)} <span class="muted cell-sub">${s.probe ? t("Probe") : t("Strategy")}, ${venueName(s.venue)}${s.status === "retired" ? `, ${t("retired")}` : ""}</span></th></tr>
        <tr><th scope="row">${t("Live")}</th>${r.names.map((n) => cell(s.live[n])).join("")}</tr><tr><th scope="row">${t("Backtest")}</th>${r.names.map((n) => cell(s.test[n])).join("")}</tr></tbody>`).join("")}</table></div>
      ${moreButton("regimes", Math.min(shown.regimes, known.length), known.length, STEP.regimes)}
      <p class="muted cell-sub">${t("Backtest is the sealed test the strategy was picked on, so it looks better than live trading usually does.")}</p>` : ""}
    ${without.length ? `<p class="muted cell-sub">${t("No results by regime yet:")} ${without.map(link).join(", ")}</p>` : r.strategies.length ? "" : `<p class="muted cell-sub">${t("No strategy has traded yet, so there are no results to split.")}</p>`}
    <details class="gate-more"><summary>${t("How this is decided")}</summary><p class="secondary">${t("Rising means the last close is above its 50-day average. Volatile means the daily moves of the last 20 days are larger than the past year's median. A day is labelled only from days that had already ended. Labels are for reading: they change no trade, and the analyst does not see this table.")}
      ${t("A figure like 12d counts the days with a result.")}</p></details>`;
}
async function loadRegimes(version) {
  const r = await api("/api/regimes");
  if (version !== state.tabVersion) return;
  answers.regimes = r;
  drawRegimes();
}

/* ------------------------------------------------------------------ crash test */
const limitLabel = (k) => LIMIT_FIELDS.find((f) => f.k === k)?.label ?? k;
const CRASH_FIELDS = [["stocks", t("Stocks fall by")], ["crypto", t("Crypto falls by")], ["idle_share", limitLabel("idle_cash_qqq_pct")]];
const SCENARIO = { "Your numbers": t("Your numbers"), "Covid crash": t("Covid crash"), "2022 fall": t("2022 fall"),
  "Worst day for stocks": t("Worst day for stocks"), "Worst week for stocks": t("Worst week for stocks"), "Worst month for stocks": t("Worst month for stocks"),
  "Worst day for crypto": t("Worst day for crypto"), "Worst week for crypto": t("Worst week for crypto"), "Worst month for crypto": t("Worst month for crypto"),
  "Best day for stocks": t("Best day for stocks"), "Best week for stocks": t("Best week for stocks"), "Best month for stocks": t("Best month for stocks"),
  "Best day for crypto": t("Best day for crypto"), "Best week for crypto": t("Best week for crypto"), "Best month for crypto": t("Best month for crypto") };
function crashForm() {
  const v = state.crash || {}, share = state.s?.account.idle.share;
  return `<form id="crash-form" novalidate>${CRASH_FIELDS.map(([k, label]) => `<div class="field"><label for="crash-${k}">${esc(label)}</label>
      <div class="input-unit"><input id="crash-${k}" name="${k}" type="text" inputmode="decimal" autocomplete="off" value="${esc(v[k] ?? "")}" placeholder="${k === "idle_share" ? toDisplay(share, "pct") : t("e.g. 30")}" aria-describedby="crash-${k}-err"><span class="unit" aria-hidden="true">%</span></div>
      <div class="field-err" id="crash-${k}-err"></div></div>`).join("")}<button class="btn primary" type="submit">${t("Run")}</button></form>`;
}
// The form as a query, or nothing when a number cannot be used. The reason stands under its field.
function crashQuery() {
  const query = new URLSearchParams(), form = $("#crash-form");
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
  bad?.focus();
  return bad ? null : query;
}
async function loadCrash(version) {
  const r = await api(`/api/crash?${crashQuery()}`);
  if (version !== state.tabVersion) return;
  const invested = { invested: money(r.invested), equity: money(r.equity), idle: money(r.idle_value) };
  $("#crash-result").innerHTML = `<p class="secondary">${r.idle_value ? t("{invested} of {equity} is invested, {idle} of it idle cash in QQQ.", invested) : t("{invested} of {equity} is invested.", invested)}
      ${r.scenarios.some((s) => s.limits.length) ? "" : t("No risk limit would be reached.")}</p>
    <table class="tbl crash-tbl"><caption class="sr-only">${t("Estimated loss per scenario")}</caption><thead><tr><th scope="col">${t("Scenario")}</th><th scope="col" class="r">QQQ</th><th scope="col" class="r">BTC</th><th scope="col" class="r">${t("Loss")}</th></tr></thead>
    <tbody>${r.scenarios.map((s) => `<tr><th scope="row">${SCENARIO[s.name] ?? esc(s.name)}${s.start ? `<div class="muted cell-sub">${dateSpan(s.start, s.end)}</div>` : ""}
      ${s.limits.length ? `<div class="chips"><span class="cell-sub">${t("Reaches")}</span>${s.limits.map((k) => `<span class="gchip">${esc(limitLabel(k))}</span>`).join("")}</div>` : ""}</th>
      <td class="r num">${pct(s.stocks, 1)}</td><td class="r num">${pct(s.crypto, 1)}</td>
      <td class="r num"><span class="${s.loss > 0 ? "down" : ""}">${s.loss < 0 ? t("gain {money}", { money: money(-s.loss) }) : money(s.loss)}</span><div class="muted cell-sub">${pct(Math.abs(s.loss_pct), 1, false)}${s.idle_loss > 0 ? `, ${t("idle QQQ {money}", { money: money(s.idle_loss) })}` : ""}</div></td></tr>`).join("")}</tbody></table>
    ${r.unpriced.length ? `<p class="source-note old">${t("No price now, so left out: {symbols}.", { symbols: names(r.unpriced) })}</p>` : ""}
    <details class="gate-more"><summary>${t("How this is worked out")}</summary><p class="secondary">
      ${t("The loss is at the lowest point of each stretch, if nothing were sold on the way down.")}
      ${r.since ? t("Past crashes and the worst stretches replay daily prices since {day}, each holding with its own moves.", { day: day(r.since) }) : t("Past crashes and the worst stretches replay daily prices, each holding with its own moves.")}
      ${t("Your own numbers count as one sudden fall that hits every holding equally. This changes no setting.")}
      ${t("Reaching the daily loss limit stops new trades until the next day, and max drawdown stops them until you reset it. Neither closes anything.")}
      ${r.scenarios.some((s) => s.name.startsWith("Best")) ? t("The best stretches are here because shares sold short lose money when prices rise.") : ""}
      ${r.estimated.length ? t("Where these have no prices that far back, they move like QQQ or BTC: {symbols}.", { symbols: names(r.estimated) }) : ""}</p></details>`;
}

/* ------------------------------------------------------------------ the page */
// Every part waits, fails and is tried again by itself. Its error box carries the name of the part.
const PARTS = { calendar: [loadCalendar, ["market-fed", "market-earnings"]], news: [loadNews, ["market-news"]], regimes: [loadRegimes, ["regimes-body"]], crash: [loadCrash, ["crash-result"]] };
function load(name) {
  const [run, boxes] = PARTS[name], version = state.tabVersion;
  // Without the headlines, a viewer's news part comes with the calendar.
  const mine = name === "calendar" && !isOperator() ? [...boxes, "market-news"] : boxes;
  const say = (html) => mine.forEach((id) => { $(`#${id}`).innerHTML = html; });
  say(stateBox("loading", t("Loading…")));
  return run(version).catch((err) => { if (version === state.tabVersion) say(stateBox("error", t("This part could not be loaded"), err.message, name)); });
}
const RETRY = { chart: loadChart, earnings: () => load("calendar"), news: () => load(isOperator() ? "news" : "calendar") };
$("#tab-body").addEventListener("click", (e) => {
  if (state.tab !== "market") return;
  const retry = e.target.closest("[data-retry]")?.dataset.retry, more = e.target.closest("[data-more]")?.dataset.more;
  if (retry) (RETRY[retry] || (() => load(retry)))();
  if (!more) return;
  const first = shown[more];
  shown[more] += STEP[more];
  if (more === "news") drawNews(); else drawRegimes();
  $("#tab-body").querySelectorAll(more === "news" ? "#market-news li a" : "#regimes-body tbody a")[first]?.focus();
});

export async function renderMarket(body, version) {
  const u = await api("/api/universe");
  if (version !== state.tabVersion) return;
  state.symbol ||= u.NASDAQ[0] || u.CRYPTO[0];
  Object.assign(shown, STEP);
  const option = (s) => `<option ${s === state.symbol ? "selected" : ""}>${esc(s)}</option>`;
  const bars = () => state.s?.mode.market_data === "synthetic" ? t("Synthetic 15-minute bars for testing, not live market prices.")
    : state.symbol.includes("-") ? t("Coinbase 15-minute bars.") : t("15-minute bars of the regular session, adjusted for splits and dividends.");
  const about = () => `${bars()} ${t("Markers show this account's simulated fills. Times are in {zone}.", { zone: zone(Date.now() / 1000) })}`;
  const event = (id, title, when = "", about = "") => `<div><div class="event-h"><h3>${title}</h3><span class="muted cell-sub" id="market-${id}-when">${when}</span></div><div id="market-${id}"></div>${about && `<p class="muted cell-sub">${about}</p>`}</div>`;
  body.innerHTML = `<div class="section market-price"><div class="market-pick">
      <label class="sr-only" for="sym">${t("Symbol")}</label><select class="sel" id="sym">${[...u.NASDAQ, ...u.CRYPTO].includes(state.symbol) ? "" : option(state.symbol)}<optgroup label="${MARKET_NAME.NASDAQ}">${u.NASDAQ.map(option).join("")}</optgroup><optgroup label="${MARKET_NAME.CRYPTO}">${u.CRYPTO.map(option).join("")}</optgroup></select>
      <span id="quote" class="num secondary"></span></div>
      <div class="chart-tip" id="px-tip"></div><div class="chart-wrap" id="px-chart">${stateBox("loading", t("Loading…"))}</div>
      <p class="muted cell-sub" id="px-about">${about()}</p></div>
    <div class="section market-events">
      ${event("fed", t("Fed days"), t("New York dates"))}
      ${event("earnings", t("Latest earnings reports"), "", t("Past reports only, from SEC filings (form 8-K)."))}
      ${event("news", t("News"))}</div>
    <div class="section" id="regimes"><h3>${t("Market regime")}</h3><div id="regimes-body"></div></div>
    <div class="section" id="crash"><h3>${t("Crash test")}</h3>${crashForm()}<div id="crash-result"></div></div>`;
  $("#crash-form").addEventListener("submit", (e) => { e.preventDefault(); if (crashQuery()) load("crash"); });
  $("#sym").addEventListener("change", (e) => {
    state.symbol = e.target.value;
    $("#px-about").textContent = about();
    loadChart();
  });
  loadChart();
  for (const name of Object.keys(PARTS)) if (name !== "news" || isOperator()) load(name);
}
