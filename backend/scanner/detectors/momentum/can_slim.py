"""
can_slim — O'Neil's CAN SLIM growth screen.

The full O'Neil methodology has 7 letters:

  C — Current quarterly EPS growth ≥ 25% YoY
  A — Annual EPS growth ≥ 25% (last 3 years)
  N — New high, new product, or new management (proxied: price within 15%
      of 52-week high OR breaking out to a new 52-week high)
  S — Supply & demand (small float + accumulation; proxied by volume
      expansion vs. 50-day average on up days)
  L — Leader, not laggard (RS percentile ≥ 80)
  I — Institutional sponsorship increasing (not cleanly available — scored
      as neutral 0.5 unless we later add a provider for the 13F delta)
  M — Market in a confirmed uptrend (ticker above 200 SMA is a reasonable
      per-ticker proxy here; the SPY-wide filter belongs at the runner
      level for a future Phase 6 "market health gate")

v1 scoring treats L and C as the hard gates; the other letters shape the
score rather than being strict pass/fail, because fundamentals data from
yfinance is sparse enough that a strict 7-letter filter produces zero
detections on most tickers.

Attribution: William O'Neil, "How to Make Money in Stocks" (2009).
"""
from __future__ import annotations

from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.registry import register as _register


_C_MIN_EPS_GROWTH_QOQ   = 0.25
_L_MIN_RS_PERCENTILE    = 80.0
_MIN_HISTORY_BARS       = 250


@_register
class CanSlim:
    scanner_id:        str = "momentum.can_slim"
    category:          str = "momentum"
    display_name:      str = "CAN SLIM Growth Screen"
    attribution:       str | None = "William O'Neil"
    data_requirements: tuple[str, ...] = (
        "ohlcv_daily", "fundamentals", "relative_strength",
    )
    time_horizon:      str = "long"

    def detect(
        self, ticker: str, as_of: date, data: dict[str, Any],
    ) -> Detection | None:
        df: pd.DataFrame = data.get("ohlcv_daily")
        if df is None or df.empty:
            raise ValueError("can_slim: empty OHLCV")
        if len(df) < _MIN_HISTORY_BARS:
            return None

        fund = data.get("fundamentals") or {}
        rs_df: pd.DataFrame | None = data.get("relative_strength")

        # C — hard gate
        eps_q = fund.get("eps_growth_qoq")
        if eps_q is None:
            return None
        if float(eps_q) < _C_MIN_EPS_GROWTH_QOQ:
            return None

        # L — hard gate
        rs_pct_val = None
        if rs_df is not None and "rs_percentile" in rs_df.columns:
            series = rs_df["rs_percentile"].dropna()
            if len(series) > 0:
                rs_pct_val = float(series.iloc[-1])
        if rs_pct_val is None:
            return None
        if rs_pct_val < _L_MIN_RS_PERCENTILE:
            return None

        closes  = df["close"].astype(float).values
        highs   = df["high"].astype(float).values
        volumes = df["volume"].astype(float).values
        n = len(closes)
        last_close = float(closes[-1])

        # M — above 200 SMA
        sma200 = float(np.mean(closes[-200:]))
        if last_close < sma200:
            return None

        # ---------- soft scoring components ----------

        # N — proximity to 52-wk high OR fresh breakout
        hi_52w = float(highs[-252:].max()) if n >= 252 else float(highs.max())
        proximity = (hi_52w - last_close) / hi_52w if hi_52w > 0 else 1.0
        n_score = 1.0 - min(proximity / 0.15, 1.0)   # 0% off high → 1; 15% off → 0

        # A — annual growth (yfinance exposes this as `eps_growth_annual` rough proxy;
        # missing is treated as "neutral 0.4" rather than "pass" so we stay honest).
        eps_a = fund.get("eps_growth_annual")
        if eps_a is None:
            a_score = 0.4
        else:
            a_score = max(0.0, min((float(eps_a) - 0.25) / 0.75, 1.0))   # 25%→0, 100%→1

        # S — supply/demand: volume on recent up days vs 50d avg
        avg_vol_50 = float(np.mean(volumes[-50:])) or 1.0
        last_5_up_vol = np.mean([
            float(volumes[-i]) for i in range(1, 6)
            if i < n and closes[-i] > closes[-i - 1]
        ]) if n > 6 else avg_vol_50
        s_score = max(0.0, min((last_5_up_vol / avg_vol_50 - 1.0) / 0.5, 1.0))   # 1.5x+ → 1

        # I — not available; neutral 0.5 pending an institutional sponsorship adapter
        i_score = 0.5

        # L is a hard gate BUT the excess over 80 still informs scoring.
        l_score = max(0.0, min((rs_pct_val - 80.0) / 20.0, 1.0))

        # M — above 200 SMA; how much above is the score
        m_score = max(0.0, min((last_close / sma200 - 1.0) / 0.50, 1.0))

        # ---------- map to canonical ScoreComponents ----------

        # pattern_cleanliness: how well the N+S+A letters align
        pattern_cleanliness = max(0.0, min(0.4 * n_score + 0.3 * s_score + 0.3 * a_score, 1.0))

        # volume_profile: the S component
        volume_profile = s_score

        # trend_context: M
        trend_context = m_score

        # relative_strength: L
        relative_strength = l_score

        # liquidity: dollar-volume floor
        dollar_vol_50 = float(np.mean(closes[-50:] * volumes[-50:]))
        liquidity = min(dollar_vol_50 / 5_000_000, 1.0)

        # fundamental_quality extra: AI-AI-I composite
        fundamental_quality = max(0.0, min(0.5 * a_score + 0.25 * i_score + 0.25 *
                                           (min(float(eps_q) / 0.5, 1.0)), 1.0))

        last_date_pub = df.index[-1].date() if hasattr(df.index[-1], "date") else pd.Timestamp(df.index[-1]).date()

        return Detection(
            scanner_id=self.scanner_id,
            ticker=ticker.upper(),
            as_of=as_of,
            anchors=(
                Anchor(label="current_close",  date=last_date_pub, price=last_close),
                Anchor(label="52w_high",       date=last_date_pub, price=hi_52w),
                Anchor(label="sma200",         date=last_date_pub, price=sma200),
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
                "eps_growth_qoq":    round(float(eps_q) * 100, 1),
                "eps_growth_annual": round(float(eps_a) * 100, 1) if eps_a is not None else None,
                "rs_percentile":     round(rs_pct_val, 1),
                "off_52w_high_pct":  round(proximity * 100, 2),
                "sector":            fund.get("sector"),
                "industry":          fund.get("industry"),
                "note": (
                    f"EPS QoQ +{float(eps_q)*100:.0f}%, RS %ile {rs_pct_val:.0f}, "
                    f"{proximity*100:.1f}% off 52w high"
                ),
            },
        )
