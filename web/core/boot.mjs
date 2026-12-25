// Sign-in check, first load and the update loop.
import { $, isOperator, state } from "./state.mjs";
import { dt } from "./format.mjs";
import { api, askEarly } from "./api.mjs";
import { t } from "./i18n.mjs";
import { openFromHash, operatorTab } from "./nav.mjs";
import { fail } from "../components/ui.mjs";
import { showLogin, stopUpdates } from "../pages/login.mjs";
import { renderAlerts, renderBadges, sayHealth } from "../pages/topbar.mjs";
import { renderBeliefs, renderEvents, renderKPIs, renderNow } from "../pages/overview.mjs";
import { SUMMARY, loadSummary } from "../pages/summary.mjs";
import { forgetNotes } from "../pages/trade-notes.mjs";
import { loadEquity } from "../pages/equity.mjs";
import { renderPipeline } from "../pages/pipeline.mjs";
import { loadResearchTotals, placeHouse, renderHouse } from "../pages/house.mjs";
import { renderFloor } from "../pages/floor.mjs";
import { renderPositions } from "../pages/positions.mjs";
import { recordsOpen, renderTab } from "../pages/records.mjs";
import { FIRST_PAGE, loadEvents, loadJournal, renderFilters, restoreJournalFilters } from "../pages/journal.mjs";

export async function refresh() {
  try {
    const s = await api("/api/state"); state.s = s;
    state.lastRefresh = Date.now() / 1000; $("#connection-alert").classList.add("hidden");
    renderBadges(s); renderAlerts(s); renderKPIs(s); renderPipeline(s); renderNow(s); renderBeliefs(s); renderPositions(s); renderFloor(); renderHouse(); if (state.events.length) renderEvents();
  } catch (err) {
    if (err.message !== "login required") {
      $("#desk-health").className = "desk-health bad";
      sayHealth(t("Connection interrupted"), t("Displayed values may be out of date"));
      $("#connection-alert").textContent = t("Dashboard data is not updating: {error}. Last success: {when}. Retrying automatically.", { error: err.message, when: state.lastRefresh ? dt(state.lastRefresh) : t("never") });
      $("#connection-alert").classList.remove("hidden");
    }
  }
}
const safe = (fn) => () => fn().catch((err) => { if (err.message !== "login required") fail(err); });
const updateTab = () => { if (recordsOpen() && ["research", "strategies", "orders"].includes(state.tab) && !$("#drawer-root").innerHTML) renderTab({ quiet: true }); };
const updateSummary = () => { if ($("#dashboard").dataset.view === "overview") loadSummary({ quiet: true }); };
const UPDATES = [[refresh, 10000], [safe(loadEquity), 60000], [updateSummary, 60000], [safe(loadResearchTotals), 60000], [updateTab, 30000]];
// A browser tab in the background asks for nothing and catches up when it is shown again.
document.addEventListener("visibilitychange", () => { if (!document.hidden && state.timers.length) for (const [update] of UPDATES) update(); });
let operatorWasHere = false;
export async function boot() {
  if (state.booting) return;
  state.booting = true;
  stopUpdates();
  try {
  askEarly(["/api/state", "/api/equity", FIRST_PAGE, SUMMARY, "/api/research/summary"]);
  const sess = await fetch("/api/session").then((r) => r.json()).catch(() => ({ authenticated: false }));
  if (!sess.authenticated) { showLogin(); return; }
  state.publicView = !!sess.public_view; state.anonymous = !!sess.anonymous;
  $("#btn-logout").classList.toggle("hidden", !sess.password_required || state.anonymous);
  $("#btn-signin").classList.toggle("hidden", !state.anonymous);
  state.role = sess.role === "viewer" ? "viewer" : "operator";
  // A page that held the operator's records is never handed to a visitor: loading it afresh ends every open request and forgets every text.
  if (operatorWasHere && !isOperator()) { $("#app").classList.add("hidden"); forgetNotes({ drafts: true }); location.reload(); return; }
  operatorWasHere = isOperator();
  document.documentElement.dataset.role = state.role;
  if (!isOperator() && operatorTab(state.tab)) state.tab = "research";
  $("#login-view").classList.add("hidden");
  $("#app").classList.remove("hidden");
  // Shown once the first figures are in, so nothing jumps. A slow desk still shows the page, without them.
  const show = () => { $("#app").style.visibility = ""; $("#loading").hidden = true; }, late = new Promise((done) => setTimeout(done, 2000)).then(show);
  $("#app").style.visibility = "hidden"; $("#loading").hidden = false;
  placeHouse();
  restoreJournalFilters(); renderFilters();
  await refresh();
  const journal = safe(loadJournal)();  // the check-in names its latest entry. The chart can wait: drawing it takes a phone most of a second.
  await Promise.race([Promise.all([journal, loadSummary()]), late]);
  show();
  if ($("#app").classList.contains("hidden")) return;
  const routedTab = openFromHash();
  await Promise.all([safe(loadEquity)(), journal.then(safe(loadEvents)), safe(loadResearchTotals)(), routedTab || !recordsOpen() ? undefined : renderTab()]);
  if ($("#app").classList.contains("hidden")) return;
  state.timers.push(...UPDATES.map(([update, ms]) => setInterval(() => { if (!document.hidden) update(); }, ms)));
  } finally { state.booting = false; }
}
