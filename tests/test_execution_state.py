from quantdesk.config import DEFAULT_SETTINGS
from quantdesk.research import backtest, strategy
from test_execution_delay import WED_OPEN, _session, _panel


def simulate(stamps, closes, **rules):
    panel = _panel(stamps, closes)
    spec = dict(venue="NASDAQ", universe=["AAPL"], entry="close > 105", exit="close < 90")
    spec.update(rules)
    events = []
    result = backtest.run(spec, panel, strategy.compute_signals(spec, {}, panel),
                          DEFAULT_SETTINGS["costs"]["NASDAQ"], 0, len(stamps),
                          usable_after=960, events=events)
    return result, events


def test_pending_buy_cannot_stop_out_or_age_before_fill():
    closes = [100.] * 26
    closes[10] = 110
    r, events = simulate(_session(WED_OPEN), closes, stop_loss_pct=.05, max_hold_bars=2)
    assert [(e["t"], e["side"]) for e in events if e["kind"] == "signal"] == [(10, "buy"), (14, "sell")]
    assert r.trades[0]["entry_bar"] == 13
    assert r.trades[0]["reason"].startswith("max holding")


def test_opposite_signals_before_next_session_cancel_entry():
    stamps = _session(WED_OPEN) + _session(WED_OPEN + 86400)
    closes = [100.] * len(stamps)
    closes[24] = 110
    r, events = simulate(stamps, closes, exit="close < 101")
    assert not r.trades and not r.open_positions
    assert not any(e["kind"] == "fill" for e in events)


def test_overnight_reversal_cancels_live_buy(env):
    from conftest import make_strategy, put_bars, put_quote
    from quantdesk import clock, db
    from quantdesk.trading import live, execution, oms, ledger

    sid = make_strategy({"entry": "close > 105", "exit": "close < 101"})
    for i, price in [(24, 110), (25, 100)]:
        start = WED_OPEN + i * 900
        clock.set_fixed(start + 900 + 960)
        put_bars("AAPL", [price], start=start)
        put_quote("AAPL", price - .01, price + .01)
        live.evaluate_strategy(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))))
        if i == 24:
            assert len(oms.open_orders()) == 1
    assert not oms.open_orders()
    clock.set_fixed(WED_OPEN + 86400 + 903)
    put_quote("AAPL", 99.99, 100.01)
    assert not execution.process_orders()
    assert ledger.sleeve_qty(sid, "AAPL") == 0
