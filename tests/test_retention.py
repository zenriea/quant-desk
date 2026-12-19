from quantdesk import clock, db
from quantdesk.agent import research_loop
from test_probes import _experiment


def test_retention_keeps_opening_peak_and_recent_minutes(env):
    day=86400
    now=int(clock.now()//day)*day
    for age in [370,40,1]:
        for i in [0,60,120,3600,3660]:
            db.ex("INSERT INTO equity_snapshots VALUES(?,?,0,0,0,NULL,NULL,?,NULL)",
                  (now-age*day+i,100+i,99999 if i==60 else 100+i))
    db.compact_equity()
    db.compact_equity()
    rows = db.q("SELECT * FROM equity_snapshots ORDER BY ts")
    assert len(rows) == 2+2+5
    assert rows[0]["ts"]==now-370*day
    assert rows[1]["peak_equity"]==99999 and rows[1]["equity"]==3760
    assert db.storage()["database_bytes"]>0 and db.storage()["wal_bytes"]>=0


def test_lifetime_overlap_index_is_venue_local_and_rejudge_safe(env):
    a,b,c = _experiment(), _experiment(venue="NASDAQ"), _experiment()
    d = _experiment(created_at=clock.now()+3000000)
    db.ex("UPDATE experiments SET test=test WHERE id=?", (a,))
    assert research_loop.lifetime_reuse_counts()=={a:0,b:0,c:1,d:0}
    assert db.q1("SELECT reuse FROM holdout_windows WHERE experiment_id=?",(c,))["reuse"]==1
