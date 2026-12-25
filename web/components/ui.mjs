// Marks, toasts, confirmations and other pieces that pages share.
import { gateCount, gateLabel, showAnnualizedReturn } from "../ui-model.mjs";
import { $ } from "../core/state.mjs";
import { plural, t } from "../core/i18n.mjs";
import { esc, num, pct, signCls } from "../core/format.mjs";

// Drawn marks in the rail's stroke style, never text glyphs.
const svgMark = (d, cls = "") => `<svg class="mark-svg ${cls}" viewBox="0 0 16 16" aria-hidden="true"><path d="${d}"/></svg>`;
export const MARK = { up: svgMark("M8 3.5 13 11H3z", "fill"), down: svgMark("M8 12.5 3 5h10z", "fill"), pass: svgMark("m3.5 8.5 3 3 6-7"), fail: svgMark("m4.5 4.5 7 7m0-7-7 7") };
export const arrow = (v) => (v > 0 ? MARK.up : v < 0 ? MARK.down : "");

// What just opened slides in. Short, and only opacity and transform, so it never holds up the page.
export function enter(el) {
  el.classList.remove("enter"); void el.offsetWidth;  // starts it again for a part that stays, such as the records
  el.classList.add("enter");
}
// A row of choices with one of them on. The page listens for clicks on [data-<name>]. Options are [key, text, count?].
export const segments = (name, label, options, current) => `<div class="seg" role="group" aria-label="${esc(label)}">${options.map(([key, text, n]) =>
  `<button type="button" data-${name}="${esc(key)}" aria-pressed="${key === current}">${esc(text)}${n == null ? "" : ` <span class="seg-n">${n}</span>`}</button>`).join("")}</div>`;
// The rest of a long list. The page listens for [data-more="<name>"] and draws `step` more rows.
export const moreButton = (name, shown, total, step) => shown >= total ? "" :
  `<button type="button" class="btn small more" data-more="${esc(name)}">${t("Show {n} more", { n: Math.min(step, total - shown) })} <span class="muted">${t("{shown} of {total}", { shown, total })}</span></button>`;
// Waiting, nothing there, failed and not set up are four different things and never look the same.
// A failure always offers another try: `retry` is the value of the [data-retry] button the page listens for.
export function stateBox(kind, title, detail = "", retry = "") {
  if (kind === "loading") return `<div class="state-box loading" role="status"><span class="sr-only">${esc(title)}</span><i class="skeleton"></i><i class="skeleton"></i><i class="skeleton short"></i></div>`;
  return `<div class="state-box ${kind}"${kind === "error" ? ' role="alert"' : ""}><b>${esc(title)}</b>${detail ? `<p>${esc(detail)}</p>` : ""}${
    retry ? `<button type="button" class="btn small" data-retry="${esc(retry)}">${t("Try again")}</button>` : ""}</div>`;
}

// Toasts stack in one live region; errors and results stay longer than confirmations.
// The caller states the tone; errors go through fail() so a success message is never painted red.
export function toast(msg, opts = {}) {
  const tone = opts.tone || "info";
  let stack = $("#toasts");
  if (!stack) { stack = document.createElement("div"); stack.id = "toasts"; stack.className = "toast-stack"; stack.setAttribute("aria-live", "polite"); document.body.appendChild(stack); }
  if (opts.key) stack.querySelectorAll(`.toast[data-key="${opts.key}"]`).forEach((old) => old.remove());
  const box = document.createElement("div"); box.className = `toast ${tone}`;
  if (opts.key) box.dataset.key = opts.key;
  if (tone === "bad") box.setAttribute("role", "alert");
  box.innerHTML = `<span class="toast-dot" aria-hidden="true"></span><div class="toast-text"><b></b>${opts.detail ? "<small></small>" : ""}</div><button class="toast-x" aria-label="${t("Dismiss")}">${MARK.fail}</button>`;
  box.querySelector("b").textContent = msg;
  if (opts.detail) box.querySelector("small").textContent = opts.detail;
  if (opts.exp) { box.classList.add("clickable"); box.dataset.exp = opts.exp; }
  const remove = () => { box.classList.add("out"); setTimeout(() => box.remove(), 200); };
  box.querySelector(".toast-x").onclick = (e) => { e.stopPropagation(); remove(); };
  stack.appendChild(box);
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
      <div class="confirm-actions"><button class="btn" value="cancel">${t("Cancel")}</button><button class="btn ${tone === "danger" ? "danger solid" : "primary"}" value="ok"></button></div></form>`;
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
    <path class="zero" d="M0 ${y(0)}H100"/><path d="M${points.map(([ts, v]) => `${((ts - x0) / w * 100).toFixed(1)} ${y(v)}`).join("L")}"/></svg>`;
}

// Two lines: how many gates it passed, and the names of the first two it missed. The record names them all.
export function gatesCell(e) {
  if (!e.gates?.n_checks && !e.gates?.failed.length) return `<span class="muted">${e.error ? t("could not run") : t("not evaluated")}</span>`;
  const { failed, n_checks: total } = e.gates, names = (list) => esc(list.map(gateLabel).join(", ")), rest = failed.slice(2);
  return `${total ? `<span class="${failed.length ? "gate-count" : "passed-text"}">${gateCount(total, failed.length)}</span>` : ""}${failed.length ? `<div class="muted cell-sub">${names(failed.slice(0, 2))}${
    rest.length ? ` <span title="${names(rest)}"><span aria-hidden="true">+${rest.length}</span><span class="sr-only">${plural(rest.length, "1 more missed gate", "{n} more missed gates")}</span></span>` : ""}</div>` : ""}`;
}
// Experiment statuses in plain words. "failed" means it missed a gate, not that the code broke.
export const EXP_STATUS = { failed: t("Missed gates"), passed: t("Passed gates"), running: t("Running"), error: t("Could not run"), interrupted: t("Interrupted") };
export const expStatus = (st) => `<span class="status plain ${esc(st)}">${esc(EXP_STATUS[st] || st)}</span>`;

// The few figures that matter most, in one row: [name, value, note]. All three are HTML; the note may be left out.
export const figures = (items, cls = "") => `<dl class="figures ${cls}">${items.filter(Boolean).map(([name, value, note]) =>
  `<div><dt>${name}</dt><dd class="num">${value}</dd>${note ? `<dd class="note">${note}</dd>` : ""}</div>`).join("")}</dl>`;

export function metricsTable(cols, { cagr = false } = {}) {
  const rows = [[t("Net return"), "total_return", pct], [t("CAGR"), "cagr", pct], [t("Sharpe"), "sharpe", (x) => num(x)], [t("Max drawdown"), "max_drawdown", pct],
    [t("Ann. volatility"), "ann_vol", (x) => pct(x, 1, false)], [t("Trades"), "n_trades", (x) => x ?? "–"], [t("Win rate"), "win_rate", (x) => pct(x, 0, false)],
    [t("Exposure"), "exposure", (x) => pct(x, 0, false)], [t("Cost drag"), "cost_drag", (x) => pct(x, 2, false)]];
  return `<div class="metrics-scroll"><div class="tbl-scroll" tabindex="0" role="region" aria-label="${t("Scrollable results table")}"><table class="tbl dense metrics-tbl"><thead><tr><th scope="col">${t("Metric")}</th>${cols.map(([l]) => `<th scope="col" class="r">${esc(l)}</th>`).join("")}</tr></thead><tbody>
    ${rows.filter(([, k]) => cagr || k !== "cagr").map(([l, k, f]) => `<tr><th scope="row">${l}</th>${cols.map(([, m, w]) => `<td class="r num">${m && (k !== "cagr" || showAnnualizedReturn(w)) ? f(m[k]) : "–"}</td>`).join("")}</tr>`).join("")}</tbody></table></div></div>`;
}
