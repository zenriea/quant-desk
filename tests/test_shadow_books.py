from conftest import put_bars
from quantdesk import clock, db, settings
from quantdesk.trading import ledger


def test_shadow_baselines_isolated_and_restart_safe(env):
    from quantdesk.trading import shadow
    settings.operator_update("universe", {"CRYPTO":["BTC-USD","ETH-USD"]})
    now = int(clock.now() // 900)*900
    clock.set_fixed(now)
    for s in ("BTC-USD","ETH-USD"):
        put_bars(s, [100.+i*.01 for i in range(2100)], start=now-2100*900)
    cash = ledger.cash()
    shadow.update("CRYPTO")
    assert db.q1("SELECT count(*) n FROM shadow_books")["n"] == 3
    for i in range(4):
        for s in ("BTC-USD","ETH-USD"):
            put_bars(s, [121.+i], start=now+i*900)
        clock.advance(900)
        shadow.update("CRYPTO")
        db.close_thread_connection()
        shadow.update("CRYPTO")
    books = shadow.summary()["baselines"]
    assert len(books) == 3
    assert all(b["exposure"] > 0 and b["fees"] > 0 and b["bars"] == 4 for b in books)
    for b in books:
        assert b["curve"][0] == [b["started"], 0] and len(b["curve"]) == 5
        assert b["curve"][-1] == [b["last"], round(b["total_return"], 6)]
    assert ledger.cash() == cash
    for table in ("orders", "fills", "experiments","positions"):
        assert not db.q1(f"SELECT 1 FROM {table}")
    settings.operator_update("universe", {"CRYPTO":["BTC-USD"]})
    clock.advance(900)
    shadow.update("CRYPTO")
    assert db.q1("SELECT count(*) n FROM universe_history")["n"] == 2
    assert all(len(b["symbols"]) == 2 for b in shadow.summary()["baselines"])


def test_shadow_matches_continuous_replay(env):
    from quantdesk.research import backtest, strategy
    from test_execution_delay import WED_OPEN, _session, _panel
    spec = dict(venue="NASDAQ", universe=["AAPL"], entry="close > 105", exit="close < 95")
    panel = _panel(_session(WED_OPEN), [100.]*10+[110.]*6+[90.]*10)
    args = spec, panel, strategy.compute_signals(spec, {}, panel), settings.get("costs")["NASDAQ"]
    r = backtest.run(*args, 0,26,usable_after=960)
    state = {}
    for i in range(26):
        b = backtest.run(*args,i,i+1,usable_after=960,checkpoint=state)
        state = db.loads(db.dumps(state))
        assert b.equity[-1] == r.equity[i]


def test_curve_stays_bounded_and_keeps_both_ends(env):
    from quantdesk.trading.shadow import CURVE_POINTS, _extend_curve
    curve = [[0, 0.]]
    for i in range(1, 1000):
        curve = _extend_curve(curve, i, i / 1000)
        assert curve[0] == [0, 0.] and curve[-1] == [i, i / 1000] and len(curve) <= CURVE_POINTS
    assert curve == sorted(curve)
