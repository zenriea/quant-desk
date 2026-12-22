"""Market regime labels and the results split by them. Rules only; nothing here may reach the analyst."""
import pathlib

import numpy as np
import pytest

from conftest import make_strategy
from quantdesk import clock, db
from quantdesk.marketdata.base import Bar
from quantdesk.marketdata.store import daily_closes, upsert_bars
from quantdesk.research import regimes
from test_api import client  # noqa: F401  (fixture)

DAY = 86400


def put_days(symbol, closes, end=None):
    """One closing bar a day at 15:00 UTC; the last one is the day before ``end``."""
    today = int((end or clock.now()) // DAY)
    first = today - len(closes)
    upsert_bars(symbol, "15m", [Bar((first + i) * DAY + 54000, c, c, c, c, 1e6) for i, c in enumerate(closes)])
    return first


def wave(n, drift, swing):
    """Moves alternate around a drift, so the trend and the size of the swings are known."""
    return 100 * np.cumprod(1 + drift + swing * np.where(np.arange(n) % 2, 1, -1))


def test_labels_trend_and_swings():
    calm_up = wave(150, 0.002, 0.002)
    wild_down = calm_up[-1] * wave(40, -0.01, 0.03) / 100
    labels = regimes.label_days(np.r_[calm_up, wild_down], 252)
    assert labels[78] is None and labels[79] is not None  # needs 20 days of moves, then 60 of history
    assert labels[149].startswith("rising") and labels[-1] == "falling, volatile"


def test_a_day_is_labelled_only_from_earlier_days(env):
    closes = np.r_[wave(150, 0.002, 0.002), 1.0]  # a crash on the last day
    first = put_days("QQQ", closes)
    days, c = daily_closes("QQQ", clock.now())
    labels = regimes.label_days(c, 252)
    crash = first + 150
    assert regimes.label_at(days, labels, crash * DAY + 60).startswith("rising")
    assert regimes.label_at(days, labels, (crash + 1) * DAY + 60) == "falling, volatile"
    assert regimes.label_at(days, labels, first * DAY) is None


def test_unfinished_day_is_left_out(env):
    put_days("BTC-USD", [100.0, 101.0], end=clock.now() + DAY)  # the second close is today's
    assert daily_closes("BTC-USD", clock.now())[1].tolist() == [100.0]


def test_growth_is_split_by_regime():
    days, labels = np.array([10, 11, 12]), ["rising, calm", "falling, volatile", None]
    at = lambda d: d * DAY + 60  # noqa: E731
    split = regimes.by_regime([(at(10), 1.0), (at(11), 1.1), (at(12), 0.99), (at(13), 2.0)], days, labels)
    assert split == {"rising, calm": {"return": pytest.approx(0.1), "days": 1},
                     "falling, volatile": {"return": pytest.approx(-0.1), "days": 1}}


def test_endpoint_reports_markets_and_live_and_test_results(client):  # noqa: F811
    client.post("/api/login", json={"password": "correct horse"})
    empty = client.get("/api/regimes").json()
    assert [m["label"] for m in empty["markets"]] == [None, None] and empty["strategies"] == []
    first = put_days("QQQ", wave(200, 0.002, 0.002))
    sid = make_strategy()
    now = clock.now()
    curve = {"test": {"ts": [(first + 150) * DAY, (first + 160) * DAY], "v": [1.0, 1.05]}}
    db.ex("INSERT INTO hypotheses(id,created_at,venue,title,rationale,prediction,status,author) "
          "VALUES(1,?,'NASDAQ','x','r','p','supported','llm')", (now,))
    db.ex("INSERT INTO experiments(id,hypothesis_id,created_at,venue,kind,spec,spec_hash,status,equity_curve) "
          "VALUES(1,1,?,'NASDAQ','dsl','{}','h','passed',?)", (now, db.dumps(curve)))
    db.ex("INSERT INTO forward_books VALUES(?,?,?,'{}')", (sid, now - 3 * DAY, 20000))
    for k, r in ((2, 0.01), (1, 0.03)):
        db.ex("INSERT INTO forward_samples(strategy_id,ts,equity,allocation,pnl,unit_return) VALUES(?,?,1,1,1,?)",
              (sid, now - k * DAY, r))
    out = client.get("/api/regimes").json()
    stocks = out["markets"][0]
    assert stocks["symbol"] == "QQQ" and stocks["label"].startswith("rising") and stocks["vs_average"] > 0
    [row] = out["strategies"]
    assert sum(x["days"] for x in row["live"].values()) == 2
    assert np.prod([1 + x["return"] for x in row["live"].values()]) == pytest.approx(1.03)
    assert np.prod([1 + x["return"] for x in row["test"].values()]) == pytest.approx(1.05)


def test_the_analyst_never_sees_results_by_regime():
    """They include sealed-test results, which must not steer new ideas."""
    for path in pathlib.Path("quantdesk/agent").glob("*.py"):
        assert "regimes" not in path.read_text(encoding="utf-8"), path
