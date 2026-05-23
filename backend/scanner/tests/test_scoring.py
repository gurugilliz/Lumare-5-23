"""Tests for the composite scoring layer."""
from __future__ import annotations

from datetime import date

import pytest

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.scoring import compute_score, _load_weights, _reload_for_tests


def _det(category: str, **comp_kwargs) -> Detection:
    # Defaults: everything at 0.5 so extras kwargs can override cleanly.
    base = dict(
        pattern_cleanliness=0.5, volume_profile=0.5, trend_context=0.5,
        relative_strength=0.5, liquidity=0.5,
    )
    base.update(comp_kwargs)
    return Detection(
        scanner_id=f"{category}.test",
        ticker="TEST",
        as_of=date(2024, 1, 2),
        anchors=(Anchor(label="x", date=date(2024, 1, 2), price=100.0),),
        components=ScoreComponents(**base),
    )


def test_compute_score_is_weighted_sum_for_swing():
    d = _det("swing")
    expected = (
        0.40 * 0.5   # cleanliness
        + 0.20 * 0.5  # volume
        + 0.20 * 0.5  # trend
        + 0.15 * 0.5  # rs
        + 0.05 * 0.5  # liq
    )
    assert compute_score(d) == pytest.approx(expected, abs=1e-9)


def test_compute_score_handles_extras_for_earnings():
    d = _det("earnings", **{})
    # Build with an earnings_quality extra — weight 0.20 per weights.yaml
    d = Detection(
        scanner_id="earnings.test",
        ticker="TEST",
        as_of=d.as_of,
        anchors=d.anchors,
        components=ScoreComponents(
            pattern_cleanliness=0.0, volume_profile=0.0, trend_context=0.0,
            relative_strength=0.0, liquidity=0.0,
            extras={"earnings_quality": 1.0},
        ),
    )
    # Canonical all zeros, extras.earnings_quality=1 × weight 0.20
    assert compute_score(d) == pytest.approx(0.20, abs=1e-9)


def test_compute_score_ignores_unknown_extras():
    """Adding a novel extra key must not crash — it's silently dropped."""
    d = Detection(
        scanner_id="swing.test",
        ticker="TEST",
        as_of=date(2024, 1, 2),
        anchors=(Anchor(label="x", date=date(2024, 1, 2), price=1.0),),
        components=ScoreComponents(
            pattern_cleanliness=1.0, volume_profile=1.0, trend_context=1.0,
            relative_strength=1.0, liquidity=1.0,
            extras={"brand_new_signal_not_yet_weighted": 0.5},
        ),
    )
    # All canonical weights are 1.0 → sum of swing weights = 1.0
    assert compute_score(d) == pytest.approx(1.0, abs=1e-9)


def test_compute_score_clamped_to_unit_interval():
    d = _det("swing", pattern_cleanliness=1.0, volume_profile=1.0,
             trend_context=1.0, relative_strength=1.0, liquidity=1.0)
    s = compute_score(d)
    assert 0.0 <= s <= 1.0


def test_weights_config_loads_every_category():
    _reload_for_tests()
    w = _load_weights()
    # Every VALID_CATEGORIES entry present
    from backend.scanner.base import VALID_CATEGORIES
    for cat in VALID_CATEGORIES:
        assert cat in w, f"missing category {cat} in weights.yaml"
