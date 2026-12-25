"""The record pages stay short: filtered and sorted lists that grow on request, folds in the drawers, and a way out of a failed load."""
import re

import pytest

from test_browser_quick_fixes import desk  # noqa: F401 - three probes and one strategy
from test_browser_time import past  # noqa: F401 - a day of history

URL = "http://desk.test/"


@pytest.fixture()
def results(desk):  # noqa: F811
    """Thirty ideas that missed gates and six that passed. The sealed return rises with the number; the last one has none."""
    from quantdesk import clock, db
    page, pw = desk
    for i in range(1, 38):
        status = "error" if i == 37 else "passed" if i % 6 == 0 else "failed"
        failed = [] if status == "passed" else ["deflated_psr", "test_return_cost_x2", "test_sharpe"] if i % 6 == 1 else ["deflated_psr"]
        at = clock.now() - (40 - i) * 3600
        db.ex("INSERT INTO hypotheses(id,created_at,venue,title,rationale,prediction,status,author) VALUES(?,?,'NASDAQ',?,'r','p','rejected','llm')", (900 + i, at, f"Idea {i:02d}"))
        db.ex("INSERT INTO experiments(id,hypothesis_id,created_at,completed_at,venue,kind,spec,spec_hash,status,test,gates) VALUES(?,?,?,?,'NASDAQ','dsl',?,'h',?,?,?)",
              (900 + i, 900 + i, at, at, db.dumps({"name": f"idea {i}", "universe": ["AAPL"], "entry": "close > 0", "exit": "close < 0"}), status,
               None if status == "error" else db.dumps({"total_return": i / 1000, "sharpe": 1.0, "n_trades": 40}),
               None if status == "error" else db.dumps({"failed": failed, "checks": [
                   {"name": name, "pass": name not in failed, "value": 0.5, "op": ">=", "threshold": 0.9} for name in ("min_trades", "deflated_psr", "test_return_cost_x2", "test_sharpe")]})))
    return page, pw


def test_results_are_filtered_sorted_and_shown_in_parts(results):
    page, pw = results
    page.goto(URL + "#research")
    body = page.locator("#tab-body")
    rows, names = body.locator("tbody tr"), body.locator("tbody .hyp a")
    pw.expect(rows).to_have_count(12, timeout=30000)
    pw.expect(names.first).to_have_text("Idea 37")  # the newest first

    more = body.get_by_role("button", name=re.compile("^Show .* more"))
    pw.expect(more).to_contain_text("12 of")
    more.click()
    pw.expect(rows).to_have_count(36)
    pw.expect(names.nth(12)).to_be_focused()  # the keyboard goes on at the first new row

    passed = body.get_by_role("button", name=re.compile("^Passed gates"))
    passed.click()
    pw.expect(passed).to_have_attribute("aria-pressed", "true")
    pw.expect(passed).to_be_focused()
    assert names.all_text_contents() == [f"Idea {i}" for i in (36, 30, 24, 18, 12)] + ["Idea 06"]
    pw.expect(more).to_have_count(0)

    by_return = body.get_by_role("button", name="Historical return")
    by_return.click()
    pw.expect(body.locator("th", has_text="Historical return")).to_have_attribute("aria-sort", "descending")
    by_return.click()
    pw.expect(names.first).to_have_text("Idea 06")  # still only the passed ones, now from the lowest
    pw.expect(rows).to_have_count(6)

    body.get_by_role("button", name=re.compile("^All")).click()
    pw.expect(rows).to_have_count(12)  # another list starts short again
    pw.expect(names.first).to_have_text("Idea 01")
    while more.count():
        more.click()
    assert "Idea 37" not in names.all_text_contents()[:36]  # a missing return sinks to the end in both directions
    by_return.click()
    pw.expect(names.first).to_have_text("Idea 36")
    for width in (720, 390, 320):  # a table wider than its sheet scrolls inside it, and takes the "+1" of a long gate list along
        page.set_viewport_size({"width": width, "height": 900})
        assert page.evaluate("document.documentElement.scrollWidth") == width


def test_the_idea_box_is_one_line_until_an_idea_is_at_work(desk):  # noqa: F811
    from quantdesk import clock, db
    page, pw = desk
    page.goto(URL + "#research")
    box = page.locator("#idea-box")
    pw.expect(box.locator("summary")).to_have_text(re.compile(r"Test your own idea\s+3 of 3 left today"), timeout=30000)
    pw.expect(page.locator("#idea-text")).to_be_hidden()

    db.ex("INSERT INTO ideas(ts,venue,text,status) VALUES(?,'NASDAQ','Buy strong closes in big tech','queued')", (clock.now(),))
    page.reload()
    pw.expect(page.locator("#idea-list")).to_contain_text("Buy strong closes in big tech", timeout=30000)
    pw.expect(page.locator("#idea-list")).to_contain_text("Waiting")
    pw.expect(page.locator("#idea-text")).to_be_visible()
    box.locator("summary").click()
    page.evaluate("import('/static/pages/records.mjs').then((m) => m.renderTab({ quiet: true }))")
    pw.expect(page.locator("#idea-list")).to_be_hidden()  # the same news does not open it twice


@pytest.mark.parametrize("name, path", [("research", "experiments"), ("strategies", "strategies"), ("graveyard", "graveyard")])
def test_a_page_that_fails_to_load_says_so_and_can_be_tried_again(results, name, path):
    page, pw = results
    answer = re.compile(rf"/api/{path}(\?|$)")
    page.route(answer, lambda route: route.fulfill(status=500, content_type="application/json", body='{"detail": "The database is busy"}'))
    page.goto(f"{URL}#{name}")
    body = page.locator("#tab-body")
    failed = body.get_by_role("alert")
    pw.expect(failed).to_contain_text("These records could not be loaded.", timeout=30000)
    pw.expect(failed).to_contain_text("The database is busy")
    pw.expect(body).to_have_attribute("aria-busy", "false")
    page.unroute(answer)
    failed.get_by_role("button", name="Try again").click()
    pw.expect(body.locator("tbody tr").first if name != "graveyard" else body.locator(".grave").first).to_be_visible()
    pw.expect(failed).to_have_count(0)


def test_the_graveyard_filters_by_kind_and_opens_a_row(results):
    from quantdesk import clock, db
    page, pw = results
    db.ex("UPDATE strategies SET status='retired', retired_at=?, retire_reason='operator' WHERE name='crypto_trend_persistence'", (clock.now(),))
    page.goto(URL + "#graveyard")
    body = page.locator("#tab-body")
    rows = body.locator(".grave")
    pw.expect(rows).to_have_count(12, timeout=30000)
    body.get_by_role("button", name=re.compile("^Retired probes")).click()
    pw.expect(rows).to_have_count(1)
    toggle = rows.get_by_role("button")
    toggle.click()
    pw.expect(toggle).to_have_attribute("aria-expanded", "true")
    pw.expect(toggle).to_be_focused()
    pw.expect(body.locator(".detail-row")).to_contain_text("Retired by the operator.")
    body.get_by_role("link", name="Open the full record").click()
    pw.expect(page.get_by_role("dialog", name="Strategy Crypto trend persistence v1")).to_be_visible()


def test_a_record_opens_on_its_result_and_folds_the_rest(results):
    page, pw = results
    page.goto(URL + "#experiment-901")
    drawer = page.get_by_role("dialog", name=re.compile("Idea 01"))
    pw.expect(drawer).to_be_visible(timeout=30000)
    pw.expect(drawer.locator(".figures").first).to_contain_text("+0.10%")
    pw.expect(drawer).to_contain_text("Deflated PSR")  # the missed gate stands open, the passed ones are one line
    folds = drawer.locator("details.fold")
    assert folds.count() >= 3
    assert folds.evaluate_all("els => els.every((el) => !el.open && el.querySelector('summary h3'))")
    checks = folds.filter(has_text="1 passed check")
    pw.expect(checks.get_by_text("Min trades")).to_be_hidden()
    checks.locator("summary").focus()
    page.keyboard.press("Enter")
    pw.expect(checks.get_by_text("Min trades")).to_be_visible()
    page.keyboard.press("Escape")
    pw.expect(drawer).to_be_hidden()


def test_the_time_machine_says_when_the_first_moment_fails_and_tries_again(past):  # noqa: F811
    page, pw, _ = past
    page.route("**/api/rewind?at=*", lambda route: route.fulfill(status=500, content_type="application/json", body='{"detail": "The database is busy"}'))
    page.goto(URL + "#time")
    failed = page.locator("#time").get_by_role("alert")
    pw.expect(failed).to_contain_text("This moment could not be loaded.", timeout=30000)
    page.unroute("**/api/rewind?at=*")
    failed.get_by_role("button", name="Try again").click()
    pw.expect(page.locator("#time-grid")).to_contain_text("Latest in the journal")
    pw.expect(page.locator("#time")).to_be_focused()
    pw.expect(failed).to_have_count(0)


def test_a_graveyard_row_on_a_tablet_keeps_its_three_figures_on_one_line(results):
    page, pw = results
    page.set_viewport_size({"width": 1024, "height": 768})
    page.goto(URL + "#graveyard")
    row = page.locator("#tab-body .grave").first
    pw.expect(row).to_be_visible(timeout=30000)
    pw.expect(row.locator(".wide-col")).to_be_hidden()
    tops = row.locator("td.r").evaluate_all("els => els.filter((e) => e.checkVisibility()).map((e) => Math.round(e.getBoundingClientRect().top))")
    assert len(tops) == 3 and len(set(tops)) == 1, tops
