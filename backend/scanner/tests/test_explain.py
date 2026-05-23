"""
test_explain.py — contract tests for per-detection score attribution.

The explain() function is the backbone of the "why this score" UI. If
these tests break, users can no longer trust the breakdown they see.
"""
from __future__ import annotations

import math
from datetime import date

import pytest

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.explain import Contribution, Explanation, explain
from backend.scanner.scoring import compute_score


def _mk_detection(
    *,
    scanner_id: str = "swing.bull_flag",
    ticker:     str = "AAPL",
    components: ScoreComponents | None = None,
) -> Detection:
    if components is None:
        components = ScoreComponents(
            pattern_cleanliness = 0.90,
            volume_profile      = 0.80,
            trend_context       = 0.70,
            relative_strength   = 0.60,
            liquidity           = 0.50,
        )
    return Detection(
        scanner_id = scanner_id,
        ticker     = ticker,
        as_of      = date(2025, 6, 15),
        anchors    = (Anchor(label="pivot", date=date(2025, 6, 1), price=150.0),),
        components = components,
    )


# ---------------------------------------------------------------------------
# Reconciliation — breakdown must sum to the composite score
# ---------------------------------------------------------------------------

def test_explanation_contributions_sum_to_score():
    d = _mk_detection()
    e = explain(d)
    total = sum(c.contribution for c in e.contributions)
    assert math.isclose(total, e.score, abs_tol=1e-6), (
        f"breakdown must reconcile with score: sum={total} vs score={e.score}"
    )


def test_explanation_score_matches_compute_score():
    """The score reported by explain must match the live scoring layer."""
    d = _mk_detection()
    e = explain(d)
    assert math.isclose(e.score, compute_score(d), abs_tol=1e-6)


# ---------------------------------------------------------------------------
# Shape
# ---------------------------------------------------------------------------

def test_explanation_carries_all_five_canonical_even_when_zero():
    """UI consistency — always five canonical bars, even when detector gave 0."""
    d = _mk_detection(components=ScoreComponents(
        pattern_cleanliness = 0.0,
        volume_profile      = 1.0,
        trend_context       = 0.0,
        relative_strength   = 0.0,
        liquidity           = 0.0,
    ))
    e = explain(d)
    canonical_names = {c.component for c in e.contributions
                       if not c.component.startswith("extras.")}
    assert canonical_names == {
        "pattern_cleanliness", "volume_profile",
        "trend_context", "relative_strength", "liquidity",
    }


def test_contributions_sorted_by_absolute_contribution_desc():
    d = _mk_detection()
    e = explain(d)
    for a, b in zip(e.contributions, e.contributions[1:]):
        assert abs(a.contribution) >= abs(b.contribution)


def test_top_drivers_are_top_3_by_contribution():
    d = _mk_detection()
    e = explain(d)
    assert len(e.top_drivers) == 3
    assert e.top_drivers == e.contributions[:3]


def test_explanation_is_json_serializable():
    """``as_dict()`` output must round-trip through json.dumps without custom encoders."""
    import json
    d = _mk_detection()
    e = explain(d)
    payload = json.dumps(e.as_dict())
    assert "pattern_cleanliness" in payload
    assert "top_drivers" in payload


# ---------------------------------------------------------------------------
# Extras handling
# ---------------------------------------------------------------------------

def test_unused_extras_listed_separately_and_do_not_affect_score():
    """Extras without a weight in config are surfaced but don't change score."""
    d = _mk_detection(
        scanner_id = "day.rvol",
        components = ScoreComponents(
            pattern_cleanliness = 0.5, volume_profile = 0.5,
            trend_context = 0.5, relative_strength = 0.5, liquidity = 0.5,
            extras = {"made_up_key_nobody_weights": 0.9},
        ),
    )
    e = explain(d)
    # All canonical plus possibly weighted extras in contributions — but not
    # our made_up_key.
    names = {c.component for c in e.contributions}
    assert "extras.made_up_key_nobody_weights" not in names
    assert "made_up_key_nobody_weights" in e.unused_extras


# ---------------------------------------------------------------------------
# Zero-score edge case
# ---------------------------------------------------------------------------

def test_zero_score_produces_zero_pct_of_total():
    """When score is 0, pct_of_total must be 0 (not NaN)."""
    d = _mk_detection(components=ScoreComponents(
        pattern_cleanliness = 0.0, volume_profile = 0.0,
        trend_context       = 0.0, relative_strength = 0.0, liquidity = 0.0,
    ))
    e = explain(d)
    assert e.score == 0.0
    for c in e.contributions:
        assert c.pct_of_total == 0.0


# ---------------------------------------------------------------------------
# Determinism — same inputs produce identical explanations
# ---------------------------------------------------------------------------

def test_explain_is_deterministic_across_calls():
    """Call explain twice on the same Detection; outputs must be byte-identical."""
    d = _mk_detection()
    e1 = explain(d).as_dict()
    e2 = explain(d).as_dict()
    assert e1 == e2
