"""Replay the frozen choice once at the proposed funded size. Never re-optimize."""
from collections import Counter

import numpy as np

from .. import settings
from ..marketdata.freshness import signal_usable_after
from ..trading import sizing
from . import backtest, experiment, strategy


def evaluate(spec, expectations, capital, account):
    window = (expectations.get("windows") or {}).get("test") or {}
    venue = spec["venue"]
    policy = sizing.policy(venue, account)
    report = dict(capital=capital, policy=policy, feasible=False)
    if not capital:
        return dict(report, reason="awaiting capital")
    if not {"start", "end"} <= window.keys():
        return dict(report, reason="legacy window unavailable")
    previous = expectations.get("deployment") or {}
    inputs = dict(costs=settings.get("costs")[venue], participation=settings.get("risk")["max_participation"],
                  benchmark=settings.get("benchmarks")[venue], execution=settings.get("execution"), timing=experiment.EXECUTION_TIMING)
    report.update(inputs)
    if all(previous.get(k) == v for k, v in report.items()) and "entries" in previous:
        return previous
    panel = experiment.build_panel(venue, spec["universe"], inputs["benchmark"], window["end"])
    ts = panel["ts"]
    start = int(np.searchsorted(ts, window["start"]))
    if (start >= len(ts) or ts[start] != window["start"] or ts[-1] != window["end"]
            or ("bars" in window and len(ts) - start != window["bars"])):
        return dict(report, reason="incomplete historical window")
    sig = strategy.compute_signals(spec, spec["fixed_params"], panel)
    events = []
    result = backtest.run(spec, panel, sig, inputs["costs"], start, len(ts), capital=capital,
                          execution=settings.get("execution"), usable_after=signal_usable_after(venue), events=events, policy=policy,
                          max_participation=inputs["participation"])
    entries = sum(e["kind"] == "fill" and e["side"] == "buy" for e in events)
    skips = Counter(e["reason"] for e in events if e["kind"] == "skip")
    return dict(report, feasible=bool(entries), entries=entries, skips=dict(skips),
                exposure=result.exposure, metrics=result.metrics,
                reason="" if entries else "no executable historical entries")
