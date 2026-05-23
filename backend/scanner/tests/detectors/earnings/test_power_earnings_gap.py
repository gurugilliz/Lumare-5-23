"""Unit tests for earnings.power_earnings_gap."""
from __future__ import annotations

from datetime import date, timedelta

import numpy as np
import pandas as pd

from backend.scanner.detectors.earnings.power_earnings_gap import PowerEarningsGap


def _build_df(gap_pct: float = 0.12, close_in_range: float = 0.85,
              vol_mult: float = 3.0, n: int = 100,
              earnings_offset_from_end: int = 1) -> tuple[pd.DataFrame, str]:
    """
    Build a synthetic daily OHLCV where the bar `earnings_offset_from_end`
    from the end has a gap of `gap_pct`, closes in the top of the day's
    range, on volume `vol_mult`× the 20-day average.
    Returns (df, earnings_date_iso).
    """
    rng = np.random.default_rng(13)
    base = 100.0
    closes = []
    opens = []
    highs = []
    lows = []
    vols = []
    price = base
    for i in range(n):
        # Mild uptrend days with low volume
        price *= (1 + rng.normal(0.0015, 0.006))
        o = price * (1 + rng.normal(0, 0.002))
        h = max(o, price) * (1 + abs(rng.normal(0, 0.004)))
        lo = min(o, price) * (1 - abs(rng.normal(0, 0.004)))
        closes.append(price)
        opens.append(o); highs.append(h); lows.append(lo)
        vols.append(rng.normal(1_500_000, 200_000))
    # Inject an earnings bar
    er_idx = n - 1 - earnings_offset_from_end
    prior_close = closes[er_idx - 1]
    new_open = prior_close * (1 + gap_pct)
    new_high = new_open * 1.04
    new_low = prior_close * 1.01  # low should still be above prior close for a real gap up
    new_close = new_low + (new_high - new_low) * close_in_range
    opens[er_idx] = new_open
    highs[er_idx] = new_high
    lows[er_idx] = new_low
    closes[er_idx] = new_close
    vols[er_idx] = float(np.mean(vols[max(0, er_idx - 20):er_idx])) * vol_mult
    # Adjust bars AFTER the earnings bar so they start from new_close
    for j in range(er_idx + 1, n):
        drift = 1 + rng.normal(0.001, 0.005)
        closes[j] = closes[j - 1] * drift
        opens[j]  = closes[j] * (1 + rng.normal(0, 0.002))
        highs[j]  = max(opens[j], closes[j]) * (1 + abs(rng.normal(0, 0.004)))
        lows[j]   = min(opens[j], closes[j]) * (1 - abs(rng.normal(0, 0.004)))
    idx = pd.DatetimeIndex([pd.Timestamp(date(2023, 1, 2) + timedelta(days=i)) for i in range(n)], tz="UTC")
    df = pd.DataFrame({"open": opens, "high": highs, "low": lows,
                       "close": closes, "volume": np.clip(vols, 100_000, None)}, index=idx)
    er_iso = df.index[er_idx].date().isoformat()
    return df, er_iso


def test_power_earnings_gap_fires_on_big_clean_gap():
    det = PowerEarningsGap()
    df, er_date = _build_df(gap_pct=0.15, close_in_range=0.90, vol_mult=3.5)
    cal = {"last_earnings_date": er_date, "last_surprise_pct": 12.0}
    r = det.detect("TEST", date(2023, 4, 20), {"ohlcv_daily": df, "earnings_calendar": cal})
    assert r is not None
    assert r.metadata["gap_pct"] >= 8.0
    assert r.metadata["close_in_range_pct"] >= 50.0
    assert r.metadata["volume_mult"] >= 2.0


def test_power_earnings_gap_no_fire_on_small_gap():
    det = PowerEarningsGap()
    df, er_date = _build_df(gap_pct=0.04, close_in_range=0.9, vol_mult=3.5)
    cal = {"last_earnings_date": er_date}
    r = det.detect("TEST", date(2023, 4, 20), {"ohlcv_daily": df, "earnings_calendar": cal})
    assert r is None


def test_power_earnings_gap_no_fire_on_weak_close():
    det = PowerEarningsGap()
    df, er_date = _build_df(gap_pct=0.15, close_in_range=0.25, vol_mult=3.5)
    cal = {"last_earnings_date": er_date}
    r = det.detect("TEST", date(2023, 4, 20), {"ohlcv_daily": df, "earnings_calendar": cal})
    assert r is None


def test_power_earnings_gap_no_fire_on_thin_volume():
    det = PowerEarningsGap()
    df, er_date = _build_df(gap_pct=0.15, close_in_range=0.9, vol_mult=1.2)
    cal = {"last_earnings_date": er_date}
    r = det.detect("TEST", date(2023, 4, 20), {"ohlcv_daily": df, "earnings_calendar": cal})
    assert r is None


def test_power_earnings_gap_no_fire_without_calendar():
    det = PowerEarningsGap()
    df, _ = _build_df(gap_pct=0.15, close_in_range=0.9, vol_mult=3.5)
    r = det.detect("TEST", date(2023, 4, 20), {"ohlcv_daily": df, "earnings_calendar": {}})
    assert r is None
