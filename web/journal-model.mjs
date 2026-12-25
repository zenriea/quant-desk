// Figures, filters and groups of the trade journal. Pure, so the tests cover them without a page.
// All money is after simulated costs. Days are the reader's own, like every other date on the page.
import { strategyName } from "./ui-model.mjs";

export const MIN_TRADES = 5;  // a rate or an average of fewer trades says more about luck than about the trades
export const MIN_PATTERN = 10;  // and a group needs this many before it is marked
export const EMOTIONS = ["calm", "confident", "unsure", "anxious", "fomo", "greedy", "frustrated"];
export const MISTAKES = ["early_entry", "late_entry", "early_exit", "late_exit", "too_big", "against_trend", "news", "overtraded"];

const two = (n) => String(n).padStart(2, "0");
const keyOf = (date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
export const dayKey = (ts) => keyOf(new Date(ts * 1000));
// Noon, so no clock change can move a day.
export const dayTime = (day) => { const [y, m, d] = day.split("-").map(Number); return new Date(y, m - 1, d, 12).getTime() / 1000; };

// ---------------------------------------------------------------- trades and their notes
// `describe` says a note's tags, mistakes and feelings in the reader's words, for the search.
export function joinTrades({ trades, strategies }, notes, describe = () => "") {
  const noted = new Map(notes.filter((n) => n.fill_id != null).map((n) => [n.fill_id, n]));
  return trades.map((trade) => {
    const { name, version, probe, pair } = strategies[trade.strategy_id], note = noted.get(trade.id) ?? null;
    const strategy = strategyName(name) + (version > 1 ? ` v${version}` : "");
    return { ...trade, strategy, probe, pair, note, day: dayKey(trade.closed), text: `${trade.symbol} ${strategy} ${note ? describe(note) : ""}`.toLowerCase() };
  });
}

// The reason an exit order recorded, without its numbers: "stop-loss 5%" and "stop-loss 8%" are the same kind.
const EXITS = [["exit rule", "rule"], ["stop-loss", "stop"], ["take-profit", "target"], ["max holding", "time"], ["rotated out", "rotation"],
  ["the other half", "pair"], ["reconcile", "leftover"], ["flatten", "ordered"]];
export const exitKind = (reason) => EXITS.find(([start]) => String(reason ?? "").startsWith(start))?.[1] ?? "other";
export const heldFor = (trade) => trade.closed - trade.opened;
const HOLDS = [["day", 86400], ["days", 3 * 86400], ["week", 7 * 86400], ["month", 28 * 86400], ["longer", Infinity]];

// Everything trades are filtered and grouped by. A key is a stored or computed value, never a text on the page.
// A trade can be in several groups at once (its tags) or in none.
const BY = {
  symbol: (x) => [x.symbol], strategy: (x) => [x.strategy_id], side: (x) => [x.short ? "short" : "long"],
  result: (x) => x.pnl > 0 ? ["won"] : x.pnl < 0 ? ["lost", ...(x.outcome === "costs" ? ["costs"] : [])] : [],
  exit: (x) => [exitKind(x.exit)], hold: (x) => [HOLDS.find(([, limit]) => heldFor(x) < limit)[0]],
  weekday: (x) => [(new Date(x.closed * 1000).getDay() + 6) % 7],  // Monday is 0
  noted: (x) => [x.note ? "yes" : "no"], tag: (x) => x.note?.tags ?? [], mistake: (x) => x.note?.mistakes ?? [],
  setup: (x) => x.note?.setup ? [x.note.setup] : [], emotion: (x) => x.note?.emotion ? [x.note.emotion] : [],
  plan: (x) => x.note?.followed_plan == null ? [] : [x.note.followed_plan ? "yes" : "no"],
};
const keysOf = (trade, by) => BY[by](trade).map(String);
function grouped(trades, keys) {
  const groups = new Map();
  for (const x of trades) for (const key of keys(x)) groups.has(key) ? groups.get(key).push(x) : groups.set(key, [x]);
  return groups;
}

// ---------------------------------------------------------------- filters
export const NO_FILTER = { q: "", range: "all", from: "", to: "", probes: true, by: {} };
// First and last day of a quick range, both included. An empty one has no limit.
export function rangeDays({ range, from, to }, now = new Date()) {
  const ago = (days) => keyOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days)), today = ago(0);
  return { today: [today, today], week: [ago(6), today], days30: [ago(29), today], month: [`${today.slice(0, 8)}01`, today],
    days: from && to && from > to ? [to, from] : [from, to] }[range] ?? ["", ""];
}
const words = (q) => q.toLowerCase().split(/\s+/).filter(Boolean);
const inside = (day, [from, to]) => (!from || day >= from) && (!to || day <= to);
export function filterTrades(trades, filter, now) {
  const range = rangeDays(filter, now), wanted = words(filter.q), by = Object.entries(filter.by);
  return trades.filter((x) => inside(x.day, range) && (filter.probes || !x.probe) && wanted.every((word) => x.text.includes(word)) &&
    by.every(([name, key]) => keysOf(x, name).includes(key)));
}
// Notes about a day, newest first. A choice that only a trade can meet, such as a symbol, leaves them out.
const OF_NOTES = ["tag", "mistake", "setup", "emotion", "plan"];
export function filterDayNotes(notes, filter, now, describe = () => "") {
  const range = rangeDays(filter, now), wanted = words(filter.q);
  return notes.filter((note) => note.day && inside(note.day, range) && wanted.every((word) => describe(note).toLowerCase().includes(word)) &&
    Object.entries(filter.by).every(([name, key]) => OF_NOTES.includes(name) && keysOf({ note }, name).includes(key)))
    .sort((a, b) => b.day.localeCompare(a.day));
}

const SORT = { closed: (x) => x.closed, symbol: (x) => x.symbol, pnl: (x) => x.pnl, return: (x) => x.return, held: heldFor };
export function sortTrades(trades, key, dir) {
  const get = SORT[key];
  return [...trades].sort((a, b) => { const x = get(a), y = get(b); return (typeof x === "string" ? x.localeCompare(y) : x - y) * dir || b.id - a.id; });
}

// ---------------------------------------------------------------- statistics
const sum = (rows, get) => rows.reduce((total, x) => total + get(x), 0);
const pnl = (x) => x.pnl;
// null means the figure cannot be told yet: too few trades, or no loss to compare the wins with. Never an infinite or invented value.
export function tradeStats(trades) {
  const n = trades.length, wins = trades.filter((x) => x.pnl > 0), losses = trades.filter((x) => x.pnl < 0), enough = n >= MIN_TRADES;
  const won = sum(wins, pnl), lost = -sum(losses, pnl), avgWin = won / wins.length, avgLoss = lost / losses.length;
  return { n, wins: wins.length, losses: losses.length, net: sum(trades, pnl),
    best: trades.reduce((a, b) => (a && a.pnl >= b.pnl ? a : b), null), worst: trades.reduce((a, b) => (a && a.pnl <= b.pnl ? a : b), null),
    winRate: enough ? wins.length / n : null, avgReturn: enough ? sum(trades, (x) => x.return) / n : null, avgHeld: enough ? sum(trades, heldFor) / n : null,
    avgWin: enough && wins.length ? avgWin : null, avgLoss: enough && losses.length ? avgLoss : null,
    profitFactor: enough && losses.length ? won / lost : null, rewardToRisk: enough && wins.length && losses.length ? avgWin / avgLoss : null };
}

// Oldest first: what each trade made and the running total after it. Many trades are added up per day, week or month, so bars stay wide enough to see.
export function pnlBars(trades, most = 80) {
  const rows = [...trades].sort((a, b) => a.closed - b.closed || a.id - b.id);
  const week = (x) => { const at = new Date(x.closed * 1000); return keyOf(new Date(at.getFullYear(), at.getMonth(), at.getDate() - (at.getDay() + 6) % 7)); };
  for (const [unit, key] of [["trade", (x) => x.id], ["day", (x) => x.day], ["week", week], ["month", (x) => monthOf(x.day)]]) {
    const groups = grouped(rows, (x) => [key(x)]);
    if (groups.size > most && unit !== "month") continue;
    let total = 0;
    return { unit, bars: [...groups.values()].map((group) => { const made = sum(group, pnl); return { trades: group, pnl: made, total: total += made }; }) };
  }
}

// ---------------------------------------------------------------- calendar
export const monthOf = (day) => day.slice(0, 7);
export function shiftMonth(month, by) {
  const [y, m] = month.split("-").map(Number);
  return monthOf(keyOf(new Date(y, m - 1 + by, 1)));
}
// Weeks from Monday to Sunday; a cell outside the month is null.
export function monthGrid(month) {
  const [y, m] = month.split("-").map(Number), lead = (new Date(y, m - 1, 1).getDay() + 6) % 7, days = new Date(y, m, 0).getDate();
  return Array.from({ length: Math.ceil((lead + days) / 7) }, (_, week) => Array.from({ length: 7 }, (_, i) => {
    const day = week * 7 + i - lead + 1;
    return day < 1 || day > days ? null : `${month}-${two(day)}`;
  }));
}
export const dayTotals = (trades) => new Map([...grouped(trades, (x) => [x.day])].map(([day, rows]) => [day, { n: rows.length, pnl: sum(rows, pnl), probes: rows.every((x) => x.probe) }]));

// ---------------------------------------------------------------- patterns
// A mark is held back until a group has enough trades, and it must not rest on the single best or worst one.
const mark = ({ n, net, best, worst }) => n < MIN_PATTERN ? "few" : net > 0 && net - best.pnl > 0 ? "earning" : net < 0 && net - worst.pnl < 0 ? "losing" : "mixed";
// The largest groups first; groups with an order of their own (weekdays, holding times) keep it.
const ORDER = { weekday: "0123456".split(""), hold: HOLDS.map(([key]) => key) };
export function groupTrades(trades, by) {
  const place = (key) => ORDER[by]?.indexOf(key) ?? 0;
  return [...grouped(trades, (x) => keysOf(x, by))].map(([key, rows]) => { const stats = tradeStats(rows); return { key, ...stats, mark: mark(stats), probe: rows.every((x) => x.probe) }; })
    .sort((a, b) => place(a.key) - place(b.key) || b.n - a.n || a.net - b.net);
}

// Words used before, most used first: suggestions for the next note.
export function usedWords(notes, field) {
  const count = new Map();
  for (const note of notes) for (const word of [note[field]].flat()) if (word) count.set(word, (count.get(word) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([word]) => word);
}
