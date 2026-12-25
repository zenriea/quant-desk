"""Every page at four widths in both themes, on a desk with ten positions: nothing overflows and all text is readable.

Set QD_SHOTS to a folder to keep the full-page screenshots. They are for people to look at: fonts render
differently on every system, so comparing pixels would fail for reasons that are not bugs."""
import json
import os
import pathlib

import pytest

from conftest import put_quote
from test_browser_quick_fixes import desk  # noqa: F401
from test_probes import _experiment

PAGES = ("overview", "pipeline", "performance", "research", "strategies", "graveyard", "orders", "market", "time",
         "floor", "journal", "limits", "system")
SIZES = ((390, 844), (1024, 768), (1440, 900), (1920, 1080))

# WCAG AA for visible text: 4.5:1, or 3:1 when large. A canvas blends translucent layers the way the page does.
LOW_CONTRAST = """() => {
  const ctx = Object.assign(document.createElement("canvas"), {width: 1, height: 1}).getContext("2d", {willReadFrequently: true});
  const paint = (layers) => { ctx.globalAlpha = 1; ctx.clearRect(0, 0, 1, 1); for (const [color, alpha] of layers) { ctx.globalAlpha = alpha; ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); }
    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const light = (rgb) => { const [r, g, b] = rgb.map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
  const found = new Map();
  for (const el of document.querySelectorAll("body *")) {
    if (el.closest("svg, script, [disabled], [aria-disabled=true], option") || !el.checkVisibility({opacityProperty: true, visibilityProperty: true})) continue;
    const text = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.data.trim()).join(" ").trim();
    if (!text || !el.getClientRects().length) continue;
    const chain = []; for (let e = el; e; e = e.parentElement) chain.unshift(getComputedStyle(e));
    const back = chain.map(s => [s.backgroundColor, 1]), style = chain.at(-1), alpha = chain.reduce((a, s) => a * s.opacity, 1);
    const [a, b] = [light(paint([...back, [style.color, alpha]])), light(paint(back))].sort((x, y) => y - x), ratio = (a + .05) / (b + .05);
    const size = parseFloat(style.fontSize), need = size >= 24 || size >= 18.66 && style.fontWeight >= 700 ? 3 : 4.5;
    if (ratio < need - .005) found.set(`${el.tagName.toLowerCase()}.${[...el.classList].join(".")} "${text.slice(0, 30)}"`, +ratio.toFixed(2));
  }
  return [...found];
}"""


def shoot(page, name):
    if os.getenv("QD_SHOTS"):
        folder = pathlib.Path(os.environ["QD_SHOTS"])
        folder.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=folder / f"{name}.png", full_page=True)


# $("#id") answers with the first of two, so the second stays empty without any error.
TWICE = """() => { const ids = [...document.querySelectorAll("[id]")].map((el) => el.id); return [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))]; }"""
HIDDEN_STATUS = "(el) => el.scrollWidth - el.clientWidth"


def problems(page, name):
    wide = page.evaluate("document.documentElement.scrollWidth - innerWidth")
    under = page.locator("#statusbar").evaluate(HIDDEN_STATUS)
    return ([f"{name}: {wide}px wider than the screen"] if wide > 0 else []) + ([f"{name}: {under}px of the status texts lie under the buttons"] if under > 1 else []) + \
        [f"{name}: two elements have the id {i}" for i in page.evaluate(TWICE)] + [f"{name}: {what} has contrast {ratio}" for what, ratio in page.evaluate(LOW_CONTRAST)]


@pytest.mark.parametrize("theme", ("dark", "light"))
def test_every_page_fits_and_reads(desk, theme):  # noqa: F811
    page, pw = desk
    from quantdesk import clock, db
    from quantdesk.agent import journal
    from quantdesk.trading import mtm
    now = clock.now()
    for missed in (("deflated_psr",), ("deflated_psr", "test_sharpe")):
        _experiment(ret=.012, failed=missed, venue="NASDAQ")
    for hours in range(48, -1, -4):
        clock.set_fixed(now - hours * 3600)
        for i, row in enumerate(db.q("SELECT DISTINCT symbol FROM orders")):
            price = 157.4 + (hours * 7 % 11 - 5) * (.3 if i % 2 else -.2)
            put_quote(row["symbol"], price - .01, price + .01)
        mtm.snapshot()
    for kind in ("data", "decision", "fill", "hypothesis", "intent", "observation", "order", "research", "review", "risk", "system", "test"):
        journal.write(kind, f"A {kind} entry", "Breadth was flat.", author="rules")
    db.ex("INSERT INTO llm_calls(ts, purpose, model, status, input_tokens, output_tokens, cost_usd) VALUES(?,'hypothesis','a-provider/a-model-with-a-long-name','ok',12000,900,.004)", (now,))
    page.add_init_script(f"localStorage.setItem('qd-theme', '{theme}'); localStorage.setItem('qd-journal-section', '')")  # '' shows every kind
    page.goto("http://desk.test/")
    pw.expect(page.locator("#positions [data-pos]")).to_have_count(10, timeout=30000)
    pw.expect(page.locator("html")).to_have_attribute("data-theme", theme)
    page.add_style_tag(content="* { transition: none !important; animation: none !important; }")
    bad = []
    for name in PAGES:
        page.evaluate("hash => { location.hash = hash; }", "" if name == "overview" else name)
        pw.expect(page.locator(f'.nav-item.active[data-nav="{name}"], .nav-item[aria-current][data-nav="{name}"]')).to_have_count(1)
        page.wait_for_load_state("networkidle")
        pw.expect(page.locator("[aria-busy=true]")).to_have_count(0)  # the time machine dims itself while it loads
        for width, height in SIZES:
            page.set_viewport_size({"width": width, "height": height})
            shoot(page, f"{name}-{width}-{theme}")
            bad += problems(page, f"{name} at {width}")
    for name in ("strategy-1", "strategy-4", "experiment-1"):
        page.evaluate("hash => { location.hash = hash; }", name)
        pw.expect(page.get_by_role("dialog")).to_be_visible()
        page.wait_for_load_state("networkidle")
        for width, height in (SIZES[0], SIZES[2]):
            page.set_viewport_size({"width": width, "height": height})
            shoot(page, f"{name}-{width}-{theme}")
            bad += problems(page, f"{name} at {width}")
    assert not bad, "\n".join(dict.fromkeys(bad))


@pytest.mark.parametrize("theme", ("dark", "light"))
def test_sign_in_page_says_what_this_is(desk, theme):  # noqa: F811
    page, pw = desk
    page.route("**/api/session", lambda r: r.fulfill(content_type="application/json", body=json.dumps({"authenticated": False, "password_required": True})))
    page.add_init_script(f"localStorage.setItem('qd-theme', '{theme}')")
    page.goto("http://desk.test/")
    about = page.get_by_role("region", name="An AI looks for trading ideas")
    pw.expect(about).to_contain_text("Nothing here reaches a broker")
    pw.expect(about.get_by_role("link")).to_have_attribute("href", "https://github.com/zenriea/quant-desk")
    bad = []
    for width, height in SIZES:
        page.set_viewport_size({"width": width, "height": height})
        pw.expect(page.get_by_role("button", name="Sign in")).to_be_in_viewport()
        shoot(page, f"login-{width}-{theme}")
        bad += problems(page, f"login at {width}")
    assert not bad, "\n".join(bad)
