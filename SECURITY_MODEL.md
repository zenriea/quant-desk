# QuantDesk threat model (zenriea/quant-desk)

## System overview and trust boundaries
QuantDesk is a single-tenant, paper-trading quant research desk. **Your deployment:** a public Railway URL, with `railway.json` running `python -m quantdesk.run_all`: API and worker in one container, running as root (`RAILWAY_RUN_UID=0`), state in SQLite on a `/data` volume. Railway terminates TLS and proxies to uvicorn. The image sets `QD_SANDBOX_MODE=disabled`, so only DSL strategies run. **(user)**

Trust boundaries:
1. Internet → Railway ingress → FastAPI (`quantdesk/api/app.py`). Anonymous users get the viewer role because `QD_PUBLIC_VIEW=1` **(user)**.
2. Viewer → operator role split (`require_auth` / `require_operator` / `require_write`).
3. App → outbound providers: LLM APIs (`quantdesk/agent/llm.py`), Alpaca and Coinbase market data (`quantdesk/marketdata/`). LLM responses are trusted by the owner **(user)**.
4. App → model-written Python sandbox (`quantdesk/research/sandbox*.py`). This boundary is **disabled** in this deployment **(user)**.

Infrastructure is described in-repo only: `Dockerfile`, `railway.json`, `docker-compose.yml`, `deploy/Caddyfile`, `deploy/*.service`. The Compose/Caddy/systemd paths are alternative deployments that you do not currently use.

## Components
| Name | Code |
|---|---|
| Web API & auth | `quantdesk/api/app.py`, `quantdesk/config.py` (auth, origin, proxy settings) |
| Web client | `web/app.js`, `web/ui-model.mjs`, `web/index.html` |
| AI analyst | `quantdesk/agent/` (LLM routing, research loop, QA, review, journal) |
| Research engine | `quantdesk/research/` (DSL, backtest, gates, experiments, sandbox) |
| Trading & ledger | `quantdesk/trading/`, `quantdesk/settings.py`, `quantdesk/db.py`, `quantdesk/worker.py` |
| Market data | `quantdesk/marketdata/` |
| Deployment | `Dockerfile`, `railway.json`, `docker-compose.yml`, `deploy/`, `quantdesk/run_all.py`, `.github/workflows/` |

## Entry points and who can reach them
- **Anyone on the internet (viewer via public view):** GET `/api/state`, `/api/equity`, `/api/journal`, `/api/stream` (SSE), `/api/experiments[/{id}]`, `/api/strategies[/{id}][/replay]`, `/api/orders[/{id}]`, `/api/fills`, `/api/candles`, `/api/universe`, `/api/session`, `/api/health`, `/static/*`, `/`; POST `/api/login`.
- **Operator only (`require_operator`):** `/api/llm_calls[/{id}]`, `/api/system`, `/api/questions`.
- **Operator writes (`require_write`: operator + `X-QD: 1` + Origin check):** `/api/ask[/stream]` (paid LLM calls), `/api/control/{action}`, `/api/strategies/{sid}/retire`, `/api/gate-presets/{name}`, `/api/settings[/{group}]`, `/api/logout`.
- **Worker (no inbound surface):** scheduled research, LLM calls, market-data polling, paper execution.

## Assets and sensitivity
1. **LLM and Alpaca API keys, and the LLM spending budget**: the most important assets **(user)**. Keys live in env vars (`QD_LLM_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `NVIDIA_API_KEY`, `GEMINI_API_KEY`, `ALPACA_API_*`). The budget is enforced in `agent/llm.py` (`budget_status`) and capped by `ceiling_monthly_llm_usd`.
2. Operator credential and session tokens (`QD_ADMIN_PASSWORD`, `web_sessions` with HMAC-digested tokens).
3. Integrity of settings, risk limits, the paper ledger and the research record (inferred; not named by the user as a top priority).
4. Strategies, journal, positions and research are **intentionally public** under public view. Exposing them to viewers is not a finding by itself.

## Attacker profiles that matter
- **Anonymous internet user with the viewer role.** This is the primary attacker, because public view is on **(user)**. Goals: escalate to operator, read keys or operator-only data, spend the LLM budget, exhaust the single container.
- **Password guesser** against `/api/login`.
- **Cross-site attacker** targeting a signed-in operator's browser (CSRF, XSS).
- *Lower priority:* a malicious or prompt-injected LLM response **(user: LLM providers are trusted)**, and sandbox escape (Python strategies are disabled **(user)**).

## Existing controls
- Roles come from server-side session rows. Tokens are 64-hex values, stored as HMAC-SHA256 with `QD_SESSION_SECRET`, with a 12h TTL. Logout revokes the session. Cookies are HttpOnly, SameSite=Strict, and Secure when `QD_COOKIE_SECURE=1`.
- Passwords: at least 12 characters; published example values are rejected; viewer and operator passwords must differ. Comparison is constant-time (`hmac.compare_digest` of SHA-256 digests).
- Login rate limit: 5 attempts per minute per `_client_ip`, plus a 1s delay on failure. This state is in memory.
- CSRF: `X-QD: 1` header plus an Origin check against `QD_PUBLIC_ORIGIN` or `base_url`.
- Headers: CSP `script-src 'self'`, `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, and `no-store` on `/api/`.
- Settings are written only via `settings.operator_update` and clamped to ceilings in `config.py`. A test enforces that no agent code calls the writer.
- The DSL is parsed with `ast` (mode=eval) and run by its own interpreter: no `eval`, numeric constants only, whitelisted functions, depth ≤ 40, length ≤ 1000, windows ≤ 4000.
- Without `QD_ADMIN_PASSWORD`, only loopback clients are served, and the app refuses to bind beyond loopback.

## Security invariants
- **Authorization / access control (CWE-862, CWE-285, CWE-639).** Every `/api/*` route declares exactly one of `require_auth` (viewer-readable), `require_operator` (operator reads), or `require_write` (operator mutations). Only `/api/login`, `/api/session` and `/api/health` are open. No GET route changes state. Operator-only data (audit log, `llm_calls` request/response bodies, settings, jobs, questions) is returned only behind `require_operator`. Viewer read models such as `_state`, `experiment` and `_strategy_model` must not embed it. In particular, `llm_calls`, `audit_log` and prompts must not leak through the experiment, decision or journal `details` JSON.
- **Authentication and session management (CWE-287, CWE-307, CWE-384).** Session tokens come only from `secrets.token_hex(32)` and are looked up by HMAC digest with an expiry check. Login rotates the previous token. On Railway, `QD_TRUSTED_PROXIES` is empty, so `_client_ip` is the ingress address and the login rate limit is shared by all clients (documented accepted trade-off). Setting `QD_TRUSTED_PROXIES=*` or a 0-prefix network is refused by `_trusted_proxies`. Any code path that trusts `X-Forwarded-For` without that allowlist breaks the rate limit and the loopback-only check in `require_auth`. `QD_SESSION_SECRET` may be empty; tokens then hash with an empty key (gap: acceptable only because the tokens are random).
- **CSRF (CWE-352).** State-changing routes go through `require_write`, which calls `_require_csrf` (the `X-QD` header plus `_require_same_origin`). `/api/login` checks the origin only. A missing `Origin` header is allowed, so the X-QD header and SameSite=Strict carry the defence. On Railway, `QD_PUBLIC_ORIGIN` must be set, or `base_url` (http behind the proxy) mismatches the browser's origin.
- **XSS (CWE-79).** `web/app.js` builds HTML with template strings and `innerHTML` (about 40 sites). Every value from the API (journal text, hypothesis titles, LLM-written theses and rationales, error messages, symbols) must pass through `esc()` or `rich()`. Raw interpolation is acceptable only for numbers, constants and IDs from integer columns. The CSP (`script-src 'self'`, no `unsafe-inline` scripts) is the backstop. Weakening it, or adding an inline-handler or `javascript:` href path, breaks it.
- **SQL injection (CWE-89).** All queries use `db.q` / `db.q1` / `db.ex` with `?` parameters. The f-string SQL that exists (`app.py` counts, `research_loop.py` `valid_types` table names, `qa.py` placeholder lists, `store.py` `int(limit)`) interpolates only constants, allowlisted table names, placeholder strings or ints. User or LLM text must never reach an f-string SQL fragment.
- **Code injection / DSL (CWE-94, CWE-95).** Strategy logic is DSL only: `research/dsl.py` `validate` → `evaluate`, never `eval`/`exec`. The only `exec` is in `sandbox_child.py`, which is unreachable while `QD_SANDBOX_MODE=disabled`. If the sandbox is ever enabled on Railway (root UID), `local` mode drops to `nobody` only with a network namespace (`local_available`).
- **Secrets exposure (CWE-200, CWE-209, CWE-532).** API keys are read only in `config.py` and sent only as `Authorization` headers or SDK keys in `agent/llm.py` and `marketdata/alpaca.py`. Exception text from providers is written into viewer-visible places: journal entries in `research_loop.py`, `experiments.error`, the `review.py` journal, and `qa.py` "unknowns". It must never contain request headers, keys or full URLs with credentials. Gap to verify: `requests`/SDK error strings and `HTTP {status} from {url}: {body}` in `marketdata/http.py` flow into the journal.
- **SSRF / egress (CWE-918).** Outbound URLs are fixed by the operator (`QD_LLM_BASE_URL`, helper providers, Alpaca/Coinbase hosts). Viewer input such as the `/api/candles` `symbol` must never select an outbound host or path. `symbol` is only used in local store lookups.
- **Resource exhaustion (CWE-400, CWE-770).** Everything runs in one Railway container, so the API must not let anonymous requests run unbounded work. Every viewer list endpoint has a `Query(le=...)` cap. `/api/strategies/{sid}/replay` (shadow backtest) and `/api/stream` (a 2s polling loop per connection) are the heaviest viewer-reachable paths. Paid LLM calls (`/api/ask`) are operator-only and budget-checked.
- **Path traversal (CWE-22).** Static files are served only through `StaticFiles(directory=web)` and `FileResponse(WEB / "index.html")`. No route takes a filesystem path from the request.

## Out of scope / accepted risk
- Nothing is excluded; everything is in scope **(user)**.
- Exposure of strategies, journal, positions and research to the public is intended **(user: public view on)**.
- A shared login rate limit behind the Railway ingress is a documented trade-off (README).

## Open questions
- Is `QD_PUBLIC_ORIGIN` set on the Railway service? Without it, operator writes fail the origin check.
- Is `QD_SESSION_SECRET` set on Railway?
- Should the shared-ingress login rate limit (anyone can lock the operator out for a minute) count as accepted?
