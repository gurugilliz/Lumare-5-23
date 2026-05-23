"""Unit tests for swing.bull_flag."""
from __future__ import annotations

from datetime import date

import pandas as pd
import pytest

from backend.scanner.detectors.swing.bull_flag import BullFlag
from backend.scanner.tests.fixtures.synth import (
    bull_flag_setup, steady_uptrend, flat_low_vol,
)


def test_bull_flag_fires_on_canonical_setup():
    det = BullFlag()
    df = bull_flag_setup()
    r = det.detect("TEST", date(2023, 6, 1), {"ohlcv_daily": df})
    assert r is not None, "bull flag should fire on its own prototype"
    assert r.scanner_id == "swing.bull_flag"
    # Anchor set present
    labels = {a.label for a in r.anchors}
    assert {"pole_start", "pole_peak", "flag_low", "flag_high", "breakout_trigger"} <= labels
    # Metadata plausible
    assert r.metadata["pole_advance_pct"] >= 15.0
    assert 3 <= r.metadata["flag_bars"] <= 15
    assert r.metadata["breakout_volume_mult"] >= 1.5


def test_bull_flag_no_fire_on_steady_uptrend_no_flag():
    det = BullFlag()
    df = steady_uptrend()
    r = det.detect("TEST", date(2023, 6, 1), {"ohlcv_daily": df})
    # A pure uptrend with no consolidation has no flag — detector returns None.
    # (If this ever fires, check the flag-tightness logic.)
    assert r is None


def test_bull_flag_no_fire_on_dead_ticker():
    det = BullFlag()
    df = flat_low_vol()
    r = det.detect("TEST", date(2023, 6, 1), {"ohlcv_daily": df})
    assert r is None


def test_bull_flag_rejects_empty_input():
    det = BullFlag()
    with pytest.raises(ValueError):
        det.detect("TEST", date(2023, 6, 1), {"ohlcv_daily": pd.DataFrame()})


def test_bull_flag_components_in_unit_interval():
    det = BullFlag()
    df = bull_flag_setup()
    r = det.detect("TEST", date(2023, 6, 1), {"ohlcv_daily": df})
    assert r is not None
    for name in ("pattern_cleanliness", "volume_profile", "trend_context",
                 "relative_strength", "liquidity"):
        v = getattr(r.components, name)
        assert 0.0 <= v <= 1.0
