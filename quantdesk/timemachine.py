"""The desk as its own records had it at a past moment. Reads only.

Most tables only grow, so a cut on their timestamp is enough. A few rows are updated later (an experiment is re-judged,
a strategy is retired or resized, a belief is replaced): for those the earlier value comes from the append-only record of the
change, or from the first verdict that the experiment keeps. What has no such record is left out: quotes, price history (providers
correct it later), the analyst's live status, news older than a week and the rivals' books.
"""
from __future__ import annotations

import math

from . import clock, db
from .config import DEFAULT_SETTINGS

SNAPSHOT_SEC, SAMPLE_SEC = 60, 900  # these rows carry the start of their slot and may be written at its end
JOURNAL_ROWS = 12


def rewind(at: float) -> dict:
    now = clock.now()
    start = float(db.get_meta("account_started_at") or now)
    at = min(max(at, start), now)
    strategies = _strategies(at)
    return {"at": at, "start": start, "now": now,
            "earlier": db.q1("SELECT MAX(ts) t FROM journal WHERE ts<? AND ts>=?", (at, start))["t"],
            "later": db.q1("SELECT MIN(ts) t FROM journal WHERE ts>? AND ts<=?", (at, now))["t"],
            "controls": _controls(at), "account": _account(at), "positions": _positions(at, strategies),
            "strategies": strategies, "orders": _open_orders(at), "research": _research(at), "beliefs": _beliefs(at),
            "journal": [db.row_dict(r, ["refs"]) for r in db.q(
                "SELECT id, ts, kind, title, body, refs, author FROM journal WHERE ts<=? ORDER BY id DESC LIMIT ?", (at, JOURNAL_ROWS))]}


def _snapshot(at: float):
    return db.q1("SELECT * FROM equity_snapshots WHERE ts<=? ORDER BY ts DESC LIMIT 1", (at - SNAPSHOT_SEC,))


def _account(at: float) -> dict | None:
    from .trading import mtm
    s = _snapshot(at)
    if not s:
        return None
    initial = float(db.get_meta("initial_capital"))
    name = mtm.benchmark_names()
    benchmark = name(s["ts"])
    # "Since the start" needs a benchmark that was there from the start.
    whole = benchmark and benchmark == name(db.q1("SELECT MIN(ts) t FROM equity_snapshots")["t"])
    return {"at": s["ts"], "equity": s["equity"], "cash": s["cash"], "gross": s["gross"], "return": s["equity"] / initial - 1,
            "benchmark": benchmark,
            "benchmark_return": s["benchmark_equity"] / initial - 1 if s["benchmark_equity"] and whole else None}


def _positions(at: float, strategies: list[dict]) -> list[dict]:
    """Shares from the fills booked by then, at the price in the desk's own last account record."""
    from .trading import ledger
    snap = _snapshot(at)
    marks = db.loads(snap["detail"], {}) or {} if snap else {}
    names = {s["id"]: s["name"] for s in strategies} | {ledger.OPERATOR_SLEEVE: "Idle cash"}
    split = {r["symbol"] for r in db.q("SELECT symbol FROM corporate_actions WHERE kind='split' AND ts>? AND ts<=?",
                                       (snap["ts"] if snap else 0, at))}  # shares already converted, the recorded price not
    _, held = ledger._replay(until=math.nextafter(at, math.inf))
    out = []
    for (sid, symbol), qty in held.items():
        if abs(qty) > 1e-10:
            mark = None if symbol in split else (marks.get(symbol) or {}).get("mark")
            out.append({"strategy_id": sid, "strategy": names.get(sid, "-"), "symbol": symbol, "qty": qty, "mark": mark,
                        "value": qty * mark if mark is not None else None})
    return sorted(out, key=lambda p: -abs(p["value"] or 0))


def _strategies(at: float) -> list[dict]:
    """A waiting strategy already has an activation time, so only money makes it live."""
    out = []
    for s in db.q("SELECT id, name, version, venue, probe, allocation, activated_at, retired_at, "
                  "(SELECT COALESCE(SUM(delta),0) FROM sleeve_flows f WHERE f.strategy_id=s.id AND f.ts>?) resized_later "
                  "FROM strategies s WHERE created_at<=? ORDER BY id DESC", (at, at)):
        money = s["allocation"] - s["resized_later"] if s["activated_at"] and s["activated_at"] <= at else 0
        status = "retired" if s["retired_at"] and s["retired_at"] <= at else "live" if money > 0 else "waiting"
        result = db.q1("SELECT pnl FROM forward_samples WHERE strategy_id=? AND ts<=? ORDER BY ts DESC LIMIT 1", (s["id"], at - SAMPLE_SEC))
        out.append({"id": s["id"], "name": f"{s['name']} v{s['version']}", "venue": s["venue"], "probe": bool(s["probe"]),
                    "status": status, "allocation": money, "pnl": result["pnl"] if result else None})
    return out


def _open_orders(at: float) -> list[dict]:
    return [dict(r) for r in db.q(
        "SELECT id, symbol, side, qty, (SELECT COALESCE(SUM(qty),0) FROM fills f WHERE f.order_id=o.id AND f.ts<=?) filled "
        "FROM orders o WHERE created_at<=? AND (closed_at IS NULL OR closed_at>?) ORDER BY id DESC", (at, at, at))]


def _research(at: float) -> dict:
    """An experiment keeps its first verdict when it is judged again. Later ones each have their own journal entry."""
    judged_again = {r["eid"]: "passed" if r["title"].endswith("(passed)") else "failed" for r in db.q(
        "SELECT title, json_extract(refs,'$.experiment_id') eid FROM journal WHERE kind='test' AND title LIKE 'Re-judged experiment %' "
        "AND ts<=? ORDER BY id", (at,))}
    rows = []
    for e in db.q("SELECT e.id, e.venue, e.status, e.completed_at, h.title, json_extract(e.test,'$.total_return') test_return, "
                  "COALESCE(json_extract(e.gates,'$.first_judged.passed'), json_extract(e.gates,'$.passed')) first_passed "
                  "FROM experiments e JOIN hypotheses h ON h.id=e.hypothesis_id WHERE e.created_at<=? ORDER BY e.id DESC", (at,)):
        done = e["completed_at"] is not None and e["completed_at"] <= at
        first = "finished" if e["first_passed"] is None else "passed" if e["first_passed"] else "failed"
        status = "running" if not done else e["status"] if e["status"] in ("error", "interrupted") else judged_again.get(e["id"], first)
        rows.append({"id": e["id"], "title": e["title"], "venue": e["venue"], "status": status, "test_return": e["test_return"] if done else None})
    return {"tested": sum(r["status"] in ("passed", "failed", "finished") for r in rows),
            "passed": sum(r["status"] == "passed" for r in rows), "latest": rows[:8]}


def _beliefs(at: float) -> list[dict]:
    """Nothing records when a belief was replaced, so the saving rule is run again over the beliefs written by then:
    a new one replaces older ones that make the same claim, and after each batch a market keeps its newest eight."""
    from .agent.research_loop import BELIEFS_KEPT, same_claim
    kept: dict[str, list] = {}
    for b in db.q("SELECT id, ts, venue, statement, confidence, llm_call_id FROM beliefs WHERE ts<=? ORDER BY id", (at,)):
        rows = kept.get(b["venue"], [])
        # One batch shares its model call; without one, its rows are written within moments of each other.
        if rows and (rows[-1]["llm_call_id"] != b["llm_call_id"] or b["llm_call_id"] is None and b["ts"] - rows[-1]["ts"] >= 1):
            rows = rows[-BELIEFS_KEPT:]
        kept[b["venue"]] = [*(o for o in rows if not same_claim(o["statement"], b["statement"])), dict(b)]
    return sorted((b for rows in kept.values() for b in rows[-BELIEFS_KEPT:]), key=lambda b: -b["id"])


def _settings(group: str, at: float) -> dict:
    """A settings group as it stood: the defaults with every recorded change up to then."""
    values = dict(DEFAULT_SETTINGS[group])
    for r in db.q("SELECT detail FROM audit_log WHERE action=? AND ts<=? ORDER BY id", (f"settings.{group}", at)):
        values |= db.loads(r["detail"], {}) or {}
    return values


def _controls(at: float) -> dict:
    def on(started: str, cleared: str) -> bool:
        r = db.q1("SELECT title FROM journal WHERE title IN (?,?) AND ts<=? ORDER BY id DESC LIMIT 1", (started, cleared, at))
        return bool(r) and r["title"] == started
    return {**_settings("agent", at), "drawdown_halt": on("Max drawdown reached - new risk halted", "Drawdown halt reset by operator"),
            "system_halt": on("Ledger integrity check FAILED - new risk halted", "System halt cleared by operator"),
            "daily_loss": bool(db.q1("SELECT 1 FROM journal WHERE title='Daily loss limit reached' AND ts<=? AND ts>=?",
                                     (at, at - at % 86400)))}
