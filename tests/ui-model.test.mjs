import { strict as assert } from "node:assert";
import { test } from "node:test";
import { behaviorRows, buildingState, dayMove, deskHealth, displayedActivity, equityComparison, equityInRange, failureSummary, floorCast, journalMatches, journalPresentation, leagueRows, limitUsage, recentEvents, showAnnualizedReturn } from "../web/ui-model.mjs";
import { drawPerson } from "../web/floor.mjs";

const normal = () => ({
  controls: { emergency_stop: false, system_halt: false, drawdown_halt: false, paused: false },
  worker: { alive: true }, data: { problems: [] },
  mode: { alpaca_configured: true, market_data: "live", llm: "configured" },
  budget: { day_remaining: 5, month_remaining: 40 },
});

test("a connected paper desk is explicitly labelled paper", () => {
  assert.deepEqual(deskHealth(normal()), { tone: "ok", label: "Desk online, paper mode" });
});

for (const [flag, label] of [
  ["emergency_stop", "Emergency stop active"], ["system_halt", "Ledger integrity halt"],
  ["drawdown_halt", "Drawdown limit reached"],
]) {
  test(`${flag} cannot be hidden behind a healthy worker`, () => {
    const s = normal(); s.controls[flag] = true;
    assert.deepEqual(deskHealth(s), { tone: "bad", label });
  });
}

test("emergency stop takes precedence over pause and data problems", () => {
  const s = normal(); s.controls.emergency_stop = s.controls.paused = true; s.data.problems.push({});
  assert.equal(deskHealth(s).label, "Emergency stop active");
});

test("an offline worker is never reported as a paused-but-healthy worker", () => {
  const s = normal(); s.worker.alive = false; s.controls.paused = true;
  assert.deepEqual(deskHealth(s), { tone: "bad", label: "Worker offline" });
});

test("pause makes it clear that exit monitoring continues", () => {
  const s = normal(); s.controls.paused = true;
  assert.deepEqual(deskHealth(s), { tone: "warn", label: "Agent paused, exits still watched" });
});

test("stale data warns without calling the desk offline", () => {
  const s = normal(); s.data.problems.push({ key: "bars:AAPL" });
  assert.deepEqual(deskHealth(s), { tone: "warn", label: "Market data needs attention" });
});

test("missing stock-data credentials warn only for non-synthetic data", () => {
  const s = normal(); s.mode.alpaca_configured = false;
  assert.equal(deskHealth(s).tone, "warn");
  s.mode.market_data = "synthetic";
  assert.equal(deskHealth(s).tone, "ok");
});

test("exhausting either live AI budget warns", () => {
  for (const key of ["day_remaining", "month_remaining"]) {
    const s = normal(); s.budget[key] = 0;
    assert.equal(deskHealth(s).label, "AI budget exhausted");
  }
});

test("the rules analyst does not falsely require an AI budget", () => {
  const s = normal(); s.mode.llm = "demo"; s.budget.day_remaining = s.budget.month_remaining = 0;
  assert.equal(deskHealth(s).tone, "ok");
});

test("risk-meter ratios clamp safely, including negative drawdown", () => {
  assert.equal(limitUsage(-0.05, 0.1), 50);
  assert.equal(limitUsage(0.4, 0.8), 50);
  assert.equal(limitUsage(1.2, 0.8), 100);
  assert.equal(limitUsage(0, 0.8), 0);
});

test("missing or invalid limits cannot produce NaN/Infinity CSS widths", () => {
  for (const [value, limit] of [[0.1, 0], [0.1, -1], [null, 1], [NaN, 1], [1, undefined], [Infinity, 1]]) {
    assert.equal(limitUsage(value, limit), 0);
  }
});

const now = 100 * 86400;
const rows = [40, 69, 70, 92, 93, 98, 99, 100].map((day) => ({ ts: day * 86400, equity: day }));
for (const [range, days] of [
  ["day", [99, 100]], ["week", [93, 98, 99, 100]], ["month", [70, 92, 93, 98, 99, 100]],
]) {
  test(`${range} range includes the boundary and preserves chronological order`, () => {
    assert.deepEqual(equityInRange(rows, range, now).map((row) => row.equity), days);
    assert.equal(rows.length, 8); // Filtering must never mutate the cached history.
  });
}

test("All retains every real snapshot without inventing history", () => {
  assert.equal(equityInRange(rows, "all", now), rows);
  assert.deepEqual(equityInRange([], "all", now), []);
});

test("a stale account has an empty recent range rather than relabelled old data", () => {
  assert.deepEqual(equityInRange(rows, "day", now + 2 * 86400), []);
});

test("check-in and activity ignore a retained worker schedule through stop, clear and resume", () => {
  const s = normal();
  s.agent = { activity: "waiting", next_actions: [{ what: "Next signal evaluation", at: 12345 }] };
  s.controls.emergency_stop = s.controls.paused = true;
  assert.equal(displayedActivity(s).activity, "stopped");
  assert.deepEqual(displayedActivity(s).next_actions, [{ what: "Waiting for the emergency stop to be cleared." }]);
  s.controls.emergency_stop = false;
  assert.equal(displayedActivity(s).activity, "paused");
  assert.equal(displayedActivity(s).next_actions[0].at, undefined);
  s.controls.paused = false;
  assert.deepEqual(displayedActivity(s).next_actions, [{ what: "Next signal evaluation", at: 12345 }]);
  s.worker.alive = false;
  assert.equal(displayedActivity(s).activity, "offline");
  assert.equal(displayedActivity(s).next_actions[0].at, undefined);
});

test("benchmark comparison uses both series' first and last chart snapshots", () => {
  const snapshots = [{ ts: 1, equity: 100, benchmark_equity: 50 }, { ts: 2, equity: 110, benchmark_equity: 60 }];
  const result = equityComparison(snapshots);
  assert.ok(Math.abs(result.account - 0.1) < 1e-12);
  assert.ok(Math.abs(result.benchmark - 0.2) < 1e-12);
  assert.ok(Math.abs(result.difference + 0.1) < 1e-12);
  assert.equal(equityComparison(snapshots.slice(0, 1)), null);
  assert.equal(equityComparison([{ ...snapshots[0], benchmark_equity: null }, snapshots[1]]), null);
});

test("the desk and its rivals are ordered by return over their own benchmark", () => {
  const account = { return: 0.05, benchmark_return: 0.03, initial: 100, drawdown: 0, tracking_since: 1 };
  const equity = [{ ts: 1, equity: 100, gross: 0 }, { ts: 2, equity: 120, gross: 60 }, { ts: 31 * 86400, equity: 105, gross: 105 }];
  const rivals = [{ name: "New", started: 1, excess: null, exposure: 0.1 }, { name: "Big return", started: 1, total_return: 0.4, excess: -0.1, exposure: 0.9 }, { name: "Best", started: 1, total_return: 0.01, excess: 0.04, exposure: 0.5 }];
  const rows = leagueRows(rivals, account, equity), desk = rows[1];
  assert.deepEqual(rows.map((r) => r.name), ["Best", "Your desk", "Big return", "New"]);
  assert.ok(Math.abs(desk.excess - 0.02) < 1e-12 && Math.abs(desk.drawdown + 0.125) < 1e-12 && Math.abs(desk.exposure - 0.5) < 1e-12);
  assert.equal(leagueRows([], { return: 0, benchmark_return: null, initial: 100 }).length, 1);
});

test("a book is ranked only after 30 days, and never while it has not invested", () => {
  const day = 86400, now = 100 * day, book = (name, days, excess, exposure) => ({ name, started: now - days * day, excess, exposure });
  const account = { return: 0, benchmark_return: 0.05, initial: 100, tracking_since: now - 40 * day };
  const rows = leagueRows([book("Old", 60, 0.01, 0.5), book("Lucky week", 7, 0.3, 0.9), book("Cash", 60, 0.2, 0), book("Older", 90, 0.02, 0.4)], account,
    [{ ts: now - day, equity: 100, gross: 0 }, { ts: now, equity: 100, gross: 0 }], now);
  assert.deepEqual(rows.map((r) => [r.name, r.rank, r.invested]), [["Older", 1, true], ["Old", 2, true], ["Lucky week", null, true], ["Cash", null, false], ["Your desk", null, false]]);
  assert.equal(rows[2].days, 7);
  const alone = leagueRows([book("Lucky week", 7, 0.3, 0.9)], { ...account, tracking_since: now - 60 * day }, [{ ts: now, equity: 100, gross: 50 }], now);
  assert.ok(alone.every((r) => r.rank === null));  // one book on its own has nothing to be ranked against
});

test("a book's period ends at its last record, not at the current time", () => {
  const day = 86400, now = 100 * day, account = { return: 0, benchmark_return: 0.05, initial: 100, tracking_since: now - 60 * day, ever_invested: true };
  const book = (name, started, last) => ({ name, started: now - started * day, last: now - last * day, excess: 0.01, exposure: 0.5 });
  const snaps = (last) => [{ ts: now - 60 * day, equity: 100, gross: 50 }, { ts: now - last * day, equity: 100, gross: 50 }];
  const read = (rivals, rows, acc = account) => Object.fromEntries(leagueRows(rivals, acc, rows, now).map((r) => [r.name, [r.days, r.rank !== null]]));
  assert.deepEqual(read([book("Stopped", 60, 59), book("Also stopped", 60, 59)], snaps(59)), { Stopped: [1, false], "Also stopped": [1, false], "Your desk": [1, false] });
  assert.deepEqual(read([book("Over a long weekend", 40, 4), book("Stopped", 60, 59)], snaps(0)),
    { "Over a long weekend": [36, true], Stopped: [1, false], "Your desk": [60, true] });
  assert.deepEqual(read([book("Old", 60, 0)], [])["Your desk"], [0, false]);  // the snapshots have not loaded
  assert.deepEqual(read([book("Old", 60, 0)], [], { ...account, tracking_since: null })["Your desk"], [0, false]);  // there are none yet
});

test("a desk whose holdings fell between the chart's snapshots still counts as invested", () => {
  const day = 86400, now = 100 * day, account = { return: 0, benchmark_return: 0.05, initial: 100, tracking_since: now - 40 * day, ever_invested: true };
  const flat = [{ ts: now - day, equity: 100, gross: 0 }, { ts: now, equity: 100, gross: 0 }];
  const rival = { name: "Old", started: now - 60 * day, excess: 0.01, exposure: 0.5 };
  const desk = leagueRows([rival], account, flat, now).find((r) => r.desk);
  assert.deepEqual([desk.invested, desk.rank, desk.exposure], [true, 2, null]);  // the samples cannot say how much, so not "0%"
  const cash = leagueRows([rival], { ...account, ever_invested: false }, flat, now).find((r) => r.desk);
  assert.deepEqual([cash.invested, cash.rank, cash.exposure], [false, null, 0]);
});

test("an entry says what it aimed for, what it bought and only the recorded reason", async () => {
  const { sizingText } = await import("../web/ui-model.mjs");
  const base = { target: 900, qty: 1, filled_qty: 1, value: 512.4, reasons: ["Rounded down from 1.756 to 1: orders use whole shares."] };
  assert.equal(sizingText(base), "Target about $900. Bought 1 for $512. Rounded down from 1.756 to 1: orders use whole shares.");
  assert.equal(sizingText({ ...base, reasons: [] }), "Target about $900. Bought 1 for $512. No reason for the difference was recorded.");
  assert.equal(sizingText({ ...base, value: 896, filled_qty: 5.7179, reasons: [] }), "Target about $900. Bought 5.7179 for $896.");
  assert.equal(sizingText({ ...base, filled_qty: 0, value: 0, reasons: [] }, false), "Target about $900. Ordered 1, nothing filled yet.");
  assert.equal(sizingText({ ...base, reasons: ["resized from 9 to 4 by strategy_allocation"] }, true), "Target about $900. Sold short 1 for $512. Resized from 9 to 4 by strategy_allocation.");
  assert.equal(sizingText({ ...base, target: null, reasons: [] }), "Bought 1 for $512. No target was recorded.");
  assert.equal(sizingText(null), "");
});

test("a probe that trailed its own symbols says so", async () => {
  const { holdText } = await import("../web/ui-model.mjs");
  assert.equal(holdText(-0.002, 0.013, true), "This probe trailed simply holding the same symbols: −0.20% against +1.30%, before the cost of buying them.");
  assert.equal(holdText(0.02, 0.013, false), "This strategy is ahead of simply holding the same symbols: +2.00% against +1.30%, before the cost of buying them.");
  assert.equal(holdText(0.013, 0.013, true), "This probe is level with simply holding the same symbols: +1.30% against +1.30%, before the cost of buying them.");
  assert.equal(holdText(0.01, null, true), "");
});

test("idle cash in QQQ counts neither as a strategy position nor as the desk's league result", async () => {
  const { tradingVerdict } = await import("../web/ui-model.mjs");
  const [desk] = leagueRows([], { return: 0.05, benchmark_return: 0.10, drawdown: -0.2, initial: 100, idle: { pnl: 4 } },
    [{ ts: 1, equity: 100, gross: 40, idle_value: 40, idle_pnl: 0 }, { ts: 2, equity: 105, gross: 54, idle_value: 44, idle_pnl: 4 }]);
  assert.ok(Math.abs(desk.total_return - 0.01) < 1e-12 && Math.abs(desk.excess + 0.09) < 1e-12);
  assert.ok(Math.abs(desk.exposure - 10 / 101 / 2) < 1e-12 && desk.drawdown === 0 && Math.abs(desk.curve[1][1] - 0.01) < 1e-12);
  const s = { ...normal(), positions: [{ idle: true }], pipeline: { finished: 3, live: { strategies: 0, probes: 1 }, candidates: [], gate_failures: [] } };
  assert.match(tradingVerdict(s).text, /Waiting for entry signals/);
});

test("CAGR is never shown for an unknown window or one shorter than 90 days", () => {
  const start = 100, end = start + 90 * 86400;
  assert.equal(showAnnualizedReturn(), false);
  assert.equal(showAnnualizedReturn({ start, end: end - 1 }), false);
  assert.equal(showAnnualizedReturn({ start, end }), true);
});

test("journal display distinguishes both historical and new probes from promotion decisions", () => {
  assert.deepEqual(journalPresentation({ kind: "decision", title: "Rejected: Momentum" }),
    { kind: "decision", title: "Not promoted: Momentum" });
  assert.deepEqual(journalPresentation({ kind: "decision", title: "Rejected: Momentum", author: "rules",
    body: "Failed gates: test_sharpe, test_trades. I am rejecting it." }),
    { kind: "decision", title: "Not promoted (missed 2 gates): Momentum" });
  assert.deepEqual(journalPresentation({ kind: "decision", title: "New probe live: Momentum" }),
    { kind: "probe", title: "Probe started: Momentum" });
  assert.deepEqual(journalPresentation({ kind: "decision", title: "Probe started: Momentum", refs: { probe: true } }),
    { kind: "probe", title: "Probe started: Momentum" });
  assert.deepEqual(journalPresentation({ kind: "order", title: "Rejected: Momentum" }),
    { kind: "order", title: "Rejected: Momentum" });
});

test("journal search matches displayed titles, text, kinds and record IDs without case sensitivity", () => {
  const entry = { kind: "decision", title: "Rejected: Momentum", body: "Missed test_sharpe.", refs: { experiment_id: 17 } };
  assert.equal(journalMatches(entry, "  NOT promoted  #17 "), true);
  assert.equal(journalMatches(entry, "Decision sharpe"), true);
  assert.equal(journalMatches(entry, "momentum #71"), false);
});

test("trading verdict explains why nothing trades", async () => {
  const { tradingVerdict } = await import("../web/ui-model.mjs");
  const base = () => ({ controls: { emergency_stop: false, paused: false }, worker: { alive: true }, positions: [],
    pipeline: { finished: 4, live: { strategies: 0, probes: 0 }, gate_failures: [{ gate: "test_sharpe", n: 4, latest: 12 }],
      candidates: [{ id: 7, test_return: -0.02 }] } });
  assert.match(tradingVerdict(base()).text, /None of the 4 experiments made money.*Test Sharpe \(4×\)/);
  assert.deepEqual([tradingVerdict(base()).exp, tradingVerdict(base()).gates], [12, ["test_sharpe"]]);  // blocker links its evidence
  const s = base(); s.pipeline.candidates[0] = { id: 9, test_return: 0.031, probe_blocker: "3 probe(s) already running (limit 3)" };
  assert.match(tradingVerdict(s).text, /#9 made \+3\.1%.*already running/);
  assert.equal(tradingVerdict(s).exp, 9);
  s.pipeline.live.probes = 1; assert.equal(tradingVerdict(s).tone, "probe");  // probes are not evidence: never success green
  s.pipeline.live.strategies = 1; assert.equal(tradingVerdict(s).tone, "ok"); s.pipeline.live.strategies = 0;
  s.positions = [{}]; assert.match(tradingVerdict(s).text, /^Trading: 1 open position across 1 probe\./);
  s.controls.emergency_stop = true; assert.equal(tradingVerdict(s).tone, "bad");
});

test("probe-only positions are labelled as forward tests, not an edge", async () => {
  const { tradingVerdict } = await import("../web/ui-model.mjs");
  const s = { controls: {}, worker: { alive: true }, positions: [{}], pipeline: { live: { strategies: 0, probes: 1 } } };
  const v = tradingVerdict(s);
  assert.equal(v.tone, "probe");
  assert.match(v.text, /not evidence of an edge/);
});

test("raw gate keys in server text become the same labels the pipeline uses", async () => {
  const { friendlyGates, gateLabel, gateCount } = await import("../web/ui-model.mjs");
  assert.equal(friendlyGates("Failed gates: validation_sharpe, test_sharpe_delay_1bar, test_sharpe."),
    "Failed gates: Validation Sharpe, 1-bar delay, Test Sharpe.");
  assert.equal(gateLabel("test_trades"), "Min trades");
  assert.equal(gateLabel("brand_new_gate"), "brand new gate");
  assert.equal(gateCount(9, 4), "5 of 9 passed");
  assert.equal(gateCount(9, 0), "9 of 9 passed");
});

test("limits are shown as percentages and read back as exact fractions", async () => {
  const { toDisplay, fromDisplay, formatLimit } = await import("../web/ui-model.mjs");
  assert.equal(toDisplay(0.07, "pct"), "7");
  assert.equal(toDisplay(0.025, "pct"), "2.5");
  assert.deepEqual(fromDisplay("7", "pct"), { value: 0.07 });
  assert.deepEqual(fromDisplay("12.5%", "pct", [0, 1]), { value: 0.125 });
  assert.match(fromDisplay("150", "pct", [0, 1]).error, /Allowed range is 0% to 100%/);
  assert.match(fromDisplay("", "pct").error, /Enter a value/);
  assert.match(fromDisplay("abc", "usd").error, /Enter a number/);
  assert.match(fromDisplay("2.5", "int").error, /whole number/);
  assert.equal(formatLimit(20000, "usd"), "$20,000");
  assert.equal(formatLimit(7, "hour"), "07:00 UTC");
});

test("loosening is detected in the direction that adds risk", async () => {
  const { changeDirection, LIMIT_FIELDS } = await import("../web/ui-model.mjs");
  const f = (k) => LIMIT_FIELDS.find((x) => x.k === k);
  assert.equal(changeDirection(f("max_drawdown_pct"), 0.1, 0.25), "loosens");
  assert.equal(changeDirection(f("max_drawdown_pct"), 0.1, 0.05), "tightens");
  assert.equal(changeDirection(f("min_test_sharpe"), 0.5, 0), "loosens");
  assert.equal(changeDirection(f("min_test_trades"), 8, 20), "tightens");
  assert.equal(changeDirection(f("enabled"), false, true), "loosens");
  assert.equal(changeDirection(f("crypto_research_hours"), 2, 8), "changes");
  for (const field of LIMIT_FIELDS) assert.ok([-1, 0, 1].includes(field.loosens), field.k);
});

test("a paused desk never reads as waiting to trade, in any live state", async () => {
  const { tradingVerdict } = await import("../web/ui-model.mjs");
  const mk = (live, positions) => ({ controls: { paused: true }, worker: { alive: true }, positions,
    pipeline: { finished: 3, live, candidates: [], gate_failures: [] } });
  for (const [live, positions] of [[{ strategies: 0, probes: 0 }, []], [{ strategies: 0, probes: 1 }, []],
    [{ strategies: 2, probes: 1 }, []], [{ strategies: 1, probes: 0 }, [{}, {}]]]) {
    const v = tradingVerdict(mk(live, positions));
    assert.equal(v.tone, "warn");
    assert.match(v.text, /^Paused: no research and no new entries\./);
    assert.doesNotMatch(v.text, /Waiting for entry|Trading:/);
  }
  assert.match(tradingVerdict(mk({ strategies: 0, probes: 1 }, [])).text, /1 probe keeps its allocation/);
  assert.match(tradingVerdict(mk({ strategies: 1, probes: 0 }, [{}, {}])).text, /2 open positions are held/);
});

test("each control state outranks the next: stop, worker, halt, pause", async () => {
  const { tradingVerdict } = await import("../web/ui-model.mjs");
  const s = { controls: { emergency_stop: true, paused: true, drawdown_halt: true }, worker: { alive: false }, positions: [{}],
    pipeline: { live: { strategies: 1, probes: 0 } } };
  assert.match(tradingVerdict(s).text, /^Emergency stop/);
  s.controls.emergency_stop = false; assert.match(tradingVerdict(s).text, /worker is offline/);
  s.worker.alive = true; assert.match(tradingVerdict(s).text, /risk halt/);
  s.controls.drawdown_halt = false; assert.match(tradingVerdict(s).text, /^Paused/);
  s.controls.paused = false; assert.match(tradingVerdict(s).text, /^Trading: 1 open position across 1 strategy\./);
});

test("a live probe on a closed market is not described as waiting for the next bar", async () => {
  const { tradingVerdict } = await import("../web/ui-model.mjs");
  const s = { controls: {}, worker: { alive: true }, positions: [], pipeline: { finished: 2, live: { strategies: 0, probes: 1 },
    candidates: [], gate_failures: [] }, strategies: [{ venue: "NASDAQ", status: "active", probe: 1 }],
    sessions: { NASDAQ: { open: false, opens_at: 123 }, CRYPTO: { open: true } } };
  const closed = tradingVerdict(s);
  assert.equal(closed.tone, "probe");
  assert.match(closed.text, /^1 probe live, but the stock market is closed, so entries wait for the next session\./);
  assert.doesNotMatch(closed.text, /next bar close/);
  s.sessions.NASDAQ.open = true;
  assert.match(tradingVerdict(s).text, /Waiting for entry signals on the next bar close/);
  // Mixed venues keep the desk-wide sentence; no single market explains the wait.
  s.sessions.NASDAQ.open = false;
  s.strategies.push({ venue: "CRYPTO", status: "active", probe: 1 });
  s.pipeline.live.probes = 2;
  assert.match(tradingVerdict(s).text, /^2 probes live\. Waiting for entry signals on the next bar close/);
});

test("live labels count strategies and probes separately", async () => {
  const { liveLabel } = await import("../web/ui-model.mjs");
  assert.equal(liveLabel(1, 2), "1 strategy and 2 probes");
  assert.equal(liveLabel(0, 1), "1 probe");
  assert.equal(liveLabel(3, 0), "3 strategies");
});

test("verdict names an unallocated gate pass, never a dead bar-size winner", async () => {
  const { tradingVerdict } = await import("../web/ui-model.mjs");
  const dead = { id: 11, test_return: 0.21, bar_size_mismatch: "it was tested on a different bar size" };
  const s = { controls: { emergency_stop: false, paused: false }, worker: { alive: true }, positions: [],
    pipeline: { finished: 60, profitable: 19, profitable_current_bar: 18, live: { strategies: 0, probes: 0 }, gate_failures: [],
      candidates: [{ id: 47, test_return: 0.059, sharpe: 1.17, passed: true, allocated: false }, dead] } };
  const v = tradingVerdict(s).text;
  assert.match(v, /#47 passed every gate \(test \+5\.9%, Sharpe 1\.17\) but was not allocated/);
  assert.doesNotMatch(v, /#11|waiting/i);
  s.pipeline.live.probes = 1;
  assert.match(tradingVerdict(s).text, /#47 passed every gate .* not allocated\./);
  s.pipeline = { finished: 3, profitable: 1, profitable_current_bar: 0, live: { strategies: 0, probes: 0 }, gate_failures: [],
    candidates: [dead] };
  assert.match(tradingVerdict(s).text, /^No experiment on the current bar size made money.*1 profitable one was tested on another bar size/);
  assert.doesNotMatch(tradingVerdict(s).text, /#11/);
});

test("an uninvested account is not said to beat or trail the benchmark", () => {
  const rows = [{ ts: 10, equity: 100000, benchmark_equity: 100, gross: 0 }, { ts: 20, equity: 100000, benchmark_equity: 98, gross: 0 }];
  assert.equal(equityComparison(rows, null).uninvested, true);
  assert.equal(equityComparison(rows, 5).uninvested, true);     // last fill before the range
  assert.equal(equityComparison(rows, 15).uninvested, false);   // a fill inside the range
  assert.equal(equityComparison([rows[0], { ...rows[1], gross: 500 }], null).uninvested, false);
});

test("universe text parses to clean symbols and a diff", async () => {
  const { parseSymbols, symbolDiff } = await import("../web/ui-model.mjs");
  assert.deepEqual(parseSymbols(" aapl, msft\nSPY;; aapl  btc-usd "), ["AAPL", "MSFT", "SPY", "BTC-USD"]);
  assert.deepEqual(parseSymbols(""), []);
  assert.deepEqual(symbolDiff(["QQQ", "TQQQ", "AAPL"], ["QQQ", "AAPL", "MSFT"]), { added: ["MSFT"], removed: ["TQQQ"] });
});
import { holdoutLabel } from "../web/ui-model.mjs";
import { checkinSummary } from "../web/ui-model.mjs";

test("cash-only NASDAQ probe shows its own market event unless paused", () => {
  const crypto = { what: "Crypto bar", venue: "CRYPTO", kind: "signal" };
  const stocks = { what: "Stock market opens", venue: "NASDAQ", kind: "market_open" };
  const s = { ...normal(), positions: [], account: { cash: 100000, gross: 0 }, counts: { orders: 0, fills: 0 },
    strategies: [{ venue: "NASDAQ", status: "active" }], pipeline: { live: { probes: 1 } },
    agent: { next_actions: [crypto, stocks] } };
  assert.equal(checkinSummary(s).next, stocks);
  assert.match(checkinSummary(s).text, /^All \$100,000 is in cash\..*No orders or fills yet\.$/);
  s.counts.orders = 1;
  assert.doesNotMatch(checkinSummary(s).text, /No orders/);
  s.agent.next_actions.pop();
  assert.equal(checkinSummary(s).nextLabel, "Next desk event");
  s.controls.paused = true;
  assert.match(checkinSummary(s).text, /^Paused/);
  assert.match(checkinSummary(s).next.what, /resumed/);
});

test("window overlap distinguishes recorded zero from missing evidence", () => {
  assert.equal(holdoutLabel(0, 7), "0 overlapping tests, 7-day lookback");
  assert.equal(holdoutLabel(null), "Test window overlap unknown");
  assert.equal(holdoutLabel(undefined), "Test window overlap unknown");
  assert.equal(holdoutLabel(1), "1 overlapping test, lookback not recorded");
  assert.equal(holdoutLabel(29, 60), "29 overlapping tests, 60-day lookback");
});

import { groupJournal } from "../web/ui-model.mjs";

test("strategies waiting for the same bar read as one row", () => {
  const w = (id, name, bar) => ({ id, kind: "data", title: `${name}: waiting for the ${bar} bar`, refs: { strategy_id: id } });
  const items = groupJournal([w(9, "a", "18:45 UTC 15-minute"), w(8, "b", "18:45 UTC 15-minute"), w(7, "c", "18:30 UTC 15-minute"),
    { id: 6, kind: "system", title: "Worker started" }, w(5, "a", "18:30 UTC 15-minute"), w(4, "b", "18:30 UTC 15-minute")]);
  assert.deepEqual(items.map((i) => i.entry ? i.entry.id : i.entries.map((e) => e.id)), [[9, 8], 7, 6, [5, 4]]);
  assert.deepEqual(items[0].names, ["a", "b"]);
  assert.equal(items[0].bar, "18:45 UTC 15-minute bar");
});

test("the exposure-matched benchmark holds the desk's share in the market and the rest in cash", () => {
  const rows = [
    { ts: 0, equity: 100, gross: 0, benchmark_equity: 100 },     // all cash while the benchmark falls 10%
    { ts: 10, equity: 100, gross: 50, benchmark_equity: 90 },    // half invested while it rises 10%
    { ts: 20, equity: 102, gross: 51, benchmark_equity: 99 },
  ];
  const c = equityComparison(rows, null);
  assert.ok(Math.abs(c.avgExposure - 0.25) < 1e-12);
  assert.ok(Math.abs(c.matched - 0.05) < 1e-12);           // (1 + 0) * (1 + 0.5 * 0.10) - 1
  assert.ok(Math.abs(c.matchedDifference - (0.02 - 0.05)) < 1e-12);
  const cash = equityComparison([{ ...rows[0] }, { ...rows[1], gross: 0 }], null);
  assert.equal(cash.matched, 0);                          // all cash: the fair benchmark is flat
});

import { compareExperiments, directionText } from "../web/ui-model.mjs";

test("holdout label shows lifetime reuse next to the lookback count", () => {
  assert.equal(holdoutLabel(6, 3, 24), "6 overlapping tests, 3-day lookback, 24 overall");
  assert.equal(holdoutLabel(6, 3, 6), "6 overlapping tests, 3-day lookback");
  assert.equal(holdoutLabel(undefined, undefined, 2), "2 overlapping tests overall");
});

test("a revision compares rules, dates, costs and flipped gates with its parent", () => {
  const parent = { spec: { entry: "a", exit: "b", universe: ["X", "Y"], top_k: 5, params: { n: [10] } }, chosen_params: { n: 10 },
    windows: { test: { start: 0, end: 100 } }, test: { total_return: 0.06, cost_drag: 0.01 },
    gates: { checks: [{ name: "test_sharpe", pass: true, value: 1 }, { name: "top5_concentration", pass: true, value: 1 }] } };
  const child = { spec: { entry: "a", exit: "c", universe: ["X", "Z"], top_k: 5, params: { n: [10] } }, chosen_params: { n: 10 },
    windows: { test: { start: 50, end: 150 } }, test: { total_return: 0.04, cost_drag: 0.02 },
    gates: { checks: [{ name: "test_sharpe", pass: true, value: 0.8 }, { name: "top5_concentration", pass: false, value: 3 }] } };
  const c = compareExperiments(child, parent);
  assert.deepEqual(c.rules.filter((r) => r.changed).map((r) => r.key), ["exit", "universe"]);
  assert.deepEqual(c.universe, { added: ["Z"], removed: ["Y"] });
  assert.equal(c.dates.overlap, 0.5);
  assert.deepEqual(c.gates.filter((g) => g.flipped).map((g) => g.name), ["top5_concentration"]);
  assert.equal(c.metrics.find((m) => m.key === "cost_drag").child, 0.02);
});

test("crypto exposure is matched against BTC, not QQQ", () => {
  // The desk holds only BTC; BTC rises 20%, QQQ is flat, the desk earns 20%: no edge.
  const rows = [
    { ts: 0, equity: 100, gross: 100, crypto_gross: 100, benchmark_equity: 100, crypto_benchmark_equity: 100 },
    { ts: 10, equity: 120, gross: 120, crypto_gross: 120, benchmark_equity: 100, crypto_benchmark_equity: 120 },
  ];
  const c = equityComparison(rows, null);
  assert.ok(Math.abs(c.matched - 0.2) < 1e-12);
  assert.ok(Math.abs(c.matchedDifference) < 1e-12);
  assert.equal(c.cryptoExposure, 1); assert.equal(c.stockExposure, 0);
  // Half stocks, half BTC: each leg follows its own benchmark.
  const mixed = equityComparison([{ ...rows[0], crypto_gross: 50 }, { ...rows[1], benchmark_equity: 110 }], null);
  assert.ok(Math.abs(mixed.matched - (0.5 * 0.1 + 0.5 * 0.2)) < 1e-12);
});

test("a missing benchmark price where the account was invested suppresses the matched excess return", () => {
  const rows = [
    { ts: 0, equity: 100, gross: 100, crypto_gross: 100, benchmark_equity: 100, crypto_benchmark_equity: 100 },
    { ts: 10, equity: 120, gross: 120, crypto_gross: 120, benchmark_equity: 100, crypto_benchmark_equity: null },
    { ts: 20, equity: 120, gross: 120, crypto_gross: 120, benchmark_equity: 100, crypto_benchmark_equity: 120 },
  ];
  const c = equityComparison(rows, null);
  assert.equal(c.matched, null); assert.equal(c.matchedDifference, null);
  assert.deepEqual(c.matchedMissing, ["crypto"]);
  // A stock-only account does not need BTC prices: the same gap is irrelevant there.
  const stocks = equityComparison(rows.map((r) => ({ ...r, crypto_gross: 0 })), null);
  assert.ok(Math.abs(stocks.matched) < 1e-12 && stocks.matchedDifference != null);
});

test("operator can tune probe and validated admission separately", async () => {
  const { LIMIT_FIELDS } = await import("../web/ui-model.mjs");
  for (const g of ["probe", "gates"]) assert.ok(LIMIT_FIELDS.some(f => f.g === g && f.k === "min_test_trades"));
  assert.ok(LIMIT_FIELDS.some(f => f.g === "gates" && f.k === "require_concentration"));
});

test("shares sold short count against the market exposure the benchmark is matched to", () => {
  const rows = (cash, gross) => [{ ts: 0, equity: 100, cash, gross, benchmark_equity: 100 }, { ts: 10, equity: 100, cash, gross, benchmark_equity: 110 }];
  assert.equal(equityComparison(rows(100, 40), null).matched, 0);                          // a pair: 20 bought, 20 sold short
  assert.ok(Math.abs(equityComparison(rows(130, 30), null).matched + 0.03) < 1e-12);       // only short
  assert.ok(Math.abs(equityComparison(rows(70, 30), null).matched - 0.03) < 1e-12);        // only bought
  assert.equal(directionText({ universe: ["AAPL"] }), null);
  assert.match(directionText({ universe: ["AAPL", "MSFT"], direction: "pair" }), /buys AAPL and sells MSFT short/);
});

// ---------------------------------------------------------------- trading floor
test("no two people on the floor are drawn alike, in any mood they can share", () => {
  const colors = new Proxy({}, { get: (_, k) => k.startsWith("desk") ? `#40404${k.at(-1)}` : `var-${k}` });
  const names = ["Equal weight", "20-day trend", "Weekly momentum", "Dip buyer", "Breakout chaser", "Low volatility"];
  const people = [{ role: "analyst", name: "AI analyst" }, ...["NASDAQ", "CRYPTO"].flatMap((venue) => names.map((name) => ({ role: "rival", venue, name }))),
    ...Array.from({ length: 120 }, (_, i) => ({ role: i % 3 ? "probe" : "strategy", venue: "NASDAQ", name: "Idea", id: i + 1 }))];
  for (const mood of ["watching", "asleep", "panicking", "celebrating", "trading", "stopped", "paused"]) {
    const drawings = people.map((person) => {
      const marks = []; let color;
      const ctx = { clearRect() {}, set fillStyle(v) { color = v; }, fillRect(...box) { assert.ok(color && box.every(Number.isFinite)); marks.push([color, ...box].join()); } };
      drawPerson(ctx, { mood, curve: [], move: null, ...person }, null, colors);
      return marks.join("|");
    });
    assert.equal(new Set(drawings).size, people.length, mood);
  }
});

const NOW = 1_800_000_000, H = 3600;
// An hourly line over two days that ends at `end` times its level a day earlier.
const line = (end, now = NOW) => Array.from({ length: 49 }, (_, i) => [now - (48 - i) * H, i > 24 ? 1 + (end - 1) * (i - 24) / 24 : 1]);
const floorState = (over = {}) => ({ ...normal(), now: NOW, agent: { activity: "waiting", detail: "Monitoring the markets" },
  sessions: { NASDAQ: { open: true }, CRYPTO: { open: true } }, open_orders: [], strategies: [], pipeline: { forward: { sleeves: [], baselines: [] } }, ...over });
const snapshots = ({ equity = 1, stocks = 1, crypto = 1 } = {}) => line(equity).map(([ts, v], i) => ({ ts, equity: v * 1e5,
  benchmark_equity: line(stocks)[i][1] * 1e5, crypto_benchmark_equity: line(crypto)[i][1] * 1e5 }));
const strategy = { id: 7, name: "Dip", version: 1, venue: "NASDAQ", status: "active", probe: 1, allocation: 3000, last_fill_at: null };
const rival = (venue, change) => ({ venue, name: "Dip buyer", curve: line(1 + change).map(([t, v]) => [t, v - 1]) });
const moods = (s, rows = snapshots()) => Object.fromEntries(floorCast(s, rows).map((p) => [p.role === "rival" ? p.key : p.role, p.mood]));

test("a day's move uses the level a day earlier, or the start of a younger line", () => {
  const move = dayMove(line(0.97), NOW);
  assert.ok(Math.abs(move.change + 0.03) < 1e-9 && move.since === NOW - 24 * H);
  assert.equal(dayMove([[NOW - H, 1], [NOW, 1.02]], NOW).since, NOW - H);
});

test("no move is claimed from missing, stale or too widely spaced points", () => {
  assert.equal(dayMove([], NOW), null);
  assert.equal(dayMove([[NOW, 1]], NOW), null);
  assert.equal(dayMove(line(0.9, NOW - 3 * H), NOW), null);
  assert.equal(dayMove([[NOW - 9 * 24 * H, 1], [NOW, 0.5]], NOW), null);
});

test("a market drop makes that market's people and the analyst panic, not the other market's", () => {
  const s = floorState({ strategies: [strategy], pipeline: { forward: { sleeves: [], baselines: [rival("NASDAQ", 0), rival("CRYPTO", 0)] } } });
  assert.deepEqual(moods(s, snapshots({ stocks: 0.98 })),
    { analyst: "panicking", probe: "panicking", "rival-NASDAQ-Dip buyer": "panicking", "rival-CRYPTO-Dip buyer": "watching" });
  assert.deepEqual(new Set(Object.values(moods(s, snapshots({ stocks: 0.99, crypto: 0.97 })))), new Set(["watching"]));
});

test("a closed market sends its people to sleep and scares nobody", () => {
  const s = floorState({ strategies: [strategy], open_orders: [{ strategy_id: 7, side: "buy", symbol: "AAPL" }] });
  s.sessions.NASDAQ.open = false;
  assert.deepEqual(moods(s, snapshots({ stocks: 0.9 })), { analyst: "watching", probe: "asleep" });
});

test("people celebrate their own gain, even on a falling market, and panic at their own loss", () => {
  const s = floorState({ pipeline: { forward: { sleeves: [], baselines: [rival("CRYPTO", 0.02)] } } });
  assert.equal(moods(s, snapshots({ crypto: 0.9 }))["rival-CRYPTO-Dip buyer"], "celebrating");
  s.pipeline.forward.baselines = [rival("CRYPTO", -0.02)];
  assert.equal(moods(s)["rival-CRYPTO-Dip buyer"], "panicking");
  assert.equal(moods(s, snapshots({ equity: 1.02 })).analyst, "celebrating");
});

test("recorded work shows before feelings: orders, fresh fills and the analyst's activity", () => {
  const s = floorState({ strategies: [strategy], open_orders: [{ strategy_id: 7, side: "buy", symbol: "AAPL" }] });
  const falling = snapshots({ stocks: 0.95 });
  assert.equal(moods(s, falling).probe, "trading");
  s.open_orders[0].strategy_id = 8;
  assert.equal(moods(s, falling).probe, "panicking");
  s.strategies = [{ ...strategy, last_fill_at: NOW - 600 }];
  assert.equal(moods(s, falling).probe, "trading");
  s.strategies = [{ ...strategy, last_fill_at: NOW - 3600 }];
  assert.equal(moods(s, falling).probe, "panicking");
  for (const [activity, mood] of [["researching", "researching"], ["deciding", "researching"], ["testing", "testing"], ["reviewing", "researching"], ["trading", "trading"]]) {
    s.agent = { activity, detail: "Experiment 12: Idea" };
    const analyst = floorCast(s, falling)[0];
    assert.deepEqual([analyst.mood, analyst.experiment], [mood, 12]);
  }
});

test("every halt stops the whole floor, and an offline worker or pause is told apart", () => {
  const s = floorState({ strategies: [strategy], pipeline: { forward: { sleeves: [], baselines: [rival("CRYPTO", 0.05)] } } });
  s.agent.activity = "testing";
  for (const flag of ["emergency_stop", "drawdown_halt", "system_halt"]) {
    s.controls[flag] = true;
    assert.deepEqual(new Set(Object.values(moods(s))), new Set(["stopped"]));
    s.controls[flag] = false;
  }
  s.worker.alive = false;
  assert.deepEqual(new Set(Object.values(moods(s))), new Set(["offline"]));
  s.worker.alive = true; s.controls.paused = true;
  assert.deepEqual(moods(s), { analyst: "paused", probe: "paused", "rival-CRYPTO-Dip buyer": "celebrating" });
  s.pipeline.forward.baselines = [rival("CRYPTO", 0)];
  assert.equal(moods(s)["rival-CRYPTO-Dip buyer"], "watching");  // a pause does not reach the rivals
});

// ---------------------------------------------------------------- voice briefing
import { briefingScript, englishVoice } from "../web/ui-model.mjs";

const briefingAt = (iso) => Date.parse(iso) / 1000;
const quietDay = (over = {}) => {
  const now = briefingAt("2026-12-22T08:00:00Z");
  return { now, paused: false, emergency_stop: false, problems: [],
    account: { at: now, since: now - 86400, equity: 100412.4, change: 0.0041, total: 0.0041, invested: 0.124, benchmark: "QQQ", benchmark_change: -0.002 },
    closed: { n: 0, pnl: 0, best: null, worst: null }, tested: { n: 0, ok: 0 }, live: { strategies: 0, probes: 0 }, started: [], retired: [],
    ai: { spent: 0.42, cap: 5 }, stocks: { open: false, opens_at: briefingAt("2026-12-22T14:30:00Z") }, fed_next: null, ...over };
};
const said = (over, zone = "Europe/Istanbul") => briefingScript(quietDay(over), zone).join(" ");

test("the briefing speaks the recorded day in the listener's time zone", () => {
  const text = said();
  assert.match(text, /^Good morning\. This is your QuantDesk briefing for Tuesday, December 22\./);
  assert.match(text, /stands at \$100,412\. It rose 0\.4 percent over 24 hours, while its benchmark, QQQ, fell 0\.2 percent\./);
  assert.match(text, /Since the start it is up 0\.4 percent, and 12 percent of it is invested\./);
  assert.match(text, /No trades closed.*finished no tests.*Nothing is live.*\$0\.42 this month, out of a \$5 budget/);
  assert.match(text, /opens today at 5:30\sPM/);
  assert.match(said({}, "America/New_York"), /Good morning.*opens today at 9:30\sAM/);
  assert.match(said({}, "Asia/Tokyo"), /Good afternoon.*opens today at 11:30\sPM/);
  assert.match(said({ stocks: { open: true, closes_at: briefingAt("2026-12-22T21:00:00Z") } }), /is open and closes tomorrow at 12:00\sAM/);
});

test("the briefing counts days on the calendar, also when the clocks change", () => {
  const opens = (now, at) => /The stock market opens (.*?) at/.exec(said({ account: null, now: briefingAt(now), stocks: { opens_at: briefingAt(at) } }, "America/New_York"))[1];
  assert.equal(opens("2027-03-13T23:30:00-05:00", "2027-03-15T09:30:00-04:00"), "on Monday, March 15,");  // Sunday has 23 hours
  assert.equal(opens("2027-03-14T00:30:00-05:00", "2027-03-15T09:30:00-04:00"), "tomorrow");
  assert.equal(opens("2026-11-01T00:10:00-04:00", "2026-11-02T09:30:00-05:00"), "tomorrow");  // Sunday has 25 hours
  assert.equal(opens("2026-12-31T20:00:00-05:00", "2027-01-01T09:30:00-05:00"), "tomorrow");
  assert.equal(opens("2026-12-22T08:00:00-05:00", "2026-12-22T09:30:00-05:00"), "today");
});

test("the briefing never fills a gap in the records", () => {
  const now = quietDay().now, account = quietDay().account;
  assert.match(said({ account: null }), /There is no account record yet\./);
  assert.match(said({ account: { ...account, benchmark_change: null } }), /rose 0\.4 percent over 24 hours\. Since/);
  // A desk that was down for three days, or started this morning, must not call that change 24 hours.
  assert.match(said({ account: { ...account, since: now - 3 * 86400 } }), /rose 0\.4 percent since Saturday, December 19, 11:00\sAM/);
  assert.match(said({ account: { ...account, since: now - 10800 } }), /since Tuesday, December 22, 8:00\sAM/);
  assert.match(said({ account: { ...account, at: now - 86400, since: now - 2 * 86400 } }), /The last account record is from Monday, December 21, 11:00\sAM\./);
  assert.match(said({ account: { ...account, since: now } }), /There is no earlier record to compare it with\. Since/);
  const down = said({ account: { ...account, at: now - 3 * 86400, since: now - 3 * 86400 } });  // silent for days: nothing to compare
  assert.match(down, /The last account record is from Saturday, December 19/);
  assert.doesNotMatch(down, /no earlier record|held steady|24 hours/);
  assert.match(said({ account: { ...account, change: 0.0002, total: 0, invested: 0 } }), /It held steady.*it is flat, and all of it is in cash\./);
  for (const invested of [0.0003, 0.004, 0.0099]) assert.match(said({ account: { ...account, invested } }), /and less than 1 percent of it is invested\./);
  assert.match(said({ account: { ...account, invested: 0.01 } }), /and 1 percent of it is invested\./);
  assert.doesNotMatch(said(), /Fed|undefined|NaN|null/);
});

test("the briefing puts trouble first and fits in about a minute on a full day", () => {
  const long = "A very long strategy name that an analyst might write down one day";
  const rows = (kind) => Array.from({ length: 5 }, () => ({ kind, name: long }));
  const now = quietDay().now;
  const lines = briefingScript(quietDay({ paused: true, problems: ["Risk halt: maximum drawdown"], started: rows("Probe"), retired: rows("Strategy"),
    closed: { n: 7, pnl: -312.4, best: { symbol: "NVDA", pnl: 88.1 }, worst: { symbol: "BTC-USD", pnl: -240 } }, tested: { n: 6, ok: 1 },
    live: { strategies: 1, probes: 4 }, fed_next: now + 86400 }), "Europe/Istanbul");
  assert.equal(lines[1], "The agent is paused, so it starts no scheduled research and opens no new positions.");
  assert.equal(lines[2], "Needs attention: Risk halt, maximum drawdown.");
  const text = lines.join(" ");
  assert.match(text, /7 trades closed and lost \$312 in total, after costs\. The best was NVDA, which made \$88\.10\. The worst was BTC, which lost \$240\./);
  assert.match(text, /tested 6 ideas, and 1 passed every gate/);
  assert.match(text, /and 3 more\..*1 strategy and 4 probes are live.*Fed announces its interest rate decision tomorrow at 11:00\sAM/);
  assert.ok(text.split(/\s+/).length < 230, `${text.split(/\s+/).length} words`);
  // Online voices go silent about 15 seconds into one piece of text.
  assert.ok(lines.every((line) => line.split(" ").length <= 35));
  assert.ok(said().split(/\s+/).length < 130);
  assert.match(said({ emergency_stop: true, paused: true }), /emergency stop is on, so the agent does not trade\./);
  assert.match(said({ closed: { n: 1, pnl: 5, best: { symbol: "AAPL", pnl: 5 }, worst: { symbol: "AAPL", pnl: 5 } } }), /1 trade closed and made \$5, after costs\. It was AAPL\./);
});

test("the briefing uses an English voice that stays on this device when there is one", () => {
  const v = (name, lang, localService, isDefault = false) => ({ name, lang, localService, default: isDefault });
  const tolga = v("Tolga", "tr-TR", true, true), online = v("Online", "en-US", false), hazel = v("Hazel", "en-GB", true), zira = v("Zira", "en-US", true);
  assert.equal(englishVoice([tolga, online, hazel, zira]), zira);
  assert.equal(englishVoice([tolga, online]), online);
  assert.equal(englishVoice([tolga]), null);
  assert.equal(englishVoice([]), null);
});

// ---------------------------------------------------------------- time machine
import { rewindSummary } from "../web/ui-model.mjs";
test("the time machine sums up a past moment in the past tense", () => {
  const none = { paused: false, emergency_stop: false, drawdown_halt: false, system_halt: false, daily_loss: false };
  const s = (status, probe) => ({ status, probe });
  assert.equal(rewindSummary({ account: null, strategies: [], controls: none }), "The desk had no account record yet. Nothing was live.");
  assert.equal(rewindSummary({ account: { equity: 98765.4, return: -0.0123 }, strategies: [s("live", true), s("live", false), s("waiting", false), s("retired", true)], controls: { ...none, paused: true } }),
    "The paper account stood at $98,765, 1.2% below its start. The agent was paused. 1 strategy and 1 probe were live.");
  assert.equal(rewindSummary({ account: { equity: 100001, return: 0.00001 }, strategies: [s("live", true)], controls: { ...none, emergency_stop: true, paused: true, drawdown_halt: true } }),
    "The paper account stood at $100,001, level with its start. The emergency stop was on. The drawdown limit blocked new positions. 1 probe was live.");
});

// ---------------------------------------------------------------- change of benchmark
import { benchmarkRows } from "../web/ui-model.mjs";
test("the comparison starts at the benchmark's first record", () => {
  const row = (ts, equity, benchmark_equity) => ({ ts, equity, benchmark_equity });
  const rows = [row(0, 90000, null), row(100, 100000, 100000), row(200, 101000, 100500)];
  assert.deepEqual(benchmarkRows(rows), rows.slice(1));
  const c = equityComparison(benchmarkRows(rows));
  assert.ok(Math.abs(c.account - 0.01) < 1e-12 && Math.abs(c.benchmark - 0.005) < 1e-12);
  assert.equal(benchmarkRows(rows.slice(1)).length, 2);
  assert.deepEqual(benchmarkRows([row(0, 1, null)]), [row(0, 1, null)]);  // none at all: nothing to start from
});

test("money never shows a negative zero", async () => {
  const { formatMoney } = await import("../web/ui-model.mjs");
  assert.equal(formatMoney(-0.3), "$0");
  assert.equal(formatMoney(-0.004, 2), "$0.00");
  assert.equal(formatMoney(-0.3, 2), "−$0.30");
  assert.equal(formatMoney(-0.6), "−$1");
  assert.equal(formatMoney(1234.5, 2), "$1,234.50");
  assert.equal(formatMoney(null), "–");
});

test("quantities keep five significant digits and never lose a whole unit", async () => {
  const { formatQty } = await import("../web/ui-model.mjs");
  assert.equal(formatQty(5.717916), "5.7179");
  assert.equal(formatQty(12.617412), "12.617");
  assert.equal(formatQty(8123.456789), "8,123.5");
  assert.equal(formatQty(1234567.89), "1,234,568");
  assert.equal(formatQty(0.010315), "0.010315");
  assert.equal(formatQty(0.00012345), "0.00012345");
  assert.equal(formatQty(-1.5), "-1.5");
  assert.equal(formatQty(1000), "1,000");
  assert.equal(formatQty(0), "0");
  assert.equal(formatQty(null), "–");
});

test("stored text reads in words, while rules and code stay as written", async () => {
  const { readable, strategyName } = await import("../web/ui-model.mjs");
  assert.equal(strategyName("defensive_lowvol_rotation_trend v2"), "Defensive low-volatility rotation trend v2");
  assert.equal(strategyName("Pullback in big tech v1"), "Pullback in big tech v1");
  assert.equal(readable("Probe started: defensive_lowvol v1"), "Probe started: Defensive low-volatility v1");
  assert.equal(readable("defensive_lowvol: waiting"), "Defensive low-volatility: waiting");
  assert.equal(readable("resized from 4.782152 to 1.594051 by strategy_allocation"), "resized from 4.7822 to 1.5941 by Strategy allocation limit");
  assert.equal(readable("no room under max_gross_pct (room $0.00)"), "no room under Max gross exposure (room $0.00)");
  assert.equal(readable("see exp:1 and strategy:12 -> weak"), "see experiment #1 and strategy #12 → weak");
  assert.equal(readable("exit rule `close < x_y` with {'thr': 84, 'fast_len': 10}; time stop"), "exit rule `close < x_y` with thr = 84, fast len = 10; time stop");
  assert.equal(readable("exit rule `close < 0` with {}; time stop"), "exit rule `close < 0`; time stop");
  assert.equal(readable('{"max_gross_pct": 0.8}'), "Max gross exposure = 0.8");
  // A rule is code even without backticks: only its result arrow and its settings are reworded.
  assert.equal(readable("Rule values: rolling_max(close, fast_len) = 3 > my_level = 2 -> true"), "Rule values: rolling_max(close, fast_len) = 3 > my_level = 2 → true");
  assert.equal(readable("Rule: close < my_level {'thr': 84}"), "Rule: close < my_level with thr = 84");
  assert.equal(readable("defensive_lowvol: bought 1,017.211538 SOL-USD at 124.80."), "Defensive low-volatility: bought 1,017.2 SOL-USD at 124.80.");
  assert.equal(readable("bought 0.010315 BTC-USD at 87250.123456"), "bought 0.010315 BTC-USD at 87250.123456");
  assert.equal(readable("Failed gates: deflated_psr"), "Failed gates: Deflated PSR");
  assert.equal(readable("at https://x.test/a_b and QD_LLM_KEY"), "at https://x.test/a_b and QD_LLM_KEY");
  assert.equal(readable(null), "");
});

test("journal search finds the words on screen as well as the stored ones", () => {
  const entry = { kind: "risk", title: "Risk engine resized buy SPY", body: "resized from 2 to 1 by strategy_allocation" };
  assert.ok(journalMatches(entry, "allocation limit"));
  assert.ok(journalMatches(entry, "strategy_allocation"));
  assert.ok(journalMatches({ kind: "decision", title: "Probe started: Momentum", refs: { probe: true } }, "decision"));  // the stored kind too
});

test("a full-history search names the stored words behind the ones on screen", async () => {
  const { storedWords } = await import("../web/ui-model.mjs");
  assert.deepEqual(storedWords("Allocation LIMIT"), ["limit strategy_allocation"]);
  assert.deepEqual(storedWords("2× costs"), ["2× test_return_cost_x2", "2× min_cost_stress_return", "costs test_return_cost_x2", "costs min_cost_stress_return"]);
  assert.ok(storedWords("not promoted").includes("promoted rejected:"));
  assert.deepEqual(storedWords("momentum #17 a"), []);
});

test("recent events skip noise and read a burst of fills as one", () => {
  const e = (id, kind, title, refs) => ({ id, ts: 86400 * 20 + id, kind, title, refs, author: "rules" });
  const rows = [e(9, "system", "Worker started"), e(8, "fill", "Filled: buy 2 SPY", { order_id: 2 }), e(7, "fill", "Filled: buy 1.5 BTC-USD", { order_id: 1 }),
    e(6, "fill", "Filled: sell 1 KO", { order_id: 9 }), e(5, "decision", "Rejected: Gap fade", { experiment_id: 4 }), e(4, "observation", "Looked"), e(3, "risk", "Risk engine resized buy KO"), e(2, "review", "Weekly review"), e(1, "review", "Older review")];
  const events = recentEvents(rows);
  assert.deepEqual(events.map((x) => x.title), ["2 orders filled: buy SPY, BTC-USD", "Filled: sell 1 KO", "Not promoted: Gap fade", "Risk engine resized buy KO", "Weekly review"]);
  assert.deepEqual([events[0].refs, events[1].refs], [{}, { order_id: 9 }]);  // a group opens the journal, one fill opens its order
  assert.equal(rows[1].refs.order_id, 2);  // the journal's own entries are untouched
  assert.deepEqual(recentEvents([]), []);
});

test("why ideas fail names only recorded gates and says what was not recorded", () => {
  const r = { passed: 1, failed: 4, errors: 2, failed_without_gates: 1, gate_failures: [{ gate: "deflated_psr", n: 3, sole: 1 }, { gate: "test_sharpe", n: 1, sole: 0 }] };
  assert.equal(failureSummary(r), "4 of 5 ideas tested missed at least one gate. Missed most often: Deflated PSR (3 of 3), Test Sharpe (1 of 3). 1 idea missed only Deflated PSR. 1 idea failed with no gate recorded. 2 more stopped with an error before a result.");
  assert.equal(failureSummary({ passed: 0, failed: 0, errors: 0, failed_without_gates: 0, gate_failures: [] }), "No idea has finished its test yet.");
  assert.equal(failureSummary({ passed: 2, failed: 0, errors: 0, failed_without_gates: 0, gate_failures: [] }), "All 2 ideas tested passed every gate.");
});

test("a time limit shorter than one session reads in trading hours, not a share of 24", () => {
  const limit = (max_hold_bars, max_hold_hours, max_hold_days) => behaviorRows({ max_hold_bars, max_hold_hours, max_hold_days, avg_hold_days: 1, trades_measured: 2, exits: [], exit_rules: {}, assumed_cost_bps: 3, fills_measured: 0 },
    { closed_trades: 2, days_live: 1 })[0];
  assert.match(limit(4, 1, 4 / 26)[1], /^At most 4 bars, about 1 hour of trading\./);  // NASDAQ: 26 bars a session
  assert.match(limit(26, 6.5, 1)[1], /about 1 day of trading\./);
  assert.match(limit(130, 32.5, 5)[1], /about 5 days of trading\./);
  assert.match(limit(8, 2, 8 / 96)[1], /about 2 hours of trading\./);  // CRYPTO: 96 bars a day
  assert.match(limit(192, 48, 2)[1], /about 2 days of trading\./);
  assert.match(limit(4, 1, 4 / 26)[2], /^1 day on average over 2 closed trades, nights and weekends included$/);
});

test("intended and actual behavior never estimates a missing record", () => {
  const b = { max_hold_bars: 52, max_hold_days: 2, avg_hold_days: 0.5, trades_measured: 1, test_trades: 30, test_days: 90, exits: [{ reason: "stop-loss 5%", n: 1 }],
    exit_rules: { "exit rule": true, "stop-loss": 0.05, "take-profit": null, "time limit": 52, rotation: 3 }, assumed_cost_bps: 3, paid_cost_bps: 5, fills_measured: 2 };
  const rows = Object.fromEntries(behaviorRows(b, { closed_trades: 4, days_live: 10 }).map(([k, ...v]) => [k, v]));
  assert.match(rows["Holding time"][0], /At most 52 bars, about 2 days of trading.*not recorded/);
  assert.match(rows["Holding time"][1], /12 hours on average over 1 closed trade,/);
  assert.deepEqual(rows.Turnover, ["Sealed test: 30 trades in 90 days, 10 per 30 days", "4 trades in 10 days, 12 per 30 days"]);
  assert.deepEqual(rows["Exit reasons"], ["exit rule; stop-loss at 5%; after 52 bars; when it leaves the top 3", "stop-loss 5%: 1"]);
  const early = behaviorRows({ ...b, max_hold_bars: null, avg_hold_days: null, test_trades: null, exits: [], fills_measured: 0 }, { closed_trades: 1, days_live: 2 }).map((r) => r.slice(1).join(" | "));
  assert.match(early[0], /No time limit.*\| No closed trade yet/);
  assert.equal(early[1], "Not recorded | 1 closed trade in 2 days, too early for a rate");
  assert.match(early[2], /\| No exits yet$/); assert.match(early[3], /\| No fills yet$/);
});

// ---------------------------------------------------------------- the building
const house = (over = {}) => floorState({ strategies: [strategy, { ...strategy, id: 8, probe: 0 }], positions: [{}, {}, {}], open_orders: [{ strategy_id: 7, side: "buy", symbol: "AAPL" }],
  account: { exposure: 0.4, drawdown: -0.05, equity: 1e5 }, limits: { max_gross_pct: 0.8, max_drawdown_pct: 0.1 }, budget: { month_spent: 10, monthly_cap: 40, day_remaining: 5, month_remaining: 30 },
  counts: { strategies: 5 }, ...over });

test("the building only draws what the desk recorded", () => {
  const b = buildingState(house(), snapshots(), { passed: 2, failed: 9, probes_ever: 3, gate_failures: [{ gate: "min_trades", n: 6, label: "x" }] });
  assert.equal(b.alive, true); assert.equal(b.halt, false);
  assert.deepEqual([b.strategies, b.probes, b.team.length, b.positions, b.orders], [1, 1, 2, 3, 1]);
  assert.deepEqual([b.passed, b.failed, b.gates], [2, 9, [{ gate: "min_trades", n: 6 }]]);
  assert.equal(b.graves, 6 + 3);  // 9 failed, 3 of them became probes; 5 strategies ever, 2 still here
  assert.equal(b.curve.length, snapshots().length);
});

test("an empty desk has empty rooms, not invented ones", () => {
  const b = buildingState(house({ strategies: [], positions: [], open_orders: [], counts: {} }), [], null);
  assert.deepEqual([b.strategies, b.probes, b.team.length, b.positions, b.orders, b.passed, b.failed, b.graves], Array(8).fill(0));
  assert.deepEqual([b.gates, b.books, b.curve], [[], [], []]);
});

test("a stop, a halt or a dead worker always shows on the building", () => {
  for (const flag of ["emergency_stop", "system_halt", "drawdown_halt"]) {
    const s = house(); s.controls[flag] = true;
    assert.equal(buildingState(s, snapshots()).halt, true, flag);
  }
  const s = house(); s.worker.alive = false;
  const b = buildingState(s, snapshots());
  assert.equal(b.alive, false); assert.equal(b.running, false);
});

test("file-like strategy names read as words", async () => {
  const { strategyName } = await import("../web/ui-model.mjs");
  assert.equal(strategyName("rel_strength_vs_qqq_2to4w"), "Relative strength vs QQQ 2 to 4 weeks");
  assert.equal(strategyName("exp2_rotation_trend_persistence_monthly"), "Rotation trend persistence monthly");
  assert.equal(strategyName("exp2"), "exp2");
  assert.equal(strategyName("Calm stocks in an uptrend"), "Calm stocks in an uptrend");
});

test("UTC times in stored text are shown on the reader's clock", async () => {
  const { readable } = await import("../web/ui-model.mjs");
  const before = process.env.TZ;
  process.env.TZ = "Europe/Istanbul";
  try {
    assert.equal(readable("Entry signal at the 2026-12-22 22:30 UTC 15-minute bar close"), "Entry signal at the Dec 23, 01:30 GMT+3 15-minute bar close");
    assert.equal(readable("code `2026-12-22 22:30 UTC` stays"), "code `2026-12-22 22:30 UTC` stays");
  } finally { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; }
});

test("trade labels that would overlap become one, and part again with room", async () => {
  const { tradeMarkers } = await import("../web/ui-model.mjs");
  const times = [0, 100, 200, 300, 400], fills = [{ ts: 210, side: "buy", qty: 2 }, { ts: 110, side: "buy", qty: 1.5 }, { ts: 220, side: "sell", qty: 1 }, { ts: 450, side: "cover", qty: 1 }, { ts: -5, side: "buy", qty: 9 }];
  assert.deepEqual(tradeMarkers(fills, times, 2).map((m) => [m.time, m.up, m.text]), [[100, true, "2 buys, 3.5"], [200, false, "sell 1"], [400, true, "cover 1"]]);
  assert.deepEqual(tradeMarkers(fills, times, 1).map((m) => m.text), ["buy 1.5", "buy 2", "sell 1", "cover 1"]);
  assert.equal(tradeMarkers(fills, times, 10)[0].text, "3 trades");
});

test("number and date formatters are made once and read like the browser's own", async () => {
  const { dateFormat, numberFormat } = await import("../web/ui-model.mjs");
  const money = { minimumFractionDigits: 2, maximumFractionDigits: 2 }, clock = { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" };
  assert.equal(numberFormat(money), numberFormat({ ...money }));
  assert.equal(dateFormat(clock), dateFormat({ ...clock }));
  assert.notEqual(numberFormat(money), numberFormat({ ...money, maximumFractionDigits: 4 }));
  assert.notEqual(dateFormat(clock), dateFormat(clock, "de-DE"));
  for (const v of [0, -0, -1234.565, 1e9, 0.004]) assert.equal(numberFormat(money).format(v), v.toLocaleString("en-US", money));
  assert.equal(dateFormat(clock).format(1794409200000), new Date(1794409200000).toLocaleString("en-US", clock));
});
