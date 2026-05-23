"""
provenance.py — unified "where did this number come from?" primitive.

Every price-backed figure a user sees should be able to answer three
questions:

    1. Where did it come from?   (source identifier, e.g. "yfinance:1m")
    2. How old is it?            (fetched_at timestamp)
    3. Can I trust it right now? (is_stale flag with a documented threshold)

Before this module, those answers were scattered: OHLCV returned a bare
DataFrame, some dict adapters included ad-hoc ``{"source": ..., "as_of": ...}``
keys by convention, and the WebSocket price stream broadcast a single
message-level timestamp that said nothing about per-price age.

The :class:`DataEnvelope` dataclass makes provenance a first-class part
of the return shape. Adapters / endpoints can opt in incrementally by
wrapping their return value via :func:`wrap`. Unwrapped values still
work — callers that don't care about provenance are unaffected.

Staleness thresholds
--------------------
A data kind has an expected freshness window. Crossing that window means
the value is **stale** — not wrong, just not live. Consumers can still
use stale data, but they should render it with a warning.

    KIND                 THRESHOLD
    ----                 ---------
    intraday_price       60 seconds
    intraday_bar_1m      2 minutes
    intraday_bar_5m      10 minutes
    daily_bar            25 hours    (markets closed weekends)
    fundamentals         14 days     (quarterly refresh window)
    earnings_calendar    7 days
    default              10 minutes
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Generic, Optional, TypeVar


T = TypeVar("T")


class DataKind(str, Enum):
    """Known data kinds — each has its own staleness threshold."""
    INTRADAY_PRICE    = "intraday_price"
    INTRADAY_BAR_1M   = "intraday_bar_1m"
    INTRADAY_BAR_5M   = "intraday_bar_5m"
    DAILY_BAR         = "daily_bar"
    FUNDAMENTALS      = "fundamentals"
    EARNINGS_CALENDAR = "earnings_calendar"
    DEFAULT           = "default"


# Seconds — chosen conservatively. Tune per market context if needed.
STALENESS_THRESHOLD_SECONDS: dict[DataKind, float] = {
    DataKind.INTRADAY_PRICE:    60.0,
    DataKind.INTRADAY_BAR_1M:   120.0,
    DataKind.INTRADAY_BAR_5M:   600.0,
    DataKind.DAILY_BAR:         25 * 3600.0,
    DataKind.FUNDAMENTALS:      14 * 86400.0,
    DataKind.EARNINGS_CALENDAR: 7 * 86400.0,
    DataKind.DEFAULT:           600.0,
}


@dataclass(frozen=True)
class DataEnvelope(Generic[T]):
    """
    A value with provenance. Minimal overhead (dataclass, frozen),
    JSON-serializable via :meth:`as_dict`.

    The `value` field carries whatever the underlying fetcher returned —
    could be a scalar, a dict, a DataFrame, anything. Provenance fields
    describe that payload, not the wrapper.
    """
    value:      T
    source:     str              # e.g. "yfinance:1m", "kraken:ticker", "mock"
    fetched_at: datetime         # when we pulled it (always UTC)
    kind:       DataKind = DataKind.DEFAULT
    as_of:      Optional[datetime] = None       # data's nominal timestamp, if different from fetched_at
    metadata:   dict[str, Any] = field(default_factory=dict)

    def age_seconds(self, now: Optional[datetime] = None) -> float:
        """Seconds since fetched_at. Based on ``now`` or wall clock."""
        ref = now or datetime.now(timezone.utc)
        if ref.tzinfo is None:
            ref = ref.replace(tzinfo=timezone.utc)
        fetched = self.fetched_at
        if fetched.tzinfo is None:
            fetched = fetched.replace(tzinfo=timezone.utc)
        return max(0.0, (ref - fetched).total_seconds())

    def is_stale(self, now: Optional[datetime] = None) -> bool:
        """True if age exceeds this kind's staleness threshold."""
        threshold = STALENESS_THRESHOLD_SECONDS.get(
            self.kind, STALENESS_THRESHOLD_SECONDS[DataKind.DEFAULT]
        )
        return self.age_seconds(now) > threshold

    def as_dict(self) -> dict[str, Any]:
        """
        JSON-serializable view. The ``value`` field is passed through
        unchanged — caller is responsible for ensuring it serializes
        (e.g. call ``.to_dict()`` on DataFrames before wrapping).
        """
        return {
            "value":      self.value,
            "source":     self.source,
            "fetched_at": self.fetched_at.isoformat(),
            "kind":       self.kind.value,
            "as_of":      self.as_of.isoformat() if self.as_of else None,
            "is_stale":   self.is_stale(),
            "age_seconds": round(self.age_seconds(), 2),
            "metadata":   dict(self.metadata),
        }


# ---------------------------------------------------------------------------
# Convenience wrappers
# ---------------------------------------------------------------------------

def wrap(
    value:      T,
    *,
    source:     str,
    kind:       DataKind = DataKind.DEFAULT,
    as_of:      Optional[datetime] = None,
    metadata:   Optional[dict[str, Any]] = None,
    fetched_at: Optional[datetime] = None,
) -> DataEnvelope[T]:
    """
    Wrap a freshly-fetched value. ``fetched_at`` defaults to now-UTC.

    Use at the site of the fetch itself — not deeper down the call chain —
    so the timestamp reflects when the external call completed, not when
    a consumer got around to looking at the result.
    """
    return DataEnvelope(
        value      = value,
        source     = source,
        fetched_at = fetched_at or datetime.now(timezone.utc),
        kind       = kind,
        as_of      = as_of,
        metadata   = metadata or {},
    )


def unwrap(obj: Any) -> Any:
    """
    Return the inner value from a :class:`DataEnvelope`, or the object
    itself if it's not wrapped. Useful for gradually introducing
    envelopes — callers that don't care about provenance stay unchanged.
    """
    if isinstance(obj, DataEnvelope):
        return obj.value
    return obj
