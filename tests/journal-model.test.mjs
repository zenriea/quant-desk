import assert from "node:assert/strict";
import test from "node:test";
import { dayKey, dayTime, dayTotals, exitKind, filterDayNotes, filterTrades, groupTrades, heldFor, joinTrades, MIN_PATTERN, MIN_TRADES, monthGrid,
  NO_FILTER, pnlBars, rangeDays, shiftMonth, sortTrades, tradeStats, usedWords } from "../web/journal-model.mjs";

// Local times, so the tests mean the same in every time zone.
const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime() / 1000;
const NOW = new Date(2026, 11, 23, 16);
const strategies = { 1: { name: "exp2_rel_strength", version: 1, probe: false, pair: false }, 2: { name: "dip_buying", version: 3, probe: true, pair: false } };
let ids = 0;
const trade = (pnl, more = {}) => ({ id: ++ids, strategy_id: 1, symbol: "AAPL", opened: at(2026, 12, 20), closed: at(2026, 12, 21), short: false, pnl, return: pnl / 1000, exit: "exit rule",
  outcome: pnl > 0 ? "won" : "against", ...more });
const note = (more) => ({ id: ++ids, fill_id: null, day: null, note: "", setup: "", tags: [], mistakes: [], emotion: null, followed_plan: null, ...more });
const join = (trades, notes = []) => joinTrades({ trades, strategies }, notes, (n) => [n.note, n.setup, ...n.tags, ...n.mistakes].join(" "));
const many = (...values) => join(values.map((v) => trade(v)));
const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-9, `${value} is not ${expected}`);

test("a trade knows its strategy, its day and its note", () => {
  const first = trade(5), second = trade(-5, { strategy_id: 2 });
  const [a, b] = join([first, second], [note({ fill_id: second.id, note: "Too Late", tags: ["Patience"] }), note({ day: "2026-12-21", note: "a day" })]);
  assert.deepEqual([a.strategy, a.probe, a.day, a.note, a.text], ["Relative strength", false, "2026-12-21", null, "aapl relative strength "]);
  assert.deepEqual([b.strategy, b.probe, b.note.note], ["Dip buying v3", true, "Too Late"]);
  assert.match(b.text, /too late.*patience/);
});

test("days are the reader's own", () => {
  assert.equal(dayKey(at(2026, 12, 23, 0)), "2026-12-23");
  assert.equal(dayKey(at(2026, 12, 23, 23)), "2026-12-23");
  assert.equal(dayKey(dayTime("2026-03-29")), "2026-03-29");
});

test("statistics of a mixed set of trades", () => {
  const s = tradeStats(many(30, -10, 20, -10, 0, 10));
  assert.deepEqual([s.n, s.wins, s.losses, s.net, s.best.pnl, s.worst.pnl], [6, 3, 2, 40, 30, -10]);
  near(s.winRate, 0.5);  // a trade that made exactly nothing is neither a win nor a loss
  near(s.avgReturn, 0.04 / 6);
  near(s.profitFactor, 3);
  near(s.avgWin, 20); near(s.avgLoss, 10); near(s.rewardToRisk, 2);
  near(s.avgHeld, heldFor(trade(1)));
});

test("too few trades leave rates and averages open, never the facts", () => {
  const s = tradeStats(many(...Array(MIN_TRADES - 1).fill(10)));
  assert.deepEqual([s.n, s.net, s.best.pnl], [MIN_TRADES - 1, 40, 10]);
  for (const key of ["winRate", "avgReturn", "avgHeld", "avgWin", "avgLoss", "profitFactor", "rewardToRisk"]) assert.equal(s[key], null, key);
  const none = tradeStats([]);
  assert.deepEqual([none.n, none.net, none.best, none.worst, none.winRate, none.profitFactor], [0, 0, null, null, null, null]);
});

test("without a loss there is no profit factor, and without a win no reward to risk", () => {
  const won = tradeStats(many(1, 2, 3, 4, 5)), lost = tradeStats(many(-1, -2, -3, -4, -5));
  assert.deepEqual([won.winRate, won.profitFactor, won.rewardToRisk, won.avgLoss], [1, null, null, null]);
  assert.deepEqual([lost.winRate, lost.profitFactor, lost.rewardToRisk, lost.avgWin], [0, 0, null, null]);
  assert.ok(Object.values(won).concat(Object.values(lost)).every((v) => typeof v !== "number" || Number.isFinite(v)));
});

test("bars run oldest first and add up; many trades are put together by day, week and month", () => {
  const rows = join([trade(5, { closed: at(2026, 12, 22) }), trade(-2, { closed: at(2026, 12, 21, 15) }), trade(4, { closed: at(2026, 12, 21, 10) })]);
  const { unit, bars } = pnlBars(rows);
  assert.deepEqual([unit, bars.map((b) => b.pnl), bars.map((b) => b.total)], ["trade", [4, -2, 5], [4, 2, 7]]);
  const daily = pnlBars(rows, 2);
  assert.deepEqual([daily.unit, daily.bars.map((b) => b.pnl), daily.bars.map((b) => b.trades.length)], ["day", [2, 5], [2, 1]]);
  const year = join(Array.from({ length: 365 }, (_, i) => trade(1, { closed: at(2026, 1, 1) + i * 86400 })));
  assert.deepEqual([pnlBars(year, 60).unit, pnlBars(year, 40).unit, pnlBars(year, 40).bars.length, pnlBars(year, 40).bars.at(-1).total], ["week", "month", 12, 365]);
  assert.deepEqual(pnlBars([]).bars, []);
});

test("quick ranges end today and include both ends", () => {
  const range = (name, more) => rangeDays({ ...NO_FILTER, range: name, ...more }, NOW);
  assert.deepEqual(range("today"), ["2026-12-23", "2026-12-23"]);
  assert.deepEqual(range("week"), ["2026-12-17", "2026-12-23"]);
  assert.deepEqual(range("days30"), ["2026-11-24", "2026-12-23"]);
  assert.deepEqual(range("month"), ["2026-12-01", "2026-12-23"]);
  assert.deepEqual(range("all"), ["", ""]);
  assert.deepEqual(range("days", { from: "2026-12-05", to: "2026-12-01" }), ["2026-12-01", "2026-12-05"]);  // typed the wrong way round
});

test("filters combine, and a trade can be found by its note", () => {
  const rows = [trade(5), trade(-5, { symbol: "BTC-USD", strategy_id: 2, short: true, outcome: "costs", closed: at(2026, 12, 23) }), trade(-1, { closed: at(2026, 11, 2) })];
  const all = join(rows, [note({ fill_id: rows[1].id, note: "Chased it", tags: ["fast", "news"], mistakes: ["late_entry"], emotion: "fomo", followed_plan: 0 })]);
  const found = (more) => filterTrades(all, { ...NO_FILTER, ...more }, NOW).map((x) => rows.findIndex((r) => r.id === x.id));
  assert.deepEqual(found({}), [0, 1, 2]);
  assert.deepEqual(found({ probes: false }), [0, 2]);
  assert.deepEqual(found({ q: " btc  CHASED " }), [1]);
  assert.deepEqual(found({ q: "btc relative" }), []);
  assert.deepEqual(found({ range: "month" }), [0, 1]);
  assert.deepEqual(found({ range: "days", from: "2026-12-22" }), [1]);
  for (const [by, expected] of [[{ symbol: "AAPL" }, [0, 2]], [{ strategy: "2" }, [1]], [{ side: "short" }, [1]], [{ result: "won" }, [0]], [{ result: "lost" }, [1, 2]],
    [{ result: "costs" }, [1]], [{ tag: "news" }, [1]], [{ mistake: "late_entry" }, [1]], [{ emotion: "fomo" }, [1]], [{ plan: "no" }, [1]], [{ noted: "no" }, [0, 2]],
    [{ noted: "yes", result: "won" }, []], [{ weekday: "0" }, [0, 2]], [{ exit: "rule", symbol: "BTC-USD" }, [1]]]) assert.deepEqual(found({ by }), expected, JSON.stringify(by));
});

test("day notes follow the dates, words and labels, and step aside for a symbol", () => {
  const notes = [note({ day: "2026-12-01", note: "Quiet" }), note({ day: "2026-12-23", note: "Loud", tags: ["news"] }), note({ fill_id: 7, note: "On a trade" })];
  const found = (more) => filterDayNotes(notes, { ...NO_FILTER, ...more }, NOW, (n) => `${n.note} ${n.tags}`).map((n) => n.day);
  assert.deepEqual(found({}), ["2026-12-23", "2026-12-01"]);
  assert.deepEqual(found({ range: "today" }), ["2026-12-23"]);
  assert.deepEqual(found({ q: "quiet" }), ["2026-12-01"]);
  assert.deepEqual(found({ by: { tag: "news" } }), ["2026-12-23"]);
  assert.deepEqual(found({ by: { symbol: "AAPL" } }), []);
});

test("every column sorts both ways and equal trades stay newest first", () => {
  const rows = join([trade(1, { symbol: "MSFT", closed: at(2026, 12, 21) }), trade(9, { closed: at(2026, 12, 23) }), trade(1, { symbol: "NVDA", closed: at(2026, 12, 22) })]);
  const order = (key, dir) => sortTrades(rows, key, dir).map((x) => rows.indexOf(x));
  assert.deepEqual([order("closed", -1), order("closed", 1)], [[1, 2, 0], [0, 2, 1]]);
  assert.deepEqual([order("pnl", -1), order("pnl", 1), order("return", -1)], [[1, 2, 0], [2, 0, 1], [1, 2, 0]]);
  assert.deepEqual([order("symbol", 1), order("held", 1)], [[1, 0, 2], [0, 2, 1]]);
});

test("a month is whole weeks from Monday", () => {
  const december = monthGrid("2026-12");
  assert.deepEqual([december.length, december[0], december.at(-1)], [5, [null, "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"],
    ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", null, null, null]]);
  assert.equal(monthGrid("2027-02").length, 4);  // starts on a Monday and has 28 days
  assert.equal(monthGrid("2028-02").flat().filter(Boolean).length, 29);
  assert.deepEqual([shiftMonth("2026-12", 1), shiftMonth("2026-01", -1)], ["2027-01", "2025-12"]);
  assert.deepEqual([...dayTotals(many(3, -1))], [["2026-12-21", { n: 2, pnl: 2, probes: false }]]);
});

test("exit reasons lose their numbers", () => {
  assert.deepEqual(["exit rule", "stop-loss 5%", "take-profit 12%", "max holding period 20 bars", "rotated out of top 3", "the other half of the pair is not held", "reconcile", "flatten", "r", null].map(exitKind),
    ["rule", "stop", "target", "time", "rotation", "pair", "leftover", "ordered", "other", "other"]);
});

test("a group is marked only with enough trades, and never because of one of them", () => {
  const marks = (...values) => groupTrades(many(...values), "symbol")[0].mark;
  assert.equal(marks(...Array(MIN_PATTERN - 1).fill(5)), "few");
  assert.equal(marks(...Array(MIN_PATTERN).fill(5)), "earning");
  assert.equal(marks(...Array(MIN_PATTERN).fill(-5)), "losing");
  assert.equal(marks(100, ...Array(MIN_PATTERN - 1).fill(-5)), "mixed");  // one lucky trade carries it
  assert.equal(marks(-100, ...Array(MIN_PATTERN - 1).fill(5)), "mixed");
});

test("groups come largest first, weekdays and holding times in their own order, and tags count for each trade that has them", () => {
  const rows = [trade(1, { closed: at(2026, 12, 23), opened: at(2026, 12, 1) }), trade(2, { closed: at(2026, 12, 21), opened: at(2026, 12, 21, 10) }), trade(3, { symbol: "MSFT", closed: at(2026, 12, 23), opened: at(2026, 12, 18) })];
  const all = join(rows, [note({ fill_id: rows[0].id, tags: ["a", "b"] }), note({ fill_id: rows[2].id, tags: ["b"], emotion: "calm" })]);
  assert.deepEqual([[true, true], [true, false]].map((probes) => groupTrades(all.slice(0, 2).map((x, i) => ({ ...x, symbol: "A", probe: probes[i] })), "symbol")[0].probe), [true, false]);
  const groups = (by) => groupTrades(all, by).map((g) => [g.key, g.n, g.net]);
  assert.deepEqual(groups("symbol"), [["AAPL", 2, 3], ["MSFT", 1, 3]]);
  assert.deepEqual(groups("weekday"), [["0", 1, 2], ["2", 2, 4]]);
  assert.deepEqual(groups("hold"), [["day", 1, 2], ["week", 1, 3], ["month", 1, 1]]);
  assert.deepEqual(groups("tag"), [["b", 2, 4], ["a", 1, 1]]);
  assert.deepEqual(groups("emotion"), [["calm", 1, 3]]);
  assert.deepEqual(groups("plan"), []);
});

test("words used before are suggested, most used first", () => {
  assert.deepEqual(usedWords([note({ tags: ["b", "a"] }), note({ tags: ["b"] }), note({ setup: "Pullback" })], "tags"), ["b", "a"]);
  assert.deepEqual(usedWords([note({ setup: "Pullback" }), note({})], "setup"), ["Pullback"]);
});
