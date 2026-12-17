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
