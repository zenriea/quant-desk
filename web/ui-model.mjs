// Small, dependency-free display models shared by the UI and its regression tests.
export function limitUsage(value, limit) {
  if (!Number.isFinite(value) || !Number.isFinite(limit) || limit <= 0) return 0;
  return Math.min(100, Math.max(0, Math.abs(value) / limit * 100));
}

export function equityInRange(rows, range, now) {
  const seconds = { day: 86400, week: 7 * 86400, month: 30 * 86400 }[range];
  if (!seconds) return rows;
  return rows.filter((row) => row.ts >= now - seconds);
}

// Compare the same snapshot endpoints shown in the selected chart range.
// `uninvested`: no exposure in any snapshot and no fill since the range began, so the gap is cash vs. QQQ, not skill.
// The part of the range that has the current benchmark's own records: it may have been chosen later.
export function benchmarkRows(rows) {
  return rows.slice(Math.max(0, rows.findIndex((r) => r.benchmark_equity > 0)));
}
export function equityComparison(rows, lastFillTs = null) {
  const first = rows[0], last = rows.at(-1);
  if (!first || first === last || last.ts <= first.ts || !(first.equity > 0) || !(first.benchmark_equity > 0) ||
      !Number.isFinite(last.equity) || !(last.benchmark_equity > 0)) return null;
  const account = last.equity / first.equity - 1, benchmark = last.benchmark_equity / first.benchmark_equity - 1;
  const uninvested = rows.every((r) => !(r.gross > 0)) && !(lastFillTs >= first.ts);
  // The benchmarks at the desk's own exposure: between snapshots, hold the previous snapshot's stock share
  // of equity in the stock benchmark (QQQ), its crypto share in BTC, and the rest in cash. Shares sold short
  // count against the share, so a pair is close to no market exposure at all.
  // A benchmark price missing where the account held that asset class leaves the comparison unknown,
  // not flat: `matched` is then null rather than a silently cash-like number.
  let matched = 1, stockW = 0, cryptoW = 0, span = 0, missing = new Set();
  const move = (a, b, key, w) => {
    if (!w) return 0;
    if (a[key] > 0 && b[key] > 0) return b[key] / a[key] - 1;
    missing.add(key); return 0;
  };
  for (let i = 0; i + 1 < rows.length; i++) {
    const a = rows[i], b = rows[i + 1], dt = b.ts - a.ts;
    if (!(dt > 0)) continue;
    const eq = a.equity > 0 ? a.equity : 0;
    const crypto = eq && a.crypto_gross > 0 ? Math.min(1, a.crypto_gross / eq) : 0;
    const net = Number.isFinite(a.cash) ? a.equity - a.cash : a.gross;
    const stock = eq && a.gross > 0 ? Math.min(1 - crypto, Math.max(-1, (net - (a.crypto_gross || 0)) / eq)) : 0;
    matched *= 1 + stock * move(a, b, "benchmark_equity", stock) + crypto * move(a, b, "crypto_benchmark_equity", crypto);
    stockW += stock * dt; cryptoW += crypto * dt; span += dt;
  }
  const stockExposure = span > 0 ? stockW / span : 0, cryptoExposure = span > 0 ? cryptoW / span : 0;
  return { account, benchmark, difference: account - benchmark, uninvested,
           avgExposure: stockExposure + cryptoExposure, stockExposure, cryptoExposure,
           matchedMissing: [...missing].map((k) => k === "benchmark_equity" ? "stock" : "crypto"),
           matched: missing.size ? null : matched - 1, matchedDifference: missing.size ? null : account - (matched - 1) };
}

// The desk beside rule-based books that use no AI. They start on different days, so the measure is return minus
// their own benchmark's return over their own life. A few days of that is luck, so a rank needs LEAGUE_DAYS of records,
// and a book that never invested is only cash: it is listed apart and never ranked.
// The period ends at the last record, so a book that stopped updating stops ageing. A rival's `last` is its last bar's
// open time, so its period reads one bar short.
// Idle cash held in QQQ is the benchmark, not the desk's work, so the desk's row leaves it out.
export const LEAGUE_DAYS = 30;
export function leagueRows(rivals, account, equityRows = [], now = Infinity) {
  const idle = account.idle?.pnl || 0, result = account.return - idle / account.initial;
  const rows = equityRows.filter((r) => r.equity > 0).map((r) => ({ ...r, equity: r.equity - (r.idle_pnl || 0), gross: (r.gross || 0) - (r.idle_value || 0) }));
  let peak = 0, worst = idle ? 0 : account.drawdown ?? 0;
  for (const r of rows) { peak = Math.max(peak, r.equity); worst = Math.min(worst, r.equity / peak - 1); }
  const exposure = rows.length ? rows.reduce((sum, r) => sum + (r.gross || 0) / r.equity, 0) / rows.length : null;
  const desk = { desk: true, name: "Your desk", started: account.tracking_since, last: rows.at(-1)?.ts ?? account.tracking_since ?? 0, total_return: result,
    excess: account.benchmark_return == null ? null : result - account.benchmark_return, drawdown: worst,
    invested: account.ever_invested, exposure: account.ever_invested ? exposure || null : exposure,  // sampled rows can miss every holding: unknown, not 0
    curve: rows.map((r) => [r.ts, r.equity / account.initial - 1]) };
  const all = [desk, ...rivals].map((r) => ({ ...r, days: ((r.last ?? now) - r.started) / 86400, invested: r.invested ?? r.exposure > 0 }));
  const mature = (r) => r.invested && r.excess != null && r.days >= LEAGUE_DAYS;
  all.sort((a, b) => b.invested - a.invested || mature(b) - mature(a) || (b.excess ?? -Infinity) - (a.excess ?? -Infinity) || 0);
  const ranked = all.filter(mature).length;
  return all.map((r, i) => ({ ...r, rank: ranked > 1 && i < ranked ? i + 1 : null }));
}

const percent = (v) => { const text = Math.abs(v * 100).toFixed(2); return (Number(text) ? v < 0 ? "−" : "+" : "") + text + "%"; };
// Target, quantity and value of an entry, then the desk's own recorded notes. A gap without a note is called just that.
export function sizingText(s, short = false) {
  if (!s) return "";
  const out = [s.target == null ? null : `Target about ${formatMoney(s.target)}`,
    s.filled_qty ? `${short ? "Sold short" : "Bought"} ${formatQty(s.filled_qty)} for ${formatMoney(s.value)}` : `Ordered ${formatQty(s.qty)}, nothing filled yet`,
    ...s.reasons.map((r) => cap(r.replace(/\.$/, "")))].filter(Boolean);
  if (s.target == null) out.push("No target was recorded");
  else if (s.filled_qty && !s.reasons.length && Math.abs(s.value / s.target - 1) > 0.02) out.push("No reason for the difference was recorded");
  return out.join(". ") + ".";
}
// Trading has to beat doing nothing with the same symbols.
export function holdText(own, hold, probe) {
  if (own == null || hold == null) return "";
  const gap = Math.round((own - hold) * 1e4), who = `This ${probe ? "probe" : "strategy"}`;
  return `${who} ${gap < 0 ? "trailed" : gap > 0 ? "is ahead of" : "is level with"} simply holding the same symbols: ${percent(own)} against ${percent(hold)}, before the cost of buying them.`;
}

export function showAnnualizedReturn(window) {
  return Number.isFinite(window?.start) && Number.isFinite(window?.end) && window.end - window.start >= 90 * 86400;
}

// Old journal rows remain immutable. Translate their display copy alongside newly written rows.
export function journalPresentation(entry) {
  const title = String(entry.title ?? "");
  if (entry.kind !== "decision") return { kind: entry.kind, title };
  if (entry.refs?.probe === true || /^(?:New probe live|Probe (?:started|approved, waiting for room)):/i.test(title)) {
    return { kind: "probe", title: title.replace(/^New probe live:/i, "Probe started:") };
  }
  if (!/^Rejected:/i.test(title)) return { kind: entry.kind, title };
  const body = String(entry.body ?? "");
  // Recover an exact count only from the original rules engine or gate override templates.
  const failed = /\[Risk\/gate engine\] Allocation refused: gates failed \(([a-z0-9_, ]+)\)\./.exec(body)?.[1] ||
    (entry.author === "rules" ? /Failed gates: ([a-z0-9_, ]+)\. I am rejecting it\./.exec(body)?.[1] : null);
  const names = failed?.split(", ") || [];
  const count = names.length && names.every((name) => Object.hasOwn(GATE_LABEL, name)) ? names.length : 0;
  return { kind: entry.kind, title: title.replace(/^Rejected:/i, count ? `Not promoted (missed ${count} ${count === 1 ? "gate" : "gates"}):` : "Not promoted:") };
}

export function journalMatches(entry, query) {
  const { kind, title } = journalPresentation(entry);
  const refs = Object.entries(entry.refs || {}).flatMap(([key, id]) => [key.replace(/_id$/, ""), `#${id}`]);
  if (entry.llm_call_id) refs.push("model inputs", `#${entry.llm_call_id}`);
  const text = [title, entry.title, entry.body, kind, entry.kind, String(entry.author ?? "").replaceAll("_", " "), ...refs].flatMap((part) => [part, readable(part)]).join(" ").toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every((word) => text.includes(word));
}

// The server searches the text as stored. These are the stored names whose wording on screen contains a typed word,
// as "<word> <stored text>". They only widen the search: journalMatches decides which of its results are shown.
export function storedWords(query) {
  const wording = [...Object.entries(GATE_LABEL), ["strategy_allocation", settingLabel("strategy_allocation")], ...LIMIT_FIELDS.map((f) => [f.k, f.label]),
    ["rejected:", "Not promoted (missed gates):"], ["new probe live:", "Probe started:"], ["exp:", "experiment"]];
  const words = query.toLowerCase().trim().split(/\s+/).slice(0, 8).filter((word) => word.length > 1);
  return [...new Set(words.flatMap((word) => wording.filter(([stored, label]) => label.toLowerCase().includes(word) && !stored.includes(word))
    .map(([stored]) => `${word} ${stored}`)))].slice(0, 60);  // the server takes no more
}

// "<strategy>: waiting for the <time> <bar> bar" is written once per strategy for the same bar.
// Consecutive ones for one bar read as one row: which bar, and who is waiting for it.
const WAITING = /^(.+): waiting for the (.+ bar)$/;
export function groupJournal(entries) {
  const out = [];
  for (const entry of entries) {
    const m = entry.kind === "data" ? WAITING.exec(String(entry.title ?? "")) : null;
    const last = out.at(-1);
    if (m && last?.bar === m[2]) { last.entries.push(entry); last.names.push(m[1]); continue; }
    out.push(m ? { bar: m[2], entries: [entry], names: [m[1]] } : { entry });
  }
  return out.map((item) => item.entries?.length === 1 ? { entry: item.entries[0] } : item);
}

// Why ideas fail, from recorded gate results only.
export function failureSummary(r) {
  const tested = r.passed + r.failed, known = r.failed - r.failed_without_gates;
  const ideas = (n) => `${n} idea${n === 1 ? "" : "s"}`;
  if (!tested) return "No idea has finished its test yet.";
  const text = [r.failed ? `${r.failed} of ${ideas(tested)} tested missed at least one gate.` : `All ${ideas(tested)} tested passed every gate.`];
  const top = r.gate_failures.slice(0, 3);
  if (top.length) text.push(`Missed most often: ${top.map((g) => `${gateLabel(g.gate)} (${g.n} of ${known})`).join(", ")}.`);
  const sole = [...r.gate_failures].sort((a, b) => b.sole - a.sole)[0];
  if (sole?.sole) text.push(`${ideas(sole.sole)} missed only ${gateLabel(sole.gate)}.`);
  if (r.failed_without_gates) text.push(`${ideas(r.failed_without_gates)} failed with no gate recorded.`);
  if (r.errors) text.push(`${r.errors} more stopped with an error before a result.`);
  return text.join(" ");
}

// What a strategy was meant to do beside what it did: [what, intended, actual]. "Not recorded" is said, never estimated.
export function behaviorRows(b, live) {
  const count = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
  const days = (d, hours = d * 24) => d < 1 ? count(Number(hours.toFixed(1)), "hour") : count(Number(d.toFixed(1)), "day");
  const rate = (n, d) => `${count(n, "trade")} in ${days(d)}, ${Number((n / d * 30).toFixed(1))} per 30 days`;
  const x = b.exit_rules, pct = (v) => `${Number((v * 100).toFixed(1))}%`;
  const rules = [x["exit rule"] && "exit rule", x["stop-loss"] && `stop-loss at ${pct(x["stop-loss"])}`, x["take-profit"] && `take-profit at ${pct(x["take-profit"])}`,
    x["time limit"] && `after ${x["time limit"]} bars`, x.rotation && `when it leaves the top ${x.rotation}`].filter(Boolean);
  const bp = (v) => `${Number(v.toFixed(1))} bp`;
  return [
    ["Holding time", b.max_hold_bars ? `At most ${b.max_hold_bars} bars, about ${days(b.max_hold_days, b.max_hold_hours)} of trading. The test's average was not recorded` : "No time limit; the exit rules decide. The test's average was not recorded",
      b.avg_hold_days == null ? "No closed trade yet" : `${days(b.avg_hold_days)} on average over ${count(b.trades_measured, "closed trade")}, nights and weekends included`],
    ["Turnover", b.test_trades == null || !b.test_days ? "Not recorded" : `Sealed test: ${rate(b.test_trades, b.test_days)}`,
      live.days_live < 7 ? `${count(live.closed_trades, "closed trade")} in ${days(live.days_live)}, too early for a rate` : rate(live.closed_trades, live.days_live)],
    ["Exit reasons", rules.length ? rules.join("; ") : "Not recorded", b.exits.length ? b.exits.map((e) => `${e.reason}: ${e.n}`).join("; ") : "No exits yet"],
    ["Slippage per fill", `Backtests assume at least ${bp(b.assumed_cost_bps)}, half the spread included (current cost settings)`,
      b.fills_measured ? `${bp(b.paid_cost_bps)} on average over ${count(b.fills_measured, "fill")}, half the spread included` : "No fills yet"],
  ];
}

// The latest things that changed the desk. Fills that follow each other read as one event.
export const EVENT_KINDS = ["decision", "fill", "risk", "review"];
export function recentEvents(entries, n = 5) {
  const out = [];
  for (const entry of entries.filter((e) => EVENT_KINDS.includes(e.kind))) {
    const fill = entry.kind === "fill" && /^Filled: (\w+) \S+ (\S+)/.exec(entry.title ?? ""), last = out.at(-1);
    if (fill && last?.side === fill[1] && last.day === Math.floor(entry.ts / 86400)) {
      last.symbols.push(fill[2]); last.refs = {};
      const names = [...new Set(last.symbols)];
      last.title = `${last.symbols.length} orders filled: ${fill[1]} ${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}`;
      continue;
    }
    if (out.length === n) break;
    out.push({ ts: entry.ts, refs: entry.refs, ...journalPresentation(entry), ...(fill ? { side: fill[1], symbols: [fill[2]], day: Math.floor(entry.ts / 86400) } : {}) });
  }
  return out;
}

export function deskHealth(s) {
  const c = s.controls;
  if (c.emergency_stop) return { tone: "bad", label: "Emergency stop active" };
  if (c.system_halt) return { tone: "bad", label: "Ledger integrity halt" };
  if (c.drawdown_halt) return { tone: "bad", label: "Drawdown limit reached" };
  if (!s.worker.alive) return { tone: "bad", label: "Worker offline" };
  if (c.paused) return { tone: "warn", label: "Agent paused, exits still watched" };
  if (s.data.problems.length || (!s.mode.alpaca_configured && s.mode.market_data !== "synthetic")) {
    return { tone: "warn", label: "Market data needs attention" };
  }
  if (s.mode.llm !== "demo" && (s.budget.day_remaining <= 0 || s.budget.month_remaining <= 0)) {
    return { tone: "warn", label: "AI budget exhausted" };
  }
  return { tone: "ok", label: "Desk online, paper mode" };
}

// Worker schedules are snapshots and may predate an operator action. Both dashboard
// summaries must prefer the current controls over what the worker last planned.
export function displayedActivity(s) {
  const waiting = (activity, detail, what) => ({ activity, detail, next_actions: [{ what }] });
  if (s.controls.emergency_stop) return waiting("stopped", "Research, new orders and fills are halted.",
    "Waiting for the emergency stop to be cleared.");
  if (!s.worker.alive) return waiting("offline", "The worker is offline.", "Waiting for the worker to reconnect.");
  if (s.controls.paused) return waiting("paused", "No new research or positions. Exits and risk monitoring continue.",
    "Scheduled research resumes when the agent is resumed.");
  return s.agent || {};
}

// ---------------------------------------------------------------- trading floor
// What each person on the pixel floor is doing, read only from stored records.
// Moves at least this big (over about a day) are worth a reaction; crypto swings more, so it takes more.
export const FLOOR_MOVES = { own: 0.01, NASDAQ: 0.015, CRYPTO: 0.04 };
const signed = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v * 100).toFixed(1) + "%";

// Points are [ts, level], levels above zero. Compares the last one with the level a day earlier, or with the
// first point of a line younger than a day. Null when that would mislead: no recent point, or a gap of days.
export function dayMove(points, now) {
  const last = points.at(-1);
  if (!last || now - last[0] > 2 * 3600) return null;
  const base = points.filter(([ts]) => ts <= last[0] - 86400).at(-1) || points[0];
  if (base === last || last[0] - base[0] > 4 * 86400) return null;
  return { change: last[1] / base[1] - 1, since: base[0] };
}

export function floorMarkets(s, equityRows) {
  const move = (key) => dayMove(equityRows.filter((r) => r[key] > 0).map((r) => [r.ts, r[key]]), s.now);
  return { NASDAQ: { open: s.sessions.NASDAQ.open, move: move("benchmark_equity") },
    CRYPTO: { open: true, move: move("crypto_benchmark_equity") }, desk: { open: true, move: move("equity") } };
}

// The halts and the worker first, then a closed market, then recorded work, then feelings, then waiting.
// `busy` is recorded work as { mood, why }; someone without a venue (the analyst) feels both markets.
export function floorMood({ role, venue, busy, move }, { controls, alive, markets }) {
  const halt = controls.emergency_stop ? "The emergency stop is on." : controls.system_halt ? "The ledger integrity halt is on."
    : controls.drawdown_halt ? "The drawdown limit was reached. Exits still run." : null;
  if (halt) return { mood: "stopped", why: halt };
  if (!alive) return { mood: "offline", why: "The worker is offline." };
  if (venue && !markets[venue].open) return { mood: "asleep", why: `The ${MARKET[venue]} is closed.` };
  if (busy) return busy;
  if (move?.change >= FLOOR_MOVES.own) return { mood: "celebrating", why: `Own result ${signed(move.change)} in a day.` };
  const fallen = (venue ? [venue] : ["NASDAQ", "CRYPTO"]).find((v) => markets[v].open && markets[v].move?.change <= -FLOOR_MOVES[v]);
  if (fallen) return { mood: "panicking", why: `The ${MARKET[fallen]} moved ${signed(markets[fallen].move.change)} in a day.` };
  if (move?.change <= -FLOOR_MOVES.own) return { mood: "panicking", why: `Own result ${signed(move.change)} in a day.` };
  if (controls.paused && role !== "rival") return { mood: "paused", why: "The agent is paused. Exits still run." };
  return { mood: "watching", why: "Nothing to react to right now." };
}

const ANALYST_WORK = { researching: "researching", deciding: "researching", reviewing: "researching", testing: "testing", trading: "trading" };
export function floorCast(s, equityRows) {
  const markets = floorMarkets(s, equityRows), { sleeves = [], baselines = [] } = s.pipeline.forward || {};
  const place = (person, busy) => ({ ...person, ...floorMood({ ...person, busy },
    { controls: s.controls, alive: s.worker.alive, markets }) });
  const levels = (curve = []) => curve.map(([ts, ret]) => [ts, 1 + ret]).filter(([, level]) => level > 0);
  const now = displayedActivity(s), work = ANALYST_WORK[now.activity];
  const analyst = place({ key: "analyst", role: "analyst", name: "AI analyst", move: markets.desk.move,
    curve: equityRows.filter((r) => r.equity > 0).map((r) => [r.ts, r.equity]),
    experiment: Number(/^Experiment (\d+)/.exec(now.detail)?.[1]) || null }, work && { mood: work, why: `${now.detail}.` });
  const traders = s.strategies.map((t) => {
    const order = s.open_orders.find((o) => o.strategy_id === t.id);
    const curve = levels(sleeves.find((b) => b.id === t.id)?.curve);
    return place({ key: `strategy-${t.id}`, id: t.id, role: t.probe ? "probe" : "strategy", name: strategyName(t.name), venue: t.venue, curve, move: dayMove(curve, s.now) },
      order ? { mood: "trading", why: `Order open: ${order.side} ${order.symbol}.` }
        : t.last_fill_at && s.now - t.last_fill_at < 900 ? { mood: "trading", why: "An order filled in the last 15 minutes." } : null);
  });
  const rivals = baselines.map((b) => {
    const curve = levels(b.curve);
    return place({ key: `rival-${b.venue}-${b.name}`, role: "rival", name: b.name, venue: b.venue, curve, move: dayMove(curve, s.now) });
  });
  return [analyst, ...traders, ...rivals];
}

// ---------------------------------------------------------------- gates
// One vocabulary for gate names everywhere, including text the server or the analyst wrote.
export const GATE_LABEL = {
  test_return: "Positive net return", validation_sharpe: "Validation Sharpe", test_sharpe: "Test Sharpe", test_trades: "Min trades",
  test_return_cost_x2: "2× costs", test_sharpe_delay_1bar: "1-bar delay", neighbor_positive_frac: "Similar settings",
  subperiod_positive_frac: "Sub-periods", top5_concentration: "Top-5 trades", deflated_psr: "Deflated PSR",
  universe_excess_return: "Beats its universe",
};
export const gateLabel = (name) => GATE_LABEL[name] || String(name ?? "").replaceAll("_", " ");
const GATE_KEYS = Object.keys(GATE_LABEL).sort((a, b) => b.length - a.length);
const GATE_RE = new RegExp(`\\b(${GATE_KEYS.join("|")})\\b`, "g");
export function friendlyGates(text) {
  return String(text ?? "").replace(GATE_RE, (key) => GATE_LABEL[key]);
}
// Always counted the same way: how many passed, out of how many.
export function holdoutLabel(n, days, lifetime) {
  if (!Number.isSafeInteger(n) || n < 0) {
    return Number.isSafeInteger(lifetime) && lifetime >= 0 ? `${lifetime} overlapping ${lifetime === 1 ? "test" : "tests"} overall` : "Test window overlap unknown";
  }
  const scope = Number.isSafeInteger(days) && days > 0 ? `${days}-day lookback` : "lookback not recorded";
  const overall = Number.isSafeInteger(lifetime) && lifetime !== n ? `, ${lifetime} overall` : "";
  return `${n} overlapping ${n === 1 ? "test" : "tests"}, ${scope}${overall}`;
}

// A revision next to the experiment it revises: what changed in the rules, the dates, the costs and the gates.
const RULE_FIELDS = [["direction", "Direction"], ["entry", "Entry"], ["exit", "Exit"], ["rank_by", "Rank by"], ["top_k", "Top K"], ["universe", "Universe"],
  ["params", "Parameter grid"], ["sizing", "Sizing"], ["stop_loss_pct", "Stop loss"], ["take_profit_pct", "Take profit"],
  ["max_hold_bars", "Max hold (bars)"], ["code", "Custom code"]];
const stable = (v) => v == null || v === "" ? null : typeof v === "object" ? JSON.stringify(Array.isArray(v) ? v : Object.fromEntries(Object.entries(v).sort())) : v;
export function compareExperiments(child, parent) {
  const cs = child.spec || {}, ps = parent.spec || {};
  const rules = RULE_FIELDS.map(([key, label]) => ({ key, label, parent: ps[key] ?? null, child: cs[key] ?? null,
    changed: stable(ps[key]) !== stable(cs[key]) })).filter((r) => r.changed || (r.parent ?? r.child) != null);
  const pu = new Set(ps.universe || []), cu = new Set(cs.universe || []);
  const universe = { added: [...cu].filter((x) => !pu.has(x)), removed: [...pu].filter((x) => !cu.has(x)) };
  rules.push({ key: "chosen_params", label: "Chosen on train", parent: parent.chosen_params ?? null, child: child.chosen_params ?? null,
    changed: stable(parent.chosen_params) !== stable(child.chosen_params) });
  const pw = parent.windows?.test, cw = child.windows?.test;
  const overlap = pw && cw ? Math.max(0, Math.min(pw.end, cw.end) - Math.max(pw.start, cw.start)) : 0;
  const dates = { parent: pw || null, child: cw || null,
    overlap: pw && cw && cw.end > cw.start ? overlap / (cw.end - cw.start) : null };
  const METRICS = [["total_return", "Net return"], ["sharpe", "Sharpe"], ["n_trades", "Trades"], ["max_drawdown", "Max drawdown"],
    ["cost_drag", "Cost drag"], ["fees_paid", "Fees paid"], ["slippage_paid", "Spread + impact paid"], ["exposure", "Exposure"],
    ["deflated_psr", "Deflated PSR"]];
  const metrics = METRICS.map(([key, label]) => ({ key, label, parent: parent.test?.[key] ?? null, child: child.test?.[key] ?? null }));
  const byName = (g) => new Map((g?.checks || []).map((c) => [c.name, c]));
  const pg = byName(parent.gates), cg = byName(child.gates);
  const gates = [...new Set([...pg.keys(), ...cg.keys()])].map((name) => {
    const a = pg.get(name), b = cg.get(name);
    return { name, parent: a ? a.pass : null, child: b ? b.pass : null, parentValue: a?.value ?? null, childValue: b?.value ?? null,
      flipped: a != null && b != null && a.pass !== b.pass };
  });
  return { rules, universe, dates, metrics, gates };
}

export function gateCount(total, failed) {
  return `${Math.max(0, total - failed)} of ${total} passed`;
}

const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);

// ---------------------------------------------------------------- display copy
// Making a formatter costs far more than using one, and a page shows hundreds of figures.
const formatters = new Map();
function formatter(Kind, locale, options) {
  const key = `${Kind === Intl.NumberFormat ? "number" : "date"} ${locale} ${JSON.stringify(options)}`;
  if (!formatters.has(key)) formatters.set(key, new Kind(locale, options));
  return formatters.get(key);
}
export const numberFormat = (options) => formatter(Intl.NumberFormat, "en-US", options);
// Pass null as the locale for the browser's own.
export const dateFormat = (options, locale = "en-US") => formatter(Intl.DateTimeFormat, locale ?? undefined, options);
// US separators, like the text the server writes. A loss that rounds away is zero, never "−$0".
export function formatMoney(v, digits = 0) {
  if (v == null || isNaN(v)) return "–";
  const text = numberFormat({ minimumFractionDigits: digits, maximumFractionDigits: digits }).format(Math.abs(v));
  return (v < 0 && /[1-9]/.test(text) ? "−$" : "$") + text;
}
// Five significant digits, whole units always kept: the rest is worth under a cent per hundred dollars held.
export function formatQty(v) {
  if (v == null) return "–";
  const digits = v ? Math.min(10, Math.max(0, 4 - Math.floor(Math.log10(Math.abs(v))))) : 0;
  return numberFormat({ maximumFractionDigits: digits }).format(v);
}
// The analyst's older names read like file names: "exp2_rel_strength_vs_qqq_2to4w" becomes "Relative strength vs QQQ 2 to 4 weeks".
const NAME_WORDS = { qqq: "QQQ", spy: "SPY", btc: "BTC", eth: "ETH", sol: "SOL", etf: "ETF", etfs: "ETFs", lowvol: "low-volatility", highvol: "high-volatility", vol: "volatility", rel: "relative", mom: "momentum" };
const NAME_SPANS = { h: "hours", d: "days", w: "weeks" };
export const strategyName = (name) => /_/.test(name ?? "") ? cap(name.replace(/^exp\d*_(?=\w)/, "").replaceAll("_", " ")
  .replace(/\b(\d+)to(\d+)([hdw])\b/g, (_, from, to, unit) => `${from} to ${to} ${NAME_SPANS[unit]}`)
  .replace(/\b[a-z]+\b/g, (word) => Object.hasOwn(NAME_WORDS, word) ? NAME_WORDS[word] : word)) : String(name ?? "");

// Times on the page are the browser's own, and every clock names its zone.
export const dt = (ts) => ts ? dateFormat({ month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" }).format(ts * 1000) : "–";

// One marker per group of same-direction trades that would print over each other. `gap` is the room a label needs,
// in bars, so zooming in separates them. `times` are the bar times, oldest first.
export function tradeMarkers(fills, times, gap) {
  const groups = { up: [], down: [] };
  for (const f of fills.filter((x) => x.ts >= times[0]).sort((a, b) => a.ts - b.ts)) {
    let bar = times.findIndex((t) => t > f.ts);
    bar = (bar < 0 ? times.length : bar) - 1;
    const list = groups[f.side === "buy" || f.side === "cover" ? "up" : "down"], last = list.at(-1);
    if (last && bar - last.bar < gap) last.fills.push(f);
    else list.push({ bar, fills: [f] });
  }
  return Object.entries(groups).flatMap(([direction, list]) => list.map(({ bar, fills: group }) => {
    const total = formatQty(group.reduce((sum, f) => sum + f.qty, 0)), side = group[0].side;
    return { time: times[bar], up: direction === "up", text: group.length === 1 ? `${side} ${total}`
      : group.every((f) => f.side === side) ? `${group.length} ${side}s, ${total}` : `${group.length} trades` };
  })).sort((a, b) => a.time - b.time);
}

// Stored text names things the way the code does. This rewords it for reading; the page keeps the original
// one click away. Code in backticks and the rules on a "Rule:" line stay as written.
const IDENTIFIER = /(?<![\w./:-])[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?![\w(]|\.\w)/g;
const settingLabel = (key) => key === "strategy_allocation" ? "Strategy allocation limit" : LIMIT_FIELDS.find((f) => f.k === key)?.label;
function readableLine(line) {
  const text = friendlyGates(line).replace(/ with \{\}/g, "").replace(/->/g, "→")
    .replace(/\b(\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC\b/g, (_, date, time) => dt(Date.parse(`${date}T${time}Z`) / 1000))
    .replace(/(?:(with )|([\w)] ))?\{\s*((?:'\w+'|"\w+")\s*:[^{}]*)\}/g, (_, joined = "", after, pairs) => (after ? `${after}with ` : joined) + pairs.replace(/(['"])(\w+)\1\s*:\s*/g, (_m, _q, key) => `${settingLabel(key) || key.replaceAll("_", " ")} = `))
    .replace(/\b(exp|experiment|strategy|order|hypothesis):(\d+)\b/g, (_, kind, id) => `${kind === "exp" ? "experiment" : kind} #${id}`);
  return /^Rule( values)?: /.test(line) ? text : text
    .replace(/(?<![\w.])\d[\d,]*\.\d{5,}(?= (?:[A-Z]|to \d|by ))/g, (n) => formatQty(Number(n.replaceAll(",", ""))))  // "7.211538 SOL-USD"
    .replace(IDENTIFIER, (key, at, whole) => settingLabel(key) ||
    (/(^|: )$/.test(whole.slice(0, at)) || /^ v\d/.test(whole.slice(at + key.length)) ? strategyName(key) : key.replaceAll("_", " ")));
}
export function readable(text) {
  return String(text ?? "").split(/(`[^`\n]{1,300}`)/).map((part, i) => i % 2 ? friendlyGates(part) : part.split("\n").map(readableLine).join("\n")).join("");
}

// "1 strategy and 2 probes", never "3 strategies" when some of them are probes.
export function liveLabel(strategies, probes) {
  const part = (n, one, many) => n ? `${n} ${n === 1 ? one : many}` : "";
  return [part(strategies, "strategy", "strategies"), part(probes, "probe", "probes")].filter(Boolean).join(" and ") || "nothing";
}
// The time machine's headline for one past moment, from /api/rewind.
export function rewindSummary({ account, strategies, controls }) {
  const usd = (v) => v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const live = strategies.filter((s) => s.status === "live"), probes = live.filter((s) => s.probe).length;
  const change = account && Math.abs(account.return * 100).toFixed(1), flat = change === "0.0";
  return [account ? `The paper account stood at ${usd(account.equity)}, ${flat ? "level with" : `${change}% ${account.return > 0 ? "above" : "below"}`} its start.` : "The desk had no account record yet.",
    controls.emergency_stop ? "The emergency stop was on." : controls.paused ? "The agent was paused." : "",
    controls.system_halt ? "A failed ledger check blocked new positions." : controls.drawdown_halt ? "The drawdown limit blocked new positions." :
      controls.daily_loss ? "The daily loss limit blocked new positions." : "",
    `${live.length ? cap(liveLabel(live.length - probes, probes)) : "Nothing"} ${live.length > 1 ? "were" : "was"} live.`].filter(Boolean).join(" ");
}

// A probe on a closed market is not waiting for the next bar anywhere; name the market instead.
const MARKET = { NASDAQ: "stock market", CRYPTO: "crypto market" };
function singleLiveVenue(s) {
  const venues = new Set((s.strategies || [])
    .filter((x) => x.status === "active" || x.status === "incubating")
    .map((x) => x.venue).filter((v) => Object.hasOwn(MARKET, v)));
  return venues.size === 1 ? [...venues][0] : null;
}

export function checkinSummary(s, verdict = tradingVerdict(s)) {
  const actions = displayedActivity(s).next_actions || [];
  const venue = singleLiveVenue(s);
  const normal = s.worker.alive && !["paused", "emergency_stop", "drawdown_halt", "system_halt"].some(k => s.controls[k]);
  const marketEvent = normal && venue && actions.find(a => a.venue === venue && ["signal", "market_open"].includes(a.kind));
  let text = verdict.text;
  if (normal && s.positions.length === 0 && s.account?.gross === 0 && Number.isFinite(s.account.cash)) {
    const cash = s.account.cash.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 0, maximumFractionDigits: 2 });
    text = `All ${cash} is in cash. ${text}`;
    if (s.counts?.orders === 0 && s.counts?.fills === 0) text += " No orders or fills yet.";
  }
  return { text, next: marketEvent || actions[0], nextLabel: marketEvent ? `Next in ${venue}` : "Next desk event" };
}

// One sentence that answers "why is (or isn't) the desk trading right now?".
// Green is kept for evidence (a strategy that passed every gate); probes get their own tone.
export function tradingVerdict(s) {
  const c = s.controls, p = s.pipeline || {};
  const strategies = p.live?.strategies || 0, probes = p.live?.probes || 0, live = strategies + probes;
  const liveTone = strategies ? "ok" : "probe";
  const fmt = signed;
  if (c.emergency_stop) return { tone: "bad", text: "Emergency stop is on, so nothing trades." };
  if (!s.worker.alive) return { tone: "bad", text: "The worker is offline, so nothing is researched or traded." };
  if (c.drawdown_halt || c.system_halt) return { tone: "bad", text: "A risk halt blocks new positions; exits still run." };
  const n = s.positions.filter((p) => !p.idle).length, held = `${n} open position${n === 1 ? "" : "s"}`;
  // Candidates arrive ranked by the server: current bar size, then passed-not-allocated, then probe-eligible.
  const best = (p.candidates || [])[0];
  const current = best && !best.bar_size_mismatch ? best : null;
  const idlePass = current?.passed && !current.allocated ? current : null;
  const passNote = idlePass ? ` #${idlePass.id} passed every gate (test ${fmt(idlePass.test_return)}) but was not allocated.` : "";
  // Pause outranks "live": a paused desk must never read as if it is about to trade.
  if (c.paused) return { tone: "warn", text: `Paused: no research and no new entries.${n ? ` ${held} ${n === 1 ? "is" : "are"} held; exits still run.` :
    live ? ` ${liveLabel(strategies, probes)} keep${live === 1 ? "s" : ""} ${live === 1 ? "its" : "their"} allocation; exits still run.` : ""}` };
  if (n) return { tone: liveTone, text: `Trading: ${held} across ${liveLabel(strategies, probes)}.` +
    (strategies ? "" : " Probes are forward paper tests, not evidence of an edge.") + passNote };
  if (live) {
    // The check-in pairs this verdict with the next desk event, which may be in another
    // market. When every live strategy is on one closed venue, say so instead of implying
    // the next bar close will fill it.
    const venue = singleLiveVenue(s), session = venue ? s.sessions?.[venue] : null;
    if (session && session.open === false) return { tone: liveTone, text:
      `${cap(liveLabel(strategies, probes))} live, but the ${MARKET[venue]} is closed, so entries wait for the next session.` +
      (strategies ? "" : " Forward test only, not evidence of an edge.") + passNote };
    return { tone: liveTone, text: `${cap(liveLabel(strategies, probes))} live. Waiting for entry signals on the next bar close.` +
      (strategies ? "" : " Forward test only, not evidence of an edge.") + passNote };
  }
  if (!p.finished) return { tone: "info", text: "No finished experiment in the last 7 days yet. The first research cycle needs market data." };
  const top = (p.gate_failures || [])[0];
  // exp/gates point the check-in at the record behind the sentence.
  if (idlePass) return { tone: "warn", exp: idlePass.id, gates: [], text: `Experiment #${idlePass.id} passed every gate (test ${fmt(idlePass.test_return)}, Sharpe ${Number(idlePass.sharpe ?? 0).toFixed(2)}) but was not allocated, so nothing trades.` };
  if (current && current.test_return > 0) {
    const ev = { exp: current.id, gates: current.failed || [] };
    if (current.probe_blocker) return { tone: "warn", ...ev, text: `Best idea #${current.id} made ${fmt(current.test_return)} on its sealed test, but no probe started: ${current.probe_blocker}.` };
    return { tone: "info", ...ev, text: `Best idea #${current.id} made ${fmt(current.test_return)} on test; a probe starts after the next research decision.` };
  }
  const stale = (p.profitable || 0) - (p.profitable_current_bar ?? p.profitable ?? 0);
  const topEv = top ? { exp: top.latest, gates: [top.gate] } : {};
  if (stale > 0) return { tone: "warn", ...topEv, text: `No experiment on the current bar size made money on its sealed test. ${stale} profitable one${stale === 1 ? " was" : "s were"} tested on another bar size and cannot trade.` +
    (top ? ` Most common failure: ${gateLabel(top.gate)} (${top.n}×).` : "") };
  return { tone: "warn", ...topEv, text: `None of the ${p.finished} experiment${p.finished === 1 ? "" : "s"} made money on its sealed test (after costs), so nothing qualifies.` +
    (top ? ` Most common failure: ${gateLabel(top.gate)} (${top.n}×).` : "") };
}

// ---------------------------------------------------------------- research universe
// "aapl, msft\nspy" -> ["AAPL", "MSFT", "SPY"]: upper-cased, split on commas or whitespace, duplicates dropped.
export function parseSymbols(text) {
  return [...new Set(String(text ?? "").toUpperCase().split(/[\s,;]+/).filter(Boolean))];
}
export function symbolDiff(before, after) {
  const b = new Set(before), a = new Set(after);
  return { added: after.filter((s) => !b.has(s)), removed: before.filter((s) => !a.has(s)) };
}

// How a strategy trades, for the rules views; null for the usual kind, which only buys.
export function directionText(spec) {
  const [bought, sold] = spec?.universe || [];
  return spec?.direction === "short" ? "Sells short: it gains when prices fall"
    : spec?.direction === "pair" ? `Pair: buys ${bought} and sells ${sold} short, as one trade` : null;
}

// ---------------------------------------------------------------- operator limits
// Stored values are fractions; the form shows percentages. `loosens` says which direction relaxes
// a control: +1 when raising it loosens, -1 when lowering it loosens, 0 when neither is riskier.
export const LIMIT_FIELDS = [
  { g: "risk", k: "max_position_pct", label: "Max position", unit: "pct", hint: "of equity, per symbol", loosens: 1 },
  { g: "risk", k: "max_gross_pct", label: "Max gross exposure", unit: "pct", hint: "of equity", loosens: 1 },
  { g: "risk", k: "max_crypto_pct", label: "Max crypto exposure", unit: "pct", hint: "of equity", loosens: 1 },
  { g: "risk", k: "max_short_pct", label: "Max sold short", unit: "pct", hint: "of equity, all short sales together; 0 turns selling short off", loosens: 1 },
  { g: "risk", k: "max_strategy_pct", label: "Max per strategy", unit: "pct", hint: "of equity", loosens: 1 },
  { g: "risk", k: "max_total_allocation_pct", label: "Max total allocated", unit: "pct", hint: "of equity, all strategies", loosens: 1 },
  { g: "risk", k: "idle_cash_qqq_pct", label: "Idle cash in QQQ", unit: "pct", hint: "of cash no strategy has been given; 0 turns it off", loosens: 1 },
  { g: "risk", k: "max_order_usd", label: "Max order size", unit: "usd", loosens: 1 },
  { g: "risk", k: "daily_loss_limit_pct", label: "Daily loss limit", unit: "pct", hint: "of equity", loosens: 1 },
  { g: "risk", k: "max_drawdown_pct", label: "Max drawdown", unit: "pct", hint: "halts new risk when reached", loosens: 1 },
  { g: "risk", k: "max_orders_per_hour", label: "Max orders per hour", unit: "int", loosens: 1 },
  { g: "risk", k: "max_quote_age_sec", label: "Max quote age", unit: "sec", loosens: 1 },
  { g: "risk", k: "max_participation", label: "Max share of daily volume", unit: "pct", hint: "per order, of average daily volume", loosens: 1 },
  { g: "risk", k: "max_spread_bps", label: "Max usable spread", unit: "bp", loosens: 1 },
  { g: "execution", k: "fractional_shares", label: "Fractional stock shares", unit: "bool", loosens: 0 },
  { g: "probe", k: "enabled", label: "Probes enabled", unit: "bool", loosens: 1 },
  { g: "probe", k: "allocation_pct", label: "Probe size", unit: "pct", hint: "of equity", loosens: 1 },
  { g: "probe", k: "max_active", label: "Max probes at once", unit: "int", loosens: 1 },
  { g: "probe", k: "per_venue_per_day", label: "Max new probes per venue per day", unit: "int", loosens: 1 },
  { g: "probe", k: "min_test_trades", label: "Probe minimum closed trades", unit: "int", loosens: -1 },
  { g: "probe", k: "min_test_return", label: "Min sealed-test return", unit: "pct", loosens: -1 },
  { g: "probe", k: "lifetime_days", label: "Probe lifetime", unit: "days", loosens: 1 },
  { g: "gates", k: "min_test_sharpe", label: "Min test Sharpe", unit: "num", loosens: -1 },
  { g: "gates", k: "min_val_sharpe", label: "Min validation Sharpe", unit: "num", loosens: -1 },
  { g: "gates", k: "min_test_trades", label: "Min test trades", unit: "int", loosens: -1 },
  { g: "gates", k: "min_deflated_psr", label: "Min deflated PSR", unit: "num", hint: "probabilistic Sharpe, 0–1", loosens: -1 },
  { g: "gates", k: "min_cost_stress_return", label: "Min return at 2× costs", unit: "pct", loosens: -1 },
  { g: "gates", k: "min_delay_stress_sharpe", label: "Min Sharpe with 1-bar delay", unit: "num", loosens: -1 },
  { g: "gates", k: "min_neighbor_positive_frac", label: "Min share of positive nearby params", unit: "pct", loosens: -1 },
  { g: "gates", k: "min_subperiod_positive_frac", label: "Min share of positive sub-periods", unit: "pct", loosens: -1 },
  { g: "gates", k: "require_concentration", label: "Require concentration check", unit: "bool", loosens: -1 },
  { g: "gates", k: "max_top5_concentration", label: "Max top-5 trade concentration", unit: "pct", hint: "share of sealed-test profit", loosens: 1 },
  { g: "research", k: "deflation_window_days", label: "Deflated PSR counts trials from the last", unit: "days", loosens: -1 },
  { g: "budget", k: "monthly_usd", label: "AI budget per month", unit: "usd", loosens: 1 },
  { g: "budget", k: "daily_usd", label: "AI budget per day", unit: "usd", loosens: 1 },
  { g: "schedule", k: "crypto_research_hours", label: "Crypto research every", unit: "hours", loosens: 0 },
  { g: "schedule", k: "nasdaq_research_hours", label: "Stock research every", unit: "hours", loosens: 0 },
  { g: "schedule", k: "max_research_per_day", label: "Max experiments per venue per day", unit: "int", loosens: 0 },
  { g: "schedule", k: "evolution_per_day", label: "Variants of good ideas per venue per day", unit: "int", hint: "count toward the limit above; 0 turns them off", loosens: 0 },
  { g: "schedule", k: "review_hour_utc", label: "Daily review hour (UTC)", unit: "hour", loosens: 0 },
];
export const UNIT_SUFFIX = { pct: "%", usd: "$", bp: "bp", sec: "s", hours: "h", days: "d", hour: ":00 UTC" };
const INTEGER_UNITS = new Set(["int", "sec", "hours", "days", "hour"]);
const clean = (v) => Number(v.toPrecision(12));

export function toDisplay(value, unit) {
  if (value == null || !Number.isFinite(Number(value))) return "";
  return String(unit === "pct" ? clean(Number(value) * 100) : clean(Number(value)));
}
// Returns { value } or { error } with a message that names the problem.
export function fromDisplay(text, unit, bounds) {
  const raw = String(text ?? "").trim().replace(/[%$,\s]/g, "");
  if (!raw) return { error: "Enter a value." };
  const n = Number(raw);
  if (!Number.isFinite(n)) return { error: "Enter a number." };
  if (INTEGER_UNITS.has(unit) && !Number.isInteger(n)) return { error: "Enter a whole number." };
  const value = unit === "pct" ? clean(n / 100) : n;
  if (bounds) {
    const [lo, hi] = bounds;
    if (value < lo - 1e-12 || value > hi + 1e-12) return { error: `Allowed range is ${formatLimit(lo, unit)} to ${formatLimit(hi, unit)}.` };
  }
  return { value };
}
export function formatLimit(value, unit) {
  if (unit === "bool") return value ? "on" : "off";
  const d = toDisplay(value, unit);
  if (d === "") return "–";
  if (unit === "usd") return "$" + Number(d).toLocaleString("en-US");
  if (unit === "hour") return `${d.padStart(2, "0")}:00 UTC`;
  return d + (UNIT_SUFFIX[unit] ? (unit === "pct" ? "%" : " " + UNIT_SUFFIX[unit]) : "");
}
export const sameValue = (a, b) => a === b || (typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(b)));
// "loosens" | "tightens" | "changes" for an edit from `before` to `after`.
export function changeDirection(field, before, after) {
  if (field.unit === "bool") return after ? (field.loosens > 0 ? "loosens" : "tightens") : (field.loosens > 0 ? "tightens" : "loosens");
  if (!field.loosens || sameValue(before, after)) return "changes";
  return (after > before) === (field.loosens > 0) ? "loosens" : "tightens";
}

// ---------------------------------------------------------------- voice briefing
// Turns /api/briefing into about a minute of sentences, written to be heard: words instead of signs, one fact each.
export function briefingScript(b, zone) {
  const date = (ts, options) => new Date(ts * 1000).toLocaleString("en-US", { timeZone: zone, ...options });
  const weekday = (ts) => date(ts, { weekday: "long", month: "long", day: "numeric" });
  const time = (ts) => date(ts, { hour: "numeric", minute: "2-digit" });
  const usd = (v) => {
    const digits = Math.abs(v) < 100 && Math.abs(v % 1) >= 0.005 ? 2 : 0;
    return "$" + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  };
  const percent = (v) => `${Math.abs(v * 100).toFixed(1)} percent`;
  const flat = (v) => Math.abs(v) < 0.0005;
  const moved = (v) => flat(v) ? "held steady" : `${v > 0 ? "rose" : "fell"} ${percent(v)}`;
  const made = (v) => `${v < 0 ? "lost" : "made"} ${usd(v)}`;
  const count = (n, one) => `${n} ${n === 1 ? one : one === "strategy" ? "strategies" : one + "s"}`;
  const coin = (symbol) => symbol.replace(/-USD$/, "");
  const people = (rows) => rows.slice(0, 2).map((r) => ({ ...r, name: strategyName(r.name) })).map((r) => `the ${r.kind.toLowerCase()} ${r.name.length > 50 ? r.name.slice(0, 50).trimEnd() + "…" : r.name}`).join(" and ") +
    (rows.length > 2 ? `, and ${rows.length - 2} more` : "");
  const hour = +date(b.now, { hour: "numeric", hourCycle: "h23" }), a = b.account, c = b.closed;
  const out = [`Good ${hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening"}. This is your QuantDesk briefing for ${weekday(b.now)}.`];

  if (b.emergency_stop) out.push("The emergency stop is on, so the agent does not trade.");
  else if (b.paused) out.push("The agent is paused, so it starts no scheduled research and opens no new positions.");
  for (const problem of b.problems) out.push(`Needs attention: ${problem.replace(": ", ", ")}.`);

  if (a) {
    if (b.now - a.at > 7200) out.push(`The last account record is from ${weekday(a.at)}, ${time(a.at)}.`);
    // The desk may be younger than a day, or may have been down: then name the day it is compared with.
    const span = Math.abs(a.at - a.since - 86400) < 7200 ? "over 24 hours" : `since ${weekday(a.since)}, ${time(a.since)}`;
    out.push(`The paper account stands at ${usd(a.equity)}.`);
    if (a.at === a.since) { if (b.now - a.at < 86400) out.push("There is no earlier record to compare it with."); }
    else out.push(`It ${moved(a.change)} ${span}` +
      (a.benchmark_change == null ? "." : `, while its benchmark, ${coin(a.benchmark)}, ${moved(a.benchmark_change)}.`));
    out.push(`Since the start it is ${flat(a.total) ? "flat" : `${a.total > 0 ? "up" : "down"} ${percent(a.total)}`}, and ${!a.invested ? "all of it is in cash" : `${a.invested < 0.01 ? "less than 1" : Math.round(a.invested * 100)} percent of it is invested`}.`);
  } else out.push("There is no account record yet.");

  if (!c.n) out.push("No trades closed in the last day.");
  else {
    out.push(`${count(c.n, "trade")} closed and ${made(c.pnl)}${c.n > 1 ? " in total" : ""}, after costs.`);
    out.push(c.n > 1 ? `The best was ${coin(c.best.symbol)}, which ${made(c.best.pnl)}. The worst was ${coin(c.worst.symbol)}, which ${made(c.worst.pnl)}.` : `It was ${coin(c.best.symbol)}.`);
  }

  out.push(b.tested.n ? `The analyst tested ${count(b.tested.n, "idea")}, and ${b.tested.ok || "none"} passed every gate.` : "The analyst finished no tests.");
  if (b.started.length) out.push(`Newly started: ${people(b.started)}.`);
  if (b.retired.length) out.push(`Retired: ${people(b.retired)}.`);
  const { strategies, probes } = b.live;
  out.push(strategies + probes ? `Right now ${count(strategies, "strategy")} and ${count(probes, "probe")} ${strategies + probes === 1 ? "is" : "are"} live.` : "Nothing is live right now.");
  out.push(`AI has cost ${usd(b.ai.spent)} this month, out of a ${usd(b.ai.cap)} budget.`);

  // Calendar days, not 24 hours: a day has 23 or 25 when the clocks change. Swedish dates read 2026-12-22.
  const dayOf = (ts) => Date.parse(new Date(ts * 1000).toLocaleDateString("sv-SE", { timeZone: zone })) / 86400e3;
  const m = b.stocks, when = (ts) => `${["today", "tomorrow"][dayOf(ts) - dayOf(b.now)] ?? `on ${weekday(ts)},`} at ${time(ts)}`;
  if (m.closes_at) out.push(`The stock market is open and closes ${when(m.closes_at)}.`);
  else if (m.opens_at) out.push(`The stock market opens ${when(m.opens_at)}.`);
  if (b.fed_next && b.fed_next - b.now < 2 * 86400) out.push(`The Fed announces its interest rate decision ${when(b.fed_next)}.`);
  out.push("That's the briefing.");
  return out;
}

// Speech stays on this device when it can: an online voice sends the text to the browser's maker.
export function englishVoice(voices) {
  const english = voices.filter((v) => /^en\b/i.test(v.lang)), local = english.filter((v) => v.localService);
  const best = (list) => list.find((v) => v.default) || list.find((v) => /^en[-_]US/i.test(v.lang)) || list[0];
  return best(local) || best(english) || null;
}

// ---------------------------------------------------------------- the building
// What the rooms of the building show, read only from stored records. `research` is /api/research/summary, which
// loads a little later than the state; until then the lab, the gates and the graveyard are empty.
const ROOM_OF = { researching: "journal", deciding: "journal", reviewing: "journal", testing: "research", trading: "floor" };
export function buildingState(s, equityRows = [], research = null, { operator = true, at = new Date() } = {}) {
  const cast = floorCast(s, equityRows), markets = floorMarkets(s, equityRows), c = s.controls, r = research || {};
  const rows = equityRows.filter((e) => e.equity > 0), activity = displayedActivity(s).activity;
  const league = leagueRows(s.pipeline?.forward?.baselines || [], s.account, equityRows, s.now).filter((b) => b.invested);
  const market = (m) => ({ open: m.open, change: m.move?.change ?? 0 });
  const retired = Math.max(0, (s.counts?.strategies || 0) - s.strategies.length);
  return { alive: !!s.worker.alive, halt: !!(c.emergency_stop || c.system_halt || c.drawdown_halt), stopped: !!c.emergency_stop, paused: !!c.paused, operator,
    hour: at.getHours(), minute: at.getMinutes(), stocks: market(markets.NASDAQ), crypto: market(markets.CRYPTO),
    analyst: cast[0], where: ROOM_OF[activity] || "journal", team: cast.filter((p) => p.role === "strategy" || p.role === "probe"),
    passed: r.passed || 0, failed: r.failed || 0, running: activity === "testing" && !!s.worker.alive, gates: (r.gate_failures || []).map(({ gate, n }) => ({ gate, n })),
    books: league.map((b) => ({ excess: b.excess ?? null, desk: !!b.desk })), curve: rows.map((e) => e.equity),
    strategies: s.strategies.filter((x) => !x.probe).length, probes: s.strategies.filter((x) => x.probe).length,
    positions: s.positions.length, orders: s.open_orders.length,
    exposure: limitUsage(s.account.exposure, s.limits.max_gross_pct), drawdown: limitUsage(s.account.drawdown, s.limits.max_drawdown_pct),
    spend: limitUsage(s.budget.month_spent, s.budget.monthly_cap),
    graves: Math.max(0, (r.failed || 0) - (r.probes_ever || 0)) + retired };
}
