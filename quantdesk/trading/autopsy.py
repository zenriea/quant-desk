"""Plain-language explanations of closed trades, built with rules from stored records (no AI call)."""
from __future__ import annotations

import re
from collections import defaultdict

from .. import db
from . import costs


def autopsies(limit: int = 200, strategy_id: int | None = None, since: float = 0, fill_id: int | None = None) -> list[dict]:
    """Newest first. A trade runs from the order that opened the holding to the one that closed it."""
    return [_autopsy(c) for c in db.q(
        "SELECT c.fill_id, c.strategy_id, c.ts, f.symbol, s.name, s.version, s.probe, s.expectations, "
        "json_extract(s.spec,'$.direction') direction "
        "FROM completed_trades c JOIN fills f ON f.id=c.fill_id JOIN strategies s ON s.id=c.strategy_id "
        "WHERE c.ts>? AND (? IS NULL OR c.strategy_id=?) AND (? IS NULL OR c.fill_id=?) ORDER BY c.fill_id DESC LIMIT ?",
        (since, strategy_id, strategy_id, fill_id, fill_id, limit))]


def round_trips() -> dict:
    """Every closed trade as one short row, newest first, for the statistics of the trade journal.

    One pass over all fills, so a few thousand trades stay quick; ``autopsies`` explains a single one."""
    closed = {r["fill_id"] for r in db.q("SELECT fill_id FROM completed_trades")}
    strategies = {r["id"]: {"name": r["name"], "version": r["version"], "probe": bool(r["probe"]), "pair": r["direction"] == "pair"} for r in db.q(
        "SELECT id, name, version, probe, json_extract(spec,'$.direction') direction FROM strategies "
        "WHERE id IN (SELECT strategy_id FROM completed_trades)")}
    dividends, borrowed = {}, defaultdict(list)
    for r in db.q("SELECT strategy_id, ts, delta, note FROM cash_ledger WHERE kind='borrow'"):
        borrowed[r["strategy_id"], r["note"].split(" ")[2]].append((r["ts"], -r["delta"]))  # "borrow fee AAPL for 1 night(s)"
    held, out = defaultdict(list), []
    for f in db.q("SELECT f.id, f.ts, f.symbol, f.side, f.qty, f.price, f.fee, f.spread_bps, f.slippage_bps, o.strategy_id, o.reason "
                  "FROM fills f JOIN orders o ON o.id=f.order_id WHERE o.strategy_id IS NOT NULL ORDER BY f.id"):
        sid, symbol = key = f["strategy_id"], f["symbol"]
        held[key].append(f)
        if f["id"] not in closed:
            continue
        fills = held.pop(key)
        if symbol not in dividends:
            dividends[symbol] = _dividends(symbol)
        opened, short = fills[0]["ts"], fills[0]["side"] == "short"
        t = _figures(fills, _credited(dividends[symbol], sid, opened, f["ts"]),
                     sum(fee for ts, fee in borrowed[key] if opened < ts <= f["ts"]) if short else 0.0)
        out.append({"id": f["id"], "strategy_id": sid, "symbol": symbol, "opened": int(opened), "closed": int(f["ts"]), "short": short,
                    "pnl": round(t["pnl"], 4), "return": round(t["return"], 6), "exit": f["reason"], "outcome": _outcome(t)})
    return {"strategies": strategies, "trades": out[::-1]}


def _dividends(symbol: str) -> list[tuple[float, dict]]:
    """Every dividend (and later revision) of a symbol: when holders were counted, and what each strategy was credited."""
    held_at, out = {}, []
    for a in db.q("SELECT id, detail FROM corporate_actions WHERE kind='dividend' AND symbol=? ORDER BY id", (symbol,)):
        d = db.loads(a["detail"], {}) or {}
        held_at[a["id"]] = at = d.get("holders_as_of") or held_at.get(d.get("revision_of"))
        if at:
            out.append((at, d.get("credits") or {}))
    return out


def _credited(dividends: list[tuple[float, dict]], sid: int, opened: float, closed: float) -> float:
    return sum((float(credits.get(str(sid), 0)) for at, credits in dividends if opened < at <= closed), 0.0)


def _why(order) -> dict:
    """The order's own recorded reason: its first line, and the rule readings behind it."""
    return {"order_id": order["order_id"], "text": order["rationale"].split("\n")[0],
            "rules": (db.loads(order["signal_snapshot"], {}) or {}).get("rule_values") or []}


def sizing(order) -> dict | None:
    """What an entry aimed for, what it bought, and the reasons recorded for the difference (none are inferred)."""
    if order["reason"] != "entry":
        return None
    snap, risk = db.loads(order["signal_snapshot"], {}) or {}, db.loads(order["risk_check"], {}) or {}
    target = snap.get("target_value")
    if target is None:  # orders older than target_value state it in their rationale
        written = re.search(r"capital \(~\$([\d,]+)", order["rationale"] or "")
        target = float(written[1].replace(",", "")) if written else None
    fills = db.q("SELECT qty, price, notes FROM fills WHERE order_id=? ORDER BY id", (order["id"],))
    notes = [snap.get("size_note"), risk.get("reason") if risk.get("resized") else None, *(f["notes"] for f in fills)]
    if order["status_note"] not in ("approved", risk.get("reason")):
        notes.append(order["status_note"])
    reasons = []
    for note in filter(None, notes):
        if not any(note in seen for seen in reasons):
            reasons.append(note)
    return {"target": target, "qty": order["qty"], "filled_qty": sum(f["qty"] for f in fills),
            "value": sum(f["qty"] * f["price"] for f in fills), "reasons": reasons}


def _autopsy(c) -> dict:
    sid, symbol = c["strategy_id"], c["symbol"]
    previous = db.q1("SELECT MAX(c.fill_id) id FROM completed_trades c JOIN fills f ON f.id=c.fill_id "
                     "WHERE c.strategy_id=? AND f.symbol=? AND c.fill_id<?", (sid, symbol, c["fill_id"]))["id"] or 0
    fills = db.q("SELECT f.*, o.rationale, o.signal_snapshot FROM fills f JOIN orders o ON o.id=f.order_id "
                 "WHERE o.strategy_id=? AND f.symbol=? AND f.id>? AND f.id<=? ORDER BY f.id",
                 (sid, symbol, previous, c["fill_id"]))
    opened = fills[0]["ts"]
    short = fills[0]["side"] == "short"
    borrow = -db.q1("SELECT COALESCE(SUM(delta),0) d FROM cash_ledger WHERE kind='borrow' AND strategy_id=? AND ts>? AND ts<=? "
                    "AND note LIKE 'borrow fee ' || ? || ' %'", (sid, opened, c["ts"], symbol))["d"] if short else 0.0
    # None for one half of a pair: only both halves together compare with the test.
    test = None if c["direction"] == "pair" else (db.loads(c["expectations"], {}) or {}).get("test") or {}
    out = {"fill_id": c["fill_id"], "strategy_id": sid, "strategy": f"{c['name']} v{c['version']}", "probe": bool(c["probe"]),
           "symbol": symbol, "opened_at": opened, "closed_at": c["ts"], "entry": _why(fills[0]), "exit": _why(fills[-1]), "short": short,
           **_figures(fills, _credited(_dividends(symbol), sid, opened, c["ts"]), borrow)}
    # The verdict's parts, for a page in another language.
    out |= {"outcome": _outcome(out), "test": test and {k: test.get(k) for k in ("avg_trade_return", "win_rate", "n_trades")}}
    out["verdict"] = _verdict(out, test)
    return out


def _figures(fills, dividends: float, borrow: float) -> dict:
    """What one trade paid, made and cost, from all its fills."""
    def cash(rows):
        return sum((-1 if f["side"] in costs.BUYS else 1) * f["qty"] * f["price"] - f["fee"] for f in rows)
    paid = abs(cash([f for f in fills if f["side"] in costs.OPENS]))  # for a short: what selling the shares brought in
    pnl = cash(fills) + dividends - borrow
    # Half the quoted spread plus the modelled impact is what each fill gave up against the mid price.
    slippage = sum(f["qty"] * f["price"] * ((f["spread_bps"] or 0) / 2 + (f["slippage_bps"] or 0)) / 1e4 for f in fills)
    return {"paid": paid, "pnl": pnl, "return": pnl / paid, "fees": sum(f["fee"] for f in fills) + borrow, "slippage": slippage, "dividends": dividends}


_OUTCOMES = {"won": "It made money after costs.",
             "costs": "The price moved the right way, but costs were larger than the gain.",
             "against": "The price moved against it."}


def _outcome(t: dict) -> str:
    if t["pnl"] > 0:
        return "won"
    return "costs" if t["pnl"] + t["fees"] + t["slippage"] - t["dividends"] > 0 else "against"


def _verdict(t: dict, test: dict | None) -> str:
    text = _OUTCOMES[_outcome(t)]
    if test is None:
        return text + " This is one half of a pair, and only both halves together compare with the sealed test."
    average = test.get("avg_trade_return")
    if average is None:
        return text + " The test recorded no average trade to compare with."
    side = "better" if t["return"] > average else "worse"
    return (f"{text} The sealed test averaged {average:+.2%} per trade and won {test.get('win_rate') or 0:.0%} of "
            f"{test['n_trades']} trades, so this one was {side} than average. One trade alone proves little.")
