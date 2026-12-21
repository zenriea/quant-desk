"""Plain-language explanations of closed trades, built with rules from stored records (no AI call)."""
from __future__ import annotations

from .. import db


def autopsies(limit: int = 200, strategy_id: int | None = None, since: float = 0) -> list[dict]:
    """Newest first. A trade runs from the first buy to the sell that emptied the holding."""
    return [_autopsy(c) for c in db.q(
        "SELECT c.fill_id, c.strategy_id, c.ts, f.symbol, s.name, s.version, s.probe, s.expectations "
        "FROM completed_trades c JOIN fills f ON f.id=c.fill_id JOIN strategies s ON s.id=c.strategy_id "
        "WHERE c.ts>? AND (? IS NULL OR c.strategy_id=?) ORDER BY c.fill_id DESC LIMIT ?",
        (since, strategy_id, strategy_id, limit))]


def _dividends(sid: int, symbol: str, opened: float, closed: float) -> float:
    """Dividends (and later revisions) for holding the symbol inside this trade."""
    held_at, total = {}, 0.0
    for a in db.q("SELECT id, detail FROM corporate_actions WHERE kind='dividend' AND symbol=? ORDER BY id", (symbol,)):
        d = db.loads(a["detail"], {}) or {}
        held_at[a["id"]] = at = d.get("holders_as_of") or held_at.get(d.get("revision_of"))
        if at and opened < at <= closed:
            total += float((d.get("credits") or {}).get(str(sid), 0))
    return total


def _why(order) -> dict:
    """The order's own recorded reason: its first line, and the rule readings behind it."""
    return {"order_id": order["order_id"], "text": order["rationale"].split("\n")[0],
            "rules": (db.loads(order["signal_snapshot"], {}) or {}).get("rule_values") or []}


def _autopsy(c) -> dict:
    sid, symbol = c["strategy_id"], c["symbol"]
    previous = db.q1("SELECT MAX(c.fill_id) id FROM completed_trades c JOIN fills f ON f.id=c.fill_id "
                     "WHERE c.strategy_id=? AND f.symbol=? AND c.fill_id<?", (sid, symbol, c["fill_id"]))["id"] or 0
    fills = db.q("SELECT f.*, o.rationale, o.signal_snapshot FROM fills f JOIN orders o ON o.id=f.order_id "
                 "WHERE o.strategy_id=? AND f.symbol=? AND f.id>? AND f.id<=? ORDER BY f.id",
                 (sid, symbol, previous, c["fill_id"]))
    buys = [f for f in fills if f["side"] == "buy"]
    sells = [f for f in fills if f["side"] == "sell"]
    opened = buys[0]["ts"]
    paid = sum(f["qty"] * f["price"] + f["fee"] for f in buys)
    dividends = _dividends(sid, symbol, opened, c["ts"])
    pnl = sum(f["qty"] * f["price"] - f["fee"] for f in sells) + dividends - paid
    fees = sum(f["fee"] for f in fills)
    # Half the quoted spread plus the modelled impact is what each fill gave up against the mid price.
    slippage = sum(f["qty"] * f["price"] * ((f["spread_bps"] or 0) / 2 + (f["slippage_bps"] or 0)) / 1e4 for f in fills)
    test = (db.loads(c["expectations"], {}) or {}).get("test") or {}
    out = {"fill_id": c["fill_id"], "strategy_id": sid, "strategy": f"{c['name']} v{c['version']}", "probe": bool(c["probe"]),
           "symbol": symbol, "opened_at": opened, "closed_at": c["ts"], "entry": _why(buys[0]), "exit": _why(sells[-1]),
           "paid": paid, "pnl": pnl, "return": pnl / paid, "fees": fees, "slippage": slippage, "dividends": dividends}
    out["verdict"] = _verdict(out, test)
    return out


def _verdict(t: dict, test: dict) -> str:
    costs = t["fees"] + t["slippage"]
    if t["pnl"] > 0:
        text = "It made money after costs."
    elif t["pnl"] + costs - t["dividends"] > 0:
        text = "The price moved the right way, but costs were larger than the gain."
    else:
        text = "The price moved against it."
    average = test.get("avg_trade_return")
    if average is None:
        return text + " The test recorded no average trade to compare with."
    side = "better" if t["return"] > average else "worse"
    return (f"{text} The sealed test averaged {average:+.2%} per trade and won {test.get('win_rate') or 0:.0%} of "
            f"{test['n_trades']} trades, so this one was {side} than average. One trade alone proves little.")
