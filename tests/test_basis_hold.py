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
