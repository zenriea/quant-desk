"""Bar/quote storage and data-health tracking."""
from __future__ import annotations

import math

import numpy as np

from .. import clock, db
from ..venues import VENUES, venue_of
from .base import Bar, DataError, Quote


def valid_bar(b: Bar) -> bool:
    """Finite positive prices, high/low bracketing open/close, nonnegative volume, int timestamp."""
    prices = (b.open, b.high, b.low, b.close)
    return (all(math.isfinite(v) and v > 0 for v in prices)
            and math.isfinite(b.volume) and b.volume >= 0
            and b.low <= min(b.open, b.close) and b.high >= max(b.open, b.close)
            and isinstance(b.ts, int) and not isinstance(b.ts, bool) and b.ts > 0)


def _validate_bars(bars: list[Bar]) -> None:
    if not all(valid_bar(b) for b in bars):
        raise DataError("invalid OHLCV bar: require finite positive prices, valid range, volume and timestamp")


def upsert_bars(symbol: str, timeframe: str, bars: list[Bar]) -> int:
    if not bars:
        return 0
    _validate_bars(bars)
    with db.tx() as conn:
        conn.executemany(
            "INSERT INTO bars(symbol, timeframe, ts, open, high, low, close, volume) VALUES(?,?,?,?,?,?,?,?) "
            "ON CONFLICT(symbol, timeframe, ts) DO UPDATE SET open=excluded.open, high=excluded.high, "
            "low=excluded.low, close=excluded.close, volume=excluded.volume",
            [(symbol, timeframe, b.ts, b.open, b.high, b.low, b.close, b.volume) for b in bars])
    return len(bars)


def replace_bars(symbol: str, timeframe: str, bars: list[Bar]) -> int:
    """Atomically replace a symbol's stored history (used when the provider re-adjusts it)."""
    _validate_bars(bars)
    with db.tx() as conn:
        conn.execute("DELETE FROM bars WHERE symbol=? AND timeframe=?", (symbol, timeframe))
        conn.executemany(
            "INSERT INTO bars(symbol, timeframe, ts, open, high, low, close, volume) VALUES(?,?,?,?,?,?,?,?)",
            [(symbol, timeframe, b.ts, b.open, b.high, b.low, b.close, b.volume) for b in bars])
    return len(bars)


def stored_closes(symbol: str, timeframe: str, ts_list: list[int]) -> dict[int, float]:
    if not ts_list:
        return {}
    # a range query: an IN list of every timestamp exceeds SQLite's parameter limit on a full backfill
    want = set(ts_list)
    rows = db.q("SELECT ts, close FROM bars WHERE symbol=? AND timeframe=? AND ts BETWEEN ? AND ?",
                (symbol, timeframe, min(want), max(want)))
    return {r["ts"]: r["close"] for r in rows if r["ts"] in want}


def last_bar_ts(symbol: str, timeframe: str) -> int | None:
    r = db.q1("SELECT MAX(ts) AS t FROM bars WHERE symbol=? AND timeframe=?", (symbol, timeframe))
    return r["t"] if r and r["t"] is not None else None


def load_bars(symbol: str, timeframe: str, start: int | None = None, end: int | None = None,
              limit: int | None = None) -> dict[str, np.ndarray]:
    """Bars with ts in [start, end] (inclusive), oldest first."""
    sql = "SELECT ts, open, high, low, close, volume FROM bars WHERE symbol=? AND timeframe=?"
    params: list = [symbol, timeframe]
    if start is not None:
        sql += " AND ts>=?"
        params.append(start)
    if end is not None:
        sql += " AND ts<=?"
        params.append(end)
    if limit:
        sql = f"SELECT * FROM ({sql} ORDER BY ts DESC LIMIT {int(limit)}) ORDER BY ts"
    else:
        sql += " ORDER BY ts"
    rows = db.connect().execute(sql, params)
    arr = np.fromiter((tuple(row) for row in rows), dtype=(float, 6))
    return {"ts": arr[:, 0].astype(np.int64), "open": arr[:, 1], "high": arr[:, 2],
            "low": arr[:, 3], "close": arr[:, 4], "volume": arr[:, 5]}


def daily_closes(symbol: str, now: float) -> tuple[np.ndarray, np.ndarray]:
    """(UTC day numbers, last stored close of each) for days that have ended. A US session never spans two UTC days."""
    rows = db.q("SELECT ts/86400 AS day, max(ts), close FROM bars WHERE symbol=? AND timeframe=? AND ts<? "
                "GROUP BY 1 ORDER BY 1", (symbol, VENUES[venue_of(symbol)].timeframe, int(now // 86400) * 86400))
    return np.array([r["day"] for r in rows], dtype=np.int64), np.array([r["close"] for r in rows], dtype=float)


def load_panel(symbols: list[str], timeframe: str, start: int | None = None,
               end: int | None = None) -> dict:
    """Aligned panel: common timestamp index; missing values are NaN (never forward-filled
    into the future - only carried from the past)."""
    data = {s: load_bars(s, timeframe, start, end) for s in symbols}
    idx = np.empty(0, dtype=np.int64)
    for d in data.values():
        if not np.array_equal(idx, d["ts"]):
            idx = np.union1d(idx, d["ts"])
    rows = {s: np.searchsorted(idx, d["ts"]) for s, d in data.items()}
    panel = {"ts": idx, "symbols": list(symbols)}
    for field in ("open", "high", "low", "close", "volume"):
        m = np.full((len(idx), len(symbols)), np.nan)
        for j, s in enumerate(symbols):
            m[rows[s], j] = data[s][field]
        panel[field] = m
    return panel


def save_quote(venue: str, q: Quote) -> None:
    values = (q.bid, q.ask, q.bid_size, q.ask_size, q.last)
    if (not math.isfinite(q.ts) or q.ts <= 0 or q.ts > clock.now() + 5
            or any(v is not None and (not math.isfinite(v) or v < 0) for v in values)
            or (q.last_ts is not None and (not math.isfinite(q.last_ts) or q.last_ts > clock.now() + 5 or q.last_ts <= 0))):
        raise DataError("invalid quote: require finite nonnegative values and nonfuture timestamps")
    from .. import settings, venues
    if venues.is_open(venue, clock.now()):
        mark = _quote_mark(vars(q), clock.now(), settings.get("risk"))
        if mark:
            db.set_meta(f"trusted_mark:{q.symbol}", db.dumps(mark))
    db.ex("INSERT INTO quotes(symbol, venue, ts, bid, ask, bid_size, ask_size, last, last_ts, source, received_at) "
          "VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(symbol) DO UPDATE SET venue=excluded.venue, ts=excluded.ts, "
          "bid=excluded.bid, ask=excluded.ask, bid_size=excluded.bid_size, ask_size=excluded.ask_size, "
          "last=excluded.last, last_ts=excluded.last_ts, source=excluded.source, received_at=excluded.received_at",
          (q.symbol, venue, q.ts, q.bid, q.ask, q.bid_size, q.ask_size, q.last, q.last_ts, q.source, clock.now()))


def get_quote(symbol: str) -> dict | None:
    return db.row_dict(db.q1("SELECT * FROM quotes WHERE symbol=?", (symbol,)))


def _quote_mark(q, now, limits):
    if not q:
        return None
    max_age = limits["max_quote_age_sec"]
    bid, ask = q["bid"], q["ask"]
    if bid and ask and ask >= bid > 0 and 0 <= now - q["ts"] <= max_age:
        mid = (bid + ask) / 2
        if (ask - bid) * 10000 <= mid * limits["max_spread_bps"]:
            return mid, q["ts"], "quote_mid"
    if q["last"] and q["last_ts"] and 0 <= now - q["last_ts"] <= min(max_age, 60):
        return q["last"], q["last_ts"], "last_trade"
    return None


def mark_price(symbol: str) -> tuple[float | None, float | None, str]:
    """A mark can value a position without being eligible for a fill."""
    from .. import settings, venues
    from .freshness import published_cutoff, bars_current
    # A dividend re-adjustment refresh keeps the old bars in place, so the symbol stays priced:
    # unpricing it would stop account snapshots, risk monitoring and every new buy until the refresh ends.
    if db.get_meta(f"basis_hold:{symbol}"):
        return None, None, "basis_hold"
    now = clock.now()
    venue = venue_of(symbol)
    v = VENUES[venue]
    if venue == "NASDAQ":
        from ..trading.corporate import SPLIT_THRESHOLD
        refresh = db.loads(db.get_meta(f"refresh:{symbol}:{v.timeframe}"))
        if refresh and abs(refresh["ratio"] - 1) > SPLIT_THRESHOLD:
            # Quotes can already be post-split while quantities are pre-split.
            return None, None, "split_refresh"
    if venues.is_open(venue, now):
        mark = _quote_mark(get_quote(symbol), now, settings.get("risk"))
        if mark:
            return mark
    bar = db.q1("SELECT ts, close FROM bars WHERE symbol=? AND timeframe=? AND ts<=? ORDER BY ts DESC LIMIT 1",
                (symbol, v.timeframe, published_cutoff(venue, now)))
    if bar:
        basis = "bar_close" if bars_current(venue, bar["ts"], now, 2) else "degraded_bar"
        return bar["close"], bar["ts"] + v.bar_seconds, basis
    cached = db.loads(db.get_meta(f"trusted_mark:{symbol}"))
    if cached and 0 <= now - cached[1] <= 7 * 86400:
        return cached[0], cached[1], "degraded_quote"
    return None, None, "none"


def set_status(key: str, ok: bool, error: str | None = None) -> bool:
    """Record data health. Returns True when the ok/not-ok state CHANGED (used to journal
    transitions once instead of spamming)."""
    now = clock.now()
    prev = db.q1("SELECT ok FROM data_status WHERE key=?", (key,))
    changed = prev is None and not ok or (prev is not None and bool(prev["ok"]) != ok)
    if ok:
        db.ex("INSERT INTO data_status(key, ok, last_ok_at, last_error, changed_at) VALUES(?,1,?,NULL,?) "
              "ON CONFLICT(key) DO UPDATE SET ok=1, last_ok_at=excluded.last_ok_at, last_error=NULL, "
              "changed_at=CASE WHEN data_status.ok=0 THEN excluded.changed_at ELSE data_status.changed_at END",
              (key, now, now))
    else:
        db.ex("INSERT INTO data_status(key, ok, last_ok_at, last_error, changed_at) VALUES(?,0,NULL,?,?) "
              "ON CONFLICT(key) DO UPDATE SET ok=0, last_error=excluded.last_error, "
              "changed_at=CASE WHEN data_status.ok=1 THEN excluded.changed_at ELSE data_status.changed_at END",
              (key, error, now))
    return changed


def status_all() -> list[dict]:
    return [dict(r) for r in db.q("SELECT * FROM data_status ORDER BY key")]
