"""How the page loads: overlapping requests, no jumping, and no work for pages nobody is looking at."""
import json
import re
from urllib.parse import urlsplit

import pytest

from test_browser_quick_fixes import desk  # noqa: F401 - ten open positions

URL = "http://desk.test/"
FIRST = {"/api/session", "/api/state", "/api/equity", "/api/journal", "/api/research/summary"}
HIDE = "hidden => { Object.defineProperty(document, 'hidden', {value: hidden, configurable: true}); document.dispatchEvent(new Event('visibilitychange')); }"


def _requests(page):
    seen = []
    page.on("request", lambda r: seen.append(urlsplit(r.url).path) if "/api/" in r.url else None)
    return seen


def _hold(page, pattern):
    held = []
    page.route(pattern, lambda route: held.append(route))
    return held


def _loaded(page, pw):
    pw.expect(page.locator("#positions [data-pos]")).to_have_count(10, timeout=30000)
    page.evaluate("""async () => {
        const { state } = await import("/static/core/state.mjs");
        while (!state.timers.length) await new Promise((done) => setTimeout(done, 20));  // polling starts independently of the chart and journal
    }""")


def test_the_first_requests_do_not_wait_for_each_other(desk):  # noqa: F811
    page, pw = desk
    seen, held = _requests(page), _hold(page, "**/api/session")
    page.goto(URL)
    for _ in range(100):
        if FIRST <= set(seen):
            break
        page.wait_for_timeout(50)
    assert held and FIRST <= set(seen)
    pw.expect(page.get_by_text("Loading the desk")).to_be_visible()  # from the very start, not a blank screen
    held[0].fallback()
    _loaded(page, pw)
    assert [seen.count(path) for path in ("/api/state", "/api/equity")] == [1, 1]  # each early answer is used, not asked for again


def test_signing_in_never_uses_an_answer_from_before(desk):  # noqa: F811
    page, pw = desk
    signed_in = []

    def gate(route):
        path = urlsplit(route.request.url).path
        if path == "/api/login":
            signed_in.append(True)
            return route.fulfill(content_type="application/json", body='{"ok": true}')
        if signed_in:
            return route.fallback()
        if path == "/api/session":
            return route.fulfill(content_type="application/json", body=json.dumps({"authenticated": False, "password_required": True}))
        route.fulfill(status=401, content_type="application/json", body='{"detail": "login required"}')

    page.route("**/api/**", gate)
    page.goto(URL)
    page.locator("#login-pw").fill("test")
    pw.expect(page.get_by_text("Loading the desk")).to_be_hidden()
    page.get_by_role("button", name="Sign in", exact=True).click()
    _loaded(page, pw)
    pw.expect(page.locator("#login-view")).to_be_hidden()


@pytest.mark.parametrize("width, answer", [(390, "state"), (1440, "state"), (1440, r"journal\?limit=21$")])
def test_the_page_shows_once_its_figures_are_in_and_does_not_jump(desk, width, answer):  # noqa: F811
    page, pw = desk
    from quantdesk.trading import mtm
    mtm.snapshot()
    page.add_init_script("window.jump = 0; new PerformanceObserver(l => l.getEntries().forEach(e => { if (!e.hadRecentInput) jump += e.value; }))"
                         ".observe({type: 'layout-shift', buffered: true});")
    page.set_viewport_size({"width": width, "height": 900})
    pattern = re.compile(f"/api/{answer}")
    held = _hold(page, pattern)
    page.goto(URL)
    pw.expect(page.locator("#app")).not_to_have_class("hidden")
    page.wait_for_timeout(500)
    assert held and not page.locator("#btn-theme").is_visible()
    pw.expect(page.get_by_text("Loading the desk")).to_be_visible()
    page.unroute(pattern)
    for route in held:
        route.fallback()
    _loaded(page, pw)
    pw.expect(page.locator("#kpis")).to_be_visible()
    pw.expect(page.get_by_text("Loading the desk")).to_be_hidden()
    assert page.evaluate("jump") < 0.1


@pytest.mark.parametrize("answer", ["state", "journal?limit=21", "equity"])
def test_one_slow_answer_does_not_keep_the_page_away(desk, answer):  # noqa: F811
    page, pw = desk
    held = _hold(page, re.compile(re.escape(f"/api/{answer}") + "$"))
    page.goto(URL + ("" if answer == "state" else "#journal"))
    pw.expect(page.locator("#btn-theme")).to_be_visible(timeout=10000)
    if answer != "state":
        pw.expect(page.locator("#journal")).to_be_focused()
    assert held


def test_the_lobby_leaves_the_records_alone_until_they_are_opened(desk):  # noqa: F811
    page, pw = desk
    seen = _requests(page)
    page.goto(URL)
    _loaded(page, pw)
    page.clock.fast_forward(31000)
    page.wait_for_load_state("networkidle")
    assert "/api/experiments" not in seen
    page.locator('.rooms [data-nav="research"]').click()
    pw.expect(page.locator("#tab-body")).to_have_attribute("aria-busy", "false")
    assert seen.count("/api/experiments") == 1
    page.clock.fast_forward(31000)
    page.wait_for_timeout(300)
    assert seen.count("/api/experiments") == 2  # an open page keeps itself up to date


def test_a_hidden_browser_tab_rests_and_catches_up_when_it_returns(desk):  # noqa: F811
    page, pw = desk
    seen = _requests(page)
    # This desk has more than one page of journal entries. Its initial filter request can
    # now follow the start of polling, so let that request finish before checking for new ones.
    with page.expect_response(re.compile(r"/api/journal\?.*\bbefore_id=")):
        page.goto(URL)
        _loaded(page, pw)
    page.evaluate(HIDE, True)
    seen.clear()
    page.clock.fast_forward(61000)
    page.wait_for_timeout(300)
    assert [path for path in seen if path != "/api/stream"] == []
    expected = {"/api/state", "/api/equity", "/api/research/summary"}
    with (page.expect_request("**/api/state"), page.expect_request("**/api/equity"),
          page.expect_request("**/api/research/summary")):
        page.evaluate(HIDE, False)
    assert expected <= set(seen)


def test_the_building_is_resized_only_when_its_size_changes(desk):  # noqa: F811
    page, pw = desk
    page.add_init_script("""window.resized = 0; const width = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width');
        Object.defineProperty(HTMLCanvasElement.prototype, 'width', {...width, set(v) { if (this.id === 'house-canvas') resized++; width.set.call(this, v); }});""")
    page.set_viewport_size({"width": 1920, "height": 1080})
    page.goto(URL)
    _loaded(page, pw)
    page.locator('.rooms [data-nav="journal"]').click()  # on a wide screen the lobby shows a larger building than the other rooms
    page.wait_for_timeout(300)
    before = page.evaluate("resized")
    for room in ("pipeline", "journal"):
        page.locator(f'.rooms [data-nav="{room}"]').click()
        page.wait_for_timeout(300)
    assert page.evaluate("resized") == before
    page.locator('.rooms [data-nav="overview"]').click()
    page.wait_for_timeout(300)
    assert page.evaluate("resized") > before


def test_equity_prefetch_cannot_block_state_updates(desk):  # noqa: F811
    page, pw = desk
    seen, held = _requests(page), _hold(page, "**/api/equity")
    page.goto(URL)
    pw.expect(page.locator("#kpis")).to_be_visible(timeout=15000)
    assert held
    with page.expect_request("**/api/state", timeout=3000):
        page.clock.fast_forward(11000)
    assert seen.count("/api/state") >= 2
