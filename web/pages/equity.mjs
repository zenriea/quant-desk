// The equity chart and its comparison with benchmarks.
import { benchmarkRows, dateFormat, equityComparison, equityInRange, formatMoney as money, numberFormat } from "../ui-model.mjs";
import { $, state } from "../core/state.mjs";
import { dt, esc, pct, pp, signCls, zone } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { t } from "../core/i18n.mjs";
import { cssVar } from "../components/ui.mjs";
import { renderPipeline, updatePipelineSection } from "./pipeline.mjs";
import { renderFloor } from "./floor.mjs";
import { renderHouse } from "./house.mjs";
import { renderTimeLine, timeView } from "./time.mjs";

export function themedChartOptions() {
  return {
    layout: { background: { type: "solid", color: cssVar("--surface-1") }, textColor: cssVar("--text-secondary"), fontFamily: cssVar("--mono") || "monospace", fontSize: 12, attributionLogo: false },
    grid: { vertLines: { visible: false }, horzLines: { color: cssVar("--border"), style: 2 } },
    rightPriceScale: { borderVisible: false },
    timeScale: { borderVisible: false, timeVisible: true,
      // 24-hour times; a day change reads "Nov 19", never a bare day number
      tickMarkFormatter: (ts, type) => dateFormat(type <= 1 ? { month: "short", year: "numeric" } : type === 2 ? { month: "short", day: "numeric" }
        : { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ts * 1000) },
    crosshair: { mode: 0 },
    // Enough decimals for the visible range: a flat $100,000 account must not show "$100,000" four times.
    localization: { timeFormatter: dt, priceFormatter: (v) => {
      const size = Math.abs(v), digits = size < 10 ? 3 : 2;
      return size >= 1000 ? money(v, state.equityDecimals)
        : numberFormat(size < 1 ? { maximumSignificantDigits: 4 } : { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);
    } },
  };
}
function ensureEquityChart() {
  if (state.charts.equity) return state.charts.equity;
  const el = $("#equity-chart");
  const chart = LightweightCharts.createChart(el, { ...themedChartOptions(), autoSize: true });
  // Benchmarks are muted dashed context; only the account carries a last-value label (no label collisions).
  const mk = (v, style) => chart.addSeries(LightweightCharts.LineSeries, { color: cssVar(v), lineWidth: 1.5, lineStyle: style, priceLineVisible: false, lastValueVisible: false });
  // The account line is ink; it takes the reserved live cyan only while capital is actually deployed.
  const area = () => { const live = (state.s?.positions.length || 0) > 0;
    return { lineColor: cssVar(live ? "--live" : "--text-primary"), topColor: live ? cssVar("--live-soft") : "rgba(0,0,0,0)", bottomColor: "rgba(0,0,0,0)" }; };
  const bench = mk("--series-2", 2), btc = mk("--series-3", 1);  // dashed QQQ, dotted BTC  // added first so the account line draws on top
  const own = mk("--series-1", 0);  // the account without idle cash in QQQ; empty until some was held
  const acct = chart.addSeries(LightweightCharts.AreaSeries, { ...area(), lineWidth: 2.5, priceLineVisible: false, lastValueVisible: true });
  const c = { chart, acct, bench, btc, own };
  c.theme = () => { chart.applyOptions(themedChartOptions()); c.acct.applyOptions(area()); c.bench.applyOptions({ color: cssVar("--series-2") }); c.btc.applyOptions({ color: cssVar("--series-3") }); c.own.applyOptions({ color: cssVar("--series-1") }); };
  chart.subscribeCrosshairMove((p) => {
    if (!p || !p.time) { $("#equity-tip").textContent = ""; return; }
    const g = (ser) => { const d = p.seriesData.get(ser); return d ? money(d.value) : "–"; };
    $("#equity-tip").textContent = [dt(p.time), `${t("Account")} ${g(c.acct)}`, `${state.s?.account.benchmark_symbol || "QQQ"} ${g(c.bench)}`,
      state.showBtc && `BTC ${g(c.btc)}`, p.seriesData.get(c.own) && `${t("Without idle QQQ")} ${g(c.own)}`].filter(Boolean).join("   ");
  });
  state.charts.equity = c;
  return c;
}
export async function loadEquity() {
  state.equityRows = await api("/api/equity");
  // A hidden chart is 0 px wide, which breaks its time range. goTo draws it when its page opens.
  if (["overview", "performance"].includes($("#dashboard").dataset.view)) renderEquity();
  if (state.s) renderPipeline(state.s);  // the benchmark comparisons show the desk's own line
  renderFloor(); renderHouse();
  if (timeView) renderTimeLine(timeView);
}
// The figures under the chart on the Scoreboard. The two comparisons follow the dates of the chart.
export function renderEquityComparison(rows) {
  if (!state.s) return;
  const { account: a, counts } = state.s, symbol = esc(a.benchmark_symbol || "QQQ"), compared = benchmarkRows(rows), c = equityComparison(compared, state.s.last_fill_ts);
  const missing = t("Needs two chart snapshots with benchmark values."), signed = (v) => `<span class="${signCls(v)}">${pp(v)}</span>`;
  const matched = !c ? ["–", missing] : c.matched == null
    ? ["–", t("No {symbol} price for part of the period.", { symbol: c.matchedMissing.map((m) => m === "stock" ? symbol : "BTC-USD").join(", ") })]
    : [signed(c.matchedDifference), t("Account {account}, matched market {market}", { account: pct(c.account), market: pct(c.matched) })];
  const full = !c ? ["–", missing] : c.uninvested ? [t("Not invested"), t("The account held only cash. {symbol} {change}", { symbol, change: pct(c.benchmark) })]
    : [signed(c.difference), t("Account {account}, {symbol} {market}", { account: pct(c.account), symbol, market: pct(c.benchmark) })];
  const own = a.pnl - a.idle.pnl;
  const figures = [
    [t("Vs. market, same exposure"), ...matched],
    [t("Vs. {symbol} fully invested", { symbol }), ...full],
    [t("Fees paid"), money(a.fees_paid, 2), t("{fills} fills, {orders} orders", { fills: counts.fills, orders: counts.orders })],
    a.drawdown != null && [t("Highest account value"), money(a.peak), t("Now {gap} below it", { gap: pct(Math.abs(a.drawdown), 2, false) })],
    a.gross != null && [t("Invested in crypto"), money(a.crypto_gross), t("Of {amount} invested", { amount: money(a.gross) })],
    a.pnl != null && (a.idle.value || a.idle.pnl) && [t("Strategies' own profit or loss"), `<span class="${signCls(own)}">${money(own, 2)}</span>`,
      t("Without {amount} from idle cash in {symbol}", { amount: money(a.idle.pnl, 2), symbol: esc(a.idle.symbol) })],
  ].filter(Boolean);
  const mix = c && { all: pct(c.avgExposure, 1, false), stocks: pct(c.stockExposure, 1, false), crypto: pct(c.cryptoExposure, 1, false) };
  updatePipelineSection("#performance-stats", `<dl class="figure-strip">${figures.map(([label, value, note]) => `<div><dt>${label}</dt><dd class="value">${value}</dd><dd class="muted">${note}</dd></div>`).join("")}</dl>
    <details class="record-details" id="figures-how"><summary id="figures-how-toggle">${t("How the comparisons are worked out")}</summary>
      ${c ? `<p>${t("Both cover {from} to {to}, the dates in the chart that have benchmark values. On average {all} of the account was invested: {stocks} in stocks and {crypto} in crypto.", { from: dt(compared[0].ts), to: dt(compared.at(-1).ts), ...mix })}</p>` : ""}
      <p>${t("At the same exposure: between two chart snapshots, the account's stock share is held in {symbol}, its crypto share in BTC-USD and the rest in cash. It is approximate, because only the snapshots in the chart count.", { symbol })}</p></details>`);
}
// "Dec 11 – 14, 2026": what both dates share is said once.
export const dateSpan = (start, end) => start && end ? dateFormat({ year: "numeric", month: "short", day: "numeric" }).formatRange(start * 1000, end * 1000) : "–";
// The whole line, with room for the first and last date under it: in pixels, so narrow phones keep them whole too.
export function fitChart(chart, el) {
  chart.timeScale().fitContent();
  requestAnimationFrame(() => {
    if (!Object.values(state.charts).some((c) => c?.chart === chart)) return;  // another one took its place
    const ts = chart.timeScale(), range = ts.getVisibleLogicalRange(), perPx = (range?.to - range?.from) / Math.max(1, el.clientWidth - 70);
    if (range) ts.setVisibleLogicalRange({ from: range.from - Math.max(1, perPx * 30), to: range.to + Math.max(1, perPx * 18) });
  });
}
export function renderEquity() {
  const rows = equityInRange(state.equityRows, state.equityRange, Date.now() / 1000);
  const idle = rows.some((r) => r.idle_pnl);
  if (idle) for (const r of rows) r.own = r.equity - (r.idle_pnl || 0);
  const values = rows.flatMap((r) => [r.equity, r.benchmark_equity, state.showBtc ? r.crypto_benchmark_equity : null]).filter((v) => v != null);
  const spread = values.length ? Math.max(...values) - Math.min(...values) : 0;
  const decimals = spread < 20 ? 2 : spread < 200 ? 1 : 0;
  if (decimals !== state.equityDecimals) { state.equityDecimals = decimals; state.charts.equity?.chart.applyOptions(themedChartOptions()); }
  const c = ensureEquityChart();
  const ser = (f) => {
    const out = [];
    for (const r of rows) {
      if (r[f] == null) continue;
      const time = Math.floor(r.ts);
      if (out.length && out.at(-1).time === time) out.at(-1).value = r[f];
      else out.push({ time, value: r[f] });
    }
    return out;
  };
  c.acct.setData(ser("equity")); c.bench.setData(ser("benchmark_equity")); c.btc.setData(state.showBtc ? ser("crypto_benchmark_equity") : []); c.own.setData(idle ? ser("own") : []);
  $("#equity-tip").textContent = "";
  const note = $("#equity-range-note");
  note.classList.toggle("hidden", rows.length > 0);
  $("#equity-chart").classList.toggle("collapsed", rows.length === 0);
  note.textContent = !state.equityRows.length ? t("No equity snapshots yet. The worker records the account once per minute.") :
    t("No snapshots in this period. Choose All to see the recorded history.");
  fitChart(c.chart, $("#equity-chart"));
  const bs = state.s?.account.benchmark_symbol || "QQQ";
  const live = (state.s?.positions.length || 0) > 0;
  c.acct.applyOptions({ lineColor: cssVar(live ? "--live" : "--text-primary"), topColor: live ? cssVar("--live-soft") : "rgba(0,0,0,0)" });
  const hold = (symbol) => t("{symbol} buy & hold", { symbol });
  $("#equity-keys").innerHTML = [[live ? "--live" : "--text-primary", t("Account (net of costs)"), ""], ["--series-2", hold(bs), "dashed"], ...(state.showBtc ? [["--series-3", hold("BTC-USD"), "dotted"]] : []), ...(idle ? [["--series-1", t("Account without idle cash in QQQ"), ""]] : [])]
    .map(([v, l, k]) => `<span><span class="sw ${k}" style="--sw:var(${v})"></span>${esc(l)}</span>`).join("");
  $("#btc-toggle").textContent = state.showBtc ? t("Hide Bitcoin") : t("Show Bitcoin");
  const since = rows.length ? t("{dates}, times in {zone}", { dates: dateSpan(rows[0].ts, rows.at(-1).ts), zone: zone(rows.at(-1).ts) }) : t("No recorded values in this period");
  $("#equity-since").textContent = since;
  $("#equity-chart").setAttribute("aria-label", state.showBtc ? t("Account value, {symbol} and BTC-USD. {dates}", { symbol: bs, dates: since }) : t("Account value and {symbol}. {dates}", { symbol: bs, dates: since }));
  renderEquityComparison(rows);
}
$("#equity-ranges").addEventListener("click", (event) => {
  const button = event.target.closest("[data-range]");
  if (!button) return;
  state.equityRange = button.dataset.range;
  $("#equity-ranges").querySelectorAll("button").forEach((item) => {
    item.classList.toggle("active", item === button); item.setAttribute("aria-pressed", String(item === button));
  });
  renderEquity();
});
// Bitcoin moves so much more than the account that it flattens every other line, so it is off until asked for.
$("#btc-toggle").addEventListener("click", () => {
  state.showBtc = !state.showBtc;
  try { localStorage.setItem("qd-show-btc", state.showBtc ? "1" : "0"); } catch {}
  renderEquity();
});
