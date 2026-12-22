"""Discord alerts: every send is captured here, nothing leaves the machine."""
import logging

import pytest
import requests

from conftest import NASDAQ_OPEN_TS, make_strategy
from quantdesk import alerts, clock, db, settings

URL = "https://discord.com/api/webhooks/123/secret-token"
ONE = {"alerts": URL, "strategies": URL, "recap": URL}
SPLIT = {"alerts": URL, "strategies": URL + "-s", "recap": URL + "-r"}


def text(card):
    return "\n".join([card["title"], card["description"], *(f"{f['name']}: {f['value']}" for f in card["fields"])])


@pytest.fixture()
def sent(env, monkeypatch):
    out = []
    monkeypatch.setattr(alerts, "send", lambda url, cards: out.append("\n---\n".join(map(text, cards))) or True)
    alerts.tick(ONE, {})
    assert len(out) == 1 and "alerts are on" in out[0] and "one recap a day" in out.pop()
    return out


def poll(seconds=60, failing=None):
    clock.advance(seconds)
    return alerts.tick(ONE, {} if failing is None else failing)


def test_start_and_retirement_are_sent_once(sent):
    from quantdesk.trading import live
    clock.advance(30)
    sid = make_strategy()
    poll()
    assert sent == ["Strategy started\nt v1\nMoney: $20,000\nMarket: NASDAQ"]
    live.retire_strategy(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))), "probe period ended")
    poll()
    assert sent[1:] == ["Strategy retired\nt v1\nReason: probe period ended"]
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
    assert len(sent) == 1 and sent[0].startswith("Risk halt: maximum drawdown") and "You need to: Reset" in sent[0]
    db.set_meta("drawdown_halt", "0")
    poll()
    assert sent[1].startswith("Over: Risk halt")


def test_worker_trouble_needs_to_last(sent):
    failing = {}
    db.ex("INSERT INTO worker_lock(id,holder,heartbeat_at,started_at) VALUES(1,'w',?,?)", (clock.now(), clock.now()))
    db.ex("INSERT INTO jobs(name,last_started_at,last_status,last_error) VALUES('market_tick',?,'error','boom')", (clock.now(),))
    poll(failing=failing)
    assert sent == []
    db.ex("UPDATE jobs SET last_status='running'")  # a retry in progress is not a recovery
    poll(600, failing)
    assert "Worker is not responding" in sent[0] and "Job market_tick keeps failing\nboom" in sent[0]
    db.ex("UPDATE jobs SET last_status='ok', last_error=NULL")
    db.ex("UPDATE worker_lock SET heartbeat_at=?", (clock.now() + 60,))
    poll(failing=failing)
    assert sent[1].count("Over:") == 2


def test_failed_send_is_retried_with_nothing_lost(sent, monkeypatch):
    capture = alerts.send
    clock.advance(30)
    make_strategy()
    monkeypatch.setattr(alerts, "send", lambda url, cards: False)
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
    assert sent[0].startswith("Daily recap") and "Nothing needs you" in sent[0] and "Closed trades: None" in sent[0]
    assert "Account: $100,000\n24 hours: +0.00%\nSince start: +0.00%" in sent[0]
    poll(86400)
    assert len(sent) == 2


def test_send_never_raises_pings_or_logs_the_webhook(monkeypatch, caplog):
    calls = []

    def post(url, **kw):
        calls.append(kw)
        raise requests.ConnectionError(f"cannot reach {url}")
    monkeypatch.setattr(alerts.requests, "post", post)
    with caplog.at_level(logging.DEBUG):
        assert alerts.send(URL, [alerts._card(alerts.RED, "x" * 3000, "y" * 9000, Reason="z" * 9000, Empty="")]) is False
    assert "ConnectionError" in caplog.text and "secret-token" not in caplog.text
    body = calls[0]["json"]
    assert len(text(body["embeds"][0])) * 5 < 6000 and len(body["embeds"][0]["fields"]) == 1
    assert body["allowed_mentions"] == {"parse": []} and body["username"] == "QuantDesk"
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
    assert started == ([ONE] if starts else [])
    assert not value or value not in caplog.text


def test_each_channel_gets_its_own_news_and_a_broken_one_holds_nothing_back(env, monkeypatch):
    out, broken = [], {SPLIT["strategies"]}

    def send(url, cards):
        if url in broken:
            return False
        out.extend((url, c["title"]) for c in cards)
        return True
    monkeypatch.setattr(alerts, "send", send)
    # A desk that already ran with one channel is greeted only in the new ones.
    db.set_meta(alerts.STATE, db.dumps({"at": clock.now(), "active": {}, "recap": alerts._recap_day(clock.now())}))
    clock.advance(30)
    make_strategy()
    db.set_meta("drawdown_halt", "1")
    clock.advance(60)
    assert alerts.tick(SPLIT, {}) is False
    assert out == [(SPLIT["recap"], "QuantDesk alerts are on"), (URL, "Risk halt: maximum drawdown")]
    broken.clear()
    clock.advance(300)
    assert alerts.tick(SPLIT, {}) is True
    assert out[2:] == [(SPLIT["strategies"], "QuantDesk alerts are on"), (SPLIT["strategies"], "Strategy started")]


def test_bad_extra_webhook_falls_back_to_the_main_channel(env, monkeypatch, caplog):
    from quantdesk.config import load_config
    monkeypatch.setenv("QD_DISCORD_WEBHOOK_URL", URL)
    monkeypatch.setenv("QD_DISCORD_STRATEGIES_WEBHOOK_URL", "https://evil.example/secret")
    monkeypatch.setenv("QD_DISCORD_RECAP_WEBHOOK_URL", SPLIT["recap"])
    load_config(reload=True)
    started = []
    monkeypatch.setattr(alerts, "_run", started.append)
    alerts.start()
    for t in alerts.threading.enumerate():
        if t.name == "alerts":
            t.join(5)
    assert started == [{**ONE, "recap": SPLIT["recap"]}]
    assert "strategies" in caplog.text and "secret" not in caplog.text


def beat(ts):
    db.ex("INSERT OR REPLACE INTO worker_lock(id,holder,heartbeat_at,started_at) VALUES(1,'w',?,?)", (ts, ts))


def two_snapshots(now):
    for ts, equity, bench in ((now - 86400, 100_000, 100_000), (now, 99_000, 102_000)):
        db.ex("INSERT INTO equity_snapshots(ts, equity, cash, gross, crypto_gross, benchmark_equity, peak_equity) VALUES(?,?,?,?,0,?,?)",
              (ts, equity, equity / 2, equity / 2, bench, 100_000))


def test_briefing_and_recap_tell_the_same_recorded_day(env):
    now = clock.now()
    two_snapshots(now)
    beat(now)
    started, retired = make_strategy(), make_strategy()
    db.ex("UPDATE strategies SET name='Fresh', probe=1 WHERE id=?", (started,))
    db.ex("UPDATE strategies SET name='Old', activated_at=1, status='retired', retired_at=? WHERE id=?", (now, retired))
    db.set_meta("drawdown_halt", "1")
    b = alerts.briefing(now)
    assert b["account"]["change"] == pytest.approx(-.01) and b["account"]["benchmark_change"] == pytest.approx(.02)
    assert b["account"]["invested"] == pytest.approx(.5) and b["closed"] == {"n": 0, "pnl": 0, "best": None, "worst": None}
    assert (b["started"], b["retired"]) == ([{"kind": "Probe", "name": "Fresh"}], [{"kind": "Strategy", "name": "Old"}])
    assert b["live"] == {"strategies": 0, "probes": 1} and b["problems"] == ["Risk halt: maximum drawdown"]
    assert b["stocks"]["open"] is True and b["ai"] == {"spent": 0, "cap": 5.0}
    card = text(alerts.recap(now, []))
    assert "24 hours: -1.00%" in card and "Live: Strategies: 0, probes: 1" in card and "Invested: 50%" in card


def test_briefing_works_on_an_empty_desk_and_keeps_job_errors_private(env):
    db.ex("INSERT INTO jobs(name, last_started_at, last_status, last_error) VALUES('research', ?, 'error', 'secret detail')", (clock.now(),))
    b = alerts.briefing(clock.now())
    assert b["account"] is None and b["problems"] == ["Worker is not responding"] and "secret detail" not in str(b)


def test_briefing_calls_the_worker_offline_as_soon_as_the_dashboard_does(env):
    for age, problems in ((59, []), (60, ["Worker is not responding"]), (3600, ["Worker is not responding"])):
        beat(clock.now() - age)
        assert alerts.briefing(clock.now())["problems"] == problems
    beat(clock.now() - 300)
    assert alerts._problems(clock.now(), {}) == {}  # a Discord alert still waits ten minutes


def test_briefing_and_recap_count_every_closed_trade(env):
    from quantdesk.trading import ledger
    sid = make_strategy()
    for i in range(201):
        for side, price in (("buy", 100.0), ("sell", 101.0 if i else 50.0)):  # the oldest trade is the only loss
            oid = db.ex("INSERT INTO orders(client_order_id, strategy_id, symbol, venue, side, qty, status, reason, rationale, origin, created_at) "
                        "VALUES(?,?,'AAPL','NASDAQ',?,1,'submitted','t','t','agent',?)", (f"{i}{side}", sid, side, clock.now()))
            ledger.apply_fill(dict(db.q1("SELECT * FROM orders WHERE id=?", (oid,))), 1, price, 0.0, {})
    clock.advance(60)
    closed = alerts.briefing(clock.now())["closed"]
    assert (closed["n"], closed["pnl"], closed["worst"]["pnl"]) == (201, pytest.approx(150), pytest.approx(-50))
    assert "Closed trades: 201, +$150.00" in text(alerts.recap(clock.now(), []))


def test_briefing_does_not_compare_two_different_benchmarks(env):
    clock.advance(-3600)
    settings.operator_update("benchmarks", {"account": "SPY"})
    clock.advance(3600)
    two_snapshots(clock.now())
    account = alerts.briefing(clock.now())["account"]
    assert account["benchmark_change"] is None and account["change"] == pytest.approx(-.01)
    clock.advance(86400)
    two_snapshots(clock.now() + 60)
    assert alerts.briefing(clock.now() + 60)["account"]["benchmark_change"] == pytest.approx(.02)
