"""Selling short and pairs: accounting, limits, rules, backtests and the live loop. No outside calls."""
import numpy as np
import pytest

from conftest import make_strategy, put_bars, put_quote
from quantdesk import clock, db, settings
from quantdesk.config import DEFAULT_SETTINGS
from quantdesk.marketdata.freshness import expected_last_bar
from quantdesk.research import backtest, strategy
from quantdesk.trading import autopsy, corporate, crash, execution, idle_cash, ledger, live, risk
from test_dividends import _div, _session_after
from test_evolution import _idea
from test_ideas import DEC, HYP, desk  # noqa: F401  (fixture)
from test_ledger import _order
from test_risk import LIM, ev, req, snap

NO_COST = dict.fromkeys(DEFAULT_SETTINGS["costs"]["NASDAQ"], 0.0)
SHORT = {"direction": "short", "stop_loss_pct": 0.1}
PAIR = {"direction": "pair", "universe": ["AAPL", "MSFT"], "stop_loss_pct": 0.2}


def fill(sid, side, qty, price, fee=0.0, symbol="AAPL"):
    return ledger.apply_fill(_order(sid, symbol, side, qty), qty, price, fee, {})


def allow(share=0.3):
    settings.operator_update("risk", {"max_short_pct": share})


# ---------------------------------------------------------------- accounting
def test_short_and_cover_accounting(env):
    sid = make_strategy()
    put_quote("AAPL", 100, 100)
    fill(sid, "short", 10, 100.0, 1.0)
    fill(sid, "short", 10, 110.0, 1.0)
    pos = ledger.sleeve_positions(sid)[0]
    assert pos["qty"] == -20 and pos["avg_cost"] == pytest.approx(105)
    eb = ledger.equity_breakdown()
    assert eb["cash"] == pytest.approx(100_000 + 2_100 - 2) and eb["equity"] == pytest.approx(100_000 + 100 - 2)
    assert eb["gross"] == eb["short"] == pytest.approx(2_000) and eb["free_cash"] == pytest.approx(eb["cash"] - 4_000)
    fill(sid, "cover", 5, 90.0, 0.5)
    assert ledger.sleeve_positions(sid)[0]["realized_pnl"] == pytest.approx(5 * 15 - 2.5)
    assert ledger.integrity_check()["ok"] and not db.q("SELECT 1 FROM completed_trades")
    fill(sid, "cover", 15, 120.0)
    assert not ledger.sleeve_positions(sid) and len(db.q("SELECT 1 FROM completed_trades")) == 1
    assert ledger.sleeve_equity(sid, 0)["equity"] == pytest.approx(5 * 15 - 15 * 15 - 2.5)
    assert ledger.integrity_check()["ok"]


def test_a_sleeve_holds_one_direction_and_only_shorts_may_be_negative(env):
    a, b = make_strategy(), make_strategy()
    put_quote("AAPL", 100, 100)
    fill(a, "buy", 5, 100.0)
    fill(b, "short", 5, 100.0)
    for sid, side, qty in ((a, "short", 1), (a, "cover", 1), (b, "buy", 1), (b, "sell", 1), (b, "cover", 6)):
        with pytest.raises(ValueError):
            fill(sid, side, qty, 100.0)
    eb = ledger.equity_breakdown()
    assert eb["positions"]["AAPL"]["qty"] == 0 and eb["gross"] == 1_000 and eb["equity"] == pytest.approx(100_000)
    assert ledger.integrity_check()["ok"]
    db.ex("UPDATE positions SET qty=-5 WHERE strategy_id=?", (a,))
    assert ledger.integrity_check()["negative_positions"] == [f"{a}:AAPL"]


def test_borrow_fee_is_charged_once_per_night_and_rebuilds(env):
    sid = make_strategy()
    put_quote("AAPL", 100, 100)
    fill(sid, "short", 100, 100.0)
    assert ledger.charge_borrow() == 0  # no night has passed
    clock.advance(3 * 86400)
    assert ledger.charge_borrow() == pytest.approx(10_000 * 0.01 * 3 / 365)
    assert ledger.charge_borrow() == 0
    clock.advance(3600)
    fill(sid, "cover", 100, 100.0)
    story = autopsy.autopsies()[0]
    assert story["short"] and story["pnl"] == pytest.approx(-10_000 * 0.01 * 3 / 365) == pytest.approx(-story["fees"])
    assert ledger.sleeve_equity(sid, 0)["equity"] == pytest.approx(story["pnl"]) and ledger.integrity_check()["ok"]


def test_a_short_owes_the_dividend_and_survives_a_split(env):
    sid = make_strategy()
    put_quote("AAPL", 100, 100)
    clock.advance(600)
    fill(sid, "short", 10, 100.0)
    ex, ex_open = _session_after(clock.now())
    clock.set_fixed(ex_open + 60)
    corporate.apply_dividend(_div(ex, 0.5))
    assert ledger.cash() == pytest.approx(101_000 - 5)
    assert "owe the dividend" in db.q1("SELECT body FROM journal WHERE title LIKE '%dividend%'")["body"]
    corporate.apply_split("AAPL", 2.0, "test")
    pos = ledger.sleeve_positions(sid)[0]
    assert pos["qty"] == -20 and pos["avg_cost"] == pytest.approx(50) and ledger.integrity_check()["ok"]


# ---------------------------------------------------------------- limits
def test_short_limits(env):
    lim = {**LIM, "max_short_pct": 0.1}
    assert ev(req("short"), snap(), lim).approved
    assert not ev(req("short"), snap(), {**LIM, "max_short_pct": 0.0}).approved  # off by default
    d = ev(req("short", qty=100), snap(short=6_000, open_short_notional=1_000), lim)
    assert d.approved and d.qty * 100 == pytest.approx(3_000) and "max_short_pct" in d.reason
    assert not ev(req("short", symbol="BTC-USD"), snap(), lim).approved
    assert not ev(req("short"), snap(sleeve_qty=5), lim).approved
    assert not ev(req("buy"), snap(sleeve_qty=-5), lim).approved
    assert not ev(req("short"), snap(paused=True), lim).approved
    # buying back is never blocked by loss limits or missing cash, and never exceeds what is owed
    d = ev(req("cover", qty=20), snap(sleeve_qty=-10, cash=0, paused=True, drawdown_halt=True, equity=90_000), lim)
    assert d.approved and d.qty == 10
    assert not ev(req("cover"), snap(sleeve_qty=10), lim).approved


def test_short_sale_money_does_not_buy_anything(env):
    sid = make_strategy(allocation=20_000)
    put_quote("AAPL", 100, 100)
    fill(sid, "short", 150, 100.0)
    put_quote("MSFT", 100, 100)
    s = risk.snapshot_for(risk.OrderRequest("MSFT", "buy", 1, 100, sid))
    assert s.cash == pytest.approx(100_000 - 15_000) and s.strategy_invested == s.gross == s.short == 15_000
    assert idle_cash.target(100_000, 1.0) == pytest.approx(0.79 * 100_000 - 20_000)
    assert DEFAULT_SETTINGS["risk"]["max_short_pct"] == 0


def test_crash_test_includes_rallies_when_short(env):
    from test_regimes import put_days
    put_days("QQQ", [100, 101, 91, 90, 99, 96, 97, 98])
    put_days("AAPL", [50, 50, 40, 44, 55, 50, 50, 50])
    sid = make_strategy()
    put_quote("AAPL", 100, 100)
    fill(sid, "short", 100, 100.0)
    out = {s["name"]: s for s in crash.simulate(stocks=-0.2)["scenarios"]}
    assert out["Best day for stocks"]["loss"] == pytest.approx(0.25 * 10_000)
    assert out["Worst day for stocks"]["loss"] == pytest.approx(-0.2 * 10_000)
    assert out["Your numbers"]["loss"] == pytest.approx(-2_000)


# ---------------------------------------------------------------- rules
def spec_of(**kw):
    return {"name": "x", "venue": "NASDAQ", "universe": ["AAPL"], "kind": "dsl", "entry": "close > 0", "exit": "close < 0",
            "sizing": {"method": "fixed", "weight": 0.5}, "params": {}, **kw}


@pytest.mark.parametrize("bad", [
    {"direction": "sideways"}, {"direction": "short"}, {"entry": "spread > 0"},
    {**SHORT, "entry": "spread > 0"}, {**SHORT, "venue": "CRYPTO", "universe": ["BTC-USD"]},
    {**PAIR, "universe": ["AAPL"]}, {**PAIR, "rank_by": "close", "top_k": 1},
    {**PAIR, "sizing": {"method": "fixed", "weight": 0.6}},
    {**PAIR, "sizing": {"method": "inverse_vol", "weight": 0.2, "max_weight": 0.8, "target_vol": 0.2, "vol_lookback": 20}},
])
def test_invalid_directions(bad):
    with pytest.raises(strategy.SpecError):
        strategy.validate_spec(spec_of(**bad), DEFAULT_SETTINGS["universe"])


def test_valid_directions_and_hashes():
    strategy.validate_spec(spec_of(**SHORT), DEFAULT_SETTINGS["universe"])
    strategy.validate_spec(spec_of(**PAIR, entry="zscore(spread, 20) < -2", exit="spread > 0"), DEFAULT_SETTINGS["universe"])
    from quantdesk.agent.analyst import spec_from_llm
    raw = {**spec_of(), "params": [], "direction": "long"}
    assert "direction" not in spec_from_llm(raw, "NASDAQ")


def test_stop_and_take_profit_are_mirrored_for_a_short():
    def reason(px):
        sig = strategy.Signals(np.zeros((1, 1), bool), np.zeros((1, 1), bool), None, np.ones((1, 1)))
        st = strategy.PosState()
        st.filled(100.0, 0)
        out = strategy.step(spec_of(**SHORT, take_profit_pct=0.05), [st], 0, sig, np.array([px]))
        return out.exit[0][1] if out.exit else None
    assert reason(111) == "stop-loss 10%" and reason(94) == "take-profit 5%" and reason(103) is None


def test_a_pair_never_keeps_one_half():
    spec = spec_of(**PAIR)
    off = np.zeros((1, 2), bool)
    sig = strategy.Signals(off, off, None, np.ones((1, 2)))
    a, b = strategy.PosState(), strategy.PosState()
    a.filled(100.0, 0)
    b.pending = "buy"
    assert not strategy.step(spec, [a, b], 0, sig, np.array([100.0, 100.0])).exit  # still opening
    b.pending = None
    out = strategy.step(spec, [a, b], 0, sig, np.array([100.0, 100.0]))
    assert out.exit == [(0, "the other half of the pair is not held")]
    a, b = strategy.PosState(), strategy.PosState()
    a.filled(100.0, 0)
    b.filled(100.0, 0)
    out = strategy.step(spec, [a, b], 0, sig, np.array([100.0, 121.0]))  # only the short half hits its stop
    assert [j for j, _ in out.exit] == [1, 0]


# ---------------------------------------------------------------- backtests
def panel(**closes):
    c = np.column_stack([np.asarray(v, dtype=float) for v in closes.values()])
    ts = 1794409200 + 900 * np.arange(len(c))
    return {"ts": ts, "symbols": list(closes), "benchmark": None, "open": c.copy(), "high": c, "low": c, "close": c,
            "volume": np.full_like(c, 1e9)}


def run(spec, p, costs=NO_COST, **kw):
    sig = strategy.compute_signals(spec, {}, p)
    deep = (np.full_like(p["close"], np.nan), np.full_like(p["close"], np.nan))
    return backtest.run(spec, p, sig, costs, 0, len(p["ts"]), capital=10_000.0, liquidity=deep, **kw)


def test_short_backtest_gains_when_the_price_falls():
    spec = spec_of(**SHORT, entry="close > 99", exit="close < 85", universe=["AAPL"])
    events = []
    p = panel(AAPL=[100, 100, 90, 80, 80, 80])
    r = run(spec, p, events=events)
    # sold at 100, bought back at 80 on the bar after the exit signal
    assert r.metrics["n_trades"] == 1 and r.trades[0]["qty"] == 50 and r.trades[0]["pnl"] == pytest.approx(1_000)
    assert r.equity[-1] == pytest.approx(11_000) and r.trades[0]["return"] == pytest.approx(0.2)
    assert [e["side"] for e in events if e["kind"] == "fill"] == ["short", "cover"]
    assert min(run(spec, panel(AAPL=[100] * 4)).equity) == 10_000 and r.exposure < 0


def test_short_backtest_pays_costs_and_borrow():
    spec = spec_of(**SHORT, entry="close > 0", exit="close < 0")
    p = panel(AAPL=[100] * 200)  # crosses UTC midnight twice
    r = run(spec, p, {**NO_COST, "short_borrow_bps_per_year": 365.0})
    nights = p["ts"][-1] // 86400 - p["ts"][1] // 86400
    assert nights == 2 and r.fees_paid == pytest.approx(5_000 * 0.0001 * nights)
    assert r.equity[-1] == pytest.approx(10_000 - r.fees_paid) and r.open_positions == 1
    assert run(spec, p, DEFAULT_SETTINGS["costs"]["NASDAQ"]).equity[-1] < 10_000


def test_pair_backtest_counts_one_trade_and_ignores_the_market():
    spec = spec_of(**PAIR, entry="spread < -0.05", exit="spread > -0.01")
    both_fall = panel(AAPL=[100, 90, 90, 80, 80, 80, 80], MSFT=[100, 100, 100, 80, 80, 80, 80])
    r = run(spec, both_fall)
    assert len(r.trades) == 2 and r.metrics["n_trades"] == 1
    # long 55 at 90 loses 550, short 50 at 100 gains 1000
    assert r.equity[-1] == pytest.approx(10_450) and r.metrics["avg_trade_return"] == pytest.approx(450 / 9_950)
    quiet = panel(AAPL=[100, 101, 102, 103], MSFT=[100, 101, 102, 103])
    assert run(spec, quiet).metrics["n_trades"] == 0


def test_short_cap_applies_to_the_deployment_size():
    spec = spec_of(**SHORT)
    policy = dict(minimum=1.0, order=1e9, gross=1e9, decimals=0, short=0.0)
    assert run(spec, panel(AAPL=[100] * 5), policy=policy).open_positions == 0
    assert run(spec, panel(AAPL=[100] * 5), policy={**policy, "short": 2_000.0}).open_positions == 1


# ---------------------------------------------------------------- live loop
def start(spec, last, allocation=20_000.0):
    """A strategy with 40 stored bars, the last of which closes at ``last`` per symbol."""
    bar = expected_last_bar("NASDAQ", clock.now())
    for s, px in last.items():
        put_bars(s, [100.0] * 39 + [px], start=bar - 39 * 900, volume=5e7)
        put_quote(s, px, px)
    return make_strategy({"entry": "close > 0", "exit": "close < 0", **spec}, allocation=allocation)


def evaluate(sid):
    return live.evaluate_strategy(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))))


def settle(prices):
    due = db.q1("SELECT MAX(eligible_at) t FROM orders")["t"]
    clock.set_fixed(max(clock.now(), due) + 1)
    for s, px in prices.items():
        put_quote(s, px, px)
    return execution.process_orders()


def orders():
    return [(o["symbol"], o["side"], o["status"]) for o in db.q("SELECT * FROM orders ORDER BY id")]


def next_bar(sid, prices):
    clock.advance(3600)
    bar = expected_last_bar("NASDAQ", clock.now())
    for s, px in prices.items():
        put_bars(s, [px], start=bar, volume=5e7)
        put_quote(s, px, px)
    return evaluate(sid)


def test_a_short_opens_and_stops_out_live(env):
    allow()
    sid = start({**SHORT, "universe": ["AAPL"]}, {"AAPL": 100.0})
    evaluate(sid)
    assert "Short entry signal" in db.q1("SELECT rationale FROM orders")["rationale"]
    settle({"AAPL": 100.0})
    assert ledger.sleeve_qty(sid, "AAPL") == pytest.approx(-100)
    state = db.q1("SELECT * FROM strategy_state WHERE strategy_id=?", (sid,))
    assert state["in_position"] == 1 and state["pending_side"] is None
    next_bar(sid, {"AAPL": 112.0})
    assert orders() == [("AAPL", "short", "filled"), ("AAPL", "cover", "submitted")]
    settle({"AAPL": 112.0})
    assert not ledger.sleeve_positions(sid) and ledger.integrity_check()["ok"]
    assert ledger.sleeve_equity(sid, 20_000)["equity"] < 20_000 - 1_190


def test_shorts_are_off_until_the_operator_sets_a_share(env):
    sid = start({**SHORT, "universe": ["AAPL"]}, {"AAPL": 100.0})
    evaluate(sid)
    assert orders() == [("AAPL", "short", "rejected")]
    assert "max_short_pct" in db.q1("SELECT status_note FROM orders")["status_note"]


def test_pair_opens_in_equal_parts_and_closes_together(env):
    allow(0.05)  # only half of the wanted short fits, so the bought half shrinks with it
    sid = start(PAIR, {"AAPL": 100.0, "MSFT": 100.0})
    evaluate(sid)
    settle({"AAPL": 100.0, "MSFT": 100.0})
    q = {p["symbol"]: p["qty"] for p in ledger.sleeve_positions(sid)}
    assert q["MSFT"] == pytest.approx(-50, abs=1) and q["AAPL"] == pytest.approx(50, abs=1)
    next_bar(sid, {"AAPL": 79.0, "MSFT": 100.0})  # the bought half hits its stop
    settle({"AAPL": 79.0, "MSFT": 100.0})
    assert not ledger.sleeve_positions(sid) and ledger.integrity_check()["ok"]
    from quantdesk.agent.review import live_stats
    assert live_stats(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))))["closed_trades"] == 1
    assert len(autopsy.autopsies()) == 2 and all("one half of a pair" in a["verdict"] for a in autopsy.autopsies())


def test_a_pair_opens_no_half_alone(env):
    sid = start(PAIR, {"AAPL": 100.0, "MSFT": 100.0})  # shorting is off: the short half is rejected
    evaluate(sid)
    assert orders() == [("AAPL", "buy", "cancelled"), ("MSFT", "short", "rejected")]
    assert not db.q("SELECT 1 FROM strategy_state WHERE in_position=1 OR pending_side IS NOT NULL")


def test_retiring_a_short_buys_it_back(env):
    allow()
    sid = start({**SHORT, "universe": ["AAPL"]}, {"AAPL": 100.0})
    evaluate(sid)
    settle({"AAPL": 100.0})
    live.retire_strategy(dict(db.q1("SELECT * FROM strategies WHERE id=?", (sid,))), "test")
    assert orders()[-1] == ("AAPL", "cover", "submitted")


# ---------------------------------------------------------------- research
def test_variants_keep_the_direction_and_stop_while_shorting_is_off(env):
    from quantdesk.agent import evolution
    eid = _idea()
    _idea(entry="rsi(close, n) < 30", exit_="rsi(close, n) > 60", val=0.8, title="Dip")
    spec = {**db.loads(db.q1("SELECT spec FROM experiments WHERE id=?", (eid,))["spec"]), **SHORT}
    db.ex("UPDATE experiments SET spec=? WHERE id=?", (db.dumps(spec), eid))
    assert "direction" not in evolution.propose("NASDAQ")["spec"]
    allow()
    first = evolution.propose("NASDAQ")
    assert first["spec"]["direction"] == "short" and len(first["spec"]["evolved_from"]) == 1  # not mixed with a buying idea
    pair = {**spec, **PAIR}
    assert evolution._core(pair) != evolution._core({**pair, "universe": pair["universe"][::-1]})


def test_a_pair_idea_is_refused_until_shorting_is_on_then_tested(desk):  # noqa: F811
    from quantdesk.agent import ideas
    pair = {**HYP, "spec": {**HYP["spec"], "universe": ["AAPL", "MSFT"], "direction": "pair", "stop_loss_pct": 0.2,
                            "entry": "zscore(spread, n) < -1", "exit": "zscore(spread, n) > 0"}}
    ideas.submit("NASDAQ", "Buy AAPL and short MSFT when the gap is wide.")
    calls = desk(pair, pair)
    assert '"short_selling_allowed": false' in calls[0]["messages"][0]["content"]
    assert ideas.listing()[0]["status"] == "declined" and not db.q("SELECT 1 FROM experiments")
    allow()
    ideas.submit("NASDAQ", "Buy AAPL and short MSFT when the gap is wide.")
    calls = desk(pair, DEC)
    assert '"short_selling_allowed": true' in calls[0]["messages"][0]["content"]
    e = db.q1("SELECT * FROM experiments")
    test = db.loads(e["test"])
    assert e["status"] in ("passed", "failed") and test["n_trades"] > 0 and abs(test["exposure"]) < 0.05
    assert any("borrowed" in n for n in db.loads(e["leakage"])["notes"])
