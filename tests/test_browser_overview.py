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
    rows = page.locator("#positions [data-pos]:not([hidden])")
    heights = rows.evaluate_all("rows => rows.map(r => r.getBoundingClientRect().height)")
    assert len(heights) == 6 and all(28 <= h <= 40 for h in heights), heights

    # The header counts every position, and the rest of them are one click away.
    pw.expect(page.locator("#pos-summary")).to_contain_text("10 positions, $")
    page.get_by_role("button", name="Show 4 more").press("Enter")
    pw.expect(rows).to_have_count(10)
    toggle = rows.nth(6).get_by_role("button")
    pw.expect(toggle).to_be_focused()
    page.evaluate("import('/static/pages/positions.mjs').then(async (m) => m.renderPositions((await import('/static/core/state.mjs')).state.s))")
    pw.expect(toggle).to_be_focused()  # the table is drawn again every ten seconds
    pw.expect(rows).to_have_count(10)


@pytest.mark.parametrize("width", [320, 390])
def test_a_phone_shows_symbol_value_and_pnl_without_scrolling_sideways(desk, width):  # noqa: F811
    page, pw = desk
    page.set_viewport_size({"width": width, "height": 844})
    page.goto("http://desk.test/")
    rows = page.locator("#positions [data-pos]")
    pw.expect(rows).to_have_count(10, timeout=30000)
    page.get_by_role("button", name="Show 4 more").click()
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
    pw.expect(page.locator("#positions .detail-row")).to_contain_text("Defensive low-volatility rotation trend filter monthly")
    assert page.evaluate("document.documentElement.scrollWidth") == width


def test_phone_controls_are_large_enough_and_the_stop_stands_apart(desk):  # noqa: F811
    page, pw = desk
    page.set_viewport_size({"width": 390, "height": 844})
    page.goto("http://desk.test/")
    pw.expect(page.locator("#positions [data-pos]")).to_have_count(10, timeout=30000)
    small = page.locator(".topbar button, .range-control button, #desk-menu-toggle, .alert-x").evaluate_all(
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
    pw.expect(page.locator("#feed .entry").first).to_be_visible()  # these events are the desk's log, not the trades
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


def test_phone_warnings_follow_to_every_page(desk):  # noqa: F811
    page, pw = desk
    from quantdesk import clock, db, settings
    settings.operator_update("agent", {"emergency_stop": True, "paused": True})
    db.set_meta("emergency_stop_at", str(clock.now()))
    db.ex("UPDATE worker_lock SET heartbeat_at=?", (clock.now() - 3600,))
    order = "els => els.map(e => e.id || e.className)"
    page.set_viewport_size({"width": 390, "height": 844})
    page.goto("http://desk.test/#journal")  # opened directly, not by navigating from the overview
    stop, offline = page.get_by_text("Emergency stop is on since"), page.get_by_text("The background worker is not running.")
    lost, demo = page.locator("#connection-alert"), page.get_by_text("Demo mode.")
    pw.expect(stop).to_be_visible(timeout=30000)
    page.wait_for_load_state("networkidle")  # the refresh timer starts once everything has loaded
    page.route("**/api/state", lambda route: route.abort())
    page.clock.fast_forward(11000)
    for key in ("journal", "pipeline", "research", "strategies", "system", "floor", "time"):
        page.locator(f'.rooms [data-nav="{key}"]').evaluate("el => el.click()")
        for warning in (stop, offline, lost):
            pw.expect(warning).to_be_visible()
        pw.expect(demo).to_be_hidden()  # a notice, not a warning: it stays on the overview
        assert lost.evaluate(BOX)[3] <= page.locator("#room-banner").evaluate(BOX)[1] or key == "floor", key
        assert lost.evaluate(BOX)[3] <= page.locator("#dashboard").evaluate(BOX)[1], key
        assert page.evaluate("document.documentElement.scrollWidth") == 390, key

    page.locator('.rooms [data-nav="overview"]').evaluate("el => el.click()")
    pw.expect(demo).to_be_visible()
    assert page.locator("#checkin, #statusbar, #alerts, #connection-alert, #kpis").evaluate_all(order) == [
        "alerts", "connection-alert", "checkin", "kpis", "statusbar"]  # warnings first, then the account
    page.locator("#badges .badge-more").click()
    connect = page.get_by_text("Connect an AI provider")
    connect.click()
    pw.expect(connect).to_be_focused()
    page.clock.run_for(11000)  # the next refresh draws the notices again and leaves the keyboard where it is
    pw.expect(page.locator("#desk-health [role=status]")).to_have_count(1)
    pw.expect(page.locator("#desk-health [role=status]")).not_to_contain_text("Updated")
    pw.expect(connect).to_be_focused()
    page.set_viewport_size({"width": 641, "height": 844})
    assert page.locator(".topbar, #statusbar, #alerts, #connection-alert, #checkin").evaluate_all(order) == [
        "topbar", "statusbar", "alerts", "connection-alert", "checkin"]  # beside the desk's state, in the top bar
    pw.expect(connect).to_be_focused()
    page.locator('.rooms [data-nav="journal"]').evaluate("el => el.click()")
    page.set_viewport_size({"width": 640, "height": 844})
    pw.expect(stop).to_be_visible()
    pw.expect(page.locator("#statusbar")).to_be_hidden()
    page.locator('.rooms [data-nav="overview"]').evaluate("el => el.click()")
    pw.expect(page.locator("#badges .badge-more")).to_have_attribute("aria-expanded", "true")
    assert page.locator("#alerts .alert-more").evaluate("el => el.open")


def test_a_refresh_leaves_what_did_not_change_alone(desk):  # noqa: F811
    page, pw = desk
    page.goto("http://desk.test/")
    got_it, latest = page.locator("[data-ack-demo]"), page.locator("#checkin-body a").first
    pw.expect(page.locator("#events li")).to_have_count(5, timeout=30000)
    for part in (got_it, latest, page.locator("#events a").first):
        part.focus()
        with page.expect_response("**/api/state"):
            page.clock.run_for(10000)
        page.wait_for_timeout(100)
        pw.expect(part).to_be_focused()
    first = page.locator("#events time").first
    before = first.inner_text()
    with page.expect_response("**/api/state"):
        page.clock.fast_forward("02:00:00")
    pw.expect(first).not_to_have_text(before)  # the relative times go on


def test_missing_price_does_not_appear_as_a_loss(desk):  # noqa: F811
    from quantdesk.trading import corporate, mtm
    page, pw = desk
    mtm.snapshot()
    corporate.quarantine("SPY", "Synthetic basis hold")
    page.goto("http://desk.test/")
    pw.expect(page.locator("#alerts")).to_contain_text("No price for SPY")
    pw.expect(page.locator("#kpis .value")).to_have_text(["–"] * 4)
    pw.expect(page.locator('#positions [data-pos$=":SPY"] .pos-value')).to_have_text("–")
    corporate.release_holds(["SPY"], "Verified")
    page.clock.fast_forward(11000)
    pw.expect(page.locator("#kpis .value").first).to_contain_text("$")


def test_daily_halt_in_primary_status(desk):  # noqa: F811
    from quantdesk import clock, db
    page, pw = desk
    db.set_meta(f"daily_loss_flag:{int(clock.now() // 86400)}", "1")
    page.goto("http://desk.test/")
    pw.expect(page.locator("#desk-health")).to_contain_text("Daily loss limit reached")
    pw.expect(page.locator("#checkin")).to_contain_text("No new positions until 00:00 UTC")
    pw.expect(page.locator("#alerts")).to_contain_text("daily loss limit")
