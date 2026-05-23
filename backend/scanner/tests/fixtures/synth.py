"""
Deterministic OHLCV generators for unit tests.

Note: the spec prefers real historical fixtures committed as CSV ("hand-crafted
fixtures, not synthetic data"). That remains the gold standard. We also use
DETERMINISTIC synthetic patterns for detector unit tests where we want to
assert exact geometry-matching behavior. Synthetic fixtures are NEVER used for
calibration — only for unit tests that verify "detector fires on the prototype
of its own pattern" and the inverse.

When real-data fixtures are added, switch the corresponding unit tests to them
and keep the synthetic ones as a fast fallback.
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Optional

import numpy as np
import pandas as pd


def _date_index(n: int, start: date = date(2023, 1, 2)) -> pd.DatetimeIndex:
    days = [pd.Timestamp(start + timedelta(days=i)) for i in range(n)]
    return pd.DatetimeIndex(days, tz="UTC")


def steady_uptrend(n: int = 260, base: float = 100.0, drift: float = 0.003,
                   volume: float = 2_000_000.0) -> pd.DataFrame:
    rng = np.random.default_rng(42)
    close = np.array([base * (1 + drift) ** i for i in range(n)])
    noise = rng.normal(0.0, 0.002, size=n)
    close = close * (1 + noise)
    return _frame(close, volume=volume)


def bull_flag_setup(
    base: float = 100.0, pole_pct: float = 0.22,
    flag_bars: int = 6, breakout_volume_mult: float = 2.5,
) -> pd.DataFrame:
    """
    Deterministic bull flag where the LAST bar is the breakout trigger:
      - 60 base bars (slight uptrend)
      - 20 pole bars (+pole_pct advance)
      - `flag_bars` tight consolidation
      - 1 final breakout bar (close above flag_high, volume well above 1.5×
        the 50-day avg of the surrounding bars)
    """
    rng = np.random.default_rng(7)
    bars: list[float] = []
    vols: list[float] = []
    price = base
    for _ in range(60):
        price *= (1 + rng.normal(0.001, 0.005))
        bars.append(price)
        vols.append(float(rng.normal(1_500_000, 150_000)))
    pole_start = price
    pole_end = pole_start * (1 + pole_pct)
    for i in range(20):
        frac = (i + 1) / 20
        price = pole_start + (pole_end - pole_start) * frac + rng.normal(0, pole_start * 0.005)
        bars.append(price)
        vols.append(float(rng.normal(2_500_000, 300_000)))
    pole_high = max(bars[-20:])
    flag_bars = max(3, min(flag_bars, 15))
    flag_low = pole_high * 0.965
    for i in range(flag_bars):
        frac = i / max(1, flag_bars - 1)
        mid = pole_high - (pole_high - flag_low) * frac * 0.8
        price = mid + rng.normal(0, pole_high * 0.003)
        bars.append(price)
        vols.append(float(rng.normal(900_000, 100_000)))
    flag_high = max(bars[-flag_bars:])
    # Breakout bar — LAST bar of the frame
    breakout_price = flag_high * 1.02
    bars.append(breakout_price)
    # Force the trigger volume well above 1.5× of the trailing 50-day avg
    # (which was ~1.5M in the base bars).
    vols.append(1_500_000.0 * breakout_volume_mult)
    arr = np.array(bars)
    vol_arr = np.clip(np.array(vols), 100_000, None)
    return _frame(arr, volume=None, volumes_override=vol_arr)


def vcp_setup(n: int = 260, base: float = 100.0) -> pd.DataFrame:
    """
    A synthetic VCP:
      - 100 bars of uptrend to establish SMAs.
      - ~120 bars of a base with THREE strictly tightening contractions.
      - last bar close near the base high.
    """
    rng = np.random.default_rng(3)
    # 1) Uptrend bars — get well above the 200 SMA
    bars = []
    vols = []
    price = base
    for i in range(140):
        price *= (1 + rng.normal(0.0025, 0.006))
        bars.append(price)
        vols.append(rng.normal(1_800_000, 200_000))
    base_anchor = price
    # 2) VCP base with tightening pullbacks, each peak reclaims prior peak
    # Contraction widths: 15% -> 8% -> 4%
    widths = [0.15, 0.08, 0.04]
    mean_vols = [1_500_000, 1_100_000, 800_000]
    for w, v_mean in zip(widths, mean_vols):
        peak = base_anchor * (1 + 0.02)   # march up slowly
        base_anchor = peak
        for i in range(20):
            if i < 10:
                # Drift down to trough
                t_frac = i / 9
                price = peak * (1 - w * t_frac) + rng.normal(0, peak * 0.002)
            else:
                # Recover up to near-peak
                r_frac = (i - 10) / 9
                price = peak * (1 - w) + peak * w * r_frac + rng.normal(0, peak * 0.002)
            bars.append(price)
            vols.append(rng.normal(v_mean, v_mean * 0.12))
    # 3) Final bar near base_anchor (within pivot proximity)
    final_close = base_anchor * 0.997
    bars.append(final_close)
    vols.append(rng.normal(1_000_000, 100_000))
    # Pad to n if short
    while len(bars) < n:
        price = bars[-1] * (1 + rng.normal(0.0, 0.005))
        bars.append(price)
        vols.append(rng.normal(1_200_000, 150_000))
    arr = np.array(bars[:n])
    vol_arr = np.clip(np.array(vols[:n]), 100_000, None)
    return _frame(arr, volume=None, volumes_override=vol_arr)


def rvol_spike(n: int = 60) -> pd.DataFrame:
    """Normal trend then a last bar with 3x avg volume closing strong."""
    rng = np.random.default_rng(9)
    base = 100.0
    bars = []
    vols = []
    price = base
    for i in range(n - 1):
        price *= (1 + rng.normal(0.0015, 0.007))
        bars.append(price)
        vols.append(rng.normal(1_500_000, 150_000))
    # Last bar — strong close + 3x volume
    price_up = price * 1.03
    bars.append(price_up)
    vols.append(rng.normal(4_500_000, 200_000))
    arr = np.array(bars)
    vol_arr = np.clip(np.array(vols), 100_000, None)
    return _frame(arr, volume=None, volumes_override=vol_arr, wide_range=True)


def head_and_shoulders_setup(
    base: float = 100.0,
    ls_height: float = 0.18,     # LS peak +18% above neckline
    head_height: float = 0.28,   # head peak +28% above neckline
    rs_height: float = 0.19,     # RS peak +19% (within symmetry tolerance)
    neckline: float = 110.0,     # neckline baseline (approx)
) -> pd.DataFrame:
    """
    Deterministic H&S top. The last bar is the neckline-break (close below
    neckline on elevated volume). Preceded by an uptrend so the "was
    prior uptrend" trend context fires.
    """
    rng = np.random.default_rng(21)
    bars: list[float] = []
    vols: list[float] = []
    # Uptrend to build the 200 SMA context (~100 bars rising)
    price = base * 0.50
    for _ in range(210):
        price *= (1 + rng.normal(0.004, 0.008))
        bars.append(price)
        vols.append(float(rng.normal(1_500_000, 150_000)))

    neck = neckline * 1.0  # keep semantic
    # Left shoulder rally + pullback to neckline
    for i in range(12):   # 6 bars up
        bars.append(neck + (neck * ls_height) * (i / 11))
        vols.append(float(rng.normal(1_800_000, 200_000)))
    for i in range(12):   # 6 bars back down to neckline
        bars.append(neck + (neck * ls_height) * ((11 - i) / 11))
        vols.append(float(rng.normal(1_500_000, 180_000)))
    # Head rally + pullback — HIGHER peak, LOWER volume than LS
    for i in range(12):
        bars.append(neck + (neck * head_height) * (i / 11))
        vols.append(float(rng.normal(1_400_000, 150_000)))
    for i in range(12):
        bars.append(neck + (neck * head_height) * ((11 - i) / 11))
        vols.append(float(rng.normal(1_200_000, 150_000)))
    # Right shoulder rally + pullback — similar height to LS, even lower volume
    for i in range(12):
        bars.append(neck + (neck * rs_height) * (i / 11))
        vols.append(float(rng.normal(1_100_000, 130_000)))
    for i in range(12):
        bars.append(neck + (neck * rs_height) * ((11 - i) / 11))
        vols.append(float(rng.normal(1_000_000, 130_000)))
    # Break below neckline on elevated volume — LAST bar
    bars.append(neck * 0.975)
    vols.append(float(rng.normal(3_500_000, 200_000)))

    arr = np.array(bars)
    vol_arr = np.clip(np.array(vols), 100_000, None)
    return _frame(arr, volume=None, volumes_override=vol_arr, wide_range=True)


def inverse_head_and_shoulders_setup(
    base: float = 100.0,
    ls_depth: float = 0.18,
    head_depth: float = 0.28,
    rs_depth: float = 0.19,
    neckline: float = 90.0,
) -> pd.DataFrame:
    """
    Deterministic inverse H&S bottom. Last bar breaks ABOVE neckline on
    elevated volume. Preceded by a downtrend (so the "was prior
    downtrend" trend context fires).
    """
    rng = np.random.default_rng(22)
    bars: list[float] = []
    vols: list[float] = []
    # Downtrend for 210 bars
    price = base * 2.0
    for _ in range(210):
        price *= (1 + rng.normal(-0.003, 0.008))
        bars.append(price)
        vols.append(float(rng.normal(1_500_000, 150_000)))

    neck = neckline * 1.0
    # Left shoulder selloff + recovery
    for i in range(12):
        bars.append(neck - (neck * ls_depth) * (i / 11))
        vols.append(float(rng.normal(1_800_000, 200_000)))
    for i in range(12):
        bars.append(neck - (neck * ls_depth) * ((11 - i) / 11))
        vols.append(float(rng.normal(1_500_000, 150_000)))
    # Head — deeper
    for i in range(12):
        bars.append(neck - (neck * head_depth) * (i / 11))
        vols.append(float(rng.normal(1_400_000, 150_000)))
    for i in range(12):
        bars.append(neck - (neck * head_depth) * ((11 - i) / 11))
        vols.append(float(rng.normal(1_200_000, 150_000)))
    # Right shoulder — similar depth to LS
    for i in range(12):
        bars.append(neck - (neck * rs_depth) * (i / 11))
        vols.append(float(rng.normal(1_300_000, 150_000)))
    for i in range(12):
        bars.append(neck - (neck * rs_depth) * ((11 - i) / 11))
        vols.append(float(rng.normal(1_500_000, 150_000)))
    # Break ABOVE neckline on elevated volume — LAST bar
    bars.append(neck * 1.025)
    vols.append(float(rng.normal(3_500_000, 200_000)))

    arr = np.array(bars)
    vol_arr = np.clip(np.array(vols), 100_000, None)
    return _frame(arr, volume=None, volumes_override=vol_arr, wide_range=True)


def steady_downtrend(n: int = 260, base: float = 200.0, drift: float = -0.003,
                     volume: float = 2_000_000.0) -> pd.DataFrame:
    """Mirror of steady_uptrend — below-200-SMA test fixture."""
    rng = np.random.default_rng(43)
    close = np.array([base * (1 + drift) ** i for i in range(n)])
    noise = rng.normal(0.0, 0.002, size=n)
    close = close * (1 + noise)
    return _frame(close, volume=volume)


def flat_low_vol(n: int = 120, base: float = 100.0) -> pd.DataFrame:
    rng = np.random.default_rng(1)
    close = base * np.ones(n) + rng.normal(0, 0.5, size=n)
    vol = np.full(n, 200_000.0)  # below the $5M floor when price≈$100
    return _frame(close, volume=None, volumes_override=vol)


def _frame(
    close: np.ndarray,
    volume: Optional[float] = None,
    volumes_override: Optional[np.ndarray] = None,
    wide_range: bool = False,
) -> pd.DataFrame:
    n = len(close)
    range_frac = 0.02 if wide_range else 0.005
    high = close * (1 + np.abs(np.random.default_rng(11).normal(range_frac, range_frac / 2, size=n)))
    low  = close * (1 - np.abs(np.random.default_rng(12).normal(range_frac, range_frac / 2, size=n)))
    open_ = (high + low) / 2.0
    if volumes_override is not None:
        vol = volumes_override
    else:
        vol = np.full(n, float(volume or 1_500_000.0))
    idx = _date_index(n)
    return pd.DataFrame(
        {"open": open_, "high": high, "low": low, "close": close, "volume": vol},
        index=idx,
    )
