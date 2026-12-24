// Text for numbers, times and records. Every server string is escaped before it touches the DOM.
import { formatQty as qty, readable } from "../ui-model.mjs";

export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const rich = (v) => esc(readable(v)).replace(/`([^`\n]{1,300})`/g, "<code>$1</code>");
// What the records say word for word, one click away. Nothing when the page shows the same words already.
export function technical(texts, facts = []) {
  const raw = [...facts.filter(Boolean), ...new Set(texts.filter((t) => t && readable(t) !== t))];
  return raw.length ? `<details class="entry-details raw"><summary>Technical details</summary><div class="pre">${raw.map(esc).join("\n\n")}</div></details>` : "";
}
export const exactQty = (label, v) => v == null || Number(qty(v).replaceAll(",", "")) === v ? "" : `${label} ${v}`;
// Objects from the records (grids, sizing, invalidation, audit detail) read as key = value pairs, not JSON.
export function kv(obj) {
  if (obj == null || (typeof obj === "object" && !Object.keys(obj).length)) return `<span class="muted">none</span>`;
  if (typeof obj !== "object") return esc(obj);
  return `<span class="kv">${Object.entries(obj).map(([k, v]) => `<span><span class="kv-k">${esc(k.replaceAll("_", " "))}</span> ${
    esc(Array.isArray(v) ? v.join(", ") : v && typeof v === "object" ? Object.entries(v).map(([a, b]) => `${a} ${b}`).join(", ") : v)}</span>`).join("")}</span>`;
}
// The desk is written in English and its journal text is generated server-side with
// US number formatting; keep both sides of the same figure identical.
export const LOCALE = "en-US";
export const pct = (v, d = 2, sign = true) => {
  if (v == null || !Number.isFinite(v)) return "–";
  const magnitude = Math.abs(v * 100).toFixed(d);
  return (Number(magnitude) === 0 ? "" : v < 0 ? "−" : sign ? "+" : "") + magnitude + "%";
};
export const num = (v, d = 2) => v == null || isNaN(v) ? "–" : Number(v).toLocaleString(LOCALE, { maximumFractionDigits: d, minimumFractionDigits: Math.min(d, 2) > 0 && Math.abs(v) < 1000 ? Math.min(d, 2) : 0 });
export const px = (v) => v == null ? "–" : Number(v).toLocaleString(LOCALE, { maximumFractionDigits: v < 0.01 ? 10 : v < 1 ? 6 : v < 100 ? 4 : 2, minimumFractionDigits: 2 });
export const signCls = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");

// Times are the browser's own, while the desk's written explanations use UTC: every clock names its zone.
export const dt = (ts) => ts ? new Date(ts * 1000).toLocaleString(LOCALE, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" }) : "–";
export const zone = (ts) => new Intl.DateTimeFormat(LOCALE, { timeZoneName: "short" }).formatToParts(ts * 1000).find((part) => part.type === "timeZoneName").value;
export const day = (ts) => ts ? new Date(ts * 1000).toLocaleDateString(LOCALE, { year: "numeric", month: "short", day: "numeric" }) : "–";
export function ago(ts) {
  if (!ts) return "–";
  const s = Date.now() / 1000 - ts;
  if (s < 0) return "in " + until(ts);
  if (s < 60) return Math.round(s) + "s ago";
  if (s < 3600) return Math.round(s / 60) + "m ago";
  if (s < 86400) return Math.round(s / 3600) + "h ago";
  return Math.round(s / 86400) + "d ago";
}
export function until(ts) {
  const s = ts - Date.now() / 1000;
  if (s <= 0) return "now";
  if (s < 3600) return Math.round(s / 60) + "m";
  if (s < 86400) return (s / 3600).toFixed(1) + "h";
  return (s / 86400).toFixed(1) + "d";
}
export const authorLabel = (a) => esc(({ llm: "AI analyst", rules: "Rules engine", system: "System", operator: "Operator" }[a] || a));

export const venueName = (v) => v === "CRYPTO" ? "Crypto" : esc(v);

export const clock24 = (ts, seconds = false) => new Date(ts * 1000).toLocaleTimeString(undefined,
  { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hourCycle: "h23" }) + (seconds ? ` ${zone(ts)}` : "");

export const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);

export const pp = (v) => pct(v).replace("%", " pp");
