"""Static UI contracts plus the dependency-free JavaScript display-model suite."""
import ast
from html.parser import HTMLParser
from pathlib import Path
import re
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
    """Without its preload, a module is only found once the file that imports it has arrived. The Christmas one waits until it is switched on, the search until it is opened."""
    page = Page()
    page.feed((ROOT / "web" / "index.html").read_text(encoding="utf-8"))
    assert sorted(page.preloads) == sorted(f"/static/{f.relative_to(ROOT / 'web').as_posix()}" for f in (ROOT / "web").rglob("*.mjs")
                                          if "i18n" not in f.parts and f.name not in {"holiday.mjs", "search.mjs", "search-model.mjs"})  # theme.js preloads the one language in use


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


def test_every_api_error_has_a_turkish_text():
    """The interface shows these as they come. The ones named here only ever reach someone calling the API by hand."""
    by_hand = {"login required", "missing X-QD header", "cross-origin writes are not allowed", "body must map settings groups to objects",
               "use /api/control for pause/stop", "unknown action"}
    server = (ROOT / "web" / "i18n" / "tr" / "server.mjs").read_text(encoding="utf-8")
    shapes = [re.compile(re.sub(r"\\\{\w+\\\}", ".+", re.escape(key))) for key in re.findall(r'^\s*"((?:[^"\\]|\\.)*)":', server, re.M)]
    messages = set()
    for path in (ROOT / "quantdesk").rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Call) and getattr(node.func, "id", "") == "HTTPException":
                for text in [*node.args[1:], *(k.value for k in node.keywords if k.arg == "detail")]:
                    for part in (text.body, text.orelse) if isinstance(text, ast.IfExp) else (text,):
                        if isinstance(part, ast.Constant):
                            messages.add(part.value)
                        elif isinstance(part, ast.JoinedStr):
                            messages.add("".join(v.value if isinstance(v, ast.Constant) else "X" for v in part.values))
    assert len(messages) > 15
    # Why a gate exists, what limits an experiment's data and what became of an order: fixed sentences inside a record.
    written = {"gates.py": ("_g",), "experiment.py": ("notes.append",), "risk.py": ("reject",), "execution.py": ("oms.close_order",), "oms.py": ("close_order",)}
    for path in (ROOT / "quantdesk").rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Call) and node.args and ast.unparse(node.func) in written.get(path.name, ()):
                text = node.args[-1]
                if isinstance(text, ast.Constant):
                    messages.add(text.value)
                elif isinstance(text, ast.JoinedStr):
                    messages.add("".join(v.value if isinstance(v, ast.Constant) else "X" for v in text.values))
    # The page shows the name of a risk check with a capital first letter when it has several words.
    names = re.findall(r'note\("([a-z_]+)"', (ROOT / "quantdesk" / "trading" / "risk.py").read_text(encoding="utf-8"))
    messages |= {name.replace("_", " ").capitalize() if "_" in name else name for name in names} - {"Emergency stop"}  # the button has it
    assert "Market open" in messages and "drawdown" in messages
    assert "Must survive doubled fees, spread and impact." in messages and "daily loss limit reached: no new risk today" in messages
    assert sorted(m for m in messages - by_hand if not any(shape.fullmatch(m) for shape in shapes)) == []
