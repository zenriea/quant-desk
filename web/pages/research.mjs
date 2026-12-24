// Ideas and experiments.
import { failureSummary, holdoutLabel } from "../ui-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { ago, authorLabel, esc, num, pct, rich, signCls, venueName } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { emptyState, EXP_STATUS, expStatus, fail, gatesCell, toast } from "../components/ui.mjs";
import { funnel, gateBars } from "./pipeline.mjs";
import { unchanged } from "./records.mjs";

// Research columns sort in place from the loaded rows; missing values always sink to the bottom.
const RESEARCH_SORT = {
  id: (e) => e.id, title: (e) => (e.title || "").toLowerCase(), status: (e) => e.status,
  ret: (e) => e.test?.total_return, sharpe: (e) => e.test?.sharpe, trades: (e) => e.test?.n_trades,
  gates: (e) => e.gates ? (e.gates.checks?.length || 9) - (e.gates.failed?.length || 0) : null,
};
const RESEARCH_LABELS = { id: "Experiment #", title: "Hypothesis", status: "Status", ret: "Test return",
  sharpe: "Sharpe", trades: "Trades", gates: "Gates passed" };
const textSort = (key) => key === "title" || key === "status";
export function changeResearchSort(key, reverse = false) {
  if (!Object.hasOwn(RESEARCH_SORT, key)) return;
  state.researchSort = { key, dir: reverse ? -state.researchSort.dir : textSort(key) ? 1 : -1 };
  drawResearch();
}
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
const IDEA_STATUS = { queued: "Waiting", testing: "Being tested", declined: "Not tested", failed: "Could not run" };
function drawIdeas({ ideas, left, limit }) {
  $("#idea-submit").disabled = !left;
  $("#idea-left").textContent = left ? `${left} of ${limit} left today` : `All ${limit} used today. Resets at 00:00 UTC.`;
  $("#idea-list").innerHTML = ideas.map((i) => `<li><span class="idea-text">${esc(i.text)}</span>
    <div class="muted cell-sub">${i.venue === "CRYPTO" ? "Crypto" : "Stocks"}, ${ago(i.ts)}, ${i.experiment_id
      ? `<a href="#" data-exp="${i.experiment_id}">Experiment #${i.experiment_id}</a>: ${esc(EXP_STATUS[i.experiment_status] || i.experiment_status)}${i.test_return == null ? "" : `, sealed test <span class="${signCls(i.test_return)}">${pct(i.test_return)}</span>`}`
      : `${esc(IDEA_STATUS[i.status] || i.status)}${i.note ? `: ${rich(i.note)}` : ""}`}</div></li>`).join("");
}
$("#idea-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#idea-submit").disabled = true;
  try {
    drawIdeas(await api("/api/ideas", { body: { venue: $("#idea-venue").value, text: $("#idea-text").value } }));
    $("#idea-text").value = "";
    toast("Idea sent to the analyst", { tone: "good", detail: "It starts within about 15 seconds unless other research is running." });
  } catch (err) { $("#idea-submit").disabled = false; fail(err); }
});
export async function renderResearch(body, version, quiet) {
  if (isOperator()) api("/api/ideas").then(drawIdeas).catch(() => { $("#idea-left").textContent = "Your ideas could not be loaded."; });
  const [ex, summary] = await Promise.all([api("/api/experiments"), api("/api/research/summary")]);
  if (version !== state.tabVersion || unchanged([ex, summary], version, quiet)) return;
  state.researchRows = ex; 
  $("#research-lead").innerHTML = researchFunnel(summary);
  drawResearch(body);
}
function researchFunnel(r) {
  const tested = r.passed + r.failed;
  return `<div class="funnels research-funnels">${funnel("Every idea so far", [["Proposed", r.proposed, "ideas written down"], ["Tested", tested, "on sealed data"],
      ["Passed", r.passed, "every gate"], ["Live", r.live, "trading on paper now"]])}
    ${funnel("Probes, counted apart", [["Probes", r.probes, `running now, ${r.probes_ever} started`]], true)}</div>
    <section class="why-fail" aria-labelledby="why-fail"><h3 id="why-fail">Why ideas fail</h3><p>${esc(failureSummary(r))}</p>${r.gate_failures.length ? gateBars(r.gate_failures) : ""}</section>`;
}
function drawResearch(body = $("#tab-body")) {
  const ex = state.researchRows || [];
  if (!ex.length) { body.innerHTML = emptyState("The next idea starts here.", "No experiments yet. The first research cycle begins once the worker has market data. Every hypothesis will have a frozen test and a recorded decision."); return; }
  const passed = ex.filter((e) => e.status === "passed").length;
  const { key, dir } = state.researchSort;
  const direction = textSort(key) ? (dir > 0 ? "A to Z" : "Z to A") : (dir > 0 ? "Low to high" : "High to low");
  const focused = document.activeElement;
  const sortFocus = focused.matches("#research-sort, #research-direction") ? `#${focused.id}` :
    focused.matches(".research-tbl [data-sort]") ? `[data-sort="${focused.dataset.sort}"]` : null;
  const th = (k, label, cls = "") => `<th class="${cls}" aria-sort="${k === key ? (dir > 0 ? "ascending" : "descending") : "none"}"><button type="button" class="sort" data-sort="${k}">${label}<svg viewBox="0 0 10 10" aria-hidden="true"><path d="${k !== key ? "M2 4l3-3 3 3M2 6l3 3 3-3" : dir > 0 ? "M2 6l3-3 3 3" : "M2 4l3 3 3-3"}"/></svg></button></th>`;
  body.innerHTML = `<div class="research-summary"><span class="summary-total"><b>${ex.length}</b> experiments in this view</span>
    <span class="summary-count"><span class="${passed ? "up" : ""}">${passed}</span> passed gates</span><span class="summary-count">${ex.filter((e) => e.status === "failed").length} missed gates</span></div>
    <p class="research-note">Historical screens use past data, which may overlap earlier tests. Forward paper results come from running frozen rules on new market data. <button type="button" class="link" data-glossary aria-haspopup="dialog">What these words mean</button></p>
    <div class="phone-sort"><label for="research-sort">Sort by</label><select class="sel" id="research-sort">
      ${Object.entries(RESEARCH_LABELS).map(([k, label]) => `<option value="${k}"${k === key ? " selected" : ""}>${label}</option>`).join("")}</select>
      <button class="btn small" type="button" id="research-direction" aria-label="Reverse sort order, currently ${direction}">${direction} <span aria-hidden="true">${dir > 0 ? "↑" : "↓"}</span></button></div>
    <div class="tbl-scroll"><table class="tbl research-tbl"><thead><tr>${th("id", "#")}${th("title", "Hypothesis")}${th("status", "Status")}${th("ret", "Historical return", "r")}
    ${th("sharpe", "Sharpe", "r")}${th("trades", "Trades", "r")}${th("gates", "Gates")}</tr></thead><tbody>
    ${sortedResearch(ex).map((e) => `<tr class="clickable" data-exp="${e.id}"><td class="num id-cell">#${e.id}</td><td class="hyp"><a href="#" data-exp="${e.id}">${esc(e.title)}</a><div class="muted cell-sub">${venueName(e.venue)}, ${e.variant_of ? `variant of #${e.variant_of}` : authorLabel(e.author)}, ${ago(e.created_at)}</div></td>
      <td data-label="Status">${expStatus(e.status)}${e.strategy_id ? `<div class="cell-sub"><span class="${e.strategy_probe ? "probe-chip" : "strategy-chip"}">${e.strategy_probe ? `probe #${e.strategy_id}, ${!e.strategy_status || e.strategy_status === "active" ? "forward test" : esc(e.strategy_status)}` : `strategy #${e.strategy_id}${e.strategy_status && e.strategy_status !== "active" ? `, ${esc(e.strategy_status)}` : ""}`}</span></div>` : ""}</td>
      <td class="r" data-label="Historical return"><span class="num ${signCls(e.test?.total_return)}">${pct(e.test?.total_return)}</span>${e.test ? `<div class="muted cell-sub">${holdoutLabel(e.leakage?.holdout_reuse_count, e.leakage?.deflation_window_days, e.holdout_reuse_lifetime)}</div>` : ""}</td><td class="r num" data-label="Sharpe">${num(e.test?.sharpe)}</td>
      <td class="r num" data-label="Trades">${e.test?.n_trades ?? "–"}</td><td class="gates" data-label="Gates">${gatesCell(e)}</td></tr>`).join("")}</tbody></table></div>
    <div class="research-note">Open an experiment to see its hypothesis, sealed test and gates${isOperator() ? ", or to start it as a probe" : ""}.</div>`;
  if (sortFocus) body.querySelector(sortFocus)?.focus({ preventScroll: true });
}
