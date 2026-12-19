import datetime as dt
import shutil
import sqlite3
import pytest
from quantdesk import db, clock


def test_disabled_without_config(env,monkeypatch):
    from quantdesk import offsite
    monkeypatch.delenv("QD_BACKUP_BUCKET",raising=False)
    assert offsite.run() == "disabled"
    assert offsite.status()["enabled"] is False


def test_retention_seven_daily_four_older_weeks():
    from quantdesk.offsite import expired
    names=[f"desk-{(dt.date(2026,12,10)-dt.timedelta(days=i)):%Y%m%d}.db.gz" for i in range(60)]
    drop=expired(names+["important.db","desk-not-a-snapshot"])
    assert len(drop)==49 and not set(drop).intersection(names[:7])
    assert set(drop)<=set(names)


def test_no_pruning_after_failure(env,monkeypatch):
    from quantdesk import offsite
    class Broken:
        def send(self,*args):
            raise RuntimeError("fixture")
        def prune(self):
            pytest.fail("pruned without verification")
    with pytest.raises(RuntimeError):
        offsite.run(Broken())
    assert offsite.status()["result"]=="failed"
    assert not db.get_meta("backup_success")


@pytest.mark.skipif(not shutil.which("rclone"), reason="requires Docker image rclone dependency")
def test_encrypted_restore_and_corruption(env,tmp_path):
    from quantdesk import offsite
    remote=tmp_path/"store"
    cloud=offsite.Remote(str(remote),"fixture-only-password-with-long-random-text")
    db.set_meta("sample","secret-example-value")
    name=offsite.run(cloud)
    stored,=remote.iterdir()
    assert b"secret-example-value" not in stored.read_bytes()
    assert not stored.read_bytes().startswith(b"\x1f\x8b")
    dest=tmp_path/"restored.db"
    offsite.restore(cloud,name,dest)
    with sqlite3.connect(dest) as conn:
        assert conn.execute("SELECT value FROM meta WHERE key='sample'").fetchone()[0]=="secret-example-value"
    with pytest.raises(FileExistsError):
        offsite.restore(cloud,name,dest)
    data=bytearray(stored.read_bytes())
    data[-3]^=42
    stored.write_bytes(data)
    with pytest.raises(RuntimeError):
        offsite.restore(cloud,name,tmp_path/"bad.db")
    assert not (tmp_path/"bad.db").exists()


def test_daily_gate_utc(env):
    from quantdesk import offsite
    t=int(clock.now()//86400)*86400
    assert not offsite.due(t+2*3600)
    assert offsite.due(t+3*3600)
    db.set_meta("backup_success",str(t+4*3600))
    assert not offsite.due(t+5*3600)


def test_rclone_error_is_logged_without_secrets(monkeypatch):
    import subprocess
    from quantdesk import offsite
    def fake(cmd, **kw):
        if "obscure" in cmd:
            return subprocess.CompletedProcess(cmd, 0, "obscured\n", "")
        return subprocess.CompletedProcess(cmd, 1, "", "NOTICE: x\nERROR : upload: Forbidden for key sekrit-key-value\n")
    monkeypatch.setattr(offsite.subprocess, "run", fake)
    cloud = offsite.Remote("storage:b/quantdesk", "fixture-only-password-with-long-random-text",
                           {"RCLONE_CONFIG_STORAGE_SECRET_ACCESS_KEY": "sekrit-key-value"})
    with pytest.raises(RuntimeError) as err:
        cloud.send("archive", "desk-20261219.db.gz")
    assert "Forbidden for key ***" in str(err.value) and "sekrit" not in str(err.value)


def test_r2_remote_skips_head_after_upload(monkeypatch):
    from quantdesk import offsite
    for field, value in {"BUCKET": "qd-backups", "ENDPOINT": "https://example.r2.cloudflarestorage.com",
                         "ACCESS_KEY_ID": "id", "SECRET_ACCESS_KEY": "secret",
                         "PASSWORD": "fixture-only-password-with-long-random-text"}.items():
        monkeypatch.setenv("QD_BACKUP_" + field, value)
    monkeypatch.setattr(offsite.Remote, "_call", lambda self, *args, stdin=None: "obscured\n")
    # R2 answers 501 to the versioned HEAD rclone 1.60 sends after PUT.
    assert offsite.remote().env["RCLONE_CONFIG_STORAGE_NO_HEAD"] == "true"
