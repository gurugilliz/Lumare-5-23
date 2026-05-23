"""
test_regime.py — guardrails for the 6-state regime classifier.

These are sanity tests, not thorough coverage. They pin the invariants that
are most likely to silently break during refactors:

  1. Cold-start classifies immediately with no prior state.
  2. Confirmation-bar hysteresis: a one-bar spike to a new state does NOT
     flip the current regime.
  3. CHAOTIC is fast-entered (skips confirmation) for trader safety.
  4. Validation rejects out-of-range inputs.
  5. Classifier takes `confirmation_bars: int` positionally — NOT a Settings
     object (this is the bug that silently broke 1Y BTC backtests and was
     fixed in main.py / live/runner.py on 2026-04-19).
"""
from __future__ import annotations

import pytest

from backend.core.regime_engine import (
    RegimeClassifier,
    RegimeState,
    REQUIRED_KEYS,
)


def _base_data(**overrides):
    base = {
        "vol_percentile":            30.0,
        "atr_percentile":            40.0,
        "adx":                       18.0,
        "volume_ratio":              1.0,
        "breakout_detected":         False,
        "macro_stress":              False,
        "macro_liquidity_expanding": True,
    }
    base.update(overrides)
    return base


def test_cold_start_classifies_immediately():
    """First call with any valid input must produce a state — no warmup."""
    c = RegimeClassifier(confirmation_bars=3)
    r = c.classify(_base_data())
    assert r.state in set(RegimeState)
    # The transition_from must be None on the very first bar.
    assert r.transition_from is None


def test_confirmation_requires_N_bars():
    """
    Single-bar opposite-state spikes must NOT flip the regime.

    We spike toward a NON-chaotic state (RANGE — low ADX, low vol) because
    CHAOTIC is the one exception that fast-enters without confirmation
    (covered in test_chaotic_fast_enter).
    """
    c = RegimeClassifier(confirmation_bars=3)

    # Settle into TREND (high ADX, moderate vol, breakout).
    for _ in range(5):
        c.classify(_base_data(adx=30.0, volume_ratio=1.6, breakout_detected=True))
    settled_state = c.current_regime
    assert settled_state in (RegimeState.TREND, RegimeState.EXPANSION), \
        f"Expected TREND or EXPANSION after warmup, got {settled_state}"

    # One bar of RANGE conditions (low ADX, low vol) — must NOT flip on 1 bar.
    r = c.classify(_base_data(
        adx=5.0, vol_percentile=20.0, atr_percentile=20.0,
        volume_ratio=0.8, breakout_detected=False,
    ))
    assert r.state == settled_state, (
        f"One-bar spike flipped regime from {settled_state} to {r.state} "
        "without confirmation"
    )
    # The pending candidate should have been noted for transparency, though.
    assert r.pending_transition is not None or r.bars_confirming >= 1


def test_chaotic_fast_enter():
    """CHAOTIC bypasses the confirmation counter — one bar is enough."""
    c = RegimeClassifier(confirmation_bars=3)

    # Settle first
    for _ in range(3):
        c.classify(_base_data())
    assert c.current_regime != RegimeState.CHAOTIC

    # One bar of volatility chaos — must enter immediately.
    r = c.classify(_base_data(vol_percentile=95.0, atr_percentile=85.0))
    assert r.state == RegimeState.CHAOTIC


def test_validation_rejects_missing_keys():
    c = RegimeClassifier(confirmation_bars=3)
    partial = {"vol_percentile": 50.0}  # missing the other 6 required keys
    with pytest.raises(ValueError) as excinfo:
        c.classify(partial)
    assert any(k in str(excinfo.value) for k in REQUIRED_KEYS if k != "vol_percentile")


def test_validation_clamps_out_of_range_percentiles():
    """Percentiles outside [0, 100] are clamped, not errored."""
    c = RegimeClassifier(confirmation_bars=3)
    # Should not raise
    r = c.classify(_base_data(vol_percentile=150.0, atr_percentile=-10.0, adx=999.0))
    assert r.state in set(RegimeState)


def test_confirmation_bars_is_int_not_settings():
    """
    Regression test for the 2026-04-18 bug where
    `RegimeClassifier(self.settings)` assigned a Settings instance to
    `confirmation_bars`, causing `'>=' not supported between int and Settings`
    deep inside classify().
    """
    c = RegimeClassifier(confirmation_bars=5)
    assert isinstance(c.confirmation_bars, int)
    assert c.confirmation_bars == 5
    # Classify enough bars to exercise the `>= required` path with no errors.
    for _ in range(10):
        c.classify(_base_data())
