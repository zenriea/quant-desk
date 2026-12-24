# QuantDesk improvement plan

> **Status (2026-12-24): PRs 1 to 6 are merged** as [#100](https://github.com/zenriea/quant-desk/pull/100) to
> [#105](https://github.com/zenriea/quant-desk/pull/105). Each PR's description says what it delivered and what it left out.
> The checklists below are the original plan and were not ticked off item by item. The redesign in
> [#106](https://github.com/zenriea/quant-desk/pull/106) came after this plan. The owner tasks at the end are not confirmed as done.

Based on a review of commit 96e24de. Line numbers refer to that commit and will drift, so search by function name.

## Rules for every PR

- One PR at a time, on its own branch. Stop after each one for the owner's review.
- Read `PRODUCT.md` first. If a change contradicts it, update it in the same PR. (`DESIGN.md` was removed at the owner's request in PR 4.)
- Do not change trading rules, risk limits, gates, sizing or stored records. This is presentation and explanation work.
- Keep vanilla JavaScript. No framework.
- Never test against the live desk. Run locally with `QD_MARKET_DATA=synthetic` and `QD_LLM_PROVIDER=none`.
- Before finishing, run `python -m pytest -q` and `node --test tests/ui-model.test.mjs`.
- For visual changes, take before and after screenshots at 390x844, 1024x768, 1440x900 and 1920x1080, with about 10 open positions.
- Report anything skipped or failing. Do not weaken a test to make it pass.

## PR 1: Quick fixes

- [ ] `renderPositions` (`web/app.js` ~968): at 1440px the table needs 893px but has 803px, so Weight is hidden. Move the mark basis and age into the expanded row.
- [ ] `renderStrategies` (~1137): the table needs 1,126px, so Retire is clipped at 1440px. Move Retire into the strategy drawer.
- [ ] Probes must not show a green "active" status. `DESIGN.md` says probes are violet everywhere.
- [ ] `renderCheckin` (~782) uses `state.journal[0]` as "Latest". Skip system entries such as "Worker started" (28 of 367 journal rows).
- [ ] Load 20 journal entries at first instead of 200 (~2128), with a "Load more" control. Check that search and filters still work.
- [ ] Remove "−$0". Trim six-decimal quantities where the asset does not need them.
- [ ] Show readable text for snake_case strategy names, `{'thr': 84}`, `strategy_allocation`, `exp:1` and `->`. Keep raw values under a technical details disclosure.
- [ ] Label times with their timezone. The UI uses browser time while trade explanations use UTC.
- [ ] Raise 11px and 11.5px text in `app.css` to the 12px floor in `DESIGN.md`.

**Done when:** no primary column or action is clipped at 1440px, and no probe appears green.

## PR 2: Honest numbers

- [ ] Show the exposure-matched difference before the raw difference vs QQQ. When reviewed, the desk was +1.21 pp vs QQQ at about 1% average exposure, but −0.01 pp exposure-matched.
- [ ] `leagueRows` (`web/ui-model.mjs` ~56) ranks by excess return over each book's own lifetime. Rename it "Benchmark comparisons", show period and exposure, and separate books with zero exposure. Show no rank until there is enough data; propose a threshold to the owner.
- [ ] `quantdesk/trading/live.py` (~184-202) builds "Would exit on" without rank rotation, which `quantdesk/research/strategy.py` (~352-372) can trigger. Add it for strategies that use `top_k`.
- [ ] Reconcile target size with the order. One AMD explanation said about $900 while one share (about $500) filled. Show target, quantity, actual value and the recorded reason for the difference. Never infer a reason.
- [ ] In the strategy drawer, state plainly when a probe trailed simply holding the same symbols.

**Done when:** new tests cover the zero-exposure, `top_k` exit and rounded-size cases.

## PR 3: Code split, no visible change

- [ ] Split `web/app.js` (2,399 lines) into ES modules: core (api, state, formatting), components, and one file per page.
- [ ] Check how `quantdesk/api/app.py` serves and versions static files first. `tests/test_api.py` (~61) asserts on the module URL.
- [ ] Merge repeated CSS definitions into one per component. `.topbar .desk-health` is defined several times.

**Done when:** before and after screenshots match and all tests pass.

## PR 4: New overview and phone layout

- [ ] Order the overview: status and verdict, KPIs (equity, P&L, exposure, drawdown), equity chart, positions, five meaningful recent events. The chart currently starts 3,045px down at 1440px.
- [ ] Reduce voice briefing to one Listen button. Give the trading floor its own optional view. Move database and backup details to System unless something fails.
- [ ] Position rows 44-52px tall when collapsed. Ten rows currently take about 1,328px.
- [ ] On phones, use two-line rows: symbol and P&L, then value and status. The positions table is currently 885px wide in a 358px container.
- [ ] Make the phone header more compact and touch targets about 44px where practical.
- [ ] Keep the emergency stop confirmation and its separation from other controls.

**Done when:** at 390px, symbol, value and P&L are visible without sideways scrolling, and at 1440x900 the chart is visible without scrolling. Add browser tests for both.

## PR 5: Pages and research

- [ ] Give Journal, Performance and System their own pages and stable URLs. Split Limits so settings are separate from model calls, jobs and the audit log.
- [ ] Split the journal into Decisions, Trading, Research and System, defaulting to Decisions.
- [ ] Lead Research with a funnel: proposed, tested, passed, live, with probes shown separately.
- [ ] Summarize why experiments fail, using only recorded gate failures.
- [ ] Show intended vs actual behavior per strategy: holding time, turnover, exit reasons, slippage. Example: a "2to4w" strategy sold TSLA after about 3 hours.
- [ ] Replace the repeated "Research terms" block with one glossary.
- [ ] Ask the owner before renaming Graveyard.

## PR 6: Finish

- [ ] Explain the product on the login page: what it does, that it is paper trading, and a repo link. Ask the owner before enabling `QD_PUBLIC_VIEW`.
- [ ] Fix light theme contrast below 4.5:1: violet chips (3.85-4.18), journal kind tags (about 4.15), live number (4.44).
- [ ] Add screenshot tests using realistic data.
- [ ] Add ruff to CI with a small rule set, then widen it. Check the loop-variable warnings in `quantdesk/worker.py` (~523) and `quantdesk/research/observe.py` (~79); they may be harmless.
- [ ] Check the login limiter behind Railway. It allows 5 attempts a minute per IP, and visitors may share proxy IPs, so one person could lock out the owner. This is suspected, not proven. Review `QD_TRUSTED_PROXIES` and document it in the Railway guide.
- [ ] Last: decide whether `.claude/skills/impeccable` (2.3MB) belongs in the repo. It is a Claude Code design skill, so keep it while doing this work.

## Keep as is

The risk engine, AI proposes and rules decide, visible failed experiments, the time machine, paper trading only, the candid copy and the dark visual identity.

## Owner tasks

- [ ] Change the operator password that was shared for the review.
- [ ] Set a separate `QD_VIEWER_PASSWORD` for demos.
