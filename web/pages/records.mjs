// The record tabs and what a click inside them does.
import { changeDirection, formatLimit, LIMIT_FIELDS, sameValue } from "../ui-model.mjs";
import { $, state } from "../core/state.mjs";
import { esc } from "../core/format.mjs";
import { t } from "../core/i18n.mjs";
import { api } from "../core/api.mjs";
import { selectTab } from "../core/nav.mjs";
import { confirmDialog, fail, stateBox, toast } from "../components/ui.mjs";
import { renderResearch } from "./research.mjs";
import { renderStrategies } from "./strategies.mjs";
import { renderGraveyard } from "./graveyard.mjs";
import { renderOrders } from "./orders.mjs";
import { renderMarket } from "./market.mjs";
import { renderLimits, renderSystem } from "./system.mjs";
import { openLLM } from "./details.mjs";

$("#tabs").addEventListener("click", (e) => {
  const tab = e.target.closest("[data-tab]"); if (!tab) return;
  selectTab(tab.dataset.tab);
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
// Opening a records page always loads it, so nothing is kept up to date behind the other pages.
export const recordsOpen = () => $("#dashboard").dataset.view === "records";
export async function renderTab({ quiet = false } = {}) {
  const body = $("#tab-body");
  const version = ++state.tabVersion;
  if (!quiet) state.tabKey = null;
  if (state.charts.px) { state.charts.px.chart.remove(); state.charts.px = null; }
  body.setAttribute("aria-busy", "true");
  if (!body.childElementCount) body.innerHTML = stateBox("loading", t("Loading the records…"));
  try {
    if (state.tab === "research") await renderResearch(body, version, quiet);
    if (state.tab === "strategies") await renderStrategies(body, version, quiet);
    if (state.tab === "graveyard") await renderGraveyard(body, version, quiet);
    if (state.tab === "orders") await renderOrders(body, version, quiet);
    if (state.tab === "market") await renderMarket(body, version);
    if (state.tab === "limits") await renderLimits(body, version);
    if (state.tab === "system") await renderSystem(body, version);
  } catch (err) {
    if (version !== state.tabVersion) return;
    state.tabKey = null;  // so the next answer is drawn even when it equals the last one
    // A background refresh that fails leaves the records on the page; the top bar says when the desk cannot be reached.
    if (!quiet || body.querySelector(".state-box.loading")) body.innerHTML = stateBox("error", t("These records could not be loaded."), err.message, "tab");
  }
  finally { if (version === state.tabVersion) body.setAttribute("aria-busy", "false"); }
}

// Skip a background re-render when nothing changed, so a table the operator is reading does not jump.
export function unchanged(data, version, quiet) {
  const key = state.tab + ":" + JSON.stringify(data);
  if (quiet && key === state.tabKey) return true;
  if (version === state.tabVersion) state.tabKey = key;
  return false;
}

// Draws a page of records again: what was opened by its id stays open, and the control that had the keyboard keeps it.
export function redraw(body, html) {
  const at = body.contains(document.activeElement) && document.activeElement, open = [...body.querySelectorAll("details[id][open]")].map((el) => el.id);
  const same = at && [...at.attributes].filter(({ name }) => name === "id" || name.startsWith("data-")).map(({ name, value }) => `[${name}="${CSS.escape(value)}"]`).join("");
  body.innerHTML = html;
  for (const id of open) { const el = document.getElementById(id); if (el) el.open = true; }
  if (same) body.querySelector(at.localName + same)?.focus({ preventScroll: true });
}
// After "Show more" the keyboard goes on at the first new row: at its link or button, or at the row itself.
export function focusRow(list, index) {
  const row = [...list?.children || []].filter((el) => !el.matches(".detail-row"))[index], inside = row?.querySelector("a, button, summary");
  if (row && !inside) row.tabIndex = -1;
  (inside ?? row)?.focus({ preventScroll: true });
}

$("#tab-body").addEventListener("click", async (e) => {
  if (e.target.closest('[data-retry="tab"]')) { $("#tab-body").replaceChildren(); $("#tab-body").focus({ preventScroll: true }); renderTab(); return; }
  const preset = e.target.closest("[data-gate-preset]");
  if (preset) {
    const name = preset.dataset.gatePreset, values = state.sys?.gate_presets?.[name] || {};
    const changes = LIMIT_FIELDS.filter((f) => f.g === "gates" && f.k in values && !sameValue(state.sys.settings.gates[f.k], values[f.k]))
      .map((f) => ({ f, before: state.sys.settings.gates[f.k], after: values[f.k], dir: changeDirection(f, state.sys.settings.gates[f.k], values[f.k]) }));
    const loosen = changes.filter((c) => c.dir === "loosens").length;
    const [title, confirm, done] = { exploratory: [t("Use exploratory gates?"), t("Use exploratory gates"), t("Using exploratory gates")],
      strict: [t("Use strict gates?"), t("Use strict gates"), t("Using strict gates")] }[name];
    const ok = await confirmDialog({ title, confirm, tone: loosen ? "danger" : "primary",
      body: `<p>${t("Applies to future research decisions; existing allocations are unchanged. Replaces any gate edits.")}</p>${changes.length ? `<ul class="change-list">${changes.map((c) =>
        `<li class="${c.dir}"><span>${esc(c.f.label)}</span><span class="num">${esc(formatLimit(c.before, c.f.unit))} → <b>${esc(formatLimit(c.after, c.f.unit))}</b></span>${c.dir === "loosens" ? `<span class="dir-tag">${t("loosens")}</span>` : ""}</li>`).join("")}</ul>` : `<p class="muted">${t("Your gates already match this preset.")}</p>`}` });
    if (!ok) return;
    try { await api(`/api/gate-presets/${name}`, { method: "POST" }); toast(done, { tone: "good" }); renderTab(); }
    catch (err) { fail(err); }
    return;
  }
  const llm = e.target.closest("[data-llm]"); if (llm) return openLLM(llm.dataset.llm).catch(fail);
});
