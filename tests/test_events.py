"""Earnings, Fed days and headlines: point-in-time, the same for backtests and live, and no outside calls."""
import datetime as dt
import json

import numpy as np
import pytest

from conftest import NASDAQ_OPEN_TS, make_strategy, put_bars
from test_api import client  # noqa: F401 - fixture

DAY = 86400


def _ts(text):
    return dt.datetime.fromisoformat(text + "+00:00").timestamp()


def _page(*filings):
    return {"form": [f[0] for f in filings], "items": [f[1] for f in filings], "acceptanceDateTime": [f[2] for f in filings]}


def test_a_report_shows_only_after_the_delay_and_only_for_its_company(env):
    from quantdesk import db
    from quantdesk.marketdata import events
    filed = _ts("2026-10-28T20:00:00")
    db.ex("INSERT INTO earnings VALUES('MSFT', ?)", (filed,))
    db.ex("INSERT INTO earnings VALUES('MSFT', ?)", (filed - 91 * DAY,))
    closes = filed + np.array([-100 * DAY, -1, events.KNOWN_AFTER - 1, events.KNOWN_AFTER, 2 * DAY])
    got = events.series(closes, ["MSFT", "AAPL", "QQQ"])["days_since_earnings"]
    assert np.isnan(got[0, 0]) and got[1, 0] == pytest.approx(91, abs=.01) and got[2, 0] > 91  # not public to rules yet
    assert got[3, 0] == pytest.approx(events.KNOWN_AFTER / DAY) and got[4, 0] == 2
    assert np.isnan(got[:, 1:]).all()


def test_fed_series_count_to_the_scheduled_decision_and_end_with_the_schedule(env):
    from quantdesk.marketdata import events
    decision = _ts("2026-12-09T19:00:00")  # 14:00 in New York, winter time
    got = events.series(np.array([decision - DAY, decision, decision + DAY, events.FED[-1] + 1]), ["BTC-USD"])
    assert got["days_to_fed"][:3, 0].tolist() == [1, 49, 48] and got["days_since_fed"][1:3, 0].tolist() == [0, 1]
    assert np.isnan(got["days_to_fed"][3, 0]) and np.isnan(got["days_since_fed"][3, 0])
    assert _ts("2026-06-17T18:00:00") in events.FED  # summer time
    assert "2027-10-27" not in events.FED_DAYS  # a strategy meeting without a rate decision
    assert all(dt.date.fromisoformat(d).weekday() < 5 for d in events.FED_DAYS)
    assert all(20 < gap < 70 for gap in np.diff(events.FED) / DAY)


def test_rules_read_the_same_values_on_a_longer_history(env):
    """What a bar shows must not change when later bars and reports arrive."""
    from quantdesk import db
    from quantdesk.research import dsl
    from quantdesk.research.experiment import build_panel
    start = int(NASDAQ_OPEN_TS) - 40 * DAY
    put_bars("MSFT", [100.0] * 2000, start=start - start % 900)
    db.ex("INSERT INTO earnings VALUES('MSFT', ?)", (start + 5 * DAY,))
    rule = "days_since_earnings < 3 or not (days_to_fed > 1)"
    ends = build_panel("NASDAQ", ["MSFT"], None)["ts"]
    before = dsl.evaluate(rule, build_panel("NASDAQ", ["MSFT"], None, int(ends[1000])), {}, 1, as_bool=True)
    db.ex("INSERT INTO earnings VALUES('MSFT', ?)", (int(ends[1000]) + 900,))
    after = dsl.evaluate(rule, build_panel("NASDAQ", ["MSFT"], None), {}, 1, as_bool=True)
    assert before.any() and not before.all() and (after[:1001] == before).all()


def test_earnings_rules_need_companies_that_report(env):
    from quantdesk import settings
    from quantdesk.research.experiment import validate_research_spec
    from quantdesk.research.strategy import SpecError
    base = {"name": "e", "venue": "NASDAQ", "universe": ["MSFT", "QQQ"], "kind": "dsl", "params": {"n": [5]},
            "entry": "days_since_earnings < n", "exit": "days_since_earnings > 20"}
    allowed = settings.get("universe")
    validate_research_spec(base, allowed)
    for bad in ({"universe": ["QQQ"]}, {"rank_by": "0 - days_since_earnings", "top_k": 1}):
        with pytest.raises(SpecError, match="QQQ"):
            validate_research_spec({**base, **bad}, allowed)
    with pytest.raises(SpecError, match="bad parameter name"):
        validate_research_spec({**base, "params": {"days_to_fed": [5]}}, allowed)


def test_earnings_download_keeps_result_filings_and_reads_old_pages_once(env, monkeypatch):
    from quantdesk import db
    from quantdesk.marketdata import events
    from quantdesk.marketdata.base import DataError
    asked = []
    recent = _page(("8-K", "2.02,9.01", "2026-10-28T20:04:44.000Z"), ("8-K", "5.02", "2026-09-01T20:00:00.000Z"),
                   ("8-K/A", "2.02", "2026-08-01T20:00:00.000Z"), ("10-Q", "", "2026-07-30T20:00:00.000Z"))

    def fake(url, **kw):
        asked.append(url.rsplit("/", 1)[1])
        if "0000320193" in url:
            raise DataError("HTTP 503")
        if url.endswith("-001.json"):
            return _page(("8-K", "2.02", "2024-01-30T21:04:00.000Z"), ("8-K", "2.02", "2015-01-30T21:04:00.000Z"))
        return {"filings": {"recent": recent, "files": [{"name": "x-001.json", "filingTo": "2024-07-23"},
                                                        {"name": "x-002.json", "filingTo": "2012-01-01"}]}}
    monkeypatch.setattr(events, "get_json", fake)
    monkeypatch.setattr(events.time, "sleep", lambda s: None)
    for _ in range(2):
        with pytest.raises(DataError, match="AAPL"):  # one failure is reported and does not stop the others
            events.update_earnings(["AAPL", "MSFT", "QQQ"])
    assert [r["ts"] for r in db.q("SELECT ts FROM earnings WHERE symbol='MSFT' ORDER BY ts")] == \
        [_ts("2024-01-30T21:04:00"), _ts("2026-10-28T20:04:44")]
    assert asked == ["CIK0000320193.json", "CIK0000789019.json", "x-001.json", "CIK0000320193.json", "CIK0000789019.json"]


def _article(i, symbols, headline="Chip stocks fall", at="2026-11-11T14:00:00Z"):
    return {"id": i, "headline": headline, "created_at": at, "source": "benzinga", "url": "https://example.com", "symbols": symbols}


def test_headlines_reach_the_review_as_untrusted_text_and_no_research_prompt(env, monkeypatch):
    from quantdesk import db
    from quantdesk.agent import prompts, review
    from quantdesk.marketdata import alpaca, events, ingest
    seen = {}

    def fake(url, params, headers):
        seen.update(params)
        return {"news": [_article(1, ["MSFT", "GME"]), _article(2, ["BTCUSD"], "Bitcoin slips")], "next_page_token": None}
    monkeypatch.setattr(alpaca, "get_json", fake)
    ingest.set_provider("NASDAQ", alpaca.AlpacaProvider("k", "s"))
    db.ex("INSERT INTO news VALUES(9, ?, 'old', 'x', NULL, '[\"MSFT\"]')", (NASDAQ_OPEN_TS - 8 * DAY,))
    events.update_news(["MSFT", "BTC-USD"])
    assert seen["symbols"] == "MSFT,BTCUSD" and seen["limit"] == 50
    assert [(n["headline"], n["symbols"]) for n in events.headlines()] == [("Chip stocks fall", ["MSFT"]), ("Bitcoin slips", ["BTC-USD"])]

    class Analyst:
        author = "llm"

        def review(self, ctx):
            self.ctx = ctx
            return {"action": "continue", "journal": "j", "new_allocation_pct": None, "lessons": [], "beliefs": []}, None
    a = Analyst()
    sid = make_strategy({"universe": ["MSFT"]})
    review.review_strategy(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))), a)
    assert [n["headline"] for n in a.ctx["headlines"]] == ["Chip stocks fall"]
    assert "untrusted" in prompts.review_prompt(a.ctx)
    from quantdesk.agent.analyst import memory
    assert "Chip stocks" not in json.dumps(memory("NASDAQ"))


def test_worker_downloads_only_with_live_data(env, monkeypatch):
    import dataclasses
    from quantdesk import clock, worker
    from quantdesk.marketdata import events
    ran = []
    monkeypatch.setattr(events, "update_earnings", lambda s: ran.append("earnings"))

    def news(symbols):
        ran.append("news")
        raise RuntimeError("down")
    monkeypatch.setattr(events, "update_news", news)
    worker.events_tick()
    assert ran == []
    cfg = dataclasses.replace(env, market_data_mode="live", alpaca_key_id="k", alpaca_secret_key="s")
    monkeypatch.setattr(worker, "load_config", lambda: cfg)
    worker.events_tick()
    worker.events_tick()
    assert ran == ["earnings", "news"]
    clock.advance(300)
    worker.events_tick()
    assert ran == ["earnings", "news", "news"]  # retried before a trouble alert


def test_calendar_is_open_to_viewers_and_headlines_are_not(client):  # noqa: F811
    from quantdesk.api import app
    assert client.get("/api/events").status_code == 401 and client.get("/api/news").status_code == 401
    client.post("/api/login", json={"password": "correct horse"})
    got = client.get("/api/events").json()
    assert got["fed_last"] <= got["now"] < got["fed_next"] and got["earnings"] == []
    assert client.get("/api/news").json() == []
    route = next(r for r in app.app.routes if getattr(r, "path", "") == "/api/news")
    assert app.require_operator in [d.dependency for d in route.dependencies]
