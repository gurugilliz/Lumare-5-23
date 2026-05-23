"""Pydantic schemas for the scanner API. No dataclass leakage."""
from __future__ import annotations

from datetime import date
from typing import Any, Optional

from pydantic import BaseModel, Field


class CatalogEntry(BaseModel):
    scanner_id:        str
    category:          str
    display_name:      str
    attribution:       Optional[str]
    data_requirements: list[str]


class CatalogResponse(BaseModel):
    contract_version: int
    scanners:         list[CatalogEntry]


class AnchorOut(BaseModel):
    label: str
    date:  date
    price: float


class ScoreComponentsOut(BaseModel):
    pattern_cleanliness: float
    volume_profile:      float
    trend_context:       float
    relative_strength:   float
    liquidity:           float
    extras:              dict[str, float] = Field(default_factory=dict)


class ContributionOut(BaseModel):
    """One row of the score breakdown — component × weight = contribution."""
    component:    str
    value:        float
    weight:       float
    contribution: float
    pct_of_total: float


class ExplanationOut(BaseModel):
    """
    Structured "why this score" attached to every detection. The UI
    renders this as a bar chart + top-3 drivers without a second call.
    """
    contributions: list[ContributionOut]
    top_drivers:   list[ContributionOut]
    unused_extras: list[str] = Field(default_factory=list)


class DetectionOut(BaseModel):
    detection_id: str
    scanner_id:   str
    ticker:       str
    as_of:        date
    score:        float
    grade:        str      # letter or "UNCALIBRATED"
    components:   ScoreComponentsOut
    anchors:      list[AnchorOut]
    metadata:     dict[str, Any] = Field(default_factory=dict)
    # Depth #3 — per-detection explainability. Always populated.
    explanation:  ExplanationOut


class RunResponse(BaseModel):
    scanner_id:        Optional[str]    # None on run-all
    universe:          str
    as_of:             date
    scanned_tickers:   int
    scanned_detectors: int
    detections:        list[DetectionOut]
    adapter_errors:    dict[str, list[str]] = Field(default_factory=dict)
    skipped_tickers:   list[str] = Field(default_factory=list)


class CalibrationReportOut(BaseModel):
    scanner_id:                     str
    sample_size:                    int
    date_range:                     list[str]
    forward_return_window_days:     int
    realized_forward_return_by_grade: dict[str, float]
    monotonicity_check:             str
    holdout_monotonicity:           Optional[str] = None
    thresholds:                     dict[str, float]
