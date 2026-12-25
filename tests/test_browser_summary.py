"""The summary card in the Lobby, and where the cards stand on a laptop and on a phone. The AI's answers are written here, no model is asked."""
import json

import pytest

from test_browser_quick_fixes import desk  # noqa: F401 - ten open positions

URL = "http://desk.test/"
BOX = "(el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }"
LINE = {"text": "The account is 7% invested.", "facts": ["exposure"]}


def _written(now, **changes):
    fact = {"id": "exposure", "kind": "exposure", "value": 0.07, "limit": 0.8, "at": now, "source": "account"}
    news = {"id": "news:1", "kind": "news", "symbol": "NVDA", "at": now, "source": "news", "private": True}
    return {"ts": now - 60, "lang": "en", "model": "stand-in", "headline": LINE, "facts": [fact, news],
            "sections": {"movements": [], "developments": [{"text": "An unconfirmed headline names NVDA.", "facts": ["news:1"]}],
                         "risks": [LINE], "coming": []}} | changes


@pytest.fixture
def lobby(desk):  # noqa: F811
    """Opens the Lobby with what the desk may say about its AI, and answers a written summary with the lines a test gives."""
    page, pw = desk
    from quantdesk.agent import summary
    from quantdesk.trading import mtm
    mtm.snapshot()
    answers, asked = [], []

    def serve(route):
        if route.request.method == "POST":
            asked.append(route.request.post_data_json)
            return route.fulfill(content_type="application/x-ndjson", body="".join(json.dumps(line) + "\n" for line in answers.pop(0)))
        return route.fulfill(json=page.view)

    def go(written=None, ai=True, query=""):
        page.view = summary.view("en", True) | {"ai": {"connected": ai, "left": 5, "wait": 0}}
        page.view["written"] = written and written(page.view["now"])
        page.goto(URL + query)
        pw.expect(page.locator("#positions [data-pos]")).to_have_count(10, timeout=30000)
        return page.view

    page.route("**/api/summary*", serve)
    return page, pw, go, answers, asked


def test_the_free_summary_says_that_no_ai_wrote_it_and_leads_to_the_records(lobby):
    page, pw, go, _, _ = lobby
    go(ai=False)
    card = page.locator("#summary-card")
    pw.expect(card).to_contain_text("By fixed rules, no AI")
    pw.expect(card).to_contain_text("No AI is connected")
    pw.expect(card.get_by_role("button", name="Write with AI")).to_be_hidden()
    pw.expect(card.get_by_role("heading", level=3)).to_contain_text(["Developments", "Risks"])
    page.get_by_role("button", name="All points and sources").click()
    pw.expect(card).to_contain_text("Account records")
    page.get_by_role("button", name="Short version").click()
    pw.expect(card).not_to_contain_text("Account records")
    card.locator("section", has_text="Risks").locator("a").first.click()
    pw.expect(page.locator("#overview")).to_be_hidden()


def test_the_ai_summary_shows_each_step_then_replaces_the_free_one(lobby):
    page, pw, go, answers, asked = lobby
    view = go()
    answers.append([{"type": "step", "step": "records", "detail": "Reading the desk's records"}, {"type": "answer", **view, "written": _written(view["now"])}])
    page.evaluate("""() => { window.steps = []; new MutationObserver(() => steps.push(document.querySelector("#summary-note").textContent))
        .observe(document.querySelector("#summary-note"), {childList: true}); }""")
    page.get_by_role("button", name="Write with AI").click()
    card = page.locator("#summary-card")
    pw.expect(card).to_contain_text("by stand-in, figures checked against the records")
    assert "Reading the desk's records" in page.evaluate("steps") and asked == [{"lang": "en"}]
    pw.expect(card.locator("li", has_text="An unconfirmed headline names NVDA.").locator(".summary-flag")).to_have_text("Unconfirmed headline")
    pw.expect(page.locator("#summary-note")).to_have_text("The summary is ready.")
    page.get_by_role("group", name="Which summary").get_by_role("button", name="Records").click()
    pw.expect(card).to_contain_text("By fixed rules, no AI")


@pytest.mark.parametrize("code, title", [("budget", "The AI budget is used up"), ("provider", "The AI did not answer"),
                                         ("limit", "That was the last one for today"), ("no_ai", "No AI is connected")])
def test_a_refused_summary_says_why_and_can_be_tried_again(lobby, code, title):
    page, pw, go, answers, asked = lobby
    view = go()
    answers += [[{"type": "error", "code": code, "detail": "Told by the server"}], [{"type": "answer", **view, "written": _written(view["now"])}]]
    page.get_by_role("button", name="Write with AI").click()
    alert = page.locator("#summary-note").get_by_role("alert")
    pw.expect(alert).to_contain_text(title)
    pw.expect(alert).to_contain_text("Told by the server")
    pw.expect(page.locator("#summary-card")).to_contain_text("By fixed rules, no AI")  # the free one stays
    alert.get_by_role("button", name="Try again").click()
    pw.expect(alert).to_have_count(0)
    assert len(asked) == 2


@pytest.mark.parametrize("change, mark", [({"ts": None}, "Older than a day"), ({"lang": "tr"}, "In Türkçe")])
def test_an_old_or_foreign_ai_text_waits_behind_the_records_and_is_marked(lobby, change, mark):
    page, pw, go, _, _ = lobby
    go(lambda now: _written(now, **({"ts": now - 90000} if "ts" in change else change)))
    card = page.locator("#summary-card")
    pw.expect(card).to_contain_text("By fixed rules, no AI")
    page.get_by_role("group", name="Which summary").get_by_role("button", name="AI", exact=True).click()
    pw.expect(card.locator(".badge")).to_have_text(mark)


def test_a_summary_that_cannot_be_loaded_says_so(lobby):
    page, pw, go, _, _ = lobby
    go()
    page.route("**/api/summary*", lambda route: route.fulfill(status=500, json={"detail": "no"}))
    page.get_by_role("button", name="Refresh").click()
    alert = page.locator("#summary-note").get_by_role("alert")
    pw.expect(alert).to_contain_text("The summary could not be loaded")
    pw.expect(page.locator("#summary-card")).to_contain_text("By fixed rules, no AI")  # the last one stays readable
    page.unroute("**/api/summary*")
    alert.get_by_role("button", name="Try again").click()
    pw.expect(alert).to_have_count(0)


def test_a_visitor_can_read_but_not_write(lobby):
    page, pw, go, _, _ = lobby
    page.route("**/api/session", lambda route: route.fulfill(json={"authenticated": True, "password_required": True, "role": "viewer"}))
    view = go()
    del view["ai"]
    page.reload()
    pw.expect(page.locator("#summary-card")).to_contain_text("By fixed rules, no AI", timeout=30000)
    pw.expect(page.get_by_role("button", name="Write with AI")).to_be_hidden()
    pw.expect(page.locator("#summary-left")).to_be_empty()


@pytest.mark.parametrize("width, height, screens", [(1366, 768, 1.3), (1440, 900, 1.2), (1920, 1080, 1.2)])
def test_the_lobby_fits_about_one_laptop_screen(lobby, width, height, screens):
    page, pw, go, _, _ = lobby
    page.set_viewport_size({"width": width, "height": height})
    go()
    box = {name: page.locator(name).evaluate(BOX) for name in ("#kpis", "#performance-card", "#summary-card", ".positions-card", ".events-card")}
    chart, summary, positions, events = (box[k] for k in ("#performance-card", "#summary-card", ".positions-card", ".events-card"))
    assert summary[0] >= chart[2] and abs(summary[1] - chart[1]) < 2  # side by side
    assert events[0] >= positions[2] and events[1] >= summary[3]
    assert max(chart[3], summary[3]) <= height  # both whole on the first screen
    assert page.evaluate("document.documentElement.scrollHeight") <= height * screens
    assert page.evaluate("document.documentElement.scrollWidth") == width
    sizes = page.locator("#kpis .value").evaluate_all("els => els.map(e => parseFloat(getComputedStyle(e).fontSize))")
    assert sizes[0] > 1.5 * max(sizes[1:])  # the account value stays the largest thing


def test_the_chart_card_goes_to_the_scoreboard_and_comes_back(lobby):
    page, pw, go, _, _ = lobby
    go()
    before = page.locator("#performance-card").evaluate(BOX)
    page.locator('.rooms [data-nav="performance"]').click()
    pw.expect(page.locator("#performance #performance-card")).to_be_visible()
    page.locator('.rooms [data-nav="overview"]').click()
    pw.expect(page.locator("#overview #performance-card")).to_be_visible()
    page.wait_for_function("""([left, top, right, bottom]) => { const r = document.querySelector("#performance-card").getBoundingClientRect();
        return r.left === left && r.top === top && r.right === right && r.bottom === bottom; }""", arg=before)  # once the page has slid in


def test_on_a_phone_the_cards_stand_in_one_column(lobby):
    page, pw, go, _, _ = lobby
    page.set_viewport_size({"width": 390, "height": 844})
    go()
    tops = [page.locator(s).first.evaluate(BOX)[1] for s in ("#kpis", "#performance-card", "#house", "#summary-card", ".positions-card", ".events-card")]
    assert tops == sorted(tops)
    small = page.locator("#summary-card button").evaluate_all("els => els.map(e => [e.id, e.getBoundingClientRect().height]).filter(([, h]) => h && h < 44)")
    assert small == [] and page.evaluate("document.documentElement.scrollWidth") == 390


@pytest.mark.parametrize("written", ["before", "after"])
def test_nothing_of_the_operator_is_left_after_signing_out_of_a_public_desk(lobby, written):
    page, pw, go, _, _ = lobby
    session = {"authenticated": True, "password_required": True, "public_view": True, "anonymous": False, "role": "operator"}
    page.route("**/api/session", lambda route: route.fulfill(json=session))
    page.route("**/api/ask/stream", lambda route: route.fulfill(content_type="application/x-ndjson", body=json.dumps(
        {"type": "answer", "answer": "An answer for the operator.", "author": "rules", "ts": view["now"], "citations": []}) + "\n"))
    page.add_init_script("""const real = window.fetch; window.fetch = async (path, init) => {
        if (path !== "/api/summary" || init?.method !== "POST") return real(path, init);
        await new Promise((done) => { window.finish = done; });
        return new Response(JSON.stringify(window.answer) + "\\n"); };""")
    view = go()
    page.evaluate("(answer) => { window.answer = answer; }", {"type": "answer", **view, "written": _written(view["now"])})
    page.locator("#ask-input").evaluate("(el) => { el.value = 'Why cash?'; el.form.requestSubmit(); }")
    pw.expect(page.locator("#answer")).to_contain_text("An answer for the operator.")
    page.evaluate("location.hash = 'overview'")
    page.get_by_role("button", name="Write with AI").click()
    if written == "before":
        page.evaluate("finish()")
        pw.expect(page.locator("#summary")).to_contain_text("An unconfirmed headline names NVDA.")

    def signed_out(route):
        session.update(role="viewer", anonymous=True)
        del page.view["ai"]
        route.fulfill(json={"ok": True})
    page.route("**/api/logout", signed_out)
    page.evaluate("document.querySelector('#btn-logout').click()")
    pw.expect(page.locator("html")).to_have_attribute("data-role", "viewer")
    pw.expect(page.locator("#btn-signin")).to_have_count(1)
    page.evaluate("window.finish?.()")
    page.wait_for_timeout(1000)
    pw.expect(page.locator("#summary-card")).to_contain_text("By fixed rules, no AI")
    left = page.evaluate("document.documentElement.outerHTML")
    assert "An unconfirmed headline names NVDA." not in left and "An answer for the operator." not in left


def test_sign_out_during_startup_discards_private_summary(lobby):
    page, pw, go, _, _ = lobby
    session = {"authenticated": True, "password_required": True, "public_view": True, "anonymous": False, "role": "operator"}
    page.route("**/api/session", lambda route: route.fulfill(json=session))
    held = []
    page.route("**/api/equity", lambda route: held.append(route), times=1)

    def logout(route):
        session.update(role="viewer", anonymous=True)
        page.view["written"] = None
        del page.view["ai"]
        route.fulfill(json={"ok": True})

    page.route("**/api/logout", logout)
    go(written=_written)
    headline = page.get_by_text("An unconfirmed headline names NVDA.", exact=True)
    pw.expect(headline).to_be_visible()
    assert held
    page.locator("#btn-logout").click()
    pw.expect(page.locator("html")).to_have_attribute("data-role", "viewer")
    pw.expect(headline).to_have_count(0)
