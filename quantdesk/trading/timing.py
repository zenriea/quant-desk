"""Signal eligibility shared by the order manager and bar-based simulations."""
import numpy as np

from .. import venues
from ..marketdata.freshness import signal_usable_after


def target(bar, seconds, delay):
    """Earliest grid open reachable after publication, anchored to the signal bar."""
    return bar + seconds * (1 + (delay + seconds - 1) // seconds)


def live(venue, bar, now, execution):
    step = venues.VENUES[venue].bar_seconds
    opening = target(bar, step, signal_usable_after(venue))
    due = opening
    if venue == "NASDAQ" and not venues.is_open(venue, opening):
        opening = venues.next_open(opening)
        due = opening + execution["nasdaq_trade_delay_min"] * 60
        opening += (due - opening) // step * step
    return opening, max(now, due) + execution["latency_sec"]


def schedule(ts, venue, delay, execution):
    """Historical prices proxy the first eligible quote by its containing bar's open."""
    step = venues.VENUES[venue].bar_seconds
    grid = target(ts, step, delay)
    idx = np.searchsorted(ts, grid)
    due = grid.astype(float)
    if venue == "NASDAQ" and len(ts):
        # Resolve closed-session targets against the calendar, including half days.
        # A missing intraday bar is not a new session.
        gaps = np.flatnonzero((idx < len(ts)) & (ts[np.minimum(idx, len(ts)-1)] != grid))
        if not len(gaps):
            return idx, due + execution["latency_sec"]
        calendar = venues._xnas().schedule
        ends = calendar["close"].to_numpy(dtype="datetime64[s]").astype(np.int64)
        starts = calendar["open"].to_numpy(dtype="datetime64[s]").astype(np.int64)
        session = np.searchsorted(ends, grid[gaps], side="right")
        opening = grid.copy()
        opening[gaps] = starts[np.minimum(session, len(starts)-1)]
        overnight = opening > grid
        due[overnight] = opening[overnight] + execution["nasdaq_trade_delay_min"] * 60
        idx[overnight] = np.searchsorted(ts, opening[overnight] +
                                        execution["nasdaq_trade_delay_min"] * 60 // step * step)
    return idx, due + execution["latency_sec"]
