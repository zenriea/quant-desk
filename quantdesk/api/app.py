"""HTTP API + static UI. Run with python -m quantdesk.api.app.

Security
  * Password login -> opaque, revocable session cookie (HttpOnly, SameSite=Strict,
    Secure when QD_COOKIE_SECURE=1). Without QD_ADMIN_PASSWORD only loopback clients are
    served.
  * State-changing requests must carry header ``X-QD: 1`` (blocks cross-site forms).
  * Optional QD_VIEWER_PASSWORD signs in a read-only viewer: results only, no controls,
    limits, audit log or model prompts.
  * QD_PUBLIC_VIEW=1 gives that same read-only view to anyone without a session.
  * Login attempts are rate limited. Secrets never leave the server.
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import secrets
import time
from collections import defaultdict
from datetime import date
from pathlib import Path
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from .. import alerts, clock, db, settings, timemachine, venues
from ..agent import journal
from ..agent.llm import budget_status, llm_status
from ..config import DEFAULT_SETTINGS, GATE_PRESETS, SETTING_BOUNDS, load_config
from ..marketdata import store
from ..research.sandbox import isolation_report
from ..trading import corporate, idle_cash, ledger, live, mtm, oms, risk

log = logging.getLogger(__name__)

WEB = Path(__file__).resolve().parents[2] / "web"
SESSION_TTL = 12 * 3600
cfg = load_config()
cfg.check_api_bind()
db.init(cfg.db_path)

app = FastAPI(title="QuantDesk", docs_url=None, redoc_url=None, openapi_url=None)
_attempts: dict[str, list[float]] = defaultdict(list)


# ------------------------------------------------------------------ auth
OPERATOR, VIEWER = "operator", "viewer"


def _session_digest(token: str | None) -> str | None:
    if not token or len(token) != 64 or any(c not in "0123456789abcdef" for c in token):
        return None
    return hmac.new(cfg.session_secret.encode(), token.encode("ascii"), hashlib.sha256).hexdigest()


def _role(token: str | None) -> str | None:
    digest = _session_digest(token)
    if digest is None:
        return None
    row = db.q1("SELECT role FROM web_sessions WHERE token_digest=? AND expires_at>?", (digest, time.time()))
    return row["role"] if row else None


def _start_session(role: str, ip: str, previous: str | None) -> str:
    token = secrets.token_hex(32)
    now = time.time()
    with db.tx() as conn:
        conn.execute("DELETE FROM web_sessions WHERE expires_at<=?", (now,))
        conn.execute("DELETE FROM web_sessions WHERE token_digest=?", (_session_digest(previous),))
        conn.execute("INSERT INTO web_sessions(token_digest, role, expires_at) VALUES(?,?,?)",
                     (_session_digest(token), role, now + SESSION_TTL))
        conn.execute("INSERT INTO audit_log(ts, actor, action, detail) VALUES(?,?,?,?)",
                     (clock.now(), role, "login", db.dumps({"ip": ip})))
    return token


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "?"


def require_auth(request: Request) -> str:
    if not cfg.admin_password:
        if (not cfg.loopback_bind or _client_ip(request) not in ("127.0.0.1", "::1", "testclient")
                or "x-forwarded-for" in request.headers or "forwarded" in request.headers
                or request.url.hostname not in ("127.0.0.1", "::1", "localhost", "testserver")):
            raise HTTPException(403, "QD_ADMIN_PASSWORD is not set: remote access disabled")
        return OPERATOR
    role = _role(request.cookies.get("qd_session"))
    if role is None:
        if cfg.public_view:
            return VIEWER
        raise HTTPException(401, "login required")
    return role


def require_operator(request: Request):
    """Reads that only the operator sees: limits, audit log, jobs and model prompts."""
    if require_auth(request) != OPERATOR:
        raise HTTPException(403, "read-only view")


def _require_csrf(request: Request):
    if request.headers.get("x-qd") != "1":
        raise HTTPException(403, "missing X-QD header")
    _require_same_origin(request)


def require_write(request: Request):
    require_operator(request)
    _require_csrf(request)


def _require_same_origin(request: Request):
    origin = request.headers.get("origin")
    expected = cfg.public_origin or str(request.base_url).rstrip("/")
    if origin and origin != expected:
        raise HTTPException(403, "cross-origin writes are not allowed")


@app.middleware("http")
async def security_headers(request: Request, call_next):
    resp = await call_next(request)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "no-referrer"
    if request.url.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    elif request.url.path == "/" or request.url.path.endswith((".js", ".mjs", ".css")):  # revalidate, so all modules come from one release
        resp.headers["Cache-Control"] = "no-cache"
    resp.headers["Content-Security-Policy"] = (
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
        "font-src 'self'; script-src 'self'; connect-src 'self'")
    return resp


class LoginBody(BaseModel):
    password: str = Field(max_length=1024, strict=True)


class AskBody(BaseModel):
    question: str = Field(min_length=1, max_length=1000, strict=True)


class SummaryBody(BaseModel):
    lang: Literal["en", "tr"]


class IdeaBody(BaseModel):
    venue: Literal["NASDAQ", "CRYPTO"]
    text: str = Field(min_length=10, max_length=1000, strict=True)


class NoteBody(BaseModel):
    note: str = Field("", max_length=4000, strict=True)
    setup: str = Field("", max_length=60, strict=True)
    tags: list[Annotated[str, Field(max_length=30, strict=True)]] = Field([], max_length=12)
    mistakes: list[Annotated[str, Field(max_length=60, strict=True)]] = Field([], max_length=12)
    emotion: Literal["calm", "confident", "unsure", "anxious", "fomo", "greedy", "frustrated"] | None = None
    followed_plan: bool | None = Field(None, strict=True)


class NewNoteBody(NoteBody):
    fill_id: int | None = Field(None, ge=1, strict=True)
    day: date | None = None


class EditNoteBody(NoteBody):
    updated_at: float


@app.post("/api/login")
async def login(body: LoginBody, request: Request, response: Response):
    _require_same_origin(request)
    ip = _client_ip(request)
    now = time.time()
    _attempts[ip] = [t for t in _attempts[ip] if now - t < 60]
    if len(_attempts[ip]) >= 5:
        raise HTTPException(429, "too many attempts; wait a minute")
    _attempts[ip].append(now)
    pw = body.password
    if not cfg.admin_password:
        raise HTTPException(400, "no password configured; local access only")
    digest = hashlib.sha256(pw.encode()).digest()
    is_operator = hmac.compare_digest(digest, hashlib.sha256(cfg.admin_password.encode()).digest())
    # both comparisons always run, so timing does not reveal which password matched
    is_viewer = bool(cfg.viewer_password) & hmac.compare_digest(digest, hashlib.sha256(cfg.viewer_password.encode()).digest())
    if not (is_operator or is_viewer):
        await asyncio.sleep(1.0)
        raise HTTPException(401, "wrong password")
    role = OPERATOR if is_operator else VIEWER
    token = await run_in_threadpool(_start_session, role, ip, request.cookies.get("qd_session"))
    response.set_cookie("qd_session", token, max_age=SESSION_TTL, httponly=True,
                        samesite="strict", secure=cfg.cookie_secure, path="/")
    return {"ok": True, "role": role}


@app.post("/api/logout", dependencies=[Depends(require_auth), Depends(_require_csrf)])
def logout(request: Request, response: Response):
    if cfg.admin_password:
        db.ex("DELETE FROM web_sessions WHERE token_digest=?", (_session_digest(request.cookies.get("qd_session")),))
    response.delete_cookie("qd_session", path="/", httponly=True, samesite="strict", secure=cfg.cookie_secure)
    return {"ok": True}


@app.get("/api/session")
def session(request: Request):
    try:
        role = require_auth(request)
    except HTTPException:
        return {"authenticated": False, "password_required": bool(cfg.admin_password)}
    anonymous = bool(cfg.admin_password) and _role(request.cookies.get("qd_session")) is None
    return {"authenticated": True, "password_required": bool(cfg.admin_password), "role": role,
            "anonymous": anonymous, "public_view": cfg.public_view}


@app.get("/api/health")
async def health():
    r = db.q1("SELECT heartbeat_at FROM worker_lock WHERE id=1")
    age = clock.now() - r["heartbeat_at"] if r else None
    ok = age is not None and age < 60
    return JSONResponse({"ok": ok, "worker_heartbeat_age_sec": age}, status_code=200 if ok else 503)


# ------------------------------------------------------------------ read models
def _state() -> dict:
    from .. import offsite
    from ..trading.autopsy import sizing
    now = clock.now()
    eb = ledger.equity_breakdown()
    # The ledger flags missing marks but uses zero internally. Never publish that partial sum as a valuation.
    positions = ledger.sleeve_positions()
    priced = not eb["unpriced"] and eb["positions"].keys() == {p["symbol"] for p in positions}
    init = float(db.get_meta("initial_capital") or cfg.initial_capital)
    snap = db.q1("SELECT * FROM equity_snapshots ORDER BY ts DESC LIMIT 1")
    first = db.q1("SELECT * FROM equity_snapshots ORDER BY ts ASC LIMIT 1")
    peak, _ = risk.peak_and_day_start(now, eb["equity"])
    fees = db.q1("SELECT COALESCE(SUM(fee),0) f FROM fills")["f"]
    pos_rows = []
    for p in positions:
        # Use the same mark as the account total, even if a quote arrives during this request.
        mark = eb["positions"].get(p["symbol"])
        if mark is None:  # the position just opened, so the total doesn't include it yet
            px, as_of, basis = store.mark_price(p["symbol"])
        else:
            px = None if p["symbol"] in eb["unpriced"] else mark["mark"]
            as_of, basis = mark["as_of"], mark["basis"]
        st = db.q1("SELECT * FROM strategies WHERE id=?", (p["strategy_id"],))
        idle = p["strategy_id"] == ledger.OPERATOR_SLEEVE
        entry_order = db.q1("SELECT * FROM orders WHERE strategy_id IS ? AND symbol=? AND side IN ('buy','short') "
                            "AND filled_qty>0 ORDER BY id DESC LIMIT 1", (p["strategy_id"] or None, p["symbol"]))
        spec = db.loads(st["spec"], {}) if st else {}
        sign = -1 if p["qty"] < 0 else 1  # a short gains when the price falls
        exits = ["Sold when strategies are given the money, or when you lower the share in Limits."] if idle else []
        if spec.get("exit"):
            exits.append(f"Rule: {spec['exit']} {spec.get('fixed_params') or ''}".strip())
        if spec.get("stop_loss_pct"):
            exits.append(f"Stop-loss {-sign * spec['stop_loss_pct']:+.0%} on a bar close (from ${p['avg_cost']:,.2f}: "
                         f"${p['avg_cost'] * (1 - sign * spec['stop_loss_pct']):,.2f})")
        if spec.get("take_profit_pct"):
            exits.append(f"Take-profit {sign * spec['take_profit_pct']:+.0%}")
        if spec.get("max_hold_bars"):
            exits.append(f"Time stop after {spec['max_hold_bars']} bars")
        if spec.get("rank_by"):
            exits.append(f"Rotated out if it drops out of the top {spec.get('top_k')} by {spec['rank_by']}")
        if spec.get("direction") == "pair":
            exits.append("Closes together with the other half of the pair")
        val = p["qty"] * px if px is not None else None
        pos_rows.append({
            "strategy_id": p["strategy_id"], "strategy": f"{st['name']} v{st['version']}" if st else "Idle cash" if idle else "-", "idle": idle,
            "probe": bool(st["probe"]) if st else False,
            "symbol": p["symbol"], "venue": p["venue"], "qty": p["qty"], "avg_cost": p["avg_cost"], "mark": px,
            "mark_as_of": as_of, "mark_basis": basis, "value": val,
            "unrealized": p["qty"] * (px - p["avg_cost"]) if px is not None else None,
            "unrealized_pct": sign * (px / p["avg_cost"] - 1) if px is not None and p["avg_cost"] else None,
            "weight": val / eb["equity"] if priced and eb["equity"] and val is not None else None, "opened_at": p["opened_at"],
            "entry_rationale": entry_order["rationale"] if entry_order else None,
            "entry_order_id": entry_order["id"] if entry_order else None, "sizing": sizing(entry_order) if entry_order else None,
            "thesis": st["thesis"] if st else None, "exit_conditions": exits,
            "exit_plan": st["exit_plan"] if st else None,
        })
    agent_status = db.row_dict(db.q1("SELECT * FROM agent_status WHERE id=1"), ["next_actions"])
    hb = db.q1("SELECT * FROM worker_lock WHERE id=1")
    bench_name, benchmark = mtm.benchmark_names(), settings.get("benchmarks")["account"]
    bench = snap["benchmark_equity"] if snap and bench_name(snap["ts"]) == benchmark else None
    idle_account = idle_cash.status()
    if any(p["idle"] and p["mark"] is None for p in pos_rows):
        idle_account.update(value=None, pnl=None)
    llm_info = llm_status(cfg)
    return {
        "now": now,
        "mode": {"paper": True, "llm": llm_info["label"],
                 "market_data": cfg.market_data_mode, "alpaca_configured": cfg.alpaca_configured,
                 "alpaca_feed": cfg.alpaca_feed},
        "worker": {"alive": bool(hb and now - hb["heartbeat_at"] < 60),
                   "heartbeat_age": now - hb["heartbeat_at"] if hb else None,
                   "started_at": hb["started_at"] if hb else None},
        "controls": settings.get("agent") | {"daily_loss": db.get_meta(f"daily_loss_flag:{int(now // 86400)}") == "1",
                                             "drawdown_halt": db.get_meta("drawdown_halt") == "1",
                                             "system_halt": db.get_meta("system_halt") == "1",
                                             "emergency_stop_at": _float_meta("emergency_stop_at"),
                                             "emergency_cancelled": _float_meta("emergency_cancelled"),
                                             "basis_holds": sorted(corporate.basis_holds())},
        "account": {"cash": eb["cash"], **{k: eb[k] if priced else None for k in ("equity", "gross", "crypto_gross", "short")},
                    "initial": init, "pnl": eb["equity"] - init if priced else None, "return": eb["equity"] / init - 1 if priced else None,
                    "idle": idle_account, "fees_paid": fees, "peak": peak if priced else None,
                    "drawdown": (eb["equity"] - peak) / peak if priced and peak else None,
                    "exposure": eb["gross"] / eb["equity"] if priced and eb["equity"] else None,
                    # From the orders: the equity chart is sampled and can miss a short holding. Idle cash has no strategy.
                    "ever_invested": bool(db.q1("SELECT EXISTS(SELECT 1 FROM orders WHERE strategy_id IS NOT NULL AND filled_qty>0) e")["e"]),
                    "benchmark_symbol": benchmark,
                    "benchmark_equity": bench,
                    # Over the account's whole life, so only for a benchmark that was there from the start.
                    "benchmark_return": (bench / init - 1) if bench and bench_name(first["ts"]) == benchmark else None,
                    "tracking_since": first["ts"] if first else None, "unpriced": eb["unpriced"], "degraded": eb["degraded"]},
        "positions": sorted(pos_rows, key=lambda r: -abs(r["value"] or 0)),
        "agent": agent_status,
        "sessions": venues.describe_session(now),
        "data": {"problems": alerts.failing_sources(), "count": db.q1("SELECT COUNT(*) n FROM data_status")["n"]},
        "budget": budget_status(),
        "limits": settings.get("risk"),
        "pipeline": _pipeline(now), "storage": db.storage(), "backups": offsite.status(),
        "strategies": [dict(r) | {"spec": None} for r in db.q("SELECT id, name, version, venue, status, allocation, "
                                                                 "approved_allocation, created_at, probe, (SELECT MAX(f.ts) FROM fills f JOIN orders o "
                                                                 "ON o.id=f.order_id WHERE o.strategy_id=strategies.id) AS last_fill_at FROM strategies "
                                                                 "WHERE status IN ('active','incubating') ORDER BY id")],
        "beliefs": _distinct_beliefs(),
        "last_fill_ts": db.q1("SELECT MAX(ts) t FROM fills")["t"],
        "counts": {k: db.q1(f"SELECT COUNT(*) n FROM {t}")["n"] for k, t in
                   (("experiments", "experiments"), ("hypotheses", "hypotheses"), ("orders", "orders"),
                    ("fills", "fills"), ("strategies", "strategies"))},
        "open_orders": [dict(o) for o in db.q("SELECT id, strategy_id, symbol, side, qty, filled_qty, status, eligible_at, expires_at, "
                                              "reason FROM orders WHERE status IN ('intent','submitted','partially_filled') ORDER BY id")],
    }


@app.get("/api/state", dependencies=[Depends(require_auth)])
async def state():
    return await run_in_threadpool(_state)


@app.get("/api/summary")
async def get_summary(lang: Literal["en", "tr"] = "en", role: str = Depends(require_auth)):
    from ..agent import summary
    return await run_in_threadpool(summary.view, lang, role == OPERATOR)


@app.get("/api/rewind", dependencies=[Depends(require_auth)])
async def rewind(at: float = Query(allow_inf_nan=False)):
    return await run_in_threadpool(timemachine.rewind, at)


@app.get("/api/equity", dependencies=[Depends(require_auth)])
async def equity(points: int = Query(600, ge=2, le=3000)):
    def f():
        rows = db.q("""
            WITH ranked AS (SELECT ts, row_number() OVER (ORDER BY ts)-1 AS i,
                count(*) OVER () AS n FROM equity_snapshots),
            sampled AS (SELECT ts FROM ranked WHERE n<=? OR i=round(round(i*(?-1.0)/(n-1))*(n-1)/(?-1.0)))
            SELECT ts, equity, benchmark_equity, crypto_benchmark_equity, crypto_benchmark_symbol, gross, crypto_gross, cash, idle_value, idle_pnl
            FROM sampled JOIN equity_snapshots USING(ts) ORDER BY ts""", (points,points,points))
        name, benchmark = mtm.benchmark_names(), settings.get("benchmarks")["account"]
        legacy_crypto = mtm.benchmark_names("CRYPTO")
        result = []
        for row in rows:
            point = dict(row)
            if name(row["ts"]) != benchmark:
                point["benchmark_equity"] = None
            # Older rows followed the configurable research benchmark. Never splice them into Bitcoin.
            if (point.pop("crypto_benchmark_symbol") or legacy_crypto(row["ts"])) != mtm.CHART_CRYPTO:
                point["crypto_benchmark_equity"] = None
            result.append(point)
        return result
    return await run_in_threadpool(f)


@app.get("/api/journal", dependencies=[Depends(require_auth)])
async def get_journal(after_id: int = Query(0, ge=0), limit: int = Query(100, ge=1, le=500),
                      kind: str | None = None, q: str | None = Query(None, max_length=120),
                      before_id: int | None = Query(None, ge=1), stored: list[str] = Query([], max_length=60)):
    """Newest entries first. ``q`` searches the full history (``stored``: see journal.search_clause); ``before_id`` pages further back."""
    return await run_in_threadpool(journal.recent, min(limit, 500), after_id, kind.split(",") if kind else None,
                                   q, before_id, stored)


@app.get("/api/journal/trades", dependencies=[Depends(require_auth)])
async def journal_trades():
    """Every closed trade in one short row each; a single one with its explanation is at ``/api/journal/trades/{fill_id}``."""
    from ..trading.autopsy import round_trips
    return JSONResponse(await run_in_threadpool(round_trips))  # plain numbers and text: skips a slow walk over thousands of rows


@app.get("/api/journal/trades/{fill_id}", dependencies=[Depends(require_auth)])
async def journal_trade(fill_id: int):
    from ..trading.autopsy import autopsies
    found = await run_in_threadpool(autopsies, 1, None, 0, fill_id)
    if not found:
        raise HTTPException(404, "no such closed trade")
    return found[0]


async def _note(work, *args, **fields):
    from .. import trade_notes
    try:
        return await run_in_threadpool(getattr(trade_notes, work), *args, **fields)
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except trade_notes.Conflict as e:
        raise HTTPException(409, str(e))


@app.get("/api/journal/notes", dependencies=[Depends(require_operator)])  # personal: never on a viewer's page
async def notes():
    return await _note("listing")


@app.post("/api/journal/notes", dependencies=[Depends(require_write)])
async def add_note(body: NewNoteBody):
    return await _note("add", **body.model_dump(mode="json"))


@app.post("/api/journal/notes/{nid}", dependencies=[Depends(require_write)])
async def change_note(nid: int, body: EditNoteBody):
    return await _note("change", nid, **body.model_dump())


@app.delete("/api/journal/notes/{nid}", dependencies=[Depends(require_write)])
async def remove_note(nid: int, updated_at: float):
    await _note("remove", nid, updated_at)
    return {"ok": True}


@app.get("/api/stream", dependencies=[Depends(require_auth)])
async def stream(request: Request, after_id: int = Query(0, ge=0)):
    resume = request.headers.get("last-event-id", "")
    if resume.isascii() and resume.isdigit() and len(resume) <= 19:
        after_id = max(after_id, int(resume))

    async def gen():
        last = after_id
        tick = 0
        while True:
            if await request.is_disconnected():
                break
            if cfg.admin_password and not cfg.public_view and not await run_in_threadpool(_role, request.cookies.get("qd_session")):
                break
            rows = await run_in_threadpool(journal.since, last, 50)
            for r in rows:
                last = max(last, r["id"])
                yield f"id: {r['id']}\nevent: journal\ndata: {json.dumps(r, default=str)}\n\n"
            if len(rows) == 50:
                await asyncio.sleep(0)
                continue
            tick += 1
            if tick % 5 == 0:
                yield f"event: ping\ndata: {int(time.time())}\n\n"
            await asyncio.sleep(2)
    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


def _rows(sql, params=(), json_fields=()):
    return [db.row_dict(r, json_fields) for r in db.q(sql, params)]


@app.get("/api/experiments", dependencies=[Depends(require_auth)])
async def experiments(limit: int = Query(100, ge=1, le=500)):
    """The figures a list shows. The checks, metrics and notes of a record come with the record, /api/experiments/{eid}."""
    def f():
        from ..agent.research_loop import lifetime_reuse_counts
        rows = _rows("SELECT e.id, e.created_at, e.venue, e.status, e.test, e.gates, e.leakage, e.error, h.title, h.author, "
                     "json_extract(e.spec,'$.evolved_from[0]') AS variant_of, "
                     "s.id AS strategy_id, s.probe AS strategy_probe, s.status AS strategy_status FROM experiments e "
                     "JOIN hypotheses h ON h.id=e.hypothesis_id "
                     "LEFT JOIN strategies s ON s.id = (SELECT id FROM strategies WHERE experiment_id=e.id ORDER BY id DESC LIMIT 1) "
                     "ORDER BY e.id DESC LIMIT ?", (limit,), ("test", "gates", "leakage"))
        lifetime = lifetime_reuse_counts([r["id"] for r in rows])
        for r in rows:
            r["holdout_reuse_lifetime"] = lifetime.get(r["id"])
            for part, keys in (("test", ("total_return", "sharpe", "n_trades")), ("leakage", ("holdout_reuse_count", "deflation_window_days"))):
                r[part] = r[part] and {k: r[part].get(k) for k in keys}
            r["gates"] = r["gates"] and {"failed": r["gates"].get("failed") or [], "n_checks": len(r["gates"].get("checks") or [])}
        return rows
    return await run_in_threadpool(f)


@app.get("/api/research/summary", dependencies=[Depends(require_auth)])
async def research_summary():
    """Every idea so far, from proposal to live strategy, and the gates that stopped them. Recorded results only."""
    def f():
        def count(sql):
            return db.q1("SELECT COUNT(*) n FROM " + sql)["n"]
        gates: dict[str, dict] = {}
        unrecorded = 0
        for r in db.q("SELECT id, gates FROM experiments WHERE status='failed' ORDER BY id"):
            failed = (db.loads(r["gates"], {}) or {}).get("failed") or []
            unrecorded += not failed
            for gate in failed:
                g = gates.setdefault(gate, {"gate": gate, "n": 0, "sole": 0})
                g.update(n=g["n"] + 1, sole=g["sole"] + (len(failed) == 1), latest=r["id"])
        running = "strategies WHERE status IN ('active','incubating') AND probe="
        return {"proposed": count("hypotheses"), "passed": count("experiments WHERE status='passed'"),
                "failed": count("experiments WHERE status='failed'"), "errors": count("experiments WHERE status='error'"),
                "live": count(running + "0"), "probes": count(running + "1"), "probes_ever": count("strategies WHERE probe=1"),
                "failed_without_gates": unrecorded, "gate_failures": sorted(gates.values(), key=lambda g: (-g["n"], g["gate"]))}
    return await run_in_threadpool(f)


@app.get("/api/experiments/{eid}", dependencies=[Depends(require_auth)])
async def experiment(eid: int):
    def f():
        from ..agent.research_loop import lifetime_reuse_counts, parent_experiment_id, probe_blocker
        raw = db.q1("SELECT * FROM experiments WHERE id=?", (eid,))
        e = db.row_dict(raw,
                        ["spec", "windows", "chosen_params", "grid_results", "train", "validation", "test", "challenge",
                         "gates", "leakage", "equity_curve"])
        if not e:
            raise HTTPException(404)
        e["hypothesis"] = db.row_dict(db.q1("SELECT * FROM hypotheses WHERE id=?", (e["hypothesis_id"],)))
        e["decisions"] = _rows("SELECT * FROM decisions WHERE subject_type='experiment' AND subject_id=? ORDER BY id",
                               (eid,), ("details",))
        e["strategy"] = db.row_dict(db.q1("SELECT id, name, version, status, probe FROM strategies WHERE experiment_id=? ORDER BY id DESC", (eid,)))
        e["operator_probe_blocker"] = probe_blocker(dict(raw), operator=True)
        from ..agent.research_loop import analysis_record, revisions_left
        e["analysis"] = analysis_record(eid)
        e["revisions_left"] = revisions_left(eid)
        e["parent_id"] = parent_experiment_id(eid, e["hypothesis"])
        e["holdout_reuse_lifetime"] = lifetime_reuse_counts([eid]).get(eid)
        return e
    return await run_in_threadpool(f)


def _distinct_beliefs(limit: int = 10) -> list[dict]:
    """Newest active beliefs, one per claim per venue (older rows may hold several phrasings of one fact)."""
    from ..agent.research_loop import same_claim
    out: list[dict] = []
    for b in db.q("SELECT * FROM beliefs WHERE status='active' ORDER BY id DESC"):
        if not any(o["venue"] == b["venue"] and same_claim(o["statement"], b["statement"]) for o in out):
            out.append(db.row_dict(b, ["evidence"]))
    return out[:limit]


def _pipeline(now: float) -> dict:
    """Why the desk is or is not trading: recent research outcomes and the closest candidates."""
    from ..agent.research_loop import ranked_candidates
    from ..trading import shadow
    since = now - 7 * 86400
    rows = [dict(r) for r in db.q("SELECT id, status, gates FROM experiments WHERE created_at>=?", (since,))]
    fails: dict[str, int] = {}
    latest: dict[str, int] = {}  # gate -> newest experiment that failed it, so the UI can link the evidence
    for r in rows:
        for f in (db.loads(r["gates"], {}) or {}).get("failed") or []:
            fails[f] = fails.get(f, 0) + 1
            latest[f] = max(latest.get(f, 0), r["id"])
    cands = ranked_candidates(since)
    counts = {k: db.q1(f"SELECT COUNT(*) n FROM strategies WHERE status IN ('active','incubating') AND probe={v}")["n"]
              for k, v in (("strategies", 0), ("probes", 1))}
    money = db.q1("SELECT COALESCE(SUM(allocation),0) funded, COALESCE(SUM(approved_allocation),0) approved "
                  "FROM strategies WHERE status IN ('active','incubating') AND probe=0")
    counts.update(funded=round(money["funded"], 2), approved=round(money["approved"], 2),
                  probe_funded=round(db.q1("SELECT COALESCE(SUM(allocation),0) n FROM strategies "
                                           "WHERE status IN ('active','incubating') AND probe=1")["n"], 2))
    finished = [r for r in rows if r["status"] in ("passed", "failed")]
    venues = {}
    for venue in ("NASDAQ", "CRYPTO"):
        counts_by_stage = dict(db.q1("""
            SELECT COUNT(DISTINCT h.id) proposals, COUNT(DISTINCT e.id) tested,
              COUNT(DISTINCT CASE WHEN s.allocation>0 THEN h.id END) funded,
              COUNT(DISTINCT CASE WHEN o.id IS NOT NULL THEN h.id END) ordered,
              COUNT(DISTINCT CASE WHEN o.filled_qty>0 THEN h.id END) filled
            FROM hypotheses h LEFT JOIN experiments e ON e.hypothesis_id=h.id AND e.status IN ('passed','failed')
            LEFT JOIN strategies s ON s.experiment_id=e.id LEFT JOIN orders o ON o.strategy_id=s.id
            WHERE h.venue=? AND h.created_at>=?""", (venue, since)))
        failures, sole, blockers = {}, {}, {}
        subset = [c for c in cands if c["venue"] == venue]
        for c in subset:
            for key in c["failed"]:
                failures[key] = failures.get(key, 0) + 1
                if len(c["failed"]) == 1:
                    sole[key] = sole.get(key, 0) + 1
            why = c["probe_blocker"]
            if why:
                if why.startswith("sealed-test return"):
                    why = "insufficient net return"
                blockers[why] = blockers.get(why, 0) + 1
        venues[venue] = dict(counts_by_stage, failures=failures, sole_blockers=sole, probe_blockers=blockers,
                             waiting=sum(c["waiting"] for c in subset))
    return {"forward": shadow.summary(), "venues": venues, "window_days": 7, "experiments": len(rows), "finished": len(finished),
            "passed": sum(r["status"] == "passed" for r in rows),
            "passed_unallocated": sum(1 for c in cands if c["passed"] and not c["allocated"] and not c["bar_size_mismatch"]),
            "profitable": sum(1 for c in cands if c["test_return"] > 0),
            "profitable_current_bar": sum(1 for c in cands if c["test_return"] > 0 and not c["bar_size_mismatch"]),
            "gate_failures": sorted(({"gate": k, "n": v, "latest": latest[k]} for k, v in fails.items()), key=lambda x: -x["n"]),
            "candidates": cands[:3],  # includes blocked records for the desk verdict
            "review_candidates": [c for c in cands if c["operator_blocker"] is None][:3],
            "live": counts, "probe": settings.get("probe")}


@app.get("/api/strategies", dependencies=[Depends(require_auth)])
async def strategies(limit: int = Query(100, ge=1, le=500)):
    def f():
        return [_strategy_model(s) for s in db.q("SELECT * FROM strategies ORDER BY id DESC LIMIT ?", (limit,))]
    return await run_in_threadpool(f)


def _strategy_model(s):
    from ..agent.review import live_stats
    d = db.row_dict(s, ["spec", "expectations", "invalidation"])
    d["live"] = live_stats(dict(s))
    d["symbols"] = _strategy_symbols(s["id"], (d["spec"] or {}).get("universe") or [])
    d["reviews"] = _rows("SELECT * FROM decisions WHERE subject_type='strategy' AND subject_id=? ORDER BY id DESC LIMIT 5",
                         (s["id"],), ("details",))
    debate = db.q1("SELECT details FROM decisions WHERE subject_type='experiment' AND subject_id=? AND kind='debate' "
                   "AND json_extract(details,'$.strategy_id')=?", (s["experiment_id"], s["id"]))
    d["debate"] = db.loads(debate["details"]) if debate else None
    return d


def _strategy_symbols(sid: int, universe: list[str]) -> list[dict]:
    """Every symbol a strategy may trade, with what it holds and has pending in each."""
    held = {p["symbol"]: p for p in ledger.sleeve_positions(sid)}
    pending: dict[str, str] = {}
    for o in db.q("SELECT symbol, side FROM orders WHERE strategy_id=? "
                  "AND status IN ('intent','submitted','partially_filled')", (sid,)):
        pending[o["symbol"]] = o["side"]
    out = []
    for sym in list(universe) + [x for x in held if x not in universe]:
        p = held.get(sym)
        row = {"symbol": sym, "venue": venues.venue_of(sym), "qty": p["qty"] if p else 0.0,
               "avg_cost": p["avg_cost"] if p else None, "mark": None, "value": 0.0, "unrealized": None,
               "pending": pending.get(sym)}
        if p:
            px = store.mark_price(sym)[0] or p["avg_cost"]
            row.update(mark=px, value=p["qty"] * px, unrealized=p["qty"] * (px - p["avg_cost"]))
        out.append(row)
    return out


@app.get("/api/strategies/{sid}", dependencies=[Depends(require_auth)])
async def strategy(sid: int):
    def f():
        s = db.q1("SELECT * FROM strategies WHERE id=?", (sid,))
        if not s:
            raise HTTPException(404, "strategy not found")
        from ..agent.review import behavior, hold_return
        return _strategy_model(s) | {"hold_return": hold_return(dict(s)), "behavior": behavior(dict(s))}
    return await run_in_threadpool(f)


@app.get("/api/strategies/{sid}/replay", dependencies=[Depends(require_auth)])
async def strategy_replay(sid: int, until: float | None = Query(None, gt=0)):
    """Bar-by-bar comparison of live paper decisions with the frozen rules' shadow backtest.
    ``until`` (unix seconds) replays only what was known then, e.g. when a review ran."""
    def f():
        from ..agent.replay import replay
        s = db.q1("SELECT * FROM strategies WHERE id=?", (sid,))
        if not s:
            raise HTTPException(404, "strategy not found")
        return replay(dict(s), until)
    return await run_in_threadpool(f)


@app.get("/api/trades", dependencies=[Depends(require_auth)])
async def trades(limit: int = Query(50, ge=1, le=200), strategy_id: int | None = Query(None, ge=1)):
    """Closed trades, each with a rules-written explanation."""
    from ..trading.autopsy import autopsies
    return await run_in_threadpool(autopsies, limit, strategy_id)


@app.get("/api/graveyard", dependencies=[Depends(require_auth)])
async def graveyard(limit: int = Query(200, ge=1, le=500)):
    """Retired strategies and probes, and tested ideas that never traded, newest ending first."""
    def lessons(raw):
        return (db.loads(raw, {}) or {}).get("lessons") or []

    def f():
        from ..agent.review import live_stats
        out = []
        for s in db.q("SELECT s.*, h.title, "
                      "(SELECT details FROM decisions WHERE subject_type='strategy' AND subject_id=s.id "
                      " AND json_array_length(details,'$.lessons')>0 ORDER BY id DESC LIMIT 1) AS review, "
                      "(SELECT details FROM decisions WHERE subject_type='experiment' AND subject_id=s.experiment_id "
                      " AND json_array_length(details,'$.lessons')>0 ORDER BY id DESC LIMIT 1) AS decision "
                      "FROM strategies s LEFT JOIN hypotheses h ON h.id=s.hypothesis_id "
                      "WHERE s.status='retired' ORDER BY s.retired_at DESC LIMIT ?", (limit,)):
            live_result = live_stats(dict(s))
            reason = s["retire_reason"] or "not recorded"
            out.append({"type": "probe" if s["probe"] else "strategy", "id": s["id"], "name": f"{s['name']} v{s['version']}",
                        "title": s["title"], "venue": s["venue"], "ended_at": s["retired_at"],
                        "ending": "Retired by the operator." if reason == "operator" else reason,
                        "test_return": ((db.loads(s["expectations"], {}) or {}).get("test") or {}).get("total_return"),
                        "live_return": live_result["return"] if live_result["fills"] else None,
                        "closed_trades": live_result["closed_trades"], "days_live": live_result["days_live"],
                        "lessons": lessons(s["review"]) or lessons(s["decision"])})
        for e in db.q("SELECT e.id, e.venue, e.completed_at, e.gates, h.title, json_extract(e.test,'$.total_return') AS test_return, "
                      "(SELECT details FROM decisions WHERE subject_type='experiment' AND subject_id=e.id "
                      " AND kind IN ('reject','revise') ORDER BY id DESC LIMIT 1) AS decision "
                      "FROM experiments e JOIN hypotheses h ON h.id=e.hypothesis_id WHERE e.status='failed' "
                      "AND NOT EXISTS(SELECT 1 FROM strategies WHERE experiment_id=e.id) ORDER BY e.completed_at DESC LIMIT ?",
                      (limit,)):
            out.append({"type": "experiment", "id": e["id"], "title": e["title"], "venue": e["venue"],
                        "ended_at": e["completed_at"], "failed_gates": (db.loads(e["gates"], {}) or {}).get("failed") or [],
                        "test_return": e["test_return"], "lessons": lessons(e["decision"])})
        return sorted(out, key=lambda r: -(r["ended_at"] or 0))[:limit]
    return await run_in_threadpool(f)


@app.get("/api/orders", dependencies=[Depends(require_auth)])
async def orders(limit: int = Query(200, ge=1, le=500)):
    return await run_in_threadpool(_rows, "SELECT * FROM orders ORDER BY id DESC LIMIT ?", (limit,), ("signal_snapshot", "risk_check"))


@app.get("/api/orders/{oid}", dependencies=[Depends(require_auth)])
async def order(oid: int):
    def f():
        from ..trading.autopsy import sizing
        row = db.q1("SELECT * FROM orders WHERE id=?", (oid,))
        if not row:
            raise HTTPException(404, "order not found")
        o = db.row_dict(row, ("signal_snapshot", "risk_check")) | {"sizing": sizing(row)}
        o["fills"] = _rows("SELECT * FROM fills WHERE order_id=? ORDER BY id", (oid,))
        return o
    return await run_in_threadpool(f)


@app.get("/api/fills", dependencies=[Depends(require_auth)])
async def fills(limit: int = Query(200, ge=1, le=500), symbol: str | None = None):
    if symbol:
        return await run_in_threadpool(_rows, "SELECT * FROM fills WHERE symbol=? ORDER BY id DESC LIMIT ?", (symbol, limit))
    return await run_in_threadpool(_rows, "SELECT * FROM fills ORDER BY id DESC LIMIT ?", (limit,))


@app.get("/api/candles", dependencies=[Depends(require_auth)])
async def candles(symbol: str = Query(min_length=1, max_length=30), limit: int = Query(400, ge=1, le=3000)):
    def f():
        tf = venues.VENUES[venues.venue_of(symbol)].timeframe
        b = store.load_bars(symbol, tf, limit=min(limit, 3000))
        return {"symbol": symbol, "timeframe": tf, "bars": [
            {"time": int(t), "open": o, "high": h, "low": l, "close": c, "volume": v}
            for t, o, h, l, c, v in zip(b["ts"].tolist(), b["open"].tolist(), b["high"].tolist(), b["low"].tolist(),
                                        b["close"].tolist(), b["volume"].tolist())],
            "quote": store.get_quote(symbol)}
    return await run_in_threadpool(f)


@app.get("/api/universe", dependencies=[Depends(require_auth)])
async def universe():
    return settings.get("universe")


@app.get("/api/regimes", dependencies=[Depends(require_auth)])
async def market_regimes():
    from ..research import regimes
    return await run_in_threadpool(regimes.report)


@app.get("/api/events")
async def events_calendar(role: str = Depends(require_auth)):
    from ..marketdata import events
    return await run_in_threadpool(events.calendar, role == OPERATOR)


@app.get("/api/news", dependencies=[Depends(require_operator)])  # licensed text: never on a public page
async def news():
    from ..marketdata import events
    return await run_in_threadpool(events.news)


@app.get("/api/crash", dependencies=[Depends(require_auth)])
async def crash_test(stocks: float | None = Query(None, ge=-0.99, le=0), crypto: float | None = Query(None, ge=-0.99, le=0),
                     idle_share: float | None = Query(None, ge=0, le=1)):
    """Read-only: what past and made-up shocks would do to the current holdings."""
    from ..trading import crash
    return await run_in_threadpool(crash.simulate, stocks, crypto, idle_share)


@app.get("/api/llm_calls", dependencies=[Depends(require_operator)])
async def llm_calls(limit: int = Query(50, ge=1, le=500)):
    return await run_in_threadpool(_rows, "SELECT id, ts, purpose, model, served_model, input_tokens, output_tokens, "
                                   "cache_read_tokens, cost_usd, status, error FROM llm_calls ORDER BY id DESC LIMIT ?", (limit,))


@app.get("/api/llm_calls/{cid}", dependencies=[Depends(require_operator)])
async def llm_call(cid: int):
    r = await run_in_threadpool(db.q1, "SELECT * FROM llm_calls WHERE id=?", (cid,))
    if not r:
        raise HTTPException(404)
    d = dict(r)
    d["request"] = json.loads(d["request"]) if d["request"] else None
    return d


@app.get("/api/system", dependencies=[Depends(require_operator)])
async def system():
    def f():
        return {"settings": settings.all_settings(), "defaults": DEFAULT_SETTINGS,
                "gate_presets": GATE_PRESETS,
                "gate_profile": next((name for name, values in GATE_PRESETS.items()
                                      if settings.get("gates") == values), "custom"),
                "ceilings": {k: getattr(cfg, k) for k in ("ceiling_max_position_pct", "ceiling_max_gross_pct",
                                                          "ceiling_max_strategy_pct", "ceiling_max_order_usd",
                                                          "ceiling_monthly_llm_usd")},
                "bounds": _setting_bounds(),
                "jobs": _rows("SELECT * FROM jobs ORDER BY name"), "data_status": store.status_all(),
                "audit": _rows("SELECT * FROM audit_log ORDER BY id DESC LIMIT 50", (), ("detail",)),
                "risk_events": _rows("SELECT * FROM risk_events ORDER BY id DESC LIMIT 50", (), ("detail",)),
                "integrity": ledger.integrity_check(), "sandbox": isolation_report(),
                "llm": {"model": (li := llm_status(cfg))["label"], "provider": li["provider"], "effort": cfg.llm_effort,
                        "knowledge_cutoff": cfg.llm_knowledge_cutoff, "demo": li["demo"], "helpers": li["helpers"]}}
    return await run_in_threadpool(f)


# ------------------------------------------------------------------ operator actions
def _float_meta(key: str):
    try:
        value = db.get_meta(key)
        return float(value) if value is not None else None
    except ValueError:
        return None


def _setting_bounds() -> dict:
    """Allowed range per editable number, resolved against the hard ceilings, keyed "group.key"."""
    out = {}
    for path, (lo, hi) in SETTING_BOUNDS.items():
        if len(path) == 2:
            out[".".join(path)] = [settings._bound(0, lo), settings._bound(0, hi)]
    return out


def _audit(action: str, detail=None):
    db.ex("INSERT INTO audit_log(ts, actor, action, detail) VALUES(?,?,?,?)", (clock.now(), "operator", action, db.dumps(detail)))


@app.post("/api/ask", dependencies=[Depends(require_write)])
async def ask(body: AskBody):
    q = body.question.strip()
    if not q:
        raise HTTPException(400, "empty question")
    from ..agent.qa import ask as do_ask
    return await run_in_threadpool(do_ask, q)


@app.post("/api/ask/stream", dependencies=[Depends(require_write)])
async def ask_stream(body: AskBody):
    """Same as /api/ask, but streams each step as one JSON line, then the answer."""
    q = body.question.strip()
    if not q:
        raise HTTPException(400, "empty question")
    from ..agent.qa import ask as do_ask
    return _stream(lambda progress: do_ask(q, progress))


@app.post("/api/summary", dependencies=[Depends(require_write)])
async def write_summary(body: SummaryBody):
    """Let the AI write a summary. Streams each step as one JSON line, then the new view of GET /api/summary."""
    from ..agent import summary

    def write(progress):
        _audit("summary.write", {"lang": body.lang})
        return summary.write(body.lang, progress)
    return _stream(write)


def _stream(job) -> StreamingResponse:
    """Run ``job(progress)`` in a thread and send its steps, then its result or its error, as JSON lines."""
    loop = asyncio.get_running_loop()
    events: asyncio.Queue = asyncio.Queue()
    t0 = time.monotonic()

    def progress(step: str, detail: str = ""):
        loop.call_soon_threadsafe(events.put_nowait, {"type": "step", "step": step, "detail": detail,
                                                      "t": round(time.monotonic() - t0, 2)})

    async def work():
        try:
            result = await run_in_threadpool(job, progress)
            await events.put({"type": "answer", **result})
        except Exception as e:  # noqa: BLE001 - surfaced to the operator, not swallowed
            code = getattr(e, "code", None)  # a refusal the page can word (agent/summary.py)
            if not code:
                log.exception("AI job failed")
            await events.put({"type": "error", "detail": str(e)[:300] or e.__class__.__name__, "code": code})
        await events.put(None)

    task = asyncio.create_task(work())

    async def gen():
        try:
            while (ev := await events.get()) is not None:
                yield json.dumps(ev, default=str) + "\n"
        finally:
            await task

    return StreamingResponse(gen(), media_type="application/x-ndjson",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@app.get("/api/questions", dependencies=[Depends(require_operator)])
async def questions(limit: int = Query(50, ge=1, le=200), before_id: int | None = Query(None, ge=1)):
    from ..agent.qa import history
    return await run_in_threadpool(history, limit, before_id)


def _ideas() -> dict:
    from ..agent import ideas
    return {"ideas": ideas.listing(), "left": ideas.left_today(), "limit": ideas.PER_DAY}


@app.get("/api/ideas", dependencies=[Depends(require_operator)])
async def get_ideas():
    return await run_in_threadpool(_ideas)


@app.post("/api/ideas", dependencies=[Depends(require_write)])
async def submit_idea(body: IdeaBody):
    text = body.text.strip()
    if len(text) < 10:
        raise HTTPException(400, "describe the idea in a sentence")

    def f():
        from ..agent import ideas
        try:
            iid = ideas.submit(body.venue, text)
        except ideas.LimitReached as e:
            raise HTTPException(429, str(e))
        _audit("idea.submit", {"id": iid})
        journal.write("system", f"Operator added a {body.venue} idea to the idea box", "The analyst turns it into rules and "
                      "it goes through the same sealed test and gates as any other experiment.", author="operator")
        return _ideas()
    return await run_in_threadpool(f)


@app.post("/api/control/{action}", dependencies=[Depends(require_write)])
async def control(action: str):
    extra: dict = {}

    def f():
        # Check and change the stop, its outstanding orders and the receipt under one writer lock.
        with db.tx():
            return apply_control()

    def apply_control():
        if action == "pause":
            settings.operator_update("agent", {"paused": True})
            journal.write("system", "Operator paused the agent", "No new research or new positions. Exits and risk "
                          "monitoring continue.", author="operator")
        elif action == "resume":
            if settings.get("agent")["emergency_stop"]:
                raise HTTPException(409, "Resume is unavailable during an emergency stop.")
            settings.operator_update("agent", {"paused": False})
            journal.write("system", "Operator resumed the agent", "Research and trading schedules are active again.",
                          author="operator")
        elif action == "emergency_stop":
            settings.operator_update("agent", {"emergency_stop": True, "paused": True})
            db.set_meta("stop_generation", str(int(db.get_meta("stop_generation") or 0) + 1))
            n = oms.cancel_all("Emergency stop by operator.")
            db.set_meta("emergency_stop_at", str(clock.now()))
            db.set_meta("emergency_cancelled", str(n))
            extra["cancelled"] = n
            journal.write("risk", "EMERGENCY STOP", f"All agent trading halted; {n} open order(s) cancelled. Positions "
                          "are held. Use 'Flatten all' to close them.", author="operator")
        elif action == "clear_emergency":
            settings.operator_update("agent", {"emergency_stop": False, "paused": True})
            journal.write("system", "Emergency stop cleared", "The agent remains paused until resumed.", author="operator")
        elif action == "flatten_all":
            ids = []
            with db.tx():
                settings.operator_update("agent", {"paused": True})
                oms.cancel_all("Operator requested flatten-all.")
                for s in [{"id": ledger.OPERATOR_SLEEVE}, *db.q("SELECT * FROM strategies")]:
                    ids += live.flatten_strategy(dict(s), "Operator requested flatten-all.", origin="operator")
            journal.write("risk", "Operator: flatten all positions", f"{len(ids)} sell order(s) created; they fill at the "
                           "next usable quotes (NASDAQ orders wait for the session). The agent is paused to prevent "
                           "new entries; exits retry until flat.", author="operator")
        elif action == "correct_invalid_peak":
            with db.tx():
                eb = ledger.equity_breakdown()
                if eb["unpriced"] or eb["degraded"] or db.get_meta("drawdown_halt") != "1":
                    raise HTTPException(409, "A halted account with reliable valuations is required.")
                old, _ = risk.peak_and_day_start(clock.now(), eb["equity"])
                db.set_meta("risk_peak_since", str(int(clock.now() // 60 + 1) * 60))
                db.set_meta("risk_peak_base", str(eb["equity"]))
                journal.write("risk", "Operator corrected invalid peak",
                              f"Risk peak changed from {old:.2f} to {eb['equity']:.2f}. Halt remains until reset.",
                              author="operator")
        elif action == "reset_drawdown_halt":
            db.set_meta("drawdown_halt", "0")
            journal.write("system", "Drawdown halt reset by operator", "New positions are allowed again within limits.",
                          author="operator")
        elif action == "release_basis_holds":
            corporate.release_holds(sorted(corporate.basis_holds()), "Released by the operator after review.")
        elif action == "clear_system_halt":
            with db.tx():
                if not ledger.integrity_check()["ok"]:
                    raise HTTPException(409, "ledger still fails integrity checks; repair the mismatch before clearing")
                db.set_meta("system_halt", "0")
            journal.write("system", "System halt cleared by operator", "Ledger halt cleared.", author="operator")
        elif action.startswith("rejudge_") and action[8:].isdigit():
            db.set_meta("rejudge_requested", action[8:])
            journal.write("system", f"Operator asked to re-judge experiment {action[8:]}", "Its stored results are "
                          "re-checked against the current gates within ~15 seconds.", author="operator")
        elif action.startswith("probe_") and action[6:].isdigit():
            from ..agent.research_loop import probe_blocker
            e = db.q1("SELECT * FROM experiments WHERE id=?", (int(action[6:]),))
            why = probe_blocker(dict(e) if e else None, operator=True)
            if why:
                raise HTTPException(409, why)
            db.set_meta("probe_requested", action[6:])
            journal.write("system", f"Operator asked to paper-trade experiment {action[6:]} as a probe",
                          "The worker starts it within ~15 seconds; it trades from the next bar close.", author="operator",
                          refs={"experiment_id": int(action[6:])})
        elif action.startswith("research_"):
            venue = action.split("_", 1)[1].upper()
            if venue not in settings.get("universe"):
                raise HTTPException(400, "unknown venue")
            db.set_meta("research_requested", venue)
            journal.write("system", f"Operator requested a {venue} research cycle", "It starts within ~15 seconds if the "
                          "worker is running and budget allows.", author="operator")
        else:
            raise HTTPException(404, "unknown action")
        _audit(f"control.{action}")
        return {"ok": True, "controls": settings.get("agent"), **extra}
    return await run_in_threadpool(f)


@app.post("/api/strategies/{sid}/retire", dependencies=[Depends(require_write)])
async def retire(sid: int):
    def f():
        s = db.q1("SELECT * FROM strategies WHERE id=?", (sid,))
        if not s:
            raise HTTPException(404)
        live.retire_strategy(dict(s), "operator", origin="operator")
        journal.write("decision", f"Operator retired {s['name']} v{s['version']}", "Positions are being closed.",
                      refs={"strategy_id": sid}, author="operator")
        _audit("strategy.retire", {"id": sid})
        return {"ok": True}
    return await run_in_threadpool(f)


@app.post("/api/gate-presets/{name}", dependencies=[Depends(require_write)])
async def apply_gate_preset(name: str):
    if name not in GATE_PRESETS:
        raise HTTPException(400, "unknown gate preset")

    def f():
        merged = settings.operator_update("gates", GATE_PRESETS[name])
        journal.write("system", f"Operator selected {name} gate preset",
                      "Applies to future research decisions; existing allocations are unchanged.", author="operator")
        return merged
    return await run_in_threadpool(f)


@app.post("/api/settings", dependencies=[Depends(require_write)])
async def update_settings_batch(body: dict):
    """Save edits to several groups at once: every group is validated and written, or none is."""
    if not body or not all(isinstance(v, dict) for v in body.values()):
        raise HTTPException(400, "body must map settings groups to objects")
    if "agent" in body:
        raise HTTPException(400, "use /api/control for pause/stop")

    def f():
        merged = {}
        try:
            with db.tx():
                for group, values in body.items():
                    merged[group] = settings.operator_update(group, values)
        except settings.SettingsError as e:
            raise HTTPException(400, str(e))
        for group, values in body.items():
            journal.write("system", f"Operator changed {group} settings", json.dumps(values), author="operator")
        return merged
    return await run_in_threadpool(f)


@app.post("/api/settings/{group}", dependencies=[Depends(require_write)])
async def update_settings(group: str, body: dict):
    if group == "agent":
        raise HTTPException(400, "use /api/control for pause/stop")

    def f():
        try:
            merged = settings.operator_update(group, body)
        except settings.SettingsError as e:
            raise HTTPException(400, str(e))
        journal.write("system", f"Operator changed {group} settings", json.dumps(body), author="operator")
        return merged
    return await run_in_threadpool(f)


# ------------------------------------------------------------------ static UI
app.mount("/static", StaticFiles(directory=str(WEB)), name="static")


@app.get("/")
async def index():
    return FileResponse(WEB / "index.html")


def main():
    import uvicorn
    from .. import alerts
    alerts.start()
    uvicorn.run(app, host=cfg.bind_host, port=cfg.bind_port,
                proxy_headers=bool(cfg.admin_password and cfg.trusted_proxies),
                forwarded_allow_ips=cfg.trusted_proxies)


if __name__ == "__main__":
    main()
