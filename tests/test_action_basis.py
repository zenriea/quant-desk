from fractions import Fraction
import pytest
from conftest import make_strategy, put_quote
from quantdesk import clock, db
from quantdesk.marketdata import alpaca, ingest, base
from quantdesk.trading import corporate, mtm, ledger
from test_dividends import _div, _session_after
from test_corporate import _setup, _hold


def test_total_return_handles_split_and_dividend_revision(env):
    put_quote("AAPL", 100, 100)
    initial = mtm._bench_equity("AAPL")
    ex, opening = _session_after(clock.now())
    clock.set_fixed(opening+60)
    corporate.apply_dividend(_div(ex, 1.0))
    corporate.apply_dividend(_div(ex, 1.5))
    corporate.apply_split("AAPL", Fraction(2))
    put_quote("AAPL", 49.25, 49.25)
    assert mtm._bench_equity("AAPL") == pytest.approx(initial)


def test_small_dividend_replaces_all_history(env):
    provider, ts = _setup(env)
    provider.factor = 1.001
    ingest.ingest_bars("NASDAQ", ["AAPL"])
    assert db.q1("SELECT close FROM bars WHERE symbol='AAPL' ORDER BY ts LIMIT 1")["close"] == pytest.approx(400/1.001)


def test_split_feed_matches_existing_inference(env, monkeypatch):
    def fake(*args, **kwargs):
        return {"corporate_actions":{"forward_splits":[dict(id="f", symbol="AAPL",ex_date=ex,old_rate=1,new_rate=2)]}}
    monkeypatch.setattr(alpaca,"get_json",fake)
    sid = make_strategy()
    _hold(sid,"AAPL",10,100)
    ex, opening = _session_after(clock.now())
    clock.set_fixed(opening+60)
    corporate.on_history_readjusted("AAPL", "NASDAQ", 2., 100)
    provider = alpaca.AlpacaProvider.__new__(alpaca.AlpacaProvider)
    provider.headers = {}
    event, = provider.fetch_splits(["AAPL"], ex, ex)
    corporate.reconcile_split(event)
    corporate.reconcile_split(event)
    assert ledger.sleeve_qty(sid,"AAPL") == 20
    assert db.q1("SELECT COUNT(*) n FROM corporate_actions WHERE kind='split'")["n"] == 1


def test_explicit_reverse_split_once(env):
    sid = make_strategy()
    _hold(sid,"AAPL",10,100)
    ex, opening = _session_after(clock.now())
    clock.set_fixed(opening+60)
    event = base.Split("AAPL",ex,1,5,"reverse")
    corporate.reconcile_split(event)
    corporate.on_history_readjusted("AAPL","NASDAQ",.2,100)
    assert ledger.sleeve_qty(sid,"AAPL") == 2


def test_late_split_cannot_multiply_new_purchases(env):
    sid = make_strategy()
    ex, opening = _session_after(clock.now())
    clock.set_fixed(opening+60)
    _hold(sid, "AAPL", 10, 50.)
    corporate.reconcile_split(base.Split("AAPL",ex,2,1,"late"))
    assert ledger.sleeve_qty(sid,"AAPL") == 10
    assert db.get_meta("basis_hold:AAPL")
    assert not db.get_meta("basis_hold:MSFT")


def test_inferred_split_respects_late_announcement_hold(env):
    sid = make_strategy()
    ex, opening = _session_after(clock.now())
    clock.set_fixed(opening + 60)
    _hold(sid, "AAPL", 10, 50.)
    corporate.reconcile_split(base.Split("AAPL", ex, 2, 1, "late"))
    event = corporate.on_history_readjusted("AAPL", "NASDAQ", 2., 100)
    assert ledger.sleeve_qty(sid, "AAPL") == 10
    assert not event["ok"] and db.get_meta("basis_hold:AAPL")
    assert not db.q1("SELECT 1 FROM corporate_actions WHERE kind='split'")


def test_staged_split_detects_intervening_fills_before_announcement(env):
    from conftest import put_bars
    from quantdesk.marketdata import freshness
    sid = make_strategy()
    previous = freshness.expected_last_bar("NASDAQ", clock.now())
    put_bars("AAPL", [100.], start=previous)
    _, opening = _session_after(clock.now())
    clock.set_fixed(opening + 60)
    _hold(sid, "AAPL", 10, 50.)

    class Adjusted:
        def history_page(self, *args):
            return [base.Bar(previous, 50, 51, 49, 50, 100)], None

    event, = ingest._refresh_page(Adjusted(), "NASDAQ", "AAPL", "15m", 2., clock.now())
    assert ledger.sleeve_qty(sid, "AAPL") == 10
    assert not event["ok"] and db.get_meta("basis_hold:AAPL")
    assert ledger.integrity_check()["ok"]
