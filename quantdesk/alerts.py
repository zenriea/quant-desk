"""Discord alerts for desk events, plus one daily recap. Off without QD_DISCORD_WEBHOOK_URL.

A Discord webhook posts to one channel. Strategy news and the recap can each have their own
webhook; without one they go to the main channel.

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

from . import clock, db, settings, venues
from .config import load_config

log = logging.getLogger(__name__)
WEBHOOK = re.compile(r"https://(?:\w+\.)?discord(?:app)?\.com/api/webhooks/\S+")
STATE = "alerts_state"
POLL_SEC = 60
RETRY_SEC = 300
TROUBLE_SEC = 600  # restarts and one-off job errors recover sooner than this
SETTLE_SEC = 5  # leave a transaction that is committing right now for the next poll
GREEN, GREY, RED, PURPLE = 0x639922, 0x878787, 0xE24B4A, 0x7F77DD
CHANNELS = {"alerts": "risk halts and desk trouble", "strategies": "strategies and probes that start or retire",
            "recap": "one recap a day"}


def _card(color: int, title: str, text: str = "", **fields) -> dict:
    """A Discord embed. Discord rejects the whole message over an empty field or a text that is too long."""
    origin = load_config().public_origin
    return {"color": color, "title": title[:256], "description": text[:500],
            "fields": [{"name": k.replace("_", " "), "value": v[:400], "inline": k not in ("Reason", "Open_problems")}
                       for k, v in fields.items() if v]} | ({"url": origin} if origin else {})


def send(url: str, cards: list[dict]) -> bool:
    origin = load_config().public_origin
    body = {"username": "QuantDesk", "allowed_mentions": {"parse": []}}
    if origin:
        body["avatar_url"] = f"{origin}/static/discord.png"
    # shortcut: if a later group of five fails, the retry repeats the earlier ones; fix if bursts become common.
    for i in range(0, len(cards), 5):  # one message holds 6,000 characters
        try:
            r = requests.post(url, json={**body, "embeds": cards[i:i + 5]}, timeout=10)
            problem = None if r.status_code < 300 else f"HTTP {r.status_code}"
        except requests.RequestException as e:
            problem = type(e).__name__
        if problem:  # the URL is the secret and appears in requests' messages, so log neither
            log.warning("Discord alert not sent (%s); it will be retried", problem)
            return False
    return True


WORKER_DOWN = "Worker is not responding"


def _problems(now: float, failing: dict[str, float]) -> dict[str, tuple[str, str, str]]:
    """What is wrong right now, as (title, text, what the operator needs to do).

    ``failing`` remembers when each job error was first seen."""
    out = {}
    if db.get_meta("drawdown_halt") == "1":
        out["drawdown"] = ("Risk halt: maximum drawdown", "No new positions. Exits still run.",
                           "Reset the halt in Limits & controls when you want new positions again.")
    if db.get_meta(f"daily_loss_flag:{int(now // 86400)}") == "1":
        out["daily_loss"] = ("Risk halt: daily loss limit", "No new positions today. Exits still run.",
                             "Do nothing. It clears at 00:00 UTC.")
    if db.get_meta("system_halt") == "1":
        out["ledger"] = ("Risk halt: ledger check failed", "The ledger failed its integrity check. No new positions.",
                         "Check the ledger, then clear the halt in Limits & controls.")
    hb = db.q1("SELECT heartbeat_at FROM worker_lock WHERE id=1")
    if hb and now - hb["heartbeat_at"] >= TROUBLE_SEC:
        out["worker"] = (WORKER_DOWN, "Nothing is traded or monitored.",
                         "Check the Railway logs if it does not recover soon.")
    jobs = {f"job:{r['name']}": r for r in db.q(
        # last_error survives while a retry runs. Old rows belong to jobs that no longer exist.
        "SELECT name, last_error FROM jobs WHERE last_error IS NOT NULL AND last_status IN ('error','running') "
        "AND last_error != 'worker restarted while job was running' AND last_started_at > ?", (now - 26 * 3600,))}
    for key in set(failing) - set(jobs):
        del failing[key]
    for key, r in jobs.items():
        if now - failing.setdefault(key, now) >= TROUBLE_SEC:
            out[key] = (f"Job {r['name']} keeps failing", r["last_error"][:200],
                        "Check the Railway logs if it does not recover soon.")
    return out


def _trouble(was: dict[str, str], problems: dict[str, tuple[str, str, str]]) -> list[dict]:
    return [_card(RED, title, text, You_need_to=todo) for key, (title, text, todo) in problems.items() if key not in was] + \
        [_card(GREEN, f"Over: {title}") for key, title in was.items() if key not in problems]


def _changed(since: float, until: float) -> tuple[list, list]:
    """Strategies and probes that started, and those that retired."""
    started = db.q("SELECT * FROM strategies WHERE status!='incubating' AND allocation>0 AND activated_at>? "
                   "AND activated_at<=? ORDER BY activated_at", (since, until))
    retired = db.q("SELECT * FROM strategies WHERE status='retired' AND retired_at>? AND retired_at<=? ORDER BY retired_at",
                   (since, until))
    return started, retired


def _moves(since: float, until: float) -> list[dict]:
    started, retired = _changed(since, until)
    return [_card(GREEN, f"{_kind(s)} started", f"{s['name']} v{s['version']}", Money=f"${s['allocation']:,.0f}",
                  Market=s["venue"]) for s in started] + \
        [_card(GREY, f"{_kind(s)} retired", f"{s['name']} v{s['version']}", Reason=s["retire_reason"]) for s in retired]


def _kind(s) -> str:
    return "Probe" if s["probe"] else "Strategy"


def _recap_day(now: float) -> int:
    """Changes once a day, 30 minutes after the daily review starts."""
    return int((now - settings.get("schedule")["review_hour_utc"] * 3600 - 1800) // 86400)


def _day(now: float) -> dict:
    """The last 24 hours in the desk's own records, for the recap and the written summary."""
    from .agent.llm import budget_status
    from .trading.autopsy import autopsies
    since = now - 86400
    snap = db.q1("SELECT * FROM equity_snapshots ORDER BY ts DESC LIMIT 1")
    before = db.q1("SELECT * FROM equity_snapshots WHERE ts<=? ORDER BY ts DESC LIMIT 1", (since,)) or \
        db.q1("SELECT * FROM equity_snapshots ORDER BY ts LIMIT 1")
    return {"snap": snap, "before": before, "closed": autopsies(limit=-1, since=since),
            "live": db.q1("SELECT COALESCE(SUM(probe=0),0) s, COALESCE(SUM(probe=1),0) p FROM strategies WHERE status='active'"),
            "tested": db.q1("SELECT COUNT(*) n, COALESCE(SUM(status='passed'),0) ok FROM experiments "
                            "WHERE status IN ('passed','failed') AND completed_at>?", (since,)),
            "budget": budget_status()}


def failing_sources() -> list[dict]:
    """Data sources that fail now, of the symbols the desk follows."""
    from .marketdata import store
    from .worker import market_symbols
    cfg = load_config()
    followed = {s for symbols in market_symbols().values() for s in symbols}
    if cfg.market_data_mode != "synthetic" and not cfg.alpaca_configured:
        followed -= set(settings.get("universe")["NASDAQ"])  # already covered by the "not configured" alert
    return [d for d in store.status_all() if not d["ok"] and d["key"].split(":", 1)[-1] in followed]


_CLOSE = "SELECT ts, close FROM bars WHERE symbol=? AND timeframe='15m' AND ts<=? ORDER BY ts DESC LIMIT 1"


def _last_close(symbol: str, now: float):
    """The newest 15-minute close, or None when it is missing or old."""
    from .marketdata import freshness
    venue = venues.venue_of(symbol)
    last = db.q1(_CLOSE, (symbol, freshness.published_cutoff(venue, now)))
    return last if last and freshness.bars_current(venue, last["ts"], now, 2) else None


def _day_move(symbol: str, now: float) -> dict | None:
    """The newest close against the session before, or against a day earlier for crypto. None unless both are stored and current."""
    if db.get_meta(f"basis_hold:{symbol}") or db.get_meta(f"refresh:{symbol}:15m"):
        return None  # closes from before and after a split may be mixed
    last = _last_close(symbol, now)
    if not last:
        return None
    due = last["ts"] - 86400 if venues.venue_of(symbol) == "CRYPTO" else venues.last_close_before(last["ts"] // 86400 * 86400) - 900
    first = db.q1(_CLOSE, (symbol, due))
    if not first or due - first["ts"] > 1800:
        return None
    return {"change": last["close"] / first["close"] - 1, "at": last["ts"] + 900, "since": first["ts"] + 900}


def briefing(now: float, operator: bool = False) -> list[dict]:
    """Everything a summary of the desk may say: facts from stored records, each with its source and time.

    The page words them itself (web/summary-model.mjs), and the AI summary may only rephrase them (agent/summary.py).
    Private facts are for the operator: headlines are licensed, and a visitor does not see which jobs fail."""
    from .marketdata import events
    from .research import regimes
    from .trading import ledger, risk
    from .worker import market_symbols
    facts: list[dict] = []

    def fact(id: str, source: str, at: float, **values) -> None:
        facts.append({"id": id, "kind": id.split(":")[0], "source": source, "at": at, **values})

    d, day = _day(now), now - 86400
    snap, before, closed = d["snap"], d["before"], d["closed"]
    limits, agent, benchmarks = settings.get("risk"), settings.get("agent"), settings.get("benchmarks")
    if snap:
        known = before["ts"] < snap["ts"]  # a first record, or none for a day, shows no change
        # Each benchmark is scaled from its own start, so two different ones cannot be compared.
        switched = db.q1("SELECT 1 FROM audit_log WHERE action='settings.benchmarks' AND ts>=? "
                         "AND json_extract(detail,'$.account') IS NOT NULL", (before["ts"],))
        fact("account", "account records", snap["ts"], since=before["ts"], equity=snap["equity"],
             change=snap["equity"] / before["equity"] - 1 if known else None,
             total=snap["equity"] / float(db.get_meta("initial_capital")) - 1, benchmark=benchmarks["account"],
             benchmark_change=snap["benchmark_equity"] / before["benchmark_equity"] - 1
             if known and snap["benchmark_equity"] and before["benchmark_equity"] and not switched else None)

    held = {p["symbol"] for p in ledger.sleeve_positions() if p["strategy_id"] != ledger.OPERATOR_SLEEVE}
    main = [benchmarks["NASDAQ"], benchmarks["CRYPTO"]]
    moves = {s: _day_move(s, now) for symbols in market_symbols().values() for s in symbols}
    fresh = sorted((s for s in moves if moves[s] and s not in main), key=lambda s: -abs(moves[s]["change"]))
    for role, symbols in (("benchmark", [s for s in main if moves.get(s)]), ("held", [s for s in fresh if s in held][:4]),
                          ("watched", [s for s in fresh if s not in held][:3])):
        for s in symbols:
            fact(f"move:{s}", "15-minute closes", symbol=s, role=role, **moves[s])
    for m in regimes.markets()[0]:
        if m["label"] and now - m["as_of"] < 6 * 86400:  # a long weekend is the longest normal gap
            fact(f"regime:{m['venue']}", "daily closes", m["as_of"], venue=m["venue"], symbol=m["symbol"], label=m["label"], since=m["since"])

    def trade(t):
        return {"symbol": t["symbol"], "pnl": t["pnl"]}
    fact("closed", "trade records", now, n=len(closed), pnl=sum(t["pnl"] for t in closed),
         best=trade(max(closed, key=lambda t: t["pnl"])) if closed else None,
         worst=trade(min(closed, key=lambda t: t["pnl"])) if closed else None)
    fact("tested", "research records", now, n=d["tested"]["n"], ok=d["tested"]["ok"])
    fact("live", "strategy records", now, strategies=d["live"]["s"], probes=d["live"]["p"])
    started, retired = _changed(day, now)
    for s in started:
        fact(f"started:{s['id']}", "strategy records", s["activated_at"], strategy=s["id"], name=f"{s['name']} v{s['version']}", probe=bool(s["probe"]))
    for s in retired:
        fact(f"retired:{s['id']}", "strategy records", s["retired_at"], strategy=s["id"], name=f"{s['name']} v{s['version']}",
             probe=bool(s["probe"]), reason=s["retire_reason"])
    for r in db.q("SELECT symbol, max(ts) ts FROM earnings WHERE ts>? AND ts<=? GROUP BY symbol ORDER BY 2 DESC", (now - 7 * 86400, now)):
        if r["symbol"] in held:
            fact(f"earnings:{r['symbol']}", "SEC filings", r["ts"], symbol=r["symbol"])

    wrong = {key: title for key, (title, _, _) in _problems(now, {}).items()}
    hb = db.q1("SELECT heartbeat_at FROM worker_lock WHERE id=1")
    if not (hb and now - hb["heartbeat_at"] < 60):  # the dashboard's rule; Discord waits longer
        wrong["worker"] = WORKER_DOWN
    if agent["emergency_stop"]:
        wrong["emergency_stop"] = "Emergency stop is on"
    elif agent["paused"]:
        wrong["paused"] = "The agent is paused"
    for key, title in wrong.items():
        fact(f"problem:{key}", "desk records", now, what=key, title=title)
    eb = ledger.equity_breakdown()
    if eb["equity"] > 0 and not eb["unpriced"]:  # a position without a price makes all three wrong
        peak, _ = risk.peak_and_day_start(now, eb["equity"])
        fact("drawdown", "account records", now, value=1 - eb["equity"] / peak, limit=limits["max_drawdown_pct"])
        fact("exposure", "account records", now, value=eb["gross"] / eb["equity"], limit=limits["max_gross_pct"])
        sizes = {s: v["gross"] for s, v in eb["positions"].items()}
        for p in ledger.sleeve_positions(ledger.OPERATOR_SLEEVE):  # idle cash has its own limit
            sizes[p["symbol"]] -= p["qty"] * eb["positions"][p["symbol"]]["mark"]
        if held:
            top = max(held, key=sizes.get)
            fact("largest", "account records", now, symbol=top, value=sizes[top] / eb["equity"], limit=limits["max_position_pct"])
    stale = [s for s in moves if not moves[s] and not _last_close(s, now)]  # a current price without an earlier one is not old
    if stale or eb["unpriced"]:
        fact("stale", "15-minute closes", now, n=len(stale), of=len(moves), held=[s for s in stale if s in held], unpriced=eb["unpriced"])
    failing = failing_sources()
    if failing:
        fact("sources", "worker records", now, n=len(failing), symbols=sorted({f["key"].split(":", 1)[-1] for f in failing}))

    stocks = venues.describe_session(now)["NASDAQ"]
    when = stocks.get("closes_at") or stocks.get("opens_at")
    if when:
        fact("stocks", "exchange calendar", now, open=stocks["open"], when=when)
        for x in venues.special_days(now):
            if x["early"] and x["at"] <= now:
                continue  # that early close is over
            fact(f"holiday:{x['date']}", "exchange calendar", now, when=x["at"], early=x["early"])
    fed = events.calendar()["fed_next"]
    if fed:
        fact("fed", "Federal Reserve calendar", now, when=float(fed))
    if not wrong.keys() & {"worker", "paused", "emergency_stop"}:
        status = db.row_dict(db.q1("SELECT * FROM agent_status WHERE id=1"), ["next_actions"])
        for a in (status and status["next_actions"]) or []:
            if a.get("kind") == "research" and a["at"] > now:
                fact(f"research:{a['venue']}", "worker records", status["updated_at"], venue=a["venue"], when=a["at"])

    if operator:
        for r in db.q("SELECT name, last_started_at FROM jobs WHERE last_status='error' AND last_started_at>? ORDER BY name", (now - 26 * 3600,)):
            fact(f"job:{r['name']}", "worker records", r["last_started_at"], private=True, name=r["name"])
        for h in events.headlines(sorted(held) or None, days=2, limit=6):
            fact(f"news:{h['id']}", "news feed", h["ts"], private=True, headline=h["headline"], symbols=h["symbols"])
    return facts


def recap(now: float, problems: list[str]) -> dict:
    d = _day(now)
    snap, closed, live, done, b = d["snap"], d["closed"], d["live"], d["tested"], d["budget"]
    summary, fields = "", {}
    if snap:
        day = round(snap["equity"] / d["before"]["equity"] - 1, 4)
        summary = "Up in the last 24 hours. " if day > 0 else "Down in the last 24 hours. " if day < 0 else "Flat in the last 24 hours. "
        fields = {"Account": f"${snap['equity']:,.0f}", "24_hours": f"{day:+.2%}",
                  "Since_start": f"{snap['equity'] / float(db.get_meta('initial_capital')) - 1:+.2%}",
                  "Invested": f"{snap['gross'] / snap['equity']:.0%}"}
        if snap["idle_value"]:
            fields["Idle_cash_in_QQQ"] = f"${snap['idle_value']:,.0f}, {_usd(snap['idle_pnl'])} since start"
    fields["Closed_trades"] = f"{len(closed)}, {_usd(sum(t['pnl'] for t in closed))} after costs" if closed else "None"
    if len(closed) > 1:
        for name, t in (("Best_trade", max(closed, key=lambda t: t["pnl"])), ("Worst_trade", min(closed, key=lambda t: t["pnl"]))):
            fields[name] = f"{t['symbol']} {_usd(t['pnl'])}"
    fields |= {"Live": f"Strategies: {live['s']}, probes: {live['p']}", "Ideas_tested": f"{done['n']}, passed: {done['ok']}",
               "AI_cost_this_month": f"${b['month_spent']:.2f} of ${b['monthly_cap']:.2f}", "Open_problems": "\n".join(problems)}
    summary += "Check the open problems below." if problems else "Nothing needs you."
    return _card(PURPLE, f"Daily recap, {time.strftime('%d %b %Y', time.gmtime(now))}", summary, **fields)


def _usd(v: float) -> str:
    return f"{'-' if v < 0 else '+'}${abs(v):,.2f}"


def tick(urls: dict[str, str], failing: dict[str, float]) -> bool:
    """One poll. Each channel's progress is saved only after its own send worked, so a failed message
    is retried and one broken webhook cannot hold back or repeat the others."""
    now, ok = clock.now(), True
    # First run: start from now instead of replaying history.
    state = db.loads(db.get_meta(STATE)) or {"at": now - SETTLE_SEC, "active": {}, "recap": _recap_day(now), "greeted": []}

    def deliver(channel: str, cards: list[dict], **progress) -> None:
        nonlocal state, ok
        if cards and not send(urls[channel], cards):
            ok = False
            return
        state = {**state, **progress}
        db.set_meta(STATE, db.dumps(state))

    for name, url in urls.items():
        greeted = state.get("greeted", ["alerts"])  # state from before there were several channels
        if name not in greeted and (name == "alerts" or url != urls["alerts"]):
            here = "; ".join(what for c, what in CHANNELS.items() if urls[c] == url)
            deliver(name, [_card(GREEN, "QuantDesk alerts are on", f"This channel gets: {here}.")], greeted=greeted + [name])
    problems = _problems(now, failing)
    titles = {key: p[0] for key, p in problems.items()}
    deliver("alerts", _trouble(state["active"], problems), active=titles)
    deliver("strategies", _moves(state["at"], now - SETTLE_SEC), at=now - SETTLE_SEC)
    if state["recap"] < _recap_day(now):
        deliver("recap", [recap(now, list(titles.values()))], recap=_recap_day(now))
    return ok


def _run(urls: dict[str, str]) -> None:
    failing: dict[str, float] = {}
    while True:
        ok = False
        try:
            ok = tick(urls, failing)
        except Exception:
            log.error("alerts: %s", traceback.format_exc())
        time.sleep(POLL_SEC if ok else RETRY_SEC)


def start() -> None:
    cfg = load_config()
    main = cfg.discord_webhook_url
    if not main:
        return
    if not WEBHOOK.fullmatch(main):
        log.error("QD_DISCORD_WEBHOOK_URL is not a Discord webhook URL; alerts stay off")
        return
    urls = {"alerts": main, "strategies": cfg.discord_strategies_webhook_url or main, "recap": cfg.discord_recap_webhook_url or main}
    for name, url in urls.items():
        if not WEBHOOK.fullmatch(url):
            log.error("The Discord webhook URL for %s is not valid; using the main channel", name)
            urls[name] = main
    threading.Thread(target=_run, args=(urls,), daemon=True, name="alerts").start()
