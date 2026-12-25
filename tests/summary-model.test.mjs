// The summary written by fixed rules: which facts become sentences, in which order, and where each one leads.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { factText, freeSummary, standing, target, unconfirmed } from "../web/summary-model.mjs";

const NOW = Math.floor(Date.now() / 1000), DAY = 86400;
const fact = (id, values = {}) => ({ id, kind: id.split(":")[0], source: "desk records", at: NOW, ...values });
const account = fact("account", { since: NOW - DAY, equity: 99500, change: -.005, total: -.005, benchmark: "QQQ", benchmark_change: .01 });
const move = (symbol, change, role) => fact(`move:${symbol}`, { symbol, change, role, since: NOW - DAY });
const quiet = [fact("closed", { n: 0, pnl: 0 }), fact("tested", { n: 0, ok: 0 })];
const texts = (summary, section) => summary.sections[section].map((item) => item.text);

test("a quiet day still says what is true, and every sentence names its facts", () => {
  const facts = [account, move("QQQ", .01, "benchmark"), move("BTC-USD", -.02, "benchmark"), move("NVDA", .05, "held"), move("AMD", .09, "watched"), ...quiet,
    fact("drawdown", { value: .005, limit: .1 }), fact("exposure", { value: .72, limit: .8 }), fact("largest", { symbol: "NVDA", value: .06, limit: .15 })];
  const summary = freeSummary(facts);
  assert.equal(summary.headline.text, "Account −0.50% in 24 hours, QQQ +1.00%.");
  assert.deepEqual(texts(summary, "movements"), ["Markets: QQQ +1.0% in the latest session, BTC-USD −2.0% in 24 hours.", "Held: NVDA +5.0% in the latest session."]);
  assert.deepEqual(texts(summary, "developments"), ["No trade closed and no idea was tested in 24 hours."]);
  // The limit with the least room left comes first.
  assert.deepEqual(summary.sections.risks.map((item) => item.facts[0]), ["exposure", "largest", "drawdown"]);
  assert.deepEqual(texts(summary, "coming"), []);
  const known = new Set(facts.map((f) => f.id));
  for (const item of [summary.headline, ...Object.values(summary.sections).flat()]) assert.ok(item.text && item.facts.length && item.facts.every((id) => known.has(id)), item.text);
});

test("a problem is the headline, and the account moves down a line", () => {
  const summary = freeSummary([account, ...quiet, fact("problem:worker", { what: "worker" }), fact("problem:drawdown", { what: "drawdown" }), fact("drawdown", { value: .1, limit: .1 })]);
  assert.equal(summary.headline.text, "The worker is offline.");
  assert.match(texts(summary, "movements")[0], /^Account −0\.50%/);
  assert.match(texts(summary, "risks")[0], /drawdown limit was reached/);
});

test("every point is there, a probe is called one, and the soonest events come first", () => {
  const facts = [...quiet.slice(1), fact("closed", { n: 2, pnl: -3.5 }), fact("started:1", { strategy: 1, name: "a", probe: true }), fact("started:2", { strategy: 2, name: "b", probe: false }),
    fact("retired:3", { strategy: 3, name: "exp1_old_rule v2", probe: false, reason: "Trailed its test by 3.5 points. Longer story" }), fact("news:9", { headline: "Big claim", symbols: ["NVDA"] }),
    fact("fed", { when: NOW + 30 * DAY }), fact("stocks", { open: true, when: NOW + 7200 }), fact("holiday:a", { early: true, when: NOW + DAY }), fact("holiday:b", { early: false, when: NOW + 2 * DAY }),
    fact("research:NASDAQ", { venue: "NASDAQ", when: NOW + 9000 }), fact("research:CRYPTO", { venue: "CRYPTO", when: NOW + 600 })];
  const summary = freeSummary(facts);
  assert.deepEqual(texts(summary, "developments"), ["2 trades closed in 24 hours: −$3.50 after costs.", "2 started trading paper money: a (probe), b.", "“Old rule v2” was retired: Trailed its test by 3.5 points.", "NVDA: Big claim"]);
  assert.deepEqual(summary.sections.coming.map((item) => item.facts), [["research:NASDAQ", "research:CRYPTO"], ["stocks"], ["holiday:a", "holiday:b"], ["fed"]]);
  assert.equal(factText(fact("retired:4", { strategy: 4, name: "a", probe: true, reason: "" })), "The probe “a” was retired.");
  assert.equal(summary.headline, null);  // no account record yet, and nothing is wrong
});

test("a missing price is said, not guessed", () => {
  assert.equal(factText(fact("stale", { n: 2, of: 9, held: ["KO"], unpriced: [] })), "Old prices for 2 of 9 symbols (held: KO).");
  assert.equal(factText(fact("stale", { n: 9, of: 9, held: ["A", "B", "C", "D", "E"], unpriced: [] })), "Old prices for 9 of 9 symbols (held: A, B, C and 2 more).");
  assert.equal(factText(fact("stale", { n: 2, of: 9, held: ["KO"], unpriced: ["KO"] })), "No price for KO, so the account value is incomplete.");
  assert.equal(factText({ ...account, change: null, benchmark_change: null }), "The account is worth $99,500, −0.50% since the start.");
});

test("each sentence leads to a page its reader may open", () => {
  assert.deepEqual(target(fact("retired:3", { strategy: 3 }), false), { strat: 3 });
  assert.deepEqual(target(move("NVDA", .05, "held"), false), { nav: "market", symbol: "NVDA" });
  for (const f of [fact("problem:worker", { what: "worker" }), fact("problem:paused", { what: "paused" }), fact("exposure"), fact("stale")])
    assert.ok(!["limits", "system"].includes(target(f, false).nav), f.id);
  assert.equal(target(fact("exposure"), true).nav, "limits");
});

test("an old text, one in another language and one resting on headlines are told apart", () => {
  assert.deepEqual(standing({ ts: NOW - DAY - 1, lang: "tr" }, NOW, "en"), { old: true, foreign: true });
  assert.deepEqual(standing({ ts: NOW - 60, lang: "en" }, NOW, "en"), { old: false, foreign: false });
  assert.ok(unconfirmed({ facts: ["account", "news:7"] }) && !unconfirmed({ facts: ["account"] }));
});

test("the opened card has every headline and every held move", () => {
  const symbols = ["NVDA", "AAPL", "MSFT", "TSLA"], news = [1, 2, 3].map((n) => fact(`news:${n}`, { headline: `Claim ${n}`, symbols: ["NVDA"] }));
  const summary = freeSummary([account, ...symbols.map((symbol) => move(symbol, .05, "held")), ...news]);
  assert.deepEqual(summary.sections.developments.flatMap((item) => item.facts), news.map((f) => f.id));
  assert.ok(symbols.every((symbol) => summary.sections.movements.some((item) => item.text.includes(symbol) && item.facts.includes(`move:${symbol}`))));
});
