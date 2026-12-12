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


def test_boolean_rank_by_is_a_spec_error():
    from quantdesk.research import dsl
    from quantdesk.research.strategy import SpecError, validate_spec
    assert dsl.is_boolean("close > sma(close, n)") and not dsl.is_boolean("ret(close, n)")
    with pytest.raises(SpecError, match="numeric score"):
        validate_spec(_spec(rank_by="close > sma(close, n)", top_k=1), {"CRYPTO": ["BTC-USD"]})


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
