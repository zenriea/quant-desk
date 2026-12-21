import pytest

from conftest import make_strategy
from quantdesk import clock, db
from quantdesk.trading import ledger
from quantdesk.trading.autopsy import autopsies
from test_api import client  # noqa: F401  (fixture)


def fill(sid, side, qty, price, fee=0.0, rationale="why", rules=(), **ref):
    clock.advance(900)
    oid = db.ex("INSERT INTO orders(client_order_id,strategy_id,symbol,venue,side,qty,status,reason,rationale,signal_snapshot,"
                "origin,created_at) VALUES(?,?,'AAPL','NASDAQ',?,?,'submitted','r',?,?,'agent',?)",
                (f"o{clock.now()}", sid, side, qty, rationale, db.dumps({"rule_values": list(rules)}), clock.now()))
    return ledger.apply_fill(dict(db.q1("SELECT * FROM orders WHERE id=?", (oid,))), qty, price, fee, ref)


def expect(sid, **test):
    db.ex("UPDATE strategies SET expectations=? WHERE id=?", (db.dumps({"test": test}), sid))


def test_autopsy_explains_one_round_trip_and_matches_the_ledger(env):
    sid = make_strategy()
    expect(sid, avg_trade_return=0.01, win_rate=0.55, n_trades=120)
    fill(sid, "buy", 10, 100, 1, "Entry signal for AAPL.\nThesis: long text", ["rsi = 28 < 30 -> true"], spread_bps=10, slippage_bps=5)
    fill(sid, "buy", 10, 102, 1)
    fill(sid, "sell", 5, 110, 1)
    assert autopsies() == []  # still holding
    fill(sid, "sell", 15, 110, 1, "Exit signal for AAPL: exit rule.\nRule values: x")
    [t] = autopsies()
    assert t["pnl"] == pytest.approx(20 * 110 - 2020 - 4)
    assert t["pnl"] == pytest.approx(db.q1("SELECT realized_pnl p FROM positions WHERE strategy_id=?", (sid,))["p"])
    assert t["fees"] == 4 and t["slippage"] == pytest.approx(1000 * 10 / 1e4) and t["return"] == pytest.approx(t["pnl"] / 2022)
    assert t["entry"]["text"] == "Entry signal for AAPL." and t["entry"]["rules"] == ["rsi = 28 < 30 -> true"]
    assert t["exit"]["text"] == "Exit signal for AAPL: exit rule."
    assert "made money after costs" in t["verdict"] and "+1.00% per trade" in t["verdict"] and "better than average" in t["verdict"]


def test_second_trade_in_a_symbol_does_not_include_the_first(env):
    a, b = make_strategy(), make_strategy()
    for sid, exit_price in ((a, 110), (b, 100), (a, 100.05)):
        fill(sid, "buy", 1, 100)
        fill(sid, "sell", 1, exit_price, 0.10)
    latest, other, first = autopsies()
    assert [round(t["pnl"], 2) for t in (latest, other, first)] == [-0.05, -0.10, 9.90]
    assert "costs were larger than the gain" in latest["verdict"] and "no average trade" in latest["verdict"]
    assert [t["fill_id"] for t in autopsies(strategy_id=a)] == [latest["fill_id"], first["fill_id"]]
    assert autopsies(since=clock.now()) == []


def test_dividend_counts_only_for_the_trade_that_held_it(env):
    sid = make_strategy()
    fill(sid, "buy", 1, 100)
    held = clock.now() + 60
    fill(sid, "sell", 1, 99)
    fill(sid, "buy", 1, 100)
    fill(sid, "sell", 1, 99)
    row = db.ex("INSERT INTO corporate_actions(ts,symbol,kind,ratio,detail) VALUES(?,'AAPL','dividend',2,?)",
                (clock.now(), db.dumps({"holders_as_of": held, "credits": {str(sid): 2.0}})))
    db.ex("INSERT INTO corporate_actions(ts,symbol,kind,ratio,detail) VALUES(?,'AAPL','dividend',2.5,?)",
          (clock.now(), db.dumps({"revision_of": row, "credits": {str(sid): 0.5}})))
    second, first = autopsies()
    assert (first["dividends"], first["pnl"]) == (2.5, 1.5) and (second["dividends"], second["pnl"]) == (0, -1)


def test_trades_and_graveyard_endpoints(client):  # noqa: F811
    client.post("/api/login", json={"password": "correct horse"})
    from quantdesk.trading import live
    now = clock.now()
    for hid, title in ((1, "Dip buying"), (2, "Momentum")):
        db.ex("INSERT INTO hypotheses(id,created_at,venue,title,rationale,prediction,status,author) "
              "VALUES(?,?,'NASDAQ',?,'r','p','rejected','llm')", (hid, now, title))
        db.ex("INSERT INTO experiments(id,hypothesis_id,created_at,venue,kind,spec,spec_hash,status,test,gates,completed_at) "
              "VALUES(?,?,?,'NASDAQ','dsl','{}','h','failed',?,?,?)",
              (hid, hid, now, db.dumps({"total_return": -0.02}), db.dumps({"failed": ["test_sharpe"], "checks": []}), now))
        db.ex("INSERT INTO decisions(ts,kind,subject_type,subject_id,rationale,details,author) "
              "VALUES(?,'reject','experiment',?,'r',?,'llm')", (now, hid, db.dumps({"lessons": [f"lesson {hid}"]})))
    sid = make_strategy()  # from experiment 1
    fill(sid, "buy", 1, 100)
    fill(sid, "sell", 1, 101)
    assert [g["type"] for g in client.get("/api/graveyard").json()] == ["experiment"]  # a live strategy is not dead
    live.retire_strategy(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))), "operator", origin="operator")
    strategy, experiment = client.get("/api/graveyard").json()
    assert (strategy["type"], strategy["title"], strategy["ending"]) == ("strategy", "Dip buying", "Retired by the operator.")
    assert strategy["lessons"] == ["lesson 1"] and strategy["closed_trades"] == 1
    assert (experiment["id"], experiment["failed_gates"], experiment["lessons"]) == (2, ["test_sharpe"], ["lesson 2"])
    db.ex("INSERT INTO decisions(ts,kind,subject_type,subject_id,rationale,details,author) "
          "VALUES(?,'review_retire','strategy',?,'r',?,'llm')", (now, sid, db.dumps({"lessons": ["live lesson"]})))
    assert client.get("/api/graveyard").json()[0]["lessons"] == ["live lesson"]
    [trade] = client.get(f"/api/trades?strategy_id={sid}").json()
    assert trade["pnl"] == 1 and client.get("/api/trades?strategy_id=99").json() == []
