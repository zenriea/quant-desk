import numpy as np
import pytest

from conftest import put_bars


@pytest.mark.parametrize("venue,symbol", [("NASDAQ", "AAPL"), ("CRYPTO", "BTC-USD")])
def test_backtest_and_execution_share_causal_liquidity(env, venue, symbol):
    from quantdesk import clock
    from quantdesk.marketdata import store
    from quantdesk.research.backtest import liquidity_arrays
    from quantdesk.trading.execution import liquidity
    from quantdesk.venues import VENUES
    v = VENUES[venue]
    rng = np.random.default_rng(42)
    closes = 100 * np.exp(np.cumsum(rng.normal(0, 0.01, 2100)))
    put_bars(symbol, closes)
    panel = store.load_panel([symbol], v.timeframe)
    adv, sigma = liquidity_arrays(panel, venue)
    for cut in (10, 40, 600, 2000):
        clock.set_fixed(float(panel["ts"][cut]))  # bar cut has just opened, so must not be used
        a, s = liquidity(symbol, venue)
        if not np.isfinite(adv[cut, 0]):
            assert venue == "NASDAQ" and cut == 10 and a is None  # only eight SIP bars published
        else:
            assert a == pytest.approx(adv[cut, 0], rel=1e-10)
        if np.isfinite(sigma[cut, 0]):
            assert s == pytest.approx(sigma[cut, 0], rel=1e-10)
        else:
            assert s is None
    mutated = dict(panel, close=panel["close"].copy(), volume=panel["volume"].copy())
    mutated["close"][1000:] *= 100
    mutated["volume"][1000:] *= 100
    changed_adv, changed_sigma = liquidity_arrays(mutated, venue)
    np.testing.assert_allclose(changed_adv[:1001], adv[:1001], equal_nan=True)
    np.testing.assert_allclose(changed_sigma[:1001], sigma[:1001], equal_nan=True)


def test_shared_estimator_matches_direct_windows_with_gaps():
    from quantdesk.trading.liquidity import estimates
    rng = np.random.default_rng(2)
    close = np.exp(rng.normal(4, 0.1, (300, 2)))
    volume = rng.uniform(100, 1000, close.shape)
    close[50:60, 1] = np.nan
    adv, sigma = estimates(close, volume, 26, lookback=40)
    with np.errstate(invalid="ignore"):
        ret = np.vstack([np.full((1, 2), np.nan), np.log(close[1:] / close[:-1])])
    for t in (40, 70, 200, 300):
        sl = slice(t - 40, t)
        np.testing.assert_allclose(adv[t], np.nanmean(close[sl] * volume[sl], axis=0) * 26, rtol=1e-12)
        np.testing.assert_allclose(sigma[t], np.nanstd(ret[sl], axis=0, ddof=1) * np.sqrt(26), rtol=1e-12)


def test_insufficient_history_is_unknown_not_zero(env):
    from quantdesk.trading.execution import liquidity
    assert liquidity("AAPL", "NASDAQ") == (None, None)
    put_bars("AAPL", [100] * 5)
    assert liquidity("AAPL", "NASDAQ") == (None, None)


def test_backtest_exit_is_capped_by_participation():
    import numpy as np
    from quantdesk.research.backtest import run
    from quantdesk.research.strategy import Signals
    p = np.full((6, 1), 100.0)
    panel = dict(symbols=["BTC-USD"], open=p, close=p, ts=np.arange(6) * 900)  # 15-minute bar opens
    entry = np.zeros_like(p, dtype=bool)
    exit_ = entry.copy()
    entry[0] = exit_[2] = True
    adv = np.full_like(p, 1e7)
    adv[3] = 1000  # liquidity dries up on the exit bar
    costs = dict(backtest_half_spread_bps=0, base_slippage_bps=0, impact_coef=0, taker_fee_bps=0)
    res = run(dict(venue="CRYPTO", universe=["BTC-USD"], sizing=dict(weight=0.5)), panel,
              Signals(entry, exit_, None, p), costs, 0, 6, liquidity=(adv, np.ones_like(p)))
    assert len(res.trades) == 1 and res.trades[0]["exit_ts"] == 4 * 900  # remainder sold on the next liquid bar
    assert abs(res.trades[0]["pnl"]) < 1e-6


def test_unpublished_sip_bars_cannot_change_fill(env):
    from quantdesk import clock
    from quantdesk.config import DEFAULT_SETTINGS
    from quantdesk.research import backtest as B
    from quantdesk.research.strategy import compute_signals
    from quantdesk.trading.execution import liquidity
    from test_execution_delay import _panel, _session, WED_OPEN

    stamps = _session(WED_OPEN)
    spec = dict(venue="NASDAQ", universe=["AAPL"], entry="close > 0", exit="close < 0")
    outcomes = []
    for volume in (1, 1e6):
        panel = _panel(stamps, [100.] * 26)
        panel["volume"][:] = 1
        panel["volume"][11:13] = volume
        put_bars("AAPL", [100.] * 11, start=stamps[0], volume=1)
        put_bars("AAPL", [100.] * 2, start=stamps[11], volume=volume)
        clock.set_fixed(stamps[13])
        events = []
        B.run(spec, panel, compute_signals(spec, {}, panel), DEFAULT_SETTINGS["costs"]["NASDAQ"],
              10, 14, usable_after=960, events=events)
        outcomes.append((liquidity("AAPL", "NASDAQ"), B.liquidity_arrays(panel, "NASDAQ")[0][13, 0],
                         [e for e in events if e["kind"] == "fill"]))
    assert outcomes[0] == outcomes[1] == ((2600, 0), 2600, [])


def test_stock_room_does_not_use_unpublished_holding_close():
    import numpy as np
    from quantdesk.research import backtest, strategy
    from test_execution_delay import WED_OPEN, _session

    prices = np.full((26, 2), 100.)
    panel = dict(symbols=["AAPL", "MSFT"], ts=np.array(_session(WED_OPEN)),
                 open=prices, close=prices.copy(), volume=prices)
    spec = dict(venue="NASDAQ", universe=panel["symbols"], sizing={"weight": .4})
    entries = np.zeros_like(prices, dtype=bool)
    entries[0, 0] = entries[4, 1] = True
    sig = strategy.Signals(entries, np.zeros_like(entries), None, prices)
    costs = dict(backtest_half_spread_bps=0, base_slippage_bps=0, unknown_liquidity_bps=0)
    for close in (100., 150.):
        panel["close"][6, 0] = close  # unavailable at bar 7, whose opening prices stay fixed
        events = []
        backtest.run(spec, panel, sig, costs, 0, 8, capital=10000, usable_after=960,
                     policy=dict(minimum=25, gross=6000, order=6000, decimals=0), events=events)
        assert [e["qty"] for e in events if e["kind"] == "fill"] == [40, 20]
