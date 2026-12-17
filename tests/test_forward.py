from quantdesk import clock, db, settings
from quantdesk.agent import analyst, research_loop
from test_probes import _experiment


def test_proposal_history_excludes_test_outcomes_and_lessons(env):
    eid = _experiment()
    db.ex("INSERT INTO decisions(ts,kind,subject_type,subject_id,rationale,author,details) VALUES(?, 'revise','experiment',?,'test','rules',?)",
          (clock.now(), eid, db.dumps({"lessons": ["hidden holdout"]})))
    row = analyst.memory("CRYPTO")[0]
    assert not set(row).intersection({"test_sharpe", "test_return", "test_trades", "failed_gates", "decision", "status"})
    assert "hidden holdout" not in str(row)
    assert "train" in row and "validation" in row


def test_forward_book_freezes_parameters_and_excludes_history(env):
    from quantdesk.trading import mtm
    eid = _experiment()
    sid = research_loop.auto_probe("CRYPTO", eid)
    start = clock.now()
    settings.operator_update("costs", {"CRYPTO": {"taker_fee_bps": 99}})
    clock.advance(901)
    mtm.snapshot()
    mtm.snapshot()
    db.close_thread_connection()
    row = db.q1("SELECT * FROM forward_books WHERE strategy_id=?", (sid,))
    assert db.loads(row["frozen"])["costs"]["taker_fee_bps"] == 25
    assert row["started_at"] == start and row["capital"] == 3000
    samples = db.q("SELECT * FROM forward_samples WHERE strategy_id=?", (sid,))
    assert len(samples) == 1 and samples[0]["ts"] > start
