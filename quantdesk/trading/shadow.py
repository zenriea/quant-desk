"""Rule-based rivals and controls, each with its own simulated account. No OMS, account, analyst or experiment writes."""
import numpy as np

from .. import clock, db, settings
from ..marketdata import freshness, store
from ..research import backtest, strategy
from ..research.experiment import EXECUTION_TIMING
from . import sizing

NAMES = ("Equal weight", "20-day trend", "Weekly momentum", "Dip buyer", "Breakout chaser", "Low volatility")
WEEKLY = ("Weekly momentum", "Low volatility")  # hold the top five by score, picked once a week
CAPITAL = 100_000.
CURVE_POINTS = 120


def _register(venue, now, last):
    symbols = settings.get("universe")[venue]
    speculative = settings.get("speculative_symbols")[venue]
    membership = db.dumps(dict(symbols=symbols, speculative=speculative))
    row = db.q1("SELECT membership FROM universe_history WHERE venue=? ORDER BY id DESC LIMIT 1", (venue,))
    if not row or row["membership"] != membership:
        db.ex("INSERT INTO universe_history(venue,observed_at,membership) VALUES(?,?,?)", (venue, now, membership))
    books = db.q("SELECT name, frozen FROM shadow_books WHERE venue=?", (venue,))
    if not symbols or {r["name"] for r in books} >= set(NAMES):
        return
    policy = sizing.policy(venue, CAPITAL)
    # Each control owns the entire isolated account, with no other sleeves.
    policy["gross"] = CAPITAL * min(1., settings.get("risk")["max_gross_pct"])
    frozen = dict(symbols=symbols, speculative=speculative, costs=settings.get("costs")[venue],
                  execution=settings.get("execution"), timing=EXECUTION_TIMING, policy=policy,
                  participation=settings.get("risk")["max_participation"], benchmark=settings.get("benchmarks")[venue])
    if books:  # a style added later plays by the terms its rivals on this venue were frozen with
        frozen = db.loads(books[0]["frozen"])
        symbols = frozen["symbols"]
    with db.tx():
        for name in NAMES:
            stats = dict(venue=venue, name=name, started=now, bars=0, symbols=symbols, equity=CAPITAL, peak=CAPITAL,
                         drawdown=0., fees=0., slippage=0., completed=0, exposure=0., total_return=0., excess=None)
            db.ex("INSERT OR IGNORE INTO shadow_books VALUES(?,?,?,?,?,?,?)",
                  (venue, name, now, last, db.dumps(frozen), "{}", db.dumps(stats)))


def _signals(name, venue, panel, start, traded, state):
    close = panel["close"]
    valid = np.isfinite(close)
    spec = dict(venue=venue, universe=traded, sizing={"weight": 1 / len(traded)})
    entry, exit_, score = valid.copy(), np.zeros_like(valid), None
    if name != NAMES[0]:
        entry[:] = False
        days = panel["ts"] // 86400  # US regular sessions do not straddle UTC midnight
        ends = np.flatnonzero(np.diff(days))
        if name not in ("20-day trend", *WEEKLY):
            spec["sizing"] = {"weight": 1 / min(5, len(traded))}  # few signals at a time, so bigger positions
        if name in WEEKLY:
            spec.update(rank_by="momentum", top_k=5, sizing={"weight": 1 / min(5, len(traded))})
            score = np.full_like(close, np.nan)
        for t in range(start, len(close)):
            prior = ends[ends < t][-20:]
            if len(prior) < 20:
                continue
            avg = close[prior].mean(axis=0)
            if name == "20-day trend":
                entry[t], exit_[t] = close[t] > avg, close[t] <= avg
            elif name == "Dip buyer":
                entry[t], exit_[t] = close[t] < avg - 2 * close[prior].std(axis=0), close[t] >= avg
            elif name == "Breakout chaser":
                entry[t], exit_[t] = close[t] > close[prior].max(axis=0), close[t] < close[prior[-10:]].min(axis=0)
            else:
                week = int((days[t] + 3) // 7)
                if week == state.get("week"):
                    continue
                rank = (close[t] / close[prior[0]] - 1 if name == "Weekly momentum" else
                        -np.diff(np.log(close[prior]), axis=0).std(axis=0))
                if np.isfinite(rank[:len(traded)]).all():
                    entry[t], score[t], state["week"] = valid[t], rank, week
    return spec, strategy.Signals(entry, exit_, score, np.zeros_like(close))


def _adjust_basis(panel, start, state):
    # Align the checkpoint with the provider's split/dividend-adjusted panel.
    if not state or not start or panel["ts"][start-1] != state["last"]:
        return
    for j, px in enumerate(panel["close"][start-1]):
        if not np.isfinite(px) or px <= 0 or not state["mark"][j]:
            continue
        ratio = state["mark"][j] / px
        if abs(ratio - 1) < .00005:
            continue
        state["qty"][j] *= ratio
        state["mark"][j] = px
        if state["states"][j]["entry_price"]:
            state["states"][j]["entry_price"] /= ratio
        for _, _, order in state["pending"]:
            if order[0] == j:
                order[3] *= ratio
        if j == state.get("benchmark_col") and state.get("benchmark_start"):
            state["benchmark_start"] /= ratio


def _extend_curve(curve, ts, value):
    """Append a point. When full, drop every other inner one, so the whole period stays in view."""
    curve = [*curve, [ts, value]]
    return curve if len(curve) <= CURVE_POINTS else [curve[0], *curve[2:-1:2], curve[-1]]


def update(venue):
    now = clock.now()
    last = freshness.expected_last_bar(venue, now)
    _register(venue, now, last)
    books = db.q("SELECT * FROM shadow_books WHERE venue=? AND last<?", (venue,last))
    if not books:
        return
    frozen = db.loads(books[0]["frozen"])
    symbols = frozen["symbols"]
    syms = list(dict.fromkeys(symbols + [frozen["benchmark"]]))
    cursor = min(row["last"] for row in books)
    earliest = db.q1("SELECT min(ts) t FROM bars WHERE timeframe='15m' AND ts>? AND ts<=? AND symbol IN ("
                     + ",".join("?" for _ in syms) + ")", (cursor, last, *syms))["t"]
    if earliest is None:
        return
    panel = store.load_panel(syms, "15m", earliest - (40 if venue == "NASDAQ" else 22)*86400,
                             min(last, earliest+7*86400))
    ts = panel["ts"]
    if not len(ts) or ts[-1] <= cursor:
        return
    liq = backtest.liquidity_arrays(panel, venue)
    for row in books:
        start = int(np.searchsorted(ts, row["last"], side="right"))
        if start == len(ts):
            continue
        state, stats = db.loads(row["state"]), db.loads(row["summary"])
        _adjust_basis(panel, start, state)
        spec, sig = _signals(row["name"], venue, panel, start, symbols, state)
        # Initial weekly signal only sets the rebalance date, before any holdings exist.
        week = state.pop("week", None)
        r = backtest.run(spec, panel, sig, frozen["costs"], start, len(ts), capital=CAPITAL,
                         usable_after=freshness.signal_usable_after(venue), execution=frozen["execution"],
                         policy=frozen["policy"], max_participation=frozen["participation"],
                         liquidity=liq, checkpoint=state)
        state["week"] = week
        j = state["benchmark_col"] = syms.index(frozen["benchmark"])
        valid = panel["close"][start:,j]
        valid = valid[np.isfinite(valid) & (valid > 0)]
        if len(valid):
            base = state.setdefault("benchmark_start", valid[0])
            stats["excess"] = r.equity[-1]/CAPITAL - valid[-1]/base
        peaks = np.maximum.accumulate(np.maximum(stats["peak"], r.equity))
        stats["speculative"] = frozen["speculative"]
        stats.update(equity=r.equity[-1], peak=peaks[-1], total_return=r.equity[-1]/CAPITAL-1,
                     fees=stats["fees"]+r.fees_paid, slippage=stats["slippage"]+r.slippage_paid,
                     completed=stats["completed"]+len(r.trades), bars=stats["bars"]+len(r.ts),
                     drawdown=min(stats["drawdown"], float(np.min(r.equity/peaks-1))),
                     exposure=(stats["exposure"]*stats["bars"]+r.exposure*len(r.ts))/(stats["bars"]+len(r.ts)))
        stats["curve"] = _extend_curve(stats.get("curve") or [[stats["started"], 0]], int(ts[-1]), round(stats["total_return"], 6))
        db.ex("UPDATE shadow_books SET last=?,state=?,summary=? WHERE venue=? AND name=? AND last=?",
              (int(ts[-1]),db.dumps(state),db.dumps(stats),venue,row["name"],row["last"]))


def summary():
    baselines = [dict(db.loads(r["summary"]), last=r["last"]) for r in db.q(
        "SELECT last,summary FROM shadow_books ORDER BY venue,name")]
    sleeves = [dict(r) for r in db.q("""
        SELECT s.id,s.name,s.venue,s.probe,b.started_at,f.ts,f.pnl,f.unit_return
        FROM forward_books b JOIN strategies s ON s.id=b.strategy_id
        LEFT JOIN forward_samples f ON f.strategy_id=s.id AND f.ts=(
          SELECT max(ts) FROM forward_samples WHERE strategy_id=s.id)
        ORDER BY b.started_at DESC LIMIT 50""")]
    for s in sleeves:
        step = max(900, int(((s["ts"] or 0) - s["started_at"]) / CURVE_POINTS) + 1)
        s["curve"] = [[s["started_at"], 0]] + [[r["t"], r["unit_return"]] for r in db.q(
            "SELECT max(ts) t, unit_return FROM forward_samples WHERE strategy_id=? AND unit_return IS NOT NULL "
            "GROUP BY CAST(ts/? AS INTEGER) ORDER BY t", (s["id"], step))]
    return dict(baselines=baselines, sleeves=sleeves)
