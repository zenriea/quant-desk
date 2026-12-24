"""Earnings reports, Fed decision days and news headlines, all from free sources.

Earnings and Fed days are series the rule language can use (research/dsl.py EVENTS). They are built here,
once, for backtests and live trading alike, and hold only what was public by each bar's close.
Headlines are untrusted text: the daily review and the operator read them, no rule or gate does.
"""
from __future__ import annotations

import datetime as dt
import time
from zoneinfo import ZoneInfo

import numpy as np

from .. import clock, db
from ..config import load_config
from .base import DataError
from .http import get_json

SEC = "https://data.sec.gov/submissions"
# SEC company numbers. Funds never report earnings, and TSM files no 8-K, so both are left out.
# shortcut: typed in, because the SEC's ticker list refuses scripts. Add a line when a company joins the universe.
CIK = {"AAPL": 320193, "MSFT": 789019, "NVDA": 1045810, "AMZN": 1018724, "GOOGL": 1652044, "META": 1326801,
       "AVGO": 1730168, "TSLA": 1318605, "COST": 909832, "NFLX": 1065280, "AMD": 2488, "PEP": 77476, "ADBE": 796343,
       "CSCO": 858877, "INTC": 50863, "MU": 723125, "UBER": 1543151, "PYPL": 1633917, "CRWD": 1535527}
HISTORY_DAYS = 5 * 365      # one year more than the stock bars, so the first bar already has a last report
EARNINGS_SEC = 3 * 3600     # download interval
KNOWN_AFTER = 4 * 3600      # rules see a report this long after filing, so a download always comes first
NEWS_SEC = 3600
NEWS_DAYS = 7
NY = ZoneInfo("America/New_York")

# Second day of each scheduled meeting; the decision comes at 14:00 New York time.
# From federalreserve.gov/monetarypolicy/fomccalendars.htm, read 2026-12-24. The October 2027 meeting is left out:
# it is about long-run strategy, with no rate decision (Fed press release, 2026-11-12).
# shortcut: typed in through 2027. After the last date the Fed series are empty; add 2028 once it is published.
FED_DAYS = (
    "2022-01-26 2022-03-16 2022-05-04 2022-06-15 2022-07-27 2022-09-21 2022-11-02 2022-12-14 "
    "2023-02-01 2023-03-22 2023-05-03 2023-06-14 2023-07-26 2023-09-20 2023-11-01 2023-12-13 "
    "2024-01-31 2024-03-20 2024-05-01 2024-06-12 2024-07-31 2024-09-18 2024-11-07 2024-12-18 "
    "2025-01-29 2025-03-19 2025-05-07 2025-06-18 2025-07-30 2025-09-17 2025-10-29 2025-12-10 "
    "2026-01-28 2026-03-18 2026-04-29 2026-06-17 2026-07-29 2026-09-16 2026-10-28 2026-12-09 "
    "2027-01-27 2027-03-17 2027-04-28 2027-06-09 2027-07-28 2027-09-15 2027-11-17").split()
FED = np.array([dt.datetime.fromisoformat(d + "T14:00").replace(tzinfo=NY).timestamp()
                for d in FED_DAYS])


def series(closes: np.ndarray, symbols: list[str]) -> dict[str, np.ndarray]:
    """The event series at each bar close, shaped (bars, symbols). NaN where there is nothing to count."""
    closes = np.asarray(closes, dtype=float)
    shape = (len(closes), len(symbols))
    nxt = np.searchsorted(FED, closes, side="right")
    known = (nxt > 0) & (nxt < len(FED))
    after, before = FED[np.minimum(nxt, len(FED) - 1)], FED[np.maximum(nxt - 1, 0)]
    fed = {"days_to_fed": after - closes, "days_since_fed": closes - before}
    out = {k: np.broadcast_to(np.where(known, v / 86400, np.nan)[:, None], shape) for k, v in fed.items()}
    earnings = np.broadcast_to(np.nan, shape)
    if any(s in CIK for s in symbols):
        earnings = np.full(shape, np.nan)
        for j, s in enumerate(symbols):
            filed = np.array([r["ts"] for r in db.q("SELECT ts FROM earnings WHERE symbol=? ORDER BY ts", (s,))], dtype=float)
            i = np.searchsorted(filed + KNOWN_AFTER, closes, side="right")
            seen = i > 0
            earnings[seen, j] = (closes[seen] - filed[i[seen] - 1]) / 86400
    return {**out, "days_since_earnings": earnings}


def update_earnings(symbols: list[str]) -> None:
    """Store when each company filed its results: SEC form 8-K, item 2.02, with the SEC's own acceptance time."""
    since = dt.datetime.fromtimestamp(clock.now() - HISTORY_DAYS * 86400, dt.timezone.utc).strftime("%Y-%m-%d")
    failed, in_a_row = [], 0
    for s in symbols:
        if s not in CIK:
            continue
        try:
            filings = get_json(f"{SEC}/CIK{CIK[s]:010d}.json")["filings"]
            pages = [filings["recent"]]
            if not db.q1("SELECT 1 FROM earnings WHERE symbol=?", (s,)):  # first download: older pages too
                pages += [get_json(f"{SEC}/{f['name']}") for f in filings["files"] if f["filingTo"] >= since]
            rows = [(s, dt.datetime.fromisoformat(at.replace("Z", "+00:00")).timestamp())
                    for p in pages for form, items, at in zip(p["form"], p["items"], p["acceptanceDateTime"])
                    if form == "8-K" and "2.02" in items.split(",") and at >= since]
        except (DataError, KeyError, TypeError, ValueError, AttributeError) as e:
            failed.append(f"{s}: {e}")
            in_a_row += 1
            if in_a_row == 3:  # the SEC cannot be reached: each company can take a minute, and research waits for this thread
                break
            continue
        in_a_row = 0
        with db.tx() as conn:
            conn.executemany("INSERT OR IGNORE INTO earnings(symbol, ts) VALUES(?,?)", rows)
        time.sleep(0.2)  # the SEC allows 10 requests a second
    if failed:
        raise DataError(f"SEC filings failed for {len(failed)} companies. {failed[0]}"[:500])
    db.set_meta("earnings_ok_at", str(clock.now()))


def update_news(symbols: list[str]) -> None:
    """The newest headlines about the desk's symbols. A week is kept."""
    from .ingest import get_provider
    rows = get_provider("NASDAQ").fetch_news(symbols, int(clock.now()) - 86400)
    with db.tx() as conn:
        conn.executemany("INSERT OR REPLACE INTO news(id, ts, headline, source, url, symbols) VALUES(?,?,?,?,?,?)",
                         [(n["id"], n["ts"], n["headline"], n["source"], n["url"], db.dumps(n["symbols"])) for n in rows])
        conn.execute("DELETE FROM news WHERE ts<?", (clock.now() - NEWS_DAYS * 86400,))
    db.set_meta("news_ok_at", str(clock.now()))


def off(job: str, cfg) -> str | None:
    """Why this desk does not download a source at all: it runs on demo data, or the news has no Alpaca keys."""
    if cfg.market_data_mode == "synthetic":
        return "demo"
    return "keys" if job == "news" and not cfg.alpaca_configured else None


def source(job: str, operator: bool = False) -> dict:
    """How a download is doing. What went wrong is for the operator only."""
    r = db.q1("SELECT last_finished_at, last_status, last_error FROM jobs WHERE name=?", (job,))
    # The jobs table keeps the last run, good or bad. Databases from before the last success was kept have only that.
    ok_at = float(db.get_meta(f"{job}_ok_at") or 0) or (r["last_finished_at"] if r and not r["last_error"] else None)
    failing = bool(r and r["last_error"] and r["last_status"] in ("error", "running"))  # the error stays while a retry runs
    missed = 3 * {"earnings": EARNINGS_SEC, "news": NEWS_SEC}[job]
    out = {"off": off(job, load_config()), "ok_at": ok_at, "failing": failing, "old": bool(ok_at) and clock.now() - ok_at > missed}
    return {**out, "error": r["last_error"]} if operator and failing else out


def headlines(symbols: list[str] | None = None, days: float = NEWS_DAYS, limit: int = 10) -> list[dict]:
    rows = [db.row_dict(r, ["symbols"]) for r in
            db.q("SELECT * FROM news WHERE ts>=? ORDER BY ts DESC", (clock.now() - days * 86400,))]
    return [r for r in rows if symbols is None or set(symbols) & set(r["symbols"])][:limit]


def news() -> dict:
    """For the operator's Market tab: the headlines and how their download is doing."""
    return {"items": headlines(), "source": source("news", operator=True)}


def calendar(operator: bool = False) -> dict:
    """For the Market tab: the Fed decisions around now, the latest earnings reports and how both downloads are doing."""
    now = clock.now()
    i = int(np.searchsorted(FED, now, side="right"))
    ahead = FED[i:].tolist()
    days = (dt.datetime.fromtimestamp(ahead[0], NY).date() - dt.datetime.fromtimestamp(now, NY).date()).days if ahead else None
    return {"now": now, "fed_next": ahead[0] if ahead else None, "fed_in_days": days, "fed_last": FED[i - 1] if i else None,
            "fed_after": ahead[1:4], "fed_end": FED[-1],
            "earnings": [dict(r) for r in db.q("SELECT symbol, max(ts) AS ts FROM earnings WHERE ts<=? GROUP BY symbol "
                                               "ORDER BY 2 DESC LIMIT 6", (now,))],
            "sources": {job: source(job, operator) for job in ("earnings", "news")}}
