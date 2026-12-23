// The spoken briefing.
import { briefingScript, englishVoice } from "../ui-model.mjs";
import { $ } from "../core/state.mjs";
import { esc } from "../core/format.mjs";
import { api } from "../core/api.mjs";
import { confirmDialog, fail } from "../components/ui.mjs";

// The browser reads it aloud, one sentence at a time: some voices go silent in the middle of a long text.
const speech = window.speechSynthesis;
speech?.getVoices();  // the first call only asks for the list, which arrives later
let briefingRun = 0, briefingAsked = 0, briefingOn = false;
function briefingState(on, note = "") {
  briefingOn = on;
  $("#briefing-play").innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${on ? "M6 6h12v12H6z" : "M7 4.5v15l12-7.5z"}"/></svg><span>${on ? "Stop" : "Listen"}</span>`;
  $("#briefing-play").setAttribute("aria-label", on ? "Stop the briefing" : "Listen to the briefing");
  $("#briefing-note").textContent = note;
  $("#briefing-text .now")?.classList.remove("now");
}
export function stopBriefing(note) {
  if (!briefingOn) return;
  briefingRun++;
  speech.cancel();
  briefingState(false, note);
}
async function writeBriefing() {
  const asked = ++briefingAsked;
  const lines = briefingScript(await api("/api/briefing"));
  if (asked === briefingAsked) $("#briefing-text").innerHTML = lines.map((line) => `<li>${esc(line)}</li>`).join("");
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
  $("#briefing").hidden = false;
  briefingState(true, "Preparing");
  speech.cancel();
  speech.speak(new SpeechSynthesisUtterance(""));  // Safari only lets a tap start speech, and the figures load after it
  try {
    const lines = await writeBriefing();
    if (run !== briefingRun) return;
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
        $("#briefing-text").children[i].classList.add("now");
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
  $("#briefing-play").textContent = "Read the briefing";
  $("#briefing-note").textContent = "This browser cannot read aloud, but the text is here";
  $("#briefing-play").addEventListener("click", () => { $("#briefing").hidden = false; writeBriefing().catch(fail); });
}
$("#briefing-close").addEventListener("click", () => { stopBriefing(); $("#briefing").hidden = true; $("#briefing-play").focus(); });
