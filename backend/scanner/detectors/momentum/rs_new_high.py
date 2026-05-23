"""
rs_new_high — Relative-strength line at 52-week new high while PRICE is not.

The "coiled spring" / "RS leadership" setup: the RS line (ticker / SPY)
prints a new 52-week high while the ticker's own price is still working
off a recent high. The leadership shift often precedes the ticker's own
breakout by weeks.

References:
  - IBD's "RS Rating" + "New High List" methodology.
  - Michael O'Higgins and William O'Neil's writings on leadership divergence.
"""
from __future__ import annotations

from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.registry import register as _register


_LOOKBACK_DAYS           = 252   # ~1 trading year
_RS_NEW_HIGH_WITHIN_BARS = 5     # "new high" = within last N bars of observation
_PRICE_NOT_NEW_HIGH_GAP  = 0.03  # price must be ≥3% below its own 52-wk high
_MIN_HISTORY_BARS        = 260


@_register
class RSNewHigh:
    scanner_id:        str = "momentum.rs_new_high"
    category:          str = "momentum"
    display_name:      str = "RS Line New High"
    attribution:       str | None = None
    data_requirements: tuple[str, ...] = ("ohlcv_daily", "relative_strength")
    time_horizon:      str = "medium"

    def detect(
        self, ticker: str, as_of: date, data: dict[str, Any],
    ) -> Detection | None:
        df: pd.DataFrame = data.get("ohlcv_daily")
        if df is None or df.empty:
            raise ValueError("rs_new_high: empty OHLCV")
        if len(df) < _MIN_HISTORY_BARS:
            return None

        rs_df: pd.DataFrame | None = data.get("relative_strength")
        if rs_df is None or rs_df.empty:
            return None
        if len(rs_df) < 100:
            return None

        closes  = df["close"].astype(float).values
        highs   = df["high"].astype(float).values
        volumes = df["volume"].astype(float).values
        n = len(closes)

        # RS line — look at last _LOOKBACK_DAYS of the RS series. Is the
        # current value at a 52-wk high?
        rs = rs_df["rs"].astype(float).values
        if len(rs) < 100:
            return None
        tail = rs[-_LOOKBACK_DAYS:] if len(rs) >= _LOOKBACK_DAYS else rs
        rs_max_idx = int(np.argmax(tail))
        # "new high within last 5 bars" check
        if rs_max_idx < len(tail) - _RS_NEW_HIGH_WITHIN_BARS:
            return None
        rs_current = float(tail[-1])
        rs_max = float(tail[rs_max_idx])

        # Price: must NOT be at its own 52-wk high. At least _PRICE_NOT_NEW_HIGH_GAP
        # below it.
        price_tail = closes[-_LOOKBACK_DAYS:] if n >= _LOOKBACK_DAYS else closes
        high_tail  = highs[-_LOOKBACK_DAYS:] if n >= _LOOKBACK_DAYS else highs
        price_52w_high = float(high_tail.max())
        last_close = float(closes[-1])
        if price_52w_high <= 0:
            return None
        price_gap = (price_52w_high - last_close) / price_52w_high
        if price_gap < _PRICE_NOT_NEW_HIGH_GAP:
            return None   # price itself is also at a new high — not this setup
        if price_gap > 0.25:
            return None   # price too far off — broken trend, not a coiled spring

        # 200 SMA filter — only long-side setups
        sma200 = float(np.mean(closes[-200:]))
        if last_close < sma200:
            return None

        # Components ----------------------------------------------------
        # Pattern cleanliness: how recent is the RS new high (0 = today,
        # further = lower), and how far ABOVE prior high is it?
        recency_score = 1.0 - (len(tail) - 1 - rs_max_idx) / _RS_NEW_HIGH_WITHIN_BARS
        recency_score = max(0.0, min(recency_score, 1.0))
        # Compare RS current to RS 20-day avg — extension magnitude
        rs_ma = float(np.mean(tail[-20:])) if len(tail) >= 20 else rs_current
        rs_extension = 0.0 if rs_ma <= 0 else min((rs_current - rs_ma) / rs_ma / 0.05, 1.0)
        pattern_cleanliness = 0.5 * recency_score + 0.5 * max(0.0, rs_extension)
        pattern_cleanliness = max(0.0, min(pattern_cleanliness, 1.0))

        # Volume profile: 20d avg vol vs 50d avg vol — rising volume on the
        # RS divergence is the "coil tightening."
        if n >= 50:
            vol20 = float(np.mean(volumes[-20:]))
            vol50 = float(np.mean(volumes[-50:])) or 1.0
            vol_ratio = vol20 / vol50
            volume_profile = max(0.0, min((vol_ratio - 0.8) / 0.5, 1.0))  # 0.8x→0, 1.3x→1
        else:
            volume_profile = 0.5

        # Trend context: above 200 SMA & 50 SMA — stacked trend wins
        sma50 = float(np.mean(closes[-50:]))
        stack_ok = last_close > sma50 > sma200
        trend_context = 0.6 if stack_ok else 0.3
        # Bonus for nontrivial spread
        trend_context += 0.4 * min(max(0.0, (sma50 / sma200 - 1.0) / 0.15), 1.0)
        trend_context = max(0.0, min(trend_context, 1.0))

        # Relative strength: extract a percentile if present
        rs_percentile = rs_df["rs_percentile"].dropna()
        if len(rs_percentile) > 0:
            relative_strength = max(0.0, min(float(rs_percentile.iloc[-1]) / 100.0, 1.0))
        else:
            # Fallback: compare 3mo RS change to 0-line
            three_mo = tail[-60:] if len(tail) >= 60 else tail
            three_mo_delta = (three_mo[-1] / three_mo[0] - 1.0) if three_mo[0] > 0 else 0.0
            relative_strength = max(0.0, min(three_mo_delta / 0.20, 1.0))

        # Liquidity
        dollar_vol_50 = float(np.mean(closes[-50:] * volumes[-50:])) if n >= 50 else 0.0
        liquidity = min(dollar_vol_50 / 5_000_000, 1.0)

        last_date_pub = df.index[-1].date() if hasattr(df.index[-1], "date") else pd.Timestamp(df.index[-1]).date()
        rs_index_dates = rs_df.index
        rs_high_date = rs_index_dates[-len(tail) + rs_max_idx].date() \
            if hasattr(rs_index_dates[0], "date") else \
            pd.Timestamp(rs_index_dates[-len(tail) + rs_max_idx]).date()

        anchors = (
            Anchor(label="rs_new_high",     date=rs_high_date,   price=rs_max),
            Anchor(label="price_52w_high",  date=last_date_pub,  price=price_52w_high),
            Anchor(label="current_close",   date=last_date_pub,  price=last_close),
        )

        return Detection(
            scanner_id=self.scanner_id,
            ticker=ticker.upper(),
            as_of=as_of,
            anchors=anchors,
            components=ScoreComponents(
                pattern_cleanliness=pattern_cleanliness,
                volume_profile=volume_profile,
                trend_context=trend_context,
                relative_strength=relative_strength,
                liquidity=liquidity,
            ),
            metadata={
                "rs_new_high_days_ago": int(len(tail) - 1 - rs_max_idx),
                "price_gap_to_52w_high_pct": round(price_gap * 100, 2),
                "rs_vs_20d_ma_pct": round((rs_current / rs_ma - 1.0) * 100, 2) if rs_ma > 0 else None,
                "note": (
                    f"RS @ new 52w high ({rs_current:.4f}) while price is "
                    f"{price_gap*100:.1f}% below its own 52w high"
                ),
            },
        )
