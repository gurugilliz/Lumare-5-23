"""Unit tests for swing.head_and_shoulders."""
from __future__ import annotations

from datetime import date

import pandas as pd
import pytest

from backend.scanner.detectors.swing.head_and_shoulders import HeadAndShoulders
from backend.scanner.tests.fixtures.synth import (
    head_and_shoulders_setup, inverse_head_and_shoulders_setup, steady_uptrend, flat_low_vol,
)


def test_head_and_shoulders_fires_on_canonical_setup():
    det = HeadAndShoulders()
    df = head_and_shoulders_setup()
    r = det.detect("TEST", date(2024, 6, 1), {"ohlcv_daily": df})
    assert r is not None, "H&S should fire on its prototype"
    assert r.scanner_id == "swing.head_and_shoulders"
    labels = {a.label for a in r.anchors}
    assert {"left_shoulder", "head", "right_shoulder", "trough_lsh", "trough_hrs",
            "neckline_break", "measured_target"} <= labels
    assert r.metadata["direction_hint"] == "bearish"
    # Symmetry should be within ±15%
    assert r.metadata["asymmetry_pct"] <= 15.0


def test_head_and_shoulders_no_fire_on_pure_uptrend():
    det = HeadAndShoulders()
    df = steady_uptrend()
    r = det.detect("TEST", date(2024, 6, 1), {"ohlcv_daily": df})
    assert r is None


def test_head_and_shoulders_no_fire_on_inverse_pattern():
    # The bullish inverse pattern must NOT trigger the bearish detector.
    det = HeadAndShoulders()
    df = inverse_head_and_shoulders_setup()
    r = det.detect("TEST", date(2024, 6, 1), {"ohlcv_daily": df})
    assert r is None


def test_head_and_shoulders_no_fire_on_illiquid():
    det = HeadAndShoulders()
    df = flat_low_vol()
    r = det.detect("TEST", date(2024, 6, 1), {"ohlcv_daily": df})
    assert r is None


def test_head_and_shoulders_rejects_empty_input():
    det = HeadAndShoulders()
    with pytest.raises(ValueError):
        det.detect("TEST", date(2024, 6, 1), {"ohlcv_daily": pd.DataFrame()})
