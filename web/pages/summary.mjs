// The summary card in the lobby: written from the records by fixed rules, or by the AI when the operator asks for it.
import { PER_SECTION, SECTIONS, factText, freeSummary, sourceName, standing, target, unconfirmed } from "../summary-model.mjs";
import { $, isOperator, state } from "../core/state.mjs";
import { api, stream } from "../core/api.mjs";
import { ago, clock24, dt, esc } from "../core/format.mjs";
import { LANGS, known, lang, t } from "../core/i18n.mjs";
import { segments, stateBox } from "../components/ui.mjs";

const card = $("#summary-card"), body = $("#summary"), note = $("#summary-note"), refreshButton = $("#summary-refresh"), writeButton = $("#summary-write"), moreButton = $("#summary-more");
let view = null, chosen = null, writing = false, open = false;

const TITLE = { movements: t("Movements"), developments: t("Developments"), risks: t("Risks"), coming: t("Coming up") };
const TROUBLE = {
  busy: t("A summary is already being written"), no_ai: t("No AI is connected"), limit: t("That was the last one for today"), gap: t("Too soon after the last one"),
  budget: t("The AI budget is used up"), provider: t("The AI did not answer"), unusable: t("The AI’s text did not match the records, so it was dropped"),
};

// Turkish writes −%2,8: a word joiner keeps the sign on the line of its number.
const figures = (text) => esc(text).replace(/([-−+])%/g, "$1\u2060%");
function link(item, facts) {
  const { nav, strat, symbol } = target(facts.find((f) => f.id === item.facts[0]), isOperator()), text = figures(item.text);
  return strat ? `<a href="#strategy-${esc(strat)}" data-strat="${esc(strat)}">${text}</a>` : `<a href="#${nav}" data-nav="${nav}"${symbol ? ` data-symbol="${esc(symbol)}"` : ""}>${text}</a>`;
}
const chip = (text) => `<span class="badge warn"><span class="dot"></span>${text}</span>`;

function draw() {
  if (!view) return;
  const written = view.written, mark = written && standing(written, view.now, lang);
  // The AI's text opens first only while it is fresh and in the reader's language.
  const byAI = written && (chosen ?? (mark.old || mark.foreign ? "records" : "ai")) === "ai";
  const summary = byAI ? written : freeSummary(view.facts);
  $("#summary-by").innerHTML = !byAI ? t("By fixed rules, no AI, {when}", { when: clock24(view.now, true).slice(0, 8) })  // the zone is in the top bar
    : `${t("Written {when} by {model}, figures checked against the records", { when: ago(written.ts), model: esc(written.model) })}${mark.old ? chip(t("Older than a day")) : ""}${mark.foreign ? chip(t("In {language}", { language: esc(LANGS[written.lang]?.[0] ?? written.lang) })) : ""}`;
  const points = (name) => summary.sections[name]?.slice(0, open ? undefined : PER_SECTION) ?? [];
  const parts = SECTIONS.filter((name) => points(name).length).map((name) => `<section><h3>${TITLE[name]}</h3><ul>${points(name).map((item) =>
    `<li>${link(item, summary.facts)}${unconfirmed(item) ? ` <span class="summary-flag">${t("Unconfirmed headline")}</span>` : ""}</li>`).join("")}</ul></section>`);
  const cited = new Set([summary.headline, ...SECTIONS.flatMap(points)].flatMap((item) => item?.facts ?? []));
  body.innerHTML = `${summary.headline ? `<p class="summary-lead">${link(summary.headline, summary.facts)}</p>` : ""}<div class="summary-parts">${parts.join("")}</div>
    ${open ? `<div class="summary-sources"><h3>${t("Sources")}</h3><ul>${summary.facts.filter((f) => cited.has(f.id)).map((f) => `<li>${figures(factText(f))} <span class="muted">${esc(sourceName(f))}, ${dt(f.at)}</span></li>`).join("")}</ul>
      <p class="muted">${t("Stock moves count from the close of the session before, crypto moves over 24 hours.")}</p></div>` : ""}`;
  card.classList.toggle("open", open);
  $("#summary-view").innerHTML = written ? segments("summary", t("Which summary"), [["ai", t("AI")], ["records", t("Records")]], byAI ? "ai" : "records") : "";
  $("#summary-foot").hidden = false;
  moreButton.textContent = open ? t("Short version") : t("All points and sources");
  moreButton.setAttribute("aria-expanded", String(open));
  writeButton.hidden = !view.ai?.connected;
  $("#summary-left").textContent = !view.ai ? "" : !view.ai.connected ? t("No AI is connected") : view.ai.left <= 2 ? t("{left} left today", view.ai) : "";
}

const trouble = (title, detail, retry) => { note.innerHTML = stateBox("error", title, detail, retry); };
export const SUMMARY = `/api/summary?lang=${lang}`;
let latest = 0;
export async function loadSummary({ quiet = false } = {}) {
  if (writing) return;
  const run = ++latest;
  try {
    const next = await api(SUMMARY);
    if (run !== latest || writing) return;
    view = next;
    if ($(quiet ? '[data-retry="summary"]' : "[data-retry]", note)) note.replaceChildren();
    if (!(quiet && body.contains(document.activeElement))) draw();  // never takes a link away from under the keyboard
  } catch (err) {
    if (run !== latest || err.message === "login required") return;
    if (!view) body.replaceChildren();
    trouble(t("The summary could not be loaded"), view ? t("{error}. This one is from {when}.", { error: err.message, when: dt(view.now) }) : err.message, "summary");
  }
}

async function write() {
  if (writing) return;
  writing = true;
  writeButton.setAttribute("aria-disabled", "true");
  const say = (text) => { note.innerHTML = `<p class="summary-step"><span class="skeleton" aria-hidden="true"></span>${esc(text)}</p>`; };
  say(t("Sending the records to the AI"));
  try {
    view = await stream("/api/summary", { lang }, (step) => say(known(step.detail)));
    chosen = "ai";
    note.innerHTML = `<span class="sr-only">${t("The summary is ready.")}</span>`;
    draw();
  } catch (err) {
    if (err.message === "login required") note.replaceChildren(); else trouble(TROUBLE[err.code] ?? t("The summary could not be written"), err.message, "summary-ai");
  } finally { writing = false; writeButton.removeAttribute("aria-disabled"); }
}

export const canWrite = () => !!view?.ai?.connected;
export { write as writeSummary };

card.addEventListener("click", (event) => {
  const symbol = event.target.closest("[data-symbol]")?.dataset.symbol;
  if (symbol) state.symbol = symbol;  // the market page opens on it
  const version = event.target.closest("[data-summary]")?.dataset.summary;
  if (version) { chosen = version; draw(); $(`[data-summary="${version}"]`, card)?.focus(); }
  const retry = event.target.closest("[data-retry]")?.dataset.retry;
  if (retry === "summary") loadSummary();
  if (retry === "summary-ai") write();
});
writeButton.addEventListener("click", write);
moreButton.addEventListener("click", () => { open = !open; draw(); });
refreshButton.addEventListener("click", async () => {
  chosen = "records";
  refreshButton.setAttribute("aria-busy", "true");
  await loadSummary();
  refreshButton.removeAttribute("aria-busy");
});
