"""
runner.py — orchestrates the universe × detectors × as_of pipeline.

Given a universe and a date, for each (ticker, detector) pair:
  1. Resolve every data_requirement through the adapter registry.
  2. Call `detector.detect(ticker, as_of, data)`.
  3. If it returns a Detection, compute its composite score + grade.
  4. Emit a ranked table.

Error handling policy:
  - DataNotAvailableError for a required adapter → detection skipped for
    that (ticker, scanner) pair, NOT fabricated. Error surfaces through
    `RunSummary.adapter_errors` so the API can return 503 when the entire
    run has no valid data.
  - Any other exception inside `detect()` or scoring is logged and the
    result for that (ticker, scanner) is dropped. These should never
    silently affect other tickers.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from typing import Optional

from loguru import logger

from backend.scanner.base import (
    Detection, Detector, DataNotAvailableError,
)
from backend.scanner.data_adapters.base import get as _get_adapter
from backend.scanner.grader import grade as _grade, UNCALIBRATED
from backend.scanner.registry import all_detectors, by_category, get as _get_detector
from backend.scanner.scoring import compute_score
from backend.scanner import universe as _universe

# Import the detectors and data adapters packages to force registration
# at module load. Ordering: adapters before detectors, so detectors that
# use them on init (none today, but future detectors may) can resolve.
from backend.scanner import data_adapters as _adapters_pkg  # noqa: F401
from backend.scanner.data_adapters import ohlcv as _a1            # noqa: F401
from backend.scanner.data_adapters import relative_strength as _a2  # noqa: F401
from backend.scanner.data_adapters import fundamentals as _a3    # noqa: F401
from backend.scanner.data_adapters import earnings_calendar as _a4  # noqa: F401
from backend.scanner.data_adapters import insider_filings as _a5  # noqa: F401
from backend.scanner import detectors as _detectors_pkg           # noqa: F401


@dataclass
class RunResult:
    detection:   Detection
    score:       float
    grade:       str                        # letter or UNCALIBRATED
    scanner_id:  str
    ticker:      str


@dataclass
class RunSummary:
    scanned_tickers:   int
    scanned_detectors: int
    detections:        list[RunResult] = field(default_factory=list)
    adapter_errors:    dict[str, list[str]] = field(
        default_factory=lambda: defaultdict(list)
    )
    skipped_tickers:   list[str] = field(default_factory=list)  # adapter-failed


# ---------------------------------------------------------------------------
# Data resolution — resolves every adapter key a detector declares
# ---------------------------------------------------------------------------

def _resolve_data(
    detector: Detector,
    ticker: str,
    as_of: date,
) -> Optional[dict[str, object]]:
    """
    Returns a dict keyed by data_requirements strings, or None if any
    required adapter raised DataNotAvailableError. Other exceptions
    propagate up so the runner can log them against (scanner, ticker).
    """
    data: dict[str, object] = {}
    for key in detector.data_requirements:
        adapter = _get_adapter(key)
        data[key] = adapter.fetch(ticker, as_of)   # may raise
    return data


# ---------------------------------------------------------------------------
# Runner entry points
# ---------------------------------------------------------------------------

def run_scanner(
    scanner_id: str,
    universe: str,
    as_of: date,
    min_grade: Optional[str] = None,
) -> RunSummary:
    """Run one detector across the universe."""
    detectors = [_get_detector(scanner_id)]
    return _run(detectors, universe, as_of, min_grade)


def run_all(
    universe: str,
    as_of: date,
    category: str = "all",
    min_grade: Optional[str] = None,
) -> RunSummary:
    """Run every registered detector (optionally filtered by category)."""
    detectors = by_category(category) if category != "all" else all_detectors()
    return _run(detectors, universe, as_of, min_grade)


# ---------------------------------------------------------------------------
# Core loop
# ---------------------------------------------------------------------------

def _run(
    detectors: list[Detector],
    universe: str,
    as_of: date,
    min_grade: Optional[str],
) -> RunSummary:
    tickers = _universe.resolve(universe)
    summary = RunSummary(
        scanned_tickers=len(tickers),
        scanned_detectors=len(detectors),
    )

    for ticker in tickers:
        any_success_for_ticker = False
        for detector in detectors:
            try:
                data = _resolve_data(detector, ticker, as_of)
            except DataNotAvailableError as exc:
                summary.adapter_errors[ticker].append(
                    f"{detector.scanner_id}: {exc}"
                )
                continue
            except Exception as exc:
                logger.debug(
                    "data resolution failed for {} / {}: {}",
                    ticker, detector.scanner_id, exc,
                )
                summary.adapter_errors[ticker].append(
                    f"{detector.scanner_id}: {type(exc).__name__}: {exc}"
                )
                continue

            try:
                det = detector.detect(ticker, as_of, data)
            except ValueError as exc:
                # Malformed input — detector contract violation by the adapter.
                logger.warning(
                    "detector {} raised ValueError for {}: {}",
                    detector.scanner_id, ticker, exc,
                )
                continue
            except Exception as exc:
                logger.warning(
                    "detector {} crashed on {}: {}",
                    detector.scanner_id, ticker, exc,
                )
                continue

            if det is None:
                any_success_for_ticker = True  # adapter worked, pattern didn't fire
                continue

            # Backfill detection_id (detectors leave it blank)
            if not det.detection_id:
                det = Detection(
                    scanner_id=det.scanner_id,
                    ticker=det.ticker,
                    as_of=det.as_of,
                    anchors=det.anchors,
                    components=det.components,
                    metadata=dict(det.metadata),
                    detection_id=f"{det.scanner_id}:{det.ticker}:{det.as_of.isoformat()}",
                )

            score = compute_score(det)
            letter, _report = _grade(det.scanner_id, score)

            if min_grade and letter not in (UNCALIBRATED,):
                from backend.scanner.grader import GRADE_ORDER
                try:
                    if GRADE_ORDER.index(letter) > GRADE_ORDER.index(min_grade):
                        any_success_for_ticker = True
                        continue
                except ValueError:
                    pass  # unknown min_grade → no filter

            summary.detections.append(RunResult(
                detection=det,
                score=round(score, 6),
                grade=letter,
                scanner_id=det.scanner_id,
                ticker=ticker,
            ))
            any_success_for_ticker = True

        if not any_success_for_ticker:
            summary.skipped_tickers.append(ticker)

    # Rank: highest score first, then ticker asc for stability.
    summary.detections.sort(key=lambda r: (-r.score, r.ticker, r.scanner_id))
    return summary
