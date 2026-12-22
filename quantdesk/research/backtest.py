"""Event-driven backtester (cash account, next-bar execution, shorts fully backed by cash).

Timing: signals use data up to the CLOSE of bar t; orders execute at the OPEN of bar
t+1+delay. Fills pay half-spread + square-root impact + venue fees. No position is ever
opened with information from the bar it trades on.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from ..marketdata.freshness import published_cutoff
from ..trading import costs as C, sizing, timing
from ..config import DEFAULT_SETTINGS
from ..trading.liquidity import estimates
from ..venues import VENUES
from . import metrics
from .strategy import PosState, Signals, entry_weight, short_symbols, step


@dataclass
class BTResult:
    equity: np.ndarray
    ts: np.ndarray
    trades: list[dict]
    metrics: dict
    exposure: float
    fees_paid: float
    slippage_paid: float
    open_positions: int
    benchmark: dict = field(default_factory=dict)


def liquidity_arrays(panel: dict, venue: str, lookback: int | None = None):
    """Same 20-day estimator as paper execution, using bars strictly BEFORE t."""
    ts = np.asarray(panel["ts"])
    cutoff = published_cutoff(venue, ts)
    close, volume = panel["close"], panel["volume"]
    adv = np.empty_like(close, dtype=float)
    sigma = np.empty_like(adv)
    # Paper execution reads each symbol's actual history, without panel gaps.
    for j in range(close.shape[1]):
        valid = np.isfinite(close[:, j]) & np.isfinite(volume[:, j])
        end = np.searchsorted(ts[valid], cutoff, side="right")
        a, s = estimates(close[valid, j], volume[valid, j], VENUES[venue].bars_per_day, lookback)
        adv[:, j], sigma[:, j] = a[end], s[end]
    return adv, sigma


def run(spec: dict, panel: dict, sig: Signals, costs_cfg: dict, start: int, end: int,
        capital: float = 100_000.0, delay: int = 0, liquidity=None,
        max_participation: float = 0.01, events: list | None = None, usable_after: int = 0, policy=None, execution=None, checkpoint=None,
        until: float | None = None) -> BTResult:
    """A signal on bar t is usable ``usable_after`` seconds after the bar closes (the venue's data delay;
    see ``freshness.signal_usable_after``) and fills at the first bar OPEN at or after that moment, which
    crosses session and weekend gaps. ``delay`` adds whole bars on top (the +1-bar stress test).
    ``events``, when given, receives one dict per signal, fill and skipped order (for the live replay)."""
    venue = spec["venue"]
    v = VENUES[venue]
    syms = panel["symbols"]
    N = len(syms)
    opn, cls = panel["open"], panel["close"]
    adv, sigma = liquidity if liquidity is not None else liquidity_arrays(panel, venue)
    half_spread = costs_cfg["backtest_half_spread_bps"]
    policy = policy or dict(minimum=1., order=capital, gross=capital, decimals=v.qty_decimals)
    decimals = policy["decimals"]
    cols = [syms.index(s) for s in spec["universe"] if s in syms]

    shorts = short_symbols(spec)
    # Order sides per column. Internally "buy" opens a holding and "sell" closes it, whatever the direction.
    sides = [{"buy": "short", "sell": "cover"} if s in shorts else {"buy": "buy", "sell": "sell"} for s in syms]

    states = [PosState() for _ in range(N)]
    cash = capital
    qty = np.zeros(N)              # negative while short
    cost_basis = np.zeros(N)       # cash paid incl. fees (long) or received after fees (short), for trade PnL
    entry_info: dict[int, dict] = {}
    pending: dict[int, list] = {}  # bar index -> [(col, action, reason, requested units)]
    trades: list[dict] = []
    equity = []
    exposure = []
    fees_paid = 0.0
    slip_paid = 0.0
    last_mark = np.zeros(N)
    sub = StepView(sig, cols)  # built once: slicing per bar made long histories quadratic
    ts_all = np.asarray(panel["ts"], dtype=np.int64)
    # First bar whose open is at or after bar t's close + data delay: the earliest open a signal can reach.
    eligible, due_times = timing.schedule(ts_all, venue, int(usable_after), execution or DEFAULT_SETTINGS["execution"])
    pending_time = {}
    targets = {}
    if checkpoint:
        if checkpoint["symbols"] != syms or checkpoint["last"] >= ts_all[start]:
            raise ValueError("Shadow checkpoint does not precede this panel")
        cash = checkpoint["cash"]
        states = [PosState(**s) for s in checkpoint["states"]]
        qty, cost_basis, last_mark = (np.array(checkpoint[k], dtype=float) for k in ("qty","cost_basis","mark"))
        entry_info = {int(k): val for k, val in checkpoint["entries"].items()}
        for target, due_time, item in checkpoint["pending"]:
            targets[item[0]], pending_time[item[0]] = target, due_time
            pending.setdefault(max(start, int(np.searchsorted(ts_all, target))), []).append(item)

    for t in range(start, end):
        if shorts and t and (nights := int(ts_all[t] // 86400 - ts_all[t - 1] // 86400)):
            for col in np.flatnonzero(qty < 0):
                fee = C.borrow(-qty[col] * last_mark[col], nights, costs_cfg)
                cash -= fee
                fees_paid += fee
                entry_info[col]["_proceeds"] = entry_info[col].get("_proceeds", 0.0) - fee
        # 1) execute orders due at this bar's open
        for col, action, reason, w in pending.pop(t, []):
            px_ref = opn[t, col]
            if not np.isfinite(px_ref):
                pending.setdefault(t + 1, []).append((col, action, reason, w))
                continue
            side = sides[col][action]
            sign = -1 if side in ("short", "cover") else 1
            if action == "buy" and qty[col] == 0:
                # Quantity was fixed on the signal close. Resize down only at execution.
                # Mark existing holdings at the same open used for fills. The
                # preceding stock close is still unpublished. For missing opens
                # use the latest published mark, or basis if none is available.
                marks = opn[t]
                missing = (qty != 0) & ~np.isfinite(marks)
                if missing.any():
                    marks = marks.copy()
                    end_visible = np.searchsorted(ts_all, published_cutoff(venue, ts_all[t]), side="right")
                    for j in np.flatnonzero(missing):
                        history = cls[:end_visible, j]
                        valid = np.flatnonzero(np.isfinite(history))
                        marks[j] = history[valid[-1]] if len(valid) else cost_basis[j] / abs(qty[j])
                invested = np.nansum(np.abs(qty) * marks)
                room = min(capital, policy["gross"]) - invested
                shorted = np.nansum(np.where(qty < 0, -qty * marks, 0.0))
                # Money received for sold shares is not spendable, and an equal amount stays aside to buy them back.
                free = cash - 2 * shorted
                if sign < 0:
                    room = min(room, policy.get("short", capital) - shorted)
                amount = min(w * px_ref, free * .995, room, policy["order"])
                if np.isfinite(adv[t, col]):
                    amount = min(amount, max_participation * adv[t, col])
                q = min(w, sizing.units(amount, px_ref, decimals))
                if q <= 0 or q * px_ref < policy["minimum"]:
                    states[col].flat()
                    if events is not None:
                        why = "no traded volume" if adv[t, col] == 0 else "below minimum" if q else "below one unit"
                        events.append({"t": t, "kind": "skip", "side": side, "col": col, "reason": why})
                    continue
                bps = half_spread + C.impact_bps(q * px_ref, adv[t, col], sigma[t, col], costs_cfg)
                px = C.apply_slippage(side, px_ref, bps)
                fee = C.fees(venue, side, q, px, costs_cfg)
                cap = min(free * .995, room, policy["order"])
                if q * px + fee > cap:
                    q = sizing.units(cap, px + fee / q, decimals)
                    if q <= 0 or q * px < policy["minimum"]:
                        states[col].flat()
                        if events is not None:
                            events.append({"t": t, "kind": "skip", "side": side, "col": col, "reason": "cash"})
                        continue
                    fee = C.fees(venue, side, q, px, costs_cfg)
                basis = q * px + sign * fee
                cash -= sign * basis
                qty[col] = sign * q
                cost_basis[col] = basis
                fees_paid += fee
                slip_paid += q * abs(px - px_ref)
                states[col].filled(px, t)
                entry_info[col] = {"symbol": syms[col], "entry_ts": int(panel["ts"][t]), "entry_px": px,
                                   "qty": q, "entry_bar": t}
                if events is not None:
                    events.append({"t": t, "kind": "fill", "side": side, "col": col, "px": float(px), "qty": float(q)})
            elif action == "sell" and qty[col] * sign > 0:
                q = abs(qty[col])
                if np.isfinite(adv[t, col]) and q * px_ref > max_participation * adv[t, col]:
                    # Same cap as the live simulator; live reconciles the remainder on the next bar.
                    pending.setdefault(t + 1, []).append((col, action, reason, w))
                    q = max_participation * adv[t, col] / px_ref
                    q = sizing.units(q, 1, decimals)
                    if q <= 0:
                        continue
                notional = q * px_ref
                bps = half_spread + C.impact_bps(notional, adv[t, col], sigma[t, col], costs_cfg)
                px = C.apply_slippage(side, px_ref, bps)
                fee = C.fees(venue, side, q, px, costs_cfg)
                proceeds = sign * q * px - fee  # negative when buying back a short
                cash += proceeds
                fees_paid += fee
                slip_paid += q * abs(px_ref - px)
                if events is not None:
                    events.append({"t": t, "kind": "fill", "side": side, "col": col, "px": float(px), "qty": float(q),
                                   "reason": reason})
                info = entry_info.setdefault(col, {})
                info["_proceeds"] = info.get("_proceeds", 0.0) + proceeds
                info.setdefault("_basis", cost_basis[col])
                cost_basis[col] *= 1 - q / abs(qty[col])
                qty[col] -= sign * q
                if abs(qty[col]) > 1e-12:
                    continue
                info = entry_info.pop(col)
                basis = info.pop("_basis")
                pnl = info.pop("_proceeds") - sign * basis
                trades.append({**info, "exit_ts": int(panel["ts"][t]), "exit_px": px, "reason": reason,
                               "pnl": float(pnl), "return": float(pnl / basis) if basis else 0.0,
                               "bars": t - info.get("entry_bar", t)})
                states[col].flat()
                qty[col] = 0
                cost_basis[col] = 0
        # 2) mark to market at the close
        # carry the last finite close for missing bars (past data only)
        mark = np.where(np.isfinite(cls[t]), cls[t], last_mark)  # always finite (last_mark starts at 0)
        last_mark = mark
        pos_val = float(np.sum(qty * mark))
        eq = cash + pos_val
        equity.append(eq)
        exposure.append(pos_val / eq if eq > 0 else 0.0)
        # 3) decide at the close; act at t+1+delay
        if t >= end - 1 and checkpoint is None:
            break
        sub_states = [states[c] for c in cols]
        res = step(spec, sub_states, t, sub, cls[t, cols])
        for k in res.cancel:
            col = cols[k]
            # A later close published after the scheduled fill cannot undo it.
            if pending_time.get(col, float("inf")) < ts_all[t] + v.bar_seconds + usable_after:
                states[col].pending = "buy"
                continue
            for key in pending:
                pending[key] = [order for order in pending[key] if order[0] != col]
            if events is not None:
                events.append({"t": t, "kind": "skip", "side": sides[col]["buy"], "col": col, "reason": "entry invalidated"})
        due = int(eligible[t]) + delay
        # In an as-of replay the proxy open may have happened while the
        # order is still waiting for the session buffer or latency.
        if until is not None and due_times[t] > until:
            due = end
        if events is not None:
            for k, reason in res.exit:
                events.append({"t": t, "kind": "signal", "side": sides[cols[k]]["sell"], "col": cols[k], "reason": reason,
                               "executes": due < end, "eligible_at": float(due_times[t])})
            for k in res.enter:
                events.append({"t": t, "kind": "signal", "side": sides[cols[k]]["buy"], "col": cols[k], "reason": "entry",
                               "executes": due < end, "eligible_at": float(due_times[t])})
        if due >= end and checkpoint is None:
            continue
        if checkpoint is not None and (res.enter or res.exit):
            target, due_time = timing.live(venue, int(ts_all[t]), 0, execution or DEFAULT_SETTINGS["execution"])
            for k in res.enter + [k for k, _ in res.exit]:
                targets[cols[k]], pending_time[cols[k]] = target, due_time
        for k, reason in res.exit:
            col = cols[k]
            pending.setdefault(due, []).append((col, "sell", reason, 0.0))
        for k in res.enter:
            col = cols[k]
            w = entry_weight(spec, sig.vol[t, col])
            if w <= 0:
                states[col].flat()
                if events is not None:
                    events.append({"t": t, "kind": "skip", "side": sides[col]["buy"], "col": col, "reason": "zero target weight"})
                continue
            if checkpoint is None:
                pending_time[col] = due_times[t] if not delay else ts_all[due]
            requested = sizing.units(w * eq, cls[t, col], decimals)
            pending.setdefault(due, []).append((col, "buy", "entry", requested))

    if checkpoint is not None and equity:
        checkpoint.update(last=int(ts_all[end-1]), symbols=syms, cash=cash, equity=equity[-1],
                          states=[vars(s) for s in states], qty=qty.tolist(), mark=last_mark.tolist(),
                          cost_basis=cost_basis.tolist(), entries=entry_info,
                          pending=[[targets[o[0]], pending_time[o[0]], o] for orders in pending.values() for o in orders])
    eq_arr = np.array(equity)
    m = metrics.perf(eq_arr, v.periods_per_year)
    m.update(metrics.trade_stats(_as_pairs(trades) if spec.get("direction") == "pair" else trades))
    m["exposure"] = float(np.mean(exposure)) if exposure else 0.0
    m["fees_paid"] = float(fees_paid)
    m["slippage_paid"] = float(slip_paid)
    m["cost_drag"] = float((fees_paid + slip_paid) / capital)
    return BTResult(eq_arr, panel["ts"][start:start + len(equity)], trades, m, m["exposure"],
                    fees_paid, slip_paid, int((qty != 0).sum()))


def _as_pairs(trades: list[dict]) -> list[dict]:
    """Both halves of a pair as one trade: counting them apart would double the trade count the gates check."""
    out = []
    for x in sorted(trades, key=lambda x: x["entry_ts"]):
        size = x["qty"] * x["entry_px"]
        if out and x["entry_ts"] < out[-1]["exit_ts"]:
            p = out[-1]
            p.update(exit_ts=max(p["exit_ts"], x["exit_ts"]), pnl=p["pnl"] + x["pnl"], size=p["size"] + size)
        else:
            out.append(dict(exit_ts=x["exit_ts"], pnl=x["pnl"], size=size))
    return [dict(p, **{"return": p["pnl"] / p["size"]}) for p in out]


class StepView:
    """Column-subset view of Signals so the state machine sees only the strategy universe."""

    def __init__(self, sig: Signals, cols: list[int]):
        self.entry = sig.entry[:, cols]
        self.exit = sig.exit[:, cols]
        self.score = sig.score[:, cols] if sig.score is not None else None
        self.vol = sig.vol[:, cols]


def buy_and_hold(panel: dict, symbols: list[str], start: int, end: int, costs_cfg: dict,
                 venue: str, capital: float = 100_000.0) -> dict:
    """Equal-weight buy-and-hold benchmark over the same window (pays entry costs)."""
    syms = panel["symbols"]
    cols = [syms.index(s) for s in symbols if s in syms]
    opn, cls = panel["open"], panel["close"]
    if not cols or end - start < 2:
        return {}
    alloc = capital / len(cols)
    qty = {}
    for c in cols:
        px = opn[start, c] if np.isfinite(opn[start, c]) else cls[start, c]
        if not np.isfinite(px):
            continue
        px = px * (1 + (costs_cfg["backtest_half_spread_bps"] + costs_cfg["base_slippage_bps"]) / 1e4)
        fee = C.fees(venue, "buy", alloc / px, px, costs_cfg)
        qty[c] = (alloc - fee) / px
    eq = [capital]  # start before entry so the benchmark pays its entry costs and first open-to-close move
    last = {c: np.nan for c in cols}
    for t in range(start, end):
        val = capital - alloc * len(qty)
        for c, q in qty.items():
            if np.isfinite(cls[t, c]):
                last[c] = cls[t, c]
            val += q * (last[c] if np.isfinite(last[c]) else 0)
        eq.append(val)
    m = metrics.perf(np.array(eq), VENUES[venue].periods_per_year)
    return m
