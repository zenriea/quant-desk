// The equity chart and its comparison with benchmarks.
import { benchmarkRows, dateFormat, equityComparison, equityInRange, formatMoney as money, numberFormat } from "../ui-model.mjs";
import { $, state } from "../core/state.mjs";
import { cap, day, dt, esc, pct, zone } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { cssVar } from "../components/ui.mjs";
import { renderPipeline } from "./pipeline.mjs";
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
    $("#equity-tip").textContent = `${dt(p.time)}   Account ${g(c.acct)}   ${state.s?.account.benchmark_symbol || "QQQ"} ${g(c.bench)}   ${state.showBtc ? `BTC ${g(c.btc)}` : ""}${p.seriesData.get(c.own) ? `   Without idle QQQ ${g(c.own)}` : ""}`;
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
export function renderEquityComparison(rows) {
  if (!$("#equity-difference")) return;
  const compared = benchmarkRows(rows), comparison = equityComparison(compared, state.s?.last_fill_ts);
  const since = compared.length < rows.length ? `since ${dt(compared[0].ts)}` : "";
  $("#equity-difference").textContent = !comparison ? "–" : comparison.uninvested ? "Uninvested" : pct(comparison.difference).replace("%", " pp");
  $("#equity-comparison").textContent = !comparison ? "Needs two chart snapshots with benchmark values." : comparison.uninvested
    ? `Account held cash ${since || "all range"} (no positions, no fills); ${state.s?.account.benchmark_symbol || "QQQ"} ${pct(comparison.benchmark)}.`
    : `${cap(since) || "Chart range"}, Account ${pct(comparison.account)}, Benchmark ${pct(comparison.benchmark)}`;
  // How much of the gap is just sitting in cash: the benchmark scaled to the desk's own exposure.
  const bs = state.s?.account.benchmark_symbol || "QQQ";
  $("#equity-matched").textContent = !comparison || comparison.matchedDifference == null ? "–" : pct(comparison.matchedDifference).replace("%", " pp");
  const mix = comparison ? `Average exposure ${pct(comparison.avgExposure, 1, false)}${comparison.cryptoExposure > 0 ? ` (stocks ${pct(comparison.stockExposure, 1, false)}, crypto ${pct(comparison.cryptoExposure, 1, false)})` : ""}` : "";
  $("#equity-matched-note").textContent = !comparison ? "" : comparison.matched == null
    ? `${mix}, not shown: no ${comparison.matchedMissing.map((m) => m === "stock" ? bs : "BTC-USD").join(" or ")} price for part of the range while the account held that asset`
    : `${mix}, matched benchmark ${pct(comparison.matched)}`;
  $("#equity-matched-note").title = `Between chart snapshots, the account's stock share of equity is held in ${bs}, its crypto share in BTC-USD, and the rest in cash, using the earlier snapshot's exposure. Approximate: it uses the snapshots shown in the chart range.`;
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
  note.textContent = !state.equityRows.length ? "No equity snapshots yet. The worker records the account once per minute." :
    "No snapshots in this period. Choose All to see the recorded history.";
  fitChart(c.chart, $("#equity-chart"));
  const bs = state.s?.account.benchmark_symbol || "QQQ";
  const live = (state.s?.positions.length || 0) > 0;
  c.acct.applyOptions({ lineColor: cssVar(live ? "--live" : "--text-primary"), topColor: live ? cssVar("--live-soft") : "rgba(0,0,0,0)" });
  $("#equity-keys").innerHTML = [[live ? "--live" : "--text-primary", "Account (net of costs)", ""], ["--series-2", `${bs} buy & hold`, "dashed"], ...(state.showBtc ? [["--series-3", "BTC-USD buy & hold", "dotted"]] : []), ...(idle ? [["--series-1", "Account without idle cash in QQQ", ""]] : [])]
    .map(([v, l, k]) => `<span><span class="sw ${k}" style="--sw:var(${v})"></span>${esc(l)}</span>`).join("");
  $("#btc-toggle").textContent = `${state.showBtc ? "Hide" : "Show"} Bitcoin`;
  $("#equity-since").textContent = rows.length ? `${dateSpan(rows[0].ts, rows.at(-1).ts)}, times in ${zone(rows.at(-1).ts)}` : "No recorded marks in this period";
  $("#equity-chart").setAttribute("aria-label", `Account equity, ${bs}${state.showBtc ? " and BTC-USD benchmarks" : " benchmark"}, ${$("#equity-since").textContent}`);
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
