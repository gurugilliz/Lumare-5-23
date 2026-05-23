"""Unit tests for momentum.can_slim."""
from __future__ import annotations

from datetime import date, timedelta

import numpy as np
import pandas as pd

from backend.scanner.detectors.momentum.can_slim import CanSlim
from backend.scanner.tests.fixtures.synth import steady_uptrend


def _rs_df(percentile: float = 92.0, n: int = 260) -> pd.DataFrame:
    idx = pd.DatetimeIndex([pd.Timestamp(date(2023, 1, 2) + timedelta(days=i)) for i in range(n)], tz="UTC")
    rs = np.linspace(1.0, 1.2, n)
    return pd.DataFrame({"rs": rs, "rs_percentile": percentile}, index=idx)


def test_can_slim_fires_with_all_gates_hit():
    det = CanSlim()
    df = steady_uptrend()
    fund = {
        "eps_growth_qoq":    0.38,   # C gate: 38% QoQ growth
        "eps_growth_annual": 0.45,   # A: 45% annual growth
        "roe":               0.22,
        "sector":            "Technology",
        "industry":          "Software",
    }
    rs = _rs_df(percentile=92.0, n=len(df))
    r = det.detect("TEST", date(2023, 12, 30),
                   {"ohlcv_daily": df, "fundamentals": fund, "relative_strength": rs})
    assert r is not None
    assert r.metadata["eps_growth_qoq"] == 38.0
    assert r.metadata["rs_percentile"] >= 80.0


def test_can_slim_rejects_weak_earnings_growth():
    det = CanSlim()
    df = steady_uptrend()
    fund = {"eps_growth_qoq": 0.05}   # fails C gate
    rs = _rs_df(percentile=92.0, n=len(df))
    r = det.detect("TEST", date(2023, 12, 30),
                   {"ohlcv_daily": df, "fundamentals": fund, "relative_strength": rs})
    assert r is None


def test_can_slim_rejects_weak_rs():
    det = CanSlim()
    df = steady_uptrend()
    fund = {"eps_growth_qoq": 0.40, "eps_growth_annual": 0.50}
    rs = _rs_df(percentile=60.0, n=len(df))   # fails L gate
    r = det.detect("TEST", date(2023, 12, 30),
                   {"ohlcv_daily": df, "fundamentals": fund, "relative_strength": rs})
    assert r is None


def test_can_slim_rejects_missing_eps_data():
    det = CanSlim()
    df = steady_uptrend()
    fund = {}  # no EPS data
    rs = _rs_df(percentile=92.0, n=len(df))
    r = det.detect("TEST", date(2023, 12, 30),
                   {"ohlcv_daily": df, "fundamentals": fund, "relative_strength": rs})
    assert r is None
