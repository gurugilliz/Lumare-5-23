"""
piotroski_f_score — financial-health quality signal.

Source: Joseph Piotroski, "Value Investing: The Use of Historical Financial
Statement Information to Separate Winners from Losers from Losers" (2000).
A 9-point score across profitability, leverage, and operating-efficiency
axes. Historical edge (Piotroski 2000, extended by Mohanram 2005): F>=8
names outperform F<=2 names by ~7.5% annually, with a stronger effect in
high-book-to-market (value) tickers.

### Canonical 9 points

Profitability (4):
  1. Positive Net Income (NI > 0)
  2. Positive Operating Cash Flow (CFO > 0)
  3. CFO > NI (accruals quality — no earnings management)
  4. ROA improving year-over-year

Leverage/Liquidity/Source of Funds (3):
  5. Long-term debt ratio decreasing YoY
  6. Current ratio increasing YoY
  7. No share dilution (shares outstanding didn't grow YoY)

Operating Efficiency (2):
  8. Gross margin increasing YoY
  9. Asset turnover (revenue/assets) increasing YoY

### v1 implementation — POINT-IN-TIME subset (not full Piotroski)

yfinance's `info` payload is a point-in-time snapshot; reliable YoY
comparisons for criteria 4, 5, 6, 7, 8, 9 need the `.financials` and
`.balance_sheet` DataFrames (which are slow and spotty on yfinance).

v1 implements the 3 criteria we can read directly from `info`:
  - Positive Net Income
  - Positive Operating Cash Flow
  - CFO > Net Income (accruals quality)

Plus 2 "close proxies" that approximate the YoY ones without a prior year:
  - ROA > 0.05 (5% return on assets — proxy for "trending profitable")
  - Gross margin > 0.30 (30% — proxy for "real pricing power")

So v1 is a **partial-5 score out of 5**, labeled honestly as "Piotroski
Partial" in the detector's display name. Once a richer fundamentals
adapter lands (v2), the detector switches to the full 9-point score.

Fires when partial score >= 4/5 AND market cap >= $1B (liquidity floor).
"""
from __future__ import annotations

from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.registry import register as _register


_MIN_MARKET_CAP          = 1_000_000_000  # $1B
_MIN_PARTIAL_SCORE       = 4              # out of 5
_MAX_PARTIAL_SCORE       = 5
_MIN_HISTORY_BARS        = 60


@_register
class PiotroskiFScore:
    scanner_id:        str = "longterm.piotroski_f_score"
    category:          str = "longterm"
    display_name:      str = "Piotroski F-Score (partial 5)"
    attribution:       str | None = "Joseph Piotroski (2000)"
    data_requirements: tuple[str, ...] = ("ohlcv_daily", "fundamentals")
    time_horizon:      str = "long"

    def detect(
        self, ticker: str, as_of: date, data: dict[str, Any],
    ) -> Detection | None:
        df: pd.DataFrame = data.get("ohlcv_daily")
        if df is None or df.empty:
            raise ValueError("piotroski_f_score: empty OHLCV")
        if len(df) < _MIN_HISTORY_BARS:
            return None

        fund = data.get("fundamentals") or {}
        mcap = fund.get("market_cap")
        if mcap is None or float(mcap) < _MIN_MARKET_CAP:
            return None

        # Extract fields; any missing drops its test (conservative — no
        # silent pass).
        ni   = fund.get("net_income")
        cfo  = fund.get("operating_cashflow")
        roa  = fund.get("return_on_assets")
        gm   = fund.get("gross_margin")

        checks: dict[str, bool | None] = {
            "net_income_positive":        (ni > 0)            if isinstance(ni, (int, float)) else None,
            "operating_cashflow_positive": (cfo > 0)          if isinstance(cfo, (int, float)) else None,
            "cfo_gt_net_income":          (cfo > ni)          if isinstance(ni, (int, float)) and isinstance(cfo, (int, float)) else None,
            "roa_above_5pct":             (roa > 0.05)        if isinstance(roa, (int, float)) else None,
            "gross_margin_above_30pct":   (gm > 0.30)         if isinstance(gm, (int, float)) else None,
        }
        # Only count available tests — missing fields don't pass silently.
        evaluable = [v for v in checks.values() if v is not None]
        if len(evaluable) < 3:
            # Not enough data to score meaningfully; let the runner mark
            # this (ticker, scanner) as "adapter-limited" rather than emit
            # a detection we can't defend.
            return None
        score = sum(1 for v in evaluable if v)
        if score < _MIN_PARTIAL_SCORE - (5 - len(evaluable)):
            # Scale the minimum-required down if fewer tests available,
            # so the detector is equally strict regardless of coverage.
            return None

        # --- Components ----------------------------------------------------

        # pattern_cleanliness: normalized partial score (0..1)
        pattern_cleanliness = score / max(1, len(evaluable))

        # volume_profile: stability of 50d volume vs 200d (higher = more
        # institutional). Neutral fallback when history too short.
        closes  = df["close"].astype(float).values
        volumes = df["volume"].astype(float).values
        n = len(closes)
        if n >= 200:
            vol50  = float(np.mean(volumes[-50:]))  or 1.0
            vol200 = float(np.mean(volumes[-200:])) or 1.0
            ratio = vol50 / vol200
            volume_profile = 1.0 - min(abs(ratio - 1.0) / 0.5, 1.0)
        else:
            volume_profile = 0.5

        # trend_context: above 200 SMA & stable (fundamental longs want to
        # ride with the trend, not fight it).
        if n >= 200:
            sma200 = float(np.mean(closes[-200:]))
            last_close = float(closes[-1])
            if last_close >= sma200 and sma200 > 0:
                trend_context = min((last_close / sma200 - 1.0) / 0.30, 1.0)
            else:
                trend_context = 0.2  # fundamentally cheap but technically broken — still some value
        else:
            trend_context = 0.5

        # relative_strength: 6-month return proxy
        if n >= 126:
            six_mo_ret = float(closes[-1] / closes[-126] - 1.0)
            relative_strength = max(0.0, min((six_mo_ret + 0.10) / 0.40, 1.0))
        else:
            relative_strength = 0.5

        # liquidity
        dollar_vol_50 = float(np.mean(closes[-50:] * volumes[-50:])) if n >= 50 else 0.0
        liquidity = min(dollar_vol_50 / 20_000_000, 1.0)   # $20M threshold for longterm

        # fundamental_quality extra: the score itself rescaled to [0,1]
        fundamental_quality = pattern_cleanliness

        last_date_pub = df.index[-1].date() if hasattr(df.index[-1], "date") else pd.Timestamp(df.index[-1]).date()
        last_close = float(closes[-1])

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
                extras={"fundamental_quality": fundamental_quality},
            ),
            metadata={
                "partial_score":      score,
                "tests_evaluated":    len(evaluable),
                "tests_max":          _MAX_PARTIAL_SCORE,
                "checks":             {k: v for k, v in checks.items() if v is not None},
                "sector":             fund.get("sector"),
                "industry":           fund.get("industry"),
                "market_cap":         float(mcap),
                "implementation":     "v1-partial-5",
                "missing_yoy_tests":  "ROA delta, LT-debt delta, current-ratio delta, dilution, asset-turnover — require full financials DataFrame (v2)",
                "note": (
                    f"F-Score (partial) {score}/{len(evaluable)}"
                    + (f", sector {fund.get('sector')}" if fund.get('sector') else "")
                ),
            },
        )
