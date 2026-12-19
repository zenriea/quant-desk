"""Prospective evidence starts only when a funded strategy is observed."""
from .. import clock, db, settings
from ..research.experiment import EXECUTION_TIMING
from . import ledger


def start(sid):
    s = db.q1("SELECT * FROM strategies WHERE id=? AND status='active' AND allocation>0", (sid,))
    if not s:
        return
    v = s["venue"]
    frozen = {"spec": db.loads(s["spec"]), "execution": EXECUTION_TIMING, "order_settings": settings.get("execution"),
              "benchmark": settings.get("benchmarks")[v], "costs": settings.get("costs")[v],
              "symbols": settings.get("universe")[v], "probe": bool(s["probe"])}
    se = ledger.sleeve_equity(sid, s["allocation"])
    frozen["opening_nav"] = ledger.unit_value(sid, s["allocation"], se["equity"])
    frozen["opening_pnl"] = se["realized"] + se["unrealized"]
    db.ex("INSERT OR IGNORE INTO forward_books VALUES(?,?,?,?)",
          (sid, clock.now(), se["equity"], db.dumps(frozen)))


def sample(sid, allocation):
    book = db.q1("SELECT * FROM forward_books WHERE strategy_id=?", (sid,))
    if not book:
        start(sid)
        return
    ts = int(clock.now() // 900) * 900
    if ts <= book["started_at"]:
        return
    se = ledger.sleeve_equity(sid, allocation)
    pnl = se["realized"] + se["unrealized"] - db.loads(book["frozen"])["opening_pnl"]
    base = db.loads(book["frozen"]).get("opening_nav")
    if base is None:
        initial = book["capital"] - db.loads(book["frozen"])["opening_pnl"]
        base = book["capital"] / initial if initial > 0 else None
    nav = ledger.unit_value(sid, allocation, se["equity"])
    db.ex("INSERT OR IGNORE INTO forward_samples(strategy_id,ts,equity,allocation,pnl,unit_return) VALUES(?,?,?,?,?,?)",
          (sid, ts, se["equity"], allocation, pnl, nav / base - 1 if base and base > 0 else None))
