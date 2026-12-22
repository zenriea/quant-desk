"""Order units and static constraints shared by research and paper trading."""
import math

from ..venues import qty_decimals


def units(amount, price, decimals):
    if amount <= 0 or price <= 0 or not math.isfinite(price):
        return 0.
    scale = 10 ** decimals
    return math.floor(amount / price * scale) / scale


def policy(venue, account=100_000.):
    from .. import settings
    limits = settings.get("risk")
    gross = min(limits["max_strategy_pct"], limits["max_gross_pct"])
    if venue == "CRYPTO":
        gross = min(gross, limits["max_crypto_pct"])
    return dict(minimum=limits["min_order_usd"], order=min(limits["max_order_usd"],
                limits["max_position_pct"] * account), gross=gross * account, short=limits["max_short_pct"] * account,
                decimals=qty_decimals(venue, settings.get("execution").get("fractional_shares")))
