"""After a change of benchmark, no page may compare the old one's value with the new one's."""
import pytest
from fastapi.testclient import TestClient

from quantdesk import clock, db, settings, timemachine


@pytest.fixture()
def client(env, monkeypatch):
    import quantdesk.api.app as appmod
    monkeypatch.setattr(appmod, "cfg", env)
    return TestClient(appmod.app)


def record(benchmark):
    clock.advance(3600)
    ts = clock.now() // 60 * 60
    db.ex("INSERT INTO equity_snapshots(ts, equity, cash, gross, crypto_gross, benchmark_equity, crypto_benchmark_equity, peak_equity) "
          "VALUES(?,100000,100000,0,0,?,100000,100000)", (ts, benchmark))
    clock.advance(120)


def shown(client):
    rows = client.get("/api/equity").json()
    account = client.get("/api/state").json()["account"]
    return [r["benchmark_equity"] for r in rows], account["benchmark_symbol"], account["benchmark_equity"], account["benchmark_return"]


def test_only_the_current_benchmarks_own_records_are_compared(client):
    record(100_000)
    record(110_000)
    assert shown(client) == ([100_000, 110_000], "QQQ", 110_000, pytest.approx(.1))
    settings.operator_update("benchmarks", {"CRYPTO": "ETH-USD"})  # another benchmark: nothing changes here
    assert shown(client)[0] == [100_000, 110_000]
    assert all(r["crypto_benchmark_equity"] == 100000 for r in client.get("/api/equity").json())
    settings.operator_update("benchmarks", {"account": "SPY"})
    assert shown(client) == ([None, None], "SPY", None, None)  # no SPY record yet
    record(100_000)
    record(101_000)
    # SPY only counts from here, so it has no return for the account's whole life.
    assert shown(client) == ([None, None, 100_000, 101_000], "SPY", 101_000, None)
    assert timemachine.rewind(clock.now())["account"]["benchmark_return"] is None
    settings.operator_update("benchmarks", {"account": "QQQ"})
    record(121_000)  # QQQ still counts from its own start, so its old records fit again
    assert shown(client) == ([100_000, 110_000, None, None, 121_000], "QQQ", 121_000, pytest.approx(.21))
    assert timemachine.rewind(clock.now())["account"]["benchmark_return"] == pytest.approx(.21)


def test_a_record_from_the_minute_of_the_change_belongs_to_neither(client):
    ts = clock.now() // 60 * 60 + 60
    clock.advance(ts + 30 - clock.now())
    db.ex("INSERT INTO equity_snapshots(ts, equity, cash, gross, crypto_gross, benchmark_equity, crypto_benchmark_equity, peak_equity) "
          "VALUES(?,100000,100000,0,0,100000,100000,100000)", (ts,))
    settings.operator_update("benchmarks", {"account": "SPY"})
    assert shown(client)[0] == [None]


def test_a_change_at_the_next_minutes_start_leaves_the_record_alone(client):
    ts = clock.now() // 60 * 60 + 60
    clock.advance(ts + 60 - clock.now())
    db.ex("INSERT INTO equity_snapshots(ts, equity, cash, gross, crypto_gross, benchmark_equity, crypto_benchmark_equity, peak_equity) "
          "VALUES(?,100000,100000,0,0,100000,100000,100000)", (ts,))
    settings.operator_update("benchmarks", {"account": "SPY"})
    settings.operator_update("benchmarks", {"account": "QQQ"})
    assert shown(client)[0] == [100_000]


def test_bitcoin_series_is_independent_of_research_benchmark(client):
    from conftest import put_quote
    from quantdesk import worker
    from quantdesk.trading import mtm

    for i, price in enumerate([100, 110, 110, 121]):
        if i == 2:
            settings.operator_update("benchmarks", {"CRYPTO": "ETH-USD"})
            settings.operator_update("universe", {"CRYPTO": ["ETH-USD"]})
            assert "BTC-USD" in worker.market_symbols()["CRYPTO"]
        put_quote("BTC-USD", price, price)
        put_quote("ETH-USD", 20, 20)
        mtm.snapshot()
        clock.advance(60)
    rows = client.get("/api/equity").json()
    assert [r["crypto_benchmark_equity"] for r in rows] == pytest.approx([100000, 110000, 110000, 121000])


def test_legacy_eth_and_ambiguous_snapshots_are_hidden_from_bitcoin(client):
    record(100000)
    clock.advance(30)
    db.ex("INSERT INTO equity_snapshots(ts,equity,cash,gross,crypto_gross,crypto_benchmark_equity,peak_equity) "
          "VALUES(?,100000,100000,0,0,110000,100000)", (clock.now() - 30,))
    settings.operator_update("benchmarks", {"CRYPTO": "ETH-USD"})
    record(100000)
    settings.operator_update("benchmarks", {"CRYPTO": "BTC-USD"})
    record(100000)
    rows = client.get("/api/equity").json()
    assert [r["crypto_benchmark_equity"] for r in rows] == [100000, None, None, 100000]
