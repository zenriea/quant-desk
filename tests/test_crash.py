"""The crash simulator: arithmetic on current holdings, and no writes."""
import pytest

from conftest import make_strategy, put_quote
from quantdesk import clock, db, settings
from quantdesk.marketdata import ingest
from quantdesk.marketdata.base import Bar, DataError
from quantdesk.marketdata.store import daily_closes, upsert_bars
from quantdesk.marketdata.synthetic import SyntheticProvider
from quantdesk.trading import crash
from test_api import client  # noqa: F401  (fixture)
from test_regimes import put_days


def hold(sid, symbol, venue, qty, price):
    """A holding with matching cash, so equity stays $100,000 at ``price``."""
    db.ex("INSERT INTO positions(strategy_id,symbol,venue,qty,avg_cost) VALUES(?,?,?,?,?)", (sid, symbol, venue, qty, price))
    db.ex("INSERT INTO cash_ledger(ts,delta,kind,strategy_id) VALUES(?,?,'buy',?)", (clock.now(), -qty * price, sid))
    put_quote(symbol, price, price)


def by_name(result):
    return {s["name"]: s for s in result["scenarios"]}


def test_custom_shock_and_the_limits_it_reaches(env):
    sid = make_strategy(allocation=20_000)
    hold(sid, "AAPL", "NASDAQ", 200, 100)
    hold(0, "QQQ", "NASDAQ", 64, 500)
    hold(sid, "BTC-USD", "CRYPTO", 0.24, 100_000)
    s = by_name(crash.simulate(stocks=-0.2, crypto=0.0))["Your numbers"]
    assert s["loss"] == pytest.approx(0.2 * 52_000) and s["idle_loss"] == pytest.approx(0.2 * 32_000)
    assert s["loss_pct"] == pytest.approx(0.104)
    # crypto did not fall, so it is now $24,000 of $89,600, over 25%
    assert s["limits"] == ["daily_loss_limit_pct", "max_drawdown_pct", "max_position_pct", "max_crypto_pct"]
    mild = by_name(crash.simulate(stocks=-0.01, crypto=0.0))["Your numbers"]
    assert "max_drawdown_pct" not in mild["limits"] and "daily_loss_limit_pct" not in mild["limits"]


def test_replays_the_worst_stored_stretch_with_each_holdings_own_prices(env):
    put_days("QQQ", [100, 101, 91, 90, 95, 96, 97, 98])
    put_days("AAPL", [50, 50, 40, 44, 50, 50, 50, 50])
    sid = make_strategy()
    hold(sid, "AAPL", "NASDAQ", 100, 100)
    out = by_name(crash.simulate())
    day = out["Worst day for stocks"]
    assert day["stocks"] == pytest.approx(91 / 101 - 1) and day["loss"] == pytest.approx(0.2 * 10_000)
    assert day["limits"] == []
    assert out["Worst week for stocks"]["loss"] == pytest.approx(0.2 * 10_000)  # the low point, not the last day
    assert out["Worst week for stocks"]["stocks"] == pytest.approx(91 / 100 - 1)  # the market up to that low
    assert "Worst month for stocks" not in out and "Worst day for crypto" not in out  # too little history


def test_multi_day_fall_checks_each_day_against_the_daily_limit(env):
    put_days("QQQ", [100, 98, 96, 94, 92, 90])  # about 2% a day
    hold(0, "QQQ", "NASDAQ", 160, 500)
    week = by_name(crash.simulate())["Worst week for stocks"]
    assert week["loss_pct"] == pytest.approx(0.08) and week["limits"] == []
    settings.operator_update("risk", {"daily_loss_limit_pct": 0.015})
    assert by_name(crash.simulate())["Worst week for stocks"]["limits"] == ["daily_loss_limit_pct"]


def test_holding_without_history_moves_like_its_market(env):
    put_days("QQQ", [100, 80])
    hold(make_strategy(), "NEWCO", "NASDAQ", 100, 100)
    out = crash.simulate()
    assert by_name(out)["Worst day for stocks"]["loss"] == pytest.approx(2_000) and out["estimated"] == ["NEWCO"]


def put_daily(symbol, first_day, closes):
    upsert_bars(symbol, "1d", [Bar((first_day + i) * 86400, c, c, c, c, 1.0) for i, c in enumerate(closes)])


def test_replays_the_covid_crash_from_daily_prices(env):
    put_days("QQQ", [100, 99])  # 15-minute history alone does not reach 2020
    put_days("BTC-USD", [100, 99])
    assert "Covid crash" not in by_name(crash.simulate())
    start = crash.CRASHES[0][1] // 86400
    put_daily("QQQ", start - 1, [100, 100, 90, 70, 95])
    put_daily("BTC-USD", start - 1, [100, 100, 80, 50, 60])
    sid = make_strategy()
    hold(sid, "BTC-USD", "CRYPTO", 0.1, 100_000)
    hold(sid, "NEWCO", "NASDAQ", 100, 100)
    out = crash.simulate()
    covid = by_name(out)["Covid crash"]
    assert (covid["stocks"], covid["crypto"]) == (pytest.approx(-0.3), pytest.approx(-0.5))
    assert covid["loss"] == pytest.approx(5_000 + 3_000) and covid["end"] == (start + 2) * 86400
    assert out["estimated"] == ["NEWCO"] and out["since"] == (start - 1) * 86400
    assert "2022 fall" in by_name(out)


def test_daily_prices_are_stored_apart_and_replaced_whole(env):
    ingest.set_provider("NASDAQ", SyntheticProvider("NASDAQ"))
    put_daily("QQQ", 17_000, [1.0])  # an old price basis
    ingest.ingest_daily("QQQ")
    days, closes = daily_closes("QQQ", clock.now(), "1d")
    assert days[0] > 17_000 and len(days) > 2_000 and days[-1] == clock.now() // 86400 - 1
    assert not len(daily_closes("QQQ", clock.now())[0])  # research and regimes still see 15-minute bars only

    class Empty(SyntheticProvider):
        def fetch_bars(self, symbols, timeframe, start, end):
            return {}
    ingest.set_provider("NASDAQ", Empty("NASDAQ"))
    with pytest.raises(DataError):
        ingest.ingest_daily("QQQ")
    assert len(daily_closes("QQQ", clock.now(), "1d")[0]) == len(days)  # a failed download keeps what was there


def test_worker_downloads_one_symbol_per_tick_once_a_day(env, monkeypatch):
    from quantdesk import worker
    calls = []

    def fetch(symbol):
        calls.append(symbol)
        if symbol == "BTC-USD":
            raise DataError("down")
    monkeypatch.setattr(ingest, "ingest_daily", fetch)
    monkeypatch.setattr(db, "check_owner", lambda: None)
    hold(make_strategy(), "AAPL", "NASDAQ", 1, 100)
    for _ in range(5):
        worker.daily_tick()
    assert calls == ["AAPL", "BTC-USD", "QQQ"]
    clock.advance(301)
    worker.daily_tick()
    worker.daily_tick()
    assert calls[3:] == ["BTC-USD"]  # only the failed one is tried again within the day


def test_trying_a_share_changes_nothing(env):
    make_strategy(allocation=10_000)
    put_quote("QQQ", 500, 500)
    before = db.connect().total_changes
    s = crash.simulate(stocks=-0.5, idle_share=0.4)
    assert s["idle_value"] == pytest.approx(36_000) and by_name(s)["Your numbers"]["loss"] == pytest.approx(18_000)
    assert crash.simulate()["idle_value"] == 0 and settings.get("risk")["idle_cash_qqq_pct"] == 0
    assert db.connect().total_changes == before


def test_endpoint_bounds_its_input(client):  # noqa: F811
    assert client.get("/api/crash").status_code == 401
    client.post("/api/login", json={"password": "correct horse"})
    assert client.get("/api/crash?stocks=-0.3&crypto=-0.5&idle_share=0.4").status_code == 200
    for bad in ("stocks=0.1", "stocks=-1.5", "crypto=nan", "idle_share=2"):
        assert client.get(f"/api/crash?{bad}").status_code == 422
