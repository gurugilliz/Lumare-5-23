"""
Test the trivial reference detector against a hand-crafted OHLCV fixture.

Per the spec's working-style rule: "Hand-crafted fixtures, not synthetic
data" — ideally from real historical bars. For the reference detector we
use a minimal deterministic uptrend fixture because the detector's whole
purpose is simple-and-reproducible (price > 200 SMA). Real-data fixtures
live under tests/fixtures/ohlcv/ for real detectors (v1+).
"""
from __future__ import annotations

from datetime import date, timedelta

import numpy as np
import pandas as pd
import pytest

from backend.scanner.detectors.reference.price_above_200sma import PriceAbove200Sma


def _uptrend_df(n: int = 260, start_price: float = 100.0, drift_per_bar: float = 0.003) -> pd.DataFrame:
    """Deterministic uptrend: close drifts +drift_per_bar per bar."""
    dates = [pd.Timestamp(date(2023, 1, 1)) + timedelta(days=i) for i in range(n)]
    close = np.array([start_price * (1 + drift_per_bar) ** i for i in range(n)])
    return pd.DataFrame({
        "open":   close * 0.998,
        "high":   close * 1.004,
        "low":    close * 0.996,
        "close":  close,
        "volume": 1_000_000.0,
    }, index=pd.DatetimeIndex(dates, tz="UTC"))


def _downtrend_df(n: int = 260) -> pd.DataFrame:
    return _uptrend_df(n=n, drift_per_bar=-0.003, start_price=200.0)


def test_reference_detector_fires_on_uptrend():
    det = PriceAbove200Sma()
    df = _uptrend_df()
    result = det.detect("TEST", date(2024, 1, 2), {"ohlcv_daily": df})
    assert result is not None
    assert result.scanner_id == "reference.price_above_200sma"
    assert result.ticker == "TEST"
    # Components in unit bounds
    for name in ("pattern_cleanliness", "volume_profile", "trend_context",
                 "relative_strength", "liquidity"):
        v = getattr(result.components, name)
        assert 0.0 <= v <= 1.0, f"{name}={v} out of bounds"
    # Anchors exist
    assert len(result.anchors) >= 2
    labels = {a.label for a in result.anchors}
    assert "last_close" in labels and "sma200" in labels


def test_reference_detector_no_fire_on_downtrend():
    det = PriceAbove200Sma()
    df = _downtrend_df()
    result = det.detect("TEST", date(2024, 1, 2), {"ohlcv_daily": df})
    assert result is None


def test_reference_detector_returns_none_on_insufficient_bars():
    det = PriceAbove200Sma()
    df = _uptrend_df(n=100)   # < 205 required
    result = det.detect("TEST", date(2024, 1, 2), {"ohlcv_daily": df})
    assert result is None


def test_reference_detector_rejects_empty_input():
    det = PriceAbove200Sma()
    with pytest.raises(ValueError):
        det.detect("TEST", date(2024, 1, 2), {"ohlcv_daily": pd.DataFrame()})


def test_reference_detector_pure_does_not_mutate_input():
    det = PriceAbove200Sma()
    df = _uptrend_df()
    before_cols = list(df.columns)
    before_rows = len(df)
    _ = det.detect("TEST", date(2024, 1, 2), {"ohlcv_daily": df})
    assert list(df.columns) == before_cols
    assert len(df) == before_rows
