"""Every page has its own address, the journal opens on decisions, and settings stand apart from the logs."""
import re

from test_browser_quick_fixes import desk  # noqa: F401


def test_pages_open_from_their_address_and_survive_back_and_reload(desk):  # noqa: F811
    page, pw = desk
    for name, shown, title in (("performance", "#performance", "Scoreboard"), ("journal", "#journal", "Journal"), ("limits", "#limits", "Limits"),
                               ("system", "#tab-body", "System")):
        page.goto(f"http://desk.test/#{name}")
        pw.expect(page.locator(shown)).to_be_visible(timeout=30000)
        pw.expect(page.locator('.nav-item[aria-current="location"]')).to_have_text(title)
        page.reload()
        pw.expect(page.locator(shown)).to_be_visible(timeout=30000)
        assert page.url.endswith(f"#{name}")
    page.go_back()
    pw.expect(page.locator("#limits")).to_be_visible()


def test_performance_borrows_the_account_chart_and_gives_it_back(desk):  # noqa: F811
    page, pw = desk
    from quantdesk.trading import mtm
    mtm.snapshot()
    page.goto("http://desk.test/")
    chart = page.locator("#equity-chart")
    pw.expect(page.locator("#overview #equity-chart")).to_be_visible(timeout=30000)
    page.keyboard.press("p")
    pw.expect(page.locator("#performance #equity-chart")).to_be_visible()
    pw.expect(page.get_by_role("region", name="Strategies and probes")).to_be_visible()
    pw.expect(page.get_by_role("heading", name="Rivals")).to_be_visible()
    page.keyboard.press("o")
    pw.expect(page.locator("#overview #equity-chart")).to_be_visible()
    assert chart.evaluate("el => el.getBoundingClientRect().bottom") <= 900


def test_a_phone_finds_the_building_in_the_lobby_after_the_scoreboard(desk):  # noqa: F811
    page, pw = desk
    from quantdesk.trading import mtm
    mtm.snapshot()
    page.set_viewport_size({"width": 390, "height": 844})
    page.goto("http://desk.test/")
    house, chart = page.locator("#overview #house"), page.locator("#equity-chart")

    def in_the_lobby():
        pw.expect(house).to_be_visible(timeout=30000)
        pw.expect(chart).to_be_visible()
        assert page.locator("#kpis, #statusbar, #performance-card, #house").evaluate_all("els => els.map(el => el.id)") == [
            "kpis", "statusbar", "performance-card", "house"]

    in_the_lobby()
    for use_the_lift in (False, True):
        page.evaluate("location.hash = '#performance'")
        pw.expect(page.locator("#performance #equity-chart")).to_be_visible()
        pw.expect(page.locator("#house")).to_be_hidden()
        if use_the_lift:
            page.get_by_role("button", name="Lift", exact=True).click()
            pw.expect(page.locator("#house.open")).to_be_visible()
            page.locator("#rooms").get_by_role("link", name="Lobby").click()
        else:
            page.evaluate("location.hash = '#overview'")
        in_the_lobby()


def test_settings_and_logs_are_separate_pages(desk):  # noqa: F811
    page, pw = desk
    page.goto("http://desk.test/#limits")
    body = page.locator("#tab-body")
    pw.expect(body.get_by_role("heading", name="Operating limits")).to_be_visible(timeout=30000)
    for log in ("Recent LLM calls (audit)", "Jobs", "Audit log"):
        pw.expect(body.get_by_role("heading", name=log)).to_have_count(0)
    page.goto("http://desk.test/#system")
    for log in ("Integrity & isolation", "Recent LLM calls (audit)", "Jobs", "Audit log"):
        pw.expect(body.get_by_role("heading", name=log)).to_be_visible()
    pw.expect(body).to_contain_text("Off-platform backups")
    pw.expect(page.locator("#limits")).to_have_count(0)


def test_the_journal_opens_on_decisions_and_remembers_the_section(desk):  # noqa: F811
    page, pw = desk
    page.goto("http://desk.test/#journal")
    page.get_by_role("button", name="Desk log", exact=True).click(timeout=30000)
    sections, entries = page.locator("#filters"), page.locator("#feed .entry")
    pw.expect(sections.locator('[aria-pressed="true"]')).to_have_text("Decisions", timeout=30000)
    assert sections.get_by_role("button").all_text_contents() == ["Decisions", "Trading", "Research", "System", "All"]
    pw.expect(entries.first).to_contain_text("Note number 57")  # a review; the newer observations are Research
    pw.expect(entries).to_have_count(20)
    sections.get_by_role("button", name="System").click()
    pw.expect(entries).to_have_count(1)
    pw.expect(sections.locator('[aria-pressed="true"]')).to_have_text("System")
    page.reload()
    pw.expect(entries).to_have_count(1, timeout=30000)


def test_research_leads_with_the_funnel_and_one_glossary(desk):  # noqa: F811
    page, pw = desk
    from quantdesk import db
    db.ex("INSERT INTO hypotheses(id,created_at,venue,title,rationale,prediction,status,author) VALUES(901,1,'NASDAQ','Gap fade','r','p','rejected','llm')")
    db.ex("INSERT INTO experiments(hypothesis_id,created_at,venue,kind,spec,spec_hash,status,gates) VALUES(901,1,'NASDAQ','dsl','{}','h','failed',?)",
          (db.dumps({"failed": ["deflated_psr"], "checks": []}),))
    page.goto("http://desk.test/#research")
    funnel = page.get_by_role("region", name="Every idea so far")
    pw.expect(funnel).to_be_visible(timeout=30000)
    assert funnel.locator("dt").all_text_contents() == ["Proposed", "Tested", "Passed", "Live"]
    pw.expect(page.get_by_role("region", name="Probes, counted apart").locator("dd").first).to_have_text("3")
    why = page.locator("#why-fail")
    pw.expect(why.locator("summary")).to_have_text(re.compile(r"Why ideas fail\s+most often Deflated PSR, 1 of 1"))
    pw.expect(why.locator("#why-body")).to_be_hidden()
    why.locator("summary").click()
    pw.expect(why.locator("#why-body")).to_contain_text("missed only Deflated PSR")
    assert page.locator("#records").evaluate("el => [...el.querySelectorAll('#research-figures, #idea-box, #why-fail, .research-tbl')].map(e => e.id || e.classList[0])") == ["research-figures", "idea-box", "why-fail", "tbl"]
    page.get_by_role("button", name="What these words mean").click()
    glossary = page.get_by_role("dialog", name="Glossary")
    pw.expect(glossary).to_contain_text("Sealed test")
    page.keyboard.press("Escape")
    pw.expect(glossary).to_have_count(0)
    page.set_viewport_size({"width": 390, "height": 844})
    assert page.evaluate("document.documentElement.scrollWidth") == 390


def test_a_strategy_shows_what_was_intended_beside_what_happened(desk):  # noqa: F811
    page, pw = desk
    page.goto("http://desk.test/#strategies")
    page.locator("#tab-body a", has_text="Crypto trend persistence").click(timeout=30000)
    table = page.get_by_role("dialog").locator(".behavior-tbl")
    assert table.locator("tbody th").all_text_contents() == ["Holding time", "Turnover", "Exit reasons", "Slippage per fill"]
    pw.expect(table).to_contain_text("No closed trade yet")
    pw.expect(table).to_contain_text("Backtests assume at least 3.5 bp")
    for width in (320, 1440):
        page.set_viewport_size({"width": width, "height": 844})
        assert table.evaluate("el => el.scrollWidth - el.parentElement.clientWidth") <= 0
