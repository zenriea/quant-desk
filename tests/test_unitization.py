import pytest

from conftest import make_strategy, put_quote
from quantdesk import db
from quantdesk.trading import ledger, oms
from test_sleeve_drawdown import sleeve_at_drawdown, live_stats, strategy, review_strategy, analyst


def test_resize_does_not_restate_performance(env):
    sid = sleeve_at_drawdown()
    review_strategy(strategy(sid), analyst("reduce"))
    db.close_thread_connection()
    assert live_stats(strategy(sid))["return"] == pytest.approx(.05)
    assert db.q1("SELECT delta FROM sleeve_flows WHERE strategy_id=?", (sid,))["delta"] == -5000
    put_quote("AAPL",110.,110.)
    assert live_stats(strategy(sid))["return"] == pytest.approx(1.05 * 6000/5500 - 1)


def test_two_exit_orders_complete_one_trade(env):
    sid = make_strategy()
    put_quote("AAPL", 100., 100.)
    for i, (side, n) in enumerate([("buy",10),("sell",4),("sell",6)]):
        o = oms.create_order(symbol="AAPL", side=side, qty=n, reason="test", rationale="test",
                             idem_key=str(i), strategy_id=sid)
        ledger.apply_fill(o, n, 100., 0., {})
        db.close_thread_connection()
        assert live_stats(strategy(sid))["closed_trades"] == int(i == 2)


def test_split_between_partial_exits_survives_reconstruction(env):
    from fractions import Fraction
    from quantdesk.trading import corporate
    sid = make_strategy()
    for i, (side, n, px) in enumerate([("buy",10,100), ("sell",4,100), ("sell",12,50)]):
        if i == 2:
            corporate.apply_split("AAPL", Fraction(2))
        put_quote("AAPL", px, px)
        o = oms.create_order(symbol="AAPL", side=side, qty=n, reason="test", rationale="test",
                             idem_key=str(i), strategy_id=sid)
        ledger.apply_fill(o, n, px, 0., {})
    db.ex("DELETE FROM completed_trades")
    db.MIGRATIONS[5](db.connect())
    db.MIGRATIONS[5](db.connect())
    assert live_stats(strategy(sid))["closed_trades"] == 1


def test_forward_return_survives_resize(env):
    from quantdesk import clock
    from quantdesk.trading import forward
    sid = sleeve_at_drawdown()
    review_strategy(strategy(sid), analyst("reduce"))
    clock.advance(901)
    put_quote("AAPL", 105., 105.)
    forward.sample(sid, 5000.)
    sample = db.q1("SELECT unit_return FROM forward_samples WHERE strategy_id=?", (sid,))
    assert sample["unit_return"] == pytest.approx(-.125)
