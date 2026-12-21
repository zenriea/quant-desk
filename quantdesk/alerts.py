"""Discord alerts for desk events, plus one daily recap. Off without QD_DISCORD_WEBHOOK_URL.

Runs as a thread in the API process. It only reads the desk's records, so a slow or failed
send cannot delay the worker, and a dead worker can still be reported.
"""
from __future__ import annotations

import logging
import re
import threading
import time
import traceback

import requests

from . import clock, db, settings
from .config import load_config

log = logging.getLogger(__name__)
WEBHOOK = re.compile(r"https://(?:\w+\.)?discord(?:app)?\.com/api/webhooks/\S+")
STATE = "alerts_state"
POLL_SEC = 60
RETRY_SEC = 300
TROUBLE_SEC = 600  # restarts and one-off job errors recover sooner than this
SETTLE_SEC = 5  # leave a transaction that is committing right now for the next poll


def send(url: str, text: str) -> bool:
    try:
        # Strategy names are model-written: never let one ping the channel.
        r = requests.post(url, json={"content": text if len(text) <= 2000 else text[:1999] + "…",
                                     "allowed_mentions": {"parse": []}}, timeout=10)
        problem = None if r.status_code < 300 else f"HTTP {r.status_code}"
    except requests.RequestException as e:
        problem = type(e).__name__
    if problem:  # the URL is the secret and appears in requests' messages, so log neither
        log.warning("Discord alert not sent (%s); it will be retried", problem)
    return problem is None


def _problems(now: float, failing: dict[str, float]) -> dict[str, str]:
    """What is wrong right now. ``failing`` remembers when each job error was first seen."""
    out = {}
    if db.get_meta("drawdown_halt") == "1":
        out["drawdown"] = "Risk halt: maximum drawdown reached. No new positions until you reset it; exits still run."
    if db.get_meta(f"daily_loss_flag:{int(now // 86400)}") == "1":
        out["daily_loss"] = "Risk halt: daily loss limit reached. No new positions until the next UTC day."
    if db.get_meta("system_halt") == "1":
        out["ledger"] = "Risk halt: the ledger failed its integrity check. No new positions until you clear it."
    hb = db.q1("SELECT heartbeat_at FROM worker_lock WHERE id=1")
    if hb and now - hb["heartbeat_at"] >= TROUBLE_SEC:
        out["worker"] = "Worker is not responding, so nothing is traded or monitored."
    jobs = {f"job:{r['name']}": r for r in db.q(
        # last_error survives while a retry runs. Old rows belong to jobs that no longer exist.
        "SELECT name, last_error FROM jobs WHERE last_error IS NOT NULL AND last_status IN ('error','running') "
        "AND last_error != 'worker restarted while job was running' AND last_started_at > ?", (now - 26 * 3600,))}
    for key in set(failing) - set(jobs):
        del failing[key]
    for key, r in jobs.items():
        if now - failing.setdefault(key, now) >= TROUBLE_SEC:
            out[key] = f"Job {r['name']} keeps failing: {r['last_error'][:200]}"
    return out


def _events(state: dict, now: float, failing: dict[str, float]) -> tuple[list[str], dict]:
    until, lines = now - SETTLE_SEC, []
    for s in db.q("SELECT * FROM strategies WHERE status!='incubating' AND allocation>0 AND activated_at>? AND activated_at<=? "
                  "ORDER BY activated_at", (state["at"], until)):
        lines.append(f"🟢 {_kind(s)} started: {s['name']} v{s['version']} ({s['venue']}) with ${s['allocation']:,.0f}")
    for s in db.q("SELECT * FROM strategies WHERE status='retired' AND retired_at>? AND retired_at<=? ORDER BY retired_at",
                  (state["at"], until)):
        lines.append(f"⚪ {_kind(s)} retired: {s['name']} v{s['version']}. Reason: {s['retire_reason']}")
    active, was = _problems(now, failing), state["active"]
    lines += [f"🔴 {text}" for key, text in active.items() if key not in was]
    lines += [f"✅ Over: {text}" for key, text in was.items() if key not in active]
    return lines, {**state, "at": until, "active": active}


def _kind(s) -> str:
    return "Probe" if s["probe"] else "Strategy"


def _recap_day(now: float) -> int:
    """Changes once a day, 30 minutes after the daily review starts."""
    return int((now - settings.get("schedule")["review_hour_utc"] * 3600 - 1800) // 86400)


def recap(now: float, problems: dict[str, str]) -> str:
    from .agent.llm import budget_status
    from .trading.autopsy import autopsies
    since = now - 86400
    lines = [f"**QuantDesk daily recap, {time.strftime('%d %b %Y', time.gmtime(now))}**"]
    snap = db.q1("SELECT * FROM equity_snapshots ORDER BY ts DESC LIMIT 1")
    if snap:
        before = db.q1("SELECT equity FROM equity_snapshots WHERE ts<=? ORDER BY ts DESC LIMIT 1", (since,)) or \
            db.q1("SELECT equity FROM equity_snapshots ORDER BY ts LIMIT 1")
        start = float(db.get_meta("initial_capital"))
        lines.append(f"Account: ${snap['equity']:,.0f} ({snap['equity'] / before['equity'] - 1:+.2%} in 24 hours, "
                     f"{snap['equity'] / start - 1:+.2%} since the start). Invested: {snap['gross'] / snap['equity']:.0%}.")
    closed = autopsies(since=since)
    if closed:
        best, worst = max(closed, key=lambda t: t["pnl"]), min(closed, key=lambda t: t["pnl"])
        lines.append(f"Closed trades: {len(closed)}, together {_usd(sum(t['pnl'] for t in closed))} after costs. "
                     f"Best {best['symbol']} {_usd(best['pnl'])}, worst {worst['symbol']} {_usd(worst['pnl'])}.")
    else:
        lines.append("Closed trades: none.")
    live = db.q1("SELECT COALESCE(SUM(probe=0),0) s, COALESCE(SUM(probe=1),0) p FROM strategies WHERE status='active'")
    done = db.q1("SELECT COUNT(*) n, COALESCE(SUM(status='passed'),0) ok FROM experiments "
                 "WHERE status IN ('passed','failed') AND completed_at>?", (since,))
    lines.append(f"Live strategies: {live['s']}, probes: {live['p']}. Ideas tested: {done['n']}, passed: {done['ok']}.")
    b = budget_status()
    lines.append(f"AI cost: ${b['month_spent']:.2f} of ${b['monthly_cap']:.2f} this month.")
    lines += [f"🔴 {text}" for text in problems.values()]
    if load_config().public_origin:
        lines.append(f"<{load_config().public_origin}>")
    return "\n".join(lines)


def _usd(v: float) -> str:
    return f"{'-' if v < 0 else '+'}${abs(v):,.2f}"


def tick(url: str, failing: dict[str, float]) -> bool:
    """One poll. State moves on only after a successful send, so a failed message is retried."""
    now = clock.now()
    state = db.loads(db.get_meta(STATE))
    if state is None:  # first run: start from now instead of replaying history
        if not send(url, "QuantDesk alerts are on. You will get desk events here and one recap a day."):
            return False
        state = {"at": now - SETTLE_SEC, "active": {}, "recap": _recap_day(now)}
    lines, new = _events(state, now, failing)
    if lines and not send(url, "\n".join(lines)):
        return False
    db.set_meta(STATE, db.dumps(new))
    if new["recap"] < _recap_day(now):
        if not send(url, recap(now, new["active"])):
            return False
        db.set_meta(STATE, db.dumps({**new, "recap": _recap_day(now)}))
    return True


def _run(url: str) -> None:
    failing: dict[str, float] = {}
    while True:
        ok = False
        try:
            ok = tick(url, failing)
        except Exception:
            log.error("alerts: %s", traceback.format_exc())
        time.sleep(POLL_SEC if ok else RETRY_SEC)


def start() -> None:
    url = load_config().discord_webhook_url
    if not url:
        return
    if not WEBHOOK.fullmatch(url):
        log.error("QD_DISCORD_WEBHOOK_URL is not a Discord webhook URL; alerts stay off")
        return
    threading.Thread(target=_run, args=(url,), daemon=True, name="alerts").start()
