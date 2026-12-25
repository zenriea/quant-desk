"""The operator's own notes on closed trades and on days: the setup, what went wrong, how it felt.

They are personal. Only the operator can read them (api/app.py), and nothing else in the desk does: they never
reach the desk's journal, the analyst's prompts, the gates or trading.
"""
from __future__ import annotations

import sqlite3

from . import clock, db

MAX_NOTES = 5000  # shortcut: the page gets every note at once; send them in pages if anyone writes more
_LISTS = ("tags", "mistakes")


class Conflict(RuntimeError):
    pass


def listing() -> list[dict]:
    return [db.row_dict(r, _LISTS) for r in db.q("SELECT * FROM trade_notes ORDER BY id DESC")]


def _one(nid: int) -> dict | None:
    return db.row_dict(db.q1("SELECT * FROM trade_notes WHERE id=?", (nid,)), _LISTS)


def _words(values: list[str]) -> list[str]:
    """Trimmed, without a leading #, and each word once however it is capitalised."""
    kept = {}
    for value in values:
        word = " ".join(value.split()).lstrip("# ")
        if word:
            kept.setdefault(word.casefold(), word)
    return list(kept.values())


def _clean(note: str = "", setup: str = "", tags=(), mistakes=(), emotion: str | None = None, followed_plan: bool | None = None) -> tuple:
    """The columns from note to followed_plan, in the order of the table."""
    note, setup, tags, mistakes = note.strip(), " ".join(setup.split()), _words(tags), _words(mistakes)
    if not (note or setup or tags or mistakes or emotion) and followed_plan is None:
        raise ValueError("The note is empty. Write something, or choose a tag, a mistake or a feeling.")
    return note, setup, db.dumps(tags), db.dumps(mistakes), emotion, followed_plan


def add(fill_id: int | None, day: str | None, **fields) -> dict:
    """One note for a closed trade (named by its closing fill) or for a day."""
    values = _clean(**fields)
    if (fill_id is None) == (day is None):
        raise ValueError("A note belongs to one closed trade or to one day.")
    with db.tx():
        if fill_id is not None and not db.q1("SELECT 1 FROM completed_trades WHERE fill_id=?", (fill_id,)):
            raise LookupError("There is no closed trade with this number.")
        if db.q1("SELECT COUNT(*) n FROM trade_notes")["n"] >= MAX_NOTES:
            raise ValueError(f"The journal holds {MAX_NOTES} notes at most. Delete one first.")
        now = clock.now()
        try:
            nid = db.ex("INSERT INTO trade_notes(created_at, updated_at, fill_id, day, note, setup, tags, mistakes, emotion, followed_plan) "
                        "VALUES(?,?,?,?,?,?,?,?,?,?)", (now, now, fill_id, day, *values))
        except sqlite3.IntegrityError:
            raise Conflict(f"This {'day' if fill_id is None else 'trade'} already has a note, written somewhere else.") from None
    return _one(nid)


def change(nid: int, updated_at: float, **fields) -> dict:
    """``updated_at`` is the version the edit started from, so an edit never replaces a newer one unseen."""
    values = _clean(**fields)
    with db.tx():
        before = _one(nid)
        if not before:
            raise LookupError("This note no longer exists.")
        if before["updated_at"] != updated_at:
            raise Conflict("This note was changed somewhere else since you opened it.")
        db.ex("UPDATE trade_notes SET updated_at=?, note=?, setup=?, tags=?, mistakes=?, emotion=?, followed_plan=? WHERE id=?",
              (clock.now(), *values, nid))
    return _one(nid)


def remove(nid: int, updated_at: float) -> None:
    """Like an edit, a delete never takes a newer version unseen."""
    with db.tx():
        before = _one(nid)
        if before and before["updated_at"] != updated_at:
            raise Conflict("This note was changed somewhere else since you opened it.")
        db.ex("DELETE FROM trade_notes WHERE id=?", (nid,))
