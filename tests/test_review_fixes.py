"""Regression tests for the December 2026 code-review fixes (phase 1)."""
import numpy as np
import pytest

from test_research import _spec


def test_dsl_not_is_a_logical_not():
    from quantdesk.research import dsl
    panel = {"close": np.ones((3, 2)), "open": np.ones((3, 2)), "high": np.ones((3, 2)),
             "low": np.ones((3, 2)), "volume": np.ones((3, 2)), "symbols": ["A", "B"]}
    out = dsl.evaluate("not (1 > 0)", panel, {}, 252, as_bool=True)
    assert not np.asarray(out).any()  # scalar ~True was -2, which counted as true


def test_rank_leaves_out_an_untraded_benchmark():
    from quantdesk.research import dsl
    x = np.array([[1.0, 2.0, 9.0]])  # column 2 is the benchmark
    assert dsl.rank(x)[0, 1] == pytest.approx(0.5)
    r = dsl.rank(x, exclude=2)
    assert r[0, 1] == pytest.approx(1.0) and np.isnan(r[0, 2])


BOOL_RANK_BY = ["close > sma(close, n)", "abs(close > 0)", "+(close > 0)", "-(close > 0)",
                "(close > 0) + (close < 200)", "(close > 0) * ret(close, 5)", "sma(close > open, 5)",
                "rank(close > 0)", "max(close > 0, 1)", "not close", "crossover(close, sma(close, 5))",
                "ret(close, 5) > 0 and close > 0", "log(crossunder(close, open) + 1)"]
NUMERIC_RANK_BY = ["ret(close, n)", "-ret(close, 20)", "+rvol(20)", "abs(ret(close, 5)) / atr(14)",
                   "close - sma(close, 10)", "rank(ret(close, 10))", "max(ret(close, 5), 0) * 2"]


@pytest.mark.parametrize("expr", BOOL_RANK_BY)
def test_boolean_rank_by_is_a_spec_error(expr):
    from quantdesk.research.strategy import SpecError, validate_spec
    with pytest.raises(SpecError, match="true/false"):
        validate_spec(_spec(rank_by=expr, top_k=1, params={"n": [24]}), {"CRYPTO": ["BTC-USD"]})


@pytest.mark.parametrize("expr", NUMERIC_RANK_BY)
def test_numeric_rank_by_still_validates_and_backtests(expr):
    from test_research import _panel
    from quantdesk.config import DEFAULT_SETTINGS
    from quantdesk.research import backtest as B
    from quantdesk.research.strategy import compute_signals, validate_spec
    validate_spec(_spec(rank_by=expr, top_k=1, params={"n": [24]}), {"CRYPTO": ["BTC-USD"]})
    spec = {"venue": "NASDAQ", "universe": ["A", "B"], "kind": "dsl", "entry": "close > 0", "exit": "close < 0",
            "rank_by": expr, "top_k": 1, "sizing": {"method": "fixed", "weight": 0.5}}
    sig = compute_signals(spec, {"n": 24}, _panel())
    B.run(spec, _panel(), sig, DEFAULT_SETTINGS["costs"]["NASDAQ"], 50, 400)


@pytest.mark.parametrize("expr", ["abs(close > 0)", "+(close > 0)", "(close > 0) + (close < 200)"])
def test_unvalidated_boolean_rank_by_fails_with_spec_error_not_numpy(expr):
    from test_research import _panel
    from quantdesk.research.strategy import SpecError, compute_signals
    spec = {"venue": "NASDAQ", "universe": ["A", "B"], "kind": "dsl", "entry": "close > 0", "exit": "close < 0",
            "rank_by": expr, "top_k": 1, "sizing": {"method": "fixed", "weight": 0.5}}
    with pytest.raises(SpecError, match="true/false"):
        compute_signals(spec, {}, _panel())


def test_constant_rank_by_backtests():
    from test_research import _panel
    from quantdesk.config import DEFAULT_SETTINGS
    from quantdesk.research import backtest as B
    from quantdesk.research.strategy import compute_signals
    spec = {"venue": "NASDAQ", "universe": ["A", "B"], "kind": "dsl", "entry": "close > 0", "exit": "close < 0",
            "rank_by": "1", "top_k": 1, "sizing": {"method": "fixed", "weight": 0.5}}
    B.run(spec, _panel(), compute_signals(spec, {}, _panel()), DEFAULT_SETTINGS["costs"]["NASDAQ"], 50, 400)


def test_cost_stress_scales_unknown_liquidity_slippage():
    from quantdesk.trading import costs as C
    c = {"base_slippage_bps": 2.0, "unknown_liquidity_bps": 10.0, "impact_coef": 0.8}
    assert C.impact_bps(1000, None, None, c) == pytest.approx(12.0)
    assert C.impact_bps(1000, None, None, C.scaled(c, 2.0)) == pytest.approx(24.0)


def test_default_budget_and_sandbox_are_the_safe_ones(monkeypatch):
    from quantdesk import config
    monkeypatch.delenv("QD_SANDBOX_MODE", raising=False)
    assert config.DEFAULT_SETTINGS["budget"] == {"monthly_usd": 5.0, "daily_usd": 1.0}
    assert config.load_config(reload=True).sandbox_mode == "disabled"


# --- review sizing: a bad new_allocation_pct must never grow exposure -------------------------------------------

def _review_with(action, pct, missing=False):
    from types import SimpleNamespace
    from conftest import make_strategy
    from quantdesk import clock, db
    from quantdesk.agent.review import review_strategy
    sid = make_strategy(allocation=2500.0)
    db.ex("UPDATE strategies SET approved_allocation=5000, activated_at=?, created_at=? WHERE id=?",
          (clock.now() - 30 * 86400, clock.now() - 30 * 86400, sid))
    rev = {"action": action, "journal": "test"}
    if not missing:
        rev["new_allocation_pct"] = pct
    out = review_strategy(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))),
                          SimpleNamespace(author="rules", review=lambda ctx: (rev, None)))
    return out, db.q1("SELECT allocation FROM strategies WHERE id=?", (sid,))["allocation"]


@pytest.mark.parametrize("pct", [-0.05, 0, 0.0, float("nan"), float("inf"), float("-inf"), "0.05", True, [0.05]])
def test_invalid_increase_request_keeps_allocation(env, pct):
    out, alloc = _review_with("increase", pct)
    assert alloc == pytest.approx(2500) and out["action"] == "continue"


def test_missing_increase_request_uses_approved_allocation(env):
    assert _review_with("increase", None, missing=True)[1] == pytest.approx(5000)
    assert _review_with("increase", None)[1] == pytest.approx(5000)  # explicit null == not given


def test_valid_oversized_and_tiny_increase_requests(env):
    from quantdesk.trading import ledger
    eq = ledger.equity_breakdown()["equity"]
    assert _review_with("increase", 4000 / eq)[1] == pytest.approx(4000)
    assert _review_with("increase", 5.0)[1] == pytest.approx(5000)      # clamped to the approved allocation
    assert _review_with("increase", 1e-12)[1] == pytest.approx(2500)    # below current: never a cut via "increase"


@pytest.mark.parametrize("pct, expected", [(None, 1250), (-0.05, 1250), (float("nan"), 1250), ("x", 1250),
                                           (5.0, 1250)])
def test_reduce_with_missing_or_invalid_request_halves(env, pct, expected):
    assert _review_with("reduce", pct)[1] == pytest.approx(expected)


def test_valid_reduce_request_can_cut_deeper(env):
    from quantdesk.trading import ledger
    eq = ledger.equity_breakdown()["equity"]
    assert _review_with("reduce", 1000 / eq)[1] == pytest.approx(1000)


# --- order explanations must use the same DSL semantics as the signals -----------------------------------------

def test_buy_order_explanation_matches_the_signal_that_fired(env):
    from quantdesk import clock, db
    from quantdesk.marketdata import freshness
    from quantdesk.trading import live
    from conftest import make_strategy, put_bars, put_quote
    exp = freshness.expected_last_bar("NASDAQ", clock.now())
    for sym, px in (("AAPL", 300.0), ("MSFT", 100.0), ("QQQ", 500.0)):  # QQQ is the untraded benchmark
        put_bars(sym, [px] * 40, start=exp - 39 * 900)
        put_quote(sym, px, px * 1.0002)
    spec = {"name": "rk", "venue": "NASDAQ", "universe": ["AAPL", "MSFT"], "kind": "dsl",
            "entry": "rank(close) > 0.75", "exit": "rank(close) < 0.25 and close < 0",
            "sizing": {"method": "fixed", "weight": 0.2}, "params": {}, "fixed_params": {}}
    sid = make_strategy(spec, allocation=50000.0)
    db.ex("UPDATE strategies SET last_signal_bar=0 WHERE id=?", (sid,))
    res = live.evaluate_strategy(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))))
    orders = [dict(db.q1("SELECT * FROM orders WHERE id=?", (i,))) for i in res["orders"]]
    assert [(o["symbol"], o["side"]) for o in orders] == [("AAPL", "buy")]
    values = db.loads(orders[0]["signal_snapshot"])["rule_values"]
    assert values == ["rank(close) = 1 > 0.75 = 0.75 -> true"], values
    assert "rank(close) = 1 > 0.75" in orders[0]["rationale"]


# --- one liquidity policy in both engines: known zero volume blocks entries and makes exits wait -----------------

def _held_aapl(qty, volume):
    from quantdesk import db
    from conftest import make_strategy, put_bars, put_quote
    put_bars("AAPL", [100.0] * 40, volume=volume)
    sid = make_strategy(allocation=50000)
    db.ex("INSERT INTO positions(strategy_id,symbol,venue,qty,avg_cost) VALUES(?,'AAPL','NASDAQ',?,100)", (sid, qty))
    put_quote("AAPL", 100.0, 100.02)
    return sid


def _sell_once(sid, qty, key):
    from quantdesk import clock, db
    from quantdesk.trading import execution, oms
    from conftest import put_quote
    o = oms.create_order(symbol="AAPL", side="sell", qty=qty, reason="exit rule", rationale="why", idem_key=key,
                         strategy_id=sid)
    clock.advance(3)
    put_quote("AAPL", 100.0, 100.02)
    execution.process_orders()
    return o["id"]


def _order(oid):
    from quantdesk import db
    return dict(db.q1("SELECT * FROM orders WHERE id=?", (oid,)))


def test_zero_volume_exit_waits_visibly_then_fills_when_volume_returns(env):
    from quantdesk import clock, db
    from quantdesk.trading import execution, ledger
    from conftest import put_bars, put_quote
    sid = _held_aapl(50, volume=0)
    oid = _sell_once(sid, 50, "zx")
    o = _order(oid)
    assert o["status"] == "submitted" and o["filled_qty"] == 0          # not filled, not dropped
    assert "no traded volume" in o["status_note"].lower()
    assert ledger.sleeve_qty(sid, "AAPL") == 50
    clock.advance(3)
    put_quote("AAPL", 100.0, 100.02)
    execution.process_orders()
    assert _order(oid)["status"] == "submitted"
    assert db.q1("SELECT COUNT(*) n FROM journal WHERE title LIKE 'Exit waiting%'")["n"] == 1  # flagged once
    put_bars("AAPL", [100.0] * 40, volume=1e7)                           # liquidity recovers
    clock.advance(3)
    put_quote("AAPL", 100.0, 100.02)
    execution.process_orders()
    assert _order(oid)["status"] == "filled" and ledger.sleeve_qty(sid, "AAPL") == 0


def test_unknown_volume_exit_fills_with_the_unknown_liquidity_cost(env):
    from quantdesk import db
    from quantdesk.trading import ledger
    sid = _held_aapl(50, volume=1e7)
    db.ex("DELETE FROM bars")                                            # no history: ADV unknown, not zero
    oid = _sell_once(sid, 50, "ux")
    assert _order(oid)["status"] == "filled" and ledger.sleeve_qty(sid, "AAPL") == 0
    assert db.q1("SELECT slippage_bps FROM fills")["slippage_bps"] >= 10.0


def test_capped_partial_exit_is_retried_for_the_remainder(env):
    from quantdesk import db
    from quantdesk.trading import ledger, live
    sid = _held_aapl(50, volume=1000 / 26)                               # ADV ~ $100k -> 1% = $1k = 10 shares
    oid = _sell_once(sid, 50, "px")
    o = _order(oid)
    assert 0 < o["filled_qty"] <= 10 and o["status"] == "cancelled"
    left = ledger.sleeve_qty(sid, "AAPL")
    live.reconcile_sleeve(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))), 1)
    retry = db.q1("SELECT * FROM orders WHERE strategy_id=? AND reason='reconcile'", (sid,))
    assert retry["side"] == "sell" and retry["qty"] == pytest.approx(left)


def _bt(adv_window, start_adv=1e9):
    from test_research import _panel
    from quantdesk.config import DEFAULT_SETTINGS
    from quantdesk.research import backtest as B
    from quantdesk.research.strategy import compute_signals
    p = _panel()
    T = p["close"].shape[0]
    p["close"][:, 0] = np.where(np.arange(T) < 150, 100.0, 50.0)
    p["open"][:, 0] = np.concatenate([[100.0], p["close"][:-1, 0]])
    adv = np.full((T, 3), start_adv)
    adv[150:200, 0] = adv_window
    spec = {"venue": "NASDAQ", "universe": ["A"], "kind": "dsl", "entry": "close > 75", "exit": "close < 75",
            "sizing": {"method": "fixed", "weight": 0.5}}
    ev = []
    B.run(spec, p, compute_signals(spec, {}, p), DEFAULT_SETTINGS["costs"]["NASDAQ"], 50, 400,
          liquidity=(adv, np.full((T, 3), 0.01)), events=ev)
    return [e for e in ev if e["kind"] in ("fill", "skip")]


def test_backtest_exit_waits_through_zero_volume_and_fills_on_recovery():
    sells = [e for e in _bt(0.0) if e["kind"] == "fill" and e["side"] == "sell"]
    assert [e["t"] for e in sells] == [200]


def test_backtest_unknown_volume_exit_fills_immediately():
    sells = [e for e in _bt(np.nan) if e["kind"] == "fill" and e["side"] == "sell"]
    assert [e["t"] for e in sells] == [151]


def test_backtest_zero_volume_entry_is_skipped_and_says_why():
    ev = _bt(0.0, start_adv=0.0)
    assert not [e for e in ev if e["kind"] == "fill"]
    assert ev and ev[0]["reason"] == "no traded volume"
