"""
price_above_200sma — trivial reference detector.

Fires when the most recent close is above the 200-day simple moving average.
Used to prove the scanner framework + calibration loop end-to-end before any
real detector lands. Kept permanently as a calibration anchor: the "close >
200 SMA" setup has a well-known historical positive drift in US equities
(the "trend-following tailwind"), so calibrating this detector against
historical OHLCV MUST produce monotonic forward returns. If it doesn't,
the bug is in the framework — not the pattern.

Reference:
  - Faber, Meb. "A Quantitative Approach to Tactical Asset Allocation" (2007).
  - Hundreds of corroborating studies since.

Components:
  - pattern_cleanliness = 1.0 if above, else 0.0 (binary)
  - volume_profile      = 1.0 if today's volume is within 0.5× to 3.0× the
                           50-day average, else proportionally lower
  - trend_context       = how much above the 200 SMA the close is, clipped
                           and scaled: 0 at +0%, 1.0 at +30%
  - relative_strength   = 0.5  (neutral placeholder — reference doesn't
                           depend on RS)
  - liquidity           = 1.0 if 50-day avg dollar volume > $5M, else
                           ramped down
"""
from __future__ import annotations

from datetime import date
from typing import Any

import pandas as pd

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.registry import register as _register


@_register
class PriceAbove200Sma:
    scanner_id:        str = "reference.price_above_200sma"
    category:          str = "reference"
    display_name:      str = "Price > 200 SMA (reference)"
    attribution:       str | None = None
    data_requirements: tuple[str, ...] = ("ohlcv_daily",)
    time_horizon:      str = "medium"

    def detect(
        self,
        ticker: str,
        as_of: date,
        data: dict[str, Any],
    ) -> Detection | None:
        df: pd.DataFrame = data.get("ohlcv_daily")
        if df is None or df.empty:
            raise ValueError("price_above_200sma: empty OHLCV input")

        if len(df) < 205:
            # Not enough history for a clean 200 SMA — simply no detection.
            return None

        closes = df["close"].astype(float)
        volumes = df["volume"].astype(float)

        sma200 = float(closes.tail(200).mean())
        last_close = float(closes.iloc[-1])

        if last_close <= sma200:
            return None

        # Trend context: % above the 200 SMA.
        # Use a soft-saturating curve x / (x + k) so the score preserves
        # gradient for extreme trends instead of clipping at a hard cap.
        # With k=0.20: +10% -> 0.33, +30% -> 0.60, +100% -> 0.83. This
        # preserves the spread between a mildly-above and heavily-above
        # stock, which matters for calibration monotonicity across grades.
        pct_above = (last_close / sma200 - 1.0)
        trend_context = max(0.0, pct_above / (pct_above + 0.20)) if pct_above > 0 else 0.0
        trend_context = min(trend_context, 1.0)

        # Volume profile: proximity to 50-day average (too quiet or too manic
        # both reduce the score).
        vol_50 = float(volumes.tail(50).mean()) if len(volumes) >= 50 else float(volumes.mean() or 1.0)
        vol_ratio = (float(volumes.iloc[-1]) / vol_50) if vol_50 > 0 else 1.0
        if 0.5 <= vol_ratio <= 3.0:
            volume_profile = 1.0 - min(abs(vol_ratio - 1.0) / 2.0, 1.0)
        else:
            volume_profile = 0.0

        # Liquidity: $-volume rolling average >= $5M → full credit.
        dollar_vol_50 = float((closes * volumes).tail(50).mean()) if len(closes) >= 50 else 0.0
        if dollar_vol_50 >= 5_000_000:
            liquidity = 1.0
        else:
            liquidity = max(0.0, dollar_vol_50 / 5_000_000)

        components = ScoreComponents(
            pattern_cleanliness=1.0,
            volume_profile=max(0.0, min(volume_profile, 1.0)),
            trend_context=trend_context,
            relative_strength=0.5,
            liquidity=liquidity,
        )

        last_date = df.index[-1]
        try:
            last_date_pub: date = last_date.date()
        except AttributeError:
            last_date_pub = pd.Timestamp(last_date).date()

        anchors = (
            Anchor(label="last_close",      date=last_date_pub, price=last_close),
            Anchor(label="sma200",          date=last_date_pub, price=sma200),
        )

        return Detection(
            scanner_id=self.scanner_id,
            ticker=ticker.upper(),
            as_of=as_of,
            anchors=anchors,
            components=components,
            metadata={
                "pct_above_200sma":  round(pct_above * 100, 3),
                "dollar_volume_50d": round(dollar_vol_50, 2),
                "vol_ratio_50d":     round(vol_ratio, 3),
                "note": (
                    f"close {last_close:.2f} is {pct_above * 100:.1f}% above "
                    f"200 SMA ({sma200:.2f})"
                ),
            },
        )
