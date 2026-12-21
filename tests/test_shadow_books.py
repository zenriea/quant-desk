import numpy as np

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
    assert db.q1("SELECT count(*) n FROM shadow_books")["n"] == len(shadow.NAMES)
    for i in range(4):
        for s in ("BTC-USD","ETH-USD"):
            put_bars(s, [121.+i], start=now+i*900)
        clock.advance(900)
        shadow.update("CRYPTO")
        db.close_thread_connection()
        shadow.update("CRYPTO")
    books = shadow.summary()["baselines"]
    assert len(books) == len(shadow.NAMES)
    assert {b["name"] for b in books if not b["exposure"]} == {"Dip buyer"}  # prices only rise here
    books = [b for b in books if b["exposure"]]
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


def test_new_rivals_join_running_books_on_the_same_terms(env, monkeypatch):
    from quantdesk.trading import shadow
    settings.operator_update("universe", {"CRYPTO": ["BTC-USD", "ETH-USD"]})
    now = int(clock.now() // 900) * 900
    clock.set_fixed(now)
    for s in ("BTC-USD", "ETH-USD"):
        put_bars(s, [100.] * 2100, start=now - 2100 * 900)
    names = shadow.NAMES
    monkeypatch.setattr(shadow, "NAMES", names[:3])
    shadow.update("CRYPTO")
    old = [dict(r) for r in db.q("SELECT * FROM shadow_books ORDER BY name")]
    monkeypatch.setattr(shadow, "NAMES", names)
    settings.operator_update("universe", {"CRYPTO": ["BTC-USD"]})
    clock.advance(1)
    shadow.update("CRYPTO")
    rows = [dict(r) for r in db.q("SELECT * FROM shadow_books ORDER BY name")]
    assert [r for r in rows if r["name"] in names[:3]] == old          # running books are untouched
    assert len(rows) == len(names) and len({r["frozen"] for r in rows}) == 1
    assert all(db.loads(r["summary"])["symbols"] == ["BTC-USD", "ETH-USD"] for r in rows)


def test_each_rival_style_buys_and_sells_what_it_says(env):
    from quantdesk.trading import shadow
    rng = np.random.default_rng(1)
    days = 24
    base = 100 + np.cumsum(rng.normal(0, .1, days))
    closes = np.column_stack([base, base, base, 100 + np.cumsum(rng.normal(0, 3, days))])
    closes[-2:, 0] = [80, 105]    # falls hard, then recovers
    closes[-2:, 1] = [120, 90]    # breaks out, then falls through its 10-day low
    ts = np.arange(days) * 86400 + 86400 * 4 + 900
    panel = {"ts": ts, "close": closes, "symbols": list("ABCD")}
    dip, chaser, calm = (shadow._signals(n, "CRYPTO", panel, days - 2, list("ABCD"), {})[1]
                         for n in ("Dip buyer", "Breakout chaser", "Low volatility"))
    assert dip.entry[-2].tolist()[:3] == [True, False, False] and dip.exit[-1, 0]
    assert chaser.entry[-2].tolist()[:3] == [False, True, False] and chaser.exit[-1, 1]
    row = calm.score[-2]
    assert np.argmin(row) == 3                                          # the wildest one ranks last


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
