"""Unit tests for swing.vcp."""
from __future__ import annotations

from datetime import date

import pandas as pd
import pytest

from backend.scanner.detectors.swing.vcp import VCP
from backend.scanner.tests.fixtures.synth import vcp_setup, steady_uptrend


def test_vcp_fires_on_canonical_setup():
    det = VCP()
    df = vcp_setup()
    r = det.detect("TEST", date(2023, 12, 15), {"ohlcv_daily": df})
    assert r is not None, "VCP should fire on its prototype"
    assert r.metadata["contractions"] >= 3
    labels = {a.label for a in r.anchors}
    assert {"base_start", "base_high", "pivot"} <= labels
    # Metadata sanity
    assert r.metadata["last_pullback_pct"] <= 10.0
    assert r.metadata["pivot_proximity_pct"] <= 5.0


def test_vcp_no_fire_on_pure_uptrend_no_base():
    det = VCP()
    df = steady_uptrend()
    r = det.detect("TEST", date(2023, 12, 15), {"ohlcv_daily": df})
    assert r is None


def test_vcp_rejects_empty_input():
    det = VCP()
    with pytest.raises(ValueError):
        det.detect("TEST", date(2023, 12, 15), {"ohlcv_daily": pd.DataFrame()})


def test_vcp_components_in_unit_interval():
    det = VCP()
    df = vcp_setup()
    r = det.detect("TEST", date(2023, 12, 15), {"ohlcv_daily": df})
    assert r is not None
    for name in ("pattern_cleanliness", "volume_profile", "trend_context",
                 "relative_strength", "liquidity"):
        v = getattr(r.components, name)
        assert 0.0 <= v <= 1.0
