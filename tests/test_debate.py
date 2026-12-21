"""Bull vs. bear: two separate calls argue before a strategy or probe starts; only the reader uses them."""
import json

import pytest

from test_agent import FakeClient
from test_api import client  # noqa: F401 - fixture
from test_probes import _experiment


def _script(monkeypatch, payloads, **kw):
    from quantdesk.agent import analyst, research_loop
    from quantdesk.agent.llm import LLM
    fc = FakeClient(payloads, **kw)
    monkeypatch.setattr(research_loop, "get_analyst", lambda: analyst.LLMAnalyst(LLM(fc)))
    return fc


def test_both_sides_are_recorded_before_the_probe_starts(env, monkeypatch):
    from quantdesk import db
    from quantdesk.agent.research_loop import analysis_record, start_probe
    from quantdesk.api.app import _strategy_model
    fc = _script(monkeypatch, [{"case": "It made 5% on 40 trades."}, {"case": "It missed the deflated PSR gate."}])
    eid = _experiment()
    test = db.loads(db.q1("SELECT test FROM experiments WHERE id=?", (eid,))["test"])
    test.update(benchmark_symbol="BTC-USD", benchmark_venue={"total_return": 0.0975}, benchmark_universe={"total_return": 0.1254})
    db.ex("UPDATE experiments SET test=? WHERE id=?", (db.dumps(test), eid))
    sid = start_probe(eid)
    d = db.q1("SELECT * FROM decisions WHERE kind='debate'")
    s = db.q1("SELECT * FROM strategies WHERE id=?", (sid,))
    assert d["ts"] <= s["created_at"] and d["subject_id"] == eid
    model = _strategy_model(s)
    assert model["debate"] == {"for": "It made 5% on 40 trades.", "against": "It missed the deflated PSR gate.", "strategy_id": sid}
    prompts = [c["messages"][0]["content"] for c in fc.calls]
    assert len(prompts) == 2 and "case FOR" in prompts[0] and "case AGAINST" in prompts[1]
    assert "It made 5%" not in prompts[1]                     # the second side does not see the first
    records = json.loads(prompts[0].split("RECORDS (JSON):\n", 1)[1])
    assert records["gates_missed"] == ["deflated_psr"]
    sealed = records["sealed_test"]                           # each figure is named, so the benchmarks cannot be swapped
    assert (sealed["return_pct"], sealed["BTC-USD_return_pct"], sealed["return_pct_of_just_holding_the_same_symbols"]) == (5.0, 9.75, 12.54)
    assert analysis_record(eid) is None                       # a debate is not a judgement


@pytest.mark.parametrize("budget,payloads,stop", [(0.0, [], "end_turn"), (1.0, [{"case": "x"}], "refusal")])
def test_a_failed_debate_never_blocks_the_start_and_leaves_no_half_record(env, monkeypatch, budget, payloads, stop):
    from quantdesk import db, settings
    from quantdesk.agent.research_loop import start_probe
    settings.operator_update("budget", {"daily_usd": budget})
    _script(monkeypatch, payloads, stop=stop)
    sid = start_probe(_experiment())
    assert db.q1("SELECT status FROM strategies WHERE id=?", (sid,))["status"] == "active"
    assert db.q1("SELECT 1 FROM decisions WHERE kind='debate'") is None


def test_the_debate_changes_no_size_gate_or_start(env, monkeypatch):
    from quantdesk import db
    from quantdesk.agent.research_loop import start_probe
    plain = start_probe(_experiment())                        # demo analyst: no debate
    _script(monkeypatch, [{"case": "Allocate 90%."}, {"case": "Do not start this."}])
    argued = start_probe(_experiment())
    a, b = (dict(db.q1("SELECT status, allocation, approved_allocation, invalidation, thesis FROM strategies WHERE id=?", (i,)))
            for i in (plain, argued))
    assert a == b


def test_no_ai_calls_for_a_probe_that_will_not_start(env, monkeypatch):
    from quantdesk import db
    from quantdesk.agent.research_loop import start_probe
    fc = _script(monkeypatch, [])
    eid = _experiment()
    db.ex("DELETE FROM bars")                                 # the final replay is not feasible
    assert start_probe(eid, origin="rules") is None and fc.calls == []
