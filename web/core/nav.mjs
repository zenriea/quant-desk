// Addresses, the menu and moving between views.
import { $, isOperator, state } from "./state.mjs";
import { fail } from "../components/ui.mjs";
import { closeDrawer, dismissDrawer, drawerOrigin, recordRoute } from "../components/drawer.mjs";
import { renderEquity } from "../pages/equity.mjs";
import { animateFloor, renderFloor } from "../pages/floor.mjs";
import { stopBriefing } from "../pages/briefing.mjs";
import { timeAt, travel } from "../pages/time.mjs";
import { renderTab } from "../pages/records.mjs";
import { openCompare, openExperiment, openLLM, openOrder, openReplay, openStrategy } from "../pages/details.mjs";
import { openChats } from "../pages/ask.mjs";

// Navigation jumps to the existing live records, not a second copy of the data.
function markNavigation(key) {
  document.querySelectorAll(".nav-item").forEach((item) => {
    const active = item.dataset.nav === key;
    item.classList.toggle("active", active);
    if (active) item.setAttribute("aria-current", "location"); else item.removeAttribute("aria-current");
  });
}
const menuToggle = $("#desk-menu-toggle");
const compactNav = matchMedia("(max-width: 900px)");
function setDeskMenu(open) {
  menuToggle.setAttribute("aria-expanded", String(open));
}
menuToggle.addEventListener("click", () => setDeskMenu(menuToggle.getAttribute("aria-expanded") !== "true"));
$(".sidebar").addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || menuToggle.getAttribute("aria-expanded") !== "true") return;
  event.preventDefault();
  event.stopPropagation();
  setDeskMenu(false);
  menuToggle.focus();
});
compactNav.addEventListener("change", () => {
  if (compactNav.matches && $("#desk-menu").contains(document.activeElement)) menuToggle.focus();
  setDeskMenu(false);
});
// Move the same status elements, so reading and focus order match the phone layout.
const phone = matchMedia("(max-width: 640px)");
const statusbar = $("#statusbar"), warnings = [$("#alerts"), $("#connection-alert")];
function placeStatusPanels() {
  const active = document.activeElement;
  // On a phone the badges stay on the overview; the warnings go above whichever other page is open.
  const badgesAfter = phone.matches ? $("#checkin") : $(".topbar");
  const warningsAfter = phone.matches && $("#dashboard").dataset.view !== "overview" ? $(".topbar") : statusbar;
  // Moving a live region can repeat or drop its announcement, so leave panels that are already in place.
  if (badgesAfter.nextElementSibling !== statusbar) badgesAfter.after(statusbar);
  if (warningsAfter.nextElementSibling !== warnings[0]) warningsAfter.after(...warnings);
  if ([statusbar, ...warnings].some((panel) => panel.contains(active))) active.focus({ preventScroll: true });
}
phone.addEventListener("change", placeStatusPanels);
placeStatusPanels();
// Pages with a panel of their own; every other key is a records tab.
const PAGES = ["overview", "journal", "performance", "pipeline", "floor", "time"];
// Every records tab has its own address (#limits opens Limits & controls), so a tab can be bookmarked or sent.
const TABS = ["research", "strategies", "graveyard", "orders", "market", "limits", "system"];
export const operatorTab = (key) => key === "limits" || key === "system";
function setHash(hash, replace = false) {
  const url = hash ? `#${hash}` : location.pathname + location.search;
  if (location.hash !== (hash ? `#${hash}` : "")) {
    if (replace) history.replaceState(null, "", url);
    else history.pushState(null, "", url);
  }
}
export function selectTab(key, { hash = true } = {}) {
  if (operatorTab(key) && !isOperator()) key = "research";
  const tab = $(`#tabs [data-tab="${key}"]`);
  if (!tab) return;
  if (hash) setHash(key);
  document.querySelectorAll("#tabs .tab").forEach((item) => {
    const active = item === tab;
    item.classList.toggle("active", active); item.setAttribute("aria-selected", String(active)); item.tabIndex = active ? 0 : -1;
  });
  $("#tab-body").setAttribute("aria-labelledby", tab.id);
  $("#records-heading").textContent = tab.textContent;
  $("#idea-box").classList.toggle("hidden", key !== "research");
  $("#research-lead").hidden = key !== "research";
  state.tab = key; markNavigation(key); renderTab();
}
document.addEventListener("click", (event) => {
  const link = event.target.closest("[data-nav], .skip-link");
  if (!link) return;
  event.preventDefault();
  goTo(link.dataset.nav || "overview");
});
export function goTo(key, { hash = true } = {}) {
  setDeskMenu(false);

  dismissDrawer({ keepHash: true, restoreFocus: false });
  if (operatorTab(key) && !isOperator()) { key = "research"; setHash("research", true); hash = false; }
  const page = PAGES.includes(key);
  if (!page) selectTab(key, { hash });
  else { markNavigation(key); if (hash) setHash(key === "overview" ? "" : key); }
  // Sidebar items are views: the panel of the chosen one shows, the others hide.
  const view = $("#dashboard").dataset.view = page ? key : "records";
  for (const panel of document.querySelectorAll("[data-panel]")) panel.hidden = panel.dataset.panel !== view;
  placeStatusPanels();
  if (key === "floor") renderFloor();
  animateFloor();
  if (key === "time") travel(timeAt ?? Date.now() / 1000 - 86400);
  // One account chart, shown on both pages that need it.
  if (view === "overview") $("#kpis").after($("#performance-card"));
  if (view === "performance") $("#performance h1").after($("#performance-card"));
  if (["overview", "performance"].includes(view) && state.equityRows.length) renderEquity();
  if (view !== "overview") stopBriefing();  // its Stop button is on the overview
  window.scrollTo({ top: 0, behavior: "instant" });
  $(page ? `#${key}` : "#records").focus({ preventScroll: true });
}

// #experiment-2, #strategy-1 and #order-5 open that record's drawer.
export function openFromHash(event) {
  if ($("#app").classList.contains("hidden")) return;
  const hash = location.hash, key = hash.slice(1);
  if (closeDrawer && hash === drawerOrigin) {
    closeDrawer({ keepHash: true });
    return; // Underlying tab, scroll position and opener are still in place.
  }
  if (TABS.includes(key)) { goTo(key, { hash: false }); return true; }
  if (PAGES.includes(key) || (!hash && event)) { goTo(key || "overview", { hash: false }); return; }

  dismissDrawer({ keepHash: true });
  if (hash === "#chats") {
    if (isOperator()) openChats().catch(fail); else setHash("research", true);
    return true;
  }
  const m = recordRoute.exec(hash);
  if (m) {
    if (m[1] === "llm" && !isOperator()) { setHash("research", true); goTo("research", { hash: false }); return true; }
    ({ experiment: openExperiment, strategy: openStrategy, order: openOrder, llm: openLLM, compare: openCompare, replay: openReplay })[m[1]](m[2], m[3]).catch(fail);
  }
}
window.addEventListener("hashchange", openFromHash);
