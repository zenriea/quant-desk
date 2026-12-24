import pytest

from conftest import NASDAQ_OPEN_TS, make_strategy, put_bars, put_quote


def _setup(symbol="AAPL", tf="15m"):
    put_bars(symbol, [100 + i * 0.1 for i in range(40)], tf, volume=5e7)


def test_order_waits_for_latency_and_fresh_quote(env):
    from quantdesk import clock, db
    from quantdesk.trading import execution, oms
    _setup()
    sid = make_strategy()
    put_quote("AAPL", 100.0, 100.02)
    o = oms.create_order(symbol="AAPL", side="buy", qty=10, reason="entry", rationale="why", idem_key="k1", strategy_id=sid)
    assert o["status"] == "submitted"
    assert execution.process_orders() == []           # latency not elapsed
    clock.advance(3)
    assert execution.process_orders() == []           # quote observed BEFORE eligibility: not usable
    put_quote("AAPL", 101.0, 101.02)                    # fresh quote after eligibility
    fills = execution.process_orders()
    assert len(fills) == 1
    f = db.q1("SELECT * FROM fills")
    assert f["price"] > 101.02                          # paid the ask plus impact
    assert f["ref_ask"] == 101.02
    # intent journal entry precedes fill entry
    kinds = [r["kind"] for r in db.q("SELECT kind FROM journal ORDER BY id")]
    assert kinds.index("intent") < kinds.index("fill")


def test_duplicate_order_prevention(env):
    from quantdesk import db
    from quantdesk.trading import oms
    _setup()
    sid = make_strategy()
    put_quote("AAPL", 100.0, 100.02)
    a = oms.create_order(symbol="AAPL", side="buy", qty=10, reason="entry", rationale="why", idem_key="same", strategy_id=sid)
    b = oms.create_order(symbol="AAPL", side="buy", qty=10, reason="entry", rationale="why", idem_key="same", strategy_id=sid)
    assert a["id"] == b["id"] and b.get("duplicate")
    assert db.q1("SELECT COUNT(*) n FROM orders")["n"] == 1


def test_nasdaq_order_after_close_waits_for_session(env):
    from quantdesk import clock, venues
    from quantdesk.trading import execution, oms
    _setup()
    sid = make_strategy()
    evening = NASDAQ_OPEN_TS + 8 * 3600          # 18:00 New York
    clock.set_fixed(evening)
    put_quote("AAPL", 100.0, 100.02)
    o = oms.create_order(symbol="AAPL", side="buy", qty=10, reason="entry", rationale="why", idem_key="eve", strategy_id=sid)
    assert o["status"] == "submitted"
    assert o["eligible_at"] >= venues.next_open(evening)
    clock.advance(3600)
    put_quote("AAPL", 100.0, 100.02)
    assert execution.process_orders() == []      # still closed
    clock.set_fixed(o["eligible_at"] + 1)
    put_quote("AAPL", 100.0, 100.02)
    assert len(execution.process_orders()) == 1


def test_ttl_expiry_resets_state(env):
    from quantdesk import clock, db
    from quantdesk.trading import execution, oms
    _setup()
    sid = make_strategy()
    db.ex("INSERT INTO strategy_state(strategy_id, symbol, in_position) VALUES(?, 'AAPL', 1)", (sid,))
    put_quote("AAPL", 100.0, 100.02)
    o = oms.create_order(symbol="AAPL", side="buy", qty=10, reason="entry", rationale="why", idem_key="ttl", strategy_id=sid)
    clock.advance(10_000)  # past TTL, no fresh quote
    execution.process_orders()
    assert db.q1("SELECT status FROM orders WHERE id=?", (o["id"],))["status"] == "expired"
    assert db.q1("SELECT in_position FROM strategy_state WHERE strategy_id=?", (sid,))["in_position"] == 0


def test_liquidity_cap_partial_fill(env):
    from quantdesk import clock, db
    from quantdesk.trading import execution, oms
    put_bars("AAPL", [100.0] * 40, volume=1000 / 26)   # ADV ~ $100k -> 1% = $1k
    sid = make_strategy(allocation=50000)
    put_quote("AAPL", 100.0, 100.02)
    o = oms.create_order(symbol="AAPL", side="buy", qty=50, reason="entry", rationale="why", idem_key="liq", strategy_id=sid)
    clock.advance(3)
    put_quote("AAPL", 100.0, 100.02)
    execution.process_orders()
    o = dict(db.q1("SELECT * FROM orders WHERE id=?", (o["id"],)))
    assert 0 < o["filled_qty"] <= 10 and o["status"] == "cancelled"


def test_unusable_quote_falls_back_to_fresh_last_trade(env):
    from quantdesk import clock, db
    from quantdesk.trading import execution, oms
    _setup()
    sid = make_strategy()
    put_quote("AAPL", 100.0, 100.02)
    oms.create_order(symbol="AAPL", side="buy", qty=5, reason="entry", rationale="why", idem_key="fb", strategy_id=sid)
    clock.advance(3)
    put_quote("AAPL", 90.0, 110.0, last=100.0)        # 2000bp wide IEX quote
    execution.process_orders()
    f = db.q1("SELECT * FROM fills")
    assert "last trade" in f["price_basis"] and f["price"] < 101


def test_emergency_stop_cancels_at_fill_time(env):
    from quantdesk import clock, db, settings
    from quantdesk.trading import execution, oms
    _setup()
    sid = make_strategy()
    put_quote("AAPL", 100.0, 100.02)
    o = oms.create_order(symbol="AAPL", side="buy", qty=5, reason="entry", rationale="why", idem_key="es", strategy_id=sid)
    settings.operator_update("agent", {"emergency_stop": True})
    clock.advance(3)
    put_quote("AAPL", 100.0, 100.02)
    execution.process_orders()
    assert db.q1("SELECT status FROM orders WHERE id=?", (o["id"],))["status"] == "cancelled"
    assert db.q1("SELECT COUNT(*) n FROM fills")["n"] == 0


def test_costs_model():
    from quantdesk.config import DEFAULT_SETTINGS
    from quantdesk.trading import costs
    c = DEFAULT_SETTINGS["costs"]["NASDAQ"]
    assert costs.fees("NASDAQ", "buy", 100, 100, c) == 0.0
    sell = costs.fees("NASDAQ", "sell", 100, 100, c)
    assert sell == pytest.approx(10000 * 20.6 / 1e6 + 100 * 0.000195)
    assert costs.fees("NASDAQ", "sell", 1e6, 1, c) >= 9.79  # TAF capped, SEC fee not
    k = DEFAULT_SETTINGS["costs"]["CRYPTO"]
    assert costs.fees("CRYPTO", "buy", 1, 10000, k) == pytest.approx(25.0)
    assert costs.impact_bps(1e6, 1e8, 0.02, c) > costs.impact_bps(1e4, 1e8, 0.02, c)


@pytest.mark.parametrize("change", ["position", "gross", "crypto", "allocation", "strategy", "order"])
def test_fill_rechecks_changed_limits_and_cancels_remainder(env, change):
    from quantdesk import clock, db, settings
    from quantdesk.trading import execution, oms
    crypto = change == "crypto"
    symbol = "BTC-USD" if crypto else "AAPL"
    put_bars(symbol, [100.0] * 40, volume=5e7)
    sid = make_strategy(venue="CRYPTO" if crypto else "NASDAQ")
    put_quote(symbol, 100, 100)
    order = oms.create_order(symbol=symbol, side="buy", qty=50, reason="entry", rationale="test",
                             idem_key="limit-change", strategy_id=sid)
    assert order["status"] == "submitted"
    if change == "allocation":
        db.ex("UPDATE strategies SET allocation=1000 WHERE id=?", (sid,))
    else:
        key = {"position": "max_position_pct", "gross": "max_gross_pct", "crypto": "max_crypto_pct",
               "strategy": "max_strategy_pct",
               "order": "max_order_usd"}[change]
        settings.operator_update("risk", {key: 1000 if change == "order" else 0.01})
    clock.advance(3)
    put_quote(symbol, 100, 100)
    fills = execution.process_orders()
    assert len(fills) == 1
    fill = db.q1("SELECT * FROM fills WHERE order_id=?", (order["id"],))
    assert fill["qty"] * fill["price"] + fill["fee"] <= 1000 + 1e-6
    assert db.q1("SELECT status FROM orders WHERE id=?", (order["id"],))["status"] == "cancelled"
    assert db.q1("SELECT COUNT(*) n FROM risk_events WHERE kind='fill_risk_check'")["n"] == 1


def test_fill_resizes_after_price_gap_and_keeps_other_orders_reserved(env):
    from quantdesk import clock, db, settings
    from quantdesk.trading import execution, oms
    _setup()
    settings.operator_update("risk", {"max_position_pct": 0.10})
    sid = make_strategy()
    put_quote("AAPL", 100, 100)
    orders = [oms.create_order(symbol="AAPL", side="buy", qty=50, reason="entry", rationale="test",
                               idem_key=f"gap-{i}", strategy_id=sid) for i in range(2)]
    clock.advance(3)
    put_quote("AAPL", 150, 150)
    execution.process_orders()
    fills = db.q("SELECT * FROM fills ORDER BY id")
    assert fills and fills[0]["qty"] <= 16  # $10k cap minus the other order's $7.5k reservation
    assert sum(f["qty"] * f["price"] + f["fee"] for f in fills) <= 10000 + 1e-6
    assert db.q1("SELECT status FROM orders WHERE id=?", (orders[0]["id"],))["status"] == "cancelled"
    # Cancelling the first remainder releases room for the second order.
    assert db.q1("SELECT status FROM orders WHERE id=?", (orders[1]["id"],))["status"] == "filled"


def test_fill_does_not_double_count_itself_or_apply_submission_rate_again(env):
    from quantdesk import clock, db, settings
    from quantdesk.trading import execution, oms
    _setup()
    settings.operator_update("risk", {"max_orders_per_hour": 1})
    sid = make_strategy(allocation=1000)
    put_quote("AAPL", 100, 100)
    order = oms.create_order(symbol="AAPL", side="buy", qty=9, reason="entry", rationale="test",
                             idem_key="own-reservation", strategy_id=sid)
    clock.advance(3)
    put_quote("AAPL", 100, 100)
    assert len(execution.process_orders()) == 1
    assert db.q1("SELECT status FROM orders WHERE id=?", (order["id"],))["status"] == "filled"


def test_fill_rejects_when_operator_removes_all_exposure_room(env):
    from quantdesk import clock, db, settings
    from quantdesk.trading import execution, oms
    _setup()
    sid = make_strategy()
    put_quote("AAPL", 100, 100)
    order = oms.create_order(symbol="AAPL", side="buy", qty=10, reason="entry", rationale="test",
                             idem_key="no-room", strategy_id=sid)
    settings.operator_update("risk", {"max_gross_pct": 0})
    clock.advance(3)
    put_quote("AAPL", 100, 100)
    assert execution.process_orders() == []
    assert db.q1("SELECT status FROM orders WHERE id=?", (order["id"],))["status"] == "cancelled"


def test_fill_reports_unpriced_pending_order_without_claiming_operator_pause(env):
    from quantdesk import clock, db, settings
    from quantdesk.trading import execution, oms
    sid = make_strategy()
    put_quote("AAPL", 100, 100)
    legacy = oms.create_order(symbol="AAPL", side="buy", qty=10, reason="entry", rationale="test",
                              idem_key="unpriced-legacy", strategy_id=sid)
    put_quote("MSFT", 100, 100)
    order = oms.create_order(symbol="MSFT", side="buy", qty=10, reason="entry", rationale="test",
                             idem_key="blocked-by-legacy", strategy_id=sid)
    assert order["status"] == "submitted"
    db.ex("UPDATE orders SET signal_snapshot='{}' WHERE id=?", (legacy["id"],))
    db.ex("DELETE FROM quotes WHERE symbol='AAPL'")
    clock.advance(3)
    put_quote("MSFT", 100, 100)
    assert execution.process_orders() == []
    cancelled = db.q1("SELECT status, status_note FROM orders WHERE id=?", (order["id"],))
    assert cancelled["status"] == "cancelled"
    assert "pending buy without a reference price" in cancelled["status_note"]
    assert "paused" not in cancelled["status_note"]
    decision = db.loads(db.q1("SELECT detail FROM risk_events WHERE order_id=? AND kind='fill_risk_check'",
                              (order["id"],))["detail"])
    assert any(c["check"] == "pending_buy_priced" and not c["pass"] for c in decision["checks"])
    assert settings.get("agent")["paused"] is False


def test_one_failing_fill_does_not_roll_back_the_other_orders(env, monkeypatch):
    from quantdesk import clock, db
    from quantdesk.trading import execution, ledger, oms
    _setup("AAPL")
    _setup("MSFT")
    sid = make_strategy({"universe": ["AAPL", "MSFT"]})
    put_quote("AAPL", 100.0, 100.02)
    put_quote("MSFT", 100.0, 100.02)
    bad = oms.create_order(symbol="AAPL", side="buy", qty=10, reason="entry", rationale="why", idem_key="bad", strategy_id=sid)
    good = oms.create_order(symbol="MSFT", side="buy", qty=10, reason="entry", rationale="why", idem_key="good", strategy_id=sid)
    clock.advance(3)
    put_quote("AAPL", 100.0, 100.02)
    put_quote("MSFT", 100.0, 100.02)

    real_fill = ledger.apply_fill

    def flaky_fill(order, qty, price, fee, ref):
        fid = real_fill(order, qty, price, fee, ref)  # writes a fill, cash and position...
        if order["symbol"] == "AAPL":
            raise ValueError("booking failed")       # ...then fails: all of it must be undone
        return fid

    monkeypatch.setattr(ledger, "apply_fill", flaky_fill)
    fills = execution.process_orders()

    assert [f["order_id"] for f in fills] == [good["id"]]
    assert [r["symbol"] for r in db.q("SELECT symbol FROM fills")] == ["MSFT"]
    assert db.q1("SELECT COUNT(*) n FROM positions WHERE symbol='AAPL' AND qty>0")["n"] == 0
    row = db.q1("SELECT status, status_note FROM orders WHERE id=?", (bad["id"],))
    assert row["status"] == "cancelled" and "booking failed" in row["status_note"]
    assert db.q1("SELECT status FROM orders WHERE id=?", (good["id"],))["status"] == "filled"


def test_fractional_shares_allows_small_probe_to_buy_high_priced_stock(env):
    from quantdesk import clock, db, settings
    from quantdesk.marketdata import freshness
    from quantdesk.trading import execution, live
    exp = freshness.expected_last_bar("NASDAQ", clock.now())
    put_bars("COST", [900.0] * 40, start=exp - 39 * 900)
    put_bars("QQQ", [500.0] * 40, start=exp - 39 * 900)
    put_quote("COST", 900.0, 900.10)
    # $3,000 probe x 0.25 weight = $750 notional (< 1 whole share of $900 COST).
    spec = {"name": "probe_frac", "venue": "NASDAQ", "universe": ["COST"], "kind": "dsl",
            "entry": "close > 0", "exit": "close < 0",
            "sizing": {"method": "fixed", "weight": 0.25, "max_weight": 0.25}, "params": {}, "fixed_params": {}}
    sid = make_strategy(spec, allocation=3000.0, venue="NASDAQ")
    db.ex("UPDATE strategies SET last_signal_bar=0 WHERE id=?", (sid,))
    strat = dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,)))
    # Whole shares (default): skipped because floor(750/900) == 0.
    res_whole = live.evaluate_strategy(strat)
    assert res_whole["orders"] == []
    # Fractional shares enabled: buys 0.833333 shares and fills cleanly.
    settings.operator_update("execution", {"fractional_shares": True})
    db.ex("UPDATE strategies SET last_signal_bar=0 WHERE id=?", (sid,))
    strat = dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,)))
    res_frac = live.evaluate_strategy(strat)
    assert len(res_frac["orders"]) == 1
    order = db.q1("SELECT status, qty FROM orders WHERE id=?", (res_frac["orders"][0],))
    assert order["status"] == "submitted" and order["qty"] == pytest.approx(0.833333, rel=1e-5)
    clock.advance(3)
    put_quote("COST", 900.0, 900.10)
    fills = execution.process_orders()
    assert len(fills) == 1 and fills[0]["qty"] == pytest.approx(0.833333, rel=1e-5)


def test_zero_volume_blocks_entries_instead_of_skipping_the_cap(env):
    from quantdesk import clock, db
    from quantdesk.trading import execution, oms
    put_bars("AAPL", [100.0] * 40, volume=0)   # known zero ADV (not unknown)
    sid = make_strategy(allocation=50000)
    put_quote("AAPL", 100.0, 100.02)
    o = oms.create_order(symbol="AAPL", side="buy", qty=50, reason="entry", rationale="why", idem_key="zadv", strategy_id=sid)
    clock.advance(3)
    put_quote("AAPL", 100.0, 100.02)
    execution.process_orders()
    o = dict(db.q1("SELECT * FROM orders WHERE id=?", (o["id"],)))
    assert o["filled_qty"] == 0 and o["status"] == "cancelled"
