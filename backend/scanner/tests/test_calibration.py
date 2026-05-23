"""
Tests for the calibration pipeline — especially the monotonicity guard.

We don't run the real sweep here (that's in the live smoke test); we
unit-test the math on synthetic detection tables.
"""
from __future__ import annotations

import pandas as pd
import pytest

from backend.scanner.calibrate import (
    CalibrationFailed, _assign_grades, _check_monotonic,
    _forward_return_by_grade, _DEFAULT_PERCENTILES,
)


def test_check_monotonic_strict_decreasing():
    assert _check_monotonic({"A+": 0.08, "A": 0.06, "B+": 0.04, "B": 0.02, "C": 0.01, "D": -0.01})


def test_check_monotonic_rejects_equal():
    # Strict monotonicity — ties count as non-monotonic.
    assert not _check_monotonic({"A+": 0.05, "A": 0.05, "B+": 0.04})


def test_check_monotonic_rejects_inversion():
    assert not _check_monotonic({"A+": 0.02, "A": 0.05, "B+": 0.03})


def test_check_monotonic_requires_three_grades():
    # Two grades is too few to call monotonic — always False.
    assert not _check_monotonic({"A+": 0.08, "A": 0.06})


def test_assign_grades_monotonic_cutoffs():
    scores = pd.Series([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0])
    labels, cutoffs = _assign_grades(scores, _DEFAULT_PERCENTILES)
    # Cutoffs must be strictly non-increasing (higher grade → higher cutoff)
    ordered = ["A+", "A", "B+", "B", "C"]
    values = [cutoffs[g] for g in ordered if g in cutoffs]
    assert all(values[i] >= values[i + 1] for i in range(len(values) - 1))


def test_forward_return_by_grade_rejects_non_monotonic():
    """
    Construct a detection table where the correlation between score and
    forward_return is inverted. `_check_monotonic` must flag it.
    """
    df = pd.DataFrame([
        {"score": 0.95, "forward_return": -0.02},   # top scores LOSE money
        {"score": 0.90, "forward_return": -0.01},
        {"score": 0.70, "forward_return":  0.00},
        {"score": 0.50, "forward_return":  0.03},   # bottom scores WIN
        {"score": 0.30, "forward_return":  0.05},
    ] * 20)  # 100 rows so percentiles are well-defined
    means, _counts, _cuts = _forward_return_by_grade(df, _DEFAULT_PERCENTILES)
    assert not _check_monotonic(means), "should have detected inversion"


def test_forward_return_by_grade_accepts_monotonic():
    df = pd.DataFrame([
        {"score": 0.95, "forward_return": 0.08},
        {"score": 0.90, "forward_return": 0.07},
        {"score": 0.70, "forward_return": 0.04},
        {"score": 0.50, "forward_return": 0.02},
        {"score": 0.30, "forward_return": 0.01},
        {"score": 0.10, "forward_return": -0.01},
    ] * 20)
    means, _, _ = _forward_return_by_grade(df, _DEFAULT_PERCENTILES)
    assert _check_monotonic(means), f"expected monotonic, got {means}"
