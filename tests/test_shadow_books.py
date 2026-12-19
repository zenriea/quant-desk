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
