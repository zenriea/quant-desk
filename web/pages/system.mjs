// Limits and controls, and the records of how the desk itself runs.
import { changeDirection, dateFormat, formatLimit, formatMoney as money, fromDisplay, LIMIT_FIELDS, parseSymbols, sameValue, symbolDiff, toDisplay, UNIT_SUFFIX } from "../ui-model.mjs";
import { $, state } from "../core/state.mjs";
import { ago, authorLabel, cap, dt, esc, kv, num, pct, venueName } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { refresh } from "../core/boot.mjs";
import { known, plural, t } from "../core/i18n.mjs";
import { confirmDialog, enter, fail, moreButton, segments, toast } from "../components/ui.mjs";
import { renderTab } from "./records.mjs";

const LIMIT_GROUPS = [
  ["risk", t("Risk"), t("Hard limits the risk engine applies to every order."), ["risk", "execution"]],
  ["probes", t("Probes"), t("Small forward-paper trials of ideas that made money on their sealed test but missed a gate. Not evidence of an edge."), ["probe"]],
  ["gates", t("Acceptance gates"), t("Every gate must pass for a full allocation."), ["gates", "research"]],
  ["budget", t("AI budget & schedule"), t("Estimated spend is checked before every model call."), ["budget", "schedule"]],
];
const groupOf = (f) => LIMIT_GROUPS.find(([, , , groups]) => groups.includes(f.g))[0];
const GATE_PROFILE = { exploratory: t("exploratory"), strict: t("strict"), custom: t("custom") };
const yesNo = (v) => v ? t("yes") : t("no");
const onOff = (v) => v ? t("Currently on") : t("Currently off");
const fieldId = (f) => `limit-${f.g}-${f.k}`;
const localReviewHour = (utcHour) => {
  const d = new Date(); d.setUTCHours(utcHour, 0, 0, 0);
  return dateFormat({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, null).format(d);
};
function limitField(f, value, bounds) {
  const id = fieldId(f);
  if (f.unit === "bool") return `<div class="field check" data-field="${f.g}.${f.k}"><label for="${id}"><input type="checkbox" id="${id}" data-g="${f.g}" data-k="${f.k}" data-bool="1" ${value ? "checked" : ""}> ${esc(f.label)}</label>
    <div class="hint" id="${id}-hint">${onOff(value)}</div></div>`;
  const range = (show) => bounds.map((v) => show(v, f.unit)).join(" – ");
  const hint = [f.hint, f.unit === "hour" && t("{time} your time", { time: localReviewHour(value) })].filter(Boolean).map(cap).join(". ");
  const suffix = f.unit === "usd" ? "" : f.unit === "hour" ? "UTC" : UNIT_SUFFIX[f.unit] || "";
  return `<div class="field" data-field="${f.g}.${f.k}"><label for="${id}">${esc(f.label)}</label>
    <div class="input-unit${f.unit === "usd" ? " prefix" : ""}">${f.unit === "usd" ? '<span class="unit" aria-hidden="true">$</span>' : ""}
      <input id="${id}" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" data-g="${f.g}" data-k="${f.k}"
        value="${esc(toDisplay(value, f.unit))}" aria-describedby="${id}-hint ${id}-range ${id}-err">
      ${bounds ? `<span class="range" id="${id}-range" role="note" aria-label="${esc(t("Allowed: {range}", { range: range(formatLimit) }))}" title="${esc(t("Allowed: {range}", { range: range(formatLimit) }))}">${esc(range(toDisplay))}</span>` : ""}
      ${suffix ? `<span class="unit" aria-hidden="true">${esc(suffix)}</span>` : ""}</div>
    <div class="hint" id="${id}-hint" data-base="${esc(hint)}">${esc(hint)}</div><div class="field-err" id="${id}-err"></div></div>`;
}
// One group of limits at a time. The others stay in the page, so edits in several groups are reviewed and saved together.
let shownGroup = "risk";
function showGroup(name) {
  shownGroup = name;
  document.querySelectorAll("[data-limit-group]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.limitGroup === name)));
  document.querySelectorAll("#tab-body [data-group]").forEach((el) => { el.hidden = el.dataset.group !== name; });
  $("#limits").hidden = name === "universe";
}
export async function renderLimits(body, version) {
  const sys = await api("/api/system");
  if (version !== state.tabVersion) return;
  state.sys = sys;
  const v = (g, k) => sys.settings[g][k], halts = state.s.controls;
  body.innerHTML = `
    <div class="section controls"><h3>${t("Controls")}</h3><div class="button-row">
      <button class="btn" data-ctl="research_nasdaq">${t("Run NASDAQ research now")}</button><button class="btn" data-ctl="research_crypto">${t("Run crypto research now")}</button>
      <button class="btn danger" data-ctl="flatten_all">${t("Flatten all positions…")}</button>
      ${halts.drawdown_halt ? `<button class="btn" data-ctl="reset_drawdown_halt">${t("Reset drawdown halt…")}</button><button class="btn" data-ctl="correct_invalid_peak">${t("Correct invalid peak…")}</button>` : ""}
      ${halts.system_halt ? `<button class="btn" data-ctl="clear_system_halt">${t("Clear ledger halt…")}</button>` : ""}
      ${halts.basis_holds?.length ? `<button class="btn" data-ctl="release_basis_holds">${t("Release held symbols ({symbols})…", { symbols: esc(halts.basis_holds.join(", ")) })}</button>` : ""}</div></div>
    <div class="section"><div class="limits-h"><h3>${t("Operating limits")}</h3>
      ${segments("limit-group", t("Which limits"), [...LIMIT_GROUPS.map(([key, title]) => [key, title, ""]), ["universe", t("Research universe"), ""]], shownGroup)}</div>
      <form id="limits" novalidate>${LIMIT_GROUPS.map(([key, title, note, groups]) => `<fieldset class="limit-group" data-group="${key}"><legend class="sr-only">${title}</legend>
        <p class="secondary section-lead">${note} ${t("Only you can change these; the agent cannot.")}</p>
        ${key === "gates" ? `<div class="gate-profile"><p>${t("Gate profile: {name}.", { name: `<b>${esc(GATE_PROFILE[sys.gate_profile] ?? sys.gate_profile)}</b>` })}
          ${t("Restricted rules required: {answer}.", { answer: yesNo(sys.settings.gates.require_causal_dsl) })} ${t("Must beat holding its own universe (survivorship check): {answer}.", { answer: yesNo(sys.settings.gates.require_universe_excess) })}</p>
          <div class="button-row"><button class="btn small" type="button" data-gate-preset="exploratory">${t("Use exploratory gates…")}</button><button class="btn small" type="button" data-gate-preset="strict">${t("Use strict gates…")}</button></div>
          <details><summary>${t("What the two profiles mean")}</summary><p class="secondary">${t("Exploratory admits paper experiments, not validated trading edges. Strict requires stronger screening and a restricted rules language (causal DSL) that prevents looking ahead. Neither profile proves profitability.")}</p></details></div>` : ""}
        <div class="form-grid">${LIMIT_FIELDS.filter((f) => groups.includes(f.g)).map((f) => limitField(f, v(f.g, f.k), sys.bounds?.[`${f.g}.${f.k}`])).join("")}</div></fieldset>`).join("")}
        <div class="form-bar"><button class="btn primary" type="submit" id="limits-save" disabled>${t("Review changes")}</button>
          <button class="btn ghost" type="button" id="limits-reset" disabled>${t("Discard")}</button>
          <span class="muted form-status" id="limits-status" role="status">${t("No unsaved changes.")}</span></div>
        <p class="muted ceilings">${t("Hard ceilings set in config.py: position ≤ {position}, gross ≤ {gross} (no leverage), order ≤ {order}, AI ≤ {ai}/month.", {
          position: pct(sys.ceilings.ceiling_max_position_pct, 0, false), gross: pct(sys.ceilings.ceiling_max_gross_pct, 0, false),
          order: money(sys.ceilings.ceiling_max_order_usd), ai: money(sys.ceilings.ceiling_monthly_llm_usd) })}</p></form>
      <form id="universe" data-group="universe" novalidate><p class="secondary section-lead">${t("Symbols the analyst may research and strategies may trade. Separate with commas or new lines. Removing a symbol does not close positions in it; live strategies keep their tested symbols until retired.")}</p>
        <div class="form-grid wide">${UNIVERSE_VENUES.map(([venue, label]) => `<div class="field" data-venue="${venue}">
        <label for="universe-${venue}">${label} <span class="muted num" id="universe-${venue}-n">${sys.settings.universe[venue].length}</span></label>
        <textarea id="universe-${venue}" spellcheck="false" autocapitalize="characters" aria-describedby="universe-${venue}-err">${esc(sys.settings.universe[venue].join(", "))}</textarea>
        <div class="field-err" id="universe-${venue}-err"></div></div>`).join("")}</div>
        <div class="form-bar"><button class="btn primary" type="submit" id="universe-save" disabled>${t("Review changes")}</button>
          <button class="btn ghost" type="button" id="universe-reset" disabled>${t("Discard")}</button>
          <button class="btn ghost" type="button" id="universe-defaults">${t("Fill in defaults")}</button>
          <span class="muted form-status" id="universe-status" role="status">${t("No unsaved changes.")}</span></div></form></div>`;
  showGroup(shownGroup);
  body.querySelector(".limits-h").addEventListener("click", (e) => {
    const choice = e.target.closest("[data-limit-group]");
    if (choice) { showGroup(choice.dataset.limitGroup); enter(body.querySelector("[data-group]:not([hidden])")); }
  });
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

const JOB_STATUS = { ok: t("ok"), error: t("error"), running: t("running"), interrupted: t("interrupted") };
const CALL_STATUS = { ok: t("ok"), pending: t("waiting"), error: t("error"), refused: t("refused"), truncated: t("cut short"), invalid_json: t("unreadable answer"), retry: t("tried again") };
const CALL_PURPOSE = { hypothesis: t("new idea"), hypothesis_repair: t("idea, second try"), decision: t("decision"), review: t("review"), question: t("question"), summary: t("summary") };
// The first rows of each log; the rest on request. The page keeps what was asked for while it is open.
const LOG_ROWS = { jobs: 9, calls: 7, audit: 6 }, logShown = { ...LOG_ROWS };
export async function renderSystem(body, version) {
  const [sys, calls] = await Promise.all([api("/api/system"), api("/api/llm_calls?limit=50")]);
  if (version !== state.tabVersion) return;
  const fact = (label, value, note, bad) => `<div><dt>${label}</dt><dd><b${bad == null ? "" : ` class="${bad ? "err" : "passed-text"}"`}>${value}</b>${note ? ` <span class="muted">${note}</span>` : ""}</dd></div>`;
  const mib = (bytes) => `${num((bytes || 0) / 1048576, 1)} MiB`, backups = state.s.backups, box = sys.sandbox;
  const auditDetail = (d) => d == null ? "" : typeof d === "object" ? kv(d) : esc(d);
  const failing = (j) => j.last_status !== "ok" && j.last_error;
  const jobs = sys.jobs.filter((j) => !j.name.includes(":behind") && !j.name.startsWith("closed_quotes")).sort((a, b) => Boolean(failing(b)) - Boolean(failing(a)));
  const draw = () => {
    body.innerHTML = `
    <div class="section sys-facts"><h3>${t("Integrity & isolation")}</h3><dl>
      ${fact(t("Ledger rebuilt from fills"), sys.integrity.ok ? t("matches") : t("MISMATCH"), t("cash {money}", { money: money(sys.integrity.cash, 2) }), !sys.integrity.ok)}
      ${fact(t("Database"), mib(state.s.storage?.database_bytes), t("write-ahead log {size}", { size: mib(state.s.storage?.wal_bytes) }))}
      ${fact(t("Off-platform backups"), backups?.enabled ? esc(known(backups.result || "scheduled")) : t("disabled"), backups?.last_verified ? t("last verified {when}", { when: dt(backups.last_verified) }) : "")}
      ${fact(t("AI model"), sys.llm.demo ? t("demo (no key)") : esc(sys.llm.model), `${sys.llm.demo ? "" : `${t("effort {level}", { level: esc(sys.llm.effort) })}, `}${t("knowledge cutoff assumed {date}", { date: esc(sys.llm.knowledge_cutoff) })}`)}
      ${fact(t("Research-code sandbox"), esc(known(box.mode)), `${t("environment {state}, own network space: {answer}, {seconds} s CPU, {memory} MB", { state: esc(known(box.env)), answer: yesNo(box.network_namespace), seconds: box.cpu_seconds, memory: box.memory_mb })}${
        box.mode === "local" && !box.local_supported ? ` <b class="err">${t("Python sandbox unavailable: requires Linux/Docker.")}</b>` : ""}`)}</dl></div>
    <div class="section"><h3>${t("Jobs")}</h3><div class="tbl-scroll"><table class="tbl"><thead><tr><th>${t("Job")}</th><th>${t("Last run")}</th><th>${t("Status")}</th><th class="r">${t("Runs")}</th></tr></thead><tbody>
      ${jobs.slice(0, logShown.jobs).map((j) => `<tr><td>${esc(j.name)}${j.last_error ? `<div class="cell-sub">${esc(known(j.last_error))}</div>` : ""}</td><td class="muted">${ago(j.last_started_at)}</td>
        <td${failing(j) ? ' class="err"' : ""}>${esc(JOB_STATUS[j.last_status] ?? j.last_status ?? "")}</td><td class="r num">${num(j.run_count, 0)}</td></tr>`).join("")}</tbody></table></div>${moreButton("jobs", Math.min(logShown.jobs, jobs.length), jobs.length, 20)}</div>
    <div class="sys-logs"><div class="section"><h3>${t("Recent LLM calls (audit)")}</h3>${calls.length ? `<div class="tbl-scroll"><table class="tbl"><thead><tr><th>#</th><th>${t("When")}</th><th>${t("Purpose")}</th><th>${t("Model")}</th><th class="r">${t("Tokens in/out")}</th><th class="r">${t("Cost")}</th><th>${t("Status")}</th></tr></thead><tbody>
      ${calls.slice(0, logShown.calls).map((c) => `<tr class="clickable" data-llm="${c.id}"><td class="num"><a href="#" data-llm="${c.id}">${c.id}</a></td><td class="muted">${ago(c.ts)}</td><td>${esc(CALL_PURPOSE[c.purpose] ?? c.purpose)}</td><td>${esc(c.served_model || c.model)}</td>
      <td class="r num">${num(c.input_tokens, 0)}/${num(c.output_tokens, 0)}</td><td class="r num">${money(c.cost_usd, 4)}</td><td>${esc(CALL_STATUS[c.status] ?? c.status)}</td></tr>`).join("")}</tbody></table></div>${moreButton("calls", Math.min(logShown.calls, calls.length), calls.length, 20)}` : `<p class="muted">${t("No LLM calls yet.")}</p>`}</div>
    <div class="section"><h3>${t("Audit log")}</h3>${sys.audit.length ? `<ul class="audit">${sys.audit.slice(0, logShown.audit).map((a) => `<li><span class="muted num">${dt(a.ts)}</span> <span>${authorLabel(a.actor)}, ${esc(a.action)}</span> ${auditDetail(a.detail)}</li>`).join("")}</ul>${
      moreButton("audit", Math.min(logShown.audit, sys.audit.length), sys.audit.length, 20)}` : `<p class="muted">${t("Nothing yet: changes to limits and controls are listed here.")}</p>`}</div></div>`;
    for (const name of Object.keys(LOG_ROWS)) body.querySelector(`[data-more="${name}"]`)?.addEventListener("click", () => { logShown[name] += 20; draw(); });
  };
  draw();
}
const UNIVERSE_VENUES = [["NASDAQ", t("US stocks and ETFs")], ["CRYPTO", t("Crypto (SYMBOL-USD)")]];
function readUniverse() {
  return UNIVERSE_VENUES.map(([venue]) => {
    const after = parseSymbols($(`#universe-${venue}`).value), before = state.sys.settings.universe[venue];
    return { venue, after, ...symbolDiff(before, after) };
  });
}
// How many edits wait in each group, beside its name.
const markGroup = (name, n) => { document.querySelector(`[data-limit-group="${name}"] .seg-n`).textContent = n || ""; };
function updateUniverseDraft() {
  const rows = readUniverse(), changed = rows.filter((r) => r.added.length || r.removed.length);
  for (const r of rows) {
    $(`#universe-${r.venue}-n`).textContent = r.after.length;
    $(`[data-venue="${r.venue}"]`).classList.toggle("changed", Boolean(r.added.length || r.removed.length));
    setFieldError($(`#universe-${r.venue}`), r.after.length ? "" : t("Keep at least one symbol."));
  }
  const empty = rows.some((r) => !r.after.length);
  markGroup("universe", changed.length);
  $("#universe-save").disabled = !changed.length || empty;
  $("#universe-reset").disabled = !changed.length;
  $("#universe-status").textContent = !changed.length ? t("No unsaved changes.") :
    changed.map((r) => `${venueName(r.venue)}: +${r.added.length} −${r.removed.length}`).join(", ");
}
async function saveUniverse() {
  const changed = readUniverse().filter((r) => r.added.length || r.removed.length);
  if (!changed.length) return;
  const list = (label, xs) => xs.length ? `<li><span>${label}</span><span class="num">${esc(xs.join(", "))}</span></li>` : "";
  const ok = await confirmDialog({ title: t("Save the research universe?"), confirm: t("Save universe"),
    body: changed.map((r) => `<h4>${venueName(r.venue)}</h4><ul class="change-list">${list(t("Added"), r.added)}${list(t("Removed"), r.removed)}</ul>`).join("") +
      `<p class="muted">${t("Applies to the next research cycle. Open positions and live strategies are not changed.")}</p>` });
  if (!ok) return;
  $("#universe-save").disabled = true;
  try {
    await api("/api/settings/universe", { body: Object.fromEntries(changed.map((r) => [r.venue, r.after])) });
    toast(t("Research universe saved"), { tone: "good", detail: changed.map((r) => `${venueName(r.venue)}: ${plural(r.after.length, "1 symbol", "{n} symbols")}`).join(", ") });
    renderTab();
  } catch (err) {
    const venue = UNIVERSE_VENUES.find(([v]) => err.message.includes(v))?.[0];
    if (venue) setFieldError($(`#universe-${venue}`), t("Not saved: {reason}", { reason: err.message }));
    fail(err, t("Nothing was saved."));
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
    const field = form.querySelector(`[data-field="${c.f.g}.${c.f.k}"]`), hint = field.querySelector(".hint"), was = { value: formatLimit(c.before, c.f.unit) };
    field.classList.add("changed"); if (c.dir === "loosens") field.classList.add("loosens");
    hint.textContent = c.dir === "loosens" ? t("was {value}, loosens a control", was) : t("was {value}", was);
  }
  form.querySelectorAll(".field:not(.changed) .hint").forEach((h) => {
    h.textContent = h.dataset.base ?? onOff(h.closest(".field").querySelector("input").checked);
  });
  for (const e of errors) setFieldError(e.input, e.msg);
  for (const [name] of LIMIT_GROUPS) markGroup(name, [...changes, ...errors].filter(({ f }) => groupOf(f) === name).length);
  const loosening = changes.filter((c) => c.dir === "loosens").length;
  $("#limits-save").disabled = !changes.length && !errors.length;
  $("#limits-reset").disabled = !changes.length && !errors.length;
  $("#limits-status").textContent = errors.length ? plural(errors.length, "1 field needs a valid value.", "{n} fields need a valid value.") :
    !changes.length ? t("No unsaved changes.") : loosening ? plural(changes.length, "1 unsaved change, {loosening} loosening a control.", "{n} unsaved changes, {loosening} loosening a control.", { loosening })
      : plural(changes.length, "1 unsaved change.", "{n} unsaved changes.");
}
function revealInvalidField({ f, input }) {
  showGroup(groupOf(f));
  input.focus({ preventScroll: true });
  input.closest(".field").scrollIntoView({ block: "center", behavior: "instant" });
}
async function saveLimits(form) {
  const { changes, errors } = readLimits(form);
  updateLimitDraft(form);
  if (errors.length) { revealInvalidField(errors[0]); return; }
  if (!changes.length) return;
  const row = (c) => `<li class="${c.dir}"><span>${esc(c.f.label)}</span><span class="num">${esc(formatLimit(c.before, c.f.unit))} → <b>${esc(formatLimit(c.after, c.f.unit))}</b></span>${
    c.dir === "loosens" ? `<span class="dir-tag">${t("loosens")}</span>` : c.dir === "tightens" ? `<span class="dir-tag quiet">${t("tightens")}</span>` : ""}</li>`;
  const loosen = changes.filter((c) => c.dir === "loosens").length;
  const ok = await confirmDialog({
    title: plural(changes.length, "Save 1 change to operating limits?", "Save {n} changes to operating limits?"), confirm: loosen ? t("Save, including loosening") : t("Save changes"),
    tone: loosen ? "danger" : "primary",
    body: `${loosen ? `<p class="confirm-warn">${plural(loosen, "1 change loosens a risk control or gate.", "{n} changes loosen a risk control or gate.")} ${t("They apply to the next order and the next research decision.")}</p>` : ""}
      <ul class="change-list">${changes.map(row).join("")}</ul><p class="muted">${t("Saved together: either every change applies or none does.")}</p>`,
  });
  if (!ok) return;
  const body = {};
  for (const c of changes) (body[c.f.g] ||= {})[c.f.k] = c.after;
  $("#limits-save").disabled = true;
  try {
    await api("/api/settings", { body });
    toast(plural(changes.length, "Saved 1 limit change", "Saved {n} limit changes"), { tone: "good", detail: changes.map((c) => `${c.f.label} ${formatLimit(c.after, c.f.unit)}`).join(", ") });
    refresh(); renderTab();
  } catch (err) {
    // Server messages name the setting ("risk.max_gross_pct=3 outside …"); put the message on that field.
    const m = /\b([a-z_]+)\.([a-z0-9_]+)\b/.exec(err.message);
    const f = m && LIMIT_FIELDS.find((x) => x.g === m[1] && x.k === m[2]);
    const input = f && form.querySelector(`#${fieldId(f)}`);
    if (input) { setFieldError(input, t("Not saved: {reason}", { reason: err.message.replace(/^[^\s]+\s*/, "") })); revealInvalidField({ f, input }); }
    fail(err, t("Nothing was saved. Fix the field and review again."));
    $("#limits-save").disabled = false;
  }
}
