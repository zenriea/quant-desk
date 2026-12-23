// Pause, emergency stop and the other desk controls.
import { $, state } from "../core/state.mjs";
import { clock24 } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { refresh } from "../core/boot.mjs";
import { confirmDialog, fail, toast } from "../components/ui.mjs";

const CTL_MSG = { research_nasdaq: ["NASDAQ research started", "Takes about a minute. You'll get a notification with the result."],
  research_crypto: ["Crypto research started", "Takes about a minute. You'll get a notification with the result."],
  flatten_all: ["Flatten-all requested", "Positions close at the next usable quotes."] };

async function control(action) {
  return api(`/api/control/${action}`, { method: "POST" });
}
$("#btn-pause").addEventListener("click", async () => {
  const pausing = !state.s?.controls.paused;
  try {
    await control(pausing ? "pause" : "resume");
    toast(pausing ? "Agent paused" : "Agent resumed", { key: "control", tone: pausing ? "info" : "good",
      detail: pausing ? "No new research or positions. Exits, fills and risk monitoring continue." : "Research and trading schedules are active again." });
    await refresh();
  } catch (err) { fail(err); }
});
$("#btn-stop").addEventListener("click", async () => {
  const orders = state.s?.open_orders.length ?? 0;
  const ok = await confirmDialog({ title: "Stop all agent trading?", tone: "danger", confirm: "Stop trading",
    body: `<ul class="confirm-list"><li>Halts research, new orders and fills.</li><li>Cancels ${orders} open order${orders === 1 ? "" : "s"}.</li>
      <li>Keeps every position. Use Flatten all afterwards to close them.</li></ul>` });
  if (!ok) return;
  try {
    const r = await control("emergency_stop");
    toast("Emergency stop is on", { key: "control", tone: "bad", ms: 12000,
      detail: `${clock24(Date.now() / 1000, true)} · ${r.cancelled ?? 0} open order${r.cancelled === 1 ? "" : "s"} cancelled · positions held.` });
    await refresh();
    window.scrollTo({ top: 0, behavior: "instant" });
  } catch (err) { fail(err, "The stop may not be active. Check the status above and try again."); }
});
async function clearEmergency() {
  const ok = await confirmDialog({ title: "Clear the emergency stop?", confirm: "Clear stop",
    body: `<p>Trading can resume after this. The agent stays <b>paused</b> until you press Resume agent, and positions are unchanged.</p>` });
  if (!ok) return;
  try {
    await control("clear_emergency");
    toast("Emergency stop cleared", { key: "control", detail: "The agent is still paused. Press Resume agent when you're ready." });
    await refresh();
  } catch (err) { fail(err); }
}
$("#btn-clear-stop").addEventListener("click", clearEmergency);

const CONTROL_CONFIRM = {
  flatten_all: () => ({ title: "Close every position?", tone: "danger", confirm: "Flatten all",
    body: `<ul class="confirm-list"><li>Pauses new entries and cancels pending orders.</li><li>Sells ${state.s?.positions.length ?? 0} position${state.s?.positions.length === 1 ? "" : "s"} at the next usable quotes (NASDAQ orders wait for the session).</li><li>Exits keep retrying until flat.</li></ul>` }),
  correct_invalid_peak: () => ({ title: "Replace an invalid peak?", confirm: "Use current equity", body: "<p>Only for a confirmed pricing error. This starts a new risk peak at current equity and preserves the historical record. The halt stays active.</p>" }),
  reset_drawdown_halt: () => ({ title: "Reset the drawdown halt?", confirm: "Reset halt", body: "<p>New positions are allowed again within the current limits.</p>" }),
  release_basis_holds: () => ({ title: "Release corporate-action holds?", confirm: "Release", body: "<p>Check the share counts first. Held symbols are valued and traded again, and account risk monitoring resumes. Holds also release themselves after 24 hours.</p>" }),
  clear_system_halt: () => ({ title: "Clear the ledger halt?", confirm: "Clear halt", body: "<p>Only clears if the ledger now passes its integrity check.</p>" }),
};
document.addEventListener("click", async (e) => {
  const ctl = e.target.closest("[data-ctl]");
  if (!ctl) return;
  const action = ctl.dataset.ctl;
  if (CONTROL_CONFIRM[action] && !(await confirmDialog(CONTROL_CONFIRM[action]()))) return;
  try {
    ctl.disabled = true;
    await control(action);
    const [m, d] = CTL_MSG[action] || ["Done"];
    toast(m, { tone: "good", detail: d }); refresh();
  } catch (err) { fail(err); } finally { setTimeout(() => { ctl.disabled = false; }, 3000); }
});
