"""Unit tests for day.rvol."""
from __future__ import annotations

from datetime import date

import pandas as pd
import pytest

from backend.scanner.detectors.day.rvol import RVOL
from backend.scanner.tests.fixtures.synth import rvol_spike, steady_uptrend, flat_low_vol


def test_rvol_fires_on_volume_spike_with_strong_close():
    det = RVOL()
    df = rvol_spike()
    r = det.detect("TEST", date(2023, 3, 1), {"ohlcv_daily": df})
    assert r is not None
    assert r.metadata["rvol"] >= 2.0
    assert r.metadata["close_in_range_pct"] >= 60.0


def test_rvol_no_fire_on_normal_volume():
    det = RVOL()
    df = steady_uptrend(n=120)
    r = det.detect("TEST", date(2023, 3, 1), {"ohlcv_daily": df})
    assert r is None


def test_rvol_no_fire_on_illiquid_ticker():
    det = RVOL()
    df = flat_low_vol()
    r = det.detect("TEST", date(2023, 3, 1), {"ohlcv_daily": df})
    assert r is None


def test_rvol_rejects_empty_input():
    det = RVOL()
    with pytest.raises(ValueError):
        det.detect("TEST", date(2023, 3, 1), {"ohlcv_daily": pd.DataFrame()})
