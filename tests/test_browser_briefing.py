"""The voice briefing in a real browser, with a stand-in for the speech engine so nothing is heard."""
import os
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient

SPEECH = """
window.spoken = []; window.queue = []; window.voices = [
  {name: 'Tolga', lang: 'tr-TR', localService: true, default: true}, {name: 'Zira', lang: 'en-US', localService: true, default: false}];
window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
Object.defineProperty(window, 'speechSynthesis', {value: {getVoices: () => window.voices, cancel() { window.queue = []; },
  speak(u) { if (u.text) window.queue.push(u); }}});
window.sayNext = () => { const u = window.queue.shift(); window.spoken.push([u.text, u.voice.name]); u.onstart(); return u; };
"""


@pytest.fixture()
def desk(env, monkeypatch):
    pw = pytest.importorskip("playwright.sync_api")
    import quantdesk.api.app as appmod
    from quantdesk.trading import mtm
    monkeypatch.setattr(appmod, "cfg", env)
    mtm.snapshot()
    client = TestClient(appmod.app)

    def serve(route):
        url = urlsplit(route.request.url)
        if url.hostname != "desk.test" or url.path == "/api/stream":
            return route.fulfill(status=204)
        response = client.get(url.path + ("?" + url.query if url.query else ""))
        route.fulfill(status=response.status_code, content_type=response.headers.get("content-type"), body=response.content)

    with pw.sync_playwright() as runtime:
        browser = runtime.chromium.launch(channel=os.getenv("QD_BROWSER_CHANNEL"))
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        page.route("**/*", serve)
        page.errors = []
        page.on("pageerror", lambda e: page.errors.append(str(e)))
        yield page, pw
        assert page.errors == []
        browser.close()


def test_briefing_reads_every_sentence_and_marks_the_current_one(desk):
    page, pw = desk
    page.add_init_script(SPEECH)
    page.goto("http://desk.test/")
    play = page.get_by_role("button", name="Play the voice briefing")
    play.focus()
    page.keyboard.press("Enter")
    stop = page.get_by_role("button", name="Stop the voice briefing")
    pw.expect(stop).to_be_focused()
    lines = page.locator("#briefing-text li")
    pw.expect(lines.first).to_contain_text("This is your QuantDesk briefing")
    page.wait_for_function("queue.length > 5")
    page.evaluate("window.last = sayNext()")
    pw.expect(lines.first).to_have_class("now")
    page.evaluate("window.last = sayNext()")
    pw.expect(page.locator("#briefing-text .now")).to_have_count(1)
    pw.expect(lines.nth(1)).to_have_class("now")
    for width in (1440, 390, 320):
        page.set_viewport_size({"width": width, "height": 800})
        assert page.evaluate("document.documentElement.scrollWidth") == width
        if os.getenv("QD_SHOT"):
            for theme in ("dark", "light"):
                page.evaluate("t => document.documentElement.setAttribute('data-theme', t)", theme)
                page.screenshot(path=str(Path(os.environ["QD_SHOT"]) / f"briefing-{width}-{theme}.png"))
    page.evaluate("while (queue.length) window.last = sayNext(); last.onend()")
    pw.expect(play).to_be_focused()
    pw.expect(page.locator("#briefing-text .now")).to_have_count(0)
    spoken = page.evaluate("spoken")
    assert [text for text, _ in spoken] == lines.all_text_contents() and {voice for _, voice in spoken} == {"Zira"}


def test_briefing_stops_on_request_and_when_leaving_the_overview(desk):
    page, pw = desk
    page.add_init_script(SPEECH)
    page.goto("http://desk.test/")
    play = page.get_by_role("button", name="Play the voice briefing")
    for leave in (lambda: page.get_by_role("button", name="Stop the voice briefing").click(), lambda: page.keyboard.press("j")):
        play.click()
        page.wait_for_function("queue.length > 5")
        leave()
        assert page.evaluate("queue.length") == 0
        page.keyboard.press("o")
        pw.expect(play).to_be_visible()


def test_an_online_voice_is_used_only_after_a_yes(desk):
    page, pw = desk
    page.add_init_script(SPEECH + "window.voices = [{name: 'Online', lang: 'en-US', localService: false, default: false}];")
    page.goto("http://desk.test/")
    play, ask = page.get_by_role("button", name="Play the voice briefing"), page.get_by_role("dialog")
    play.click()
    pw.expect(ask).to_contain_text("account value")
    assert page.evaluate("queue.length") == 0
    for width in (1440, 320):
        page.set_viewport_size({"width": width, "height": 800})
        assert page.evaluate("document.documentElement.scrollWidth") == width
        if os.getenv("QD_SHOT"):
            page.screenshot(path=str(Path(os.environ["QD_SHOT"]) / f"voice-ask-{width}.png"))
    page.keyboard.press("Escape")
    pw.expect(play).to_be_visible()
    pw.expect(page.locator("#briefing-text li").first).to_be_visible()  # no is fine: the text is there
    assert page.evaluate("queue.length") == 0
    play.click()
    ask.get_by_role("button", name="Read it aloud").click()
    page.wait_for_function("queue.length > 5")
    page.reload()
    play.click()
    page.wait_for_function("queue.length > 5")  # asked once per browser
    pw.expect(ask).to_have_count(0)


def test_a_late_answer_does_not_replace_the_text_being_read(desk):
    page, pw = desk
    page.add_init_script(SPEECH + """
        const real = window.fetch; window.held = [];
        window.fetch = (url, options) => !String(url).includes('/api/briefing') ? real(url, options) :
          new Promise((done) => held.push(async () => { done(await real(url, options)); }));""")
    page.goto("http://desk.test/")
    play = page.get_by_role("button", name="Play the voice briefing")
    play.click()
    page.get_by_role("button", name="Stop the voice briefing").click()
    play.click()
    page.evaluate("held[1]()")
    page.wait_for_function("queue.length > 5")
    page.evaluate("sayNext(); window.reading = document.querySelector('#briefing-text .now')")
    page.evaluate("held[0]()")
    page.wait_for_timeout(500)
    assert page.evaluate("reading.isConnected")
    pw.expect(page.locator("#briefing-text .now")).to_have_count(1)


@pytest.mark.parametrize("setup,note", [("window.voices = [window.voices[0]];", "no English voice"), (None, "cannot read aloud")])
def test_briefing_falls_back_to_text(desk, setup, note):
    page, pw = desk
    page.add_init_script(SPEECH + setup if setup else "delete Window.prototype.speechSynthesis; delete window.speechSynthesis;")
    page.goto("http://desk.test/")
    if setup:
        page.get_by_role("button", name="Play the voice briefing").click()
    else:
        pw.expect(page.locator("#briefing-play")).to_have_count(0)
        page.locator("#briefing-text summary").click()
    pw.expect(page.locator("#briefing-note")).to_contain_text(note)
    pw.expect(page.locator("#briefing-text li").first).to_contain_text("This is your QuantDesk briefing")
    page.locator("#briefing-heading").click()
    page.keyboard.press("j")
    pw.expect(page.locator("#journal")).to_be_focused()
