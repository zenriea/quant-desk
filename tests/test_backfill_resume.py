from quantdesk import db, clock
from quantdesk.marketdata import ingest, store, alpaca, coinbase
from quantdesk.marketdata.base import Bar, DataError
from conftest import put_bars


def test_page_commit_and_retry_after_restart(env):
    class Pages:
        def __init__(self):
            self.calls = []
        def history_page(self, sym, tf, start, end, token):
            self.calls.append((start,end,token))
            if len(self.calls)==2:
                raise DataError("retry")
            return [Bar(end-900 if not token else end-1800,10,11,9,10,100)], None if token else "p2"
    p=Pages()
    now = int(clock.now() // 900)*900
    put_bars("BTC-USD",[100.],start=now-900)
    for _ in range(3):
        ingest.history_step(p, "CRYPTO", ["BTC-USD"], now, pages=1)
        db.close_thread_connection()
    assert [c[-1] for c in p.calls] == [None,"p2","p2"]
    assert p.calls[1] == p.calls[2]
    assert len(store.load_bars("BTC-USD","15m")["ts"]) == 3


def test_alpaca_token_and_coinbase_request_bound(monkeypatch):
    calls = []
    def get(url,params,**kw):
        calls.append(params)
        return {"bars":{}, "next_page_token":"more"} if "/stocks/" in url else []
    monkeypatch.setattr(alpaca,"get_json",get)
    monkeypatch.setattr(coinbase,"get_json",get)
    p = alpaca.AlpacaProvider("key","secret")
    assert p.history_page("AAPL","15m",0,86400,"p2") == ([], "more")
    assert calls[0]["page_token"]=="p2"
    _, token = coinbase.CoinbaseProvider().history_page("BTC-USD","15m",0,900*600,None)
    assert int(token)==900*299 and len(calls)==2


def test_overlap_repairs_missing_bar(env):
    now=int(clock.now()//900)*900
    sym="BTC-USD"
    put_bars(sym,[100],start=now-2700)
    put_bars(sym,[101],start=now-900)
    db.set_meta(f"history_extended:{sym}:15m",str(ingest.BACKFILL_DAYS["CRYPTO"]))
    class Fixed:
        def fetch_bars(self,*args):
            return {sym:[Bar(now-1800,100,102,99,100,10)]}
    ingest.set_provider("CRYPTO",Fixed())
    ingest.ingest_bars("CRYPTO",[sym])
    assert len(store.load_bars(sym,"15m")["ts"]) == 3


def test_readjustment_pages_do_not_publish_a_partial_history(env):
    now = int(clock.now() // 900)*900
    put_bars("BTC-USD",[100,110],start=now-2700)
    class Paged:
        def history_page(self,sym,tf,start,end,token):
            if not token:
                return [Bar(now-2700,90,91,89,90,1)], "more"
            return [Bar(now-1800,99,100,98,99,1)], None
    args = Paged(),"CRYPTO","BTC-USD","15m",1.1,now
    ingest._handle_readjustment(*args)
    db.close_thread_connection()
    assert list(store.load_bars("BTC-USD","15m")["close"]) == [100,110]
    ingest._handle_readjustment(*args)
    assert list(store.load_bars("BTC-USD","15m")["close"]) == [90,99]
