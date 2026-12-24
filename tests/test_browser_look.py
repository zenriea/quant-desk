"""The appearance menu: language, corners and Christmas are choices that last, and each one can be taken back."""
from test_browser_quick_fixes import desk  # noqa: F401  (fixture)

HOME = "http://desk.test/"


def choose(page, name, value):
    page.click("#btn-look")
    page.locator(f'#look label:has([name="look-{name}"][value="{value}"])').click()


def test_corners_and_christmas_last_until_they_are_switched_off(desk):  # noqa: F811
    page, pw = desk
    fetched = []
    page.on("request", lambda r: fetched.append(r.url.rpartition("/")[2]))
    html, card = page.locator("html"), page.locator(".card:visible").first
    corner = lambda: card.evaluate("(el) => [getComputedStyle(el).borderTopLeftRadius, getComputedStyle(el).clipPath.slice(0, 7)]")  # noqa: E731
    snow = lambda: page.evaluate("getComputedStyle(document.body, '::before').content")  # noqa: E731
    page.goto(HOME)
    pw.expect(card).to_be_visible(timeout=30000)
    assert corner() == ["0px", "polygon"] and snow() == "none"
    choose(page, "corners", "round")
    assert corner() == ["12px", "none"]
    page.keyboard.press("Escape")
    assert "holiday.mjs" not in fetched  # nobody downloads the snow without asking for it
    choose(page, "holiday", "on")
    pw.expect(html).to_have_attribute("data-holiday", "on")
    assert snow() == '""'
    page.reload()
    pw.expect(card).to_be_visible(timeout=30000)
    assert corner() == ["12px", "none"] and snow() == '""' and "holiday.mjs" in fetched
    # A flake beside a number would read as a decimal point, so whatever holds one covers the snow.
    assert page.evaluate("""() => [...document.querySelectorAll("#dashboard > .col > *")].filter((el) => /\\d/.test(el.innerText) && !el.matches(".page-h")
      && getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)").map((el) => el.id || el.className)""") == []
    page.emulate_media(reduced_motion="reduce")
    assert page.evaluate("getComputedStyle(document.body, '::before').display") == "none"
    choose(page, "holiday", "off")
    page.keyboard.press("Escape")
    choose(page, "corners", "square")
    page.reload()
    pw.expect(card).to_be_visible(timeout=30000)
    assert corner() == ["0px", "polygon"] and snow() == "none" and html.get_attribute("data-holiday") is None


def test_turkish_is_kept_and_english_comes_back(desk):  # noqa: F811
    page, pw = desk
    page.goto(HOME)
    menu = page.locator("#rooms")
    pw.expect(menu).to_contain_text("Scoreboard", timeout=30000)
    choose(page, "lang", "tr")
    pw.expect(page.locator("html")).to_have_attribute("lang", "tr", timeout=30000)
    pw.expect(menu).to_contain_text("Lobi", timeout=30000)
    page.reload()
    pw.expect(menu).to_contain_text("Lobi", timeout=30000)
    pw.expect(menu).not_to_contain_text("Scoreboard")
    page.goto(HOME + "#limits")
    # Decimal commas are read and written the Turkish way, and the stored number stays the same.
    loss = page.locator('[data-k="daily_loss_limit_pct"]')
    pw.expect(loss).to_have_value("2,5", timeout=30000)
    choose(page, "lang", "en")
    pw.expect(page.locator("html")).to_have_attribute("lang", "en", timeout=30000)
    pw.expect(loss).to_have_value("2.5", timeout=30000)
