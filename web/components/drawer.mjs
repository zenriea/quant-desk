// The record drawer: one at a time, with its own address and Back behaviour.
import { $, state } from "../core/state.mjs";
import { esc } from "../core/format.mjs";
import { t } from "../core/i18n.mjs";
import { api } from "../core/api.mjs";

export let closeDrawer = null, drawerRequest = 0, drawerOrigin = null;
export const recordRoute = /^#(experiment|strategy|order|llm|compare|replay)-(\d+)(?:-(\d+))?$/;
export function dismissDrawer(options) { drawerRequest++; closeDrawer?.(options); }  // also drops a record that is still loading
export async function drawerRecord(path, ...more) {
  const request = ++drawerRequest, hash = location.hash;
  try {
    const record = more.length ? await Promise.all([path, ...more].map((p) => api(p))) : await api(path);
    return request === drawerRequest && hash === location.hash && !$("#app").classList.contains("hidden") ? record : null;
  } catch (err) {
    if (request === drawerRequest && hash === location.hash) throw err;
    return null;
  }
}
export function drawer(title, html, hash) {
  const replacing = Boolean(closeDrawer);
  const previousHash = replacing ? drawerOrigin : recordRoute.test(location.hash) || location.hash === "#chats" ? null : location.hash;
  if (closeDrawer) closeDrawer({ keepHash: true });
  const previousFocus = document.activeElement;
  drawerOrigin = previousHash;
  $("#drawer-root").innerHTML = `<div class="drawer-bg"></div><div class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title"><div class="drawer-h"><h2 id="drawer-title">${esc(title)}</h2>
    <button class="btn small" id="drawer-close">${t("Close")}</button></div><div class="drawer-scroll"><div class="drawer-b">${html}</div></div><div class="drawer-edge" aria-hidden="true"></div></div>`;
  // One history entry per open drawer. Switching records inside it keeps Back
  // pointed at the original workspace. A direct bookmark has no such entry.
  if (location.hash !== hash) {
    if (replacing) history.replaceState(history.state, "", hash);
    else history.pushState({ qdDrawerFrom: previousHash }, "", hash);
  }
  const panel = $(".drawer"), scroller = $(".drawer-scroll", panel), body = $(".drawer-b", panel);
  const tableEdges = [...panel.querySelectorAll(".metrics-scroll")].map((frame) => {
    const scroll = $(".tbl-scroll", frame);
    const update = () => {
      frame.classList.toggle("more-left", scroll.scrollLeft > 4);
      frame.classList.toggle("more-right", scroll.scrollLeft + scroll.clientWidth < scroll.scrollWidth - 4);
    };
    scroll.addEventListener("scroll", update, { passive: true });
    return update;
  });
  const updateEdge = () => {
    panel.classList.toggle("more-below", scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 4);
    tableEdges.forEach((update) => update());
  };
  const size = new ResizeObserver(updateEdge);
  size.observe(scroller); size.observe(body);
  scroller.addEventListener("scroll", updateEdge, { passive: true });
  let goingBack = false;
  const close = ({ keepHash = false, restoreFocus = true } = {}) => {
    drawerRequest++;
    if (!keepHash && typeof history.state?.qdDrawerFrom === "string" && location.hash === hash) {
      if (!goingBack) { goingBack = true; history.back(); }
      return; // hashchange closes the drawer after Back (or Escape/Close).
    }
    if (!keepHash) history.replaceState(null, "", previousHash || location.pathname + location.search);
    if (state.charts.exp) { state.charts.exp.chart.remove(); state.charts.exp = null; }
    size.disconnect();
    document.removeEventListener("keydown", onKey);
    $("#drawer-root").innerHTML = ""; $("#app").inert = false; closeDrawer = null; drawerOrigin = null;
    if (restoreFocus) (previousFocus?.isConnected && previousFocus !== document.body ? previousFocus : $("#overview")).focus({ preventScroll: true });
  };
  const onKey = (ev) => {
    if (document.querySelector("dialog[open]")) return;  // a confirmation on top owns the keyboard
    if (ev.key === "Escape") close();
    if (ev.key === "Tab") {
      const items = [...panel.querySelectorAll("button,a[href],input,select,summary,[tabindex='0']")]
        .filter((el) => !el.disabled && el.getClientRects().length && !el.closest("details:not([open]) :not(summary)"));
      const first = items[0], last = items[items.length - 1];
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last?.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first?.focus(); }
    }
  };
  closeDrawer = close;
  $("#app").inert = true;
  $("#drawer-close").onclick = () => close(); $(".drawer-bg").onclick = () => close();
  document.addEventListener("keydown", onKey); $("#drawer-close").focus();
}
