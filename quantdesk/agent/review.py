"""Review: compare live paper outcomes with what was expected at approval time.

Deterministic checks run first (and can retire/reduce on their own); the analyst then
explains and may choose continue / reduce / retire / increase within bounds.
"""
from __future__ import annotations

import logging
import math
import time
import traceback

import numpy as np

from .. import clock, db, settings
from ..marketdata import events
from ..marketdata.freshness import signal_usable_after
from ..research import backtest as B
from ..trading import costs, sizing
from ..research.experiment import build_panel
from ..research.strategy import compute_signals, entry_weight
from ..trading import ledger, live
from ..units import normalize_invalidation
from ..venues import VENUES
from . import journal
from .analyst import RulesAnalyst, get_analyst
from .llm import BudgetExceeded, LLMError

log = logging.getLogger(__name__)


def live_stats(strat: dict) -> dict:
    sid = strat["id"]
    se = ledger.sleeve_equity(sid, strat["allocation"])
    end = strat["retired_at"] if strat.get("status") == "retired" and strat.get("retired_at") else clock.now()
    days = max(0.0, (end - (strat["activated_at"] or strat["created_at"])) / 86400)
    completed = db.q1("SELECT count(*) n FROM completed_trades WHERE strategy_id=?", (sid,))["n"]
    if (db.loads(strat["spec"]) or {}).get("direction") == "pair":
        completed //= 2  # both halves are one trade, as in the test
    fills = db.q1("SELECT COUNT(*) n, COALESCE(SUM(f.fee),0) fees FROM fills f JOIN orders o ON o.id=f.order_id "
                  "WHERE o.strategy_id=?", (sid,))
    ret = ledger.unit_value(sid, strat["allocation"], se["equity"]) - 1
    slip = db.q1("SELECT AVG(f.slippage_bps) s, AVG(f.spread_bps) sp FROM fills f JOIN orders o ON o.id=f.order_id "
                 "WHERE o.strategy_id=?", (sid,))
    peak = ledger.sleeve_peak(sid, strat["allocation"], se["equity"])
    return {"days_live": round(days, 2), "equity": round(se["equity"], 2), "return": ret,
            "drawdown": (se["equity"] - peak) / peak if peak > 0 else 0.0,
            "realized": round(se["realized"], 2), "unrealized": round(se["unrealized"], 2),
            "fees": round(fills["fees"], 2), "fills": fills["n"], "closed_trades": completed,
            "avg_slippage_bps": round(slip["s"], 2) if slip["s"] is not None else None,
            "avg_spread_bps": round(slip["sp"], 2) if slip["sp"] is not None else None}


def hold_return(strat: dict) -> float | None:
    """Buying the same symbols in equal parts when the strategy started, before costs. None when any of them has no price."""
    spec = db.loads(strat["spec"]) or {}
    if spec.get("direction") in ("short", "pair") or not spec.get("universe"):
        return None
    v = VENUES[strat["venue"]]
    start, end = strat["activated_at"] or strat["created_at"], strat["retired_at"] or clock.now()
    returns = []
    for symbol in spec["universe"]:
        first = db.q1("SELECT ts, open FROM bars WHERE symbol=? AND timeframe=? AND ts>=? ORDER BY ts LIMIT 1", (symbol, v.timeframe, start))
        # ts is the bar's open, so its close is known one bar later.
        last = db.q1("SELECT ts, close FROM bars WHERE symbol=? AND timeframe=? AND ts<=? ORDER BY ts DESC LIMIT 1", (symbol, v.timeframe, end - v.bar_seconds))
        if not first or not last or last["ts"] < first["ts"]:
            return None
        returns.append(last["close"] / first["open"] - 1)
    return sum(returns) / len(returns)


def behavior(strat: dict) -> dict:
    """What the frozen rules and the sealed test led to expect, beside what paper trading recorded."""
    from ..trading.autopsy import autopsies
    spec, venue = db.loads(strat["spec"]) or {}, VENUES[strat["venue"]]
    expected = db.loads(strat["expectations"], {}) or {}
    window = (expected.get("windows") or {}).get("test") or {}
    cost = settings.get("costs")[strat["venue"]]
    sid, max_bars = strat["id"], spec.get("max_hold_bars")
    # shortcut: the newest 200 trades, enough until a strategy closes more than that
    held = [(t["closed_at"] - t["opened_at"]) / 86400 for t in autopsies(200, sid)]
    exits = db.q("SELECT o.reason, COUNT(*) n FROM orders o WHERE o.strategy_id=? AND o.side NOT IN (?,?) "
                 "AND EXISTS (SELECT 1 FROM fills f WHERE f.order_id=o.id) GROUP BY o.reason ORDER BY n DESC, o.reason", (sid, *costs.OPENS))
    paid = db.q1("SELECT AVG(COALESCE(f.spread_bps,0)/2+f.slippage_bps) bps, COUNT(f.slippage_bps) n FROM fills f "
                 "JOIN orders o ON o.id=f.order_id WHERE o.strategy_id=?", (sid,))
    return {"max_hold_bars": max_bars, "max_hold_hours": max_bars * venue.bar_seconds / 3600 if max_bars else None,
            "max_hold_days": max_bars / venue.bars_per_day if max_bars else None,  # sessions, not 24-hour days
            "avg_hold_days": sum(held) / len(held) if held else None,
            "trades_measured": len(held) // (2 if spec.get("direction") == "pair" else 1),  # as live_stats counts them
            "test_trades": (expected.get("test") or {}).get("n_trades"),
            "test_days": (window["end"] - window["start"]) / 86400 if {"start", "end"} <= window.keys() else None,
            "exit_rules": {"exit rule": bool(spec.get("exit") or spec.get("code")), "stop-loss": spec.get("stop_loss_pct"),
                           "take-profit": spec.get("take_profit_pct"), "time limit": max_bars,
                           "rotation": spec.get("top_k") if spec.get("rank_by") else None},
            "exits": [dict(r) for r in exits],
            "assumed_cost_bps": cost["backtest_half_spread_bps"] + cost["base_slippage_bps"],
            "paid_cost_bps": paid["bps"], "fills_measured": paid["n"]}


def shadow_backtest(strat: dict) -> dict | None:
    """Replay the frozen rules over the live period (bars since activation)."""
    spec = db.loads(strat["spec"])
    venue = strat["venue"]
    bench = settings.get("benchmarks")[venue]
    panel = build_panel(venue, spec["universe"], bench)
    ts = panel["ts"]
    act = strat["activated_at"] or strat["created_at"]
    start = int(np.searchsorted(ts, act))
    if len(ts) - start < 2:
        return None
    sig = compute_signals(spec, spec.get("fixed_params") or {}, panel)
    r = B.run(spec, panel, sig, settings.get("costs")[venue], start, len(ts), capital=strat["allocation"] or 1.0,
              policy=sizing.policy(venue, ledger.equity_breakdown()["equity"]),
              execution=settings.get("execution"), usable_after=signal_usable_after(venue), max_participation=settings.get("risk")["max_participation"])
    return {"bars": len(ts) - start, "total_return": r.metrics["total_return"], "n_trades": r.metrics["n_trades"],
            "max_drawdown": r.metrics["max_drawdown"]}


def expected_band(strat: dict, days: float) -> dict | None:
    exp = db.loads(strat["expectations"], {})
    t = exp.get("test") or {}
    if not t or not t.get("n_bars"):
        return None
    v = VENUES[strat["venue"]]
    years = days / 365.0
    mu = t.get("cagr", 0.0)
    vol = t.get("ann_vol", 0.0)
    exp_ret = (1 + mu) ** years - 1 if mu > -1 else -1
    sd = vol * math.sqrt(max(years, 1e-9))
    return {"expected_return": exp_ret, "sd": sd, "low_2_5sd": exp_ret - 2.5 * sd, "test_max_drawdown": t.get("max_drawdown"),
            "periods_per_year": v.periods_per_year}


def review_strategy(strat: dict, analyst=None) -> dict:
    analyst = analyst or get_analyst()
    st = live_stats(strat)
    band = expected_band(strat, st["days_live"])
    inval = normalize_invalidation(db.loads(strat["invalidation"], {}) or {})
    flags = []
    max_dd = inval.get("max_live_drawdown_pct")
    if max_dd and st["drawdown"] <= -max_dd:
        flags.append(f"live drawdown {st['drawdown']:.1%} breached the recorded limit -{max_dd:.1%}")
    if band and st["closed_trades"] >= (inval.get("min_trades_before_judging") or 5) and st["return"] < band["low_2_5sd"]:
        flags.append(f"live return {st['return']:+.2%} is below the expectation band low {band['low_2_5sd']:+.2%}")
    try:
        shadow = shadow_backtest(strat)
    except Exception as e:
        shadow = {"error": str(e)[:200]}
    rs = settings.get("research")
    allowed_increase = (st["days_live"] >= rs["min_live_days_before_increase"] and not flags
                        and strat["allocation"] < strat["approved_allocation"] - 1)
    ctx = {"strategy": {k: strat[k] for k in ("id", "name", "version", "venue", "allocation", "approved_allocation",
                                              "thesis", "exit_plan")},
           "invalidation": inval, "expectations": db.loads(strat["expectations"], {}), "expected_band": band,
           "live": st, "shadow_backtest": shadow, "auto_flags": flags, "allowed_increase": allowed_increase,
           "positions": ledger.sleeve_positions(strat["id"]),
           "headlines": [{"at": time.strftime("%Y-%m-%d %H:%M", time.gmtime(n["ts"])), "symbols": n["symbols"],
                          "headline": n["headline"]}
                         for n in events.headlines(db.loads(strat["spec"])["universe"], days=2, limit=8)],
           "recent_fills": [dict(r) for r in db.q("SELECT f.* FROM fills f JOIN orders o ON o.id=f.order_id WHERE "
                                                  "o.strategy_id=? ORDER BY f.id DESC LIMIT 10", (strat["id"],))]}
    try:
        rev, call_id = analyst.review(ctx)
        author = analyst.author
    except (BudgetExceeded, LLMError):
        rev, call_id = RulesAnalyst().review(ctx)
        author = "rules"
    action = rev["action"]
    # deterministic overrides: a breached drawdown limit always retires
    if any("drawdown" in f for f in flags):
        action = "retire"
    if action == "increase" and not allowed_increase:
        action = "continue"
    eq = ledger.equity_breakdown()["equity"]
    new_alloc = strat["allocation"]
    # missing -> default sizing; present but unusable (negative, zero, NaN, inf, text) -> never grows exposure
    req = rev.get("new_allocation_pct")
    bad_req = req is not None and not (isinstance(req, (int, float)) and not isinstance(req, bool)
                                       and math.isfinite(req) and req > 0)
    if bad_req:
        req = None
        if action == "increase":
            action = "continue"
    retire_reason = "; ".join(flags) if flags else "analyst review concluded the thesis no longer holds."
    if action == "reduce":
        new_alloc = min(strat["allocation"] * 0.5, req * eq) if req else strat["allocation"] * 0.5
        sleeve = ledger.sleeve_equity(strat["id"], new_alloc)["equity"]  # entries are sized on this, P&L included
        biggest = entry_weight(db.loads(strat["spec"]), 1e-9) * sleeve  # tiny vol -> its largest weight
        min_order = settings.get("risk")["min_order_usd"]
        if biggest < min_order:  # it could never open a position again: stop it cleanly instead
            action = "retire"
            retire_reason = (f"the review cut its allocation to ${new_alloc:,.2f}, so its largest entry "
                             f"(${biggest:,.2f}) is below the ${min_order:,.0f} minimum order; its holdings are sold.")
    elif action == "increase":
        req = req or strat["approved_allocation"] / eq
        new_alloc = min(req * eq, strat["approved_allocation"], settings.get("risk")["max_strategy_pct"] * eq,
                        strat["allocation"] + live.allocation_room(eq))  # never beyond the total-allocation limit
        new_alloc = max(new_alloc, strat["allocation"])
    did = db.ex("INSERT INTO decisions(ts, kind, subject_type, subject_id, rationale, details, author, llm_call_id) "
                "VALUES(?,?,?,?,?,?,?,?)", (clock.now(), f"review_{action}", "strategy", strat["id"], rev["journal"],
                                            db.dumps({"live": st, "shadow": shadow, "flags": flags, "band": band,
                                                      "lessons": rev.get("lessons", []), "new_allocation": new_alloc}),
                                            author, call_id))
    if action == "retire":
        live.retire_strategy(strat, f"Retiring {strat['name']} v{strat['version']}: {retire_reason}")
        db.ex("UPDATE strategies SET last_review_at=? WHERE id=?", (clock.now(), strat["id"]))
        title = f"Retired {strat['name']} v{strat['version']}"
    else:
        with db.tx():
            ledger.mark_sleeve_peak(strat["id"], strat["allocation"], new_alloc)
            db.ex("UPDATE strategies SET allocation=?, last_review_at=? WHERE id=?", (new_alloc, clock.now(), strat["id"]))
        title = {"continue": f"Review: keeping {strat['name']} v{strat['version']}",
                 "reduce": f"Reduced exposure: {strat['name']} v{strat['version']}",
                 "increase": f"Increased allocation: {strat['name']} v{strat['version']}"}[action]
    body = rev["journal"]
    if bad_req:
        body += f"\nIgnored an invalid allocation request ({rev.get('new_allocation_pct')!r})."
    if action == "retire" and rev["action"] != "retire":
        body += f"\nRetired instead of {rev['action']}: {retire_reason}"
    if action in ("reduce", "increase"):
        body += f"\nAllocation ${strat['allocation']:,.0f} -> ${new_alloc:,.0f} (applies to new entries)."
    journal.write("review", title, body, refs={"strategy_id": strat["id"], "decision_id": did}, author=author,
                  llm_call_id=call_id)
    from .research_loop import _save_beliefs
    _save_beliefs(rev.get("beliefs", []), strat["venue"], author, call_id)
    return {"action": action, "flags": flags}


def review_all(analyst=None) -> list[dict]:
    """Review every live strategy; one failing review never blocks the others or fails silently."""
    out = []
    # 'incubating' strategies are funded-but-waiting (allocation 0) and haven't traded: nothing to review yet
    for s in db.q("SELECT * FROM strategies WHERE status='active'"):
        s = dict(s)
        try:
            out.append(review_strategy(s, analyst))
        except Exception as e:
            log.error("review of strategy %s failed: %s", s["id"], traceback.format_exc())
            journal.write("system", f"Review of {s['name']} v{s['version']} failed",
                          f"{type(e).__name__}: {e}"[:1500] + "\n\nThe strategy keeps trading under its frozen rules and "
                          "the risk engine; the review is retried tomorrow.", refs={"strategy_id": s["id"]},
                          author="system")
    return out
