"""Discord alerts: every send is captured here, nothing leaves the machine."""
import logging

import pytest
import requests

from conftest import NASDAQ_OPEN_TS, make_strategy
from quantdesk import alerts, clock, db

URL = "https://discord.com/api/webhooks/123/secret-token"


@pytest.fixture()
def sent(env, monkeypatch):
    out = []
    monkeypatch.setattr(alerts, "send", lambda url, text: out.append(text) or True)
    alerts.tick(URL, {})
    assert len(out) == 1 and "alerts are on" in out.pop()
    return out


def poll(seconds=60, failing=None):
    clock.advance(seconds)
    return alerts.tick(URL, {} if failing is None else failing)


def test_start_and_retirement_are_sent_once(sent):
    from quantdesk.trading import live
    clock.advance(30)
    sid = make_strategy()
    poll()
    assert sent == ["🟢 Strategy started: t v1 (NASDAQ) with $20,000"]
    live.retire_strategy(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))), "probe period ended")
    poll()
    assert sent[1:] == ["⚪ Strategy retired: t v1. Reason: probe period ended"]
    poll()
    assert len(sent) == 2


def test_strategy_waiting_for_room_is_not_reported_as_started(sent):
    clock.advance(30)
    sid = make_strategy(allocation=0)
    db.ex("UPDATE strategies SET status='incubating' WHERE id=?", (sid,))
    poll()
    assert sent == []


def test_risk_halt_is_reported_when_it_starts_and_ends(sent):
    db.set_meta("drawdown_halt", "1")
    poll()
    poll()
    assert len(sent) == 1 and sent[0].startswith("🔴 Risk halt: maximum drawdown")
    db.set_meta("drawdown_halt", "0")
    poll()
    assert sent[1].startswith("✅ Over: Risk halt")


def test_worker_trouble_needs_to_last(sent):
    failing = {}
    db.ex("INSERT INTO worker_lock(id,holder,heartbeat_at,started_at) VALUES(1,'w',?,?)", (clock.now(), clock.now()))
    db.ex("INSERT INTO jobs(name,last_started_at,last_status,last_error) VALUES('market_tick',?,'error','boom')", (clock.now(),))
    poll(failing=failing)
    assert sent == []
    db.ex("UPDATE jobs SET last_status='running'")  # a retry in progress is not a recovery
    poll(600, failing)
    assert "🔴 Worker is not responding" in sent[0] and "Job market_tick keeps failing: boom" in sent[0]
    db.ex("UPDATE jobs SET last_status='ok', last_error=NULL")
    db.ex("UPDATE worker_lock SET heartbeat_at=?", (clock.now() + 60,))
    poll(failing=failing)
    assert sent[1].count("✅ Over:") == 2


def test_failed_send_is_retried_with_nothing_lost(sent, monkeypatch):
    capture = alerts.send
    clock.advance(30)
    make_strategy()
    monkeypatch.setattr(alerts, "send", lambda url, text: False)
    assert poll() is False
    monkeypatch.setattr(alerts, "send", capture)
    assert poll() is True
    assert len(sent) == 1 and "started" in sent[0]


def test_daily_recap_is_sent_once_a_day(sent):
    from quantdesk.trading import mtm
    mtm.snapshot()
    clock.set_fixed(NASDAQ_OPEN_TS - NASDAQ_OPEN_TS % 86400 + 22 * 3600 + 1799)
    poll(0)
    assert sent == []
    poll()
    poll()
    assert len(sent) == 1
    assert "daily recap" in sent[0] and "Account: $100,000 (+0.00% in 24 hours" in sent[0] and "Closed trades: none" in sent[0]
    poll(86400)
    assert len(sent) == 2


def test_send_never_raises_pings_or_logs_the_webhook(monkeypatch, caplog):
    calls = []

    def post(url, **kw):
        calls.append(kw)
        raise requests.ConnectionError(f"cannot reach {url}")
    monkeypatch.setattr(alerts.requests, "post", post)
    with caplog.at_level(logging.DEBUG):
        assert alerts.send(URL, "x" * 3000) is False
    assert "ConnectionError" in caplog.text and "secret-token" not in caplog.text
    assert len(calls[0]["json"]["content"]) == 2000 and calls[0]["json"]["allowed_mentions"] == {"parse": []}
    assert calls[0]["timeout"]


@pytest.mark.parametrize("value,starts", [("", False), ("not-a-url", False), ("https://evil.example/api/webhooks/1/x", False),
                                          (URL, True)])
def test_alerts_stay_off_without_a_discord_webhook(env, monkeypatch, caplog, value, starts):
    from quantdesk.config import load_config
    monkeypatch.setenv("QD_DISCORD_WEBHOOK_URL", value)
    load_config(reload=True)
    started = []
    monkeypatch.setattr(alerts, "_run", started.append)
    alerts.start()
    for t in alerts.threading.enumerate():
        if t.name == "alerts":
            t.join(5)
    assert started == ([URL] if starts else [])
    assert not value or value not in caplog.text
