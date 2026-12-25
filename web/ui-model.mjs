// Small display models shared by the UI and its regression tests.
import { en, known, LOCALE, marked, plural, t } from "./core/i18n.mjs";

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
  const idle = account.idle?.pnl || 0, result = account.return == null ? null : account.return - idle / account.initial;
  const rows = equityRows.filter((r) => r.equity > 0).map((r) => ({ ...r, equity: r.equity - (r.idle_pnl || 0), gross: (r.gross || 0) - (r.idle_value || 0) }));
  let peak = 0, worst = idle ? 0 : account.drawdown ?? 0;
  for (const r of rows) { peak = Math.max(peak, r.equity); worst = Math.min(worst, r.equity / peak - 1); }
  const exposure = rows.length ? rows.reduce((sum, r) => sum + (r.gross || 0) / r.equity, 0) / rows.length : null;
  const desk = { desk: true, name: t("Your desk"), started: account.tracking_since, last: rows.at(-1)?.ts ?? account.tracking_since ?? 0, total_return: result,
    excess: result == null || account.benchmark_return == null ? null : result - account.benchmark_return, drawdown: worst,
    invested: account.ever_invested, exposure: account.ever_invested ? exposure || null : exposure,  // sampled rows can miss every holding: unknown, not 0
    curve: rows.map((r) => [r.ts, r.equity / account.initial - 1]) };
  const all = [desk, ...rivals].map((r) => ({ ...r, days: ((r.last ?? now) - r.started) / 86400, invested: r.invested ?? r.exposure > 0 }));
  const mature = (r) => r.invested && r.excess != null && r.days >= LEAGUE_DAYS;
  all.sort((a, b) => b.invested - a.invested || mature(b) - mature(a) || (b.excess ?? -Infinity) - (a.excess ?? -Infinity) || 0);
  const ranked = all.filter(mature).length;
  return all.map((r, i) => ({ ...r, rank: ranked > 1 && i < ranked ? i + 1 : null }));
}

const share = (v, digits) => numberFormat({ style: "percent", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(Math.abs(v));
const percent = (v) => { const text = share(v, 2); return (/[1-9]/.test(text) ? v < 0 ? "−" : "+" : "") + text; };
// Target, quantity and value of an entry, then the desk's own recorded notes. A gap without a note is called just that.
export function sizingText(s, short = false) {
  if (!s) return "";
  const out = [s.target == null ? null : t("Target about {money}", { money: formatMoney(s.target) }),
    s.filled_qty ? short ? t("Sold short {qty} for {money}", { qty: formatQty(s.filled_qty), money: formatMoney(s.value) }) : t("Bought {qty} for {money}", { qty: formatQty(s.filled_qty), money: formatMoney(s.value) })
      : t("Ordered {qty}, nothing filled yet", { qty: formatQty(s.qty) }),
    ...s.reasons.map((r) => cap(r.replace(/\.$/, "")))].filter(Boolean);
  if (s.target == null) out.push(t("No target was recorded"));
  else if (s.filled_qty && !s.reasons.length && Math.abs(s.value / s.target - 1) > 0.02) out.push(t("No reason for the difference was recorded"));
  return out.join(". ") + ".";
}
// Trading has to beat doing nothing with the same symbols.
export function holdText(own, hold, probe) {
  if (own == null || hold == null) return "";
  const gap = Math.round((own - hold) * 1e4), values = { own: percent(own), hold: percent(hold) };
  if (gap < 0) return probe ? t("This probe trailed simply holding the same symbols: {own} against {hold}, before the cost of buying them.", values) : t("This strategy trailed simply holding the same symbols: {own} against {hold}, before the cost of buying them.", values);
  if (gap > 0) return probe ? t("This probe is ahead of simply holding the same symbols: {own} against {hold}, before the cost of buying them.", values) : t("This strategy is ahead of simply holding the same symbols: {own} against {hold}, before the cost of buying them.", values);
  return probe ? t("This probe is level with simply holding the same symbols: {own} against {hold}, before the cost of buying them.", values) : t("This strategy is level with simply holding the same symbols: {own} against {hold}, before the cost of buying them.", values);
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
  const count = names.length && names.every((name) => Object.hasOwn(GATE_EN, name)) ? names.length : 0;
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
  const wording = [...Object.entries(GATE_EN), ["strategy_allocation", settingLabel("strategy_allocation")], ...LIMIT_FIELDS.map((f) => [f.k, f.en]),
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
  const tested = r.passed + r.failed, counted = r.failed - r.failed_without_gates;
  if (!tested) return t("No idea has finished its test yet.");
  const text = [r.failed ? plural(tested, "{failed} of 1 idea tested missed at least one gate.", "{failed} of {n} ideas tested missed at least one gate.", { failed: r.failed }) : plural(tested, "All 1 idea tested passed every gate.", "All {n} ideas tested passed every gate.")];
  const top = r.gate_failures.slice(0, 3);
  if (top.length) text.push(t("Missed most often: {gates}.", { gates: top.map((g) => t("{gate} ({n} of {total})", { gate: gateLabel(g.gate), n: g.n, total: counted })).join(", ") }));
  const sole = [...r.gate_failures].sort((a, b) => b.sole - a.sole)[0];
  if (sole?.sole) text.push(plural(sole.sole, "1 idea missed only {gate}.", "{n} ideas missed only {gate}.", { gate: gateLabel(sole.gate) }));
  if (r.failed_without_gates) text.push(plural(r.failed_without_gates, "1 idea failed with no gate recorded.", "{n} ideas failed with no gate recorded."));
  if (r.errors) text.push(t("{n} more stopped with an error before a result.", { n: r.errors }));
  return text.join(" ");
}

// What a strategy was meant to do beside what it did: [what, intended, actual]. "Not recorded" is said, never estimated.
export function behaviorRows(b, live) {
  const short = (v) => numberFormat({ maximumFractionDigits: 1 }).format(Number(v.toFixed(1)));
  const span = (n, one, many) => { const text = short(n); return text === "1" ? one : many.replace("{n}", text); };
  const days = (d, hours = d * 24) => d < 1 ? span(hours, t("1 hour"), t("{n} hours")) : span(d, t("1 day"), t("{n} days"));
  const rate = (n, d) => plural(n, "1 trade in {days}, {rate} per 30 days", "{n} trades in {days}, {rate} per 30 days", { days: days(d), rate: short(n / d * 30) });
  const x = b.exit_rules, pct = (v) => numberFormat({ style: "percent", maximumFractionDigits: 1 }).format(v);
  const rules = [x["exit rule"] && t("exit rule"), x["stop-loss"] && t("stop-loss at {pct}", { pct: pct(x["stop-loss"]) }), x["take-profit"] && t("take-profit at {pct}", { pct: pct(x["take-profit"]) }),
    x["time limit"] && t("after {n} bars", { n: x["time limit"] }), x.rotation && t("when it leaves the top {n}", { n: x.rotation })].filter(Boolean);
  const bp = (v) => t("{n} bp", { n: short(v) });
  return [
    [t("Holding time"), b.max_hold_bars ? t("At most {n} bars, about {days} of trading. The test's average was not recorded", { n: b.max_hold_bars, days: days(b.max_hold_days, b.max_hold_hours) }) : t("No time limit; the exit rules decide. The test's average was not recorded"),
      b.avg_hold_days == null ? t("No closed trade yet") : plural(b.trades_measured, "{days} on average over 1 closed trade, nights and weekends included", "{days} on average over {n} closed trades, nights and weekends included", { days: days(b.avg_hold_days) })],
    [t("Turnover"), b.test_trades == null || !b.test_days ? t("Not recorded") : t("Sealed test: {rate}", { rate: rate(b.test_trades, b.test_days) }),
      live.days_live < 7 ? plural(live.closed_trades, "1 closed trade in {days}, too early for a rate", "{n} closed trades in {days}, too early for a rate", { days: days(live.days_live) }) : rate(live.closed_trades, live.days_live)],
    [t("Exit reasons"), rules.length ? rules.join("; ") : t("Not recorded"), b.exits.length ? b.exits.map((e) => `${known(e.reason)}: ${e.n}`).join("; ") : t("No exits yet")],
    [t("Slippage per fill"), t("Backtests assume at least {bp}, half the spread included (current cost settings)", { bp: bp(b.assumed_cost_bps) }),
      b.fills_measured ? plural(b.fills_measured, "{bp} on average over 1 fill, half the spread included", "{bp} on average over {n} fills, half the spread included", { bp: bp(b.paid_cost_bps) }) : t("No fills yet")],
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
  if (c.emergency_stop) return { tone: "bad", label: t("Emergency stop active") };
  if (c.system_halt) return { tone: "bad", label: t("Ledger integrity halt") };
  if (c.drawdown_halt) return { tone: "bad", label: t("Drawdown limit reached") };
  if (!s.worker.alive) return { tone: "bad", label: t("Worker offline") };
  if (c.daily_loss) return { tone: "bad", label: t("Daily loss limit reached") };
  if (s.account?.unpriced?.length) return { tone: "warn", label: t("Account value incomplete") };
  if (c.paused) return { tone: "warn", label: t("Agent paused, exits still watched") };
  if (s.data.problems.length || (!s.mode.alpaca_configured && s.mode.market_data !== "synthetic")) {
    return { tone: "warn", label: t("Market data needs attention") };
  }
  if (s.mode.llm !== "demo" && (s.budget.day_remaining <= 0 || s.budget.month_remaining <= 0)) {
    return { tone: "warn", label: t("AI budget exhausted") };
  }
  return { tone: "ok", label: t("Desk online, paper mode") };
}

// Worker schedules are snapshots and may predate an operator action. Both dashboard
// summaries must prefer the current controls over what the worker last planned.
export function displayedActivity(s) {
  const waiting = (activity, detail, what) => ({ activity, detail, next_actions: [{ what }] });
  if (s.controls.emergency_stop) return waiting("stopped", t("Research, new orders and fills are halted."),
    t("Waiting for the emergency stop to be cleared."));
  if (!s.worker.alive) return waiting("offline", t("The worker is offline."), t("Waiting for the worker to reconnect."));
  if (s.controls.paused) return waiting("paused", t("No new research or positions. Exits and risk monitoring continue."),
    t("Scheduled research resumes when the agent is resumed."));
  const a = s.agent || {};
  return a.next_actions ? { ...a, next_actions: a.next_actions.map((next) => { const what = known(next.what); return what === next.what ? next : { ...next, what }; }) } : a;
}

// The four sides of an order.
export const sideName = (side) => ({ buy: t("buy"), sell: t("sell"), short: t("short"), cover: t("cover") })[side] ?? side;

// ---------------------------------------------------------------- trading floor
// What each person on the pixel floor is doing, read only from stored records.
// Moves at least this big (over about a day) are worth a reaction; crypto swings more, so it takes more.
export const FLOOR_MOVES = { own: 0.01, NASDAQ: 0.015, CRYPTO: 0.04 };
const signed = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + share(v, 1);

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
  const halt = controls.emergency_stop ? t("The emergency stop is on.") : controls.system_halt ? t("The ledger integrity halt is on.")
    : controls.drawdown_halt ? t("The drawdown limit was reached. Exits still run.")
    : controls.daily_loss ? t("The daily loss limit was reached. No new positions until 00:00 UTC.") : null;
  if (halt) return { mood: "stopped", why: halt };
  if (!alive) return { mood: "offline", why: t("The worker is offline.") };
  if (venue && !markets[venue].open) return { mood: "asleep", why: venue === "NASDAQ" ? t("The stock market is closed.") : t("The crypto market is closed.") };
  if (busy) return busy;
  if (move?.change >= FLOOR_MOVES.own) return { mood: "celebrating", why: t("Own result {move} in a day.", { move: signed(move.change) }) };
  const fallen = (venue ? [venue] : ["NASDAQ", "CRYPTO"]).find((v) => markets[v].open && markets[v].move?.change <= -FLOOR_MOVES[v]);
  if (fallen) return { mood: "panicking", why: fallen === "NASDAQ" ? t("The stock market moved {move} in a day.", { move: signed(markets[fallen].move.change) }) : t("The crypto market moved {move} in a day.", { move: signed(markets[fallen].move.change) }) };
  if (move?.change <= -FLOOR_MOVES.own) return { mood: "panicking", why: t("Own result {move} in a day.", { move: signed(move.change) }) };
  if (controls.paused && role !== "rival") return { mood: "paused", why: t("The agent is paused. Exits still run.") };
  return { mood: "watching", why: t("Nothing to react to right now.") };
}

const ANALYST_WORK = { researching: "researching", deciding: "researching", reviewing: "researching", testing: "testing", trading: "trading" };
export function floorCast(s, equityRows) {
  const markets = floorMarkets(s, equityRows), { sleeves = [], baselines = [] } = s.pipeline.forward || {};
  const place = (person, busy) => ({ ...person, ...floorMood({ ...person, busy },
    { controls: s.controls, alive: s.worker.alive, markets }) });
  const levels = (curve = []) => curve.map(([ts, ret]) => [ts, 1 + ret]).filter(([, level]) => level > 0);
  const now = displayedActivity(s), work = ANALYST_WORK[now.activity];
  const analyst = place({ key: "analyst", role: "analyst", name: t("AI analyst"), move: markets.desk.move,
    curve: equityRows.filter((r) => r.equity > 0).map((r) => [r.ts, r.equity]),
    experiment: Number(/^Experiment (\d+)/.exec(now.detail)?.[1]) || null }, work && { mood: work, why: `${known(now.detail)}.` });
  const traders = s.strategies.map((row) => {
    const order = s.open_orders.find((o) => o.strategy_id === row.id);
    const curve = levels(sleeves.find((b) => b.id === row.id)?.curve);
    return place({ key: `strategy-${row.id}`, id: row.id, role: row.probe ? "probe" : "strategy", name: strategyName(row.name), venue: row.venue, curve, move: dayMove(curve, s.now) },
      order ? { mood: "trading", why: t("Order open: {side} {symbol}.", { side: sideName(order.side), symbol: order.symbol }) }
        : row.last_fill_at && s.now - row.last_fill_at < 900 ? { mood: "trading", why: t("An order filled in the last 15 minutes.") } : null);
  });
  const rivals = baselines.map((b) => {
    const curve = levels(b.curve);
    return place({ key: `rival-${b.venue}-${b.name}`, role: "rival", name: b.name, venue: b.venue, curve, move: dayMove(curve, s.now) });
  });
  return [analyst, ...traders, ...rivals];
}

// ---------------------------------------------------------------- gates
// One vocabulary for gate names everywhere, including text the server or the analyst wrote.
const GATE_EN = {
  test_return: en("Positive net return"), validation_sharpe: en("Validation Sharpe"), test_sharpe: en("Test Sharpe"), test_trades: en("Min trades"),
  test_return_cost_x2: en("2× costs"), test_sharpe_delay_1bar: en("1-bar delay"), neighbor_positive_frac: en("Similar settings"),
  subperiod_positive_frac: en("Sub-periods"), top5_concentration: en("Top-5 trades"), deflated_psr: en("Deflated PSR"),
  universe_excess_return: en("Beats its universe"),
};
export const GATE_LABEL = Object.fromEntries(Object.entries(GATE_EN).map(([key, text]) => [key, marked(text)]));
export const gateLabel = (name) => GATE_LABEL[name] || String(name ?? "").replaceAll("_", " ");
const GATE_KEYS = Object.keys(GATE_EN).sort((a, b) => b.length - a.length);
const GATE_RE = new RegExp(`\\b(${GATE_KEYS.join("|")})\\b`, "g");
export function friendlyGates(text) {
  return String(text ?? "").replace(GATE_RE, (key) => GATE_EN[key]);
}
// Always counted the same way: how many passed, out of how many.
export function holdoutLabel(n, days, lifetime) {
  if (!Number.isSafeInteger(n) || n < 0) {
    return Number.isSafeInteger(lifetime) && lifetime >= 0 ? plural(lifetime, "1 overlapping test overall", "{n} overlapping tests overall") : t("Test window overlap unknown");
  }
  const scope = Number.isSafeInteger(days) && days > 0 ? t("{n}-day lookback", { n: days }) : t("lookback not recorded");
  const overall = Number.isSafeInteger(lifetime) && lifetime !== n ? `, ${t("{n} overall", { n: lifetime })}` : "";
  return `${plural(n, "1 overlapping test", "{n} overlapping tests")}, ${scope}${overall}`;
}

// A revision next to the experiment it revises: what changed in the rules, the dates, the costs and the gates.
const RULE_FIELDS = [["direction", t("Direction")], ["entry", t("Entry")], ["exit", t("Exit")], ["rank_by", t("Rank by")], ["top_k", t("Top K")], ["universe", t("Universe")],
  ["params", t("Parameter grid")], ["sizing", t("Sizing")], ["stop_loss_pct", t("Stop loss")], ["take_profit_pct", t("Take profit")],
  ["max_hold_bars", t("Max hold (bars)")], ["code", t("Custom code")]];
const stable = (v) => v == null || v === "" ? null : typeof v === "object" ? JSON.stringify(Array.isArray(v) ? v : Object.fromEntries(Object.entries(v).sort())) : v;
export function compareExperiments(child, parent) {
  const cs = child.spec || {}, ps = parent.spec || {};
  const rules = RULE_FIELDS.map(([key, label]) => ({ key, label, parent: ps[key] ?? null, child: cs[key] ?? null,
    changed: stable(ps[key]) !== stable(cs[key]) })).filter((r) => r.changed || (r.parent ?? r.child) != null);
  const pu = new Set(ps.universe || []), cu = new Set(cs.universe || []);
  const universe = { added: [...cu].filter((x) => !pu.has(x)), removed: [...pu].filter((x) => !cu.has(x)) };
  rules.push({ key: "chosen_params", label: t("Chosen on train"), parent: parent.chosen_params ?? null, child: child.chosen_params ?? null,
    changed: stable(parent.chosen_params) !== stable(child.chosen_params) });
  const pw = parent.windows?.test, cw = child.windows?.test;
  const overlap = pw && cw ? Math.max(0, Math.min(pw.end, cw.end) - Math.max(pw.start, cw.start)) : 0;
  const dates = { parent: pw || null, child: cw || null,
    overlap: pw && cw && cw.end > cw.start ? overlap / (cw.end - cw.start) : null };
  const METRICS = [["total_return", t("Net return")], ["sharpe", t("Sharpe")], ["n_trades", t("Trades")], ["max_drawdown", t("Max drawdown")],
    ["cost_drag", t("Cost drag")], ["fees_paid", t("Fees paid")], ["slippage_paid", t("Spread + impact paid")], ["exposure", t("Exposure")],
    ["deflated_psr", t("Deflated PSR")]];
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
  return t("{n} of {total} passed", { n: Math.max(0, total - failed), total });
}

const cap = (text) => text.charAt(0).toLocaleUpperCase(LOCALE) + text.slice(1);

// ---------------------------------------------------------------- display copy
// Making a formatter costs far more than using one, and a page shows hundreds of figures.
const formatters = new Map();
function formatter(Kind, locale, options) {
  const key = `${Kind === Intl.NumberFormat ? "number" : "date"} ${locale} ${JSON.stringify(options)}`;
  if (!formatters.has(key)) formatters.set(key, new Kind(locale, options));
  return formatters.get(key);
}
export const numberFormat = (options) => formatter(Intl.NumberFormat, LOCALE, options);
// Pass null as the locale for the browser's own.
export const dateFormat = (options, locale = LOCALE) => formatter(Intl.DateTimeFormat, locale ?? undefined, options);
// A loss that rounds away is zero, never "−$0".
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

const SIDES = { buy: (v) => t("{n} buys, {total}", v), sell: (v) => t("{n} sells, {total}", v), short: (v) => t("{n} shorts, {total}", v), cover: (v) => t("{n} covers, {total}", v) };
// One marker per group of same-direction trades that would print over each other. `gap` is the room a label needs,
// in bars, so zooming in separates them. `times` are the bar times, oldest first.
export function tradeMarkers(fills, times, gap) {
  const groups = { up: [], down: [] };
  for (const f of fills.filter((x) => x.ts >= times[0]).sort((a, b) => a.ts - b.ts)) {
    let bar = times.findIndex((time) => time > f.ts);
    bar = (bar < 0 ? times.length : bar) - 1;
    const list = groups[f.side === "buy" || f.side === "cover" ? "up" : "down"], last = list.at(-1);
    if (last && bar - last.bar < gap) last.fills.push(f);
    else list.push({ bar, fills: [f] });
  }
  return Object.entries(groups).flatMap(([direction, list]) => list.map(({ bar, fills: group }) => {
    const total = formatQty(group.reduce((sum, f) => sum + f.qty, 0)), side = group[0].side;
    return { time: times[bar], up: direction === "up", text: group.length === 1 ? `${sideName(side)} ${total}`
      : group.every((f) => f.side === side) ? SIDES[side]({ n: group.length, total }) : t("{n} trades", { n: group.length }) };
  })).sort((a, b) => a.time - b.time);
}

// Stored text names things the way the code does. This rewords it for reading; the page keeps the original
// one click away. Code in backticks and the rules on a "Rule:" line stay as written.
const IDENTIFIER = /(?<![\w./:-])[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?![\w(]|\.\w)/g;
const settingLabel = (key) => key === "strategy_allocation" ? "Strategy allocation limit" : LIMIT_FIELDS.find((f) => f.k === key)?.en;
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
  const parts = [strategies && plural(strategies, "1 strategy", "{n} strategies"), probes && plural(probes, "1 probe", "{n} probes")].filter(Boolean);
  return parts.length > 1 ? t("{a} and {b}", { a: parts[0], b: parts[1] }) : parts[0] || t("nothing");
}
// The time machine's headline for one past moment, from /api/rewind.
export function rewindSummary({ account, strategies, controls }) {
  const live = strategies.filter((s) => s.status === "live"), probes = live.filter((s) => s.probe).length;
  const change = account && share(account.return, 1), values = account && { money: formatMoney(account.equity), change };
  return [!account ? t("The desk had no account record yet.") : !/[1-9]/.test(change) ? t("The paper account stood at {money}, level with its start.", values)
    : account.return > 0 ? t("The paper account stood at {money}, {change} above its start.", values) : t("The paper account stood at {money}, {change} below its start.", values),
    controls.emergency_stop ? t("The emergency stop was on.") : controls.paused ? t("The agent was paused.") : "",
    controls.system_halt ? t("A failed ledger check blocked new positions.") : controls.drawdown_halt ? t("The drawdown limit blocked new positions.") :
      controls.daily_loss ? t("The daily loss limit blocked new positions.") : "",
    !live.length ? t("Nothing was live.") : live.length > 1 ? t("{live} were live.", { live: liveLabel(live.length - probes, probes) }) : t("{live} was live.", { live: liveLabel(live.length - probes, probes) })].filter(Boolean).join(" ");
}

// A probe on a closed market is not waiting for the next bar anywhere; name the market instead.
const VENUES = ["NASDAQ", "CRYPTO"];
function singleLiveVenue(s) {
  const venues = new Set((s.strategies || [])
    .filter((x) => x.status === "active" || x.status === "incubating")
    .map((x) => x.venue).filter((v) => VENUES.includes(v)));
  return venues.size === 1 ? [...venues][0] : null;
}

export function checkinSummary(s, verdict = tradingVerdict(s)) {
  const actions = displayedActivity(s).next_actions || [];
  const venue = singleLiveVenue(s);
  const normal = s.worker.alive && !["paused", "emergency_stop", "drawdown_halt", "system_halt", "daily_loss"].some(k => s.controls[k]);
  const marketEvent = normal && venue && actions.find(a => a.venue === venue && ["signal", "market_open"].includes(a.kind));
  let text = verdict.text;
  if (normal && s.positions.length === 0 && s.account?.gross === 0 && Number.isFinite(s.account.cash)) {
    text = `${t("All {money} is in cash.", { money: `$${numberFormat({ maximumFractionDigits: 2 }).format(s.account.cash)}` })} ${text}`;
    if (s.counts?.orders === 0 && s.counts?.fills === 0) text += ` ${t("No orders or fills yet.")}`;
  }
  return { text, next: marketEvent || actions[0], nextLabel: marketEvent ? t("Next in {venue}", { venue: venue === "CRYPTO" ? t("Crypto") : venue }) : t("Next desk event") };
}

// One sentence that answers "why is (or isn't) the desk trading right now?".
// Green is kept for evidence (a strategy that passed every gate); probes get their own tone.
export function tradingVerdict(s) {
  const c = s.controls, p = s.pipeline || {};
  const strategies = p.live?.strategies || 0, probes = p.live?.probes || 0, live = strategies + probes;
  const liveTone = strategies ? "ok" : "probe";
  const fmt = signed;
  if (c.emergency_stop) return { tone: "bad", text: t("Emergency stop is on. Automatic trading is paused.") };
  if (!s.worker.alive) return { tone: "bad", text: t("The worker is offline, so nothing is researched or traded.") };
  if (c.drawdown_halt || c.system_halt) return { tone: "bad", text: t("A risk halt blocks new positions; exits still run.") };
  if (c.daily_loss) return { tone: "bad", text: t("The daily loss limit was reached. No new positions until 00:00 UTC.") };
  if (s.account?.unpriced?.length) return { tone: "warn", text: t("Missing prices block new positions.") };
  const n = s.positions.filter((p) => !p.idle).length, held = plural(n, "1 open position", "{n} open positions"), who = liveLabel(strategies, probes);
  // Candidates arrive ranked by the server: current bar size, then passed-not-allocated, then probe-eligible.
  const best = (p.candidates || [])[0];
  const current = best && !best.bar_size_mismatch ? best : null;
  const idlePass = current?.passed && !current.allocated ? current : null;
  const passNote = idlePass ? ` ${t("#{id} passed every gate (test {result}) but was not allocated.", { id: idlePass.id, result: fmt(idlePass.test_return) })}` : "";
  // Pause outranks "live": a paused desk must never read as if it is about to trade.
  if (c.paused) return { tone: "warn", text: [t("Paused: no research and no new entries."), n ? plural(n, "1 open position is held; exits still run.", "{n} open positions are held; exits still run.") :
    live ? live === 1 ? t("{live} keeps its allocation; exits still run.", { live: who }) : t("{live} keep their allocation; exits still run.", { live: who }) : ""].filter(Boolean).join(" ") };
  if (n) return { tone: liveTone, text: t("Trading: {held} across {live}.", { held, live: who }) +
    (strategies ? "" : ` ${t("Probes are forward paper tests, not evidence of an edge.")}`) + passNote };
  const trial = strategies ? "" : ` ${t("Forward test only, not evidence of an edge.")}`;
  if (live) {
    // The check-in pairs this verdict with the next desk event, which may be in another
    // market. When every live strategy is on one closed venue, say so instead of implying
    // the next bar close will fill it.
    const venue = singleLiveVenue(s), session = venue ? s.sessions?.[venue] : null;
    if (session && session.open === false) return { tone: liveTone, text:
      (venue === "NASDAQ" ? t("{live} live, but the stock market is closed, so entries wait for the next session.", { live: who })
        : t("{live} live, but the crypto market is closed, so entries wait for the next session.", { live: who })) + trial + passNote };
    return { tone: liveTone, text: t("{live} live. Waiting for entry signals on the next bar close.", { live: who }) + trial + passNote };
  }
  if (!p.finished) return { tone: "info", text: t("No finished experiment in the last 7 days yet. The first research cycle needs market data.") };
  const top = (p.gate_failures || [])[0];
  // exp/gates point the check-in at the record behind the sentence.
  if (idlePass) return { tone: "warn", exp: idlePass.id, gates: [], text: t("Experiment #{id} passed every gate (test {result}, Sharpe {sharpe}) but was not allocated, so nothing trades.",
    { id: idlePass.id, result: fmt(idlePass.test_return), sharpe: numberFormat({ minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(idlePass.sharpe ?? 0) }) };
  if (current && current.test_return > 0) {
    const ev = { exp: current.id, gates: current.failed || [] };
    if (current.probe_blocker) return { tone: "warn", ...ev, text: t("Best idea #{id} made {result} on its sealed test, but no probe started: {reason}.", { id: current.id, result: fmt(current.test_return), reason: known(current.probe_blocker) }) };
    return { tone: "info", ...ev, text: t("Best idea #{id} made {result} on test; a probe starts after the next research decision.", { id: current.id, result: fmt(current.test_return) }) };
  }
  const stale = (p.profitable || 0) - (p.profitable_current_bar ?? p.profitable ?? 0);
  const common = top ? ` ${t("Most common failure: {gate} ({n}×).", { gate: gateLabel(top.gate), n: top.n })}` : "";
  const topEv = top ? { exp: top.latest, gates: [top.gate] } : {};
  if (stale > 0) return { tone: "warn", ...topEv, text: plural(stale, "No experiment on the current bar size made money on its sealed test. 1 profitable one was tested on another bar size and cannot trade.",
    "No experiment on the current bar size made money on its sealed test. {n} profitable ones were tested on another bar size and cannot trade.") + common };
  return { tone: "warn", ...topEv, text: plural(p.finished, "None of the 1 experiment made money on its sealed test (after costs), so nothing qualifies.",
    "None of the {n} experiments made money on its sealed test (after costs), so nothing qualifies.") + common };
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
  return spec?.direction === "short" ? t("Sells short: it gains when prices fall")
    : spec?.direction === "pair" ? t("Pair: buys {bought} and sells {sold} short, as one trade", { bought, sold }) : null;
}

// ---------------------------------------------------------------- operator limits
// Stored values are fractions; the form shows percentages. `loosens` says which direction relaxes
// a control: +1 when raising it loosens, -1 when lowering it loosens, 0 when neither is riskier.
export const LIMIT_FIELDS = [
  { g: "risk", k: "max_position_pct", label: en("Max position"), unit: "pct", hint: en("of equity, per symbol"), loosens: 1 },
  { g: "risk", k: "max_gross_pct", label: en("Max gross exposure"), unit: "pct", hint: en("of equity"), loosens: 1 },
  { g: "risk", k: "max_crypto_pct", label: en("Max crypto exposure"), unit: "pct", hint: en("of equity"), loosens: 1 },
  { g: "risk", k: "max_short_pct", label: en("Max sold short"), unit: "pct", hint: en("of equity, all short sales together; 0 turns selling short off"), loosens: 1 },
  { g: "risk", k: "max_strategy_pct", label: en("Max per strategy"), unit: "pct", hint: en("of equity"), loosens: 1 },
  { g: "risk", k: "max_total_allocation_pct", label: en("Max total allocated"), unit: "pct", hint: en("of equity, all strategies"), loosens: 1 },
  { g: "risk", k: "idle_cash_qqq_pct", label: en("Idle cash in QQQ"), unit: "pct", hint: en("of cash no strategy has been given; 0 turns it off"), loosens: 1 },
  { g: "risk", k: "max_order_usd", label: en("Max order size"), unit: "usd", loosens: 1 },
  { g: "risk", k: "daily_loss_limit_pct", label: en("Daily loss limit"), unit: "pct", hint: en("of equity"), loosens: 1 },
  { g: "risk", k: "max_drawdown_pct", label: en("Max drawdown"), unit: "pct", hint: en("halts new risk when reached"), loosens: 1 },
  { g: "risk", k: "max_orders_per_hour", label: en("Max orders per hour"), unit: "int", loosens: 1 },
  { g: "risk", k: "max_quote_age_sec", label: en("Max quote age"), unit: "sec", loosens: 1 },
  { g: "risk", k: "max_participation", label: en("Max share of daily volume"), unit: "pct", hint: en("per order, of average daily volume"), loosens: 1 },
  { g: "risk", k: "max_spread_bps", label: en("Max usable spread"), unit: "bp", loosens: 1 },
  { g: "execution", k: "fractional_shares", label: en("Fractional stock shares"), unit: "bool", loosens: 0 },
  { g: "probe", k: "enabled", label: en("Probes enabled"), unit: "bool", loosens: 1 },
  { g: "probe", k: "allocation_pct", label: en("Probe size"), unit: "pct", hint: en("of equity"), loosens: 1 },
  { g: "probe", k: "max_active", label: en("Max probes at once"), unit: "int", loosens: 1 },
  { g: "probe", k: "per_venue_per_day", label: en("Max new probes per venue per day"), unit: "int", loosens: 1 },
  { g: "probe", k: "min_test_trades", label: en("Probe minimum closed trades"), unit: "int", loosens: -1 },
  { g: "probe", k: "min_test_return", label: en("Min sealed-test return"), unit: "pct", loosens: -1 },
  { g: "probe", k: "lifetime_days", label: en("Probe lifetime"), unit: "days", loosens: 1 },
  { g: "gates", k: "min_test_sharpe", label: en("Min test Sharpe"), unit: "num", loosens: -1 },
  { g: "gates", k: "min_val_sharpe", label: en("Min validation Sharpe"), unit: "num", loosens: -1 },
  { g: "gates", k: "min_test_trades", label: en("Min test trades"), unit: "int", loosens: -1 },
  { g: "gates", k: "min_deflated_psr", label: en("Min deflated PSR"), unit: "num", hint: en("probabilistic Sharpe, 0–1"), loosens: -1 },
  { g: "gates", k: "min_cost_stress_return", label: en("Min return at 2× costs"), unit: "pct", loosens: -1 },
  { g: "gates", k: "min_delay_stress_sharpe", label: en("Min Sharpe with 1-bar delay"), unit: "num", loosens: -1 },
  { g: "gates", k: "min_neighbor_positive_frac", label: en("Min share of positive nearby params"), unit: "pct", loosens: -1 },
  { g: "gates", k: "min_subperiod_positive_frac", label: en("Min share of positive sub-periods"), unit: "pct", loosens: -1 },
  { g: "gates", k: "require_concentration", label: en("Require concentration check"), unit: "bool", loosens: -1 },
  { g: "gates", k: "max_top5_concentration", label: en("Max top-5 trade concentration"), unit: "pct", hint: en("share of sealed-test profit"), loosens: 1 },
  { g: "research", k: "deflation_window_days", label: en("Deflated PSR counts trials from the last"), unit: "days", loosens: -1 },
  { g: "budget", k: "monthly_usd", label: en("AI budget per month"), unit: "usd", loosens: 1 },
  { g: "budget", k: "daily_usd", label: en("AI budget per day"), unit: "usd", loosens: 1 },
  { g: "schedule", k: "crypto_research_hours", label: en("Crypto research every"), unit: "hours", loosens: 0 },
  { g: "schedule", k: "nasdaq_research_hours", label: en("Stock research every"), unit: "hours", loosens: 0 },
  { g: "schedule", k: "max_research_per_day", label: en("Max experiments per venue per day"), unit: "int", loosens: 0 },
  { g: "schedule", k: "evolution_per_day", label: en("Variants of good ideas per venue per day"), unit: "int", hint: en("count toward the limit above; 0 turns them off"), loosens: 0 },
  { g: "schedule", k: "review_hour_utc", label: en("Daily review hour (UTC)"), unit: "hour", loosens: 0 },
].map((f) => ({ ...f, en: f.label, label: marked(f.label), hint: f.hint && marked(f.hint) }));
export const UNIT_SUFFIX = { pct: "%", usd: "$", bp: "bp", sec: t("s"), hours: t("h"), days: t("d"), hour: ":00 UTC" };
const INTEGER_UNITS = new Set(["int", "sec", "hours", "days", "hour"]);
const clean = (v) => Number(v.toPrecision(12));

// A form field has no thousands separators, and the decimal mark of the page's language.
const MARK = numberFormat({ minimumFractionDigits: 1 }).format(0.5).at(1);
export function toDisplay(value, unit) {
  if (value == null || !Number.isFinite(Number(value))) return "";
  return String(unit === "pct" ? clean(Number(value) * 100) : clean(Number(value))).replace(".", MARK);
}
// "1.500,5" and "0.5" are both understood where the comma is the decimal mark: 0.5 must never be read as 5.
function plainNumber(text) {
  if (MARK === ".") return text.replaceAll(",", "");
  return text.includes(",") || /^-?\d{1,3}(\.\d{3})+$/.test(text) ? text.replaceAll(".", "").replace(",", ".") : text;
}
// Returns { value } or { error } with a message that names the problem.
export function fromDisplay(text, unit, bounds) {
  const raw = plainNumber(String(text ?? "").trim().replace(/[%$\s]/g, ""));
  if (!raw) return { error: t("Enter a value.") };
  const n = Number(raw);
  if (!Number.isFinite(n)) return { error: t("Enter a number.") };
  if (INTEGER_UNITS.has(unit) && !Number.isInteger(n)) return { error: t("Enter a whole number.") };
  const value = unit === "pct" ? clean(n / 100) : n;
  if (bounds) {
    const [lo, hi] = bounds;
    if (value < lo - 1e-12 || value > hi + 1e-12) return { error: t("Allowed range is {low} to {high}.", { low: formatLimit(lo, unit), high: formatLimit(hi, unit) }) };
  }
  return { value };
}
export function formatLimit(value, unit) {
  if (unit === "bool") return value ? t("on") : t("off");
  const d = toDisplay(value, unit);
  if (d === "") return "–";
  if (unit === "usd") return "$" + numberFormat({ maximumFractionDigits: 3 }).format(clean(Number(value)));
  if (unit === "pct") return numberFormat({ style: "percent", maximumFractionDigits: 10, useGrouping: false }).format(clean(Number(value)));
  if (unit === "hour") return `${d.padStart(2, "0")}:00 UTC`;
  return d + (UNIT_SUFFIX[unit] ? " " + UNIT_SUFFIX[unit] : "");
}
export const sameValue = (a, b) => a === b || (typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(b)));
// "loosens" | "tightens" | "changes" for an edit from `before` to `after`.
export function changeDirection(field, before, after) {
  if (field.unit === "bool") return after ? (field.loosens > 0 ? "loosens" : "tightens") : (field.loosens > 0 ? "tightens" : "loosens");
  if (!field.loosens || sameValue(before, after)) return "changes";
  return (after > before) === (field.loosens > 0) ? "loosens" : "tightens";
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
  return { sign: t("PAPER MONEY"), alive: !!s.worker.alive, halt: !!(c.emergency_stop || c.system_halt || c.drawdown_halt || c.daily_loss), stopped: !!c.emergency_stop, paused: !!c.paused, operator,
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
