"""
altman_z_score — bankruptcy distance classifier.

Source: Edward Altman, "Financial Ratios, Discriminant Analysis and the
Prediction of Corporate Bankruptcy" (1968). The original multi-variate
discriminant predicting bankruptcy within 2 years using 5 ratios:

  Z = 1.2·X1 + 1.4·X2 + 3.3·X3 + 0.6·X4 + 1.0·X5

Where:
  X1 = Working Capital / Total Assets
  X2 = Retained Earnings / Total Assets
  X3 = EBIT / Total Assets
  X4 = Market Cap / Total Liabilities
  X5 = Revenue / Total Assets

Interpretation thresholds (Altman's original):
  Z > 2.99  → SAFE zone       (low bankruptcy probability)
  1.81 < Z ≤ 2.99 → GRAY zone (caution)
  Z ≤ 1.81  → DISTRESS zone   (elevated bankruptcy risk)

The detector fires in TWO modes depending on direction:

  1. SAFE-LONG detection: Z >= 2.99 → quality filter for longs. Passes
     means "this is a fundamentally solvent ticker," which is a baseline
     input to OTHER longs.
  2. DISTRESS detection: Z <= 1.81 → short candidate or avoid-long flag.
     `direction_hint: "bearish"` in metadata.

v1 implementation note:
  yfinance info exposes `totalAssets`, `totalDebt`, `workingCapital`,
  `retainedEarnings`, `totalRevenue`, `marketCap` — most of Z's inputs.
  EBIT isn't directly present; we use EBITDA as a proxy (upward-biased ~5%
  for capital-intensive sectors). Detections with missing critical fields
  return None rather than stubbing.

References:
  - Altman (1968, 2000 revised Z'-score), still the most-cited
    bankruptcy-prediction model half a century later.
  - Campbell, Hilscher, & Szilagyi (2008) confirm Altman-type discriminants
    carry forward-looking signal in equity returns as well.
"""
from __future__ import annotations

from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.registry import register as _register


_Z_SAFE_THRESHOLD     = 2.99
_Z_DISTRESS_THRESHOLD = 1.81
_MIN_MARKET_CAP       = 500_000_000
_MIN_HISTORY_BARS     = 60


def _compute_z(fund: dict) -> float | None:
    """Return Altman Z or None if inputs too sparse."""
    ta  = fund.get("total_assets")
    wc  = fund.get("working_capital")
    re_ = fund.get("retained_earnings")
    ebit = fund.get("ebit")                  # EBITDA proxy on yfinance
    mcap = fund.get("market_cap")
    td  = fund.get("total_debt")
    rev = fund.get("revenue_ttm")

    # Total Liabilities: yfinance doesn't expose directly. Use total_debt as
    # a best-available proxy (misses non-debt liabilities but is
    # conservative for X4 since it inflates X4 vs. truth).
    total_liab = td

    if any(v is None for v in (ta, wc, re_, ebit, mcap, total_liab, rev)):
        return None
    try:
        ta = float(ta); wc = float(wc); re_ = float(re_); ebit = float(ebit)
        mcap = float(mcap); total_liab = float(total_liab); rev = float(rev)
    except Exception:
        return None
    if ta <= 0 or total_liab <= 0:
        return None

    x1 = wc    / ta
    x2 = re_   / ta
    x3 = ebit  / ta
    x4 = mcap  / total_liab
    x5 = rev   / ta
    z = 1.2 * x1 + 1.4 * x2 + 3.3 * x3 + 0.6 * x4 + 1.0 * x5
    return float(z)


@_register
class AltmanZScore:
    scanner_id:        str = "longterm.altman_z_score"
    category:          str = "longterm"
    display_name:      str = "Altman Z-Score (distress + safe)"
    attribution:       str | None = "Edward Altman (1968)"
    data_requirements: tuple[str, ...] = ("ohlcv_daily", "fundamentals")
    time_horizon:      str = "long"

    def detect(
        self, ticker: str, as_of: date, data: dict[str, Any],
    ) -> Detection | None:
        df: pd.DataFrame = data.get("ohlcv_daily")
        if df is None or df.empty:
            raise ValueError("altman_z_score: empty OHLCV")
        if len(df) < _MIN_HISTORY_BARS:
            return None

        fund = data.get("fundamentals") or {}
        mcap = fund.get("market_cap")
        if mcap is None or float(mcap) < _MIN_MARKET_CAP:
            return None

        z = _compute_z(fund)
        if z is None:
            return None

        # Decide zone + direction hint
        if z >= _Z_SAFE_THRESHOLD:
            zone = "safe"
            direction_hint = "bullish"
            # pattern_cleanliness = how DEEP into safe zone we are
            pattern_cleanliness = min((z - _Z_SAFE_THRESHOLD) / 3.0, 1.0)
        elif z <= _Z_DISTRESS_THRESHOLD:
            zone = "distress"
            direction_hint = "bearish"
            # pattern_cleanliness = how DEEP into distress we are
            # z=1.81 -> 0, z=-1 -> 1
            pattern_cleanliness = min((_Z_DISTRESS_THRESHOLD - z) / 2.8, 1.0)
            pattern_cleanliness = max(0.0, pattern_cleanliness)
        else:
            # Gray zone — don't fire; no actionable signal.
            return None

        closes  = df["close"].astype(float).values
        volumes = df["volume"].astype(float).values
        n = len(closes)

        # volume_profile: stability — same helper as piotroski/fcf_yield
        if n >= 200:
            vol50  = float(np.mean(volumes[-50:]))  or 1.0
            vol200 = float(np.mean(volumes[-200:])) or 1.0
            ratio = vol50 / vol200
            volume_profile = 1.0 - min(abs(ratio - 1.0) / 0.5, 1.0)
        else:
            volume_profile = 0.5

        # trend_context: aligned with the direction_hint?
        last_close = float(closes[-1])
        sma200 = float(np.mean(closes[-200:])) if n >= 200 else last_close
        above = last_close >= sma200

        if direction_hint == "bullish":
            trend_context = min(max(0.0, (last_close / sma200 - 1.0) / 0.30), 1.0) if above else 0.3
        else:  # bearish / distress
            trend_context = min(max(0.0, (sma200 / last_close - 1.0) / 0.30), 1.0) if not above else 0.3

        # relative_strength: 6-month return (positive = bullish alignment,
        # negative = bearish alignment)
        if n >= 126:
            six_mo_ret = float(closes[-1] / closes[-126] - 1.0)
            if direction_hint == "bullish":
                relative_strength = max(0.0, min((six_mo_ret + 0.10) / 0.40, 1.0))
            else:
                relative_strength = max(0.0, min((-six_mo_ret + 0.10) / 0.40, 1.0))
        else:
            relative_strength = 0.5

        # liquidity
        dollar_vol_50 = float(np.mean(closes[-50:] * volumes[-50:])) if n >= 50 else 0.0
        liquidity = min(dollar_vol_50 / 20_000_000, 1.0)

        # fundamental_quality extra: Z-score "safety margin" normalized
        fundamental_quality = pattern_cleanliness

        last_date_pub = df.index[-1].date() if hasattr(df.index[-1], "date") else pd.Timestamp(df.index[-1]).date()

        return Detection(
            scanner_id=self.scanner_id,
            ticker=ticker.upper(),
            as_of=as_of,
            anchors=(
                Anchor(label="current_close", date=last_date_pub, price=last_close),
            ),
            components=ScoreComponents(
                pattern_cleanliness=max(0.0, min(pattern_cleanliness, 1.0)),
                volume_profile=volume_profile,
                trend_context=trend_context,
                relative_strength=relative_strength,
                liquidity=liquidity,
                extras={"fundamental_quality": max(0.0, min(fundamental_quality, 1.0))},
            ),
            metadata={
                "z_score":        round(z, 3),
                "zone":           zone,
                "direction_hint": direction_hint,
                "market_cap":     float(mcap),
                "sector":         fund.get("sector"),
                "industry":       fund.get("industry"),
                "thresholds":     {"safe": _Z_SAFE_THRESHOLD, "distress": _Z_DISTRESS_THRESHOLD},
                "ebit_source":    "EBITDA proxy (yfinance)",
                "note": (
                    f"Altman Z {z:.2f} → {zone} zone "
                    f"({direction_hint}); "
                    f"thresholds SAFE≥{_Z_SAFE_THRESHOLD}, DISTRESS≤{_Z_DISTRESS_THRESHOLD}"
                ),
            },
        )
