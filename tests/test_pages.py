"""The research funnel and the intended-versus-actual table use recorded results only."""
import pytest

from conftest import make_strategy
from quantdesk import clock, db
from quantdesk.agent.review import behavior, live_stats
from quantdesk.trading import ledger
from test_api import client  # noqa: F401


def _experiment(n, status, failed=None):
    db.ex("INSERT INTO hypotheses(id,created_at,venue,title,rationale,prediction,status,author) VALUES(?,?,'NASDAQ','t','r','p','x','llm')", (n, clock.now()))
    db.ex("INSERT INTO experiments(id,hypothesis_id,created_at,venue,kind,spec,spec_hash,status,gates) VALUES(?,?,?,'NASDAQ','dsl','{}','h',?,?)",
          (n, n, clock.now(), status, None if failed is None else db.dumps({"failed": failed, "checks": []})))


def test_the_funnel_counts_ideas_and_only_recorded_gate_failures(client):  # noqa: F811
    assert client.get("/api/research/summary").status_code == 401
    client.post("/api/login", json={"password": "correct horse"})
    for n, (status, failed) in enumerate([("passed", []), ("failed", ["deflated_psr"]), ("failed", ["deflated_psr", "test_sharpe"]),
                                          ("failed", None), ("error", None), ("running", None)], 901):
        _experiment(n, status, failed)
    before = client.get("/api/research/summary").json()
    _live, probe, retired = make_strategy(), make_strategy(), make_strategy()
    db.ex("UPDATE strategies SET probe=1 WHERE id IN (?,?)", (probe, retired))
    db.ex("UPDATE strategies SET status='retired' WHERE id=?", (retired,))
    r = client.get("/api/research/summary").json()
    assert (r["passed"], r["failed"], r["errors"]) == (1, 3, 1)
    assert r["proposed"] >= 6
    assert (r["live"] - before["live"], r["probes"] - before["probes"], r["probes_ever"] - before["probes_ever"]) == (1, 1, 2)
    assert r["gate_failures"] == [{"gate": "deflated_psr", "n": 2, "sole": 1, "latest": 903}, {"gate": "test_sharpe", "n": 1, "sole": 0, "latest": 903}]
    assert r["failed_without_gates"] == 1  # said, not guessed


def _fill(sid, side, reason, **ref):
    clock.advance(43200)
    oid = db.ex("INSERT INTO orders(client_order_id,strategy_id,symbol,venue,side,qty,status,reason,rationale,origin,created_at) "
                "VALUES(?,?,'AAPL','NASDAQ',?,1,'submitted',?,'why','agent',?)", (f"o{clock.now()}", sid, side, reason, clock.now()))
    ledger.apply_fill(dict(db.q1("SELECT * FROM orders WHERE id=?", (oid,))), 1, 100, 0, ref)


@pytest.mark.parametrize("venue, bars, hours, days", [("NASDAQ", 4, 1, 4 / 26), ("NASDAQ", 52, 13, 2), ("CRYPTO", 4, 1, 1 / 24), ("CRYPTO", 192, 48, 2)])
def test_a_time_limit_is_given_in_trading_hours_and_sessions(env, venue, bars, hours, days):
    b = behavior(dict(db.q1("SELECT * FROM strategies WHERE id=?", (make_strategy({"max_hold_bars": bars}, venue=venue),))))
    assert (b["max_hold_hours"], b["max_hold_days"]) == (hours, pytest.approx(days))


def test_behavior_compares_the_rules_and_the_test_with_the_fills(env):
    sid = make_strategy({"max_hold_bars": 52, "stop_loss_pct": .05})
    db.ex("UPDATE strategies SET expectations=? WHERE id=?",
          (db.dumps({"test": {"n_trades": 30}, "windows": {"test": {"start": 0, "end": 90 * 86400}}}), sid))
    read = lambda: behavior(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))))
    fresh = read()
    assert fresh["avg_hold_days"] is None and fresh["exits"] == [] and fresh["paid_cost_bps"] is None
    assert (fresh["max_hold_bars"], fresh["max_hold_days"], fresh["test_trades"], fresh["test_days"]) == (52, 2, 30, 90)
    assert fresh["exit_rules"] == {"exit rule": True, "stop-loss": .05, "take-profit": None, "time limit": 52, "rotation": None}
    assert fresh["assumed_cost_bps"] == 3
    _fill(sid, "buy", "entry", spread_bps=4, slippage_bps=1)
    _fill(sid, "sell", "stop-loss 5%", spread_bps=8, slippage_bps=3)
    _fill(sid, "buy", "entry")  # no quote was recorded, so it does not count as free
    b = read()
    assert b["avg_hold_days"] == pytest.approx(.5) and b["trades_measured"] == 1
    assert b["exits"] == [{"reason": "stop-loss 5%", "n": 1}]
    assert b["paid_cost_bps"] == pytest.approx(5) and b["fills_measured"] == 2


def test_both_halves_of_a_pair_are_one_closed_trade(env):
    sid = make_strategy({"direction": "pair", "universe": ["AAPL", "MSFT"]})
    for _ in range(2):  # each half closes on its own
        _fill(sid, "buy", "entry")
        _fill(sid, "sell", "exit")
    strat = dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,)))
    assert behavior(strat)["trades_measured"] == live_stats(strat)["closed_trades"] == 1
