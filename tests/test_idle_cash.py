"""Idle cash in QQQ: its own sleeve, its own cap, and never in the way of strategies."""
import pytest

from conftest import make_strategy, put_quote
from quantdesk import clock, db, settings
from quantdesk.trading import corporate, execution, idle_cash, ledger, live, mtm, risk
from test_api import client  # noqa: F401  (fixture)


def share(value):
    settings.operator_update("risk", {"idle_cash_qqq_pct": value})


def run(price=500.0, rounds=8):
    """Rebalance and fill until nothing more happens, one quarter hour at a time."""
    for _ in range(rounds):
        put_quote("QQQ", price, price)
        idle_cash.rebalance()
        clock.advance(3)
        put_quote("QQQ", price, price)
        execution.process_orders()
        clock.advance(897)
    put_quote("QQQ", price, price)


def held(price=500.0):
    return ledger.sleeve_qty(ledger.OPERATOR_SLEEVE, "QQQ") * price


def orders(where="1=1"):
    return db.q(f"SELECT * FROM orders WHERE {where} ORDER BY id")


def test_off_by_default(env):
    run()
    assert settings.get("risk")["idle_cash_qqq_pct"] == 0 and not orders()


def test_buys_the_share_of_idle_cash_in_its_own_sleeve(env):
    sid = make_strategy(allocation=10_000)
    share(0.4)
    run()
    assert held() == pytest.approx(0.4 * 90_000, abs=1_000)
    assert all(o["qty"] * 500 <= 20_000 and o["status"] == "filled" for o in orders())
    assert ledger.sleeve_equity(sid, 10_000)["equity"] == 10_000
    assert ledger.integrity_check()["ok"] and not db.q("SELECT 1 FROM completed_trades")


def test_sells_when_a_strategy_is_given_money(env):
    share(0.4)
    run()
    before = held()
    make_strategy(allocation=25_000)
    run()
    assert held() == pytest.approx(0.4 * 75_000, abs=1_100) and held() < before
    assert not db.q("SELECT 1 FROM completed_trades") and ledger.integrity_check()["ok"]


def test_leaves_strategies_their_full_room_under_the_gross_limit(env):
    share(1.0)
    make_strategy(allocation=25_000)
    run()
    assert held() + 25_000 <= 80_000  # max gross is 80%
    put_quote("AAPL", 100, 100)
    sid = db.q1("SELECT id FROM strategies")["id"]
    assert risk.check(risk.OrderRequest("AAPL", "buy", 140, 100, sid)).qty == 140
    make_strategy(allocation=25_000)
    make_strategy(allocation=25_000)
    make_strategy(allocation=5_000)
    run()
    assert held() == pytest.approx(0, abs=1_000)  # everything is promised to strategies


def test_position_limits_are_separate(env):
    share(0.4)
    run()
    sid = make_strategy({"universe": ["QQQ"]}, allocation=20_000)
    put_quote("QQQ", 500, 500)
    strategy = risk.check(risk.OrderRequest("QQQ", "buy", 40, 500, sid))
    assert strategy.approved and strategy.qty == 29  # its own 15%, idle QQQ not counted
    idle = risk.check(risk.OrderRequest("QQQ", "buy", 40, 500, None))
    assert idle.qty * 500 + held() <= 40_100  # its cap is the share itself
    assert "idle_cash_qqq_pct" in {c["check"] for c in idle.checks}


def test_profit_and_dividends_stay_out_of_strategy_results(env):
    sid = make_strategy(allocation=10_000)
    share(0.4)
    run()
    qty = held() / 500
    put_quote("QQQ", 550, 550)
    mtm.snapshot()
    snap = db.q1("SELECT * FROM equity_snapshots ORDER BY ts DESC LIMIT 1")
    assert snap["idle_value"] == pytest.approx(qty * 550)
    assert snap["idle_pnl"] == pytest.approx(snap["equity"] - 100_000) and snap["idle_pnl"] > 3_000
    from quantdesk.marketdata.base import CashDividend
    before = ledger.sleeve_equity(ledger.OPERATOR_SLEEVE, 0)["realized"]
    clock.advance(86_400)
    corporate.apply_dividend(CashDividend("QQQ", "2026-11-12", 0.7))
    assert ledger.sleeve_equity(ledger.OPERATOR_SLEEVE, 0)["realized"] - before == pytest.approx(0.7 * qty)
    assert ledger.sleeve_equity(sid, 10_000)["equity"] == 10_000 and ledger.integrity_check()["ok"]


def test_halts_stop_buying_quietly_and_never_force_a_sale(env):
    share(0.4)
    run(rounds=1)
    value, n = held(), len(orders())
    for block in (lambda: db.set_meta("drawdown_halt", "1"),
                  lambda: settings.operator_update("agent", {"paused": True})):
        block()
        run(rounds=2)
        db.set_meta("drawdown_halt", "0")
        assert held() == value and len(orders()) == n  # no pile of rejected orders either


def test_turning_it_off_sells_everything_even_while_paused(env):
    settings.operator_update("execution", {"fractional_shares": True})
    share(0.4)
    run(price=333.33)
    settings.operator_update("agent", {"paused": True})
    share(0.0)
    run(price=333.33)
    assert held() == 0 and ledger.integrity_check()["ok"]


def test_no_trade_while_the_market_is_closed_or_the_gap_is_small(env):
    share(0.4)
    run()
    n = len(orders())
    share(0.39)
    run()
    assert len(orders()) == n
    share(0.6)
    clock.advance(12 * 3600)  # night
    put_quote("QQQ", 500, 500)
    idle_cash.rebalance()
    assert len(orders()) == n


def test_flatten_all_sells_it_and_retries_until_flat(client):  # noqa: F811
    client.post("/api/login", json={"password": "correct horse"})
    share(0.4)
    run()
    assert client.post("/api/control/flatten_all", headers={"X-QD": "1"}).status_code == 200
    clock.advance(1200)  # no usable quote: the first sell expires
    execution.process_orders()
    assert orders("side='sell'")[-1]["status"] == "expired" and held() > 0
    settings.operator_update("agent", {"paused": False})
    run(rounds=1)
    assert held() > 0 and not orders("side='buy' AND status='submitted'")  # does not buy back before it is flat
    live.reconcile_flattening()
    clock.advance(3)
    put_quote("QQQ", 500, 500)
    execution.process_orders()
    assert held() == 0 and orders()[-1]["strategy_id"] is None
    live.reconcile_flattening()
    assert not db.get_meta("flatten_pending:0")


def test_state_shows_idle_cash_apart_from_strategies(client):  # noqa: F811
    client.post("/api/login", json={"password": "correct horse"})
    share(0.4)
    run()
    put_quote("QQQ", 550, 550)
    s = client.get("/api/state").json()
    [p] = s["positions"]
    assert p["idle"] and p["strategy"] == "Idle cash" and p["entry_order_id"] and p["entry_rationale"]
    assert s["account"]["idle"]["pnl"] == pytest.approx(s["account"]["pnl"]) and s["account"]["idle"]["share"] == 0.4
    mtm.snapshot()
    assert client.get("/api/equity").json()[-1]["idle_pnl"] == pytest.approx(s["account"]["pnl"])


def test_the_analyst_is_told_it_is_not_a_strategy_position(env):
    from quantdesk.agent.qa import gather
    from quantdesk.agent.research_loop import portfolio_summary
    assert "idle_cash_held_in_QQQ" not in portfolio_summary()
    make_strategy()
    share(0.4)
    run()
    assert portfolio_summary()["idle_cash_held_in_QQQ"] == pytest.approx(held(), abs=1)
    assert [s["name"] for s in gather("What do we own?")["strategies"]] == ["t"]
