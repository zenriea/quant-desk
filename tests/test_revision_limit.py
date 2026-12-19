from quantdesk import clock, db
from quantdesk.agent import research_loop as loop, analyst
from test_probes import _experiment


def test_revision_limit_includes_siblings_and_recorded_link(env):
    root = _experiment()
    for i in range(2):
        assert loop.revisions_left(root) == 2-i
        eid = _experiment()
        db.ex("UPDATE hypotheses SET parent_id=? WHERE id=(SELECT hypothesis_id FROM experiments WHERE id=?)", (root,eid))
        assert loop.parent_experiment_id(eid, {"parent_id":root}) == root
    assert loop.revisions_left(eid) == 0
    assert loop.revisions_left(root) == 0
    assert analyst.memory("CRYPTO")[0]["revisions_left"] == 0


def test_probe_does_not_hide_analyst_revision(env):
    eid = _experiment()
    db.ex("INSERT INTO decisions(ts,kind,subject_type,subject_id,rationale,author,details) VALUES(?,'revise','experiment',?,'why','llm',?)",
          (clock.now(),eid,db.dumps(dict(lessons=["secret"], revision_idea="post-test change"))))
    loop.start_probe(eid)
    assert loop.analysis_record(eid)["details"]["revision_idea"] == "post-test change"
    row = analyst.memory("CRYPTO")[0]
    assert "secret" not in str(row) and "post-test change" not in str(row)
    assert "revision_hint" in row
