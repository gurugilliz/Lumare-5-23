"""
explain.py — Per-detection score attribution.

Given a :class:`Detection`, return a structured breakdown showing exactly
*why* its composite score is what it is: each component's raw value ×
its category weight = its dollar-contribution to the total, plus that
contribution as a % of the final score.

Pure function — no IO beyond the cached weights YAML already read by
:mod:`backend.scanner.scoring`. Output is JSON-serializable so it can
attach directly to the ``DetectionOut`` API schema and be rendered on
``/scanner`` without any additional round-trip.

Example
-------
    >>> from backend.scanner.explain import explain
    >>> explain(detection).top_drivers[0]
    Contribution(component='volume_profile', value=0.92, weight=0.20,
                 contribution=0.184, pct_of_total=0.232)
"""
from __future__ import annotations

from dataclasses import dataclass, asdict
from typing import Any

from backend.scanner.base import Detection
from backend.scanner.scoring import _CANONICAL, _load_weights, compute_score


@dataclass(frozen=True)
class Contribution:
    """One row of the score breakdown — one component's contribution."""
    component:    str         # e.g. "volume_profile" or "extras.fcf_yield"
    value:        float       # raw component value (0..1 usually)
    weight:       float       # weight applied to that component
    contribution: float       # value × weight
    pct_of_total: float       # contribution / total score (0..1)

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class Explanation:
    """Full attribution for a single detection's score."""
    scanner_id:    str
    ticker:        str
    score:         float                 # re-computed so caller doesn't pass stale
    category:      str
    contributions: list[Contribution]    # sorted by contribution desc
    top_drivers:   list[Contribution]    # top 3 by absolute contribution
    unused_extras: list[str]             # extras the detector emitted but config doesn't weight

    def as_dict(self) -> dict[str, Any]:
        return {
            "scanner_id":    self.scanner_id,
            "ticker":        self.ticker,
            "score":         self.score,
            "category":      self.category,
            "contributions": [c.as_dict() for c in self.contributions],
            "top_drivers":   [c.as_dict() for c in self.top_drivers],
            "unused_extras": self.unused_extras,
        }


def explain(detection: Detection) -> Explanation:
    """
    Build a structured breakdown of ``detection``'s composite score.

    Every canonical component appears, even at zero, so the UI can render
    a consistent five-bar chart. Extras that have a weight in the config
    are appended; extras without a weight are listed separately under
    ``unused_extras`` (informational — they didn't change the score).
    """
    category = detection.scanner_id.split(".", 1)[0]
    weights  = _load_weights()[category]
    c        = detection.components

    # Recompute the score here rather than trusting a pre-computed field.
    # Guarantees the breakdown reconciles with the number we display.
    score = compute_score(detection)

    # Canonical components always appear — keeps the UI stable across
    # detectors even when one of them is 0 for a specific detection.
    rows: list[Contribution] = []
    for name in _CANONICAL:
        value = float(getattr(c, name))
        weight = float(weights[name])
        contrib = value * weight
        rows.append(Contribution(
            component=name, value=value, weight=weight,
            contribution=round(contrib, 6),
            pct_of_total=(contrib / score if score > 0 else 0.0),
        ))

    # Extras — only those weighted by config contribute to the score.
    unused: list[str] = []
    for k, v in (c.extras or {}).items():
        wkey = f"extras.{k}"
        if wkey in weights:
            value  = float(v)
            weight = float(weights[wkey])
            contrib = value * weight
            rows.append(Contribution(
                component=wkey, value=value, weight=weight,
                contribution=round(contrib, 6),
                pct_of_total=(contrib / score if score > 0 else 0.0),
            ))
        else:
            unused.append(k)

    # Sort by absolute contribution, descending — biggest drivers first.
    rows_sorted = sorted(rows, key=lambda r: abs(r.contribution), reverse=True)
    top3 = rows_sorted[:3]

    return Explanation(
        scanner_id    = detection.scanner_id,
        ticker        = detection.ticker,
        score         = round(score, 6),
        category      = category,
        contributions = rows_sorted,
        top_drivers   = top3,
        unused_extras = unused,
    )
