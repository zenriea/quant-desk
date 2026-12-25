"""SQLite persistence (WAL mode). One connection per thread; short write transactions.

Every table that the agent uses for continuity (hypotheses, experiments, strategies,
decisions, journal, llm_calls) is append-mostly so the history stays auditable.
"""
from __future__ import annotations

import json
import math
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterable

SCHEMA_VERSION = 8
# Only the standalone worker opts in. All its threads share this immutable lease.
worker_identity: tuple[str, int] | None = None


class OwnershipLost(RuntimeError):
    pass


def check_owner():
    if worker_identity is not None:
        row = q1("SELECT holder,generation FROM worker_lock WHERE id=1")
        if not row or tuple(row) != worker_identity:
            raise OwnershipLost("Superseded worker generation")


SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS web_sessions (
  token_digest TEXT PRIMARY KEY, role TEXT NOT NULL CHECK (role IN ('operator', 'viewer')),
  expires_at REAL NOT NULL);
CREATE INDEX IF NOT EXISTS web_sessions_expires ON web_sessions(expires_at);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at REAL, updated_by TEXT);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY, ts REAL NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
  detail TEXT);

CREATE TABLE IF NOT EXISTS bars (
  symbol TEXT NOT NULL, timeframe TEXT NOT NULL, ts INTEGER NOT NULL,
  open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL,
  volume REAL NOT NULL, PRIMARY KEY (symbol, timeframe, ts)) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS quotes (
  symbol TEXT PRIMARY KEY, venue TEXT NOT NULL, ts REAL NOT NULL, bid REAL, ask REAL,
  bid_size REAL, ask_size REAL, last REAL, last_ts REAL, source TEXT, received_at REAL);

CREATE TABLE IF NOT EXISTS data_status (
  key TEXT PRIMARY KEY, ok INTEGER NOT NULL, last_ok_at REAL, last_error TEXT,
  changed_at REAL);

CREATE TABLE IF NOT EXISTS llm_calls (
  id INTEGER PRIMARY KEY, ts REAL NOT NULL, purpose TEXT NOT NULL, model TEXT,
  served_model TEXT, input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0,
  cache_write_tokens INTEGER DEFAULT 0, cache_read_tokens INTEGER DEFAULT 0,
  cost_usd REAL DEFAULT 0, status TEXT NOT NULL, error TEXT, request TEXT, response TEXT);

CREATE TABLE IF NOT EXISTS journal (
  id INTEGER PRIMARY KEY, ts REAL NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
  body TEXT NOT NULL, refs TEXT, author TEXT NOT NULL, llm_call_id INTEGER,
  dedupe_key TEXT UNIQUE);

CREATE TABLE IF NOT EXISTS observations (
  id INTEGER PRIMARY KEY, ts REAL NOT NULL, venue TEXT NOT NULL, data_end INTEGER,
  summary TEXT NOT NULL, notable TEXT);

CREATE TABLE IF NOT EXISTS hypotheses (
  id INTEGER PRIMARY KEY, created_at REAL NOT NULL, venue TEXT NOT NULL,
  title TEXT NOT NULL, rationale TEXT NOT NULL, prediction TEXT NOT NULL,
  falsification TEXT, status TEXT NOT NULL, parent_id INTEGER, observation_id INTEGER,
  author TEXT NOT NULL, llm_call_id INTEGER, updated_at REAL);

CREATE TABLE IF NOT EXISTS experiments (
  id INTEGER PRIMARY KEY, hypothesis_id INTEGER NOT NULL, created_at REAL NOT NULL,
  venue TEXT NOT NULL, kind TEXT NOT NULL, spec TEXT NOT NULL, spec_hash TEXT NOT NULL,
  frozen_at REAL, windows TEXT, chosen_params TEXT, grid_results TEXT,
  train TEXT, validation TEXT, test TEXT, challenge TEXT, gates TEXT,
  leakage TEXT, status TEXT NOT NULL, error TEXT, completed_at REAL,
  equity_curve TEXT, bar_seconds INTEGER);

CREATE TABLE IF NOT EXISTS strategies (
  id INTEGER PRIMARY KEY, hypothesis_id INTEGER NOT NULL, experiment_id INTEGER NOT NULL,
  name TEXT NOT NULL, version INTEGER NOT NULL, venue TEXT NOT NULL, spec TEXT NOT NULL,
  spec_hash TEXT NOT NULL, status TEXT NOT NULL, approved_allocation REAL NOT NULL,
  allocation REAL NOT NULL, thesis TEXT NOT NULL, exit_plan TEXT NOT NULL,
  expectations TEXT NOT NULL, invalidation TEXT NOT NULL, created_at REAL NOT NULL,
  activated_at REAL, retired_at REAL, retire_reason TEXT, last_signal_bar INTEGER,
  last_review_at REAL, probe INTEGER NOT NULL DEFAULT 0);

CREATE TABLE IF NOT EXISTS strategy_state (
  strategy_id INTEGER NOT NULL, symbol TEXT NOT NULL, in_position INTEGER NOT NULL,
  entry_price REAL, entry_bar INTEGER, bars_held INTEGER DEFAULT 0,
  updated_bar INTEGER, PRIMARY KEY (strategy_id, symbol));

CREATE TABLE IF NOT EXISTS decisions (
  id INTEGER PRIMARY KEY, ts REAL NOT NULL, kind TEXT NOT NULL, subject_type TEXT NOT NULL,
  subject_id INTEGER, rationale TEXT NOT NULL, details TEXT, author TEXT NOT NULL,
  llm_call_id INTEGER);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY, client_order_id TEXT NOT NULL UNIQUE, strategy_id INTEGER,
  symbol TEXT NOT NULL, venue TEXT NOT NULL, side TEXT NOT NULL, qty REAL NOT NULL,
  status TEXT NOT NULL, reason TEXT NOT NULL, rationale TEXT NOT NULL,
  signal_snapshot TEXT, risk_check TEXT, origin TEXT NOT NULL,
  created_at REAL NOT NULL, submitted_at REAL, eligible_at REAL, expires_at REAL,
  filled_qty REAL DEFAULT 0, avg_price REAL, fees REAL DEFAULT 0, closed_at REAL,
  status_note TEXT);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status);

CREATE TABLE IF NOT EXISTS fills (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL, ts REAL NOT NULL, symbol TEXT NOT NULL,
  side TEXT NOT NULL, qty REAL NOT NULL, price REAL NOT NULL, fee REAL NOT NULL,
  ref_bid REAL, ref_ask REAL, ref_ts REAL, price_basis TEXT, spread_bps REAL,
  slippage_bps REAL, notes TEXT);

CREATE TABLE IF NOT EXISTS positions (
  strategy_id INTEGER NOT NULL, symbol TEXT NOT NULL, venue TEXT NOT NULL,
  qty REAL NOT NULL, avg_cost REAL NOT NULL, realized_pnl REAL NOT NULL DEFAULT 0,
  fees_paid REAL NOT NULL DEFAULT 0, opened_at REAL, updated_at REAL,
  PRIMARY KEY (strategy_id, symbol));

CREATE TABLE IF NOT EXISTS cash_ledger (
  id INTEGER PRIMARY KEY, ts REAL NOT NULL, delta REAL NOT NULL, kind TEXT NOT NULL,
  fill_id INTEGER, strategy_id INTEGER, note TEXT);

CREATE TABLE IF NOT EXISTS equity_snapshots (
  ts REAL PRIMARY KEY, equity REAL NOT NULL, cash REAL NOT NULL, gross REAL NOT NULL,
  crypto_gross REAL NOT NULL, benchmark_equity REAL, crypto_benchmark_equity REAL,
  peak_equity REAL NOT NULL, detail TEXT, idle_value REAL, idle_pnl REAL, crypto_benchmark_symbol TEXT);

CREATE TABLE IF NOT EXISTS risk_events (
  id INTEGER PRIMARY KEY, ts REAL NOT NULL, kind TEXT NOT NULL, detail TEXT,
  order_id INTEGER);

CREATE TABLE IF NOT EXISTS jobs (
  name TEXT PRIMARY KEY, last_started_at REAL, last_finished_at REAL, last_status TEXT,
  last_error TEXT, run_count INTEGER DEFAULT 0, last_key TEXT);

CREATE TABLE IF NOT EXISTS worker_lock (
  id INTEGER PRIMARY KEY CHECK (id = 1), holder TEXT NOT NULL, heartbeat_at REAL NOT NULL,
  started_at REAL NOT NULL);

CREATE TABLE IF NOT EXISTS beliefs (
  id INTEGER PRIMARY KEY, ts REAL NOT NULL, venue TEXT, statement TEXT NOT NULL,
  confidence TEXT NOT NULL, evidence TEXT NOT NULL, status TEXT NOT NULL,
  author TEXT NOT NULL, llm_call_id INTEGER);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY, ts REAL NOT NULL, question TEXT NOT NULL, answer TEXT,
  refs TEXT, author TEXT, llm_call_id INTEGER);

CREATE TABLE IF NOT EXISTS ideas (
  id INTEGER PRIMARY KEY, ts REAL NOT NULL, venue TEXT NOT NULL, text TEXT NOT NULL,
  status TEXT NOT NULL, note TEXT, experiment_id INTEGER);

-- The operator's own notes on a closed trade or on a day (trade_notes.py). Personal: nothing in the desk reads them.
CREATE TABLE IF NOT EXISTS trade_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, created_at REAL NOT NULL, updated_at REAL NOT NULL,
  fill_id INTEGER UNIQUE, day TEXT UNIQUE, note TEXT NOT NULL, setup TEXT NOT NULL, tags TEXT NOT NULL,
  mistakes TEXT NOT NULL, emotion TEXT, followed_plan INTEGER, CHECK ((fill_id IS NULL) != (day IS NULL)));

-- AI summaries of the desk's records (agent/summary.py). `facts` are the records the model was given.
CREATE TABLE IF NOT EXISTS summaries (
  id INTEGER PRIMARY KEY, ts REAL NOT NULL, lang TEXT NOT NULL, status TEXT NOT NULL, error TEXT,
  model TEXT, cost_usd REAL, llm_call_id INTEGER, content TEXT, facts TEXT NOT NULL);

-- When a company filed its results, and recent headlines (marketdata/events.py).
CREATE TABLE IF NOT EXISTS earnings (symbol TEXT NOT NULL, ts REAL NOT NULL, PRIMARY KEY (symbol, ts)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS news (
  id INTEGER PRIMARY KEY, ts REAL NOT NULL, headline TEXT NOT NULL, source TEXT, url TEXT, symbols TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS corporate_actions (
  id INTEGER PRIMARY KEY, ts REAL NOT NULL, symbol TEXT NOT NULL, kind TEXT NOT NULL,
  ratio REAL NOT NULL, detail TEXT);

CREATE TABLE IF NOT EXISTS agent_status (
  id INTEGER PRIMARY KEY CHECK (id = 1), activity TEXT, detail TEXT, updated_at REAL,
  next_actions TEXT);

CREATE INDEX IF NOT EXISTS fills_order ON fills(order_id, id);
CREATE INDEX IF NOT EXISTS orders_strategy_status ON orders(strategy_id, status);
CREATE INDEX IF NOT EXISTS llm_calls_ts ON llm_calls(ts);
CREATE INDEX IF NOT EXISTS decisions_subject ON decisions(subject_type, subject_id, id);
CREATE INDEX IF NOT EXISTS experiments_venue_created ON experiments(venue, created_at);
CREATE INDEX IF NOT EXISTS journal_kind_id ON journal(kind, id);
"""

_local = threading.local()
_db_path: Path | None = None


def init(db_path: Path) -> None:
    global _db_path
    _db_path = Path(db_path)
    _db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = connect()
    # executescript commits any open transaction. Start the writer transaction
    # inside the script so schema creation and version upgrades roll back together.
    try:
        conn.executescript("BEGIN IMMEDIATE;\n" + SCHEMA)
        version = int(get_meta("schema_version") or 1)
        if version > SCHEMA_VERSION:
            raise RuntimeError("Database is newer than this application")
        _migrate(conn)
        for target, upgrade in MIGRATIONS.items():
            if version < target:
                upgrade(conn)
        set_meta("schema_version", str(SCHEMA_VERSION))
        conn.commit()
    except BaseException:
        conn.rollback()
        raise


def _order_state(conn):
    conn.execute("ALTER TABLE strategy_state ADD COLUMN pending_side TEXT")
    conn.execute("""
        INSERT OR IGNORE INTO strategy_state(strategy_id,symbol,in_position)
        SELECT strategy_id,symbol,0 FROM positions WHERE qty>1e-12 AND strategy_id>0
        UNION SELECT strategy_id,symbol,0 FROM orders WHERE strategy_id>0
          AND status IN ('submitted','partially_filled')""")
    conn.execute("""
        UPDATE strategy_state AS s SET
          pending_side=(SELECT side FROM orders WHERE strategy_id=s.strategy_id AND symbol=s.symbol
            AND status IN ('submitted','partially_filled') ORDER BY id DESC LIMIT 1),
          in_position=EXISTS(SELECT 1 FROM positions WHERE strategy_id=s.strategy_id
            AND symbol=s.symbol AND qty>1e-12),
          entry_price=(SELECT avg_cost FROM positions WHERE strategy_id=s.strategy_id
            AND symbol=s.symbol AND qty>1e-12),
          entry_bar=(SELECT opened_at FROM positions WHERE strategy_id=s.strategy_id
            AND symbol=s.symbol AND qty>1e-12)""")
    conn.execute("UPDATE strategy_state SET bars_held=0 WHERE in_position=0")


def _forward(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS forward_books(
        strategy_id INTEGER PRIMARY KEY, started_at REAL NOT NULL,
        capital REAL NOT NULL, frozen TEXT NOT NULL)""")
    conn.execute("""CREATE TABLE IF NOT EXISTS forward_samples(
        strategy_id INTEGER NOT NULL, ts REAL NOT NULL, equity REAL NOT NULL,
        allocation REAL NOT NULL, pnl REAL NOT NULL, PRIMARY KEY(strategy_id,ts))""")


def _probe_reports(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS probe_reports(
        experiment_id INTEGER PRIMARY KEY, ts REAL NOT NULL, report TEXT NOT NULL)""")


def _units(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS sleeve_flows(
        id INTEGER PRIMARY KEY, strategy_id INTEGER NOT NULL, ts REAL NOT NULL,
        delta REAL NOT NULL, nav REAL NOT NULL, units REAL NOT NULL)""")
    conn.execute("CREATE INDEX IF NOT EXISTS flows_by_strategy ON sleeve_flows(strategy_id,id)")
    conn.execute("""CREATE TABLE IF NOT EXISTS completed_trades(
        fill_id INTEGER PRIMARY KEY, strategy_id INTEGER NOT NULL, ts REAL NOT NULL)""")
    conn.execute("CREATE INDEX IF NOT EXISTS completed_by_strategy ON completed_trades(strategy_id,ts)")
    if "unit_return" not in {r[1] for r in conn.execute("PRAGMA table_info(forward_samples)")}:
        conn.execute("ALTER TABLE forward_samples ADD COLUMN unit_return REAL")
    # Reconstruct historical cycles from transactions, keeping only current quantities.
    positions = {}
    for ts, fid, sid, symbol, side, amount in conn.execute("""
        SELECT f.ts,f.id,o.strategy_id,f.symbol,f.side,f.qty FROM fills f JOIN orders o ON o.id=f.order_id
          WHERE o.strategy_id IS NOT NULL
        UNION ALL SELECT ts,COALESCE(json_extract(detail,'$.after_fill_id'),0)+0.5,NULL,symbol,kind,ratio
          FROM corporate_actions WHERE kind='split'
        ORDER BY 1,2"""):
        if side == "split":
            for key in positions:
                if key[1] == symbol:
                    positions[key] *= amount
            continue
        key = sid, symbol
        before = positions.get(key, 0.)
        after = before + (amount if side == "buy" else -amount)
        if before > 0 and after <= 1e-10:
            conn.execute("INSERT OR IGNORE INTO completed_trades VALUES(?,?,?)", (fid, sid, ts))
        if after <= 1e-10:
            positions.pop(key, None)
        else:
            positions[key] = after


def _shadows(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS universe_history(
        id INTEGER PRIMARY KEY, venue TEXT NOT NULL, observed_at REAL NOT NULL, membership TEXT NOT NULL)""")
    conn.execute("""CREATE TABLE IF NOT EXISTS shadow_books(
        venue TEXT NOT NULL, name TEXT NOT NULL, started REAL NOT NULL, last INTEGER NOT NULL,
        frozen TEXT NOT NULL, state TEXT NOT NULL, summary TEXT NOT NULL, PRIMARY KEY(venue,name))""")


def _reuse(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS holdout_windows(
        experiment_id INTEGER PRIMARY KEY, venue TEXT NOT NULL, start INTEGER NOT NULL,
        end INTEGER NOT NULL, reuse INTEGER NOT NULL)""")
    conn.execute("CREATE INDEX IF NOT EXISTS holdout_start ON holdout_windows(venue,start,end)")
    conn.execute("CREATE INDEX IF NOT EXISTS holdout_end ON holdout_windows(venue,end)")
    conn.execute("CREATE INDEX IF NOT EXISTS experiment_created ON experiments(created_at)")
    conn.execute("CREATE INDEX IF NOT EXISTS hypothesis_parent ON hypotheses(parent_id)")
    insert = """INSERT OR IGNORE INTO holdout_windows
        SELECT id,venue,a,b,(SELECT count(*) FROM holdout_windows w WHERE w.venue=t.venue
            AND w.experiment_id<t.id AND w.start<=t.b AND w.end>=t.a)
        FROM (SELECT id,venue,json_extract(windows,'$.test.start') a,json_extract(windows,'$.test.end') b
            FROM experiments WHERE id=? AND test IS NOT NULL AND frozen_at IS NOT NULL AND json_valid(windows)) t
        WHERE a IS NOT NULL AND b IS NOT NULL"""
    for r in conn.execute("SELECT id FROM experiments WHERE test IS NOT NULL ORDER BY id"):
        conn.execute(insert,(r[0],))
    for action, clause in (("added","INSERT"),("finished","UPDATE OF test,windows,frozen_at")):
        conn.execute(f"""CREATE TRIGGER IF NOT EXISTS holdout_{action} AFTER {clause} ON experiments
            WHEN NEW.test IS NOT NULL AND NEW.frozen_at IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM holdout_windows WHERE experiment_id=NEW.id)
            BEGIN {insert.replace('id=?','id=NEW.id')}; END""")


def storage():
    def size(path):
        try:
            return Path(path).stat().st_size
        except FileNotFoundError:
            return 0
    return dict(database_bytes=size(_db_path), wal_bytes=size(str(_db_path)+"-wal"))


def compact_equity():
    """Process bounded slices. Preserve inception, bucket closes and risk peaks."""
    from . import clock
    now = int(clock.now())
    origin = q1("SELECT min(ts) t FROM equity_snapshots")["t"]
    if origin is None:
        return
    for width, age in ((3600,30),(86400,365)):
        key = f"retention:{width}"
        cutoff = (now-86400*age)//width*width
        start = int(float(get_meta(key) or origin))//width*width
        stop = min(cutoff, start+7*86400)
        if stop <= start:
            continue
        with tx():
            # Never copy a discarded historical peak onto a post-correction row.
            since = float(get_meta("risk_peak_since") or 0)
            for row in q("""SELECT min(ts) first,max(ts) last,max(peak_equity) peak
                            FROM equity_snapshots WHERE ts>=? AND ts<?
                            GROUP BY CAST(ts/? AS INTEGER), ts>=? HAVING count(*)>1""",
                         (start, stop, width, since)):
                ex("UPDATE equity_snapshots SET peak_equity=? WHERE ts=?", (row["peak"],row["last"]))
                ex("DELETE FROM equity_snapshots WHERE ts>=? AND ts<? AND ts<>?",
                   (row["first"],row["last"],origin))
            next_row = q1("SELECT min(ts) t FROM equity_snapshots WHERE ts>=?",(stop,))["t"]
            set_meta(key,str(min(cutoff, int(next_row or cutoff)//width*width)))


def _generation(conn):
    if "generation" not in {r[1] for r in conn.execute("PRAGMA table_info(worker_lock)")}:
        conn.execute("ALTER TABLE worker_lock ADD COLUMN generation INTEGER NOT NULL DEFAULT 0")


MIGRATIONS = {2: _order_state, 3: _forward, 4: _probe_reports, 5: _units, 6: _shadows, 7: _reuse, 8: _generation}


def _migrate(conn: sqlite3.Connection) -> None:
    """Additive column migrations for databases created by older versions."""
    cols = {r[1] for r in conn.execute("PRAGMA table_info(strategies)")}
    if "probe" not in cols:
        conn.execute("ALTER TABLE strategies ADD COLUMN probe INTEGER NOT NULL DEFAULT 0")
    if "bar_seconds" not in {r[1] for r in conn.execute("PRAGMA table_info(experiments)")}:
        conn.execute("ALTER TABLE experiments ADD COLUMN bar_seconds INTEGER")  # NULL on rows from before it was stored
    snapshots = {r[1] for r in conn.execute("PRAGMA table_info(equity_snapshots)")}
    if "crypto_benchmark_symbol" not in snapshots:
        conn.execute("ALTER TABLE equity_snapshots ADD COLUMN crypto_benchmark_symbol TEXT")
    if "idle_pnl" not in snapshots:
        for col in ("idle_value", "idle_pnl"):  # NULL on rows from before idle cash could be held in QQQ
            conn.execute(f"ALTER TABLE equity_snapshots ADD COLUMN {col} REAL")
    if conn.execute("SELECT 1 FROM meta WHERE key='dsl_versioned'").fetchone() is None:
        # Experiments and strategies stored before specs carried a DSL version ran version 1 rules (see
        # research/strategy.py DSL_VERSION). Runs once, so rows written later keep their own version.
        for table in ("experiments", "strategies"):
            conn.execute(f"UPDATE {table} SET spec=json_set(spec, '$.dsl_version', 1) "
                         "WHERE json_extract(spec, '$.dsl_version') IS NULL")
        # OR IGNORE: the API and worker processes of run_all can both get here on the same first start
        conn.execute("INSERT OR IGNORE INTO meta(key, value) VALUES('dsl_versioned', '1')")


def connect() -> sqlite3.Connection:
    """Thread-local connection."""
    if _db_path is None:
        raise RuntimeError("db.init() not called")
    conn = getattr(_local, "conn", None)
    if conn is not None and getattr(_local, "path", None) == _db_path:
        return conn
    if conn is not None:
        conn.close()
    conn = sqlite3.connect(str(_db_path), timeout=30, isolation_level=None,
                           check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=30000")
    _local.conn = conn
    _local.path = _db_path
    return conn


def close_thread_connection() -> None:
    conn = getattr(_local, "conn", None)
    if conn is not None:
        conn.close()
        _local.conn = None


@contextmanager
def tx():
    """IMMEDIATE transaction: serialises writers, all-or-nothing."""
    conn = connect()
    if conn.in_transaction:  # nested use joins the outer transaction
        yield conn
        return
    conn.execute("BEGIN IMMEDIATE")
    try:
        check_owner()
        yield conn
        check_owner()
        conn.execute("COMMIT")
    except BaseException:
        conn.execute("ROLLBACK")
        raise


def q(sql: str, params: Iterable[Any] = ()) -> list[sqlite3.Row]:
    return connect().execute(sql, tuple(params)).fetchall()


def q1(sql: str, params: Iterable[Any] = ()) -> sqlite3.Row | None:
    return connect().execute(sql, tuple(params)).fetchone()


def ex(sql: str, params: Iterable[Any] = ()) -> int:
    if worker_identity is not None and not connect().in_transaction:
        with tx() as conn:
            return conn.execute(sql, tuple(params)).lastrowid
    cur = connect().execute(sql, tuple(params))
    return cur.lastrowid


def _sanitize(obj: Any) -> Any:
    if isinstance(obj, float):
        return None if not math.isfinite(obj) else obj
    if isinstance(obj, dict):
        return {k: _sanitize(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize(v) for v in obj]
    return obj


def dumps(obj: Any) -> str:
    return json.dumps(_sanitize(obj), sort_keys=True, default=_json_default, separators=(",", ":"), allow_nan=False)


def loads(s: str | None, default: Any = None) -> Any:
    if s is None or s == "":
        return default
    return json.loads(s)


def _json_default(o: Any):
    try:
        import numpy as np
        if isinstance(o, np.integer):
            return int(o)
        if isinstance(o, np.floating):
            return None if not np.isfinite(o) else float(o)
        if isinstance(o, np.ndarray):
            return _sanitize(o.tolist())
        if isinstance(o, np.bool_):
            return bool(o)
    except ImportError:  # pragma: no cover
        pass
    raise TypeError(f"not JSON serialisable: {type(o)}")


def row_dict(row: sqlite3.Row | None, json_fields: Iterable[str] = ()) -> dict | None:
    if row is None:
        return None
    d = dict(row)
    for f in json_fields:
        if f in d:
            d[f] = loads(d[f])
    return d


def get_meta(key: str, default: str | None = None) -> str | None:
    r = q1("SELECT value FROM meta WHERE key=?", (key,))
    return r["value"] if r else default


def set_meta(key: str, value: str) -> None:
    ex("INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
       (key, value))


def now() -> float:
    return time.time()
