"""The journal page: closed trades, the operator's notes, the calendar, what repeats and the desk's log, in a real browser."""
import json
import re

import pytest

from quantdesk import trade_notes
from test_browser_quick_fixes import desk  # noqa: F401
from test_browser_screens import SIZES, problems, shoot

URL = "http://desk.test/#journal"
STREAM = ("window.EventSource = class { constructor() { window.stream = this; this.on = {}; } addEventListener(type, run) { this.on[type] = run; } close() {} };")
# How many days ago each trade closed (today is Wednesday 11 November) and what a share gained. Ten shares, $2 in fees.
CLOSED = {"AAPL": [(41, 8), (10, 2), (9, 3), (8, 1), (7, 4), (6, 2), (5, 6), (2, -4), (1, 3), (0, 5)], "DOGE-USD": [(12, -2), (4, -3), (3, 1), (0, -2)]}


def close_trade(symbol, days_ago, gain):
    from quantdesk import clock, db
    from quantdesk.trading import ledger
    now, probe = clock.now(), symbol == "DOGE-USD"
    strategy = db.q1("SELECT id FROM strategies WHERE name=?", ("crypto_trend_persistence" if probe else "Pullback in big tech",))["id"]
    for side, price, hours in (("buy", 100, 5), ("sell", 100 + gain, 1)):
        clock.set_fixed(now - days_ago * 86400 - hours * 3600)
        oid = db.ex("INSERT INTO orders(client_order_id, strategy_id, symbol, venue, side, qty, status, reason, rationale, origin, created_at) "
                    "VALUES(?,?,?,?,?,10,'submitted',?,'Because of the rules.','agent',?)",
                    (f"{symbol}{side}{db.q1('SELECT COUNT(*) n FROM orders')['n']}", strategy, symbol, "CRYPTO" if probe else "NASDAQ", side, "stop-loss 5%" if probe else "exit rule", clock.now()))
        ledger.apply_fill(dict(db.q1("SELECT * FROM orders WHERE id=?", (oid,))), 10, price, 1, {})
    clock.set_fixed(now)
    return db.q1("SELECT MAX(fill_id) id FROM completed_trades")["id"]


@pytest.fixture
def journal(desk):  # noqa: F811
    for days_ago, symbol, gain in sorted(((d, s, g) for s, trades in CLOSED.items() for d, g in trades), reverse=True):
        close_trade(symbol, days_ago, gain)
    return desk


def tab(page, name):
    return page.locator("#journal-views").get_by_role("button", name=name, exact=True)


def rows(page):
    return page.locator("#trade-view [data-row]")


def test_the_tabs_remember_the_choice_and_links_open_the_one_they_mean(journal):
    page, pw = journal
    page.goto(URL)
    pw.expect(tab(page, "Closed trades")).to_have_attribute("aria-pressed", "true", timeout=30000)
    pw.expect(rows(page)).to_have_count(12)
    pw.expect(page.locator("#journal-log")).to_be_hidden()
    page.get_by_role("button", name="Show 2 more").click()
    pw.expect(rows(page)).to_have_count(14)
    tab(page, "Calendar").click()
    page.reload()
    pw.expect(page.locator(".cal")).to_be_visible(timeout=30000)
    page.locator("#journal").focus()
    page.keyboard.press("/")  # Ask is there on every tab
    pw.expect(page.locator("#ask-input")).to_be_focused()
    pw.expect(tab(page, "Calendar")).to_have_attribute("aria-pressed", "true")

    lobby, journal_link = page.locator('.rooms [data-nav="overview"]'), page.locator('.rooms [data-nav="journal"]')
    lobby.click()
    page.get_by_role("link", name="Open the journal").click()
    pw.expect(page.locator("#feed .entry").first).to_be_visible()  # the lobby's link is about the desk's own log
    lobby.click()
    journal_link.click()
    pw.expect(page.locator(".cal")).to_be_visible()


def test_a_note_is_written_changed_and_deleted(journal):
    page, pw = journal
    page.goto(URL)
    page.get_by_role("button", name="Add a note on AAPL, closed Nov 11").click(timeout=30000)
    form = page.get_by_role("form", name="Note on AAPL, closed Nov 11")
    text = form.get_by_label("Note", exact=True)
    pw.expect(text).to_be_focused()
    text.fill("Waited for the pullback.")
    form.get_by_text("Held too long").click()
    form.get_by_label("New tag").fill("#patience")
    page.keyboard.press("Enter")  # adds the tag, saves nothing yet
    pw.expect(form.get_by_role("checkbox", name="patience")).to_be_checked()
    form.get_by_label("Setup").fill("Pullback")
    form.get_by_label("Feeling").select_option("Calm")
    form.get_by_text("Yes", exact=True).click()
    assert trade_notes.listing() == []
    page.keyboard.press("Control+Enter")
    pw.expect(page.get_by_text("Note saved")).to_be_visible()
    pw.expect(form).to_have_count(0)
    [note] = trade_notes.listing()
    assert (note["note"], note["tags"], note["mistakes"], note["setup"], note["emotion"], note["followed_plan"]) == \
        ("Waited for the pullback.", ["patience"], ["late_exit"], "Pullback", "calm", 1)
    box = page.locator(".note-box")
    pw.expect(box).to_contain_text("Setup: Pullback. Feeling: Calm. You followed the plan.")
    pw.expect(rows(page).first).to_contain_text("Held too long")

    box.get_by_role("button", name="Edit note").click()
    text.fill("Better wording.")
    page.keyboard.press("Escape")
    asked = page.get_by_role("dialog", name="Discard what you wrote?")
    asked.get_by_role("button", name="Cancel").click()
    pw.expect(text).to_have_value("Better wording.")
    form.get_by_role("button", name="Save note").click()
    pw.expect(box).to_contain_text("Better wording.")
    assert [n["note"] for n in trade_notes.listing()] == ["Better wording."]
    box.get_by_role("button", name="Edit note").click()
    text.fill("Never mind")
    page.keyboard.press("Escape")
    asked.get_by_role("button", name="Discard").click()
    pw.expect(box).to_contain_text("Better wording.")

    box.get_by_role("button", name="Delete").click()
    sure = page.get_by_role("dialog", name="Delete this note?")
    sure.get_by_role("button", name="Cancel").click()
    assert len(trade_notes.listing()) == 1
    box.get_by_role("button", name="Delete").click()
    sure.get_by_role("button", name="Delete note").click()
    pw.expect(box.get_by_role("button", name="Add a note")).to_be_focused()
    assert trade_notes.listing() == []
    pw.expect(rows(page)).to_have_count(12)


def test_a_half_written_note_survives_new_trades_and_a_note_from_elsewhere(journal):
    page, pw = journal
    trade = close_trade("AAPL", 0, 1)
    trade_notes.add(trade, None, note="First version")
    page.add_init_script(STREAM)
    page.goto(URL)
    page.locator(f'[data-trade="{trade}"]').click(timeout=30000)
    page.get_by_role("button", name="Edit note").click()
    text = page.get_by_label("Note", exact=True).locator("visible=true").first
    text.fill("Half a thought")
    close_trade("AAPL", 0, 9)
    page.evaluate("""() => window.stream.on.journal({ data: JSON.stringify({ id: 9000, ts: Date.now() / 1000, kind: "fill", title: "Filled", body: "", refs: {}, author: "rules" }) })""")
    pw.expect(page.locator("#trade-view")).to_contain_text("+$88.00")  # the new trade arrived
    pw.expect(text).to_have_value("Half a thought")
    pw.expect(text).to_be_focused()
    tab(page, "Calendar").click()
    tab(page, "Closed trades").click()
    pw.expect(text).to_have_value("Half a thought")

    [note] = trade_notes.listing()
    from quantdesk import clock
    clock.advance(60)
    trade_notes.change(note["id"], note["updated_at"], note="Written on the phone")
    page.get_by_role("button", name="Save note").click()
    pw.expect(page.locator(".note-form [role=alert]")).to_contain_text("changed somewhere else")
    pw.expect(text).to_have_value("Half a thought")
    assert [n["note"] for n in trade_notes.listing()] == ["Written on the phone"]


@pytest.mark.parametrize("next_role", ("operator", "viewer"))
def test_a_half_written_note_waits_for_the_operator_to_sign_in_again(journal, next_role):
    page, pw = journal
    ended = lambda r: r.fulfill(status=401, content_type="application/json", body='{"detail": "login required"}')
    page.goto(URL)
    page.get_by_role("button", name="Add a note on AAPL, closed Nov 11").click(timeout=30000)
    page.keyboard.type("Half a thought")
    page.route("**/api/journal/notes", ended)
    page.keyboard.press("Control+Enter")
    page.locator("#login-pw").fill("test")
    pw.expect(page.locator("#trade-view [data-row]")).to_have_count(0)  # nothing stays behind the sign-in page
    page.unroute("**/api/journal/notes")
    page.route("**/api/login", lambda r: r.fulfill(content_type="application/json", body='{"ok": true}'))
    page.route("**/api/session", lambda r: r.fulfill(content_type="application/json", body=json.dumps({"authenticated": True, "role": next_role, "password_required": True})))
    page.get_by_role("button", name="Sign in", exact=True).click()
    pw.expect(rows(page)).to_have_count(12)
    unsaved = page.get_by_role("button", name="Not saved yet")
    if next_role == "viewer":
        pw.expect(unsaved).to_have_count(0)
        return
    unsaved.click()
    pw.expect(page.locator(".note-form textarea")).to_have_value("Half a thought")
    page.keyboard.press("Control+Enter")
    pw.expect(page.get_by_text("Note saved")).to_be_visible()
    assert [n["note"] for n in trade_notes.listing()] == ["Half a thought"]


def test_filters_narrow_the_list_and_the_figures_and_clear_in_one_click(journal):
    page, pw = journal
    trade_notes.add(close_trade("AAPL", 0, 1), None, note="Chased it", tags=["news"])
    page.goto(URL)
    figures, chips = page.locator(".tj-stats"), page.locator(".tj-active")
    pw.expect(figures).to_contain_text("11 won, 4 lost", timeout=30000)
    pw.expect(figures).to_contain_text("+$220.00")
    pw.expect(chips).to_be_hidden()
    page.get_by_label("Include probes").uncheck()
    pw.expect(figures).to_contain_text("10 won, 1 lost")
    page.get_by_role("button", name="7 days", exact=True).click()
    pw.expect(rows(page)).to_have_count(6)
    page.get_by_role("button", name="More filters").click()
    page.get_by_label("Result").select_option("lost")
    pw.expect(rows(page)).to_have_count(1)
    pw.expect(chips.get_by_role("status")).to_have_text("1 of 15")
    # One trade says nothing about a rate, and the page says so instead of showing one.
    pw.expect(figures).to_contain_text("from 5 trades")
    pw.expect(figures).not_to_contain_text(re.compile("∞|Infinity|NaN|%"))
    chips.get_by_role("button", name="Remove the filter Result: Losers").click()
    pw.expect(rows(page)).to_have_count(6)
    chips.get_by_role("button", name="Clear all").click()
    pw.expect(chips).to_be_hidden()
    pw.expect(rows(page)).to_have_count(12)
    page.get_by_label("Search trades").fill("news aapl")  # a tag and a symbol
    pw.expect(rows(page)).to_have_count(1)
    page.get_by_label("Search trades").fill("nothing like this")
    pw.expect(page.locator("#trade-view")).to_contain_text("No trade matches these filters")
    chips.get_by_role("button", name="Clear all").click()

    page.get_by_role("button", name="Net P&L").click()
    pw.expect(rows(page).first).to_contain_text("+$78.00")
    page.get_by_role("button", name="Net P&L").click()
    pw.expect(rows(page).first).to_contain_text("−$42.00")
    pw.expect(page.locator('[aria-sort="ascending"]')).to_contain_text("Net P&L")
    pw.expect(page.locator(".pnl-plot")).to_have_attribute("aria-label", re.compile(r"Running total of 15 trades from Oct 1 to Nov 11\. It ends at \+\$220\.00"))


def test_probes_never_look_like_a_proven_gain(journal):
    page, pw = journal
    page.goto(URL)
    probe = rows(page).filter(has_text="DOGE-USD").filter(has_text="+$8.00").locator(".tj-pnl")
    color = "(el) => getComputedStyle(el).color"
    pw.expect(probe).to_be_visible(timeout=30000)
    regular = rows(page).filter(has_text="AAPL").filter(has_text="+$48.00").locator(".tj-pnl")
    assert probe.evaluate(color) != regular.evaluate(color)
    pw.expect(page.locator(".pnl-keys")).to_contain_text("gain, probes only")


def test_the_calendar_leads_to_a_day_and_works_with_the_keyboard(journal):
    page, pw = journal
    page.add_init_script("localStorage.setItem('qd-journal-view', 'calendar')")
    page.goto(URL)
    day = lambda key: page.locator(f'[data-day="{key}"]')
    pw.expect(page.locator(".cal-total")).to_have_text("+$156.00 12 trades, 9 days up, 2 days down", timeout=30000)
    pw.expect(day("2026-11-11")).to_have_attribute("aria-label", "Wednesday, November 11: 2 trades, +$26.00. Show them.")
    pw.expect(day("2026-11-07")).to_have_attribute("aria-label", "Saturday, November 7: 1 trade, −$32.00. Show it.")
    pw.expect(page.get_by_role("button", name="Next month")).to_be_disabled()
    page.get_by_role("button", name="Previous month").click()
    pw.expect(page.locator(".cal-total")).to_contain_text("+$56.00 2 trades")
    day("2026-10-30").focus()
    page.keyboard.press("ArrowRight")
    page.keyboard.press("ArrowRight")  # into November
    pw.expect(day("2026-11-01")).to_be_focused()
    page.keyboard.press("ArrowDown")
    pw.expect(day("2026-11-08")).to_be_focused()
    page.keyboard.press("ArrowRight")
    page.keyboard.press("Enter")
    pw.expect(tab(page, "Closed trades")).to_have_attribute("aria-pressed", "true")
    pw.expect(rows(page)).to_have_count(1)
    pw.expect(rows(page)).to_contain_text("−$42.00")
    pw.expect(page.locator(".tj-active")).to_contain_text("Nov 9, 2026")

    # The day has a place for a note of its own.
    page.locator('[data-day-note="2026-11-09"]').get_by_role("button", name="Add a note").click()
    page.keyboard.type("Stayed calm.")
    page.keyboard.press("Control+Enter")
    pw.expect(page.locator('[data-day-note="2026-11-09"]')).to_contain_text("Stayed calm.")
    assert [(n["day"], n["note"]) for n in trade_notes.listing()] == [("2026-11-09", "Stayed calm.")]
    tab(page, "Calendar").click()
    pw.expect(day("2026-11-09")).to_have_attribute("aria-label", re.compile("There is a note.$"))


def test_patterns_mark_only_groups_with_enough_trades(journal):
    page, pw = journal
    page.goto(URL)
    tab(page, "Patterns").click(timeout=30000)
    summary = page.locator(".tj-so-far")
    pw.expect(summary).to_contain_text("A group is marked from 10 trades on")
    pw.expect(summary).to_contain_text("not proof of what comes next")
    pw.expect(summary.get_by_role("listitem").filter(has_text="Symbol: AAPL")).to_contain_text("+$280.00 10 trades")
    pw.expect(summary).not_to_contain_text("DOGE-USD")  # four losing trades are too few to say anything
    for width in (820, 1280):  # a short name is never cut to make room for its figures
        page.set_viewport_size({"width": width, "height": 800})
        assert summary.get_by_role("button", name="Symbol: AAPL").evaluate("el => el.scrollWidth <= el.clientWidth + 1"), width
    doge = page.get_by_role("row").filter(has=page.get_by_role("button", name="DOGE-USD"))
    pw.expect(doge).to_contain_text("−$68.00")
    pw.expect(doge.get_by_text("Probe", exact=True)).to_be_visible()  # a group of probes never reads as a strategy that passed
    pw.expect(page.get_by_role("row").filter(has=page.get_by_role("button", name="AAPL")).get_by_text("Probe", exact=True)).to_have_count(0)
    pw.expect(doge).not_to_contain_text("%")
    pw.expect(doge).not_to_contain_text("so far")
    doge.get_by_role("button").click()
    pw.expect(rows(page)).to_have_count(4)
    pw.expect(page.locator(".tj-active")).to_contain_text("Symbol: DOGE-USD")
    tab(page, "Patterns").click()
    page.get_by_role("button", name="What you noted").click()
    pw.expect(page.locator("#trade-view")).to_contain_text("No notes on these trades yet")


def test_a_viewer_sees_the_trades_and_no_trace_of_the_notes(journal):
    page, pw = journal
    trade_notes.add(close_trade("AAPL", 0, 1), None, note="Private thought", tags=["secret"])
    asked = []
    page.on("request", lambda r: asked.append(r.url))
    page.route("**/api/session", lambda r: r.fulfill(content_type="application/json", body=json.dumps({"authenticated": True, "role": "viewer", "password_required": True})))
    page.goto(URL)
    pw.expect(rows(page)).to_have_count(12, timeout=30000)
    page.locator("[data-trade]").first.click()
    pw.expect(page.locator(".tj-why")).to_contain_text("Because of the rules.")
    for name in ("Closed trades", "Calendar", "Patterns"):
        tab(page, name).click()
        pw.expect(page.locator("#trade-journal")).not_to_contain_text(re.compile("note|secret|Mistake|Feeling", re.I))
    pw.expect(page.get_by_role("button", name="Ask the desk")).to_be_hidden()
    assert not [url for url in asked if "/api/journal/notes" in url]


def test_the_trades_say_when_they_cannot_be_loaded_and_when_there_are_none(desk):  # noqa: F811
    page, pw = desk
    page.route("**/api/journal/trades", lambda r: r.fulfill(status=503, content_type="application/json", body='{"detail": "Service Unavailable"}'))
    page.goto(URL)
    view = page.locator("#trade-view")
    pw.expect(view).to_contain_text("The trades could not be loaded", timeout=30000)
    page.unroute("**/api/journal/trades")
    view.get_by_role("button", name="Try again").click()
    pw.expect(view).to_contain_text("No closed trades yet")
    pw.expect(page.locator("#trade-filters")).to_be_hidden()
    for name in ("Calendar", "Patterns"):
        tab(page, name).click()
        pw.expect(view).to_contain_text(re.compile("No trades closed in this month|No closed trades yet"))


def test_other_pages_can_open_the_log_with_a_search(journal):
    page, pw = journal
    page.add_init_script("localStorage.setItem('qd-journal-section', 'system')")
    page.goto("http://desk.test/")
    pw.expect(page.locator("#positions [data-pos]")).to_have_count(10, timeout=30000)
    page.evaluate("import('/static/pages/journal.mjs').then((m) => m.openLog('number 3'))")
    pw.expect(page.locator("#journal")).to_be_focused()
    pw.expect(tab(page, "Desk log")).to_have_attribute("aria-pressed", "true")
    pw.expect(page.get_by_label("Search journal")).to_have_value("number 3")
    pw.expect(page.locator("#journal-results")).to_contain_text("in the full history")
    pw.expect(page.locator("#feed .entry")).to_have_count(15)  # 3, 13, 23, 43, 53 and 30 to 39, whatever section was open last
    page.reload()
    pw.expect(tab(page, "Closed trades")).to_have_attribute("aria-pressed", "true", timeout=30000)  # the reader's own choice stays


@pytest.mark.parametrize("theme", ("dark", "light"))
def test_every_tab_fits_and_reads(journal, theme):
    page, pw = journal
    from quantdesk import db
    trades = [r["fill_id"] for r in db.q("SELECT fill_id FROM completed_trades ORDER BY fill_id")]
    for i, trade in enumerate(trades[:11]):
        trade_notes.add(trade, None, note="Sold on the first weak close, before the rules asked for it." * (i % 3), setup="Pullback", tags=["patience", "a rather long tag of my own"],
                        mistakes=["late_exit", "bought because everybody else did"], emotion="fomo", followed_plan=False)
    trade_notes.add(None, "2026-11-11", note="Quiet day.")
    page.add_init_script(f"localStorage.setItem('qd-theme', '{theme}')")
    page.goto(URL)
    pw.expect(rows(page)).to_have_count(12, timeout=30000)
    page.add_style_tag(content="* { transition: none !important; animation: none !important; }")
    bad = []

    def look(name):
        for width, height in SIZES:
            page.set_viewport_size({"width": width, "height": height})
            shoot(page, f"journal-{name}-{width}-{theme}")
            bad.extend(problems(page, f"{name} at {width}"))
    look("trades")
    page.locator(f'[data-trade="{trades[10]}"]').click()
    pw.expect(page.locator(".tj-why")).to_be_visible()
    page.locator(".note-box").get_by_role("button", name="Edit note").click()
    page.get_by_role("button", name="More filters").click()
    page.get_by_label("Search trades").fill("aapl")
    page.locator("#btn-ask").click()
    look("open")
    page.get_by_label("Search trades").fill("")
    for name in ("Calendar", "Patterns", "Desk log"):
        tab(page, name).click()
        look(name.lower().replace(" ", "-"))
    tab(page, "Patterns").click()
    page.get_by_role("button", name="What you noted").click()
    look("noted")
    assert not bad, "\n".join(dict.fromkeys(bad))
