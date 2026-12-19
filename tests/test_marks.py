import pytest
from conftest import make_strategy, put_bars, put_quote
from quantdesk import db, clock
from quantdesk.marketdata import store, freshness
from quantdesk.trading import ledger, mtm, risk
from test_ledger import _order


@pytest.mark.parametrize("instant", ["2026-11-11 23:00", "2026-11-14 17:00", "2026-11-26 16:00", "2026-11-27 19:00"])
def test_normal_closure_and_crypto_gap_do_not_halt(env, instant):
    import pandas as pd
    clock.set_fixed(pd.Timestamp(instant, tz="UTC").timestamp())
    sid = make_strategy()
    ledger.apply_fill(_order(sid, "AAPL", "buy", 100), 100, 100, 0, {})
    put_bars("AAPL", [100], start=freshness.expected_last_bar("NASDAQ", clock.now()))
    put_quote("AAPL", 1, 3000, ts=clock.now() - 600, last=101)
    put_bars("BTC-USD", [50000], start=freshness.expected_last_bar("CRYPTO", clock.now())-1800)
    assert store.mark_price("BTC-USD")[0] == 50000
    assert mtm.snapshot()["equity"] == 100000
    assert not risk.monitor()
    put_quote("BTC-USD", 49999, 50001)
    assert risk.check(risk.OrderRequest("BTC-USD", "buy", .01, 50000, sid)).approved


def test_bad_quote_does_not_set_peak_and_real_loss_still_halts(env):
    sid = make_strategy()
    ledger.apply_fill(_order(sid, "AAPL", "buy", 200), 200, 100, 0, {})
    put_quote("AAPL", 1, 3000, last=100)
    assert mtm.snapshot()["equity"] == 100000
    put_quote("AAPL", 100, 100)
    assert not risk.monitor()
    put_quote("AAPL", 40, 40)
    assert "drawdown_halt" in {e["kind"] for e in risk.monitor()}


def test_unpriced_cannot_poison_snapshots(env):
    sid = make_strategy()
    ledger.apply_fill(_order(sid, "AAPL", "buy", 200), 200, 100, 0, {})
    mtm.snapshot()
    assert not db.q1("SELECT * FROM equity_snapshots")
    assert not risk.monitor()


def test_peak_correction_retains_history_and_requires_separate_reset(env):
    import asyncio
    from quantdesk.api.app import control
    db.ex("INSERT INTO equity_snapshots(ts,equity,cash,gross,crypto_gross,peak_equity) "
          "VALUES(?,100000,100000,0,0,220000)", (clock.now()-300,))
    assert risk.monitor()
    asyncio.run(control("correct_invalid_peak"))
    assert db.get_meta("drawdown_halt") == "1"
    asyncio.run(control("reset_drawdown_halt"))
    assert not risk.monitor()
    assert db.q1("SELECT peak_equity FROM equity_snapshots")[0] == 220000
