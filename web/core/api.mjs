// Requests to the desk.
import { showLogin } from "../pages/login.mjs";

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
export async function api(path, opts = {}) {
  const init = { credentials: "same-origin", headers: {} };
  if (opts.body !== undefined) {
    init.method = "POST"; init.headers["Content-Type"] = "application/json"; init.headers["X-QD"] = "1";
    init.body = JSON.stringify(opts.body);
  } else if (opts.method) { init.method = opts.method; init.headers["X-QD"] = "1"; }
  const waiting = init.method ? undefined : early.get(path);
  if (waiting) early.delete(path);
  const r = await (waiting || fetch(path, init));
  if (r.status === 401 && path !== "/api/login") { showLogin(); throw new Error("login required"); }
  if (!r.ok) {
    let m = r.statusText;
    try { const d = (await r.json()).detail; m = Array.isArray(d) ? d.map((x) => x.msg).join("; ") : d || m; } catch {}
    throw new Error(m);
  }
  return r.json();
}
