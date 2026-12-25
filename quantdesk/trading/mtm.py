"""Mark-to-market snapshots and benchmark tracking."""
from __future__ import annotations

from .. import clock, db, settings
from ..config import DEFAULT_SETTINGS, load_config
from ..marketdata import store
from . import ledger, risk, forward


def _bench_equity(symbol: str) -> float | None:
    key = f"bench_start:{symbol}"
    start = db.get_meta(key)
    px, _, _ = store.mark_price(symbol)
    if px is None:
        return None
    if start is None:
        db.set_meta(key, str(px))
        db.set_meta(f"bench_since:{symbol}", str(clock.now()))
        start = px
    from .corporate import benchmark_value
    return load_config().initial_capital * benchmark_value(symbol, float(start), px)


# The dashboard compares crypto exposure to Bitcoin even if research uses another benchmark.
CHART_CRYPTO = "BTC-USD"


def benchmark_names(key: str = "account"):
    """Whose value a snapshot's ``benchmark_equity`` is, by snapshot time, from the operator's change log.

    None when it changed during that snapshot's own minute: the row may hold either one. Each benchmark is scaled
    from its own first use, so values of two different ones must never be compared."""
    changes = [(0.0, DEFAULT_SETTINGS["benchmarks"][key])] + [(r["ts"], r["symbol"]) for r in db.q(
        "SELECT ts, json_extract(detail,?) symbol FROM audit_log WHERE action='settings.benchmarks' "
        "AND symbol IS NOT NULL ORDER BY id", ("$." + key,))]

    def name(ts: float) -> str | None:
        symbol = [s for t, s in changes if t <= ts][-1]
        return symbol if all(s == symbol for t, s in changes if ts < t < ts + 60) else None
    return name


def snapshot() -> dict:
    now = clock.now()
    ts = now - (now % 60)
    eb = ledger.equity_breakdown()
    b = settings.get("benchmarks")
    if eb["unpriced"] or eb["degraded"]:
        return eb
    peak, _ = risk.peak_and_day_start(now, eb["equity"])
    detail = {s: {"qty": v["qty"], "mark": v["mark"], "basis": v["basis"]} for s, v in eb["positions"].items()}
    idle = ledger.sleeve_equity(ledger.OPERATOR_SLEEVE, 0.0)
    db.ex("INSERT INTO equity_snapshots(ts, equity, cash, gross, crypto_gross, benchmark_equity, crypto_benchmark_equity, "
          "peak_equity, detail, idle_value, idle_pnl, crypto_benchmark_symbol) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) "
          "ON CONFLICT(ts) DO UPDATE SET equity=excluded.equity, "
          "cash=excluded.cash, gross=excluded.gross, crypto_gross=excluded.crypto_gross, "
          "benchmark_equity=excluded.benchmark_equity, crypto_benchmark_equity=excluded.crypto_benchmark_equity, "
          "crypto_benchmark_symbol=excluded.crypto_benchmark_symbol, peak_equity=excluded.peak_equity, detail=excluded.detail, idle_value=excluded.idle_value, idle_pnl=excluded.idle_pnl",
          (ts, eb["equity"], eb["cash"], eb["gross"], eb["crypto_gross"], _bench_equity(b["account"]),
           _bench_equity(CHART_CRYPTO), peak, db.dumps(detail), idle["invested_value"], idle["equity"], CHART_CRYPTO))
    for sleeve in db.q("SELECT id, allocation FROM strategies WHERE status IN ('active','incubating')"):
        forward.sample(sleeve["id"], sleeve["allocation"])
        ledger.mark_sleeve_peak(sleeve["id"], sleeve["allocation"])
    return eb
