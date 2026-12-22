"""The pixel trading floor, in the real app with stored records."""
import os

import pytest

from conftest import make_strategy
from test_browser_candidates import pipeline_page  # noqa: F401  (fixture)

RIVALS = ("Equal weight", "20-day trend", "Weekly momentum", "Dip buyer", "Breakout chaser", "Low volatility")


@pytest.fixture
def floor(pipeline_page, monkeypatch):  # noqa: F811
    """A desk with one probe, one strategy and all rivals on a day when stocks fell 2.4%."""
    import quantdesk.api.app as appmod
    from quantdesk import clock, db

    page, pw = pipeline_page
    now = clock.now()
    session = {"NASDAQ": {"open": True, "closes_at": now + 3600}, "CRYPTO": {"open": True}}
    monkeypatch.setattr(appmod.venues, "describe_session", lambda _: session)
    db.ex("INSERT OR REPLACE INTO worker_lock(id,holder,heartbeat_at,started_at) VALUES(1,'test',?,?)", (now + 3600, now))
    db.ex("INSERT OR REPLACE INTO agent_status(id,activity,detail,updated_at) VALUES(1,'testing','Experiment 1: Idea',?)", (now,))
    hours = [now - (48 - i) * 3600 for i in range(49)]
    wave = [((i * 7) % 5 - 2) * 0.0008 for i in range(49)]
    for i, ts in enumerate(hours):
        fall = max(0, i - 24) / 24
        db.ex("INSERT INTO equity_snapshots(ts,equity,cash,gross,crypto_gross,benchmark_equity,crypto_benchmark_equity,peak_equity) "
              "VALUES(?,?,?,0,0,?,?,?)", (ts, 1e5 * (1 - .004 * fall), 1e5, 1e5 * (1 - .024 * fall), 1e5 * (1 + .009 * fall), 1e5))
    for venue, moves in (("NASDAQ", (-.02, -.01, .013, -.03, -.004, -.006)), ("CRYPTO", (.004, .0, .021, -.015, .002, .001))):
        for name, move in zip(RIVALS, moves):
            curve = [[ts, round(move * max(0, i - 24) / 24 + (wave[i] if i not in (24, 48) else 0), 6)] for i, ts in enumerate(hours)]
            stats = dict(venue=venue, name=name, started=hours[0], bars=40, symbols=["QQQ"], equity=1e5, peak=1e5, drawdown=0., fees=0.,
                         slippage=0., completed=0, exposure=.5, total_return=move, excess=None, speculative=[], curve=curve)
            db.ex("INSERT INTO shadow_books VALUES(?,?,?,?,?,?,?)", (venue, name, hours[0], int(now), '{"symbols": ["QQQ"], "benchmark": "QQQ"}', "{}", db.dumps(stats)))
    probe, crypto = make_strategy(), make_strategy({"universe": ["BTC-USD"]}, venue="CRYPTO")
    db.ex("UPDATE strategies SET probe=1, name='Pullback in big tech' WHERE id=?", (probe,))
    db.ex("UPDATE strategies SET name='Bitcoin trend' WHERE id=?", (crypto,))
    return page, pw, session, probe


def _shot(page, name):
    if os.getenv("QD_SHOT"):
        page.locator("#floor").screenshot(path=f"{os.environ['QD_SHOT']}/floor-{name}.png")


def test_floor_follows_the_records(floor):
    page, pw, session, probe = floor
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.set_viewport_size({"width": 1440, "height": 1000})
    page.goto("http://desk.test/#floor", wait_until="networkidle")
    pw.expect(page.locator(".floor-desk")).to_have_count(15)
    page.wait_for_timeout(700)
    _shot(page, "dark")
    page.keyboard.press("t")
    page.wait_for_timeout(300)
    _shot(page, "light")
    page.set_viewport_size({"width": 390, "height": 844})
    page.wait_for_timeout(300)
    _shot(page, "phone-light")
    assert errors == []
