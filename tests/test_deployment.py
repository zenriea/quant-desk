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
                                        {"allocation_pct":.03}, "rules", None, probe=True)
    return dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,)))


def test_expensive_share_cannot_activate(env):
    s = create(800.)
    assert s["allocation"] == 0
    assert not live.activate_waiting()
    assert db.loads(s["expectations"])["deployment"]["skips"]["below one unit"]


def test_minimum_after_rounding(env):
    s = create(10., .007)
    assert s["allocation"] == 0
    assert db.loads(s["expectations"])["deployment"]["skips"]["below minimum"]


def test_feasible_size(env):
    s = create(100.)
    report = db.loads(s["expectations"])["deployment"]
    assert s["allocation"] == report["capital"] == 3000
    assert report["entries"] == 1 and report["exposure"] > 0
