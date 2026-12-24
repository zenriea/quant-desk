// What the page knows, shared by every module.
export const $ = (s, el = document) => el.querySelector(s);
// Viewers (read-only share) see results, never controls, prompts or limits.
export const isOperator = () => state.role !== "viewer";
export const state = { s: null, research: null, journal: [], events: [], oldest: {}, paged: 0, search: { query: "", kinds: "", rows: [] }, lastId: 0, filter: new Set(["decisions"]), tab: "research", charts: {}, symbol: null, es: null,
  timers: [], booting: false, role: "operator", researchSort: { key: "id", dir: -1 }, researchRows: null, tabVersion: 0, lastRefresh: null, equityRows: [], equityRange: "all", equityDecimals: 0, showBtc: false, tabKey: null };
try { state.showBtc = localStorage.getItem("qd-show-btc") === "1"; } catch {}
