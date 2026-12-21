"""Idea box: trading ideas the operator typed, queued for the analyst.

The text is untrusted. It only ever reaches the model as data; the resulting rules go through the same
validation, sealed test and gates as any other experiment (research_loop.research_cycle).
"""
from __future__ import annotations

from .. import clock, db

PER_DAY = 3  # per UTC day, separate from the automatic research limit
_ENDED = {"done": "done", "no_idea": "declined", "invalid_spec": "declined"}
_WAITING = {"budget": "Waiting for AI budget.", "no_data": "Waiting for market data."}


class LimitReached(RuntimeError):
    pass


def left_today() -> int:
    """Ideas that failed for technical reasons do not use up a slot."""
    now = clock.now()
    used = db.q1("SELECT COUNT(*) n FROM ideas WHERE ts>=? AND status!='failed'", (now - now % 86400,))["n"]
    return max(0, PER_DAY - used)


def submit(venue: str, text: str) -> int:
    with db.tx():  # count and insert together, so two quick clicks cannot pass the limit
        if not left_today():
            raise LimitReached(f"{PER_DAY} ideas a day is the limit. It resets at 00:00 UTC.")
        return db.ex("INSERT INTO ideas(ts, venue, text, status) VALUES(?,?,?,'queued')", (clock.now(), venue, text))


def next_queued():
    return db.q1("SELECT * FROM ideas WHERE status='queued' ORDER BY id LIMIT 1")


def set_status(iid: int, status: str, note: str | None = None, experiment_id: int | None = None) -> None:
    db.ex("UPDATE ideas SET status=?, note=?, experiment_id=? WHERE id=?", (status, note, experiment_id, iid))


def finish(iid: int, result: dict) -> None:
    """Record what research_cycle returned for this idea."""
    status = result.get("status")
    if status in _WAITING:
        set_status(iid, "queued", _WAITING[status])
        return
    note = result.get("why") or result.get("error")
    if status == "llm_error":
        note = "The AI call failed. Send it again later."
    set_status(iid, _ENDED.get(status, "failed"), note, result.get("experiment_id"))


def listing(limit: int = 5) -> list[dict]:
    return [dict(r) for r in db.q(
        "SELECT i.*, h.title, e.status AS experiment_status, json_extract(e.test,'$.total_return') AS test_return "
        "FROM ideas i LEFT JOIN experiments e ON e.id=i.experiment_id LEFT JOIN hypotheses h ON h.id=e.hypothesis_id "
        "ORDER BY i.id DESC LIMIT ?", (limit,))]
