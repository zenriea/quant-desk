// The operator's own notes on trades and days: reading one, writing one, and what is written but not saved yet.
import { EMOTIONS, MISTAKES, usedWords } from "../journal-model.mjs";
import { $, isOperator } from "../core/state.mjs";
import { dt, esc } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { t } from "../core/i18n.mjs";
import { confirmDialog, fail, toast } from "../components/ui.mjs";

// The server stores the keys. A mistake without a label here is the operator's own words.
export const MISTAKE = { early_entry: t("Entered too early"), late_entry: t("Entered too late"), early_exit: t("Closed too early"), late_exit: t("Held too long"),
  too_big: t("Position too big"), against_trend: t("Against the trend"), news: t("Ignored the news"), overtraded: t("Traded too often") };
export const EMOTION = { calm: t("Calm"), confident: t("Confident"), unsure: t("Unsure"), anxious: t("Anxious"), fomo: t("Afraid to miss out"),
  greedy: t("Greedy"), frustrated: t("Frustrated") };
export const mistakeText = (key) => Object.hasOwn(MISTAKE, key) ? MISTAKE[key] : key;
export const describe = (note) => [note.note, note.setup, ...note.tags, ...note.mistakes.map(mistakeText), EMOTION[note.emotion] ?? ""].join(" ");

export let notes = [];
export async function loadNotes() { notes = isOperator() ? await api("/api/journal/notes") : []; }

// A form stays in memory until it is saved or cancelled, so neither new trades nor an ended session costs a half-written note.
const forms = new Map();
const keyOf = ({ fill_id, day }) => day ?? String(fill_id);
export const unsaved = (target) => { const form = forms.get(keyOf(target)); return !!form && changed(form); };
export function forgetNotes({ drafts }) { notes = []; if (drafts) forms.clear(); }
window.addEventListener("beforeunload", (e) => { if ([...forms.values()].some(changed)) e.preventDefault(); });

function values(form) {
  const data = new FormData(form), words = (name) => [...data.getAll(name), data.get(`own-${name}`)].filter(Boolean);
  return { note: data.get("note"), setup: data.get("setup"), tags: words("tags"), mistakes: words("mistakes"), emotion: data.get("emotion") || null,
    followed_plan: { yes: true, no: false }[data.get("plan")] ?? null };
}
const changed = (form) => JSON.stringify(values(form)) !== form.dataset.saved;

// Labels are check boxes that look like chips: the chosen ones first, then what was used before.
const chip = (name, value, text, on) => `<label class="note-chip"><input type="checkbox" name="${name}" value="${esc(value)}"${on ? " checked" : ""}><span>${esc(text)}</span></label>`;
const chips = (name, title, chosen, offered, text, add, size) => `<fieldset class="note-set"><legend>${title}</legend>
  ${[...chosen, ...offered.filter((word) => !chosen.includes(word))].map((word) => chip(name, word, text(word), chosen.includes(word))).join("")}
  <input name="own-${name}" class="note-own" maxlength="${size}" placeholder="${add}" aria-label="${add}" autocomplete="off" enterkeyhint="done"></fieldset>`;
// A typed word becomes a chip. One that is offered already is chosen there and keeps its spelling.
function adopt(input) {
  const name = input.name.slice(4), word = input.value.replace(/^[#\s]+|[,\s]+$/g, ""), same = (text) => text.toLowerCase() === word.toLowerCase();
  input.value = "";
  if (!word) return;
  const known = [...input.form.querySelectorAll(`[name="${name}"]`)].find((box) => same(box.value) || same(box.parentElement.textContent));
  if (known) known.checked = true; else input.insertAdjacentHTML("beforebegin", chip(name, word, word, true));
}

function makeForm(key, note, title) {
  const n = note ?? { note: "", setup: "", tags: [], mistakes: [], emotion: null, followed_plan: null }, form = document.createElement("form");
  const plan = (value, text, on) => `<label><input type="radio" name="plan" value="${value}"${on ? " checked" : ""}><span>${text}</span></label>`;
  form.className = "note-form"; form.setAttribute("aria-label", title);
  form.innerHTML = `<textarea name="note" rows="3" maxlength="4000" aria-label="${t("Note")}" placeholder="${t("What happened, and what will you do next time?")}">${esc(n.note)}</textarea>
    ${chips("mistakes", t("Mistakes"), n.mistakes, MISTAKES, mistakeText, t("Another mistake"), 60)}
    ${chips("tags", t("Tags"), n.tags, usedWords(notes, "tags").slice(0, 10), String, t("New tag"), 30)}
    <div class="note-row"><label>${t("Setup")} <input name="setup" list="setups-${esc(key)}" maxlength="60" value="${esc(n.setup)}" autocomplete="off"></label>
      <datalist id="setups-${esc(key)}">${usedWords(notes, "setup").map((word) => `<option value="${esc(word)}">`).join("")}</datalist>
      <label>${t("Feeling")} <select class="sel" name="emotion"><option value="">${t("Not said")}</option>${EMOTIONS.map((mood) =>
        `<option value="${mood}"${mood === n.emotion ? " selected" : ""}>${EMOTION[mood]}</option>`).join("")}</select></label>
      <fieldset class="note-plan"><legend>${t("Followed the plan")}</legend><span class="seg">${plan("yes", t("Yes"), n.followed_plan)}${
        plan("no", t("No"), n.followed_plan != null && !n.followed_plan)}${plan("", t("Not said"), n.followed_plan == null)}</span></fieldset></div>
    <p class="field-err" role="alert"></p>
    <div class="note-actions"><button type="submit" class="btn small primary">${t("Save note")}</button><button type="button" class="btn small" data-note-cancel>${t("Cancel")}</button>
      <span class="muted note-keys">${t("Ctrl+Enter saves, Esc cancels.")}</span></div>`;
  form.dataset.saved = JSON.stringify(values(form));
  form.startedFrom = note;
  return form;
}

// Where one note is shown and written. `title` names its trade or day; `redraw` updates the page after a change.
export function noteBox(target, title, redraw) {
  const box = document.createElement("div"), key = keyOf(target), find = () => notes.find((n) => keyOf(n) === key);
  box.className = "note-box";
  let shown;  // which version of the note the box shows
  const show = (focus = false) => {
    const note = find(), form = forms.get(key);
    shown = note?.updated_at;
    if (form) box.replaceChildren(form);
    else box.innerHTML = note ? noteHTML(note) : `<button type="button" class="btn small" data-note-edit>${t("Add a note")}</button>`;
    if (focus) $(form ? "textarea" : "[data-note-edit]", box).focus({ preventScroll: true });
  };
  const edit = () => { if (!forms.has(key)) forms.set(key, makeForm(key, find(), title)); show(true); box.scrollIntoView({ block: "nearest" }); };
  const close = () => { forms.delete(key); show(true); redraw(); };
  const cancel = async () => {
    if (!changed(forms.get(key)) || await confirmDialog({ title: t("Discard what you wrote?"), body: `<p>${t("The changes to this note are not saved.")}</p>`, confirm: t("Discard"), tone: "danger" })) close();
    else show(true);
  };
  const save = async (form) => {
    const button = $("[type=submit]", form), error = $(".field-err", form), before = form.startedFrom;
    if (button.ariaBusy === "true") return;
    button.ariaBusy = "true"; error.textContent = "";
    try {
      const saved = await api(before ? `/api/journal/notes/${before.id}` : "/api/journal/notes", { body: { ...values(form), ...(before ? { updated_at: before.updated_at } : target) } });
      notes = [saved, ...notes.filter((n) => n.id !== saved.id)];
      toast(t("Note saved"), { tone: "good" }); close();
    } catch (err) {
      if (err.message === "login required") return;  // the form is still here after signing in
      error.textContent = err.message;
      // It may have been changed or deleted somewhere else: cancelling shows the newest one, and a deleted one can be saved as new.
      loadNotes().then(() => { if (!find()) form.startedFrom = null; redraw(); }, () => {});
    } finally { button.ariaBusy = "false"; }
  };
  const remove = async () => {
    const note = find();
    if (!note) { close(); return; }  // it was deleted somewhere else
    if (!await confirmDialog({ title: t("Delete this note?"), body: `<p>${t("Only your note is deleted. The trade and the desk’s own records stay.")}</p>`, confirm: t("Delete note"), tone: "danger" })) return;
    try { await api(`/api/journal/notes/${note.id}?updated_at=${note.updated_at}`, { method: "DELETE" }); }
    catch (err) { fail(err); loadNotes().then(redraw, () => {}); return; }
    notes = notes.filter((n) => n.id !== note.id);
    toast(t("Note deleted")); close();
  };
  box.addEventListener("click", (e) => {
    if (e.target.closest("[data-note-edit]")) edit();
    else if (e.target.closest("[data-note-cancel]")) cancel();
    else if (e.target.closest("[data-note-delete]")) remove();
  });
  box.addEventListener("submit", (e) => { e.preventDefault(); save(e.target); });
  box.addEventListener("change", (e) => { if (e.target.classList.contains("note-own")) adopt(e.target); });
  box.addEventListener("input", (e) => { if (e.target.classList.contains("note-own") && e.target.value.endsWith(",")) adopt(e.target); });
  box.addEventListener("keydown", (e) => {
    if (e.isComposing || !e.target.form) return;
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(e.target.form); }
    else if (e.key === "Enter" && e.target.classList.contains("note-own")) { e.preventDefault(); adopt(e.target); }
    else if (e.key === "Escape") { e.preventDefault(); cancel(); }
  });
  show();
  // After the notes were loaded again: the box follows, unless someone is writing in it.
  const refresh = () => { if (!forms.has(key) && shown !== find()?.updated_at) show(); };
  return { box, refresh, edit };
}

const labels = (note) => [...note.mistakes.map((key) => `<span class="note-tag bad">${esc(mistakeText(key))}</span>`), ...note.tags.map((tag) => `<span class="note-tag">${esc(tag)}</span>`)].join("");
export const noteLine = (note) => `${labels(note)} ${esc(note.note || note.setup || EMOTION[note.emotion] || "")}`;
function noteHTML(note) {
  const facts = [note.setup && t("Setup: {setup}.", { setup: esc(note.setup) }), note.emotion && t("Feeling: {feeling}.", { feeling: EMOTION[note.emotion] }),
    note.followed_plan == null ? "" : note.followed_plan ? t("You followed the plan.") : t("You did not follow the plan."),
    note.updated_at > note.created_at ? t("Changed {when}.", { when: dt(note.updated_at) }) : t("Written {when}.", { when: dt(note.created_at) })];
  return `${note.note ? `<p class="note-text">${esc(note.note)}</p>` : ""}<div class="note-tags">${labels(note)}</div><p class="muted note-facts">${facts.filter(Boolean).join(" ")}</p>
    <div class="note-actions"><button type="button" class="btn small" data-note-edit>${t("Edit note")}</button><button type="button" class="btn small" data-note-delete>${t("Delete")}</button></div>`;
}
