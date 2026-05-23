"""
base.py — core contracts every scanner detector depends on.

STABILITY: changes here ripple through every detector. `__contract_version__`
is a monotonic integer — bump it on any breaking change so downstream
callers can assert compatibility.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import Any, Protocol, runtime_checkable

__contract_version__: int = 1


# ---------------------------------------------------------------------------
# Anchors — reproducibility layer
# ---------------------------------------------------------------------------
# Guardrail #4 in the spec: every detection must be reproducible from its
# anchors. A reviewer pulling the OHLCV window at `as_of` and plotting the
# anchors should see exactly what the scanner saw. Anchors name pattern
# geometry (pole_start, flag_high, breakout_trigger, etc.).


@dataclass(frozen=True)
class Anchor:
    label: str            # e.g. "pole_start" | "flag_high" | "breakout_trigger"
    date:  date
    price: float          # price level at that date; detector docstring
                          # specifies which OHLC field it keyed on.


# ---------------------------------------------------------------------------
# Score components — every detector reports these in [0, 1]
# ---------------------------------------------------------------------------
# Detectors emit RAW signal strength. Weighting + grading happens in the
# scoring and grader layers. Detectors must NOT self-grade.


VALID_CATEGORIES: frozenset[str] = frozenset({
    "swing", "day", "premarket", "momentum",
    "earnings", "intelligence", "longterm", "reference",
})

# Livermore-style time horizons. Optional on a Detector — but when set,
# the API groups the catalog by horizon so the UI can show "Swing (days-
# weeks) | Day (hours-days) | Long (months-years)" tabs without having
# to re-categorize detectors.
VALID_TIME_HORIZONS: frozenset[str] = frozenset({
    "short",   # intraday → several days
    "medium",  # days → weeks
    "long",    # months → years
})


@dataclass(frozen=True)
class ScoreComponents:
    """
    Five canonical components (each in [0, 1]) plus an `extras` dict for
    category-specific signals. The scoring layer multiplies each component
    by a weight loaded from `config/weights.yaml`.

    `extras` keys are stable strings the scoring config knows about
    ("earnings_quality", "fundamental_quality", "rvol_multiple", ...).
    Unknown keys are IGNORED by the scorer so a detector emitting a new
    extra doesn't crash a running system — it just doesn't count until the
    weights config learns about it.
    """
    pattern_cleanliness: float
    volume_profile:      float
    trend_context:       float
    relative_strength:   float
    liquidity:           float
    extras:              dict[str, float] = field(default_factory=dict)

    def __post_init__(self) -> None:
        canonical = (
            ("pattern_cleanliness", self.pattern_cleanliness),
            ("volume_profile",      self.volume_profile),
            ("trend_context",       self.trend_context),
            ("relative_strength",   self.relative_strength),
            ("liquidity",           self.liquidity),
        )
        for name, v in canonical:
            if not (0.0 <= float(v) <= 1.0):
                raise ValueError(
                    f"ScoreComponents.{name}={v} is outside [0, 1]"
                )
        for k, v in self.extras.items():
            if not (0.0 <= float(v) <= 1.0):
                raise ValueError(
                    f"ScoreComponents.extras[{k!r}]={v} is outside [0, 1]"
                )


# ---------------------------------------------------------------------------
# Detection — the contract the runner and scoring layers consume
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Detection:
    """
    Emitted by a Detector when its pattern fires. Frozen because Detections
    flow through caches + get hashed for idempotency keys.

    `detection_id` is populated by the runner post-creation as
        f"{scanner_id}:{ticker}:{as_of.isoformat()}"
    Detectors leave it empty so they stay pure (no clock reads, no ID logic).

    IMPORTANT: do NOT put a score or grade on this dataclass. Scoring is a
    view computed by the scoring layer from `components`; grading is a view
    computed by the grader layer from scoring + the calibrated cutoffs.
    The same Detection can be graded differently under different calibration
    runs — keeping grade off the dataclass makes that explicit.
    """
    scanner_id:   str                    # "category.name", e.g. "swing.bull_flag"
    ticker:       str
    as_of:        date
    anchors:      tuple[Anchor, ...]
    components:   ScoreComponents
    metadata:     dict[str, Any] = field(default_factory=dict)
    detection_id: str = ""

    def __post_init__(self) -> None:
        if not self.scanner_id or "." not in self.scanner_id:
            raise ValueError(
                f"scanner_id must be 'category.name', got {self.scanner_id!r}"
            )
        category = self.scanner_id.split(".", 1)[0]
        if category not in VALID_CATEGORIES:
            raise ValueError(
                f"scanner_id category {category!r} not in {sorted(VALID_CATEGORIES)}"
            )
        if not self.anchors:
            raise ValueError("a Detection must have at least one anchor")
        if not self.ticker:
            raise ValueError("ticker is required")


# ---------------------------------------------------------------------------
# Detector protocol
# ---------------------------------------------------------------------------


@runtime_checkable
class Detector(Protocol):
    """
    Protocol every detector class satisfies. Detectors are stateless across
    `detect()` calls — any state goes through the `data` argument (which is
    populated by the runner from the declared `data_requirements`).

    Contract for `detect()`:
      - Must return None (not raise) when the pattern simply doesn't fire.
      - Must raise ValueError with an identifying message when the INPUT
        is malformed (empty OHLCV, missing column, etc.) — that's a bug.
      - Must be deterministic given identical inputs.
      - Must not mutate `data`.

    `time_horizon` is optional (defaults to "medium") and drives the
    Livermore-style horizon grouping in the catalog API. Values must be
    in VALID_TIME_HORIZONS if set.
    """
    scanner_id:        str              # unique "category.name"
    category:          str              # must be in VALID_CATEGORIES
    display_name:      str
    attribution:       str | None       # methodology author, or None
    data_requirements: tuple[str, ...]  # adapter keys (e.g. "ohlcv_daily")
    time_horizon:      str              # "short" | "medium" | "long"

    def detect(
        self,
        ticker: str,
        as_of: date,
        data: dict[str, Any],
    ) -> Detection | None: ...


# ---------------------------------------------------------------------------
# Errors surfaced by adapters/detectors — spec guardrail #7 bans silent stubs.
# ---------------------------------------------------------------------------


class DataNotAvailableError(RuntimeError):
    """
    Raised by a data adapter when a data source is degraded or unavailable.
    Runner translates this into HTTP 503 for API callers; detectors that see
    it from the adapter layer simply return None for that (ticker, as_of).

    Never catch-and-stub this with fake data.
    """


class DetectorError(RuntimeError):
    """Detector-level invariant violation (e.g. scoring math nonsense)."""
