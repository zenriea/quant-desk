"""The time machine: a rewind must equal what the desk showed at that moment, whatever happened later."""
import inspect
from fractions import Fraction

import pytest

from conftest import make_strategy, put_quote
from quantdesk import clock, db, settings, timemachine
from quantdesk.trading import corporate, ledger, live, mtm, oms


def seen(at):
    """Everything except the two fields that say where now is."""
    return {k: v for k, v in timemachine.rewind(at).items() if k not in ("now", "later")}


def order(sid, side, qty, symbol="AAPL"):
    oid = db.ex("INSERT INTO orders(client_order_id, strategy_id, symbol, venue, side, qty, status, reason, rationale, origin, created_at) "
                "VALUES(?,?,?,'NASDAQ',?,?,'submitted','t','t','agent',?)", (f"{sid}{side}{clock.now()}", sid, symbol, side, qty, clock.now()))
    return dict(db.q1("SELECT * FROM orders WHERE id=?", (oid,)))


def believe(*statements):
    from quantdesk.agent.research_loop import _save_beliefs
    evidence = db.q1("SELECT id FROM orders LIMIT 1")["id"]
    _save_beliefs([{"statement": s, "confidence": "low", "evidence": [f"order:{evidence}"]} for s in statements], "NASDAQ", "rules", None)


def test_a_rewind_is_what_was_seen_then_whatever_happened_later(env):
    moments = []

    def now_is_right():
        """The rewind to this moment matches the live tables; keep it to compare after everything else has happened."""
        r = seen(clock.now())
        held = {(p["strategy_id"], p["symbol"]): p["qty"] for p in r["positions"]}
        assert held == pytest.approx({(p["strategy_id"], p["symbol"]): p["qty"] for p in ledger.sleeve_positions()})
        assert {o["id"]: o["filled"] for o in r["orders"]} == {o["id"]: o["filled_qty"] for o in db.q(
            "SELECT id, filled_qty FROM orders WHERE status IN ('intent','submitted','partially_filled')")}
        names = {"active": "live", "incubating": "waiting", "retired": "retired"}
        assert {s["id"]: (s["status"], pytest.approx(s["allocation"])) for s in r["strategies"]} == {
            s["id"]: (names[s["status"]], s["allocation"]) for s in db.q("SELECT id, status, allocation FROM strategies")}
        assert {b["id"] for b in r["beliefs"]} == {b["id"] for b in db.q("SELECT id FROM beliefs WHERE status='active'")}
        assert {k: r["controls"][k] for k in ("paused", "emergency_stop")} == settings.get("agent")
        moments.append((clock.now(), r))
        clock.advance(1)

    def later(seconds=3600):
        clock.advance(seconds)
        put_quote("AAPL", 100 + len(moments), 100.1 + len(moments))
        mtm.snapshot()
        clock.advance(60)

    put_quote("AAPL", 100, 100.1)
    now_is_right()
    first = make_strategy()
    waiting = make_strategy(allocation=0)
    db.ex("UPDATE strategies SET status='incubating' WHERE id=?", (waiting,))  # it still carries an activation time
    buy = order(first, "buy", 10)
    now_is_right()
    later()
    ledger.apply_fill(buy, 4, 100.0, 1.0, {})
    now_is_right()
    later()
    ledger.apply_fill(buy, 6, 101.0, 1.0, {})
    believe(*(f"{w}one {w}two {w}three" for w in ("alpha", "beta", "gamma", "delta", "eps", "zeta", "eta", "theta", "iota")))
    settings.operator_update("agent", {"paused": True})
    now_is_right()
    assert len(moments[-1][1]["beliefs"]) == 8
    later()
    believe("gammaone gammatwo gammathree again", "Something else entirely holds")
    settings.operator_update("agent", {"paused": False})
    with db.tx():  # what a review does when it cuts a strategy
        ledger.mark_sleeve_peak(first, 20000.0, 10000.0)
        db.ex("UPDATE strategies SET allocation=10000 WHERE id=?", (first,))
    now_is_right()
    later()
    db.ex("UPDATE strategies SET status='active', allocation=5000, activated_at=? WHERE id=?", (clock.now(), waiting))
    now_is_right()
    clock.advance(30)
    corporate.apply_split("AAPL", Fraction(4), "test")
    now_is_right()
    assert moments[-1][1]["positions"][0]["qty"] == 40 and moments[-1][1]["positions"][0]["mark"] is None  # old price, new shares
    later()
    now_is_right()
    live.retire_strategy(dict(db.q1("SELECT * FROM strategies WHERE id=?", (first,))), "done")
    settings.operator_update("agent", {"emergency_stop": True, "paused": True})
    oms.cancel_all("stop")
    later()
    now_is_right()

    for at, then in moments:
        assert seen(at) == then
    assert seen(moments[2][0])["positions"][0]["qty"] == 4 and seen(moments[2][0])["account"]["at"] < moments[2][0]


def test_a_later_rejudge_does_not_change_the_verdict_seen_before_it(env, monkeypatch):
    from quantdesk.agent import research_loop
    from test_agent import _seed_nasdaq
    _seed_nasdaq()
    research_loop.research_cycle("NASDAQ")
    e = db.q1("SELECT id, status, gates FROM experiments")
    assert e["status"] == "failed"
    before, then = clock.now(), seen(clock.now())
    assert then["research"]["latest"][0]["status"] == "failed" and (then["research"]["tested"], then["research"]["passed"]) == (1, 0)
    clock.advance(3600)
    checks = [dict(c, **{"pass": True}) for c in db.loads(e["gates"])["checks"]]
    monkeypatch.setattr(research_loop.G, "evaluate", lambda res, g: {"passed": True, "checks": checks, "failed": []})
    db.ex("DELETE FROM strategies")
    assert research_loop.rejudge_experiment(e["id"])["status"] == "done"
    assert seen(clock.now())["research"]["latest"][0]["status"] == "passed"
    assert seen(before)["research"] == then["research"]


def test_a_test_still_running_shows_no_result(env):
    start = clock.now()
    db.ex("INSERT INTO hypotheses(id, created_at, venue, title, rationale, prediction, status, author) VALUES(1,?,'CRYPTO','Idea','r','p','testing','llm')", (start,))
    db.ex("INSERT INTO experiments(hypothesis_id, created_at, venue, kind, spec, spec_hash, status, test, completed_at) "
          "VALUES(1,?,'CRYPTO','dsl','{}','h','interrupted','{\"total_return\": 0.5}',?)", (start, start + 100))
    clock.advance(200)
    assert timemachine.rewind(start + 50)["research"] == {"tested": 0, "passed": 0, "latest": [
        {"id": 1, "title": "Idea", "venue": "CRYPTO", "status": "running", "test_return": None}]}
    assert timemachine.rewind(start + 100)["research"]["latest"][0]["status"] == "interrupted"


def test_a_minute_that_was_not_over_is_left_out(env):
    """A snapshot is stamped with the start of its minute but may be written at its end."""
    start = clock.now() // 60 * 60
    for i, equity in enumerate((100_000, 90_000)):
        db.ex("INSERT INTO equity_snapshots(ts, equity, cash, gross, crypto_gross, peak_equity) VALUES(?,?,?,0,0,100000)", (start + 60 * i, equity, equity))
    clock.advance(600)
    assert timemachine.rewind(start + 30)["account"] is None
    assert timemachine.rewind(start + 119)["account"]["equity"] == 100_000
    assert timemachine.rewind(start + 120)["account"]["equity"] == 90_000


def test_it_stays_between_the_first_day_and_now_and_steps_through_the_journal(env):
    from quantdesk.agent import journal
    start = clock.now()
    journal.write("system", "One", "")
    clock.advance(100)
    journal.write("system", "Two", "")
    clock.advance(100)
    past, middle, future = (timemachine.rewind(t) for t in (0, start + 50, start + 1e9))
    assert past["at"] == start and [j["title"] for j in past["journal"]] == ["One"] and past["later"] == start + 100
    assert (middle["earlier"], middle["later"]) == (start, start + 100)
    assert future["at"] == future["now"] == start + 200 and future["later"] is None
    assert timemachine.rewind(future["earlier"])["earlier"] == start


def test_halts_follow_the_journal_lines_the_desk_writes(env):
    from quantdesk import worker
    from quantdesk.agent import journal
    from quantdesk.api import app
    lines = ("Max drawdown reached - new risk halted", "Drawdown halt reset by operator", "Ledger integrity check FAILED - new risk halted",
             "System halt cleared by operator", "Daily loss limit reached")
    source = inspect.getsource(worker) + inspect.getsource(app)
    assert all(f'"{line}"' in source for line in lines)  # reworded there: change timemachine._controls too
    times = []
    for line in lines:
        journal.write("risk", line, "")
        times.append(clock.now())
        clock.advance(60)
    keys = ("drawdown_halt", "system_halt", "daily_loss")
    assert [[timemachine.rewind(t)["controls"][k] for k in keys] for t in times] == [
        [True, False, False], [False, False, False], [False, True, False], [False, False, False], [False, False, True]]
    clock.advance(86400)
    assert timemachine.rewind(clock.now())["controls"]["daily_loss"] is False


def test_a_database_without_an_account_yet_is_empty_not_an_error(env):
    db.ex("DELETE FROM cash_ledger")
    db.ex("DELETE FROM meta WHERE key IN ('account_started_at', 'initial_capital')")
    r = timemachine.rewind(clock.now())
    assert r["account"] is None and r["positions"] == r["journal"] == []


def test_the_benchmark_keeps_the_name_it_had(env):
    start = clock.now() // 60 * 60
    clock.advance(start + 3600 - clock.now())
    for ts in (start, start + 7200):
        db.ex("INSERT INTO equity_snapshots(ts, equity, cash, gross, crypto_gross, benchmark_equity, peak_equity) VALUES(?,100000,100000,0,0,101000,100000)", (ts,))
    settings.operator_update("benchmarks", {"CRYPTO": "ETH-USD"})  # another benchmark: no effect on this one
    settings.operator_update("benchmarks", {"account": "SPY"})
    clock.advance(7200)
    assert [timemachine.rewind(start + t)["account"]["benchmark"] for t in (3599, 3601, 7300)] == ["QQQ", "QQQ", "SPY"]


def test_beliefs_are_trimmed_once_per_batch_like_the_desk_does(env):
    order(make_strategy(), "buy", 1)
    believe(*(f"{w}one {w}two {w}three" for w in ("a", "b", "c", "d", "e", "f")), "red blue green lamp", "red blue gold chair")
    clock.advance(3600)
    before = seen(clock.now())
    assert len(before["beliefs"]) == 8
    clock.advance(3600)
    # The first is new, the second replaces two at once: there is room for all, so the oldest one stays.
    believe("something quite new", "red blue green gold")
    active = {b["id"] for b in db.q("SELECT id FROM beliefs WHERE status='active'")}
    assert len(active) == 8 and {b["id"] for b in seen(clock.now())["beliefs"]} == active
    assert seen(before["at"]) == before


def test_a_long_title_does_not_lose_its_verdict(env, monkeypatch):
    from quantdesk.agent import research_loop
    from test_agent import _seed_nasdaq
    _seed_nasdaq()
    evaluate, analyst = research_loop.G.evaluate, type(research_loop.get_analyst())
    propose = analyst.propose

    def long_title(self, ctx):
        prop, call_id = propose(self, ctx)
        return {**prop, "title": "A very long title " * 20}, call_id
    monkeypatch.setattr(research_loop.G, "evaluate", lambda res, g: {**evaluate(res, g), "passed": True, "failed": []})
    monkeypatch.setattr(analyst, "propose", long_title)
    research_loop.research_cycle("NASDAQ")
    assert len(db.q1("SELECT title FROM hypotheses")["title"]) > 300
    assert timemachine.rewind(clock.now())["research"]["passed"] == 1


def test_retiring_twice_keeps_the_first_date_and_reason(env):
    sid = make_strategy()
    strat = dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,)))
    live.retire_strategy(strat, "first")
    retired_at = clock.now()
    clock.advance(3600)
    live.retire_strategy(strat, "again")
    assert tuple(db.q1("SELECT retired_at, retire_reason FROM strategies WHERE id=?", (sid,))) == (retired_at, "first")
    assert timemachine.rewind(retired_at + 60)["strategies"][0]["status"] == "retired"


def test_a_daily_loss_blocks_entries_for_the_whole_day_even_after_a_recovery(env, monkeypatch):
    """So the time machine may call them blocked until midnight UTC, whatever equity does after the breach."""
    from quantdesk.agent import journal
    from quantdesk.trading import execution, risk
    put_quote("AAPL", 100, 100.1)
    mtm.snapshot()
    equity = ledger.equity_breakdown
    monkeypatch.setattr(ledger, "equity_breakdown", lambda: {**equity(), "equity": 90_000.0})
    monkeypatch.setitem(settings.DEFAULT_SETTINGS["risk"], "max_drawdown_pct", 0.5)
    assert [e["kind"] for e in risk.monitor()] == ["daily_loss_limit"]
    journal.write("risk", "Daily loss limit reached", "", author="system")
    monkeypatch.setattr(ledger, "equity_breakdown", equity)  # recovered in full
    clock.advance(600)
    put_quote("AAPL", 100, 100.1)
    sid = make_strategy()
    placed = oms.create_order(symbol="AAPL", side="buy", qty=5, reason="entry", rationale="t", idem_key="after", strategy_id=sid)
    assert placed["status"] == "submitted"  # accepted, because the loss itself is gone
    clock.advance(60)
    put_quote("AAPL", 100, 100.1)
    execution.process_orders()
    closed = db.q1("SELECT status, filled_qty, status_note FROM orders WHERE id=?", (placed["id"],))
    assert closed["status"] == "cancelled" and not closed["filled_qty"] and "daily loss limit" in closed["status_note"]
    assert timemachine.rewind(clock.now())["controls"]["daily_loss"] is True


def test_a_benchmark_changed_during_the_recorded_minute_is_not_named(env):
    """That minute's record may have been written before or after the change, so neither name is safe."""
    start = clock.now() // 60 * 60
    db.ex("INSERT INTO equity_snapshots(ts, equity, cash, gross, crypto_gross, benchmark_equity, peak_equity) VALUES(?,100000,100000,0,0,101000,100000)", (start,))
    clock.advance(start + 30 - clock.now())
    settings.operator_update("benchmarks", {"account": "SPY"})
    clock.advance(600)
    account = timemachine.rewind(clock.now())["account"]
    assert account["benchmark_return"] is None and account["equity"] == 100_000
