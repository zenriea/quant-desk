// What the drawer shows for each kind of record: the figures that matter first, long parts behind a line that says what is inside.
import { behaviorRows, compareExperiments, directionText, formatMoney as money, formatQty as qty, gateCount, gateLabel, holdoutLabel, holdText,
  readable, showAnnualizedReturn, sideName, sizingText, strategyName } from "../ui-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { known, plural, t } from "../core/i18n.mjs";
import { authorLabel, cap, clock24, day, dt, esc, exactQty, kv, num, pct, px, rich, signCls, technical, zone, venueName } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { refresh } from "../core/boot.mjs";
import { confirmDialog, cssVar, expStatus, fail, figures, icon, MARK, metricsTable, moreButton, toast } from "../components/ui.mjs";
import { closeDrawer, drawer, drawerRecord } from "../components/drawer.mjs";
import { dateSpan, themedChartOptions } from "./equity.mjs";
import { focusRow, renderTab } from "./records.mjs";
import { pendingText, PROBE_CHIP, retireReason, strategyStatus } from "./strategies.mjs";
import { tradeStories } from "./orders.mjs";

// A part that is read now and then. Its line says what is inside; `title` and `note` are HTML.
const fold = (title, note, html, id = "") => `<details class="record-details fold"${id && ` id="${id}"`}><summary><h3>${title}</h3>${note ? ` <span class="muted">${note}</span>` : ""}</summary>${html}</details>`;
// A long list in the drawer starts with its first entries, and the button under it adds the next ones.
// `html` draws some of them; `box` is the element they go in.
function pages(box, items, html, name) {
  const holder = box.closest(".tbl-scroll") ?? box;
  let shown = 0;
  (function next(step) {
    const from = shown, first = box.children.length;
    box.insertAdjacentHTML("beforeend", html(items.slice(from, shown = Math.min(from + step, items.length)), from));
    if (from) holder.nextElementSibling.remove();
    holder.insertAdjacentHTML("afterend", moreButton(name, shown, items.length, 24));
    if (shown < items.length) holder.nextElementSibling.onclick = () => next(24);
    if (from) focusRow(box, first);
  })(12);
}
const windowText = (w) => w ? `${dateSpan(w.start, w.end)}, ${t("{n} bars", { n: num(w.bars || 0, 0) })}` : "–";
const experimentLink = (id) => `<a href="#" data-exp="${id}">${t("experiment #{id}", { id })}</a>`;
const side = (s) => esc(sideName(s));
const ORDER_STATUS = { intent: t("intent"), submitted: t("submitted"), partially_filled: t("partially filled"), filled: t("filled"),
  cancelled: t("cancelled"), expired: t("expired"), rejected: t("rejected") };
const orderStatus = (s) => ORDER_STATUS[s] ?? esc(String(s).replaceAll("_", " "));
// The short reasons the rules write on a signal or an order. Any other text is the record's own.
const REASON = { entry: t("entry"), exit: t("exit"), "exit rule": t("exit rule"), cash: t("not enough cash"), "entry invalidated": t("the entry signal was gone"),
  "zero target weight": t("its target size was zero"), "no traded volume": t("no traded volume"), "below minimum": t("below the smallest order"), "below one unit": t("below one unit") };
function reasonText(reason) {
  const [, kind, limit] = /^(stop-loss|take-profit|max holding period|rotated out of top) (\S+)/.exec(reason ?? "") ?? [], value = { limit: esc(limit) };
  return { "stop-loss": t("stop-loss at {limit}", value), "take-profit": t("take-profit at {limit}", value), "max holding period": t("time limit of {limit} bars", value),
    "rotated out of top": t("left the top {limit}", value) }[kind] ?? REASON[reason] ?? esc(readable(reason));
}

const compareCell = (v) => v == null ? '<span class="muted">–</span>' : typeof v === "object"
  ? `<code>${esc(Array.isArray(v) ? v.join(", ") : Object.entries(v).map(([k, x]) => `${k}=${Array.isArray(x) ? x.join("/") : x}`).join("; "))}</code>`
  : `<code>${esc(v)}</code>`;
const METRIC_FMT = { total_return: pct, max_drawdown: pct, cost_drag: (x) => pct(x, 2, false), exposure: (x) => pct(x, 0, false),
  fees_paid: (x) => money(x), slippage_paid: (x) => money(x), sharpe: (x) => num(x), deflated_psr: (x) => num(x, 3), n_trades: (x) => x ?? "–" };
export async function openCompare(id) {
  const child = await drawerRecord(`/api/experiments/${encodeURIComponent(id)}`);
  if (!child) return;
  if (!child.parent_id) { toast(t("Experiment #{id} is not recorded as a revision", { id: child.id }), { tone: "warn" }); return openExperiment(id); }
  const parent = await api(`/api/experiments/${encodeURIComponent(child.parent_id)}`);
  const c = compareExperiments(child, parent);
  const gateMark = (pass, value) => `${pass == null ? '<span class="muted">–</span>' : pass ? `<span class="gate-pass">${MARK.pass} ${t("met")}</span>` : `<span class="gate-fail">${MARK.fail} ${t("missed")}</span>`} <span class="muted num">${value == null ? "" : num(value, 3)}</span>`;
  const changed = c.rules.filter((r) => r.changed), same = c.rules.filter((r) => !r.changed), flipped = c.gates.filter((g) => g.flipped).length;
  const chip = (text) => ` <span class="chip-changed">${text}</span>`, value = (r, which) => compareCell(r[which]);
  const heads = `<th scope="col" class="r">#${parent.id}</th><th scope="col" class="r">#${child.id}</th>`;
  const rules = (rows) => `<div class="tbl-scroll"><table class="tbl dense compare-tbl"><thead><tr><th scope="col">${t("Field")}</th><th scope="col">#${parent.id}</th><th scope="col">#${child.id}</th></tr></thead><tbody>
      ${rows.map((r) => { const symbols = r.key === "universe" && r.changed, { added, removed } = c.universe; return `<tr><th scope="row">${esc(r.label)}</th>
        <td>${value(r, "parent")}${symbols && removed.length ? `<div class="muted cell-sub">${t("removed {symbols}", { symbols: esc(removed.join(", ")) })}</div>` : ""}</td>
        <td>${value(r, "child")}${symbols && added.length ? `<div class="muted cell-sub">${t("added {symbols}", { symbols: esc(added.join(", ")) })}</div>` : ""}</td></tr>`; }).join("")}</tbody></table></div>`;
  const named = (e) => `<a href="#" data-exp="${e.id}">#${e.id}</a> <b>${esc(e.hypothesis?.title || "")}</b>`, overlap = { share: pct(c.dates.overlap, 0, false), child: child.id, parent: parent.id };
  drawer(t("Experiment #{child} vs. #{parent}", { child: child.id, parent: parent.id }), `
    <div class="section"><p>${t("{child} revises {parent}.", { child: named(child), parent: named(parent) })}
      ${changed.length ? plural(changed.length, "1 rule changed", "{n} rules changed") : t("No rule changed")}; ${plural(flipped, "1 gate flipped", "{n} gates flipped")}.</p></div>
    <div class="section two-parts"><div><h3>${t("Sealed test, net of costs")}</h3><table class="tbl dense compare-tbl"><thead><tr><th scope="col">${t("Metric")}</th>${heads}</tr></thead><tbody>
      ${c.metrics.map((m) => `<tr><th scope="row">${esc(m.label)}</th><td class="r num">${(METRIC_FMT[m.key] || num)(m.parent)}</td><td class="r num">${(METRIC_FMT[m.key] || num)(m.child)}</td></tr>`).join("")}</tbody></table></div>
      <div><h3>${t("Gates")}</h3><table class="tbl dense compare-tbl"><thead><tr><th scope="col">${t("Gate")}</th>${heads}</tr></thead><tbody>
      ${c.gates.map((g) => `<tr class="${g.flipped ? "changed" : ""}"><th scope="row">${esc(gateLabel(g.name))}${g.flipped ? chip(t("flipped")) : ""}</th>
        <td class="r">${gateMark(g.parent, g.parentValue)}</td><td class="r">${gateMark(g.child, g.childValue)}</td></tr>`).join("")}</tbody></table></div></div>
    ${changed.length ? `<div class="section"><h3>${t("What changed in the rules")}</h3>${rules(changed)}</div>` : ""}
    <div class="section"><h3>${t("Sealed test dates")}</h3><dl class="spec"><dt>#${parent.id}</dt><dd>${windowText(c.dates.parent)}</dd><dt>#${child.id}</dt><dd>${windowText(c.dates.child)}, ${
      esc(holdoutLabel(child.leakage?.holdout_reuse_count, child.leakage?.deflation_window_days, child.holdout_reuse_lifetime))}</dd></dl>
      <p class="muted cell-sub">${c.dates.overlap == null ? t("Test windows not recorded.") : child.spec?.evolved_from
        ? t("{share} of #{child}'s test dates were already in #{parent}'s test, but the variant was picked without looking at that result.", overlap)
        : t("{share} of #{child}'s test dates were already in #{parent}'s test, and the revision was written after seeing that result.", overlap)}</p></div>
    ${same.length ? fold(plural(same.length, "1 rule stayed the same", "{n} rules stayed the same"), esc(same.map((r) => r.label).join(", ")), rules(same)) : ""}`, `#compare-${child.id}`);
}
const debateHTML = (d) => !d ? "" : fold(t("For and against"), t("written before it started"), `<dl class="story"><dt>${t("For")}</dt><dd>${rich(d.for)}</dd><dt>${t("Against")}</dt><dd>${rich(d.against)}</dd></dl>${technical([d.for, d.against])}
  <p class="muted cell-sub">${t("Two separate AI calls. The gates and limits decide, not this debate.")}</p>`);
const OPERATORS = { "<=": "≤", ">=": "≥" };
// A missing measurement is not a measurement of zero: the limit stays visible, and the gate counts as missed.
function gateRows(checks) {
  const reading = (c, v) => c.name === "test_trades" ? num(v, 0) : num(v, 3);
  return `<div class="gate-list">${checks.map((c) => { const limit = `<span class="num">${esc(OPERATORS[c.op] || c.op)} ${reading(c, c.threshold)}</span>`; return `<div class="gate ${c.pass ? "pass" : "fail"}"><span class="mark">${c.pass ? MARK.pass : MARK.fail}</span>
    <div><b>${esc(gateLabel(c.name))}</b> ${c.value == null ? `${t("not evaluated")} <span class="muted">${t("(needs {limit}, so it counts as missed)", { limit })}</span>`
      : `<span class="num">${reading(c, c.value)}</span> <span class="muted">${t("(needs {limit})", { limit })}</span>`}<div class="muted cell-sub">${rich(known(c.why))}</div></div></div>`; }).join("")}</div>`;
}
const DECISION = { reject: t("Not promoted"), revise: t("Revise the idea"), allocate: t("Paper allocation approved"), probe: t("Probe approved") };
export async function openExperiment(id) {
  const e = await drawerRecord(`/api/experiments/${encodeURIComponent(id)}`);
  if (!e) return;
  const h = e.hypothesis || {}, w = e.windows, ch = e.challenge || {}, test = e.test || {}, g = e.gates, spec = e.spec || {}, leak = e.leakage || {}, timing = leak.execution_timing;
  const decisions = (e.decisions || []).filter((d) => d.kind !== "debate"), debate = e.decisions?.findLast((d) => d.kind === "debate");
  const probeDecision = decisions.findLast((d) => d.kind === "probe");
  const dec = decisions.findLast((d) => ["reject", "revise", "allocate"].includes(d.kind)) || probeDecision || decisions.at(-1);
  const checks = g?.checks || [], missed = checks.filter((c) => !c.pass), passed = checks.filter((c) => c.pass);
  const lessons = dec?.details?.lessons || [], idea = e.analysis?.details?.revision_idea, made = (test.total_return ?? 0) > 0, trials = leak.n_trials_for_deflation;
  const judged = e.test && e.status !== "running" && isOperator(), probe = state.s?.pipeline?.probe, benchmark = test.benchmark_venue?.total_return;
  const canProbe = judged && (e.operator_probe_blocker === undefined ? (!e.strategy || !["active", "incubating"].includes(e.strategy.status)) : !e.operator_probe_blocker);
  const parts = [["train", t("Train")], ["validation", t("Validation")], ["test", t("Test (sealed)")]].filter(([k]) => w?.[k]);
  drawer(`${t("Experiment #{id}", { id: e.id })}: ${h.title || ""}`, `
    <div class="section">${expStatus(e.status)} <span class="muted">${t("{market}, created {created}, frozen {frozen}, by {author}", { market: venueName(e.venue), created: dt(e.created_at), frozen: dt(e.frozen_at), author: authorLabel(h.author) })}</span>
      ${e.strategy ? `<div class="record-line"><b>${e.strategy.probe ? t("Probe") : t("Strategy")}</b> <a href="#" data-strat="${e.strategy.id}">${esc(strategyName(e.strategy.name))} v${e.strategy.version}</a> ${strategyStatus(e.strategy)}
        ${dec?.kind === "reject" && e.strategy.probe ? `<span class="secondary cell-sub">${t("Not promoted to a regular allocation. The probe is a separate forward paper test.")}</span>` : ""}</div>` : ""}
      ${e.parent_id ? `<div class="record-line">${e.spec?.evolved_from ? t("Rule-made variant of {experiment}", { experiment: experimentLink(e.parent_id) }) : t("Revision of {experiment}", { experiment: experimentLink(e.parent_id) })}
        <a class="btn small" href="#compare-${e.id}">${t("Compare with #{id}", { id: e.parent_id })}</a></div>` : ""}</div>
    ${e.error ? `<div class="alert critical section"><span class="icon">${icon.alert}</span><div>${esc(known(e.error))}</div></div>` : ""}
    ${e.test ? `<div class="section"><h3>${t("Historical screen, net of costs")}</h3>${figures([
        [t("Net return"), `<span class="${signCls(test.total_return)}">${pct(test.total_return)}</span>`, benchmark == null ? "" : t("holding {symbol}: {value}", { symbol: esc(test.benchmark_symbol), value: pct(benchmark) })],
        [t("Max drawdown"), pct(test.max_drawdown)], [t("Sharpe"), num(test.sharpe)], [t("Trades"), test.n_trades ?? "–"],
        [t("Dates tested before"), leak.holdout_reuse_count ?? e.holdout_reuse_lifetime ?? "–", esc(holdoutLabel(leak.holdout_reuse_count, leak.deflation_window_days, e.holdout_reuse_lifetime))]])}
      <p class="muted cell-sub">${w?.test ? `${dateSpan(w.test.start, w.test.end)}. ` : ""}${t("The rules were frozen before this experiment's test. The same dates may have informed earlier experiments, so this is not forward paper evidence.")}</p></div>` : ""}
    <div class="section"><h3>${t("Acceptance gates: {count}", { count: checks.length ? gateCount(checks.length, missed.length) : t("not evaluated") })}</h3>
      ${g?.first_judged ? `<p class="muted cell-sub">${g.first_judged.failed?.length ? t("Judged again. When it first ran: {count}, missed {gates}.", { count: gateCount(g.first_judged.checks?.length || 0, g.first_judged.failed.length), gates: esc(g.first_judged.failed.map(gateLabel).join(", ")) })
        : t("Judged again. When it first ran: {count}.", { count: gateCount(g.first_judged.checks?.length || 0, 0) })}</p>` : ""}
      ${missed.length ? gateRows(missed) : ""}</div>
    ${passed.length ? fold(plural(passed.length, "1 passed check", "{n} passed checks"), "", gateRows(passed)) : ""}
    ${dec ? fold(t("Decision: {decision}", { decision: DECISION[dec.kind] ?? esc(readable(dec.kind)) }), [authorLabel(dec.author), lessons.length && plural(lessons.length, "1 lesson", "{n} lessons")].filter(Boolean).join(", "),
      `${dec.llm_call_id && isOperator() ? `<p class="cell-sub"><a href="#" data-llm="${dec.llm_call_id}">${t("Model inputs")}</a></p>` : ""}<div class="pre">${rich(dec.rationale)}</div>
        ${lessons.length ? `<h4>${t("Recorded lessons")}</h4><ul class="notes">${lessons.map((l) => `<li>${rich(l)}</li>`).join("")}</ul>` : ""}
        ${idea ? `<h4>${plural(e.revisions_left, "Original revision suggestion, 1 revision left", "Original revision suggestion, {n} revisions left")}</h4><div class="pre">${rich(idea)}</div>` : ""}
        ${probeDecision && probeDecision !== dec ? `<h4>${t("Separate probe decision")}</h4><div class="pre">${rich(probeDecision.rationale)}</div>` : ""}${technical([dec.rationale, ...lessons, idea, probeDecision?.rationale])}`) : ""}
    ${debateHTML(debate?.details)}
    ${fold(t("Hypothesis, rules and test dates"), spec.universe?.length ? plural(spec.universe.length, "1 symbol", "{n} symbols") : "", `
      <h4>${t("Hypothesis (recorded before testing)")}</h4><div class="pre">${rich(h.rationale)}</div>
      <p><b>${t("Prediction:")}</b> ${rich(h.prediction)}<br><b>${t("Would drop it if:")}</b> ${rich(h.falsification)}</p>${technical([h.rationale, h.prediction, h.falsification])}
      <h4>${t("Rules")}</h4><dl class="spec">
      ${directionText(spec) ? `<dt>${t("Direction")}</dt><dd>${esc(directionText(spec))}</dd>` : ""}
      <dt>${t("Entry")}</dt><dd>${spec.entry ? `<code>${esc(spec.entry)}</code>` : t("custom code")}</dd><dt>${t("Exit")}</dt><dd>${spec.exit ? `<code>${esc(spec.exit)}</code>` : t("custom code")}</dd>
      ${spec.rank_by ? `<dt>${t("Rank by")}</dt><dd>${t("{rule}, top {n}", { rule: `<code>${esc(spec.rank_by)}</code>`, n: esc(spec.top_k) })}</dd>` : ""}
      <dt>${t("Universe")}</dt><dd>${esc((spec.universe || []).join(", ")) || "–"}</dd>
      <dt>${t("Parameter grid")}</dt><dd>${kv(spec.params)}</dd><dt>${t("Chosen on train")}</dt><dd><b>${kv(e.chosen_params)}</b></dd>
      <dt>${t("Sizing")}</dt><dd>${[kv(spec.sizing), spec.stop_loss_pct && t("stop {limit}", { limit: pct(spec.stop_loss_pct, 0, false) }), spec.max_hold_bars && t("max hold {n} bars", { n: num(spec.max_hold_bars, 0) })].filter(Boolean).join(", ")}</dd></dl>
      ${spec.kind === "code" ? `<pre class="pre"><code>${esc(spec.code)}</code></pre>` : ""}
      ${parts.length ? `<h4>${t("Test dates (the sealed part was closed until the rules were frozen)")}</h4><div class="timeline" aria-hidden="true">${parts.map(([k]) => `<div class="${k}" style="flex:${Number(w[k].bars) || 0}"></div>`).join("")}</div>
        <ul class="timeline-legend">${parts.map(([k, label]) => `<li class="${k}"><span class="sw"></span><b>${label}</b><span class="muted">${windowText(w[k])}</span></li>`).join("")}</ul>` : ""}`)}
    ${e.test ? fold(t("Detailed results, benchmarks and stress tests"), "", `
      <p class="muted cell-sub">${timing?.version >= 3 ? t("Fill timing: the first open that could be reached after the bar was published. The opening price stands for the first usable quote after the session buffer and the delay.")
        : timing?.version >= 2 ? timing.usable_after_close_seconds ? t("Fill timing: the first bar open at or after the signal bar's close plus a {n} minute data delay.", { n: Math.round(timing.usable_after_close_seconds / 60) }) : t("Fill timing: the first bar open at or after the signal bar's close.")
        : e.venue === "NASDAQ" ? t("Fill timing: the open two bars after the signal bar (earlier rule, up to a minute before the bar was published). Stored results are kept as they ran.") : t("Fill timing: the next bar's open (earlier rule). Stored results are kept as they ran.")}</p>
      ${metricsTable([[t("Train"), e.train, w?.train], [t("Validation"), e.validation, w?.validation], [t("Test"), test, w?.test], [t("Test ×2 costs"), ch.test_cost_x2, w?.test], [t("Test +1 bar delay"), ch.test_delay_1bar, w?.test],
        [t("Holding {symbol}", { symbol: test.benchmark_symbol }), test.benchmark_venue, w?.test], [t("Holding its symbols"), test.benchmark_universe, w?.test]], { cagr: showAnnualizedReturn(w?.test) })}
      <p class="muted cell-sub">${t("Probabilistic Sharpe (PSR): {psr}, deflated PSR: {deflated}. The deflated estimate accounts for {trials} tried ideas (best yearly Sharpe expected from luck: {luck}).", { psr: num(test.psr), deflated: num(test.deflated_psr), trials: trials ?? t("an unknown number of"), luck: num(test.sr_star_annualised) })}
        ${showAnnualizedReturn(w?.test) ? "" : t("Annualised growth (CAGR) is only shown for sealed tests of at least 90 days.")}</p>
      ${(trials ?? 0) <= 1 ? `<p class="caveat">${t("Deflation counted at most one trial, so it barely discounts luck here. Treat deflated PSR as an upper bound.")}</p>` : ""}
      ${e.equity_curve?.test?.ts?.length ? `<h4>${t("Test window: strategy vs. benchmark (growth of $1)")}</h4><div class="chart-tip" id="exp-tip"></div><div class="chart-wrap" id="exp-chart" role="img" aria-label="${t("Growth of one dollar on the sealed test: strategy versus benchmark")}"></div>
        <div class="chart-legend"><span><span class="sw" style="--sw:var(--text-primary)"></span>${t("Strategy (net)")}</span><span><span class="sw dashed" style="--sw:var(--series-2)"></span>${t("Holding {symbol}", { symbol: esc(test.benchmark_symbol) })}</span></div>` : ""}
      <div class="two-parts"><div><h4>${t("Stress checks")}</h4><dl class="spec"><dt>${t("Similar settings that made money")}</dt><dd>${t("{share}, median Sharpe {sharpe}", { share: pct(ch.neighbor_positive_frac, 0, false), sharpe: num(ch.neighbor_median_sharpe) })}</dd>
        <dt>${t("Periods before the test that made money")}</dt><dd>${pct(ch.subperiod_positive_frac, 0, false)}</dd><dt>${t("Top five trades' share of the profit before the test")}</dt><dd>${ch.top5_concentration_pre_test == null ? t("no profit to share") : pct(ch.top5_concentration_pre_test, 0, false)}</dd></dl></div>
      ${ch.subperiods?.length ? `<div><h4>${t("Periods before the test")}</h4><table class="tbl dense"><thead><tr><th>${t("Period")}</th><th class="r">${t("Return")}</th><th class="r">${t("Sharpe")}</th><th class="r">${t("Trades")}</th></tr></thead><tbody>
        ${ch.subperiods.map((s) => `<tr><td>${dateSpan(s.start, s.end)}</td><td class="r num ${signCls(s.total_return)}">${pct(s.total_return)}</td><td class="r num">${num(s.sharpe)}</td><td class="r num">${s.n_trades}</td></tr>`).join("")}</tbody></table></div>` : ""}</div>
      ${leak.notes?.length ? `<h4>${t("Data limitations and possible leakage")}</h4><ul class="notes secondary">${leak.notes.map((n) => `<li>${esc(known(n))}</li>`).join("")}</ul>` : ""}`, "test-details") : ""}
    ${judged && (!e.strategy || e.strategy.probe) ? `<div class="rejudge-box"><div><b>${t("Judge it again under today's gates")}</b> <p>${t("Checks the stored results against today's limits. No new backtest and no new look at the sealed test.")}</p></div>
      <button class="btn" data-rejudge="${e.id}">${t("Re-judge #{id}", { id: e.id })}</button></div>` : ""}
    ${canProbe ? `<div class="rejudge-box probe-box"><div><b>${t("Paper-trade it as a manual probe")}</b> <p>${t("A small, clearly labelled forward test with {share} of equity for {days} days, under the normal risk checks.", { share: pct(probe?.allocation_pct ?? 0.03, 0, false), days: probe?.lifetime_days ?? 14 })}
      ${made ? t("It made money on its sealed test.") : `<b>${t("It lost money on its sealed test, so expect the same unless conditions changed.")}</b>`}</p></div>
      <button class="btn ${made ? "primary" : ""}" data-probe="${e.id}" data-lost="${made ? 0 : 1}">${t("Start manual probe…")}</button></div>` : ""}`, `#experiment-${e.id}`);
  const details = $("#test-details"), el = $("#exp-chart");
  if (el) details.addEventListener("toggle", () => {
    if (!details.open || !el.isConnected || state.charts.exp) return;
    const chart = LightweightCharts.createChart(el, { ...themedChartOptions(), autoSize: true });
    const b = chart.addSeries(LightweightCharts.LineSeries, { color: cssVar("--series-2"), lineWidth: 1.5, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });
    const a = chart.addSeries(LightweightCharts.LineSeries, { color: cssVar("--text-primary"), lineWidth: 2, priceLineVisible: false });
    const toS = (c) => (c?.ts || []).map((tt, i) => ({ time: tt, value: c.v[i] })).filter((p, i, arr) => i === 0 || p.time > arr[i - 1].time);
    a.setData(toS(e.equity_curve.test)); b.setData(toS(e.equity_curve.test_benchmark)); chart.timeScale().fitContent();
    chart.subscribeCrosshairMove((p) => { const x = p?.time ? p.seriesData.get(a) : null, y = p?.time ? p.seriesData.get(b) : null;
      $("#exp-tip").textContent = x ? `${day(p.time)}  ${t("strategy {own}  benchmark {other}", { own: num(x.value, 3), other: y ? num(y.value, 3) : "–" })}` : ""; });
    state.charts.exp = { chart, theme: () => chart.applyOptions(themedChartOptions()) };
  });
}
const REVIEW = { review_continue: t("Kept as it is"), review_reduce: t("Allocation reduced"), review_increase: t("Allocation raised"), review_retire: t("Retired") };
export async function openStrategy(id) {
  const both = await drawerRecord(`/api/strategies/${encodeURIComponent(id)}`, `/api/trades?strategy_id=${encodeURIComponent(id)}`);
  if (!both) return;
  const [s, trades] = both, sp = s.spec || {}, live = s.live, test = s.expectations?.test, reviews = s.reviews || [];
  const beside = holdText(live.return, s.hold_return, s.probe), shownSymbols = s.symbols.filter((x) => x.qty || x.pending), rest = s.symbols.filter((x) => !shownSymbols.includes(x)).map((x) => x.symbol);
  const bp = (v) => v == null ? "–" : t("{n} bp", { n: num(v, 1) });
  drawer(t("Strategy {name}", { name: `${strategyName(s.name)} v${s.version}` }), `
    <div class="section drawer-lead"><div>${strategyStatus(s)}${s.probe ? PROBE_CHIP : ""} <span class="muted">${t("{market}, approved {when}, from {experiment}", { market: venueName(s.venue), when: dt(s.created_at), experiment: experimentLink(s.experiment_id) })}</span>
        ${s.status === "retired" ? `<p>${t("Ended {when}.", { when: dt(s.retired_at) })} ${retireReason(s.retire_reason)}</p>` : ""}</div>
      <div class="lead-buttons"><a class="btn small" href="#replay-${s.id}">${t("Replay live vs. backtest")}</a>${s.status === "retired" || !isOperator() ? "" : `<button type="button" class="btn small danger" data-retire="${s.id}">${t("Retire…")}</button>`}</div></div>
    <div class="section"><h3>${t("Forward paper performance")}</h3>${live.fills === 0 ? `<p>${t("No fills yet. The {value} allocation is a trading budget.", { value: money(s.allocation) })}</p>` : figures([
      [t("Paper return"), `<span class="${signCls(live.return)}">${pct(live.return)}</span>`, t("{n} days on {value}", { n: num(live.days_live, 0), value: money(s.allocation) })],
      [t("Realized"), money(live.realized, 2), plural(live.closed_trades, "1 closed trade", "{n} closed trades")], [t("Unrealized"), money(live.unrealized, 2)], [t("Fees"), money(live.fees, 2), plural(live.fills, "1 fill", "{n} fills")],
      [t("Avg slippage"), bp(live.avg_slippage_bps), t("spread {value}", { value: bp(live.avg_spread_bps) })]])}${beside ? `<p>${esc(beside)}</p>` : ""}</div>
    <div class="section"><h3>${shownSymbols.length ? t("Holding {n} of {total} symbols", { n: s.symbols.filter((x) => x.qty).length, total: s.symbols.length }) : t("Holding no symbol")}</h3>
      ${shownSymbols.length ? `<div class="sym-grid">${shownSymbols.map((x) => `<div class="sym ${x.qty ? "held" : ""}"><b>${esc(x.symbol)}</b>
        ${x.qty ? `<span>${t("{qty} at {price}, worth {value}", { qty: qty(x.qty), price: px(x.avg_cost), value: money(x.value) })}</span><span class="${signCls(x.unrealized)}">${money(x.unrealized, 2)}</span>` : ""}
        ${x.pending ? `<span class="sym-pend">${pendingText(x.pending)}</span>` : ""}</div>`).join("")}</div>` : ""}
      <p class="muted cell-sub">${rest.length ? `${t("Not held: {symbols}.", { symbols: esc(rest.join(", ")) })} ` : ""}${t("The rules are checked for every symbol on each 15-minute bar close.")}
        ${sp.direction ? `${esc(directionText(sp))}.` : t("It buys whichever symbols signal.")} ${t("Positions are sized from its {value} allocation.", { value: money(s.allocation) })}</p></div>
    <div class="section"><h3>${t("Intended and actual behavior")}</h3><div class="tbl-scroll"><table class="tbl dense behavior-tbl"><thead><tr><th scope="col"></th><th scope="col">${t("Intended")}</th><th scope="col">${t("Paper trading")}</th></tr></thead><tbody>
      ${behaviorRows(s.behavior, live).map(([what, plan, real]) => `<tr><th scope="row">${what}</th><td data-label="${t("Intended")}">${esc(plan)}</td><td data-label="${t("Paper trading")}">${esc(real)}</td></tr>`).join("")}</tbody></table></div></div>
    ${fold(t("Historical sealed test"), `${pct(test?.total_return)}${test?.n_trades == null ? "" : `, ${plural(test.n_trades, "1 trade", "{n} trades")}`}`, metricsTable([[t("Sealed test"), test, s.expectations?.windows?.test]], { cagr: showAnnualizedReturn(s.expectations?.windows?.test) }))}
    ${fold(t("Closed trades explained"), trades.length ? plural(live.closed_trades, "1 closed trade", "{n} closed trades") : t("none yet"), `<div id="trade-stories"></div>`)}
    ${fold(t("Reviews"), reviews.length ? t("latest {when}", { when: dt(reviews[0].ts) }) : t("none yet, one a day"), reviews.map((r) => `<div class="review"><b>${REVIEW[r.kind] ?? esc(cap(readable(r.kind)))}</b> <span class="muted">${dt(r.ts)}, ${authorLabel(r.author)}</span>
      <a href="#replay-${s.id}-${Math.floor(r.ts)}">${t("Replay to this review")}</a><div class="pre secondary">${rich(r.rationale)}</div>${technical([r.rationale])}</div>`).join(""))}
    ${debateHTML(s.debate)}
    ${fold(t("Thesis, exit plan and rules"), t("frozen at approval"), `<h4>${t("Thesis")}</h4><div class="pre">${rich(s.thesis)}</div><h4>${t("Exit plan")}</h4><div class="pre">${rich(s.exit_plan)}</div>
      <p><b>${t("When to drop it:")}</b> ${rich(invalidationText(s.invalidation))}</p>
      <h4>${t("Rules")}</h4><dl class="spec"><dt>${t("Entry")}</dt><dd>${sp.entry ? `<code>${esc(sp.entry)}</code>` : t("custom code")}</dd><dt>${t("Exit")}</dt><dd>${sp.exit ? `<code>${esc(sp.exit)}</code>` : t("custom code")}</dd><dt>${t("Parameters")}</dt><dd>${kv(sp.fixed_params)}</dd></dl>
      ${technical([s.thesis, s.exit_plan, s.invalidation?.conditions], [t("Name: {name}", { name: s.name }), t("Parameters: {values}", { values: JSON.stringify(sp.fixed_params ?? {}) }),
        ...s.symbols.map((x) => exactQty(t("Exact {symbol} quantity", { symbol: x.symbol }), x.qty))])}`)}`, `#strategy-${s.id}`);
  if (trades.length) pages($("#trade-stories"), trades, tradeStories, "stories");
  else $("#trade-stories").innerHTML = tradeStories(trades);
}
// The same reading of the drawdown limit as the server's (quantdesk/units.py): a fraction, never a percentage.
function invalidationText(inv = {}) {
  const raw = Math.abs(Number(inv?.max_live_drawdown_pct));
  const dd = Number.isFinite(raw) && raw > 0 ? (raw > 1 ? raw / 100 : raw) : null;
  return [dd && dd <= 1 ? t("retire at a {share} drawdown from its own peak", { share: pct(dd, 1, false) }) : t("no drawdown limit recorded"),
    inv?.review_after_days ? plural(inv.review_after_days, "review after 1 day", "review after {n} days") : null,
    inv?.min_trades_before_judging ? plural(inv.min_trades_before_judging, "judge after 1 trade", "judge after {n} trades") : null,
    inv?.conditions || null].filter(Boolean).join("; ");
}
const MATCH = { both: t("same"), pending: t("fill pending"), fill_differs: t("fill differs"), live_only: t("paper only"), shadow_only: t("backtest only") };
function replaySide({ shadow: s, live: l }) {
  const back = !s ? `<span class="muted">${t("no signal")}</span>` : s.fill ? t("{reason}; fills at the {when} open at {price}", { reason: reasonText(s.reason), when: dt(s.fill.ts), price: px(s.fill.px) })
    : s.skip ? t("{reason}; not filled ({why})", { reason: reasonText(s.reason), why: reasonText(s.skip) }) : s.executes ? reasonText(s.reason) : t("{reason}; the fill falls after the replay", { reason: reasonText(s.reason) });
  const paper = !l ? `<span class="muted">${t("no order")}</span>` : `<a href="#" data-order="${l.order_id}">${t("order #{id}", { id: l.order_id })}</a> ${l.fill
    ? `${t("{status} at {price}", { status: orderStatus(l.status), price: px(l.fill.px) })} <span class="muted">(${dt(l.fill.ts)}${l.fill.spread_bps != null ? `, ${t("spread {value}", { value: t("{n} bp", { n: num(l.fill.spread_bps, 1) }) })}` : ""})</span>`
    : `${orderStatus(l.status)}${l.status_note && l.status !== "filled" ? ` <span class="muted">${esc(known(readable(l.status_note)))}</span>` : ""}`}`;
  return { back, paper };
}
function firstDivergence(row, delay) {
  const { back, paper } = replaySide(row), codes = (values) => `<ul class="notes">${values.map((v) => `<li><code>${esc(v)}</code></li>`).join("")}</ul>`;
  return `<div class="section replay-first"><h3>${t("First difference: {side} {symbol}", { side: side(row.side), symbol: esc(row.symbol) })}</h3>
    <dl class="spec"><dt>${t("Signal bar")}</dt><dd>${row.bar == null ? "–" : dt(row.bar)}</dd>
      <dt>${t("Usable from")}</dt><dd>${row.usable_at ? dt(row.usable_at) : "–"} <span class="muted">${delay ? t("(bar close plus a {n} minute data delay)", { n: delay }) : t("(bar close)")}</span></dd>
      <dt>${t("Backtest expected")}</dt><dd>${back}</dd><dt>${t("Paper did")}</dt><dd>${paper}${row.live?.created_at ? ` <span class="muted">${t("decided {when}", { when: dt(row.live.created_at) })}</span>` : ""}</dd>
      ${row.live?.rule_values?.length ? `<dt>${t("Rule values paper saw")}</dt><dd>${codes(row.live.rule_values)}</dd>` : ""}
      ${row.rule_values_now?.length ? `<dt>${t("Same rule on today's data")}</dt><dd>${codes(row.rule_values_now)}</dd>` : ""}
      ${row.nearby_notes?.length ? `<dt>${t("Around that bar")}</dt><dd><ul class="notes">${row.nearby_notes.map((n) => `<li><span class="muted num">${esc(clock24(n.ts))} ${zone(n.ts)}</span> ${esc(readable(n.title))}</li>`).join("")}</ul></dd>` : ""}</dl>
    <p class="muted cell-sub">${row.match === "fill_differs" ? t("Both sides signalled on this bar; only one filled. Paper's order status says why (risk engine, expiry, liquidity).")
      : t("Different rule values on the same bar mean the stored bar changed after paper acted (late or revised data). The same values with no order point at timing: a restart, a data wait or the risk engine.")}</p></div>`;
}
// `until`: replay only what was known then (a review's timestamp), so later trades don't blur it.
export async function openReplay(id, until) {
  const r = await drawerRecord(`/api/strategies/${encodeURIComponent(id)}/replay${until ? `?until=${encodeURIComponent(until)}` : ""}`);
  if (!r) return;
  const st = r.strategy, sm = r.summary || {}, rows = r.rows || [], name = `${strategyName(st.name)} v${st.version}`, delay = Math.round((r.timing?.data_delay_seconds || 0) / 60);
  const pending = sm.pending ? ` ${plural(sm.pending, "1 fill is still pending.", "{n} fills are still pending.")}` : "", about = { n: num(r.span?.bars ?? 0, 0), when: dt(r.span?.start), delay };
  drawer(t("Replay: {name}", { name }), `
    <div class="section drawer-lead"><p class="secondary">${delay ? t("{n} bars since {when}. The backtest replays the frozen rules on today's stored bars with modelled costs. Each signal fills at the first bar open once its bar was usable (its close plus {delay} minutes).", about)
        : t("{n} bars since {when}. The backtest replays the frozen rules on today's stored bars with modelled costs. Each signal fills at the first bar open once its bar was usable (its close).", about)}
      ${r.span?.until ? `<b class="replay-until">${t("Replayed up to {when}, as a review then saw it.", { when: dt(r.span.until) })}</b> <a href="#replay-${st.id}">${t("Replay to now")}</a>` : ""}</p>
      <div class="lead-buttons"><a class="btn small" href="#" data-strat="${st.id}">${t("Strategy record")}</a></div></div>
    <div class="section">${figures([[t("Same signal and fill"), num(sm.matched ?? 0, 0)], [t("Fill pending"), num(sm.pending ?? 0, 0)], [t("Fill differs"), num(sm.fill_differs ?? 0, 0)], [t("Paper only"), num(sm.live_only ?? 0, 0)],
      [t("Backtest only"), num(sm.shadow_only ?? 0, 0)], [t("Backtest trades"), num(sm.shadow_trades ?? 0, 0), sm.shadow_return == null ? "" : pct(sm.shadow_return)]])}</div>
    ${r.first_divergence != null ? firstDivergence(rows[r.first_divergence], delay) : `<div class="section"><p>${!rows.length ? t("No signals yet on either side.")
      : r.span?.until ? `${t("Paper trading and the backtest signalled and filled the same way on every bar up to then.")}${pending}` : `${t("Paper trading and the backtest signalled and filled the same way on every bar so far.")}${pending}`}</p></div>`}
    ${rows.length ? `<div class="section"><h3>${t("Every decision")}</h3><div class="tbl-scroll"><table class="tbl dense replay-tbl"><thead><tr><th scope="col">${t("Signal bar")}</th><th scope="col">${t("Symbol")}</th><th scope="col">${t("Side")}</th><th scope="col">${t("Backtest")}</th><th scope="col">${t("Paper")}</th><th scope="col">${t("Match")}</th></tr></thead><tbody></tbody></table></div></div>` : ""}`,
    `#replay-${st.id}${until ? `-${Math.floor(until)}` : ""}`);
  if (rows.length) pages($(".replay-tbl tbody"), rows, (some) => some.map((x) => { const { back, paper } = replaySide(x); return `<tr class="${["both", "pending"].includes(x.match) ? "" : "diverged"}">
    <td class="num">${x.bar == null ? `<span class="muted">${reasonText(x.live?.reason || "")}</span>` : dt(x.bar)}</td><td>${esc(x.symbol)}</td><td>${side(x.side)}</td><td>${back}</td><td>${paper}</td>
    <td><span class="match-${esc(x.match)}">${MATCH[x.match] ?? esc(x.match)}</span></td></tr>`; }).join(""), "decisions");
}
export async function openOrder(id) {
  const o = await drawerRecord(`/api/orders/${encodeURIComponent(id)}`);
  if (!o) return;
  const fills = o.fills, checks = o.risk_check?.checks || [], missed = checks.filter((c) => !c.pass), passed = checks.filter((c) => c.pass), note = o.risk_check?.reason || o.status_note;
  const risk = (rows) => `<div class="gate-list">${rows.map((c) => `<div class="gate ${c.pass ? "pass" : "fail"}"><span class="mark">${c.pass ? MARK.pass : MARK.fail}</span><div><b>${esc(cap(known(readable(c.check))))}</b> <span class="muted">${esc(known(readable(c.detail)))}</span></div></div>`).join("")}</div>`;
  drawer(t("Order #{id}: {side} {symbol}", { id: o.id, side: sideName(o.side), symbol: o.symbol }), `
    <div class="section"><span class="status ${esc(o.status)}">${orderStatus(o.status)}</span> <span class="muted">${o.origin === "operator" ? t("sent by the operator") : o.origin === "agent" ? t("sent by the desk") : esc(o.origin)}, ${esc(o.client_order_id)}</span></div>
    <div class="section">${figures([[t("Quantity"), qty(o.qty)], [t("Filled"), qty(o.filled_qty)], [t("Average price"), px(o.avg_price)], [t("Fees"), money(o.fees, 2)]])}
      ${o.sizing ? `<p>${rich(sizingText(o.sizing, o.side === "short"))}</p>` : ""}${o.eligible_at ? `<p class="muted cell-sub">${t("Could fill from {from} until {until}.", { from: dt(o.eligible_at), until: dt(o.expires_at) })}</p>` : ""}</div>
    <div class="section"><h3>${t("Why (written {when}, before any fill)", { when: dt(o.created_at) })}</h3><div class="pre">${rich(o.rationale)}</div></div>
    ${fills.length ? `<div class="section"><h3>${t("Fills")}</h3><div class="tbl-scroll"><table class="tbl dense"><thead><tr><th>${t("Time")}</th><th class="r">${t("Quantity")}</th><th class="r">${t("Price")}</th><th class="r">${t("Bid / ask")}</th><th class="r">${t("Impact")}</th><th class="r">${t("Fee")}</th><th>${t("Price basis")}</th></tr></thead><tbody>
      ${fills.map((f) => `<tr><td>${dt(f.ts)}</td><td class="r num">${qty(f.qty)}</td><td class="r num">${px(f.price)}</td><td class="r num">${px(f.ref_bid)} / ${px(f.ref_ask)}</td><td class="r num">${t("{n} bp", { n: num(f.slippage_bps, 1) })}</td><td class="r num">${money(f.fee, 2)}</td><td>${f.price_basis ? esc(readable(f.price_basis)) : "–"}</td></tr>`).join("")}</tbody></table></div></div>` : ""}
    ${checks.length || note ? `<div class="section"><h3>${t("Risk engine")}</h3>${note ? `<p class="secondary">${esc(known(readable(note)))}</p>` : ""}${missed.length ? risk(missed) : ""}</div>` : ""}
    ${passed.length ? fold(plural(passed.length, "1 passed check", "{n} passed checks"), "", risk(passed)) : ""}
    ${technical([o.rationale, note, ...checks.map((c) => `${c.check}: ${c.detail}`), ...fills.map((f) => f.price_basis)],
      [exactQty(t("Exact quantity"), o.qty), exactQty(t("Exact filled quantity"), o.filled_qty), ...fills.map((f) => exactQty(t("Exact fill quantity"), f.qty))])}`, `#order-${o.id}`);
}
// The same words as in the table of calls (system.mjs).
const CALL_PURPOSE = { hypothesis: t("new idea"), hypothesis_repair: t("idea, second try"), decision: t("decision"), review: t("review"), question: t("question"), summary: t("summary") };
const CALL_STATUS = { ok: t("ok"), pending: t("waiting"), error: t("error"), refused: t("refused"), truncated: t("cut short"), invalid_json: t("unreadable answer"), retry: t("tried again") };
export async function openLLM(id) {
  if (!isOperator()) return;
  const c = await drawerRecord(`/api/llm_calls/${encodeURIComponent(id)}`);
  if (!c) return;
  const asked = c.request?.user || "", answered = c.response || "", size = (text) => t("{n} characters", { n: num(text.length, 0) });
  drawer(t("AI call #{id}: {purpose}", { id: c.id, purpose: CALL_PURPOSE[c.purpose] ?? c.purpose }), `<div class="section secondary">${esc(c.served_model || c.model)}, ${dt(c.ts)}, ${t("{in} tokens in ({cached} cached), {out} out", { in: num(c.input_tokens, 0), cached: num(c.cache_read_tokens, 0), out: num(c.output_tokens, 0) })}, ${money(c.cost_usd, 4)}, ${esc(CALL_STATUS[c.status] ?? c.status)} ${esc(c.error || "")}</div>
    ${fold(t("Inputs given to the model"), size(asked), `<pre class="pre">${esc(asked)}</pre>`)}
    <div class="section"><h3>${t("Response")}</h3><pre class="pre">${esc(answered)}</pre></div>`, `#llm-${c.id}`);
}
document.addEventListener("click", async (e) => {
  const pr = e.target.closest("[data-probe]");
  if (pr) {
    e.preventDefault(); e.stopPropagation();
    const probe = state.s?.pipeline?.probe || {}, id = pr.dataset.probe, cand = (state.s?.pipeline?.candidates || []).find((c) => String(c.id) === id);
    const lost = cand ? cand.test_return <= 0 : pr.dataset.lost === "1";
    if (!(await confirmDialog({ title: t("Paper-trade #{id} as a manual probe?", { id }), confirm: t("Start probe"),
      body: `<ul class="confirm-list"><li>${t("Allocates {share} of equity for {days} days, with the frozen rules and the normal risk checks.", { share: pct(probe.allocation_pct ?? 0.03, 0, false), days: probe.lifetime_days ?? 14 })}</li>
        ${lost ? `<li><b>${t("It lost money on its sealed test, so expect the same unless conditions changed.")}</b></li>` : ""}
        <li>${t("A probe collects a forward paper record. It is not evidence of an edge.")}</li></ul>` }))) return;
    pr.disabled = true;
    try {
      await api(`/api/control/probe_${id}`, { method: "POST" });
      toast(t("Starting probe for #{id}", { id }), { tone: "good", detail: t("The worker starts it within about 15 seconds; it trades from the next bar close.") });
      if (closeDrawer) closeDrawer();
      setTimeout(refresh, 16000);
    } catch (err) { fail(err); pr.disabled = false; }
    return;
  }
  const rj = e.target.closest("[data-rejudge]");
  if (rj) {
    const id = rj.dataset.rejudge;
    if (!(await confirmDialog({ title: t("Re-judge experiment #{id}?", { id }), confirm: t("Re-judge"),
      body: `<p>${t("Only the gate check and the decision run again, under today's limits. No new backtest and no new look at the sealed test.")}</p>
        <p>${t("It is refused if any limit is looser than when this experiment first ran, because that would pick the bar after seeing the score. If every gate passes, the analyst makes a fresh decision.")}</p>` }))) return;
    rj.disabled = true;
    try {
      await api(`/api/control/rejudge_${id}`, { method: "POST" });
      toast(t("Re-judging experiment #{id}", { id }), { tone: "good", detail: t("Starts within about 15 seconds. You'll get a notification with the decision; if it is refused, the journal says why.") });
      if (closeDrawer) closeDrawer();
    } catch (err) { fail(err); rj.disabled = false; }
    return;
  }
  const ret = e.target.closest("[data-retire]");
  if (ret) {
    if (await confirmDialog({ title: t("Retire this strategy?"), tone: "danger", confirm: t("Retire and close positions"),
      body: `<p>${t("Cancels its queued entries and sells its holdings at the next usable quotes. A retired strategy never trades again.")}</p>` })) {
      try { await api(`/api/strategies/${ret.dataset.retire}/retire`, { method: "POST" }); toast(t("Strategy retired"), { detail: t("Its positions are being closed.") }); closeDrawer?.(); renderTab(); refresh(); }
      catch (err) { fail(err); }
    }
    return;
  }
  const a = e.target.closest("[data-exp],[data-strat],[data-order],[data-llm]");
  if (!a || a.closest("#tab-body [data-llm]") && !a.matches("a")) return;
  if (a.dataset.exp) { e.preventDefault(); openExperiment(a.dataset.exp).catch(fail); }
  else if (a.dataset.strat) { e.preventDefault(); openStrategy(a.dataset.strat).catch(fail); }
  else if (a.dataset.order) { e.preventDefault(); openOrder(a.dataset.order).catch(fail); }
  else if (a.dataset.llm && a.matches("a")) { e.preventDefault(); openLLM(a.dataset.llm).catch(fail); }
});
