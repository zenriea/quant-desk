// What was retired or never traded.
import { gateLabel, strategyName } from "../ui-model.mjs";
import { $, state } from "../core/state.mjs";
import { plural, t } from "../core/i18n.mjs";
import { ago, day, dt, esc, num, pct, rich, signCls, technical, venueName } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { moreButton, segments, stateBox } from "../components/ui.mjs";
import { focusRow, redraw, unchanged } from "./records.mjs";

const NEWEST = 500, FIRST = 12, MORE = 24, COLUMNS = 6;  // shortcut: the server gives at most 500 at once; page through the older ones when the desk has many more
const KIND = { experiment: t("Failed idea"), strategy: t("Retired strategy"), probe: t("Retired probe") };
const KINDS = [["experiment", t("Failed ideas")], ["strategy", t("Retired strategies")], ["probe", t("Retired probes")]];
let rows = [], kind = "all", shown = FIRST;
const opened = new Set(), keyOf = (r) => `${r.type}-${r.id}`;
export async function renderGraveyard(body, version, quiet) {
  const all = await api(`/api/graveyard?limit=${NEWEST}`);
  if (version !== state.tabVersion || unchanged(all, version, quiet)) return;
  rows = all;
  drawGraveyard(body);
}
// The two reasons the desk writes itself; any other is the record's own text.
const ending = (r) => ({ "Retired by the operator.": t("Retired by the operator."), "not recorded": t("No reason recorded.") }[r.ending] ?? rich(r.ending));
const missed = (r) => r.failed_gates.map((g) => esc(gateLabel(g))).join(", ") || t("No gate recorded.");
const live = (r) => r.type === "experiment" ? t("Never traded") : r.live_return == null ? t("No fills") : `<span class="num ${signCls(r.live_return)}">${pct(r.live_return)}</span>`;
function drawGraveyard(body = $("#tab-body")) {
  if (!rows.length) { body.innerHTML = stateBox("empty", t("Nothing buried yet."), t("Retired strategies and probes, and tested ideas that missed the gates, are listed here with how they ended and the lesson recorded.")); return; }
  const kinds = KINDS.map(([type, label]) => [type, label, rows.filter((r) => r.type === type).length]).filter(([, , n]) => n);
  if (!kinds.some(([type]) => type === kind)) kind = "all";
  const list = kind === "all" ? rows : rows.filter((r) => r.type === kind), some = Math.min(shown, list.length);
  redraw(body, `<div class="section"><div class="list-top">${segments("buried", t("Show endings"), [["all", t("All"), rows.length], ...kinds], kind)}</div>
    <div class="tbl-scroll"><table class="tbl dense stack-tbl grave-tbl"><thead><tr><th>${t("Name")}</th><th>${t("What ended it")}</th><th class="wide-col">${t("Lesson")}</th><th class="r">${t("Sealed test")}</th><th class="r">${t("Live")}</th><th class="r">${t("Ended")}</th></tr></thead><tbody>
    ${list.slice(0, shown).map(row).join("")}</tbody></table></div>
    <div class="list-end">${moreButton("graveyard", some, list.length, MORE)}<p class="list-note">${t("Open a row to read how it ended and the lesson recorded.")}${rows.length >= NEWEST ? ` ${t("Only the newest {n} are listed.", { n: NEWEST })}` : ""}</p></div></div>`);
}
function row(r) {
  const idea = r.type === "experiment", key = keyOf(r), open = opened.has(key), name = esc(strategyName(r.name || r.title));
  const lessons = r.lessons.length ? r.lessons.map(rich) : [`<span class="muted">${t("None recorded")}</span>`];
  return `<tr class="clickable grave" data-grave="${key}"><td class="hyp"><button type="button" class="row-toggle" data-grave-toggle="${key}" aria-expanded="${open}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg><span>${name}</span></button><div class="muted cell-sub">${KIND[r.type]}, ${venueName(r.venue)}</div></td>
      <td class="what"><div class="two-lines">${idea ? `${plural(r.failed_gates.length, "Missed 1 gate", "Missed {n} gates")}<br><span class="muted cell-sub">${missed(r)}</span>` : ending(r)}</div></td>
      <td class="wide-col what"><div class="two-lines">${lessons[0]}</div></td>
      <td class="r num ${signCls(r.test_return)}" data-label="${t("Sealed test")}">${pct(r.test_return)}</td>
      <td class="r" data-label="${t("Live")}">${idea ? `<span class="muted">${live(r)}</span>` : `${live(r)}<div class="muted cell-sub">${t("{n} days live", { n: num(r.days_live, 0) })}</div>`}</td>
      <td class="r" data-label="${t("Ended")}">${day(r.ended_at)}<div class="muted cell-sub">${ago(r.ended_at)}</div></td></tr>
    ${open ? `<tr class="detail-row"><td colspan="${COLUMNS}"><div class="detail-grid"><div><h4>${t("How it ended")}</h4><p>${idea ? `${plural(r.failed_gates.length, "Missed 1 gate", "Missed {n} gates")}: ${missed(r)}` : ending(r)}</p>
        <p class="muted cell-sub">${idea ? t("Ended {when}.", { when: dt(r.ended_at) }) : `${t("Ended {when}.", { when: dt(r.ended_at) })} ${plural(r.closed_trades, "1 closed trade in {days} days.", "{n} closed trades in {days} days.", { days: num(r.days_live, 1) })}`}${r.name && r.title ? ` ${t("It came from the idea “{title}”.", { title: esc(r.title) })}` : ""}</p></div>
        <div><h4>${r.lessons.length > 1 ? t("Lessons") : t("Lesson")}</h4>${lessons.map((text) => `<p>${text}</p>`).join("")}</div></div>
        <a href="#" data-${idea ? "exp" : "strat"}="${r.id}">${t("Open the full record")}</a>${technical([r.name, idea ? "" : r.ending, ...r.lessons])}</td></tr>` : ""}`;
}
$("#tab-body").addEventListener("click", (e) => {
  const buried = e.target.closest("[data-buried]")?.dataset.buried, key = !e.target.closest("a") && e.target.closest("[data-grave]")?.dataset.grave;
  if (buried) { kind = buried; shown = FIRST; drawGraveyard(); }
  else if (e.target.closest("[data-more='graveyard']")) { const from = shown; shown += MORE; drawGraveyard(); focusRow({ children: document.querySelectorAll(".grave") }, from); }
  else if (key) { if (!opened.delete(key)) opened.add(key); drawGraveyard(); }
});
