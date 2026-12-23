// QuantDesk UI. Vanilla JS; every server string is escaped before it touches the DOM.
import { benchmarkRows, changeDirection, deskHealth, displayedActivity, equityComparison, equityInRange, floorCast, floorMarkets, FLOOR_MOVES, formatLimit, formatMoney as money, formatQty as qty, holdText, LEAGUE_DAYS, sizingText, fromDisplay, gateCount, gateLabel,
  briefingScript, checkinSummary, compareExperiments, directionText, englishVoice, groupJournal, holdoutLabel, journalMatches, journalPresentation, leagueRows, limitUsage, LIMIT_FIELDS, parseSymbols, readable, rewindSummary, sameValue, storedWords, strategyName, symbolDiff, showAnnualizedReturn, toDisplay, tradingVerdict, UNIT_SUFFIX } from "./ui-model.mjs?v=quick";
import { drawFreeDesk, drawPerson, drawWall, PERSON_H, personWidth } from "./floor.mjs?v=quick";

const $ = (s, el = document) => el.querySelector(s);
// Viewers (read-only share) see results, never controls, prompts or limits.
const isOperator = () => state.role !== "viewer";
const state = { s: null, journal: [], oldest: {}, paged: 0, search: { query: "", kinds: "", rows: [] }, lastId: 0, filter: new Set(), tab: "research", charts: {}, symbol: null, es: null,
  timers: [], booting: false, role: "operator", researchSort: { key: "id", dir: -1 }, researchRows: null, tabVersion: 0, lastRefresh: null, equityRows: [], equityRange: "all", equityDecimals: 0, tabKey: null };

// ---------------------------------------------------------------- helpers
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const rich = (v) => esc(readable(v)).replace(/`([^`\n]{1,300})`/g, "<code>$1</code>");
// What the records say word for word, one click away. Nothing when the page shows the same words already.
function technical(texts, facts = []) {
  const raw = [...facts.filter(Boolean), ...new Set(texts.filter((t) => t && readable(t) !== t))];
  return raw.length ? `<details class="entry-details raw"><summary>Technical details</summary><div class="pre">${raw.map(esc).join("\n\n")}</div></details>` : "";
}
const exactQty = (label, v) => v == null || Number(qty(v).replaceAll(",", "")) === v ? "" : `${label} ${v}`;
// Objects from the records (grids, sizing, invalidation, audit detail) read as key = value pairs, not JSON.
function kv(obj) {
  if (obj == null || (typeof obj === "object" && !Object.keys(obj).length)) return `<span class="muted">none</span>`;
  if (typeof obj !== "object") return esc(obj);
  return `<span class="kv">${Object.entries(obj).map(([k, v]) => `<span><span class="kv-k">${esc(k.replaceAll("_", " "))}</span> ${
    esc(Array.isArray(v) ? v.join(", ") : v && typeof v === "object" ? Object.entries(v).map(([a, b]) => `${a} ${b}`).join(", ") : v)}</span>`).join("")}</span>`;
}
// The desk is written in English and its journal text is generated server-side with
// US number formatting; keep both sides of the same figure identical.
const LOCALE = "en-US";
const pct = (v, d = 2, sign = true) => {
  if (v == null || !Number.isFinite(v)) return "–";
  const magnitude = Math.abs(v * 100).toFixed(d);
  return (Number(magnitude) === 0 ? "" : v < 0 ? "−" : sign ? "+" : "") + magnitude + "%";
};
const num = (v, d = 2) => v == null || isNaN(v) ? "–" : Number(v).toLocaleString(LOCALE, { maximumFractionDigits: d, minimumFractionDigits: Math.min(d, 2) > 0 && Math.abs(v) < 1000 ? Math.min(d, 2) : 0 });
const px = (v) => v == null ? "–" : Number(v).toLocaleString(LOCALE, { maximumFractionDigits: v < 0.01 ? 10 : v < 1 ? 6 : v < 100 ? 4 : 2, minimumFractionDigits: 2 });
const signCls = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
// Drawn marks in the rail's stroke style, never text glyphs.
const svgMark = (d, cls = "") => `<svg class="mark-svg ${cls}" viewBox="0 0 16 16" aria-hidden="true"><path d="${d}"/></svg>`;
const MARK = { up: svgMark("M8 3.5 13 11H3z", "fill"), down: svgMark("M8 12.5 3 5h10z", "fill"), pass: svgMark("m3.5 8.5 3 3 6-7"), fail: svgMark("m4.5 4.5 7 7m0-7-7 7") };
const arrow = (v) => (v > 0 ? MARK.up : v < 0 ? MARK.down : "");
// Times are the browser's own, while the desk's written explanations use UTC: every clock names its zone.
const dt = (ts) => ts ? new Date(ts * 1000).toLocaleString(LOCALE, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" }) : "–";
const zone = (ts) => new Intl.DateTimeFormat(LOCALE, { timeZoneName: "short" }).formatToParts(ts * 1000).find((part) => part.type === "timeZoneName").value;
const day = (ts) => ts ? new Date(ts * 1000).toLocaleDateString(LOCALE, { year: "numeric", month: "short", day: "numeric" }) : "–";
function ago(ts) {
  if (!ts) return "–";
  const s = Date.now() / 1000 - ts;
  if (s < 0) return "in " + until(ts);
  if (s < 60) return Math.round(s) + "s ago";
  if (s < 3600) return Math.round(s / 60) + "m ago";
  if (s < 86400) return Math.round(s / 3600) + "h ago";
  return Math.round(s / 86400) + "d ago";
}
function until(ts) {
  const s = ts - Date.now() / 1000;
  if (s <= 0) return "now";
  if (s < 3600) return Math.round(s / 60) + "m";
  if (s < 86400) return (s / 3600).toFixed(1) + "h";
  return (s / 86400).toFixed(1) + "d";
}
const authorLabel = (a) => esc(({ llm: "AI analyst", rules: "Rules engine", system: "System", operator: "Operator" }[a] || a));

async function api(path, opts = {}) {
  const init = { credentials: "same-origin", headers: {} };
  if (opts.body !== undefined) {
    init.method = "POST"; init.headers["Content-Type"] = "application/json"; init.headers["X-QD"] = "1";
    init.body = JSON.stringify(opts.body);
  } else if (opts.method) { init.method = opts.method; init.headers["X-QD"] = "1"; }
  const r = await fetch(path, init);
  if (r.status === 401 && path !== "/api/login") { showLogin(); throw new Error("login required"); }
  if (!r.ok) {
    let m = r.statusText;
    try { const d = (await r.json()).detail; m = Array.isArray(d) ? d.map((x) => x.msg).join("; ") : d || m; } catch {}
    throw new Error(m);
  }
  return r.json();
}
// Toasts stack in one live region; errors and results stay longer than confirmations.
// The caller states the tone; errors go through fail() so a success message is never painted red.
function toast(msg, opts = {}) {
  const tone = opts.tone || "info";
  let stack = $("#toasts");
  if (!stack) { stack = document.createElement("div"); stack.id = "toasts"; stack.className = "toast-stack"; stack.setAttribute("aria-live", "polite"); document.body.appendChild(stack); }
  if (opts.key) stack.querySelectorAll(`.toast[data-key="${opts.key}"]`).forEach((old) => old.remove());
  const t = document.createElement("div"); t.className = `toast ${tone}`;
  if (opts.key) t.dataset.key = opts.key;
  if (tone === "bad") t.setAttribute("role", "alert");
  t.innerHTML = `<span class="toast-dot" aria-hidden="true"></span><div class="toast-text"><b></b>${opts.detail ? "<small></small>" : ""}</div><button class="toast-x" aria-label="Dismiss">${MARK.fail}</button>`;
  t.querySelector("b").textContent = msg;
  if (opts.detail) t.querySelector("small").textContent = opts.detail;
  if (opts.exp) { t.classList.add("clickable"); t.dataset.exp = opts.exp; }
  const remove = () => { t.classList.add("out"); setTimeout(() => t.remove(), 200); };
  t.querySelector(".toast-x").onclick = (e) => { e.stopPropagation(); remove(); };
  stack.appendChild(t);
  while (stack.children.length > 4) stack.firstChild.remove();
  setTimeout(remove, opts.ms || (tone === "bad" ? 9000 : opts.detail ? 8000 : 4000));
}
const fail = (err, detail) => toast(err?.message || String(err), { tone: "bad", detail });

// A confirmation that states consequences. Enter on opening cancels; choose the action to confirm.
function confirmDialog({ title, body = "", confirm, tone = "primary" }) {
  return new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.className = `confirm-dialog ${tone}`;
    d.setAttribute("aria-labelledby", "confirm-title");
    d.innerHTML = `<form method="dialog"><h2 id="confirm-title"></h2><div class="confirm-body">${body}</div>
      <div class="confirm-actions"><button class="btn" value="cancel">Cancel</button><button class="btn ${tone === "danger" ? "danger solid" : "primary"}" value="ok"></button></div></form>`;
    d.querySelector("h2").textContent = title;
    d.querySelector("[value=ok]").textContent = confirm;
    d.addEventListener("close", () => { resolve(d.returnValue === "ok"); d.remove(); });
    document.body.appendChild(d);
    d.showModal();
    d.querySelector("[value=cancel]").focus();
  });
}
const icon = {
  alert: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5m0 3.5v.01"/><path d="M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0Z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5v14M15 5v14"/></svg>',
  info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8.5v.01"/></svg>',
  stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>',
};

// Journal entries worth interrupting the operator for (research outcomes, trades, risk).
function notifyFromJournal(j) {
  if (j.author === "operator") return;  // the operator's own action already got its confirmation
  const { kind, title: t } = journalPresentation(j), refs = j.refs || {};
  const research = j.kind === "research" || j.kind === "decision" || (j.kind === "test" && /^Re-judged/.test(t));
  const failed = j.kind === "system" && /failed|paused|could not/i.test(t);
  if (!(research || failed || j.kind === "fill" || j.kind === "risk")) return;
  const tone = j.kind === "risk" || failed ? "bad" : kind === "probe" ? "probe" : /^(Allocating|New strategy live)/.test(t) || j.kind === "fill" ? "good" : "info";
  const body = Array.isArray(refs.trade_checks) ? "See the journal for recorded evidence and the analyst’s rationale." : readable(j.body);
  toast(readable(t), { tone, detail: body.slice(0, 160) + (body.length > 160 ? "…" : ""), exp: refs.experiment_id });
}
const CTL_MSG = { research_nasdaq: ["NASDAQ research started", "Takes about a minute. You'll get a notification with the result."],
  research_crypto: ["Crypto research started", "Takes about a minute. You'll get a notification with the result."],
  flatten_all: ["Flatten-all requested", "Positions close at the next usable quotes."] };
function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
const outlineIcon = (path) => `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
const researchIcon = outlineIcon('<path d="M9 3h6m-5 0v6L4 19a1.4 1.4 0 0 0 1.2 2h13.6a1.4 1.4 0 0 0 1.2-2L14 9V3M7 15h10"/>');
function emptyState(title, description, action = "") {
  return `<div class="empty-state"><span class="empty-symbol">${researchIcon}</span><h3>${esc(title)}</h3><p>${esc(description)}</p>${action}</div>`;
}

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
function selectTab(key, { hash = true } = {}) {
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
function goTo(key, { hash = true } = {}) {
  setDeskMenu(false);
  drawerRequest++;
  closeDrawer?.({ keepHash: true, restoreFocus: false });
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

// ---------------------------------------------------------------- auth
function stopUpdates() {
  state.timers.forEach(clearInterval); state.timers = [];
  if (state.es) { state.es.close(); state.es = null; }
}
function showLogin() {
  stopUpdates(); drawerRequest++; closeDrawer?.({ keepHash: true, restoreFocus: false });
  $("#feed").replaceChildren(); state.journal = [];
  stopBriefing(); $("#briefing-text").open = false; $("#briefing-text ol").replaceChildren();
  $("#app").classList.add("hidden"); $("#login-view").classList.remove("hidden");
  $("#login-back").classList.toggle("hidden", !state.publicView);
}
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try { await api("/api/login", { body: { password: $("#login-pw").value } }); $("#login-pw").value = ""; $("#login-err").textContent = ""; await boot(); }
  catch (err) { $("#login-err").textContent = err.message; }
});
$("#btn-logout").addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST" });
    if (state.publicView) await boot(); else { showLogin(); $("#login-pw").focus(); }
  } catch (err) { fail(err); }
});
$("#btn-signin").addEventListener("click", () => { showLogin(); $("#login-pw").focus(); });
$("#login-back").addEventListener("click", () => { $("#login-err").textContent = ""; boot(); });

// ---------------------------------------------------------------- theme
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

// ---------------------------------------------------------------- top bar & alerts
const clock24 = (ts, seconds = false) => new Date(ts * 1000).toLocaleTimeString(undefined,
  { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hourCycle: "h23" }) + (seconds ? ` ${zone(ts)}` : "");
function renderBadges(s) {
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
function renderAlerts(s) {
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
  if (c.drawdown_halt) a.push(["critical", icon.alert, `<b>Max drawdown limit reached.</b> New risk is halted until ${isOperator() ? `you reset it in <a href="#limits" data-nav="system">Limits &amp; system</a>` : "the operator resets it"}.`]);
  if (c.system_halt) a.push(["critical", icon.alert, `<b>Ledger integrity check failed at startup.</b> New buys are blocked.${isOperator() ? ' See <a href="#limits" data-nav="system">Limits &amp; system</a>.' : ""}`]);
  if (!s.worker.alive) a.push(["critical", icon.alert, "<b>The background worker is not running,</b> so nothing is being researched or traded. Check the worker service."]);
  if (!s.mode.alpaca_configured && s.mode.market_data !== "synthetic") a.push(["warning", icon.alert, "<b>NASDAQ data is not configured</b> (Alpaca keys missing). NASDAQ research and trading are stopped; crypto continues."]);
  if (s.data.problems.length) a.push(["warning", icon.alert, `<b>Data unavailable or stale:</b> ${s.data.problems.slice(0, 6).map((d) => esc(d.key)).join(", ")}${s.data.problems.length > 6 ? "…" : ""}. Dependent actions are stopped.`]);
  if (s.mode.llm === "demo" && !demoAcknowledged()) a.push(["info", icon.info, `<button type="button" class="alert-x" data-ack-demo aria-label="Hide the demo notice; the DEMO badge stays">Got it</button><b>Demo mode.</b> A deterministic rules engine stands in for the AI analyst; its entries are labelled “Rules engine”. Research, tests and trading are real computations.
    ${isOperator() ? `<details class="alert-more"><summary>Connect an AI provider</summary>Set <code>QD_LLM_PROVIDER</code>, <code>QD_LLM_API_KEY</code> and <code>QD_LLM_MODEL</code> (or <code>ANTHROPIC_API_KEY</code>) in <code>.env</code>, then restart the worker.</details>` : ""}`]);
  const open = $("#alerts .alert-more")?.open;
  $("#alerts").innerHTML = a.map(([k, i, t]) => `<div class="alert ${k}"><span class="icon">${i}</span><div>${t}</div></div>`).join("");
  if (open && $("#alerts .alert-more")) $("#alerts .alert-more").open = true;
}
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
// The demo notice can be hidden once; the DEMO badge keeps the mode visible.
function demoAcknowledged() { try { return localStorage.getItem("qd-demo-ack") === "1"; } catch { return false; } }
document.addEventListener("click", (e) => {
  if (!e.target.closest("[data-ack-demo]")) return;
  try { localStorage.setItem("qd-demo-ack", "1"); } catch {}
  if (state.s) renderAlerts(state.s);
  $("#checkin").focus({ preventScroll: true });
});

// ---------------------------------------------------------------- KPIs
function renderKPIs(s) {
  const a = s.account;
  // With nothing invested the four tiles only say "$0": shrink them to a strip so the verdict leads.
  $("#kpis").classList.toggle("compact", !a.gross && !s.positions.length && !s.open_orders.length);
  const usage = limitUsage(a.exposure, s.limits.max_gross_pct), drawdown = limitUsage(a.drawdown, s.limits.max_drawdown_pct);
  const track = (value) => `<div class="metric-track ${value >= 100 ? "bad" : value >= 80 ? "warn" : ""}" aria-hidden="true"><span style="width:${value}%"></span></div>`;
  const k = [
    ["Account equity", money(a.equity), `${money(a.cash)} available cash`, '<rect x="3" y="5" width="18" height="15" rx="3"/><path d="M3 9h18m-5 5h2"/>', ""],
    ["Net P&L", `<span class="${signCls(a.pnl)}">${money(a.pnl)}</span>`, `<span class="${signCls(a.return)}">${pct(a.return)}</span> since inception`, '<path d="m3 17 6-6 4 4 8-10m-6 0h6v6"/>', ""],
    ["Gross exposure", pct(a.exposure, 1, false), `${money(a.gross)} / ${pct(s.limits.max_gross_pct, 0, false)} limit`, '<path d="M4 20V10m5 10V4m6 16v-7m5 7V7"/>', track(usage)],
    ["Current drawdown", `<span class="${a.drawdown < 0 ? "down" : ""}">${pct(a.drawdown, 2, false)}</span>`, `Halt at −${(s.limits.max_drawdown_pct * 100).toFixed(1)}%`, '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/>', track(drawdown)],
  ];
  $("#kpis").innerHTML = k.map(([l, v, sub, icon, meter]) => `<div class="kpi"><div class="label">${l}${outlineIcon(icon)}</div><div class="value">${v}</div><div class="sub">${sub}</div>${meter}</div>`).join("");
  $("#performance-stats").innerHTML = `
    <div class="performance-stat"><div class="label">vs. benchmarks at the same exposure</div><div class="value" id="equity-matched">–</div><small id="equity-matched-note"></small></div>
    <div class="performance-stat"><div class="label">vs. ${esc(a.benchmark_symbol)} fully invested</div><div class="value" id="equity-difference">–</div><small id="equity-comparison"></small></div>
    <div class="performance-stat"><div class="label">Fees paid</div><div class="value">${money(a.fees_paid, 2)}</div><small>${s.counts.fills} fills · ${s.counts.orders} orders</small></div>
    <div class="performance-stat"><div class="label">Crypto exposure</div><div class="value">${money(a.crypto_gross)}</div><small>Equity high-water mark ${money(a.peak)}</small></div>
    ${a.idle.value || a.idle.pnl ? `<div class="performance-stat" id="idle-stat"><div class="label">Strategies' own P&amp;L</div><div class="value ${signCls(a.pnl - a.idle.pnl)}">${money(a.pnl - a.idle.pnl, 2)}</div>
      <small>Idle cash in ${esc(a.idle.symbol)}: ${money(a.idle.value)} held, ${money(a.idle.pnl, 2)} P&amp;L, not counted here</small></div>` : ""}`;
  renderEquityComparison(equityInRange(state.equityRows, state.equityRange, Date.now() / 1000));
}

// ---------------------------------------------------------------- equity chart
function themedChartOptions() {
  return {
    layout: { background: { type: "solid", color: cssVar("--surface-1") }, textColor: cssVar("--text-secondary"), fontFamily: cssVar("--mono") || "monospace", fontSize: 12, attributionLogo: false },
    grid: { vertLines: { visible: false }, horzLines: { color: cssVar("--border"), style: 2 } },
    rightPriceScale: { borderVisible: false },
    timeScale: { borderVisible: false, timeVisible: true,
      // 24-hour times; a day change reads "Nov 19", never a bare day number
      tickMarkFormatter: (t, type) => { const d = new Date(t * 1000);
        return type <= 1 ? d.toLocaleDateString(LOCALE, { month: "short", year: "numeric" })
          : type === 2 ? d.toLocaleDateString(LOCALE, { month: "short", day: "numeric" })
          : d.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); } },
    crosshair: { mode: 0 },
    // Enough decimals for the visible range: a flat $100,000 account must not show "$100,000" four times.
    localization: { timeFormatter: dt, priceFormatter: (v) => Math.abs(v) >= 1000
      ? "$" + v.toLocaleString(LOCALE, { minimumFractionDigits: state.equityDecimals, maximumFractionDigits: state.equityDecimals })
      : Math.abs(v) < 1 ? String(Number(v.toPrecision(4))) : v.toFixed(Math.abs(v) < 10 ? 3 : 2) },
  };
}
function ensureEquityChart() {
  if (state.charts.equity) return state.charts.equity;
  const el = $("#equity-chart");
  const chart = LightweightCharts.createChart(el, { ...themedChartOptions(), autoSize: true });
  // Benchmarks are muted dashed context; only the account carries a last-value label (no label collisions).
  const mk = (v, style) => chart.addLineSeries({ color: cssVar(v), lineWidth: 1.5, lineStyle: style, priceLineVisible: false, lastValueVisible: false });
  // The account line is ink; it takes the reserved live cyan only while capital is actually deployed.
  const area = () => { const live = (state.s?.positions.length || 0) > 0;
    return { lineColor: cssVar(live ? "--live" : "--text-primary"), topColor: live ? cssVar("--live-soft") : "rgba(0,0,0,0)", bottomColor: "rgba(0,0,0,0)" }; };
  const bench = mk("--series-2", 2), btc = mk("--series-3", 1);  // dashed QQQ, dotted BTC  // added first so the account line draws on top
  const own = mk("--series-1", 0);  // the account without idle cash in QQQ; empty until some was held
  const acct = chart.addAreaSeries({ ...area(), lineWidth: 2.5, priceLineVisible: false, lastValueVisible: true });
  const c = { chart, acct, bench, btc, own };
  c.theme = () => { chart.applyOptions(themedChartOptions()); c.acct.applyOptions(area()); c.bench.applyOptions({ color: cssVar("--series-2") }); c.btc.applyOptions({ color: cssVar("--series-3") }); c.own.applyOptions({ color: cssVar("--series-1") }); };
  chart.subscribeCrosshairMove((p) => {
    if (!p || !p.time) { $("#equity-tip").textContent = ""; return; }
    const g = (ser) => { const d = p.seriesData.get(ser); return d ? money(d.value) : "–"; };
    $("#equity-tip").textContent = `${dt(p.time)}   Account ${g(c.acct)}   ${state.s?.account.benchmark_symbol || "QQQ"} ${g(c.bench)}   BTC ${g(c.btc)}${p.seriesData.get(c.own) ? `   Without idle QQQ ${g(c.own)}` : ""}`;
  });
  state.charts.equity = c;
  return c;
}
async function loadEquity() {
  state.equityRows = await api("/api/equity");
  // A hidden chart is 0 px wide, which breaks its time range. goTo draws it when the overview opens.
  if ($("#dashboard").dataset.view === "overview") renderEquity();
  if (state.s) renderPipeline(state.s);  // the benchmark comparisons show the desk's own line
  renderFloor();
  if (timeView) renderTimeLine(timeView);
}
function renderEquityComparison(rows) {
  if (!$("#equity-difference")) return;
  const compared = benchmarkRows(rows), comparison = equityComparison(compared, state.s?.last_fill_ts);
  const since = compared.length < rows.length ? `since ${dt(compared[0].ts)}` : "";
  $("#equity-difference").textContent = !comparison ? "–" : comparison.uninvested ? "Uninvested" : pct(comparison.difference).replace("%", " pp");
  $("#equity-comparison").textContent = !comparison ? "Needs two chart snapshots with benchmark values." : comparison.uninvested
    ? `Account held cash ${since || "all range"} (no positions, no fills); ${state.s?.account.benchmark_symbol || "QQQ"} ${pct(comparison.benchmark)}.`
    : `${cap(since) || "Chart range"} · Account ${pct(comparison.account)} · Benchmark ${pct(comparison.benchmark)}`;
  // How much of the gap is just sitting in cash: the benchmark scaled to the desk's own exposure.
  const bs = state.s?.account.benchmark_symbol || "QQQ";
  $("#equity-matched").textContent = !comparison || comparison.matchedDifference == null ? "–" : pct(comparison.matchedDifference).replace("%", " pp");
  const mix = comparison ? `Average exposure ${pct(comparison.avgExposure, 1, false)}${comparison.cryptoExposure > 0 ? ` (stocks ${pct(comparison.stockExposure, 1, false)}, crypto ${pct(comparison.cryptoExposure, 1, false)})` : ""}` : "";
  $("#equity-matched-note").textContent = !comparison ? "" : comparison.matched == null
    ? `${mix} · not shown: no ${comparison.matchedMissing.map((m) => m === "stock" ? bs : "BTC-USD").join(" or ")} price for part of the range while the account held that asset`
    : `${mix} · matched benchmark ${pct(comparison.matched)}`;
  $("#equity-matched-note").title = `Between chart snapshots, the account's stock share of equity is held in ${bs}, its crypto share in BTC-USD, and the rest in cash, using the earlier snapshot's exposure. Approximate: it uses the snapshots shown in the chart range.`;
}
function dateSpan(start, end) {
  return day(start) === day(end) ? day(start) : `${day(start)} – ${day(end)}`;
}
function renderEquity() {
  const rows = equityInRange(state.equityRows, state.equityRange, Date.now() / 1000);
  const idle = rows.some((r) => r.idle_pnl);
  if (idle) for (const r of rows) r.own = r.equity - (r.idle_pnl || 0);
  const values = rows.flatMap((r) => [r.equity, r.benchmark_equity, r.crypto_benchmark_equity]).filter((v) => v != null);
  const spread = values.length ? Math.max(...values) - Math.min(...values) : 0;
  const decimals = spread < 20 ? 2 : spread < 200 ? 1 : 0;
  if (decimals !== state.equityDecimals) { state.equityDecimals = decimals; state.charts.equity?.chart.applyOptions(themedChartOptions()); }
  const c = ensureEquityChart();
  const ser = (f) => {
    const out = [];
    for (const r of rows) {
      if (r[f] == null) continue;
      const t = Math.floor(r.ts);
      if (out.length && out.at(-1).time === t) out.at(-1).value = r[f];
      else out.push({ time: t, value: r[f] });
    }
    return out;
  };
  c.acct.setData(ser("equity")); c.bench.setData(ser("benchmark_equity")); c.btc.setData(ser("crypto_benchmark_equity")); c.own.setData(idle ? ser("own") : []);
  $("#equity-tip").textContent = "";
  const note = $("#equity-range-note");
  note.classList.toggle("hidden", rows.length > 0);
  $("#equity-chart").classList.toggle("collapsed", rows.length === 0);
  note.textContent = !state.equityRows.length ? "No equity snapshots yet. The worker records the account once per minute." :
    "No snapshots in this period. Choose All to see the recorded history.";
  c.chart.timeScale().fitContent();
  // leave room so the first time label is not clipped at the left edge
  requestAnimationFrame(() => {
    const ts = c.chart.timeScale(), range = ts.getVisibleLogicalRange();
    // pad by pixels, not a share of the range, so narrow phones keep the first label whole
    const perPx = (range?.to - range?.from) / Math.max(1, $("#equity-chart").clientWidth - 70);
    if (range) ts.setVisibleLogicalRange({ from: range.from - Math.max(1, perPx * 30), to: range.to + Math.max(1, perPx * 18) });
  });
  const bs = state.s?.account.benchmark_symbol || "QQQ";
  const live = (state.s?.positions.length || 0) > 0;
  c.acct.applyOptions({ lineColor: cssVar(live ? "--live" : "--text-primary"), topColor: live ? cssVar("--live-soft") : "rgba(0,0,0,0)" });
  $("#equity-legend").innerHTML = [[live ? "--live" : "--text-primary", "Account (net of costs)", ""], ["--series-2", `${bs} buy & hold`, "dashed"], ["--series-3", "BTC-USD buy & hold", "dotted"], ...(idle ? [["--series-1", "Account without idle cash in QQQ", ""]] : [])]
    .map(([v, l, k]) => `<span><span class="sw ${k}" style="--sw:var(${v})"></span>${esc(l)}</span>`).join("") +
    `<a class="chart-credit" href="https://www.tradingview.com/lightweight-charts/" target="_blank" rel="noopener">Charts: TradingView Lightweight Charts</a>`;
  $("#equity-since").textContent = rows.length ? `${dateSpan(rows[0].ts, rows.at(-1).ts)} · times in ${zone(rows.at(-1).ts)}` : "No recorded marks in this period";
  $("#equity-chart").setAttribute("aria-label", `Account equity, ${bs} and BTC-USD benchmarks · ${$("#equity-since").textContent}`);
  renderEquityComparison(rows);
}
$("#equity-ranges").addEventListener("click", (event) => {
  const button = event.target.closest("[data-range]");
  if (!button) return;
  state.equityRange = button.dataset.range;
  $("#equity-ranges").querySelectorAll("button").forEach((item) => {
    item.classList.toggle("active", item === button); item.setAttribute("aria-pressed", String(item === button));
  });
  renderEquity();
});

// ---------------------------------------------------------------- desk view
const actionTime = (n) => n.at == null ? "" :
  `<span class="muted num">${until(n.at) === "now" ? "now" : "in " + until(n.at)}</span>`;
function renderNow(s) {
  const a = displayedActivity(s);
  const nexts = (a.next_actions || []).slice(0, 4);
  $("#now").innerHTML = `
    <div class="now-activity act-${esc(a.activity || "starting")}">${esc(cap(a.activity || "starting"))}</div>
    <div class="now-detail">${esc(readable(a.detail))}${a.updated_at ? ` <span class="muted">· ${ago(a.updated_at)}</span>` : ""}</div>
    ${s.open_orders.length && !s.controls.emergency_stop ? `<div class="now-orders"><b>${s.open_orders.length}</b> open order${s.open_orders.length > 1 ? "s" : ""} waiting for a fill</div>` : ""}
    <ul class="next-list">${nexts.map((n) => `<li><span>${esc(readable(n.what))}</span>${actionTime(n)}</li>`).join("")}</ul>`;
}
const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);

// ---------------------------------------------------------------- pipeline: why the desk is (not) trading
// Keep native disclosures mounted. Skip unchanged sections so a storage update
// doesn't disturb text selection or keyboard focus on a candidate or gate.
const pipelineMarkup = new WeakMap();
function updatePipelineSection(selector, html) {
  const section = $(selector);
  // A submitted manual probe temporarily disables its button until refresh.
  if (pipelineMarkup.get(section) === html && !section.querySelector("[data-probe]:disabled")) return;
  section.innerHTML = html;
  pipelineMarkup.set(section, html);
}

// A return line over time, with a rule at zero. Points are [ts, return].
function spark(points, label) {
  if (points.length < 2) return `<span class="muted">–</span>`;
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const x0 = Math.min(...xs), w = Math.max(...xs) - x0 || 1, top = Math.max(0, ...ys), h = top - Math.min(0, ...ys) || 1;
  const y = (v) => (2 + (top - v) / h * 24).toFixed(1);
  return `<svg class="spark ${signCls(ys.at(-1))}" viewBox="0 0 100 28" preserveAspectRatio="none" role="img" aria-label="${esc(label)}">
    <path class="zero" d="M0 ${y(0)}H100"/><path d="M${points.map(([t, v]) => `${((t - x0) / w * 100).toFixed(1)} ${y(v)}`).join("L")}"/></svg>`;
}
const pp = (v) => pct(v).replace("%", " pp");
const RIVAL_STYLE = {
  "Equal weight": "Holds everything in equal parts", "20-day trend": "Holds what is above its 20-day average",
  "Weekly momentum": "Holds the 5 biggest 20-day risers", "Dip buyer": "Buys sharp drops, sells the recovery",
  "Breakout chaser": "Buys new 20-day highs, sells 10-day lows", "Low volatility": "Holds the 5 calmest symbols",
};
function forwardTables(s) {
  const { sleeves = [], baselines = [] } = s.pipeline.forward || {};
  const table = (caption, heads, rows) => `<div class="tbl-scroll"><table class="tbl forward-tbl"><caption>${caption}</caption>
    <thead><tr>${heads.map((h, i) => `<th scope="col"${i > 1 ? ' class="r"' : ""}>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  const row = (name, sub, curve, label, cells) => `<tr><th scope="row">${name}<div class="muted cell-sub">${sub}</div></th>
    <td>${spark(curve || [], `${label}: return since the start`)}</td>${cells.map((c) => `<td class="r num">${c}</td>`).join("")}</tr>`;
  const ret = (v) => `<span class="${signCls(v)}">${pct(v)}</span>`;
  const league = leagueRows(baselines, s.account, state.equityRows, s.now);
  const desk = league.find((b) => b.desk), ranked = league.filter((b) => b.rank).length;
  const why = !desk.invested ? "your desk has not invested yet" : desk.excess == null ? "no benchmark to compare your desk with" : desk.days < LEAGUE_DAYS ? `your desk is ranked after ${LEAGUE_DAYS} days` : "nothing to rank your desk against yet";
  const heads = ["Name", "Since start", "Period", "Exposure", "Return", "Vs. benchmark", "Worst drawdown", "Costs", "Closed trades"];
  const share = (v) => v == null ? "–" : pct(v, v < 0.1 ? 1 : 0, false), life = (b) => b.days >= 1 ? `${Math.floor(b.days)} d` : "under 1 d";
  const books = (rows) => rows.map((b) => { const place = b.rank ? `${b.rank}. ` : "";
    return b.desk ? row(`${place}<b>Your desk</b>`, `The AI analyst's account${s.account.idle.pnl ? ", without idle cash in QQQ" : ""}${b.started ? ` · since ${day(b.started)}` : ""}`, b.curve, b.name,
      [life(b), share(b.exposure), ret(b.total_return), b.excess == null ? "–" : pp(b.excess), pct(b.drawdown), "–", "–"])
      : row(`${place}${esc(b.name)}`, `${esc(RIVAL_STYLE[b.name] || "")}<br>${esc(b.venue)} · ${b.symbols.length} symbols${b.speculative?.length ? ` (${b.speculative.length} speculative)` : ""} · since ${day(b.started)}`,
        b.curve, `${b.venue} ${b.name}`, [life(b), share(b.exposure), ret(b.total_return), pp(b.excess), pct(b.drawdown), money(b.fees + b.slippage), b.completed]); });
  const cash = league.filter((b) => !b.invested);
  return { rank: !baselines.length ? "not started" : desk.rank ? `your desk is ${desk.rank} of ${ranked}` : why,
    sleeves: sleeves.length ? table("Strategies and probes", ["Name", "Since start", "Return", "P&amp;L"], sleeves.map((b) => row(
      `<a href="#" data-strat="${b.id}">${esc(strategyName(b.name))}</a>`, `${b.probe ? "Probe" : "Validated"} · ${esc(b.venue)} · since ${dt(b.started_at)}`,
      b.curve, strategyName(b.name), b.unit_return == null ? ["waiting", "–"] : [ret(b.unit_return), money(b.pnl)]))) : `<p class="muted">No strategy or probe has started yet.</p>`,
    league: baselines.length ? `<p class="secondary section-lead">Return minus each book's own benchmark over its own period. Periods and exposure differ, so read them together. A book is ranked once it has ${LEAGUE_DAYS} days of records and has invested.</p>
      ${cash.length < league.length ? table("Benchmark comparisons", heads, books(league.filter((b) => b.invested))) : ""}
      ${cash.length ? table("Not invested yet, so nothing to compare", heads, books(cash)) : ""}` : `<p class="muted">The comparison books start with the next market update.</p>` };
}

// ---------------------------------------------------------------- trading floor
const MOOD = { stopped: "Stopped", offline: "Away", asleep: "Asleep", paused: "On a break", trading: "Trading", researching: "Researching", testing: "Testing",
  celebrating: "Celebrating", panicking: "Panicking", watching: "Watching" };
// Who sits in each of the four lists in #floor-rooms, in page order, and what an empty one says.
const FLOOR_ROOMS = [[(p) => p.role === "analyst"], [(p) => ["strategy", "probe"].includes(p.role), "No strategy or probe is live, so these desks are empty."],
  ...["NASDAQ", "CRYPTO"].map((venue) => [(p) => p.role === "rival" && p.venue === venue, "The comparison books start with the next market update."])];
const stillFloor = matchMedia("(prefers-reduced-motion: reduce)");
const floorDesks = new Map();  // key -> { el, person }: desks stay mounted, so an update never drops keyboard focus
let floorTimer = null, floorFrame = 0, floorColors = {}, floorNoted = null;
$("#floor-key").innerHTML = `<p class="secondary">Everything here follows stored records and moves nothing. The first rule that fits wins.</p><dl>${[
  ["Stopped", "An emergency stop, the drawdown limit or an integrity halt is on. Rivals stop with the floor here, but their simulated books keep updating."],
  ["Away", "The worker is offline."], ["Asleep", "Their market is closed."],
  ["Trading", "An order is open, or one filled in the last 15 minutes."], ["Researching, testing", "The analyst's recorded activity."],
  ["Celebrating", `Their own result rose ${pct(FLOOR_MOVES.own, 0, false)} or more in about a day.`],
  ["Panicking", `Stocks fell ${pct(FLOOR_MOVES.NASDAQ, 1, false)} or crypto fell ${pct(FLOOR_MOVES.CRYPTO, 0, false)} in about a day, or their own result fell ${pct(FLOOR_MOVES.own, 0, false)}.`],
  ["On a break", "The agent is paused. Rivals carry on."], ["Watching", "None of the above."]].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
function renderFloor(s = state.s) {
  if (!s || $("#dashboard").dataset.view !== "floor") return;
  const cast = floorCast(s, state.equityRows), markets = floorMarkets(s, state.equityRows);
  const reading = (name, { open, move }, note = open ? "open" : "closed") => `<div><dt>${esc(name)} <span>${note}</span></dt>
    <dd class="${!move?.change ? "" : move.change < 0 ? "fell" : "rose"}">${move ? pct(move.change) : "–"}</dd><dd class="since">${move ? `since ${dt(move.since)}` : "no recent reading"}</dd></div>`;
  updatePipelineSection("#floor-board", reading(`Stocks ${s.account.benchmark_symbol}`, markets.NASDAQ) + reading("Crypto BTC", markets.CRYPTO) + reading("Your desk", markets.desk, "equity"));
  for (const [key, { el }] of floorDesks) if (!cast.some((p) => p.key === key)) { el.remove(); floorDesks.delete(key); }
  document.querySelectorAll("#floor-rooms ul").forEach((list, room) => {
    const [belongs, empty] = FLOOR_ROOMS[room], people = cast.filter(belongs);
    const free = !people.length || room === 0 ? 0 : (columns(list) - people.length % columns(list)) % columns(list);
    if (!people.length) { if (!list.querySelector(".muted")) list.innerHTML = `<li class="muted">${empty}</li>`; return; }
    list.querySelector(".muted")?.remove();
    people.forEach((person, i) => {
      let desk = floorDesks.get(person.key);
      if (!desk) {
        const el = document.createElement("li"), w = personWidth(person.role);
        el.innerHTML = `<a class="floor-desk"><canvas width="${w}" height="${PERSON_H}" style="--w:${w}" aria-hidden="true"></canvas><b></b><span></span></a>`;
        el.querySelector("b").textContent = person.name;
        floorDesks.set(person.key, desk = { el });
        for (const [on, off] of [["focus", "blur"], ["pointerenter", "pointerleave"]]) {
          el.firstChild.addEventListener(on, () => { floorNoted = person.key; floorNote(); });
          el.firstChild.addEventListener(off, () => { floorNoted = null; floorNote(); });
        }
      }
      desk.person = person;
      const link = desk.el.firstChild, exp = person.experiment;
      link.className = `floor-desk ${person.mood} ${person.role}`;
      link.href = person.id ? `#strategy-${person.id}` : person.role === "rival" ? "#pipeline" : exp ? `#experiment-${exp}` : "#journal";
      for (const [k, v] of Object.entries({ strat: person.id, nav: person.role === "rival" ? "pipeline" : person.role === "analyst" && !exp ? "journal" : null, exp, league: person.role === "rival" ? "1" : null })) {
        if (v) link.dataset[k] = v; else delete link.dataset[k];
      }
      link.setAttribute("aria-label", `${person.name}, ${floorRole(person)}. ${MOOD[person.mood]}. ${person.why}`);
      if (link.lastChild.textContent !== MOOD[person.mood]) link.lastChild.textContent = MOOD[person.mood];
      if (list.children[i] !== desk.el) list.insertBefore(desk.el, list.children[i] || null);
    });
    const spare = list.querySelectorAll(".floor-free");
    for (let i = free; i < spare.length; i++) spare[i].remove();
    for (let i = spare.length; i < free; i++) list.insertAdjacentHTML("beforeend", `<li class="floor-free" aria-hidden="true"><canvas width="48" height="${PERSON_H}" style="--w:48"></canvas></li>`);
  });
  floorNote();
  paintFloor();
}
const columns = (list) => getComputedStyle(list).gridTemplateColumns.split(" ").length;
const floorRole = (p) => p.role === "analyst" ? "runs the desk" : `${p.venue === "NASDAQ" ? "stocks" : "crypto"} ${p.role}`;
// The person pointed at or focused, else how many people are in each mood.
function floorNote() {
  const p = floorDesks.get(floorNoted)?.person;
  if (!p) {
    const moods = [...floorDesks.values()].map((desk) => desk.person.mood);
    $("#floor-note").textContent = Object.entries(MOOD).map(([k, label]) => [moods.filter((m) => m === k).length, label.toLowerCase()]).filter(([n]) => n).map(([n, label]) => `${n} ${label}`).join(" · ");
    return;
  }
  const opens = p.id ? "the strategy record" : p.role === "rival" ? "the benchmark comparisons" : p.experiment ? `experiment #${p.experiment}` : "the journal";
  $("#floor-note").innerHTML = `<b>${esc(p.name)}</b> · ${esc(MOOD[p.mood])}. ${esc(p.why)} <span class="muted">Opens ${opens}.</span>`;
}
function paintFloor() {
  const wall = $("#floor-wall"), h = 44, scale = wall.clientHeight / h, w = Math.ceil(wall.clientWidth / scale);
  if (!scale) return;
  const board = $("#floor-board"), left = Math.floor(board.offsetLeft / scale), right = Math.ceil((board.offsetLeft + board.offsetWidth) / scale);
  floorColors = Object.fromEntries(["wall", "wallEdge", "skirting", "frame", "sill", "day", "night", "cloud", "cityDay", "cityNight", "paneDay", "shadow", "chair", "desk0", "desk1", "desk2", "desk3",
    "metal", "screen", "screenOff", "glass", "steam", "dim", "neutral", "good", "bad", "probe"].map((k) => [k, cssVar(`--fl-${k}`)]));
  wall.width = w; wall.height = h;
  drawWall(wall.getContext("2d"), w, h, [[0, left], [right, w]], state.s.sessions.NASDAQ.open, floorColors);
  document.querySelectorAll(".floor-free canvas").forEach((canvas) => drawFreeDesk(canvas.getContext("2d"), floorColors));
  drawFloor();
}
function drawFloor() {
  for (const { el, person } of floorDesks.values()) drawPerson(el.querySelector("canvas").getContext("2d"), person, stillFloor.matches ? null : floorFrame, floorColors);
}
// Runs only while someone can see it, and never with reduced motion.
function animateFloor() {
  clearInterval(floorTimer); floorTimer = null;
  if ($("#dashboard").dataset.view !== "floor" || document.hidden || stillFloor.matches) return;
  floorTimer = setInterval(() => { floorFrame++; drawFloor(); }, 160);
}
document.addEventListener("visibilitychange", animateFloor);
stillFloor.addEventListener("change", () => { animateFloor(); renderFloor(); });
new ResizeObserver(() => renderFloor()).observe($("#floor-scene"));
state.charts.floor = { theme: () => renderFloor() };
// A rival's record is its row in the league, which sits folded in the pipeline.
$("#floor-rooms").addEventListener("click", (event) => {
  if (!event.target.closest("[data-league]")) return;
  const league = $("#pipeline-league").closest("details");
  league.open = true;
  setTimeout(() => { league.scrollIntoView({ block: "start" }); league.querySelector("summary").focus({ preventScroll: true }); });
});

function marketAdmission(venue, d) {
  const failures = Object.entries(d.failures);
  return `<section>
    <h3>${esc(venue)}</h3>
    <p>${d.proposals}&nbsp;proposed · ${d.tested}&nbsp;tested · ${d.waiting}&nbsp;waiting<br>
      ${d.funded}&nbsp;funded · ${d.ordered}&nbsp;ordered · ${d.filled}&nbsp;filled</p>
    ${failures.length ? `<table>
      <caption class="sr-only">${esc(venue)} admission checks</caption>
      <thead><tr><th scope="col">Gate</th><th scope="col">Failures</th><th scope="col">Sole blockers</th></tr></thead>
      <tbody>${failures.map(([key, n]) => `<tr><th scope="row">${esc(gateLabel(key))}</th>
        <td class="num">${n}</td><td class="num">${d.sole_blockers[key] || 0}</td></tr>`).join("")}</tbody>
    </table>` : `<p class="muted">No gate failures recorded.</p>`}
    <p><b>Probe blockers</b> · ${Object.entries(d.probe_blockers).map(([k,n]) => esc(k)+" ("+n+")").join(" · ") || "none"}</p>
  </section>`;
}

function renderPipeline(s) {
  const p = s.pipeline;
  if (!p) return;
  const v = tradingVerdict(s);
  const L = p.live;
  const unalloc = p.passed_unallocated ?? 0;
  const research = [
    ["Tested", p.finished, `${p.experiments} started`],
    ["Profitable on test", p.profitable, "net of costs"],
    ["Passed gates", p.passed, unalloc ? `${unalloc} not allocated` : p.passed ? "all allocated" : "none this week"],
  ];
  const trading = [
    ["Strategies", L.strategies, L.strategies ? (L.funded != null && L.approved != null && L.funded < L.approved - 1
      ? `${money(L.funded)} of ${money(L.approved)}` : `${money(L.funded ?? 0)} funded`) : "none live"],
    ["Probes", L.probes, L.probes ? `${money(L.probe_funded ?? 0)} on trial` : "none running"],
    ["Positions", s.positions.filter((x) => !x.idle).length, s.open_orders.length ? `${s.open_orders.length} order${s.open_orders.length > 1 ? "s" : ""} pending` : "open now"],
  ];
  const funnel = (title, steps, goal) => `<section class="funnel-group" aria-label="${esc(title)}"><h3 class="funnel-h">${esc(title)}</h3>
    <ol class="funnel${goal ? " flat" : ""}">${steps.map(([label, n, sub], i) => `<li class="${n > 0 ? "has" : ""}${goal && i === steps.length - 1 && n > 0 ? " goal" : ""}">
      <span class="funnel-n num">${n}</span><span class="funnel-label">${label}</span><small title="${esc(sub)}">${esc(sub)}</small></li>`).join("")}</ol></section>`;
  const maxFail = Math.max(1, ...p.gate_failures.map((g) => g.n));
  const probe = p.probe;
  const activeProbes = s.strategies.filter((strategy) => strategy.probe);
  const review = p.review_candidates ?? p.candidates.filter((c) => !c.operator_blocker);
  renderCheckin(s, v);
  updatePipelineSection("#pipeline-totals", `
    <div class="funnels">${funnel(`Research · last ${p.window_days} days`, research)}${funnel("Trading · now", trading, true)}</div>
    <p class="muted">SQLite ${num((s.storage?.database_bytes || 0)/1048576,1)} MiB · WAL ${num((s.storage?.wal_bytes || 0)/1048576,1)} MiB
      · Off-platform backups ${s.backups?.enabled ? esc(s.backups.result || "scheduled") : "disabled"}
      ${s.backups?.last_verified ? " · last verified " + dt(s.backups.last_verified) : ""}</p>`);
  const forward = forwardTables(s);
  updatePipelineSection("#pipeline-forward", `<p class="muted">Each series starts on its own date.</p>${forward.sleeves}`);
  $("#league-rank").textContent = forward.rank;
  updatePipelineSection("#pipeline-league", `
      <p class="muted">Each rival follows one fixed rule with its own simulated $100,000 and a symbol list frozen at its start. Rivals use no AI and never touch your account.
        Books start on different days, so the ranking uses “Vs. benchmark”: a book's return minus its own benchmark's since it started.</p>
      ${forward.league}`);
  $("#pipeline-days").textContent = p.window_days;
  updatePipelineSection("#pipeline-admission", `
      <p>A sole blocker is the only gate an experiment failed.</p>
      <div class="admission-markets">${Object.entries(p.venues || {}).map(([venue, d]) => marketAdmission(venue, d)).join("")}</div>
      <p class="muted">Top five wins divided by net closed profit can exceed 100%. Concentration is informational for probes.</p>
      ${p.candidates.map(c => `<p><a href="#" data-exp="${c.id}">Experiment #${c.id}</a> · execution ${esc(String(c.execution_version || "legacy"))} · ${c.deployment ?
        money(c.deployment.capital) + " replay · " + (c.deployment.reason ? esc(c.deployment.reason) :
        c.deployment.entries + " entries · exposure " + pct(c.deployment.exposure) + " · net " + pct(c.deployment.metrics.total_return)) +
        " · skips " + kv(c.deployment.skips) : "size unchecked"}</p>`).join("")}`);
  updatePipelineSection("#pipeline-body .pipeline-grid", `
      <div><h3>Active paper probes</h3>
        ${activeProbes.length ? `<ul class="cands">${activeProbes.map((s) => `<li><div class="cand-main">
          <a href="#" data-strat="${s.id}">${esc(strategyName(s.name))}</a>
          <small>${esc(s.venue)} · Forward paper test · ${esc(s.status)}</small></div></li>`).join("")}</ul>`
          : `<p class="muted">No paper probes running.</p>`}
        <h3>Candidates for review</h3>
        ${review.length ? `<ul class="cands review-candidates">${review.map((c) => `<li>
          <div class="cand-main"><a href="#" data-exp="${c.id}">#${c.id} ${esc(c.title)}</a>
            <small>${esc(c.venue)} · Sharpe ${num(c.sharpe)} · ${c.trades ?? "–"} trades · gates ${gateCount(c.n_checks, c.failed.length)}${c.passed && !c.allocated ? " · not allocated" : ""}</small></div>
           <div class="cand-result"><span class="cand-ret num ${signCls(c.test_return)}">Historical ${pct(c.test_return, 1)}</span>
            <small>${holdoutLabel(c.holdout_reuse_count, c.deflation_window_days, c.holdout_reuse_lifetime)}</small></div>
           ${c.failed.length ? `<span class="muted cand-gates">Failed: ${c.failed.map((g) => esc(gateLabel(g))).join(", ")}</span>` : ""}
           ${c.operator_blocker ? `<span class="muted cand-action">${esc(c.operator_blocker)}</span>` : !isOperator() ? "" :
             `<button class="btn small cand-action ${c.test_return > 0 && !c.probe_blocker ? "primary" : ""}" data-probe="${c.id}" title="${esc(c.probe_blocker ? "Automatic probe skipped: " + c.probe_blocker : "Start a manual probe now with a small paper allocation")}">Start manual probe…</button>`}</li>`).join("")}</ul>`
          : `<p class="muted">No recent experiments are available for a new manual probe.</p>`}</div>
      <div><h3>What blocks ideas</h3>
        ${p.gate_failures.length ? `<ul class="bars">${p.gate_failures.slice(0, 6).map((g) => `<li><span>${g.latest ? `<a href="#" data-exp="${g.latest}" title="Open the latest experiment that failed this gate (#${g.latest})">${esc(gateLabel(g.gate))}</a>` : esc(gateLabel(g.gate))}</span>
          <span class="bar" aria-hidden="true"><i style="width:${(g.n / maxFail * 100).toFixed(0)}%"></i></span><span class="num">${g.n}<span class="sr-only"> experiments</span></span></li>`).join("")}</ul>`
          : `<p class="muted">No gate failures recorded.</p>`}
        <p class="probe-rule">${probe.enabled ? `<b>Automatic probes on.</b> An idea with at least ${probe.min_test_trades} closed trades and ${probe.min_test_return <= 0 ? "a positive sealed-test return" : `a sealed-test return above ${pct(probe.min_test_return)}`} may get ${pct(probe.allocation_pct, 0, false)} of equity for up to ${probe.lifetime_days} days (max ${probe.max_active} at once, ${probe.per_venue_per_day} per market per day).`
          : `<b>Automatic probes off.</b> Eligible experiments can still be started manually.`}${isOperator() ? ` <a href="#limits" data-nav="system">Change</a>` : ""}</p></div>
    `);
  $("#pipeline-body").classList.remove("hidden");
}
// Phone check-in: is it trading, why, what happened last, what happens next. Shown above the KPIs on narrow screens.
function renderCheckin(s = state.s, v = s && tradingVerdict(s)) {
  if (!s) return;
  const last = state.journal.find((j) => j.kind !== "system");  // a restart is not news about the desk's work
  const { text, next, nextLabel } = checkinSummary(s, v);
  $("#checkin").className = `checkin ${esc(v.tone)}`;
  $("#checkin").innerHTML = `<div class="verdict ${esc(v.tone)}"><span class="verdict-dot" aria-hidden="true"></span><p>${esc(readable(text))}</p></div>
    <dl class="checkin-rows">
      ${last ? `<div><dt>Latest</dt><dd><a href="#journal" data-nav="journal">${rich(journalPresentation(last).title)}</a> <span class="muted num">${ago(last.ts)}</span></dd></div>` : ""}
      ${v.exp ? `<div><dt>Evidence</dt><dd><a href="#" data-exp="${esc(v.exp)}">Experiment #${esc(v.exp)}</a>${v.gates?.length ?
        ` <span class="muted">· failed ${v.gates.map((g) => esc(gateLabel(g))).join(", ")}</span>` : ""}</dd></div>` : ""}
      ${next ? `<div><dt>${esc(nextLabel)}</dt><dd>${esc(readable(next.what))} ${actionTime(next)}</dd></div>` : ""}
    </dl>`;
}

// ---------------------------------------------------------------- voice briefing
// The browser reads it aloud, one sentence at a time: some voices go silent in the middle of a long text.
const speech = window.speechSynthesis;
speech?.getVoices();  // the first call only asks for the list, which arrives later
let briefingRun = 0, briefingAsked = 0, briefingOn = false;
const BRIEFING_NOTE = $("#briefing-note").textContent;
function briefingState(on, note = BRIEFING_NOTE) {
  briefingOn = on;
  $("#briefing-play").innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${on ? "M6 6h12v12H6z" : "M7 4.5v15l12-7.5z"}"/></svg>${on ? "Stop" : "Play"}`;
  $("#briefing-play").setAttribute("aria-label", `${on ? "Stop" : "Play"} the voice briefing`);
  $("#briefing-note").textContent = note;
  $("#briefing-text .now")?.classList.remove("now");
}
function stopBriefing(note) {
  if (!briefingOn) return;
  briefingRun++;
  speech.cancel();
  briefingState(false, note);
}
async function writeBriefing() {
  const asked = ++briefingAsked;
  const lines = briefingScript(await api("/api/briefing"));
  if (asked === briefingAsked) $("#briefing-text ol").innerHTML = lines.map((line) => `<li>${esc(line)}</li>`).join("");
  return lines;
}
// An online voice sends the text to the browser maker's speech service, so ask before the first time.
async function onlineVoiceAllowed() {
  const key = "qd-online-voice";
  try { if (localStorage.getItem(key) === "1") return true; } catch {}
  const yes = await confirmDialog({ title: "Use an online voice?", confirm: "Read it aloud",
    body: "<p>This browser's only English voice is online. The briefing's text, with your account value, trades and strategy names, would go to its speech service.</p><p>You can read the text on the page without it. After a yes, this browser won't ask again.</p>" });
  if (yes) try { localStorage.setItem(key, "1"); } catch {}
  return yes;
}
async function playBriefing() {
  const run = ++briefingRun;
  briefingState(true, "Preparing");
  speech.cancel();
  speech.speak(new SpeechSynthesisUtterance(""));  // Safari only lets a tap start speech, and the figures load after it
  try {
    const lines = await writeBriefing();
    if (run !== briefingRun) return;
    $("#briefing-text").open = true;
    const voice = englishVoice(speech.getVoices());
    if (!voice) return stopBriefing("This browser has no English voice, so here is the text");
    if (!voice.localService && !await onlineVoiceAllowed()) return run === briefingRun && stopBriefing("Not read aloud, but the text is here");
    if (run !== briefingRun) return;
    briefingState(true, voice.localService ? "Playing" : "Playing with an online voice from your browser");
    lines.forEach((line, i) => {
      const part = new SpeechSynthesisUtterance(line);
      part.voice = voice; part.lang = voice.lang;
      part.onstart = () => {
        if (run !== briefingRun) return;
        $("#briefing-text .now")?.classList.remove("now");
        $("#briefing-text ol").children[i].classList.add("now");
      };
      part.onend = () => { if (run === briefingRun && i === lines.length - 1) stopBriefing(); };
      part.onerror = () => { if (run === briefingRun) stopBriefing("The browser could not play it, so here is the text"); };
      speech.speak(part);
    });
  } catch (err) {
    if (run === briefingRun) { stopBriefing(); fail(err); }
  }
}
if (speech) {
  briefingState(false);
  $("#briefing-play").addEventListener("click", () => briefingOn ? stopBriefing() : playBriefing());
  window.addEventListener("pagehide", () => stopBriefing());  // speech outlives the page otherwise
} else {
  $("#briefing-play").remove();
  $("#briefing-note").textContent = "This browser cannot read aloud, but the text is here";
}
$("#briefing-text").addEventListener("toggle", (e) => {
  if (e.target.open && !briefingOn) writeBriefing().catch(fail);  // opened by hand: figures from this moment
});

// ---------------------------------------------------------------- time machine
let timeAt = null, timeRun = 0, timeView = null, timeTimer = null, timeLoad = null, timeSteps = Promise.resolve(), timePicks = 0;
const timeRow = (title, note, value = "") => `<li><div><b>${title}</b>${note ? `<span>${note}</span>` : ""}</div>${value ? `<span class="num">${value}</span>` : ""}</li>`;
const TIME_STATUS = { live: "Live", waiting: "Waiting for money", retired: "Retired" };
function timeLabel() {
  $("#time-at").textContent = new Date(timeAt * 1000).toLocaleString(LOCALE, { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" });
  $("#time-slider").setAttribute("aria-valuetext", $("#time-at").textContent);
}
// While a moment loads, the figures on screen still belong to the one before it.
const timeBusy = (on) => document.querySelectorAll("#time-now, #time-grid").forEach((el) => el.setAttribute("aria-busy", on));
const travel = (at) => timeLoad = loadTime(at);
// Loads and shows one moment. While the slider moves, only the newest answer counts.
async function loadTime(at) {
  clearTimeout(timeTimer); timeTimer = null;
  timeAt = at;
  timeLabel(); timeBusy(true);
  const run = ++timeRun;
  try {
    const r = await api(`/api/rewind?at=${at}`);
    if (run !== timeRun) return;
    timeView = r;
    renderTime(r);
  } catch (err) {
    if (run !== timeRun) return;
    if (timeView) renderTime(timeView);  // back to the moment the figures belong to
    else { $("#time-at").textContent = ""; timeBusy(false); }
    if (err.message !== "login required") fail(err);
  }
}
// The account line stops at the chosen moment, so it cannot give away what came next.
function renderTimeLine(r) {
  const line = state.equityRows.filter((e) => e.ts <= r.at - 60);
  $("#time-line").style.width = `${(r.at - r.start) / (r.now - r.start || 1) * 100}%`;
  $("#time-line").innerHTML = line.length > 1 ? spark(line.map((e) => [e.ts, e.equity / line[0].equity - 1]), "") : "";
}
function renderTime(r) {
  const slider = $("#time-slider"), local = new Date((r.at - new Date(r.at * 1000).getTimezoneOffset() * 60) * 1000).toISOString().slice(0, 16);
  timeAt = r.at; timeBusy(false);
  slider.min = r.start; slider.max = r.now; slider.value = r.at; slider.disabled = false;
  timeLabel();
  if (document.activeElement !== $("#time-exact")) $("#time-exact").value = local;
  // Not disabled at the ends: a disabled button would drop the keyboard focus.
  for (const step of ["earlier", "later"]) $(`[data-step="${step}"]`).setAttribute("aria-disabled", r[step] == null);
  renderTimeLine(r);
  $("#time-summary").textContent = rewindSummary(r);
  const a = r.account, panel = (title, rows, empty) => `<section><h3>${title}</h3>${rows.length ? `<ul>${rows.join("")}</ul>` : `<p class="muted">${empty}</p>`}</section>`;
  const live = r.strategies.filter((s) => s.status !== "retired"), retired = r.strategies.length - live.length;
  $("#time-grid").innerHTML = panel("Account", a ? [timeRow("Account value", `recorded ${dt(a.at)}`, money(a.equity)), timeRow("Cash", "", money(a.cash)), timeRow("Invested", "", money(a.gross)),
      timeRow("Since the start", a.benchmark_return == null ? "" : `${esc(a.benchmark)} ${pct(a.benchmark_return)}`, pct(a.return))] : [], "No account record yet.") +
    panel("Holdings", r.positions.map((p) => timeRow(esc(p.symbol), `${qty(p.qty)} at ${p.mark == null ? "no recorded price yet" : "$" + px(p.mark)} · ${esc(strategyName(p.strategy))}`, money(p.value))), "Nothing was held.") +
    panel("Strategies and probes", [...live.map((s) => timeRow(esc(strategyName(s.name)), `${s.probe ? "Probe" : "Strategy"} #${s.id} · ${TIME_STATUS[s.status]}${s.allocation ? ` with ${money(s.allocation)}` : ""}`, s.pnl == null ? "" : money(s.pnl, 2))),
      ...(retired ? [timeRow(`${retired} retired by then`, "")] : [])], "None had been approved yet.") +
    panel("Open orders", r.orders.map((o) => timeRow(`${cap(esc(o.side))} ${esc(o.symbol)}`, `Order #${o.id}`, `${qty(o.filled)} of ${qty(o.qty)} filled`)), "No order was waiting.") +
    panel(`Research <small>${r.research.tested} tested, ${r.research.passed} passed</small>`, r.research.latest.map((e) => timeRow(esc(e.title), `#${e.id} · ${esc(EXP_STATUS[e.status] || cap(e.status))}`, e.test_return == null ? "" : pct(e.test_return))), "Nothing had been tested yet.") +
    panel("What the analyst believed", r.beliefs.map((b) => timeRow(esc(b.statement), `${MARKET_NAME[b.venue] || "Both markets"} · ${esc(b.confidence)} confidence`)), "No beliefs yet.") +
    `<section class="time-journal"><h3>Latest in the journal</h3>${r.journal.length ? `<ul>${r.journal.map((j) => `<li><time class="num">${dt(j.ts)}</time><details><summary>${rich(journalPresentation(j).title)}</summary><p>${rich(j.body) || "No more was written."}</p>${technical([j.title, j.body])}</details></li>`).join("")}</ul>` : '<p class="muted">Nothing had been written yet.</p>'}</section>`;
}
$("#time-slider").addEventListener("input", (e) => {
  timeAt = +e.target.value; timeLabel(); timeBusy(true); timeRun++; timePicks++;
  clearTimeout(timeTimer); timeTimer = setTimeout(() => travel(timeAt), 120);
});
$("#time-exact").addEventListener("change", (e) => { const at = Date.parse(e.target.value) / 1000; if (at) { timePicks++; travel(at); } });
$("#time-controls").addEventListener("submit", (e) => e.preventDefault());
$("#time-controls").addEventListener("click", (e) => {
  const step = e.target.closest("[data-step]")?.dataset.step, picks = timePicks;
  // One after the other: a step starts from the moment chosen last, so it waits until that one has loaded.
  // Choosing another moment meanwhile drops the steps still waiting.
  if (step) timeSteps = timeSteps.then(async () => {
    if (picks !== timePicks) return;
    if (timeTimer) travel(timeAt);
    await timeLoad;
    if (picks === timePicks && timeView?.[step] != null) await travel(timeView[step]);
  });
});

function evidenceLinks(ev) {
  return (ev || []).map((r) => {
    const [t, id] = String(r).split(":");
    if (t === "experiment") return `<a href="#" data-exp="${esc(id)}">${esc(readable(r))}</a>`;
    if (t === "strategy") return `<a href="#" data-strat="${esc(id)}">${esc(readable(r))}</a>`;
    if (t === "order") return `<a href="#" data-order="${esc(id)}">${esc(readable(r))}</a>`;
    return esc(readable(r));
  }).join(", ");
}
function renderBeliefs(s) {
  if (!s.beliefs.length) {
    $("#beliefs").innerHTML = `<div class="belief-placeholder"><span class="empty-symbol">${researchIcon}</span><div><b>Evidence before conviction.</b><p>No evidence-backed beliefs yet. A thesis only appears here when it cites an experiment, strategy, or trade record. Until then, the desk stays open-minded.</p></div></div>`;
    return;
  }
  $("#beliefs").innerHTML = s.beliefs.slice(0, 3).map((b) => `<div class="belief">
    <div><span class="conf">${esc(b.confidence)}</span>${rich(b.statement)}</div>
    <div class="evidence muted">Evidence: ${evidenceLinks(b.evidence)} · ${esc(b.venue || "")} · ${authorLabel(b.author)} · ${ago(b.ts)}</div></div>`).join("");
}

// ---------------------------------------------------------------- positions
const openPos = new Set();
function renderPositions(s) {
  const p = s.positions;
  $("#pos-summary").textContent = p.length ? `${p.length} position${p.length > 1 ? "s" : ""} · ${money(s.account.gross)}${s.account.short ? `, ${money(s.account.short)} of it short` : ""}` : "All cash";
  if (!p.length) {
    $("#positions").innerHTML = `<div class="empty compact">${s.strategies.length ?
      "All cash. Live sleeves are waiting for their entry rules on the next bar close." :
      "All cash. Nothing is live yet; see the pipeline above for why."}</div>`;
    return;
  }
  const rows = p.map((r, i) => {
    const key = `${r.strategy_id}:${r.symbol}`;
    const open = openPos.has(key);
    return `<tr class="clickable" data-pos="${esc(key)}">
      <td><button type="button" class="row-toggle" data-pos-toggle aria-expanded="${open}" aria-label="${open ? "Hide" : "Show"} why ${esc(r.symbol)} was ${r.qty < 0 ? "sold short" : "bought"} and its exit rules">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg><b>${esc(r.symbol)}</b></button><div class="muted cell-sub">${esc(r.venue)}${r.qty < 0 ? " · short" : ""}</div></td>
      <td>${esc(strategyName(r.strategy))}${r.probe ? ' <span class="probe-chip">probe</span>' : ""}</td>
      <td class="r num">${qty(r.qty)}</td>
      <td class="r num">${px(r.avg_cost)}</td>
      <td class="r num">${px(r.mark)}</td>
      <td class="r num">${money(r.value)}</td>
      <td class="r num ${signCls(r.unrealized)}">${arrow(r.unrealized)}${money(r.unrealized, 2)}<div class="cell-sub">${pct(r.unrealized_pct)}</div></td>
      <td class="r num">${pct(r.weight, 1, false)}</td>
    </tr>
    ${open ? `<tr class="detail-row"><td colspan="8"><p class="secondary mark-source">Marked at ${px(r.mark)} · ${esc((r.mark_basis || "basis not recorded").replaceAll("_", " "))} · ${ago(r.mark_as_of)} (${dt(r.mark_as_of)})</p><div class="detail-grid">
      <div><h4>Why I entered (recorded before the fill)</h4><div class="pre">${rich(r.entry_rationale || "–")}</div>
        ${r.entry_order_id ? `<div style="margin-top:6px"><a href="#" data-order="${r.entry_order_id}">order #${r.entry_order_id}</a></div>` : ""}</div>
      <div><h4>What would make me exit</h4><ul style="margin:0;padding-left:18px">${r.exit_conditions.map((x) => `<li>${rich(x)}</li>`).join("")}</ul>
        ${r.idle ? "" : `<h4 style="margin-top:10px">Exit plan</h4><div class="pre">${rich(r.exit_plan || "–")}</div>`}
        <div style="margin-top:8px">${isOperator() ? `<button class="btn small" data-askpos="${esc(r.symbol)}" style="margin-right:8px">Ask about ${esc(r.symbol)}</button>` : ""}
        ${r.idle ? "" : `<a href="#" data-strat="${r.strategy_id}">strategy record</a>`}</div></div>
    </div>${r.sizing ? `<p class="secondary mark-source"><b>Size:</b> ${rich(sizingText(r.sizing, r.qty < 0))}</p>` : ""}${technical([r.strategy, r.entry_rationale, ...(r.sizing?.reasons || []), ...r.exit_conditions, r.idle ? "" : r.exit_plan], [exactQty("Exact quantity", r.qty)])}</td></tr>` : ""}`;
  }).join("");
  const details = () => [...document.querySelectorAll("#positions .detail-row")].map((row) => [row.previousElementSibling.dataset.pos, row.querySelector("details")]);
  const active = document.activeElement, before = details().filter(([, d]) => d?.open || d?.contains(active));
  $("#positions").innerHTML = `<table class="tbl"><thead><tr><th>Symbol</th><th>Strategy</th><th class="r">Qty</th><th class="r">Avg cost</th>
    <th class="r">Mark</th><th class="r">Value</th><th class="r">Unrealized</th><th class="r">Weight</th></tr></thead><tbody>${rows}</tbody></table>`;
  // The table is redrawn every ten seconds: a disclosure being read stays open and keeps the keyboard.
  const now = new Map(details());
  for (const [key, old] of before) {
    const d = now.get(key); if (!d) continue;
    d.open = old.open; if (old.contains(active)) d.querySelector("summary").focus({ preventScroll: true });
  }
}
$("#positions").addEventListener("click", (e) => {
  const ask = e.target.closest("[data-askpos]");
  if (ask) { e.stopPropagation(); askQuestion(`Why did you buy ${ask.dataset.askpos}, and what would make you sell it?`); return; }
  const tr = e.target.closest("[data-pos]");
  if (!tr || e.target.closest("a")) return;
  const k = tr.dataset.pos; openPos.has(k) ? openPos.delete(k) : openPos.add(k); renderPositions(state.s);
  if (e.target.closest("[data-pos-toggle]")) $(`#positions [data-pos="${CSS.escape(k)}"] [data-pos-toggle]`)?.focus();
});

// ---------------------------------------------------------------- tabs
$("#tabs").addEventListener("click", (e) => {
  const t = e.target.closest("[data-tab]"); if (!t) return;
  selectTab(t.dataset.tab);
});
$("#tabs").addEventListener("keydown", (e) => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  const tabs = [...$("#tabs").querySelectorAll("[role=tab]")], index = tabs.indexOf(document.activeElement);
  if (index < 0) return;
  e.preventDefault();
  const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 :
    (index + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  tabs[next].focus(); tabs[next].click();
});
async function renderTab({ quiet = false } = {}) {
  const body = $("#tab-body");
  const version = ++state.tabVersion;
  if (!quiet) state.tabKey = null;
  if (state.charts.px) { state.charts.px.chart.remove(); state.charts.px = null; }
  body.setAttribute("aria-busy", "true");
  try {
    if (state.tab === "research") await renderResearch(body, version, quiet);
    if (state.tab === "strategies") await renderStrategies(body, version, quiet);
    if (state.tab === "graveyard") await renderGraveyard(body, version, quiet);
    if (state.tab === "orders") await renderOrders(body, version, quiet);
    if (state.tab === "market") await renderMarket(body, version);
    if (state.tab === "system") await renderSystem(body, version);
  } catch (err) { if (version === state.tabVersion) body.innerHTML = `<div class="empty">${esc(err.message)}</div>`; }
  finally { if (version === state.tabVersion) body.setAttribute("aria-busy", "false"); }
}

function gatesCell(e) {
  if (!e.gates) return `<span class="muted">${e.error ? "could not run" : "not evaluated"}</span>`;
  const failed = e.gates?.failed || [], total = e.gates?.checks?.length || 9;
  if (!failed.length) return `<span class="passed-text">${gateCount(total, 0)}</span>`;
  const chips = (names) => `<div class="chips">${names.map((f) => `<span class="gchip">${esc(gateLabel(f))}</span>`).join("")}</div>`;
  const rest = failed.slice(2);
  return `<span class="gate-count">${gateCount(total, failed.length)}</span>${chips(failed.slice(0, 2))}
    ${rest.length ? `<details class="gate-more"><summary>${rest.length} more missed ${rest.length === 1 ? "gate" : "gates"}</summary>${chips(rest)}</details>` : ""}`;
}
// Experiment statuses in plain words. "failed" means it missed a gate, not that the code broke.
const EXP_STATUS = { failed: "Missed gates", passed: "Passed gates", running: "Running", error: "Could not run", interrupted: "Interrupted" };
const expStatus = (st) => `<span class="status plain ${esc(st)}">${esc(EXP_STATUS[st] || st)}</span>`;
// Skip a background re-render when nothing changed, so a table the operator is reading does not jump.
function unchanged(data, version, quiet) {
  const key = state.tab + ":" + JSON.stringify(data);
  if (quiet && key === state.tabKey) return true;
  if (version === state.tabVersion) state.tabKey = key;
  return false;
}

// Research columns sort in place from the loaded rows; missing values always sink to the bottom.
const RESEARCH_SORT = {
  id: (e) => e.id, title: (e) => (e.title || "").toLowerCase(), status: (e) => e.status,
  ret: (e) => e.test?.total_return, sharpe: (e) => e.test?.sharpe, trades: (e) => e.test?.n_trades,
  gates: (e) => e.gates ? (e.gates.checks?.length || 9) - (e.gates.failed?.length || 0) : null,
};
const RESEARCH_LABELS = { id: "Experiment #", title: "Hypothesis", status: "Status", ret: "Test return",
  sharpe: "Sharpe", trades: "Trades", gates: "Gates passed" };
const textSort = (key) => key === "title" || key === "status";
function changeResearchSort(key, reverse = false) {
  if (!Object.hasOwn(RESEARCH_SORT, key)) return;
  state.researchSort = { key, dir: reverse ? -state.researchSort.dir : textSort(key) ? 1 : -1 };
  drawResearch();
}
function sortedResearch(rows) {
  const { key, dir } = state.researchSort, get = RESEARCH_SORT[key];
  return [...rows].sort((x, y) => {
    const a = get(x), b = get(y);
    if (a == null || b == null) return a == null && b == null ? y.id - x.id : a == null ? 1 : -1;
    const c = typeof a === "string" ? a.localeCompare(b) : a - b;
    return (c || y.id - x.id) * (c ? dir : 1);
  });
}
// The operator's idea box: a static form (so a half-typed idea survives refreshes) and the latest ideas under it.
const IDEA_STATUS = { queued: "Waiting", testing: "Being tested", declined: "Not tested", failed: "Could not run" };
function drawIdeas({ ideas, left, limit }) {
  $("#idea-submit").disabled = !left;
  $("#idea-left").textContent = left ? `${left} of ${limit} left today` : `All ${limit} used today. Resets at 00:00 UTC.`;
  $("#idea-list").innerHTML = ideas.map((i) => `<li><span class="idea-text">${esc(i.text)}</span>
    <div class="muted cell-sub">${i.venue === "CRYPTO" ? "Crypto" : "Stocks"} · ${ago(i.ts)} · ${i.experiment_id
      ? `<a href="#" data-exp="${i.experiment_id}">Experiment #${i.experiment_id}</a>: ${esc(EXP_STATUS[i.experiment_status] || i.experiment_status)}${i.test_return == null ? "" : `, sealed test <span class="${signCls(i.test_return)}">${pct(i.test_return)}</span>`}`
      : `${esc(IDEA_STATUS[i.status] || i.status)}${i.note ? `: ${rich(i.note)}` : ""}`}</div></li>`).join("");
}
$("#idea-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#idea-submit").disabled = true;
  try {
    drawIdeas(await api("/api/ideas", { body: { venue: $("#idea-venue").value, text: $("#idea-text").value } }));
    $("#idea-text").value = "";
    toast("Idea sent to the analyst", { tone: "good", detail: "It starts within about 15 seconds unless other research is running." });
  } catch (err) { $("#idea-submit").disabled = false; fail(err); }
});
async function renderResearch(body, version, quiet) {
  if (isOperator()) api("/api/ideas").then(drawIdeas).catch(() => { $("#idea-left").textContent = "Your ideas could not be loaded."; });
  const ex = await api("/api/experiments");
  if (version !== state.tabVersion || unchanged(ex, version, quiet)) return;
  state.researchRows = ex;
  drawResearch(body);
}
function drawResearch(body = $("#tab-body")) {
  const ex = state.researchRows || [];
  if (!ex.length) { body.innerHTML = emptyState("The next idea starts here.", "No experiments yet. The first research cycle begins once the worker has market data. Every hypothesis will have a frozen test and a recorded decision."); return; }
  const passed = ex.filter((e) => e.status === "passed").length;
  const { key, dir } = state.researchSort;
  const direction = textSort(key) ? (dir > 0 ? "A to Z" : "Z to A") : (dir > 0 ? "Low to high" : "High to low");
  const focused = document.activeElement;
  const sortFocus = focused.matches("#research-sort, #research-direction") ? `#${focused.id}` :
    focused.matches(".research-tbl [data-sort]") ? `[data-sort="${focused.dataset.sort}"]` : null;
  const th = (k, label, cls = "") => `<th class="${cls}" aria-sort="${k === key ? (dir > 0 ? "ascending" : "descending") : "none"}"><button type="button" class="sort" data-sort="${k}">${label}<svg viewBox="0 0 10 10" aria-hidden="true"><path d="${k !== key ? "M2 4l3-3 3 3M2 6l3 3 3-3" : dir > 0 ? "M2 6l3-3 3 3" : "M2 4l3 3 3-3"}"/></svg></button></th>`;
  body.innerHTML = `<div class="research-summary"><span class="summary-total"><b>${ex.length}</b> experiments in this view</span>
    <span class="summary-count"><span class="${passed ? "up" : ""}">${passed}</span> passed gates</span><span class="summary-count">${ex.filter((e) => e.status === "failed").length} missed gates</span></div>
    <p class="research-note">Historical screens use past data, which may overlap earlier tests. Forward paper results come from running frozen rules on new market data.</p>
    <div class="phone-sort"><label for="research-sort">Sort by</label><select class="sel" id="research-sort">
      ${Object.entries(RESEARCH_LABELS).map(([k, label]) => `<option value="${k}"${k === key ? " selected" : ""}>${label}</option>`).join("")}</select>
      <button class="btn small" type="button" id="research-direction" aria-label="Reverse sort order, currently ${direction}">${direction} <span aria-hidden="true">${dir > 0 ? "↑" : "↓"}</span></button></div>
    <div class="tbl-scroll"><table class="tbl research-tbl"><thead><tr>${th("id", "#")}${th("title", "Hypothesis")}${th("status", "Status")}${th("ret", "Historical return", "r")}
    ${th("sharpe", "Sharpe", "r")}${th("trades", "Trades", "r")}${th("gates", "Gates")}</tr></thead><tbody>
    ${sortedResearch(ex).map((e) => `<tr class="clickable" data-exp="${e.id}"><td class="num id-cell">#${e.id}</td><td class="hyp"><a href="#" data-exp="${e.id}">${esc(e.title)}</a><div class="muted cell-sub">${esc(e.venue)} · ${e.variant_of ? `variant of #${e.variant_of}` : authorLabel(e.author)} · ${ago(e.created_at)}</div></td>
      <td data-label="Status">${expStatus(e.status)}${e.strategy_id ? `<div class="cell-sub"><span class="${e.strategy_probe ? "probe-chip" : "strategy-chip"}">${e.strategy_probe ? `probe #${e.strategy_id} · ${!e.strategy_status || e.strategy_status === "active" ? "forward test" : esc(e.strategy_status)}` : `strategy #${e.strategy_id}${e.strategy_status && e.strategy_status !== "active" ? ` · ${esc(e.strategy_status)}` : ""}`}</span></div>` : ""}</td>
      <td class="r" data-label="Historical return"><span class="num ${signCls(e.test?.total_return)}">${pct(e.test?.total_return)}</span>${e.test ? `<div class="muted cell-sub">${holdoutLabel(e.leakage?.holdout_reuse_count, e.leakage?.deflation_window_days, e.holdout_reuse_lifetime)}</div>` : ""}</td><td class="r num" data-label="Sharpe">${num(e.test?.sharpe)}</td>
      <td class="r num" data-label="Trades">${e.test?.n_trades ?? "–"}</td><td class="gates" data-label="Gates">${gatesCell(e)}</td></tr>`).join("")}</tbody></table></div>
    <div class="research-note">Open an experiment to see its hypothesis, sealed test and gates${isOperator() ? ", or to start it as a probe" : ""}.</div>`;
  if (sortFocus) body.querySelector(sortFocus)?.focus({ preventScroll: true });
}
// Green is for a strategy that passed every gate. A running probe is violet and says what it is.
const strategyStatus = (s) => s.probe && s.status !== "retired" ? `<span class="status probe">${s.status === "active" ? "forward test" : esc(s.status)}</span>` : `<span class="status ${esc(s.status)}">${esc(s.status)}</span>`;
async function renderStrategies(body, version, quiet) {
  const st = await api("/api/strategies");
  if (version !== state.tabVersion || unchanged(st, version, quiet)) return;
  if (!st.length) { body.innerHTML = emptyState("Nothing live yet.", "A strategy goes live when an experiment passes every gate. A probe goes live when an idea made money on its sealed test but missed a gate; you can also start one from any experiment."); return; }
  body.innerHTML = `<div class="tbl-scroll"><table class="tbl"><thead><tr><th>Strategy</th><th>Holding now</th><th>Status</th><th class="r">Allocation</th><th class="r">Live return</th>
    <th class="r">Sealed-test return</th><th class="r">Fills</th><th class="r">Avg slippage</th></tr></thead><tbody>
    ${st.map((s) => `<tr class="clickable" data-strat="${s.id}"><td><b><a href="#" data-strat="${s.id}">${esc(strategyName(s.name))} v${s.version}</a></b>${s.probe ? ' <span class="probe-chip">probe</span>' : ""}<div class="muted" style="font-size:12px">${esc(s.venue)} · exp #${s.experiment_id}</div>
        <div class="sym-list" title="${esc(s.symbols.map((x) => x.symbol).join(", "))}">Trades ${symbolSummary(s.symbols)}</div></td>
      <td>${holdingCell(s.symbols)}</td>
      <td>${strategyStatus(s)}</td>
      <td class="r num">${money(s.allocation)}<div class="muted cell-sub">approved ${money(s.approved_allocation)}</div></td>
      <td class="r num ${signCls(s.live.return)}">${s.live.fills === 0 ? "No fills yet" : pct(s.live.return)}<div class="muted cell-sub">${s.live.days_live}d live</div></td>
      <td class="r num">${pct(s.expectations?.test?.total_return)}</td><td class="r num">${s.live.fills}</td>
      <td class="r num">${s.live.avg_slippage_bps == null ? "–" : num(s.live.avg_slippage_bps, 1) + " bp"}</td></tr>`).join("")}</tbody></table></div>`;
}

function symbolSummary(syms, max = 4) {
  const names = syms.map((x) => x.symbol);
  return esc(names.slice(0, max).join(", ")) + (names.length > max ? ` <span class="muted">+${names.length - max} more</span>` : "");
}
function holdingCell(syms) {
  const held = syms.filter((x) => x.qty), pend = syms.filter((x) => x.pending);
  if (!held.length && !pend.length) return `<span class="muted">cash</span>`;
  return held.map((x) => `<div><b>${esc(x.symbol)}</b> <span class="num muted">${qty(x.qty)} · ${money(x.value)}${x.qty < 0 ? " short" : ""}</span></div>`).join("") +
    pend.filter((x) => !(x.qty && ["buy", "short"].includes(x.pending))).map((x) => `<div class="muted">${esc(x.pending)} ${esc(x.symbol)} pending</div>`).join("");
}
const GRAVE_TYPE = { strategy: "Strategy", probe: "Probe", experiment: "Rejected idea" };
async function renderGraveyard(body, version, quiet) {
  const rows = await api("/api/graveyard");
  if (version !== state.tabVersion || unchanged(rows, version, quiet)) return;
  if (!rows.length) { body.innerHTML = emptyState("Nothing buried yet.", "Retired strategies and probes, and tested ideas that missed the gates, are listed here with how they ended and the lesson recorded."); return; }
  const count = (type) => rows.filter((r) => r.type === type).length;
  body.innerHTML = `<div class="research-summary"><span class="summary-count">${count("strategy")} retired strategies</span><span class="summary-count">${count("probe")} retired probes</span><span class="summary-count">${count("experiment")} rejected ideas</span></div>
    <ul class="story-list">${rows.map((r) => {
      const idea = r.type === "experiment", link = `href="#" data-${idea ? "exp" : "strat"}="${r.id}"`;
      const ending = idea ? `Missed ${r.failed_gates.length === 1 ? "one gate" : `${r.failed_gates.length} gates`}: ${r.failed_gates.map((g) => esc(gateLabel(g))).join(", ")}` : rich(r.ending);
      const results = [`sealed test <span class="${signCls(r.test_return)}">${pct(r.test_return)}</span>`,
        idea ? "" : r.live_return == null ? "never traded live" : `live <span class="${signCls(r.live_return)}">${pct(r.live_return)}</span> over ${num(r.days_live, 1)} days, ${r.closed_trades} closed ${r.closed_trades === 1 ? "trade" : "trades"}`];
      return `<li><div class="story-head"><a ${link}>${esc(strategyName(r.name || r.title))}</a></div>
        <div class="muted cell-sub">${GRAVE_TYPE[r.type]} · ${r.name && r.title ? `${esc(r.title)} · ` : ""}${esc(r.venue)} · ended ${dt(r.ended_at)} · ${results.filter(Boolean).join(" · ")}</div>
        <dl class="story"><dt>How it ended</dt><dd>${ending}</dd>
        <dt>Lesson</dt><dd>${r.lessons.length ? r.lessons.map(rich).join("<br>") : '<span class="muted">None recorded</span>'}</dd></dl>${technical([r.name, idea ? "" : r.ending, ...r.lessons])}</li>`; }).join("")}</ul>`;
}
// One closed trade per entry, explained by the server from stored orders and fills.
function tradeStories(trades) {
  if (!trades.length) return `<div class="empty compact">No closed trades yet. Each one gets an explanation here once its holding is sold.</div>`;
  const why = (w) => `${rich(w.text)} <a href="#" data-order="${w.order_id}">Order #${w.order_id}</a>${w.rules.length ? `<div class="muted cell-sub">${w.rules.map((x) => `<code>${esc(x)}</code>`).join("<br>")}</div>` : ""}`;
  return `<ul class="story-list">${trades.map((t) => `<li><div class="story-head"><b>${esc(t.symbol)}${t.short ? " short" : ""}</b> <span class="num ${signCls(t.pnl)}">${money(t.pnl, 2)} (${pct(t.return)})</span></div>
    <div class="muted cell-sub"><a href="#" data-strat="${t.strategy_id}">${esc(strategyName(t.strategy))}</a>${t.probe ? " · probe" : ""} · ${dt(t.opened_at)} to ${dt(t.closed_at)}</div>
    <dl class="story"><dt>Why it ${t.short ? "sold short" : "bought"}</dt><dd>${why(t.entry)}</dd><dt>Why it ${t.short ? "bought back" : "sold"}</dt><dd>${why(t.exit)}</dd>
    <dt>Costs</dt><dd>${money(t.fees, 2)} fees, about ${money(t.slippage, 2)} spread and slippage${t.dividends ? `; ${money(Math.abs(t.dividends), 2)} dividends ${t.dividends < 0 ? "owed to the lender, " : ""}included in the result` : ""}</dd>
    <dt>Against the test</dt><dd>${rich(t.verdict)}</dd></dl>${technical([t.strategy, t.entry.text, t.exit.text, t.verdict])}</li>`).join("")}</ul>`;
}
async function renderOrders(body, version, quiet) {
  const [orders, fills, trades] = await Promise.all([api("/api/orders?limit=100"), api("/api/fills?limit=100"), api("/api/trades?limit=20")]);
  if (version !== state.tabVersion || unchanged([orders, fills, trades], version, quiet)) return;
  body.innerHTML = `<h4 class="muted" style="margin:0 0 6px">Closed trades explained</h4>${tradeStories(trades)}
    <div class="secondary" style="font-size:13px;margin-bottom:8px">An <b>intent</b> is recorded with its rationale before risk checks;
    a <b>fill</b> is a simulated execution against a live quote. They are never the same row.</div>
    <h4 class="muted" style="margin:6px 0">Orders</h4>
    ${orders.length ? `<div class="tbl-scroll"><table class="tbl"><thead><tr><th>#</th><th>Created</th><th>Side</th><th>Symbol</th><th class="r">Qty</th><th class="r">Filled</th>
      <th class="r">Avg px</th><th>Status</th><th>Note</th></tr></thead><tbody>${orders.map((o) => `<tr class="clickable" data-order="${o.id}"><td class="num"><a href="#" data-order="${o.id}">${o.id}</a></td>
      <td class="muted" style="white-space:nowrap">${dt(o.created_at)}</td><td>${esc(o.side)}</td><td>${esc(o.symbol)}</td><td class="r num">${qty(o.qty)}</td>
      <td class="r num">${qty(o.filled_qty)}</td><td class="r num">${px(o.avg_price)}</td><td><span class="status ${esc(o.status)}">${esc(o.status.replaceAll("_", " "))}</span></td>
      <td class="secondary" style="font-size:12px">${esc(readable(o.status_note || o.reason))}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">No orders yet.</div>`}
    <h4 class="muted" style="margin:16px 0 6px">Fills</h4>
    ${fills.length ? `<div class="tbl-scroll"><table class="tbl"><thead><tr><th>Time</th><th>Side</th><th>Symbol</th><th class="r">Qty</th><th class="r">Price</th>
      <th class="r">Fee</th><th class="r">Spread</th><th class="r">Impact</th><th>Price basis</th></tr></thead><tbody>${fills.map((f) => `<tr><td class="muted" style="white-space:nowrap">${dt(f.ts)}</td>
      <td>${esc(f.side)}</td><td>${esc(f.symbol)}</td><td class="r num">${qty(f.qty)}</td><td class="r num">${px(f.price)}</td><td class="r num">${money(f.fee, 2)}</td>
      <td class="r num">${f.spread_bps == null ? "–" : num(f.spread_bps, 1) + " bp"}</td><td class="r num">${num(f.slippage_bps, 1)} bp</td>
      <td class="secondary" style="font-size:12px">${esc(readable(f.price_basis))}${f.notes ? " · " + esc(readable(f.notes)) : ""}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">No fills yet.</div>`}`;
}

// ---------------------------------------------------------------- market regimes and crash test
const MARKET_NAME = { NASDAQ: "Stocks", CRYPTO: "Crypto" };
async function loadRegimes(version) {
  const r = await api("/api/regimes");
  if (version !== state.tabVersion) return;
  const now = r.markets.map((m) => `<p><b>${MARKET_NAME[m.venue]}: ${m.label ? esc(m.label) : "not enough history yet"}</b>${m.label ? ` <span class="secondary">since ${day(m.since)}.
    ${esc(m.symbol)} is ${pct(Math.abs(m.vs_average), 1, false)} ${m.vs_average > 0 ? "above" : "below"} its 50-day average. Its recent swings are ${pct(m.swing, 0, false)} a year; ${pct(m.usual_swing, 0, false)} is usual.</span>` : ""}</p>`).join("");
  const cell = (x) => x ? `<span class="${signCls(x.return)}">${pct(x.return)}</span> <span class="muted">${x.days}d</span>` : `<span class="muted">–</span>`;
  $("#regimes").innerHTML = `<h3>Market regime</h3>${now}
    <details class="gate-more"><summary>How this is decided</summary><p class="secondary section-lead">Rising means the last close is above its 50-day average. Volatile means the daily moves of the last 20 days are larger than the past year's median.
      A day is labelled only from days that had already ended. Labels are for reading: they change no trade, and the analyst does not see this table.</p></details>
    ${r.strategies.length ? `<div class="tbl-scroll"><table class="tbl forward-tbl"><caption>Strategy results by regime of their own market</caption><thead><tr><th scope="col">Strategy</th>${r.names.map((n) => `<th scope="col">${esc(cap(n))}</th>`).join("")}</tr></thead>
      <tbody>${r.strategies.map((s) => `<tr><th scope="row"><a href="#" data-strat="${s.id}">${esc(strategyName(s.name))}</a><div class="muted cell-sub">${s.probe ? "Probe" : "Strategy"} · ${esc(s.venue)}${s.status === "retired" ? " · retired" : ""}</div></th>
        ${r.names.map((n) => `<td class="num">Live ${cell(s.live[n])}<div class="cell-sub">Backtest ${cell(s.test[n])}</div></td>`).join("")}</tr>`).join("")}</tbody></table></div>
      <p class="muted cell-sub">d = days with a result. Backtest is the sealed test the strategy was picked on, so it looks better than live trading usually does.</p>` : `<p class="muted">No strategy has traded yet, so there are no results to split.</p>`}`;
}
// The New York date: an evening report is already the next day further east.
const usDay = (ts) => new Date(ts * 1000).toLocaleDateString(LOCALE, { timeZone: "America/New_York", year: "numeric", month: "short", day: "numeric" });
async function loadEvents(version) {
  const [c, news] = await Promise.all([api("/api/events"), isOperator() ? api("/api/news") : []]);
  if (version !== state.tabVersion) return;
  const left = Math.max(0, Math.ceil((c.fed_next - c.now) / 86400));
  $("#events").innerHTML = `<h3>Earnings, Fed days and news</h3>
    <p><b>${c.fed_next ? `Next Fed decision: ${usDay(c.fed_next)}` : "No Fed dates stored for the coming months"}</b>${c.fed_next ? ` <span class="secondary">in ${left} ${left === 1 ? "day" : "days"}.</span>` : ""}
      ${c.fed_last ? `<span class="secondary">The last one was ${usDay(c.fed_last)}.</span>` : ""}</p>
    <p><b>Latest earnings:</b> ${c.earnings.length ? c.earnings.map((e) => `${esc(e.symbol)} <span class="muted">${usDay(e.ts)}</span>`).join(", ") : `<span class="muted">none stored yet</span>`}</p>
    ${news.length ? `<ul class="notes">${news.map((n) => `<li>${/^https:\/\//.test(n.url || "") ? `<a href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">${esc(n.headline)}</a>` : esc(n.headline)}
      <div class="muted cell-sub">${esc(n.symbols.join(", "))} · ${ago(n.ts)}${n.source ? ` · ${esc(n.source)}` : ""}</div></li>`).join("")}</ul>` : isOperator() ? `<p class="muted">No headlines stored yet.</p>` : ""}
    <p class="muted cell-sub">Strategies can use earnings reports and Fed days in their rules. Only the operator and the daily strategy review read headlines.</p>`;
}
const CRASH_FIELDS = [["stocks", "Stocks fall by"], ["crypto", "Crypto falls by"], ["idle_share", "Idle cash in QQQ"]];
function crashForm() {
  const v = state.crash || {}, share = state.s?.account.idle.share;
  return `<p class="secondary section-lead">What a crash would cost with today's holdings, at its lowest point, if nothing were sold on the way down. Try your own numbers, or another share of idle cash in QQQ. This changes no setting.</p>
    <form id="crash-form" novalidate><div class="form-grid">${CRASH_FIELDS.map(([k, label]) => `<div class="field"><label for="crash-${k}">${label}</label>
      <div class="input-unit"><input id="crash-${k}" name="${k}" type="text" inputmode="decimal" autocomplete="off" value="${esc(v[k] ?? "")}" placeholder="${k === "idle_share" ? toDisplay(share, "pct") : "e.g. 30"}" aria-describedby="crash-${k}-err"><span class="unit" aria-hidden="true">%</span></div>
      <div class="field-err" id="crash-${k}-err"></div></div>`).join("")}</div>
      <div class="button-row crash-go"><button class="btn primary" type="submit">Run the test</button></div></form>`;
}
async function loadCrash(form, version = state.tabVersion) {
  const query = new URLSearchParams();
  state.crash = {};
  let bad = null;
  for (const [k] of CRASH_FIELDS) {
    const input = form.elements[k], text = input.value.trim();
    const { value, error } = text ? fromDisplay(text, "pct", k === "idle_share" ? [0, 1] : [0, 0.99]) : {};
    $(`#crash-${k}-err`).textContent = error || "";
    input.setAttribute("aria-invalid", String(!!error));
    if (error) bad ||= input;
    else if (text) { state.crash[k] = text; query.set(k, k === "idle_share" ? value : -value); }
  }
  if (bad) { bad.focus(); return; }
  const r = await api(`/api/crash?${query}`);
  if (version !== state.tabVersion) return;
  const label = (k) => LIMIT_FIELDS.find((f) => f.k === k).label;
  $("#crash-result").innerHTML = `<p class="secondary">${money(r.invested)} of ${money(r.equity)} is invested${r.idle_value ? `, ${money(r.idle_value)} of it idle cash in QQQ` : ""}.</p>
    <div class="tbl-scroll"><table class="tbl forward-tbl crash-tbl"><caption class="sr-only">Estimated loss per scenario</caption><thead><tr><th scope="col">Scenario</th><th scope="col" class="r">Loss</th><th scope="col">Limits reached</th></tr></thead>
    <tbody>${r.scenarios.map((s) => `<tr><th scope="row">${esc(s.name)}<div class="muted cell-sub">${s.start ? `${dateSpan(s.start, s.end)}<br>` : ""}QQQ ${pct(s.stocks, 1)} · BTC ${pct(s.crypto, 1)}</div></th>
      <td class="r num"><span class="${s.loss > 0 ? "down" : ""}">${s.loss < 0 ? "gain " : ""}${money(Math.abs(s.loss))}</span><div class="muted cell-sub">${pct(Math.abs(s.loss_pct), 1, false)}</div>${s.idle_loss > 0 ? `<div class="muted cell-sub"><span class="idle-part">idle QQQ </span>${money(s.idle_loss)}</div>` : ""}</td>
      <td>${s.limits.length ? `<div class="chips">${s.limits.map((k) => `<span class="gchip">${esc(label(k))}</span>`).join("")}</div>` : `<span class="muted">None</span>`}</td></tr>`).join("")}</tbody></table></div>
    <p class="muted cell-sub">Past crashes and the worst stretches replay daily prices${r.since ? ` since ${day(r.since)}` : ""}, each holding with its own moves. Your own numbers count as one sudden fall that hits every holding equally.
      Reaching the daily loss limit stops new trades until the next day, and max drawdown stops them until you reset it. Neither closes anything.${r.scenarios.some((s) => s.name.startsWith("Best")) ? " The best stretches are here because shares sold short lose money when prices rise." : ""}
      ${r.estimated.length ? `Where these have no prices that far back, they move like QQQ or BTC: ${esc(r.estimated.join(", "))}.` : ""}${r.unpriced.length ? ` No price now, so left out: ${esc(r.unpriced.join(", "))}.` : ""}</p>`;
}

async function renderMarket(body, version) {
  const u = await api("/api/universe");
  if (version !== state.tabVersion) return;
  const all = [...u.NASDAQ, ...u.CRYPTO];
  state.symbol = state.symbol || all[0];
  body.innerHTML = `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
    <label class="muted" for="sym">Symbol</label><select class="sel" id="sym">${all.map((s) => `<option ${s === state.symbol ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
    <span id="quote" class="num secondary" style="font-size:13px"></span></div>
    <div class="chart-tip" id="px-tip" style="padding-left:0"></div><div class="chart-wrap" id="px-chart" style="height:340px"></div>
    <div class="muted cell-sub" style="margin-top:6px">Markers show this account's simulated fills. Times are in ${zone(Date.now() / 1000)}. ${state.s?.mode.market_data === "synthetic" ? "Synthetic 15-minute bars for local/demo testing; these are not live market prices." : "Stocks: split/dividend-adjusted 15-minute bars (regular session). Crypto: Coinbase 15-minute bars."}</div>
    <div class="section market-section" id="regimes"><h3>Market regime</h3><p class="muted">Loading…</p></div>
    <div class="section market-section" id="events"><h3>Earnings, Fed days and news</h3><p class="muted">Loading…</p></div>
    <div class="section" id="crash"><h3>Crash test</h3>${crashForm()}<div id="crash-result"><p class="muted">Loading…</p></div></div>`;
  $("#crash-form").addEventListener("submit", (e) => { e.preventDefault(); loadCrash(e.target).catch(fail); });
  const part = (sel, load) => load().catch((err) => { if (version === state.tabVersion) $(sel).innerHTML = `<p class="err">${esc(err.message)}</p>`; });
  part("#regimes", () => loadRegimes(version));
  part("#events", () => loadEvents(version));
  part("#crash-result", () => loadCrash($("#crash-form"), version));
  $("#sym").addEventListener("change", (e) => { state.symbol = e.target.value; renderTab(); });
  if (state.charts.px) { state.charts.px.chart.remove(); state.charts.px = null; }
  const chart = LightweightCharts.createChart($("#px-chart"), { ...themedChartOptions(), autoSize: true });
  // Direction is not state: up candles are ink, down candles muted grey (the State-Only Colour Rule).
  const candleColors = () => { const up = cssVar("--text-primary"), dn = cssVar("--text-muted");
    return { upColor: up, downColor: dn, wickUpColor: up, wickDownColor: dn }; };
  const ser = chart.addCandlestickSeries({ ...candleColors(), borderVisible: false });
  state.charts.px = { chart, theme: () => { chart.applyOptions(themedChartOptions()); ser.applyOptions(candleColors()); } };
  const [c, fills] = await Promise.all([api(`/api/candles?symbol=${encodeURIComponent(state.symbol)}&limit=500`), api(`/api/fills?symbol=${encodeURIComponent(state.symbol)}&limit=200`)]);
  if (version !== state.tabVersion) return;
  if (!c.bars.length) { $("#px-tip").textContent = "No bars stored for this symbol (data unavailable)."; return; }
  ser.setData(c.bars);
  // memecoins trade far below $0.01: give the candles enough decimals not to flatten at 0
  const lo = Math.min(...c.bars.map((b) => b.low));
  const prec = lo > 0 && lo < 1 ? Math.min(12, 3 - Math.floor(Math.log10(lo))) : 2;
  ser.applyOptions({ priceFormat: { type: "price", precision: prec, minMove: 10 ** -prec } });
  const times = c.bars.map((b) => b.time);
  const snap = (t) => { let lo = 0; for (let i = 0; i < times.length; i++) if (times[i] <= t) lo = i; return times[lo]; };
  const buys = (f) => f.side === "buy" || f.side === "cover";
  ser.setMarkers(fills.filter((f) => f.ts >= times[0]).map((f) => ({ time: snap(f.ts), position: buys(f) ? "belowBar" : "aboveBar",
    color: buys(f) ? cssVar("--series-1") : cssVar("--series-2"), shape: buys(f) ? "arrowUp" : "arrowDown", text: `${f.side} ${qty(f.qty)}` }))
    .sort((a, b) => a.time - b.time));
  chart.timeScale().fitContent();
  chart.subscribeCrosshairMove((p) => {
    const d = p && p.time ? p.seriesData.get(ser) : null;
    $("#px-tip").textContent = d ? `${dt(p.time)}  O ${px(d.open)}  H ${px(d.high)}  L ${px(d.low)}  C ${px(d.close)}` : "";
  });
  const q = c.quote;
  $("#quote").textContent = q ? `bid ${px(q.bid)} · ask ${px(q.ask)} · last ${px(q.last)} · ${esc(q.source)} · ${ago(q.ts)}` : "no live quote";
}

const LIMIT_GROUPS = [
  ["Risk", "Hard limits the risk engine applies to every order.", ["risk", "execution"]],
  ["Probes", "Small forward-paper trials of ideas that made money on their sealed test but missed a gate. Not evidence of an edge.", ["probe"]],
  ["Acceptance gates", "Every gate must pass for a full allocation.", ["gates", "research"]],
  ["AI budget & schedule", "Estimated spend is checked before every model call.", ["budget", "schedule"]],
];
const fieldId = (f) => `limit-${f.g}-${f.k}`;
const localReviewHour = (utcHour) => {
  const d = new Date(); d.setUTCHours(utcHour, 0, 0, 0);
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
};
function limitField(f, value, bounds) {
  const id = fieldId(f);
  if (f.unit === "bool") return `<div class="field check" data-field="${f.g}.${f.k}"><label for="${id}"><input type="checkbox" id="${id}" data-g="${f.g}" data-k="${f.k}" data-bool="1" ${value ? "checked" : ""}> ${esc(f.label)}</label>
    <div class="hint" id="${id}-hint">Currently ${value ? "on" : "off"}</div></div>`;
  const [lo, hi] = bounds || [];
  const range = bounds ? `${formatLimit(lo, f.unit)} – ${formatLimit(hi, f.unit)}` : "";
  const hint = [f.hint, range && `allowed ${range}`, f.unit === "hour" && `${localReviewHour(value)} your time`].filter(Boolean).join(" · ");
  const suffix = f.unit === "usd" ? "" : f.unit === "hour" ? "UTC" : UNIT_SUFFIX[f.unit] || "";
  return `<div class="field" data-field="${f.g}.${f.k}"><label for="${id}">${esc(f.label)}</label>
    <div class="input-unit${f.unit === "usd" ? " prefix" : ""}">${f.unit === "usd" ? '<span class="unit" aria-hidden="true">$</span>' : ""}
      <input id="${id}" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" data-g="${f.g}" data-k="${f.k}"
        value="${esc(toDisplay(value, f.unit))}" aria-describedby="${id}-hint ${id}-err">
      ${suffix ? `<span class="unit" aria-hidden="true">${esc(suffix)}</span>` : ""}</div>
    <div class="hint" id="${id}-hint" data-base="${esc(hint)}">${esc(hint)}</div><div class="field-err" id="${id}-err"></div></div>`;
}
async function renderSystem(body, version) {
  const [sys, calls] = await Promise.all([api("/api/system"), api("/api/llm_calls?limit=15")]);
  if (version !== state.tabVersion) return;
  state.sys = sys;
  const v = (g, k) => sys.settings[g][k];
  const auditDetail = (d) => d == null ? "" : typeof d === "object" ? kv(d) : esc(d);
  body.innerHTML = `
    <div class="section"><h3>Operating limits</h3>
      <p class="secondary section-lead">Only you can change these; the agent cannot. Gate profile: <b>${esc(sys.gate_profile)}</b>.
        Exploratory admits paper experiments, not validated trading edges. Strict requires stronger screening and a restricted rules language (causal DSL) that prevents looking ahead.
        Neither profile proves profitability. Restricted rules required: ${sys.settings.gates.require_causal_dsl ? "yes" : "no"}. Must beat holding its own universe (survivorship check): ${sys.settings.gates.require_universe_excess ? "yes" : "no"}.</p>
      <div class="button-row"><button class="btn" data-gate-preset="exploratory">Use exploratory gates…</button>
        <button class="btn" data-gate-preset="strict">Use strict gates…</button></div>
      <form id="limits" novalidate>${LIMIT_GROUPS.map(([title, note, groups]) => `<fieldset class="limit-group"><legend>${esc(title)}</legend>
        ${note ? `<p class="muted limit-note">${esc(note)}</p>` : ""}<div class="form-grid">${LIMIT_FIELDS.filter((f) => groups.includes(f.g))
          .map((f) => limitField(f, v(f.g, f.k), sys.bounds?.[`${f.g}.${f.k}`])).join("")}</div></fieldset>`).join("")}
        <div class="form-bar"><button class="btn primary" type="submit" id="limits-save" disabled>Review changes</button>
          <button class="btn ghost" type="button" id="limits-reset" disabled>Discard</button>
          <span class="muted form-status" id="limits-status" role="status">No unsaved changes.</span></div>
        <p class="muted ceilings">Hard ceilings set in config.py: position ≤ ${pct(sys.ceilings.ceiling_max_position_pct, 0, false)}, gross ≤ ${pct(sys.ceilings.ceiling_max_gross_pct, 0, false)} (no leverage),
          order ≤ ${money(sys.ceilings.ceiling_max_order_usd)}, AI ≤ ${money(sys.ceilings.ceiling_monthly_llm_usd)}/month.</p></form></div>
    <div class="section"><h3>Research universe</h3>
      <p class="secondary section-lead">Symbols the analyst may research and strategies may trade. Separate with commas or new lines.
        Removing a symbol does not close positions in it; live strategies keep their tested symbols until retired.</p>
      <form id="universe" novalidate><div class="form-grid">${UNIVERSE_VENUES.map(([venue, label]) => `<div class="field" data-venue="${venue}">
        <label for="universe-${venue}">${label} <span class="muted num" id="universe-${venue}-n">${sys.settings.universe[venue].length}</span></label>
        <textarea id="universe-${venue}" spellcheck="false" autocapitalize="characters" aria-describedby="universe-${venue}-err">${esc(sys.settings.universe[venue].join(", "))}</textarea>
        <div class="field-err" id="universe-${venue}-err"></div></div>`).join("")}</div>
        <div class="form-bar"><button class="btn primary" type="submit" id="universe-save" disabled>Review changes</button>
          <button class="btn ghost" type="button" id="universe-reset" disabled>Discard</button>
          <button class="btn ghost" type="button" id="universe-defaults">Fill in defaults</button>
          <span class="muted form-status" id="universe-status" role="status">No unsaved changes.</span></div></form></div>
    <div class="section"><h3>Controls</h3>
      <div class="control-groups"><div><p class="muted control-label">Research</p><div class="button-row">
        <button class="btn" data-ctl="research_nasdaq">Run NASDAQ research now</button><button class="btn" data-ctl="research_crypto">Run crypto research now</button></div></div>
      <div><p class="muted control-label">Positions and halts</p><div class="button-row">
        <button class="btn danger" data-ctl="flatten_all">Flatten all positions…</button>
        ${state.s.controls.drawdown_halt ? `<button class="btn" data-ctl="reset_drawdown_halt">Reset drawdown halt…</button><button class="btn" data-ctl="correct_invalid_peak">Correct invalid peak…</button>` : ""}
        ${state.s.controls.system_halt ? `<button class="btn" data-ctl="clear_system_halt">Clear ledger halt…</button>` : ""}
        ${state.s.controls.basis_holds?.length ? `<button class="btn" data-ctl="release_basis_holds">Release held symbols (${esc(state.s.controls.basis_holds.join(", "))})…</button>` : ""}</div></div></div></div>
    <div class="section"><h3>Integrity & isolation</h3><div class="secondary small-text">
      Ledger rebuilt from fills: <b class="${sys.integrity.ok ? "passed-text" : "err"}">${sys.integrity.ok ? "matches" : "MISMATCH"}</b> (cash ${money(sys.integrity.cash, 2)}).
      Research-code sandbox: ${esc(sys.sandbox.mode)}, env ${esc(sys.sandbox.env)}, network namespace ${sys.sandbox.network_namespace ? "yes" : "no"},
      ${sys.sandbox.mode === "local" && !sys.sandbox.local_supported ? "<b>Python sandbox unavailable: requires Linux/Docker.</b>" : ""}
      ${sys.sandbox.cpu_seconds}s CPU / ${sys.sandbox.memory_mb} MB. LLM: ${esc(sys.llm.demo ? "demo (no key)" : sys.llm.model + " · effort " + sys.llm.effort)},
      knowledge cutoff assumed ${esc(sys.llm.knowledge_cutoff)}.</div></div>
    <div class="section"><h3>Recent LLM calls (audit)</h3>${calls.length ? `<div class="tbl-scroll"><table class="tbl"><thead><tr><th>#</th><th>When</th><th>Purpose</th><th>Model</th><th class="r">Tokens in/out</th><th class="r">Cost</th><th>Status</th></tr></thead><tbody>
      ${calls.map((c) => `<tr class="clickable" data-llm="${c.id}"><td class="num"><a href="#" data-llm="${c.id}">${c.id}</a></td><td class="muted">${ago(c.ts)}</td><td>${esc(c.purpose)}</td><td>${esc(c.served_model || c.model)}</td>
      <td class="r num">${c.input_tokens}/${c.output_tokens}</td><td class="r num">${money(c.cost_usd, 4)}</td><td>${esc(c.status)}</td></tr>`).join("")}</tbody></table></div>` : `<div class="muted">No LLM calls yet.</div>`}</div>
    <div class="section"><h3>Jobs</h3><div class="tbl-scroll"><table class="tbl"><thead><tr><th>Job</th><th>Last run</th><th>Status</th><th class="r">Runs</th><th>Error</th></tr></thead><tbody>
      ${sys.jobs.filter((j) => !j.name.includes(":behind") && !j.name.startsWith("closed_quotes")).map((j) => `<tr><td>${esc(j.name)}</td><td class="muted">${ago(j.last_started_at)}</td><td>${esc(j.last_status || "")}</td><td class="r num">${j.run_count}</td>
      <td class="secondary small-text">${esc(j.last_error || "")}</td></tr>`).join("")}</tbody></table></div></div>
    <div class="section"><h3>Audit log</h3><ul class="audit">${sys.audit.slice(0, 15).map((a) => `<li><span class="muted num">${dt(a.ts)}</span> <span>${esc(a.actor)} · ${esc(a.action)}</span> ${auditDetail(a.detail)}</li>`).join("") || `<li class="muted">Empty.</li>`}</ul></div>`;
  const form = $("#limits");
  form.addEventListener("input", () => updateLimitDraft(form));
  form.addEventListener("change", () => updateLimitDraft(form));
  $("#limits-reset").addEventListener("click", () => renderTab());
  form.addEventListener("submit", (e) => { e.preventDefault(); saveLimits(form); });
  const uform = $("#universe");
  uform.addEventListener("input", () => updateUniverseDraft(uform));
  $("#universe-reset").addEventListener("click", () => renderTab());
  $("#universe-defaults").addEventListener("click", () => {
    for (const [venue] of UNIVERSE_VENUES) $(`#universe-${venue}`).value = sys.defaults.universe[venue].join(", ");
    updateUniverseDraft(uform);
  });
  uform.addEventListener("submit", (e) => { e.preventDefault(); saveUniverse(uform); });
}
const UNIVERSE_VENUES = [["NASDAQ", "US stocks and ETFs"], ["CRYPTO", "Crypto (SYMBOL-USD)"]];
function readUniverse() {
  return UNIVERSE_VENUES.map(([venue]) => {
    const after = parseSymbols($(`#universe-${venue}`).value), before = state.sys.settings.universe[venue];
    return { venue, after, ...symbolDiff(before, after) };
  });
}
function updateUniverseDraft() {
  const rows = readUniverse(), changed = rows.filter((r) => r.added.length || r.removed.length);
  for (const r of rows) {
    $(`#universe-${r.venue}-n`).textContent = r.after.length;
    $(`[data-venue="${r.venue}"]`).classList.toggle("changed", Boolean(r.added.length || r.removed.length));
    setFieldError($(`#universe-${r.venue}`), r.after.length ? "" : "Keep at least one symbol.");
  }
  const empty = rows.some((r) => !r.after.length);
  $("#universe-save").disabled = !changed.length || empty;
  $("#universe-reset").disabled = !changed.length;
  $("#universe-status").textContent = !changed.length ? "No unsaved changes." :
    changed.map((r) => `${r.venue}: +${r.added.length} −${r.removed.length}`).join(" · ");
}
async function saveUniverse() {
  const changed = readUniverse().filter((r) => r.added.length || r.removed.length);
  if (!changed.length) return;
  const list = (label, xs) => xs.length ? `<li><span>${label}</span><span class="num">${esc(xs.join(", "))}</span></li>` : "";
  const ok = await confirmDialog({ title: "Save the research universe?", confirm: "Save universe",
    body: changed.map((r) => `<h4>${esc(r.venue)}</h4><ul class="change-list">${list("Added", r.added)}${list("Removed", r.removed)}</ul>`).join("") +
      `<p class="muted">Applies to the next research cycle. Open positions and live strategies are not changed.</p>` });
  if (!ok) return;
  $("#universe-save").disabled = true;
  try {
    await api("/api/settings/universe", { body: Object.fromEntries(changed.map((r) => [r.venue, r.after])) });
    toast("Research universe saved", { tone: "good", detail: changed.map((r) => `${r.venue}: ${r.after.length} symbols`).join(" · ") });
    renderTab();
  } catch (err) {
    const venue = UNIVERSE_VENUES.find(([v]) => err.message.includes(v))?.[0];
    if (venue) setFieldError($(`#universe-${venue}`), `Not saved: ${err.message}`);
    fail(err, "Nothing was saved.");
    $("#universe-save").disabled = false;
  }
}
// Reads the form against the stored values: which fields changed, which are invalid, and how.
function readLimits(form) {
  const sys = state.sys, changes = [], errors = [];
  for (const f of LIMIT_FIELDS) {
    const input = form.querySelector(`#${fieldId(f)}`);
    if (!input) continue;
    const before = sys.settings[f.g][f.k];
    let after;
    if (f.unit === "bool") after = input.checked;
    else {
      const parsed = fromDisplay(input.value, f.unit, sys.bounds?.[`${f.g}.${f.k}`]);
      if (parsed.error) { errors.push({ f, input, msg: parsed.error }); continue; }
      after = parsed.value;
    }
    if (!sameValue(before, after)) changes.push({ f, before, after, dir: changeDirection(f, before, after) });
  }
  return { changes, errors };
}
function setFieldError(input, msg) {
  const field = input.closest(".field");
  field.classList.toggle("invalid", Boolean(msg));
  input.setAttribute("aria-invalid", String(Boolean(msg)));
  field.querySelector(".field-err").textContent = msg || "";
}
function updateLimitDraft(form) {
  const { changes, errors } = readLimits(form);
  form.querySelectorAll(".field").forEach((el) => { el.classList.remove("changed", "loosens"); });
  form.querySelectorAll("input:not([data-bool])").forEach((i) => setFieldError(i, ""));
  for (const c of changes) {
    const field = form.querySelector(`[data-field="${c.f.g}.${c.f.k}"]`), hint = field.querySelector(".hint");
    field.classList.add("changed"); if (c.dir === "loosens") field.classList.add("loosens");
    hint.textContent = `was ${formatLimit(c.before, c.f.unit)}${c.dir === "loosens" ? " · loosens a control" : ""}`;
  }
  form.querySelectorAll(".field:not(.changed) .hint").forEach((h) => {
    if (h.dataset.base != null) h.textContent = h.dataset.base;
    else { const box = h.closest(".field").querySelector("input"); h.textContent = `Currently ${box.checked ? "on" : "off"}`; }
  });
  for (const e of errors) setFieldError(e.input, e.msg);
  const loosen = changes.filter((c) => c.dir === "loosens").length;
  $("#limits-save").disabled = !changes.length && !errors.length;
  $("#limits-reset").disabled = !changes.length && !errors.length;
  $("#limits-status").textContent = errors.length ? `${errors.length} field${errors.length > 1 ? "s need" : " needs"} a valid value.` :
    changes.length ? `${changes.length} unsaved change${changes.length > 1 ? "s" : ""}${loosen ? `, ${loosen} loosening a control` : ""}.` : "No unsaved changes.";
}
function revealInvalidField(input) {
  input.focus({ preventScroll: true });
  input.closest(".field").scrollIntoView({ block: "center", behavior: "instant" });
}
async function saveLimits(form) {
  const { changes, errors } = readLimits(form);
  updateLimitDraft(form);
  if (errors.length) { revealInvalidField(errors[0].input); return; }
  if (!changes.length) return;
  const row = (c) => `<li class="${c.dir}"><span>${esc(c.f.label)}</span><span class="num">${esc(formatLimit(c.before, c.f.unit))} → <b>${esc(formatLimit(c.after, c.f.unit))}</b></span>${
    c.dir === "loosens" ? '<span class="dir-tag">loosens</span>' : c.dir === "tightens" ? '<span class="dir-tag quiet">tightens</span>' : ""}</li>`;
  const loosen = changes.filter((c) => c.dir === "loosens");
  const ok = await confirmDialog({
    title: `Save ${changes.length} change${changes.length > 1 ? "s" : ""} to operating limits?`, confirm: loosen.length ? "Save, including loosening" : "Save changes",
    tone: loosen.length ? "danger" : "primary",
    body: `${loosen.length ? `<p class="confirm-warn">${loosen.length} change${loosen.length > 1 ? "s loosen" : " loosens"} a risk control or gate. They apply to the next order and the next research decision.</p>` : ""}
      <ul class="change-list">${changes.map(row).join("")}</ul><p class="muted">Saved together: either every change applies or none does.</p>`,
  });
  if (!ok) return;
  const body = {};
  for (const c of changes) (body[c.f.g] ||= {})[c.f.k] = c.after;
  $("#limits-save").disabled = true;
  try {
    await api("/api/settings", { body });
    toast(`Saved ${changes.length} limit change${changes.length > 1 ? "s" : ""}`, { tone: "good", detail: changes.map((c) => `${c.f.label} ${formatLimit(c.after, c.f.unit)}`).join(" · ") });
    refresh(); renderTab();
  } catch (err) {
    // Server messages name the setting ("risk.max_gross_pct=3 outside …"); put the message on that field.
    const m = /\b([a-z_]+)\.([a-z0-9_]+)\b/.exec(err.message);
    const f = m && LIMIT_FIELDS.find((x) => x.g === m[1] && x.k === m[2]);
    const input = f && form.querySelector(`#${fieldId(f)}`);
    if (input) { setFieldError(input, `Not saved: ${err.message.replace(/^[^\s]+\s*/, "")}`); revealInvalidField(input); }
    fail(err, "Nothing was saved. Fix the field and review again.");
    $("#limits-save").disabled = false;
  }
}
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
$("#tab-body").addEventListener("change", (e) => {
  if (e.target.id === "research-sort") changeResearchSort(e.target.value);
});
$("#tab-body").addEventListener("click", async (e) => {
  if (e.target.closest("#research-direction")) { changeResearchSort(state.researchSort.key, true); return; }
  const sort = e.target.closest("[data-sort]");
  if (sort) {
    changeResearchSort(sort.dataset.sort, sort.dataset.sort === state.researchSort.key);
    return;
  }
  const preset = e.target.closest("[data-gate-preset]");
  if (preset) {
    const name = preset.dataset.gatePreset, values = state.sys?.gate_presets?.[name] || {};
    const changes = LIMIT_FIELDS.filter((f) => f.g === "gates" && f.k in values && !sameValue(state.sys.settings.gates[f.k], values[f.k]))
      .map((f) => ({ f, before: state.sys.settings.gates[f.k], after: values[f.k], dir: changeDirection(f, state.sys.settings.gates[f.k], values[f.k]) }));
    const loosen = changes.filter((c) => c.dir === "loosens").length;
    const ok = await confirmDialog({ title: `Use ${name} gates?`, confirm: `Use ${name} gates`, tone: loosen ? "danger" : "primary",
      body: `<p>Applies to future research decisions; existing allocations are unchanged. Replaces any gate edits.</p>${changes.length ? `<ul class="change-list">${changes.map((c) =>
        `<li class="${c.dir}"><span>${esc(c.f.label)}</span><span class="num">${esc(formatLimit(c.before, c.f.unit))} → <b>${esc(formatLimit(c.after, c.f.unit))}</b></span>${c.dir === "loosens" ? '<span class="dir-tag">loosens</span>' : ""}</li>`).join("")}</ul>` : "<p class=\"muted\">Your gates already match this preset.</p>"}` });
    if (!ok) return;
    try { await api(`/api/gate-presets/${name}`, { method: "POST" }); toast(`Using ${name} gates`, { tone: "good" }); renderTab(); }
    catch (err) { fail(err); }
    return;
  }
  const llm = e.target.closest("[data-llm]"); if (llm) return openLLM(llm.dataset.llm).catch(fail);
});

// ---------------------------------------------------------------- drawers
let closeDrawer = null, drawerRequest = 0, drawerOrigin = null;
const recordRoute = /^#(experiment|strategy|order|llm|compare|replay)-(\d+)(?:-(\d+))?$/;

async function drawerRecord(path, ...more) {
  const request = ++drawerRequest, hash = location.hash;
  try {
    const record = more.length ? await Promise.all([path, ...more].map((p) => api(p))) : await api(path);
    return request === drawerRequest && hash === location.hash && !$("#app").classList.contains("hidden") ? record : null;
  } catch (err) {
    if (request === drawerRequest && hash === location.hash) throw err;
    return null;
  }
}
function drawer(title, html, hash) {
  const replacing = Boolean(closeDrawer);
  const previousHash = replacing ? drawerOrigin : recordRoute.test(location.hash) || location.hash === "#chats" ? null : location.hash;
  if (closeDrawer) closeDrawer({ keepHash: true });
  const previousFocus = document.activeElement;
  drawerOrigin = previousHash;
  $("#drawer-root").innerHTML = `<div class="drawer-bg"></div><div class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title"><div class="drawer-h"><h2 id="drawer-title">${esc(title)}</h2>
    <button class="btn small" id="drawer-close">Close</button></div><div class="drawer-scroll"><div class="drawer-b">${html}</div></div><div class="drawer-edge" aria-hidden="true"></div></div>`;
  // One history entry per open drawer. Switching records inside it keeps Back
  // pointed at the original workspace. A direct bookmark has no such entry.
  if (location.hash !== hash) {
    if (replacing) history.replaceState(history.state, "", hash);
    else history.pushState({ qdDrawerFrom: previousHash }, "", hash);
  }
  const panel = $(".drawer"), scroller = $(".drawer-scroll", panel), body = $(".drawer-b", panel);
  const tableEdges = [...panel.querySelectorAll(".metrics-scroll")].map((frame) => {
    const scroll = $(".tbl-scroll", frame);
    const update = () => {
      frame.classList.toggle("more-left", scroll.scrollLeft > 4);
      frame.classList.toggle("more-right", scroll.scrollLeft + scroll.clientWidth < scroll.scrollWidth - 4);
    };
    scroll.addEventListener("scroll", update, { passive: true });
    return update;
  });
  const updateEdge = () => {
    panel.classList.toggle("more-below", scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 4);
    tableEdges.forEach((update) => update());
  };
  const size = new ResizeObserver(updateEdge);
  size.observe(scroller); size.observe(body);
  scroller.addEventListener("scroll", updateEdge, { passive: true });
  let goingBack = false;
  const close = ({ keepHash = false, restoreFocus = true } = {}) => {
    drawerRequest++;
    if (!keepHash && typeof history.state?.qdDrawerFrom === "string" && location.hash === hash) {
      if (!goingBack) { goingBack = true; history.back(); }
      return; // hashchange closes the drawer after Back (or Escape/Close).
    }
    if (!keepHash) history.replaceState(null, "", previousHash || location.pathname + location.search);
    if (state.charts.exp) { state.charts.exp.chart.remove(); state.charts.exp = null; }
    size.disconnect();
    document.removeEventListener("keydown", onKey);
    $("#drawer-root").innerHTML = ""; $("#app").inert = false; closeDrawer = null; drawerOrigin = null;
    if (restoreFocus) (previousFocus?.isConnected && previousFocus !== document.body ? previousFocus : $("#overview")).focus({ preventScroll: true });
  };
  const onKey = (ev) => {
    if (document.querySelector("dialog[open]")) return;  // a confirmation on top owns the keyboard
    if (ev.key === "Escape") close();
    if (ev.key === "Tab") {
      const items = [...panel.querySelectorAll("button,a[href],input,select,summary,[tabindex='0']")]
        .filter((el) => !el.disabled && el.getClientRects().length && !el.closest("details:not([open]) :not(summary)"));
      const first = items[0], last = items[items.length - 1];
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last?.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first?.focus(); }
    }
  };
  closeDrawer = close;
  $("#app").inert = true;
  $("#drawer-close").onclick = () => close(); $(".drawer-bg").onclick = () => close();
  document.addEventListener("keydown", onKey); $("#drawer-close").focus();
}
function metricsTable(cols, { cagr = false } = {}) {
  const rows = [["Net return", "total_return", pct], ["CAGR", "cagr", pct], ["Sharpe", "sharpe", (x) => num(x)], ["Max drawdown", "max_drawdown", pct],
    ["Ann. volatility", "ann_vol", (x) => pct(x, 1, false)], ["Trades", "n_trades", (x) => x ?? "–"], ["Win rate", "win_rate", (x) => pct(x, 0, false)],
    ["Exposure", "exposure", (x) => pct(x, 0, false)], ["Cost drag", "cost_drag", (x) => pct(x, 2, false)]];
  return `<div class="metrics-scroll"><div class="tbl-scroll" tabindex="0" role="region" aria-label="Scrollable results table"><table class="tbl metrics-tbl"><thead><tr><th scope="col">Metric</th>${cols.map(([l]) => `<th scope="col" class="r">${esc(l)}</th>`).join("")}</tr></thead><tbody>
    ${rows.filter(([, k]) => cagr || k !== "cagr").map(([l, k, f]) => `<tr><th scope="row">${l}</th>${cols.map(([, m, w]) => `<td class="r num">${m && (k !== "cagr" || showAnnualizedReturn(w)) ? f(m[k]) : "–"}</td>`).join("")}</tr>`).join("")}</tbody></table></div></div>`;
}
const compareCell = (v) => v == null ? '<span class="muted">–</span>' : typeof v === "object"
  ? `<code>${esc(Array.isArray(v) ? v.join(", ") : Object.entries(v).map(([k, x]) => `${k}=${Array.isArray(x) ? x.join("/") : x}`).join(" · "))}</code>`
  : `<code>${esc(v)}</code>`;
const METRIC_FMT = { total_return: pct, max_drawdown: pct, cost_drag: (x) => pct(x, 2, false), exposure: (x) => pct(x, 0, false),
  fees_paid: (x) => money(x), slippage_paid: (x) => money(x), sharpe: (x) => num(x), deflated_psr: (x) => num(x, 3), n_trades: (x) => x ?? "–" };
async function openCompare(id) {
  const child = await drawerRecord(`/api/experiments/${encodeURIComponent(id)}`);
  if (!child) return;
  if (!child.parent_id) { toast(`Experiment #${child.id} is not recorded as a revision`, { tone: "warn" }); return openExperiment(id); }
  const parent = await api(`/api/experiments/${encodeURIComponent(child.parent_id)}`);
  const c = compareExperiments(child, parent);
  const span = (w) => w ? `${dateSpan(w.start, w.end)} · ${Number(w.bars || 0).toLocaleString(LOCALE)} bars` : "–";
  const gateMark = (pass) => pass == null ? '<span class="muted">–</span>' : pass ? `<span class="gate-pass">${MARK.pass} met</span>` : `<span class="gate-fail">${MARK.fail} missed</span>`;
  const changedRules = c.rules.filter((r) => r.changed);
  drawer(`Experiment #${child.id} vs. #${parent.id}`, `
    <div class="section"><p class="secondary">#${child.id} <b>${esc(child.hypothesis?.title || "")}</b> revises #${parent.id} <b>${esc(parent.hypothesis?.title || "")}</b>.
      ${changedRules.length ? `${changedRules.length} rule ${changedRules.length === 1 ? "field" : "fields"} changed` : "No rule fields changed"};
      ${c.gates.filter((g) => g.flipped).length} ${c.gates.filter((g) => g.flipped).length === 1 ? "gate" : "gates"} flipped.</p>
      <p><a href="#" data-exp="${child.id}">Open #${child.id}</a> · <a href="#" data-exp="${parent.id}">Open #${parent.id}</a></p></div>
    <div class="section"><h3>Rules</h3><div class="tbl-scroll"><table class="tbl compare-tbl"><thead><tr><th scope="col">Field</th><th scope="col">#${parent.id}</th><th scope="col">#${child.id}</th></tr></thead><tbody>
      ${c.rules.map((r) => `<tr class="${r.changed ? "changed" : ""}"><th scope="row">${esc(r.label)}${r.changed ? ' <span class="chip-changed">changed</span>' : ""}</th>
        <td>${r.key === "universe" && r.changed ? `${compareCell(r.parent)}${c.universe.removed.length ? `<div class="muted cell-sub">removed ${esc(c.universe.removed.join(", "))}</div>` : ""}` : compareCell(r.parent)}</td>
        <td>${r.key === "universe" && r.changed ? `${compareCell(r.child)}${c.universe.added.length ? `<div class="muted cell-sub">added ${esc(c.universe.added.join(", "))}</div>` : ""}` : compareCell(r.child)}</td></tr>`).join("")}</tbody></table></div></div>
    <div class="section"><h3>Sealed test dates</h3><dl class="spec"><dt>#${parent.id}</dt><dd>${span(c.dates.parent)}</dd><dt>#${child.id}</dt><dd>${span(c.dates.child)}</dd></dl>
      <p class="muted cell-sub">${c.dates.overlap == null ? "Test windows not recorded." : `${pct(c.dates.overlap, 0, false)} of #${child.id}'s test dates were already in #${parent.id}'s test, ${child.spec?.evolved_from ? "but the variant was picked without looking at that result" : "and the revision was written after seeing that result"}.`}
      #${child.id}'s test window: ${esc(holdoutLabel(child.leakage?.holdout_reuse_count, child.leakage?.deflation_window_days, child.holdout_reuse_lifetime))}.</p></div>
    <div class="section"><h3>Results and costs (sealed test, net)</h3><div class="tbl-scroll"><table class="tbl compare-tbl"><thead><tr><th scope="col">Metric</th><th scope="col" class="r">#${parent.id}</th><th scope="col" class="r">#${child.id}</th></tr></thead><tbody>
      ${c.metrics.map((m) => `<tr><th scope="row">${esc(m.label)}</th><td class="r num">${(METRIC_FMT[m.key] || num)(m.parent)}</td><td class="r num">${(METRIC_FMT[m.key] || num)(m.child)}</td></tr>`).join("")}</tbody></table></div></div>
    <div class="section"><h3>Gates</h3><div class="tbl-scroll"><table class="tbl compare-tbl"><thead><tr><th scope="col">Gate</th><th scope="col">#${parent.id}</th><th scope="col">#${child.id}</th></tr></thead><tbody>
      ${c.gates.map((g) => `<tr class="${g.flipped ? "changed" : ""}"><th scope="row">${esc(gateLabel(g.name))}${g.flipped ? ' <span class="chip-changed">flipped</span>' : ""}</th>
        <td>${gateMark(g.parent)} <span class="muted num">${g.parentValue == null ? "" : num(g.parentValue, 3)}</span></td>
        <td>${gateMark(g.child)} <span class="muted num">${g.childValue == null ? "" : num(g.childValue, 3)}</span></td></tr>`).join("")}</tbody></table></div></div>`, `#compare-${child.id}`);
}
const debateHTML = (d) => !d ? "" : `<div class="section"><h4>For and against (written before it started)</h4>
  <dl class="story"><dt>For</dt><dd>${rich(d.for)}</dd><dt>Against</dt><dd>${rich(d.against)}</dd></dl>${technical([d.for, d.against])}
  <p class="muted cell-sub">Two separate AI calls. The gates and limits decide, not this debate.</p></div>`;
async function openExperiment(id) {
  const e = await drawerRecord(`/api/experiments/${encodeURIComponent(id)}`);
  if (!e) return;
  const h = e.hypothesis || {};
  const w = e.windows;
  const parts = ["train", "validation", "test"].filter((k) => w?.[k]);
  const tl = parts.length ? `<div class="timeline" aria-hidden="true">${parts.map((k) => `<div class="${k}" style="flex:${Number(w[k].bars) || 0}"></div>`).join("")}</div>
    <ul class="timeline-legend">${parts.map((k) => `<li class="${k}"><span class="sw"></span><b>${cap(k)}${k === "test" ? " (sealed)" : ""}</b>
      <span class="muted">${dateSpan(w[k].start, w[k].end)} · ${w[k].bars.toLocaleString(LOCALE)} bars</span></li>`).join("")}</ul>` : "";
  const ch = e.challenge || {};
  const t = e.test || {};
  const g = e.gates;
  const decisions = (e.decisions || []).filter((d) => d.kind !== "debate"), debate = e.decisions?.findLast((d) => d.kind === "debate");
  const promotion = decisions.findLast((d) => ["reject", "revise", "allocate"].includes(d.kind));
  const probeDecision = decisions.findLast((d) => d.kind === "probe");
  const dec = promotion || probeDecision || decisions.at(-1);
  const spec = e.spec || {};
  const checks = g?.checks || [], missed = checks.filter((c) => !c.pass), passed = checks.filter((c) => c.pass);
  const decision = ({ reject: "Not promoted", revise: "Revise the idea", allocate: "Paper allocation approved", probe: "Probe approved" })[dec?.kind] || dec?.kind;
  const gateReading = (c, v) => c.name === "test_trades" ? Math.round(v) : num(v, 3);
  const gateOp = (op) => ({ "<=": "≤", ">=": "≥" })[op] || op;
  // A missing measurement is not a measurement of zero. Keep the threshold visible,
  // but say the gate was not evaluated and stays unmet.
  const gateMeasure = (c) => c.value == null
    ? `<span>not evaluated</span> <span class="muted">· threshold <span class="num">${esc(gateOp(c.op))} ${gateReading(c, c.threshold)}</span> · gate remains unmet</span>`
    : `<span class="num">${gateReading(c, c.value)} ${esc(gateOp(c.op))} ${gateReading(c, c.threshold)}</span>`;
  const gateRows = (rows) => rows.map((c) => `<div class="gate ${c.pass ? "pass" : "fail"}"><span class="mark">${c.pass ? MARK.pass : MARK.fail}</span>
    <div><b>${esc(gateLabel(c.name))}</b> ${gateMeasure(c)}<div class="muted cell-sub">${rich(c.why)}</div></div></div>`).join("");
  drawer(`Experiment #${e.id}: ${h.title || ""}`, `
    <div class="section">${expStatus(e.status)} <span class="muted">· ${esc(e.venue)} · created ${dt(e.created_at)} · frozen ${dt(e.frozen_at)} · by ${authorLabel(h.author)}</span>
      ${e.strategy ? ` · <a href="#" data-strat="${e.strategy.id}">${e.strategy.probe ? "probe" : "strategy"} ${esc(strategyName(e.strategy.name))} v${e.strategy.version} (${esc(e.strategy.probe && e.strategy.status === "active" ? "forward test" : e.strategy.status)})</a>` : ""}
      ${e.parent_id ? `<div class="revision-of">${e.spec?.evolved_from ? "Rule-made variant" : "Revision"} of <a href="#" data-exp="${e.parent_id}">experiment #${e.parent_id}</a> <a class="btn small" href="#compare-${e.id}">Compare with #${e.parent_id}</a></div>` : ""}</div>
    ${dec ? `<div class="section"><h3>Decision: ${esc(decision)}</h3>
      ${dec.kind === "reject" && e.strategy?.probe ? '<p class="cell-sub secondary">Not promoted to a regular allocation. The probe is a separate forward paper test.</p>' : ""}
      <details class="record-details"><summary>Decision rationale and lessons</summary>
        <p class="muted cell-sub">By ${authorLabel(dec.author)}${dec.llm_call_id && isOperator() ? ` · <a href="#" data-llm="${dec.llm_call_id}">Model inputs</a>` : ""}</p>
        <div class="pre">${rich(dec.rationale)}</div>
        ${(dec.details?.lessons || []).length ? `<h4>Recorded lessons</h4><ul class="notes">${dec.details.lessons.map((l) => `<li>${rich(l)}</li>`).join("")}</ul>` : ""}
        ${e.analysis?.details?.revision_idea ? `<h4>Original revision suggestion · ${e.revisions_left} revisions left</h4>
          <div class="pre">${rich(e.analysis.details.revision_idea)}</div>` : ""}
        ${probeDecision && probeDecision !== dec ? `<h4>Separate probe decision</h4><div class="pre">${rich(probeDecision.rationale)}</div>` : ""}${technical([dec.rationale, ...(dec.details?.lessons || []), e.analysis?.details?.revision_idea, probeDecision?.rationale])}</details></div>` : ""}
    ${debateHTML(debate?.details)}
    ${e.error ? `<div class="alert critical section"><span class="icon">${icon.alert}</span><div>${esc(e.error)}</div></div>` : ""}
    ${e.test ? `<div class="section"><h3>Historical screen · net of costs</h3>
      <p class="muted cell-sub">The rules were frozen before this experiment's test. The same dates may have informed earlier experiments, so this is not forward paper evidence.</p><dl class="test-headline">
      <div><dt>Net return</dt><dd>${pct(t.total_return)}</dd></div><div><dt>Max drawdown</dt><dd>${pct(t.max_drawdown)}</dd></div>
      <div><dt>Historical test window</dt><dd>${holdoutLabel(e.leakage?.holdout_reuse_count, e.leakage?.deflation_window_days, e.holdout_reuse_lifetime)}</dd></div>
      <div><dt>Trades</dt><dd>${t.n_trades ?? "–"}</dd></div></dl>${w?.test ? `<p class="muted cell-sub">${dateSpan(w.test.start, w.test.end)}</p>` : ""}</div>` : ""}
    <div class="section"><h3>Acceptance gates: ${checks.length ? gateCount(checks.length, missed.length) : "not evaluated"}</h3>
      ${g?.first_judged ? `<p class="muted cell-sub">Re-judged. When it first ran: ${gateCount(g.first_judged.checks?.length || 0, g.first_judged.failed?.length || 0)}${g.first_judged.failed?.length ? ` (missed ${esc(g.first_judged.failed.join(", "))})` : ""}.</p>` : ""}
      ${missed.length ? '<p class="muted cell-sub">Missed checks</p>' + gateRows(missed) : ""}
      ${passed.length ? `<details class="record-details"><summary>${passed.length} passed ${passed.length === 1 ? "check" : "checks"}</summary>${gateRows(passed)}</details>` : ""}</div>
    ${e.test && e.status !== "running" && isOperator() && (!e.strategy || e.strategy.probe) ? `<div class="rejudge-box"><div><b>Re-judge under current gates</b>
      <p>Re-checks the stored results against today's thresholds. No new backtest and no new look at the sealed test window. Refused if any threshold is looser than when this experiment first ran, because that would pick the bar after seeing the score. If every gate passes, the analyst makes a fresh decision.</p></div>
      <button class="btn" data-rejudge="${e.id}">Re-judge #${e.id}</button></div>` : ""}
    ${e.test && e.status !== "running" && isOperator() && (e.operator_probe_blocker === undefined ? (!e.strategy || !["active", "incubating"].includes(e.strategy.status)) : !e.operator_probe_blocker) ? `<div class="rejudge-box probe-box"><div><b>Paper-trade it as a manual probe</b>
      <p>Starts a small, clearly-labelled forward test with ${pct(state.s?.pipeline?.probe.allocation_pct ?? 0.03, 0, false)} of equity for ${state.s?.pipeline?.probe.lifetime_days ?? 14} days.
      Uses the frozen rules and the normal risk checks. ${(e.test.total_return ?? 0) > 0 ? "It made money on its sealed test." : "<b>It lost money on its sealed test</b>, so expect the same unless conditions changed."}</p></div>
      <button class="btn ${(e.test.total_return ?? 0) > 0 ? "primary" : ""}" data-probe="${e.id}" data-lost="${(e.test.total_return ?? 0) > 0 ? 0 : 1}">Start manual probe…</button></div>` : ""}
    <details class="record-details section"><summary>Hypothesis, rules and test dates</summary>
    <div class="section"><h3>Hypothesis (recorded before testing)</h3><div class="pre">${rich(h.rationale)}</div>
      <p><b>Prediction:</b> ${rich(h.prediction)}<br><b>Would drop it if:</b> ${rich(h.falsification)}</p>${technical([h.rationale, h.prediction, h.falsification])}</div>
    <div class="section"><h3>Rules</h3><dl class="spec">
      ${directionText(spec) ? `<dt>Direction</dt><dd>${esc(directionText(spec))}</dd>` : ""}
      <dt>Entry</dt><dd><code>${esc(spec.entry || "custom code")}</code></dd><dt>Exit</dt><dd><code>${esc(spec.exit || "custom code")}</code></dd>
      ${spec.rank_by ? `<dt>Rank by</dt><dd><code>${esc(spec.rank_by)}</code>, top ${esc(spec.top_k)}</dd>` : ""}
      <dt>Universe</dt><dd>${esc((spec.universe || []).join(", ")) || "–"}</dd>
      <dt>Parameter grid</dt><dd>${kv(spec.params)}</dd><dt>Chosen on train</dt><dd><b>${kv(e.chosen_params)}</b></dd>
      <dt>Sizing</dt><dd>${kv(spec.sizing)}${spec.stop_loss_pct ? ` · stop ${pct(spec.stop_loss_pct, 0, false)}` : ""}${spec.max_hold_bars ? ` · max hold ${spec.max_hold_bars} bars` : ""}</dd></dl>
      ${spec.kind === "code" ? `<pre class="pre"><code>${esc(spec.code)}</code></pre>` : ""}</div>
    ${tl ? `<div class="section"><h3>Chronological split (test window sealed until the rules were frozen)</h3>${tl}</div>` : ""}</details>
    ${e.test ? `<p class="muted cell-sub section">Fill timing: ${e.leakage?.execution_timing?.version >= 3
      ? "v3 · first reachable open after publication. The opening price estimates the first eligible quote after the session buffer and latency."
      : e.leakage?.execution_timing?.version >= 2
      ? `first bar open at or after the signal bar's close${e.leakage.execution_timing.usable_after_close_seconds ? ` + ${Math.round(e.leakage.execution_timing.usable_after_close_seconds / 60)} min data delay` : ""}.`
      : `${e.venue === "NASDAQ" ? "open two bars after the signal bar (earlier rule, up to a minute before the bar was published)" : "next bar's open (earlier rule)"}. Stored results are kept as they ran.`}</p>
    <details class="record-details section" id="test-details"><summary>Detailed results, benchmarks and stress tests</summary>
    <div class="section"><h3>Results (net of fees, spread, impact)</h3>${metricsTable([["Train", e.train, w?.train], ["Validation", e.validation, w?.validation], ["Test", t, w?.test],
      ["Test ×2 costs", ch.test_cost_x2, w?.test], ["Test +1 bar delay", ch.test_delay_1bar, w?.test], [`${t.benchmark_symbol} buy & hold`, t.benchmark_venue, w?.test], ["Universe buy & hold", t.benchmark_universe, w?.test]], { cagr: showAnnualizedReturn(w?.test) })}
      <div class="muted cell-sub" style="margin-top:6px">Probabilistic Sharpe (PSR): ${num(t.psr)} · Deflated PSR: ${num(t.deflated_psr)}. The deflated estimate accounts for trying ${e.leakage?.n_trials_for_deflation ?? "an unknown number of"} ideas (expected best annualised Sharpe from luck: ${num(t.sr_star_annualised)}).</div>
      ${(e.leakage?.n_trials_for_deflation ?? 0) <= 1 ? `<p class="caveat">Deflation counted only ${e.leakage?.n_trials_for_deflation ?? 0} trial, so it barely discounts luck here. Treat deflated PSR as an upper bound.</p>` : ""}
      ${!showAnnualizedReturn(w?.test) ? `<p class="muted cell-sub">Annualised growth (CAGR) is only shown for sealed tests of at least 90 days.</p>` : ""}</div>
    ${e.equity_curve?.test?.ts?.length ? `<div class="section"><h3>Test window: strategy vs. benchmark (growth of $1)</h3><div class="chart-tip" id="exp-tip" style="padding-left:0"></div><div class="chart-wrap" id="exp-chart" role="img" aria-label="Growth of one dollar on the sealed test: strategy versus benchmark" style="height:220px"></div>
      <div class="chart-legend" style="padding:0"><span><span class="sw" style="--sw:var(--text-primary)"></span>Strategy (net)</span><span><span class="sw dashed" style="--sw:var(--series-2)"></span>${esc(t.benchmark_symbol)} buy & hold</span></div></div>` : ""}
    <div class="section"><h3>Stress checks</h3><div class="secondary" style="font-size:13px">Similar settings with positive returns: ${pct(ch.neighbor_positive_frac, 0, false)} (median Sharpe ${num(ch.neighbor_median_sharpe)}) ·
      pre-test sub-periods positive: ${pct(ch.subperiod_positive_frac, 0, false)} · top-5 trades share of pre-test profit: ${ch.top5_concentration_pre_test == null ? "n/a (no profit)" : pct(ch.top5_concentration_pre_test, 0, false)}</div>
      <div class="tbl-scroll" style="margin-top:6px"><table class="tbl"><thead><tr><th>Sub-period</th><th class="r">Return</th><th class="r">Sharpe</th><th class="r">Trades</th></tr></thead><tbody>
      ${(ch.subperiods || []).map((s) => `<tr><td>${dateSpan(s.start, s.end)}</td><td class="r num ${signCls(s.total_return)}">${pct(s.total_return)}</td><td class="r num">${num(s.sharpe)}</td><td class="r num">${s.n_trades}</td></tr>`).join("")}</tbody></table></div></div>
    <div class="section"><h3>Data limitations & possible leakage</h3><ul class="notes secondary">${(e.leakage?.notes || []).map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div></details>` : ""}`, `#experiment-${e.id}`);
  const details = $("#test-details"), el = $("#exp-chart");
  if (el) details.addEventListener("toggle", () => {
    if (!details.open || !el.isConnected || state.charts.exp) return;
    const chart = LightweightCharts.createChart(el, { ...themedChartOptions(), autoSize: true });
    const b = chart.addLineSeries({ color: cssVar("--series-2"), lineWidth: 1.5, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });
    const a = chart.addLineSeries({ color: cssVar("--text-primary"), lineWidth: 2, priceLineVisible: false });
    const toS = (c) => (c?.ts || []).map((tt, i) => ({ time: tt, value: c.v[i] })).filter((p, i, arr) => i === 0 || p.time > arr[i - 1].time);
    a.setData(toS(e.equity_curve.test)); b.setData(toS(e.equity_curve.test_benchmark)); chart.timeScale().fitContent();
    chart.subscribeCrosshairMove((p) => { const x = p?.time ? p.seriesData.get(a) : null, y = p?.time ? p.seriesData.get(b) : null;
      $("#exp-tip").textContent = x ? `${day(p.time)}  strategy ${num(x.value, 3)}  benchmark ${y ? num(y.value, 3) : "–"}` : ""; });
    state.charts.exp = { chart, theme: () => chart.applyOptions(themedChartOptions()) };
  });
}
async function openStrategy(id) {
  const both = await drawerRecord(`/api/strategies/${encodeURIComponent(id)}`, `/api/trades?strategy_id=${encodeURIComponent(id)}`);
  if (!both) return;
  const [s, trades] = both;
  const sp = s.spec || {};
  const beside = holdText(s.live.return, s.hold_return, s.probe);
  drawer(`Strategy ${strategyName(s.name)} v${s.version}`, `
    <div class="section drawer-lead"><div>${strategyStatus(s)}${s.probe ? ' <span class="probe-chip">probe</span>' : ""} <span class="muted">· ${esc(s.venue)} · approved ${dt(s.created_at)} · from <a href="#" data-exp="${s.experiment_id}">experiment #${s.experiment_id}</a></span></div>
      ${s.status === "retired" || !isOperator() ? "" : `<button type="button" class="btn small danger" data-retire="${s.id}">Retire…</button>`}</div>
    <div class="section"><h4>What it trades (${s.symbols.length} symbol${s.symbols.length === 1 ? "" : "s"})</h4>
      <div class="sym-grid">${s.symbols.map((x) => `<div class="sym ${x.qty ? "held" : ""}"><b>${esc(x.symbol)}</b>
        <span>${x.qty ? `${qty(x.qty)} @ ${px(x.avg_cost)} · ${money(x.value)} <span class="${signCls(x.unrealized)}">${money(x.unrealized, 2)}</span>` : "not held"}</span>
        ${x.pending ? `<span class="sym-pend">${esc(x.pending)} order pending</span>` : ""}</div>`).join("")}</div>
       <div class="muted" style="font-size:12px;margin-top:8px">The rules are checked for every symbol on each 15-minute bar close${sp.direction ? `. ${esc(directionText(sp))}. Sized` : "; it buys whichever symbols signal, sized"} from its ${money(s.allocation)} allocation.</div></div>
    <div class="section"><h4>Thesis (recorded at approval)</h4><div class="pre">${rich(s.thesis)}</div></div>
    ${debateHTML(s.debate)}
    <div class="section"><h4>Exit plan & invalidation</h4><div class="pre">${rich(s.exit_plan)}</div><div class="secondary small-text" style="margin-top:6px">Invalidation: ${esc(readable(invalidationText(s.invalidation)))}</div></div>
    <div class="section"><h4>Rules (frozen)</h4><div style="font-size:13px">Entry <code>${esc(sp.entry || "code")}</code><br>Exit <code>${esc(sp.exit || "code")}</code><br>
      <span class="secondary">params ${kv(sp.fixed_params)}</span></div>
      ${technical([s.thesis, s.exit_plan, s.invalidation?.conditions], [`Name: ${s.name}`, `Parameters: ${JSON.stringify(sp.fixed_params ?? {})}`,
        ...s.symbols.map((x) => exactQty(`Exact ${x.symbol} quantity`, x.qty))])}</div>
     <div class="section"><h4>Forward paper performance</h4>
       <p><a class="btn small" href="#replay-${s.id}">Replay live vs. backtest</a> <span class="muted cell-sub">Bar by bar: what the frozen rules would have done and what paper trading did.</span></p>${s.live.fills === 0
       ? `<p>No fills yet. The ${money(s.allocation)} allocation is a trading budget.</p>`
       : `<div class="secondary">Paper return: ${pct(s.live.return)} over ${s.live.days_live} days on ${money(s.allocation)} · realised ${money(s.live.realized, 2)} ·
      unrealised ${money(s.live.unrealized, 2)} · fees ${money(s.live.fees, 2)} · avg slippage ${s.live.avg_slippage_bps ?? "-"} bp · avg spread ${s.live.avg_spread_bps ?? "-"} bp</div>`}${beside ? `<p>${esc(beside)}</p>` : ""}</div>
     <div class="section"><h4>Closed trades explained</h4>${tradeStories(trades)}</div>
     <div class="section"><h4>Historical sealed test</h4>${metricsTable([["Sealed test", s.expectations?.test, s.expectations?.windows?.test]], { cagr: showAnnualizedReturn(s.expectations?.windows?.test) })}</div>
    <div class="section"><h4>Reviews</h4>${(s.reviews || []).map((r) => `<div style="padding:8px 0;border-top:1px solid var(--border)"><b>${esc(r.kind)}</b> <span class="muted">${dt(r.ts)} · ${authorLabel(r.author)}</span> · <a href="#replay-${s.id}-${Math.floor(r.ts)}">Replay to this review</a>
      <div class="pre secondary" style="font-size:13px">${rich(r.rationale)}</div>${technical([r.rationale])}</div>`).join("") || `<div class="muted">No reviews yet (daily).</div>`}</div>`, `#strategy-${s.id}`);
}
// The same reading of the drawdown limit as the server's (quantdesk/units.py): a fraction, never a percentage.
function invalidationText(inv = {}) {
  const raw = Math.abs(Number(inv?.max_live_drawdown_pct));
  const dd = Number.isFinite(raw) && raw > 0 ? (raw > 1 ? raw / 100 : raw) : null;
  return [dd && dd <= 1 ? `retire at a ${pct(dd, 1, false)} live drawdown from the sleeve's peak` : "no drawdown limit recorded",
    inv?.review_after_days ? `review after ${inv.review_after_days} days` : null,
    inv?.min_trades_before_judging ? `judge after ${inv.min_trades_before_judging} trades` : null,
    inv?.conditions || null].filter(Boolean).join(" · ");
}
const barText = (ts) => ts == null ? "–" : `${dt(ts)} bar`;
function replaySide(r) {
  const s = r.shadow, l = r.live;
  const back = !s ? '<span class="muted">no signal</span>' : s.fill ? `${esc(s.reason)}; fills at the ${esc(dt(s.fill.ts))} open @ ${px(s.fill.px)}`
    : s.skip ? `${esc(s.reason)}; not filled (${esc(s.skip)})` : !s.executes ? `${esc(s.reason)}; fill falls after the replay window` : esc(s.reason);
  const paper = !l ? '<span class="muted">no order</span>' : `<a href="#" data-order="${l.order_id}">order #${l.order_id}</a> ${esc(l.status.replaceAll("_", " "))}${l.fill
    ? ` @ ${px(l.fill.px)} <span class="muted">(${esc(dt(l.fill.ts))}${l.fill.spread_bps != null ? ` · ${num(l.fill.spread_bps, 1)} bp spread` : ""})</span>`
    : l.status_note && l.status !== "filled" ? ` <span class="muted">· ${esc(readable(l.status_note))}</span>` : ""}`;
  return { back, paper };
}
// `until`: replay only what was known then (a review's timestamp), so later trades don't blur it.
async function openReplay(id, until) {
  const r = await drawerRecord(`/api/strategies/${encodeURIComponent(id)}/replay${until ? `?until=${encodeURIComponent(until)}` : ""}`);
  if (!r) return;
  const st = r.strategy, sm = r.summary || {}, rows = r.rows || [];
  const first = r.first_divergence == null ? null : rows[r.first_divergence];
  const label = { both: "same", pending: "fill pending", fill_differs: "fill differs", live_only: "paper only", shadow_only: "backtest only" };
  const delay = r.timing?.data_delay_seconds ? ` + ${Math.round(r.timing.data_delay_seconds / 60)} min data delay` : "";
  const focus = first ? (() => { const { back, paper } = replaySide(first); return `<div class="section replay-first"><h3>First divergence · ${esc(first.symbol)} ${esc(first.side)}</h3>
    <dl class="spec"><dt>Signal bar</dt><dd>${esc(barText(first.bar))}</dd>
      <dt>Usable from</dt><dd>${first.usable_at ? esc(dt(first.usable_at)) : "–"} <span class="muted">(bar close${delay})</span></dd>
      <dt>Backtest expected</dt><dd>${back}</dd><dt>Paper did</dt><dd>${paper}${first.live?.created_at ? ` <span class="muted">· decided ${esc(dt(first.live.created_at))}</span>` : ""}</dd>
      ${first.live?.rule_values?.length ? `<dt>Rule values paper saw</dt><dd><ul class="notes">${first.live.rule_values.map((v) => `<li><code>${esc(v)}</code></li>`).join("")}</ul></dd>` : ""}
      ${first.rule_values_now?.length ? `<dt>Same rule on today's data</dt><dd><ul class="notes">${first.rule_values_now.map((v) => `<li><code>${esc(v)}</code></li>`).join("")}</ul></dd>` : ""}
      ${(first.nearby_notes || []).length ? `<dt>Around that bar</dt><dd><ul class="notes">${first.nearby_notes.map((n) => `<li><span class="muted num">${esc(clock24(n.ts))} ${zone(n.ts)}</span> ${esc(readable(n.title))}</li>`).join("")}</ul></dd>` : ""}</dl>
    <p class="muted cell-sub">${first.match === "fill_differs" ? "Both sides signalled on this bar; only one filled. Paper's order status says why (risk engine, expiry, liquidity)."
      : "Different rule values on the same bar mean the stored bar changed after paper acted (late or revised data). The same values with no order point at timing: a restart, a data wait or the risk engine."}</p></div>`; })()
    : `<div class="section"><p>${rows.length ? `Paper trading and the backtest signalled and filled the same way on every bar${r.span?.until ? " up to then" : " so far"}${sm.pending ? `, with ${sm.pending} fill${sm.pending === 1 ? "" : "s"} still pending` : ""}.` : "No signals yet on either side."}</p></div>`;
  drawer(`Replay: ${strategyName(st.name)} v${st.version}`, `
    <div class="section"><p class="secondary">${r.span?.bars ?? 0} bars since ${esc(dt(r.span?.start))}. The backtest replays the frozen rules on today's stored bars with modelled costs and fills each signal at the first bar open at or after the signal bar was usable${r.timing?.data_delay_seconds ? ` (its close + ${Math.round(r.timing.data_delay_seconds / 60)} min)` : " (its close)"}.</p>
      ${r.span?.until ? `<p class="replay-until">Replaying up to <b>${esc(dt(r.span.until))}</b>, as a review then saw it. <a href="#replay-${st.id}">Replay to now</a></p>` : ""}
      <dl class="test-headline"><div><dt>Same signal and fill</dt><dd>${sm.matched ?? 0}</dd></div><div><dt>Fill pending</dt><dd>${sm.pending ?? 0}</dd></div><div><dt>Fill differs</dt><dd>${sm.fill_differs ?? 0}</dd></div>
        <div><dt>Paper only</dt><dd>${sm.live_only ?? 0}</dd></div><div><dt>Backtest only</dt><dd>${sm.shadow_only ?? 0}</dd></div><div><dt>Backtest trades</dt><dd>${sm.shadow_trades ?? 0} <span class="muted">${sm.shadow_return == null ? "" : pct(sm.shadow_return)}</span></dd></div></dl>
      <p><a href="#" data-strat="${st.id}">Back to ${esc(strategyName(st.name))}</a></p></div>
    ${focus}
    ${rows.length ? `<div class="section"><h3>Every decision</h3><div class="tbl-scroll"><table class="tbl replay-tbl"><thead><tr><th scope="col">Signal bar</th><th scope="col">Symbol</th><th scope="col">Side</th><th scope="col">Backtest</th><th scope="col">Paper</th><th scope="col">Match</th></tr></thead><tbody>
      ${rows.map((x, i) => { const { back, paper } = replaySide(x); return `<tr class="${!["both", "pending"].includes(x.match) ? "diverged" : ""}${i === r.first_divergence ? " first" : ""}">
        <td class="num">${x.bar == null ? `<span class="muted">${esc(x.live?.reason || "")}</span>` : esc(dt(x.bar))}</td><td>${esc(x.symbol)}</td><td>${esc(x.side)}</td><td>${back}</td><td>${paper}</td>
        <td><span class="match-${esc(x.match)}">${esc(label[x.match])}</span></td></tr>`; }).join("")}</tbody></table></div></div>` : ""}`, `#replay-${st.id}${until ? `-${Math.floor(until)}` : ""}`);
}
async function openOrder(id) {
  const o = await drawerRecord(`/api/orders/${encodeURIComponent(id)}`);
  if (!o) return;
  const fills = o.fills;
  drawer(`Order #${o.id}: ${o.side} ${o.symbol}`, `
    <div class="section"><span class="status ${esc(o.status)}">${esc(o.status.replaceAll("_", " "))}</span> <span class="muted">· ${esc(o.client_order_id)} · origin ${esc(o.origin)}</span></div>
    <div class="section"><h4>Rationale (written ${dt(o.created_at)}, before any fill)</h4><div class="pre">${rich(o.rationale)}</div></div>
    <div class="section"><h4>Risk engine</h4><div class="secondary" style="font-size:13px">${esc(readable(o.risk_check?.reason || o.status_note))}</div>
      ${(o.risk_check?.checks || []).map((c) => `<div class="gate ${c.pass ? "pass" : "fail"}"><span class="mark">${c.pass ? MARK.pass : MARK.fail}</span><div><b>${esc(cap(readable(c.check)))}</b> <span class="muted">${esc(readable(c.detail))}</span></div></div>`).join("")}</div>
    <div class="section"><h4>Execution</h4>${o.sizing ? `<p>${rich(sizingText(o.sizing, o.side === "short"))}</p>` : ""}<div class="secondary" style="font-size:13px">Qty ${qty(o.qty)} · eligible ${dt(o.eligible_at)} · expires ${dt(o.expires_at)} · filled ${qty(o.filled_qty)} @ ${px(o.avg_price)} · fees ${money(o.fees, 2)}</div>
      ${fills.map((f) => `<div style="font-size:13px;margin-top:6px">Fill ${dt(f.ts)}: ${qty(f.qty)} @ ${px(f.price)} (bid ${px(f.ref_bid)} / ask ${px(f.ref_ask)}; ${esc(readable(f.price_basis))}; impact ${num(f.slippage_bps, 1)} bp; fee ${money(f.fee, 2)})</div>`).join("")}
      ${technical([o.rationale, o.risk_check?.reason || o.status_note, ...(o.risk_check?.checks || []).map((c) => `${c.check}: ${c.detail}`), ...fills.map((f) => f.price_basis)],
        [exactQty("Exact quantity", o.qty), exactQty("Exact filled quantity", o.filled_qty), ...fills.map((f) => exactQty("Exact fill quantity", f.qty))])}</div>`, `#order-${o.id}`);
}
async function openLLM(id) {
  if (!isOperator()) return;
  const c = await drawerRecord(`/api/llm_calls/${encodeURIComponent(id)}`);
  if (!c) return;
  drawer(`LLM call #${c.id}: ${c.purpose}`, `<div class="section secondary" style="font-size:13px">${esc(c.served_model || c.model)} · ${dt(c.ts)} · ${c.input_tokens} in / ${c.output_tokens} out
    (${c.cache_read_tokens} cached) · ${money(c.cost_usd, 4)} · ${esc(c.status)} ${esc(c.error || "")}</div>
    <div class="section"><h4>Inputs given to the model</h4><pre class="pre" style="font-size:12px">${esc(c.request?.user || "")}</pre></div>
    <div class="section"><h4>Response</h4><pre class="pre" style="font-size:12px">${esc(c.response || "")}</pre></div>`, `#llm-${c.id}`);
}
document.addEventListener("click", async (e) => {
  const pr = e.target.closest("[data-probe]");
  if (pr) {
    e.preventDefault(); e.stopPropagation();
    const probe = state.s?.pipeline?.probe || {}, cand = (state.s?.pipeline?.candidates || []).find((c) => String(c.id) === pr.dataset.probe);
    const lost = cand ? cand.test_return <= 0 : pr.dataset.lost === "1";
    if (!(await confirmDialog({ title: `Paper-trade #${pr.dataset.probe} as a manual probe?`, confirm: "Start probe",
      body: `<ul class="confirm-list"><li>Allocates ${pct(probe.allocation_pct ?? 0.03, 0, false)} of equity for ${probe.lifetime_days ?? 14} days, with the normal risk checks.</li>
        ${lost ? "<li><b>It lost money on its sealed test</b>, so expect the same unless conditions changed.</li>" : ""}
        <li>A probe collects a forward paper record. It is not evidence of an edge.</li></ul>` }))) return;
    pr.disabled = true;
    try {
      await api(`/api/control/probe_${pr.dataset.probe}`, { method: "POST" });
      toast(`Starting probe for #${pr.dataset.probe}`, { tone: "good", detail: "The worker starts it within ~15 seconds; it trades from the next bar close." });
      if (closeDrawer) closeDrawer();
      setTimeout(refresh, 16000);
    } catch (err) { fail(err); pr.disabled = false; }
    return;
  }
  const rj = e.target.closest("[data-rejudge]");
  if (rj) {
    if (!(await confirmDialog({ title: `Re-judge experiment #${rj.dataset.rejudge}?`, confirm: "Re-judge",
      body: "<p>Only the gate check and the decision run again, under today's thresholds. No new backtest and no new look at the sealed test window.</p>" }))) return;
    rj.disabled = true;
    try {
      await api(`/api/control/rejudge_${rj.dataset.rejudge}`, { method: "POST" });
      toast(`Re-judging experiment #${rj.dataset.rejudge}`, { tone: "good", detail: "Starts within ~15 seconds. If any gate is looser than when it first ran, it is refused and the journal says why; otherwise you'll get a notification with the decision." });
      if (closeDrawer) closeDrawer();
    } catch (err) { fail(err); rj.disabled = false; }
    return;
  }
  const ret = e.target.closest("[data-retire]");
  if (ret) {
    if (await confirmDialog({ title: "Retire this strategy?", tone: "danger", confirm: "Retire and close positions",
      body: "<p>Cancels its queued entries and sells its holdings at the next usable quotes. A retired strategy never trades again.</p>" })) {
      try { await api(`/api/strategies/${ret.dataset.retire}/retire`, { method: "POST" }); toast("Strategy retired", { detail: "Its positions are being closed." }); closeDrawer?.(); renderTab(); refresh(); }
      catch (err) { fail(err); }
    }
    return;
  }
  const a = e.target.closest("[data-exp],[data-strat],[data-order],[data-llm]");
  if (!a || e.target.closest(".gate-more") || a.closest("#tab-body [data-llm]") && !a.matches("a")) return;
  if (a.dataset.exp) { e.preventDefault(); openExperiment(a.dataset.exp).catch(fail); }
  else if (a.dataset.strat) { e.preventDefault(); openStrategy(a.dataset.strat).catch(fail); }
  else if (a.dataset.order) { e.preventDefault(); openOrder(a.dataset.order).catch(fail); }
  else if (a.dataset.llm && a.matches("a")) { e.preventDefault(); openLLM(a.dataset.llm).catch(fail); }
});

// ---------------------------------------------------------------- journal
// Each chip covers a group of entry kinds: "Research" is every step of the research loop.
const KINDS = [["research", "Research", ["observation", "research", "hypothesis", "test", "decision"]],
  ["trades", "Trades", ["intent", "order", "fill"]], ["review", "Reviews", ["review"]], ["risk", "Risk", ["risk"]],
  ["data", "Data", ["data"]], ["system", "System", ["system"]]];
const activeKinds = () => new Set(KINDS.filter(([k]) => state.filter.has(k)).flatMap(([, , ks]) => ks));
const FILTER_STORAGE = "qd-journal-filters";
function restoreJournalFilters() {
  try {
    const saved = JSON.parse(localStorage.getItem(FILTER_STORAGE));
    if (Array.isArray(saved)) state.filter = new Set(saved.filter((k) => KINDS.some(([key]) => k === key)));
  } catch {}
}
function renderFilters() {
  $("#filters").innerHTML = `<button class="fchip ${state.filter.size ? "" : "on"}" data-k="" aria-pressed="${!state.filter.size}">All</button>` +
    KINDS.map(([k, l]) => `<button class="fchip ${state.filter.has(k) ? "on" : ""}" data-k="${k}" aria-pressed="${state.filter.has(k)}">${l}</button>`).join("");
}
function mergeJournal(rows) {
  const entries = new Map(state.journal.map((j) => [j.id, j]));
  for (const row of rows) entries.set(row.id, row);
  const all = [...entries.values()].sort((a, b) => b.id - a.id);
  state.journal = all.slice(0, 1000 + state.paged);
  // Entries dropped here can be loaded again, so no filter may count them as loaded.
  if (all.length > state.journal.length) for (const key in state.oldest) state.oldest[key] = Math.max(state.oldest[key], state.journal.at(-1).id);
}
// The feed starts with one page and "Load more" adds the next. state.oldest says how far back each filter is loaded
// without a gap (0: to the beginning); "" is the unfiltered feed, which covers every kind.
const PAGE = 20;
const filterKey = () => [...activeKinds()].join(",");
const loadedTo = (key) => Math.min(state.oldest[key] ?? Infinity, state.oldest[""] ?? Infinity);
// One entry more than a page is asked for, to know whether another page follows.
const pageEnd = (rows) => rows.length > PAGE ? rows[PAGE - 1].id : 0;
async function loadOlder() {
  const key = filterKey(), stream = state.es;
  const rows = await api(`/api/journal?limit=${PAGE + 1}&before_id=${loadedTo(key)}${key ? `&kind=${encodeURIComponent(key)}` : ""}`);
  if (state.es !== stream || !stream) return;
  state.oldest[key] = Math.min(state.oldest[key] ?? Infinity, pageEnd(rows)); state.paged += PAGE;
  mergeJournal(rows); renderFeed();
}
const moreButton = document.createElement("button");
Object.assign(moreButton, { type: "button", className: "btn feed-more", textContent: "Load more" });
moreButton.dataset.jid = "more";
moreButton.addEventListener("click", async () => {
  if (moreButton.ariaBusy === "true") return;  // not disabled: that would drop the keyboard focus
  if (moreButton.dataset.loaded) { state.paged += PAGE; renderFeed(); return; }  // already here, only past the display cap
  moreButton.ariaBusy = "true";
  try { await loadOlder(); } catch (err) { fail(err, "Could not load older journal entries."); }
  moreButton.ariaBusy = "false";
});
async function loadFilteredJournal() {
  const key = filterKey(), stream = state.es;
  if (!key || state.oldest[key] != null || !loadedTo(key)) return;
  try { await loadOlder(); } catch (err) {
    if (state.es === stream) fail(err, "Could not load older filtered journal entries.");
  }
}
$("#filters").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-k]"); if (!b) return;
  if (!b.dataset.k) state.filter.clear(); else state.filter.has(b.dataset.k) ? state.filter.delete(b.dataset.k) : state.filter.add(b.dataset.k);
  try { localStorage.setItem(FILTER_STORAGE, JSON.stringify([...state.filter])); } catch {}
  renderFilters(); renderFeed();
  if ($("#journal-search").value.trim()) searchJournal();
  $(`#filters [data-k="${b.dataset.k}"]`)?.focus({ preventScroll: true });
  $("#feed").scrollTop = 0;
  await loadFilteredJournal();
});
// Typing filters what is loaded at once; the server then searches the full history.
let searchTimer = null;
async function searchJournal() {
  const query = $("#journal-search").value.trim();
  const kinds = [...activeKinds()].join(",");
  if (!query) { state.search = { query: "", kinds: "", rows: [] }; return; }
  try {
    const stored = storedWords(query);
    const rows = await api(`/api/journal?limit=200&q=${encodeURIComponent(query)}${stored.map((s) => `&stored=${encodeURIComponent(s)}`).join("")}${kinds ? `&kind=${encodeURIComponent(kinds)}` : ""}`);
    if ($("#journal-search").value.trim() !== query) return;  // a newer search is on its way
    state.search = { query, kinds, rows: stored.length ? rows.filter((j) => journalMatches(j, query)) : rows, capped: rows.length >= 200 };
    renderFeed();
  } catch (err) { fail(err, "Could not search the full journal."); }
}
$("#journal-search").addEventListener("input", () => {
  renderFeed(); $("#feed").scrollTop = 0;
  clearTimeout(searchTimer); searchTimer = setTimeout(searchJournal, 300);
});
// The journal reads as a log: one aligned time column, an explicit kind label, then the entry.
const dayKey = (ts) => new Date(ts * 1000).toDateString();
function entryHTML(j, fresh) {
  const refs = j.refs || {};
  const { kind, title } = journalPresentation(j);
  const links = [];
  if (refs.experiment_id) links.push(`<a href="#" data-exp="${refs.experiment_id}">experiment #${refs.experiment_id}</a>`);
  if (refs.strategy_id) links.push(`<a href="#" data-strat="${refs.strategy_id}">${kind === "probe" ? "probe" : "strategy"} #${refs.strategy_id}</a>`);
  if (refs.order_id) links.push(`<a href="#" data-order="${refs.order_id}">order #${refs.order_id}</a>`);
  if (j.llm_call_id && isOperator()) links.push(`<a href="#" data-llm="${j.llm_call_id}">model inputs</a>`);
  const checks = refs.trade_checks;
  const decision = refs.decision_evidence;
  const next = decision?.outcome === "allocate" ? "Admitted to regular paper trading, subject to allocation limits." :
    decision?.outcome === "revise" ? "Revision recorded. No regular allocation for these rules." :
    decision?.outcome === "reject" ? "No regular allocation. Any paper probe is a separate decision." : null;
  const hasChecks = Array.isArray(checks) && checks.length > 0;
  // A promotion decision leads with its recorded test result; the analyst's rationale is one click away.
  // A "no experiment" entry leads with its reason; the recorded trade counts behind it are one click away.
  const long = !next && (j.body || "").length > 420;
  const evidence = next ? `<div class="entry-evidence"><b>Recorded test result</b>
    <p>Historical return after costs: ${pct(decision.test_return)} · Trades: ${esc(decision.test_trades ?? "–")}.
    ${decision.gates_passed ? "All gates passed." : `Missed gates: ${decision.failed_gates.map((g) => esc(gateLabel(g))).join(", ")}.`}</p>
    <p><b>Next:</b> ${next}</p></div>` : "";
  const counts = hasChecks ? `<details class="entry-details"><summary>View evidence · ${checks.length} trade count${checks.length === 1 ? "" : "s"}</summary><ul>${checks.map((c) =>
    `<li><a href="#" data-exp="${esc(c.experiment_id)}">Experiment #${esc(c.experiment_id)}</a>: ${esc(c.trades)} trades; ${c.trades >= c.minimum ? "met" : "below"} the minimum of ${esc(c.minimum)}.</li>`).join("")}</ul></details>` : "";
  return `<div class="entry k-${esc(kind)} ${fresh ? "fresh" : ""}" data-jid="${j.id}">
    <time class="entry-time" datetime="${esc(new Date(j.ts * 1000).toISOString())}" title="${esc(dt(j.ts))}">${esc(clock24(j.ts))}</time>
    <span class="kind ${esc(kind)}">${esc(cap(kind || "entry"))}</span>
    <div class="entry-title">${rich(title)}</div>
    <div class="entry-main">${next ? `${evidence}<details><summary>Analyst rationale</summary><div class="entry-body">${rich(j.body)}</div></details>` :
      `<div class="entry-body ${long || hasChecks ? "clamp" : ""}">${rich(j.body)}</div>
      ${long ? `<button type="button" class="entry-more" data-more aria-expanded="false">Show more</button>` : ""}${counts}`}${technical([j.title, j.body])}
      <div class="entry-meta"><span class="author">${authorLabel(j.author)}</span>${j.kind === "intent" ? '<span class="muted">intent, not a fill</span>' : ""}</div>
      ${links.length ? `<div class="entry-refs">${links.join("")}</div>` : ""}</div></div>`;
}
// Several strategies waiting for one bar: one row naming the bar, the waiting strategies one click away.
function groupHTML(g) {
  const first = g.entries.at(-1), last = g.entries[0];
  const links = g.entries.map((j) => j.refs?.strategy_id ? `<li><a href="#" data-strat="${j.refs.strategy_id}">${esc(strategyName(g.names[g.entries.indexOf(j)]))}</a></li>` : `<li>${esc(strategyName(g.names[g.entries.indexOf(j)]))}</li>`);
  return `<div class="entry k-data entry-group" data-jid="${esc(groupKey(g))}">
    <time class="entry-time" datetime="${esc(new Date(last.ts * 1000).toISOString())}" title="${esc(dt(first.ts))} – ${esc(dt(last.ts))}">${esc(clock24(last.ts))}</time>
    <span class="kind data">Data</span>
    <div class="entry-title">${g.entries.length} strategies waiting for the ${esc(g.bar)}</div>
    <div class="entry-main"><details class="entry-details"><summary>Show strategies</summary><ul>${links.join("")}</ul></details>
      <div class="entry-meta"><span class="author">${authorLabel(last.author)}</span></div></div></div>`;
}
const groupKey = (g) => `g-${g.entries.map((j) => j.id).join("-")}`;
function renderFeed(freshIds = new Set()) {
  const feed = $("#feed");
  const kinds = activeKinds();
  const query = $("#journal-search").value.trim();
  const end = loadedTo(filterKey());  // older entries another filter loaded would show with gaps between them
  const keep = (j) => (!kinds.size || kinds.has(j.kind)) && (query ? journalMatches(j, query) : j.id >= end);
  let matches = state.journal.filter(keep);
  const searched = query && state.search.query === query && state.search.kinds === [...kinds].join(",");
  if (searched) {  // the server searched the full history; merge it with what is loaded
    const byId = new Map(matches.map((j) => [j.id, j]));
    for (const j of state.search.rows) if (!kinds.size || kinds.has(j.kind)) byId.set(j.id, j);
    matches = [...byId.values()].sort((a, b) => b.id - a.id);
  }
  const shown = matches.slice(0, 300 + state.paged);
  // Don't evict the row under the keyboard just because it slid past the display cap.
  const focusedRow = document.activeElement.closest("#feed [data-jid]");
  if (focusedRow && matches.length > shown.length) {
    const index = matches.findIndex((j) => String(j.id) === focusedRow.dataset.jid);
    if (index >= shown.length) shown.push(matches[index]);
  }
  const items = groupJournal(shown);
  const results = $("#journal-results");
  const more = matches.length > shown.length ? ` · showing ${shown.length}` : "";
  const summary = query ? `${matches.length}${searched && state.search.capped ? "+" : ""} ${matches.length === 1 ? "match" : "matches"} ${searched ? "in the full history" : "in loaded entries · searching the full history…"}${more}` :
    matches.length > shown.length ? `Showing ${shown.length} of ${matches.length} loaded entries` : "";
  if (results.textContent !== summary) results.textContent = summary;
  // Journal records are immutable. Leave retained nodes attached (including their
  // buttons, expanded bodies and text selection) and insert only the new records.
  const previous = new Map([...feed.children].map((node) => [node.dataset.jid || node.dataset.dayStart, node]));
  const desired = [], template = document.createElement("template");
  if (!items.length) {  // "Load more" may still follow: the cache cap can push out every entry of a filter
    const text = query ? (searched ? "No matches in the full history. Try a different search or change the filters." : "Searching the full history…") : `No ${end > 0 ? "loaded" : "journal"} entries${state.filter.size ? " for these filters" : " yet"}.`;
    let note = previous.get(text);
    if (!note) { note = document.createElement("div"); note.className = "empty"; note.dataset.jid = note.textContent = text; }
    desired.push(note); previous.delete(text);
  }
  let lastDay = null;
  for (const item of items) {
    const j = item.entry || item.entries[0];
    const d = dayKey(j.ts);
    if (d !== lastDay) {
      const key = `day-${j.id}`;
      let heading = previous.get(key);
      if (!heading) {
        heading = document.createElement("div"); heading.className = "log-day"; heading.dataset.dayStart = key;
        heading.setAttribute("role", "separator"); heading.textContent = `${day(j.ts)} · ${zone(j.ts)}`;
      }
      desired.push(heading); previous.delete(key); lastDay = d;
    }
    const id = item.entry ? String(j.id) : groupKey(item);
    let row = previous.get(id);
    if (!row) {
      template.innerHTML = item.entry ? entryHTML(j, freshIds.has(j.id)) : groupHTML(item);
      row = template.content.firstElementChild;
    }
    desired.push(row); previous.delete(id);
  }
  moreButton.dataset.loaded = matches.length > shown.length ? "1" : "";
  if (!query && (end > 0 || matches.length > shown.length)) { desired.push(moreButton); previous.delete("more"); }
  else if (document.activeElement === moreButton) $("#journal").focus({ preventScroll: true });
  previous.forEach((node) => node.remove());
  let cursor = feed.firstElementChild;
  for (const node of desired) {
    if (cursor === node) cursor = cursor.nextElementSibling;
    else feed.insertBefore(node, cursor);
  }
}
$("#feed").addEventListener("click", (e) => {
  const m = e.target.closest("[data-more]"); if (!m) return;
  const collapsed = m.closest(".entry").querySelector(".entry-body").classList.toggle("clamp");
  m.setAttribute("aria-expanded", String(!collapsed)); m.textContent = collapsed ? "Show more" : "Show less";
});
async function loadJournal() {
  const rows = await api(`/api/journal?limit=${PAGE + 1}`);
  state.oldest = { "": pageEnd(rows) }; state.paged = 0;
  state.journal = rows; state.lastId = rows.length ? rows[0].id : 0;
  // After a run of restarts the first page is all system entries, and the check-in still needs the latest real one.
  if (rows.length && rows.every((j) => j.kind === "system"))
    mergeJournal(await api(`/api/journal?limit=1&kind=${KINDS.filter(([k]) => k !== "system").flatMap(([, , kinds]) => kinds).join(",")}`));
  renderFeed(); renderCheckin();
  connectStream();
  await loadFilteredJournal();
}
function connectStream() {
  if (state.es) state.es.close();
  const es = new EventSource(`/api/stream?after_id=${state.lastId}`);
  state.es = es;
  es.addEventListener("journal", (ev) => {
    if (state.es !== es) return;
    const j = JSON.parse(ev.data);
    if (j.id <= state.lastId) return;
    state.lastId = j.id; mergeJournal([j]);
    renderFeed(new Set([j.id]));
    renderCheckin();
    notifyFromJournal(j);
    if (["fill", "decision", "review", "risk", "test"].includes(j.kind)) refresh();
    if (["test", "decision"].includes(j.kind) && state.tab === "research" && !$("#drawer-root").innerHTML) renderTab();
  });
  es.onopen = () => { $("#live-badge").className = "badge ok"; $("#live-badge").innerHTML = '<span class="dot"></span>live'; };
  es.onerror = () => { $("#live-badge").className = "badge bad"; $("#live-badge").innerHTML = '<span class="dot"></span>reconnecting'; };
}

// ---------------------------------------------------------------- ask
const SUGGEST = [["Current research", "What are you researching right now?"], ["Why cash?", "Why are you holding cash?"], ["Latest lesson", "What did your last failed test teach you?"]];
$("#suggest").innerHTML = SUGGEST.map(([label, q]) => `<button class="fchip" data-q="${esc(q)}">${esc(label)}</button>`).join("");
$("#suggest").addEventListener("click", (e) => { const b = e.target.closest("[data-q]"); if (b) askQuestion(b.dataset.q); });
$("#ask-form").addEventListener("submit", (e) => { e.preventDefault(); const q = $("#ask-input").value.trim(); if (q) askQuestion(q); });
const STEP_LABEL = { symbols: "Reading the question", account: "Account & positions", orders: "Orders & fills", strategies: "Strategies",
  research: "Research records", gathered: "Records collected", rules: "Rules engine", model: "Asking the AI", model_failed: "Model failed",
  answered: "Answer received", fallback: "Falling back to rules", verify: "Checking citations" };
const responder = (a) => a.author === "llm" ? `AI analyst${a.model ? ` (${esc(a.model)})` : ""}` : authorLabel(a.author);
function citeLinks(list) {
  return (list || []).map((c) => {
    const [t, id] = c.split(":");
    return t === "experiment" ? `<a href="#" data-exp="${esc(id)}">${esc(readable(c))}</a>` : t === "strategy" ? `<a href="#" data-strat="${esc(id)}">${esc(readable(c))}</a>` :
      t === "order" ? `<a href="#" data-order="${esc(id)}">${esc(readable(c))}</a>` : esc(readable(c));
  }).join(", ");
}
function answerHTML(a) {
  return `<div class="pre" style="margin-top:4px">${rich(a.answer)}</div>${technical([a.answer])}
    <div class="muted" style="font-size:12px;margin-top:6px">${responder(a)} · ${dt(a.ts)} · sources: ${citeLinks(a.citations) || "none"}${a.unknowns ? ` · ${esc(a.unknowns)}` : ""}</div>`;
}
function renderSteps(steps, done) {
  return `<ol class="ask-steps" aria-label="Progress">${steps.map((st, i) => {
    const live = !done && i === steps.length - 1, bad = st.step === "model_failed" || st.step === "fallback";
    return `<li class="${live ? "live" : bad ? "bad" : "ok"}"><span class="step-mark" aria-hidden="true"></span><span><b>${esc(STEP_LABEL[st.step] || st.step)}</b> <span class="muted">${esc(st.detail || "")}</span></span><span class="muted step-t">${st.t.toFixed(1)}s</span></li>`;
  }).join("")}</ol>`;
}
let askRun = 0;
async function askQuestion(q) {
  const run = ++askRun, started = performance.now();
  $("#ask-input").value = q;
  const steps = [{ step: "symbols", detail: "Sending the question", t: 0 }];
  const box = $("#answer");
  const paint = (done = false, tail = "") => {
    if (run !== askRun) return;
    box.innerHTML = `<div class="q">${esc(q)}</div>${done ? `<details class="ask-trace"><summary>${steps.length} steps · ${((performance.now() - started) / 1000).toFixed(1)}s</summary>${renderSteps(steps, true)}</details>`
      : `<div role="status" aria-live="polite">${renderSteps(steps, false)}<div class="muted step-elapsed">Working… ${((performance.now() - started) / 1000).toFixed(1)}s</div></div>`}${tail}`;
  };
  paint();
  const tick = setInterval(() => { const el = $(".step-elapsed", box); if (el && run === askRun) el.textContent = `Working… ${((performance.now() - started) / 1000).toFixed(1)}s`; }, 200);
  try {
    const r = await fetch("/api/ask/stream", { method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-QD": "1" }, body: JSON.stringify({ question: q }) });
    if (r.status === 401) { showLogin(); throw new Error("login required"); }
    if (!r.ok) { let m = r.statusText; try { m = (await r.json()).detail || m; } catch {} throw new Error(m); }
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = "", answer = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line) continue;
        const ev = JSON.parse(line);
        if (ev.type === "step") { if (steps.length === 1 && steps[0].detail === "Sending the question") steps.length = 0; steps.push(ev); paint(); }
        else if (ev.type === "error") throw new Error(ev.detail);
        else if (ev.type === "answer") answer = ev;
      }
    }
    if (!answer) throw new Error("the answer stream ended early");
    paint(true, answerHTML(answer));
  } catch (err) { if (run === askRun) paint(true, `<div class="err">${esc(err.message)}</div>`); }
  finally { clearInterval(tick); }
}

// ---------------------------------------------------------------- chat history
async function openChats() {
  const rows = await drawerRecord("/api/questions?limit=200");
  if (!rows) return;
  let lastDay = "";
  const items = rows.map((c) => {
    const d = day(c.ts), head = d !== lastDay ? `<h3 class="chat-day">${esc(d)}</h3>` : "";
    lastDay = d;
    return `${head}<article class="chat-item"><div class="chat-meta"><span class="badge ${c.author === "llm" ? "ok" : ""}">${responder(c)}</span><span class="muted num">${dt(c.ts)}</span></div>
      <div class="q">${esc(c.question)}</div><div class="pre chat-answer">${rich(c.answer || "")}</div>${technical([c.answer])}
      <div class="muted chat-src">sources: ${citeLinks(c.citations) || "none"}${c.unknowns ? ` · ${esc(c.unknowns)}` : ""}</div>
      <button class="btn small" data-reask="${esc(c.question)}">Ask again</button></article>`;
  }).join("");
  drawer("Chat history", rows.length ? `<p class="muted">${rows.length} question${rows.length === 1 ? "" : "s"}, newest first.</p><div class="chat-list">${items}</div>`
    : `<p class="muted">No questions yet. Ask the desk from the journal panel.</p>`, "#chats");
  $(".chat-list")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-reask]"); if (!b) return;
    const q = b.dataset.reask; closeDrawer?.(); askQuestion(q); $("#ask-input").scrollIntoView({ block: "nearest" });
  });
}
$("#btn-chats").addEventListener("click", () => { if (location.hash === "#chats") openChats().catch(fail); else location.hash = "chats"; });

// ---------------------------------------------------------------- main loop
// Strips that scroll sideways on phones show a fade on the side that has more items.
function edgeCue(el) {
  if (!el) return;
  const update = () => {
    el.classList.toggle("more-left", el.scrollLeft > 4);
    el.classList.toggle("more-right", el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  };
  el.addEventListener("scroll", update, { passive: true });
  window.addEventListener("resize", update);
  update();
}
edgeCue($("#tabs"));
// Move the same status elements, so reading and focus order match the phone layout.
const phone = matchMedia("(max-width: 640px)");
const statusPanels = [$("#statusbar"), $("#alerts"), $("#connection-alert")];
function placeStatusPanels() {
  const active = document.activeElement;
  (phone.matches ? $("#checkin") : $(".topbar")).after(...statusPanels);
  if (statusPanels.some((panel) => panel.contains(active))) active.focus({ preventScroll: true });
}
phone.addEventListener("change", placeStatusPanels);
placeStatusPanels();
// The journal pane sticks flush under the top bar, whose height changes with its content and the viewport.
new ResizeObserver(([e]) => document.documentElement.style.setProperty("--topbar-h", `${Math.round(e.target.getBoundingClientRect().height)}px`))
  .observe($(".topbar"));
// Figures inside prose (counts, money, times, percentages) render in the mono face; words stay in the UI face.
// Tokens touching a slash ("24/7") are names, not measurements, and stay in the UI face.
const FIGURE = /(^|[\s(·,:])([−+-]?[#$]?\d[\d,.:]*(?:%| ?bp|[hmsd×])?)(?=$|[\s),·;.:]|,\s)/g;
const SKIP = "code, pre, script, style, svg, input, textarea, select, .num, .badge, .kpi .value, .funnel-n, .entry-title, .verdict, h2, h3, h4";
function monoFigures(root) {
  if (!root || root.nodeType !== 1 || root.closest?.(SKIP)) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) =>
    !/\d/.test(n.nodeValue) || n.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
  const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const html = esc(n.nodeValue).replace(FIGURE, (m, lead, fig) => `${lead}<span class="num">${fig}</span>`);
    if (html === esc(n.nodeValue)) continue;
    const span = document.createElement("span"); span.innerHTML = html; n.replaceWith(...span.childNodes);
  }
}
new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach((n) => monoFigures(n.nodeType === 3 ? n.parentElement : n))))
  .observe(document.body, { childList: true, subtree: true });
// #experiment-2, #strategy-1 and #order-5 open that record's drawer.
function openFromHash(event) {
  if ($("#app").classList.contains("hidden")) return;
  const hash = location.hash, key = hash.slice(1);
  if (closeDrawer && hash === drawerOrigin) {
    closeDrawer({ keepHash: true });
    return; // Underlying tab, scroll position and opener are still in place.
  }
  const tab = Object.hasOwn(HASH_TAB, key) ? HASH_TAB[key] : null;
  if (tab) { goTo(tab, { hash: false }); return true; }
  if (["overview", "pipeline", "journal", "floor", "time"].includes(key) || (!hash && event)) { goTo(key || "overview", { hash: false }); return; }
  drawerRequest++;
  closeDrawer?.({ keepHash: true });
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

// ---------------------------------------------------------------- keyboard shortcuts
// Shortcuts navigate or change presentation only. Desk controls are explicit buttons.
const TAB_KEYS = ["research", "strategies", "graveyard", "orders", "market", "system"];
const shortcutList = () => [
  ["?", "Show this list"], ["/", isOperator() ? "Ask the desk" : null], ["O", "Overview"], ["J", "Analyst journal"], ["F", "Trading floor"],
  [`1–${isOperator() ? 6 : 5}`, `Views: ${TAB_KEYS.filter((k) => k !== "system" || isOperator()).map((k) => $(`#tabs [data-tab="${k}"]`).textContent).join(", ")}`],
  ["T", "Switch light / dark theme"], ["Esc", "Close a drawer or dialog"],
].filter(([, what]) => what);
function showShortcuts() {
  if ($(".confirm-dialog.keys")) return;
  const d = document.createElement("dialog");
  d.className = "confirm-dialog keys";
  d.setAttribute("aria-labelledby", "keys-title");
  d.innerHTML = `<form method="dialog"><h2 id="keys-title">Keyboard shortcuts</h2><dl class="key-list">${shortcutList().map(([k, what]) =>
    `<div><dt><kbd>${esc(k)}</kbd></dt><dd>${esc(what)}</dd></div>`).join("")}</dl>
    ${isOperator() ? '<p class="muted key-note">Use the top-bar buttons to pause, resume or open the Emergency stop confirmation. None has a keyboard shortcut.</p>' : ""}
    <div class="confirm-actions"><button class="btn" value="cancel">Close</button></div></form>`;
  d.addEventListener("close", () => d.remove());
  document.body.appendChild(d); d.showModal(); d.querySelector("button").focus();
}
$("#btn-keys").addEventListener("click", showShortcuts);
function showAbout() {
  if ($(".confirm-dialog.about")) return;
  const d = document.createElement("dialog");
  d.className = "confirm-dialog about";
  d.setAttribute("aria-labelledby", "about-title");
  d.innerHTML = `<form method="dialog"><h2 id="about-title">About QuantDesk</h2>
    <p>QuantDesk is a paper-trading desk run by an AI analyst. The analyst proposes strategy ideas, and fixed statistical gates backtest them on data the idea never saw. Only ideas that pass get a small paper probe.</p>
    <p>Every trade is simulated. No real money is involved, and nothing here is investment advice.</p>
    <p><a href="https://github.com/zenriea/quant-desk" target="_blank" rel="noopener noreferrer">Source code on GitHub</a></p>
    <div class="confirm-actions"><button class="btn" value="cancel">Close</button></div></form>`;
  d.addEventListener("close", () => d.remove());
  document.body.appendChild(d); d.showModal(); d.querySelector("button").focus();
}
$("#btn-about").addEventListener("click", showAbout);
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || $("#app").classList.contains("hidden")) return;
  const t = e.target;
  if (t.closest?.("input, textarea, select, [contenteditable='true']") || document.querySelector("dialog[open]") || closeDrawer) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const tabs = TAB_KEYS.filter((x) => x !== "system" || isOperator());
  if (k === "?") showShortcuts();
  else if (k === "/" && isOperator()) { $("#ask-input").focus(); $("#ask-input").scrollIntoView({ block: "nearest" }); }
  else if (k === "o") goTo("overview");
  else if (k === "j") goTo("journal");
  else if (k === "f") goTo("floor");
  else if (/^[1-6]$/.test(k) && tabs[+k - 1]) goTo(tabs[+k - 1]);
  else if (k === "t") $("#btn-theme").click();
  else return;
  e.preventDefault();
});
async function refresh() {
  try {
    const s = await api("/api/state"); state.s = s;
    state.lastRefresh = Date.now() / 1000; $("#connection-alert").classList.add("hidden");
    renderBadges(s); renderAlerts(s); renderKPIs(s); renderPipeline(s); renderNow(s); renderBeliefs(s); renderPositions(s); renderFloor();
  } catch (err) {
    if (err.message !== "login required") {
      $("#desk-health").className = "desk-health bad";
      $("#desk-health").innerHTML = '<span class="health-indicator"></span><div><b>Connection interrupted</b><small>Displayed values may be out of date</small></div>';
      $("#connection-alert").textContent = `Dashboard data is not updating: ${err.message}. Last success: ${state.lastRefresh ? dt(state.lastRefresh) : "never"}. Retrying automatically.`;
      $("#connection-alert").classList.remove("hidden");
    }
  }
}
async function boot() {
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
  if (!isOperator() && state.tab === "system") state.tab = "research";
  $("#login-view").classList.add("hidden");
  $("#app").classList.remove("hidden");
  restoreJournalFilters(); renderFilters();
  await refresh();
  if ($("#app").classList.contains("hidden")) return;
  const routedTab = openFromHash();
  const safe = (fn) => () => fn().catch((err) => { if (err.message !== "login required") fail(err); });
  await Promise.all([safe(loadEquity)(), safe(loadJournal)(), routedTab ? undefined : renderTab()]);
  if ($("#app").classList.contains("hidden")) return;
  state.timers.push(setInterval(refresh, 10000), setInterval(safe(loadEquity), 60000),
    setInterval(() => { if (["research", "strategies", "orders"].includes(state.tab) && !$("#drawer-root").innerHTML) renderTab({ quiet: true }); }, 30000));
  } finally { state.booting = false; }
}
boot();
