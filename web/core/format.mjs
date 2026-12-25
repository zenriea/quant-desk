// Text for numbers, times and records. Every server string is escaped before it touches the DOM.
import { dateFormat, dt, numberFormat, readable } from "../ui-model.mjs";
import { LOCALE, t } from "./i18n.mjs";

export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const rich = (v) => esc(readable(v)).replace(/`([^`\n]{1,300})`/g, "<code>$1</code>");
// What the records say word for word, one click away. Nothing when the page shows the same words already.
export function technical(texts, facts = []) {
  const raw = [...facts.filter(Boolean), ...new Set(texts.filter((text) => text && readable(text) !== text))];
  return raw.length ? `<details class="entry-details raw"><summary>${t("Technical details")}</summary><div class="pre">${raw.map(esc).join("\n\n")}</div></details>` : "";
}
export const exactQty = (label, v) => v == null || Number(Math.abs(v) < 1e5 ? v.toPrecision(5) : v.toFixed(0)) === v ? "" : `${label} ${v}`;
// Objects from the records (grids, sizing, invalidation, audit detail) read as key = value pairs, not JSON.
export function kv(obj) {
  if (obj == null || (typeof obj === "object" && !Object.keys(obj).length)) return `<span class="muted">${t("none")}</span>`;
  if (typeof obj !== "object") return esc(obj);
  return `<span class="kv">${Object.entries(obj).map(([k, v]) => `<span><span class="kv-k">${esc(k.replaceAll("_", " "))}</span> ${
    esc(Array.isArray(v) ? v.join(", ") : v && typeof v === "object" ? Object.entries(v).map(([a, b]) => `${a} ${b}`).join(", ") : v)}</span>`).join("")}</span>`;
}
// Figures and dates follow the chosen language. Text the desk stored keeps the English and US numbers it was written with.
export { LOCALE };
export const pct = (v, d = 2, sign = true) => {
  if (v == null || !Number.isFinite(v)) return "–";
  const text = numberFormat({ style: "percent", minimumFractionDigits: d, maximumFractionDigits: d }).format(Math.abs(v));
  return (/[1-9]/.test(text) ? v < 0 ? "−" : sign ? "+" : "" : "") + text;
};
export const num = (v, d = 2) => v == null || isNaN(v) ? "–" : numberFormat({ maximumFractionDigits: d, minimumFractionDigits: Math.min(d, 2) > 0 && Math.abs(v) < 1000 ? Math.min(d, 2) : 0 }).format(v);
export const px = (v) => v == null ? "–" : numberFormat({ maximumFractionDigits: v < 0.01 ? 10 : v < 1 ? 6 : v < 100 ? 4 : 2, minimumFractionDigits: 2 }).format(v);
export const signCls = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");

export { dt };
export const zone = (ts) => dateFormat({ timeZoneName: "short" }).formatToParts(ts * 1000).find((part) => part.type === "timeZoneName").value;
export const day = (ts) => ts ? dateFormat({ year: "numeric", month: "short", day: "numeric" }).format(ts * 1000) : "–";
export function ago(ts) {
  if (!ts) return "–";
  const s = Date.now() / 1000 - ts;
  if (s < 0) return t("in {when}", { when: until(ts) });
  if (s < 60) return t("{n}s ago", { n: Math.round(s) });
  if (s < 3600) return t("{n}m ago", { n: Math.round(s / 60) });
  if (s < 86400) return t("{n}h ago", { n: Math.round(s / 3600) });
  return t("{n}d ago", { n: Math.round(s / 86400) });
}
export function until(ts) {
  const s = ts - Date.now() / 1000;
  if (s <= 0) return t("now");
  if (s < 3600) return t("{n}m", { n: Math.round(s / 60) });
  const one = numberFormat({ minimumFractionDigits: 1, maximumFractionDigits: 1 });
  if (s < 86400) return t("{n}h", { n: one.format(s / 3600) });
  return t("{n}d", { n: one.format(s / 86400) });
}
export const authorLabel = (a) => esc(({ llm: t("AI analyst"), rules: t("Rules engine"), system: t("System"), operator: t("Operator") }[a] || a));

export const venueName = (v) => v === "CRYPTO" ? t("Crypto") : esc(v);

export const clock24 = (ts, seconds = false) => dateFormat(
  { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hourCycle: "h23" }, null).format(ts * 1000) + (seconds ? ` ${zone(ts)}` : "");

export const cap = (x) => x.charAt(0).toLocaleUpperCase(LOCALE) + x.slice(1);

export const pp = (v) => t("{n} pp", { n: pct(v).replace("%", "") });
