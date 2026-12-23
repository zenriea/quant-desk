// Why the desk is or is not trading.
import { checkinSummary, formatMoney as money, gateCount, gateLabel, holdoutLabel, journalPresentation, LEAGUE_DAYS, leagueRows,
  readable, strategyName, tradingVerdict } from "../ui-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { ago, day, dt, esc, kv, num, pct, pp, rich, signCls } from "../core/format.mjs";
import { spark } from "../components/ui.mjs";
import { actionTime } from "./overview.mjs";

// Keep native disclosures mounted. Skip unchanged sections so a storage update
// doesn't disturb text selection or keyboard focus on a candidate or gate.
const pipelineMarkup = new WeakMap();
export function updatePipelineSection(selector, html) {
  const section = $(selector);
  // A submitted manual probe temporarily disables its button until refresh.
  if (pipelineMarkup.get(section) === html && !section.querySelector("[data-probe]:disabled")) return;
  section.innerHTML = html;
  pipelineMarkup.set(section, html);
}

const RIVAL_STYLE = {
  "Equal weight": "Holds everything in equal parts", "20-day trend": "Holds what is above its 20-day average",
  "Weekly momentum": "Holds the 5 biggest 20-day risers", "Dip buyer": "Buys sharp drops, sells the recovery",
  "Breakout chaser": "Buys new 20-day highs, sells 10-day lows", "Low volatility": "Holds the 5 calmest symbols",
};
function forwardTables(s) {
  const { sleeves = [], baselines = [] } = s.pipeline.forward || {};
  const table = (caption, heads, rows) => `<div class="tbl-scroll"><table class="tbl forward-tbl"><caption>${caption}</caption>
    <thead><tr>${heads.map((h, i) => `<th scope="col"${i > 1 ? ' class="r"' : ""}>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  const row = (name, sub, curve, label, cells) => `<tr><th scope="row">${name}<div class="muted cell-sub">${sub}</div></th>
    <td>${spark(curve || [], `${label}: return since the start`)}</td>${cells.map((c) => `<td class="r num">${c}</td>`).join("")}</tr>`;
  const ret = (v) => `<span class="${signCls(v)}">${pct(v)}</span>`;
  const league = leagueRows(baselines, s.account, state.equityRows, s.now);
  const desk = league.find((b) => b.desk), ranked = league.filter((b) => b.rank).length;
  const why = !desk.invested ? "your desk has not invested yet" : desk.excess == null ? "no benchmark to compare your desk with" : desk.days < LEAGUE_DAYS ? `your desk is ranked after ${LEAGUE_DAYS} days` : "nothing to rank your desk against yet";
  const heads = ["Name", "Since start", "Period", "Exposure", "Return", "Vs. benchmark", "Worst drawdown", "Costs", "Closed trades"];
  const share = (v) => v == null ? "–" : pct(v, v < 0.1 ? 1 : 0, false), life = (b) => b.days >= 1 ? `${Math.floor(b.days)} d` : "under 1 d";
  const books = (rows) => rows.map((b) => { const place = b.rank ? `${b.rank}. ` : "";
    return b.desk ? row(`${place}<b>Your desk</b>`, `The AI analyst's account${s.account.idle.pnl ? ", without idle cash in QQQ" : ""}${b.started ? ` · since ${day(b.started)}` : ""}`, b.curve, b.name,
      [life(b), share(b.exposure), ret(b.total_return), b.excess == null ? "–" : pp(b.excess), pct(b.drawdown), "–", "–"])
      : row(`${place}${esc(b.name)}`, `${esc(RIVAL_STYLE[b.name] || "")}<br>${esc(b.venue)} · ${b.symbols.length} symbols${b.speculative?.length ? ` (${b.speculative.length} speculative)` : ""} · since ${day(b.started)}`,
        b.curve, `${b.venue} ${b.name}`, [life(b), share(b.exposure), ret(b.total_return), pp(b.excess), pct(b.drawdown), money(b.fees + b.slippage), b.completed]); });
  const cash = league.filter((b) => !b.invested);
  return { rank: !baselines.length ? "not started" : desk.rank ? `your desk is ${desk.rank} of ${ranked}` : why,
    sleeves: sleeves.length ? table("Strategies and probes", ["Name", "Since start", "Return", "P&amp;L"], sleeves.map((b) => row(
      `<a href="#" data-strat="${b.id}">${esc(strategyName(b.name))}</a>`, `${b.probe ? "Probe" : "Validated"} · ${esc(b.venue)} · since ${dt(b.started_at)}`,
      b.curve, strategyName(b.name), b.unit_return == null ? ["waiting", "–"] : [ret(b.unit_return), money(b.pnl)]))) : `<p class="muted">No strategy or probe has started yet.</p>`,
    league: baselines.length ? `<p class="secondary section-lead">Return minus each book's own benchmark over its own period. Periods and exposure differ, so read them together. A book is ranked once it has ${LEAGUE_DAYS} days of records and has invested.</p>
      ${cash.length < league.length ? table("Benchmark comparisons", heads, books(league.filter((b) => b.invested))) : ""}
      ${cash.length ? table("Not invested yet, so nothing to compare", heads, books(cash)) : ""}` : `<p class="muted">The comparison books start with the next market update.</p>` };
}

function marketAdmission(venue, d) {
  const failures = Object.entries(d.failures);
  return `<section>
    <h3>${esc(venue)}</h3>
    <p>${d.proposals}&nbsp;proposed · ${d.tested}&nbsp;tested · ${d.waiting}&nbsp;waiting<br>
      ${d.funded}&nbsp;funded · ${d.ordered}&nbsp;ordered · ${d.filled}&nbsp;filled</p>
    ${failures.length ? `<table>
      <caption class="sr-only">${esc(venue)} admission checks</caption>
      <thead><tr><th scope="col">Gate</th><th scope="col">Failures</th><th scope="col">Sole blockers</th></tr></thead>
      <tbody>${failures.map(([key, n]) => `<tr><th scope="row">${esc(gateLabel(key))}</th>
        <td class="num">${n}</td><td class="num">${d.sole_blockers[key] || 0}</td></tr>`).join("")}</tbody>
    </table>` : `<p class="muted">No gate failures recorded.</p>`}
    <p><b>Probe blockers</b> · ${Object.entries(d.probe_blockers).map(([k,n]) => esc(k)+" ("+n+")").join(" · ") || "none"}</p>
  </section>`;
}

export function renderPipeline(s) {
  const p = s.pipeline;
  if (!p) return;
  const v = tradingVerdict(s);
  const L = p.live;
  const unalloc = p.passed_unallocated ?? 0;
  const research = [
    ["Tested", p.finished, `${p.experiments} started`],
    ["Profitable on test", p.profitable, "net of costs"],
    ["Passed gates", p.passed, unalloc ? `${unalloc} not allocated` : p.passed ? "all allocated" : "none this week"],
  ];
  const trading = [
    ["Strategies", L.strategies, L.strategies ? (L.funded != null && L.approved != null && L.funded < L.approved - 1
      ? `${money(L.funded)} of ${money(L.approved)}` : `${money(L.funded ?? 0)} funded`) : "none live"],
    ["Probes", L.probes, L.probes ? `${money(L.probe_funded ?? 0)} on trial` : "none running"],
    ["Positions", s.positions.filter((x) => !x.idle).length, s.open_orders.length ? `${s.open_orders.length} order${s.open_orders.length > 1 ? "s" : ""} pending` : "open now"],
  ];
  const funnel = (title, steps, goal) => `<section class="funnel-group" aria-label="${esc(title)}"><h3 class="funnel-h">${esc(title)}</h3>
    <ol class="funnel${goal ? " flat" : ""}">${steps.map(([label, n, sub], i) => `<li class="${n > 0 ? "has" : ""}${goal && i === steps.length - 1 && n > 0 ? " goal" : ""}">
      <span class="funnel-n num">${n}</span><span class="funnel-label">${label}</span><small title="${esc(sub)}">${esc(sub)}</small></li>`).join("")}</ol></section>`;
  const maxFail = Math.max(1, ...p.gate_failures.map((g) => g.n));
  const probe = p.probe;
  const activeProbes = s.strategies.filter((strategy) => strategy.probe);
  const review = p.review_candidates ?? p.candidates.filter((c) => !c.operator_blocker);
  renderCheckin(s, v);
  updatePipelineSection("#pipeline-totals", `
    <div class="funnels">${funnel(`Research · last ${p.window_days} days`, research)}${funnel("Trading · now", trading, true)}</div>
    <p class="muted">SQLite ${num((s.storage?.database_bytes || 0)/1048576,1)} MiB · WAL ${num((s.storage?.wal_bytes || 0)/1048576,1)} MiB
      · Off-platform backups ${s.backups?.enabled ? esc(s.backups.result || "scheduled") : "disabled"}
      ${s.backups?.last_verified ? " · last verified " + dt(s.backups.last_verified) : ""}</p>`);
  const forward = forwardTables(s);
  updatePipelineSection("#pipeline-forward", `<p class="muted">Each series starts on its own date.</p>${forward.sleeves}`);
  $("#league-rank").textContent = forward.rank;
  updatePipelineSection("#pipeline-league", `
      <p class="muted">Each rival follows one fixed rule with its own simulated $100,000 and a symbol list frozen at its start. Rivals use no AI and never touch your account.
        Books start on different days, so the ranking uses “Vs. benchmark”: a book's return minus its own benchmark's since it started.</p>
      ${forward.league}`);
  $("#pipeline-days").textContent = p.window_days;
  updatePipelineSection("#pipeline-admission", `
      <p>A sole blocker is the only gate an experiment failed.</p>
      <div class="admission-markets">${Object.entries(p.venues || {}).map(([venue, d]) => marketAdmission(venue, d)).join("")}</div>
      <p class="muted">Top five wins divided by net closed profit can exceed 100%. Concentration is informational for probes.</p>
      ${p.candidates.map(c => `<p><a href="#" data-exp="${c.id}">Experiment #${c.id}</a> · execution ${esc(String(c.execution_version || "legacy"))} · ${c.deployment ?
        money(c.deployment.capital) + " replay · " + (c.deployment.reason ? esc(c.deployment.reason) :
        c.deployment.entries + " entries · exposure " + pct(c.deployment.exposure) + " · net " + pct(c.deployment.metrics.total_return)) +
        " · skips " + kv(c.deployment.skips) : "size unchecked"}</p>`).join("")}`);
  updatePipelineSection("#pipeline-body .pipeline-grid", `
      <div><h3>Active paper probes</h3>
        ${activeProbes.length ? `<ul class="cands">${activeProbes.map((s) => `<li><div class="cand-main">
          <a href="#" data-strat="${s.id}">${esc(strategyName(s.name))}</a>
          <small>${esc(s.venue)} · Forward paper test · ${esc(s.status)}</small></div></li>`).join("")}</ul>`
          : `<p class="muted">No paper probes running.</p>`}
        <h3>Candidates for review</h3>
        ${review.length ? `<ul class="cands review-candidates">${review.map((c) => `<li>
          <div class="cand-main"><a href="#" data-exp="${c.id}">#${c.id} ${esc(c.title)}</a>
            <small>${esc(c.venue)} · Sharpe ${num(c.sharpe)} · ${c.trades ?? "–"} trades · gates ${gateCount(c.n_checks, c.failed.length)}${c.passed && !c.allocated ? " · not allocated" : ""}</small></div>
           <div class="cand-result"><span class="cand-ret num ${signCls(c.test_return)}">Historical ${pct(c.test_return, 1)}</span>
            <small>${holdoutLabel(c.holdout_reuse_count, c.deflation_window_days, c.holdout_reuse_lifetime)}</small></div>
           ${c.failed.length ? `<span class="muted cand-gates">Failed: ${c.failed.map((g) => esc(gateLabel(g))).join(", ")}</span>` : ""}
           ${c.operator_blocker ? `<span class="muted cand-action">${esc(c.operator_blocker)}</span>` : !isOperator() ? "" :
             `<button class="btn small cand-action ${c.test_return > 0 && !c.probe_blocker ? "primary" : ""}" data-probe="${c.id}" title="${esc(c.probe_blocker ? "Automatic probe skipped: " + c.probe_blocker : "Start a manual probe now with a small paper allocation")}">Start manual probe…</button>`}</li>`).join("")}</ul>`
          : `<p class="muted">No recent experiments are available for a new manual probe.</p>`}</div>
      <div><h3>What blocks ideas</h3>
        ${p.gate_failures.length ? `<ul class="bars">${p.gate_failures.slice(0, 6).map((g) => `<li><span>${g.latest ? `<a href="#" data-exp="${g.latest}" title="Open the latest experiment that failed this gate (#${g.latest})">${esc(gateLabel(g.gate))}</a>` : esc(gateLabel(g.gate))}</span>
          <span class="bar" aria-hidden="true"><i style="width:${(g.n / maxFail * 100).toFixed(0)}%"></i></span><span class="num">${g.n}<span class="sr-only"> experiments</span></span></li>`).join("")}</ul>`
          : `<p class="muted">No gate failures recorded.</p>`}
        <p class="probe-rule">${probe.enabled ? `<b>Automatic probes on.</b> An idea with at least ${probe.min_test_trades} closed trades and ${probe.min_test_return <= 0 ? "a positive sealed-test return" : `a sealed-test return above ${pct(probe.min_test_return)}`} may get ${pct(probe.allocation_pct, 0, false)} of equity for up to ${probe.lifetime_days} days (max ${probe.max_active} at once, ${probe.per_venue_per_day} per market per day).`
          : `<b>Automatic probes off.</b> Eligible experiments can still be started manually.`}${isOperator() ? ` <a href="#limits" data-nav="system">Change</a>` : ""}</p></div>
    `);
  $("#pipeline-body").classList.remove("hidden");
}
// Phone check-in: is it trading, why, what happened last, what happens next. Shown above the KPIs on narrow screens.
export function renderCheckin(s = state.s, v = s && tradingVerdict(s)) {
  if (!s) return;
  const last = state.journal.find((j) => j.kind !== "system");  // a restart is not news about the desk's work
  const { text, next, nextLabel } = checkinSummary(s, v);
  $("#checkin").className = `checkin ${esc(v.tone)}`;
  $("#checkin").innerHTML = `<div class="verdict ${esc(v.tone)}"><span class="verdict-dot" aria-hidden="true"></span><p>${esc(readable(text))}</p></div>
    <dl class="checkin-rows">
      ${last ? `<div><dt>Latest</dt><dd><a href="#journal" data-nav="journal">${rich(journalPresentation(last).title)}</a> <span class="muted num">${ago(last.ts)}</span></dd></div>` : ""}
      ${v.exp ? `<div><dt>Evidence</dt><dd><a href="#" data-exp="${esc(v.exp)}">Experiment #${esc(v.exp)}</a>${v.gates?.length ?
        ` <span class="muted">· failed ${v.gates.map((g) => esc(gateLabel(g))).join(", ")}</span>` : ""}</dd></div>` : ""}
      ${next ? `<div><dt>${esc(nextLabel)}</dt><dd>${esc(readable(next.what))} ${actionTime(next)}</dd></div>` : ""}
    </dl>`;
}
