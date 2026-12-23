// Sign-in check, first load and the update loop.
import { $, isOperator, state } from "./state.mjs";
import { dt } from "./format.mjs";
import { api } from "./api.mjs";
import { openFromHash, operatorTab } from "./nav.mjs";
import { fail } from "../components/ui.mjs";
import { showLogin, stopUpdates } from "../pages/login.mjs";
import { renderAlerts, renderBadges } from "../pages/topbar.mjs";
import { renderBeliefs, renderKPIs, renderNow } from "../pages/overview.mjs";
import { loadEquity } from "../pages/equity.mjs";
import { renderPipeline } from "../pages/pipeline.mjs";
import { loadResearchTotals, placeHouse, renderHouse } from "../pages/house.mjs";
import { renderFloor } from "../pages/floor.mjs";
import { renderPositions } from "../pages/positions.mjs";
import { renderTab } from "../pages/records.mjs";
import { loadJournal, renderFilters, restoreJournalFilters } from "../pages/journal.mjs";

export async function refresh() {
  try {
    const s = await api("/api/state"); state.s = s;
    state.lastRefresh = Date.now() / 1000; $("#connection-alert").classList.add("hidden");
    renderBadges(s); renderAlerts(s); renderKPIs(s); renderPipeline(s); renderNow(s); renderBeliefs(s); renderPositions(s); renderFloor(); renderHouse();
  } catch (err) {
    if (err.message !== "login required") {
      $("#desk-health").className = "desk-health bad";
      $("#desk-health").innerHTML = '<span class="health-indicator"></span><div><b>Connection interrupted</b><small>Displayed values may be out of date</small></div>';
      $("#connection-alert").textContent = `Dashboard data is not updating: ${err.message}. Last success: ${state.lastRefresh ? dt(state.lastRefresh) : "never"}. Retrying automatically.`;
      $("#connection-alert").classList.remove("hidden");
    }
  }
}
export async function boot() {
  if (state.booting) return;
  state.booting = true;
  stopUpdates();
  try {
  const sess = await fetch("/api/session").then((r) => r.json()).catch(() => ({ authenticated: false }));
  if (!sess.authenticated) { showLogin(); return; }
  state.publicView = !!sess.public_view; state.anonymous = !!sess.anonymous;
  $("#btn-logout").classList.toggle("hidden", !sess.password_required || state.anonymous);
  $("#btn-signin").classList.toggle("hidden", !state.anonymous);
  state.role = sess.role === "viewer" ? "viewer" : "operator";
  document.documentElement.dataset.role = state.role;
  if (!isOperator() && operatorTab(state.tab)) state.tab = "research";
  $("#login-view").classList.add("hidden");
  $("#app").classList.remove("hidden");
  placeHouse();
  restoreJournalFilters(); renderFilters();
  await refresh();
  if ($("#app").classList.contains("hidden")) return;
  const routedTab = openFromHash();
  const safe = (fn) => () => fn().catch((err) => { if (err.message !== "login required") fail(err); });
  await Promise.all([safe(loadEquity)(), safe(loadJournal)(), safe(loadResearchTotals)(), routedTab ? undefined : renderTab()]);
  if ($("#app").classList.contains("hidden")) return;
  state.timers.push(setInterval(refresh, 10000), setInterval(safe(loadEquity), 60000), setInterval(safe(loadResearchTotals), 60000),
    setInterval(() => { if (["research", "strategies", "orders"].includes(state.tab) && !$("#drawer-root").innerHTML) renderTab({ quiet: true }); }, 30000));
  } finally { state.booting = false; }
}
