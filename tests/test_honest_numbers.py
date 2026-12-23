"""Explanations that name every exit, reconcile target with fill, and compare a probe with simply holding its symbols."""
import pytest

from conftest import make_strategy, put_bars, put_quote
from test_api import client  # noqa: F401
from quantdesk import clock, db
from quantdesk.marketdata.freshness import expected_last_bar
from quantdesk.trading import autopsy, execution, live


def _enter(weight=0.3, allocation=3000.0, price=512.40, **spec):
    bar = expected_last_bar("NASDAQ", clock.now())
    for symbol in ("AMD", "QQQ"):
        put_bars(symbol, [price] * 40, start=bar - 39 * 900)
        put_quote(symbol, price - .01, price + .01)
    sid = make_strategy({"universe": ["AMD"], "sizing": {"method": "fixed", "weight": weight}, "stop_loss_pct": .05} | spec, allocation=allocation)
    db.ex("UPDATE strategies SET last_signal_bar=0 WHERE id=?", (sid,))
    oid = live.evaluate_strategy(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))))["orders"][0]
    return sid, dict(db.q1("SELECT * FROM orders WHERE id=?", (oid,)))


def test_the_entry_names_rotation_only_for_a_ranked_strategy(env):
    _, order = _enter(rank_by="close", top_k=3)
    assert "Would exit on: exit rule `close < 0` with {}; stop-loss at -5% from fill (on a bar close); " \
           "rotation out of the top 3 by close." in order["rationale"]


def test_an_unranked_entry_does_not_mention_rotation(env):
    assert "rotation" not in _enter()[1]["rationale"]


def test_a_rounded_order_records_its_target_and_why_it_is_smaller(env):
    _, order = _enter()
    assert order["qty"] == 1  # $900 buys 1.76 shares, and this desk trades whole ones
    assert "(~$900, rounded down to 1 whole share: ~$512)" in order["rationale"]
    clock.advance(3)
    put_quote("AMD", 512.39, 512.41)
    execution.process_orders()
    size = autopsy.sizing(db.q1("SELECT * FROM orders WHERE id=?", (order["id"],)))
    assert size["target"] == pytest.approx(900) and size["filled_qty"] == 1
    assert size["value"] == pytest.approx(512.4, abs=1)
    assert size["reasons"] == ["Rounded down from 1.756 to 1: orders use whole shares."]


def test_an_older_order_shows_its_written_target_and_no_invented_reason(env):
    sid = make_strategy()
    oid = db.ex("INSERT INTO orders(client_order_id, strategy_id, symbol, venue, side, qty, status, reason, rationale, signal_snapshot, origin, created_at) "
                "VALUES('old',?,'AMD','NASDAQ','buy',1,'submitted','entry',?,'{}','agent',?)",
                (sid, "Entry signal for AMD. Sizing 30.0% of the strategy's $3,000 capital (~$900).\nThesis", clock.now()))
    size = autopsy.sizing(db.q1("SELECT * FROM orders WHERE id=?", (oid,)))
    assert size["target"] == 900 and size["reasons"] == []


def test_risk_and_liquidity_reductions_are_quoted_from_the_record(env):
    sid = make_strategy()
    oid = db.ex("INSERT INTO orders(client_order_id, strategy_id, symbol, venue, side, qty, status, reason, rationale, signal_snapshot, risk_check, status_note, origin, created_at) "
                "VALUES('cut',?,'AMD','NASDAQ','buy',4,'cancelled','entry','why',?,?,'Liquidity cap: filled 2, remainder cancelled.','agent',?)",
                (sid, db.dumps({"target_value": 5000}), db.dumps({"resized": True, "reason": "resized from 9 to 4 by strategy_allocation"}), clock.now()))
    assert autopsy.sizing(db.q1("SELECT * FROM orders WHERE id=?", (oid,)))["reasons"] == [
        "resized from 9 to 4 by strategy_allocation", "Liquidity cap: filled 2, remainder cancelled."]


def test_an_exit_has_no_target_to_reconcile(env):
    sid = make_strategy()
    oid = db.ex("INSERT INTO orders(client_order_id, strategy_id, symbol, venue, side, qty, status, reason, rationale, origin, created_at) "
                "VALUES('x',?,'AMD','NASDAQ','sell',1,'filled','exit rule','why','agent',?)", (sid, clock.now()))
    assert autopsy.sizing(db.q1("SELECT * FROM orders WHERE id=?", (oid,))) is None


def test_holding_the_same_symbols_is_measured_over_the_strategys_own_life(client):  # noqa: F811
    client.post("/api/login", json={"password": "correct horse"})
    now = int(clock.now()) // 900 * 900
    sid = make_strategy({"universe": ["AAPL", "MSFT"]})
    db.ex("UPDATE strategies SET probe=1, activated_at=? WHERE id=?", (now - 8 * 900, sid))
    put_bars("AAPL", [50.0] * 5 + [100.0] * 9 + [110.0], start=now - 15 * 900)  # the climb before the start does not count
    get = lambda: client.get(f"/api/strategies/{sid}").json().get("hold_return", "missing")  # noqa: E731
    assert get() is None  # MSFT has no price, and half a basket is not the same symbols
    put_bars("MSFT", [200.0] * 14 + [204.0], start=now - 15 * 900)
    assert get() == pytest.approx((0.10 + 0.02) / 2)
    db.ex("UPDATE strategies SET spec=json_set(spec,'$.direction','short') WHERE id=?", (sid,))
    assert get() is None  # holding is not what a short strategy could have done instead


def test_holding_ends_at_the_last_price_from_before_retirement(client):  # noqa: F811
    client.post("/api/login", json={"password": "correct horse"})
    now = int(clock.now()) // 900 * 900
    sid = make_strategy({"universe": ["AAPL"]})
    put_bars("AAPL", [100.0] * 6 + [110.0, 150.0], start=now - 8 * 900)
    retire = lambda at: db.ex("UPDATE strategies SET status='retired', activated_at=?, retired_at=? WHERE id=?", (now - 6 * 900 - 60, at, sid))  # noqa: E731
    get = lambda: client.get(f"/api/strategies/{sid}").json()["hold_return"]  # noqa: E731
    retire(now - 480)  # seven minutes into the bar that closes at 150
    assert get() == pytest.approx(0.10)
    retire(now)
    assert get() == pytest.approx(0.50)
    retire(now - 6 * 900 + 60)  # no bar both opened and closed during its life
    assert get() is None
