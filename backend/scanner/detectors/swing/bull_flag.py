"""
bull_flag — classic Bull Flag continuation pattern.

Geometry:
  1. POLE: ≥15% advance in ≤30 bars, on elevated volume.
  2. FLAG: 3–15 bars of tight consolidation immediately after the pole, in
     a downward or horizontal drift, with volume contraction relative to
     the pole.
  3. TRIGGER: most recent close clears the flag high on ≥1.5× avg volume.

References:
  - Dahlquist & Bauer, "Technical Analysis of Stock Trends", 10th ed.
  - William O'Neil, "How to Make Money in Stocks", ch. on continuation patterns.
"""
from __future__ import annotations

from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.registry import register as _register


# Pattern constants — tunable but start at the canonical textbook values.
_POLE_MIN_ADVANCE   = 0.15     # 15%
_POLE_MAX_BARS      = 30
_FLAG_MIN_BARS      = 3
_FLAG_MAX_BARS      = 15
_FLAG_MAX_RETRACE   = 0.50     # flag low must stay above 50% retrace of pole
_VOL_BREAKOUT_MULT  = 1.5
_MIN_HISTORY_BARS   = 60       # need pole + flag + some headroom


@_register
class BullFlag:
    scanner_id:        str = "swing.bull_flag"
    category:          str = "swing"
    display_name:      str = "Bull Flag"
    attribution:       str | None = None
    data_requirements: tuple[str, ...] = ("ohlcv_daily",)
    time_horizon:      str = "medium"

    def detect(
        self, ticker: str, as_of: date, data: dict[str, Any],
    ) -> Detection | None:
        df: pd.DataFrame = data.get("ohlcv_daily")
        if df is None or df.empty:
            raise ValueError("bull_flag: empty OHLCV")
        if len(df) < _MIN_HISTORY_BARS:
            return None

        closes  = df["close"].astype(float).values
        highs   = df["high"].astype(float).values
        lows    = df["low"].astype(float).values
        volumes = df["volume"].astype(float).values
        n = len(closes)

        # Need a trigger bar — the most recent bar is the candidate breakout.
        trigger_idx = n - 1
        trigger_close = float(closes[trigger_idx])
        trigger_vol = float(volumes[trigger_idx])
        avg_vol_50 = float(np.mean(volumes[max(0, trigger_idx - 50):trigger_idx]))
        if avg_vol_50 <= 0:
            return None

        # 1. Search for a flag window ending just before the trigger bar.
        # The flag must be _FLAG_MIN_BARS..._FLAG_MAX_BARS long and precede
        # the trigger.
        best = None
        for flag_len in range(_FLAG_MIN_BARS, _FLAG_MAX_BARS + 1):
            flag_start = trigger_idx - flag_len
            flag_end   = trigger_idx - 1
            if flag_start - _POLE_MAX_BARS < 0:
                continue
            flag_highs  = highs[flag_start:flag_end + 1]
            flag_lows   = lows[flag_start:flag_end + 1]
            flag_closes = closes[flag_start:flag_end + 1]
            flag_vols   = volumes[flag_start:flag_end + 1]
            flag_high   = float(flag_highs.max())
            flag_low    = float(flag_lows.min())

            # Trigger: close clears flag high with volume confirmation
            if trigger_close <= flag_high:
                continue
            if trigger_vol < avg_vol_50 * _VOL_BREAKOUT_MULT:
                continue

            # Flag tightness: range vs pole magnitude
            flag_range_pct = (flag_high - flag_low) / max(flag_low, 1e-9)

            # 2. Now the pole: within _POLE_MAX_BARS BEFORE the flag, find a
            # low from which to the flag's start we have ≥15% advance.
            pole_window_start = max(0, flag_start - _POLE_MAX_BARS)
            pole_lows_window  = lows[pole_window_start:flag_start]
            if len(pole_lows_window) == 0:
                continue
            pole_low_idx_local = int(np.argmin(pole_lows_window))
            pole_low_idx = pole_window_start + pole_low_idx_local
            pole_low   = float(lows[pole_low_idx])
            # Use the max high during the pole+flag-start area as pole peak.
            pole_high  = float(highs[pole_low_idx:flag_start + 1].max())
            if pole_low <= 0:
                continue
            pole_advance = (pole_high - pole_low) / pole_low
            if pole_advance < _POLE_MIN_ADVANCE:
                continue

            # Flag must stay above the 50% retrace of the pole
            retrace_floor = pole_high - (pole_high - pole_low) * _FLAG_MAX_RETRACE
            if flag_low < retrace_floor:
                continue

            # Volume profile scoring:
            # Flag avg vol should be LOWER than pole avg vol (contraction).
            pole_avg_vol = float(np.mean(volumes[pole_low_idx:flag_start])) if flag_start > pole_low_idx else avg_vol_50
            flag_avg_vol = float(np.mean(flag_vols))
            vol_contraction = 1.0 - min(flag_avg_vol / max(pole_avg_vol, 1e-9), 1.0)
            vol_contraction = max(0.0, min(vol_contraction, 1.0))

            # Breakout volume confirmation, over and above the 1.5× floor.
            breakout_mult = trigger_vol / avg_vol_50
            breakout_score = max(0.0, min((breakout_mult - 1.5) / 2.0, 1.0))

            volume_profile = 0.5 * vol_contraction + 0.5 * breakout_score

            # Pattern cleanliness: flag tightness vs pole (tighter = cleaner).
            cleanliness = 1.0 - min(flag_range_pct / 0.20, 1.0)  # 20% range = 0
            # Reward ideal flag length ~ 5-10 bars
            len_score = 1.0 - abs(flag_len - 7) / 10.0
            len_score = max(0.0, min(len_score, 1.0))
            pattern_cleanliness = 0.7 * cleanliness + 0.3 * len_score
            pattern_cleanliness = max(0.0, min(pattern_cleanliness, 1.0))

            # Trend context: REWARDS MODERATE poles (15-30%), PENALIZES
            # overextended poles. Calibration on lumare_extended 2021-2024
            # showed that detectors which just linearly reward pole magnitude
            # get dominated by exhaustion breakouts on mega-caps. Textbook
            # bull flag edge sits at moderate pole magnitude; anything >40%
            # is typically a top-tick distribution setup.
            if pole_advance <= 0.30:
                trend_context = max(0.0, min(pole_advance / 0.30, 1.0))
            else:
                # Linearly decay from 1.0 at 30% to 0.0 at 70%.
                decay = max(0.0, 1.0 - (pole_advance - 0.30) / 0.40)
                trend_context = decay

            # Liquidity: $-volume over last 50 bars vs $5M floor.
            dollar_vol_50 = float(np.mean(closes[-50:] * volumes[-50:])) if n >= 50 else 0.0
            liquidity = min(dollar_vol_50 / 5_000_000, 1.0)

            candidate = {
                "flag_len":  flag_len,
                "flag_start": flag_start,
                "flag_end":   flag_end,
                "pole_low_idx": pole_low_idx,
                "pole_advance": pole_advance,
                "flag_high":  flag_high,
                "flag_low":   flag_low,
                "pole_high":  pole_high,
                "pole_low":   pole_low,
                "breakout_mult": breakout_mult,
                "components": ScoreComponents(
                    pattern_cleanliness=pattern_cleanliness,
                    volume_profile=volume_profile,
                    trend_context=trend_context,
                    relative_strength=0.5,   # neutral; momentum detectors own RS
                    liquidity=liquidity,
                ),
            }
            if best is None or candidate["components"].pattern_cleanliness > best["components"].pattern_cleanliness:
                best = candidate

        if best is None:
            return None

        last_date = df.index[-1]
        try:
            last_date_pub = last_date.date()
        except AttributeError:
            last_date_pub = pd.Timestamp(last_date).date()
        flag_start_date = df.index[best["flag_start"]].date() if hasattr(df.index[best["flag_start"]], "date") else pd.Timestamp(df.index[best["flag_start"]]).date()
        pole_start_date = df.index[best["pole_low_idx"]].date() if hasattr(df.index[best["pole_low_idx"]], "date") else pd.Timestamp(df.index[best["pole_low_idx"]]).date()

        anchors = (
            Anchor(label="pole_start",    date=pole_start_date, price=best["pole_low"]),
            Anchor(label="pole_peak",     date=flag_start_date, price=best["pole_high"]),
            Anchor(label="flag_low",      date=flag_start_date, price=best["flag_low"]),
            Anchor(label="flag_high",     date=last_date_pub,   price=best["flag_high"]),
            Anchor(label="breakout_trigger", date=last_date_pub, price=float(closes[-1])),
        )

        return Detection(
            scanner_id=self.scanner_id,
            ticker=ticker.upper(),
            as_of=as_of,
            anchors=anchors,
            components=best["components"],
            metadata={
                "pole_advance_pct":  round(best["pole_advance"] * 100, 2),
                "flag_bars":         best["flag_len"],
                "breakout_volume_mult": round(best["breakout_mult"], 2),
                "note": (
                    f"{best['pole_advance']*100:.0f}% pole, {best['flag_len']}-bar "
                    f"flag, breakout @ ${float(closes[-1]):.2f} on "
                    f"{best['breakout_mult']:.1f}x volume"
                ),
            },
        )
