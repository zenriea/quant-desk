// What was retired or never traded.
import { gateLabel, strategyName } from "../ui-model.mjs";
import { state } from "../core/state.mjs";
import { dt, esc, num, pct, rich, signCls, technical, venueName } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { emptyState } from "../components/ui.mjs";
import { unchanged } from "./records.mjs";

const GRAVE_TYPE = { strategy: "Strategy", probe: "Probe", experiment: "Rejected idea" };
export async function renderGraveyard(body, version, quiet) {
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
        <div class="muted cell-sub">${GRAVE_TYPE[r.type]}, ${r.name && r.title ? `${esc(r.title)}, ` : ""}${venueName(r.venue)}, ended ${dt(r.ended_at)}, ${results.filter(Boolean).join(", ")}</div>
        <dl class="story"><dt>How it ended</dt><dd>${ending}</dd>
        <dt>Lesson</dt><dd>${r.lessons.length ? r.lessons.map(rich).join("<br>") : '<span class="muted">None recorded</span>'}</dd></dl>${technical([r.name, idea ? "" : r.ending, ...r.lessons])}</li>`; }).join("")}</ul>`;
}
