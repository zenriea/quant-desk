"""Strategy evolution: rule-made variants of the desk's own best ideas. It makes no AI call.

Parents are picked on their train and validation results, never on the sealed test, which would leak it into
the next round. A variant is then an ordinary experiment with one pre-written change: it gets its own sealed
test, it counts as a trial for the deflated PSR, and it uses up one of its parent's two revisions.
"""
from __future__ import annotations

from .. import db, settings
from ..marketdata.events import CIK
from ..research import dsl
from ..research.experiment import validate_research_spec
from ..research.strategy import SpecError, describe_rules, spec_hash
from ..venues import VENUES
from . import research_loop
from .analyst import RulesAnalyst

MIN_VALIDATION_TRADES = 5
POOL = 5
KINDS = ("combine", "event", "scale")  # tried in turn, so one kind of change does not use every slot


def parents(venue: str) -> list[dict]:
    """Finished ideas that made money before their sealed test, steadiest first."""
    out = []
    for r in db.q("SELECT id, title, spec, chosen_params, validation, leakage, "
                  "json_extract(challenge,'$.pre_test_sharpe') AS pre FROM (SELECT e.*, h.title FROM experiments e "
                  "JOIN hypotheses h ON h.id=e.hypothesis_id) WHERE venue=? AND kind='dsl' "
                  "AND status IN ('passed','failed') AND bar_seconds=?", (venue, VENUES[venue].bar_seconds)):
        e = db.row_dict(r, ["spec", "chosen_params", "validation", "leakage"])
        v = e["validation"] or {}
        e["score"] = min(v.get("sharpe") or 0, e["pre"] or 0)
        if e["score"] > 0 and (v.get("n_trades") or 0) >= MIN_VALIDATION_TRADES:
            out.append(e)
    return sorted(out, key=lambda e: -e["score"])


def _core(spec: dict) -> str:
    """Two specs with the same core trade the same way, whatever they are called."""
    return spec_hash({**{k: spec.get(k) or None for k in ("entry", "exit", "rank_by", "top_k", "params", "sizing", "stop_loss_pct",
                                                          "take_profit_pct", "max_hold_bars", "direction")},
                      "universe": (list if spec.get("direction") == "pair" else sorted)(spec.get("universe") or [])})


def _changes(kind: str, parent: dict, pool: list[dict]):
    """(what changed, changed fields, other experiments used) for one parent."""
    spec = parent["spec"]
    if kind == "combine":
        own = describe_rules(spec, parent["chosen_params"] or {})
        for d in pool:
            if d["spec"].get("direction") != spec.get("direction"):
                continue
            rules = describe_rules(d["spec"], d["chosen_params"] or {})
            if rules["exit"] != own["exit"]:
                yield f"closing by the rule of experiment:{d['id']}", {"exit": rules["exit"]}, [d["id"]]
            if rules["entry"] != own["entry"]:
                yield (f"opening only when experiment:{d['id']} would too",
                       {"entry": f"({spec['entry']}) and ({rules['entry']})"}, [d["id"]])
    elif kind == "event":  # "not (...)" keeps trading where a series is empty
        if "days_to_fed" not in spec["entry"]:
            yield "no new trades in the day before a Fed decision", {"entry": f"({spec['entry']}) and not (days_to_fed < 1)"}, []
        if "days_since_earnings" not in spec["entry"] and any(s in CIK for s in spec["universe"]):
            yield ("no new trades shortly before earnings",
                   {"entry": f"({spec['entry']}) and not (days_since_earnings > 80)"}, [])
    else:
        for name, values in sorted((spec.get("params") or {}).items()):
            for factor in (1.5, 0.67):
                scaled = [round(v * factor) if float(v).is_integer() else round(v * factor, 6) for v in values]
                yield f"{name} times {factor:g}", {"params": {**spec["params"], name: list(dict.fromkeys(scaled))}}, []


def propose(venue: str) -> dict | None:
    """The next untested variant, or None when there is nothing left to try."""
    allowed, combos = settings.get("universe"), settings.get("research")["max_param_combos"]
    specs = [db.loads(r["spec"], {}) for r in db.q("SELECT spec FROM experiments WHERE venue=?", (venue,))]
    tested = {_core(s) for s in specs}
    turn = sum(1 for s in specs if s.get("evolved_from")) % len(KINDS)
    pool = [p for p in parents(venue) if settings.get("risk")["max_short_pct"] or not p["spec"].get("direction")]
    for kind in KINDS[turn:] + KINDS[:turn]:
        for p in pool[:POOL]:
            if not research_loop.revisions_left(p["id"]):
                continue
            for change, fields, others in _changes(kind, p, pool[:POOL]):
                spec = {**p["spec"], **fields, "evolved_from": [p["id"], *others]}
                spec.pop("template", None)
                try:
                    exprs = [spec[k] for k in ("entry", "exit", "rank_by") if spec.get(k)]
                    first = {k: v[0] for k, v in (spec.get("params") or {}).items()}
                    used = set().union(*(dsl.validate(x, first) for x in exprs))
                    spec["params"] = {k: v for k, v in (spec.get("params") or {}).items() if k in used}
                    validate_research_spec(spec, allowed, combos)
                except (SpecError, dsl.DSLError):
                    continue
                if _core(spec) in tested:
                    continue
                return {"decision": "investigate", "spec": spec, "parent_experiment_id": p["id"],
                        "title": f"{p['title']}: {change}",
                        "why": f"A rule-made variant of experiment:{p['id']}, one of the steadiest ideas before its sealed "
                               f"test. One change: {change}. No AI was used to choose it.",
                        "rationale": f"Same idea as experiment:{p['id']}, with one change: {change}.",
                        "prediction": "It passes the same sealed test and gates as any other idea.",
                        "falsification": "It misses a gate.",
                        "llm_authored": bool((p["leakage"] or {}).get("llm_authored"))}
    return None


class Evolver(RulesAnalyst):
    """Hands research_cycle a ready variant; the rules engine writes the decision."""

    def __init__(self, prop: dict):
        self.prop = prop

    def propose(self, ctx):
        return self.prop, None

    def decide(self, ctx):
        return dict(super().decide(ctx)[0], beliefs=[]), None  # the belief board is the analyst's


def cycle(venue: str) -> dict:
    prop = propose(venue)
    return research_loop.research_cycle(venue, analyst=Evolver(prop)) if prop else {"status": "nothing_to_vary"}
