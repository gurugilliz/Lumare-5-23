"""Unit tests for momentum.rs_new_high."""
from __future__ import annotations

from datetime import date, timedelta

import numpy as np
import pandas as pd

from backend.scanner.detectors.momentum.rs_new_high import RSNewHigh
from backend.scanner.tests.fixtures.synth import steady_uptrend


def _rs_df_new_high(n: int = 260, percentile: float = 85.0) -> pd.DataFrame:
    """RS line that hits a new 52-wk high on the final bar."""
    idx = pd.DatetimeIndex([pd.Timestamp(date(2023, 1, 2) + timedelta(days=i)) for i in range(n)], tz="UTC")
    base = np.linspace(1.0, 1.05, n - 5)
    tail = np.linspace(1.05, 1.25, 5)   # fresh pop to a new high
    rs = np.concatenate([base, tail])
    return pd.DataFrame({"rs": rs, "rs_percentile": percentile}, index=idx)


def _rs_df_flat(n: int = 260, percentile: float = 30.0) -> pd.DataFrame:
    idx = pd.DatetimeIndex([pd.Timestamp(date(2023, 1, 2) + timedelta(days=i)) for i in range(n)], tz="UTC")
    rng = np.random.default_rng(5)
    rs = 1.0 + rng.normal(0, 0.02, size=n)
    return pd.DataFrame({"rs": rs, "rs_percentile": percentile}, index=idx)


def test_rs_new_high_fires_when_rs_peaks_and_price_is_below_52w_high():
    det = RSNewHigh()
    # Price series: uptrend then pullback, so price is NOT at a new 52-wk high.
    n = 260
    rng = np.random.default_rng(4)
    base = 100.0
    closes = [base]
    for i in range(1, n - 20):
        closes.append(closes[-1] * (1 + rng.normal(0.003, 0.008)))
    # Pull price back 10% from peak for the last 20 bars
    peak = max(closes)
    target = peak * 0.90
    for i in range(20):
        frac = i / 19
        closes.append(peak - (peak - target) * frac)
    closes = np.array(closes)
    idx = pd.DatetimeIndex([pd.Timestamp(date(2023, 1, 2) + timedelta(days=i)) for i in range(len(closes))], tz="UTC")
    df = pd.DataFrame({
        "open":   closes * 0.998,
        "high":   closes * 1.005,
        "low":    closes * 0.995,
        "close":  closes,
        "volume": 2_000_000.0,
    }, index=idx)
    rs_df = _rs_df_new_high(n=len(closes))
    r = det.detect("TEST", date(2023, 12, 30),
                   {"ohlcv_daily": df, "relative_strength": rs_df})
    assert r is not None
    assert r.metadata["price_gap_to_52w_high_pct"] >= 3.0


def test_rs_new_high_no_fire_on_flat_rs():
    det = RSNewHigh()
    df = steady_uptrend()
    rs_df = _rs_df_flat(n=len(df))
    r = det.detect("TEST", date(2023, 12, 30),
                   {"ohlcv_daily": df, "relative_strength": rs_df})
    # Price IS at a new high (steady uptrend) and RS isn't → no fire.
    assert r is None


def test_rs_new_high_requires_rs_adapter():
    det = RSNewHigh()
    df = steady_uptrend()
    r = det.detect("TEST", date(2023, 12, 30), {"ohlcv_daily": df})
    assert r is None   # missing rs → no detection
