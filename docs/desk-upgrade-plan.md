# Desk upgrade plan (December 2026)

Nine changes: less scrolling (first priority), global search, motion, English and Turkish, a written AI summary instead of
the voice briefing, a Christmas theme, optional rounded corners, a fix for Earnings / Fed days / News, and a better Journal.

## What was measured first

Screens of scrolling per page on the same seeded desk (page height / window height), before any change:

| Page | 1366×768 | 1440×900 | 1920×1080 |
|---|---|---|---|
| Lobby | 2.70 | 2.28 | 1.88 |
| Gates | 2.65 | 2.23 | 1.70 |
| Scoreboard | 4.54 | 3.56 | 3.02 |
| Research | 4.06 | 3.35 | 2.59 |
| Strategies | 1.76 | 1.40 | 1.00 |
| Graveyard | 2.58 | 2.17 | 1.81 |
| Orders | 21.72 | 18.51 | 15.42 |
| Market | 3.55 | 3.00 | 2.50 |
| Time machine | 4.41 | 3.71 | 3.05 |
| Trading floor | 2.02 | 1.70 | 1.40 |
| Journal | 7.45 | 5.96 | 4.69 |
| Limits | 4.61 | 3.52 | 2.80 |
| System | 1.67 | 1.39 | 1.16 |

On every page about 450 of the first 768 pixels were frame (top bar, notices, room picture, badges, 80px title, intro).

**Target:** two screens or fewer at 1366×768 on every page, first content within 170px of the top, no text under 13px, nothing removed:
what leaves the first view is one click away behind a tab, a row or a disclosure that says what is inside.

## Rules every part follows

- Vanilla JS modules, no build step, no new runtime dependency. Every server string goes through `esc()` or `rich()`.
- `PRODUCT.md` still holds: paper-only always visible, probes never green, nothing implies a proven edge, no sideways scroll at 390px.
- Trading rules, limits, gates, sizing and stored records do not change. New data goes in new tables.
- Interface text is `t("English text {n}", { n })` from `web/core/i18n.mjs`. English is the key. Records the desk stored stay as written.
- Numbers, dates and money go through `core/format.mjs` or `ui-model.mjs`, which follow the chosen language.
- A state is never silent: loading, empty, failed (with a retry) and "not set up here" look and read differently.
- Motion lasts under 200ms, moves only opacity and transform, and is off with reduced motion.

## Order of work

1. **Foundation** (one branch, first): i18n, appearance settings (theme, corners, Christmas, language), radius tokens, the page frame
   (one top bar, title and room picture on one line), shared pieces (segmented control, state box, "show more").
2. **Pages in parallel**, each in its own worktree with its own files:
   - *Trading:* Gates, Scoreboard, positions, Orders, Market, and the Earnings / Fed / News fix with its API.
   - *Records:* Research, Strategies, Graveyard, every record drawer, Time machine and Trading floor.
   - *Journal:* the trade journal (new table, API, statistics, calendar), the desk log and Ask the desk.
   - *Summary and search:* the AI summary with its API, the Lobby, and Ctrl/Cmd+K.
   - *Coordinator:* Limits, System, the wording in `ui-model.mjs`, messages the API writes, and the Christmas theme.
3. **Integration:** merge, Christmas details, motion, corners on every component.
4. **Review and test pass:** separate reviewers for correctness, security, accessibility and Turkish; full test suite; every page looked at
   in both themes, both languages, both corner styles and at phone width.

## Why Earnings, Fed days and News never appeared

Two elements had the id `events`: the Lobby's "Recent events" list (added in #103) and the Market section. `$("#events")` returns the first one,
so the Market data was written into the hidden Lobby list and the Market section stayed on "Loading…". The data and the API were fine.

## Result

The same desk after the upgrade, measured the same way on 2026-12-25 (before → after, in screens):

| Page | 1366×768 | 1440×900 | 1920×1080 |
|---|---|---|---|
| Lobby | 2.70 → 1.29 | 2.28 → 1.14 | 1.88 → 1.09 |
| Gates | 2.65 → 1.36 | 2.23 → 1.14 | 1.70 → 1.00 |
| Scoreboard | 4.54 → 1.44 | 3.56 → 1.24 | 3.02 → 1.06 |
| Research | 4.06 → 1.53 | 3.35 → 1.26 | 2.59 → 1.01 |
| Strategies | 1.76 → 1.01 | 1.40 → 1.00 | 1.00 → 1.00 |
| Graveyard | 2.58 → 1.04 | 2.17 → 1.00 | 1.81 → 1.00 |
| Orders | 21.72 → 1.02 | 18.51 → 1.00 | 15.42 → 1.00 |
| Market | 3.55 → 1.64 | 3.00 → 1.38 | 2.50 → 1.02 |
| Time machine | 4.41 → 1.53 | 3.71 → 1.29 | 3.05 → 1.00 |
| Trading floor | 2.02 → 1.17 | 1.70 → 1.00 | 1.40 → 1.00 |
| Journal | 7.45 → 1.45 | 5.96 → 1.22 | 4.69 → 1.00 |
| Limits | 4.61 → 1.27 | 3.52 → 1.06 | 2.80 → 1.00 |
| System | 1.67 → 1.01 | 1.39 → 1.00 | 1.16 → 1.00 |

The Journal is measured on its first tab. Every page stays under the target of two screens at 1366×768.
