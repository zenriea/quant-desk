"""A fixed pre-upgrade database independent of the current schema."""
from pathlib import Path
import sqlite3

from quantdesk import db
from quantdesk.trading import ledger


def test_migrate_fef0c6e_book_twice(tmp_path):
    path = tmp_path / "legacy.db"
    con = sqlite3.connect(path)
    con.executescript(Path(__file__).with_name("fef0c6e.sql").read_text())
    con.executescript("""
    INSERT INTO meta VALUES('schema_version','1'),('account_started_at','1'),('dsl_versioned','1');
    INSERT INTO settings VALUES('agent','{"paused":true}',1,'operator');
    INSERT INTO strategies(id,hypothesis_id,experiment_id,name,version,venue,spec,spec_hash,status,approved_allocation,allocation,thesis,exit_plan,expectations,invalidation,created_at,probe)
    VALUES(1,1,1,'test',1,'NASDAQ','{}','x','active',10000,10000,'t','x','{}','{}',1,0),(2,2,2,'coin',1,'CRYPTO','{}','y','active',10000,10000,'t','x','{}','{}',1,1);
    INSERT INTO positions(strategy_id,symbol,venue,qty,avg_cost,opened_at)
    VALUES(1,'AAPL','NASDAQ',2,100,2),(2,'BTC-USD','CRYPTO',0.5,1000,2);
    INSERT INTO orders(id,client_order_id,strategy_id,symbol,venue,side,qty,filled_qty,status,reason,rationale,origin,created_at,eligible_at,expires_at)
    VALUES(1,'a',1,'AAPL','NASDAQ','buy',2,2,'filled','entry','reason','agent',1,2,3),
          (2,'b',2,'BTC-USD','CRYPTO','buy',1,.5,'partially_filled','entry','reason','agent',1,2,3000),
          (3,'c',1,'TSLA','NASDAQ','buy',1,0,'submitted','entry','reason','agent',2,1000,3000),
          (4,'d',1,'AAPL','NASDAQ','sell',2,0,'submitted','entry','reason','agent',2,1000,3000);
    INSERT INTO strategy_state(strategy_id,symbol,in_position,entry_price)
    VALUES(1,'TSLA',1,200),(1,'AAPL',0,NULL),(2,'BTC-USD',1,1000);
    INSERT INTO fills(order_id,ts,symbol,side,qty,price,fee) VALUES(1,2,'AAPL','buy',2,100,0),(2,2,'BTC-USD','buy',.5,1000,0);
    INSERT INTO cash_ledger(ts,delta,kind) VALUES(1,100000,'deposit'),(2,-200,'buy'),(2,-500,'buy');
    INSERT INTO experiments(id,hypothesis_id,created_at,venue,kind,spec,spec_hash,status,test,gates)
    VALUES(1,1,1,'NASDAQ','dsl','{}','x','passed','{}','{"passed":true}');
    INSERT INTO equity_snapshots(ts,equity,cash,gross,crypto_gross,peak_equity) VALUES(2,100000,99300,700,500,100000);
    INSERT INTO corporate_actions(ts,symbol,kind,ratio,detail) VALUES(1,'QQQ','split',2,'{}');
    INSERT INTO worker_lock VALUES(1,'old',1,1);
    """)
    tables = "settings strategies orders positions cash_ledger fills experiments equity_snapshots corporate_actions worker_lock".split()
    saved = {t: con.execute(f"SELECT * FROM {t} ORDER BY rowid").fetchall() for t in tables}
    con.close()
    db.close_thread_connection()
    for _ in range(2):
        db.init(path)
        assert int(db.get_meta("schema_version")) == db.SCHEMA_VERSION >= 2
        assert ledger.integrity_check()["ok"] and ledger.cash() == 99300
        for table, rows in saved.items():
            assert [tuple(r)[:len(rows[0])] for r in db.q(f"SELECT * FROM {table} ORDER BY rowid")] == rows
        assert {r["symbol"]: (r["in_position"], r["pending_side"]) for r in db.q("SELECT * FROM strategy_state")} == {
            "TSLA": (0, "buy"), "AAPL": (1, "sell"), "BTC-USD": (1, "buy")}
        db.close_thread_connection()


def test_interrupted_and_concurrent_startup(tmp_path, monkeypatch):
    import pytest
    from concurrent.futures import ThreadPoolExecutor
    path = tmp_path / "concurrent.db"
    with sqlite3.connect(path) as con:
        con.executescript(Path(__file__).with_name("fef0c6e.sql").read_text())
    upgrade = db.MIGRATIONS[2]

    def interrupt(c):
        upgrade(c)
        raise RuntimeError("interrupted")

    monkeypatch.setitem(db.MIGRATIONS, 2, interrupt)
    with pytest.raises(RuntimeError, match="interrupted"):
        db.init(path)
    assert "pending_side" not in {r["name"] for r in db.q("PRAGMA table_info(strategy_state)")}
    monkeypatch.setitem(db.MIGRATIONS, 2, upgrade)
    with ThreadPoolExecutor(2) as pool:
        list(pool.map(db.init, [path, path]))
    assert int(db.get_meta("schema_version")) == db.SCHEMA_VERSION
    db.close_thread_connection()
