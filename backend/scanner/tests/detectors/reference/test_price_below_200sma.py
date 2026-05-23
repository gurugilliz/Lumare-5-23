"""Unit tests for reference.price_below_200sma."""
from __future__ import annotations

from datetime import date

import pandas as pd
import pytest

from backend.scanner.detectors.reference.price_below_200sma import PriceBelow200Sma
from backend.scanner.tests.fixtures.synth import steady_downtrend, steady_uptrend


def test_below_200_fires_on_downtrend():
    det = PriceBelow200Sma()
    df = steady_downtrend()
    r = det.detect("TEST", date(2023, 12, 30), {"ohlcv_daily": df})
    assert r is not None
    assert r.metadata["direction_hint"] == "bearish"
    # Close must actually be below 200 SMA
    assert r.metadata["pct_below_200sma"] > 0
    labels = {a.label for a in r.anchors}
    assert {"last_close", "sma200"} <= labels


def test_below_200_no_fire_on_uptrend():
    det = PriceBelow200Sma()
    df = steady_uptrend()
    r = det.detect("TEST", date(2023, 12, 30), {"ohlcv_daily": df})
    assert r is None


def test_below_200_rejects_empty_input():
    det = PriceBelow200Sma()
    with pytest.raises(ValueError):
        det.detect("TEST", date(2023, 12, 30), {"ohlcv_daily": pd.DataFrame()})


def test_below_200_requires_enough_history():
    det = PriceBelow200Sma()
    df = steady_downtrend(n=100)   # less than 205
    r = det.detect("TEST", date(2023, 12, 30), {"ohlcv_daily": df})
    assert r is None
