"""Exercise the live pipeline with the real app and synthetic data."""
import os
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient

from test_probes import _experiment


@pytest.fixture
def pipeline_page(env, monkeypatch):
    pw = pytest.importorskip("playwright.sync_api")
    import quantdesk.api.app as appmod

    monkeypatch.setattr(appmod, "cfg", env)
    client = TestClient(appmod.app)

    def serve(route):
        url = urlsplit(route.request.url)
        if url.hostname != "desk.test" or url.path == "/api/stream":
            return route.fulfill(status=204)
        response = client.get(url.path + ("?" + url.query if url.query else ""))
        route.fulfill(status=response.status_code, content_type=response.headers.get("content-type"),
                      body=response.content)

    with pw.sync_playwright() as runtime:
        browser = runtime.chromium.launch(channel=os.getenv("QD_BROWSER_CHANNEL"))
        page = browser.new_page(viewport={"width": 1920, "height": 960})
        page.route("**/*", serve)
        yield page, pw
        browser.close()


def test_pipeline_refresh_preserves_disclosures(pipeline_page):
    page, pw = pipeline_page
    page.clock.install()
    page.goto("http://desk.test/#pipeline", wait_until="networkidle")
    pipeline = page.locator("#pipeline-body")
    markets = pipeline.locator("summary").filter(has_text="Admission and sole blockers")
    markets.press("Enter")
    pw.expect(pipeline.locator("details[open]")).to_have_count(1)

    # Wait for new data, so a stalled refresh cannot pass this test.
    eid = _experiment(venue="NASDAQ")
    page.clock.fast_forward(10_000)
    pw.expect(pipeline.locator(".review-candidates li")).to_have_count(1)
    assert pipeline.locator("details[open]").count() == 1
    pw.expect(markets).to_be_focused()
    checks = pipeline.get_by_role("table", name="NASDAQ admission checks")
    row = checks.get_by_role("row", name="Deflated PSR")
    pw.expect(row.get_by_role("cell")).to_have_text(["1", "1"])

    markets.press("Space")
    _experiment(venue="NASDAQ", failed=("deflated_psr", "top5_concentration"))
    page.clock.fast_forward(10_000)
    pw.expect(pipeline.locator(".review-candidates li")).to_have_count(2)
    pw.expect(markets).to_be_focused()
    pw.expect(pipeline.locator("details[open]")).to_have_count(0)
    markets.press("Enter")
    pw.expect(row.get_by_role("cell")).to_have_text(["2", "1"])
    page.set_viewport_size({"width": 320, "height": 740})
    assert pipeline.evaluate("el => el.scrollWidth <= el.clientWidth")
    evidence = pipeline.get_by_role("link", name=f"Experiment #{eid}", exact=True)
    evidence.click()
    pw.expect(page.get_by_role("dialog", name=f"Experiment #{eid}: Idea")).to_be_visible()
    page.keyboard.press("Escape")
    pw.expect(evidence).to_be_focused()
    pw.expect(checks).to_be_visible()


def test_pipeline_candidate_columns_align_with_different_gate_counts(pipeline_page):
    from quantdesk import db

    page, pw = pipeline_page
    good = _experiment(ret=0.025, failed=("param_stability", "subperiods", "deflated_psr"))
    _experiment(ret=-0.04, failed=("deflated_psr",))
    _experiment(ret=0.03, status="passed", failed=())
    title = "Monthly Buffered Trend in Eight Majors With Inverse Volatility Weighting"
    db.ex("UPDATE hypotheses SET title=? WHERE id=(SELECT hypothesis_id FROM experiments WHERE id=?)", (title, good))
    db.ex("UPDATE experiments SET leakage=? WHERE id=?", (db.dumps({"holdout_reuse_count": 22}), good))
    page.goto("http://desk.test/#pipeline")
    candidates = page.locator(".review-candidates")
    pw.expect(candidates.locator("li")).to_have_count(3, timeout=30000)
    pw.expect(candidates.get_by_text(title, exact=False)).to_have_css("white-space", "normal")

    for width in (1920, 1440, 390):
        page.set_viewport_size({"width": width, "height": 960})
        results = candidates.locator(".cand-result").evaluate_all("(cells) => cells.map(c => c.getBoundingClientRect().x)")
        gates = candidates.locator(".cand-gates").evaluate_all("(cells) => cells.map(c => c.getBoundingClientRect().x)")
        buttons = candidates.get_by_role("button", name="Start manual probe…").evaluate_all(
            "(buttons) => buttons.map(b => [b.getBoundingClientRect().x, b.getBoundingClientRect().width])")
        assert len(results) == len(buttons) == 3 and len(gates) == 2
        assert len(set(results)) == len(set(gates)) == len(set(map(tuple, buttons))) == 1
        assert results[0] < gates[0]
        assert page.evaluate("document.documentElement.scrollWidth") == width


def test_gates_keep_the_probe_rule_and_older_beliefs_one_click_away(pipeline_page):
    from quantdesk import clock, db

    page, pw = pipeline_page
    for n in range(5):
        db.ex("INSERT INTO beliefs(ts, venue, statement, confidence, evidence, status, author) VALUES(?,?,?,?,?,?,?)",
              (clock.now() + n, "NASDAQ", f"Belief {n}", "low", db.dumps([f"experiment:{n + 1}"]), "active", "llm"))
    page.clock.install()
    page.goto("http://desk.test/#pipeline", wait_until="networkidle")
    beliefs = page.locator("#beliefs .belief")
    pw.expect(beliefs).to_have_count(3)
    pw.expect(beliefs.first).to_contain_text("Confidence: low")
    page.locator("#beliefs").get_by_role("button", name="Show 2 more").press("Enter")
    pw.expect(beliefs).to_have_count(5)
    pw.expect(beliefs.nth(3).get_by_role("link")).to_be_focused()

    rule = page.locator("#probe-rule")
    pw.expect(rule.get_by_text("positive sealed-test return")).to_be_hidden()
    rule.locator("summary").press("Enter")
    _experiment(venue="NASDAQ")
    page.clock.fast_forward(10_000)
    pw.expect(page.locator(".review-candidates li")).to_have_count(1)
    pw.expect(rule.get_by_text("positive sealed-test return")).to_be_visible()
    pw.expect(beliefs).to_have_count(5)


def test_equity_chart_survives_updates_while_hidden(pipeline_page):
    from quantdesk import clock, db

    page, pw = pipeline_page
    now = int(clock.now())
    for i in range(200):
        db.ex("INSERT INTO equity_snapshots(ts,equity,cash,gross,crypto_gross,benchmark_equity,crypto_benchmark_equity,peak_equity) "
              "VALUES(?,?,?,0,0,?,?,?)", (now - (200 - i) * 600, 100000 + i, 100000 + i, 100000 + 3 * i, 100000 - 5 * i, 100000 + i))
    page.clock.install()
    page.goto("http://desk.test/", wait_until="networkidle")
    chart = page.locator("#equity-chart")
    chart.scroll_into_view_if_needed()
    page.wait_for_timeout(500)
    before = chart.screenshot()
    menu = page.locator("#rooms")
    for hidden_for in (1_000, 61_000):  # without and with an equity update while the chart is hidden
        menu.locator('[data-nav="market"]').click()
        pw.expect(chart).to_be_hidden()
        page.clock.fast_forward(hidden_for)
        page.wait_for_timeout(300)
        menu.locator('[data-nav="overview"]').click()
        chart.scroll_into_view_if_needed()
        page.wait_for_timeout(500)
        assert chart.screenshot() == before


def test_forward_results_table_charts_controls_and_probes(pipeline_page):
    from quantdesk import clock, db
    from quantdesk.agent.research_loop import start_probe

    page, pw = pipeline_page
    now = clock.now()
    for name, total in (("20-day trend", -0.0123), ("Equal weight", 0.021)):
        curve = [[now - (40 - i) * 900, total * i / 40 + (i % 5) * 0.001 * (0 < i < 40)] for i in range(41)]
        stats = dict(venue="NASDAQ", name=name, started=now - 36000, bars=40, symbols=["QQQ", "AAPL"], equity=1e5 * (1 + total),
                     peak=1e5, drawdown=-0.015, fees=1.5, slippage=30., completed=6, exposure=0.54, total_return=total,
                     excess=-0.004, speculative=[], curve=curve)
        db.ex("INSERT INTO shadow_books VALUES(?,?,?,?,?,?,?)", ("NASDAQ", name, now - 36000, int(now), '{"symbols": ["QQQ"], "benchmark": "QQQ"}', "{}", db.dumps(stats)))
    sid = start_probe(_experiment())
    db.ex("INSERT OR REPLACE INTO forward_books VALUES(?,?,?,?)", (sid, now - 36000, 3000, "{}"))
    for i in range(1, 41):
        db.ex("INSERT INTO forward_samples(strategy_id,ts,equity,allocation,pnl,unit_return) VALUES(?,?,?,?,?,?)",
              (sid, now - 36000 + i * 900, 3000 - i, 3000, -i, -i / 3000))
    page.goto("http://desk.test/#performance", wait_until="networkidle")
    league = page.get_by_role("table", name="Compared with their benchmarks")
    # The desk holds nothing yet, so it is listed apart from the books that invested.
    pw.expect(page.get_by_role("table", name="Not invested yet").locator("tbody tr")).to_have_count(1)
    pw.expect(page.locator("#league-rank")).to_have_text("your desk has not invested yet")
    pw.expect(league.locator("tbody tr")).to_have_count(2)
    row = league.get_by_role("row", name="Equal weight")
    pw.expect(row.get_by_role("cell")).to_have_text(["", "+2.10%", "−0.40 pp", "under 1 day", "54%", "−1.50%", "$32", "6"])
    pw.expect(row.get_by_role("img", name="NASDAQ Equal weight: return since the start")).to_be_visible()
    probe = page.get_by_role("table", name="Strategies and probes").locator("tbody tr")
    pw.expect(probe.get_by_role("cell")).to_have_text(["", "−1.33%", "−$40"])
    assert probe.locator(".spark path").nth(1).get_attribute("d").count("L") == 40
    toggle = row.get_by_role("button")
    toggle.press("Enter")  # where the columns have no room, the opened row has every figure
    pw.expect(toggle).to_have_attribute("aria-expanded", "true")
    pw.expect(toggle).to_be_focused()
    story = page.locator("#pipeline-league .detail-row")
    for text in ("Holds everything in equal parts.", "2 symbols", "under 1 day", "54%", "−1.50%", "$32"):
        pw.expect(story).to_contain_text(text)
    for width in (1920, 1366, 390):
        page.set_viewport_size({"width": width, "height": 960})
        assert page.evaluate("document.documentElement.scrollWidth") == width
        for card in ("#pipeline-forward", "#pipeline-league"):
            assert page.locator(card).evaluate("(el) => el.scrollWidth - el.clientWidth") <= 0, (card, width)
        pw.expect(story).to_be_visible()
        pw.expect(row.get_by_role("cell")).to_have_count({1920: 8, 1366: 3, 390: 2}[width])
        if os.getenv("QD_SHOT"):
            page.locator("#performance").screenshot(path=f"{os.environ['QD_SHOT']}/forward-{width}.png")
