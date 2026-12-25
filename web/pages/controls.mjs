// Pause, emergency stop and the other desk controls.
import { $, state } from "../core/state.mjs";
import { clock24 } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { refresh } from "../core/boot.mjs";
import { plural, t } from "../core/i18n.mjs";
import { confirmDialog, fail, toast } from "../components/ui.mjs";

const CTL_MSG = { research_nasdaq: [t("NASDAQ research started"), t("Takes about a minute. You'll get a notification with the result.")],
  research_crypto: [t("Crypto research started"), t("Takes about a minute. You'll get a notification with the result.")],
  flatten_all: [t("Flatten-all requested"), t("Positions close at the next usable quotes.")] };

async function control(action) {
  return api(`/api/control/${action}`, { method: "POST" });
}
$("#btn-pause").addEventListener("click", async () => {
  const pausing = !state.s?.controls.paused;
  try {
    await control(pausing ? "pause" : "resume");
    toast(pausing ? t("Agent paused") : t("Agent resumed"), { key: "control", tone: pausing ? "info" : "good",
      detail: pausing ? t("No new research or positions. Exits, fills and risk monitoring continue.") : t("Research and trading schedules are active again.") });
    await refresh();
  } catch (err) { fail(err); }
});
$("#btn-stop").addEventListener("click", async () => {
  const orders = state.s?.open_orders.length ?? 0;
  const ok = await confirmDialog({ title: t("Stop all agent trading?"), tone: "danger", confirm: t("Stop trading"),
    body: `<ul class="confirm-list"><li>${t("Halts research, new orders and fills.")}</li><li>${plural(orders, "Cancels 1 open order.", "Cancels {n} open orders.")}</li>
      <li>${t("Keeps every position. Use Flatten all afterwards to close them.")}</li></ul>` });
  if (!ok) return;
  try {
    const r = await control("emergency_stop");
    toast(t("Emergency stop is on"), { key: "control", tone: "bad", ms: 12000,
      detail: `${clock24(Date.now() / 1000, true)}. ${plural(r.cancelled ?? 0, "1 open order was cancelled.", "{n} open orders were cancelled.")} ${t("Positions are held.")}` });
    await refresh();
    window.scrollTo({ top: 0, behavior: "instant" });
  } catch (err) { fail(err, t("The stop may not be active. Check the status above and try again.")); }
});
async function clearEmergency() {
  const ok = await confirmDialog({ title: t("Clear the emergency stop?"), confirm: t("Clear stop"),
    body: `<p>${t("Pending exits can run again, including earlier requests to close positions. New entries stay paused until you resume the agent.")}</p>` });
  if (!ok) return;
  try {
    await control("clear_emergency");
    toast(t("Emergency stop cleared"), { key: "control", detail: t("The agent is still paused. Press Resume agent when you're ready.") });
    await refresh();
  } catch (err) { fail(err); }
}
$("#btn-clear-stop").addEventListener("click", clearEmergency);

const CONTROL_CONFIRM = {
  flatten_all: () => ({ title: t("Close every position?"), tone: "danger", confirm: t("Flatten all"),
    body: `<ul class="confirm-list"><li>${t("Pauses new entries and cancels pending orders.")}</li><li>${plural(state.s?.positions.length ?? 0, "Sells 1 position at the next usable quotes (NASDAQ orders wait for the session).", "Sells {n} positions at the next usable quotes (NASDAQ orders wait for the session).")}</li><li>${t("Exits keep retrying until flat.")}</li></ul>` }),
  correct_invalid_peak: () => ({ title: t("Replace an invalid peak?"), confirm: t("Use current equity"), body: `<p>${t("Only for a confirmed pricing error. This starts a new risk peak at current equity and preserves the historical record. The halt stays active.")}</p>` }),
  reset_drawdown_halt: () => ({ title: t("Reset the drawdown halt?"), confirm: t("Reset halt"), body: `<p>${t("New positions are allowed again within the current limits.")}</p>` }),
  release_basis_holds: () => ({ title: t("Release corporate-action holds?"), confirm: t("Release"), body: `<p>${t("Check the share counts first. Held symbols are valued and traded again, and account risk monitoring resumes. Holds also release themselves after 24 hours.")}</p>` }),
  clear_system_halt: () => ({ title: t("Clear the ledger halt?"), confirm: t("Clear halt"), body: `<p>${t("Only clears if the ledger now passes its integrity check.")}</p>` }),
};
document.addEventListener("click", async (e) => {
  const ctl = e.target.closest("[data-ctl]");
  if (!ctl) return;
  const action = ctl.dataset.ctl;
  if (CONTROL_CONFIRM[action] && !(await confirmDialog(CONTROL_CONFIRM[action]()))) return;
  try {
    ctl.disabled = true;
    await control(action);
    const [m, d] = CTL_MSG[action] || [t("Done")];
    toast(m, { tone: "good", detail: d }); refresh();
  } catch (err) { fail(err); } finally { setTimeout(() => { ctl.disabled = false; }, 3000); }
});
