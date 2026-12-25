"""The facts a summary may use, and the AI summary that may only rephrase them. No real AI call is made here."""
import json
from types import SimpleNamespace

import pytest

from conftest import NASDAQ_OPEN_TS, make_strategy
from quantdesk import alerts, clock, db, settings
from quantdesk.agent import summary
from quantdesk.agent.analyst import LLMAnalyst
from quantdesk.agent.llm import LLM, BudgetExceeded, LLMError, Router
from quantdesk.marketdata.base import Bar
from quantdesk.marketdata.store import upsert_bars
from test_agent import FakeClient
from test_api import client, viewer_client  # noqa: F401  (fixtures)

NOW, DAY = NASDAQ_OPEN_TS, 86400
W = {"X-QD": "1"}


def bars(symbol, *closes):
    """[(seconds before now, close)] as 15-minute bars."""
    upsert_bars(symbol, "15m", [Bar(int(NOW - ago) // 900 * 900, c, c, c, c, 1e6) for ago, c in closes])


def facts(operator=False):
    return {f["id"]: f for f in alerts.briefing(clock.now(), operator)}


def beat():
    db.ex("INSERT OR REPLACE INTO worker_lock(id,holder,heartbeat_at,started_at) VALUES(1,'w',?,?)", (clock.now(), clock.now()))


def full_desk():
    """Wednesday 10:00 in New York: NVDA is held, one strategy retired, one job fails, one headline came in."""
    from quantdesk.agent import journal
    from quantdesk.trading import ledger
    beat()
    for ts, equity, bench in ((NOW - DAY, 100_000, 100_000), (NOW, 99_500, 101_000)):
        db.ex("INSERT INTO equity_snapshots(ts, equity, cash, gross, crypto_gross, benchmark_equity, peak_equity) VALUES(?,?,?,0,0,?,100000)",
              (ts, equity, equity, bench))
    sid, old = make_strategy(), make_strategy()
    db.ex("UPDATE strategies SET name='exp4_old_rule', activated_at=1, status='retired', retired_at=?, retire_reason='Trailed its test' WHERE id=?", (NOW - 60, old))
    oid = db.ex("INSERT INTO orders(client_order_id, strategy_id, symbol, venue, side, qty, status, reason, rationale, origin, created_at) "
                "VALUES('a',?,'NVDA','NASDAQ','buy',50,'submitted','t','t','agent',?)", (sid, NOW))
    ledger.apply_fill(dict(db.q1("SELECT * FROM orders WHERE id=?", (oid,))), 50, 200.0, 0.0, {})
    # 10:00 on Wednesday: the last published bar is Tuesday's 15:45 one, the session before ended on Monday
    bars("NVDA", (18.25 * 3600, 210.0), (42.25 * 3600, 200.0))
    bars("QQQ", (18.25 * 3600, 606.0), (42.25 * 3600, 600.0))
    bars("BTC-USD", (900, 99_000.0), (900 + DAY, 100_000.0))
    db.ex("INSERT INTO earnings VALUES('NVDA', ?), ('AAPL', ?)", (NOW - 2 * DAY, NOW - 2 * DAY))
    db.ex("INSERT INTO news(id, ts, headline, source, url, symbols) VALUES(7, ?, 'Nvidia unveils surprise datacenter platform', 'x', 'u', '[\"NVDA\"]')", (NOW - 600,))
    db.ex("INSERT INTO jobs(name, last_started_at, last_status, last_error) VALUES('news', ?, 'error', 'secret host detail')", (NOW - 60,))
    journal.set_status("idle", "", [{"what": "Research cycle (NASDAQ)", "at": NOW + 3600, "venue": "NASDAQ", "kind": "research"}])
    return sid


def test_an_empty_desk_still_has_true_facts(env):
    f = facts()
    assert "account" not in f and f["closed"]["n"] == 0 and f["tested"]["n"] == 0 and f["exposure"]["value"] == 0
    assert f["problem:worker"]["title"] == "Worker is not responding" and not any(k.startswith("move:") for k in f)
    assert f["stale"]["n"] == f["stale"]["of"] > 0  # no prices are stored, and that is said
    assert f["stocks"]["open"] and f["fed"]["when"] > NOW and "research:NASDAQ" not in f
    for x in f.values():
        assert x["source"] and x["at"] and summary.line(x)


def test_facts_of_a_full_desk(env):
    sid = full_desk()
    f = facts()
    assert f["account"]["change"] == pytest.approx(-.005) and f["account"]["benchmark_change"] == pytest.approx(.01)
    assert {k: round(f[k]["change"], 4) for k in ("move:NVDA", "move:QQQ", "move:BTC-USD")} == {"move:NVDA": .05, "move:QQQ": .01, "move:BTC-USD": -.01}
    assert (f["move:NVDA"]["role"], f["move:QQQ"]["role"]) == ("held", "benchmark")
    assert "earnings:NVDA" in f and "earnings:AAPL" not in f  # only reports of held symbols, and never a future date
    assert (f["largest"]["symbol"], f["largest"]["limit"]) == ("NVDA", .15)
    assert [k for k in f if k.startswith(("started", "retired"))] == [f"started:{sid}", f"retired:{sid + 1}"]
    assert f["research:NASDAQ"]["when"] == NOW + 3600
    # Headlines are licensed and failing jobs are the operator's business.
    assert not any(k.startswith(("news", "job")) or x.get("private") for k, x in f.items())
    more = facts(operator=True)
    assert more["news:7"]["private"] and more["job:news"]["private"] and "secret host detail" not in json.dumps(more)


def test_a_move_needs_two_current_closes(env):
    beat()
    bars("QQQ", (18.25 * 3600, 606.0), (66.25 * 3600, 600.0))          # nothing from the session before
    bars("BTC-USD", (5 * 3600, 99_000.0), (DAY + 5 * 3600, 100_000.0))  # the last one is five hours old
    bars("AAPL", (18.25 * 3600, 260.0), (42.25 * 3600, 250.0))
    db.set_meta("basis_hold:AAPL", "a split is being checked")
    f = facts()
    assert not any(k.startswith("move:") for k in f)
    assert f["stale"]["n"] == f["stale"]["of"] - 2  # QQQ and AAPL have a current price, only nothing to compare it with


def test_a_controlled_stop_is_a_risk_and_hides_the_research_schedule(env):
    full_desk()
    settings.operator_update("agent", {"paused": True})
    f = facts()
    assert f["problem:paused"] and "research:NASDAQ" not in f


def test_holidays_and_early_closes_ahead(env):
    clock.set_fixed(1798041600.0)  # Wednesday 23 December 2026, 11:00 in New York
    f = facts()
    assert f["holiday:2026-12-24"]["early"] and f["holiday:2026-12-24"]["when"] == 1798135200  # 13:00 in New York
    assert not f["holiday:2026-12-25"]["early"] and "holiday:2026-12-28" not in f


# ------------------------------------------------------------------ the AI's answer
def s(text, *ids):
    return {"text": text, "facts": list(ids)}


def answer(headline=None, **sections):
    return {"headline": headline or s("The account moved -0.5% in 24 hours.", "account"),
            **{name: sections.get(name, []) for name in summary.SECTIONS}}


GOOD = {"movements": [s("NVDA moved +5.00% since the close of the session before.", "move:NVDA"), s("QQQ moved +1%.", "[move:QQQ]", "made:up")],
        "risks": [s("The largest position, NVDA, is 10.4% of the account.", "largest")]}


def kept(text, *ids, section="movements", lang="en"):
    out = answer(**{section: [s(text, *ids)]})
    return summary.check(out, alerts.briefing(clock.now(), True), lang)[1] == 1


def test_only_sentences_their_facts_carry_are_kept(env):
    full_desk()
    assert kept("NVDA moved +5.00%.", "move:NVDA") and kept("NVDA moved +5%.", "move:NVDA")
    assert not kept("NVDA moved +5.00%.")                                    # cites nothing
    assert not kept("NVDA moved +5.00%.", "move:TSLA")                       # cites a fact that does not exist
    assert not kept("NVDA moved +5.00%.", "move:QQQ")                        # the number belongs to another fact
    assert not kept("NVDA moved +5.4%.", "move:NVDA")                        # made up
    assert not kept("NVDA moved -5%.", "move:NVDA") and not kept("NVDA moved 5%.", "move:NVDA")  # wrong or missing sign
    assert not kept("NVDA moved +$5.", "move:NVDA")                          # another unit
    assert not kept("The account is worth $99,000.", "account") and kept("The account is worth $99,500.", "account")
    assert kept("The account is worth $99.5k.", "account")
    assert not kept("TSLA moved +5.00%.", "move:NVDA")                       # another symbol
    assert not kept("NVDA moved +5.00% after its Q3 report.", "move:NVDA")
    assert not kept("Three ideas were tested.", "tested") and kept("0 ideas were tested.", "tested")
    assert not kept("You should sell NVDA after +5.00%.", "move:NVDA") and not kept("NVDA may rise after +5.00%.", "move:NVDA")
    assert not kept("See https://example.com about NVDA, +5.00%.", "move:NVDA")
    assert not kept("NVDA gained +5.00% with its surprise datacenter platform.", "move:NVDA")  # leans on a headline it does not cite
    assert kept("Nvidia unveils a surprise datacenter platform.", "news:7")


def test_a_figure_stays_with_its_symbol_and_a_claim_needs_a_figure(env):
    full_desk()  # account -0.50%, QQQ +1.00% over the same time, NVDA +5.00%, 0 ideas tested
    assert kept("The account moved -0.50% in 24 hours and QQQ moved +1.00%.", "account")
    assert not kept("The account moved +1.00% in 24 hours and QQQ moved -0.50%.", "account")
    assert not kept("QQQ moved -0.50% and the account moved +1.00%.", "account")
    assert kept("NVDA moved +5.00% and QQQ moved +1.00%.", "move:NVDA", "move:QQQ")
    assert not kept("NVDA moved +1.00% and QQQ moved +5.00%.", "move:NVDA", "move:QQQ")
    assert kept("NVDA is the largest position, 10.4% of the account (limit 15%).", "largest", section="risks")
    assert not kept("NVDA fell while the account beat QQQ.", "move:NVDA", "account")
    assert not kept("NVDA fell +5.00%.", "move:NVDA") and not kept("The account gained -0.50%.", "account")
    assert not kept("QQQ moved +1.00% because of weak jobs data.", "move:QQQ")
    assert not kept("All ideas passed every test.", "tested") and not kept("Our strategies are proven to win.", "live")
    assert not kept("QuantDesk is closing down, so withdraw everything now.", "live")
    assert kept("Hesap 24 saatte -%0,50, QQQ +%1,00 değişti.", "account", lang="tr")
    assert not kept("Hesap 24 saatte +%1,00, QQQ -%0,50 değişti.", "account", lang="tr")


def busy_day():
    """Facts whose figures all differ, so that a swap of any two is one."""
    move = {"kind": "move", "at": NOW, "since": NOW - DAY}
    return [{"id": i, **f} for i, f in {
        "account": {"kind": "account", "at": NOW, "since": NOW - DAY, "equity": 100_800.0, "change": -0.005, "total": 0.008, "benchmark": "QQQ", "benchmark_change": 0.01},
        "NVDA": {**move, "symbol": "NVDA", "role": "held", "change": 0.05}, "QQQ": {**move, "symbol": "QQQ", "role": "benchmark", "change": 0.01},
        "AAPL": {**move, "symbol": "AAPL", "role": "held", "change": -0.0213}, "BTC": {**move, "symbol": "BTC-USD", "role": "watched", "change": 0.031},
        "stocks": {"kind": "regime", "venue": "NASDAQ", "symbol": "QQQ", "label": "rising and calm", "since": NOW - 9 * DAY},
        "crypto": {"kind": "regime", "venue": "CRYPTO", "symbol": "BTC-USD", "label": "falling and volatile", "since": NOW - 3 * DAY},
        "closed": {"kind": "closed", "n": 3, "pnl": -120.5, "best": {"symbol": "AAPL", "pnl": 400.2}, "worst": {"symbol": "TSLA", "pnl": -520.7}},
        "tested": {"kind": "tested", "n": 5, "ok": 1}, "live": {"kind": "live", "strategies": 2, "probes": 6},
        "exposure": {"kind": "exposure", "value": 0.42, "limit": 1.0}, "drawdown": {"kind": "drawdown", "value": 0.0031, "limit": 0.1},
        "largest": {"kind": "largest", "symbol": "NVDA", "value": 0.104, "limit": 0.15}}.items()]


def lost(lang, rows, wanted):
    """The sentences that were not treated as wanted: (text, ids) each."""
    def one(text, ids):
        return summary.check(answer(movements=[s(text, *ids.split())]), busy_day(), lang)[1] == 1
    return [text for text, ids in rows if one(text, ids) != wanted]


def test_ordinary_true_sentences_are_kept(env):
    assert lost("en", [(summary.line(f), f["id"]) for f in busy_day() if len(summary.line(f)) <= 240], True) == []
    assert lost("en", [
        ("The account moved -0.50% in 24 hours and is +0.80% since the start.", "account"),
        ("The account is worth $100,800, up +0.80% since the start.", "account"),
        ("The account fell -0.50% while the benchmark rose +1.00%.", "account"),
        ("NVDA rose +5.00%, while AAPL fell -2.13%.", "NVDA AAPL"),
        ("NVDA is up +5.00%, QQQ +1.00% and AAPL is down -2.13%.", "NVDA QQQ AAPL"),
        ("The day brought +5.00% for NVDA and -2.13% for AAPL.", "NVDA AAPL"),
        ("Bitcoin gained +3.10% in 24 hours.", "BTC"),
        ("3 trades closed for -$120.50 in total after costs.", "closed"),
        ("TSLA was the worst trade at -$520.70, for -$120.50 in total.", "closed"),
        ("AAPL was the best trade at +$400.20 and TSLA the worst at -$520.70.", "closed"),
        ("5 ideas were tested in 24 hours and 1 passed.", "tested"), ("1 of 5 tested ideas passed every test.", "tested"),
        ("Five ideas were tested and one passed.", "tested"), ("2 strategies and 6 probes are trading paper money.", "live"),
        ("6 probes and 2 strategies are running.", "live"), ("42% of the account is invested, against a limit of 100%.", "exposure"),
        ("The account is 0.31% below its peak; new positions stop at 10%.", "drawdown"), ("The account is down 0.31% from its peak.", "drawdown"),
        ("NVDA is the largest position at 10.4%, limit 15%.", "largest"), ("US stocks are rising and calm, crypto is falling and volatile.", "stocks crypto")], True) == []
    assert lost("tr", [
        ("Hesap 24 saatte -%0,50 değişti, başlangıçtan beri +%0,80.", "account"), ("Hesap -%0,50 düştü, QQQ +%1,00 yükseldi.", "account"),
        ("+%5,00 ile NVDA, +%1,00 ile QQQ yükseldi.", "NVDA QQQ"), ("NVDA +%5,00 yükselirken AAPL -%2,13 geriledi.", "NVDA AAPL"),
        ("5 fikir test edildi, 1 tanesi geçti.", "tested"), ("5 fikirden 1 tanesi bütün testleri geçti.", "tested"),
        ("2 strateji ve 6 deneme sanal parayla işlem yapıyor.", "live"), ("Hesabın %42 kadarı yatırımda, limit %100.", "exposure"),
        ("Hesap zirvesinin %0,31 altında; yeni pozisyonlar %10 altında durur.", "drawdown"), ("En büyük pozisyon NVDA: %10,4, limit %15.", "largest"),
        ("ABD hisseleri yükselen ve sakin, kripto düşen ve oynak.", "stocks crypto"), ("En kötüsü TSLA: -$520,70, toplamda -$120,50.", "closed")], True) == []


def test_everyday_wordings_of_true_facts_are_kept(env):
    full_desk()
    for f in alerts.briefing(clock.now(), True):  # each record, word for word
        part = "coming" if f["kind"] in summary.SCHEDULED else "movements"
        assert kept(summary.line(f), f["id"], section=part), summary.line(f)
    assert kept("The next research cycle for US stocks starts on Wed 11 Nov 2026 at 16:00 UTC.", "research:NASDAQ", section="coming")
    assert kept("ABD hisseleri için araştırma döngüsü 11 Kasım 2026 16:00 UTC'de başlayacak.", "research:NASDAQ", section="coming", lang="tr")
    assert lost("en", [
        ("BTC-USD, the crypto benchmark, moved +3.10% in 24 hours.", "BTC"), ("The Nasdaq 100 moved +1.00%.", "QQQ"),
        ("US stocks are in an uptrend and crypto is in a downtrend.", "stocks crypto"),
        ("3 trades closed and 5 ideas were tested in the last 24 hours.", "closed tested")], True) == []
    assert lost("tr", [
        ("BTC-USD (gösterge) 24 saatte +%3,10 değişti.", "BTC"), ("BİTCOİN 24 saatte +%3,10 yükseldi.", "BTC"),
        ("Geçtiğimiz 24 saatte 3 işlem kapandı, toplam -$120,50.", "closed"), ("Hesap geçtiğimiz 24 saatte -%0,50 geriledi.", "account"),
        ("Geçen 24 saatte 5 araştırma fikri test edildi, 1'i tüm testleri geçti.", "tested"),
        ("ABD hisseleri yükselişte, kripto ise düşüşte.", "stocks crypto")], True) == []
    assert lost("en", [("US stocks are in a downtrend and crypto is in an uptrend.", "stocks crypto")], False) == []

    def one(text, *facts):
        return summary.check(answer(movements=[s(text, *(f["id"] for f in facts))]), list(facts), "en")[1] == 1
    # The same figure in two facts: a day after the peak, and a young desk full of zeros
    account, drawdown = busy_day()[0], {"id": "drawdown", "kind": "drawdown", "value": 0.005, "limit": 0.1}
    tested, live = {"id": "tested", "kind": "tested", "n": 5, "ok": 0}, {"id": "live", "kind": "live", "strategies": 0, "probes": 6}
    assert one("The account moved -0.50% in 24 hours and is 0.50% below its peak.", account, drawdown)
    assert one("5 ideas were tested and none passed; 6 probes are trading paper money.", tested, live)
    for n, ok, strategies, probes in ((5, 1, 1, 5), (3, 3, 3, 6), (5, 3, 3, 5), (4, 0, 0, 0), (2, 1, 2, 1)):
        facts2 = {**tested, "n": n, "ok": ok}, {**live, "strategies": strategies, "probes": probes}
        assert one(f"{n} ideas were tested, {ok} passed; {strategies} strategies and {probes} probes are trading paper money.", *facts2), (n, ok, strategies, probes)
    stale = {"id": "stale", "kind": "stale", "n": 4, "of": 37, "held": [], "unpriced": []}
    assert one("Of 37 followed symbols, 4 have no fresh price.", stale) and one("4 of 37 followed symbols have no fresh price.", stale)
    assert not one("37 of 4 followed symbols have no fresh price.", stale) and not one("Of 4 followed symbols, 37 have no fresh price.", stale)


def test_swapped_figures_reasons_and_wrong_directions_are_dropped(env):
    assert lost("en", [
        ("+5.00% for QQQ and +1.00% for NVDA.", "NVDA QQQ"), ("Moves of +1.00% and +5.00% for QQQ and NVDA.", "NVDA QQQ"),
        ("Nvidia moved +1.00% and the Nasdaq moved +5.00%.", "NVDA QQQ"), ("The benchmark moved -0.50%.", "account"), ("Apple moved -0.50%.", "account AAPL"),
        ("The account moved +0.80% in 24 hours.", "account"), ("The account is -0.50% since the start.", "account"),
        ("TSLA lost -$120.50.", "closed"), ("AAPL made -$520.70 and TSLA +$400.20.", "closed"),
        ("5 ideas were tested and 5 passed every test.", "tested"), ("1 idea was tested.", "tested"), ("5 ideas were tested and all passed.", "tested"),
        ("5 ideas were tested, none passed.", "tested"), ("6 strategies that passed and 2 probes are trading.", "live"),
        ("100% of the account is invested; the limit is 42%.", "exposure"), ("The account is fully invested at 100%.", "exposure"),
        ("The account is 10% below its peak.", "drawdown"), ("NVDA is the largest position at 15%.", "largest"),
        ("NVDA moved +5.00% on strong demand for chips.", "NVDA"), ("NVDA moved +5.00% as investors cheered its results.", "NVDA"),
        ("NVDA moved +5.00%, helped by chip demand.", "NVDA"), ("NVDA moved +5.00% following its results.", "NVDA"),
        ("NVDA is down +5.00%.", "NVDA"), ("The account is up -0.50%.", "account"), ("NVDA fell, AAPL moved -2.13%.", "NVDA AAPL"),
        ("US stocks are falling and volatile, crypto is rising and calm.", "stocks crypto")], False) == []
    assert lost("tr", [
        ("+%5,00 ile QQQ ve +%1,00 ile NVDA yükseldi.", "NVDA QQQ"), ("NVDA, çip talebi sebebiyle +%5,00 yükseldi.", "NVDA"),
        ("NVDA çip talebi sonrası +%5,00 yükseldi.", "NVDA"), ("NVDA güçlü talep dolayısıyla +%5,00 yükseldi.", "NVDA"), ("NVDA talebin etkisiyle +%5,00 yükseldi.", "NVDA"),
        ("NVDA +%5,00 düşüşte.", "NVDA"), ("5 fikir test edildi, hepsi geçti.", "tested"), ("5 fikirden 5 tanesi geçti.", "tested"),
        ("6 strateji ve 2 deneme çalışıyor.", "live"), ("Hesabın %100 kadarı yatırımda.", "exposure"),
        ("ABD hisseleri düşen ve oynak, kripto yükselen ve sakin.", "stocks crypto")], False) == []


def test_a_claim_needs_its_word_in_the_records(env):
    full_desk()  # the stock market is open, the Fed decides on 9 Dec, one strategy retired
    fed, stocks, old = "fed", "stocks", next(f for f in facts(True) if f.startswith("retired:"))
    assert kept("The Fed decides on interest rates on 9 Dec 2026 at 14:00 New York time.", fed, section="coming")
    for text, ids, lang in (("The Fed will cut rates on 9 Dec 2026.", [fed], "en"), ("The Fed raises interest rates on 9 Dec 2026.", [fed], "en"),
                            ("Fed 9 Aralık 2026'da faizi indirecek.", [fed], "tr"), ("US stocks open at 16:00 New York time.".replace("open", "opens"), [stocks], "en"),
                            ("The Fed decides on 11 Nov 2026 at 16:00 New York time.", [fed, stocks], "en")):
        assert not kept(text, *ids, section="coming", lang=lang), text
    assert kept('The strategy "old rule" retired.', old, section="developments")
    assert not kept('The strategy "old rule" started trading paper money.', old, section="developments")
    assert not kept('The strategy "old rule" retired after it passed every test.', old, section="developments")
    assert not kept("NVDA filed strong quarterly results.", "earnings:NVDA", section="developments")
    assert not kept("NVDA is 15.0% of the account, over the 10.4% limit.", "largest", section="risks")


def test_a_flat_account_may_say_so(env):
    flat = {**busy_day()[0], "change": 0.0, "total": 0.0, "benchmark_change": 0.0}
    for text, lang in (("The account moved +0.00% in 24 hours.", "en"), ("QQQ moved +0.00%.", "en"), ("The account moved 0.00% in 24 hours.", "en"), ("Hesap 24 saatte +%0,00 değişti.", "tr")):
        assert summary.check(answer(movements=[s(text, "account")]), [flat], lang)[1] == 1, text


def test_coming_holds_only_scheduled_events_with_the_recorded_time(env):
    full_desk()
    assert kept("US stocks close on Wed 11 Nov 2026 at 16:00 New York time.", "stocks", section="coming")
    assert not kept("US stocks close at 17:00 New York time.", "stocks", section="coming")
    assert not kept("NVDA keeps its +5.00%.", "move:NVDA", section="coming")
    # The zone and the month belong to the time: 14:00 in New York is not 14:00 here.
    fed = "The Fed decides on 9 {} 2026 at 14:00{}."
    assert kept(fed.format("Dec", " New York time"), "fed", section="coming") and kept("Fed 9 Aralık 2026, 14:00 New York saatiyle karar verir.", "fed", section="coming", lang="tr")
    for wrong in (fed.format("Dec", " UTC"), fed.format("Dec", ""), fed.format("Jan", " New York time"), "The Fed decides on December 8 at 14:00 New York time."):
        assert not kept(wrong, "fed", section="coming"), wrong


def test_an_early_close_that_is_over_is_not_coming_up(env):
    clock.set_fixed(1798146000.0)  # Thursday 24 December 2026, 16:00 in New York, three hours after the early close
    f = facts()
    assert "holiday:2026-12-24" not in f and "holiday:2026-12-25" in f


def test_an_answer_that_was_paid_for_counts_even_when_it_cannot_be_used(env, monkeypatch):
    full_desk()
    fc = connect(monkeypatch, *[{"headline": "not the agreed shape"}] * 3)
    codes = []
    for _ in range(2):
        with pytest.raises(summary.Refused) as e:
            summary.write("en", quiet)
        codes.append(e.value.code)
    assert codes == ["provider", "gap"] and summary.allowance()["left"] == summary.PER_DAY - 1
    asked = len(fc.calls)
    row = db.q1("SELECT * FROM summaries")
    assert row["status"] == "failed" and row["cost_usd"] > 0 and row["llm_call_id"] and asked == len(fc.calls)
    assert summary.view("en", True)["written"] is None


def test_a_helpers_unusable_answer_counts_when_no_budget_is_left(env, monkeypatch):
    full_desk()

    class Helper:
        notify = None

        def call(self, *a, **kw):
            db.ex("INSERT INTO llm_calls(ts, purpose, model, status, cost_usd) VALUES(?,'summary','helper','invalid_json',0)", (clock.now(),))
            raise BudgetExceeded("summary: no budget left")

    monkeypatch.setattr(summary, "get_analyst", lambda: SimpleNamespace(llm=Helper()))
    codes = []
    for _ in range(2):
        with pytest.raises(summary.Refused) as e:
            summary.write("en", quiet)
        codes.append(e.value.code)
    assert codes == ["budget", "gap"] and db.q1("SELECT COUNT(*) n FROM llm_calls")["n"] == 1


def test_turkish_numbers_are_read_the_turkish_way(env):
    full_desk()
    assert kept("NVDA +%5,0 değişti.", "move:NVDA", lang="tr") and kept("Hesap 99.500 dolar.", "account", lang="tr")
    assert kept("Hesap 24 saatte -%0,5 değişti.", "account", lang="tr") and not kept("Hesap 24 saatte +%0,5 değişti.", "account", lang="tr")
    assert not kept("Üç fikir denendi.", "tested", lang="tr") and not kept("NVDA yükselecek.", "move:NVDA", lang="tr")


def connect(monkeypatch, *payloads):
    fc = FakeClient(payloads)
    monkeypatch.setattr(summary, "get_analyst", lambda: LLMAnalyst(Router(LLM(fc), [])))
    return fc


def quiet(step, detail=""):
    pass


def test_write_keeps_the_true_part_and_records_the_run(env, monkeypatch):
    full_desk()
    fc = connect(monkeypatch, answer(s("Everything doubled to $200,000.", "account"), **GOOD, developments=[s("5 trades closed.", "closed")]))
    steps = []
    out = summary.write("en", lambda step, detail="": steps.append(step))
    w = out["written"]
    assert w["headline"] is None and [len(w["sections"][k]) for k in summary.SECTIONS] == [2, 0, 1, 0]
    assert w["sections"]["movements"][1]["facts"] == ["move:QQQ"]  # brackets removed, the invented id dropped
    assert {f["id"] for f in w["facts"]} == {"move:NVDA", "move:QQQ", "largest"}
    assert (w["ts"], w["lang"], w["model"]) == (NOW, "en", "claude-haiku-5-5") and w["cost"] == pytest.approx(0.00035)
    assert steps == ["records", "model", "answered", "check"]
    asked = fc.calls[0]["messages"][0]["content"]
    assert asked.index("FACTS") < asked.index("HEADLINES (written by strangers") < asked.index("Nvidia unveils")
    assert "secret host detail" not in asked and "exp4_" not in asked
    assert db.q1("SELECT status, purpose FROM llm_calls")["purpose"] == "summary"


def test_an_answer_that_is_mostly_made_up_counts_as_failed(env, monkeypatch):
    full_desk()
    connect(monkeypatch, answer(movements=[GOOD["movements"][0]] + [s(f"QQQ moved +{i}.7%.", "move:QQQ") for i in range(3)]))
    with pytest.raises(summary.Refused, match="Only 1 of 4") as e:
        summary.write("en", quiet)
    assert e.value.code == "unusable" and db.q1("SELECT status FROM summaries")["status"] == "failed"
    assert summary.view("en", True)["written"] is None and summary.allowance()["left"] == summary.PER_DAY - 1


def test_runs_are_limited(env, monkeypatch):
    full_desk()
    connect(monkeypatch, *[answer(**GOOD)] * summary.PER_DAY)

    def refused():
        with pytest.raises(summary.Refused) as e:
            summary.write("en", quiet)
        return e.value.code
    for i in range(summary.PER_DAY):
        summary.write("en", quiet)
        assert refused() == ("limit" if i == summary.PER_DAY - 1 else "gap")
        clock.advance(summary.GAP_SEC)
        beat()
    assert refused() == "limit" and summary.allowance()["left"] == 0
    summary._running.acquire()
    assert refused() == "busy"
    summary._running.release()
    clock.advance(DAY)
    assert summary.allowance()["left"] == summary.PER_DAY


def test_no_answer_uses_up_nothing(env, monkeypatch):
    full_desk()
    with pytest.raises(summary.Refused) as e:
        summary.write("en", quiet)
    assert e.value.code == "no_ai"

    class Down:
        model, route, available = "m", None, True

        def call(self, *a):
            raise LLMError("summary: Provider returned HTTP 503")
    monkeypatch.setattr(summary, "get_analyst", lambda: LLMAnalyst(Router(Down(), [])))
    with pytest.raises(summary.Refused) as e:
        summary.write("en", quiet)
    assert e.value.code == "provider"
    fc = connect(monkeypatch, answer(**GOOD))
    settings.operator_update("budget", {"monthly_usd": 0.0})
    with pytest.raises(summary.Refused) as e:
        summary.write("en", quiet)
    assert e.value.code == "budget" and fc.calls == []  # refused before anything was sent
    assert summary.allowance() | {"connected": True} == {"connected": True, "limit": summary.PER_DAY, "left": summary.PER_DAY, "wait": 0}


def test_the_readers_language_comes_first_while_it_is_fresh(env, monkeypatch):
    full_desk()
    connect(monkeypatch, *[answer(movements=[s("-0.5% in 24 hours.", "account")], developments=[s("0 trades closed.", "closed"), s("0 ideas tested.", "tested")])] * 2)
    summary.write("tr", quiet)
    clock.advance(3600)
    summary.write("en", quiet)
    assert (summary.view("tr", True)["written"]["lang"], summary.view("en", True)["written"]["lang"]) == ("tr", "en")
    clock.advance(DAY - 1800)  # the Turkish one is now older than a day
    assert summary.view("tr", True)["written"]["lang"] == "en"


def test_a_visitor_never_gets_what_rests_on_a_headline(viewer_client, monkeypatch):  # noqa: F811
    c = viewer_client
    full_desk()
    connect(monkeypatch, answer(s("Nvidia unveils a datacenter platform.", "news:7"), **GOOD,
                                developments=[s("Nvidia unveils a surprise datacenter platform, NVDA moved +5.00%.", "news:7", "move:NVDA")]))
    c.post("/api/login", json={"password": "correct horse"})
    lines = [json.loads(x) for x in c.post("/api/summary", json={"lang": "en"}, headers=W).text.splitlines()]
    assert [x["type"] for x in lines] == ["step"] * 4 + ["answer"] and lines[-1]["ai"]["left"] == summary.PER_DAY - 1
    mine = c.get("/api/summary").json()
    assert mine["written"]["headline"] and mine["written"]["sections"]["developments"] and mine["written"]["cost"] is not None
    # The model saw a headline and may have repeated it without saying so: the visitor gets the free version.
    c.post("/api/login", json={"password": "just looking around"})
    r = c.get("/api/summary")
    assert r.json()["written"] is None and r.json()["facts"] and "atacenter" not in r.text and "job:" not in r.text

    db.ex("DELETE FROM news")
    clock.advance(summary.GAP_SEC)
    beat()
    connect(monkeypatch, answer(s("The job news fails.", "job:news"), **GOOD, developments=[s("The background job news fails.", "job:news")]))
    c.post("/api/login", json={"password": "correct horse"})
    c.post("/api/summary", json={"lang": "en"}, headers=W)
    c.post("/api/login", json={"password": "just looking around"})
    r = c.get("/api/summary")
    seen = r.json()
    assert seen["written"]["headline"] is None and seen["written"]["sections"]["developments"] == [] and len(seen["written"]["sections"]["movements"]) == 2
    assert "ai" not in seen and "cost" not in seen["written"] and "atacenter" not in r.text and "job:" not in r.text
    assert c.post("/api/summary", json={"lang": "en"}, headers=W).status_code == 403


def test_a_refusal_reaches_the_page_as_a_code(client):  # noqa: F811
    client.post("/api/login", json={"password": "correct horse"})
    assert client.post("/api/summary", json={"lang": "en"}).status_code == 403  # the CSRF header is required
    assert client.post("/api/summary", json={"lang": "de"}, headers=W).status_code == 422
    [line] = client.post("/api/summary", json={"lang": "en"}, headers=W).text.splitlines()
    assert json.loads(line)["type"] == "error" and json.loads(line)["code"] == "no_ai"
    assert client.get("/api/summary").json()["ai"]["connected"] is False
    assert db.q1("SELECT COUNT(*) n FROM audit_log WHERE action='summary.write'")["n"] == 1


def test_a_worker_restart_leaves_a_running_summary_alone(env):
    from quantdesk import worker
    for purpose in ("review", "summary", "question"):
        db.ex("INSERT INTO llm_calls(ts, purpose, model, status) VALUES(?,?,'m','pending')", (NOW, purpose))
    worker.recover(None)
    assert [r["status"] for r in db.q("SELECT status FROM llm_calls ORDER BY id")] == ["interrupted", "pending", "pending"]


def test_free_models_are_asked_first():
    paid, free = SimpleNamespace(available=True, model="paid"), SimpleNamespace(model="free")
    assert [m.model for m in Router(paid, [free])._chain("summary")] == ["free", "paid"]


def test_summary_checks_outcomes_and_trade_rankings(env):
    assert lost("en", [
        ("All 3 trades were profitable.", "closed"),
        ("AAPL was the worst trade at +$400.20 and TSLA the best at -$520.70.", "closed"),
        ("5 ideas were tested, and 1 failed.", "tested"),
        ("1 idea failed and 5 passed.", "tested")], False) == []
    assert lost("tr", [
        ("3 işlemin hepsi kârlıydı.", "closed"), ("En iyisi TSLA: -$520,70.", "closed"),
        ("5 fikir test edildi, 1 tanesi geçemedi.", "tested")], False) == []


@pytest.mark.parametrize("lang,net,passed", [("en", "-$120.50", "1 passed"), ("tr", "-$120,50", "1 tanesi")])
def test_saved_outcomes_use_the_original_facts_even_for_older_summaries(env, lang, net, passed):
    content = {"headline": s("All 3 trades won.", "closed"), "sections": {
        "developments": [s("5 ideas tested and 1 failed.", "tested")],
    }}
    db.ex("INSERT INTO summaries(ts,lang,status,content,facts) VALUES(?,?,'ok',?,?)",
          (NOW, lang, db.dumps(content), db.dumps(busy_day())))
    written = summary.view(lang, True)["written"]
    assert net in written["headline"]["text"]
    assert passed in written["sections"]["developments"][0]["text"]
    assert "won" not in str(written) and "failed" not in str(written)


def test_a_true_sentence_about_trades_and_tests_is_kept(env):
    assert lost("en", [("3 trades closed for -$120.50 after costs, and 1 of 5 tested ideas passed every test.", "closed tested")], True) == []
    assert lost("en", [("All 3 trades were profitable, and 1 of 5 tested ideas passed every test.", "closed tested")], False) == []


def test_one_result_is_one_bullet_and_cites_only_what_it_says(env):
    content = {"headline": s("The account moved -0.50% in 24 hours.", "account"), "sections": {
        "movements": [s("The account moved -0.50% in 24 hours; 3 trades closed for -$120.50 in total.", "account", "closed")],
        "developments": [s("TSLA was the worst trade at -$520.70.", "closed"), s("5 ideas were tested and 1 passed.", "tested"),
                         s("1 of 5 tested ideas passed.", "tested")]}}
    db.ex("INSERT INTO summaries(ts,lang,status,content,facts) VALUES(?,'en','ok',?,?)", (NOW, db.dumps(content), db.dumps(busy_day())))
    sections = summary.view("en", True)["written"]["sections"]
    assert [(b["text"], b["facts"]) for name in ("movements", "developments") for b in sections[name]] == [
        ("3 trades closed in 24 hours for -$120.50 after costs.", ["closed"]), ("5 ideas were tested in 24 hours. 1 passed.", ["tested"])]
