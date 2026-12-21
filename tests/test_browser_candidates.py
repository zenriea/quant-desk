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
    forward = pipeline.locator("summary").filter(has_text="Forward paper results")
    markets = pipeline.locator("summary").filter(has_text="Admission and sole blockers")
    forward.click()
    markets.press("Enter")
    pw.expect(pipeline.locator("details[open]")).to_have_count(2)

    # Wait for new data, so a stalled refresh cannot pass this test.
    eid = _experiment(venue="NASDAQ")
    page.clock.fast_forward(10_000)
    pw.expect(pipeline.locator(".review-candidates li")).to_have_count(1)
    assert pipeline.locator("details[open]").count() == 2
    pw.expect(markets).to_be_focused()
    checks = pipeline.get_by_role("table", name="NASDAQ admission checks")
    row = checks.get_by_role("row", name="Deflated PSR")
    pw.expect(row.get_by_role("cell")).to_have_text(["1", "1"])

    markets.press("Space")
    _experiment(venue="NASDAQ", failed=("deflated_psr", "top5_concentration"))
    page.clock.fast_forward(10_000)
    pw.expect(pipeline.locator(".review-candidates li")).to_have_count(2)
    pw.expect(markets).to_be_focused()
    pw.expect(pipeline.locator("details[open] summary")).to_have_text(forward.inner_text())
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
