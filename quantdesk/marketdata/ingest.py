"""Market-data ingestion with outage handling. Returns state *transitions* so the journal
reports "data went stale"/"data recovered" once, not every poll."""
from __future__ import annotations

import logging
import time

from .. import clock, db
from ..config import load_config
from ..venues import VENUES, in_regular_session, venue_of
from . import store
from .base import DataError, Provider
from .freshness import bar_closed, bars_current

log = logging.getLogger(__name__)

# 15-minute bars. The sealed test is the last ~25% of history, and the deflated-PSR gate's power grows
# with the test window's CALENDAR length (Sharpe x sqrt(years)), not its bar count. One year of crypto
# left a ~3-month test that needed an annual Sharpe of ~2.5 to clear 20 trials; three years of crypto
# (~105k bars) and four years of stock sessions (~26k bars) give ~9-month and ~1-year tests.
# Installs with shorter history extend backwards one symbol per tick (_extend_history).
BACKFILL_DAYS = {"CRYPTO": 3 * 365, "NASDAQ": 4 * 365}
EXTEND_TOLERANCE = 7 * 86400  # history starting within a week of the target counts as complete
OVERLAP_SECONDS = {"CRYPTO": 3 * 3600, "NASDAQ": 4 * 86400}  # re-fetch recent stored bars to detect re-adjustment
BACKFILL_BUDGET_SEC = 120  # first downloads per call; the rest resume next tick so quotes/fills keep flowing
REFRESH_BUDGET_SEC = 6  # re-adjusted history per call, shared by all symbols; a stock's 4 years take 65-90 pages
EXTEND_BUDGET_SEC = 30  # history extension per call; it resumes from the oldest stored bar next tick
EXTEND_CHUNK_DAYS = 30  # one extension request span (~10 Coinbase pages of 15-minute bars)
ADJUST_TOLERANCE = 0.003  # >0.3% change in an already-stored close = provider re-adjusted history
_providers: dict[str, Provider] = {}
_backoff: dict[str, tuple[float, float]] = {}  # key -> (retry_at, current_delay)


def _usable(venue: str, bars: list, now: float) -> list:
    """Closed, valid bars only; for equities also only regular-session bars (Alpaca returns pre/post-market).

    An invalid bar is dropped on its own. Rejecting the whole download instead would refetch
    the same bad bar on every refresh and leave the symbol stale for good."""
    bad = [b for b in bars if not store.valid_bar(b)]
    if bad:
        log.warning("dropped %d invalid %s bar(s), first at ts=%s", len(bad), venue, bad[0].ts)
        bars = [b for b in bars if store.valid_bar(b)]
    bars = [b for b in bars if bar_closed(venue, b.ts, now)]
    if venue == "NASDAQ" and bars:
        keep = in_regular_session([b.ts for b in bars], VENUES[venue].bar_seconds)
        bars = [b for b, k in zip(bars, keep) if k]
    return bars


def _blocked(key: str) -> bool:
    b = _backoff.get(key)
    return bool(b and clock.now() < b[0])


def _fail(key: str) -> None:
    """Circuit breaker: back off 30s, 60s, ... up to 15 minutes after provider failures."""
    delay = min((_backoff.get(key, (0, 15))[1]) * 2, 900)
    _backoff[key] = (clock.now() + delay, delay)


def _ok(key: str) -> None:
    _backoff.pop(key, None)


def get_provider(venue: str) -> Provider:
    if venue in _providers:
        return _providers[venue]
    cfg = load_config()
    if cfg.market_data_mode == "synthetic":
        from .synthetic import SyntheticProvider
        p: Provider = SyntheticProvider(venue)
    elif venue == "CRYPTO":
        from .coinbase import CoinbaseProvider
        p = CoinbaseProvider()
    elif venue == "NASDAQ":
        from .alpaca import AlpacaProvider
        p = AlpacaProvider(cfg.alpaca_key_id, cfg.alpaca_secret_key, cfg.alpaca_feed, cfg.alpaca_hist_feed)
    else:
        raise DataError(f"unknown venue {venue}")
    _providers[venue] = p
    return p


def set_provider(venue: str, provider: Provider | None) -> None:
    """Tests / demo wiring."""
    if provider is None:
        _providers.pop(venue, None)
    else:
        _providers[venue] = provider


def ingest_bars(venue: str, symbols: list[str]) -> list[dict]:
    """Fetch new closed bars. Returns transition events."""
    events = []
    tf = VENUES[venue].timeframe
    step = VENUES[venue].bar_seconds
    now = clock.now()
    try:
        provider = get_provider(venue)
    except DataError as e:
        for s in symbols:
            if store.set_status(f"bars:{s}", False, str(e)):
                events.append({"key": f"bars:{s}", "ok": False, "error": str(e), "symbol": s})
        return events
    paged = hasattr(provider, "history_page")
    starts = {}
    fetch_from = {}
    new = set()
    for s in symbols:
        last = store.last_bar_ts(s, tf)
        if last is None:
            new.add(s)
        starts[s] = (last + step) if last is not None else int(now - BACKFILL_DAYS[venue] * 86400)
        fetch_from[s] = (last - OVERLAP_SECONDS[venue]) if last is not None else starts[s]
        if paged:
            low = int(now - (8 if venue == "NASDAQ" else 2)*86400)
            if last and last + step < low and not db.get_meta(f"repair:{s}:{tf}"):
                db.set_meta(f"repair:{s}:{tf}",db.dumps(dict(start=last+step,end=low,token=None)))
            fetch_from[s] = max(low,fetch_from[s])
    groups: dict[int, list[str]] = {}
    for s, st in fetch_from.items():
        if s not in new:
            groups.setdefault(st, []).append(s)
    # One request per symbol for crypto and for every first download; batched per start for
    # NASDAQ updates (a multi-symbol full backfill runs to thousands of pages)
    batches = [[s] for s in symbols if venue == "CRYPTO" or s in new] + \
        ([] if venue == "CRYPTO" else list(groups.values()))
    if paged:
        priority = {s: i for i,s in enumerate(symbols)}
        batches.sort(key=lambda batch: min(priority[s] for s in batch))
    if _blocked(f"bars:{venue}"):
        return events
    began = time.monotonic()
    refresh_stop = None
    for batch in batches:
        if batch[0] in new and time.monotonic() - began > (6 if paged else BACKFILL_BUDGET_SEC):
            continue
        st = min(fetch_from[s] for s in batch)
        try:
            if st < now:
                data = provider.fetch_bars(batch, tf, st, int(now))
            else:
                data = {s: [] for s in batch}
            _ok(f"bars:{venue}")
        except DataError as e:
            _fail(f"bars:{venue}")
            for s in batch:
                if store.set_status(f"bars:{s}", False, str(e)):
                    events.append({"key": f"bars:{s}", "ok": False, "error": str(e), "symbol": s})
            continue
        for s in batch:
            try:
                fresh = _usable(venue, data.get(s, []), now)
                staging = db.loads(db.get_meta(f"refresh:{s}:{tf}"))
                adj = staging["ratio"] if staging else _detect_readjustment(s, tf, fresh)
                if adj is not None:
                    refresh_stop = refresh_stop or time.monotonic() + REFRESH_BUDGET_SEC
                    adjusted = _handle_readjustment(provider, venue, s, tf, adj, now, refresh_stop)
                    failed = any(not e["ok"] for e in adjusted)
                    changed = failed and store.set_status(f"bars:{s}", False, adjusted[0]["error"])
                    # A refresh still in progress is a data status, reported once; finished adjustments carry a kind.
                    events += [e for e in adjusted if changed or e.get("kind")]
                    if failed:
                        continue
                else:
                    store.upsert_bars(s, tf, [b for b in fresh if b.ts >= fetch_from[s]])
            except DataError as e:
                if store.set_status(f"bars:{s}", False, str(e)):
                    events.append({"key": f"bars:{s}", "ok": False, "error": str(e), "symbol": s})
                continue
            last = store.last_bar_ts(s, tf)
            ok = bars_current(venue, last, now, tolerance_bars=2)
            err = None if ok else f"latest stored {tf} bar for {s} is older than expected"
            if store.set_status(f"bars:{s}", ok, err):
                events.append({"key": f"bars:{s}", "ok": ok, "error": err, "symbol": s})
    if paged:
        history_step(provider, venue, symbols, now)
    else:
        _extend_history(provider, venue, symbols, tf, now)
    return events


def history_pending(venue: str, symbols: list[str]) -> bool:
    """True while some symbol's history is still downloading: never fetched yet (unless its
    download already failed - a dead symbol must not block forever), or not yet extended to
    BACKFILL_DAYS."""
    tf = VENUES[venue].timeframe
    days = str(BACKFILL_DAYS[venue])
    for s in symbols:
        if store.last_bar_ts(s, tf) is None:
            st = db.q1("SELECT ok FROM data_status WHERE key=?", (f"bars:{s}",))
            if st is None or st["ok"]:
                return True
        elif db.get_meta(f"history_extended:{s}:{tf}") != days or db.get_meta(f"repair:{s}:{tf}") or db.get_meta(f"refresh:{s}:{tf}"):
            return True
    return False


def history_step(provider, venue, symbols, now, pages=12):
    """Commit each bounded page and its exact continuation in one transaction."""
    tf = VENUES[venue].timeframe
    days = str(BACKFILL_DAYS[venue])
    key = f"history_next:{venue}"
    index = int(db.get_meta(key) or 0)
    stop = time.monotonic() + 6
    for _ in range(pages):
        if time.monotonic() >= stop:
            break
        for _ in symbols:
            symbol = symbols[index % len(symbols)]
            index += 1
            done = f"history_extended:{symbol}:{tf}"
            repair = f"repair:{symbol}:{tf}"
            if not db.get_meta(f"refresh:{symbol}:{tf}") and (db.get_meta(repair) or db.get_meta(done) != days):
                break
        else:
            return
        db.set_meta(key, str(index))
        recovering = bool(db.get_meta(repair))
        cursor = repair if recovering else f"history_cursor:{symbol}:{tf}"
        work = db.loads(db.get_meta(cursor))
        if not work:
            first = db.q1("SELECT MIN(ts) t FROM bars WHERE symbol=? AND timeframe=?", (symbol,tf))["t"]
            if first is None:
                continue
            work = dict(start=int(now)-int(days)*86400, end=first, token=None)
            if first <= work["start"] + EXTEND_TOLERANCE:
                db.set_meta(done,days)
                continue
        try:
            bars, token = provider.history_page(symbol,tf,work["start"],work["end"],work["token"])
            if token and token == work["token"]:
                raise DataError("Repeated history page token")
            bars = _usable(venue, [b for b in bars if work["start"] <= b.ts < work["end"]],now)
            with db.tx():
                store.upsert_bars(symbol,tf,bars)
                if token:
                    work["token"] = token
                    db.set_meta(cursor,db.dumps(work))
                else:
                    db.set_meta(cursor,"")
                    if not recovering:
                        db.set_meta(done,days)
        except DataError as exc:
            log.warning("Retrying %s history page later: %s", symbol, exc)
            return
        if venue == "NASDAQ":
            time.sleep(.35)


def _extend_history(provider: Provider, venue: str, symbols: list[str], tf: str, now: float) -> None:
    """Fetch older bars when stored history is shorter than BACKFILL_DAYS (e.g. an install made
    when the backfill was shorter). At most one symbol per call, and each symbol only once per
    target length, so the market loop stays responsive and young listings are not re-fetched."""
    days = BACKFILL_DAYS[venue]
    target = int(now - days * 86400)
    for s in symbols:
        key = f"history_extended:{s}:{tf}"
        if db.get_meta(key) == str(days):
            continue
        r = db.q1("SELECT MIN(ts) t FROM bars WHERE symbol=? AND timeframe=?", (s, tf))
        first = r["t"] if r else None
        if first is None:
            continue  # nothing stored yet: the regular backfill handles it
        if first > target + EXTEND_TOLERANCE:
            # Newest chunk first, saved as it arrives, within a time budget: a long extension (years of
            # crypto) resumes from the stored MIN(ts) on later ticks instead of blocking or restarting.
            began = time.monotonic()
            while first > target + EXTEND_TOLERANCE:
                if time.monotonic() - began > EXTEND_BUDGET_SEC:
                    return  # resume on a later tick
                lo = max(target, int(first) - EXTEND_CHUNK_DAYS * 86400)
                try:
                    data = provider.fetch_bars([s], tf, lo, int(first))
                except DataError as e:
                    log.warning("history extension for %s failed: %s", s, e)
                    return  # try again on a later tick; chunks already saved are kept
                older = [b for b in _usable(venue, data.get(s, []), now) if b.ts < first]
                if not older:
                    break  # nothing older: the listing (or the provider's history) starts here
                store.upsert_bars(s, tf, older)
                first = min(b.ts for b in older)
            db.set_meta(key, str(days))
            log.info("extended %s %s history back to %s days", s, tf, days)
            return
        db.set_meta(key, str(days))


def _detect_readjustment(symbol: str, tf: str, fresh: list) -> float | None:
    """Compare freshly fetched bars with the copies already stored. Returns the median
    ratio stored/fresh if history was re-adjusted (split or dividend), else None."""
    stored = store.stored_closes(symbol, tf, [b.ts for b in fresh])
    ratios = [stored[b.ts] / b.close for b in fresh if b.ts in stored and b.close > 0]
    if not ratios:
        return None
    ratios.sort()
    r = ratios[len(ratios) // 2]
    # Consistent small shifts are often dividends. Ignore isolated corrections.
    if len(ratios) >= 3 and abs(r-1) > .00005 and sum(abs(x-r) < .00005 for x in ratios) >= len(ratios)*.8:
        return r
    return r if abs(r - 1) > ADJUST_TOLERANCE else None


def _handle_readjustment(provider, venue, symbol, tf, ratio, now, stop=0.) -> list[dict]:
    """The provider changed already-stored history: replace it wholesale, and if the ratio
    is a stock split, adjust live positions so share counts match the new price basis."""
    if hasattr(provider, "history_page"):
        return _refresh_page(provider, venue, symbol, tf, ratio, now, stop)
    try:
        full = provider.fetch_bars([symbol], tf, int(now - BACKFILL_DAYS[venue] * 86400), int(now)).get(symbol, [])
    except DataError as e:
        return [{"key": f"bars:{symbol}", "ok": False, "symbol": symbol,
                 "error": f"history was re-adjusted but the full re-download failed: {e}"}]
    full = _usable(venue, full, now)
    if not full:
        return [{"key": f"bars:{symbol}", "ok": False, "symbol": symbol,
                 "error": "history was re-adjusted but the replacement contained no closed bars"}]
    from ..trading import corporate
    # A crash must not commit the new price basis without the matching share adjustment.
    with db.tx():
        store.replace_bars(symbol, tf, full)
        return [corporate.on_history_readjusted(symbol, venue, ratio, len(full))]


def _refresh_page(provider, venue, symbol, tf, ratio, now, stop=0.):
    """Stage replacement pages until ``stop`` (always at least one), then swap the whole history in at once."""
    from ..trading import corporate
    key = f"refresh:{symbol}:{tf}"
    stage = tf + "-refresh"
    work = db.loads(db.get_meta(key))
    if not work:
        work = dict(start=int(now - BACKFILL_DAYS[venue]*86400),
                    end=int(now)-(960 if venue=="NASDAQ" else 0), ratio=ratio, token=None)
        db.set_meta(key,db.dumps(work))
    while True:
        bars, token = provider.history_page(symbol, tf, work["start"], work["end"], work["token"])
        if token and token == work["token"]:
            raise DataError("Repeated adjustment token")
        bars = _usable(venue, bars, work["end"] + (960 if venue=="NASDAQ" else 0))
        if not token:
            break
        with db.tx():
            store.upsert_bars(symbol, stage, bars)
            work["token"] = token
            db.set_meta(key, db.dumps(work))
        if venue == "NASDAQ":
            time.sleep(.35)  # free plan: 200 requests/minute
        if time.monotonic() >= stop:
            return [dict(key=f"bars:{symbol}", symbol=symbol, ok=False, error="Refreshing adjusted history")]
    with db.tx():
        store.upsert_bars(symbol, stage, bars)
        n = db.q1("SELECT COUNT(*) n FROM bars WHERE symbol=? AND timeframe=?", (symbol,stage))["n"]
        if not n:
            raise DataError("No adjusted history available")
        if venue == "NASDAQ" and abs(work["ratio"] - 1) > corporate.SPLIT_THRESHOLD:
            # The last old-basis session bounds when the split could have
            # occurred. US regular sessions never cross UTC midnight.
            changed = db.q1("""
                SELECT max(old.ts) FROM bars old JOIN bars new USING(symbol, ts)
                WHERE old.symbol=? AND old.timeframe=? AND new.timeframe=?
                  AND abs(old.close / new.close - 1) > ?
            """, (symbol, tf, stage, corporate.SPLIT_THRESHOLD))[0]
            cutoff = (changed // 86400 + 1) * 86400 if changed is not None else 0
            if db.q1("SELECT 1 FROM fills WHERE symbol=? AND ts>=?", (symbol, cutoff)):
                corporate.quarantine(symbol, "Possible split with intervening trades. Reconcile quantities before resuming.")
        db.ex("DELETE FROM bars WHERE symbol=? AND timeframe=?", (symbol,tf))
        db.ex("UPDATE bars SET timeframe=? WHERE symbol=? AND timeframe=?", (tf,symbol,stage))
        db.set_meta(key, "")
        db.set_meta(f"history_cursor:{symbol}:{tf}", "")
        db.set_meta(f"history_extended:{symbol}:{tf}", str(BACKFILL_DAYS[venue]))
        return [corporate.on_history_readjusted(symbol, venue, work["ratio"], n)]


DAILY_SINCE = 1_451_606_400  # 2016-01-01, where Alpaca's free history starts


def ingest_daily(symbol: str) -> None:
    """Replace a symbol's daily bars since 2016. Only the crash test reads them (timeframe '1d'), so research
    and its sealed tests keep the BACKFILL_DAYS window. The whole series is fetched each time: ratios between
    days are only right when every price has the same split and dividend adjustment."""
    now = int(clock.now())
    bars = get_provider(venue_of(symbol)).fetch_bars([symbol], "1d", DAILY_SINCE, now).get(symbol, [])
    bars = [b for b in bars if store.valid_bar(b) and b.ts // 86400 < now // 86400]
    if not bars:
        raise DataError(f"no daily history returned for {symbol}")
    store.replace_bars(symbol, "1d", bars)


def ingest_quotes(venue: str, symbols: list[str]) -> list[dict]:
    events = []
    if _blocked(f"quotes:{venue}"):
        return events
    try:
        provider = get_provider(venue)
        quotes = provider.fetch_quotes(symbols)
        err = None
        _ok(f"quotes:{venue}")
    except DataError as e:
        quotes, err = {}, str(e)
        _fail(f"quotes:{venue}")
    for s in symbols:
        q = quotes.get(s)
        symbol_error = err
        if q is not None:
            try:
                store.save_quote(venue, q)
                ok = True
            except DataError as invalid:
                ok, symbol_error = False, str(invalid)
        else:
            ok = False
        e = None if ok else (symbol_error or f"no quote returned for {s}")
        if store.set_status(f"quote:{s}", ok, e):
            events.append({"key": f"quote:{s}", "ok": ok, "error": e, "symbol": s})
    return events


DIVIDEND_LOOKBACK_DAYS = 30


def ingest_dividends(now: float | None = None) -> list[dict]:
    """Fetch cash dividends for stocks any sleeve held recently and credit those now ex.

    Looks back 30 days, or to just before the last successful check if that is older (worker
    downtime), but never before the paper account started."""
    import datetime as dt
    from ..trading import corporate
    now = clock.now() if now is None else now
    started = float(db.get_meta("account_started_at") or now)
    last_ok = float(db.get_meta("dividends_checked_at") or now)
    since = max(started, min(now - DIVIDEND_LOOKBACK_DAYS * 86400, last_ok - 2 * 86400))
    syms = [r["symbol"] for r in db.q("SELECT DISTINCT symbol FROM positions WHERE venue='NASDAQ' "
                                      "AND (ABS(qty) > 1e-12 OR updated_at >= ?) ORDER BY symbol", (since,))]
    from .. import settings
    benchmark = settings.get("benchmarks")["account"]
    if db.get_meta(f"bench_start:{benchmark}") and benchmark not in syms and "-" not in benchmark:
        syms.append(benchmark)
    if not syms:
        db.set_meta("dividends_checked_at", str(now))
        return []
    day = lambda t: dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y-%m-%d")  # noqa: E731
    try:
        provider = get_provider("NASDAQ")
        if hasattr(provider, "fetch_splits"):
            for split in sorted(provider.fetch_splits(syms, day(since), day(now)), key=lambda s: s.ex_date):
                corporate.reconcile_split(split)
        divs = provider.fetch_cash_dividends(syms, day(since), day(now))
    except DataError as e:
        log.warning("dividend check failed: %s", e)
        return [{"ok": False, "error": str(e)}]
    out = []
    for d in sorted(divs, key=lambda d: (d.ex_date, d.symbol)):
        if d.symbol in syms:
            r = corporate.apply_dividend(d)
            if r:
                out.append(r)
    db.set_meta("dividends_checked_at", str(now))
    return out
