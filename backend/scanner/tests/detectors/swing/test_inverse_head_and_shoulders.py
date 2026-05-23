"""Unit tests for swing.inverse_head_and_shoulders."""
from __future__ import annotations

from datetime import date

import pandas as pd
import pytest

from backend.scanner.detectors.swing.inverse_head_and_shoulders import InverseHeadAndShoulders
from backend.scanner.tests.fixtures.synth import (
    inverse_head_and_shoulders_setup, head_and_shoulders_setup, steady_downtrend,
)


def test_inverse_hs_fires_on_canonical_setup():
    det = InverseHeadAndShoulders()
    df = inverse_head_and_shoulders_setup()
    r = det.detect("TEST", date(2024, 6, 1), {"ohlcv_daily": df})
    assert r is not None
    labels = {a.label for a in r.anchors}
    assert {"left_shoulder", "head", "right_shoulder", "peak_lsh", "peak_hrs",
            "neckline_break", "measured_target"} <= labels
    assert r.metadata["direction_hint"] == "bullish"
    assert r.metadata["asymmetry_pct"] <= 15.0


def test_inverse_hs_no_fire_on_pure_downtrend():
    det = InverseHeadAndShoulders()
    df = steady_downtrend()
    r = det.detect("TEST", date(2024, 6, 1), {"ohlcv_daily": df})
    assert r is None


def test_inverse_hs_no_fire_on_bearish_hs_pattern():
    det = InverseHeadAndShoulders()
    df = head_and_shoulders_setup()
    r = det.detect("TEST", date(2024, 6, 1), {"ohlcv_daily": df})
    assert r is None


def test_inverse_hs_rejects_empty_input():
    det = InverseHeadAndShoulders()
    with pytest.raises(ValueError):
        det.detect("TEST", date(2024, 6, 1), {"ohlcv_daily": pd.DataFrame()})
