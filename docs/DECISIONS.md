
## H1 — Make position state follow fills

The shared signal state distinguishes pending buys and sells from holdings. Stop and time rules use the actual fill. An explicit exit or rank loss invalidates a pending entry. A transient entry condition need not stay true. The synthetic stop and overnight regressions both failed before this change.

Full synthetic suite — 445 passed, 2 skipped, 5 warnings in 57.88s

## H2 — Cancel invalidated pending entries atomically

Cancel pending buys inside the signal transaction and check strategy intent again before execution. Partial exits retain a durable sell intent. Startup takes a writer lock before schema changes. Version 2 reconstructs pending sides and actual holdings from orders and positions. The overnight reproduction and original schema fixture failed before the fix. Tests also exercise an interrupted upgrade and concurrent initialization.

Full synthetic suite — 448 passed, 2 skipped, 5 warnings in 58.24s

## H3 — Exclude unpublished bars from liquidity and sizing

ADV and volatility end at the latest published bar for each symbol. At the tenth stock bar open only eight observations are available. The parity test now explicitly expects unknown liquidity there. The unpublished-volume mutation changed fills before the fix.

Full synthetic suite — 449 passed, 2 skipped, 5 warnings in 58.63s

## H4 — Protect account valuations and drawdown peaks

Use session quotes, fresh trades, published bars and cached trusted prices in that order. A stale bar remains a degraded mark. Unpriced holdings block new exposure as a last resort. Omit incomplete and degraded snapshots from peak updates. An operator can start a new risk peak after a confirmed error while preserving the historical peak and separate halt. Invalid quotes inflated equity in the original off-hours tests.

Full synthetic suite — 456 passed, 2 skipped, 5 warnings in 61.76s (0:01:01)

## H5 — Separate historical screening from forward evidence

The regression exposed holdout decisions leaking into proposal memory and missing prospective evidence. Only training and validation summaries enter proposal memory. Freeze strategy terms, costs and opening PnL for forward sampling at activation, or first observation for an existing strategy. Keep historical evidence separate.

Full synthetic suite — 458 passed, 2 skipped, 5 warnings in 57.21s

## H6 — Replay frozen strategies at their deployable allocation

The new tests initially funded both an unaffordable share and an order below the minimum. Size in units at the signal close, then apply cash, static account caps, venue precision and participation at execution. Store the replay in expectations and recheck waiting approvals as room changes. Incomplete historical windows wait for data. Existing running sleeves keep their allocation. Seed synthetic bars for older fixtures that asserted activation without historical data. The simulation uses isolated capital. Other strategies’ future pending orders and live quote changes remain unknown.

Full synthetic suite — 461 passed, 2 skipped, 5 warnings in 65.29s (0:01:05)

## M1 — Separate probe admission and report sole gate blockers

Automatic probes need five closed test trades and positive returns at both research and deployment size. Retain operator overrides and quotas. Retry the last seven days of unallocated failures after research, ranking by deployment return. Probes collect evidence with no automatic promotion. Validated admission requires positive net return. Top-five concentration divides by net closed profit and can exceed one. Keep it required by default and let the operator switch it off independently. Pipeline counts show overlapping failures separately from single blockers. The original five-trade, concentration, reconsideration and diagnostics regressions all failed.

Full synthetic suite — 466 passed, 2 skipped, 5 warnings in 64.81s (0:01:04)

## M2 — Schedule paper and historical signals on the same execution clock

Version 3 uses the first bar boundary reachable after publication, session opening buffer and order latency. Model prices use the open of the eligible bar as a proxy because historical intrabar quotes are unavailable. Live quotes must still arrive after eligibility and submission. Preserve unscheduled manual and risk exits. Record model open, eligibility and actual fills separately. Existing experiments retain their timing. Reproduced intraday early orders, missing overnight clock evidence and retroactive cancellation before fixing them.

Full synthetic suite — 470 passed, 2 skipped, 5 warnings in 61.98s (0:01:01)

## M3 — Keep independent exits available through market data gaps

Skip symbols without a close, suspend cross-sectional decisions on incomplete ranks and mask rules that depend on an absent benchmark. Available symbols can still exit on their own rules. All three regressions failed originally, including a spurious rank rotation.

Full synthetic suite — 473 passed, 2 skipped, 5 warnings in 63.78s (0:01:03)

## M4 — Unitize sleeve returns and count completed positions

The regression doubled a 5% return after an allocation cut and counted a partial sale as a completed trade. Issue or redeem units at the pre-flow value, preserve drawdown and count flat-to-flat cycles transactionally. Version 5 rebuilds past closes from fills and splits. Prior allocations without flow records use the current allocation as the starting unit count.

Full synthetic suite — 477 passed, 2 skipped, 5 warnings in 63.12s (0:01:03)

## M5 — Reconcile splits and value benchmarks with distributions

The regressions missed a 0.1% adjustment, lost half the benchmark on a split and lacked an explicit split path. Reconcile forward and reverse announcements with history-derived splits. Hold the symbol for manual reconciliation on conflicts or late trades. Inspect corporate_actions, fills and adjusted bars before clearing basis_hold:<symbol> while stopped. Benchmarks keep distributions in cash and fold rate revisions at the ex-date. Provider tests used fixtures only.

Full synthetic suite — 482 passed, 2 skipped, 5 warnings in 61.26s (0:01:01)

## M6 — Track prospective membership and isolated forward controls

Three independent $100,000 controls per venue share the execution engine with the paper desk. Freeze the initial universe, cost assumptions, optional speculative_symbols and benchmark. Store subsequent membership observations separately. Use 20 completed session/day closes for trend, and weekly top-five trailing momentum. Compare from each control's own inception. State resumes in bounded chunks and never records funded fills or research trials. An initial continuous-versus-resumed replay and isolation test failed before this change.

Full synthetic suite — 484 passed, 2 skipped, 5 warnings in 58.75s

## M7 — Preserve analyst revisions and limit hypothesis families

Cap each linked family at two revisions including siblings, before backtesting. Preserve original judgement, lessons and revision text separately from the operator's probe and subsequent decisions. Generate future hints from validation only. The family counter and original decision lookup were missing in the regressions.

Full synthetic suite — 486 passed, 2 skipped, 5 warnings in 59.06s

## M8 — Resume bounded history downloads and repair overlapping bars

Give holdings, pending orders and recent bars priority. Production providers checkpoint each page and cursor atomically, rotate across symbols and stage replacement data separately until complete. Resume Alpaca tokens and Coinbase 299-interval requests. The original overlap regression discarded a missing bar. The restart tests cover interrupted pages and atomic replacement.

Full synthetic suite — 490 passed, 2 skipped, 5 warnings in 61.90s (0:01:01)

## M9 — Bound observation memory and parameter search retention

Resolve the safe blinding boundary with timestamp-only scans, then materialize just 1,800 stock or 9,600 crypto rows. Use causal full-window rolling extrema and retain one parameter signal panel. Original tests loaded the complete history and expanded windows. Synthetic SQLite observation benchmark, both full and blind calls combined, 77 × 26,208 equity bars took 1.97 s and 80.3 MiB peak process RSS. 33 × 105,120 crypto bars took 5.99 s and 106.5 MiB. These are isolated observation processes, excluding server and other workers.

Full synthetic suite — 493 passed, 2 skipped, 5 warnings in 68.12s (0:01:08)

## L1 — Compact old equity data and index holdout overlap counts

Retain minute data for 30 days, hourly through one year and daily thereafter, preserving inception, bucket closes and risk peaks. Compact at most one week per tier per hourly run. Downsample charts inside SQLite. Report database and WAL sizes in state. Version 7 materializes historical venue overlap counts once and on first completion, independent of the seven-day deflation count. Both retention and overlap index tests failed before implementation.

Full synthetic suite — 495 passed, 2 skipped, 5 warnings in 68.15s (0:01:08)

## L2 — Fence stale workers at SQLite transaction boundaries

Increment the ownership generation at each acquisition, even if holder names coincide. Bind only the standalone worker process and all its threads. Verify ownership after taking the SQLite writer lock and before commit. A delayed job loses write access on takeover while independent operator transactions remain available. The stale-worker regressions originally lacked generation binding.

Full synthetic suite — 497 passed, 2 skipped, 5 warnings in 75.35s (0:01:15)

## L3 — Enforce primary-only LLM routing and reserve in-flight budgets

QD_LLM_PRIMARY_ONLY=1 disables server fallback, helper construction, override chains and second opinions. Railway defaults and the Docker image use primary-only routing. Railway ignores sandbox enablement and the image defaults to DSL only. The operator should explicitly select Anthropic and Haiku. An atomic estimated spend reservation covers in-flight paid requests, replaced with recorded usage on completion. The original provider, DSL and concurrent reservation tests failed.

Full synthetic suite — 500 passed, 2 skipped, 5 warnings in 75.55s (0:01:15)

## OPS1 — Verify encrypted off-platform backups and document Railway recovery

Use rclone crypt with a dedicated S3-compatible bucket. Schedule at 03:00 UTC, retry hourly on failure, verify a full download against the integrity-checked compressed snapshot, then retain seven daily snapshots and four older weekly snapshots. Without credentials the scheduler stays disabled. Protect the independent password and allow space for temporary files. The initial backup tests failed without the new module. Local encrypted storage tests covered tampering, restore safety, retention and failures. The Limits UI test also exposed missing separate admission controls, now added. All 44 JavaScript tests passed. Local synthetic single-container entry-point smoke test returned HTTP 200 with a healthy worker and schema 8. See docs/RAILWAY.md for deployment and rollback. No Railway or remote bucket was accessed.

Full synthetic suite — 505 passed, 2 skipped, 5 warnings in 64.11s (0:01:04)

## Follow-up audit of c24cf48, rebased onto 7498bf6

Each regression below failed before its fix. The synthetic Linux suite ran after every change. There are no schema, risk limit or admission threshold changes.

| Change | Regression and decision |
| --- | --- |
| fba72b5 | Changing an unpublished close erased another stock's fill. Size remaining exposure at execution opens, with published history or basis as fallback. |
| 6a0faa6 | An inferred split could multiply post-split purchases. Respect existing holds and check staged history for fills after the last changed session. Quarantine ambiguous holdings. |
| f1304f1 | A winning screen could fund a losing final replay. Require a feasible positive result before an automatic probe consumes a slot. Manual overrides remain available. |
| 57ff43e | Compaction moved a discarded peak across an operator reset. Split each retention bucket at the correction time. |
| 32f1278 | A missing interior bar passed the endpoint checks. Compare the timeline length with the frozen count when recorded. This cannot detect same-length revisions. |
| d728fd8 | Split refreshes could mark old quantities at new prices. Defer valuation during a large staged stock adjustment. Small dividend refreshes remain priced. |
| 740f5de | A review could show a fill before eligibility. Apply the as-of time to the execution clock including latency and opening buffer. |
| 94b111a | Loading history duplicated SQLite rows and built large Python sets. Stream records into NumPy and align sorted timestamp arrays. |
| 56a8635 | Rolling sums retained several full-panel work arrays. Compute independent columns in chunks, preserving the time axis. |
| 2053baf | Repaired bars could never change a cached rejection at unchanged equity. Replay on retry and retain the hourly throttle for waiting strategies. |
| d53d545 | Slow replays could undo retirement or exceed available room. Recheck room and waiting status under the writer lock and start forward tracking in the same transaction. Replay stays outside the transaction. |

An isolated synthetic Linux worker with the exchange calendar loaded ran a two-parameter crypto experiment on 20 symbols plus a benchmark, 105,120 bars each. Peak process RSS fell from 412.5 to 339.5 MiB. Both runs returned 2,625 test trades and the same rounded net return. The API, concurrent signals, backups and container overhead are excluded. This is not a Railway capacity guarantee.

## Bull vs. bear and the rival league (2026-12-22)

Before a strategy or probe starts, two separate AI calls write a short case for it and a short case against it. They run after every gate, allocation and feasibility check has passed, and no gate, sizing, research or review step reads them: the text is for the reader and cannot start, stop or resize anything. (The analyst may see the journal entry when the operator asks it a question.) If a call fails or the budget is used up, the strategy starts without a debate. Two calls, so that neither side sees or softens the other.

Rivals are rule-based because they cost no AI budget and `trading/shadow.py` already ran isolated $100,000 books. Three styles joined the first three: dip buyer, breakout chaser and low volatility. Their rules were written down before any forward result and are not tuned. A style added to running books copies their frozen terms and starts on its own day, and the running books are not reset. The league therefore ranks by return minus each book's own benchmark over its own life, not by raw return. Rivals are not candidates: they never feed the analyst, the gates or the trial count.

## Top-five concentration gate kept at 1.0 (2026-12-21)

It was the only failed gate for live experiments 8 (value 3.93, 335 closed trades averaging 0.02%) and 10 (3.12, 50 trades). A value above 1 means the closed trades outside the best five lost money in total, so the threshold is a real line, not a tuning choice.

Simulation, 20,000 runs per row, right-skewed trades with about 40% winners. The edge is in standard errors of the mean trade:

| Edge | Passes, 50 trades | Passes, 335 trades |
| --- | --- | --- |
| 0 | 3% | 10% |
| 1 | 21% | 42% |
| 2 | 67% | 82% |
| 3 | 96% | 98% |

It rejects most strategies without an edge and keeps those with a clear one. It does reject some modest real edges. Probes are the route for those ideas, since they need only a positive return. The threshold is unchanged. Known limit: it reads closed trades only, so profit still open at the end of the test does not count.

## Idea box (2026-12-22)

The operator can queue three ideas per UTC day. A queued idea runs through the normal research cycle, so it is a counted trial for the deflated PSR and faces the same sealed test and gates. The limit is separate from the automatic research limit, and neither one uses up the other.

- The text is untrusted. It reaches the model only as a JSON value, the resulting rules must pass the usual spec validation, and Python strategies are refused for ideas even where they are enabled.
- The rule against a fourth test in a row of one mechanism does not apply to ideas. It steers automatic research and is not a gate.
- A declined idea records no "no idea" decision, because that would slow down automatic research on that market.
- Technical failures do not use up a slot. Without AI budget the idea waits.
- The text itself is shown to the operator only. The journal is visible to viewers, so it shows only the analyst's version.
- The `ideas` table is additive and needs no schema version change, so an older build still opens the database.

Expected cost: $0.006 to $0.01 per idea on Claude Haiku 5.5, so at most about $0.90 a month. This comes from prompt sizes measured on synthetic data and an assumed output length.

## Idle cash in QQQ (2026-12-22)

The operator sets a share (0 by default; 40% is the planned value). The desk holds that share of the equity no strategy has been given, in QQQ, and trades when it is off by at least 1% of equity.

- The shares sit in sleeve 0, which no strategy owns. Strategy results, reviews, completed trades and the rival league leave them out. The account's P&L, drawdown and daily loss include them in full.
- The 15% position limit does not apply to them; the share itself is their cap. Strategies keep their own 15% for QQQ.
- They count toward the 80% gross limit. The target shrinks when strategies are given money, so that strategies keep their room. The sale happens during the next US session, so a strategy funded outside those hours can be resized until then.
- A halt or pause stops buying and does not force a sale. Lowering the share and Flatten all do sell.
- A 40% share means a market fall alone can reach the daily loss limit or the drawdown halt, which also stops strategies from buying. The crash test shows this for any share before it is turned on.

## Market regimes and crash test (2026-12-22)

Regimes use two fixed rules on daily closes of QQQ and BTC-USD: above or below the 50-day average, and 20-day swings above or below the past year's median. A day is labelled only from earlier days. The rules were not tuned on any strategy's result. They switch nothing and the analyst never sees results by regime, because those include sealed-test results; a test checks this.

The crash test replays the Covid crash, the 2022 fall and the worst day, week and month with each holding's own daily prices. The worker downloads these since 2016 for the benchmarks and current holdings, once a day, from the same free sources. They are stored as `1d` bars that only the crash test reads: lengthening the 15-minute history instead would move the sealed test windows. A holding with no prices that far back moves like QQQ or BTC-USD, and the page names it. 2008 is left out because the free sources start in 2016. Nothing is sold during a replay, so stop-losses are not credited.

## Earnings, Fed days and news (2026-12-22)

Rules can use `days_since_earnings`, `days_to_fed` and `days_since_fed`. They are built in one place (`marketdata/events.py`), so a backtest and live trading read the same values.

- Earnings times come from the SEC: form 8-K, item 2.02, with the SEC's own acceptance time. It is free and needs no key. It gives past reports only, so "earnings are near" has to be written as more than about 80 days since the last one. Tesla files its quarterly delivery numbers the same way, so they count as a report too. Funds and TSM file no such form and stay empty.
- Rules see a report four hours after it was filed, in backtests too. The worker checks every three hours, so live trading normally has it by then.
- Company numbers are typed in, because the SEC's ticker list refuses scripts. A company added to the universe needs a line there before it has earnings data.
- Fed days are typed in from the Federal Reserve's calendar through 2027. After that the two Fed series are empty until 2028 is added. The Market tab says so before the list ends and when it has ended.
- The Market tab says for earnings and headlines when they were last downloaded, whether that is failing, and whether this desk downloads them at all (demo data has no downloads, headlines need the Alpaca keys). A viewer learns that a source fails, the operator also why. The jobs table keeps only the last run, so the last success has its own entry.
- When three companies in a row cannot be read, the SEC is taken as unreachable and the rest wait for the next try. Each one could cost most of a minute on the thread that also does the research.
- Headlines come from Alpaca's news feed, once an hour, and are kept for a week. Only the daily strategy review and the operator see them. The analyst does not get them when it looks for ideas, because today's news would tell it what happened during the sealed test. They are untrusted text, and they are hidden from viewers because the feed is licensed. In practice they are stock news only: on 2026-12-22 the feed held nothing on Bitcoin or Ethereum for the last 30 days.
- News is not a rule signal. That would need years of stored articles for every symbol.

## Strategy evolution (2026-12-22)

The desk can make variants of its own best ideas: use another idea's exit or entry as well, skip buying before a Fed decision or an earnings report, or scale one number. No AI call chooses them. The operator sets how many per market per day; it ships at 0.

- Parents are ranked by the weaker of their validation and pre-test Sharpe. Their sealed test is never read, because picking on it would carry it into the next round.
- Each variant is an ordinary experiment with its own sealed test, so it counts as a trial for the deflated PSR and raises the bar for the analyst's ideas as well. That is why it shares the daily experiment limit.
- A variant uses up one of its family's two revisions. An idea therefore gets at most two, whoever writes them.
- A variant does not count as the analyst's experiment: it does not shorten the wait after "no idea" (which would cost more AI calls) and does not affect the rule against repeating one mechanism.

## Selling short and pairs (2026-12-22)

A strategy can carry a `direction`: `short` sells short everything its rules pick, `pair` buys its first symbol and sells the second short as one trade. The field is left out when a strategy buys, so older strategies keep their rules, hashes and results.

- One operator limit is both switch and cap: the share of equity sold short, 0 by default. At 0 the analyst is told not to propose such rules, proposals that try are refused, and new short orders are rejected. Buying back always works.
- A holding sold short is a negative quantity. Exposure adds up long and short without netting, so one strategy's short never makes room for another's buying.
- No leverage: money from a short sale cannot be spent, and an equal amount of cash stays aside to buy the shares back. A short therefore uses as much cash room as a purchase of the same size.
- Shorts are for stocks only, because Coinbase spot has no short sales. They need a stop-loss, since a short's loss has no natural limit. The stop acts on bar closes, so an overnight jump can still go past it.
- Costs: the ask is paid when buying back, US sale fees are paid when selling short, and a lending fee of 1% a year is charged for each night. Dividends are owed to the lender. The cost stress test doubles the lending fee too.
- Known limit: every share is assumed borrowable at that one fee. This is fair for the large companies and funds in the universe; per-stock fees are needed before adding small ones.
- Both halves of a pair must open or neither does, at the same share of their intended size. If one half ends up alone, it is closed on the next bar. The halves can still differ slightly, because of whole shares or a price move between the two fills.
- A finished pair counts as one trade in the gates and reviews. Counting the halves would have doubled the trade count and loosened that gate.
- The gate against simply holding the universe uses exposure with its sign, so a short that only fell with the market does not pass it.
- Variants keep their parent's direction and are only combined with ideas of the same direction.
- The crash test also replays the market's best stretches while something is sold short.

## Desk upgrade (2026-12-25)

Nine changes to what the desk shows. No trading rule, gate, limit or sizing changed. The plan and the page heights before and after are in `desk-upgrade-plan.md`.

- **Less scrolling.** A page shows its result first. Reasons, older rows and rare settings are one click away, behind a tab, a row or a line that says what is inside. No text is smaller than 13px. On a tablet, Strategies and the Graveyard show two lines per row instead of cutting columns. Lists show their first rows and a button with the number of the rest.
- **Earnings, Fed days and news.** They never appeared because two elements had the id `events`, so the Market data was written into a hidden list in the Lobby. The data and the API were fine. A browser test now fails on every page that uses an id twice.
- **Written summary.** It replaces the voice briefing. Fixed rules write it from the records, at no cost. The operator can also ask the AI for one: up to 6 a UTC day, 2 minutes apart, inside the same monthly AI cap, and never on a schedule. The AI gets the same facts as plain lines and may only rephrase them. A sentence is dropped when a number, time, symbol or headline in it is not in its cited facts, when a figure stands with another symbol than its own, when two figures of one fact are swapped, when "up" or "down" contradicts the sign, when a claim such as "cuts" or "opens" has no counterpart in the fact, or when it gives a reason. The check reads words, so it cannot catch every wrong phrase; the facts behind each sentence stay one click away. If fewer than half are left, the whole text is refused. An answer that was billed but could not be used counts toward the daily limit. When the AI was given headlines, a viewer gets the fixed-rules version instead of its text.
- **Trade journal.** Closed trades come from the fills, so nothing is stored twice. Notes have their own table, only the operator can read them, and they never reach the analyst, the gates or trading. Existing journal entries are untouched. Rates need 5 trades and a pattern 10, and the page says that a pattern so far proves nothing. "Reward to risk" is the average win against the average loss, because the desk records no planned stop price.
- **Languages.** The English text is the key and `web/i18n/tr/` holds the Turkish. Sentences the server writes are matched by shape in `tr/server.mjs`. Records the desk already wrote stay in English, as do idea names. Tests fail on a text without a translation, and on English left on any page in Turkish. For another language, copy `tr.mjs` and its folder, translate them and add it to `LANGS` in `core/i18n.mjs` and to the check in `theme.js`.
- **Rounded corners are an experiment.** Every corner uses `--r-s`, `--r-m` or `--r-l`, which are 0 unless the reader chooses round. To drop it, remove the choice in `components/look.mjs` and the `data-corners` rules. To keep only round corners, make those values the default.
- **Christmas look.** Off by default and loaded only when chosen (`holiday.mjs`). It sets colors and decorations and never covers a figure. The snow stops with reduced motion. To remove it, delete the file, its choice in `look.mjs` and the `data-holiday` rules.
