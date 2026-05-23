"""
price_below_200sma — bearish reference detector (mirror of price_above_200sma).

Fires when the most recent close is below the 200-day SMA. Used as:
  - A short-candidate screener ("Stage 4" in Weinstein's vocabulary).
  - A framework-symmetry canary: calibrating this should produce monotonic
    NEGATIVE forward returns A+ < B < D (biggest below-200 gap = worst
    forward performance). If the bullish version calibrates monotonic but
    this doesn't, the framework treats long/short asymmetrically — a bug.

Reference:
  - Stan Weinstein, "Secrets for Profiting in Bull and Bear Markets" (1988).
    Stage 4 = markdown below flattening 30-week (≈200-day) MA.
  - Faber (2007) used the mirror filter as the "risk-off" leg.

Scoring notes:
  Because this detector is bearish, the canonical `ScoreComponents` should
  be interpreted as "setup strength for going SHORT / avoiding LONG" —
  the scoring layer itself is sign-agnostic, but calibration will see
  negative forward returns at the top of the score distribution.

  We mirror `trend_context` as the soft-saturating curve of pct_BELOW the
  200 SMA so A+ picks the MOST-broken names.
"""
from __future__ import annotations

from datetime import date
from typing import Any

import pandas as pd

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.registry import register as _register


@_register
class PriceBelow200Sma:
    scanner_id:        str = "reference.price_below_200sma"
    category:          str = "reference"
    display_name:      str = "Price < 200 SMA (bearish reference)"
    attribution:       str | None = "Stan Weinstein"
    data_requirements: tuple[str, ...] = ("ohlcv_daily",)
    time_horizon:      str = "medium"

    def detect(
        self, ticker: str, as_of: date, data: dict[str, Any],
    ) -> Detection | None:
        df: pd.DataFrame = data.get("ohlcv_daily")
        if df is None or df.empty:
            raise ValueError("price_below_200sma: empty OHLCV input")

        if len(df) < 205:
            return None

        closes = df["close"].astype(float)
        volumes = df["volume"].astype(float)

        sma200 = float(closes.tail(200).mean())
        last_close = float(closes.iloc[-1])

        # Fires only when close is STRICTLY below the 200 SMA.
        if last_close >= sma200:
            return None

        pct_below = (sma200 / last_close - 1.0)   # positive magnitude of the gap

        # Soft-saturating curve, same shape as the bullish version but
        # mirrored: stronger breakdown → higher score. x / (x + k) with k=0.20.
        trend_context = max(0.0, pct_below / (pct_below + 0.20)) if pct_below > 0 else 0.0
        trend_context = min(trend_context, 1.0)

        # Volume profile: same "distance from 1.0× 50d-avg" logic — unusually
        # quiet or unusually manic both drop the score.
        vol_50 = float(volumes.tail(50).mean()) if len(volumes) >= 50 else float(volumes.mean() or 1.0)
        vol_ratio = (float(volumes.iloc[-1]) / vol_50) if vol_50 > 0 else 1.0
        if 0.5 <= vol_ratio <= 3.0:
            volume_profile = 1.0 - min(abs(vol_ratio - 1.0) / 2.0, 1.0)
        else:
            volume_profile = 0.0

        # Liquidity floor — same $5M rolling test.
        dollar_vol_50 = float((closes * volumes).tail(50).mean()) if len(closes) >= 50 else 0.0
        liquidity = 1.0 if dollar_vol_50 >= 5_000_000 else max(0.0, dollar_vol_50 / 5_000_000)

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
            Anchor(label="last_close", date=last_date_pub, price=last_close),
            Anchor(label="sma200",     date=last_date_pub, price=sma200),
        )

        return Detection(
            scanner_id=self.scanner_id,
            ticker=ticker.upper(),
            as_of=as_of,
            anchors=anchors,
            components=components,
            metadata={
                "pct_below_200sma":  round(pct_below * 100, 3),
                "dollar_volume_50d": round(dollar_vol_50, 2),
                "vol_ratio_50d":     round(vol_ratio, 3),
                "note": (
                    f"close {last_close:.2f} is {pct_below * 100:.1f}% below "
                    f"200 SMA ({sma200:.2f})"
                ),
                # Flag the bearish interpretation for the UI layer.
                "direction_hint": "bearish",
            },
        )
