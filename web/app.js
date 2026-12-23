// QuantDesk UI. Vanilla JS modules: core/, components/ and one file per page. This file is the entry and nothing imports it.
import { $, isOperator } from "./core/state.mjs";
import { esc } from "./core/format.mjs";
import { goTo, operatorTab } from "./core/nav.mjs";
import { boot } from "./core/boot.mjs";
import { closeDrawer } from "./components/drawer.mjs";
import "./pages/journal.mjs";
import "./pages/controls.mjs";
import "./pages/login.mjs";
import "./pages/topbar.mjs";
import "./pages/overview.mjs";
import "./pages/equity.mjs";
import "./pages/pipeline.mjs";
import "./pages/floor.mjs";
import "./pages/briefing.mjs";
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
import "./pages/ask.mjs";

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
// Move the same status elements, so reading and focus order match the phone layout.
const phone = matchMedia("(max-width: 640px)");
const statusPanels = [$("#statusbar"), $("#alerts"), $("#connection-alert")];
function placeStatusPanels() {
  const active = document.activeElement;
  (phone.matches ? $("#checkin") : $(".topbar")).after(...statusPanels);
  if (statusPanels.some((panel) => panel.contains(active))) active.focus({ preventScroll: true });
}
phone.addEventListener("change", placeStatusPanels);
placeStatusPanels();
// The journal pane sticks flush under the top bar, whose height changes with its content and the viewport.
new ResizeObserver(([e]) => document.documentElement.style.setProperty("--topbar-h", `${Math.round(e.target.getBoundingClientRect().height)}px`))
  .observe($(".topbar"));
// Figures inside prose (counts, money, times, percentages) render in the mono face; words stay in the UI face.
// Tokens touching a slash ("24/7") are names, not measurements, and stay in the UI face.
const FIGURE = /(^|[\s(·,:])([−+-]?[#$]?\d[\d,.:]*(?:%| ?bp|[hmsd×])?)(?=$|[\s),·;.:]|,\s)/g;
const SKIP = "code, pre, script, style, svg, input, textarea, select, .num, .badge, .kpi .value, .funnel-n, .entry-title, .verdict, h2, h3, h4";
function monoFigures(root) {
  if (!root || root.nodeType !== 1 || root.closest?.(SKIP)) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) =>
    !/\d/.test(n.nodeValue) || n.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
  const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const html = esc(n.nodeValue).replace(FIGURE, (m, lead, fig) => `${lead}<span class="num">${fig}</span>`);
    if (html === esc(n.nodeValue)) continue;
    const span = document.createElement("span"); span.innerHTML = html; n.replaceWith(...span.childNodes);
  }
}
new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach((n) => monoFigures(n.nodeType === 3 ? n.parentElement : n))))
  .observe(document.body, { childList: true, subtree: true });

// Shortcuts navigate or change presentation only. Desk controls are explicit buttons.
const TAB_KEYS = ["research", "strategies", "graveyard", "orders", "market", "limits", "system"];
const shortcutList = () => [
  ["?", "Show this list"], ["/", isOperator() ? "Ask the desk" : null], ["O", "Overview"], ["P", "Performance"], ["J", "Analyst journal"], ["F", "Trading floor"],
  [`1–${isOperator() ? 7 : 5}`, `Views: ${TAB_KEYS.filter((k) => !operatorTab(k) || isOperator()).map((k) => $(`#tabs [data-tab="${k}"]`).textContent).join(", ")}`],
  ["T", "Switch light / dark theme"], ["Esc", "Close a drawer or dialog"],
].filter(([, what]) => what);
function infoDialog(name, title, html) {
  if ($(`.confirm-dialog.${name}`)) return;
  const d = document.createElement("dialog");
  d.className = `confirm-dialog ${name}`;
  d.setAttribute("aria-labelledby", `${name}-title`);
  d.innerHTML = `<form method="dialog"><h2 id="${name}-title">${title}</h2>${html}
    <div class="confirm-actions"><button class="btn" value="cancel">Close</button></div></form>`;
  d.addEventListener("close", () => d.remove());
  document.body.appendChild(d); d.showModal(); d.querySelector("button").focus();
}
const showShortcuts = () => infoDialog("keys", "Keyboard shortcuts", `<dl class="key-list">${shortcutList().map(([k, what]) =>
  `<div><dt><kbd>${esc(k)}</kbd></dt><dd>${esc(what)}</dd></div>`).join("")}</dl>
  ${isOperator() ? '<p class="muted key-note">Use the top-bar buttons to pause, resume or open the Emergency stop confirmation. None has a keyboard shortcut.</p>' : ""}`);
$("#btn-keys").addEventListener("click", showShortcuts);
$("#btn-about").addEventListener("click", () => infoDialog("about", "About QuantDesk", `
  <p>QuantDesk is a paper-trading desk run by an AI analyst. The analyst proposes strategy ideas, and fixed statistical gates backtest them on data the idea never saw. Only ideas that pass get a small paper probe.</p>
  <p>Every trade is simulated. No real money is involved, and nothing here is investment advice.</p>
  <p><a href="https://github.com/zenriea/quant-desk" target="_blank" rel="noopener noreferrer">Source code on GitHub</a></p>`));
const GLOSSARY = [
  ["Sealed test", "Historical data held back until this experiment’s rules and settings are fixed. Earlier experiments may have tested overlapping dates."],
  ["Gates", "Checks an idea must pass before it qualifies for a regular paper allocation."],
  ["Probe", "A small forward paper test. Starting one does not mean an idea passed its gates or has a proven edge."],
  ["Forward paper result", "What frozen rules did on market data that arrived after they were approved. Every fill is simulated."],
  ["Sharpe and PSR", "Sharpe compares return with variability. Probabilistic Sharpe (PSR) estimates how likely Sharpe is to exceed a reference level; deflated PSR also discounts the effect of trying multiple ideas."],
  ["Similar settings", "Checks whether small changes to an idea’s settings still yield positive results."],
  ["Causal DSL", "A restricted language for trading rules that can only use information available at the time of a decision."],
  ["Exposure", "The share of the account that is invested. The rest is cash."],
  ["Basis point (bp)", "One hundredth of a percent. 10 bp on a $1,000 order is $1."],
];
document.addEventListener("click", (e) => { if (e.target.closest("[data-glossary]")) infoDialog("glossary", "Glossary",
  `<dl>${GLOSSARY.map(([term, what]) => `<dt>${term}</dt><dd>${what}</dd>`).join("")}</dl>`); });
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || $("#app").classList.contains("hidden")) return;
  const t = e.target;
  if (t.closest?.("input, textarea, select, [contenteditable='true']") || document.querySelector("dialog[open]") || closeDrawer) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const tabs = TAB_KEYS.filter((x) => !operatorTab(x) || isOperator());
  if (k === "?") showShortcuts();
  else if (k === "/" && isOperator()) { goTo("journal"); $("#ask-input").focus(); $("#ask-input").scrollIntoView({ block: "nearest" }); }
  else if (k === "o") goTo("overview");
  else if (k === "p") goTo("performance");
  else if (k === "j") goTo("journal");
  else if (k === "f") goTo("floor");
  else if (/^[1-7]$/.test(k) && tabs[+k - 1]) goTo(tabs[+k - 1]);
  else if (k === "t") $("#btn-theme").click();
  else return;
  e.preventDefault();
});

boot();
