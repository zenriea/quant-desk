"""Verified online snapshots via rclone crypt and a private S3-compatible bucket."""
import argparse
import datetime as dt
import filecmp
import gzip
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import tempfile
from urllib.parse import urlsplit

from . import clock, db
from .backup import backup
from .config import load_config

FIELDS = ("BUCKET", "ENDPOINT", "ACCESS_KEY_ID", "SECRET_ACCESS_KEY", "PASSWORD")
NAME = re.compile(r"desk-[0-9]{8}\.db\.gz")


def expired(names):
    """Keep seven latest dates and one snapshot for each of four older ISO weeks."""
    managed = sorted({n for n in names if NAME.fullmatch(n)}, reverse=True)
    weeks, remove = set(), []
    for name in managed[7:]:
        try:
            week = dt.datetime.strptime(name[5:13], "%Y%m%d").isocalendar()[:2]
        except ValueError:
            continue
        if week in weeks or len(weeks) == 4:
            remove.append(name)
        else:
            weeks.add(week)
    return remove


class Remote:
    def __init__(self, root, password, options=None):
        if len(password) < 32 or any(c in password for c in "\r\n"):
            raise ValueError("Use a random single-line backup password of at least 32 characters")
        self.env = {"PATH": os.environ["PATH"], "HOME": "/tmp", "GOMEMLIMIT": "96MiB",
                    "RCLONE_CONFIG_VAULT_TYPE": "crypt", "RCLONE_CONFIG_VAULT_REMOTE": root,
                    **(options or {})}
        self.env["RCLONE_CONFIG_VAULT_PASSWORD"] = self._call("obscure", "-", stdin=password).strip()

    def _call(self, *args, stdin=None):
        p = subprocess.run(["rclone", "--config", "/dev/null", "--retries", "1", "--low-level-retries", "2",
                            "--transfers", "1", "--buffer-size", "1M", "--s3-upload-concurrency", "1", *args],
                           input=stdin, capture_output=True, text=True, env=self.env, timeout=1800)
        if p.returncode:
            detail = (p.stderr.strip().splitlines() or [""])[-1]
            for name, value in self.env.items():
                if value and re.search("PASSWORD|SECRET|KEY", name):
                    detail = detail.replace(value, "***")
            raise RuntimeError(f"Backup transfer failed during {args[0]} (exit {p.returncode}): {detail[:300]}")
        return p.stdout

    def send(self, archive, name):
        self._call("copyto", str(archive), f"vault:{name}", "--ignore-times")

    def receive(self, name, dest):
        if not NAME.fullmatch(name):
            raise ValueError("Invalid backup name")
        self._call("copyto", f"vault:{name}", str(dest))

    def names(self):
        return self._call("lsf", "vault:", "--files-only").splitlines()

    def prune(self):
        for name in expired(self.names()):
            db.check_owner()
            self._call("deletefile", f"vault:{name}")


def configured():
    return all(os.environ.get("QD_BACKUP_"+field) for field in FIELDS)


def remote():
    if not configured():
        raise ValueError("Off-platform backup variables are incomplete")
    bucket, endpoint, key, secret, password = (os.environ["QD_BACKUP_"+field] for field in FIELDS)
    url = urlsplit(endpoint)
    if url.scheme != "https" or not url.hostname or url.username or not re.fullmatch("[a-z0-9.-]{3,63}",bucket):
        raise ValueError("Expected an HTTPS endpoint and bucket name")
    options = {"TYPE":"s3", "PROVIDER":"Other", "ENDPOINT":endpoint, "REGION":"auto",
               "ACCESS_KEY_ID":key, "SECRET_ACCESS_KEY":secret, "NO_CHECK_BUCKET":"true",
               # R2 returns a version id on PUT; rclone 1.60 then HEADs ?versionId=, which R2 rejects with 501.
               # The download-and-compare check in run() still verifies every upload.
               "NO_HEAD":"true"}
    return Remote(f"storage:{bucket}/quantdesk", password,
                  {"RCLONE_CONFIG_STORAGE_"+k:v for k,v in options.items()})


def due(now):
    midnight = now - now % 86400
    return now >= midnight + 3*3600 and float(db.get_meta("backup_success") or 0) < midnight


def status():
    return {"enabled":configured(), "result":db.get_meta("backup_result"),
            "last_verified":float(db.get_meta("backup_success") or 0) or None}


def run(cloud=None):
    if cloud is None and not configured():
        return "disabled"
    now = clock.now()
    name = dt.datetime.fromtimestamp(now, dt.timezone.utc).strftime("desk-%Y%m%d.db.gz")
    db.set_meta("backup_result","running")
    try:
        cloud = cloud or remote()
        with tempfile.TemporaryDirectory() as folder:
            src = Path(folder)/"snapshot.db"
            archive = Path(folder)/name
            backup(load_config().db_path,src)
            with src.open("rb") as inp, gzip.open(archive,"wb",compresslevel=3) as out:
                shutil.copyfileobj(inp,out,1024*1024)
            src.unlink()
            db.check_owner()
            cloud.send(archive,name)
            check = Path(folder)/"check.gz"
            cloud.receive(name,check)
            if not filecmp.cmp(archive,check,shallow=False):
                raise RuntimeError("Uploaded archive differs from verified SQLite snapshot")
            db.check_owner()
            cloud.prune()
        with db.tx():
            db.set_meta("backup_success",str(now))
            db.set_meta("backup_result","verified")
        return name
    except (Exception,SystemExit) as exc:
        db.set_meta("backup_result","failed")
        raise RuntimeError("Off-platform backup failed") from exc


def restore(cloud, name, dest):
    """Publish only an intact database, never overwrite an existing database or WAL."""
    dest = Path(dest).absolute()
    if any(Path(str(dest)+suffix).exists() for suffix in ("","-wal","-shm","-journal")):
        raise FileExistsError(dest)
    with tempfile.TemporaryDirectory(dir=dest.parent) as folder:
        archive = Path(folder)/"archive.gz"
        snapshot = Path(folder)/"snapshot.db"
        cloud.receive(name,archive)
        with gzip.open(archive,"rb") as inp, snapshot.open("xb") as out:
            shutil.copyfileobj(inp,out,1024*1024)
        conn = sqlite3.connect(snapshot.as_uri()+"?mode=ro",uri=True)
        try:
            if conn.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise RuntimeError("Backup failed SQLite integrity check")
            conn.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()
        finally:
            conn.close()
        snapshot.chmod(0o600)
        os.link(snapshot,dest)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command",required=True)
    sub.add_parser("list")
    sub.add_parser("backup")
    cmd = sub.add_parser("restore")
    cmd.add_argument("name")
    cmd.add_argument("dest",type=Path)
    args = parser.parse_args()
    cfg = load_config()
    cloud = remote()
    if args.command == "restore":
        restore(cloud,args.name,args.dest)
        print("Verified",args.dest)
    elif args.command == "backup":
        if not cfg.db_path.is_file():
            parser.error("Source database does not exist")
        db.init(cfg.db_path)
        print(run(cloud))
    else:
        print(*sorted(cloud.names()),sep="\n")


if __name__ == "__main__":
    main()
