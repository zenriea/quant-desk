// What the drawer shows for each kind of record.
import { behaviorRows, compareExperiments, directionText, formatMoney as money, formatQty as qty, gateCount, gateLabel, holdoutLabel, holdText,
  readable, showAnnualizedReturn, sizingText, strategyName } from "../ui-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { authorLabel, cap, clock24, day, dt, esc, exactQty, kv, LOCALE, num, pct, px, rich, signCls, technical, zone, venueName } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { refresh } from "../core/boot.mjs";
import { confirmDialog, cssVar, expStatus, fail, icon, MARK, metricsTable, toast } from "../components/ui.mjs";
import { closeDrawer, drawer, drawerRecord } from "../components/drawer.mjs";
import { dateSpan, themedChartOptions } from "./equity.mjs";
import { renderTab } from "./records.mjs";
import { strategyStatus } from "./strategies.mjs";
import { tradeStories } from "./orders.mjs";

const compareCell = (v) => v == null ? '<span class="muted">–</span>' : typeof v === "object"
  ? `<code>${esc(Array.isArray(v) ? v.join(", ") : Object.entries(v).map(([k, x]) => `${k}=${Array.isArray(x) ? x.join("/") : x}`).join("; "))}</code>`
  : `<code>${esc(v)}</code>`;
const METRIC_FMT = { total_return: pct, max_drawdown: pct, cost_drag: (x) => pct(x, 2, false), exposure: (x) => pct(x, 0, false),
  fees_paid: (x) => money(x), slippage_paid: (x) => money(x), sharpe: (x) => num(x), deflated_psr: (x) => num(x, 3), n_trades: (x) => x ?? "–" };
export async function openCompare(id) {
  const child = await drawerRecord(`/api/experiments/${encodeURIComponent(id)}`);
  if (!child) return;
  if (!child.parent_id) { toast(`Experiment #${child.id} is not recorded as a revision`, { tone: "warn" }); return openExperiment(id); }
  const parent = await api(`/api/experiments/${encodeURIComponent(child.parent_id)}`);
  const c = compareExperiments(child, parent);
  const span = (w) => w ? `${dateSpan(w.start, w.end)}, ${Number(w.bars || 0).toLocaleString(LOCALE)} bars` : "–";
  const gateMark = (pass) => pass == null ? '<span class="muted">–</span>' : pass ? `<span class="gate-pass">${MARK.pass} met</span>` : `<span class="gate-fail">${MARK.fail} missed</span>`;
  const changedRules = c.rules.filter((r) => r.changed);
  drawer(`Experiment #${child.id} vs. #${parent.id}`, `
    <div class="section"><p class="secondary">#${child.id} <b>${esc(child.hypothesis?.title || "")}</b> revises #${parent.id} <b>${esc(parent.hypothesis?.title || "")}</b>.
      ${changedRules.length ? `${changedRules.length} rule ${changedRules.length === 1 ? "field" : "fields"} changed` : "No rule fields changed"};
      ${c.gates.filter((g) => g.flipped).length} ${c.gates.filter((g) => g.flipped).length === 1 ? "gate" : "gates"} flipped.</p>
      <p><a href="#" data-exp="${child.id}">Open #${child.id}</a>, <a href="#" data-exp="${parent.id}">Open #${parent.id}</a></p></div>
    <div class="section"><h3>Rules</h3><div class="tbl-scroll"><table class="tbl compare-tbl"><thead><tr><th scope="col">Field</th><th scope="col">#${parent.id}</th><th scope="col">#${child.id}</th></tr></thead><tbody>
      ${c.rules.map((r) => `<tr class="${r.changed ? "changed" : ""}"><th scope="row">${esc(r.label)}${r.changed ? ' <span class="chip-changed">changed</span>' : ""}</th>
        <td>${r.key === "universe" && r.changed ? `${compareCell(r.parent)}${c.universe.removed.length ? `<div class="muted cell-sub">removed ${esc(c.universe.removed.join(", "))}</div>` : ""}` : compareCell(r.parent)}</td>
        <td>${r.key === "universe" && r.changed ? `${compareCell(r.child)}${c.universe.added.length ? `<div class="muted cell-sub">added ${esc(c.universe.added.join(", "))}</div>` : ""}` : compareCell(r.child)}</td></tr>`).join("")}</tbody></table></div></div>
    <div class="section"><h3>Sealed test dates</h3><dl class="spec"><dt>#${parent.id}</dt><dd>${span(c.dates.parent)}</dd><dt>#${child.id}</dt><dd>${span(c.dates.child)}</dd></dl>
      <p class="muted cell-sub">${c.dates.overlap == null ? "Test windows not recorded." : `${pct(c.dates.overlap, 0, false)} of #${child.id}'s test dates were already in #${parent.id}'s test, ${child.spec?.evolved_from ? "but the variant was picked without looking at that result" : "and the revision was written after seeing that result"}.`}
      #${child.id}'s test window: ${esc(holdoutLabel(child.leakage?.holdout_reuse_count, child.leakage?.deflation_window_days, child.holdout_reuse_lifetime))}.</p></div>
    <div class="section"><h3>Results and costs (sealed test, net)</h3><div class="tbl-scroll"><table class="tbl compare-tbl"><thead><tr><th scope="col">Metric</th><th scope="col" class="r">#${parent.id}</th><th scope="col" class="r">#${child.id}</th></tr></thead><tbody>
      ${c.metrics.map((m) => `<tr><th scope="row">${esc(m.label)}</th><td class="r num">${(METRIC_FMT[m.key] || num)(m.parent)}</td><td class="r num">${(METRIC_FMT[m.key] || num)(m.child)}</td></tr>`).join("")}</tbody></table></div></div>
    <div class="section"><h3>Gates</h3><div class="tbl-scroll"><table class="tbl compare-tbl"><thead><tr><th scope="col">Gate</th><th scope="col">#${parent.id}</th><th scope="col">#${child.id}</th></tr></thead><tbody>
      ${c.gates.map((g) => `<tr class="${g.flipped ? "changed" : ""}"><th scope="row">${esc(gateLabel(g.name))}${g.flipped ? ' <span class="chip-changed">flipped</span>' : ""}</th>
        <td>${gateMark(g.parent)} <span class="muted num">${g.parentValue == null ? "" : num(g.parentValue, 3)}</span></td>
        <td>${gateMark(g.child)} <span class="muted num">${g.childValue == null ? "" : num(g.childValue, 3)}</span></td></tr>`).join("")}</tbody></table></div></div>`, `#compare-${child.id}`);
}
const debateHTML = (d) => !d ? "" : `<div class="section"><h4>For and against (written before it started)</h4>
  <dl class="story"><dt>For</dt><dd>${rich(d.for)}</dd><dt>Against</dt><dd>${rich(d.against)}</dd></dl>${technical([d.for, d.against])}
  <p class="muted cell-sub">Two separate AI calls. The gates and limits decide, not this debate.</p></div>`;
export async function openExperiment(id) {
  const e = await drawerRecord(`/api/experiments/${encodeURIComponent(id)}`);
  if (!e) return;
  const h = e.hypothesis || {};
  const w = e.windows;
  const parts = ["train", "validation", "test"].filter((k) => w?.[k]);
  const tl = parts.length ? `<div class="timeline" aria-hidden="true">${parts.map((k) => `<div class="${k}" style="flex:${Number(w[k].bars) || 0}"></div>`).join("")}</div>
    <ul class="timeline-legend">${parts.map((k) => `<li class="${k}"><span class="sw"></span><b>${cap(k)}${k === "test" ? " (sealed)" : ""}</b>
      <span class="muted">${dateSpan(w[k].start, w[k].end)}, ${w[k].bars.toLocaleString(LOCALE)} bars</span></li>`).join("")}</ul>` : "";
  const ch = e.challenge || {};
  const t = e.test || {};
  const g = e.gates;
  const decisions = (e.decisions || []).filter((d) => d.kind !== "debate"), debate = e.decisions?.findLast((d) => d.kind === "debate");
  const promotion = decisions.findLast((d) => ["reject", "revise", "allocate"].includes(d.kind));
  const probeDecision = decisions.findLast((d) => d.kind === "probe");
  const dec = promotion || probeDecision || decisions.at(-1);
  const spec = e.spec || {};
  const checks = g?.checks || [], missed = checks.filter((c) => !c.pass), passed = checks.filter((c) => c.pass);
  const decision = ({ reject: "Not promoted", revise: "Revise the idea", allocate: "Paper allocation approved", probe: "Probe approved" })[dec?.kind] || dec?.kind;
  const gateReading = (c, v) => c.name === "test_trades" ? Math.round(v) : num(v, 3);
  const gateOp = (op) => ({ "<=": "≤", ">=": "≥" })[op] || op;
  // A missing measurement is not a measurement of zero. Keep the threshold visible,
  // but say the gate was not evaluated and stays unmet.
  const gateMeasure = (c) => c.value == null
    ? `<span>not evaluated</span> <span class="muted">threshold <span class="num">${esc(gateOp(c.op))} ${gateReading(c, c.threshold)}</span>, gate remains unmet</span>`
    : `<span class="num">${gateReading(c, c.value)} ${esc(gateOp(c.op))} ${gateReading(c, c.threshold)}</span>`;
  const gateRows = (rows) => rows.map((c) => `<div class="gate ${c.pass ? "pass" : "fail"}"><span class="mark">${c.pass ? MARK.pass : MARK.fail}</span>
    <div><b>${esc(gateLabel(c.name))}</b> ${gateMeasure(c)}<div class="muted cell-sub">${rich(c.why)}</div></div></div>`).join("");
  drawer(`Experiment #${e.id}: ${h.title || ""}`, `
    <div class="section">${expStatus(e.status)} <span class="muted">${venueName(e.venue)}, created ${dt(e.created_at)}, frozen ${dt(e.frozen_at)}, by ${authorLabel(h.author)}</span>
      ${e.strategy ? `, <a href="#" data-strat="${e.strategy.id}">${e.strategy.probe ? "probe" : "strategy"} ${esc(strategyName(e.strategy.name))} v${e.strategy.version} (${esc(e.strategy.probe && e.strategy.status === "active" ? "forward test" : e.strategy.status)})</a>` : ""}
      ${e.parent_id ? `<div class="revision-of">${e.spec?.evolved_from ? "Rule-made variant" : "Revision"} of <a href="#" data-exp="${e.parent_id}">experiment #${e.parent_id}</a> <a class="btn small" href="#compare-${e.id}">Compare with #${e.parent_id}</a></div>` : ""}</div>
    ${dec ? `<div class="section"><h3>Decision: ${esc(decision)}</h3>
      ${dec.kind === "reject" && e.strategy?.probe ? '<p class="cell-sub secondary">Not promoted to a regular allocation. The probe is a separate forward paper test.</p>' : ""}
      <details class="record-details"><summary>Decision rationale and lessons</summary>
        <p class="muted cell-sub">By ${authorLabel(dec.author)}${dec.llm_call_id && isOperator() ? `, <a href="#" data-llm="${dec.llm_call_id}">Model inputs</a>` : ""}</p>
        <div class="pre">${rich(dec.rationale)}</div>
        ${(dec.details?.lessons || []).length ? `<h4>Recorded lessons</h4><ul class="notes">${dec.details.lessons.map((l) => `<li>${rich(l)}</li>`).join("")}</ul>` : ""}
        ${e.analysis?.details?.revision_idea ? `<h4>Original revision suggestion, ${e.revisions_left} revisions left</h4>
          <div class="pre">${rich(e.analysis.details.revision_idea)}</div>` : ""}
        ${probeDecision && probeDecision !== dec ? `<h4>Separate probe decision</h4><div class="pre">${rich(probeDecision.rationale)}</div>` : ""}${technical([dec.rationale, ...(dec.details?.lessons || []), e.analysis?.details?.revision_idea, probeDecision?.rationale])}</details></div>` : ""}
    ${debateHTML(debate?.details)}
    ${e.error ? `<div class="alert critical section"><span class="icon">${icon.alert}</span><div>${esc(e.error)}</div></div>` : ""}
    ${e.test ? `<div class="section"><h3>Historical screen, net of costs</h3>
      <p class="muted cell-sub">The rules were frozen before this experiment's test. The same dates may have informed earlier experiments, so this is not forward paper evidence.</p><dl class="test-headline">
      <div><dt>Net return</dt><dd>${pct(t.total_return)}</dd></div><div><dt>Max drawdown</dt><dd>${pct(t.max_drawdown)}</dd></div>
      <div><dt>Historical test window</dt><dd>${holdoutLabel(e.leakage?.holdout_reuse_count, e.leakage?.deflation_window_days, e.holdout_reuse_lifetime)}</dd></div>
      <div><dt>Trades</dt><dd>${t.n_trades ?? "–"}</dd></div></dl>${w?.test ? `<p class="muted cell-sub">${dateSpan(w.test.start, w.test.end)}</p>` : ""}</div>` : ""}
    <div class="section"><h3>Acceptance gates: ${checks.length ? gateCount(checks.length, missed.length) : "not evaluated"}</h3>
      ${g?.first_judged ? `<p class="muted cell-sub">Re-judged. When it first ran: ${gateCount(g.first_judged.checks?.length || 0, g.first_judged.failed?.length || 0)}${g.first_judged.failed?.length ? ` (missed ${esc(g.first_judged.failed.join(", "))})` : ""}.</p>` : ""}
      ${missed.length ? '<p class="muted cell-sub">Missed checks</p>' + gateRows(missed) : ""}
      ${passed.length ? `<details class="record-details"><summary>${passed.length} passed ${passed.length === 1 ? "check" : "checks"}</summary>${gateRows(passed)}</details>` : ""}</div>
    ${e.test && e.status !== "running" && isOperator() && (!e.strategy || e.strategy.probe) ? `<div class="rejudge-box"><div><b>Re-judge under current gates</b>
      <p>Re-checks the stored results against today's thresholds. No new backtest and no new look at the sealed test window. Refused if any threshold is looser than when this experiment first ran, because that would pick the bar after seeing the score. If every gate passes, the analyst makes a fresh decision.</p></div>
      <button class="btn" data-rejudge="${e.id}">Re-judge #${e.id}</button></div>` : ""}
    ${e.test && e.status !== "running" && isOperator() && (e.operator_probe_blocker === undefined ? (!e.strategy || !["active", "incubating"].includes(e.strategy.status)) : !e.operator_probe_blocker) ? `<div class="rejudge-box probe-box"><div><b>Paper-trade it as a manual probe</b>
      <p>Starts a small, clearly-labelled forward test with ${pct(state.s?.pipeline?.probe.allocation_pct ?? 0.03, 0, false)} of equity for ${state.s?.pipeline?.probe.lifetime_days ?? 14} days.
      Uses the frozen rules and the normal risk checks. ${(e.test.total_return ?? 0) > 0 ? "It made money on its sealed test." : "<b>It lost money on its sealed test</b>, so expect the same unless conditions changed."}</p></div>
      <button class="btn ${(e.test.total_return ?? 0) > 0 ? "primary" : ""}" data-probe="${e.id}" data-lost="${(e.test.total_return ?? 0) > 0 ? 0 : 1}">Start manual probe…</button></div>` : ""}
    <details class="record-details section"><summary>Hypothesis, rules and test dates</summary>
    <div class="section"><h3>Hypothesis (recorded before testing)</h3><div class="pre">${rich(h.rationale)}</div>
      <p><b>Prediction:</b> ${rich(h.prediction)}<br><b>Would drop it if:</b> ${rich(h.falsification)}</p>${technical([h.rationale, h.prediction, h.falsification])}</div>
    <div class="section"><h3>Rules</h3><dl class="spec">
      ${directionText(spec) ? `<dt>Direction</dt><dd>${esc(directionText(spec))}</dd>` : ""}
      <dt>Entry</dt><dd><code>${esc(spec.entry || "custom code")}</code></dd><dt>Exit</dt><dd><code>${esc(spec.exit || "custom code")}</code></dd>
      ${spec.rank_by ? `<dt>Rank by</dt><dd><code>${esc(spec.rank_by)}</code>, top ${esc(spec.top_k)}</dd>` : ""}
      <dt>Universe</dt><dd>${esc((spec.universe || []).join(", ")) || "–"}</dd>
      <dt>Parameter grid</dt><dd>${kv(spec.params)}</dd><dt>Chosen on train</dt><dd><b>${kv(e.chosen_params)}</b></dd>
      <dt>Sizing</dt><dd>${kv(spec.sizing)}${spec.stop_loss_pct ? `, stop ${pct(spec.stop_loss_pct, 0, false)}` : ""}${spec.max_hold_bars ? `, max hold ${spec.max_hold_bars} bars` : ""}</dd></dl>
      ${spec.kind === "code" ? `<pre class="pre"><code>${esc(spec.code)}</code></pre>` : ""}</div>
    ${tl ? `<div class="section"><h3>Chronological split (test window sealed until the rules were frozen)</h3>${tl}</div>` : ""}</details>
    ${e.test ? `<p class="muted cell-sub section">Fill timing: ${e.leakage?.execution_timing?.version >= 3
      ? "v3, first reachable open after publication. The opening price estimates the first eligible quote after the session buffer and latency."
      : e.leakage?.execution_timing?.version >= 2
      ? `first bar open at or after the signal bar's close${e.leakage.execution_timing.usable_after_close_seconds ? ` + ${Math.round(e.leakage.execution_timing.usable_after_close_seconds / 60)} min data delay` : ""}.`
      : `${e.venue === "NASDAQ" ? "open two bars after the signal bar (earlier rule, up to a minute before the bar was published)" : "next bar's open (earlier rule)"}. Stored results are kept as they ran.`}</p>
    <details class="record-details section" id="test-details"><summary>Detailed results, benchmarks and stress tests</summary>
    <div class="section"><h3>Results (net of fees, spread, impact)</h3>${metricsTable([["Train", e.train, w?.train], ["Validation", e.validation, w?.validation], ["Test", t, w?.test],
      ["Test ×2 costs", ch.test_cost_x2, w?.test], ["Test +1 bar delay", ch.test_delay_1bar, w?.test], [`${t.benchmark_symbol} buy & hold`, t.benchmark_venue, w?.test], ["Universe buy & hold", t.benchmark_universe, w?.test]], { cagr: showAnnualizedReturn(w?.test) })}
      <div class="muted cell-sub" style="margin-top:6px">Probabilistic Sharpe (PSR): ${num(t.psr)}, Deflated PSR: ${num(t.deflated_psr)}. The deflated estimate accounts for trying ${e.leakage?.n_trials_for_deflation ?? "an unknown number of"} ideas (expected best annualised Sharpe from luck: ${num(t.sr_star_annualised)}).</div>
      ${(e.leakage?.n_trials_for_deflation ?? 0) <= 1 ? `<p class="caveat">Deflation counted only ${e.leakage?.n_trials_for_deflation ?? 0} trial, so it barely discounts luck here. Treat deflated PSR as an upper bound.</p>` : ""}
      ${!showAnnualizedReturn(w?.test) ? `<p class="muted cell-sub">Annualised growth (CAGR) is only shown for sealed tests of at least 90 days.</p>` : ""}</div>
    ${e.equity_curve?.test?.ts?.length ? `<div class="section"><h3>Test window: strategy vs. benchmark (growth of $1)</h3><div class="chart-tip" id="exp-tip" style="padding-left:0"></div><div class="chart-wrap" id="exp-chart" role="img" aria-label="Growth of one dollar on the sealed test: strategy versus benchmark" style="height:220px"></div>
      <div class="chart-legend" style="padding:0"><span><span class="sw" style="--sw:var(--text-primary)"></span>Strategy (net)</span><span><span class="sw dashed" style="--sw:var(--series-2)"></span>${esc(t.benchmark_symbol)} buy & hold</span></div></div>` : ""}
    <div class="section"><h3>Stress checks</h3><div class="secondary" style="font-size:14px">Similar settings with positive returns: ${pct(ch.neighbor_positive_frac, 0, false)} (median Sharpe ${num(ch.neighbor_median_sharpe)}),
      pre-test sub-periods positive: ${pct(ch.subperiod_positive_frac, 0, false)}, top-5 trades share of pre-test profit: ${ch.top5_concentration_pre_test == null ? "n/a (no profit)" : pct(ch.top5_concentration_pre_test, 0, false)}</div>
      <div class="tbl-scroll" style="margin-top:6px"><table class="tbl"><thead><tr><th>Sub-period</th><th class="r">Return</th><th class="r">Sharpe</th><th class="r">Trades</th></tr></thead><tbody>
      ${(ch.subperiods || []).map((s) => `<tr><td>${dateSpan(s.start, s.end)}</td><td class="r num ${signCls(s.total_return)}">${pct(s.total_return)}</td><td class="r num">${num(s.sharpe)}</td><td class="r num">${s.n_trades}</td></tr>`).join("")}</tbody></table></div></div>
    <div class="section"><h3>Data limitations & possible leakage</h3><ul class="notes secondary">${(e.leakage?.notes || []).map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div></details>` : ""}`, `#experiment-${e.id}`);
  const details = $("#test-details"), el = $("#exp-chart");
  if (el) details.addEventListener("toggle", () => {
    if (!details.open || !el.isConnected || state.charts.exp) return;
    const chart = LightweightCharts.createChart(el, { ...themedChartOptions(), autoSize: true });
    const b = chart.addSeries(LightweightCharts.LineSeries, { color: cssVar("--series-2"), lineWidth: 1.5, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });
    const a = chart.addSeries(LightweightCharts.LineSeries, { color: cssVar("--text-primary"), lineWidth: 2, priceLineVisible: false });
    const toS = (c) => (c?.ts || []).map((tt, i) => ({ time: tt, value: c.v[i] })).filter((p, i, arr) => i === 0 || p.time > arr[i - 1].time);
    a.setData(toS(e.equity_curve.test)); b.setData(toS(e.equity_curve.test_benchmark)); chart.timeScale().fitContent();
    chart.subscribeCrosshairMove((p) => { const x = p?.time ? p.seriesData.get(a) : null, y = p?.time ? p.seriesData.get(b) : null;
      $("#exp-tip").textContent = x ? `${day(p.time)}  strategy ${num(x.value, 3)}  benchmark ${y ? num(y.value, 3) : "–"}` : ""; });
    state.charts.exp = { chart, theme: () => chart.applyOptions(themedChartOptions()) };
  });
}
export async function openStrategy(id) {
  const both = await drawerRecord(`/api/strategies/${encodeURIComponent(id)}`, `/api/trades?strategy_id=${encodeURIComponent(id)}`);
  if (!both) return;
  const [s, trades] = both;
  const sp = s.spec || {};
  const beside = holdText(s.live.return, s.hold_return, s.probe);
  drawer(`Strategy ${strategyName(s.name)} v${s.version}`, `
    <div class="section drawer-lead"><div>${strategyStatus(s)}${s.probe ? ' <span class="probe-chip">probe</span>' : ""} <span class="muted">${venueName(s.venue)}, approved ${dt(s.created_at)}, from <a href="#" data-exp="${s.experiment_id}">experiment #${s.experiment_id}</a></span></div>
      ${s.status === "retired" || !isOperator() ? "" : `<button type="button" class="btn small danger" data-retire="${s.id}">Retire…</button>`}</div>
    <div class="section"><h4>What it trades (${s.symbols.length} symbol${s.symbols.length === 1 ? "" : "s"})</h4>
      <div class="sym-grid">${s.symbols.map((x) => `<div class="sym ${x.qty ? "held" : ""}"><b>${esc(x.symbol)}</b>
        <span>${x.qty ? `${qty(x.qty)} @ ${px(x.avg_cost)}, ${money(x.value)} <span class="${signCls(x.unrealized)}">${money(x.unrealized, 2)}</span>` : "not held"}</span>
        ${x.pending ? `<span class="sym-pend">${esc(x.pending)} order pending</span>` : ""}</div>`).join("")}</div>
       <div class="muted" style="font-size:14px;margin-top:8px">The rules are checked for every symbol on each 15-minute bar close${sp.direction ? `. ${esc(directionText(sp))}. Sized` : "; it buys whichever symbols signal, sized"} from its ${money(s.allocation)} allocation.</div></div>
    <div class="section"><h4>Thesis (recorded at approval)</h4><div class="pre">${rich(s.thesis)}</div></div>
    ${debateHTML(s.debate)}
    <div class="section"><h4>Exit plan & invalidation</h4><div class="pre">${rich(s.exit_plan)}</div><div class="secondary small-text" style="margin-top:6px">Invalidation: ${esc(readable(invalidationText(s.invalidation)))}</div></div>
    <div class="section"><h4>Rules (frozen)</h4><div style="font-size:14px">Entry <code>${esc(sp.entry || "code")}</code><br>Exit <code>${esc(sp.exit || "code")}</code><br>
      <span class="secondary">params ${kv(sp.fixed_params)}</span></div>
      ${technical([s.thesis, s.exit_plan, s.invalidation?.conditions], [`Name: ${s.name}`, `Parameters: ${JSON.stringify(sp.fixed_params ?? {})}`,
        ...s.symbols.map((x) => exactQty(`Exact ${x.symbol} quantity`, x.qty))])}</div>
     <div class="section"><h4>Forward paper performance</h4>
       <p><a class="btn small" href="#replay-${s.id}">Replay live vs. backtest</a> <span class="muted cell-sub">Bar by bar: what the frozen rules would have done and what paper trading did.</span></p>${s.live.fills === 0
       ? `<p>No fills yet. The ${money(s.allocation)} allocation is a trading budget.</p>`
       : `<div class="secondary">Paper return: ${pct(s.live.return)} over ${s.live.days_live} days on ${money(s.allocation)}, realised ${money(s.live.realized, 2)},
      unrealised ${money(s.live.unrealized, 2)}, fees ${money(s.live.fees, 2)}, avg slippage ${s.live.avg_slippage_bps ?? "-"} bp, avg spread ${s.live.avg_spread_bps ?? "-"} bp</div>`}${beside ? `<p>${esc(beside)}</p>` : ""}</div>
     <div class="section"><h4>Intended and actual behavior</h4><div class="tbl-scroll"><table class="tbl behavior-tbl"><thead><tr><th scope="col"></th><th scope="col">Intended</th><th scope="col">Paper trading</th></tr></thead><tbody>
       ${behaviorRows(s.behavior, s.live).map(([what, plan, real]) => `<tr><th scope="row">${what}</th><td data-label="Intended">${esc(plan)}</td><td data-label="Paper trading">${esc(real)}</td></tr>`).join("")}</tbody></table></div></div>
     <div class="section"><h4>Closed trades explained</h4>${tradeStories(trades)}</div>
     <div class="section"><h4>Historical sealed test</h4>${metricsTable([["Sealed test", s.expectations?.test, s.expectations?.windows?.test]], { cagr: showAnnualizedReturn(s.expectations?.windows?.test) })}</div>
    <div class="section"><h4>Reviews</h4>${(s.reviews || []).map((r) => `<div style="padding:8px 0;border-top:1px solid var(--border)"><b>${esc(r.kind)}</b> <span class="muted">${dt(r.ts)}, ${authorLabel(r.author)}</span>, <a href="#replay-${s.id}-${Math.floor(r.ts)}">Replay to this review</a>
      <div class="pre secondary" style="font-size:14px">${rich(r.rationale)}</div>${technical([r.rationale])}</div>`).join("") || `<div class="muted">No reviews yet (daily).</div>`}</div>`, `#strategy-${s.id}`);
}
// The same reading of the drawdown limit as the server's (quantdesk/units.py): a fraction, never a percentage.
function invalidationText(inv = {}) {
  const raw = Math.abs(Number(inv?.max_live_drawdown_pct));
  const dd = Number.isFinite(raw) && raw > 0 ? (raw > 1 ? raw / 100 : raw) : null;
  return [dd && dd <= 1 ? `retire at a ${pct(dd, 1, false)} live drawdown from the sleeve's peak` : "no drawdown limit recorded",
    inv?.review_after_days ? `review after ${inv.review_after_days} days` : null,
    inv?.min_trades_before_judging ? `judge after ${inv.min_trades_before_judging} trades` : null,
    inv?.conditions || null].filter(Boolean).join("; ");
}
const barText = (ts) => ts == null ? "–" : `${dt(ts)} bar`;
function replaySide(r) {
  const s = r.shadow, l = r.live;
  const back = !s ? '<span class="muted">no signal</span>' : s.fill ? `${esc(s.reason)}; fills at the ${esc(dt(s.fill.ts))} open @ ${px(s.fill.px)}`
    : s.skip ? `${esc(s.reason)}; not filled (${esc(s.skip)})` : !s.executes ? `${esc(s.reason)}; fill falls after the replay window` : esc(s.reason);
  const paper = !l ? '<span class="muted">no order</span>' : `<a href="#" data-order="${l.order_id}">order #${l.order_id}</a> ${esc(l.status.replaceAll("_", " "))}${l.fill
    ? ` @ ${px(l.fill.px)} <span class="muted">(${esc(dt(l.fill.ts))}${l.fill.spread_bps != null ? `, ${num(l.fill.spread_bps, 1)} bp spread` : ""})</span>`
    : l.status_note && l.status !== "filled" ? ` <span class="muted">${esc(readable(l.status_note))}</span>` : ""}`;
  return { back, paper };
}
// `until`: replay only what was known then (a review's timestamp), so later trades don't blur it.
export async function openReplay(id, until) {
  const r = await drawerRecord(`/api/strategies/${encodeURIComponent(id)}/replay${until ? `?until=${encodeURIComponent(until)}` : ""}`);
  if (!r) return;
  const st = r.strategy, sm = r.summary || {}, rows = r.rows || [];
  const first = r.first_divergence == null ? null : rows[r.first_divergence];
  const label = { both: "same", pending: "fill pending", fill_differs: "fill differs", live_only: "paper only", shadow_only: "backtest only" };
  const delay = r.timing?.data_delay_seconds ? ` + ${Math.round(r.timing.data_delay_seconds / 60)} min data delay` : "";
  const focus = first ? (() => { const { back, paper } = replaySide(first); return `<div class="section replay-first"><h3>First divergence, ${esc(first.symbol)} ${esc(first.side)}</h3>
    <dl class="spec"><dt>Signal bar</dt><dd>${esc(barText(first.bar))}</dd>
      <dt>Usable from</dt><dd>${first.usable_at ? esc(dt(first.usable_at)) : "–"} <span class="muted">(bar close${delay})</span></dd>
      <dt>Backtest expected</dt><dd>${back}</dd><dt>Paper did</dt><dd>${paper}${first.live?.created_at ? ` <span class="muted">decided ${esc(dt(first.live.created_at))}</span>` : ""}</dd>
      ${first.live?.rule_values?.length ? `<dt>Rule values paper saw</dt><dd><ul class="notes">${first.live.rule_values.map((v) => `<li><code>${esc(v)}</code></li>`).join("")}</ul></dd>` : ""}
      ${first.rule_values_now?.length ? `<dt>Same rule on today's data</dt><dd><ul class="notes">${first.rule_values_now.map((v) => `<li><code>${esc(v)}</code></li>`).join("")}</ul></dd>` : ""}
      ${(first.nearby_notes || []).length ? `<dt>Around that bar</dt><dd><ul class="notes">${first.nearby_notes.map((n) => `<li><span class="muted num">${esc(clock24(n.ts))} ${zone(n.ts)}</span> ${esc(readable(n.title))}</li>`).join("")}</ul></dd>` : ""}</dl>
    <p class="muted cell-sub">${first.match === "fill_differs" ? "Both sides signalled on this bar; only one filled. Paper's order status says why (risk engine, expiry, liquidity)."
      : "Different rule values on the same bar mean the stored bar changed after paper acted (late or revised data). The same values with no order point at timing: a restart, a data wait or the risk engine."}</p></div>`; })()
    : `<div class="section"><p>${rows.length ? `Paper trading and the backtest signalled and filled the same way on every bar${r.span?.until ? " up to then" : " so far"}${sm.pending ? `, with ${sm.pending} fill${sm.pending === 1 ? "" : "s"} still pending` : ""}.` : "No signals yet on either side."}</p></div>`;
  drawer(`Replay: ${strategyName(st.name)} v${st.version}`, `
    <div class="section"><p class="secondary">${r.span?.bars ?? 0} bars since ${esc(dt(r.span?.start))}. The backtest replays the frozen rules on today's stored bars with modelled costs and fills each signal at the first bar open at or after the signal bar was usable${r.timing?.data_delay_seconds ? ` (its close + ${Math.round(r.timing.data_delay_seconds / 60)} min)` : " (its close)"}.</p>
      ${r.span?.until ? `<p class="replay-until">Replaying up to <b>${esc(dt(r.span.until))}</b>, as a review then saw it. <a href="#replay-${st.id}">Replay to now</a></p>` : ""}
      <dl class="test-headline"><div><dt>Same signal and fill</dt><dd>${sm.matched ?? 0}</dd></div><div><dt>Fill pending</dt><dd>${sm.pending ?? 0}</dd></div><div><dt>Fill differs</dt><dd>${sm.fill_differs ?? 0}</dd></div>
        <div><dt>Paper only</dt><dd>${sm.live_only ?? 0}</dd></div><div><dt>Backtest only</dt><dd>${sm.shadow_only ?? 0}</dd></div><div><dt>Backtest trades</dt><dd>${sm.shadow_trades ?? 0} <span class="muted">${sm.shadow_return == null ? "" : pct(sm.shadow_return)}</span></dd></div></dl>
      <p><a href="#" data-strat="${st.id}">Back to ${esc(strategyName(st.name))}</a></p></div>
    ${focus}
    ${rows.length ? `<div class="section"><h3>Every decision</h3><div class="tbl-scroll"><table class="tbl replay-tbl"><thead><tr><th scope="col">Signal bar</th><th scope="col">Symbol</th><th scope="col">Side</th><th scope="col">Backtest</th><th scope="col">Paper</th><th scope="col">Match</th></tr></thead><tbody>
      ${rows.map((x, i) => { const { back, paper } = replaySide(x); return `<tr class="${!["both", "pending"].includes(x.match) ? "diverged" : ""}${i === r.first_divergence ? " first" : ""}">
        <td class="num">${x.bar == null ? `<span class="muted">${esc(x.live?.reason || "")}</span>` : esc(dt(x.bar))}</td><td>${esc(x.symbol)}</td><td>${esc(x.side)}</td><td>${back}</td><td>${paper}</td>
        <td><span class="match-${esc(x.match)}">${esc(label[x.match])}</span></td></tr>`; }).join("")}</tbody></table></div></div>` : ""}`, `#replay-${st.id}${until ? `-${Math.floor(until)}` : ""}`);
}
export async function openOrder(id) {
  const o = await drawerRecord(`/api/orders/${encodeURIComponent(id)}`);
  if (!o) return;
  const fills = o.fills;
  drawer(`Order #${o.id}: ${o.side} ${o.symbol}`, `
    <div class="section"><span class="status ${esc(o.status)}">${esc(o.status.replaceAll("_", " "))}</span> <span class="muted">${esc(o.client_order_id)}, origin ${esc(o.origin)}</span></div>
    <div class="section"><h4>Rationale (written ${dt(o.created_at)}, before any fill)</h4><div class="pre">${rich(o.rationale)}</div></div>
    <div class="section"><h4>Risk engine</h4><div class="secondary" style="font-size:14px">${esc(readable(o.risk_check?.reason || o.status_note))}</div>
      ${(o.risk_check?.checks || []).map((c) => `<div class="gate ${c.pass ? "pass" : "fail"}"><span class="mark">${c.pass ? MARK.pass : MARK.fail}</span><div><b>${esc(cap(readable(c.check)))}</b> <span class="muted">${esc(readable(c.detail))}</span></div></div>`).join("")}</div>
    <div class="section"><h4>Execution</h4>${o.sizing ? `<p>${rich(sizingText(o.sizing, o.side === "short"))}</p>` : ""}<div class="secondary" style="font-size:14px">Qty ${qty(o.qty)}, eligible ${dt(o.eligible_at)}, expires ${dt(o.expires_at)}, filled ${qty(o.filled_qty)} @ ${px(o.avg_price)}, fees ${money(o.fees, 2)}</div>
      ${fills.map((f) => `<div style="font-size:14px;margin-top:6px">Fill ${dt(f.ts)}: ${qty(f.qty)} @ ${px(f.price)} (bid ${px(f.ref_bid)} / ask ${px(f.ref_ask)}; ${esc(readable(f.price_basis))}; impact ${num(f.slippage_bps, 1)} bp; fee ${money(f.fee, 2)})</div>`).join("")}
      ${technical([o.rationale, o.risk_check?.reason || o.status_note, ...(o.risk_check?.checks || []).map((c) => `${c.check}: ${c.detail}`), ...fills.map((f) => f.price_basis)],
        [exactQty("Exact quantity", o.qty), exactQty("Exact filled quantity", o.filled_qty), ...fills.map((f) => exactQty("Exact fill quantity", f.qty))])}</div>`, `#order-${o.id}`);
}
export async function openLLM(id) {
  if (!isOperator()) return;
  const c = await drawerRecord(`/api/llm_calls/${encodeURIComponent(id)}`);
  if (!c) return;
  drawer(`LLM call #${c.id}: ${c.purpose}`, `<div class="section secondary" style="font-size:14px">${esc(c.served_model || c.model)}, ${dt(c.ts)}, ${c.input_tokens} in / ${c.output_tokens} out
    (${c.cache_read_tokens} cached), ${money(c.cost_usd, 4)}, ${esc(c.status)} ${esc(c.error || "")}</div>
    <div class="section"><h4>Inputs given to the model</h4><pre class="pre" style="font-size:14px">${esc(c.request?.user || "")}</pre></div>
    <div class="section"><h4>Response</h4><pre class="pre" style="font-size:14px">${esc(c.response || "")}</pre></div>`, `#llm-${c.id}`);
}
document.addEventListener("click", async (e) => {
  const pr = e.target.closest("[data-probe]");
  if (pr) {
    e.preventDefault(); e.stopPropagation();
    const probe = state.s?.pipeline?.probe || {}, cand = (state.s?.pipeline?.candidates || []).find((c) => String(c.id) === pr.dataset.probe);
    const lost = cand ? cand.test_return <= 0 : pr.dataset.lost === "1";
    if (!(await confirmDialog({ title: `Paper-trade #${pr.dataset.probe} as a manual probe?`, confirm: "Start probe",
      body: `<ul class="confirm-list"><li>Allocates ${pct(probe.allocation_pct ?? 0.03, 0, false)} of equity for ${probe.lifetime_days ?? 14} days, with the normal risk checks.</li>
        ${lost ? "<li><b>It lost money on its sealed test</b>, so expect the same unless conditions changed.</li>" : ""}
        <li>A probe collects a forward paper record. It is not evidence of an edge.</li></ul>` }))) return;
    pr.disabled = true;
    try {
      await api(`/api/control/probe_${pr.dataset.probe}`, { method: "POST" });
      toast(`Starting probe for #${pr.dataset.probe}`, { tone: "good", detail: "The worker starts it within ~15 seconds; it trades from the next bar close." });
      if (closeDrawer) closeDrawer();
      setTimeout(refresh, 16000);
    } catch (err) { fail(err); pr.disabled = false; }
    return;
  }
  const rj = e.target.closest("[data-rejudge]");
  if (rj) {
    if (!(await confirmDialog({ title: `Re-judge experiment #${rj.dataset.rejudge}?`, confirm: "Re-judge",
      body: "<p>Only the gate check and the decision run again, under today's thresholds. No new backtest and no new look at the sealed test window.</p>" }))) return;
    rj.disabled = true;
    try {
      await api(`/api/control/rejudge_${rj.dataset.rejudge}`, { method: "POST" });
      toast(`Re-judging experiment #${rj.dataset.rejudge}`, { tone: "good", detail: "Starts within ~15 seconds. If any gate is looser than when it first ran, it is refused and the journal says why; otherwise you'll get a notification with the decision." });
      if (closeDrawer) closeDrawer();
    } catch (err) { fail(err); rj.disabled = false; }
    return;
  }
  const ret = e.target.closest("[data-retire]");
  if (ret) {
    if (await confirmDialog({ title: "Retire this strategy?", tone: "danger", confirm: "Retire and close positions",
      body: "<p>Cancels its queued entries and sells its holdings at the next usable quotes. A retired strategy never trades again.</p>" })) {
      try { await api(`/api/strategies/${ret.dataset.retire}/retire`, { method: "POST" }); toast("Strategy retired", { detail: "Its positions are being closed." }); closeDrawer?.(); renderTab(); refresh(); }
      catch (err) { fail(err); }
    }
    return;
  }
  const a = e.target.closest("[data-exp],[data-strat],[data-order],[data-llm]");
  if (!a || e.target.closest(".gate-more") || a.closest("#tab-body [data-llm]") && !a.matches("a")) return;
  if (a.dataset.exp) { e.preventDefault(); openExperiment(a.dataset.exp).catch(fail); }
  else if (a.dataset.strat) { e.preventDefault(); openStrategy(a.dataset.strat).catch(fail); }
  else if (a.dataset.order) { e.preventDefault(); openOrder(a.dataset.order).catch(fail); }
  else if (a.dataset.llm && a.matches("a")) { e.preventDefault(); openLLM(a.dataset.llm).catch(fail); }
});
