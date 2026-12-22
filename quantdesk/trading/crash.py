"""Crash simulator: what a shock would do to the current holdings, and which risk limits it would reach. Read-only.

Nothing is sold along the way: stop-losses, exit rules and new trades are left out.
"""
from __future__ import annotations

import numpy as np

from .. import clock, settings
from ..marketdata import store
from ..venues import venue_of
from . import idle_cash, ledger, risk

SPANS = {"NASDAQ": ("stocks", {"day": 1, "week": 5, "month": 21}), "CRYPTO": ("crypto", {"day": 1, "week": 7, "month": 30})}
CRASHES = [("Covid crash", 1_582_070_400, 1_584_921_600),   # 2020-02-19 to 2020-03-23
           ("2022 fall", 1_640_563_200, 1_672_185_600)]    # 2021-12-27 to 2022-12-28


def _low_point(name: str, path: list[dict], markets: list[tuple], book: dict, lim: dict, start=None, days=None) -> dict:
    """``path`` holds each holding's price relative to today, one dict per day of the shock; ``markets`` the same
    days' (stocks, crypto) moves. Everything reported is as of the day the account was lowest."""
    values = [{k: v * step[k[0]] for k, v in book["holdings"].items()} for step in path]
    equity = [book["cash"] + sum(v.values()) for v in values]
    i = int(np.argmin(equity))
    low, held = equity[i], values[i]
    before = [book["equity"], *equity]
    symbols: dict[str, float] = {}
    for (symbol, idle, _), v in held.items():
        if not idle:
            symbols[symbol] = symbols.get(symbol, 0.0) + abs(v)
    size = {"daily_loss_limit_pct": max((a - b) / a if a > 0 else 0.0 for a, b in zip(before, before[1:])),
            "max_drawdown_pct": 1 - low / book["peak"],
            "max_position_pct": max(symbols.values(), default=0.0) / low if low > 0 else 0.0,
            "max_gross_pct": sum(map(abs, held.values())) / low if low > 0 else 0.0,
            "max_crypto_pct": sum(v for (s, *_), v in held.items() if venue_of(s) == "CRYPTO") / low if low > 0 else 0.0}
    if any(short for *_, short in held):
        size["max_short_pct"] = -sum(v for v in held.values() if v < 0) / low if low > 0 else 0.0
    loss = book["equity"] - low
    return {"name": name, "stocks": markets[i][0], "crypto": markets[i][1], "loss": loss, "loss_pct": loss / book["equity"], "equity": low,
            "idle_loss": sum(v - held[k] for k, v in book["holdings"].items() if k[1]),
            "limits": [k for k, v in size.items() if v >= lim[k]],
            "start": start and start * 86400, "end": days and days[i] * 86400}


def simulate(stocks: float | None = None, crypto: float | None = None, idle_share: float | None = None) -> dict:
    """The worst stored stretches, two known crashes and, when given, the reader's own numbers.
    ``idle_share`` tries another share of idle cash in QQQ without touching the setting."""
    now, lim, eb = clock.now(), settings.get("risk"), ledger.equity_breakdown()
    holdings: dict[tuple[str, bool, bool], float] = {}  # symbol, idle cash?, sold short? -> signed value
    for p in ledger.sleeve_positions():
        key = p["symbol"], p["strategy_id"] == ledger.OPERATOR_SLEEVE, p["qty"] < 0
        holdings[key] = holdings.get(key, 0.0) + p["qty"] * eb["positions"][p["symbol"]]["mark"]
    if idle_share is not None:
        holdings[idle_cash.SYMBOL, True, False] = idle_cash.target(eb["equity"], idle_share)
    peak, _ = risk.peak_and_day_start(now, eb["equity"])
    book = {"holdings": holdings, "equity": eb["equity"], "cash": eb["equity"] - sum(holdings.values()), "peak": peak}

    bench = settings.get("benchmarks")
    closes = {}
    for s in {bench["NASDAQ"], bench["CRYPTO"], *(s for s, *_ in holdings)}:
        closes[s] = store.daily_closes(s, now, "1d")
        if not len(closes[s][0]):  # not downloaded yet: the shorter 15-minute history
            closes[s] = store.daily_closes(s, now)
    estimated: set[str] = set()

    def move(symbol: str, start: int, day: int) -> float:
        """Price on ``day`` relative to ``start``, from the last close known on each."""
        days, c = closes[symbol]
        if not len(days) or days[0] > start:  # not traded yet: assume it moved like its market
            market = bench[venue_of(symbol)]
            if symbol == market:
                return 1.0
            estimated.add(symbol)
            return move(market, start, day)
        return float(c[np.searchsorted(days, day, side="right") - 1] / c[np.searchsorted(days, start, side="right") - 1])

    def replay(name: str, window: list[int]) -> dict:
        path = [{s: move(s, window[0], d) for s, *_ in holdings} for d in window[1:]]
        markets = [(move(bench["NASDAQ"], window[0], d) - 1, move(bench["CRYPTO"], window[0], d) - 1) for d in window[1:]]
        return _low_point(name, path, markets, book, lim, window[0], window[1:])

    out = []
    for venue, (market, spans) in SPANS.items():
        days, c = closes[bench[venue]]
        # Shares sold short lose money when prices rise, so the market's best stretches are tested too.
        shorted = any(short and venue_of(s) == venue for s, _, short in holdings)
        for span, n in spans.items():
            if len(c) <= n:
                continue
            for word, pick in (("Worst", np.argmin), ("Best", np.argmax))[:1 + shorted]:
                k = int(pick(c[n:] / c[:-n]))
                out.append(replay(f"{word} {span} for {market}", [int(d) for d in days[k:k + n + 1]]))
    first = [closes[bench[v]][0][:1] for v in SPANS]
    for name, start, end in CRASHES:
        if all(len(f) and f[0] <= start // 86400 for f in first):
            out.append(replay(name, list(range(start // 86400, end // 86400 + 1))))
    if stocks is not None or crypto is not None:
        a, b = stocks or 0.0, crypto or 0.0
        path = [{s: 1 + (b if venue_of(s) == "CRYPTO" else a) for s, *_ in holdings}]
        out.insert(0, _low_point("Your numbers", path, [(a, b)], book, lim))
    return {"equity": eb["equity"], "invested": sum(map(abs, holdings.values())), "idle_value": holdings.get((idle_cash.SYMBOL, True, False), 0.0),
            "since": int(first[0][0]) * 86400 if len(first[0]) else None, "unpriced": eb["unpriced"], "estimated": sorted(estimated), "scenarios": out}
