"""A corporate-action hold must not freeze the account forever."""
from quantdesk import clock
from quantdesk.marketdata import store
from quantdesk.trading import corporate
from conftest import put_quote


def test_hold_unprices_symbol_then_expires(env):
    put_quote("AAPL", 99.9, 100.1)
    corporate.quarantine("AAPL", "Unexplained price adjustment")
    assert store.mark_price("AAPL")[2] == "basis_hold"
    assert corporate.expire_holds() == []  # still inside the review window
    clock.set_fixed(clock.now() + corporate.BASIS_HOLD_MAX_SEC)
    put_quote("AAPL", 99.9, 100.1)
    assert corporate.expire_holds() == ["AAPL"]
    assert store.mark_price("AAPL")[2] == "quote_mid"


def test_history_refresh_keeps_symbol_priced(env):
    from quantdesk import db
    put_quote("AAPL", 99.9, 100.1)
    db.set_meta("refresh:AAPL:15m", db.dumps({"ratio": 1.004, "token": "page-2"}))
    assert store.mark_price("AAPL")[2] == "quote_mid"


def test_staged_split_does_not_mark_old_quantity_at_new_price(env):
    from conftest import make_strategy
    from quantdesk import db
    from quantdesk.trading import mtm, risk
    from test_corporate import _hold
    sid = make_strategy()
    _hold(sid, "AAPL", 200, 100.)
    put_quote("AAPL", 100., 100.)
    mtm.snapshot()
    db.set_meta("refresh:AAPL:15m", db.dumps({"ratio": 2., "token": "next"}))
    put_quote("AAPL", 50., 50.)
    assert store.mark_price("AAPL")[0] is None
    assert not risk.monitor()
    assert db.get_meta("drawdown_halt") != "1"
