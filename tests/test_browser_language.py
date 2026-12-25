"""In Turkish, nothing of the interface stays English. Records keep the language they were written in, so an English text
is only right when the server sent it as a record."""
import pytest

from test_browser_quick_fixes import desk  # noqa: F401  (fixture)
from test_browser_screens import PAGES
from test_probes import _experiment

# Remembers every string the API answered with.
LISTEN = """(() => {
  const real = window.fetch, strings = window.fromServer = new Set();
  const keep = (v) => typeof v === "string" ? strings.add(v.replace(/\\s+/g, " ")) : v && typeof v === "object" ? Object.values(v).forEach(keep) : 0;
  window.fetch = async (...args) => { const r = await real(...args); r.clone().json().then(keep, () => {}); return r; };
})()"""

# Words an English sentence hardly does without and Turkish does not have.
ENGLISH = r"(?<!\p{L})(the|and|are|with|for|from|this|that|was|were|by|your|you|than|each|when|what|which|have|it|its|been|shows?|open|only)(?!\p{L})"
RECORDED = "Sized by|with thr"  # an order's recorded reason, which the page words a little more readably
LEFT = """async ([english, recorded]) => {
  const { default: words } = await import("/static/i18n/tr.mjs"), looks = new RegExp(english, "iu"), kept = new RegExp(recorded), records = [...window.fromServer].join("\\n"), left = new Set();
  const look = (text, where) => {
    text = text.replace(/\\s+/g, " ").trim();
    if (Object.hasOwn(words, text) ? words[text] !== text && !window.fromServer.has(text) : looks.test(text) && !kept.test(text) && !records.includes(text)) left.add(`${where}: ${text.slice(0, 120)}`);
  };
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) { const el = walk.currentNode.parentElement; if (!el.closest("script, [lang]:not(html)") && el.getClientRects().length) look(walk.currentNode.data, el.tagName); }
  for (const name of ["title", "aria-label", "placeholder"]) for (const el of document.querySelectorAll(`[${name}]`)) if (el.getClientRects().length) look(el.getAttribute(name), name);
  return [...left];
}"""


def test_no_page_keeps_english_in_turkish(desk):  # noqa: F811
    page, pw = desk
    for missed in (("deflated_psr",), ("deflated_psr", "test_sharpe")):
        _experiment(ret=.012, failed=missed, venue="NASDAQ")
    page.add_init_script(LISTEN)
    page.add_init_script("localStorage.setItem('qd-lang', 'tr'); localStorage.setItem('qd-journal-section', '')")
    page.goto("http://desk.test/")
    pw.expect(page.locator("#positions [data-pos]")).not_to_have_count(0, timeout=30000)
    left = []
    for name in (*PAGES, "strategy-1", "strategy-4", "experiment-1", "order-1"):
        page.evaluate("hash => { location.hash = hash; }", "" if name == "overview" else name)
        if "-" in name:
            pw.expect(page.get_by_role("dialog")).to_be_visible()
        page.wait_for_load_state("networkidle")
        pw.expect(page.locator("[aria-busy=true]")).to_have_count(0)
        page.evaluate("document.querySelectorAll('details').forEach((d) => { d.open = true; })")
        page.wait_for_load_state("networkidle")
        left += [f"{name}: {x}" for x in page.evaluate(LEFT, [ENGLISH, RECORDED])]
    assert not left, "\n".join(left)


def test_why_an_order_was_stopped_is_told_in_turkish(desk):  # noqa: F811
    from quantdesk import clock, db

    page, pw = desk
    checks = [{"check": "market_open", "pass": False, "detail": "venue closed"}, {"check": "daily_loss", "pass": True, "detail": "off"}]
    oid = db.ex("INSERT INTO orders(client_order_id, strategy_id, symbol, venue, side, qty, status, reason, rationale, origin, created_at, status_note, risk_check) "
                "VALUES('late',1,'NVDA','NASDAQ','buy',5,'rejected','entry','t','agent',?,'NASDAQ is closed',?)",
                (clock.now(), db.dumps({"approved": False, "qty": 0, "checks": checks, "reason": "NASDAQ is closed", "resized": False})))
    page.add_init_script("localStorage.setItem('qd-lang', 'tr')")
    page.goto("http://desk.test/#orders")
    page.locator("#tab-body").get_by_role("button", name="Emirler").click(timeout=30000)
    pw.expect(page.locator(f"tr[data-order='{oid}']")).to_contain_text("NASDAQ kapalı")
    page.locator(f"td a[data-order='{oid}']").first.click()
    record = page.get_by_role("dialog")
    pw.expect(record.locator(".gate.fail")).to_have_text("Piyasa açık piyasa kapalı")
    pw.expect(record.locator(".gate.pass b")).to_have_text("Günlük zarar", use_inner_text=False)


@pytest.mark.parametrize("lang, status", [("tr", "loaded"), ("en", "unloaded")])
def test_the_letters_of_turkish_come_from_the_same_font_and_cost_english_nothing(desk, lang, status):  # noqa: F811
    page, pw = desk
    page.add_init_script(f"localStorage.setItem('qd-lang', '{lang}')")
    page.goto("http://desk.test/")
    pw.expect(page.locator("#positions [data-pos]")).to_have_count(10, timeout=30000)
    faces = page.evaluate("""async () => { await document.fonts.ready; return [...document.fonts].filter((f) => f.family.includes("Atkinson")).map((f) => [f.unicodeRange.includes("U+100"), f.status]); }""")
    assert sorted(faces) == [[False, "loaded"], [True, status]]
