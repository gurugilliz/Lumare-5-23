"""
power_earnings_gap — Post-earnings gap that closes strong.

Criteria:
  1. EARNINGS_CATALYST: the most recent earnings date from the earnings
     calendar is within the last 5 trading days (or today).
  2. GAP_MAGNITUDE: open vs prior close ≥ +8% on the earnings day.
  3. CLOSE_STRENGTH: close is in the UPPER HALF of the earnings day's range
     (no intraday distribution — buyers held the open).
  4. VOLUME: earnings day's volume ≥ 2× 20-day average.
  5. LIQUIDITY_FLOOR: 20-day avg dollar volume ≥ $5M.

Attribution: IBD's "Earnings Surprise" + "Earnings Announcement Performance
Report" research and the "earnings ramp" pattern documented across a
number of momentum-strategy texts.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any

import numpy as np
import pandas as pd

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.registry import register as _register


_MIN_GAP_PCT       = 0.08
_MIN_CLOSE_TOP     = 0.50
_MIN_VOL_MULT      = 2.0
_LOOKBACK_DAYS     = 5
_MIN_HISTORY_BARS  = 80


def _resolve_earnings_bar(
    df: pd.DataFrame, earnings_date_iso: str | None, as_of: date,
) -> int | None:
    """Find the dataframe row index whose date matches the earnings date."""
    if not earnings_date_iso:
        return None
    try:
        target = pd.Timestamp(earnings_date_iso).date()
    except Exception:
        return None
    # Candidate bars within the lookback window
    for i in range(len(df) - 1, max(0, len(df) - _LOOKBACK_DAYS - 2), -1):
        ix = df.index[i]
        d = ix.date() if hasattr(ix, "date") else pd.Timestamp(ix).date()
        if d == target:
            return i
    return None


@_register
class PowerEarningsGap:
    scanner_id:        str = "earnings.power_earnings_gap"
    category:          str = "earnings"
    display_name:      str = "Power Earnings Gap"
    attribution:       str | None = None
    data_requirements: tuple[str, ...] = ("ohlcv_daily", "earnings_calendar")
    time_horizon:      str = "medium"

    def detect(
        self, ticker: str, as_of: date, data: dict[str, Any],
    ) -> Detection | None:
        df: pd.DataFrame = data.get("ohlcv_daily")
        if df is None or df.empty:
            raise ValueError("power_earnings_gap: empty OHLCV")
        if len(df) < _MIN_HISTORY_BARS:
            return None

        cal = data.get("earnings_calendar") or {}
        earnings_date = cal.get("last_earnings_date")
        earnings_idx = _resolve_earnings_bar(df, earnings_date, as_of)
        if earnings_idx is None:
            return None

        if earnings_idx == 0:
            return None   # need a prior close

        opens   = df["open"].astype(float).values
        highs   = df["high"].astype(float).values
        lows    = df["low"].astype(float).values
        closes  = df["close"].astype(float).values
        volumes = df["volume"].astype(float).values

        prior_close = float(closes[earnings_idx - 1])
        er_open     = float(opens[earnings_idx])
        er_high     = float(highs[earnings_idx])
        er_low      = float(lows[earnings_idx])
        er_close    = float(closes[earnings_idx])
        er_vol      = float(volumes[earnings_idx])
        if prior_close <= 0 or er_high <= er_low:
            return None

        gap_pct = (er_open - prior_close) / prior_close
        if gap_pct < _MIN_GAP_PCT:
            return None

        close_pos = (er_close - er_low) / (er_high - er_low)
        if close_pos < _MIN_CLOSE_TOP:
            return None

        avg_vol_20 = float(np.mean(volumes[max(0, earnings_idx - 20):earnings_idx])) or 1.0
        vol_mult = er_vol / avg_vol_20
        if vol_mult < _MIN_VOL_MULT:
            return None

        # Liquidity
        dollar_vol_20 = float(np.mean(closes[-20:] * volumes[-20:]))
        if dollar_vol_20 < 5_000_000:
            return None

        # Components ----------------------------------------------------
        # pattern_cleanliness: gap magnitude + close-in-range quality
        gap_mag_score = max(0.0, min((gap_pct - _MIN_GAP_PCT) / 0.15, 1.0))   # 8%→0, 23%→1
        close_pos_score = max(0.0, min((close_pos - _MIN_CLOSE_TOP) / (1.0 - _MIN_CLOSE_TOP), 1.0))
        pattern_cleanliness = 0.5 * gap_mag_score + 0.5 * close_pos_score

        # volume_profile: how much > 2x
        volume_profile = max(0.0, min((vol_mult - _MIN_VOL_MULT) / 3.0, 1.0))

        # trend_context: above 50 SMA going into earnings?
        sma50 = float(np.mean(closes[max(0, earnings_idx - 50):earnings_idx])) or prior_close
        trend_context = 0.6 if prior_close > sma50 else 0.3
        sma200 = float(np.mean(closes[max(0, earnings_idx - 200):earnings_idx])) or sma50
        if sma200 > 0:
            trend_context += 0.4 * min(max(0.0, (sma50 / sma200 - 1.0) / 0.15), 1.0)
        trend_context = max(0.0, min(trend_context, 1.0))

        # relative_strength — 3-month return proxy pre-earnings
        three_mo_bars = 63
        if earnings_idx > three_mo_bars:
            ret_3mo = float(closes[earnings_idx - 1] / closes[earnings_idx - three_mo_bars] - 1.0)
        else:
            ret_3mo = 0.0
        relative_strength = max(0.0, min((ret_3mo + 0.05) / 0.25, 1.0))

        # liquidity
        liquidity = min(dollar_vol_20 / 50_000_000, 1.0)

        # Earnings-quality extra: surprise magnitude if present in the cal dict
        surprise = cal.get("last_surprise_pct")
        if isinstance(surprise, (int, float)):
            earnings_quality = max(0.0, min(float(surprise) / 20.0, 1.0))   # +20% surprise → 1
        else:
            earnings_quality = 0.5   # unknown → neutral

        er_date_pub = df.index[earnings_idx].date() if hasattr(df.index[earnings_idx], "date") else pd.Timestamp(df.index[earnings_idx]).date()
        last_date_pub = df.index[-1].date() if hasattr(df.index[-1], "date") else pd.Timestamp(df.index[-1]).date()

        return Detection(
            scanner_id=self.scanner_id,
            ticker=ticker.upper(),
            as_of=as_of,
            anchors=(
                Anchor(label="earnings_prior_close", date=er_date_pub, price=prior_close),
                Anchor(label="earnings_open",         date=er_date_pub, price=er_open),
                Anchor(label="earnings_high",         date=er_date_pub, price=er_high),
                Anchor(label="earnings_low",          date=er_date_pub, price=er_low),
                Anchor(label="earnings_close",        date=er_date_pub, price=er_close),
                Anchor(label="current_close",         date=last_date_pub, price=float(closes[-1])),
            ),
            components=ScoreComponents(
                pattern_cleanliness=pattern_cleanliness,
                volume_profile=volume_profile,
                trend_context=trend_context,
                relative_strength=relative_strength,
                liquidity=liquidity,
                extras={"earnings_quality": earnings_quality},
            ),
            metadata={
                "gap_pct":              round(gap_pct * 100, 2),
                "close_in_range_pct":   round(close_pos * 100, 1),
                "volume_mult":          round(vol_mult, 2),
                "earnings_date":        er_date_pub.isoformat(),
                "earnings_surprise_pct": surprise,
                "note": (
                    f"+{gap_pct*100:.1f}% gap @ open on {vol_mult:.1f}x vol, "
                    f"close in top {(1.0 - close_pos)*100:.0f}% of range"
                ),
            },
        )
