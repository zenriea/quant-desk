import numpy as np
import pytest
from conftest import put_bars
from quantdesk.marketdata import store
from quantdesk.research import observe, dsl


def test_blind_slice_loaded_after_cutoff(env,monkeypatch):
    start=1700000100
    put_bars("QQQ", [100.]*6000, start=start)
    put_bars("AAPL", [90.]*6000, start=start)
    orig=store.load_panel
    def bounded(*a,**kw):
        p=orig(*a,**kw)
        assert len(p["ts"]) <= 2000
        assert p["ts"][-1] == start+4497*900
        return p
    monkeypatch.setattr(store,"load_panel",bounded)
    r=observe.observe("NASDAQ",["AAPL"],"QQQ",blind_frac=.75)
    assert r["bars"]==4498 and r["symbols"]["AAPL"]["last"]==90.


@pytest.mark.parametrize("fn,reduce", [(dsl.highest,np.max),(dsl.lowest,np.min)])
def test_extremes_preserve_causal_nans(monkeypatch,fn,reduce):
    x=np.array([[3.,2.],[1.,np.nan],[4.,6.],[8.,7.]])
    expected=np.vstack([np.full(2,np.nan)] + [reduce(x[i-1:i+1],axis=0) for i in range(1,4)])
    monkeypatch.setattr(np.lib.stride_tricks,"sliding_window_view", lambda *a,**kw: pytest.fail("window expansion"))
    np.testing.assert_allclose(fn(x,2), expected, equal_nan=True)


def test_panel_streams_bar_rows_without_fetchall(env, monkeypatch):
    from quantdesk import db
    put_bars("BTC-USD", [10., 20., 30.], start=1700000100)
    put_bars("ETH-USD", [40., 50.], start=1700001000)
    orig = db.q

    def bounded(sql, *args):
        if "FROM bars" in sql:
            pytest.fail("materialized the entire SQLite result in Python")
        return orig(sql, *args)

    monkeypatch.setattr(db, "q", bounded)
    panel = store.load_panel(["BTC-USD", "ETH-USD", "MISSING"], "15m")
    np.testing.assert_equal(panel["close"], [[10, np.nan, np.nan], [20, 40, np.nan], [30, 50, np.nan]])


def test_large_rolling_sums_bound_temporary_arrays(monkeypatch):
    x = np.ones((50000, 12))
    x[2000, 2] = np.nan
    expected = dsl.sma(x, 20)
    original = np.cumsum

    def bounded(arr, *args, **kwargs):
        assert arr.size < x.size
        return original(arr, *args, **kwargs)

    monkeypatch.setattr(np, "cumsum", bounded)
    np.testing.assert_equal(dsl.sma(x, 20), expected)
