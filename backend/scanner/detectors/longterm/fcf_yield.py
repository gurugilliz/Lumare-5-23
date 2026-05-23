"""
fcf_yield — free cash flow / market cap ("FCF yield").

The cleanest value signal that isn't P/E. A company trading at a high FCF
yield is generating cash cheaply relative to its market price — regardless
of accounting EPS manipulation. Classic references:

  - James Montier, "Value Investing" (2009), ch. on cash flow.
  - Wesley Gray & Tobias Carlisle, "Quantitative Value" (2012) — documents
    top-decile FCF yield outperforming by ~4-6% annually over 50 years.
  - The AQR long/short "Quality Minus Junk" factor uses FCF/price as one
    of its quality inputs.

Rule:
  - Fires when FCF yield >= 5% (a typical cheap-value cutoff; well above
    the S&P average of ~3.5%).
  - Market cap >= $500M (exclude microcaps where yfinance FCF is unreliable).
  - FCF must be POSITIVE (no shorting-via-yield paradoxes).

Scoring: the higher the yield, the stronger the pattern_cleanliness.
Saturates at 15% (well above the empirical tail for large-caps).
"""
from __future__ import annotations

from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.registry import register as _register


_MIN_FCF_YIELD      = 0.05      # 5%
_MIN_MARKET_CAP     = 500_000_000
_SATURATION_YIELD   = 0.15      # scoring clips here
_MIN_HISTORY_BARS   = 60


@_register
class FCFYield:
    scanner_id:        str = "longterm.fcf_yield"
    category:          str = "longterm"
    display_name:      str = "FCF Yield (Cheap Cash Generator)"
    attribution:       str | None = "Montier / Gray & Carlisle"
    data_requirements: tuple[str, ...] = ("ohlcv_daily", "fundamentals")
    time_horizon:      str = "long"

    def detect(
        self, ticker: str, as_of: date, data: dict[str, Any],
    ) -> Detection | None:
        df: pd.DataFrame = data.get("ohlcv_daily")
        if df is None or df.empty:
            raise ValueError("fcf_yield: empty OHLCV")
        if len(df) < _MIN_HISTORY_BARS:
            return None

        fund = data.get("fundamentals") or {}
        mcap = fund.get("market_cap")
        fcf  = fund.get("free_cashflow")
        fy   = fund.get("fcf_yield")   # already pre-computed by the adapter when both available

        if fy is None and isinstance(mcap, (int, float)) and mcap > 0 and isinstance(fcf, (int, float)):
            fy = float(fcf) / float(mcap)

        if fy is None or not isinstance(fy, (int, float)):
            return None
        if mcap is None or float(mcap) < _MIN_MARKET_CAP:
            return None
        if fy < _MIN_FCF_YIELD:
            return None
        if isinstance(fcf, (int, float)) and float(fcf) <= 0:
            return None  # negative FCF → pattern doesn't apply, regardless of how mcap came out

        # --- Components ----------------------------------------------------

        # pattern_cleanliness: FCF yield scaled to [0,1] with saturation at 15%
        yield_score = min(float(fy) / _SATURATION_YIELD, 1.0)
        pattern_cleanliness = yield_score

        closes  = df["close"].astype(float).values
        volumes = df["volume"].astype(float).values
        n = len(closes)

        # volume_profile: weight toward "institutionally-tradeable" — stable
        # volume vs a thin-trading microcap trap.
        if n >= 200:
            vol50  = float(np.mean(volumes[-50:]))  or 1.0
            vol200 = float(np.mean(volumes[-200:])) or 1.0
            ratio = vol50 / vol200
            volume_profile = 1.0 - min(abs(ratio - 1.0) / 0.5, 1.0)
        else:
            volume_profile = 0.5

        # trend_context: cheap-and-trending > cheap-and-broken, but we reward
        # both because deep value often shows up near cycle lows.
        sma200 = float(np.mean(closes[-200:])) if n >= 200 else float(closes[-1])
        last_close = float(closes[-1])
        if last_close >= sma200:
            trend_context = min((last_close / sma200 - 1.0) / 0.30, 1.0)
        else:
            # Broken trend but high FCF yield — this is the DEEP VALUE trap
            # zone. Give partial credit but not full.
            trend_context = 0.35

        # relative_strength: 12-month return proxy
        if n >= 252:
            one_y_ret = float(closes[-1] / closes[-252] - 1.0)
            relative_strength = max(0.0, min((one_y_ret + 0.20) / 0.60, 1.0))
        else:
            relative_strength = 0.5

        # liquidity
        dollar_vol_50 = float(np.mean(closes[-50:] * volumes[-50:])) if n >= 50 else 0.0
        liquidity = min(dollar_vol_50 / 20_000_000, 1.0)

        # fundamental_quality extra: yield itself + profitability gate
        has_positive_ni = fund.get("net_income")
        profitable = 1.0 if isinstance(has_positive_ni, (int, float)) and has_positive_ni > 0 else 0.5
        fundamental_quality = 0.6 * yield_score + 0.4 * profitable

        last_date_pub = df.index[-1].date() if hasattr(df.index[-1], "date") else pd.Timestamp(df.index[-1]).date()

        return Detection(
            scanner_id=self.scanner_id,
            ticker=ticker.upper(),
            as_of=as_of,
            anchors=(
                Anchor(label="current_close", date=last_date_pub, price=last_close),
            ),
            components=ScoreComponents(
                pattern_cleanliness=pattern_cleanliness,
                volume_profile=volume_profile,
                trend_context=trend_context,
                relative_strength=relative_strength,
                liquidity=liquidity,
                extras={"fundamental_quality": max(0.0, min(fundamental_quality, 1.0))},
            ),
            metadata={
                "fcf_yield_pct":  round(float(fy) * 100, 2),
                "market_cap":     float(mcap),
                "free_cashflow":  float(fcf) if isinstance(fcf, (int, float)) else None,
                "profitable":     bool(isinstance(has_positive_ni, (int, float)) and has_positive_ni > 0),
                "sector":         fund.get("sector"),
                "industry":       fund.get("industry"),
                "note": (
                    f"FCF yield {float(fy)*100:.1f}%"
                    + (f", trend-aligned" if last_close >= sma200 else ", broken-trend (deep value)")
                ),
            },
        )
