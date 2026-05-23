"""Tests for the grader layer."""
from __future__ import annotations

import pytest

from backend.scanner.grader import (
    GRADE_ORDER, UNCALIBRATED, grade, _reload_for_tests, _GRADES_PATH,
)


def test_unknown_scanner_returns_uncalibrated():
    letter, report = grade("reference.not_yet_calibrated", 0.95)
    assert letter == UNCALIBRATED
    assert report is None


def test_score_out_of_range_raises():
    with pytest.raises(ValueError):
        grade("reference.price_above_200sma", 1.5)
    with pytest.raises(ValueError):
        grade("reference.price_above_200sma", -0.1)


def test_malformed_scanner_id_raises():
    with pytest.raises(ValueError):
        grade("no_category_prefix", 0.5)


def test_grade_ladder_is_monotonic_in_order():
    # Independent of config, GRADE_ORDER is a fixed constant.
    assert GRADE_ORDER == ("A+", "A", "B+", "B", "C", "D")


def test_grade_against_temporary_config(tmp_path, monkeypatch):
    """Write a synthetic grades.yaml and verify lookup logic."""
    tmp_yaml = tmp_path / "grades.yaml"
    tmp_yaml.write_text(
        "reference:\n"
        "  synthetic_scanner:\n"
        "    A+: 0.90\n"
        "    A:  0.80\n"
        "    B+: 0.65\n"
        "    B:  0.50\n"
        "    C:  0.30\n"
        "    forward_return_window_days: 10\n"
        "    calibration:\n"
        "      sample_size: 100\n"
        "      date_range: [\"2020-01-01\", \"2024-01-01\"]\n"
        "      realized_forward_return_by_grade:\n"
        "        A+: 0.08\n"
        "        A:  0.06\n"
        "        B+: 0.04\n"
        "        B:  0.02\n"
        "        C:  0.01\n"
        "      monotonicity_check: PASSED\n",
        encoding="utf-8",
    )
    # Redirect the grader to this temp file
    import backend.scanner.grader as grader_mod
    monkeypatch.setattr(grader_mod, "_GRADES_PATH", tmp_yaml)
    _reload_for_tests()

    # Score 0.95 → A+
    letter, report = grade("reference.synthetic_scanner", 0.95)
    assert letter == "A+"
    assert report is not None
    assert report.monotonicity_check == "PASSED"

    # Score 0.70 → B+
    letter, _ = grade("reference.synthetic_scanner", 0.70)
    assert letter == "B+"

    # Score 0.10 → D (below C threshold)
    letter, _ = grade("reference.synthetic_scanner", 0.10)
    assert letter == "D"

    _reload_for_tests()


def test_grader_rejects_non_monotonic_config(tmp_path, monkeypatch):
    tmp_yaml = tmp_path / "grades.yaml"
    tmp_yaml.write_text(
        "reference:\n"
        "  synth:\n"
        "    A+: 0.80\n"
        "    A:  0.90\n"   # out of order!
        "    B+: 0.60\n",
        encoding="utf-8",
    )
    import backend.scanner.grader as grader_mod
    monkeypatch.setattr(grader_mod, "_GRADES_PATH", tmp_yaml)
    _reload_for_tests()

    from backend.scanner.grader import GradesConfigError
    with pytest.raises(GradesConfigError):
        grade("reference.synth", 0.5)

    _reload_for_tests()
