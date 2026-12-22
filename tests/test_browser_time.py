"""The time machine in a real browser: scrub, step and type a moment, on a desktop and a phone."""
import os
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient

from conftest import make_strategy, put_quote


@pytest.fixture()
def past(env, monkeypatch):
    pw = pytest.importorskip("playwright.sync_api")
    import quantdesk.api.app as appmod
    from quantdesk import clock, db, settings
    from quantdesk.agent import journal
    from quantdesk.trading import ledger, live, mtm
    from test_timemachine import believe, order
    monkeypatch.setattr(appmod, "cfg", env)

    def pass_time(hours, price):
        for _ in range(hours):
            clock.advance(3600)
            put_quote("AAPL", price, price + .1)
            mtm.snapshot()
    moments = {"start": clock.now()}
    journal.write("system", "Worker started", "First line of the desk's history.", author="system")
    pass_time(4, 100)
    sid = make_strategy()
    db.ex("UPDATE strategies SET name='Pullback <b>in big tech', probe=1 WHERE id=?", (sid,))
    journal.write("decision", "Probe started: Pullback in big tech", "It trades from the next bar close.", refs={"strategy_id": sid, "probe": True})
    buy = order(sid, "buy", 40)
    ledger.apply_fill(buy, 25, 100.0, 1.0, {})
    believe("Big tech tends to bounce after a sharp morning drop")
    pass_time(4, 104)
    moments["holding"] = clock.now()
    ledger.apply_fill(buy, 15, 104.0, 1.0, {})
    pass_time(12, 90)
    live.retire_strategy(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))), "SECRET FUTURE")
    settings.operator_update("agent", {"paused": True})
    journal.write("decision", "Retired: SECRET FUTURE", "SECRET FUTURE")
    pass_time(8, 80)  # over a day in all, so the page opens on a moment with a line behind it
    client = TestClient(appmod.app)

    def serve(route):
        url = urlsplit(route.request.url)
        if url.hostname != "desk.test" or url.path == "/api/stream":
            return route.fulfill(status=204)
        response = client.get(url.path + ("?" + url.query if url.query else ""))
        route.fulfill(status=response.status_code, content_type=response.headers.get("content-type"), body=response.content)

    with pw.sync_playwright() as runtime:
        browser = runtime.chromium.launch(channel=os.getenv("QD_BROWSER_CHANNEL"))
        page = browser.new_page(viewport={"width": 1440, "height": 1000}, timezone_id="Europe/Istanbul")
        page.clock.install(time=clock.now())
        page.route("**/*", serve)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        yield page, pw, moments
        assert errors == []
        browser.close()


def slide(page, at):
    page.locator("#time-slider:enabled").wait_for()  # off until the desk's first and last moment are known
    page.locator("#time-slider").evaluate("(el, at) => { el.value = at; el.dispatchEvent(new Event('input', {bubbles: true})); }", at)
    page.clock.run_for(200)


def test_scrubbing_shows_that_moment_and_nothing_later(past):
    page, pw, moments = past
    page.goto("http://desk.test/")
    page.locator("#desk-menu").get_by_role("link", name="Time machine").click()
    pw.expect(page.locator("#time")).to_be_focused()
    slide(page, moments["holding"] + 60)
    grid = page.locator("#time-grid")
    pw.expect(grid).to_contain_text("40 at $104")
    slide(page, moments["holding"] - 60)
    pw.expect(grid).to_contain_text("25 at $104")
    pw.expect(grid).to_contain_text("25 of 40 filled")
    pw.expect(grid).to_contain_text("Pullback <b>in big tech v1")
    pw.expect(grid).to_contain_text("bounce after a sharp morning drop")
    pw.expect(page.locator("#time-summary")).to_contain_text("1 probe was live.")
    assert "SECRET" not in page.locator("#time").inner_html() and "paused" not in page.locator("#time-summary").inner_text()
    line, slider = (page.locator(s).bounding_box() for s in ("#time-line", "#time-slider"))
    assert 0 < line["width"] < slider["width"] * .5
    for width in (1440, 1100, 390, 320):
        page.set_viewport_size({"width": width, "height": 900})
        assert page.evaluate("document.documentElement.scrollWidth") == width
        for theme in ("dark", "light"):
            if os.getenv("QD_SHOT"):
                page.evaluate("t => document.documentElement.setAttribute('data-theme', t)", theme)
                page.wait_for_timeout(400)
                page.locator("#time").screenshot(path=str(Path(os.environ["QD_SHOT"]) / f"time-{width}-{theme}.png"))


def test_stepping_by_keyboard_and_going_to_an_exact_time(past):
    page, pw, moments = past
    page.goto("http://desk.test/#time")
    pw.expect(page.locator("#time")).to_be_visible()
    pw.expect(page.locator("#time-line svg")).to_have_count(1)
    earlier, later = (page.get_by_role("button", name=f"{n} entry") for n in ("Earlier", "Later"))
    journal = page.locator(".time-journal li")
    slide(page, moments["holding"] - 60)
    pw.expect(journal).to_have_count(2)
    earlier.evaluate("el => { el.click(); el.click(); }")  # the second press comes before the first has loaded
    pw.expect(journal).to_have_count(1)
    later.focus()
    page.keyboard.press("Enter")
    pw.expect(journal).to_have_count(2)
    earlier.focus()
    page.keyboard.press("Enter")
    pw.expect(journal).to_have_count(1)
    pw.expect(earlier).to_have_attribute("aria-disabled", "true")
    pw.expect(earlier).to_be_focused()
    pw.expect(page.locator("#time-grid")).to_contain_text("Nothing was held.")
    later.click()
    pw.expect(journal).to_have_count(2)
    page.locator("#time-exact").fill("2020-01-01T00:00")  # before the first day: the first moment there is
    page.locator("#time-exact").dispatch_event("change")
    pw.expect(journal).to_have_count(1)
    before = page.locator("#time-at").inner_text()
    page.locator("#time-slider").focus()
    page.keyboard.press("ArrowRight")
    page.clock.run_for(200)
    assert page.locator("#time-at").inner_text() != before
    page.keyboard.press("End")
    page.clock.run_for(200)
    pw.expect(page.locator("#time-summary")).to_contain_text("The agent was paused. Nothing was live.")
    pw.expect(page.locator("#time-grid")).to_contain_text("SECRET FUTURE")


HOLD = """
    const real = window.fetch; window.held = null;  // set to [] to keep the next answers waiting
    window.fetch = (url, options) => !String(url).includes('/api/rewind') || !held ? real(url, options) :
      new Promise((done) => held.push(async (fail) => done(fail ? new Response('{"detail": "broken"}', {status: 500}) : await real(url, options))));"""


def test_a_failed_load_goes_back_to_the_moment_on_screen(past):
    page, pw, moments = past
    page.add_init_script(HOLD)
    page.goto("http://desk.test/#time")
    slide(page, moments["holding"] + 60)
    grid, title = page.locator("#time-grid"), page.locator("#time-at")
    pw.expect(grid).to_contain_text("40 at $104")
    shown, position = title.inner_text(), page.locator("#time-slider").input_value()
    page.evaluate("held = []")
    slide(page, moments["start"] + 60)
    page.wait_for_function("held.length === 1")
    pw.expect(grid).to_have_attribute("aria-busy", "true")  # the old figures are marked as old while the new ones load
    page.evaluate("held[0](true)")
    pw.expect(title).to_have_text(shown)
    pw.expect(grid).to_have_attribute("aria-busy", "false")
    pw.expect(grid).to_contain_text("40 at $104")
    assert page.locator("#time-slider").input_value() == position


@pytest.mark.parametrize("loading", [True, False])
def test_a_step_starts_from_the_moment_just_chosen(past, loading):
    page, pw, moments = past
    page.add_init_script(HOLD)
    page.goto("http://desk.test/#time")
    slide(page, moments["holding"] + 40 * 3600)  # the end, where the entry before is the retirement
    pw.expect(page.locator("#time-grid")).to_contain_text("SECRET FUTURE")
    if loading:
        page.evaluate("held = []")
        slide(page, moments["holding"] - 60)
        page.wait_for_function("held.length === 1")
        page.get_by_role("button", name="Earlier entry").click()
        page.evaluate("const [answer] = held; held = null; answer()")
    else:  # the slider has moved, and its short wait before loading is not over
        page.evaluate("""at => { const el = document.querySelector('#time-slider'); el.value = at;
            el.dispatchEvent(new Event('input', {bubbles: true})); document.querySelector('[data-step="earlier"]').click(); }""", moments["holding"] - 60)
    pw.expect(page.locator("#time-at")).to_contain_text("22:00")  # when the probe started
    pw.expect(page.locator(".time-journal li")).to_have_count(2)
    page.clock.run_for(500)
    pw.expect(page.locator("#time-at")).to_contain_text("22:00")


def test_a_new_choice_drops_the_steps_still_waiting(past):
    page, pw, moments = past
    page.add_init_script(HOLD)
    page.goto("http://desk.test/#time")
    slide(page, moments["holding"] + 40 * 3600)
    pw.expect(page.locator("#time-grid")).to_contain_text("SECRET FUTURE")
    page.evaluate("held = []; const el = document.querySelector('[data-step=\"earlier\"]'); el.click(); el.click()")
    page.wait_for_function("held.length === 1")  # the first step is loading, the second waits for it
    slide(page, moments["holding"] - 60)
    page.wait_for_function("held.length === 2")
    page.evaluate("const waiting = held; held = null; waiting.forEach((answer) => answer())")
    pw.expect(page.locator("#time-grid")).to_contain_text("25 at $104")
    page.wait_for_timeout(500)
    pw.expect(page.locator("#time-grid")).to_contain_text("25 at $104")
    pw.expect(page.locator("#time-at")).to_contain_text("01:59")
