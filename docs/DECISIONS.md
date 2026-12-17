
## H1 — Make position state follow fills

The shared signal state distinguishes pending buys and sells from holdings. Stop and time rules use the actual fill. An explicit exit or rank loss invalidates a pending entry. A transient entry condition need not stay true. The synthetic stop and overnight regressions both failed before this change.

Full synthetic suite — 445 passed, 2 skipped, 5 warnings in 57.88s
