// Requests to the desk.
import { showLogin } from "../pages/login.mjs";
import { known, t } from "./i18n.mjs";

// Answers asked for before the code that needs them is ready. Each is used once; a new sign-in check replaces them all.
const early = new Map();
export function askEarly(paths) {
  early.clear();
  for (const path of paths) {
    const answer = fetch(path);
    answer.catch(() => {});  // whoever uses the answer reports the failure
    early.set(path, answer);
  }
}
const READ_LIMIT_MS = 30000;
export async function api(path, opts = {}) {
  const init = { credentials: "same-origin", headers: {} };
  if (opts.body !== undefined) {
    init.method = "POST"; init.headers["Content-Type"] = "application/json"; init.headers["X-QD"] = "1";
    init.body = JSON.stringify(opts.body);
  } else if (opts.method) { init.method = opts.method; init.headers["X-QD"] = "1"; }
  const waiting = init.method ? undefined : early.get(path);
  if (waiting) early.delete(path);
  // A question can keep the AI busy for minutes, so only reads are given up on.
  if (!init.method) init.signal = AbortSignal.timeout(READ_LIMIT_MS);
  const r = await (waiting || fetch(path, init)).catch((err) => { throw new Error(err.name === "TimeoutError" ? t("The desk did not answer in time") : t("The desk cannot be reached")); });
  if (r.status === 401 && path !== "/api/login") { showLogin(); throw new Error("login required"); }
  if (!r.ok) {
    let m = r.statusText || t("The desk answered with error {code}", { code: r.status });
    try { const d = (await r.json()).detail; m = Array.isArray(d) ? d.map((x) => x.msg).join("; ") : d || m; } catch {}
    throw new Error(known(m));
  }
  return r.json();
}
