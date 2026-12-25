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


def test_floor_layout_is_one_grid_at_every_width(floor):
    page, pw, _, _ = floor
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto("http://desk.test/#floor", wait_until="networkidle")
    desks = page.locator(".floor-desk")
    pw.expect(desks).to_have_count(15)
    rivals = page.locator("#floor-rooms ul")
    for width, columns in ((1440, 6), (1100, 6), (390, 3), (320, 2)):
        page.set_viewport_size({"width": width, "height": 1000})
        page.wait_for_timeout(300)
        assert page.evaluate("document.documentElement.scrollWidth") == width
        rows = [rivals.nth(i).locator(".floor-desk").evaluate_all("els => els.map(e => Math.round(e.getBoundingClientRect().x))") for i in (2, 3)]
        assert rows[0] == rows[1] and len(set(rows[0])) == columns  # a rival style keeps its column in both markets
        assert desks.evaluate_all("els => els.every(e => e.scrollWidth <= e.clientWidth)")
        _shot(page, f"{width}-dark")
        page.keyboard.press("t")
        page.wait_for_timeout(200)
        _shot(page, f"{width}-light")
        page.keyboard.press("t")
    assert errors == []


def _picture(page):
    return page.evaluate("[...document.querySelectorAll('.floor-desk canvas')].map(c => c.toDataURL()).join()")


def test_floor_follows_new_records_without_losing_focus(floor):
    from quantdesk import clock, db

    page, pw, session, probe = floor
    page.clock.install()
    page.goto("http://desk.test/#floor", wait_until="networkidle")
    desk = page.locator(f'.floor-desk[data-strat="{probe}"]')
    note = page.locator("#floor-note")
    pw.expect(note).to_have_text("1 testing, 2 celebrating, 7 panicking, 5 watching")
    desk.focus()
    pw.expect(note).to_contain_text("The stock market moved −2.4% in a day.")

    now = clock.now()
    order = db.ex("INSERT INTO orders(client_order_id,strategy_id,symbol,venue,side,qty,status,reason,rationale,origin,created_at) "
                  "VALUES('floor',?,'AAPL','NASDAQ','buy',1,'intent','entry','why','strategy',?)", (probe, now))
    page.clock.fast_forward(10_000)
    pw.expect(desk).to_have_accessible_name("Pullback in big tech, stocks probe. Busy trading. Order open: buy AAPL.")
    db.ex("UPDATE orders SET status='filled', filled_qty=1 WHERE id=?", (order,))
    db.ex("INSERT INTO fills(order_id,ts,symbol,side,qty,price,fee) VALUES(?,?,'AAPL','buy',1,100,0)", (order, now))
    page.clock.fast_forward(10_000)
    pw.expect(note).to_contain_text("An order filled in the last 15 minutes.")
    session["NASDAQ"] = {"open": False, "opens_at": now + 9e4}
    page.clock.fast_forward(10_000)
    pw.expect(note).to_contain_text("Asleep. The stock market is closed.")
    pw.expect(desk).to_be_focused()

    db.set_meta("drawdown_halt", "1")
    page.clock.fast_forward(10_000)
    pw.expect(page.locator(".floor-desk.stopped")).to_have_count(15)
    db.ex("UPDATE strategies SET status='retired', retired_at=? WHERE id=?", (now, probe))
    page.clock.fast_forward(10_000)
    pw.expect(page.locator(".floor-desk")).to_have_count(14)


def test_floor_desks_open_their_records(floor):
    from test_probes import _experiment

    page, pw, _, probe = floor
    eid = _experiment()
    page.goto("http://desk.test/", wait_until="networkidle")
    page.keyboard.press("f")
    pw.expect(page.locator("#floor")).to_be_focused()
    pw.expect(page.locator('#desk-menu [data-nav="floor"]')).to_have_attribute("aria-current", "location")
    for selector, title in ((f'[data-strat="{probe}"]', "Strategy Pullback in big tech v1"), (f'[data-exp="{eid}"]', f"Experiment #{eid}: Idea")):
        desk = page.locator(f".floor-desk{selector}")
        desk.press("Enter")
        pw.expect(page.get_by_role("dialog", name=title)).to_be_visible()
        page.keyboard.press("Escape")
        pw.expect(desk).to_be_focused()
        assert page.url.endswith("#floor")
    page.get_by_role("link", name="Dip buyer, crypto rival").click()
    pw.expect(page.locator("#pipeline-league").get_by_role("rowheader", name="Dip buyer").first).to_be_visible()
    pw.expect(page.locator("#floor")).to_be_hidden()
    pw.expect(page.locator("#league-heading")).to_be_focused()


def test_floor_moves_only_while_it_can_be_seen(floor):
    page, pw, _, _ = floor
    page.goto("http://desk.test/#floor", wait_until="networkidle")
    pw.expect(page.locator(".floor-desk")).to_have_count(15)

    def moves():
        before = _picture(page)
        page.wait_for_timeout(700)
        return _picture(page) != before

    assert moves()
    page.evaluate("Object.defineProperty(document, 'hidden', {value: true, configurable: true}); document.dispatchEvent(new Event('visibilitychange'))")
    assert not moves()
    page.evaluate("delete document.hidden; document.dispatchEvent(new Event('visibilitychange'))")
    assert moves()
    page.emulate_media(reduced_motion="reduce")
    page.wait_for_timeout(300)  # everyone settles into a still pose first
    assert not moves()
    page.emulate_media(reduced_motion="no-preference")
    assert moves()
    page.keyboard.press("o")
    assert not moves()
