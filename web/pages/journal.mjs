// The analyst journal.
import { EVENT_KINDS, gateLabel, groupJournal, journalMatches, journalPresentation, readable, storedWords, strategyName } from "../ui-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { authorLabel, cap, clock24, day, dt, esc, pct, rich, technical, zone } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { refresh } from "../core/boot.mjs";
import { fail, toast } from "../components/ui.mjs";
import { renderEvents } from "./overview.mjs";
import { renderCheckin } from "./pipeline.mjs";
import { renderTab } from "./records.mjs";

// Journal entries worth interrupting the operator for (research outcomes, trades, risk).
function notifyFromJournal(j) {
  if (j.author === "operator") return;  // the operator's own action already got its confirmation
  const { kind, title: t } = journalPresentation(j), refs = j.refs || {};
  const research = j.kind === "research" || j.kind === "decision" || (j.kind === "test" && /^Re-judged/.test(t));
  const failed = j.kind === "system" && /failed|paused|could not/i.test(t);
  if (!(research || failed || j.kind === "fill" || j.kind === "risk")) return;
  const tone = j.kind === "risk" || failed ? "bad" : kind === "probe" ? "probe" : /^(Allocating|New strategy live)/.test(t) || j.kind === "fill" ? "good" : "info";
  const body = Array.isArray(refs.trade_checks) ? "See the journal for recorded evidence and the analyst’s rationale." : readable(j.body);
  toast(readable(t), { tone, detail: body.slice(0, 160) + (body.length > 160 ? "…" : ""), exp: refs.experiment_id });
}

// Each chip covers a group of entry kinds: "Research" is every step of the research loop.
const KINDS = [["research", "Research", ["observation", "research", "hypothesis", "test", "decision"]],
  ["trades", "Trades", ["intent", "order", "fill"]], ["review", "Reviews", ["review"]], ["risk", "Risk", ["risk"]],
  ["data", "Data", ["data"]], ["system", "System", ["system"]]];
const activeKinds = () => new Set(KINDS.filter(([k]) => state.filter.has(k)).flatMap(([, , ks]) => ks));
const FILTER_STORAGE = "qd-journal-filters";
export function restoreJournalFilters() {
  try {
    const saved = JSON.parse(localStorage.getItem(FILTER_STORAGE));
    if (Array.isArray(saved)) state.filter = new Set(saved.filter((k) => KINDS.some(([key]) => k === key)));
  } catch {}
}
export function renderFilters() {
  $("#filters").innerHTML = `<button class="fchip ${state.filter.size ? "" : "on"}" data-k="" aria-pressed="${!state.filter.size}">All</button>` +
    KINDS.map(([k, l]) => `<button class="fchip ${state.filter.has(k) ? "on" : ""}" data-k="${k}" aria-pressed="${state.filter.has(k)}">${l}</button>`).join("");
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
Object.assign(moreButton, { type: "button", className: "btn feed-more", textContent: "Load more" });
moreButton.dataset.jid = "more";
moreButton.addEventListener("click", async () => {
  if (moreButton.ariaBusy === "true") return;  // not disabled: that would drop the keyboard focus
  if (moreButton.dataset.loaded) { state.paged += PAGE; renderFeed(); return; }  // already here, only past the display cap
  moreButton.ariaBusy = "true";
  try { await loadOlder(); } catch (err) { fail(err, "Could not load older journal entries."); }
  moreButton.ariaBusy = "false";
});
async function loadFilteredJournal() {
  const key = filterKey(), stream = state.es;
  if (!key || state.oldest[key] != null || !loadedTo(key)) return;
  try { await loadOlder(); } catch (err) {
    if (state.es === stream) fail(err, "Could not load older filtered journal entries.");
  }
}
$("#filters").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-k]"); if (!b) return;
  if (!b.dataset.k) state.filter.clear(); else state.filter.has(b.dataset.k) ? state.filter.delete(b.dataset.k) : state.filter.add(b.dataset.k);
  try { localStorage.setItem(FILTER_STORAGE, JSON.stringify([...state.filter])); } catch {}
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
  } catch (err) { fail(err, "Could not search the full journal."); }
}
$("#journal-search").addEventListener("input", () => {
  renderFeed(); $("#feed").scrollTop = 0;
  clearTimeout(searchTimer); searchTimer = setTimeout(searchJournal, 300);
});
// The journal reads as a log: one aligned time column, an explicit kind label, then the entry.
const dayKey = (ts) => new Date(ts * 1000).toDateString();
function entryHTML(j, fresh) {
  const refs = j.refs || {};
  const { kind, title } = journalPresentation(j);
  const links = [];
  if (refs.experiment_id) links.push(`<a href="#" data-exp="${refs.experiment_id}">experiment #${refs.experiment_id}</a>`);
  if (refs.strategy_id) links.push(`<a href="#" data-strat="${refs.strategy_id}">${kind === "probe" ? "probe" : "strategy"} #${refs.strategy_id}</a>`);
  if (refs.order_id) links.push(`<a href="#" data-order="${refs.order_id}">order #${refs.order_id}</a>`);
  if (j.llm_call_id && isOperator()) links.push(`<a href="#" data-llm="${j.llm_call_id}">model inputs</a>`);
  const checks = refs.trade_checks;
  const decision = refs.decision_evidence;
  const next = decision?.outcome === "allocate" ? "Admitted to regular paper trading, subject to allocation limits." :
    decision?.outcome === "revise" ? "Revision recorded. No regular allocation for these rules." :
    decision?.outcome === "reject" ? "No regular allocation. Any paper probe is a separate decision." : null;
  const hasChecks = Array.isArray(checks) && checks.length > 0;
  // A promotion decision leads with its recorded test result; the analyst's rationale is one click away.
  // A "no experiment" entry leads with its reason; the recorded trade counts behind it are one click away.
  const long = !next && (j.body || "").length > 420;
  const evidence = next ? `<div class="entry-evidence"><b>Recorded test result</b>
    <p>Historical return after costs: ${pct(decision.test_return)} · Trades: ${esc(decision.test_trades ?? "–")}.
    ${decision.gates_passed ? "All gates passed." : `Missed gates: ${decision.failed_gates.map((g) => esc(gateLabel(g))).join(", ")}.`}</p>
    <p><b>Next:</b> ${next}</p></div>` : "";
  const counts = hasChecks ? `<details class="entry-details"><summary>View evidence · ${checks.length} trade count${checks.length === 1 ? "" : "s"}</summary><ul>${checks.map((c) =>
    `<li><a href="#" data-exp="${esc(c.experiment_id)}">Experiment #${esc(c.experiment_id)}</a>: ${esc(c.trades)} trades; ${c.trades >= c.minimum ? "met" : "below"} the minimum of ${esc(c.minimum)}.</li>`).join("")}</ul></details>` : "";
  return `<div class="entry k-${esc(kind)} ${fresh ? "fresh" : ""}" data-jid="${j.id}">
    <time class="entry-time" datetime="${esc(new Date(j.ts * 1000).toISOString())}" title="${esc(dt(j.ts))}">${esc(clock24(j.ts))}</time>
    <span class="kind ${esc(kind)}">${esc(cap(kind || "entry"))}</span>
    <div class="entry-title">${rich(title)}</div>
    <div class="entry-main">${next ? `${evidence}<details><summary>Analyst rationale</summary><div class="entry-body">${rich(j.body)}</div></details>` :
      `<div class="entry-body ${long || hasChecks ? "clamp" : ""}">${rich(j.body)}</div>
      ${long ? `<button type="button" class="entry-more" data-more aria-expanded="false">Show more</button>` : ""}${counts}`}${technical([j.title, j.body])}
      <div class="entry-meta"><span class="author">${authorLabel(j.author)}</span>${j.kind === "intent" ? '<span class="muted">intent, not a fill</span>' : ""}</div>
      ${links.length ? `<div class="entry-refs">${links.join("")}</div>` : ""}</div></div>`;
}
// Several strategies waiting for one bar: one row naming the bar, the waiting strategies one click away.
function groupHTML(g) {
  const first = g.entries.at(-1), last = g.entries[0];
  const links = g.entries.map((j) => j.refs?.strategy_id ? `<li><a href="#" data-strat="${j.refs.strategy_id}">${esc(strategyName(g.names[g.entries.indexOf(j)]))}</a></li>` : `<li>${esc(strategyName(g.names[g.entries.indexOf(j)]))}</li>`);
  return `<div class="entry k-data entry-group" data-jid="${esc(groupKey(g))}">
    <time class="entry-time" datetime="${esc(new Date(last.ts * 1000).toISOString())}" title="${esc(dt(first.ts))} – ${esc(dt(last.ts))}">${esc(clock24(last.ts))}</time>
    <span class="kind data">Data</span>
    <div class="entry-title">${g.entries.length} strategies waiting for the ${esc(g.bar)}</div>
    <div class="entry-main"><details class="entry-details"><summary>Show strategies</summary><ul>${links.join("")}</ul></details>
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
  const more = matches.length > shown.length ? ` · showing ${shown.length}` : "";
  const summary = query ? `${matches.length}${searched && state.search.capped ? "+" : ""} ${matches.length === 1 ? "match" : "matches"} ${searched ? "in the full history" : "in loaded entries · searching the full history…"}${more}` :
    matches.length > shown.length ? `Showing ${shown.length} of ${matches.length} loaded entries` : "";
  if (results.textContent !== summary) results.textContent = summary;
  // Journal records are immutable. Leave retained nodes attached (including their
  // buttons, expanded bodies and text selection) and insert only the new records.
  const previous = new Map([...feed.children].map((node) => [node.dataset.jid || node.dataset.dayStart, node]));
  const desired = [], template = document.createElement("template");
  if (!items.length) {  // "Load more" may still follow: the cache cap can push out every entry of a filter
    const text = query ? (searched ? "No matches in the full history. Try a different search or change the filters." : "Searching the full history…") : `No ${end > 0 ? "loaded" : "journal"} entries${state.filter.size ? " for these filters" : " yet"}.`;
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
        heading.setAttribute("role", "separator"); heading.textContent = `${day(j.ts)} · ${zone(j.ts)}`;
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
$("#feed").addEventListener("click", (e) => {
  const m = e.target.closest("[data-more]"); if (!m) return;
  const collapsed = m.closest(".entry").querySelector(".entry-body").classList.toggle("clamp");
  m.setAttribute("aria-expanded", String(!collapsed)); m.textContent = collapsed ? "Show more" : "Show less";
});
export async function loadJournal() {
  const rows = await api(`/api/journal?limit=${PAGE + 1}`);
  state.oldest = { "": pageEnd(rows) }; state.paged = 0;
  state.journal = rows; state.lastId = rows.length ? rows[0].id : 0;
  // After a run of restarts the first page is all system entries, and the check-in still needs the latest real one.
  if (rows.length && rows.every((j) => j.kind === "system"))
    mergeJournal(await api(`/api/journal?limit=1&kind=${KINDS.filter(([k]) => k !== "system").flatMap(([, , kinds]) => kinds).join(",")}`));
  renderFeed(); renderCheckin();
  connectStream();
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
    if (["test", "decision"].includes(j.kind) && state.tab === "research" && !$("#drawer-root").innerHTML) renderTab();
  });
  es.onopen = () => { $("#live-badge").className = "badge ok"; $("#live-badge").innerHTML = '<span class="dot"></span>live'; };
  es.onerror = () => { $("#live-badge").className = "badge bad"; $("#live-badge").innerHTML = '<span class="dot"></span>reconnecting'; };
}
