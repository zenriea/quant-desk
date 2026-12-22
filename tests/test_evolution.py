"""Rule-made variants: picked without the sealed test, tested like any idea, and always counted."""
import json

from conftest import NASDAQ_OPEN_TS
from test_agent import _seed_nasdaq


def _idea(entry="close > sma(close, n)", exit_="close < sma(close, n)", val=1.0, pre=1.0, test=0.05, trades=20, title="Trend"):
    from quantdesk import clock, db
    now = clock.now()
    hid = db.ex("INSERT INTO hypotheses(created_at, venue, title, rationale, prediction, falsification, status, author, updated_at) "
                "VALUES(?,'NASDAQ',?,'r','p','f','rejected','llm',?)", (now, title, now))
    spec = {"name": "trend", "venue": "NASDAQ", "universe": ["AAPL", "MSFT"], "kind": "dsl", "entry": entry, "exit": exit_,
            "rank_by": None, "top_k": None, "sizing": {"method": "fixed", "weight": 0.2}, "params": {"n": [20]}}
    window = {"test": {"start": 1, "end": int(NASDAQ_OPEN_TS) * 2}}
    return db.ex("INSERT INTO experiments(hypothesis_id, created_at, venue, kind, spec, spec_hash, status, frozen_at, bar_seconds, "
                 "chosen_params, windows, validation, test, challenge, leakage) VALUES(?,?,'NASDAQ','dsl',?,'h','failed',?,900,?,?,?,?,?,?)",
                 (hid, now, db.dumps(spec), now, '{"n": 20}', db.dumps(window), db.dumps({"sharpe": val, "n_trades": trades}),
                  db.dumps({"total_return": test}), db.dumps({"pre_test_sharpe": pre}), db.dumps({"llm_authored": True})))


def test_parents_are_picked_without_looking_at_the_sealed_test(env):
    from quantdesk import db
    from quantdesk.agent import evolution
    steady = _idea(val=1.2, pre=1.1, test=-0.5)
    lucky = _idea(entry="close > ema(close, n)", val=3.0, pre=0.2, test=0.9)
    for weak in ({"val": -1}, {"pre": -1}, {"trades": 2}):
        _idea(entry="close > highest(low, n)", test=2.0, **weak)
    assert [p["id"] for p in evolution.parents("NASDAQ")] == [steady, lucky]
    before = evolution.propose("NASDAQ")
    db.ex("UPDATE experiments SET test='{\"total_return\": -9}', gates='{}'")
    assert evolution.propose("NASDAQ") == before


def test_every_variant_is_valid_new_and_limited_per_family(env):
    from quantdesk import db, settings
    from quantdesk.agent import evolution
    from quantdesk.research.experiment import validate_research_spec
    a = _idea()
    b = _idea(entry="rsi(close, n) < 30", exit_="rsi(close, n) > 60", val=0.8, title="Dip")
    kinds, cores = [], set()
    while prop := evolution.propose("NASDAQ"):
        spec = prop["spec"]
        validate_research_spec(spec, settings.get("universe"))
        assert spec["evolved_from"][0] == prop["parent_experiment_id"] and evolution._core(spec) not in cores
        cores.add(evolution._core(spec))
        kinds.append(prop["title"])
        hid = db.ex("INSERT INTO hypotheses(created_at, venue, title, rationale, prediction, falsification, status, author, updated_at, parent_id) "
                    "VALUES(1,'NASDAQ',?,'r','p','f','rejected','rules',1,?)",
                    (prop["title"], prop["parent_experiment_id"]))
        db.ex("INSERT INTO experiments(hypothesis_id, created_at, venue, kind, spec, spec_hash, status, bar_seconds) "
              "VALUES(?,1,'NASDAQ','dsl',?,'h','failed',900)", (hid, db.dumps(spec)))
    assert len(kinds) == 4                                        # two revisions for each of the two families
    assert f"closing by the rule of experiment:{b}" in kinds[0]   # n is still used by the entry
    assert "Fed" in kinds[1] and "times" in kinds[2] and str(a) in kinds[3]


def test_an_event_filter_is_not_added_twice(env):
    from quantdesk.agent import evolution
    _idea(entry="close > sma(close, n) and not (days_to_fed < 1)")
    parent = evolution.parents("NASDAQ")[0]
    changed = [fields["entry"] for _, fields, _ in evolution._changes("event", parent, [parent])]
    assert len(changed) == 1 and "days_since_earnings" in changed[0]


def test_a_variant_is_a_counted_trial_with_its_own_sealed_test_and_no_ai(env, monkeypatch):
    from quantdesk import db, settings, worker
    from quantdesk.agent import analyst, research_loop
    from quantdesk.marketdata import ingest
    _seed_nasdaq()
    monkeypatch.setattr(ingest, "history_pending", lambda *a: False)

    class NoAI:
        author = "llm"

        def __getattr__(self, name):
            raise AssertionError(f"the AI was asked to {name}")
    monkeypatch.setattr(research_loop, "get_analyst", lambda: NoAI())
    monkeypatch.setattr(research_loop, "record_debate", lambda *a: None)  # the usual two calls when something starts trading
    parent = _idea()
    worker.run_evolution(NASDAQ_OPEN_TS)
    assert db.q1("SELECT COUNT(*) n FROM experiments")["n"] == 1          # ships off
    settings.operator_update("schedule", {"evolution_per_day": 2})
    worker.run_evolution(NASDAQ_OPEN_TS)
    worker.run_evolution(NASDAQ_OPEN_TS)                                  # the next one is due in half a day
    rows = db.q("SELECT * FROM experiments ORDER BY id")
    assert len(rows) == 2
    e, leak = rows[1], json.loads(rows[1]["leakage"])
    assert e["status"] in ("passed", "failed") and json.loads(e["spec"])["evolved_from"] == [parent]
    assert leak["n_trials_for_deflation"] == 2 and leak["llm_authored"] and any(f"experiment:{parent}" in n for n in leak["notes"])
    assert len(research_loop._prior_test_windows("NASDAQ", 7)) == 2       # the analyst's next idea faces a higher bar too
    assert research_loop.revisions_left(parent) == 1
    assert db.q1("SELECT author FROM hypotheses ORDER BY id DESC LIMIT 1")["author"] == "rules"
    assert db.q1("SELECT COUNT(*) n FROM beliefs")["n"] == 0
    assert analyst.memory("NASDAQ")[0]["revisions_left"] == 1


def test_variants_share_the_daily_limit_and_do_not_wake_the_ai_sooner(env, monkeypatch):
    from quantdesk import clock, db, settings, worker
    from quantdesk.agent import research_loop
    from quantdesk.marketdata import ingest
    _seed_nasdaq()
    monkeypatch.setattr(ingest, "history_pending", lambda *a: False)
    settings.operator_update("schedule", {"max_research_per_day": 2, "evolution_per_day": 12})
    first = _idea()
    clock.advance(60)
    research_loop._record_no_idea("NASDAQ", {"why": "nothing"}, "llm", None, 1)
    clock.advance(60)
    variant = _idea(entry="close > ema(close, n)")
    db.ex("UPDATE experiments SET spec=json_set(spec, '$.evolved_from', json('[1]')) WHERE id=?", (variant,))
    assert research_loop.no_idea_streak("NASDAQ") == 1
    worker.run_evolution(clock.now())
    assert db.q1("SELECT MAX(id) n FROM experiments")["n"] == variant > first


def test_nothing_to_vary_leaves_no_trace(env):
    from quantdesk import db
    from quantdesk.agent import evolution
    assert evolution.cycle("NASDAQ") == {"status": "nothing_to_vary"}
    assert db.q1("SELECT COUNT(*) n FROM decisions")["n"] == 0
