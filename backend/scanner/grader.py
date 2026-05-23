"""
grader.py — composite score → letter grade.

Thresholds live in config/grades.yaml, which is written by calibrate.py and
must not be hand-edited. The file layout is:

    swing:
      bull_flag:
        A+: 0.92
        A:  0.80
        B+: 0.68
        B:  0.55
        C:  0.40
        # below 0.40 → D
        forward_return_window_days: 10
        calibration:
          sample_size: 4217
          date_range: ["2019-01-01", "2024-12-31"]
          realized_forward_return_by_grade:
            A+: 0.087
            A:  0.061
            B+: 0.042
            B:  0.028
            C:  0.011
            D:  -0.004
          monotonicity_check: PASSED

Grades are ordered A+ > A > B+ > B > C > D. If a scanner has no calibration
entry, `grade()` returns ("UNCALIBRATED", None) — the runner surfaces this
to the UI rather than making up a grade.
"""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Optional

import yaml
from loguru import logger


_CONFIG_DIR = Path(__file__).resolve().parent / "config"
_GRADES_PATH = _CONFIG_DIR / "grades.yaml"

# Canonical ordering — higher letters require higher scores.
GRADE_ORDER: tuple[str, ...] = ("A+", "A", "B+", "B", "C", "D")
UNCALIBRATED = "UNCALIBRATED"


class GradesConfigError(ValueError):
    """Raised when config/grades.yaml is malformed."""


@dataclass(frozen=True)
class CalibrationReport:
    scanner_id:                   str
    sample_size:                  int
    date_range:                   tuple[str, str]
    forward_return_window_days:   int
    realized_forward_return_by_grade: dict[str, float]
    monotonicity_check:           str   # "PASSED" | "FAILED"
    thresholds:                   dict[str, float]   # grade → min score
    holdout_monotonicity:         Optional[str] = None


@lru_cache(maxsize=1)
def _load_grades() -> dict[str, dict[str, dict]]:
    """
    Returns {category: {scanner_name: entry}} where each entry has the
    thresholds + the calibration report. Missing file = empty dict (nothing
    calibrated yet).
    """
    if not _GRADES_PATH.exists():
        logger.info(
            "grader: {} does not exist — all detectors UNCALIBRATED until "
            "calibrate.py runs", _GRADES_PATH,
        )
        return {}

    with _GRADES_PATH.open("r", encoding="utf-8") as f:
        raw = yaml.safe_load(f) or {}

    if not isinstance(raw, dict):
        raise GradesConfigError("grades.yaml top level must be a mapping")

    normalized: dict[str, dict[str, dict]] = {}
    for category, scanners in raw.items():
        if not isinstance(scanners, dict):
            raise GradesConfigError(
                f"grades.yaml[{category}] must be a mapping of scanner_name → entry"
            )
        normalized[category] = {}
        for name, entry in scanners.items():
            if not isinstance(entry, dict):
                raise GradesConfigError(
                    f"grades.yaml[{category}.{name}] must be a mapping"
                )
            # Strict monotonicity check on the threshold ladder
            thresholds = {g: float(entry[g]) for g in GRADE_ORDER if g in entry}
            prev: Optional[float] = None
            for g in GRADE_ORDER:
                if g not in thresholds:
                    continue
                t = thresholds[g]
                if prev is not None and t > prev:
                    raise GradesConfigError(
                        f"grades.yaml[{category}.{name}] non-monotonic ladder: "
                        f"{g}={t} > previous={prev}"
                    )
                prev = t
            entry["_thresholds"] = thresholds
            normalized[category][name] = entry

    return normalized


def grade(scanner_id: str, score: float) -> tuple[str, Optional[CalibrationReport]]:
    """
    Map a composite score to a letter grade using the calibrated thresholds.

    Returns (grade, report). `grade` is UNCALIBRATED when no calibration
    entry exists — callers must surface that state verbatim to the UI
    rather than substituting a default.

    Guardrail: score outside [0, 1] raises. The grader never silently
    clamps suspect data.
    """
    if not (0.0 <= score <= 1.0):
        raise ValueError(f"score {score} outside [0, 1]")

    if "." not in scanner_id:
        raise ValueError(f"scanner_id must be 'category.name', got {scanner_id!r}")
    category, name = scanner_id.split(".", 1)

    grades = _load_grades()
    cat_block = grades.get(category)
    if not cat_block or name not in cat_block:
        return (UNCALIBRATED, None)

    entry = cat_block[name]
    thresholds: dict[str, float] = entry["_thresholds"]

    letter = "D"
    for g in GRADE_ORDER:
        if g in thresholds and score >= thresholds[g]:
            letter = g
            break

    calib = entry.get("calibration", {})
    report = CalibrationReport(
        scanner_id=scanner_id,
        sample_size=int(calib.get("sample_size", 0)),
        date_range=tuple(calib.get("date_range", ("", ""))),  # type: ignore
        forward_return_window_days=int(entry.get("forward_return_window_days", 0)),
        realized_forward_return_by_grade=dict(
            calib.get("realized_forward_return_by_grade", {})
        ),
        monotonicity_check=str(calib.get("monotonicity_check", "UNKNOWN")),
        thresholds=dict(thresholds),
        holdout_monotonicity=calib.get("holdout_monotonicity"),
    )
    return (letter, report)


def calibration_report(scanner_id: str) -> Optional[CalibrationReport]:
    """Return just the calibration report for a scanner, or None."""
    _grade, report = grade(scanner_id, 0.5)  # score arg doesn't matter here
    return report


def _reload_for_tests() -> None:
    _load_grades.cache_clear()
