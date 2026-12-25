// QuantDesk UI. Vanilla JS modules: core/, components/ and one file per page. This file is the entry and nothing imports it.
import { $, isOperator } from "./core/state.mjs";
import { t, translatePage } from "./core/i18n.mjs";
import { esc } from "./core/format.mjs";
import { goTo, operatorTab } from "./core/nav.mjs";
import { boot } from "./core/boot.mjs";
import { closeDrawer } from "./components/drawer.mjs";
import { fail } from "./components/ui.mjs";
import "./components/look.mjs";
import "./pages/journal.mjs";
import "./pages/controls.mjs";
import "./pages/login.mjs";
import "./pages/topbar.mjs";
import "./pages/overview.mjs";
import "./pages/equity.mjs";
import "./pages/pipeline.mjs";
import "./pages/floor.mjs";
import { ROOM_RULES } from "./pages/house.mjs";
import "./pages/time.mjs";
import "./pages/positions.mjs";
import "./pages/records.mjs";
import "./pages/research.mjs";
import "./pages/strategies.mjs";
import "./pages/graveyard.mjs";
import "./pages/orders.mjs";
import "./pages/market.mjs";
import "./pages/system.mjs";
import "./pages/details.mjs";
import { openAsk } from "./pages/ask.mjs";

// Strips that scroll sideways on phones show a fade on the side that has more items.
function edgeCue(el) {
  if (!el) return;
  const update = () => {
    el.classList.toggle("more-left", el.scrollLeft > 4);
    el.classList.toggle("more-right", el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  };
  el.addEventListener("scroll", update, { passive: true });
  window.addEventListener("resize", update);
  update();
}
edgeCue($("#tabs"));
// The building and page jumps line up under the top bar, whose height changes with its content and the viewport.
new ResizeObserver(([e]) => document.documentElement.style.setProperty("--topbar-h", `${Math.round(e.target.getBoundingClientRect().height)}px`))
  .observe($(".topbar"));
// Shortcuts navigate or change presentation only. Desk controls are explicit buttons.
const TAB_KEYS = ["research", "strategies", "graveyard", "orders", "market", "limits", "system"];
const SEARCH_KEY = /Mac|iP/.test(navigator.platform) ? "⌘ K" : t("Ctrl K");
const shortcutList = () => [
  [SEARCH_KEY, t("Search everything")], ["?", t("Show this list")], ["/", isOperator() ? t("Ask the desk") : null], ["O", t("Lobby")], ["P", t("Scoreboard")], ["J", t("Journal")], ["F", t("Trading floor")],
  [`1–${isOperator() ? 7 : 5}`, `${t("Views:")} ${TAB_KEYS.filter((k) => !operatorTab(k) || isOperator()).map((k) => $(`#tabs [data-tab="${k}"]`).textContent).join(", ")}`],
  ["T", t("Switch between day and night")], ["Esc", t("Close a drawer or dialog")],
].filter(([, what]) => what);
function infoDialog(name, title, html) {
  if ($(`.confirm-dialog.${name}`)) return;
  const d = document.createElement("dialog");
  d.className = `confirm-dialog ${name}`;
  d.setAttribute("aria-labelledby", `${name}-title`);
  d.innerHTML = `<form method="dialog"><h2 id="${name}-title">${title}</h2>${html}
    <div class="confirm-actions"><button class="btn" value="cancel">${t("Close")}</button></div></form>`;
  d.addEventListener("close", () => d.remove());
  document.body.appendChild(d); d.showModal(); d.querySelector("button").focus();
}
const showShortcuts = () => infoDialog("keys", t("Keyboard shortcuts"), `<dl class="key-list">${shortcutList().map(([k, what]) =>
  `<div><dt><kbd>${esc(k)}</kbd></dt><dd>${esc(what)}</dd></div>`).join("")}</dl>
  ${isOperator() ? `<p class="muted key-note">${t("Use the top-bar buttons to pause, resume or open the Emergency stop confirmation. None has a keyboard shortcut.")}</p>` : ""}`);
$("#btn-keys").addEventListener("click", showShortcuts);
$("#btn-house").addEventListener("click", () => infoDialog("glossary", t("What the rooms show"), `<p>${t("The building is drawn from the desk's own records. It decides nothing.")}</p>
  <dl tabindex="0">${ROOM_RULES.map(([room, what]) => `<dt>${esc(room)}</dt><dd>${esc(what)}</dd>`).join("")}</dl>`));
$("#btn-about").addEventListener("click", () => infoDialog("about", t("About QuantDesk"), `
  <p>${t("QuantDesk is a paper-trading desk run by an AI analyst. The analyst proposes strategy ideas, and fixed statistical gates backtest them on data the idea never saw. Ideas that pass every check trade with virtual money. Some that miss run as small trials, called probes.")}</p>
  <p>${t("Every trade is simulated. No real money is involved, and nothing here is investment advice.")}</p>
  <p><a href="https://github.com/zenriea/quant-desk" target="_blank" rel="noopener noreferrer">${t("Source code on GitHub")}</a></p>`));
const GLOSSARY = [
  [t("Sealed test"), t("Historical data held back until this experiment’s rules and settings are fixed. Earlier experiments may have tested overlapping dates.")],
  [t("Gates"), t("Checks an idea must pass before it qualifies for a regular paper allocation.")],
  [t("Probe"), t("A small forward paper test. Starting one does not mean an idea passed its gates or has a proven edge.")],
  [t("Forward paper result"), t("What frozen rules did on market data that arrived after they were approved. Every fill is simulated.")],
  [t("Sharpe and PSR"), t("Sharpe compares return with variability. Probabilistic Sharpe (PSR) estimates how likely Sharpe is to exceed a reference level; deflated PSR also discounts the effect of trying multiple ideas.")],
  [t("Similar settings"), t("Checks whether small changes to an idea’s settings still yield positive results.")],
  [t("Causal DSL"), t("A restricted language for trading rules that can only use information available at the time of a decision.")],
  [t("Exposure"), t("The share of the account that is invested. The rest is cash.")],
  [t("Basis point (bp)"), t("One hundredth of a percent. 10 bp on a $1,000 order is $1.")],
];
function showGlossary(term) {
  infoDialog("glossary", t("Glossary"), `<dl tabindex="0">${GLOSSARY.map(([name, what]) => `<dt>${name}</dt><dd>${what}</dd>`).join("")}</dl>`);
  [...document.querySelectorAll(".glossary dt")].find((dt) => dt.textContent === term)?.scrollIntoView({ block: "center" });
}
document.addEventListener("click", (e) => { if (e.target.closest("[data-glossary]")) showGlossary(); });
// Few visits need the search, so its code arrives when it is asked for.
const toggleSearch = () => import("./pages/search.mjs").then((search) => search.toggleSearch({ glossary: GLOSSARY, showGlossary, showShortcuts })).catch(fail);
$("#btn-search kbd").textContent = SEARCH_KEY;
$("#btn-search").addEventListener("click", toggleSearch);
document.addEventListener("keydown", (e) => {
  // Also while typing, and over an open record; the browser would jump to its own address bar.
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (!e.repeat && !$("#app").classList.contains("hidden") && !document.querySelector("dialog[open]:not(.search-dialog)")) toggleSearch();
    return;
  }
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || $("#app").classList.contains("hidden")) return;
  const at = e.target;
  if (at.closest?.("input, textarea, select, [contenteditable='true']") || document.querySelector("dialog[open]") || closeDrawer) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const tabs = TAB_KEYS.filter((x) => !operatorTab(x) || isOperator());
  if (k === "?") showShortcuts();
  else if (k === "/" && isOperator()) { goTo("journal"); openAsk(); }
  else if (k === "o") goTo("overview");
  else if (k === "p") goTo("performance");
  else if (k === "j") goTo("journal");
  else if (k === "f") goTo("floor");
  else if (/^[1-7]$/.test(k) && tabs[+k - 1]) goTo(tabs[+k - 1]);
  else if (k === "t") $("#btn-theme").click();
  else return;
  e.preventDefault();
});

translatePage();
boot();
