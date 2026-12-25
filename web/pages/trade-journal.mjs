// The trade journal: closed trades and the operator's notes as a list, a calendar and what repeats. The desk's own log is in journal.mjs.
import { dayKey, dayTime, dayTotals, exitKind, filterDayNotes, filterTrades, groupTrades, heldFor, joinTrades, MIN_PATTERN, MIN_TRADES, monthGrid, monthOf, NO_FILTER,
  pnlBars, rangeDays, shiftMonth, sortTrades, tradeStats } from "../journal-model.mjs";
import { dateFormat, formatMoney } from "../ui-model.mjs";
import { $, isOperator } from "../core/state.mjs";
import { day, dt, esc, num, pct, rich, until } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { goTo } from "../core/nav.mjs";
import { plural, t } from "../core/i18n.mjs";
import { arrow, MARK, moreButton, segments, stateBox } from "../components/ui.mjs";
import { describe, EMOTION, forgetNotes, loadNotes, mistakeText, noteBox, noteLine, notes, unsaved } from "./trade-notes.mjs";

const now = () => Date.now() / 1000;
const cash = (v, digits = Math.abs(v) < 1000 ? 2 : 0) => { const text = formatMoney(v, digits); return v > 0 && /[1-9]/.test(text) ? `+${text}` : text; };
const span = (seconds) => until(now() + seconds);  // until() counts from now
export const shortDay = (ts) => dateFormat({ month: "short", day: "numeric", ...(new Date(ts * 1000).getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) }).format(ts * 1000);
const tone = (v, probe) => v > 0 ? `gain${probe ? " probe" : ""}` : v < 0 ? "loss" : "";
const allProbes = (trades) => trades.every((x) => x.probe);
const PROBE = `<span class="probe-chip">${t("Probe")}</span>`;
const chevron = (d) => `<svg class="mark-svg" viewBox="0 0 16 16" aria-hidden="true"><path d="${d}"/></svg>`;

// ---------------------------------------------------------------- what a filter or a group is called
const DIM = { symbol: t("Symbol"), strategy: t("Strategy"), side: t("Direction"), result: t("Result"), exit: t("How it closed"), hold: t("Holding time"), weekday: t("Closed on"),
  noted: t("Note"), setup: t("Setup"), tag: t("Tag"), mistake: t("Mistake"), emotion: t("Feeling"), plan: t("Followed the plan") };
const NAMES = {
  side: { long: t("Long"), short: t("Short") }, result: { won: t("Winners"), lost: t("Losers"), costs: t("Lost only to costs") },
  exit: { rule: t("Exit rule"), stop: t("Stop-loss"), target: t("Take-profit"), time: t("Time limit"), rotation: t("Rotated out"), pair: t("Other half closed"), leftover: t("Leftover closed"),
    ordered: t("Closed on request"), other: t("Other reason") },
  hold: { day: t("Under a day"), days: t("1 to 3 days"), week: t("3 to 7 days"), month: t("1 to 4 weeks"), longer: t("Over 4 weeks") },
  noted: { yes: t("With a note"), no: t("Without a note") }, plan: { yes: t("Yes"), no: t("No") }, emotion: EMOTION };
const nameOf = (by, key) => by === "strategy" ? rows.find((x) => String(x.strategy_id) === key)?.strategy ?? key : by === "mistake" ? mistakeText(key)
  : by === "weekday" ? dateFormat({ weekday: "long" }).format((dayTime("2026-12-21") + key * 86400) * 1000) : NAMES[by]?.[key] ?? key;
const MINE = ["noted", "setup", "tag", "mistake", "emotion", "plan"];  // from the operator's notes, so a viewer has none of these
const RANGES = [["all", t("All")], ["today", t("Today")], ["week", t("7 days")], ["days30", t("30 days")], ["month", t("This month")], ["days", t("Dates")]];

// ---------------------------------------------------------------- the four views
const VIEW_STORAGE = "qd-journal-view", VIEWS = [["trades", t("Closed trades")], ["calendar", t("Calendar")], ["patterns", t("Patterns")], ["log", t("Desk log")]];
let view = "trades", chosen = view, linked = "", fresh = true;
try { const saved = localStorage.getItem(VIEW_STORAGE); if (VIEWS.some(([key]) => key === saved)) chosen = saved; } catch {}
$("#journal-views").innerHTML = segments("journal-view", t("Journal"), VIEWS, chosen);
export function showView(key) {
  view = key;
  document.querySelectorAll("[data-journal-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.journalView === key)));
  $("#journal-log").hidden = $("#live-badge").hidden = key !== "log"; $("#trade-journal").hidden = key === "log"; $("#trade-journal").dataset.view = key;
  $("#journal-lead").textContent = key === "log" ? t("Everything the desk did and why, in the order it happened.") : t("Every closed trade, and what it made after costs.");
  draw(); wake();
}
$("#journal-views").addEventListener("click", (e) => {
  const button = e.target.closest("[data-journal-view]"); if (!button) return;
  chosen = button.dataset.journalView;
  try { localStorage.setItem(VIEW_STORAGE, chosen); } catch {}
  showView(chosen);
});
// "Open the journal" and the check-in's latest entry are about the desk's own log, whatever tab was used last.
document.addEventListener("click", (e) => { if (e.target.closest('#overview [data-nav="journal"]:not(.nav-item)')) linked = "log"; }, true);
// Coming from another page or signing in shows the tab that was chosen last, or the one the link was about.
export function openJournal(arriving) { if (arriving || fresh || linked) showView(linked || chosen); linked = ""; fresh = false; }

// ---------------------------------------------------------------- data
let data = null, rows = [], problem = "", stale = true, loading = false;
let filter = { ...NO_FILTER, by: {} }, sort = { key: "closed", dir: -1 }, shown = {}, month = monthOf(dayKey(now()));
const PAGE = 12, GROUP_PAGE = 5;
const open = new Map(), days = new Map();  // a trade's details and a day's note keep their element, so a redraw never touches what is being written
const isOpen = () => $("#dashboard").dataset.view === "journal" && view !== "log" && !$("#app").classList.contains("hidden");
async function load() {
  if (loading) return;
  loading = true; stale = false; problem = "";
  try { [data] = await Promise.all([api("/api/journal/trades"), loadNotes()]); } catch (err) { problem = err.message; }
  loading = false; draw();
  if (problem) stale = true; else wake();  // a failure is tried again on the next visit, not at once
}
// Loaded when the page is looked at, and again after a fill, because it may have closed a trade.
function wake() { if (stale && isOpen() && !document.hidden) load(); }
document.addEventListener("visibilitychange", wake);
export const tradesChanged = () => { stale = true; wake(); };
// Every sign-in starts over. An operator's unsaved note survives a session that ended; nobody else gets to see it.
export function resetTrades() {
  data = null; problem = ""; stale = fresh = true; filter = { ...NO_FILTER, by: {} }; shown = {}; open.clear(); days.clear();
  forgetNotes({ drafts: !isOperator() });
  $("#trade-view").replaceChildren(); buildFilters();
}
new MutationObserver(() => { if ($("#app").classList.contains("hidden")) resetTrades(); }).observe($("#app"), { attributeFilter: ["class"] });

// ---------------------------------------------------------------- filters
function buildFilters() {
  $("#trade-filters").innerHTML = `<div class="tj-bar"><input type="search" class="sel" id="trade-search" aria-label="${t("Search trades")}" placeholder="${
      isOperator() ? t("Symbol, strategy or words of a note") : t("Symbol or strategy")}" maxlength="120" autocomplete="off">
    <span class="tj-range">${segments("range", t("Closed in"), RANGES, filter.range)}</span>
    <span class="tj-dates" hidden><label>${t("From")} <input type="date" class="sel" data-date="from"></label><label>${t("To")} <input type="date" class="sel" data-date="to"></label></span>
    <label class="tj-check"><input type="checkbox" data-probes checked> ${t("Include probes")}</label>
    <button type="button" class="btn small" data-picks aria-expanded="false" aria-controls="trade-picks">${t("More filters")}</button></div>
    <div class="tj-picks" id="trade-picks" hidden>${Object.entries(DIM).filter(([by]) => isOperator() || !MINE.includes(by)).map(([by, label]) =>
      `<label>${label} <select class="sel" data-by="${by}"></select></label>`).join("")}</div>
    <div class="tj-active" hidden></div>`;
}
// The search leads to the trades whose symbol, strategy or note holds these words.
export function openTrades(q) { goTo("journal"); showView("trades"); daysOpen = true; filter = { ...NO_FILTER, by: {}, q }; shown = {}; draw(); }
function setFilter(change) { filter = { ...filter, ...change }; shown = {}; draw(); }
const pick = (by, key) => { const { [by]: _, ...rest } = filter.by; return { by: key ? { ...rest, [by]: key } : rest }; };
function rangeText() {
  const [from, to] = rangeDays(filter), name = (d) => day(dayTime(d));
  return filter.range !== "days" ? RANGES.find(([key]) => key === filter.range)[1] : from === to ? name(from) : !to ? t("From {day}", { day: name(from) })
    : !from ? t("Until {day}", { day: name(to) }) : `${name(from)} – ${name(to)}`;
}
const active = () => [filter.q.trim() && ["q", `“${filter.q.trim()}”`], filter.range !== "all" && (filter.range !== "days" || filter.from || filter.to) && view !== "calendar" && ["range", rangeText()],
  !filter.probes && ["probes", t("Without probes")], ...Object.entries(filter.by).map(([by, key]) => [by, `${DIM[by]}: ${nameOf(by, key)}`])].filter(Boolean);
function drawFilters(found) {
  const bar = $("#trade-filters"), chips = active(), picks = $("#trade-picks"), search = $("#trade-search");
  bar.hidden = !rows.length;
  if (search.value.trim() !== filter.q.trim()) search.value = filter.q;
  bar.querySelectorAll("[data-range]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.range === filter.range)));
  $(".tj-range", bar).hidden = view === "calendar"; $(".tj-dates", bar).hidden = filter.range !== "days" || view === "calendar";
  for (const input of bar.querySelectorAll("[data-date]")) if (input !== document.activeElement) input.value = filter[input.dataset.date];
  $("[data-probes]", bar).checked = filter.probes;
  if (!picks.hidden) for (const select of picks.querySelectorAll("select")) {
    const { by } = select.dataset, options = `<option value="">${t("All")}</option>${groupTrades(rows, by).map(({ key, n }) => `<option value="${esc(key)}">${esc(nameOf(by, key))} (${n})</option>`).join("")}`;
    if (select.filled !== options) select.innerHTML = select.filled = options;  // only when they change, so an open list stays open
    select.value = filter.by[by] ?? "";
  }
  const strip = $(".tj-active", bar);
  strip.hidden = !chips.length;
  strip.innerHTML = chips.length ? `<span role="status">${t("{shown} of {total}", { shown: found.length, total: rows.length })}</span>${chips.map(([key, text]) =>
    `<button type="button" class="tj-chip" data-drop="${key}" aria-label="${esc(t("Remove the filter {filter}", { filter: text }))}">${esc(text)}${MARK.fail}</button>`).join("")}
    <button type="button" class="link" data-drop="">${t("Clear all")}</button>` : "";
}
$("#trade-filters").addEventListener("input", (e) => { if (e.target.id === "trade-search") setFilter({ q: e.target.value }); });
$("#trade-filters").addEventListener("change", (e) => {
  const { by, date } = e.target.dataset;
  if (by) setFilter(pick(by, e.target.value));
  else if (date) setFilter({ [date]: e.target.value });
  else if (e.target.matches("[data-probes]")) setFilter({ probes: e.target.checked });
});
$("#trade-filters").addEventListener("click", (e) => {
  const range = e.target.closest("[data-range]"), picks = e.target.closest("[data-picks]"), drop = e.target.closest("[data-drop]");
  if (range) setFilter({ range: range.dataset.range });
  else if (picks) { const box = $("#trade-picks"); box.hidden = !box.hidden; picks.setAttribute("aria-expanded", String(!box.hidden)); draw(); }
  else if (drop) {
    const { drop: key } = drop.dataset;
    setFilter(key === "" ? { ...NO_FILTER, by: {} } : key === "range" ? { range: "all", from: "", to: "" } : key in NO_FILTER ? { [key]: NO_FILTER[key] } : pick(key, ""));
    $("#trade-search").focus({ preventScroll: true });
  }
});

// ---------------------------------------------------------------- drawing
function draw() {
  if (!isOpen()) return;
  const box = $("#trade-view"), on = box.contains(document.activeElement) ? document.activeElement : null;
  const name = on && [...on.attributes].find((a) => a.name.startsWith("data-"));  // every control here has one, which finds it again
  rows = data ? joinTrades(data, notes, describe) : [];
  const found = filterTrades(rows, view === "calendar" ? { ...filter, range: "all" } : filter);  // the calendar has its own months
  drawFilters(found);
  box.innerHTML = !data ? (problem ? stateBox("error", t("The trades could not be loaded"), problem, "trades") : stateBox("loading", t("Loading the trades")))
    : { trades: tradesHTML, calendar: calendarHTML, patterns: patternsHTML }[view](found);
  for (const [id, { el, note }] of open) { if (note) note.refresh(); $(`[data-detail="${id}"]`, box)?.append(el); }
  for (const [key, { box: el, refresh }] of days) { refresh(); $(`[data-day-note="${key}"]`, box)?.append(el); }
  if (on) (on.isConnected ? on : name && $(`[${name.name}="${CSS.escape(name.value)}"]`, box) || $("#journal")).focus({ preventScroll: true });
}

function statsHTML(found) {
  const s = tradeStats(found), few = t("from {n} trades", { n: MIN_TRADES });
  const cell = (label, value, note = "") => `<div><dt>${label}</dt><dd class="num">${value ?? "–"}</dd><dd class="muted">${note}</dd></div>`;
  return `<dl class="tj-stats">
    ${cell(t("Trades"), s.n, t("{wins} won, {losses} lost", s))}
    ${cell(t("Net P&L"), arrow(s.net) + cash(s.net), t("after costs"))}
    ${cell(t("Win rate"), s.winRate == null ? null : pct(s.winRate, 0, false), s.winRate == null ? few : "")}
    ${cell(t("Average return"), s.avgReturn == null ? null : pct(s.avgReturn), s.avgReturn == null ? few : t("per trade"))}
    ${cell(t("Profit factor"), s.profitFactor == null ? null : num(s.profitFactor), s.profitFactor != null ? t("money won / lost") : s.n < MIN_TRADES ? few : t("no loss yet"))}
    ${cell(t("Reward to risk"), s.rewardToRisk == null ? null : num(s.rewardToRisk), s.rewardToRisk != null ? t("{win} against {loss}", { win: cash(s.avgWin), loss: cash(-s.avgLoss) })
      : s.n < MIN_TRADES ? few : s.wins ? t("no loss yet") : t("no win yet"))}
    ${cell(t("Best and worst"), s.n > 1 ? `${cash(s.best.pnl)} <span class="muted">/</span> ${cash(s.worst.pnl)}` : null, s.n > 1 ? `${esc(s.best.symbol)} / ${esc(s.worst.symbol)}` : t("from {n} trades", { n: 2 }))}
    ${cell(t("Time held"), s.avgHeld == null ? null : span(s.avgHeld), s.avgHeld == null ? few : t("on average"))}</dl>`;
}

// The running total above, what each trade or period made below. Both share the horizontal axis, so a bar stands under its step.
const UNIT = { trade: t("Net P&L, trade by trade"), day: t("Net P&L, day by day"), week: t("Net P&L, week by week"), month: t("Net P&L, month by month") };
let bars = [];
function chartHTML(found) {
  const chart = pnlBars(found), n = chart.bars.length, totals = chart.bars.map((b) => b.total), made = chart.bars.map((b) => b.pnl);
  bars = chart.bars;
  if (!n) return "";
  const scale = (list) => { const top = Math.max(0, ...list), size = top - Math.min(0, ...list) || 1; return (v) => (top - v) / size * 100; };
  const line = scale(totals), bar = scale(made), x = (i) => (i + .5) / n * 100, high = Math.max(...totals), low = Math.min(...totals);
  const first = shortDay(bars[0].trades[0].closed), last = shortDay(bars.at(-1).trades.at(-1).closed);
  const kinds = [[made.some((v, i) => v > 0 && !allProbes(bars[i].trades)), "gain", t("gain")], [made.some((v, i) => v > 0 && allProbes(bars[i].trades)), "gain probe", t("gain, probes only")], [made.some((v) => v < 0), "loss", t("loss")]];
  return `<figure class="pnl"><figcaption><b>${UNIT[chart.unit]}</b> <span class="pnl-keys">${kinds.filter(([there]) => there).map(([, cls, text]) => `<span><i class="${cls}"></i>${text}</span>`).join("")}</span><span class="pnl-tip num" aria-hidden="true"></span></figcaption>
    <div class="pnl-plot" role="img" aria-label="${esc(t("Running total of {n} trades from {from} to {to}. It ends at {end}; the highest point was {high} and the lowest {low}.",
      { n: found.length, from: first, to: last, end: cash(totals.at(-1)), high: cash(high), low: cash(low) }))}">
      <div class="pnl-line"><svg viewBox="0 0 100 100" preserveAspectRatio="none"><path class="zero" d="M0 ${line(0)}H100"/><path d="M${totals.map((v, i) => `${x(i).toFixed(2)} ${line(v).toFixed(2)}`).join("L")}"/></svg>
        <i class="pnl-end" style="left:${x(n - 1)}%;top:${line(totals.at(-1))}%"></i><span class="num pnl-high">${cash(Math.max(0, high))}</span><span class="num pnl-low">${cash(Math.min(0, low))}</span></div>
      <div class="pnl-bars"><i class="zero" style="top:${bar(0)}%"></i>${made.map((v, i) => `<i class="${tone(v, allProbes(bars[i].trades))}" style="left:${x(i).toFixed(2)}%;width:${80 / n}%;top:${Math.min(bar(v), bar(0)).toFixed(2)}%;height:${Math.abs(bar(v) - bar(0)).toFixed(2)}%"></i>`).join("")}</div>
      <i class="pnl-cross" hidden></i></div>
    <div class="pnl-dates muted num"><span>${first}</span><span>${last}</span></div></figure>`;
}
$("#trade-view").addEventListener("pointermove", (e) => {
  const plot = e.target.closest(".pnl-plot"), tip = $(".pnl-tip", $("#trade-view"));
  if (!plot) { if (tip?.textContent) { tip.textContent = ""; $(".pnl-cross", $("#trade-view")).hidden = true; } return; }
  const { left, width } = plot.getBoundingClientRect(), i = Math.min(bars.length - 1, Math.max(0, Math.floor((e.clientX - left) / width * bars.length))), { trades, pnl, total } = bars[i];
  tip.textContent = t("{when}: {pnl}, total {total}", { when: `${shortDay(trades[0].closed)}, ${trades.length === 1 ? trades[0].symbol : plural(trades.length, "1 trade", "{n} trades")}`, pnl: cash(pnl), total: cash(total) });
  Object.assign($(".pnl-cross", plot), { hidden: false }).style.left = `${(i + .5) / bars.length * 100}%`;
});

const HEAD = [["closed", t("Closed")], ["symbol", t("Symbol")], [null, t("Strategy")], ["pnl", t("Net P&L"), "r"], ["return", t("Return"), "r"], ["held", t("Held"), "r"], [null, t("How it closed")]];
function tradesHTML(found) {
  if (!rows.length) return stateBox("empty", t("No closed trades yet"), t("A trade appears here once the desk has closed a position, with its result after all simulated costs.")) + dayNotesHTML();
  const list = sortTrades(found, sort.key, sort.dir), count = shown.trades ?? PAGE;
  const th = ([key, label, cls = ""]) => key ? `<th class="${cls}" aria-sort="${key !== sort.key ? "none" : sort.dir > 0 ? "ascending" : "descending"}"><button type="button" class="sort" data-trade-sort="${key}">${label}<svg viewBox="0 0 10 10" aria-hidden="true"><path d="${
    key !== sort.key ? "M2 4l3-3 3 3M2 6l3 3 3-3" : sort.dir > 0 ? "M2 6l3-3 3 3" : "M2 4l3 3 3-3"}"/></svg></button></th>` : `<th class="${cls}">${label}</th>`;
  return `<div class="card tj-sum">${statsHTML(found)}${chartHTML(found)}<p class="muted tj-foot">${t("Reward to risk is realised. The desk records no planned stop price.")}</p></div>
    <div class="card tj-list">${!list.length ? stateBox("empty", t("No trade matches these filters"), t("Remove a filter above, or clear all of them.")) : `
    <div class="phone-sort"><label for="trade-sort">${t("Sort by")}</label><select class="sel" id="trade-sort" data-trade-order>${[["closed-", t("Newest first")], ["closed+", t("Oldest first")], ["pnl-", t("Largest gain first")],
      ["pnl+", t("Largest loss first")], ["return-", t("Best return first")], ["return+", t("Worst return first")], ["held-", t("Longest held first")], ["held+", t("Shortest held first")], ["symbol+", t("Symbol, A to Z")], ["symbol-", t("Symbol, Z to A")]]
      .map(([value, text]) => `<option value="${value}"${value === sort.key + (sort.dir > 0 ? "+" : "-") ? " selected" : ""}>${text}</option>`).join("")}</select></div>
    <table class="tbl trades-tbl"><thead><tr>${HEAD.map(th).join("")}${isOperator() ? `<th>${t("Note")}</th>` : ""}</tr></thead><tbody>${list.slice(0, count).map(rowHTML).join("")}</tbody></table>
    ${moreButton("trades", Math.min(count, list.length), list.length, PAGE * 2)}
    ${list.some((x) => x.pair) ? `<p class="muted tj-foot">${t("Each half of a pair is a trade of its own here.")}</p>` : ""}`}</div>${dayNotesHTML()}`;
}
function rowHTML(x) {
  const id = x.id, isIn = open.has(id), columns = HEAD.length + isOperator();
  const note = !isOperator() ? "" : `<td class="tj-note">${unsaved({ fill_id: id }) ? `<button type="button" class="link" data-write="${id}">${t("Not saved yet")}</button>` : x.note ? `<span class="tj-snip">${noteLine(x.note)}</span>`
    : `<button type="button" class="link" data-write="${id}" aria-label="${esc(t("Add a note on {symbol}, closed {day}", { symbol: x.symbol, day: shortDay(x.closed) }))}">${t("Add a note")}</button>`}</td>`;
  return `<tr class="clickable" data-row="${id}"><td class="num tj-day">${shortDay(x.closed)}</td>
    <td class="tj-symbol"><button type="button" class="row-toggle" data-trade="${id}" aria-expanded="${isIn}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg><b>${esc(x.symbol)}</b></button>${x.short ? ` <span class="muted">${t("short")}</span>` : ""}</td>
    <td class="tj-strategy" title="${esc(x.strategy)}">${x.probe ? PROBE : ""} ${esc(x.strategy)}</td>
    <td class="r num tj-pnl ${tone(x.pnl, x.probe)}">${arrow(x.pnl)}${cash(x.pnl)}</td><td class="r num tj-return">${pct(x.return)}</td><td class="r num tj-held">${span(heldFor(x))}</td>
    <td class="tj-exit">${nameOf("exit", exitKind(x.exit))}</td>${note}</tr>
    ${isIn ? `<tr class="detail-row"><td colspan="${columns}" data-detail="${id}"></td></tr>` : ""}`;
}

// ---------------------------------------------------------------- one trade
const OUTCOME = { won: t("It made money after costs."), costs: t("The price moved the right way, but costs were larger than the gain."), against: t("The price moved against it.") };
function verdict({ outcome, test, return: made }) {
  const said = OUTCOME[outcome], values = test && { average: pct(test.avg_trade_return), won: pct(test.win_rate ?? 0, 0, false), n: test.n_trades };
  if (!test) return `${said} ${t("This is one half of a pair, and only both halves together compare with the sealed test.")}`;
  if (test.avg_trade_return == null) return `${said} ${t("The test recorded no average trade to compare with.")}`;
  return `${said} ${made > test.avg_trade_return ? t("The sealed test averaged {average} per trade and won {won} of {n} trades, so this one was better than average. One trade alone proves little.", values)
    : t("The sealed test averaged {average} per trade and won {won} of {n} trades, so this one was worse than average. One trade alone proves little.", values)}`;
}
function storyHTML(s) {
  const why = (title, w) => `<dt>${title}</dt><dd>${rich(w.text)} <a href="#" data-order="${w.order_id}">${t("Order #{id}", { id: w.order_id })}</a>${w.rules.length ? `<div class="muted">${w.rules.map((x) => `<code>${esc(x)}</code>`).join(" ")}</div>` : ""}</dd>`;
  return `<dl class="tj-why">${why(s.short ? t("Why it sold short") : t("Why it bought"), s.entry)}${why(s.short ? t("Why it bought back") : t("Why it sold"), s.exit)}
    <dt>${t("Result")}</dt><dd>${verdict(s)}</dd></dl>
    <dl class="tj-facts">${[[t("Opened"), dt(s.opened_at)], [t("Closed"), dt(s.closed_at)], [s.short ? t("Sold for") : t("Paid"), formatMoney(s.paid, 2)], [t("Fees"), formatMoney(s.fees, 2)],
      [t("Spread and slippage"), t("about {amount}", { amount: formatMoney(s.slippage, 2) })], s.dividends && [t("Dividends"), cash(s.dividends)]].filter(Boolean).map(([label, value]) => `<div><dt>${label}</dt><dd class="num">${value}</dd></div>`).join("")}</dl>
    <a href="#" data-strat="${s.strategy_id}">${t("Open the strategy")}</a>`;
}
async function loadStory(id) {
  const el = open.get(id).el.firstElementChild;
  el.innerHTML = stateBox("loading", t("Loading the trade"));
  try { el.innerHTML = storyHTML(await api(`/api/journal/trades/${id}`)); } catch (err) { el.innerHTML = stateBox("error", t("The trade could not be loaded"), err.message, `trade-${id}`); }
}
function toggleTrade(id, write = false) {
  if (open.has(id) && !write) open.delete(id);
  else if (!open.has(id)) {
    const el = document.createElement("div"), x = rows.find((row) => row.id === id);
    el.className = "tj-detail"; el.innerHTML = "<div></div>";
    const note = isOperator() && noteBox({ fill_id: id }, t("Note on {symbol}, closed {day}", { symbol: x.symbol, day: shortDay(x.closed) }), draw);
    if (note) el.append(note.box);
    open.set(id, { el, note }); loadStory(id);
  }
  draw();
  if (write) open.get(id).note.edit();
}

// ---------------------------------------------------------------- notes about a day
const writing = new Set();
let daysOpen = null;  // until the reader decides, they show only while the page is about a single day
function dayNotesHTML() {
  if (!isOperator()) return "";
  const [from, to] = rangeDays(filter), today = dayKey(now()), only = from && from === to && from <= today ? from : "";
  const list = [...new Set([...(only ? [only] : []), ...writing, ...filterDayNotes(notes, filter, undefined, describe).map((n) => n.day)])], count = shown.days ?? 3;
  for (const key of list.slice(0, count)) if (!days.has(key)) days.set(key, noteBox({ day: key }, t("Note about {day}", { day: day(dayTime(key)) }), draw));
  return `<section class="card tj-days"><details${daysOpen ?? !!only ? " open" : ""}><summary data-days="1"><h2>${t("Notes about days")}</h2> <span class="muted">${list.length}</span></summary>
    ${list.length ? `<div class="tj-days-list">${list.slice(0, count).map((key) => `<div class="tj-day-note"><h3>${esc(dateFormat({ weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(dayTime(key) * 1000))}</h3><div data-day-note="${key}"></div></div>`).join("")}</div>` : `<p class="muted tj-foot">${t("Nothing written about a day here. A day’s note is for what no single trade explains.")}</p>`}
    ${moreButton("days", Math.min(count, list.length), list.length, 9)}</details>
    ${list.includes(today) ? "" : `<button type="button" class="btn small" data-write-day="${today}">${t("Write about today")}</button>`}</section>`;
}

// ---------------------------------------------------------------- calendar
function calendarHTML() {
  const found = filterTrades(rows, { ...filter, range: "days", from: `${month}-01`, to: `${month}-31` }), totals = dayTotals(found), today = dayKey(now()), thisMonth = monthOf(today);
  const written = new Set([...notes.filter((n) => n.day).map((n) => n.day), ...found.filter((x) => x.note).map((x) => x.day)]);
  const net = found.reduce((sum, x) => sum + x.pnl, 0), up = [...totals.values()].filter((d) => d.pnl > 0).length, down = [...totals.values()].filter((d) => d.pnl < 0).length;
  const weekday = (i, form) => dateFormat({ weekday: form }).format((dayTime("2026-12-21") + i * 86400) * 1000), first = [...totals.keys()].sort().at(-1) ?? (month === thisMonth ? today : `${month}-01`);
  const cell = (key) => {
    if (!key) return "<td></td>";
    const sum = totals.get(key), long = dateFormat({ weekday: "long", month: "long", day: "numeric" }).format(dayTime(key) * 1000), n = Number(key.slice(8));
    if (key > today) return `<td><span class="cal-day later">${n}</span></td>`;
    const said = sum ? plural(sum.n, "{day}: 1 trade, {pnl}. Show it.", "{day}: {n} trades, {pnl}. Show them.", { day: long, pnl: cash(sum.pnl) }) : t("{day}: no closed trades.", { day: long });
    return `<td><button type="button" class="cal-day ${sum ? tone(sum.pnl, sum.probes) : "none"}" data-day="${key}" tabindex="${key === first ? 0 : -1}"${key === today ? ' aria-current="date"' : ""} aria-label="${esc(written.has(key) ? `${said} ${t("There is a note.")}` : said)}">
      <span class="cal-n">${n}</span>${written.has(key) ? '<i class="cal-note"></i>' : ""}${sum ? `<small>${plural(sum.n, "1 trade", "{n} trades")}</small><b class="num">${cash(sum.pnl, Math.abs(sum.pnl) < 10 ? 2 : 0)}</b>` : ""}</button></td>`;
  };
  return `<div class="card tj-cal"><div class="cal-head"><button type="button" class="btn small" data-month="-1" aria-label="${t("Previous month")}">${chevron("m10 3-5 5 5 5")}</button>
      <h2>${esc(dateFormat({ month: "long", year: "numeric" }).format(dayTime(`${month}-01`) * 1000))}</h2>
      <button type="button" class="btn small" data-month="1" aria-label="${t("Next month")}"${month >= thisMonth ? " disabled" : ""}>${chevron("m6 3 5 5-5 5")}</button>
      ${month === thisMonth ? "" : `<button type="button" class="btn small" data-month="0">${t("This month")}</button>`}
      <p class="cal-total" role="status">${found.length ? `<b class="num">${arrow(net)}${cash(net)}</b> ${t("{trades}, {up} days up, {down} days down", { trades: plural(found.length, "1 trade", "{n} trades"), up, down })}` : t("No trades closed in this month.")}</p></div>
    <table class="cal"><thead><tr>${[0, 1, 2, 3, 4, 5, 6].map((i) => `<th scope="col" abbr="${esc(weekday(i, "long"))}">${esc(weekday(i, "short"))}</th>`).join("")}</tr></thead><tbody>${monthGrid(month).map((week) => `<tr>${week.map(cell).join("")}</tr>`).join("")}</tbody></table>
    <p class="muted tj-foot">${t("Net result of the trades closed on each day, in your own time zone. A violet day gained with probes only.")} ${isOperator() ? t("A square marks a day with a note. Choose a day to see its trades or write about it.") : t("Choose a day to see its trades.")}</p></div>`;
}
function moveMonth(by) { month = by ? shiftMonth(month, by) : monthOf(dayKey(now())); draw(); }

// ---------------------------------------------------------------- patterns
let compare = "desk";
const SETS = { desk: ["strategy", "symbol", "weekday", "hold", "exit"], mine: ["setup", "tag", "mistake", "emotion", "plan"] };
const SAID = { earning: t("earning so far"), losing: t("losing so far") };
function patternsHTML(found) {
  if (!rows.length) return stateBox("empty", t("No closed trades yet"), t("What repeats shows here once there are trades to compare."));
  if (!found.length) return stateBox("empty", t("No trade matches these filters"), t("Remove a filter above, or clear all of them."));
  // A group that every trade is in compares with nothing, so it has no mark.
  const dims = [...SETS.desk, ...(isOperator() ? SETS.mine : [])].map((by) => [by, groupTrades(found, by).map((g) => ({ ...g, by, mark: g.n < found.length ? g.mark : "all" }))]);
  const marked = dims.flatMap(([, groups]) => groups), top = (kind) => marked.filter((g) => g.mark === kind).sort((a, b) => Math.abs(b.net) - Math.abs(a.net)).slice(0, 4);
  const link = (by, key, text) => `<button type="button" class="link" data-group="${by}:${esc(key)}">${esc(text)}</button>`;
  const list = (kind, title) => `<div><h3>${kind === "losing" ? MARK.down : MARK.up}${title}</h3>${top(kind).length ? `<ul>${top(kind).map((g) => `<li title="${esc(nameOf(g.by, g.key))}">${link(g.by, g.key, `${DIM[g.by]}: ${nameOf(g.by, g.key)}`)} <span class="tj-figures">${g.probe ? PROBE : ""} <span class="num">${cash(g.net)}</span> <span class="muted">${plural(g.n, "1 trade", "{n} trades")}</span></span></li>`).join("")}</ul>`
    : `<p class="muted">${t("No group stands out.")}</p>`}</div>`;
  const tables = dims.filter(([by, groups]) => groups.length && (!isOperator() || SETS[compare].includes(by)));
  const table = ([by, groups]) => { const count = by === "weekday" || by === "hold" ? 7 : shown[by] ?? GROUP_PAGE; return `<section class="card tj-group"><table class="tbl"><thead><tr><th scope="col">${DIM[by]}</th><th scope="col" class="r">${t("Trades")}</th><th scope="col" class="r">${t("Won")}</th><th scope="col" class="r">${t("Net P&L")}</th><th scope="col" class="r">${t("Average return")}</th></tr></thead><tbody>
    ${groups.slice(0, count).map((g) => `<tr><td>${SAID[g.mark] ? `<span class="tj-mark" title="${SAID[g.mark]}">${g.mark === "losing" ? MARK.down : MARK.up}</span>` : ""}${link(by, g.key, nameOf(by, g.key))}${g.probe ? ` ${PROBE}` : ""}${SAID[g.mark] ? `<span class="sr-only"> ${SAID[g.mark]}</span>` : ""}</td><td class="r num">${g.n}</td>
      <td class="r num">${pct(g.winRate, 0, false)}</td><td class="r num">${cash(g.net)}</td><td class="r num">${pct(g.avgReturn)}</td></tr>`).join("")}</tbody></table>${moreButton(by, Math.min(count, groups.length), groups.length, 10)}</section>`; };
  return `<div class="card tj-so-far"><div><h2>${t("What repeats so far")}</h2><p class="muted tj-foot">${t("A group is marked from {n} trades on, and only when the result does not hang on its best or worst trade. Win rates and averages start at {min} trades. This is what happened so far, not proof of what comes next.", { n: MIN_PATTERN, min: MIN_TRADES })}</p></div>${list("losing", t("Losing so far"))}${list("earning", t("Earning so far"))}</div>
    ${isOperator() ? segments("compare", t("Compare by"), [["desk", t("What the desk did")], ["mine", t("What you noted")]], compare) : ""}
    ${tables.length ? `<div class="tj-groups">${tables.map(table).join("")}</div>` : stateBox("empty", t("No notes on these trades yet"), t("Setups, tags, mistakes and feelings are compared here once your notes have them."))}`;
}

// ---------------------------------------------------------------- clicks and keys
// A day of the calendar or a group of the patterns leads to its trades.
function showTrades(change) {
  filter = { ...filter, ...change }; shown = {}; daysOpen = null;
  showView("trades"); $("#journal").focus({ preventScroll: true }); scrollTo({ top: 0, behavior: "instant" });
}
$("#trade-view").addEventListener("click", (e) => {
  const at = (name) => e.target.closest(`[data-${name}]`), said = (el, name) => el.dataset[name];
  const write = at("write"), order = at("trade-sort"), more = at("more"), row = at("row"), cell = at("day"), step = at("month"), group = at("group"), set = at("compare"), retry = at("retry"), today = at("write-day"), notesOf = at("days");
  if (retry) { if (said(retry, "retry") === "trades") { load(); draw(); } else loadStory(Number(said(retry, "retry").slice(6))); }
  else if (write) toggleTrade(Number(said(write, "write")), true);
  else if (notesOf) daysOpen = !notesOf.parentElement.open;  // the browser opens and closes it
  else if (today) { writing.add(said(today, "writeDay")); daysOpen = true; draw(); days.get(said(today, "writeDay")).edit(); }
  else if (order) { const key = said(order, "tradeSort"); sort = { key, dir: key === sort.key ? -sort.dir : key === "symbol" ? 1 : -1 }; draw(); }
  else if (more) { const name = said(more, "more"); shown[name] = (shown[name] ?? { trades: PAGE, days: 3 }[name] ?? GROUP_PAGE) + ({ trades: PAGE * 2, days: 9 }[name] ?? 10); draw(); }
  else if (step) moveMonth(Number(said(step, "month")));
  else if (set) { compare = said(set, "compare"); draw(); }
  else if (cell) { const key = said(cell, "day"); showTrades({ range: "days", from: key, to: key }); }
  else if (group) { const [by, ...key] = said(group, "group").split(":"); showTrades(pick(by, key.join(":"))); }
  else if (row) toggleTrade(Number(said(row, "row")));
});
$("#trade-view").addEventListener("change", (e) => {
  if (e.target.matches("[data-trade-order]")) { sort = { key: e.target.value.slice(0, -1), dir: e.target.value.endsWith("+") ? 1 : -1 }; draw(); }
});
// Arrow keys walk the days, and cross into the next or previous month at the edges.
$("#trade-view").addEventListener("keydown", (e) => {
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key], from = e.target.dataset?.day;
  if (!step || !from) return;
  e.preventDefault();
  const to = dayKey(dayTime(from) + step * 86400);
  if (to > dayKey(now())) return;
  if (monthOf(to) !== month) { month = monthOf(to); draw(); }
  $("#trade-view").querySelectorAll("[data-day]").forEach((b) => { b.tabIndex = b.dataset.day === to ? 0 : -1; });
  $(`[data-day="${to}"]`, $("#trade-view")).focus();
});
