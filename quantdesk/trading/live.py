"""Live (paper) execution of approved strategies on each newly closed bar."""
from __future__ import annotations

import ast
import datetime as dt
from . import sizing

import numpy as np

from .. import clock, db, settings
from ..config import load_config
from ..agent import journal
from ..marketdata import freshness
from ..research import dsl
from ..research.backtest import StepView
from ..research.experiment import build_panel
from ..research.strategy import PosState, compute_signals, dsl_columns, entry_weight, short_symbols, step, with_spread
from ..venues import VENUES, qty_decimals
from . import costs, ledger, oms


def _bar_label(venue: str, ts: int) -> str:
    d = dt.datetime.fromtimestamp(ts, dt.timezone.utc)
    return d.strftime("%Y-%m-%d %H:%M UTC") + " 15-minute bar"


def explain(expr: str, panel: dict, params: dict, t: int, j: int, ppy: float, spec: dict) -> list[str]:
    """Values of each comparison inside an expression at bar t for symbol column j."""
    market_col, rank_ex = dsl_columns(spec, panel)  # same columns as compute_signals
    panel = with_spread(spec, panel)
    out = []
    try:
        tree = ast.parse(expr, mode="eval")
    except SyntaxError:
        return out
    for node in ast.walk(tree):
        if isinstance(node, ast.Compare) and len(node.ops) == 1:
            left, right = ast.unparse(node.left), ast.unparse(node.comparators[0])
            try:
                lv = dsl.evaluate(left, panel, params, ppy, market_col, rank_exclude=rank_ex)
                rv = dsl.evaluate(right, panel, params, ppy, market_col, rank_exclude=rank_ex)
                lval = lv[t, j] if isinstance(lv, np.ndarray) else lv
                rval = rv[t, j] if isinstance(rv, np.ndarray) else rv
                op = {ast.Lt: "<", ast.LtE: "<=", ast.Gt: ">", ast.GtE: ">="}[type(node.ops[0])]
                truth = {"<": lval < rval, "<=": lval <= rval, ">": lval > rval, ">=": lval >= rval}[op]
                out.append(f"{left} = {lval:.6g} {op} {right} = {rval:.6g} -> {'true' if truth else 'false'}")
            except Exception:
                continue
            if len(out) >= 6:
                break
    return out


def _load_states(sid: int, universe: list[str]) -> dict[str, PosState]:
    rows = {r["symbol"]: r for r in db.q("SELECT * FROM strategy_state WHERE strategy_id=?", (sid,))}
    out = {}
    for s in universe:
        r = rows.get(s)
        out[s] = PosState(bool(r["in_position"]), r["entry_price"], r["entry_bar"], r["bars_held"], r["pending_side"]) if r else PosState()
    for o in oms.open_orders():
        if o["strategy_id"] == sid and o["symbol"] in out:
            out[o["symbol"]].pending = "buy" if o["side"] in costs.OPENS else "sell"
    return out


def _save_states(sid: int, states: dict[str, PosState], bar: int) -> None:
    with db.tx():
        for s, st in states.items():
            db.ex("INSERT INTO strategy_state(strategy_id, symbol, in_position, entry_price, entry_bar, bars_held, updated_bar, pending_side) "
                  "VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(strategy_id, symbol) DO UPDATE SET in_position=excluded.in_position, "
                  "entry_price=excluded.entry_price, entry_bar=excluded.entry_bar, bars_held=excluded.bars_held, "
                  "updated_bar=excluded.updated_bar, pending_side=excluded.pending_side",
                  (sid, s, int(st.in_position), st.entry_price, st.entry_bar, st.bars_held, bar, st.pending))


def evaluate_strategy(strat: dict) -> dict:
    sid = strat["id"]
    current = db.q1("SELECT status FROM strategies WHERE id=?", (sid,))
    if not current or current["status"] != "active" or db.get_meta(f"flatten_pending:{sid}"):
        return {"status": "inactive"}
    spec = db.loads(strat["spec"])
    if spec.get("kind") == "code" and load_config().sandbox_mode not in ("spool", "local"):
        # Python is switched off: its rules (exits and stops included) can't run, so sell rather than abandon.
        # 'local' that fails its isolation probe raises and is retried instead: that can be temporary.
        retire_strategy(strat, "Python strategies are disabled on this desk (QD_SANDBOX_MODE), so its rules, "
                               "exits and stop-losses can no longer be evaluated. Selling its holdings.", "system")
        journal.write("system", f"Retired Python strategy {strat['name']} v{strat['version']}",
                      "Its rules are Python code, and the Python sandbox is disabled (QD_SANDBOX_MODE=disabled, the "
                      "default). Without it no exit or stop-loss could fire, so the strategy is retired and its holdings are sold. To keep Python strategies, "
                      "run the sandbox container and set QD_SANDBOX_MODE=spool before starting the worker.",
                      refs={"strategy_id": sid}, author="rules")
        return {"status": "retired"}
    params = spec.get("fixed_params") or {}
    venue = strat["venue"]
    v = VENUES[venue]
    now = clock.now()
    expected = freshness.expected_last_bar(venue, now)
    last_done = strat["last_signal_bar"] or 0
    if last_done >= expected:
        return {"status": "up_to_date"}
    bench = settings.get("benchmarks")[venue]
    panel = build_panel(venue, spec["universe"], bench, end_ts=expected)
    if len(panel["ts"]) == 0 or int(panel["ts"][-1]) != expected:
        journal.write("data", f"{strat['name']}: waiting for the {_bar_label(venue, expected)}",
                      f"The bar needed for today's decision is not stored yet (latest: "
                      f"{_bar_label(venue, int(panel['ts'][-1])) if len(panel['ts']) else 'none'}). "
                      "No signals are evaluated and no orders are sent until it arrives.",
                      refs={"strategy_id": sid}, author="rules", dedupe_key=f"wait:{sid}:{expected}")
        return {"status": "data_missing"}
    t = len(panel["ts"]) - 1
    syms = panel["symbols"]
    missing = [s for s in spec["universe"] if not np.isfinite(panel["close"][t, syms.index(s)])]
    if missing:
        journal.write("data", f"{strat['name']}: incomplete data for {_bar_label(venue, expected)}",
                      f"No closing price for {', '.join(missing)}. Skipping unavailable symbols and "
                      "incomplete rankings. Independent signals remain eligible.", refs={"strategy_id": sid}, author="rules",
                      dedupe_key=f"partial:{sid}:{expected}")
        if len(missing) == len(spec["universe"]):
            return {"status": "data_partial", "missing": missing}
    if last_done:
        missed = int(((panel["ts"] > last_done) & (panel["ts"] < expected)).sum())
        if missed > 0:
            journal.write("system", f"{strat['name']}: {missed} bar(s) not evaluated during downtime",
                          f"The worker was not running for {missed} bar close(s) since {_bar_label(venue, last_done)}. "
                          "Those decisions are not replayed (no back-dated trades); position states are carried forward "
                          "and the latest bar is evaluated now.", refs={"strategy_id": sid}, author="rules",
                          dedupe_key=f"missed:{sid}:{expected}")
    sig = compute_signals(spec, params, panel)
    cols = [syms.index(s) for s in spec["universe"]]
    states = _load_states(sid, spec["universe"])
    st_list = [states[s] for s in spec["universe"]]
    close_row = panel["close"][t, cols]
    res = step(spec, st_list, t, StepView(sig, cols), close_row, expected + v.bar_seconds)
    # One transaction: a crash between saving position state and creating its order must not
    # leave the strategy marked long with no order (the retry would then see nothing to do).
    with db.tx():
        invalidated = {spec["universe"][k] for k in res.cancel}
        invalidated.update(spec["universe"][k] for k, _ in res.exit)
        for order in oms.open_orders():
            if order["strategy_id"] == sid and order["symbol"] in invalidated and order["side"] in costs.OPENS:
                oms.close_order(order, "cancelled", "Entry invalidated before completion.")
        _save_states(sid, states, expected)
        sleeve = ledger.sleeve_equity(sid, strat["allocation"])
        created = []
        exited_syms: set[str] = set()
        label = _bar_label(venue, expected)
        shorts = short_symbols(spec)
        for k, reason in res.exit:
            s = spec["universe"][k]
            qty = ledger.sleeve_qty(sid, s)
            if not qty:
                continue
            side = costs.closing(qty)
            ev = explain(spec.get("exit") or "", panel, params, t, cols[k], v.periods_per_year, spec) \
                if reason == "exit rule" else []
            pos = db.q1("SELECT avg_cost FROM positions WHERE strategy_id=? AND symbol=?", (sid, s))
            pnl = (close_row[k] / pos["avg_cost"] - 1) * (1 if qty > 0 else -1) if pos and pos["avg_cost"] else None
            rationale = (f"Exit signal for {s} at the {label} close ({close_row[k]:.6g}): {reason}."
                         + (f" Position is {pnl:+.1%} vs average {'cost' if qty > 0 else 'sale price'} {pos['avg_cost']:.6g}." if pnl is not None else "")
                         + ("\nRule values: " + "; ".join(ev) if ev else ""))
            o = oms.create_order(symbol=s, side=side, qty=abs(qty), reason=reason, rationale=rationale,
                                 idem_key=f"{sid}:{s}:{expected}:{side}", strategy_id=sid,
                                 signal_snapshot={"bar": expected, "close": float(close_row[k]), "rule_values": ev})
            created.append(o["id"])
            exited_syms.add(s)
        thesis = strat["thesis"]
        halves = []
        for k in res.enter:
            s = spec["universe"][k]
            side = "short" if s in shorts else "buy"
            col = cols[k]
            w = entry_weight(spec, sig.vol[t, col])
            notional = w * sleeve["equity"]
            px = close_row[k]
            dec = qty_decimals(venue, bool(settings.get("execution").get("fractional_shares")))
            qty = sizing.units(notional, px, dec)
            if qty <= 0 or notional < 1:
                states[s].flat()
                _save_states(sid, {s: states[s]}, expected)
                journal.write("decision", f"{strat['name']}: entry signal in {s} too small to trade",
                              f"Target weight {w:.1%} of ${sleeve['equity']:,.0f} sleeve is below one share/unit at {px:.6g}.",
                              refs={"strategy_id": sid}, author="rules", dedupe_key=f"small:{sid}:{s}:{expected}")
                continue
            ev = explain(spec.get("entry") or "", panel, params, t, col, v.periods_per_year, spec)
            exits = []
            if spec.get("exit"):
                exits.append(f"exit rule `{spec['exit']}` with {params}")
            if spec.get("stop_loss_pct"):
                exits.append(f"stop-loss at {'+' if s in shorts else '-'}{spec['stop_loss_pct']:.0%} from fill (on a bar close)")
            if spec.get("take_profit_pct"):
                exits.append(f"take-profit at {'-' if s in shorts else '+'}{spec['take_profit_pct']:.0%}")
            if spec.get("max_hold_bars"):
                exits.append(f"time stop after {spec['max_hold_bars']} bars")
            if spec.get("rank_by") and spec.get("top_k"):
                exits.append(f"rotation out of the top {spec['top_k']} by {spec['rank_by']}")
            # The gap between target and order is recorded here, where it arises, so no page has to guess at it.
            rounded = f", rounded down to {qty:g} whole share{'' if qty == 1 else 's'}: ~${qty * px:,.0f}" if dec == 0 and qty < notional / px else ""
            rationale = (f"{'Short entry' if s in shorts else 'Entry'} signal for {s} at the {label} close ({px:.6g}). Sizing {w:.1%} of the strategy's "
                         f"${sleeve['equity']:,.0f} capital (~${notional:,.0f}{rounded}).\n"
                         + ("Rule values: " + "; ".join(ev) + "\n" if ev else "")
                         + f"Thesis (recorded at approval): {thesis}\nWould exit on: " + "; ".join(exits) + ".")
            o = oms.create_order(symbol=s, side=side, qty=qty, reason="entry", rationale=rationale,
                                 idem_key=f"{sid}:{s}:{expected}:{side}", strategy_id=sid,
                                 signal_snapshot={"bar": expected, "close": float(px), "weight": w, "rule_values": ev, "target_value": float(notional)}
                                 | ({"size_note": f"Rounded down from {notional / px:.4g} to {qty:g}: orders use whole shares."} if rounded else {}))
            created.append(o["id"])
            halves.append((o, qty))
        if spec.get("direction") == "pair" and res.enter:
            _match_halves(sid, halves, dec)
        db.ex("UPDATE strategies SET last_signal_bar=? WHERE id=?", (expected, sid))
    reconcile_sleeve(strat, expected, skip_symbols=exited_syms)
    return {"status": "evaluated", "bar": expected, "orders": created,
            "entries": [spec["universe"][k] for k in res.enter], "exits": [spec["universe"][k] for k, _ in res.exit]}


def _match_halves(sid: int, halves: list[tuple], decimals: int) -> None:
    """Both halves of a pair open at the same share of their intended size, or neither opens."""
    share = min(o["qty"] / asked if o["status"] == "submitted" else 0.0 for o, asked in halves) if len(halves) == 2 else 0.0
    sizes = [(o, sizing.units(asked * share, 1, decimals)) for o, asked in halves]
    if not all(qty > 0 for _, qty in sizes):
        oms.cancel_other_half(sid)
        return
    for o, qty in sizes:
        if qty < o["qty"]:
            db.ex("UPDATE orders SET qty=?, status_note='sized down to match the other half of the pair' WHERE id=?", (qty, o["id"]))


def allocation_room(equity: float | None = None) -> float:
    """Capital still allocatable under the operator's total-allocation limit."""
    eq = ledger.equity_breakdown()["equity"] if equity is None else equity
    used = db.q1("SELECT COALESCE(SUM(allocation),0) a FROM strategies WHERE status IN ('active','incubating')")["a"]
    return max(0.0, settings.get("risk")["max_total_allocation_pct"] * eq - used)


DEPLOYMENT_RECHECK_SEC = 3600


def activate_waiting() -> list[int]:
    """Start strategies that were approved while the total-allocation limit was full."""
    lim = settings.get("risk")
    frac = settings.get("research")["incubation_fraction"]
    out = []
    for s in db.q("SELECT * FROM strategies WHERE status='incubating' AND allocation <= 0 ORDER BY id"):
        start = min(s["approved_allocation"] * (1.0 if s["probe"] else frac), allocation_room())
        if start < lim["min_order_usd"]:
            continue
        expectations = db.loads(s["expectations"]) or {}
        if "deployment" in expectations:
            from ..research import deployment
            prev = expectations["deployment"]
            # Recheck a rejected size at most hourly, even as equity moves.
            if prev.get("feasible") is False and clock.now() - prev.get("checked_at", 0) < DEPLOYMENT_RECHECK_SEC:
                continue
            result = deployment.evaluate(db.loads(s["spec"]), expectations, start, ledger.equity_breakdown()["equity"])
            result = dict(result, checked_at=clock.now())
            if expectations["deployment"] != result:
                expectations["deployment"] = result
                db.ex("UPDATE strategies SET expectations=? WHERE id=?", (db.dumps(expectations), s["id"]))
            if result["feasible"] is False:
                continue
        with db.tx() as conn:
            if start > allocation_room():
                continue
            now = clock.now()
            activated = conn.execute(
                "UPDATE strategies SET status='active', allocation=?, activated_at=?, last_signal_bar=? "
                "WHERE id=? AND status='incubating' AND allocation<=0",
                (start, now, freshness.expected_last_bar(s["venue"], now), s["id"]))
            if not activated.rowcount:
                continue  # retired during replay
            from . import forward
            forward.start(s["id"])
        journal.write("decision", f"Activated {s['name']} v{s['version']}",
                      f"Capital freed up under the total-allocation limit, so this approved strategy now trades with "
                      f"${start:,.0f} (approved ${s['approved_allocation']:,.0f}), starting on the next bar close.",
                      refs={"strategy_id": s["id"]}, author="rules")
        out.append(s["id"])
    return out


def reconcile_sleeve(strat: dict, bar: int, skip_symbols: set[str] | tuple[str, ...] = ()) -> None:
    """Keep state machine and holdings consistent (e.g. after rejected/expired orders)."""
    sid = strat["id"]
    states = {r["symbol"]: r for r in db.q("SELECT * FROM strategy_state WHERE strategy_id=?", (sid,))}
    closing = {r["symbol"] for r in db.q(
        "SELECT symbol FROM orders WHERE strategy_id=? AND side IN ('sell','cover') AND status IN ('intent','submitted','partially_filled')", (sid,))}
    for p in ledger.sleeve_positions(sid):
        if p["symbol"] in skip_symbols:
            continue
        st = states.get(p["symbol"])
        if (st is None or not st["in_position"] or st["pending_side"] == "sell") and p["symbol"] not in closing:
            oms.create_order(symbol=p["symbol"], side=costs.closing(p["qty"]), qty=abs(p["qty"]), reason="reconcile",
                             rationale=f"The strategy's rules are flat in {p['symbol']} but {p['qty']:g} is still held "
                                       "(an earlier exit did not complete). Closing it.",
                             idem_key=f"{sid}:{p['symbol']}:{bar}:reconcile", strategy_id=sid)


def flatten_strategy(strat: dict, reason: str, origin: str = "agent") -> list[int]:
    """Durable exit request: cancel entries, keep retrying until the sleeve is flat."""
    sid = strat["id"]
    with db.tx():
        if origin != "operator" and db.get_meta(f"flatten_pending:{sid}"):
            return []  # already closing; replacing an operator's request would cancel its exit during a stop
        # An exit already on its way stays: its replacement would have the same key and wait for the next minute.
        for row in db.q("SELECT * FROM orders WHERE strategy_id IS ? AND reason!='flatten' "
                        "AND status IN ('intent','submitted','partially_filled')", (sid or None,)):
            oms.close_order(dict(row), "cancelled", "Superseded by flatten request: " + reason)
        # Only a fresh operator instruction during this stop may override it.
        request = {"reason": reason, "origin": origin}
        if origin == "operator" and settings.get("agent")["emergency_stop"]:
            request["stop"] = db.get_meta("stop_generation") or "0"
        db.set_meta(f"flatten_pending:{sid}", db.dumps(request))
        db.ex("UPDATE strategy_state SET pending_side=CASE WHEN in_position THEN 'sell' END WHERE strategy_id=?", (sid,))
        return _submit_flatten(sid, reason, origin, request.get("stop"))


def _submit_flatten(sid: int, reason: str, origin: str, stop: str | None) -> list[int]:
    if settings.get("agent")["emergency_stop"] and stop != (db.get_meta("stop_generation") or "0"):
        return []
    out = []
    pending = {r["symbol"] for r in db.q(
        "SELECT symbol FROM orders WHERE strategy_id IS ? AND side IN ('sell','cover') "
        "AND status IN ('intent','submitted','partially_filled')", (sid or None,))}
    for p in ledger.sleeve_positions(sid):
        if p["symbol"] in pending:
            continue
        o = oms.create_order(symbol=p["symbol"], side=costs.closing(p["qty"]), qty=abs(p["qty"]), reason="flatten",
                             rationale=reason, idem_key=f"{sid}:{p['symbol']}:flatten:{stop or '-'}:{int(clock.now() // 60)}",
                             strategy_id=sid or None, origin=origin)  # sleeve 0 is idle cash, owned by no strategy
        out.append(o["id"])
    return out


def reconcile_flattening() -> None:
    """Retry exits without needing another signal bar, including retired strategies."""
    with db.tx():
        # Recover retirees from older versions that did not persist an exit request.
        for s in db.q("SELECT * FROM strategies s WHERE status='retired' "
                      "AND EXISTS(SELECT 1 FROM positions p WHERE p.strategy_id=s.id AND ABS(p.qty)>1e-12) "
                      "AND NOT EXISTS(SELECT 1 FROM meta m WHERE m.key='flatten_pending:' || s.id)"):
            flatten_strategy(dict(s), "Close remaining holdings of a retired strategy.")
        for r in db.q("SELECT key, value FROM meta WHERE key LIKE 'flatten_pending:%'"):
            sid = int(r["key"].split(":", 1)[1])
            req = db.loads(r["value"])
            if not ledger.sleeve_positions(sid):
                db.ex("DELETE FROM meta WHERE key=?", (r["key"],))
                continue
            _submit_flatten(sid, req["reason"], req["origin"], req.get("stop"))


def retire_strategy(strat: dict, reason: str, origin: str = "agent") -> list[int]:
    """Retirement and cancellation are one writer transaction, never a half-retired book."""
    with db.tx():
        # A second request still closes what is left, but the first date and reason stand.
        db.ex("UPDATE strategies SET status='retired', retired_at=?, retire_reason=? WHERE id=? AND status!='retired'",
              (clock.now(), reason, strat["id"]))
        return flatten_strategy(strat, reason, origin)
