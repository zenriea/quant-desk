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
COVID = (-0.28, -0.50)  # QQQ and Bitcoin, February to March 2020, close to close; before the stored prices begin


def _low_point(name: str, path: list[dict], markets: list[tuple], book: dict, lim: dict, start=None, days=None) -> dict:
    """``path`` holds each holding's price relative to today, one dict per day of the shock; ``markets`` the same
    days' (stocks, crypto) moves. Everything reported is as of the day the account was lowest."""
    values = [{k: v * step[k[0]] for k, v in book["holdings"].items()} for step in path]
    equity = [book["cash"] + sum(v.values()) for v in values]
    i = int(np.argmin(equity))
    low, held = equity[i], values[i]
    before = [book["equity"], *equity]
    symbols: dict[str, float] = {}
    for (symbol, idle), v in held.items():
        if not idle:
            symbols[symbol] = symbols.get(symbol, 0.0) + v
    size = {"daily_loss_limit_pct": max((a - b) / a if a > 0 else 0.0 for a, b in zip(before, before[1:])),
            "max_drawdown_pct": 1 - low / book["peak"],
            "max_position_pct": max(symbols.values(), default=0.0) / low if low > 0 else 0.0,
            "max_gross_pct": sum(held.values()) / low if low > 0 else 0.0,
            "max_crypto_pct": sum(v for (s, _), v in held.items() if venue_of(s) == "CRYPTO") / low if low > 0 else 0.0}
    loss = book["equity"] - low
    return {"name": name, "stocks": markets[i][0], "crypto": markets[i][1], "loss": loss, "loss_pct": loss / book["equity"], "equity": low,
            "idle_loss": sum(v - held[k] for k, v in book["holdings"].items() if k[1]),
            "limits": [k for k, v in size.items() if v >= lim[k]],
            "start": start and start * 86400, "end": days and days[i] * 86400}


def simulate(stocks: float | None = None, crypto: float | None = None, idle_share: float | None = None) -> dict:
    """The worst stored stretches, a Covid-sized fall and, when given, the reader's own numbers.
    ``idle_share`` tries another share of idle cash in QQQ without touching the setting."""
    now, lim, eb = clock.now(), settings.get("risk"), ledger.equity_breakdown()
    holdings: dict[tuple[str, bool], float] = {}
    for p in ledger.sleeve_positions():
        key = p["symbol"], p["strategy_id"] == ledger.OPERATOR_SLEEVE
        holdings[key] = holdings.get(key, 0.0) + p["qty"] * eb["positions"][p["symbol"]]["mark"]
    if idle_share is not None:
        holdings[idle_cash.SYMBOL, True] = idle_cash.target(eb["equity"], idle_share)
    peak, _ = risk.peak_and_day_start(now, eb["equity"])
    book = {"holdings": holdings, "equity": eb["equity"], "cash": eb["equity"] - sum(holdings.values()), "peak": peak}

    bench = settings.get("benchmarks")
    closes = {s: store.daily_closes(s, now) for s in {bench["NASDAQ"], bench["CRYPTO"], *(s for s, _ in holdings)}}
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

    out = []
    for venue, (market, spans) in SPANS.items():
        days, c = closes[bench[venue]]
        for span, n in spans.items():
            if len(c) <= n:
                continue
            k = int(np.argmin(c[n:] / c[:-n]))
            window = [int(d) for d in days[k:k + n + 1]]
            path = [{s: move(s, window[0], d) for s, _ in holdings} for d in window[1:]]
            out.append(_low_point(f"Worst {span} for {market}", path,
                                  [(move(bench["NASDAQ"], window[0], d) - 1, move(bench["CRYPTO"], window[0], d) - 1)
                                   for d in window[1:]], book, lim, window[0], window[1:]))
    shocks = [("Like the Covid crash", *COVID)]
    if stocks is not None or crypto is not None:
        shocks.insert(0, ("Your numbers", stocks or 0.0, crypto or 0.0))
    for name, a, b in shocks:
        path = [{s: 1 + (b if venue_of(s) == "CRYPTO" else a) for s, _ in holdings}]
        out.append(_low_point(name, path, [(a, b)], book, lim))
    return {"equity": eb["equity"], "invested": sum(holdings.values()), "idle_value": holdings.get((idle_cash.SYMBOL, True), 0.0),
            "unpriced": eb["unpriced"], "estimated": sorted(estimated), "scenarios": out}
