from quantdesk import db
from quantdesk.agent import research_loop
from quantdesk.trading import live
from test_execution_delay import _session, WED_OPEN
from conftest import put_bars


def create(price, weight=.2):
    stamps = _session(WED_OPEN)
    put_bars("AAPL", [price]*26, start=WED_OPEN)
    spec = dict(name="Size", venue="NASDAQ", kind="dsl", universe=["AAPL"], entry="close > 0",
                exit="close < 0", sizing={"weight": weight})
    res = dict(test={"total_return": .01}, validation={}, chosen_params={},
               windows={"test": dict(start=stamps[0], end=stamps[-1], bars=26)})
    sid = research_loop.create_strategy(1, 1, {"rationale":"test"}, spec, res,
                                        {"allocation_pct":.03}, "operator", None, probe=True)
    return dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,)))


def test_expensive_share_cannot_activate(env):
    s = create(800.)
    assert s["allocation"] == 0
    assert not live.activate_waiting()
    assert db.loads(s["expectations"])["deployment"]["skips"]["below one unit"]


def test_rejected_size_is_not_replayed_every_tick(env, monkeypatch):
    from quantdesk import clock
    from quantdesk.research import backtest
    from quantdesk.trading import ledger
    s = create(800.)
    calls, real_run = [], backtest.run
    monkeypatch.setattr(backtest, "run", lambda *a, **k: calls.append(1) or real_run(*a, **k))
    equity = iter(range(100_000, 100_100))  # marks move between ticks, so the replay cache misses
    real_breakdown = ledger.equity_breakdown
    monkeypatch.setattr(ledger, "equity_breakdown", lambda: dict(real_breakdown(), equity=float(next(equity))))
    for _ in range(5):
        assert not live.activate_waiting()
    assert len(calls) <= 1
    clock.set_fixed(clock.now() + live.DEPLOYMENT_RECHECK_SEC + 1)
    live.activate_waiting()
    assert len(calls) <= 2


def test_minimum_after_rounding(env):
    s = create(10., .007)
    assert s["allocation"] == 0
    assert db.loads(s["expectations"])["deployment"]["skips"]["below minimum"]


def test_feasible_size(env):
    s = create(100.)
    report = db.loads(s["expectations"])["deployment"]
    assert s["allocation"] == report["capital"] == 3000
    assert report["entries"] == 1 and report["exposure"] > 0


def test_deployment_requires_the_whole_frozen_timeline(env):
    from quantdesk.research import deployment
    s = create(100.)
    db.ex("DELETE FROM bars WHERE symbol='AAPL' AND ts=?", (WED_OPEN + 9000,))
    result = deployment.evaluate(db.loads(s["spec"]), db.loads(s["expectations"]), 2900., 100000.)
    assert not result["feasible"]
    assert result["reason"] == "incomplete historical window"


def test_rejected_deployment_retries_after_history_is_repaired(env):
    from quantdesk.research import deployment
    s = create(800.)
    spec, expectations = db.loads(s["spec"]), db.loads(s["expectations"])
    put_bars("AAPL", [100.] * 26, start=WED_OPEN)
    result = deployment.evaluate(spec, expectations, s["approved_allocation"], 100000.)
    assert result["feasible"]
