"""The search dialog: found with the keyboard alone, grouped, and useful while the server's part is missing."""
import re

import pytest

from test_browser_quick_fixes import desk  # noqa: F401 - ten open positions

URL = "http://desk.test/"


def _open(page, pw, url=URL):
    page.goto(url)
    pw.expect(page.locator("#app")).to_be_visible(timeout=30000)
    page.wait_for_load_state("networkidle")
    page.keyboard.press("Control+k")
    field = page.locator("#search-input")
    pw.expect(field).to_be_focused()
    return field


def _chosen(page):
    """The option the field points to; exactly one is marked, and it is the same one."""
    marked = page.locator('#search-list [aria-selected="true"]')
    assert marked.count() == 1 and marked.get_attribute("id") == page.locator("#search-input").get_attribute("aria-activedescendant")
    return marked.locator(".search-title").inner_text()


def test_the_keyboard_opens_moves_picks_and_closes(desk):  # noqa: F811
    page, pw = desk
    field = _open(page, pw)
    options = page.get_by_role("option")
    pw.expect(options.first).to_be_visible()
    first = _chosen(page)
    page.keyboard.press("ArrowDown")
    second = _chosen(page)
    page.keyboard.press("End")
    last = _chosen(page)
    assert len({first, second, last}) == 3 and last == options.last.locator(".search-title").inner_text()
    page.keyboard.press("ArrowDown")
    assert _chosen(page) == first  # goes round
    page.keyboard.press("End")
    page.keyboard.press("Home")
    assert _chosen(page) == first
    page.keyboard.press("Escape")
    pw.expect(field).to_have_count(0)

    page.locator("#btn-search").click()
    pw.expect(field).to_be_focused()
    field.fill("grave")
    pw.expect(page.locator("#search-list mark").first).to_have_text("Grave")
    page.keyboard.press("Enter")
    pw.expect(page.locator("#records h1")).to_have_text("Graveyard")
    pw.expect(field).to_have_count(0)


def test_the_shortcut_works_while_typing_and_closes_again(desk):  # noqa: F811
    page, pw = desk
    page.goto(URL + "#journal")
    page.get_by_role("button", name="Desk log").click(timeout=30000)
    box = page.locator("#journal-search")
    pw.expect(box).to_be_visible(timeout=30000)
    page.wait_for_load_state("networkidle")
    box.focus()
    page.keyboard.press("Control+k")
    pw.expect(page.locator("#search-input")).to_be_focused()
    page.keyboard.press("Control+k")
    pw.expect(page.locator("#search-input")).to_have_count(0)
    pw.expect(box).to_be_focused()
    box.evaluate("el => el.blur()")
    page.keyboard.press("?")
    pw.expect(page.get_by_role("dialog")).to_contain_text("Search everything")
    page.keyboard.press("Control+k")  # another dialog is open: it stays
    pw.expect(page.locator("#search-input")).to_have_count(0)


def test_each_kind_of_record_is_found_and_opened(desk):  # noqa: F811
    page, pw = desk
    field = _open(page, pw)
    listbox = page.locator("#search-list")

    def find(text, group):
        if not field.count():
            page.keyboard.press("Control+k")
        field.fill(text)
        found = listbox.get_by_role("group", name=re.compile(group))
        pw.expect(found).to_be_visible()
        return found

    find("nvda", "^Symbols 1").get_by_role("option", name="NVDA").click()
    pw.expect(page.locator("#records h1")).to_have_text("Market")
    assert page.evaluate("import('/static/core/state.mjs').then(m => m.state.symbol)") == "NVDA"
    probe = find("crypto trend", "^Strategies and probes 1").get_by_role("option")
    pw.expect(probe.locator(".probe-chip")).to_have_text("Probe")
    probe.click()
    pw.expect(page.get_by_role("dialog")).to_contain_text(re.compile("crypto trend persistence", re.I))
    page.keyboard.press("Escape")
    find("sharpe", "^Glossary").get_by_role("option").first.click()
    pw.expect(page.get_by_role("dialog")).to_contain_text("Glossary")
    page.keyboard.press("Escape")
    find("appearance", "^Actions").get_by_role("option").first.click()
    pw.expect(page.locator("html")).to_have_attribute("data-theme", re.compile("light|dark"))
    find("Note number 57", "^Journal").get_by_role("option").first.click()
    pw.expect(page.locator("#journal")).to_be_visible()
    pw.expect(page.locator("#journal-search")).to_have_value(re.compile(r"^#\d+$"))
    find("Note number", "^Journal 5\\+").get_by_role("option", name="Open all matches in the journal").click()
    pw.expect(page.locator("#journal-search")).to_have_value("Note number")


def test_a_section_inside_a_page_is_brought_into_view(desk):  # noqa: F811
    page, pw = desk
    field = _open(page, pw)
    for text, target in (("crash test for", "#crash-form"), ("rivals", "#league-heading"), ("ask the desk", "#ask-input"), ("test your own", "#idea-text"), ("open positions", ".positions-card")):
        if not field.count():
            page.keyboard.press("Control+k")
        field.fill(text)
        page.keyboard.press("Enter")
        pw.expect(page.locator(target)).to_be_in_viewport()


def test_recent_searches_come_back_and_can_be_cleared(desk):  # noqa: F811
    page, pw = desk
    field = _open(page, pw)
    recent = page.locator("#search-list").get_by_role("group", name="Recent searches")
    pw.expect(recent).to_have_count(0)
    for text in ("orders", "gates"):
        field.fill(text)
        page.keyboard.press("Enter")
        pw.expect(field).to_have_count(0)
        page.keyboard.press("Control+k")
    pw.expect(recent.get_by_role("option")).to_have_text(["gates", "orders", "Clear recent searches"])
    recent.get_by_role("option", name="orders").click()
    pw.expect(field).to_have_value("orders")
    field.fill("")
    recent.get_by_role("option", name="Clear recent searches").click()
    pw.expect(recent).to_have_count(0)
    pw.expect(field).to_be_focused()
    assert page.evaluate("localStorage.getItem('qd-searches')") == "[]"


def test_turkish_letters_are_found_however_they_are_typed(desk):  # noqa: F811
    page, pw = desk
    page.add_init_script("localStorage.setItem('qd-lang', 'tr')")
    field = _open(page, pw)
    for typed, title in (("gunluk", "Günlük"), ("GÜNLÜK", "Günlük"), ("ISLEM SALONU", "İşlem salonu"), ("işlem salonu", "İşlem salonu"), ("graveyard", "Mezarlık")):
        field.fill(typed)
        pw.expect(page.locator("#search-list").get_by_role("option").first.locator(".search-title")).to_have_text(title)


def test_local_results_stay_when_the_server_does_not_answer(desk):  # noqa: F811
    page, pw = desk
    broken = "**/api/{universe,strategies,experiments*,journal?limit=6*}"
    page.goto(URL)
    pw.expect(page.locator("#positions [data-pos]")).to_have_count(10, timeout=30000)
    page.wait_for_load_state("networkidle")
    page.route(broken, lambda route: route.fulfill(status=500, json={"detail": "no"}))
    page.keyboard.press("Control+k")
    field, notes = page.locator("#search-input"), page.locator("#search-notes")
    field.fill("orders")
    pw.expect(page.locator("#search-list").get_by_role("option").first).to_contain_text("Orders")
    pw.expect(notes).to_contain_text("Symbols, strategies and ideas could not be loaded")
    page.clock.run_for(300)
    pw.expect(notes).to_contain_text("The journal could not be searched")
    page.unroute(broken)
    notes.get_by_role("button", name="Try again").first.click()
    pw.expect(notes).not_to_contain_text("could not be loaded")
    field.fill("btc")
    pw.expect(page.locator("#search-list").get_by_role("option").first).to_contain_text("BTC-USD")
    field.fill("qqqzzz")
    page.clock.run_for(300)
    pw.expect(notes).to_contain_text("Nothing found for “qqqzzz”")


def test_only_the_newest_question_to_the_journal_counts(desk):  # noqa: F811
    page, pw = desk
    field = _open(page, pw)
    asked, held = [], []

    def journal(route):
        asked.append(route.request.url.split("q=")[1])
        if asked[-1] == "first":
            return held.append(route)
        return route.fulfill(json=[{"id": 7, "ts": 1, "kind": "review", "title": "second answer", "body": "", "refs": {}}])

    page.route("**/api/journal?limit=6*", journal)
    for text in ("fi", "fir", "first"):
        field.fill(text)
    page.clock.run_for(300)
    for _ in range(50):
        if held:
            break
        page.wait_for_timeout(50)
    field.fill("second")
    page.clock.run_for(300)
    pw.expect(page.locator("#search-list").get_by_role("group", name=re.compile("^Journal"))).to_contain_text("second answer")
    assert asked == ["first", "second"]  # not one question for each letter


@pytest.mark.parametrize("role", ["viewer", "operator"])
def test_a_visitor_sees_nothing_that_only_the_operator_can_use(desk, role):  # noqa: F811
    page, pw = desk
    from quantdesk import settings
    page.route("**/api/session", lambda route: route.fulfill(json={"authenticated": True, "password_required": True, "role": role}))
    field = _open(page, pw)
    found = {}
    for text in ("limits and controls", "pause agent", "emergency stop", "ask the desk", "test your own idea"):
        field.fill(text)
        titles = page.locator("#search-list .search-title").all_inner_texts()
        found[text] = any(title.lower() == text for title in titles)
    assert set(found.values()) == {role == "operator"}, found
    if role == "operator":
        field.fill("emergency stop")
        page.locator("#search-list").get_by_role("option", name=re.compile("^Emergency stop")).click()
        pw.expect(page.locator("#btn-stop")).to_be_focused()  # shown, not pressed
        pw.expect(page.get_by_role("dialog")).to_have_count(0)
        assert not settings.get("agent")["emergency_stop"]


@pytest.mark.parametrize("width, height", [(390, 844), (1366, 768)])
def test_the_dialog_fits_the_window(desk, width, height):  # noqa: F811
    page, pw = desk
    page.set_viewport_size({"width": width, "height": height})
    field = _open(page, pw)
    field.fill("a")
    pw.expect(page.locator("#search-list").get_by_role("group", name=re.compile("^Symbols"))).to_be_visible()
    page.locator(".search-dialog").evaluate("el => Promise.all(el.getAnimations().map(a => a.finished)).then(() => 0)")
    box = page.locator(".search-dialog").bounding_box()
    assert box["x"] >= 0 and box["y"] >= 0 and box["x"] + box["width"] <= width and box["y"] + box["height"] <= height
    assert page.locator("#search-list").evaluate("el => el.scrollWidth - el.clientWidth") <= 0
    for _ in range(12):
        page.keyboard.press("ArrowDown")
    row, listed = page.locator('#search-list [aria-selected="true"]').bounding_box(), page.locator("#search-list").bounding_box()
    assert row["y"] >= listed["y"] - 1 and row["y"] + row["height"] <= listed["y"] + listed["height"] + 1  # the chosen row stays in sight
    if width == 390:
        assert page.locator("#search-list [role=option]").evaluate_all("els => Math.min(...els.map(e => e.getBoundingClientRect().height))") >= 44


def test_names_own_words_and_the_newer_parts_are_found(desk):  # noqa: F811
    from quantdesk import clock, db, trade_notes

    page, pw = desk
    trade_notes.add(None, "2026-11-09", note="Chased the gap again", tags=["fomo"])
    db.ex("INSERT INTO ideas(ts, text, venue, status) VALUES(?,'Buy banks after a steep curve','NASDAQ','queued')", (clock.now(),))
    field = _open(page, pw)
    first = page.locator("#search-list").get_by_role("option").first
    for text, title in (("apple", "AAPL"), ("bitcoin", "BTC-USD"), ("google", "GOOGL"), ("fomo", "Chased the gap again"), ("steep curve", "Buy banks after a steep curve"),
                        ("patterns", "Patterns"), ("fomc", "Fed days"), ("earnings", "Latest earnings reports"), ("snow", "Turn on the Christmas look")):
        field.fill(text)
        pw.expect(first.locator(".search-title")).to_have_text(title)
    page.keyboard.press("Enter")
    pw.expect(page.locator("html")).to_have_attribute("data-holiday", "on")
    page.keyboard.press("Control+k")
    field.fill("patterns")
    page.keyboard.press("Enter")
    pw.expect(page.locator("#journal-views").get_by_role("button", name="Patterns")).to_have_attribute("aria-pressed", "true")


def test_a_section_is_found_from_another_page_of_records_too(desk):  # noqa: F811
    page, pw = desk
    field = _open(page, pw, URL + "#market")
    field.fill("crash test for")
    page.keyboard.press("Enter")
    pw.expect(page.locator("#crash-form")).to_be_in_viewport()


def test_a_note_opens_on_enter_and_is_found_right_after_it_was_written(desk):  # noqa: F811
    from quantdesk import trade_notes

    page, pw = desk
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    field = _open(page, pw)
    field.fill("penguin")
    pw.expect(page.locator("#search-notes")).to_contain_text("Nothing found")
    page.keyboard.press("Escape")
    trade_notes.add(None, "2026-11-09", note="A penguin crossed the screen")
    page.keyboard.press("Control+k")
    field.fill("penguin")
    pw.expect(page.locator("#search-list .search-title").first).to_have_text("A penguin crossed the screen")
    page.keyboard.press("Enter")
    pw.expect(page.locator("#trade-view")).to_contain_text("A penguin crossed the screen")
    assert errors == []


def test_what_the_operator_loaded_is_gone_for_the_visitor_after_them(desk):  # noqa: F811
    from quantdesk import trade_notes

    page, pw = desk
    trade_notes.add(None, "2026-11-09", note="Private narwhal thought")
    field = _open(page, pw)
    field.fill("narwhal")
    pw.expect(page.locator("#search-list .search-title").first).to_have_text("Private narwhal thought")
    page.keyboard.press("Escape")
    page.route("**/api/universe", lambda route: route.abort())  # nothing new arrives, so only what was kept could show
    page.evaluate("import('/static/core/state.mjs').then((m) => { m.state.role = 'viewer'; })")
    page.keyboard.press("Control+k")
    field.fill("narwhal")
    pw.expect(page.locator("#search-notes")).to_contain_text("could not be loaded")
    pw.expect(page.locator("#search-list .search-title")).to_have_count(0)


@pytest.mark.parametrize("width", [390, 1280])
def test_a_section_stays_in_view_while_slow_parts_above_it_arrive(desk, width):  # noqa: F811
    from quantdesk import clock, db

    page, pw = desk
    for i in range(6):
        db.ex("INSERT INTO news(id, ts, headline, source, url, symbols) VALUES(?,?,?,'x','https://example.com','[\"NVDA\"]')", (i + 1, clock.now() - 60 * i, f"Sample headline {i} " * 6))
    page.set_viewport_size({"width": width, "height": 600})
    page.add_init_script("""const quick = window.fetch; window.fetch = async (...asked) => {
        if (/events|news|regimes|candles|fills/.test(asked[0])) await new Promise((done) => setTimeout(done, 400)); return quick(...asked); };""")
    field = _open(page, pw)
    field.fill("crash test for")
    page.keyboard.press("Enter")
    pw.expect(page.locator("#crash-form")).to_be_visible()
    page.wait_for_timeout(1500)  # the slow parts are in by now
    pw.expect(page.locator("#crash-form")).to_be_in_viewport(ratio=1)


def test_a_result_chosen_with_enter_is_held_in_view_too(desk):  # noqa: F811
    page, pw = desk
    page.set_viewport_size({"width": 390, "height": 844})
    field = _open(page, pw)
    page.evaluate("document.documentElement.style.overflowAnchor = document.body.style.overflowAnchor = 'none'")  # Safari has no anchoring
    field.fill("open positions")
    page.keyboard.press("Enter")
    heading = page.locator("#positions")
    pw.expect(heading).to_be_in_viewport()
    top = heading.evaluate("el => el.getBoundingClientRect().top")
    grow = """(id) => { const late = document.createElement("div"); late.id = id; late.style.height = "300px"; document.querySelector("#positions").closest(".card, section").before(late); }"""
    page.evaluate(grow, "late")
    for _ in range(30):  # a busy machine draws its next frame late
        page.wait_for_timeout(100)
        moved = abs(heading.evaluate("el => el.getBoundingClientRect().top") - top)
        if moved < 5:
            break
    assert moved < 5
    page.keyboard.press("Shift")  # from the reader's first key on, the page is theirs
    page.evaluate(grow, "later")
    page.wait_for_timeout(200)
    assert heading.evaluate("el => el.getBoundingClientRect().top") > top + 250
