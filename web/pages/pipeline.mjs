// Why the desk is or is not trading.
import { checkinSummary, dateFormat, formatMoney as money, gateCount, gateLabel, holdoutLabel, journalPresentation, LEAGUE_DAYS, leagueRows,
  readable, strategyName, tradingVerdict } from "../ui-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { ago, day, dt, esc, kv, num, pct, pp, rich, signCls, venueName } from "../core/format.mjs";
import { known, plural, t } from "../core/i18n.mjs";
import { moreButton, spark } from "../components/ui.mjs";
import { actionTime } from "./overview.mjs";
import { focusRow, redraw } from "./records.mjs";

// Used by every part that is drawn again with each refresh. Keep native disclosures mounted. Skip unchanged sections so a storage update
// doesn't disturb text selection or keyboard focus on a candidate or gate.
const pipelineMarkup = new WeakMap();
export function updatePipelineSection(selector, html) {
  const section = $(selector);
  // A submitted manual probe temporarily disables its button until refresh.
  if (pipelineMarkup.get(section) === html && !section.querySelector("[data-probe]:disabled")) return;
  redraw(section, html);
  pipelineMarkup.set(section, html);
}

// What each rival is called and the one rule it follows. The records keep the English name.
export const RIVAL = {
  "Equal weight": [t("Equal weight"), t("Holds everything in equal parts.")], "20-day trend": [t("20-day trend"), t("Holds what is above its 20-day average.")],
  "Weekly momentum": [t("Weekly momentum"), t("Holds the 5 biggest 20-day risers.")], "Dip buyer": [t("Dip buyer"), t("Buys sharp drops and sells the recovery.")],
  "Breakout chaser": [t("Breakout chaser"), t("Buys new 20-day highs and sells 10-day lows.")], "Low volatility": [t("Low volatility"), t("Holds the 5 calmest symbols.")],
};
// How many rows show at first; the button under a list shows the rest.
const shown = { sleeves: 6, league: 8, waiting: 3 }, openBooks = new Set();
const ret = (v) => `<span class="${signCls(v)}">${pct(v)}</span>`;
const shortDay = (ts) => dateFormat({ month: "short", day: "numeric" }).format(ts * 1000);
const table = (id, caption, heads, rows) => `<table class="tbl score-tbl"><caption>${caption}</caption><thead><tr>${heads.map(([text, name = ""]) => `<th scope="col" class="${name}">${text}</th>`).join("")}</tr></thead><tbody id="${id}-rows">${rows.join("")}</tbody></table>`;
const chart = (curve, name) => `<td class="line">${spark(curve || [], t("{name}: return since the start", { name }))}</td>`;
function sleeves(s) {
  const all = s.pipeline.forward?.sleeves || [];
  if (!all.length) return `<p class="muted">${t("No strategy or probe has started yet.")}</p>`;
  const rows = all.slice(0, shown.sleeves).map((b) => { const name = strategyName(b.name);
    return `<tr><th scope="row"><a class="two-lines" href="#" data-strat="${b.id}">${esc(name)}</a><div class="cell-sub">${b.probe ? `<span class="probe-chip">${t("Probe")}</span>` : `<span class="strategy-chip">${t("Strategy")}</span>`}
      <span class="muted">${t("{market}, since {day}", { market: venueName(b.venue), day: shortDay(b.started_at) })}</span></div></th>${chart(b.curve, name)}
      <td class="r num">${b.unit_return == null ? t("waiting") : ret(b.unit_return)}</td><td class="r num">${b.unit_return == null ? "–" : money(b.pnl)}</td></tr>`; });
  return `${table("sleeves", t("Strategies and probes"), [[t("Name")], [t("Since start"), "line"], [t("Return"), "r"], [t("Profit or loss"), "r"]], rows)}
    ${moreButton("sleeves", Math.min(shown.sleeves, all.length), all.length, all.length)}`;
}
function league(s) {
  const rivals = s.pipeline.forward?.baselines || [], books = leagueRows(rivals, s.account, state.equityRows, s.now);
  const desk = books.find((b) => b.desk), ranked = books.filter((b) => b.rank).length, invested = books.filter((b) => b.invested), waiting = books.filter((b) => !b.invested);
  const rank = !rivals.length ? t("not started") : desk.rank ? t("your desk is {rank} of {n}", { rank: desk.rank, n: ranked }) : !desk.invested ? t("your desk has not invested yet")
    : desk.excess == null ? t("no benchmark to compare your desk with") : desk.days < LEAGUE_DAYS ? t("your desk is ranked after {n} days", { n: LEAGUE_DAYS }) : t("nothing to rank your desk against yet");
  if (!rivals.length) return { rank, html: `<p class="muted">${t("The comparison books start with the next market update.")}</p>` };
  const share = (v) => v == null ? "–" : pct(v, v < 0.1 ? 1 : 0, false);
  const row = (b) => {
    const key = b.desk ? "desk" : `${b.venue}:${b.name}`, isOpen = openBooks.has(key), [name, rule] = b.desk ? [b.name, s.account.idle.pnl ? t("The AI analyst's account, without idle cash in QQQ.") : t("The AI analyst's account.")] : RIVAL[b.name] || [b.name, ""];
    const facts = [[t("Period"), b.days >= 1 ? t("{n}d", { n: Math.floor(b.days) }) : t("under 1 day")], [t("Exposure"), share(b.exposure)], [t("Worst drawdown"), pct(b.drawdown)],
      [t("Costs"), b.desk ? "–" : money(b.fees + b.slippage)], [t("Closed trades"), b.desk ? "–" : b.completed]];
    const about = [esc(rule), b.symbols && plural(b.symbols.length, "1 symbol", "{n} symbols") + (b.speculative?.length ? ` (${t("{n} of them speculative", { n: b.speculative.length })})` : "") + ".", b.started && t("Started {day}.", { day: day(b.started) })].filter(Boolean).join(" ");
    return `<tr class="clickable${b.desk ? " desk-book" : ""}" data-book="${esc(key)}"><th scope="row"><div><button type="button" class="row-toggle" data-book-toggle="${esc(key)}" aria-expanded="${isOpen}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg><span>${b.rank ? `${b.rank}. ` : ""}${esc(name)}</span></button>
      ${b.desk ? "" : `<span class="muted cell-sub">${venueName(b.venue)}</span>`}</div></th>${b.invested ? `${chart(b.curve, b.desk ? name : `${venueName(b.venue)} ${name}`)}<td class="r num">${ret(b.total_return)}</td><td class="r num">${b.excess == null ? "–" : pp(b.excess)}</td>
      ${facts.map(([, value]) => `<td class="r num more-col">${value}</td>`).join("")}` : `<td class="r muted">${b.started ? day(b.started) : "–"}</td>`}</tr>
      ${isOpen ? `<tr class="detail-row"><td colspan="9"><p>${about}</p>${b.invested ? `<dl class="book-facts">${facts.map(([label, value]) => `<div><dt>${label}</dt><dd class="num">${value}</dd></div>`).join("")}</dl>` : ""}</td></tr>` : ""}`;
  };
  return { rank, html: `${invested.length ? `${table("league", t("Compared with their benchmarks"), [[t("Name")], [t("Since start"), "line"], [t("Return"), "r"], [t("Vs. benchmark"), "r"], ...[t("Period"), t("Exposure"), t("Worst drawdown"), t("Costs"), t("Closed trades")].map((text) => [text, "r more-col"])], invested.filter((b, i) => i < shown.league || b.desk).map(row))}${moreButton("league", Math.min(shown.league, invested.length), invested.length, invested.length)}` : ""}
    ${waiting.length ? `${table("waiting", t("Not invested yet, so nothing to compare"), [[t("Name")], [t("Started"), "r"]], waiting.slice(0, shown.waiting).map(row))}${moreButton("waiting", Math.min(shown.waiting, waiting.length), waiting.length, waiting.length)}` : ""}
    <details class="gate-more" id="league-how"><summary id="league-how-toggle">${t("How the ranking works")}</summary>
      <p>${t("Each rival follows one fixed rule with its own simulated $100,000 and a list of symbols frozen at its start. Rivals use no AI and never touch your account.")}</p>
      <p>${t("Books start on different days, so the ranking uses a book's return minus the return of its own benchmark over the same time. A book is ranked once it has {n} days of records and has invested. Periods and exposure differ, so read them together.", { n: LEAGUE_DAYS })}</p></details>` };
}
document.addEventListener("click", (e) => {
  const key = !e.target.closest("a, .detail-row") && e.target.closest("[data-book]")?.dataset.book, name = e.target.closest("[data-more='sleeves'], [data-more='league'], [data-more='waiting']")?.dataset.more;
  if (!key && !name) return;
  if (key) openBooks.has(key) ? openBooks.delete(key) : openBooks.add(key);
  const from = shown[name];
  if (name) shown[name] = Infinity;
  renderPipeline(state.s);
  if (name) focusRow($(`#${name}-rows`), from);
});

const experimentLink = (id) => `<a href="#" data-exp="${esc(id)}">${t("Experiment #{id}", { id: esc(id) })}</a>`;
const gateNames = (gates) => gates.map((g) => esc(gateLabel(g))).join(", ");
function marketAdmission(venue, d) {
  const failures = Object.entries(d.failures), blockers = Object.entries(d.probe_blockers);
  return `<section>
    <h3>${venueName(venue)}</h3>
    <p>${t("{proposed} proposed, {tested} tested, {waiting} waiting, {funded} funded, {ordered} ordered, {filled} filled", { proposed: d.proposals, tested: d.tested, waiting: d.waiting, funded: d.funded, ordered: d.ordered, filled: d.filled })}</p>
    ${failures.length ? `<table>
      <caption class="sr-only">${t("{market} admission checks", { market: venueName(venue) })}</caption>
      <thead><tr><th scope="col">${t("Gate")}</th><th scope="col">${t("Failures")}</th><th scope="col">${t("Sole blockers")}</th></tr></thead>
      <tbody>${failures.map(([key, n]) => `<tr><th scope="row">${esc(gateLabel(key))}</th>
        <td class="num">${n}</td><td class="num">${d.sole_blockers[key] || 0}</td></tr>`).join("")}</tbody>
    </table>` : `<p class="muted">${t("No gate failures recorded.")}</p>`}
    <p>${t("No probe because: {reasons}", { reasons: blockers.map(([why, n]) => `${esc(known(why))} (${n})`).join(", ") || t("none") })}</p>
  </section>`;
}
// What a passed idea would have bought with the money it can get.
function replay({ deployment: d }) {
  if (!d) return t("Not yet replayed with real order sizes.");
  if (d.reason) return t("Replay with {money}: {reason}.", { money: money(d.capital), reason: esc(known(d.reason)) });
  return `${t("Replay with {money}: {n} entries, exposure {exposure}, net {result}.", { money: money(d.capital), n: d.entries, exposure: pct(d.exposure, 1, false), result: pct(d.metrics.total_return) })} ${t("Skipped: {list}", { list: kv(d.skips) })}`;
}

export const funnel = (title, steps) => `<section class="funnel-group" aria-label="${esc(title)}"><h3 class="funnel-h">${esc(title)}</h3>
  <ol class="funnel">${steps.map(([label, n, sub, cls = ""]) => `<li class="${n > 0 ? "has" : ""} ${cls}">
    <span class="funnel-n num">${n}</span><span class="funnel-label">${label}</span><small title="${esc(sub)}">${esc(sub)}</small></li>`).join("")}</ol></section>`;
export function gateBars(failures) {
  const most = Math.max(1, ...failures.map((g) => g.n));
  return failures.length ? `<ul class="bars">${failures.map((g) => { const n = g.n; return `<li><span>${g.latest ? `<a href="#" data-exp="${g.latest}" title="${t("Open the latest experiment that failed this gate (#{id})", { id: g.latest })}">${esc(gateLabel(g.gate))}</a>` : esc(gateLabel(g.gate))}</span>
    <span class="bar" aria-hidden="true"><i style="width:${(n / most * 100).toFixed(0)}%"></i></span><span class="num"><span aria-hidden="true">${n}</span><span class="sr-only">${plural(n, "1 experiment", "{n} experiments")}</span></span></li>`; }).join("")}</ul>`
    : `<p class="muted">${t("No gate failures recorded.")}</p>`;
}

const PROBE_STATUS = { active: t("active"), incubating: t("incubating") };
const probeRow = (row) => `<li><a href="#" data-strat="${row.id}">${esc(strategyName(row.name))}</a>
  <small>${venueName(row.venue)}, ${PROBE_STATUS[row.status] ?? esc(row.status)}</small></li>`;
function candidateRow(c) {
  const trades = c.trades;
  const facts = [venueName(c.venue), t("Sharpe {value}", { value: num(c.sharpe) }), trades == null ? "" : plural(trades, "1 trade", "{n} trades"),
    t("gates: {count}", { count: gateCount(c.n_checks, c.failed.length) }), c.passed && !c.allocated ? t("not allocated") : ""];
  const why = c.probe_blocker ? t("Automatic probe skipped: {reason}", { reason: known(c.probe_blocker) }) : t("Start a manual probe now with a small paper allocation");
  return `<li><div class="cand-main"><a href="#" data-exp="${c.id}">#${c.id} ${esc(c.title)}</a>
      <small>${facts.filter(Boolean).join(", ")}</small></div>
    <div class="cand-result"><span class="cand-ret num ${signCls(c.test_return)}">${t("Historical {result}", { result: pct(c.test_return, 1) })}</span>
      <small>${holdoutLabel(c.holdout_reuse_count, c.deflation_window_days, c.holdout_reuse_lifetime)}</small></div>
    ${c.failed.length ? `<span class="muted cand-gates">${t("Failed: {gates}", { gates: gateNames(c.failed) })}</span>` : ""}
    ${c.operator_blocker ? `<span class="muted cand-action">${esc(known(c.operator_blocker))}</span>` : !isOperator() ? "" :
      `<button class="btn small cand-action ${c.test_return > 0 && !c.probe_blocker ? "primary" : ""}" data-probe="${c.id}" title="${esc(why)}">${t("Start manual probe…")}</button>`}</li>`;
}
function probeRule(probe) {
  const values = { trades: probe.min_test_trades, minimum: pct(probe.min_test_return), share: pct(probe.allocation_pct, 0, false), days: probe.lifetime_days, max: probe.max_active, daily: probe.per_venue_per_day };
  const rule = !probe.enabled ? t("Experiments that qualify can still be started by hand.") : probe.min_test_return <= 0
    ? t("An idea with at least {trades} closed trades and a positive sealed-test return may get {share} of the account for up to {days} days.", values)
    : t("An idea with at least {trades} closed trades and a sealed-test return above {minimum} may get {share} of the account for up to {days} days.", values);
  return `<details class="gate-more" id="probe-rule"><summary id="probe-rule-toggle">${probe.enabled ? t("Automatic probes are on") : t("Automatic probes are off")}</summary>
    <p>${rule} ${probe.enabled ? t("At most {max} run at once, and each market starts at most {daily} a day.", values) : ""}${isOperator() ? ` <a href="#limits" data-nav="limits">${t("Change")}</a>` : ""}</p></details>`;
}

export function renderPipeline(s) {
  const p = s.pipeline;
  if (!p) return;
  const v = tradingVerdict(s);
  const L = p.live, unalloc = p.passed_unallocated ?? 0, pending = s.open_orders.length;
  const research = [
    [t("Tested"), p.finished, t("{n} started", { n: p.experiments })],
    [t("Profitable on test"), p.profitable, t("net of costs")],
    [t("Passed gates"), p.passed, unalloc ? t("{n} not allocated", { n: unalloc }) : p.passed ? t("all allocated") : t("none this week")],
  ];
  const trading = [
    [t("Strategies"), L.strategies, !L.strategies ? t("none live") : L.funded != null && L.approved != null && L.funded < L.approved - 1
      ? t("{shown} of {total}", { shown: money(L.funded), total: money(L.approved) }) : t("{money} funded", { money: money(L.funded ?? 0) })],
    [t("Probes"), L.probes, L.probes ? t("{money} on trial", { money: money(L.probe_funded ?? 0) }) : t("none running"), "probe"],
    [t("Positions"), s.positions.filter((x) => !x.idle).length, pending ? plural(pending, "1 order pending", "{n} orders pending") : t("open now")],
  ];
  const activeProbes = s.strategies.filter((strategy) => strategy.probe);
  const review = p.review_candidates ?? p.candidates.filter((c) => !c.operator_blocker);
  renderCheckin(s, v);
  updatePipelineSection("#pipeline-totals", funnel(t("Research in the last {n} days", { n: p.window_days }), research) + funnel(t("Trading now"), trading));
  const { rank, html } = league(s);
  updatePipelineSection("#pipeline-forward", sleeves(s));
  $("#league-rank").textContent = rank;
  updatePipelineSection("#pipeline-league", html);
  $("#pipeline-days").textContent = p.window_days;
  updatePipelineSection("#pipeline-admission", `
      <p>${t("A sole blocker is the only gate an experiment failed.")}</p>
      <div class="admission-markets">${Object.entries(p.venues || {}).map(([venue, d]) => marketAdmission(venue, d)).join("")}</div>
      <p class="muted">${t("The five best wins divided by the net closed profit can exceed 100%. For probes this concentration is only information.")}</p>
      ${p.candidates.map((c) => `<p>${experimentLink(c.id)} <span class="muted">${replay(c)} ${c.execution_version && c.execution_version !== "legacy" ? t("Fill rule: {version}.", { version: esc(c.execution_version) }) : t("Tested with the old fill rule.")}</span></p>`).join("")}`);
  updatePipelineSection("#pipeline-body .pipeline-grid", `
      <div class="review"><h3>${t("Candidates for review")}</h3>
        ${review.length ? `<ul class="cands review-candidates">${review.map(candidateRow).join("")}</ul>`
          : `<p class="muted">${t("No recent experiments are available for a new manual probe.")}</p>`}</div>
      <div><h3>${t("What blocks ideas")}</h3>
        ${gateBars(p.gate_failures.slice(0, 6))}</div>
      <div><h3>${t("Active paper probes")}</h3>
        ${activeProbes.length ? `<ul class="probe-list">${activeProbes.map(probeRow).join("")}</ul>` : `<p class="muted">${t("No paper probes running.")}</p>`}
        ${probeRule(p.probe)}</div>`);
  $("#pipeline-body").classList.remove("hidden");
}
// Phone check-in: is it trading, why, what happened last, what happens next. It leads the overview.
export function renderCheckin(s = state.s, v = s && tradingVerdict(s)) {
  if (!s) return;
  const last = state.journal.find((j) => j.kind !== "system");  // a restart is not news about the desk's work
  const { text, next, nextLabel } = checkinSummary(s, v);
  $("#checkin").className = `checkin ${esc(v.tone)}`;
  $("#checkin").hidden = false;
  updatePipelineSection("#checkin-body", `<div class="verdict ${esc(v.tone)}"><span class="verdict-dot" aria-hidden="true"></span><p>${esc(readable(text))}</p></div>
    <dl class="checkin-rows">
      ${last ? `<div><dt>${t("Latest")}</dt><dd><a href="#journal" data-nav="journal">${rich(journalPresentation(last).title)}</a> <span class="muted num">${ago(last.ts)}</span></dd></div>` : ""}
      ${v.exp ? `<div><dt>${t("Evidence")}</dt><dd>${experimentLink(v.exp)}${v.gates?.length ? ` <span class="muted">${t("Failed: {gates}", { gates: gateNames(v.gates) })}</span>` : ""}</dd></div>` : ""}
      ${next ? `<div><dt>${esc(nextLabel)}</dt><dd>${esc(readable(next.what))} ${actionTime(next)}</dd></div>` : ""}
    </dl>`);
}
