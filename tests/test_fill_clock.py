from quantdesk import clock, db
from quantdesk.trading import live
from test_execution_delay import WED_OPEN, FRI_OPEN, BAR
from conftest import make_strategy, put_bars, put_quote


def order_at(start):
    clock.set_fixed(start+BAR+960)
    put_bars("AAPL", [110.], start=start)
    put_quote("AAPL", 109.99, 110.01)
    sid = make_strategy({"entry": "close > 105", "exit": "close < 90"})
    live.evaluate_strategy(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))))
    return dict(db.q1("SELECT * FROM orders WHERE strategy_id=?", (sid,)))


def test_stock_eligibility_matches_historical_open(env):
    start = WED_OPEN + 2*BAR
    order = order_at(start)
    assert order["eligible_at"] == start + 3*BAR + 2
    assert db.loads(order["signal_snapshot"])["model_open"] == start + 3*BAR


def test_friday_waits_through_opening_buffer(env):
    from quantdesk import venues
    order = order_at(FRI_OPEN + 25*BAR)
    monday = venues.next_open(clock.now())
    assert order["eligible_at"] == monday + 300 + 2
    assert db.loads(order["signal_snapshot"])["model_open"] == monday


def test_publication_after_fill_cannot_cancel_retroactively():
    from test_execution_state import simulate
    from test_execution_delay import _session
    closes = [100.] * 26
    closes[10:12] = [110., 80.]
    result, events = simulate(_session(WED_OPEN), closes)
    assert any(e["kind"] == "fill" and e["side"] == "buy" and e["t"] == 13 for e in events)


def test_half_hour_opening_delay_moves_historical_proxy(env):
    import numpy as np
    from quantdesk.trading import timing
    from quantdesk import venues
    monday = venues.next_open(FRI_OPEN + 27*BAR)
    ts = np.array([FRI_OPEN + 25*BAR, monday, monday+BAR, monday+2*BAR])
    idx, due = timing.schedule(ts, "NASDAQ", 960, dict(latency_sec=2, nasdaq_trade_delay_min=30))
    assert idx[0] == 3
    assert due[0] == monday+2*BAR+2
