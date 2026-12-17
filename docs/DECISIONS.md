
## H1 — Make position state follow fills

The shared signal state distinguishes pending buys and sells from holdings. Stop and time rules use the actual fill. An explicit exit or rank loss invalidates a pending entry. A transient entry condition need not stay true. The synthetic stop and overnight regressions both failed before this change.

Full synthetic suite — 445 passed, 2 skipped, 5 warnings in 57.88s

## H2 — Cancel invalidated pending entries atomically

Cancel pending buys inside the signal transaction and check strategy intent again before execution. Partial exits retain a durable sell intent. Startup takes a writer lock before schema changes. Version 2 reconstructs pending sides and actual holdings from orders and positions. The overnight reproduction and original schema fixture failed before the fix. Tests also exercise an interrupted upgrade and concurrent initialization.

Full synthetic suite — 448 passed, 2 skipped, 5 warnings in 58.24s
