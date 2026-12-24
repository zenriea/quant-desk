"""Static UI contracts plus the dependency-free JavaScript display-model suite."""
from html.parser import HTMLParser
from pathlib import Path
import shutil
import subprocess

import pytest

ROOT = Path(__file__).resolve().parents[1]


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids = []
        self.targets = []
        self.tabs = []
        self.preloads = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if "id" in a:
            self.ids.append(a["id"])
        if tag == "a" and a.get("href", "").startswith("#"):
            self.targets.append(a["href"][1:])
        if a.get("rel") == "modulepreload":
            self.preloads.append(a["href"])
        if a.get("role") == "tab":
            self.tabs.append(a)


def test_workspace_has_unique_targets_and_preserves_accessible_record_tabs():
    page = Page()
    page.feed((ROOT / "web" / "index.html").read_text(encoding="utf-8"))
    assert len(page.ids) == len(set(page.ids))
    # in-page anchors resolve to an element, or to a records-tab route the app opens (#limits, #orders, ...)
    routes = {"research", "strategies", "graveyard", "orders", "market", "limits", "system"}
    assert all(target in page.ids or target in routes for target in page.targets)
    assert "limits" in page.targets
    assert {tab["data-tab"] for tab in page.tabs} == {"research", "strategies", "graveyard", "orders", "market", "limits", "system"}
    assert sum(tab.get("aria-selected") == "true" for tab in page.tabs) == 1
    assert all(tab["aria-controls"] == "tab-body" for tab in page.tabs)
    assert {"btn-pause", "btn-stop", "connection-alert", "desk-health", "equity-ranges", "feed", "ask-form"} <= set(page.ids)


def test_every_module_is_preloaded():
    """Without its preload, a module is only found once the file that imports it has arrived. The Christmas one waits until it is switched on."""
    page = Page()
    page.feed((ROOT / "web" / "index.html").read_text(encoding="utf-8"))
    assert sorted(page.preloads) == sorted(f"/static/{f.relative_to(ROOT / 'web').as_posix()}" for f in (ROOT / "web").rglob("*.mjs")
                                          if "i18n" not in f.parts and f.name != "holiday.mjs")  # theme.js preloads the one language in use


def test_display_models():
    node = shutil.which("node")
    if node is None:
        windows_node = Path("C:/Program Files/nodejs/node.exe")
        if windows_node.exists():
            node = str(windows_node)
    if node is None:
        pytest.skip("Node.js is required for the UI display-model tests")
    result = subprocess.run([node, "--test", *map(str, sorted((ROOT / "tests").glob("*.test.mjs")))],
                            cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=30)
    assert result.returncode == 0, result.stdout + result.stderr
