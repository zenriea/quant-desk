"""The Market tab: Fed days, earnings and headlines each load, fail and age by themselves, and never write over another page."""
import json

import pytest

from conftest import NASDAQ_OPEN_TS as NOW
from quantdesk import db
from test_browser_quick_fixes import desk  # noqa: F401
from test_browser_screens import PAGES, shoot
from test_probes import _experiment

DAY = 86400


def seed():
    for symbol, days in (("NVDA", 2), ("MSFT", 13)):
        db.ex("INSERT INTO earnings VALUES(?,?)", (symbol, NOW - days * DAY))
    for i in range(5):
        db.ex("INSERT INTO news VALUES(?,?,?,'benzinga','https://example.com/a','[\"NVDA\"]')", (i, NOW - i * 3600 - 60, f"Chip stocks fall, part {i}"))


def parts(page):
    return [page.locator(f"#market-{name}") for name in ("fed", "earnings", "news")]


def fulfill(status, body):
    return lambda route: route.fulfill(status=status, content_type="application/json", body=json.dumps(body))


def test_events_show_on_the_market_tab_and_leave_the_lobby_alone(desk):  # noqa: F811
    page, pw = desk
    seed()
    page.goto("http://desk.test/")
    lobby = page.locator("#events li")
    pw.expect(lobby).to_have_count(5, timeout=30000)
    said = lobby.all_inner_texts()
    page.evaluate("location.hash = 'market'")
    fed, earnings, news = parts(page)
    pw.expect(fed).to_contain_text("Dec 9, 2026")
    pw.expect(fed).to_contain_text("in 28 days")
    pw.expect(fed).to_contain_text("Oct 28, 2026")  # the last one
    pw.expect(earnings.get_by_role("listitem")).to_have_text(["NVDA Nov 9", "MSFT Oct 29"])
    pw.expect(news.get_by_role("link")).to_have_count(3)
    shoot(page, "market-events")
    news.get_by_role("button", name="Show 2 more").click()
    pw.expect(news.get_by_role("link")).to_have_count(5)
    pw.expect(news.get_by_role("link").nth(3)).to_be_focused()
    page.evaluate("location.hash = ''")
    pw.expect(lobby).to_have_count(5)
    assert lobby.all_inner_texts() == said


@pytest.mark.parametrize("path,alone", (("news", ("news",)), ("events", ("fed", "earnings"))))
def test_a_part_that_fails_hides_nothing_else_and_can_be_tried_again(desk, path, alone):  # noqa: F811
    page, pw = desk
    seed()
    page.route(f"**/api/{path}", fulfill(500, {"detail": "database is locked"}))
    page.goto("http://desk.test/#market")
    good = {"fed": "in 28 days", "earnings": "NVDA", "news": "Chip stocks fall, part 0"}
    for name, text in good.items():
        box = page.locator(f"#market-{name}")
        pw.expect(box).to_contain_text("database is locked" if name in alone else text, timeout=30000)
        pw.expect(box.get_by_role("alert")).to_have_count(int(name in alone))
    page.unroute(f"**/api/{path}")
    page.locator(f"#market-{alone[-1]}").get_by_role("button", name="Try again").click()
    for name, text in good.items():
        pw.expect(page.locator(f"#market-{name}")).to_contain_text(text)


def test_each_source_says_why_it_shows_nothing_new(desk):  # noqa: F811
    page, pw = desk
    fine = {"off": None, "ok_at": NOW - 600, "failing": False, "old": False}
    fed = {"now": NOW, "fed_next": NOW + 20 * 3600, "fed_in_days": 1, "fed_last": NOW - 40 * DAY, "fed_after": [NOW + 60 * DAY], "fed_end": NOW + 60 * DAY}
    said = []

    def show(source, rows=(), **calendar):
        page.route("**/api/events", fulfill(200, {**fed, "earnings": list(rows), "sources": {"earnings": {**fine, **source}, "news": fine}, **calendar}))
        page.goto("about:blank")
        page.goto("http://desk.test/#market")
        box = page.locator("#market-earnings")
        pw.expect(box).not_to_contain_text("Loading", timeout=30000)
        said.append((page.locator("#market-earnings-when").inner_text(), box.inner_text()))
        return box

    report = {"symbol": "NVDA", "ts": NOW - 2 * DAY}
    show({})
    pw.expect(page.locator("#market-fed")).to_contain_text("tomorrow")
    pw.expect(page.locator("#market-fed")).to_contain_text("Later dates have not been added yet")  # fewer than three left
    show({"off": "demo", "ok_at": None})
    show({"ok_at": None})
    show({"ok_at": NOW - 10 * 3600, "old": True}, [report])
    box = show({"ok_at": NOW - 5 * DAY, "failing": True, "old": True, "error": "DataError: HTTP 503 <b>"}, [report])
    pw.expect(box.get_by_text("HTTP 503 <b>")).to_be_hidden()
    box.get_by_text("What went wrong").click()
    pw.expect(box.get_by_text("HTTP 503 <b>")).to_be_visible()
    assert [when for when, _ in said] == ["Updated 10m ago", "Demo data, not downloaded", "", "Updated 10h ago", "Updated 5d ago"]
    for (_, text), expected in zip(said, ("No earnings reports stored yet", "downloads nothing", "Waiting for the first download",
                                          "This may be out of date", "The download is failing")):
        assert expected in text
    assert "NVDA" in said[3][1] and "NVDA" in said[4][1]  # what is stored stays
    box = show({"failing": True, "ok_at": None}, fed_next=None, fed_in_days=None, fed_after=[])
    pw.expect(box.get_by_role("button", name="Try again")).to_be_visible()
    pw.expect(page.locator("#market-fed")).to_contain_text("The list of Fed days has run out")


def test_a_viewer_is_told_why_there_are_no_headlines(desk):  # noqa: F811
    page, pw = desk
    seed()
    asked = []
    page.on("request", lambda r: asked.append(r.url))
    page.route("**/api/session", fulfill(200, {"authenticated": True, "role": "viewer", "anonymous": True, "public_view": True, "password_required": True}))
    page.goto("http://desk.test/#market")
    fed, earnings, news = parts(page)
    pw.expect(earnings).to_contain_text("NVDA", timeout=30000)
    pw.expect(news).to_contain_text("Only the operator can read the headlines")
    pw.expect(news).not_to_contain_text("Chip stocks")
    assert not [url for url in asked if url.endswith("/api/news")]


def test_no_id_is_used_twice_on_any_page(desk):  # noqa: F811
    """A second element with the same id takes nothing, and the first one gets both texts."""
    page, pw = desk
    seed()
    _experiment(ret=.012, failed=("deflated_psr",), venue="NASDAQ")
    page.goto("http://desk.test/")
    pw.expect(page.locator("#positions [data-pos]").first).to_be_visible(timeout=30000)
    twice = {}
    for name in (*PAGES, "strategy-1", "experiment-1", "replay-1", "order-1", "overview"):
        page.evaluate("hash => { location.hash = hash; }", "" if name == "overview" else name)
        page.wait_for_load_state("networkidle")
        pw.expect(page.locator("[aria-busy=true]")).to_have_count(0)
        ids = page.evaluate("[...document.querySelectorAll('[id]')].map((el) => el.id)")
        if again := sorted({i for i in ids if ids.count(i) > 1}):
            twice[name] = again
    assert not twice


def test_a_price_never_stands_under_another_symbols_name(desk):  # noqa: F811
    page, pw = desk
    page.goto("http://desk.test/")
    pw.expect(page.locator("#positions [data-pos]")).to_have_count(10, timeout=30000)
    page.evaluate("async () => { (await import('/static/core/state.mjs')).state.symbol = 'KO'; location.hash = 'market'; }")
    symbol, quote = page.locator("#sym"), page.locator("#quote")
    pw.expect(symbol).to_have_value("KO")  # held, but no longer in the universe
    pw.expect(quote).to_contain_text("157")
    page.route("**/api/candles*", fulfill(500, {"detail": "database is locked"}))
    symbol.select_option("NVDA")
    pw.expect(page.locator("#px-chart")).to_contain_text("database is locked")
    pw.expect(quote).to_have_text("")
