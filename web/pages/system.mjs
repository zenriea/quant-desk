// Limits and controls, and the records of how the desk itself runs.
import { changeDirection, formatLimit, formatMoney as money, fromDisplay, LIMIT_FIELDS, parseSymbols, sameValue, symbolDiff, toDisplay, UNIT_SUFFIX } from "../ui-model.mjs";
import { $, state } from "../core/state.mjs";
import { ago, cap, dt, esc, kv, num, pct } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { refresh } from "../core/boot.mjs";
import { confirmDialog, fail, toast } from "../components/ui.mjs";
import { renderTab } from "./records.mjs";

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
  const hint = [f.hint, range && `allowed ${range}`, f.unit === "hour" && `${localReviewHour(value)} your time`].filter(Boolean).map(cap).join(". ");
  const suffix = f.unit === "usd" ? "" : f.unit === "hour" ? "UTC" : UNIT_SUFFIX[f.unit] || "";
  return `<div class="field" data-field="${f.g}.${f.k}"><label for="${id}">${esc(f.label)}</label>
    <div class="input-unit${f.unit === "usd" ? " prefix" : ""}">${f.unit === "usd" ? '<span class="unit" aria-hidden="true">$</span>' : ""}
      <input id="${id}" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" data-g="${f.g}" data-k="${f.k}"
        value="${esc(toDisplay(value, f.unit))}" aria-describedby="${id}-hint ${id}-err">
      ${suffix ? `<span class="unit" aria-hidden="true">${esc(suffix)}</span>` : ""}</div>
    <div class="hint" id="${id}-hint" data-base="${esc(hint)}">${esc(hint)}</div><div class="field-err" id="${id}-err"></div></div>`;
}
export async function renderLimits(body, version) {
  const sys = await api("/api/system");
  if (version !== state.tabVersion) return;
  state.sys = sys;
  const v = (g, k) => sys.settings[g][k];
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
        ${state.s.controls.basis_holds?.length ? `<button class="btn" data-ctl="release_basis_holds">Release held symbols (${esc(state.s.controls.basis_holds.join(", "))})…</button>` : ""}</div></div></div></div>`;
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
export async function renderSystem(body, version) {
  const [sys, calls] = await Promise.all([api("/api/system"), api("/api/llm_calls?limit=15")]);
  if (version !== state.tabVersion) return;
  const auditDetail = (d) => d == null ? "" : typeof d === "object" ? kv(d) : esc(d);
  body.innerHTML = `
    <div class="section"><h3>Integrity & isolation</h3><div class="secondary small-text">
      Ledger rebuilt from fills: <b class="${sys.integrity.ok ? "passed-text" : "err"}">${sys.integrity.ok ? "matches" : "MISMATCH"}</b> (cash ${money(sys.integrity.cash, 2)}).
      Database ${num((state.s.storage?.database_bytes || 0) / 1048576, 1)} MiB, write-ahead log ${num((state.s.storage?.wal_bytes || 0) / 1048576, 1)} MiB.
      Off-platform backups ${state.s.backups?.enabled ? esc(state.s.backups.result || "scheduled") : "disabled"}${state.s.backups?.last_verified ? `, last verified ${dt(state.s.backups.last_verified)}` : ""}.
      Research-code sandbox: ${esc(sys.sandbox.mode)}, env ${esc(sys.sandbox.env)}, network namespace ${sys.sandbox.network_namespace ? "yes" : "no"},
      ${sys.sandbox.mode === "local" && !sys.sandbox.local_supported ? "<b>Python sandbox unavailable: requires Linux/Docker.</b>" : ""}
      ${sys.sandbox.cpu_seconds}s CPU / ${sys.sandbox.memory_mb} MB. LLM: ${esc(sys.llm.demo ? "demo (no key)" : sys.llm.model + ", effort " + sys.llm.effort)},
      knowledge cutoff assumed ${esc(sys.llm.knowledge_cutoff)}.</div></div>
    <div class="section"><h3>Recent LLM calls (audit)</h3>${calls.length ? `<div class="tbl-scroll"><table class="tbl"><thead><tr><th>#</th><th>When</th><th>Purpose</th><th>Model</th><th class="r">Tokens in/out</th><th class="r">Cost</th><th>Status</th></tr></thead><tbody>
      ${calls.map((c) => `<tr class="clickable" data-llm="${c.id}"><td class="num"><a href="#" data-llm="${c.id}">${c.id}</a></td><td class="muted">${ago(c.ts)}</td><td>${esc(c.purpose)}</td><td>${esc(c.served_model || c.model)}</td>
      <td class="r num">${c.input_tokens}/${c.output_tokens}</td><td class="r num">${money(c.cost_usd, 4)}</td><td>${esc(c.status)}</td></tr>`).join("")}</tbody></table></div>` : `<div class="muted">No LLM calls yet.</div>`}</div>
    <div class="section"><h3>Jobs</h3><div class="tbl-scroll"><table class="tbl"><thead><tr><th>Job</th><th>Last run</th><th>Status</th><th class="r">Runs</th><th>Error</th></tr></thead><tbody>
      ${sys.jobs.filter((j) => !j.name.includes(":behind") && !j.name.startsWith("closed_quotes")).map((j) => `<tr><td>${esc(j.name)}</td><td class="muted">${ago(j.last_started_at)}</td><td>${esc(j.last_status || "")}</td><td class="r num">${j.run_count}</td>
      <td class="secondary small-text">${esc(j.last_error || "")}</td></tr>`).join("")}</tbody></table></div></div>
    <div class="section"><h3>Audit log</h3><ul class="audit">${sys.audit.slice(0, 15).map((a) => `<li><span class="muted num">${dt(a.ts)}</span> <span>${esc(a.actor)}, ${esc(a.action)}</span> ${auditDetail(a.detail)}</li>`).join("") || `<li class="muted">Empty.</li>`}</ul></div>`;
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
    changed.map((r) => `${r.venue}: +${r.added.length} −${r.removed.length}`).join(", ");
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
    toast("Research universe saved", { tone: "good", detail: changed.map((r) => `${r.venue}: ${r.after.length} symbols`).join(", ") });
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
    hint.textContent = `was ${formatLimit(c.before, c.f.unit)}${c.dir === "loosens" ? ", loosens a control" : ""}`;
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
    toast(`Saved ${changes.length} limit change${changes.length > 1 ? "s" : ""}`, { tone: "good", detail: changes.map((c) => `${c.f.label} ${formatLimit(c.after, c.f.unit)}`).join(", ") });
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
