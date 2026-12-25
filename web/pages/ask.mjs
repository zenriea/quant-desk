// Ask the desk, and past chats.
import { readable } from "../ui-model.mjs";
import { $ } from "../core/state.mjs";
import { authorLabel, day, dt, esc, num, rich, technical } from "../core/format.mjs";
import { known, plural, t } from "../core/i18n.mjs";
import { goTo } from "../core/nav.mjs";
import { fail } from "../components/ui.mjs";
import { closeDrawer, drawer, drawerRecord } from "../components/drawer.mjs";
import { showLogin } from "./login.mjs";

// The panel is one click away on every tab, and takes no room until it is asked for.
const panel = $("#ask-panel"), opener = $("#btn-ask");
export function openAsk({ show = true, focus = true } = {}) {
  panel.hidden = !show; opener.setAttribute("aria-expanded", String(show));
  if (show && focus) $("#ask-input").focus();
}
opener.addEventListener("click", () => openAsk({ show: panel.hidden }));

// The questions stay in English: the rules engine, which answers without an AI, looks for English words.
const SUGGEST = [[t("Current research"), "What are you researching right now?"], [t("Why cash?"), "Why are you holding cash?"], [t("Latest lesson"), "What did your last failed test teach you?"]];
$("#suggest").innerHTML = SUGGEST.map(([label, q]) => `<button class="fchip" data-q="${esc(q)}">${esc(label)}</button>`).join("");
$("#suggest").addEventListener("click", (e) => { const b = e.target.closest("[data-q]"); if (b) askQuestion(b.dataset.q); });
$("#ask-form").addEventListener("submit", (e) => { e.preventDefault(); const q = $("#ask-input").value.trim(); if (q) askQuestion(q); });
const STEP_LABEL = { symbols: t("Reading the question"), account: t("Account and positions"), orders: t("Orders and fills"), strategies: t("Strategies"),
  research: t("Research records"), gathered: t("Records collected"), rules: t("Rules engine"), model: t("Asking the AI"), model_failed: t("Model failed"),
  answered: t("Answer received"), fallback: t("Falling back to rules"), verify: t("Checking citations") };
const responder = (a) => a.author === "llm" && a.model ? t("AI analyst ({model})", { model: esc(a.model) }) : authorLabel(a.author);
const seconds = (n) => num(n, 1);
const CITED = { experiment: "exp", strategy: "strat", order: "order" };
function sources(a) {
  const links = (a.citations || []).map((c) => { const [kind, id] = c.split(":"); return Object.hasOwn(CITED, kind) ? `<a href="#" data-${CITED[kind]}="${esc(id)}">${esc(readable(c))}</a>` : esc(readable(c)); });
  return `${links.length ? t("Sources: {list}", { list: links.join(", ") }) : t("No sources")}${a.unknowns ? `. ${esc(a.unknowns)}` : ""}`;
}
function answerHTML(a) {
  return `<div class="pre">${rich(a.answer)}</div>${technical([a.answer])}<div class="muted answer-src">${responder(a)}, ${dt(a.ts)}. ${sources(a)}</div>`;
}
function renderSteps(steps, done) {
  return `<ol class="ask-steps" aria-label="${t("Progress")}">${steps.map((st, i) => {
    const live = !done && i === steps.length - 1, bad = st.step === "model_failed" || st.step === "fallback";
    return `<li class="${live ? "live" : bad ? "bad" : "ok"}"><span class="step-mark" aria-hidden="true"></span><span><b>${esc(STEP_LABEL[st.step] || st.step)}</b> <span class="muted">${esc(known(st.detail || ""))}</span></span><span class="muted step-t">${t("{n}s", { n: seconds(st.t) })}</span></li>`;
  }).join("")}</ol>`;
}
let askRun = 0;
export async function askQuestion(q) {
  const run = ++askRun, started = performance.now(), elapsed = () => seconds((performance.now() - started) / 1000);
  if ($("#dashboard").dataset.view !== "journal") goTo("journal");  // the answer appears there
  openAsk({ focus: false });
  $("#ask-input").value = q;
  const steps = [{ step: "symbols", detail: t("Sending the question"), t: 0, first: true }];
  const box = $("#answer");
  const paint = (done = false, tail = "") => {
    if (run !== askRun) return;
    box.innerHTML = `<div class="q">${esc(q)}</div>${done ? `<details class="ask-trace"><summary>${t("{n} steps, {seconds}s", { n: steps.length, seconds: elapsed() })}</summary>${renderSteps(steps, true)}</details>`
      : `<div role="status" aria-live="polite">${renderSteps(steps, false)}<div class="muted step-elapsed">${t("Working… {seconds}s", { seconds: elapsed() })}</div></div>`}${tail}`;
  };
  paint();
  const tick = setInterval(() => { const el = $(".step-elapsed", box); if (el && run === askRun) el.textContent = t("Working… {seconds}s", { seconds: elapsed() }); }, 200);
  try {
    const r = await fetch("/api/ask/stream", { method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-QD": "1" }, body: JSON.stringify({ question: q }) });
    if (r.status === 401) { showLogin(); throw new Error("login required"); }
    if (!r.ok) { let m = r.statusText; try { m = (await r.json()).detail || m; } catch {} throw new Error(known(m)); }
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
        if (ev.type === "step") { if (steps[0]?.first) steps.length = 0; steps.push(ev); paint(); }
        else if (ev.type === "error") throw new Error(known(ev.detail));
        else if (ev.type === "answer") answer = ev;
      }
    }
    if (!answer) throw new Error(t("The answer stopped half way. Ask again."));
    paint(true, answerHTML(answer));
  } catch (err) { if (run === askRun) paint(true, `<div class="err">${esc(err.message)}</div>`); }
  finally { clearInterval(tick); }
}

export async function openChats() {
  const rows = await drawerRecord("/api/questions?limit=200");
  if (!rows) return;
  let lastDay = "";
  const items = rows.map((c) => {
    const d = day(c.ts), head = d !== lastDay ? `<h3 class="chat-day">${esc(d)}</h3>` : "";
    lastDay = d;
    return `${head}<article class="chat-item"><div class="chat-meta"><span class="badge ${c.author === "llm" ? "ok" : ""}">${responder(c)}</span><span class="muted num">${dt(c.ts)}</span></div>
      <div class="q">${esc(c.question)}</div><div class="pre chat-answer">${rich(c.answer || "")}</div>${technical([c.answer])}
      <div class="muted chat-src">${sources(c)}</div>
      <button class="btn small" data-reask="${esc(c.question)}">${t("Ask again")}</button></article>`;
  }).join("");
  drawer(t("Earlier questions"), rows.length ? `<p class="muted">${plural(rows.length, "1 question", "{n} questions, newest first")}</p><div class="chat-list">${items}</div>`
    : `<p class="muted">${t("No questions yet. Ask the desk opens on the journal page.")}</p>`, "#chats");
  $(".chat-list")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-reask]"); if (!b) return;
    const q = b.dataset.reask; closeDrawer?.(); askQuestion(q); $("#ask-input").scrollIntoView({ block: "nearest" });
  });
}
$("#btn-chats").addEventListener("click", () => { if (location.hash === "#chats") openChats().catch(fail); else location.hash = "chats"; });
