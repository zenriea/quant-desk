// Desk health, badges and alerts.
import { deskHealth, formatMoney as money } from "../ui-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { plural, t } from "../core/i18n.mjs";
import { ago, clock24, dt, esc, num, until } from "../core/format.mjs";
import { icon } from "../components/ui.mjs";
import { updatePipelineSection } from "./pipeline.mjs";

const cents = (v) => money(v, v % 1 ? 2 : 0);
export function renderBadges(s) {
  // Mode badges (paper, demo, synthetic) and anything in trouble always show; routine status folds away on phones.
  const b = [];
  const badge = (cls, text, { quiet = false, dot = true, title = "" } = {}) =>
    b.push(`<span class="badge ${cls}${quiet ? " quiet" : ""}"${title ? ` title="${esc(title)}"` : ""}>${dot ? '<span class="dot"></span>' : ""}${text}</span>`);
  badge("paper", t("Paper trading, no real money"), { dot: false });
  if (!isOperator()) badge("viewer", t("View only, no controls"), { dot: false, title: state.anonymous
    ? t("Public read-only view. The operator signs in for controls.") : t("Read-only view. Signed in with the viewer password.") });
  if (s.mode.llm === "demo") badge("warn", t("Demo analyst, no AI connected"));
  else badge("ok", t("AI: {model}", { model: esc(s.mode.llm.split(" (")[0]) }), { quiet: true, title: t("AI analyst: {model}", { model: s.mode.llm }) });
  if (s.mode.market_data === "synthetic") badge("warn", t("Synthetic market data"));
  badge(s.worker.alive ? "ok" : "bad", s.worker.alive ? t("Worker running") : t("Worker offline"), { quiet: s.worker.alive });
  const n = s.sessions.NASDAQ;
  badge(n.open ? "ok" : "", `<span>${n.open ? t("NASDAQ open, closes in {when}", { when: until(n.closes_at) }) : t("NASDAQ closed")}${
    !n.open && n.opens_at ? `<span class="session-next">, ${t("opens in {when}", { when: until(n.opens_at) })}</span>` : ""}</span>`, {
    quiet: n.open, title: !n.open && n.opens_at ? t("Opens in {when}", { when: until(n.opens_at) }) : "" });
  const bud = s.budget, broke = bud.day_remaining <= 0 || bud.month_remaining <= 0;
  badge(broke ? "bad" : "", t("AI spend {spent} / {cap}", { spent: money(bud.month_spent, 2), cap: cents(bud.monthly_cap) }),
    { quiet: !broke, dot: broke, title: t("AI spend this month (today {spent} of {cap})", { spent: money(bud.day_spent, 2), cap: cents(bud.daily_cap) }) });
  const quiet = b.filter((x) => x.includes(" quiet")).length;
  const expanded = $("#badges").classList.contains("expanded");
  const restoreBadgeFocus = document.activeElement === $("#badges .badge-more");
  $("#badges").innerHTML = b.join("") + (quiet ? `<button type="button" class="badge badge-more" aria-expanded="${expanded}">${expanded ? t("Fewer statuses") : plural(quiet, "1 more status", "{n} more statuses")}</button>` : "");
  if (restoreBadgeFocus) $("#badges .badge-more")?.focus({ preventScroll: true });
  const c = s.controls;
  $("#btn-pause").innerHTML = `<span class="lbl-long">${c.paused ? t("Resume agent") : t("Pause agent")}</span><span class="lbl-short">${c.paused ? t("Resume") : t("Pause")}</span>`;
  $("#btn-pause").setAttribute("aria-label", c.paused ? t("Resume agent") : t("Pause agent"));
  $("#btn-pause").setAttribute("aria-pressed", String(c.paused));
  // Resuming does nothing while the stop is on; say so instead of offering it.
  $("#btn-pause").disabled = Boolean(c.emergency_stop);
  $("#btn-pause").title = c.emergency_stop ? t("Clear the emergency stop first") : "";
  $("#btn-stop").classList.toggle("hidden", Boolean(c.emergency_stop));
  $("#btn-clear-stop").classList.toggle("hidden", !c.emergency_stop);
  $("#nav-research-count").textContent = num(s.counts.experiments, 0);
  const strategies = s.pipeline?.live.strategies || 0, live = strategies + (s.pipeline?.live.probes || 0);
  $("#nav-live-count").textContent = live ? t("{n} live", { n: live }) : t("empty");
  const health = deskHealth(s);
  $("#desk-health").className = `desk-health ${health.tone}`;
  sayHealth(health.label, t("Updated {when}", { when: clock24(Date.now() / 1000, true) }));
}
$("#badges").addEventListener("click", (e) => {
  if (!e.target.closest(".badge-more")) return;
  $("#badges").classList.toggle("expanded");
  if (state.s) renderBadges(state.s);
  $("#badges .badge-more")?.focus();
});
// The state is read aloud only when it changes, not with every new time.
export function sayHealth(label, detail) {
  const said = $("#desk-health b");
  if (said.textContent !== label) said.textContent = label;
  $("#desk-health small").textContent = detail;
  $("#desk-health").title = label;
}
export function renderAlerts(s) {
  const a = [], link = `<a href="#limits" data-nav="limits">${esc(t("Limits & controls"))}</a>`;
  const c = s.controls;
  if (c.emergency_stop) {
    const when = c.emergency_stop_at ? clock24(c.emergency_stop_at, true) : "";
    const n = c.emergency_cancelled;
    a.push(["critical", icon.stop, `<b>${when ? t("Emergency stop is on since {when} ({ago}).", { when, ago: ago(c.emergency_stop_at) }) : t("Emergency stop is on.")}</b> ${n != null ? `${plural(n, "1 open order was cancelled.", "{n} open orders were cancelled.")} ` : ""}
      ${t("Research and automatic trading are stopped. Only a new operator request can close positions.")}
      ${isOperator() ? `${t("Clear it with the button at the top of the page.")}
      <div class="alert-actions"><button class="btn small danger" data-ctl="flatten_all">${t("Flatten all positions…")}</button></div>` : ""}`]);
  } else if (c.paused) a.push(["warning", icon.pause, `<b>${t("The agent is paused.")}</b> ${t("No new research or positions. Exits, fills and risk monitoring continue.")}`]);
  if (c.daily_loss) a.push(["critical", icon.alert, t("The daily loss limit was reached. No new positions until 00:00 UTC.")]);
  if (s.account.unpriced?.length) a.push(["warning", icon.alert, t("No price for {unpriced}, so the account value is incomplete.", { unpriced: esc(s.account.unpriced.join(", ")) })]);
  if (c.drawdown_halt) a.push(["critical", icon.alert, `<b>${t("Max drawdown limit reached.")}</b> ${isOperator() ? t("New risk is halted until you reset it in {link}.", { link }) : t("New risk is halted until the operator resets it.")}`]);
  if (c.system_halt) a.push(["critical", icon.alert, `<b>${t("Ledger integrity check failed at startup.")}</b> ${t("New buys are blocked.")}${isOperator() ? ` ${t("See {link}.", { link })}` : ""}`]);
  if (!s.worker.alive) a.push(["critical", icon.alert, `<b>${t("The background worker is not running.")}</b> ${t("Nothing is being researched or traded. Check the worker service.")}`]);
  if (!s.mode.alpaca_configured && s.mode.market_data !== "synthetic") a.push(["warning", icon.alert, `<b>${t("NASDAQ data is not configured (Alpaca keys missing).")}</b> ${t("NASDAQ research and trading are stopped; crypto continues.")}`]);
  if (s.backups?.enabled && s.backups.result === "failed") a.push(["warning", icon.alert, `<b>${t("The last off-platform backup failed.")}</b> ${s.backups.last_verified ? t("The last verified one is from {when}.", { when: dt(s.backups.last_verified) }) : t("None has been verified yet.")} ${t("Check the worker log.")}`]);
  if (s.data.problems.length) a.push(["warning", icon.alert, `<b>${t("Data unavailable or stale:")}</b> ${s.data.problems.slice(0, 6).map((d) => esc(d.key)).join(", ")}${s.data.problems.length > 6 ? "…" : ""}. ${t("Dependent actions are stopped.")}`]);
  if (s.mode.llm === "demo" && !demoAcknowledged()) a.push(["info", icon.info, `<button type="button" class="alert-x" data-ack-demo aria-label="${t("Hide the demo notice; the DEMO badge stays")}">${t("Got it")}</button><b>${t("Demo mode.")}</b> ${t("Fixed rules stand in for the AI analyst, and their entries say “Rules engine”. The tests and paper trades are computed as usual.")}
    ${isOperator() ? `<details class="alert-more" id="connect-ai"><summary data-connect>${t("Connect an AI provider")}</summary>${t("Set {keys} (or {other}) in {file}, then restart the worker.", { keys: "<code>QD_LLM_PROVIDER</code>, <code>QD_LLM_API_KEY</code>, <code>QD_LLM_MODEL</code>", other: "<code>ANTHROPIC_API_KEY</code>", file: "<code>.env</code>" })}</details>` : ""}`]);
  updatePipelineSection("#alerts", a.map(([k, i, text]) => `<div class="alert ${k}"><span class="icon">${i}</span><div>${text}</div></div>`).join(""));
}

// The demo notice can be hidden once; the DEMO badge keeps the mode visible.
function demoAcknowledged() { try { return localStorage.getItem("qd-demo-ack") === "1"; } catch { return false; } }
document.addEventListener("click", (e) => {
  if (!e.target.closest("[data-ack-demo]")) return;
  try { localStorage.setItem("qd-demo-ack", "1"); } catch {}
  if (state.s) renderAlerts(state.s);
  $("#checkin").focus({ preventScroll: true });
});
