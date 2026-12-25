"""The Orders page: one line a trade, the whole story one click away, and choices that survive a refresh."""
import json

from conftest import NASDAQ_OPEN_TS as NOW
from test_browser_quick_fixes import desk  # noqa: F401
from test_browser_screens import shoot


def trade(i, symbol, pnl, probe=False):
    return {"fill_id": 500 - i, "strategy_id": 1, "strategy": "exp2_rel_strength_vs_qqq_2to4w v1", "probe": probe, "symbol": symbol, "short": symbol == "KO",
            "opened_at": NOW - (i + 3) * 86400, "closed_at": NOW - i * 86400, "paid": 1000, "pnl": pnl, "return": pnl / 1000, "fees": 1.5, "slippage": 2.25,
            "dividends": -3.0 if symbol == "KO" else 0, "verdict": "The price moved against it. The sealed test averaged +0.40% per trade and won 54% of 41 trades, "
            "so this one was worse than average. One trade alone proves little.",
            "entry": {"order_id": 1, "text": f"Entry {i} <b>on record</b>", "rules": ["close > sma(close, 20)"]}, "exit": {"order_id": 2, "text": "The exit rule turned on.", "rules": []}}


def test_a_trade_opens_to_its_whole_story_and_choices_stay(desk):  # noqa: F811
    page, pw = desk
    trades = [trade(0, "KO", -12.5, probe=True), trade(1, "TSLA", 40)] + [trade(i, "SPY", 1) for i in range(2, 14)]
    page.route("**/api/trades*", lambda r: r.fulfill(content_type="application/json", body=json.dumps(trades)))
    page.goto("http://desk.test/#orders")
    rows, body = page.locator("#tab-body [data-trade]"), page.locator("#tab-body")
    pw.expect(rows).to_have_count(12, timeout=30000)
    assert page.evaluate("document.documentElement.scrollHeight / innerHeight") <= 1.3
    pw.expect(rows.first).to_contain_text("sold short")
    pw.expect(rows.first.locator(".wide .probe-chip")).to_be_visible()
    pw.expect(body).to_contain_text("Together $39.50 after costs")
    shoot(page, "orders-trades")

    page.get_by_role("button", name="Show 2 more").click()
    pw.expect(rows).to_have_count(14)
    pw.expect(rows.nth(12).get_by_role("button")).to_be_focused()

    toggle = rows.first.get_by_role("button")
    toggle.press("Enter")
    pw.expect(toggle).to_have_attribute("aria-expanded", "true")
    pw.expect(toggle).to_be_focused()
    story = page.locator("#tab-body .detail-row")
    for text in ("Why it sold short", "Entry 0 <b>on record</b>", "close > sma(close, 20)", "Why it bought back", "$1.50 in fees, about $2.25 in spread and slippage.",
                 "$3.00 of dividends owed to the lender", "averaged +0.40% per trade and won 54% of 41 trades"):
        pw.expect(story).to_contain_text(text)
    assert story.locator("[data-order]").count() == 2 and story.locator("[data-strat]").count() == 1

    trades.insert(0, trade(-1, "TSLA", 7))  # a trade closes while this one is being read
    page.evaluate("import('/static/pages/records.mjs').then((m) => m.renderTab({ quiet: true }))")
    pw.expect(rows).to_have_count(15)
    pw.expect(rows.first).to_contain_text("TSLA")
    pw.expect(story).to_contain_text("Entry 0")

    page.get_by_role("button", name="Losers 1").click()
    pw.expect(rows).to_have_count(1)
    page.get_by_role("button", name="All 15").click()
    page.locator("#tab-body").get_by_label("Symbol", exact=True).select_option("TSLA")
    page.get_by_label("Order of the list").select_option("gain")
    pw.expect(rows).to_have_count(2)
    pw.expect(rows.first).to_contain_text("$40.00")


def test_orders_and_fills_are_lists_whose_rows_open_the_order(desk):  # noqa: F811
    page, pw = desk
    page.goto("http://desk.test/#orders")
    pw.expect(page.locator("#tab-body")).to_contain_text("No closed trades yet", timeout=30000)
    for name in ("Fills", "Orders"):
        page.get_by_role("group", name="Show").get_by_role("button", name=name).click()
        row = page.locator("#tab-body tbody tr").first
        pw.expect(page.get_by_role("group", name="Show").get_by_role("button", name=name)).to_be_focused()
        pw.expect(page.get_by_role("table", name=name)).to_be_visible()
        pw.expect(row).to_contain_text("GMT+3")
    page.reload()  # the choice is for this visit, not stored
    pw.expect(page.locator("#tab-body")).to_contain_text("No closed trades yet", timeout=30000)
    page.get_by_role("group", name="Show").get_by_role("button", name="Orders").click()
    page.get_by_role("table", name="Orders").locator("tbody tr").first.locator("td").last.click()
    pw.expect(page.get_by_role("dialog")).to_contain_text("Order #")
