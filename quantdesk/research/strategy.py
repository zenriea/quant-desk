"""Strategy specifications and the per-bar position state machine.

The SAME ``step`` function drives the backtester and live paper trading, so the live
system trades exactly the rules that were tested.

Spec (JSON):
{
  "name": str, "venue": "NASDAQ"|"CRYPTO", "universe": [symbols],
  "kind": "dsl" | "code",
  "entry": expr, "exit": expr,                 # dsl kind
  "code": str,                                 # code kind (runs in the sandbox)
  "rank_by": expr | null, "top_k": int | null, # optional cross-sectional selection
  "sizing": {"method": "fixed"|"inverse_vol", "weight": 0.2, "max_weight": 0.25,
             "target_vol": 0.2, "vol_lookback": 20},
  "stop_loss_pct": float|null, "take_profit_pct": float|null, "max_hold_bars": int|null,
  "params": {name: [values...]},               # grid searched on TRAIN data only
  "direction": "short" | "pair"                # left out when the strategy buys
}
Weights are fractions of the strategy's own capital (its sleeve). A "short" strategy sells short what it picks.
A "pair" buys its first symbol and sells the second short; both halves open and close together.
"""
from __future__ import annotations

import ast
import hashlib
import itertools
import json
import math
from dataclasses import dataclass, field

import numpy as np

from ..venues import VENUES
from . import dsl

MAX_UNIVERSE = 20
# Bump when a rule can evaluate differently; a stored strategy keeps the version it was tested with.
# 1: rank() counts the benchmark column. 2: rank() leaves out a benchmark the strategy doesn't trade.
DSL_VERSION = 2


class SpecError(ValueError):
    pass


def short_symbols(spec: dict) -> set[str]:
    """The symbols this strategy sells short instead of buying."""
    direction = spec.get("direction")
    return set(spec["universe"]) if direction == "short" else {spec["universe"][1]} if direction == "pair" else set()


def spec_hash(spec: dict) -> str:
    return hashlib.sha256(json.dumps(spec, sort_keys=True).encode()).hexdigest()[:16]


def validate_spec(spec: dict, allowed_symbols: dict[str, list[str]], max_combos: int = 12) -> dict:
    if not isinstance(spec, dict):
        raise SpecError("spec must be an object")
    venue = spec.get("venue")
    if venue not in VENUES:
        raise SpecError(f"venue must be one of {list(VENUES)}")
    uni = spec.get("universe") or []
    if not isinstance(uni, list) or not uni or len(uni) > MAX_UNIVERSE or any(not isinstance(s, str) for s in uni):
        raise SpecError(f"universe must list 1..{MAX_UNIVERSE} symbols")
    if len(set(uni)) != len(uni):
        raise SpecError("universe must not contain duplicate symbols")
    bad = [s for s in uni if s not in allowed_symbols.get(venue, [])]
    if bad:
        raise SpecError(f"symbols not in the operator-approved {venue} universe: {bad}")
    kind = spec.get("kind", "dsl")
    if kind not in ("dsl", "code"):
        raise SpecError("kind must be 'dsl' or 'code'")
    params = spec.get("params") or {}
    if not isinstance(params, dict):
        raise SpecError("params must be an object of name -> list of values")
    for k, vals in params.items():
        if not k.isidentifier() or k in dsl.NAMES or k in dsl.FUNCS:
            raise SpecError(f"bad parameter name {k!r}")
        if not isinstance(vals, list) or not vals or len(vals) > 6:
            raise SpecError(f"parameter {k} needs 1..6 candidate values")
        for v in vals:
            if not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(v):
                raise SpecError(f"parameter {k} values must be finite numbers")
    combos = math.prod(len(v) for v in params.values()) if params else 1
    if combos > max_combos:
        raise SpecError(f"parameter grid has {combos} combinations; limit is {max_combos}")
    grid = param_grid({"params": params})  # every combination, so a bad later value is caught here too
    if kind == "dsl":
        for key in ("entry", "exit"):
            if not spec.get(key):
                raise SpecError(f"dsl strategy needs '{key}'")
            _check_expr(spec[key], grid)
    else:
        if not isinstance(spec.get("code"), str) or len(spec["code"]) > 6000:
            raise SpecError("code strategy needs 'code' (<= 6000 chars)")
        from .sandbox_policy import PolicyError, check_source
        try:
            check_source(spec["code"])
        except PolicyError as e:
            raise SpecError(f"code rejected by sandbox policy: {e}") from None
    if spec.get("rank_by"):
        _check_expr(spec["rank_by"], grid)
        try:
            dsl.check_numeric(spec["rank_by"])
        except dsl.DSLError as e:
            raise SpecError(f"{e} (in rank_by `{spec['rank_by']}`)") from None
        tk = spec.get("top_k")
        if isinstance(tk, bool) or not isinstance(tk, int) or not (1 <= tk <= len(uni)):
            raise SpecError("top_k must be an integer between 1 and len(universe)")
    sz = spec.get("sizing") or {}
    if not isinstance(sz, dict):
        raise SpecError("sizing must be an object")
    method = sz.get("method", "fixed")
    if method not in ("fixed", "inverse_vol"):
        raise SpecError("sizing.method must be fixed or inverse_vol")
    for k in ("weight", "max_weight", "target_vol"):
        if k in sz and (isinstance(sz[k], bool) or not isinstance(sz[k], (int, float)) or not (0 < sz[k] <= 1.0)):
            raise SpecError(f"sizing.{k} must be in (0, 1]")
    lb = sz.get("vol_lookback", 20)
    if isinstance(lb, bool) or not isinstance(lb, int) or not 2 <= lb <= dsl.MAX_WINDOW:
        raise SpecError(f"sizing.vol_lookback must be an integer in [2, {dsl.MAX_WINDOW}]")
    for k in ("stop_loss_pct", "take_profit_pct"):
        v = spec.get(k)
        if v is not None and (isinstance(v, bool) or not isinstance(v, (int, float)) or not 0 < v < 1):
            raise SpecError(f"{k} must be in (0,1) or null")
    mh = spec.get("max_hold_bars")
    if mh is not None and (isinstance(mh, bool) or not isinstance(mh, int) or mh < 1):
        raise SpecError("max_hold_bars must be a positive integer or null")
    _check_direction(spec)
    return spec


def _check_direction(spec: dict) -> None:
    direction = spec.get("direction") or "long"
    if direction not in ("long", "short", "pair"):
        raise SpecError("direction must be long, short or pair")
    if direction != "pair" and spec.get("kind", "dsl") == "dsl" and any(
            isinstance(n, ast.Name) and n.id == dsl.PAIR for k in ("entry", "exit", "rank_by") if spec.get(k)
            for n in ast.walk(dsl.parse(spec[k]))):
        raise SpecError("spread exists only in strategies with direction 'pair'")
    if direction == "long":
        return
    if spec["venue"] != "NASDAQ" or spec.get("kind", "dsl") != "dsl":
        raise SpecError("only stocks and kind 'dsl' can be sold short")
    if not spec.get("stop_loss_pct"):
        raise SpecError("a strategy that sells short needs stop_loss_pct, because its loss has no natural limit")
    if direction == "pair":
        if len(spec["universe"]) != 2 or spec.get("rank_by") or spec.get("top_k"):
            raise SpecError("a pair needs exactly two symbols (the one to buy, then the one to sell short) and no rank_by or top_k")
        if entry_weight(spec, 1e-9) > 0.5:  # tiny vol -> its largest weight
            raise SpecError("each half of a pair can use at most 0.5 of the strategy's capital: lower weight and max_weight")


def _check_expr(expr: str, grid: list[dict]) -> None:
    """DSL problems are spec errors, so the analyst gets a repair round instead of a crashed experiment."""
    try:
        for combo in grid:
            dsl.validate(expr, combo)
    except dsl.DSLError as e:
        raise SpecError(f"{e} (in `{expr}`)") from None


def param_grid(spec: dict) -> list[dict]:
    params = spec.get("params") or {}
    if not params:
        return [{}]
    keys = sorted(params)
    return [dict(zip(keys, vals)) for vals in itertools.product(*[params[k] for k in keys])]


def describe_rules(spec: dict, params: dict) -> dict:
    """Human-readable rules with parameters substituted."""
    def sub(expr):
        if not expr:
            return expr
        out = expr
        for k, v in sorted(params.items(), key=lambda kv: -len(kv[0])):
            out = _replace_name(out, k, v)
        return out
    return {
        "entry": sub(spec.get("entry")) if spec.get("kind", "dsl") == "dsl" else "custom code (sandboxed)",
        "exit": sub(spec.get("exit")) if spec.get("kind", "dsl") == "dsl" else "custom code (sandboxed)",
        "rank_by": sub(spec.get("rank_by")),
        "top_k": spec.get("top_k"),
        "stop_loss_pct": spec.get("stop_loss_pct"),
        "take_profit_pct": spec.get("take_profit_pct"),
        "max_hold_bars": spec.get("max_hold_bars"),
        "sizing": spec.get("sizing"),
        **({"direction": spec["direction"]} if spec.get("direction") else {}),
    }


def _replace_name(expr: str, name: str, value) -> str:
    import re
    return re.sub(rf"\b{re.escape(name)}\b", str(value), expr)


@dataclass
class Signals:
    entry: np.ndarray        # (T, N) bool
    exit: np.ndarray         # (T, N) bool
    score: np.ndarray | None  # (T, N) float
    vol: np.ndarray          # (T, N) annualised realised vol (for inverse-vol sizing)


def dsl_columns(spec: dict, panel: dict) -> tuple[int | None, int | None]:
    """(market_col, rank_exclude) for DSL evaluation; signals, explanations and replay must all use this."""
    syms = panel["symbols"]
    bench = panel.get("benchmark")
    market_col = syms.index(bench) if bench and bench in syms else None
    # the benchmark column is only there for market(); rank() must not count it unless it's traded
    rank_ex = market_col if market_col is not None and bench not in (spec.get("universe") or syms) else None
    if spec.get("dsl_version", DSL_VERSION) < 2:
        rank_ex = None  # approved before v2: trade the ranking its sealed test used
    return market_col, rank_ex


def with_spread(spec: dict, panel: dict) -> dict:
    """The panel plus the pair's ``spread``; the same panel for every other strategy."""
    if spec.get("direction") != "pair":
        return panel
    a, b = (panel["close"][:, panel["symbols"].index(s)] for s in spec["universe"])
    return {**panel, dsl.PAIR: np.broadcast_to(np.log(a / b)[:, None], panel["close"].shape)}


def compute_signals(spec: dict, params: dict, panel: dict, sandbox_runner=None) -> Signals:
    panel = with_spread(spec, panel)
    venue = VENUES[spec["venue"]]
    market_col, rank_ex = dsl_columns(spec, panel)
    if spec.get("kind", "dsl") == "dsl":
        entry = dsl.evaluate(spec["entry"], panel, params, venue.periods_per_year, market_col, True, rank_ex)
        exit_ = dsl.evaluate(spec["exit"], panel, params, venue.periods_per_year, market_col, True, rank_ex)
    else:
        from .sandbox import run_code_signals
        entry, exit_ = run_code_signals(spec["code"], panel, params, runner=sandbox_runner)
    score = None
    if spec.get("rank_by"):
        score = dsl.evaluate(spec["rank_by"], panel, params, venue.periods_per_year, market_col,
                             rank_exclude=rank_ex)
        if np.asarray(score).dtype == bool:  # stored specs predate the validation check
            raise SpecError(f"rank_by `{spec['rank_by']}` gives true/false values; it needs a numeric score")
    # Cross-sectional rules require the entire traded universe. Market-dependent
    # rules also require a current benchmark. Independent rules stay usable.
    if spec.get("kind", "dsl") == "dsl":
        traded = [panel["symbols"].index(s) for s in spec.get("universe") or panel["symbols"]]
        complete = np.isfinite(panel["close"][:, traded]).all(axis=1)

        def available(expr):
            names = {n.id for n in ast.walk(dsl.parse(expr)) if isinstance(n, ast.Name)}
            valid = np.ones(len(complete), dtype=bool)
            if "rank" in names:
                valid &= complete
            if "market" in names:
                valid &= np.isfinite(panel["close"][:, market_col])
            return valid[:, None]

        entry = entry & available(spec["entry"])
        exit_ = exit_ & available(spec["exit"])
        if score is not None:
            score = np.where(available(spec["rank_by"]), score, np.nan)
        if spec.get("direction") == "pair":  # one trade: both halves must agree to open, either can close
            entry[:, traded] = entry[:, traded].all(axis=1, keepdims=True)
            exit_[:, traded] = exit_[:, traded].any(axis=1, keepdims=True)
    lb = int((spec.get("sizing") or {}).get("vol_lookback", 20))
    with np.errstate(divide="ignore", invalid="ignore"):
        lr = np.log(panel["close"] / dsl.lag(panel["close"], 1))
    vol = dsl.std(lr, max(lb, 2)) * math.sqrt(venue.periods_per_year)
    return Signals(entry, exit_, score, vol)


@dataclass
class PosState:
    in_position: bool = False
    entry_price: float | None = None
    entry_bar: int | None = None
    bars_held: int = 0
    pending: str | None = None  # "buy" while opening, "sell" while closing, also for a short holding

    def filled(self, price: float, bar: int):
        self.pending = None
        self.in_position = True
        self.entry_price = price
        self.entry_bar = bar
        self.bars_held = 0

    def flat(self):
        self.pending = None
        self.in_position = False
        self.entry_price = self.entry_bar = None
        self.bars_held = 0


@dataclass
class StepResult:
    cancel: list[int] = field(default_factory=list)
    enter: list[int] = field(default_factory=list)   # column indices to open
    exit: list[tuple[int, str]] = field(default_factory=list)  # (col, reason)


def step(spec: dict, states: list[PosState], t: int, sig: Signals, close_row: np.ndarray, bar_end: int | None = None) -> StepResult:
    """Advance all symbols' state machines using information available at the close of bar t.

    Must be called once per bar in order. Mutates ``states`` and returns intended actions;
    the caller executes them at the next opportunity (next bar open in backtests, the next
    live quote in paper trading).
    """
    res = StepResult()
    sl = spec.get("stop_loss_pct")
    tp = spec.get("take_profit_pct")
    mh = spec.get("max_hold_bars")
    n = len(states)
    shorts = short_symbols(spec)
    # 1) exits for held positions
    for j in range(n):
        st = states[j]
        if not np.isfinite(close_row[j]):
            continue
        if st.pending == "buy" and bool(sig.exit[t, j]):
            res.cancel.append(j)
            st.pending = None
            if st.in_position:
                res.exit.append((j, "exit rule"))
            continue
        if not st.in_position or st.pending == "sell":
            continue
        if bar_end is not None and st.entry_bar is not None and bar_end <= st.entry_bar:
            continue  # delayed close from before the fill
        st.bars_held += 1
        px = close_row[j]
        short = bool(shorts) and spec["universe"][j] in shorts
        reason = None
        if bool(sig.exit[t, j]):
            reason = "exit rule"
        elif sl and st.entry_price and (px >= st.entry_price * (1 + sl) if short else px <= st.entry_price * (1 - sl)):
            reason = f"stop-loss {sl:.0%}"
        elif tp and st.entry_price and (px <= st.entry_price * (1 - tp) if short else px >= st.entry_price * (1 + tp)):
            reason = f"take-profit {tp:.0%}"
        elif mh and st.bars_held >= mh:
            reason = f"max holding period {mh} bars"
        if reason:
            res.exit.append((j, reason))
    if spec.get("direction") == "pair":
        _close_together(states, res)
    exiting = {j for j, _ in res.exit}
    # 2) entries (and optional top-k rotation)
    candidates = [j for j in range(n) if not states[j].in_position and not states[j].pending
                  and j not in res.cancel and bool(sig.entry[t, j])
                  and np.isfinite(close_row[j])]
    if spec.get("direction") == "pair" and len(candidates) < 2:
        candidates = []
    if spec.get("rank_by") and spec.get("top_k"):
        if not np.isfinite(close_row).all() or not np.isfinite(sig.score[t]).all():
            for j, _ in res.exit:
                states[j].pending = "sell"
            return res
        k = int(spec["top_k"])
        held = [j for j in range(n) if (states[j].in_position or states[j].pending == "buy")
                and states[j].pending != "sell" and j not in exiting]
        pool = held + candidates
        scores = {j: sig.score[t, j] for j in pool}
        ranked = sorted([j for j in pool if np.isfinite(scores[j])], key=lambda j: -scores[j])
        keep = set(ranked[:k])
        for j in held:
            if j not in keep and states[j].pending == "buy":
                res.cancel.append(j)
                states[j].pending = None
                if states[j].in_position:
                    res.exit.append((j, f"rotated out of top {k}"))
            elif j not in keep:
                res.exit.append((j, f"rotated out of top {k}"))
                exiting.add(j)
        candidates = [j for j in candidates if j in keep]
    for j, _ in res.exit:
        states[j].pending = "sell"
    for j in candidates:
        states[j].pending = "buy"
        res.enter.append(j)
    return res


def _close_together(states: list[PosState], res: StepResult) -> None:
    """A pair never keeps one half: when a half closes, or is held while the other never opened, close both."""
    alone = states[0].in_position != states[1].in_position and not any(st.pending for st in states)
    if not (res.exit or res.cancel or alone):
        return
    why = res.exit[0][1] if res.exit else "the other half of the pair is not held"
    leaving = {j for j, _ in res.exit}
    for j, st in enumerate(states):
        if st.pending == "buy":
            res.cancel.append(j)
            st.pending = None
        if st.in_position and st.pending != "sell" and j not in leaving:
            res.exit.append((j, why))


def entry_weight(spec: dict, vol_now: float) -> float:
    sz = spec.get("sizing") or {}
    max_w = float(sz.get("max_weight", sz.get("weight", 0.2)))
    if sz.get("method", "fixed") == "inverse_vol":
        tv = float(sz.get("target_vol", 0.15))
        if not np.isfinite(vol_now) or vol_now <= 0:
            return 0.0
        return float(min(max_w, tv / vol_now))
    return float(min(max_w, float(sz.get("weight", 0.2))))
