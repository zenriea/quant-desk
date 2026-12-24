"""The candle chart with trade markers, and the chart in the experiment drawer, really draw."""
import json

from quantdesk import db
from quantdesk.trading import mtm
from test_browser_quick_fixes import desk  # noqa: F401
from test_browser_screens import shoot
from test_probes import _experiment

T0 = 1_780_000_200
BARS = [{"time": T0 + i * 900, "open": 100 + i % 7, "high": 103 + i % 7, "low": 98 + i % 7, "close": 101 + i % 5} for i in range(60)]
FILLS = [{"ts": T0 + 10 * 900 + 60, "side": "buy", "qty": 5}, {"ts": T0 + 40 * 900 + 60, "side": "sell", "qty": 5}]

# Pixels in one of the two trade-marker colours, anywhere on the chart's canvases.
MARKER_PIXELS = """() => {
  const probe = Object.assign(document.createElement("canvas"), {width: 1, height: 1}).getContext("2d");
  const rgb = (name) => { probe.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(name); probe.fillRect(0, 0, 1, 1); return [...probe.getImageData(0, 0, 1, 1).data]; };
  const wanted = ["--series-1", "--series-2"].map(rgb), found = [0, 0];
  for (const c of document.querySelectorAll("#px-chart canvas")) {
    if (!c.width || !c.height) continue;
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < d.length; i += 4) wanted.forEach((w, k) => { if (d[i + 3] === 255 && d[i] === w[0] && d[i + 1] === w[1] && d[i + 2] === w[2]) found[k]++; });
  }
  return found;
}"""


def _json(route, body):
    route.fulfill(content_type="application/json", body=json.dumps(body))


def test_candles_show_the_trades(desk):  # noqa: F811
    page, pw = desk
    mtm.snapshot()
    page.route("**/api/candles?*", lambda r: _json(r, {"bars": BARS, "quote": None}))
    page.route("**/api/fills?symbol=*", lambda r: _json(r, FILLS))
    page.goto("http://desk.test/#market")
    pw.expect(page.locator("#quote")).to_have_text("no live quote", timeout=30000)  # written after the chart is drawn
    page.wait_for_timeout(300)
    bought, sold = page.evaluate(MARKER_PIXELS)
    shoot(page, "market-candles")
    assert bought > 20 and sold > 20


def test_experiment_drawer_draws_both_lines(desk):  # noqa: F811
    page, pw = desk
    mtm.snapshot()
    e = _experiment(ret=.012, failed=("deflated_psr",), venue="NASDAQ")
    line = {"ts": [b["time"] for b in BARS], "v": [1 + i / 1000 for i in range(60)]}
    db.ex("UPDATE experiments SET equity_curve=? WHERE id=?", (json.dumps({"test": line, "test_benchmark": line}), e))
    page.goto(f"http://desk.test/#experiment-{e}")
    page.locator("#test-details > summary").click(timeout=30000)
    pw.expect(page.locator("#exp-chart canvas").first).to_be_visible()
    page.locator("#exp-chart").scroll_into_view_if_needed()
    box = page.locator("#exp-chart").bounding_box()
    page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    pw.expect(page.locator("#exp-tip")).to_contain_text("benchmark 1.0")
    shoot(page, "experiment-chart")


def test_bitcoin_is_off_the_account_chart_until_asked_for(desk):  # noqa: F811
    page, pw = desk
    rows = [{"ts": T0 + i * 900, "equity": 100_000 + i, "benchmark_equity": 100_000 - i, "crypto_benchmark_equity": 100_000 + 200 * i} for i in range(60)]
    page.route("**/api/equity", lambda r: _json(r, rows))
    page.goto("http://desk.test/#performance")
    legend, toggle = page.locator("#equity-legend"), page.locator("#btc-toggle")
    pw.expect(legend).to_contain_text("Account (net of costs)", timeout=30000)
    pw.expect(legend).not_to_contain_text("BTC-USD")
    shoot(page, "account-without-bitcoin")
    toggle.click()
    pw.expect(legend).to_contain_text("BTC-USD buy & hold")
    shoot(page, "account-with-bitcoin")
    page.reload()
    pw.expect(toggle).to_have_text("Hide Bitcoin", timeout=30000)  # the choice is remembered
    toggle.click()
    pw.expect(legend).not_to_contain_text("BTC-USD")


def test_close_trades_share_one_label(desk):  # noqa: F811
    page, pw = desk
    mtm.snapshot()
    page.route("**/api/candles?*", lambda r: _json(r, {"bars": BARS, "quote": None}))
    page.route("**/api/fills?symbol=*", lambda r: _json(r, [{"ts": T0 + i * 900 + 60, "side": "buy", "qty": q} for i, q in ((30, 24.566), (31, 29.65))]))
    page.goto("http://desk.test/#market")
    pw.expect(page.locator("#quote")).to_have_text("no live quote", timeout=30000)
    page.wait_for_timeout(300)
    shoot(page, "market-close-trades")
    assert page.evaluate(MARKER_PIXELS)[0] > 20
