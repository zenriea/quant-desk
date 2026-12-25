// The search dialog (Ctrl or Cmd and K): pages, symbols, strategies, ideas, the journal, the glossary and a few actions. Loaded on its first use.
import { journalPresentation, readable, strategyName } from "../ui-model.mjs";
import { match, pieces, remember, search, words } from "../search-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { api } from "../core/api.mjs";
import { day, esc } from "../core/format.mjs";
import { lang, t } from "../core/i18n.mjs";
import { goTo, operatorTab } from "../core/nav.mjs";
import { EXP_STATUS, fail } from "../components/ui.mjs";
import { canWrite, writeSummary } from "./summary.mjs";
import { openExperiment, openStrategy } from "./details.mjs";

const RECENT = "qd-searches", FEW = 5, KEEP_MS = 60000;
const GROUP = { recent: t("Recent searches"), suggestions: t("Suggestions"), pages: t("Pages"), symbols: t("Symbols"), strategies: t("Strategies and probes"), ideas: t("Ideas and tests"),
  actions: t("Actions"), glossary: t("Glossary"), journal: t("Journal") };

/* ------------------------------------------------------------------ where a result leads */
async function show(page, selector, focus = selector) {
  goTo(page);
  for (let i = 0; i < 60; i++) {  // a records tab fetches its content first
    const el = $(selector);
    if (el?.checkVisibility()) { el.scrollIntoView({ block: "start" }); $(focus)?.focus({ preventScroll: true }); return; }
    await new Promise((done) => setTimeout(done, 50));
  }
}
function openJournal(query) {
  goTo("journal");
  const field = $("#journal-search");
  field.value = query;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
// Shows a button of the top bar and presses nothing.
const pointAt = (selector) => { const button = $(selector); button.scrollIntoView({ block: "nearest" }); button.focus(); };

const PAGES = [
  ["overview", t("Lobby"), t("Account value, summary, open positions and recent events")],
  ["performance", t("Scoreboard"), t("How the paper account is doing, next to simply holding the market and next to rivals that follow one fixed rule.")],
  ["journal", t("Journal"), t("Everything the desk did and why, in the order it happened.")],
  ["market", t("Market"), t("Prices, the state of each market, and what a crash would do to this account.")],
  ["orders", t("Orders"), t("Every simulated order and fill, and why each closed trade was made.")],
  ["research", t("Research"), t("Every idea the analyst has tested, and how each one did on data it had never seen.")],
  ["strategies", t("Strategies"), t("The rules trading paper money, and the ones that were retired.")],
  ["pipeline", t("Gates"), t("Every idea has to pass the same fixed checks before it may trade. Most do not.")],
  ["floor", t("Trading floor"), t("The analyst, every strategy and probe, and the rivals. Each one acts out its latest recorded result.")],
  ["time", t("Time machine"), t("Pick any past moment and see what the desk knew, held and decided then.")],
  ["graveyard", t("Graveyard"), t("Ideas that failed and strategies that were retired. Nothing is deleted.")],
  ["limits", t("Limits and controls"), t("The rules the analyst has to obey. Only you can change them.")],
  ["system", t("System"), t("The machinery: the ledger, scheduled jobs, AI calls and the audit log.")],
];
const pages = () => [
  ...PAGES.filter(([key]) => !operatorTab(key) || isOperator()).map(([key, title, sub]) => ({ key, title, sub, keywords: key, run: () => goTo(key) })),
  { title: t("Open positions"), sub: t("Lobby"), run: () => show("overview", ".positions-card", "#overview") },
  { title: t("Rivals"), sub: t("Scoreboard"), run: () => show("performance", "#league-heading") },
  { title: t("Crash test for this account"), sub: t("Market"), run: () => show("market", "#crash", "#crash-form input") },
  ...isOperator() ? [
    { title: t("Ask the desk"), sub: t("Journal"), run: () => { if ($("#ask-panel")?.hidden) $("#btn-ask").click(); return show("journal", "#ask-input"); } },
    { title: t("Test your own idea"), sub: t("Research"), run: () => show("research", "#idea-text") },
  ] : [],
].map((item) => ({ ...item, group: "pages" }));

function actions({ showShortcuts }) {
  const controls = state.s?.controls, rounded = document.documentElement.dataset.corners === "round";
  const look = (name, value) => () => $(`#look [name="look-${name}"][value="${value}"]`).click();
  return [
    { title: $("#btn-theme").title, sub: t("Appearance"), run: () => $("#btn-theme").click() },
    { title: rounded ? t("Use square corners") : t("Use rounded corners"), sub: t("Appearance"), run: look("corners", rounded ? "square" : "round") },
    { title: lang === "tr" ? "English" : "Türkçe", sub: t("Change the language"), keywords: "language dil english turkish ingilizce türkçe", run: look("lang", lang === "tr" ? "en" : "tr") },
    { title: t("Keyboard shortcuts"), sub: t("Every key the desk listens to"), run: showShortcuts },
    ...!isOperator() || !controls ? [] : [
      ...canWrite() ? [{ title: t("Write the summary with AI"), sub: t("Asks the AI once, for the card in the lobby"), run: () => { goTo("overview"); writeSummary(); } }] : [],
      ...controls.emergency_stop ? [{ title: t("Clear emergency stop"), keywords: "stop", sub: t("Shows the button, presses nothing"), run: () => pointAt("#btn-clear-stop") }] : [
        controls.paused ? { title: t("Resume agent"), keywords: "resume", sub: t("Shows the button, presses nothing"), run: () => pointAt("#btn-pause") }
          : { title: t("Pause agent"), keywords: "pause stop", sub: t("No new research or positions. Exits, fills and risk monitoring continue."), run: () => $("#btn-pause").click() },
        { title: t("Emergency stop"), keywords: "stop", sub: t("Shows the button, presses nothing"), run: () => pointAt("#btn-stop") }],
    ],
  ].map((item) => ({ ...item, group: "actions" }));
}

/* ------------------------------------------------------------------ what the desk knows, asked for when the dialog opens */
let records = { at: 0, items: [], error: "" };
async function loadRecords() {
  if (Date.now() - records.at < KEEP_MS) return;
  const [universe, strategies, experiments] = await Promise.all(["/api/universe", "/api/strategies", "/api/experiments?limit=500"].map((path) => api(path)));
  const held = new Set((state.s?.positions ?? []).map((p) => p.symbol)), crypto = new Set(universe.CRYPTO);
  const symbols = [...new Set([...held, ...universe.NASDAQ, ...universe.CRYPTO])];
  records = { at: Date.now(), items: [
    ...symbols.map((symbol) => ({ group: "symbols", title: symbol, sub: `${crypto.has(symbol) || symbol.includes("-") ? t("Crypto") : t("US stock")}${held.has(symbol) ? `, ${t("held now")}` : ""}`,
      run: () => { state.symbol = symbol; goTo("market"); } })),
    ...strategies.map((s) => ({ group: "strategies", title: `${strategyName(s.name)} v${s.version}`, probe: Boolean(s.probe), keywords: `#${s.id} ${s.name}`,
      sub: s.status === "retired" ? t("No longer trades") : t("Trades paper money now"), run: () => openStrategy(s.id).catch(fail) })),
    ...experiments.map((e) => ({ group: "ideas", title: readable(e.title), keywords: `#${e.id}`, sub: `#${e.id}, ${EXP_STATUS[e.status] ?? e.status}`, run: () => openExperiment(e.id).catch(fail) })),
  ] };
}

/* ------------------------------------------------------------------ the dialog */
const saved = () => { try { return JSON.parse(localStorage.getItem(RECENT)) ?? []; } catch { return []; } };
const save = (list) => { try { localStorage.setItem(RECENT, JSON.stringify(list)); } catch { /* private window */ } };

let dialog = null;
export function toggleSearch(help) {
  if (dialog) dialog.close(); else openSearch(help);
}
function openSearch(help) {
  const d = dialog = document.createElement("dialog");
  d.className = "search-dialog";
  d.setAttribute("aria-label", t("Search"));
  d.innerHTML = `<div class="search-top"><input type="text" id="search-input" role="combobox" aria-expanded="true" aria-controls="search-list" aria-autocomplete="list" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="100"
      aria-label="${t("Search the desk")}" placeholder="${t("Page, symbol, idea or a word")}"><button type="button" class="btn small" id="search-close">${t("Close")}</button></div>
    <div class="search-list" id="search-list" role="listbox" aria-label="${t("Results")}"></div>
    <div class="search-notes" id="search-notes" role="status"></div><div class="sr-only" id="search-count" role="status"></div>
    <div class="search-keys" aria-hidden="true"><span><kbd>↑</kbd> <kbd>↓</kbd> ${t("to choose")}</span><span><kbd>Enter</kbd> ${t("to open")}</span><span><kbd>Esc</kbd> ${t("to close")}</span></div>`;
  const field = $("#search-input", d), list = $("#search-list", d), notes = $("#search-notes", d);
  const opened = new Set();                              // groups shown in full
  let shown = [], active = 0, loading = true, broken = "", journal = { query: "", rows: [], state: "" }, timer, asking;

  const query = () => field.value.trim();
  function groups() {
    const q = query();
    if (!q) {
      const recent = saved().map((text) => ({ group: "recent", title: text, keep: true, run: () => { field.value = text; changed(); } }));
      if (recent.length) recent.push({ group: "recent", title: t("Clear recent searches"), quiet: true, keep: true, run: () => { save([]); draw(); } });
      const here = document.documentElement.dataset.room, places = pages().filter(({ key }) => key && key !== here);
      return [["recent", recent], ["suggestions", [...places.slice(0, 4), ...actions(help).slice(-3)]]].filter(([, items]) => items.length).map(([group, items]) => [group, items.map((item) => ({ item, marks: [] })), true]);
    }
    const found = search([...pages(), ...records.items, ...actions(help), ...help.glossary.map(([title, sub]) => ({ group: "glossary", title, sub, run: () => help.showGlossary(title) }))], q);
    // The journal answers later than the rest, so it stands last: nothing above it moves when it arrives.
    if (journal.rows.length) found.push(["journal", journal.rows.map((item) => match(item, q) ?? { item, marks: [] })]);
    return found;
  }
  function draw() {
    const parts = [], q = query(), was = active && shown[active];
    shown = [];
    const option = (item, marks) => {
      const i = shown.push(item) - 1;
      return `<div role="option" id="search-${i}" data-i="${i}" class="${item.quiet ? "quiet" : ""}" aria-selected="false"><span class="search-title">${pieces(item.title, marks).map(([text, on]) => on ? `<mark>${esc(text)}</mark>` : esc(text)).join("")}</span>${
        item.probe ? `<span class="probe-chip">${t("Probe")}</span>` : ""}${item.sub ? `<span class="search-sub">${esc(item.sub)}</span>` : ""}</div>`;
    };
    let total = 0;
    for (const [group, found, all] of groups()) {
      const open = all || opened.has(group), rest = found.length - FEW;
      total += found.length;
      parts.push(`<div role="group" aria-labelledby="search-g-${group}"><div class="search-h" id="search-g-${group}">${GROUP[group]}${all ? "" : ` <span class="muted">${found.length}${group === "journal" && journal.more ? "+" : ""}</span>`}</div>${
        found.slice(0, open || rest === 1 ? undefined : FEW).map(({ item, marks }) => option(item, marks)).join("")}${
        !open && rest > 1 ? option({ title: t("Show {n} more", { n: rest }), quiet: true, keep: true, run: () => { opened.add(group); draw(); } }, []) : ""}${
        group === "journal" ? option({ title: t("Open all matches in the journal"), quiet: true, run: () => openJournal(q) }, []) : ""}</div>`);
    }
    list.innerHTML = parts.join("");
    const lines = [];
    if (q && !shown.length && !loading && !["waiting", "asking"].includes(journal.state)) lines.push(`<b>${t("Nothing found for “{query}”", { query: esc(q) })}</b><p>${t("Try a symbol such as NVDA, the name of a page, or one word of a journal entry.")}</p>`);
    if (loading) lines.push(`<p>${t("Loading symbols, strategies and ideas…")}</p>`);
    if (broken) lines.push(`<p class="err">${t("Symbols, strategies and ideas could not be loaded: {error}", { error: esc(broken) })} <button type="button" class="link" data-again="records">${t("Try again")}</button></p>`);
    if (["waiting", "asking"].includes(journal.state)) lines.push(`<p>${t("Searching the journal…")}</p>`);
    if (journal.state === "failed") lines.push(`<p class="err">${t("The journal could not be searched: {error}", { error: esc(journal.error) })} <button type="button" class="link" data-again="journal">${t("Try again")}</button></p>`);
    notes.innerHTML = lines.join("");
    $("#search-count", d).textContent = q ? t("{n} results", { n: total }) : "";
    field.setAttribute("aria-expanded", String(shown.length > 0));
    // A result chosen with the arrows stays chosen when others arrive around it.
    const still = was ? shown.findIndex((item) => item.group === was.group && item.title === was.title) : -1;
    select(still < 0 ? Math.min(active, shown.length - 1) : still);
  }
  function select(i, scroll = true) {
    active = Math.max(0, i);
    list.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
    const option = $(`#search-${active}`, list);
    if (!option) { field.removeAttribute("aria-activedescendant"); return; }
    option.setAttribute("aria-selected", "true");
    field.setAttribute("aria-activedescendant", option.id);
    if (scroll) (active ? option : list.firstElementChild).scrollIntoView({ block: "nearest" });
  }
  function choose(i) {
    const item = shown[i];
    if (!item) return;
    if (item.keep) { item.run(); field.focus(); return; }
    if (query()) save(remember(saved(), query()));
    d.close();
    item.run();
  }
  async function askJournal() {
    asking?.abort();
    const q = query(), mine = asking = new AbortController();
    journal.state = "asking"; draw();
    try {
      const rows = await api(`/api/journal?limit=${FEW + 1}&q=${encodeURIComponent(q)}`, { signal: mine.signal });
      if (mine.signal.aborted) return;
      journal = { state: "done", more: rows.length > FEW, rows: rows.slice(0, FEW).map((j) => ({ group: "journal", title: readable(journalPresentation(j).title), sub: day(j.ts), run: () => openJournal(`#${j.id}`) })) };
    } catch (err) {
      if (mine.signal.aborted) return;
      journal = { state: "failed", rows: [], error: err.message };
    }
    draw();
  }
  function changed() {
    asking?.abort(); clearTimeout(timer);
    active = 0; opened.clear();
    // Until the new answer is here, the entries of the last one stay as far as they still fit.
    const wide = words(query()).join("").length >= 2;
    journal = { rows: wide ? journal.rows.filter((item) => match(item, query())) : [], state: wide ? "waiting" : "" };
    if (wide) timer = setTimeout(askJournal, 250);
    draw();
  }
  async function load() {
    loading = true; broken = "";
    try { await loadRecords(); } catch (err) { broken = err.message; }
    loading = false;
    if (d.open) draw();
  }

  field.addEventListener("input", changed);
  d.addEventListener("keydown", (event) => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.target !== field) return;
    const move = { ArrowDown: (active + 1) % shown.length, ArrowUp: (active - 1 + shown.length) % shown.length, Home: 0, End: shown.length - 1 }[event.key];
    if (event.key === "Enter") choose(active);
    else if (move === undefined || event.shiftKey || !shown.length) return;
    else select(move);
    event.preventDefault();
  });
  list.addEventListener("pointermove", (event) => { const i = event.target.closest("[data-i]")?.dataset.i; if (i != null && +i !== active) select(+i, false); });
  list.addEventListener("mousedown", (event) => event.preventDefault());  // the keyboard stays in the field
  d.addEventListener("click", (event) => {
    if (event.target === d || event.target.closest("#search-close")) { d.close(); return; }
    const option = event.target.closest("[data-i]"), again = event.target.closest("[data-again]")?.dataset.again;
    if (option) choose(+option.dataset.i);
    if (again === "records") { load(); draw(); field.focus(); }
    if (again === "journal") { askJournal(); field.focus(); }
  });
  d.addEventListener("close", () => { asking?.abort(); clearTimeout(timer); d.remove(); dialog = null; });
  document.body.append(d);
  d.showModal();
  field.focus();
  load(); draw();
}
