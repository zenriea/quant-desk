"""Corporate actions inferred from re-adjusted price history.

When Alpaca re-adjusts past bars, the ratio stored/fresh tells us what happened:
  * a "nice" ratio far from 1 (2, 3, 4, 3/2, 1/10 ...) = stock split / reverse split:
    every holding's share count is multiplied by it and its cost basis divided by it, so the
    position's value is unchanged and marks against the new raw quotes stay continuous;
  * a ratio within a few percent of 1 = dividend adjustment: history is replaced, positions
    are untouched. The cash itself is credited by ``apply_dividend`` from the provider's
    corporate-actions feed, so paper returns match the dividend-adjusted backtest;
  * anything else = unexplained: history is replaced, positions untouched, and the journal
    asks the operator to review.
"""
from __future__ import annotations

import math
from fractions import Fraction

from .. import clock, db, venues
from ..agent import journal
from ..marketdata.base import CashDividend

SPLIT_THRESHOLD = 0.15


def _split_ratios() -> set[Fraction]:
    """Ratios real splits use: small-integer fractions (3:2, 5:4, 2:1 ... 10:1) and round
    large ones (15:1 ... 50:1), plus their reverse-split inverses."""
    out = {Fraction(p, q) for q in range(1, 6) for p in range(1, 11) if Fraction(p, q) != 1}
    out |= {Fraction(n) for n in (12, 15, 20, 25, 30, 40, 50)}
    out |= {1 / f for f in list(out)}
    return out


SPLIT_RATIOS = _split_ratios()


def snap_split_ratio(r: float, tol: float = 0.01) -> Fraction | None:
    best = min(SPLIT_RATIOS, key=lambda f: abs(float(f) - r) / r)
    return best if abs(float(best) - r) / r <= tol else None


def apply_split(symbol: str, ratio: Fraction, note: str = "", *, event=None) -> int:
    """Multiply share counts by ratio, divide cost basis and entry prices by it; cancel open
    orders in the symbol (their quantities were sized on the old basis). Returns rows changed."""
    r = float(ratio)
    ts = clock.now()
    from . import oms
    with db.tx():
        previous = db.q1("SELECT * FROM corporate_actions WHERE symbol=? AND kind='split' ORDER BY id DESC", (symbol,))
        if previous and note.startswith("inferred") and ts - previous["ts"] < 3*86400:
            if math.isclose(previous["ratio"], r):
                return 0
            quarantine(symbol, "Conflicting split ratios")
            return 0
        n = db.connect().execute("UPDATE positions SET qty=qty*?, avg_cost=avg_cost/?, updated_at=? WHERE symbol=? AND ABS(qty)>1e-12",
                                 (r, r, ts, symbol)).rowcount
        db.ex("UPDATE strategy_state SET entry_price=entry_price/? WHERE symbol=? AND entry_price IS NOT NULL", (r, symbol))
        after = db.q1("SELECT COALESCE(MAX(id), 0) m FROM fills")["m"]  # replay order for integrity rebuilds
        db.ex("INSERT INTO corporate_actions(ts, symbol, kind, ratio, detail) VALUES(?,?,?,?,?)",
              (ts, symbol, "split", r, db.dumps({"ratio": str(ratio), "note": note, "positions_adjusted": n,
                                                 "ex_date": event.ex_date if event else None, "action_id": event.action_id if event else None,
                                                 "after_fill_id": after})))
        # Cached quotes may still be on the old price basis. Wait for a new observation.
        db.ex("DELETE FROM meta WHERE key=?", (f"trusted_mark:{symbol}",))
        db.ex("DELETE FROM quotes WHERE symbol=?", (symbol,))
        for row in db.q("SELECT * FROM orders WHERE symbol=? AND status IN ('intent','submitted','partially_filled')", (symbol,)):
            oms.close_order(dict(row), "cancelled", f"Cancelled: {symbol} split {ratio} changed the share basis; "
                                                  "the next decision cycle re-sizes it.")
    return n


def on_history_readjusted(symbol: str, venue: str, ratio: float, bars: int) -> dict:
    ev = {"key": f"adjust:{symbol}", "ok": True, "symbol": symbol, "ratio": ratio, "kind": "readjustment"}
    if venue == "NASDAQ" and abs(ratio - 1) > SPLIT_THRESHOLD:
        f = snap_split_ratio(ratio)
        if f is not None:
            hold = db.get_meta(f"basis_hold:{symbol}")
            if not hold:
                n = apply_split(symbol, f, f"inferred from re-adjusted history (stored/fresh = {ratio:.4f})")
                hold = db.get_meta(f"basis_hold:{symbol}")
            if hold:
                return dict(ev, ok=False, error=hold, kind="basis_hold")
            journal.write("data", f"{symbol}: {f.numerator}-for-{f.denominator} split detected",
                          f"Alpaca re-adjusted {symbol}'s price history by a factor of {ratio:.4f}, consistent with a "
                          f"{f.numerator}-for-{f.denominator} stock split. I replaced the stored history ({bars} bars) and "
                          f"adjusted {n} holding(s): share count x{float(f):g}, cost basis /{float(f):g}, so position "
                          "value is unchanged. Open orders in the symbol were cancelled and will be re-sized.",
                          refs={"symbol": symbol}, author="system", dedupe_key=f"split:{symbol}:{int(clock.now() // 86400)}")
            ev["kind"] = "split"
            return ev
        journal.write("risk", f"{symbol}: unexplained price-history change ({ratio:.4f}x)",
                      f"Stored history for {symbol} no longer matches the provider by a factor of {ratio:.4f}, which is not "
                      "a recognisable split ratio. I replaced the history but did NOT change any holdings. Please review "
                      "(possible special dividend, spin-off or data error).", refs={"symbol": symbol}, author="system",
                      dedupe_key=f"unexplained:{symbol}:{int(clock.now() // 86400)}")
        quarantine(symbol, "Unexplained price adjustment")
        ev["kind"] = "unexplained"
        return ev
    journal.write("data", f"{symbol}: price history re-adjusted ({(ratio - 1) * 100:+.2f}%)",
                  f"The provider re-adjusted {symbol}'s history (typically a dividend). Stored bars were replaced "
                  f"({bars}). Holdings are unchanged; cash dividends are credited separately on their ex-date.",
                  refs={"symbol": symbol}, author="system", dedupe_key=f"readj:{symbol}:{int(clock.now() // 86400)}")
    return ev


def apply_dividend(div: CashDividend) -> dict | None:
    """Credit a cash dividend to every sleeve that held the symbol before its ex-date open.

    Credited on the ex-date (not the payable date) because the dividend-adjusted bars the
    backtest uses add the dividend back on that date. Each dividend event is paid once; a later
    revision of its rate books only the difference (up or down) as a new corporate_actions row
    linked by ``revision_of``, and the integrity rebuild replays every row's credits. An ordinary
    and a special dividend on the same ex-date are separate events. A changed rate that can't be
    tied to exactly one event is flagged in the journal, not paid."""
    if not (math.isfinite(div.rate) and div.rate > 0):
        return None
    cutoff = venues.session_open_on_or_after(div.ex_date)
    started = float(db.get_meta("account_started_at") or 0)
    if cutoff > clock.now() or cutoff <= started:
        return None  # not ex yet, or before this paper account existed
    from . import ledger
    with db.tx():
        ev, verdict = _match_dividend(div, _dividend_events(div.symbol))
        if verdict == "same":
            if div.action_id and not ev["action_id"]:  # remember the provider id on a row stored without one
                d = db.loads(db.q1("SELECT detail FROM corporate_actions WHERE id=?", (ev["id"],))["detail"], {}) or {}
                db.ex("UPDATE corporate_actions SET detail=? WHERE id=?", (db.dumps({**d, "action_id": div.action_id}), ev["id"]))
            return None
        if verdict == "ambiguous":
            journal.write("risk", f"{div.symbol}: dividend needs review",
                          f"The provider reports a {'special ' if div.special else ''}dividend of ${div.rate:g}/share "
                          f"(ex {div.ex_date}{', id ' + div.action_id if div.action_id else ''}) that differs from what "
                          "was already credited and can't be matched to exactly one recorded dividend. Nothing was "
                          "credited or reversed; please check it.", refs={"symbol": div.symbol}, author="system",
                          dedupe_key=f"dividend-ambiguous:{div.symbol}:{div.ex_date}:{div.special}:{div.rate}:{div.action_id}")
            return None
        if verdict == "revision":
            return _revise_dividend(ev, div)
        held = ledger.holdings_at(cutoff, div.symbol)
        credits = {}
        for sid, qty in sorted(held.items()):
            amount = qty * div.rate
            ledger.credit_dividend(sid, div.symbol, amount,
                                   f"{'special ' if div.special else ''}dividend {div.rate:g}/share x {qty:g} "
                                   f"{div.symbol} (ex {div.ex_date})")
            credits[str(sid)] = amount
        row = db.ex("INSERT INTO corporate_actions(ts, symbol, kind, ratio, detail) VALUES(?,?,?,?,?)",
                    (clock.now(), div.symbol, "dividend", div.rate,
                     db.dumps({"ex_date": div.ex_date, "rate": div.rate, "payable_date": div.payable_date,
                               "action_id": div.action_id,
                               "special": div.special, "holders_as_of": cutoff, "credits": credits})))
    total = sum(credits.values())
    if credits:
        journal.write("data", f"{div.symbol}: dividend ${total:+,.2f}" if total < 0 else f"{div.symbol}: dividend ${total:,.2f} credited",
                      f"{div.symbol} went ex-dividend on {div.ex_date} ({'special, ' if div.special else ''}"
                      f"${div.rate:g} per share, payable {div.payable_date or 'date not given'}). I "
                      + (f"booked ${total:+,.2f} for" if min(credits.values()) < 0 else f"credited ${total:,.2f} to")
                      + f" {len(credits)} holding{'' if len(credits) == 1 else 's'} opened before that "
                      "session's open, matching the dividend-adjusted prices the backtests use."
                      + (" Shares sold short owe the dividend to their lender." if min(credits.values()) < 0 else ""),
                      refs={"symbol": div.symbol}, author="system", dedupe_key=f"dividend:{div.symbol}:{row}")
    return {"symbol": div.symbol, "ex_date": div.ex_date, "rate": div.rate, "credits": credits, "total": total}


def _dividend_events(symbol: str) -> list[dict]:
    """Recorded dividend events for a symbol: each original row folded with its revisions."""
    out: dict[int, dict] = {}
    for a in db.q("SELECT id, detail FROM corporate_actions WHERE kind='dividend' AND symbol=? ORDER BY id", (symbol,)):
        d = db.loads(a["detail"], {}) or {}
        e = out.setdefault(d.get("revision_of") or a["id"], {
            "id": a["id"], "ex_date": d.get("ex_date"), "special": bool(d.get("special")), "action_id": None,
            "first_rate": d.get("rate"), "first_credits": d.get("credits") or {}, "paid": {}})
        e["rate"] = d.get("rate")  # latest
        e["action_id"] = d.get("action_id") or e["action_id"]
        for sid, v in (d.get("credits") or {}).items():
            e["paid"][sid] = e["paid"].get(sid, 0.0) + float(v)
    return list(out.values())


def _match_dividend(div: CashDividend, events: list[dict]) -> tuple[dict | None, str]:
    """-> (event, 'new' | 'same' | 'revision' | 'ambiguous'). Provider ids decide when both sides have one;
    rows stored without an id (and id-less reports) are matched on (ex-date, ordinary/special)."""
    key = (div.ex_date, div.special)
    if div.action_id:
        hit = [e for e in events if e["action_id"] == div.action_id] or \
              [e for e in events if not e["action_id"] and (e["ex_date"], e["special"]) == key]
    else:
        hit = [e for e in events if (e["ex_date"], e["special"]) == key]
    if not hit:
        return None, "new"
    same = [e for e in hit if math.isclose(e["rate"] or 0, div.rate, rel_tol=1e-9)]
    if same:
        return same[0], "same"
    if len(hit) == 1 and (hit[0]["ex_date"], hit[0]["special"]) == key and hit[0]["first_rate"]:
        return hit[0], "revision"
    return None, "ambiguous"  # several candidates, or the provider moved the ex-date / type of a known id


def _revise_dividend(ev: dict, div: CashDividend) -> dict:
    """Book the difference between the revised and already-paid amounts for each original holder."""
    from . import ledger
    deltas = {}
    for sid, first in sorted(ev["first_credits"].items()):
        qty = float(first) / ev["first_rate"]  # holders are fixed at the ex-date open
        delta = qty * div.rate - ev["paid"].get(sid, 0.0)
        if abs(delta) > 1e-9:
            ledger.credit_dividend(int(sid), div.symbol, delta,
                                   f"{'special ' if div.special else ''}dividend revised {ev['rate']:g} -> {div.rate:g}"
                                   f"/share x {qty:g} {div.symbol} (ex {div.ex_date})")
            deltas[sid] = delta
    row = db.ex("INSERT INTO corporate_actions(ts, symbol, kind, ratio, detail) VALUES(?,?,?,?,?)",
                (clock.now(), div.symbol, "dividend", div.rate,
                 db.dumps({"ex_date": div.ex_date, "rate": div.rate, "previous_rate": ev["rate"],
                           "payable_date": div.payable_date, "action_id": div.action_id or ev["action_id"],
                           "special": div.special, "revision_of": ev["id"], "credits": deltas})))
    total = sum(deltas.values())
    if deltas:
        journal.write("data", f"{div.symbol}: dividend revised, ${total:+,.2f}",
                      f"The provider revised {div.symbol}'s {'special ' if div.special else ''}dividend (ex {div.ex_date}) "
                      f"from ${ev['rate']:g} to ${div.rate:g} per share. I booked only the difference, ${total:+,.2f}, "
                      "for the same holders.", refs={"symbol": div.symbol}, author="system",
                      dedupe_key=f"dividend:{div.symbol}:{row}")
    return {"symbol": div.symbol, "ex_date": div.ex_date, "rate": div.rate, "credits": deltas, "total": total,
            "revision_of": ev["id"]}


BASIS_HOLD_MAX_SEC = 86400  # an unpriced symbol blocks snapshots, risk monitoring and all new buys


def quarantine(symbol, reason):
    with db.tx():
        db.set_meta(f"basis_hold:{symbol}", reason)
        db.set_meta(f"basis_hold_since:{symbol}", str(clock.now()))
    journal.write("risk", f"{symbol}: corporate action needs review", reason + " Trading in it pauses for up to "
                  "24 hours or until released in Limits & controls.",
                  refs={"symbol": symbol}, author="system", dedupe_key=f"basis:{symbol}:{reason}")


def basis_holds() -> dict[str, float]:
    """Held symbol -> hold start time."""
    rows = db.q("SELECT key FROM meta WHERE key LIKE 'basis_hold:%' AND COALESCE(value,'')<>''")
    return {r["key"][len("basis_hold:"):]: float(db.get_meta(f"basis_hold_since:{r['key'][len('basis_hold:'):]}") or 0)
            for r in rows}


def release_holds(symbols, why: str, author: str = "operator") -> list[str]:
    with db.tx():
        for s in symbols:
            db.ex("DELETE FROM meta WHERE key IN (?,?)", (f"basis_hold:{s}", f"basis_hold_since:{s}"))
    for s in symbols:
        journal.write("risk", f"{s}: corporate-action hold released", why, refs={"symbol": s}, author=author)
    return list(symbols)


def expire_holds() -> list[str]:
    now = clock.now()
    old = [s for s, since in basis_holds().items() if now - since >= BASIS_HOLD_MAX_SEC]
    return release_holds(old, "Released automatically after 24 hours so the account is valued and monitored "
                              "again. Check this symbol's share count against your broker records.", "system")


def reconcile_split(event):
    """Match an official action with a prior history refresh or book it once."""
    symbol = event.symbol
    cutoff = venues.session_open_on_or_after(event.ex_date)
    if cutoff > clock.now() or cutoff <= float(db.get_meta("account_started_at") or 0):
        return
    if not all(math.isfinite(x) and x > 0 for x in (event.new_rate, event.old_rate)):
        return quarantine(symbol, "Invalid split rates")
    factor = Fraction(str(event.new_rate)) / Fraction(str(event.old_rate))
    with db.tx():
        for row in db.q("SELECT * FROM corporate_actions WHERE symbol=? AND kind='split' ORDER BY id DESC", (symbol,)):
            details = db.loads(row["detail"], {})
            match = details.get("ex_date") == event.ex_date or (
                event.action_id and event.action_id == details.get("action_id"))
            if not match and (details.get("ex_date") or abs(row["ts"] - cutoff) > 3*86400):
                continue
            if not math.isclose(row["ratio"], float(factor)):
                return quarantine(symbol, "Conflicting split ratios")
            details.update(ex_date=event.ex_date, action_id=event.action_id)
            db.ex("UPDATE corporate_actions SET detail=? WHERE id=?", (db.dumps(details), row["id"]))
            return
        if db.q1("SELECT 1 FROM fills WHERE symbol=? AND ts>=?", (symbol, cutoff)):
            return quarantine(symbol, "Late split with intervening trades. Reconcile quantities before resuming.")
        apply_split(symbol, factor, "provider announcement", event=event)


def benchmark_value(symbol, start, mark):
    """One original share, holding distributions in cash. Fold revisions at ex-date."""
    since = float(db.get_meta(f"bench_since:{symbol}") or 0)
    actions = []
    for row in db.q("SELECT id,ts,ratio,detail FROM corporate_actions WHERE kind='split' AND symbol=?", (symbol,)):
        ex = db.loads(row["detail"], {}).get("ex_date")
        actions.append((venues.session_open_on_or_after(ex) if ex else row["ts"], row["id"], 0, row["ratio"]))
    for ev in _dividend_events(symbol):
        actions.append((venues.session_open_on_or_after(ev["ex_date"]), ev["id"], 1, ev["rate"]))
    units, cash = 1., 0.
    for when, _, dividend, amount in sorted(actions):
        if when <= since:
            continue
        if dividend:
            cash += amount * units
        else:
            units *= amount
    return (mark * units + cash) / start
