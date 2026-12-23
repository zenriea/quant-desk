"""The overview at a glance: what must be on the first screen, on a laptop and on a phone."""
import re

import pytest

from test_browser_quick_fixes import desk  # noqa: F401 - ten open positions

BOX = "(el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }"


def test_the_chart_is_on_the_first_laptop_screen(desk):  # noqa: F811
    page, pw = desk
    from quantdesk.trading import mtm
    mtm.snapshot()
    page.goto("http://desk.test/")
    chart = page.locator("#equity-chart canvas").first
    pw.expect(chart).to_be_visible(timeout=30000)
    pw.expect(page.locator("#positions [data-pos]")).to_have_count(10)
    pw.expect(page.get_by_text("Demo mode.")).to_be_visible()  # the tallest header the page has without a fault
    _, top, _, bottom = page.locator("#equity-chart").evaluate(BOX)
    assert page.evaluate("scrollY") == 0 and top > 0 and bottom <= 900
    order = [page.locator(s).evaluate(BOX)[1] for s in ("#checkin", "#kpis", "#equity-chart", "#positions", "#events")]
    assert order == sorted(order)
    heights = page.locator("#positions [data-pos]").evaluate_all("rows => rows.map(r => r.getBoundingClientRect().height)")
    assert all(44 <= h <= 52 for h in heights), heights


@pytest.mark.parametrize("width", [320, 390])
def test_a_phone_shows_symbol_value_and_pnl_without_scrolling_sideways(desk, width):  # noqa: F811
    page, pw = desk
    page.set_viewport_size({"width": width, "height": 844})
    page.goto("http://desk.test/")
    rows = page.locator("#positions [data-pos]")
    pw.expect(rows).to_have_count(10, timeout=30000)
    assert page.evaluate("document.documentElement.scrollWidth") == width
    assert page.locator("#positions").evaluate("el => el.scrollWidth - el.clientWidth") <= 0
    for i in range(10):
        row, boxes = rows.nth(i), {}
        for part in (".row-toggle b", ".pos-pnl", ".pos-value", ".probe-chip"):
            cell = row.locator(part)
            pw.expect(cell).to_be_visible()
            boxes[part] = cell.evaluate(BOX)
            assert boxes[part][0] >= 0 and boxes[part][2] <= width, (i, part, boxes[part])
        # two lines: symbol and P&L, then value and status
        assert max(boxes[".row-toggle b"][3], boxes[".pos-pnl"][3]) <= min(boxes[".pos-value"][1], boxes[".probe-chip"][1]) + 2
        assert row.evaluate("el => el.getBoundingClientRect().height") >= 44
    rows.filter(has_text="PEP").click()
    pw.expect(page.locator("#positions .detail-row")).to_contain_text("Defensive lowvol rotation trend filter monthly")
    assert page.evaluate("document.documentElement.scrollWidth") == width


def test_phone_controls_are_large_enough_and_the_stop_stands_apart(desk):  # noqa: F811
    page, pw = desk
    page.set_viewport_size({"width": 390, "height": 844})
    page.goto("http://desk.test/")
    pw.expect(page.locator("#positions [data-pos]")).to_have_count(10, timeout=30000)
    small = page.locator(".topbar button, #briefing-play, .range-control button, #desk-menu-toggle, .alert-x").evaluate_all(
        "els => els.map(e => [e.id || e.textContent, e.getBoundingClientRect()]).filter(([, r]) => r.width && (r.height < 44 || r.width < 44)).map(([n, r]) => [n, r.width, r.height])")
    assert small == []
    pause, stop = page.locator("#btn-pause").evaluate(BOX), page.locator("#btn-stop").evaluate(BOX)
    assert stop[0] - pause[2] >= 8
    page.locator("#btn-stop").click()
    pw.expect(page.get_by_role("dialog")).to_be_visible()
    from quantdesk import db
    assert db.get_meta("emergency_stop_at") is None  # opening the dialog stops nothing


def test_recent_events_leave_out_restarts_and_follow_the_stream_kinds(desk):  # noqa: F811
    page, pw = desk
    page.goto("http://desk.test/")
    events = page.locator("#events li")
    pw.expect(events).to_have_count(5, timeout=30000)
    pw.expect(page.locator("#events")).to_contain_text("Note number 57")
    pw.expect(page.locator("#events")).not_to_contain_text(re.compile("Worker started|Note number 58"))
    page.get_by_role("link", name="Open the journal").click()
    pw.expect(page.locator("#journal")).to_be_focused()
    pw.expect(page.locator("#overview")).to_be_hidden()


def test_a_failed_backup_is_reported_on_the_overview(desk, monkeypatch):  # noqa: F811
    page, pw = desk
    from quantdesk import offsite
    page.goto("http://desk.test/")
    pw.expect(page.locator("#positions [data-pos]")).to_have_count(10, timeout=30000)
    pw.expect(page.locator("#overview")).not_to_contain_text(re.compile("backup|SQLite", re.I))
    monkeypatch.setattr(offsite, "status", lambda: {"enabled": True, "result": "failed", "last_verified": None})
    page.reload()
    pw.expect(page.get_by_text("The last off-platform backup failed.")).to_be_visible(timeout=30000)
