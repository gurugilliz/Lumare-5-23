"""
rvol — Relative Volume, EOD-stubbed form.

v1 shipping note: real intraday RVOL (current cumulative volume divided by
the expected cumulative volume at the same time of day, 20-day lookback)
requires the intraday pipeline. That lands in v2.

The v1 EOD proxy: current bar's daily volume divided by the 20-day average
daily volume. The full-day total isn't a 1:1 substitute for the intraday
time-of-day curve, but it correctly captures "is this bar on unusual
volume relative to its recent norm" which is ~70% of the v2 signal's
information in practice.

Fires when the bar's volume is ≥ 2.0× its 20-day average AND the close is
within the top 40% of the day's range (directional conviction, not
distribution). Liquidity floor: $5M daily dollar volume.
"""
from __future__ import annotations

from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.registry import register as _register


_RVOL_MIN            = 2.0
_CLOSE_TOP_FRACTION  = 0.60   # close in upper 40% of day's range
_LOOKBACK            = 20
_MIN_HISTORY_BARS    = 60


@_register
class RVOL:
    scanner_id:        str = "day.rvol"
    category:          str = "day"
    display_name:      str = "Relative Volume (RVOL)"
    attribution:       str | None = None
    data_requirements: tuple[str, ...] = ("ohlcv_daily",)
    time_horizon:      str = "short"

    def detect(
        self, ticker: str, as_of: date, data: dict[str, Any],
    ) -> Detection | None:
        df: pd.DataFrame = data.get("ohlcv_daily")
        if df is None or df.empty:
            raise ValueError("rvol: empty OHLCV")
        if len(df) < _MIN_HISTORY_BARS:
            return None

        closes  = df["close"].astype(float).values
        opens   = df["open"].astype(float).values
        highs   = df["high"].astype(float).values
        lows    = df["low"].astype(float).values
        volumes = df["volume"].astype(float).values
        n = len(closes)

        last_vol = float(volumes[-1])
        avg_vol_20 = float(np.mean(volumes[-_LOOKBACK - 1:-1])) if n > _LOOKBACK else float(np.mean(volumes[:-1]))
        if avg_vol_20 <= 0:
            return None
        rvol = last_vol / avg_vol_20
        if rvol < _RVOL_MIN:
            return None

        # Day range + close position
        day_high = float(highs[-1])
        day_low  = float(lows[-1])
        day_range = day_high - day_low
        if day_range <= 0:
            return None
        close_pos_in_range = (float(closes[-1]) - day_low) / day_range
        if close_pos_in_range < _CLOSE_TOP_FRACTION:
            return None

        # Liquidity floor
        dollar_vol_20 = float(np.mean(closes[-_LOOKBACK:] * volumes[-_LOOKBACK:])) if n >= _LOOKBACK else 0.0
        if dollar_vol_20 < 5_000_000:
            return None

        # Trend context: close > 50 SMA (bias toward continuation)
        sma50  = float(np.mean(closes[-50:])) if n >= 50 else float(np.mean(closes))
        sma200 = float(np.mean(closes[-200:])) if n >= 200 else sma50
        trend_up = float(closes[-1]) > sma50 > sma200

        # Components ----------------------------------------------------
        # pattern_cleanliness: close-in-range quality (higher = cleaner)
        pattern_cleanliness = max(0.0, min((close_pos_in_range - _CLOSE_TOP_FRACTION) / (1.0 - _CLOSE_TOP_FRACTION), 1.0))

        # volume_profile: rvol magnitude; 2x→0, 5x→1
        volume_profile = max(0.0, min((rvol - _RVOL_MIN) / 3.0, 1.0))

        # trend_context
        trend_context = 0.7 if trend_up else 0.3
        if trend_up:
            trend_context += 0.3 * min(max(0.0, (sma50 / sma200 - 1.0) / 0.15), 1.0)
        trend_context = max(0.0, min(trend_context, 1.0))

        # relative_strength: 1-month return vs 0 line (no SPY adapter at this layer)
        one_mo = float(closes[-1] / closes[-21] - 1.0) if n > 21 else 0.0
        relative_strength = max(0.0, min((one_mo + 0.05) / 0.15, 1.0))   # -5%→0, +10%→1

        # liquidity
        liquidity = min(dollar_vol_20 / 50_000_000, 1.0)

        last_date_pub = df.index[-1].date() if hasattr(df.index[-1], "date") else pd.Timestamp(df.index[-1]).date()

        return Detection(
            scanner_id=self.scanner_id,
            ticker=ticker.upper(),
            as_of=as_of,
            anchors=(
                Anchor(label="day_high",  date=last_date_pub, price=day_high),
                Anchor(label="day_low",   date=last_date_pub, price=day_low),
                Anchor(label="close",     date=last_date_pub, price=float(closes[-1])),
            ),
            components=ScoreComponents(
                pattern_cleanliness=pattern_cleanliness,
                volume_profile=volume_profile,
                trend_context=trend_context,
                relative_strength=relative_strength,
                liquidity=liquidity,
            ),
            metadata={
                "rvol": round(rvol, 2),
                "close_in_range_pct": round(close_pos_in_range * 100, 1),
                "dollar_volume_20d": round(dollar_vol_20, 0),
                "eod_stub_note": "v1 EOD proxy — intraday RVOL lands in v2",
                "note": (
                    f"RVOL {rvol:.2f}x, close in top "
                    f"{(1.0 - close_pos_in_range) * 100:.0f}% of day range"
                ),
            },
        )
