from quantdesk import clock, db, settings
from quantdesk.agent import research_loop as loop
from quantdesk.api.app import _pipeline
from quantdesk.research import gates
from test_probes import _experiment
from test_gate_presets import _result


def test_probe_floor_independent_of_validated(env):
    settings.operator_update("gates", {"min_test_trades": 20})
    assert not loop.auto_probe("CRYPTO", _experiment(trades=4))
    assert loop.auto_probe("CRYPTO", _experiment(trades=5))


def test_sole_counts_per_venue(env):
    _experiment()
    _experiment(failed=("deflated_psr", "test_trades"))
    _experiment(venue="NASDAQ")
    v = _pipeline(clock.now())["venues"]["CRYPTO"]
    assert v["failures"]["deflated_psr"] == 2
    assert v["sole_blockers"] == {"deflated_psr": 1}
    assert v["proposals"] == 2 and not v["filled"]


def test_report_only_concentration_and_absolute_return(env):
    cfg = settings.get("gates")
    r = _result()
    r["test"]["top5_concentration"] = 2.
    assert "top5_concentration" in gates.evaluate(r, cfg)["failed"]
    cfg["require_concentration"] = False
    assert gates.evaluate(r, cfg)["passed"]
    r["test"]["total_return"] = 0
    assert "test_return" in gates.evaluate(r, cfg)["failed"]


def test_reconsider_when_room_returns(env):
    settings.operator_update("probe", {"max_active": 0})
    _experiment(ret=.30, created_at=clock.now()-8*86400)
    eid = _experiment(ret=.04)
    _experiment(ret=.02)
    assert not loop.reconsider("CRYPTO")
    settings.operator_update("probe", {"max_active": 2})
    assert loop.reconsider("CRYPTO")
    assert db.q1("SELECT experiment_id FROM strategies")["experiment_id"] == eid


def test_unexecutable_replay_spends_no_probe_slot(env):
    from conftest import put_bars
    eid = _experiment()
    for sym in ("BTC-USD", "ETH-USD"):
        put_bars(sym, [100.] * 2001, start=int(clock.now())-2000*900, volume=0)
    assert not loop.reconsider("CRYPTO")
    assert db.q1("SELECT COUNT(*) n FROM strategies")["n"] == 0
    row = _pipeline(clock.now())["candidates"][0]
    assert row["id"] == eid and row["probe_blocker"]


def test_automatic_probe_checks_actual_funded_replay(env, monkeypatch):
    from quantdesk.research import deployment
    eid = _experiment()
    returns = iter([.02, -.01])

    def replay(*args):
        return dict(feasible=True, metrics={"total_return": next(returns)})
    monkeypatch.setattr(deployment, "evaluate", replay)
    assert loop.reconsider("CRYPTO") is None
    assert not db.q1("SELECT 1 FROM strategies")
    assert not db.q1("SELECT 1 FROM decisions WHERE kind='probe'")
    assert not db.q1("SELECT 1 FROM forward_books")
