// Marks, toasts, confirmations and other pieces that pages share.
import { gateCount, gateLabel, showAnnualizedReturn } from "../ui-model.mjs";
import { $ } from "../core/state.mjs";
import { esc, num, pct, signCls } from "../core/format.mjs";

// Drawn marks in the rail's stroke style, never text glyphs.
const svgMark = (d, cls = "") => `<svg class="mark-svg ${cls}" viewBox="0 0 16 16" aria-hidden="true"><path d="${d}"/></svg>`;
export const MARK = { up: svgMark("M8 3.5 13 11H3z", "fill"), down: svgMark("M8 12.5 3 5h10z", "fill"), pass: svgMark("m3.5 8.5 3 3 6-7"), fail: svgMark("m4.5 4.5 7 7m0-7-7 7") };
export const arrow = (v) => (v > 0 ? MARK.up : v < 0 ? MARK.down : "");

// Toasts stack in one live region; errors and results stay longer than confirmations.
// The caller states the tone; errors go through fail() so a success message is never painted red.
export function toast(msg, opts = {}) {
  const tone = opts.tone || "info";
  let stack = $("#toasts");
  if (!stack) { stack = document.createElement("div"); stack.id = "toasts"; stack.className = "toast-stack"; stack.setAttribute("aria-live", "polite"); document.body.appendChild(stack); }
  if (opts.key) stack.querySelectorAll(`.toast[data-key="${opts.key}"]`).forEach((old) => old.remove());
  const t = document.createElement("div"); t.className = `toast ${tone}`;
  if (opts.key) t.dataset.key = opts.key;
  if (tone === "bad") t.setAttribute("role", "alert");
  t.innerHTML = `<span class="toast-dot" aria-hidden="true"></span><div class="toast-text"><b></b>${opts.detail ? "<small></small>" : ""}</div><button class="toast-x" aria-label="Dismiss">${MARK.fail}</button>`;
  t.querySelector("b").textContent = msg;
  if (opts.detail) t.querySelector("small").textContent = opts.detail;
  if (opts.exp) { t.classList.add("clickable"); t.dataset.exp = opts.exp; }
  const remove = () => { t.classList.add("out"); setTimeout(() => t.remove(), 200); };
  t.querySelector(".toast-x").onclick = (e) => { e.stopPropagation(); remove(); };
  stack.appendChild(t);
  while (stack.children.length > 4) stack.firstChild.remove();
  setTimeout(remove, opts.ms || (tone === "bad" ? 9000 : opts.detail ? 8000 : 4000));
}
export const fail = (err, detail) => toast(err?.message || String(err), { tone: "bad", detail });

// A confirmation that states consequences. Enter on opening cancels; choose the action to confirm.
export function confirmDialog({ title, body = "", confirm, tone = "primary" }) {
  return new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.className = `confirm-dialog ${tone}`;
    d.setAttribute("aria-labelledby", "confirm-title");
    d.innerHTML = `<form method="dialog"><h2 id="confirm-title"></h2><div class="confirm-body">${body}</div>
      <div class="confirm-actions"><button class="btn" value="cancel">Cancel</button><button class="btn ${tone === "danger" ? "danger solid" : "primary"}" value="ok"></button></div></form>`;
    d.querySelector("h2").textContent = title;
    d.querySelector("[value=ok]").textContent = confirm;
    d.addEventListener("close", () => { resolve(d.returnValue === "ok"); d.remove(); });
    document.body.appendChild(d);
    d.showModal();
    d.querySelector("[value=cancel]").focus();
  });
}
export const icon = {
  alert: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5m0 3.5v.01"/><path d="M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0Z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5v14M15 5v14"/></svg>',
  info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8.5v.01"/></svg>',
  stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>',
};

export function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
export const outlineIcon = (path) => `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
export const researchIcon = outlineIcon('<path d="M9 3h6m-5 0v6L4 19a1.4 1.4 0 0 0 1.2 2h13.6a1.4 1.4 0 0 0 1.2-2L14 9V3M7 15h10"/>');
export function emptyState(title, description, action = "") {
  return `<div class="empty-state"><span class="empty-symbol">${researchIcon}</span><h3>${esc(title)}</h3><p>${esc(description)}</p>${action}</div>`;
}

// A return line over time, with a rule at zero. Points are [ts, return].
export function spark(points, label) {
  if (points.length < 2) return `<span class="muted">–</span>`;
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const x0 = Math.min(...xs), w = Math.max(...xs) - x0 || 1, top = Math.max(0, ...ys), h = top - Math.min(0, ...ys) || 1;
  const y = (v) => (2 + (top - v) / h * 24).toFixed(1);
  return `<svg class="spark ${signCls(ys.at(-1))}" viewBox="0 0 100 28" preserveAspectRatio="none" role="img" aria-label="${esc(label)}">
    <path class="zero" d="M0 ${y(0)}H100"/><path d="M${points.map(([t, v]) => `${((t - x0) / w * 100).toFixed(1)} ${y(v)}`).join("L")}"/></svg>`;
}

export function gatesCell(e) {
  if (!e.gates) return `<span class="muted">${e.error ? "could not run" : "not evaluated"}</span>`;
  const failed = e.gates?.failed || [], total = e.gates?.checks?.length || 9;
  if (!failed.length) return `<span class="passed-text">${gateCount(total, 0)}</span>`;
  const chips = (names) => `<div class="chips">${names.map((f) => `<span class="gchip">${esc(gateLabel(f))}</span>`).join("")}</div>`;
  const rest = failed.slice(2);
  return `<span class="gate-count">${gateCount(total, failed.length)}</span>${chips(failed.slice(0, 2))}
    ${rest.length ? `<details class="gate-more"><summary>${rest.length} more missed ${rest.length === 1 ? "gate" : "gates"}</summary>${chips(rest)}</details>` : ""}`;
}
// Experiment statuses in plain words. "failed" means it missed a gate, not that the code broke.
export const EXP_STATUS = { failed: "Missed gates", passed: "Passed gates", running: "Running", error: "Could not run", interrupted: "Interrupted" };
export const expStatus = (st) => `<span class="status plain ${esc(st)}">${esc(EXP_STATUS[st] || st)}</span>`;

export function metricsTable(cols, { cagr = false } = {}) {
  const rows = [["Net return", "total_return", pct], ["CAGR", "cagr", pct], ["Sharpe", "sharpe", (x) => num(x)], ["Max drawdown", "max_drawdown", pct],
    ["Ann. volatility", "ann_vol", (x) => pct(x, 1, false)], ["Trades", "n_trades", (x) => x ?? "–"], ["Win rate", "win_rate", (x) => pct(x, 0, false)],
    ["Exposure", "exposure", (x) => pct(x, 0, false)], ["Cost drag", "cost_drag", (x) => pct(x, 2, false)]];
  return `<div class="metrics-scroll"><div class="tbl-scroll" tabindex="0" role="region" aria-label="Scrollable results table"><table class="tbl metrics-tbl"><thead><tr><th scope="col">Metric</th>${cols.map(([l]) => `<th scope="col" class="r">${esc(l)}</th>`).join("")}</tr></thead><tbody>
    ${rows.filter(([, k]) => cagr || k !== "cagr").map(([l, k, f]) => `<tr><th scope="row">${l}</th>${cols.map(([, m, w]) => `<td class="r num">${m && (k !== "cagr" || showAnnualizedReturn(w)) ? f(m[k]) : "–"}</td>`).join("")}</tr>`).join("")}</tbody></table></div></div>`;
}
