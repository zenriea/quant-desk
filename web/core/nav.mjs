// Addresses, the menu and moving between views.
import { $, isOperator, state } from "./state.mjs";
import { t } from "./i18n.mjs";
import { enter, fail } from "../components/ui.mjs";
import { closeDrawer, dismissDrawer, drawerOrigin, recordRoute } from "../components/drawer.mjs";
import { renderEquity } from "../pages/equity.mjs";
import { animateFloor, renderFloor } from "../pages/floor.mjs";
import { compact, placeHouse, renderHouse } from "../pages/house.mjs";
import { timeAt, travel } from "../pages/time.mjs";
import { renderTab } from "../pages/records.mjs";
import { openCompare, openExperiment, openLLM, openOrder, openReplay, openStrategy } from "../pages/details.mjs";
import { openChats } from "../pages/ask.mjs";
import { openJournal } from "../pages/trade-journal.mjs";

// Navigation jumps to the existing live records, not a second copy of the data.
function markNavigation(key) {
  document.documentElement.dataset.room = key;  // each page takes the color of its room
  document.querySelectorAll(".nav-item, a.lift-link").forEach((item) => {
    const active = item.dataset.nav === key;
    item.classList.toggle("active", active);
    if (active) item.setAttribute("aria-current", "location"); else item.removeAttribute("aria-current");
  });
}
const menuToggle = $("#desk-menu-toggle");
const menuOpen = () => menuToggle.getAttribute("aria-expanded") === "true";
let menuScroll = 0;
// On a phone the building opens over the page, and the page behind it cannot be reached until it closes.
export function setDeskMenu(open) {
  if (open === menuOpen()) return;
  if (open) menuScroll = scrollY;
  menuToggle.setAttribute("aria-expanded", String(open));
  $(".workspace").inert = open;
  placeHouse(open);
  if (open) $("#rooms .active")?.focus({ preventScroll: true });
  else window.scrollTo({ top: menuScroll, behavior: "instant" });
}
menuToggle.addEventListener("click", () => setDeskMenu(!menuOpen()));
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !menuOpen() || document.querySelector("dialog[open]")) return;
  event.preventDefault();
  setDeskMenu(false);
  menuToggle.focus();
}, true);
compact.addEventListener("change", () => {
  if (compact.matches && $("#house").contains(document.activeElement)) menuToggle.focus();
  setDeskMenu(false);
});
// Move the same status line, so reading and focus order match the phone layout. Warnings stay under the top bar on every page.
const phone = matchMedia("(max-width: 640px)");
const statusbar = $("#statusbar");
function placeStatusPanels() {
  const active = document.activeElement;
  const after = phone.matches ? $("#kpis") : $("#desk-health");  // on a phone they stay in the lobby
  if (after.nextElementSibling === statusbar) return;
  after.after(statusbar);
  if (statusbar.contains(active)) active.focus({ preventScroll: true });
}
phone.addEventListener("change", placeStatusPanels);
placeStatusPanels();
// Pages with a panel of their own; every other key is a records tab.
const PAGES = ["overview", "journal", "performance", "pipeline", "floor", "time"];
// Every records tab has its own address (#limits opens Limits & controls), so a tab can be bookmarked or sent.
const TABS = ["research", "strategies", "graveyard", "orders", "market", "limits", "system"];
const RECORDS = {
  research: [t("Research"), t("Every idea the analyst has tested, and how each one did on data it had never seen.")],
  strategies: [t("Strategies"), t("The rules trading paper money, and the ones that were retired.")],
  graveyard: [t("Graveyard"), t("Ideas that failed and strategies that were retired. Nothing is deleted.")],
  orders: [t("Orders"), t("Every simulated order and fill, and why each closed trade was made.")],
  market: [t("Market"), t("Prices, the state of each market, and what a crash would do to this account.")],
  limits: [t("Limits and controls"), t("The rules the analyst has to obey. Only you can change them.")],
  system: [t("System"), t("The machinery: the ledger, scheduled jobs, AI calls and the audit log.")],
};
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
  [$("#records-heading").textContent, $("#records-lead").textContent] = RECORDS[key];
  $("#idea-box").classList.toggle("hidden", key !== "research");
  $("#research-lead").hidden = key !== "research";
  if (key !== state.tab) $("#tab-body").replaceChildren();  // never the last room's records under this room's name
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
  const page = PAGES.includes(key), from = document.documentElement.dataset.room;
  if (!page) selectTab(key, { hash });
  else { markNavigation(key); if (hash) setHash(key === "overview" ? "" : key); }
  // Sidebar items are views: the panel of the chosen one shows, the others hide.
  const view = $("#dashboard").dataset.view = page ? key : "records";
  for (const panel of document.querySelectorAll("[data-panel]")) panel.hidden = panel.dataset.panel !== view;
  // One account chart, shown on both pages that need it. It moves first: on a phone the building stands under it.
  if (view === "overview") $("#kpis").after($("#performance-card"));
  if (view === "performance") $("#performance .page-h").after($("#performance-card"));
  placeStatusPanels();
  placeHouse(); renderHouse();
  if (key === "floor") renderFloor();
  animateFloor();
  if (key === "time") travel(timeAt ?? Date.now() / 1000 - 86400);
  if (key === "journal") openJournal(key !== from);
  if (["overview", "performance"].includes(view) && state.equityRows.length) renderEquity();
  window.scrollTo({ top: 0, behavior: "instant" });
  const panel = $(page ? `#${key}` : "#records");
  if (key !== from) enter(panel);
  panel.focus({ preventScroll: true });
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
