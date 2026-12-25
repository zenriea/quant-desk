"""Tables that fit, probes that are never green, a paged journal and labelled times, in a real browser."""
import os
import re
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient

from conftest import make_strategy, put_quote


@pytest.fixture
def desk(env, monkeypatch):
    """Three probes holding ten positions, one validated strategy, and a journal whose newest entry is a restart."""
    pw = pytest.importorskip("playwright.sync_api")
    import quantdesk.api.app as appmod
    from quantdesk import clock, db
    from quantdesk.agent import journal
    from quantdesk.trading import ledger
    from quantdesk.worker import acquire_lock

    acquire_lock("test")
    books = {"defensive_lowvol_rotation_trend_filter_monthly": ("NASDAQ", ["SPY", "PEP", "KO", "JNJ"]),
             "nasdaq_relative_strength_2to4w": ("NASDAQ", ["AMD", "TSLA", "NVDA"]),
             "crypto_trend_persistence": ("CRYPTO", ["BTC-USD", "ETH-USD", "SOL-USD"])}
    for name, (venue, symbols) in books.items():
        sid = make_strategy({"name": name, "universe": symbols, "fixed_params": {"thr": 84}}, allocation=3000, venue=venue)
        db.ex("UPDATE strategies SET name=?, probe=1 WHERE id=?", (name, sid))
        for symbol in symbols:
            put_quote(symbol, 157.35, 157.37)
            oid = db.ex("INSERT INTO orders(client_order_id, strategy_id, symbol, venue, side, qty, status, reason, rationale, origin, created_at) "
                        "VALUES(?,?,?,?,'buy',5.717916,'submitted','entry',?,'agent',?)",
                        (symbol, sid, symbol, venue, f"Sized by {name}, see exp:1 -> weak. Would exit on: `close < 0` with {{'thr': 84}}.", clock.now()))
            ledger.apply_fill(dict(db.q1("SELECT * FROM orders WHERE id=?", (oid,))), 5.717916, 157.40, 0.35, {})
    passed = make_strategy({"universe": ["AAPL"]})
    db.ex("UPDATE strategies SET name='Pullback in big tech' WHERE id=?", (passed,))
    for i in range(60):
        journal.write("observation" if i % 3 else "review", f"Note number {i}", "Breadth was flat.", author="rules")
    journal.write("system", "Worker started", "Recovered.", author="system")
    db.ex("UPDATE worker_lock SET heartbeat_at=?", (clock.now(),))
    monkeypatch.setattr(appmod, "cfg", env)
    client = TestClient(appmod.app)

    def serve(route):
        url = urlsplit(route.request.url)
        if url.hostname != "desk.test" or url.path == "/api/stream":
            return route.fulfill(status=204)
        sent = {k: v for k, v in route.request.headers.items() if k in ("x-qd", "content-type")}
        r = client.request(route.request.method, url.path + ("?" + url.query if url.query else ""), headers=sent, content=route.request.post_data_buffer)
        route.fulfill(status=r.status_code, content_type=r.headers.get("content-type"), body=r.content)

    with pw.sync_playwright() as runtime:
        browser = runtime.chromium.launch(channel=os.getenv("QD_BROWSER_CHANNEL"))
        page = browser.new_page(viewport={"width": 1440, "height": 900}, timezone_id="Europe/Istanbul")
        page.clock.install(time=clock.now())
        page.route("**/*", serve)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        yield page, pw
        browser.close()
        assert errors == []


OVERFLOW = "(el) => el.scrollWidth - el.clientWidth"
OPEN_LOG = "localStorage.setItem('qd-journal-view', 'log')"  # the journal opens on its trades otherwise


def test_no_column_is_clipped_on_a_laptop(desk):
    page, pw = desk
    page.goto("http://desk.test/")
    positions = page.locator("#positions")
    pw.expect(positions.locator("[data-pos]")).to_have_count(10, timeout=30000)
    for width in (1920, 1440, 1200):
        page.set_viewport_size({"width": width, "height": 900})
        assert positions.evaluate(OVERFLOW) <= 0, width
        # Beside the events only a wide window has room for the mark, so the opened row says it, with the cost and the weight (below).
        pw.expect(positions.get_by_role("columnheader", name="Price now", include_hidden=True)).to_be_visible(visible=width > 1440)
        pw.expect(positions.get_by_role("columnheader", name="Unrealized")).to_be_visible()
    row = positions.locator("[data-pos]").first
    pw.expect(row).to_contain_text("5.7179")
    pw.expect(row).not_to_contain_text("quote mid")
    pw.expect(positions).not_to_contain_text(re.compile(r"−\$0(\.0+)?(?![\d.])"))
    row.get_by_role("button").click()
    detail = positions.locator(".detail-row")
    pw.expect(detail).to_contain_text("quote mid")
    assert positions.evaluate(OVERFLOW) <= 0
    pw.expect(detail).to_contain_text("GMT+3")
    pw.expect(detail).to_contain_text("5.7179 at 157.40, 0.9% of the account")
    pw.expect(detail).to_contain_text("with thr = 84")
    pw.expect(detail).to_contain_text("Size: Bought 5.7179 for $900. No target was recorded.")
    pw.expect(detail.get_by_text("{'thr': 84}")).not_to_be_visible()
    detail.get_by_text("Technical details").click()
    pw.expect(detail.get_by_text("{'thr': 84}")).to_be_visible()

    page.goto("http://desk.test/#strategies")
    table = page.locator("#tab-body .tbl-scroll")
    pw.expect(table.locator("tbody tr")).to_have_count(4)
    for width in (1440, 1920):
        page.set_viewport_size({"width": width, "height": 900})
        assert table.evaluate(OVERFLOW) <= 0, width


def test_probes_are_violet_and_retire_lives_in_the_drawer(desk):
    from quantdesk import db
    page, pw = desk
    page.goto("http://desk.test/#strategies")
    rows = page.locator("#tab-body tbody tr")
    pw.expect(rows).to_have_count(4, timeout=30000)
    pw.expect(page.locator("#tab-body [data-retire]")).to_have_count(0)
    color = "(el) => getComputedStyle(el).color"
    violet = page.locator(".probe-chip").first.evaluate(color)
    probe = rows.filter(has_text="Crypto trend persistence")
    assert probe.locator(".status").evaluate(color) == violet
    passed = rows.filter(has_text="Pullback in big tech").locator(".status")
    pw.expect(passed).to_have_class("status active")
    assert passed.evaluate(color) != violet

    probe.get_by_role("link").click()
    drawer = page.get_by_role("dialog", name="Strategy Crypto trend persistence v1")
    assert drawer.locator(".status").evaluate(color) == violet
    retire = drawer.get_by_role("button", name="Retire…")
    retire.click()
    confirm = page.get_by_role("dialog", name="Retire this strategy?")
    pw.expect(confirm.get_by_role("button", name="Cancel")).to_be_focused()
    confirm.get_by_role("button", name="Cancel").click()
    assert db.q1("SELECT status FROM strategies WHERE name='crypto_trend_persistence'")["status"] == "active"
    retire.click()
    confirm.get_by_role("button", name="Retire and close positions").click()
    pw.expect(drawer).to_be_hidden()
    pw.expect(probe).to_have_count(1)
    pw.expect(probe.locator(".status")).to_have_text("retired")
    pw.expect(probe).to_be_hidden()  # the retired ones wait folded under the live ones
    page.locator("#retired-strategies > summary").click()
    probe.get_by_role("link").click()
    pw.expect(drawer).to_be_visible()
    pw.expect(drawer.get_by_role("button", name="Retire…")).to_have_count(0)


def test_journal_pages_without_gaps_and_still_filters_and_searches(desk):
    page, pw = desk
    page.goto("http://desk.test/#journal")
    page.get_by_role("button", name="Desk log", exact=True).click(timeout=30000)
    entries, more = page.locator("#feed .entry"), page.get_by_role("button", name="Load more", exact=True)
    page.locator("#filters").get_by_role("button", name="All", exact=True).click()
    pw.expect(entries).to_have_count(20, timeout=30000)
    pw.expect(page.locator("#feed .log-day").first).to_contain_text("GMT+3")
    pw.expect(page.locator("#checkin")).to_contain_text("Note number 59")  # not the newer "Worker started"
    more.click()
    pw.expect(entries).to_have_count(40)
    pw.expect(more).to_be_focused()

    # A filter pages through its own entries until there are none left, and keeps the keyboard in the journal.
    page.get_by_role("button", name="Research", exact=True).last.click()
    pw.expect(entries).to_have_count(40)  # 26 were loaded already, the other 14 arrive
    pw.expect(entries.last).to_contain_text("Note number 1")
    pw.expect(more).to_have_count(0)
    # Back on All, the older notes the filter loaded must not appear with the reviews between them missing.
    page.get_by_role("button", name="All", exact=True).last.click()
    pw.expect(entries).to_have_count(40)
    more.click()
    pw.expect(entries).to_have_count(60)
    more.click()
    pw.expect(entries).to_have_count(61)
    pw.expect(more).to_have_count(0)
    pw.expect(page.locator("#journal")).to_be_focused()

    page.reload()
    pw.expect(entries).to_have_count(20)
    page.get_by_label("Search journal").fill("number 3")
    pw.expect(page.locator("#journal-results")).to_contain_text("in the full history")
    pw.expect(entries.filter(has_text="Note number 3")).to_have_count(11)  # 3 and 30 to 39


def test_latest_skips_a_run_of_restarts_and_an_open_disclosure_survives_a_refresh(desk):
    from quantdesk.agent import journal
    for _ in range(25):
        journal.write("system", "Worker started", "Recovered.", author="system")
    page, pw = desk
    page.goto("http://desk.test/")
    pw.expect(page.locator("#checkin")).to_contain_text("Note number 59", timeout=30000)
    page.locator("#positions [data-pos-toggle]").first.click()
    details = page.locator("#positions .detail-row details")
    details.locator("summary").click()
    details.evaluate("(el) => { el.dataset.old = '1'; }")
    page.clock.run_for(11000)
    pw.expect(details).not_to_have_attribute("data-old", "1")  # the table was redrawn
    pw.expect(details).to_have_attribute("open", "")
    pw.expect(details.locator("summary")).to_be_focused()


def test_a_reworded_entry_outside_the_loaded_page_is_found(desk):
    from quantdesk.agent import journal
    page, pw = desk
    journal.write("risk", "Risk engine resized buy SPY", "resized from 2 to 1 by strategy_allocation")
    for i in range(30):
        journal.write("observation", f"Later note {i}", "Breadth was flat.", author="rules")
    page.add_init_script(OPEN_LOG)
    page.goto("http://desk.test/#journal")
    pw.expect(page.locator("#feed .entry")).to_have_count(20, timeout=30000)
    page.get_by_label("Search journal").fill("allocation limit")
    pw.expect(page.locator("#journal-results")).to_have_text("1 match in the full history")
    pw.expect(page.locator("#feed .entry")).to_contain_text("Strategy allocation limit")


def test_load_more_shows_entries_already_loaded_without_asking_the_server(desk):
    page, pw = desk
    page.add_init_script("window.EventSource = class { constructor() { window.stream = this; this.on = {}; } "
                         "addEventListener(type, run) { this.on[type] = run; } close() {} }; localStorage.setItem('qd-journal-section', '');" + OPEN_LOG)  # opens on All
    page.goto("http://desk.test/#journal")
    entries, more = page.locator("#feed .entry"), page.get_by_role("button", name="Load more", exact=True)
    for count in (20, 40, 60):
        pw.expect(entries).to_have_count(count, timeout=30000)
        more.click()
    pw.expect(entries).to_have_count(61)
    pw.expect(more).to_have_count(0)  # everything is loaded
    asked = []
    page.on("request", lambda r: asked.append(r.url) if "/api/journal" in r.url else None)
    page.evaluate("""() => { for (let i = 1; i <= 330; i++) window.stream.on.journal({ data: JSON.stringify(
        { id: 5000 + i, ts: Date.now() / 1000, kind: "observation", title: `Streamed ${i}`, body: "", refs: {}, author: "rules" }) }); }""")
    pw.expect(entries).to_have_count(360)
    more.click()
    pw.expect(entries).to_have_count(380)
    more.click()
    pw.expect(entries).to_have_count(391)
    pw.expect(more).to_have_count(0)
    assert asked == []


def test_a_filter_pushed_out_of_the_cache_offers_its_entries_again(desk):
    page, pw = desk
    page.add_init_script("window.EventSource = class { constructor() { window.stream = this; this.on = {}; } "
                         "addEventListener(type, run) { this.on[type] = run; } close() {} };" + OPEN_LOG)
    page.goto("http://desk.test/#journal")
    page.wait_for_load_state("networkidle")
    entries, more = page.locator("#feed .entry"), page.get_by_role("button", name="Load more", exact=True)
    chip = lambda name: page.locator("#filters").get_by_role("button", name=name, exact=True)
    push = lambda start, count: page.evaluate("""([start, count]) => { for (let i = start; i < start + count; i++) window.stream.on.journal({ data:
        JSON.stringify({ id: i, ts: Date.now() / 1000, kind: "data", title: `Streamed ${i}`, body: "", refs: {}, author: "rules" }) }); }""", [start, count])
    chip("Research").click()
    pw.expect(entries.last).to_contain_text("Note number 11", timeout=30000)
    push(5000, 1100)  # more than the cache keeps, while the filter is open
    pw.expect(entries).to_have_count(0)
    pw.expect(page.locator("#feed .empty")).to_have_text("No loaded entries for these filters.")
    page.get_by_label("Search journal").fill("number 3")  # a search still covers the full history
    pw.expect(entries).to_have_count(10)  # every research note with a 3 in its number
    pw.expect(more).to_have_count(0)
    page.get_by_label("Search journal").fill("")
    more.click()
    pw.expect(entries).to_have_count(20)
    pw.expect(entries.first).to_contain_text("Note number 59")
    pw.expect(more).to_be_focused()

    chip("All").click()
    pw.expect(entries.first).to_contain_text("Streamed 6099")
    push(7000, 25)  # and while another one is
    chip("Research").click()
    pw.expect(entries).to_have_count(0)
    more.click()
    pw.expect(entries).to_have_count(20)
    more.click()
    pw.expect(entries).to_have_count(40)
    pw.expect(entries.last).to_contain_text("Note number 1")
    pw.expect(more).to_have_count(0)

    # A filter the server has nothing for says so, and asks once.
    asked = []
    page.on("request", lambda r: asked.append(r.url) if "/api/journal" in r.url else None)
    chip("Research").click()
    chip("Trading").click()
    pw.expect(page.locator("#feed .empty")).to_have_text("Nothing here yet. All shows the whole journal.")
    pw.expect(more).to_have_count(0)
    push(8000, 10)
    pw.expect(more).to_have_count(0)
    assert len(asked) == 1
    push(8010, 30)
    more.click()
    pw.expect(more).to_have_count(0)
    pw.expect(page.locator("#journal")).to_be_focused()
    assert len(asked) == 2
