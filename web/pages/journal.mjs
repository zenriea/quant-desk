// The desk's own log, one tab of the journal page. The operator's trade journal is in trade-journal.mjs.
import { EVENT_KINDS, gateLabel, groupJournal, journalMatches, journalPresentation, readable, storedWords, strategyName } from "../ui-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { authorLabel, cap, clock24, day, dt, esc, pct, rich, technical, zone } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { plural, t } from "../core/i18n.mjs";
import { refresh } from "../core/boot.mjs";
import { goTo } from "../core/nav.mjs";
import { fail, toast } from "../components/ui.mjs";
import { renderEvents } from "./overview.mjs";
import { renderCheckin } from "./pipeline.mjs";
import { recordsOpen, renderTab } from "./records.mjs";
import { resetTrades, shortDay, showView, tradesChanged } from "./trade-journal.mjs";

// Journal entries worth interrupting the operator for (research outcomes, trades, risk).
function notifyFromJournal(j) {
  if (j.author === "operator") return;  // the operator's own action already got its confirmation
  const { kind, title } = journalPresentation(j), refs = j.refs || {};
  const research = j.kind === "research" || j.kind === "decision" || (j.kind === "test" && /^Re-judged/.test(title));
  const failed = j.kind === "system" && /failed|paused|could not/i.test(title);
  if (!(research || failed || j.kind === "fill" || j.kind === "risk")) return;
  const tone = j.kind === "risk" || failed ? "bad" : kind === "probe" ? "probe" : /^(Allocating|New strategy live)/.test(title) || j.kind === "fill" ? "good" : "info";
  const body = Array.isArray(refs.trade_checks) ? t("See the journal for recorded evidence and the analyst’s rationale.") : readable(j.body);
  toast(readable(title), { tone, detail: body.slice(0, 160) + (body.length > 160 ? "…" : ""), exp: refs.experiment_id });
}

// One section shows at a time. It opens on what was decided; "All" is the whole journal.
const KINDS = [["decisions", t("Decisions"), ["decision", "review", "risk"]], ["trading", t("Trading"), ["intent", "order", "fill"]],
  ["research", t("Research"), ["observation", "research", "hypothesis", "test"]], ["system", t("System"), ["system", "data"]]];
const KIND_NAME = { observation: t("Observation"), research: t("Research"), hypothesis: t("Hypothesis"), test: t("Test"), decision: t("Decision"), review: t("Review"), risk: t("Risk"),
  intent: t("Intent"), order: t("Order"), fill: t("Fill"), system: t("System"), data: t("Data"), probe: t("Probe") };
const activeKinds = () => new Set(KINDS.filter(([k]) => state.filter.has(k)).flatMap(([, , ks]) => ks));
const FILTER_STORAGE = "qd-journal-section";
export function restoreJournalFilters() {
  resetTrades();  // boot() calls this at every sign-in, once the reader's role is known
  try {
    const saved = localStorage.getItem(FILTER_STORAGE);
    if (saved === "" || KINDS.some(([key]) => key === saved)) state.filter = new Set(saved ? [saved] : []);
  } catch {}
}
export function renderFilters() {
  $("#filters").innerHTML = [...KINDS, ["", t("All")]].map(([k, l]) => { const on = k ? state.filter.has(k) : !state.filter.size;
    return `<button class="fchip ${on ? "on" : ""}" data-k="${k}" aria-pressed="${on}">${l}</button>`; }).join("");
}
function mergeJournal(rows) {
  const entries = new Map(state.journal.map((j) => [j.id, j]));
  for (const row of rows) entries.set(row.id, row);
  const all = [...entries.values()].sort((a, b) => b.id - a.id);
  state.journal = all.slice(0, 1000 + state.paged);
  // Entries dropped here can be loaded again, so no filter may count them as loaded.
  if (all.length > state.journal.length) for (const key in state.oldest) state.oldest[key] = Math.max(state.oldest[key], state.journal.at(-1).id);
}
// The feed starts with one page and "Load more" adds the next. state.oldest says how far back each filter is loaded
// without a gap (0: to the beginning); "" is the unfiltered feed, which covers every kind.
const PAGE = 20;
export const FIRST_PAGE = `/api/journal?limit=${PAGE + 1}`;
const filterKey = () => [...activeKinds()].join(",");
const loadedTo = (key) => Math.min(state.oldest[key] ?? Infinity, state.oldest[""] ?? Infinity);
// One entry more than a page is asked for, to know whether another page follows.
const pageEnd = (rows) => rows.length > PAGE ? rows[PAGE - 1].id : 0;
async function loadOlder() {
  const key = filterKey(), stream = state.es;
  const rows = await api(`/api/journal?limit=${PAGE + 1}&before_id=${loadedTo(key)}${key ? `&kind=${encodeURIComponent(key)}` : ""}`);
  if (state.es !== stream || !stream) return;
  state.oldest[key] = Math.min(state.oldest[key] ?? Infinity, pageEnd(rows)); state.paged += PAGE;
  mergeJournal(rows); renderFeed();
}
const moreButton = document.createElement("button");
Object.assign(moreButton, { type: "button", className: "btn feed-more", textContent: t("Load more") });
moreButton.dataset.jid = "more";
moreButton.addEventListener("click", async () => {
  if (moreButton.ariaBusy === "true") return;  // not disabled: that would drop the keyboard focus
  if (moreButton.dataset.loaded) { state.paged += PAGE; renderFeed(); return; }  // already here, only past the display cap
  moreButton.ariaBusy = "true";
  try { await loadOlder(); } catch (err) { fail(err, t("Could not load older journal entries.")); }
  moreButton.ariaBusy = "false";
});
async function loadFilteredJournal() {
  const key = filterKey(), stream = state.es;
  if (!key || state.oldest[key] != null || !loadedTo(key)) return;
  try { await loadOlder(); } catch (err) {
    if (state.es === stream) fail(err, t("Could not load older filtered journal entries."));
  }
}
$("#filters").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-k]"); if (!b) return;
  state.filter = new Set(b.dataset.k ? [b.dataset.k] : []);
  try { localStorage.setItem(FILTER_STORAGE, b.dataset.k); } catch {}
  renderFilters(); renderFeed();
  if ($("#journal-search").value.trim()) searchJournal();
  $(`#filters [data-k="${b.dataset.k}"]`)?.focus({ preventScroll: true });
  $("#feed").scrollTop = 0;
  await loadFilteredJournal();
});
// Typing filters what is loaded at once; the server then searches the full history.
let searchTimer = null;
async function searchJournal() {
  const query = $("#journal-search").value.trim();
  const kinds = [...activeKinds()].join(",");
  if (!query) { state.search = { query: "", kinds: "", rows: [] }; return; }
  try {
    const stored = storedWords(query);
    const rows = await api(`/api/journal?limit=200&q=${encodeURIComponent(query)}${stored.map((s) => `&stored=${encodeURIComponent(s)}`).join("")}${kinds ? `&kind=${encodeURIComponent(kinds)}` : ""}`);
    if ($("#journal-search").value.trim() !== query) return;  // a newer search is on its way
    state.search = { query, kinds, rows: stored.length ? rows.filter((j) => journalMatches(j, query)) : rows, capped: rows.length >= 200 };
    renderFeed();
  } catch (err) { fail(err, t("Could not search the full journal.")); }
}
$("#journal-search").addEventListener("input", () => {
  renderFeed(); $("#feed").scrollTop = 0;
  clearTimeout(searchTimer); searchTimer = setTimeout(searchJournal, 300);
});
// The log with every section shown, looking for these words. The desk-wide search leads here.
export function openLog(query = "") {
  goTo("journal"); showView("log");
  state.filter = new Set(); renderFilters();
  $("#journal-search").value = query; renderFeed(); searchJournal();
}
// The journal reads as a log: one aligned time column, an explicit kind label, then the entry. A long text shows its first line.
const LONG = 50;
const reference = (attr, id, text) => `<a href="#" data-${attr}="${id}">${text}</a>`;
const dayKey = (ts) => new Date(ts * 1000).toDateString();
function entryHTML(j, fresh) {
  const refs = j.refs || {};
  const { kind, title } = journalPresentation(j);
  const links = [];
  if (refs.experiment_id) links.push(reference("exp", refs.experiment_id, t("experiment #{id}", { id: refs.experiment_id })));
  if (refs.strategy_id) links.push(reference("strat", refs.strategy_id, kind === "probe" ? t("probe #{id}", { id: refs.strategy_id }) : t("strategy #{id}", { id: refs.strategy_id })));
  if (refs.order_id) links.push(reference("order", refs.order_id, t("order #{id}", { id: refs.order_id })));
  if (j.llm_call_id && isOperator()) links.push(reference("llm", j.llm_call_id, t("model inputs")));
  const checks = refs.trade_checks;
  const decision = refs.decision_evidence;
  const next = decision?.outcome === "allocate" ? t("Admitted to regular paper trading, subject to allocation limits.") :
    decision?.outcome === "revise" ? t("Revision recorded. No regular allocation for these rules.") :
    decision?.outcome === "reject" ? t("No regular allocation. Any paper probe is a separate decision.") : null;
  const hasChecks = Array.isArray(checks) && checks.length > 0;
  // A promotion decision leads with its recorded test result; the analyst's rationale is one click away.
  // A "no experiment" entry leads with its reason; the recorded trade counts behind it are one click away.
  const long = !next && ((j.body || "").length > LONG || /\n/.test(j.body));
  const evidence = next ? `<p class="entry-evidence"><b>${t("Recorded test result")}</b>: ${t("{return} after costs in {trades} trades.", { return: pct(decision.test_return), trades: esc(decision.test_trades ?? "–") })}
    ${decision.gates_passed ? t("All gates passed.") : t("Missed gates: {gates}.", { gates: decision.failed_gates.map((g) => esc(gateLabel(g))).join(", ") })} ${next}</p>` : "";
  const counts = hasChecks ? `<details class="entry-details"><summary>${plural(checks.length, "View evidence, 1 trade count", "View evidence, {n} trade counts")}</summary><ul>${checks.map((c) => {
    const values = { experiment: reference("exp", esc(c.experiment_id), t("Experiment #{id}", { id: esc(c.experiment_id) })), n: esc(c.trades), minimum: esc(c.minimum) };
    return `<li>${c.trades >= c.minimum ? t("{experiment}: {n} trades; met the minimum of {minimum}.", values) : t("{experiment}: {n} trades; below the minimum of {minimum}.", values)}</li>`; }).join("")}</ul></details>` : "";
  return `<div class="entry k-${esc(kind)} ${fresh ? "fresh" : ""}" data-jid="${j.id}">
    <time class="entry-time" datetime="${esc(new Date(j.ts * 1000).toISOString())}" title="${esc(dt(j.ts))}">${esc(clock24(j.ts))}</time>
    <span class="kind ${esc(kind)}">${KIND_NAME[kind] ?? esc(cap(kind || "entry"))}</span>
    <div class="entry-in"><div class="entry-title">${rich(title)}</div>
    <div class="entry-main">${next ? `${evidence}<details class="entry-details"><summary>${t("Analyst rationale")}</summary><div class="entry-body">${rich(j.body)}</div></details>` :
      `<div class="entry-body ${long || hasChecks ? "clamp" : ""}">${rich(j.body)}</div>${counts}`}${technical([j.title, j.body])}
      ${long ? `<button type="button" class="entry-more" data-more aria-expanded="false">${t("Show more")}</button>` : ""}</div>
    <div class="entry-meta">${j.kind === "intent" ? `<span>${t("intent, not a fill")}</span>` : ""}${links.join("")}<span class="author">${authorLabel(j.author)}</span></div></div></div>`;
}
// Several strategies waiting for one bar: one row naming the bar, the waiting strategies one click away.
function groupHTML(g) {
  const first = g.entries.at(-1), last = g.entries[0];
  const links = g.entries.map((j) => j.refs?.strategy_id ? `<li><a href="#" data-strat="${j.refs.strategy_id}">${esc(strategyName(g.names[g.entries.indexOf(j)]))}</a></li>` : `<li>${esc(strategyName(g.names[g.entries.indexOf(j)]))}</li>`);
  return `<div class="entry k-data entry-group" data-jid="${esc(groupKey(g))}">
    <time class="entry-time" datetime="${esc(new Date(last.ts * 1000).toISOString())}" title="${esc(dt(first.ts))} – ${esc(dt(last.ts))}">${esc(clock24(last.ts))}</time>
    <span class="kind data">${t("Data")}</span>
    <div class="entry-in"><div class="entry-title">${t("{n} strategies waiting for the {bar}", { n: g.entries.length, bar: esc(readable(g.bar)) })}</div>
    <div class="entry-main"><details class="entry-details"><summary>${t("Show strategies")}</summary><ul>${links.join("")}</ul></details></div>
    <div class="entry-meta"><span class="author">${authorLabel(last.author)}</span></div></div></div>`;
}
const groupKey = (g) => `g-${g.entries.map((j) => j.id).join("-")}`;
function renderFeed(freshIds = new Set()) {
  const feed = $("#feed");
  const kinds = activeKinds();
  const query = $("#journal-search").value.trim();
  const end = loadedTo(filterKey());  // older entries another filter loaded would show with gaps between them
  const keep = (j) => (!kinds.size || kinds.has(j.kind)) && (query ? journalMatches(j, query) : j.id >= end);
  let matches = state.journal.filter(keep);
  const searched = query && state.search.query === query && state.search.kinds === [...kinds].join(",");
  if (searched) {  // the server searched the full history; merge it with what is loaded
    const byId = new Map(matches.map((j) => [j.id, j]));
    for (const j of state.search.rows) if (!kinds.size || kinds.has(j.kind)) byId.set(j.id, j);
    matches = [...byId.values()].sort((a, b) => b.id - a.id);
  }
  const shown = matches.slice(0, 300 + state.paged);
  // Don't evict the row under the keyboard just because it slid past the display cap.
  const focusedRow = document.activeElement.closest("#feed [data-jid]");
  if (focusedRow && matches.length > shown.length) {
    const index = matches.findIndex((j) => String(j.id) === focusedRow.dataset.jid);
    if (index >= shown.length) shown.push(matches[index]);
  }
  const items = groupJournal(shown);
  const results = $("#journal-results");
  const more = matches.length > shown.length, found = { n: `${matches.length}${searched && state.search.capped ? "+" : ""}`, shown: shown.length };
  const summary = !query ? (more ? t("Showing {shown} of {n} loaded entries", found) : "") :
    !searched ? plural(matches.length, "1 match in loaded entries, searching the full history…", "{n} matches in loaded entries, searching the full history…") :
    more ? t("{n} matches in the full history, showing {shown}", found) : plural(matches.length, "1 match in the full history", "{n} matches in the full history", found);
  if (results.textContent !== summary) results.textContent = summary;
  // Journal records are immutable. Leave retained nodes attached (including their
  // buttons, expanded bodies and text selection) and insert only the new records.
  const previous = new Map([...feed.children].map((node) => [node.dataset.jid || node.dataset.dayStart, node]));
  const desired = [], template = document.createElement("template");
  if (!items.length) {  // "Load more" may still follow: the cache cap can push out every entry of a filter
    const filtered = state.filter.size > 0;
    const text = query ? (searched ? t("No matches in the full history. Try a different search or change the filters.") : t("Searching the full history…")) :
      end > 0 ? (filtered ? t("No loaded entries for these filters.") : t("No loaded entries.")) : filtered ? t("Nothing here yet. All shows the whole journal.") : t("Nothing here yet.");
    let note = previous.get(text);
    if (!note) { note = document.createElement("div"); note.className = "empty"; note.dataset.jid = note.textContent = text; }
    desired.push(note); previous.delete(text);
  }
  let lastDay = null;
  for (const item of items) {
    const j = item.entry || item.entries[0];
    const d = dayKey(j.ts);
    if (d !== lastDay) {
      const key = `day-${j.id}`;
      let heading = previous.get(key);
      if (!heading) {
        heading = document.createElement("div"); heading.className = "log-day"; heading.dataset.dayStart = key;
        heading.setAttribute("role", "separator"); heading.textContent = `${shortDay(j.ts)}, ${zone(j.ts)}`; heading.title = `${day(j.ts)}, ${zone(j.ts)}`;
      }
      desired.push(heading); previous.delete(key); lastDay = d;
    }
    const id = item.entry ? String(j.id) : groupKey(item);
    let row = previous.get(id);
    if (!row) {
      template.innerHTML = item.entry ? entryHTML(j, freshIds.has(j.id)) : groupHTML(item);
      row = template.content.firstElementChild;
    }
    desired.push(row); previous.delete(id);
  }
  moreButton.dataset.loaded = matches.length > shown.length ? "1" : "";
  if (!query && (end > 0 || matches.length > shown.length)) { desired.push(moreButton); previous.delete("more"); }
  else if (document.activeElement === moreButton) $("#journal").focus({ preventScroll: true });
  previous.forEach((node) => node.remove());
  let cursor = feed.firstElementChild;
  for (const node of desired) {
    if (cursor === node) cursor = cursor.nextElementSibling;
    else feed.insertBefore(node, cursor);
  }
}
// "Show more" only stands where a line is really cut, which depends on the width.
new ResizeObserver(() => requestAnimationFrame(() => {
  const cut = [...$("#feed").querySelectorAll('.entry-more[aria-expanded="false"]')];
  if (!$("#feed").clientWidth) return;
  for (const button of cut) button.hidden = false;
  const whole = cut.filter((button) => { const text = button.parentElement.firstElementChild; return text.scrollWidth <= text.clientWidth && text.scrollHeight <= text.clientHeight + 1; });
  for (const button of whole) button.hidden = true;
})).observe($("#feed"));
$("#feed").addEventListener("click", (e) => {
  const m = e.target.closest("[data-more]"); if (!m) return;
  const collapsed = m.closest(".entry").querySelector(".entry-body").classList.toggle("clamp");
  m.setAttribute("aria-expanded", String(!collapsed)); m.textContent = collapsed ? t("Show more") : t("Show less");
});
export async function loadJournal() {
  const rows = await api(FIRST_PAGE);
  state.oldest = { "": pageEnd(rows) }; state.paged = 0;
  state.journal = rows; state.lastId = rows.length ? rows[0].id : 0;
  // After a run of restarts the first page is all system entries, and the check-in still needs the latest real one.
  if (rows.length && rows.every((j) => j.kind === "system"))
    mergeJournal(await api(`/api/journal?limit=1&kind=${KINDS.filter(([k]) => k !== "system").flatMap(([, , kinds]) => kinds).join(",")}`));
  renderFeed(); renderCheckin();
  connectStream();
}
export async function loadEvents() {
  // The first page may hold none of them; 60 leaves room for a burst of fills that reads as one event.
  const events = await api(`/api/journal?limit=60&kind=${EVENT_KINDS.join(",")}`), seen = new Set(events.map((j) => j.id));
  state.events = [...state.events.filter((j) => !seen.has(j.id) && j.id > (events[0]?.id ?? 0)), ...events];
  renderEvents();
  await loadFilteredJournal();
}
function connectStream() {
  if (state.es) state.es.close();
  const es = new EventSource(`/api/stream?after_id=${state.lastId}`);
  state.es = es;
  es.addEventListener("journal", (ev) => {
    if (state.es !== es) return;
    const j = JSON.parse(ev.data);
    if (j.id <= state.lastId) return;
    state.lastId = j.id; mergeJournal([j]);
    renderFeed(new Set([j.id]));
    renderCheckin();
    if (EVENT_KINDS.includes(j.kind)) { state.events = [j, ...state.events].slice(0, 60); renderEvents(); }
    notifyFromJournal(j);
    if (["fill", "decision", "review", "risk", "test"].includes(j.kind)) refresh();
    if (j.kind === "fill") tradesChanged();
    if (["test", "decision"].includes(j.kind) && state.tab === "research" && recordsOpen() && !$("#drawer-root").innerHTML) renderTab();
  });
  es.onopen = () => { $("#live-badge").className = "badge ok"; $("#live-badge").innerHTML = `<span class="dot"></span>${t("live")}`; };
  es.onerror = () => { $("#live-badge").className = "badge bad"; $("#live-badge").innerHTML = `<span class="dot"></span>${t("reconnecting")}`; };
}
