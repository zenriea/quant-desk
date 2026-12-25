"""The trade journal: every closed trade in one pass, and the operator's own notes on them."""
import json
import re
from pathlib import Path

import pytest

from conftest import make_strategy, put_quote
from quantdesk import clock, db, trade_notes
from quantdesk.agent import journal
from quantdesk.trading import ledger
from quantdesk.trading.autopsy import autopsies, round_trips
from test_api import client, public_client, viewer_client  # noqa: F401  (fixtures)
from test_autopsy import fill
from test_shorts import fill as fill_symbol

ROOT = Path(__file__).resolve().parents[1]
WRITE = {"X-QD": "1"}
NOTE = {"note": "Waited for the pullback.", "setup": "Pullback", "tags": ["patience"], "mistakes": ["late_exit", "my own words"],
        "emotion": "calm", "followed_plan": True}


def one_trade(price=110, **more):
    sid = make_strategy(**more)
    fill(sid, "buy", 10, 100, 1)
    fill(sid, "sell", 10, price, 1)
    return db.q1("SELECT MAX(fill_id) id FROM completed_trades")["id"]


def test_the_short_rows_say_the_same_as_the_explanations(env):
    a, b, short = make_strategy(), make_strategy({"direction": "pair", "universe": ["AAPL", "MSFT"]}), make_strategy({"direction": "short"})
    db.ex("UPDATE strategies SET probe=1 WHERE id=?", (b,))
    put_quote("AAPL", 100, 100)
    fill(a, "buy", 10, 100, 1, spread_bps=10, slippage_bps=5)
    fill(b, "buy", 3, 50, 0.5)            # two strategies in the same symbol at once
    fill(a, "buy", 10, 102, 1)
    held = clock.now() + 60
    fill(a, "sell", 5, 110, 1)
    fill(b, "sell", 3, 49, 0.5)
    fill(a, "sell", 15, 110, 1)
    fill(a, "buy", 1, 100)                # a second trade right after the first
    fill(a, "sell", 1, 100.05, 0.10)
    fill_symbol(short, "short", 100, 100.0)
    ledger.charge_borrow()
    clock.advance(3 * 86400)
    assert ledger.charge_borrow() > 0
    fill_symbol(short, "cover", 100, 101.0, 2)
    fill(a, "buy", 1, 100)                # still open, so not a trade yet
    db.ex("INSERT INTO corporate_actions(ts,symbol,kind,ratio,detail) VALUES(?,'AAPL','dividend',2,?)",
          (clock.now(), db.dumps({"holders_as_of": held, "credits": {str(a): 2.0, str(b): 0.3}})))
    told, found = autopsies(), round_trips()
    assert len(told) == len(found["trades"]) == 4
    for t, row in zip(told, found["trades"], strict=True):
        assert (row["id"], row["strategy_id"], row["symbol"], row["short"]) == (t["fill_id"], t["strategy_id"], t["symbol"], t["short"])
        assert (row["opened"], row["closed"]) == (int(t["opened_at"]), int(t["closed_at"]))
        assert row["pnl"] == pytest.approx(t["pnl"], abs=1e-4) and row["return"] == pytest.approx(t["return"], abs=1e-6)
        assert {"won": "made money", "costs": "costs were larger", "against": "moved against"}[row["outcome"]] in t["verdict"]
        assert t["outcome"] == row["outcome"] and (t["test"] is None) == found["strategies"][t["strategy_id"]]["pair"]
    assert sum(t["dividends"] for t in told) == pytest.approx(2.3)
    assert [row["outcome"] for row in found["trades"]] == ["against", "costs", "won", "against"]
    assert found["strategies"][a] == {"name": "t", "version": 1, "probe": False, "pair": False}
    assert found["strategies"][b]["probe"] and found["strategies"][b]["pair"]


def test_the_trades_endpoints_serve_all_rows_and_one_explanation(viewer_client):  # noqa: F811
    assert viewer_client.get("/api/journal/trades").status_code == 401
    viewer_client.post("/api/login", json={"password": "just looking around"})
    assert viewer_client.get("/api/journal/trades").json() == {"strategies": {}, "trades": []}
    first, last = one_trade(), one_trade(90)
    body = viewer_client.get("/api/journal/trades").json()
    assert [t["id"] for t in body["trades"]] == [last, first] and body["trades"][0]["exit"] == "r"
    story = viewer_client.get(f"/api/journal/trades/{first}").json()
    assert story["fill_id"] == first and "made money after costs" in story["verdict"]
    assert viewer_client.get("/api/journal/trades/999999").status_code == 404


def test_a_note_is_added_changed_and_deleted(client):  # noqa: F811
    client.post("/api/login", json={"password": "correct horse"})
    trade = one_trade()
    made = client.post("/api/journal/notes", json={**NOTE, "fill_id": trade, "tags": [" #Patience ", "patience", "", "two  words"]}, headers=WRITE)
    assert made.status_code == 200
    note = made.json()
    assert (note["fill_id"], note["day"], note["tags"], note["mistakes"]) == (trade, None, ["Patience", "two words"], NOTE["mistakes"])
    assert note["created_at"] == note["updated_at"] == clock.now() and note["followed_plan"] == 1
    day = client.post("/api/journal/notes", json={"note": "Quiet.", "day": "2026-12-23"}, headers=WRITE).json()
    assert day["day"] == "2026-12-23" and day["emotion"] is None and day["followed_plan"] is None
    assert client.get("/api/journal/notes").json() == [day, note]

    clock.advance(60)
    path = f"/api/journal/notes/{note['id']}"
    changed = client.post(path, json={"note": "Better wording.", "followed_plan": False, "updated_at": note["updated_at"]}, headers=WRITE).json()
    assert (changed["note"], changed["tags"], changed["followed_plan"], changed["fill_id"]) == ("Better wording.", [], 0, trade)
    assert changed["created_at"] == note["created_at"] and changed["updated_at"] == clock.now()
    stale = client.post(path, json={"note": "From an older page", "updated_at": note["updated_at"]}, headers=WRITE)
    assert stale.status_code == 409 and "changed somewhere else" in stale.json()["detail"]
    assert client.get("/api/journal/notes").json()[1] == changed

    unseen = client.delete(f"{path}?updated_at={note['updated_at']}", headers=WRITE)
    assert unseen.status_code == 409 and client.get("/api/journal/notes").json()[1] == changed  # a newer text is never deleted unseen
    assert client.delete(f"{path}?updated_at={changed['updated_at']}", headers=WRITE).json() == {"ok": True}
    assert client.get("/api/journal/notes").json() == [day]
    assert client.post(path, json={"note": "Too late", "updated_at": changed["updated_at"]}, headers=WRITE).status_code == 404
    assert [t["fill_id"] for t in autopsies()] == [trade]  # only the note is gone


def test_what_a_note_may_hold(client, monkeypatch):  # noqa: F811
    client.post("/api/login", json={"password": "correct horse"})
    trade = one_trade()

    def add(**body):
        return client.post("/api/journal/notes", json={"fill_id": trade, **body}, headers=WRITE)
    for refused in ({}, {"note": "  \n "}, {"tags": ["#", " "]}, {"note": "x", "day": "2026-12-23"}, {"note": "x", "fill_id": None}):
        assert add(**refused).status_code == 400, refused
    for wrong in ({"note": "x" * 4001}, {"setup": "x" * 61}, {"tags": ["x" * 31]}, {"tags": ["a"] * 13}, {"mistakes": ["x" * 61]},
                  {"emotion": "furious"}, {"followed_plan": "yes"}, {"note": 5}, {"note": "x", "fill_id": None, "day": "yesterday"}):
        assert add(**wrong).status_code == 422, wrong
    assert add(note="x", fill_id=trade - 1).status_code == 404  # an opening fill is not a closed trade
    assert client.get("/api/journal/notes").json() == []
    assert add(followed_plan=False).status_code == 200  # one field is enough
    assert add(note="again").status_code == 409
    monkeypatch.setattr(trade_notes, "MAX_NOTES", 1)
    assert add(note="x", fill_id=None, day="2026-12-23").status_code == 400


def test_notes_are_the_operators_alone(viewer_client):  # noqa: F811
    trade_notes.add(one_trade(), None, note="Private thought")
    nid = trade_notes.listing()[0]["id"]
    body = {"note": "x", "day": "2026-12-23", "updated_at": 1}

    def tries(headers):
        return [viewer_client.get("/api/journal/notes").status_code, viewer_client.post("/api/journal/notes", json=body, headers=headers).status_code,
                viewer_client.post(f"/api/journal/notes/{nid}", json=body, headers=headers).status_code,
                viewer_client.delete(f"/api/journal/notes/{nid}", headers=headers).status_code]
    assert tries(WRITE) == [401] * 4
    viewer_client.post("/api/login", json={"password": "just looking around"})
    assert tries(WRITE) == [403] * 4
    assert "Private thought" not in "".join(viewer_client.get(p).text for p in ("/api/journal/trades", "/api/journal", "/api/trades", "/api/state"))
    viewer_client.post("/api/logout", headers=WRITE)
    viewer_client.post("/api/login", json={"password": "correct horse"})
    assert tries({}) == [200, 403, 403, 403]  # a change needs the X-QD header
    assert [n["note"] for n in trade_notes.listing()] == ["Private thought"]


def test_a_public_page_does_not_serve_notes(public_client):  # noqa: F811
    assert public_client.get("/api/journal/trades").status_code == 200
    assert public_client.get("/api/journal/notes").status_code == 403


def test_notes_leave_the_desks_own_journal_alone(client):  # noqa: F811
    """An older database gains the table, keeps every record, and writing notes adds nothing to the desk's log."""
    client.post("/api/login", json={"password": "correct horse"})
    trade = one_trade()
    journal.write("observation", "Breadth was flat.", "Nothing to do.", author="rules")
    before = [tuple(r) for r in db.q("SELECT * FROM journal ORDER BY id")]
    db.ex("DROP TABLE trade_notes")
    db.init(db.connect().execute("PRAGMA database_list").fetchone()["file"])
    note = client.post("/api/journal/notes", json={**NOTE, "fill_id": trade}, headers=WRITE).json()
    note = client.post(f"/api/journal/notes/{note['id']}", json={"note": "Changed", "updated_at": note["updated_at"]}, headers=WRITE).json()
    assert client.delete(f"/api/journal/notes/{note['id']}?updated_at={note['updated_at']}", headers=WRITE).json() == {"ok": True}
    assert [tuple(r) for r in db.q("SELECT * FROM journal ORDER BY id")] == before


def test_nothing_else_in_the_desk_reads_the_notes():
    """They must not reach prompts, gates or trading."""
    named = {p.relative_to(ROOT / "quantdesk").as_posix() for p in (ROOT / "quantdesk").rglob("*.py") if "trade_notes" in p.read_text(encoding="utf-8")}
    assert named == {"db.py", "trade_notes.py", "api/app.py"}


def test_the_page_offers_the_feelings_the_server_accepts():
    from quantdesk.api.app import NoteBody
    offered = re.search(r"export const EMOTIONS = (\[.*?\]);", (ROOT / "web/journal-model.mjs").read_text(encoding="utf-8"))
    assert set(json.loads(offered[1])) == set(NoteBody.model_json_schema()["properties"]["emotion"]["anyOf"][0]["enum"])
