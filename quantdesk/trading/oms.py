"""Order management: idempotent order creation, risk gate, expiry and cancellation.

Lifecycle:  intent -> submitted -> (partially_filled) -> filled
                   \\-> rejected            \\-> expired | cancelled
The intent row (with its rationale) is written BEFORE risk checks and before any fill
exists, so entry reasons are recorded before outcomes are known. ``client_order_id`` is
derived from (strategy, symbol, signal bar, side): replaying a cycle after a crash cannot
create a second order.
"""
from __future__ import annotations

import hashlib

from .. import clock, db, settings, venues
from ..agent import journal
from ..marketdata import store
from ..venues import venue_of
from . import costs, risk, timing

OPEN = ("submitted", "partially_filled")


def client_order_id(idem_key: str) -> str:
    return "qd-" + hashlib.sha256(idem_key.encode()).hexdigest()[:24]


def _fmt_qty(q: float) -> str:
    return f"{q:,.0f}" if float(q).is_integer() else f"{q:,.6f}".rstrip("0").rstrip(".")


def create_order(*, symbol: str, side: str, qty: float, reason: str, rationale: str,
                 idem_key: str, strategy_id: int | None, signal_snapshot: dict | None = None,
                 origin: str = "agent", bars_ok: bool = True) -> dict:
    # Serialize admission/reservations against fills, cancellations and operator controls.
    with db.tx():
        return _create_order(symbol=symbol, side=side, qty=qty, reason=reason, rationale=rationale,
                             idem_key=idem_key, strategy_id=strategy_id, signal_snapshot=signal_snapshot,
                             origin=origin, bars_ok=bars_ok)


def _create_order(*, symbol, side, qty, reason, rationale, idem_key, strategy_id,
                  signal_snapshot, origin, bars_ok):
    """Create (or return the existing) order for this idempotency key."""
    venue = venue_of(symbol)
    coid = client_order_id(idem_key)
    existing = db.q1("SELECT * FROM orders WHERE client_order_id=?", (coid,))
    if existing:
        return dict(existing) | {"duplicate": True}
    now = clock.now()
    px, _, _ = store.mark_price(symbol)
    snapshot = dict(signal_snapshot or {})
    snapshot["risk_price_hint"] = px or 0.0
    ex = settings.get("execution")
    scheduled = None
    if strategy_id is not None and snapshot.get("bar") is not None:
        snapshot["model_open"], scheduled = timing.live(venue, snapshot["bar"], now, ex)
        snapshot["eligible_at"] = scheduled
    with db.tx():
        if db.q1("SELECT 1 FROM orders WHERE client_order_id=?", (coid,)):
            return dict(db.q1("SELECT * FROM orders WHERE client_order_id=?", (coid,))) | {"duplicate": True}
        oid = db.ex("INSERT INTO orders(client_order_id, strategy_id, symbol, venue, side, qty, status, reason, rationale, "
                    "signal_snapshot, origin, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                    (coid, strategy_id, symbol, venue, side, qty, "intent", reason, rationale,
                     db.dumps(snapshot), origin, now))
    name = _strategy_name(strategy_id)
    journal.write("intent", f"Intent: {side} {_fmt_qty(qty)} {symbol}" + (f" ({name})" if name else ""),
                  f"{rationale}\n\nThis is an intended order, not a fill. It still has to pass the risk engine "
                  f"and execute against live quotes.",
                  refs={"order_id": oid, "strategy_id": strategy_id}, author="rules", dedupe_key=f"intent:{coid}")
    open_now = venues.is_open(venue, now)
    dec = risk.check(risk.OrderRequest(symbol, side, qty, px or 0.0, strategy_id, origin), bars_ok=bars_ok,
                     at_submission_time=not open_now)
    if side in costs.OPENS and strategy_id is not None:
        strat = db.q1("SELECT status FROM strategies WHERE id=?", (strategy_id,))
        if not strat or strat["status"] != "active" or db.get_meta(f"flatten_pending:{strategy_id}"):
            dec = risk.Decision(False, 0.0, dec.checks, "strategy is not active or is being flattened")
    if not dec.approved:
        db.ex("UPDATE orders SET status='rejected', risk_check=?, closed_at=?, status_note=? WHERE id=?",
              (db.dumps(dec.as_dict()), now, dec.reason, oid))
        db.ex("INSERT INTO risk_events(ts, kind, detail, order_id) VALUES(?,?,?,?)",
              (now, "order_rejected", db.dumps(dec.as_dict()), oid))
        journal.write("risk", f"Risk engine rejected {side} {symbol}",
                      f"Order {coid} was rejected: {dec.reason}. No trade was made.",
                      refs={"order_id": oid}, author="rules", dedupe_key=f"reject:{coid}")
        _reset_state_if_entry(strategy_id, symbol, side)
    else:
        eligible = now + ex["latency_sec"]
        if scheduled is not None:
            eligible = scheduled
        elif not open_now and venue == "NASDAQ":
            eligible = venues.next_open(now) + ex["nasdaq_trade_delay_min"] * 60 + ex["latency_sec"]
        db.ex("UPDATE orders SET status='submitted', qty=?, risk_check=?, submitted_at=?, eligible_at=?, expires_at=?, "
              "status_note=? WHERE id=?", (dec.qty, db.dumps(dec.as_dict()), now, eligible, eligible + ex["order_ttl_sec"],
                                           dec.reason, oid))
        if dec.resized:
            journal.write("risk", f"Risk engine resized {side} {symbol}",
                          f"{dec.reason}. Submitted {_fmt_qty(dec.qty)} instead of {_fmt_qty(qty)}.",
                          refs={"order_id": oid}, author="rules", dedupe_key=f"resize:{coid}")
    return dict(db.q1("SELECT * FROM orders WHERE id=?", (oid,)))


def _strategy_name(sid):
    if sid is None:
        return None
    r = db.q1("SELECT name, version FROM strategies WHERE id=?", (sid,))
    return f"{r['name']} v{r['version']}" if r else None


def _reset_state_if_entry(strategy_id, symbol, side):
    """An entry that never filled must not leave the state machine thinking it holds something."""
    if strategy_id is None or side not in costs.OPENS:
        return
    from . import ledger
    db.ex("UPDATE strategy_state SET pending_side=NULL WHERE strategy_id=? AND symbol=? AND pending_side='buy'",
          (strategy_id, symbol))
    if not ledger.sleeve_qty(strategy_id, symbol):
        db.ex("UPDATE strategy_state SET in_position=0, entry_price=NULL, entry_bar=NULL, bars_held=0 "
              "WHERE strategy_id=? AND symbol=?", (strategy_id, symbol))


def close_order(order: dict, status: str, note: str) -> None:
    db.ex("UPDATE orders SET status=?, closed_at=?, status_note=? WHERE id=? AND status IN ('intent','submitted','partially_filled')",
          (status, clock.now(), note, order["id"]))
    _reset_state_if_entry(order["strategy_id"], order["symbol"], order["side"])
    verb = {"expired": "expired", "cancelled": "was cancelled"}.get(status, status)
    filled = f" after filling {_fmt_qty(order['filled_qty'])} of {_fmt_qty(order['qty'])}" if order["filled_qty"] else " unfilled"
    journal.write("order", f"Order {verb}: {order['side']} {order['symbol']}",
                  f"{order['client_order_id']} {verb}{filled}. {note}",
                  refs={"order_id": order["id"]}, author="rules", dedupe_key=f"close:{order['id']}")
    if order["side"] in costs.OPENS and not order["filled_qty"]:
        cancel_other_half(order["strategy_id"])


def cancel_other_half(strategy_id: int | None) -> None:
    """One half of a pair could not open, so the waiting half must not open alone. A half that has already
    filled is closed by the rules on the next bar."""
    if db.q1("SELECT 1 FROM strategies WHERE id=? AND json_extract(spec,'$.direction')='pair'", (strategy_id,)):
        for o in open_orders():
            if o["strategy_id"] == strategy_id and o["side"] in costs.OPENS and not o["filled_qty"]:
                close_order(o, "cancelled", "The other half of the pair did not open.")


def open_orders() -> list[dict]:
    return [dict(r) for r in db.q("SELECT * FROM orders WHERE status IN ('submitted','partially_filled') ORDER BY id")]


def cancel_all(note: str, origin_filter: str | None = None) -> int:
    n = 0
    for o in open_orders():
        if origin_filter and o["origin"] != origin_filter:
            continue
        close_order(o, "cancelled", note)
        n += 1
    # intents stuck mid-creation (crash between insert and risk check)
    for o in db.q("SELECT * FROM orders WHERE status='intent'"):
        close_order(dict(o), "cancelled", note)
        n += 1
    return n


def recover_stuck_intents(max_age: float = 120) -> int:
    """After a crash an order may be left in 'intent' (risk check never ran). Cancel it;
    the next trading cycle re-derives what to do from current data."""
    now = clock.now()
    n = 0
    for o in db.q("SELECT * FROM orders WHERE status='intent' AND created_at <= ?", (now - max_age,)):
        close_order(dict(o), "cancelled", "Interrupted before the risk check (process restart); not re-sent.")
        n += 1
    return n
