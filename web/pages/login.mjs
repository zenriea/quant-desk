// Signing in and out.
import { $, state } from "../core/state.mjs";
import { api } from "../core/api.mjs";
import { boot } from "../core/boot.mjs";
import { fail } from "../components/ui.mjs";
import { dismissDrawer } from "../components/drawer.mjs";
import { forgetNotes } from "./trade-notes.mjs";
import { drawGate } from "./house.mjs";

export function stopUpdates() {
  state.timers.forEach(clearInterval); state.timers = [];
  if (state.es) { state.es.close(); state.es = null; }
}
export function showLogin() {
  stopUpdates(); dismissDrawer({ keepHash: true, restoreFocus: false });
  $("#feed").replaceChildren(); state.journal = [];
  state.events = [];
  $("#app").classList.add("hidden"); $("#loading").hidden = true; $("#login-view").classList.remove("hidden");
  $("#login-back").classList.toggle("hidden", !state.publicView);
  drawGate();
}
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try { await api("/api/login", { body: { password: $("#login-pw").value } }); $("#login-pw").value = ""; $("#login-err").textContent = ""; await boot(); }
  catch (err) { $("#login-err").textContent = err.message; }
});
$("#btn-logout").addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST" });
    // Logout can finish before boot does. Discard the entire document, including any late replies.
    stopUpdates();
    forgetNotes({ drafts: true });
    document.documentElement.hidden = true;
    location.reload();
  } catch (err) { fail(err); }
});
$("#btn-signin").addEventListener("click", () => { showLogin(); $("#login-pw").focus(); });
$("#login-back").addEventListener("click", () => { $("#login-err").textContent = ""; boot(); });
