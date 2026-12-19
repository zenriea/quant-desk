import numpy as np

from conftest import make_strategy, put_bars, put_quote
from quantdesk import clock, db
from quantdesk.marketdata.freshness import expected_last_bar
from quantdesk.research import strategy
from quantdesk.trading import live


def test_independent_exit_during_partial_panel(env):
    bar = expected_last_bar("NASDAQ", clock.now())
    put_bars("AAPL", [90.], start=bar)
    put_quote("AAPL", 89.99, 90.01)
    sid = make_strategy(dict(universe=["AAPL","MSFT"], entry="close > 105", exit="close < 95",
                             rank_by="close", top_k=1))
    db.ex("INSERT INTO positions(strategy_id,symbol,venue,qty,avg_cost) VALUES(?,'AAPL','NASDAQ',1,100)", (sid,))
    db.ex("INSERT INTO strategy_state(strategy_id,symbol,in_position,entry_price) VALUES(?,'AAPL',1,100)", (sid,))
    live.evaluate_strategy(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))))
    assert db.q1("SELECT reason FROM orders WHERE side='sell'")["reason"] == "exit rule"


def test_incomplete_rank_does_not_rotate(env):
    spec = dict(venue="NASDAQ", universe=["AAPL","MSFT"], entry="close > 0", exit="close < 0",
                rank_by="close", top_k=1)
    panel = dict(symbols=spec["universe"], close=np.array([[100.,200.],[np.nan,210.]]))
    sig = strategy.compute_signals(spec, {}, panel)
    states = [strategy.PosState(), strategy.PosState()]
    states[0].filled(100.,0)
    r = strategy.step(spec, states, 1, sig, panel["close"][1])
    assert not (r.exit or r.enter)
    assert states[0].bars_held == 0


def test_missing_benchmark_masks_only_dependent_rule(env):
    spec = dict(venue="NASDAQ", universe=["AAPL"], entry="(market(close) > 0) or (close > 0)", exit="close < 110")
    panel = dict(symbols=["AAPL", "QQQ"], benchmark="QQQ", close=np.array([[100.,200.],[100.,np.nan]]))
    sig = strategy.compute_signals(spec, {}, panel)
    assert not sig.entry[1,0] and sig.exit[1,0]
