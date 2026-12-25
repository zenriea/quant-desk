"""Market regimes: rising or falling, calm or volatile, by fixed rules on stored daily closes.

For the reader only. The results by regime include sealed-test results, so the analyst, the gates and
sizing must never read them (tests/test_regimes.py checks the agent package).
"""
from __future__ import annotations

import math
from functools import lru_cache

import numpy as np

from .. import clock, db, settings
from ..marketdata import store

NAMES = ("rising, calm", "rising, volatile", "falling, calm", "falling, volatile")
TREND_DAYS = 50    # rising = the close is above its average over this many days
SWING_DAYS = 20    # volatile = daily moves over this many days are larger than the past year's median
MIN_SWINGS = 60    # days of swing history needed before anything is labelled
YEAR = {"NASDAQ": 252, "CRYPTO": 365}


def _swings(closes: np.ndarray) -> np.ndarray:
    """Standard deviation of the last SWING_DAYS daily log returns, NaN until there are enough."""
    moves = np.diff(np.log(closes))
    out = np.full(len(closes), np.nan)
    for i in range(SWING_DAYS, len(closes)):
        out[i] = moves[i - SWING_DAYS:i].std()
    return out


def label_days(closes, year: int) -> list[str | None]:
    closes = np.asarray(closes, dtype=float)
    swings, out = _swings(closes), []
    for i in range(len(closes)):
        if i < max(TREND_DAYS, SWING_DAYS + MIN_SWINGS) - 1:
            out.append(None)
            continue
        usual = np.nanmedian(swings[max(0, i - year + 1):i + 1])
        out.append(("rising" if closes[i] > closes[i - TREND_DAYS + 1:i + 1].mean() else "falling")
                   + (", volatile" if swings[i] > usual else ", calm"))
    return out


@lru_cache(maxsize=4)  # slow over years of closes, and the answer changes once a day
def _labels(closes: tuple[float, ...], year: int) -> list[str | None]:
    return label_days(closes, year)


def label_at(days: np.ndarray, labels: list[str | None], ts: float) -> str | None:
    """The label known when that day began: it uses only days that had already ended."""
    i = int(np.searchsorted(days, ts // 86400, side="left")) - 1
    return labels[i] if i >= 0 else None


def by_regime(points: list[tuple[float, float]], days: np.ndarray, labels: list[str | None]) -> dict:
    """Split a growth curve [(ts, value)] into the return earned in each regime."""
    growth: dict[str, float] = {}
    seen: dict[str, set] = {}
    for (_, a), (ts, b) in zip(points, points[1:]):
        name = label_at(days, labels, ts)
        if name and a > 0:
            growth[name] = growth.get(name, 1.0) * b / a
            seen.setdefault(name, set()).add(ts // 86400)
    return {name: {"return": g - 1, "days": len(seen[name])} for name, g in growth.items()}


def markets() -> tuple[list[dict], dict]:
    """Today's label per market, and each market's labelled days."""
    rows, history = [], {}
    for venue, year in YEAR.items():
        symbol = settings.get("benchmarks")[venue]
        days, closes = store.daily_closes(symbol, clock.now())
        labels = _labels(tuple(closes.tolist()), year)
        history[venue] = days, labels
        row = {"venue": venue, "symbol": symbol, "label": labels[-1] if labels else None}
        if row["label"]:
            swings, start = _swings(closes), len(labels) - 1
            while start and labels[start - 1] == labels[-1]:
                start -= 1
            row |= {"since": int(days[start]) * 86400, "as_of": int(days[-1]) * 86400,
                    "vs_average": closes[-1] / closes[-TREND_DAYS:].mean() - 1,
                    "swing": swings[-1] * math.sqrt(year), "usual_swing": float(np.nanmedian(swings[-year:])) * math.sqrt(year)}
        rows.append(row)
    return rows, history


def report() -> dict:
    """Today's label per market, and what each traded strategy earned per label, live and in its sealed test."""
    today, history = markets()
    strategies = []
    for s in db.q("SELECT s.id, s.name, s.version, s.venue, s.status, s.probe, b.started_at, e.equity_curve FROM forward_books b "
                  "JOIN strategies s ON s.id=b.strategy_id LEFT JOIN experiments e ON e.id=s.experiment_id "
                  "ORDER BY s.status='retired', s.id DESC LIMIT 20"):
        live = [(s["started_at"], 1.0)] + [(r["ts"], 1 + r["unit_return"]) for r in db.q(
            "SELECT max(ts) ts, unit_return FROM forward_samples WHERE strategy_id=? AND unit_return IS NOT NULL "
            "GROUP BY CAST(ts/86400 AS INTEGER) ORDER BY 1", (s["id"],))]
        test = (db.loads(s["equity_curve"], {}) or {}).get("test") or {"ts": [], "v": []}
        strategies.append({"id": s["id"], "name": f"{s['name']} v{s['version']}", "venue": s["venue"], "status": s["status"],
                           "probe": bool(s["probe"]), "live": by_regime(live, *history[s["venue"]]),
                           "test": by_regime(list(zip(test["ts"], test["v"])), *history[s["venue"]])})
    return {"names": NAMES, "markets": today, "strategies": strategies}
