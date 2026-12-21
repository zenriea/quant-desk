from fractions import Fraction

import pytest

from conftest import NASDAQ_OPEN_TS, make_strategy


class AdjustingProvider:
    """Mimics Alpaca: returns full adjusted history; ``factor`` divides all past prices."""
    name = "fake"
    venue = "NASDAQ"
    synthetic = False

    def __init__(self, sessions_ts, base=400.0):
        self.ts = sessions_ts
        self.base = base
        self.factor = 1.0
        self.upto = len(sessions_ts) - 1  # newest session index currently published

    def fetch_bars(self, symbols, timeframe, start, end):
        from quantdesk.marketdata.base import Bar
        out = {}
        for s in symbols:
            bars = []
            for i, t in enumerate(self.ts[: self.upto + 1]):
                if start <= t <= end:
                    c = (self.base + i * 0.1) / self.factor
                    bars.append(Bar(t, c, c * 1.01, c * 0.99, c, 1e7 * self.factor))
            out[s] = bars
        return out

    def fetch_quotes(self, symbols):
        return {}


def _sessions(n=60):
    """The last n regular-session 15-minute bar timestamps."""
    from quantdesk.marketdata.freshness import expected_last_bar
    from quantdesk.venues import in_regular_session
    last = expected_last_bar("NASDAQ", NASDAQ_OPEN_TS)
    cand = list(range(last - 10 * 86400, last + 1, 900))
    return [t for t, k in zip(cand, in_regular_session(cand, 900)) if k][-n:]


def _hold(sid, symbol, qty, price):
    from quantdesk import clock, db
    from quantdesk.trading import ledger
    oid = db.ex("INSERT INTO orders(client_order_id, strategy_id, symbol, venue, side, qty, status, reason, rationale, origin, created_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?)", (f"h{qty}{price}", sid, symbol, "NASDAQ", "buy", qty, "submitted", "t", "t",
                                                  "agent", clock.now()))
    ledger.apply_fill(dict(db.q1("SELECT * FROM orders WHERE id=?", (oid,))), qty, price, 0.0, {})
    db.ex("INSERT INTO strategy_state(strategy_id, symbol, in_position, entry_price) VALUES(?,?,1,?)", (sid, symbol, price))


def _setup(env):
    from quantdesk.marketdata import ingest
    ts = _sessions()
    prov = AdjustingProvider(ts)
    prov.upto = len(ts) - 2          # yesterday's bar not published yet
    ingest.set_provider("NASDAQ", prov)
    ingest._backoff.clear()
    ingest.ingest_bars("NASDAQ", ["AAPL"])
    return prov, ts


def test_snap_split_ratio():
    from quantdesk.trading.corporate import snap_split_ratio
    assert snap_split_ratio(4.0) == 4
    assert snap_split_ratio(1.5004) == Fraction(3, 2)
    assert snap_split_ratio(0.1) == Fraction(1, 10)
    assert snap_split_ratio(10.02) == 10
    assert snap_split_ratio(1.004) is None
    assert snap_split_ratio(1.37) is None


def test_split_rewrites_history_and_adjusts_positions(env):
    from quantdesk import db
    from quantdesk.marketdata import ingest, store
    from quantdesk.trading import ledger
    prov, ts = _setup(env)
    sid = make_strategy()
    _hold(sid, "AAPL", 10, 405.0)
    before = ledger.sleeve_positions(sid)[0]
    prov.factor = 4.0                 # 4-for-1 split: provider re-adjusts all history
    prov.upto = len(ts) - 1           # and publishes the newest bar
    ev = ingest.ingest_bars("NASDAQ", ["AAPL"])
    assert any(e.get("kind") == "split" for e in ev)
    closes = store.load_bars("AAPL", "15m")["close"]
    assert len(closes) == len(ts)
    assert closes.max() < 120          # no pre-split prices left: no fake cliff in history
    pos = ledger.sleeve_positions(sid)[0]
    assert pos["qty"] == pytest.approx(40) and pos["avg_cost"] == pytest.approx(405.0 / 4)
    assert pos["qty"] * pos["avg_cost"] == pytest.approx(before["qty"] * before["avg_cost"])
    assert db.q1("SELECT entry_price FROM strategy_state WHERE strategy_id=?", (sid,))["entry_price"] == pytest.approx(101.25)
    assert ledger.integrity_check()["ok"]              # rebuild replays the split
    assert db.q1("SELECT COUNT(*) n FROM journal WHERE title LIKE '%4-for-1 split%'")["n"] == 1
    # a second pass sees consistent history: no second split
    assert not any(e.get("kind") == "split" for e in ingest.ingest_bars("NASDAQ", ["AAPL"]))
    assert ledger.sleeve_positions(sid)[0]["qty"] == pytest.approx(40)


def test_dividend_readjustment_keeps_positions(env):
    from quantdesk.marketdata import ingest
    from quantdesk.trading import ledger
    prov, ts = _setup(env)
    sid = make_strategy()
    _hold(sid, "AAPL", 10, 405.0)
    prov.factor = 1.004
    ev = ingest.ingest_bars("NASDAQ", ["AAPL"])
    assert ev and ev[0]["kind"] == "readjustment"
    assert ledger.sleeve_positions(sid)[0]["qty"] == pytest.approx(10)
    assert ledger.integrity_check()["ok"]


def test_unexplained_jump_is_flagged_not_applied(env):
    from quantdesk import db
    from quantdesk.marketdata import ingest
    from quantdesk.trading import ledger
    prov, ts = _setup(env)
    sid = make_strategy()
    _hold(sid, "AAPL", 10, 405.0)
    prov.factor = 1.37
    ev = ingest.ingest_bars("NASDAQ", ["AAPL"])
    assert ev[0]["kind"] == "unexplained"
    assert ledger.sleeve_positions(sid)[0]["qty"] == pytest.approx(10)
    assert db.q1("SELECT COUNT(*) n FROM journal WHERE kind='risk' AND title LIKE '%unexplained%'")["n"] == 1


def test_split_history_and_holdings_rollback_together(env, monkeypatch):
    from quantdesk import db
    from quantdesk.marketdata import ingest, store
    from quantdesk.trading import corporate, ledger
    prov, _ = _setup(env)
    sid = make_strategy()
    _hold(sid, "AAPL", 10, 405)
    old = store.load_bars("AAPL", "15m")["close"].copy()
    prov.factor = 4
    original = corporate.on_history_readjusted

    def fail_after_adjustment(*args):
        original(*args)
        raise RuntimeError("crash after split accounting")

    monkeypatch.setattr(corporate, "on_history_readjusted", fail_after_adjustment)
    with pytest.raises(RuntimeError):
        ingest.ingest_bars("NASDAQ", ["AAPL"])
    assert store.load_bars("AAPL", "15m")["close"].tolist() == old.tolist()
    assert ledger.sleeve_qty(sid, "AAPL") == 10
    assert db.q1("SELECT COUNT(*) n FROM corporate_actions")["n"] == 0


def test_empty_readjustment_cannot_erase_history(env):
    from quantdesk import clock
    from quantdesk.marketdata import ingest, store
    prov, _ = _setup(env)
    before = store.load_bars("AAPL", "15m")["close"].tolist()
    prov.upto = -1
    events = ingest._handle_readjustment(prov, "NASDAQ", "AAPL", "15m", 4, clock.now())
    assert events[0]["ok"] is False
    assert store.load_bars("AAPL", "15m")["close"].tolist() == before


class PagedProvider(AdjustingProvider):
    """Serves replacement history in small pages, as Alpaca does (about 1,000 raw bars each)."""
    pages = 0

    def history_page(self, symbol, tf, start, end, token):
        self.pages += 1
        bars = self.fetch_bars([symbol], tf, start, end)[symbol]
        i = int(token or 0)
        return bars[i:i + 2], str(i + 2) if i + 2 < len(bars) else None


@pytest.mark.parametrize("budget,ticks", [(60, 1), (0, None)])
def test_paged_refresh_uses_its_budget_and_journals_transitions_once(env, monkeypatch, budget, ticks):
    from quantdesk import db, worker
    from quantdesk.marketdata import ingest, store
    ts = _sessions()
    prov = PagedProvider(ts)
    ingest.set_provider("NASDAQ", prov)
    ingest._backoff.clear()
    monkeypatch.setattr(ingest.time, "sleep", lambda _: None)
    monkeypatch.setattr(ingest, "REFRESH_BUDGET_SEC", budget, raising=False)
    ingest.ingest_bars("NASDAQ", ["AAPL"])
    prov.pages, prov.factor = 0, 1.004   # a dividend: the provider re-adjusts all history
    used = 0
    while not used or db.get_meta("refresh:AAPL:15m"):
        before = prov.pages
        worker._journal_data_events(ingest.ingest_bars("NASDAQ", ["AAPL"]), "bar", "NASDAQ")
        assert prov.pages > before       # every tick makes progress, even with no time left
        used += 1
    worker._journal_data_events(ingest.ingest_bars("NASDAQ", ["AAPL"]), "bar", "NASDAQ")
    assert prov.pages == -(-len(ts) // 2) and used == (ticks or prov.pages)
    assert store.load_bars("AAPL", "15m")["close"][-1] == pytest.approx(prov.fetch_bars(["AAPL"], "15m", 0, 2**40)["AAPL"][-1].close)
    titles = [r["title"] for r in db.q("SELECT title FROM journal WHERE kind='data' ORDER BY id")]
    outage = ["NASDAQ bar data unavailable (1 symbol)"] if used > 1 else []
    assert [t for t in titles if "unavailable" in t] == outage
    assert [t for t in titles if "recovered" in t] == ["NASDAQ bar data recovered (1 symbol)"] * len(outage)
    assert sum("re-adjusted" in t for t in titles) == 1
