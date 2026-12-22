"""Idle cash held in QQQ, when the operator sets a share for it.

The shares sit in the sleeve no strategy owns (``ledger.OPERATOR_SLEEVE``), so no strategy result includes
them. Money set aside for strategies is never used, which keeps real cash free for orders outside US stock
hours and leaves strategies their room under the gross limit.
"""
from __future__ import annotations

from .. import clock, db, settings, venues
from ..marketdata import store
from . import ledger, oms, risk, sizing

SYMBOL = "QQQ"
BAND = 0.01  # of equity: smaller gaps are not worth a trade, and this much gross room stays unused


def target(equity: float, share: float) -> float:
    """Dollars of QQQ to hold: ``share`` of the equity not set aside for strategies, inside the gross limit."""
    live = {s["id"]: s["allocation"] for s in
            db.q("SELECT id, allocation FROM strategies WHERE status IN ('active','incubating')")}
    holders = {p["strategy_id"] for p in ledger.sleeve_positions()} - {ledger.OPERATOR_SLEEVE}
    reserved = 0.0
    for sid in live.keys() | holders:  # a retired strategy counts until its last sale
        sleeve = ledger.sleeve_equity(sid, live.get(sid, 0.0))
        reserved += max(sleeve["equity"] if sid in live else 0.0, sleeve["invested_value"])
    room = (settings.get("risk")["max_gross_pct"] - BAND) * equity - reserved
    return max(0.0, min(share * (equity - reserved), room))


def status() -> dict:
    sleeve = ledger.sleeve_equity(ledger.OPERATOR_SLEEVE, 0.0)
    return {"symbol": SYMBOL, "share": settings.get("risk")["idle_cash_qqq_pct"], "value": sleeve["invested_value"],
            "pnl": sleeve["equity"]}


def rebalance() -> None:
    """Move the holding toward its target with at most one order per side per quarter hour."""
    lim = settings.get("risk")
    share = lim["idle_cash_qqq_pct"]
    now = clock.now()
    if (share <= 0 and not ledger.sleeve_qty(ledger.OPERATOR_SLEEVE, SYMBOL)) or not venues.is_open("NASDAQ", now) \
            or db.get_meta(f"flatten_pending:{ledger.OPERATOR_SLEEVE}"):
        return
    with db.tx():
        held = ledger.sleeve_qty(ledger.OPERATOR_SLEEVE, SYMBOL)
        eb = ledger.equity_breakdown()
        px, _, _ = store.mark_price(SYMBOL)
        if px is None or eb["unpriced"] or db.q1(
                "SELECT 1 FROM orders WHERE strategy_id IS NULL AND status IN ('intent','submitted','partially_filled')"):
            return
        goal = target(eb["equity"], share)
        gap = goal - held * px
        if share > 0 and abs(gap) < BAND * eb["equity"]:
            return
        side = "buy" if gap > 0 else "sell"
        decimals = venues.qty_decimals("NASDAQ", settings.get("execution")["fractional_shares"])
        # 1% under the order limit, so the ask price and fees do not push the fill over it
        qty = held if share <= 0 else sizing.units(min(gap, 0.99 * lim["max_order_usd"]) if gap > 0 else -gap, px, decimals)
        # Ask first: during a halt this would otherwise record a rejected order every quarter hour.
        decision = risk.check(risk.OrderRequest(SYMBOL, side, qty, px, None))
        if not decision.approved:
            return
        oms.create_order(
            symbol=SYMBOL, side=side, qty=decision.qty, reason="idle cash", strategy_id=None,
            rationale=f"Idle cash, not a strategy trade. The operator keeps {share:.0%} of the cash that is not set aside "
                      f"for strategies in {SYMBOL}. That is ${goal:,.0f} now; ${held * px:,.0f} is held.",
            idem_key=f"idle:{side}:{int(now // 900)}")
