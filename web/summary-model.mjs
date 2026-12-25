// The summary of the desk written from its records by fixed rules: one sentence per fact, no AI.
// The facts come from alerts.briefing on the server. Each sentence names the facts it rests on, like the AI's version does.
import { dateFormat, dt, formatMoney, readable, strategyName } from "./ui-model.mjs";
import { ago, day, pct, until } from "./core/format.mjs";
import { known, plural, t } from "./core/i18n.mjs";

export const SECTIONS = ["movements", "developments", "risks", "coming"];
export const PER_SECTION = 3;
export const FRESH = 86400;

const NEW_YORK = { timeZone: "America/New_York" };
const sessionDay = (ts) => dateFormat({ weekday: "short", month: "short", day: "numeric", ...NEW_YORK }).format(ts * 1000);
const names = (list) => list.join(", ");
const few = (list, n = 3) => list.length > n + 1 ? t("{list} and {n} more", { list: names(list.slice(0, n)), n: list.length - n }) : names(list);
const money = (v) => (v > 0 ? "+" : "") + formatMoney(v, Math.abs(v) < 100 ? 2 : 0);
const change = (f) => `${f.symbol} ${pct(f.change, 1)}`;
// Stocks move against the close before, crypto against a day ago, and the headline's benchmark follows the account: each figure names its time.
const moved = (list) => names([[false, (l) => t("{list} in the latest session", l)], [true, (l) => t("{list} in 24 hours", l)]].flatMap(([crypto, say]) => {
  const some = list.filter((f) => f.symbol.includes("-") === crypto);
  return some.length ? [say({ list: names(some.map(change)) })] : [];
}));
const share = (v, d = 1) => pct(v, d, false);
const limit = (f) => share(f.limit, Number.isInteger(+(f.limit * 100).toFixed(6)) ? 0 : 1);

const PROBLEM = {
  emergency_stop: t("Emergency stop is on."), paused: t("The agent is paused. Exits still run."), worker: t("The worker is offline."),
  drawdown: t("The drawdown limit was reached. Exits still run."), daily_loss: t("The daily loss limit was reached. No new positions until 00:00 UTC."),
  ledger: t("The ledger integrity halt is on."),
};
const REGIME = { "rising, calm": t("rising and calm"), "rising, volatile": t("rising and volatile"), "falling, calm": t("falling and calm"), "falling, volatile": t("falling and volatile") };
const SOURCE = {
  "account records": t("Account records"), "15-minute closes": t("15-minute closes"), "daily closes": t("Daily closes"), "trade records": t("Trade records"),
  "research records": t("Test records"), "strategy records": t("Strategy records"), "SEC filings": t("SEC filings"), "desk records": t("Desk records"),
  "worker records": t("Worker records"), "exchange calendar": t("Exchange calendar"), "Federal Reserve calendar": t("Federal Reserve calendar"), "news feed": t("News feed"),
};
export const sourceName = (f) => SOURCE[f.source] ?? f.source;

function account(f) {
  const values = { value: formatMoney(f.equity), total: pct(f.total), change: pct(f.change), other: pct(f.benchmark_change), benchmark: f.benchmark, when: dt(f.since) };
  if (f.change == null) return t("The account is worth {value}, {total} since the start.", values);
  const oneDay = Math.abs(f.at - f.since - 86400) < 3600;
  if (f.benchmark_change == null) return oneDay ? t("Account {change} in 24 hours.", values) : t("Account {change} since {when}.", values);
  return oneDay ? t("Account {change} in 24 hours, {benchmark} {other}.", values) : t("Account {change} since {when}, {benchmark} {other}.", values);
}
function stale(f) {
  const values = { n: f.n, total: f.of, held: few(f.held), unpriced: few(f.unpriced) };
  if (f.unpriced.length) return t("No price for {unpriced}, so the account value is incomplete.", values);
  return f.held.length ? t("Old prices for {n} of {total} symbols (held: {held}).", values) : t("Old prices for {n} of {total} symbols.", values);
}

// The first sentence of a recorded reason. The strategy's own page has all of it.
const brief = (text) => { const first = text.split(/(?<=[^\d\s])\.(?:\s|$)/)[0].replace(/\.$/, ""); return first.length > 110 ? `${first.slice(0, 109).trimEnd()}…` : first; };

// One fact as a sentence of its own.
export function factText(f) {
  const values = { symbol: f.symbol, name: strategyName(f.name), day: day(f.at), when: until(f.when) };
  switch (f.kind) {
    case "account": return account(f);
    case "move": return f.symbol.includes("-") ? t("{symbol} moved {change} in 24 hours.", { ...values, change: pct(f.change) })
      : t("{symbol} moved {change} from the close before to {when}.", { ...values, change: pct(f.change), when: dt(f.at) });
    case "regime": return t("{market}: {state} since {day}.", { market: f.venue === "CRYPTO" ? t("Crypto") : t("Stocks"), state: REGIME[f.label] ?? f.label, day: day(f.since) });
    case "closed": return f.n ? plural(f.n, "1 trade closed in 24 hours: {pnl} after costs.", "{n} trades closed in 24 hours: {pnl} after costs.", { pnl: money(f.pnl) }) : t("No trade closed in 24 hours.");
    case "tested": return f.n ? plural(f.n, "1 idea was tested in 24 hours, {ok} passed.", "{n} ideas were tested in 24 hours, {ok} passed.", { ok: f.ok }) : t("No idea was tested in 24 hours.");
    case "live": return t("Trading paper money now. Strategies that passed: {strategies}. Probes: {probes}.", f);
    // Probes and strategies are never put in one word: a probe is an idea that missed a gate.
    case "started": return f.probe ? t("The probe “{name}” started trading paper money.", values) : t("The strategy “{name}” started trading paper money.", values);
    case "retired": {
      const reason = brief(readable(known(f.reason || "")));
      if (f.probe) return !reason ? t("The probe “{name}” was retired.", values) : t("The probe “{name}” was retired: {reason}.", { ...values, reason });
      return !reason ? t("“{name}” was retired.", values) : t("“{name}” was retired: {reason}.", { ...values, reason });
    }
    case "earnings": return t("{symbol} reported earnings on {day}.", { ...values, day: sessionDay(f.at) });
    case "problem": return Object.hasOwn(PROBLEM, f.what) ? PROBLEM[f.what] : t("A scheduled job keeps failing.");
    case "drawdown": return f.value < .0005 ? t("The account is at its peak (trading halts {limit} below it).", { limit: limit(f) })
      : t("{value} below the peak (trading halts at {limit}).", { value: share(f.value), limit: limit(f) });
    case "exposure": return t("{value} of the account is invested (limit {limit}).", { value: share(f.value, 0), limit: limit(f) });
    case "largest": return t("Largest position: {symbol}, {value} (limit {limit}).", { ...values, value: share(f.value), limit: limit(f) });
    case "stale": return stale(f);
    case "sources": return t("Price downloads are failing for {symbols}.", { symbols: few(f.symbols) });
    case "stocks": return f.open ? t("US stocks close in {when}.", values) : t("US stocks open in {when}.", values);
    case "holiday": return f.early ? t("US stocks close early on {day}.", { day: sessionDay(f.when) }) : t("US stocks are closed on {day}.", { day: sessionDay(f.when) });
    case "fed": return t("The Fed decides on interest rates on {day}.", { day: sessionDay(f.when) });
    case "research": return f.venue === "CRYPTO" ? t("Crypto research runs again in {when}.", values) : t("Stock research runs again in {when}.", values);
    case "job": return t("The job “{name}” failed {when}.", { name: f.name.replaceAll("_", " "), when: ago(f.at) });
    case "news": return `${names(f.symbols)}: ${f.headline}`;
    default: return "";
  }
}

// The same shape as the AI's version, so one function draws both. All points: the closed card shows the first PER_SECTION of each part.
export function freeSummary(facts) {
  const ahead = facts.filter((f) => !f.when || f.when > Date.now() / 1000);  // what has begun since is not coming up any more
  const of = (...kinds) => ahead.filter((f) => kinds.includes(f.kind)), one = (kind) => facts.find((f) => f.kind === kind);
  const say = (list, text) => list.length ? [{ text: text ?? factText(list[0]), facts: list.map((f) => f.id) }] : [];
  const each = (list) => list.flatMap((f) => say([f]));
  const moves = (role) => of("move").filter((f) => f.role === role);

  const problems = of("problem"), worth = one("account");
  const regimes = of("regime"), state = (venue) => regimes.find((f) => f.venue === venue)?.label;
  const headline = say([problems[0] ?? worth].filter(Boolean))[0] ?? null;

  const held = moves("held").slice(0, 3), others = held.length ? held : moves("watched"), main = moves("benchmark");
  const movements = [...problems.length && worth ? say([worth]) : [], ...say(main, t("Markets: {list}.", { list: moved(main) })),
    ...say(others, held.length ? t("Held: {list}.", { list: moved(others) }) : t("Watched: {list}.", { list: moved(others) })), 
    ...regimes.length > 1 ? say(regimes, t("Stocks are {stocks}, crypto is {crypto}.", { stocks: REGIME[state("NASDAQ")], crypto: REGIME[state("CRYPTO")] })) : each(regimes)];

  const happened = (kind) => of(kind).filter((f) => f.n), quiet = of("closed", "tested").filter((f) => !f.n);
  const switched = (kind, many) => of(kind).length > 1 ? say(of(kind), many) : each(of(kind));
  const list = (kind) => ({ n: of(kind).length, list: few(of(kind).map((f) => f.probe ? t("{name} (probe)", { name: strategyName(f.name) }) : strategyName(f.name)), 2) });
  const developments = [...each(happened("closed")), ...switched("started", t("{n} started trading paper money: {list}.", list("started"))),
    ...switched("retired", t("{n} were retired: {list}.", list("retired"))),
    ...quiet.length > 1 ? say(quiet, t("No trade closed and no idea was tested in 24 hours.")) : each(happened("tested")), ...each(of("earnings")), ...each(of("news").slice(0, 1))];

  // The limits come last, the one with the least room first.
  const limits = of("drawdown", "exposure", "largest").sort((a, b) => b.value / b.limit - a.value / a.limit);
  const failing = of("job");
  const risks = [...each(problems.slice(1)), ...each(of("stale")), ...each(of("sources")),
    ...failing.length > 1 ? say(failing, t("{n} scheduled jobs failed: {list}.", { n: failing.length, list: few(failing.map((f) => f.name.replaceAll("_", " "))) })) : each(failing), ...each(limits)];

  // The next days without normal trading hours are one sentence, and the soonest things come first.
  const early = of("holiday").filter((f) => f.early), closed = of("holiday").filter((f) => !f.early), days = (group) => names(group.map((f) => sessionDay(f.when)));
  const holidays = early.length && closed.length ? say([...early, ...closed], t("US stocks close early on {early} and stay closed on {closed}.", { early: days(early), closed: days(closed) })) : each(of("holiday"));
  const research = of("research"), when = (f) => until(f.when), next = (venue) => research.find((f) => f.venue === venue);
  const both = next("NASDAQ") && next("CRYPTO");
  const runs = both ? say(research, t("Next research: stocks in {stocks}, crypto in {crypto}.", { stocks: when(next("NASDAQ")), crypto: when(next("CRYPTO")) })) : each(research);
  const soonest = (item) => Math.min(...facts.filter((f) => item.facts.includes(f.id)).map((f) => f.when));
  const coming = [...each(of("stocks")), ...holidays, ...each(of("fed")), ...runs].sort((a, b) => soonest(a) - soonest(b));

  const sections = { movements, developments, risks, coming };
  return { headline, sections: Object.fromEntries(SECTIONS.map((name) => [name, sections[name]])), facts };
}

// Where a sentence leads: the page or the record its first fact is about.
export function target(f, operator) {
  switch (f?.kind) {
    case "account": case "live": return { nav: "performance" };
    case "started": case "retired": return { strat: f.strategy };
    case "closed": return { nav: "orders" };
    case "tested": return { nav: "research" };
    case "research": return { nav: "pipeline" };
    case "problem": case "drawdown": case "exposure": case "largest": return { nav: operator ? f.what === "worker" ? "system" : "limits" : "performance" };
    case "job": return { nav: "system" };
    case "stale": case "sources": return { nav: operator ? "system" : "market" };
    default: return { nav: "market", symbol: f?.symbol ?? f?.symbols?.[0] };
  }
}

// What the reader should know about the AI's version before reading it: it may be from yesterday, or in the other language.
export const standing = (written, now, lang) => ({ old: now - written.ts > FRESH, foreign: written.lang !== lang });
export const unconfirmed = (item) => item.facts.some((id) => id.startsWith("news:"));
