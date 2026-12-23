// Theme, desk health, badges and alerts.
import { deskHealth } from "../ui-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { ago, clock24, dt, esc, LOCALE, until } from "../core/format.mjs";
import { icon } from "../components/ui.mjs";

function applyTheme(t) {
  if (t) document.documentElement.setAttribute("data-theme", t); else document.documentElement.removeAttribute("data-theme");
  const dark = t === "dark", btn = $("#btn-theme");
  btn.setAttribute("aria-label", dark ? "Switch to light theme" : "Switch to dark theme"); btn.title = btn.getAttribute("aria-label");
  btn.innerHTML = dark ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
  Object.values(state.charts).forEach((c) => c && c.theme && c.theme());
}
try { applyTheme(localStorage.getItem("qd-theme") || "dark"); } catch { applyTheme("dark"); }  // black is the house theme
$("#btn-theme").addEventListener("click", () => {
  const dark = document.documentElement.getAttribute("data-theme") === "dark" ||
    (!document.documentElement.getAttribute("data-theme") && matchMedia("(prefers-color-scheme: dark)").matches);
  const t = dark ? "light" : "dark";
  try { localStorage.setItem("qd-theme", t); } catch {}
  applyTheme(t);
});

export function renderBadges(s) {
  // Mode badges (paper, demo, synthetic) and anything in trouble always show; routine status folds away on phones.
  const b = [];
  const badge = (cls, text, { quiet = false, dot = true, title = "" } = {}) =>
    b.push(`<span class="badge ${cls}${quiet ? " quiet" : ""}"${title ? ` title="${esc(title)}"` : ""}>${dot ? '<span class="dot"></span>' : ""}${text}</span>`);
  badge("paper", "PAPER · no real money", { dot: false });
  if (!isOperator()) badge("viewer", "VIEW ONLY · results, no controls", { dot: false, title: state.anonymous
    ? "Public read-only view. The operator signs in for controls." : "Read-only view. Signed in with the viewer password." });
  if (s.mode.llm === "demo") badge("warn", "DEMO analyst · no AI configured");
  else badge("ok", `AI: ${esc(s.mode.llm.split(" (")[0])}`, { quiet: true, title: `AI analyst: ${s.mode.llm}` });
  if (s.mode.market_data === "synthetic") badge("warn", "SYNTHETIC market data");
  badge(s.worker.alive ? "ok" : "bad", `Worker ${s.worker.alive ? "running" : "offline"}`, { quiet: s.worker.alive });
  const n = s.sessions.NASDAQ;
  badge(n.open ? "ok" : "", `NASDAQ ${n.open ? "open · closes in " + until(n.closes_at) : "closed"}${
    !n.open && n.opens_at ? `<span class="session-next"> · opens in ${until(n.opens_at)}</span>` : ""}`, {
    quiet: n.open, title: !n.open && n.opens_at ? `Opens in ${until(n.opens_at)}` : "" });
  badge("ok", "Crypto 24/7", { quiet: true });
  const bud = s.budget, broke = bud.day_remaining <= 0 || bud.month_remaining <= 0;
  badge(broke ? "bad" : "", `AI spend $${bud.month_spent.toFixed(2)} / $${bud.monthly_cap}`,
    { quiet: !broke, dot: broke, title: `AI spend this month (today $${bud.day_spent.toFixed(2)} of $${bud.daily_cap})` });
  const quiet = b.filter((x) => x.includes(" quiet")).length;
  const expanded = $("#badges").classList.contains("expanded");
  const restoreBadgeFocus = document.activeElement === $("#badges .badge-more");
  $("#badges").innerHTML = b.join("") + (quiet ? `<button type="button" class="badge badge-more" aria-expanded="${expanded}">${expanded ? "Fewer statuses" : `${quiet} more statuses`}</button>` : "");
  if (restoreBadgeFocus) $("#badges .badge-more")?.focus({ preventScroll: true });
  const c = s.controls;
  $("#btn-pause").innerHTML = `<span>${c.paused ? "Resume" : "Pause"}<span class="lbl-long"> agent</span></span>`;
  $("#btn-pause").setAttribute("aria-label", c.paused ? "Resume agent" : "Pause agent");
  $("#btn-pause").setAttribute("aria-pressed", String(c.paused));
  // Resuming does nothing while the stop is on; say so instead of offering it.
  $("#btn-pause").disabled = Boolean(c.emergency_stop);
  $("#btn-pause").title = c.emergency_stop ? "Clear the emergency stop first" : "";
  $("#btn-stop").classList.toggle("hidden", Boolean(c.emergency_stop));
  $("#btn-clear-stop").classList.toggle("hidden", !c.emergency_stop);
  $("#nav-research-count").textContent = s.counts.experiments.toLocaleString(LOCALE);
  const strategies = s.pipeline?.live.strategies || 0, live = strategies + (s.pipeline?.live.probes || 0);
  $("#nav-live-count").textContent = live ? `${live} live` : "idle";
  $("#nav-live-count").classList.toggle("on", strategies > 0);
  $("#nav-live-count").classList.toggle("probe", live > 0 && !strategies);
  const health = deskHealth(s);
  $("#desk-health").className = `desk-health ${health.tone}`;
  $("#desk-health").innerHTML = `<span class="health-indicator" aria-hidden="true"></span><div><b>${esc(health.label)}</b><small>Updated ${esc(clock24(Date.now() / 1000, true))}</small></div>`;
  $("#desk-health").title = health.label;
}
$("#badges").addEventListener("click", (e) => {
  if (!e.target.closest(".badge-more")) return;
  $("#badges").classList.toggle("expanded");
  if (state.s) renderBadges(state.s);
  $("#badges .badge-more")?.focus();
});
export function renderAlerts(s) {
  const a = [];
  const c = s.controls;
  if (c.emergency_stop) {
    const when = c.emergency_stop_at ? `since ${clock24(c.emergency_stop_at, true)} (${ago(c.emergency_stop_at)})` : "";
    const n = c.emergency_cancelled;
    a.push(["critical", icon.stop, `<b>Emergency stop is on ${when}.</b> ${n != null ? `${n} open order${n === 1 ? " was" : "s were"} cancelled. ` : ""}
      No new research, orders or fills. Positions are held, not sold.
      ${isOperator() ? `Clear it with the button at the top of the page.
      <div class="alert-actions"><button class="btn small danger" data-ctl="flatten_all">Flatten all positions…</button></div>` : ""}`]);
  } else if (c.paused) a.push(["warning", icon.pause, "<b>The agent is paused.</b> No new research or positions. Exits, fills and risk monitoring continue."]);
  if (c.drawdown_halt) a.push(["critical", icon.alert, `<b>Max drawdown limit reached.</b> New risk is halted until ${isOperator() ? `you reset it in <a href="#limits" data-nav="limits">Limits &amp; controls</a>` : "the operator resets it"}.`]);
  if (c.system_halt) a.push(["critical", icon.alert, `<b>Ledger integrity check failed at startup.</b> New buys are blocked.${isOperator() ? ' See <a href="#limits" data-nav="limits">Limits &amp; controls</a>.' : ""}`]);
  if (!s.worker.alive) a.push(["critical", icon.alert, "<b>The background worker is not running,</b> so nothing is being researched or traded. Check the worker service."]);
  if (!s.mode.alpaca_configured && s.mode.market_data !== "synthetic") a.push(["warning", icon.alert, "<b>NASDAQ data is not configured</b> (Alpaca keys missing). NASDAQ research and trading are stopped; crypto continues."]);
  if (s.backups?.enabled && s.backups.result === "failed") a.push(["warning", icon.alert, `<b>The last off-platform backup failed.</b> ${s.backups.last_verified ? `The last verified one is from ${dt(s.backups.last_verified)}.` : "None has been verified yet."} Check the worker log.`]);
  if (s.data.problems.length) a.push(["warning", icon.alert, `<b>Data unavailable or stale:</b> ${s.data.problems.slice(0, 6).map((d) => esc(d.key)).join(", ")}${s.data.problems.length > 6 ? "…" : ""}. Dependent actions are stopped.`]);
  if (s.mode.llm === "demo" && !demoAcknowledged()) a.push(["info", icon.info, `<button type="button" class="alert-x" data-ack-demo aria-label="Hide the demo notice; the DEMO badge stays">Got it</button><b>Demo mode.</b> A deterministic rules engine stands in for the AI analyst; its entries are labelled “Rules engine”. Research, tests and trading are real computations.
    ${isOperator() ? `<details class="alert-more"><summary>Connect an AI provider</summary>Set <code>QD_LLM_PROVIDER</code>, <code>QD_LLM_API_KEY</code> and <code>QD_LLM_MODEL</code> (or <code>ANTHROPIC_API_KEY</code>) in <code>.env</code>, then restart the worker.</details>` : ""}`]);
  const open = $("#alerts .alert-more")?.open;
  $("#alerts").innerHTML = a.map(([k, i, t]) => `<div class="alert ${k}"><span class="icon">${i}</span><div>${t}</div></div>`).join("");
  if (open && $("#alerts .alert-more")) $("#alerts .alert-more").open = true;
}

// The demo notice can be hidden once; the DEMO badge keeps the mode visible.
function demoAcknowledged() { try { return localStorage.getItem("qd-demo-ack") === "1"; } catch { return false; } }
document.addEventListener("click", (e) => {
  if (!e.target.closest("[data-ack-demo]")) return;
  try { localStorage.setItem("qd-demo-ack", "1"); } catch {}
  if (state.s) renderAlerts(state.s);
  $("#checkin").focus({ preventScroll: true });
});
