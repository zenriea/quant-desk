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
// Every records tab has its own address (#limits opens Limits & system), so a tab can be bookmarked or sent.
const TAB_HASH = { research: "research", strategies: "strategies", graveyard: "graveyard", orders: "orders", market: "market", system: "limits" };
const HASH_TAB = Object.fromEntries(Object.entries(TAB_HASH).map(([k, v]) => [v, k]));
function setHash(hash, replace = false) {
  const url = hash ? `#${hash}` : location.pathname + location.search;
  if (location.hash !== (hash ? `#${hash}` : "")) {
    if (replace) history.replaceState(null, "", url);
    else history.pushState(null, "", url);
  }
}
export function selectTab(key, { hash = true } = {}) {
  if (key === "system" && !isOperator()) key = "research";
  const tab = $(`#tabs [data-tab="${key}"]`);
  if (!tab) return;
  if (hash) setHash(TAB_HASH[key]);
  document.querySelectorAll("#tabs .tab").forEach((item) => {
    const active = item === tab;
    item.classList.toggle("active", active); item.setAttribute("aria-selected", String(active)); item.tabIndex = active ? 0 : -1;
  });
  $("#tab-body").setAttribute("aria-labelledby", tab.id);
  $("#records-heading").textContent = tab.textContent;
  $("#idea-box").classList.toggle("hidden", key !== "research");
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
  if (key === "system" && !isOperator()) { key = "research"; setHash("research", true); hash = false; }
  if (!["overview", "journal", "pipeline", "floor", "time"].includes(key)) selectTab(key, { hash });
  else { markNavigation(key); if (hash) setHash(key === "overview" ? "" : key); }
  // Sidebar items are views: the chosen one shows, the others hide (CSS keys off data-view).
  $("#dashboard").dataset.view = ["overview", "pipeline"].includes(key) ? "overview" : ["journal", "floor", "time"].includes(key) ? key : "records";
  if (key === "floor") renderFloor();
  animateFloor();
  if (key === "time") travel(timeAt ?? Date.now() / 1000 - 86400);
  if ($("#dashboard").dataset.view === "overview" && state.equityRows.length) renderEquity();
  if ($("#dashboard").dataset.view !== "overview") stopBriefing();  // its Stop button is on the overview
  const target = $(key === "overview" ? "#overview" : key === "journal" ? "#journal" : ["pipeline", "floor", "time"].includes(key) ? `#${key}` : "#records");
  if (target) {
    if (key !== "pipeline") {
      window.scrollTo({ top: 0, behavior: "instant" });
    } else target.scrollIntoView({ behavior: "instant", block: "start" });
    target.focus({ preventScroll: true });
  }
}

// #experiment-2, #strategy-1 and #order-5 open that record's drawer.
export function openFromHash(event) {
  if ($("#app").classList.contains("hidden")) return;
  const hash = location.hash, key = hash.slice(1);
  if (closeDrawer && hash === drawerOrigin) {
    closeDrawer({ keepHash: true });
    return; // Underlying tab, scroll position and opener are still in place.
  }
  const tab = Object.hasOwn(HASH_TAB, key) ? HASH_TAB[key] : null;
  if (tab) { goTo(tab, { hash: false }); return true; }
  if (["overview", "pipeline", "journal", "floor", "time"].includes(key) || (!hash && event)) { goTo(key || "overview", { hash: false }); return; }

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
