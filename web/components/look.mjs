// Appearance and language. ../theme.js applies the saved choices before the first paint; this changes them.
import { $, state } from "../core/state.mjs";
import { LANGS, lang, t } from "../core/i18n.mjs";

const root = document.documentElement, mark = (path) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const SUN = mark('<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'), MOON = mark('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>');
const saved = (key) => { try { return localStorage.getItem(`qd-${key}`); } catch { return null; } };

function showTheme(theme) {
  root.dataset.theme = theme;
  const dark = theme === "dark", btn = $("#btn-theme");
  btn.title = dark ? t("Switch to day") : t("Switch to night"); btn.setAttribute("aria-label", btn.title);
  btn.innerHTML = dark ? SUN : MOON;
  repaint();
}
const repaint = () => Object.values(state.charts).forEach((chart) => chart?.theme?.());
async function showHoliday(on) {
  if (on) root.dataset.holiday = "on"; else delete root.dataset.holiday;
  repaint();
  if (on || holiday) (holiday ||= await import("../holiday.mjs")).decorate(root.dataset.holiday === "on");  // nobody else downloads the snow; it may have been switched off meanwhile
}
let holiday = null;

// [key, title, options, the one that is on, what choosing does, a note]
const LOOKS = [
  ["theme", t("Theme"), [["auto", t("By the clock")], ["light", t("Day")], ["dark", t("Night")]], () => saved("theme") || "auto",
    (v) => { const hour = new Date().getHours(); showTheme(v !== "auto" ? v : hour >= 7 && hour < 19 ? "light" : "dark"); }],
  ["corners", t("Corners"), [["square", t("Square")], ["round", t("Rounded")]], () => root.dataset.corners, (v) => { root.dataset.corners = v; }, t("An experiment: switch back at any time.")],
  ["holiday", t("Christmas"), [["off", t("Off")], ["on", t("On")]], () => root.dataset.holiday || "off", (v) => showHoliday(v === "on"), t("Snow, lights and a few decorations. It never covers a figure.")],
  ["lang", t("Language"), Object.entries(LANGS).map(([key, [name]]) => [key, name]), () => lang, () => location.reload(), t("Records the desk already wrote stay in the language they were written in.")],
];
function choose(key, value) {
  try { if (value === "auto") localStorage.removeItem(`qd-${key}`); else localStorage.setItem(`qd-${key}`, value); } catch {}
  LOOKS.find(([k]) => k === key)[4](value);
}
$("#look").innerHTML = `<h2>${t("Appearance and language")}</h2>${LOOKS.map(([key, title, options, , , note]) => `<fieldset><legend>${title}</legend><div class="seg">${options.map(([value, text]) =>
  `<label${key === "lang" ? ` lang="${value}"` : ""}><input type="radio" name="look-${key}" value="${value}"><span>${text}</span></label>`).join("")}</div>${note ? `<p class="muted">${note}</p>` : ""}</fieldset>`).join("")}`;
const sync = () => { for (const [key, , , current] of LOOKS) $(`#look [name="look-${key}"][value="${current()}"]`).checked = true; };
$("#look").addEventListener("beforetoggle", sync);
$("#look").addEventListener("change", (e) => choose(e.target.name.slice(5), e.target.value));
$("#btn-theme").addEventListener("click", () => choose("theme", root.dataset.theme === "dark" ? "light" : "dark"));
showTheme(root.dataset.theme);
if (root.dataset.holiday) showHoliday(true);
