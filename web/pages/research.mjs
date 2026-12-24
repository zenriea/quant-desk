// Ideas and experiments.
import { failureSummary, gateLabel, holdoutLabel } from "../ui-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { plural, t } from "../core/i18n.mjs";
import { ago, authorLabel, esc, num, pct, rich, signCls, venueName } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { EXP_STATUS, expStatus, fail, figures, gatesCell, moreButton, segments, stateBox, toast } from "../components/ui.mjs";
import { gateBars } from "./pipeline.mjs";
import { focusRow, redraw, unchanged } from "./records.mjs";
import { STRATEGY_STATUS } from "./strategies.mjs";

// The table sorts and filters the loaded rows; missing values always sink to the bottom.
const NEWEST = 500, FIRST = 12, MORE = 24;  // shortcut: the server gives at most 500 at once; page through the older ones when the desk has many more
const RESEARCH_SORT = {
  id: (e) => e.id, title: (e) => (e.title || "").toLowerCase(), status: (e) => e.status,
  ret: (e) => e.test?.total_return, sharpe: (e) => e.test?.sharpe, trades: (e) => e.test?.n_trades,
  gates: (e) => e.gates ? e.gates.n_checks - e.gates.failed.length : null,
};
const RESEARCH_LABELS = { id: t("Experiment number"), title: t("Hypothesis"), status: t("Status"), ret: t("Historical return"),
  sharpe: t("Sharpe"), trades: t("Trades"), gates: t("Gates passed") };
const VERDICTS = ["passed", "failed", "running", "error", "interrupted"];
let verdict = "all", shown = FIRST;
const textSort = (key) => key === "title" || key === "status";
function sortedResearch(rows) {
  const { key, dir } = state.researchSort, get = RESEARCH_SORT[key];
  return [...rows].sort((x, y) => {
    const a = get(x), b = get(y);
    if (a == null || b == null) return a == null && b == null ? y.id - x.id : a == null ? 1 : -1;
    const c = typeof a === "string" ? a.localeCompare(b) : a - b;
    return (c || y.id - x.id) * (c ? dir : 1);
  });
}
// The operator's idea box: a static form (so a half-typed idea survives refreshes) and the latest ideas under it.
const IDEA_STATUS = { queued: t("Waiting"), testing: t("Being tested"), declined: t("Not tested"), failed: t("Could not run") };
let ideaNews = null;
function drawIdeas({ ideas, left, limit }) {
  $("#idea-submit").disabled = !left;
  $("#idea-left").textContent = left ? t("{left} of {limit} left today", { left, limit }) : t("All {limit} used today. Resets at 00:00 UTC.", { limit });
  $("#idea-list").innerHTML = ideas.map((i) => {
    const experiment = `<a href="#" data-exp="${i.experiment_id}">${t("Experiment #{id}", { id: i.experiment_id })}</a>: ${esc(EXP_STATUS[i.experiment_status] || i.experiment_status)}`;
    return `<li><span class="idea-text">${esc(i.text)}</span><div class="muted cell-sub">${i.venue === "CRYPTO" ? t("Crypto") : t("Stocks")}, ${ago(i.ts)}, ${
      !i.experiment_id ? `${IDEA_STATUS[i.status] || esc(i.status)}${i.note ? `: ${rich(i.note)}` : ""}` : i.test_return == null ? experiment
        : t("{experiment}, sealed test {value}", { experiment, value: `<span class="${signCls(i.test_return)}">${pct(i.test_return)}</span>` })}</div></li>`;
  }).join("");
  // The box opens by itself once for each piece of news: an idea at work, or one sent within the hour and judged.
  const [last] = ideas, news = last && (["queued", "testing"].includes(last.status) || Date.now() / 1000 - last.ts < 3600) ? `${last.id} ${last.status}` : null;
  if (news && news !== ideaNews) $("#idea-box").open = true;
  ideaNews = news;
}
$("#idea-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#idea-submit").disabled = true;
  try {
    drawIdeas(await api("/api/ideas", { body: { venue: $("#idea-venue").value, text: $("#idea-text").value } }));
    $("#idea-text").value = "";
    toast(t("Idea sent to the analyst"), { tone: "good", detail: t("It starts within about 15 seconds unless other research is running.") });
  } catch (err) { $("#idea-submit").disabled = false; fail(err); }
});
export async function renderResearch(body, version, quiet) {
  if (isOperator()) api("/api/ideas").then(drawIdeas).catch(() => { $("#idea-left").textContent = t("Your ideas could not be loaded."); });
  const [ex, summary] = await Promise.all([api(`/api/experiments?limit=${NEWEST}`), api("/api/research/summary")]);
  if (version !== state.tabVersion || unchanged([ex, summary], version, quiet)) return;
  state.researchRows = ex;
  drawLead(summary);
  drawResearch(body);
}
const wide = matchMedia("(min-width: 1700px)");  // where css/research.css puts the reasons beside the table
function drawLead(r) {
  $("#research-figures").innerHTML = `<section aria-label="${t("Every idea so far")}">${figures([[t("Proposed"), r.proposed, t("ideas written down")], [t("Tested"), r.passed + r.failed, t("on sealed data")],
      [t("Passed"), r.passed, t("every gate")], [t("Live"), r.live, t("trading on paper now")]], "side")}</section>
    <section aria-label="${t("Probes, counted apart")}">${figures([[t("Probes"), r.probes, t("running now, {n} started", { n: r.probes_ever })]], "side probes")}</section>`;
  const top = r.gate_failures[0], known = r.failed - r.failed_without_gates, box = $("#why-fail");
  $("#why-top").textContent = top ? t("most often {gate}, {n} of {total}", { gate: gateLabel(top.gate), n: top.n, total: known }) : "";
  $("#why-body").innerHTML = `<p>${esc(failureSummary(r))}</p>${r.gate_failures.length ? gateBars(r.gate_failures) : ""}`;
  if (box.hidden) { box.hidden = false; box.open = wide.matches; }
}
function strategyChip(e) {
  if (!e.strategy_id) return "";
  const id = e.strategy_id, active = !e.strategy_status || e.strategy_status === "active", status = STRATEGY_STATUS[e.strategy_status] ?? esc(e.strategy_status);
  return e.strategy_probe ? `<span class="probe-chip">${active ? t("probe #{id}, forward test", { id }) : t("probe #{id}, {status}", { id, status })}</span>`
    : `<span class="strategy-chip">${active ? t("strategy #{id}", { id }) : t("strategy #{id}, {status}", { id, status })}</span>`;
}
// How often these dates were tested before. The record adds the period this was counted over.
function overlap(e) {
  const { holdout_reuse_count: recent, deflation_window_days: days } = e.leakage || {}, n = recent ?? e.holdout_reuse_lifetime;
  return `<div class="muted cell-sub" title="${esc(holdoutLabel(recent, days, e.holdout_reuse_lifetime))}">${n == null ? t("overlap unknown") : plural(n, "1 overlapping test", "{n} overlapping tests")}</div>`;
}
function drawResearch(body = $("#tab-body")) {
  const all = state.researchRows || [];
  if (!all.length) { body.innerHTML = stateBox("empty", t("The next idea starts here."), t("No experiments yet. The first research cycle begins once the worker has market data. Every hypothesis will have a frozen test and a recorded decision.")); return; }
  const count = (status) => all.filter((e) => e.status === status).length;
  const verdicts = VERDICTS.map((status) => [status, EXP_STATUS[status], count(status)]).filter(([status, , n]) => n || status === "passed" || status === "failed");
  if (!verdicts.some(([status]) => status === verdict)) verdict = "all";
  const rows = sortedResearch(verdict === "all" ? all : all.filter((e) => e.status === verdict)), { key, dir } = state.researchSort;
  const direction = textSort(key) ? (dir > 0 ? t("A to Z") : t("Z to A")) : (dir > 0 ? t("Low to high") : t("High to low"));
  const th = (k, label, cls = "") => `<th class="${cls}" aria-sort="${k === key ? (dir > 0 ? "ascending" : "descending") : "none"}"><button type="button" class="sort" data-sort="${k}">${label}<svg viewBox="0 0 10 10" aria-hidden="true"><path d="${k !== key ? "M2 4l3-3 3 3M2 6l3 3 3-3" : dir > 0 ? "M2 6l3-3 3 3" : "M2 4l3 3 3-3"}"/></svg></button></th>`;
  redraw(body, `<div class="section records-list"><div class="list-top">${segments("verdict", t("Show experiments"), [["all", t("All"), all.length], ...verdicts], verdict)}
      <div class="phone-sort"><label for="research-sort">${t("Sort by")}</label><select class="sel" id="research-sort">
        ${Object.entries(RESEARCH_LABELS).map(([k, label]) => `<option value="${k}"${k === key ? " selected" : ""}>${label}</option>`).join("")}</select>
        <button class="btn small" type="button" id="research-direction" aria-label="${t("Reverse sort order, currently {direction}", { direction })}">${direction} <span aria-hidden="true">${dir > 0 ? "↑" : "↓"}</span></button></div>
      <p class="list-note">${t("Historical screens use past data, which may overlap earlier tests. Forward paper results come from running frozen rules on new market data.")}
        <button type="button" class="link" data-glossary aria-haspopup="dialog">${t("What these words mean")}</button></p></div>
    ${rows.length ? `<div class="tbl-scroll"><table class="tbl dense research-tbl"><thead><tr>${th("id", "#")}${th("title", t("Hypothesis"))}${th("status", t("Status"))}${th("ret", t("Historical return"), "r")}
      ${th("sharpe", t("Sharpe"), "r")}${th("trades", t("Trades"), "r")}${th("gates", t("Gates"))}</tr></thead><tbody>
      ${rows.slice(0, shown).map((e) => `<tr class="clickable" data-exp="${e.id}"><td class="num id-cell">#${e.id}</td><td class="hyp"><a href="#" data-exp="${e.id}">${esc(e.title)}</a><div class="muted cell-sub">${venueName(e.venue)}, ${
        e.variant_of ? t("variant of #{id}", { id: e.variant_of }) : authorLabel(e.author)}, ${ago(e.created_at)}</div></td>
        <td class="state" data-label="${t("Status")}">${expStatus(e.status)}<div>${strategyChip(e)}</div></td>
        <td class="r" data-label="${t("Historical return")}"><span class="num ${signCls(e.test?.total_return)}">${pct(e.test?.total_return)}</span>${e.test ? overlap(e) : ""}</td>
        <td class="r num" data-label="${t("Sharpe")}">${num(e.test?.sharpe)}</td><td class="r num" data-label="${t("Trades")}">${e.test?.n_trades ?? "–"}</td>
        <td class="gates" data-label="${t("Gates")}">${gatesCell(e)}</td></tr>`).join("")}</tbody></table></div>` : stateBox("empty", t("No experiment has this result."))}
    <div class="list-end">${moreButton("research", Math.min(shown, rows.length), rows.length, MORE)}<p class="list-note">${isOperator() ? t("Open an experiment to see its hypothesis, sealed test and gates, or to start it as a probe.")
      : t("Open an experiment to see its hypothesis, sealed test and gates.")}${all.length >= NEWEST ? ` ${t("Only the newest {n} are listed.", { n: NEWEST })}` : ""}</p></div></div>`);
}
const sortBy = (key, dir) => { state.researchSort = { key, dir }; drawResearch(); };
$("#tab-body").addEventListener("change", (e) => {
  if (e.target.id === "research-sort") sortBy(e.target.value, textSort(e.target.value) ? 1 : -1);
});
$("#tab-body").addEventListener("click", (e) => {
  const button = e.target.closest("#research-direction, [data-sort], [data-verdict], [data-more='research']");
  if (!button) return;
  const { sort, verdict: chosen, more } = button.dataset, { key, dir } = state.researchSort;
  if (chosen) { verdict = chosen; shown = FIRST; drawResearch(); }
  else if (more) { const from = shown; shown += MORE; drawResearch(); focusRow($("#tab-body tbody"), from); }
  else if (!sort || sort === key) sortBy(key, -dir);
  else sortBy(sort, textSort(sort) ? 1 : -1);
});
