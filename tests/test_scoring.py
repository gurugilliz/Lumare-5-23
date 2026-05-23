"""
test_scoring.py — sanity tests for the scoring helpers.

The full ScoringEngine requires a fully-wired LumareEngine and real market data,
which is out of scope for unit tests. We pin the deterministic helpers that
underlie it — specifically the bounded-confidence aggregator and the regime
classifier's decision tree (tested via public `classify`).
"""
from __future__ import annotations

import pytest

from backend.core.regime_engine import _confidence, RegimeClassifier, RegimeState


def test_confidence_clamps_to_bounds():
    # Values below lo clamp up, above hi clamp down.
    assert _confidence(0.0, lo=0.5, hi=1.0) == 0.5
    assert _confidence(2.0, lo=0.5, hi=1.0) == 1.0


def test_confidence_sums_weighted_components():
    """base + Σ(weight × signal_clamped) with each signal clamped to [0,1]."""
    # 0.5 base + 0.25*0.4 + 0.25*0.5 = 0.5 + 0.1 + 0.125 = 0.725
    result = _confidence(0.5, (0.25, 0.4), (0.25, 0.5))
    assert result == pytest.approx(0.725, abs=1e-9)


def test_confidence_clamps_each_component():
    """Components outside [0,1] must be clamped before the weighted sum."""
    # 0.5 + 0.5*1.0 (signal=5.0 → clamped to 1.0) = 1.0
    assert _confidence(0.5, (0.5, 5.0)) == 1.0


def test_decision_tree_picks_trend_under_strong_adx():
    """
    A high-ADX, low-vol, breakout setup should land on EXPANSION
    (trend + breakout combo) per the decision tree's first matching branch.
    """
    c = RegimeClassifier(confirmation_bars=1)
    r = c.classify({
        "vol_percentile":            40.0,
        "atr_percentile":            50.0,
        "adx":                       35.0,
        "volume_ratio":              2.0,
        "breakout_detected":         True,
        "macro_stress":              False,
        "macro_liquidity_expanding": True,
    })
    assert r.state in (RegimeState.EXPANSION, RegimeState.TREND)


def test_decision_tree_picks_risk_off_under_macro_stress():
    c = RegimeClassifier(confirmation_bars=1)
    r = c.classify({
        "vol_percentile":            80.0,
        "atr_percentile":            50.0,
        "adx":                       15.0,
        "volume_ratio":              1.0,
        "breakout_detected":         False,
        "macro_stress":              True,
        "macro_liquidity_expanding": False,
    })
    assert r.state == RegimeState.RISK_OFF


def test_decision_tree_confidence_stays_in_unit_interval():
    c = RegimeClassifier(confirmation_bars=1)
    # Try a bunch of random-ish inputs and ensure confidence is always 0.5..1.0
    samples = [
        (10, 20, 5,  0.5, False, False, True),
        (50, 60, 30, 1.5, True,  False, True),
        (95, 85, 40, 2.0, True,  True,  False),
        (5,  5,  2,  0.3, False, False, True),
    ]
    for vp, atr, adx, vr, br, ms, ml in samples:
        r = c.classify({
            "vol_percentile": vp, "atr_percentile": atr, "adx": adx,
            "volume_ratio": vr, "breakout_detected": br,
            "macro_stress": ms, "macro_liquidity_expanding": ml,
        })
        assert 0.5 <= r.confidence <= 1.0
