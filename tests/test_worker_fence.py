import pytest
from quantdesk import db, worker, clock


def test_superseded_generation_cannot_write_or_heartbeat(env,monkeypatch):
    monkeypatch.setattr(db, "worker_identity", None, raising=False)
    worker.acquire_lock("A",bind=True)
    old = db.worker_identity
    db.worker_identity=None
    clock.advance(worker.LOCK_STALE+5)
    worker.acquire_lock("A",bind=True)
    current = db.worker_identity
    assert current != old
    db.worker_identity=old
    assert not worker.heartbeat("A")
    with pytest.raises(db.OwnershipLost):
        db.set_meta("bad","written")
    with pytest.raises(db.OwnershipLost):
        with db.tx():
            db.set_meta("bad","nested")
    db.worker_identity=current
    assert not db.get_meta("bad")
    assert worker.heartbeat("A")


def test_network_result_cannot_commit_after_takeover(env,monkeypatch):
    monkeypatch.setattr(db, "worker_identity", None, raising=False)
    worker.acquire_lock("A",bind=True)
    def delayed():
        assert not db.connect().in_transaction
        old = db.worker_identity
        db.worker_identity=None
        clock.advance(worker.LOCK_STALE+1)
        worker.acquire_lock("B")
        db.set_meta("operator","unaffected")
        db.worker_identity=old
        db.set_meta("stale","bad")
    with pytest.raises(db.OwnershipLost):
        worker.run_job("slow",delayed)
    assert db.get_meta("operator")=="unaffected" and not db.get_meta("stale")
