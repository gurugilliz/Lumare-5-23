"""
vcp — Volatility Contraction Pattern (Mark Minervini).

Criteria (simplified but faithful to the public methodology):
  1. BASE: ≥ 7 weeks (~35 trading days) of sideways or slightly upward action.
  2. CONTRACTIONS: ≥ 3 consecutive pullbacks, each STRICTLY TIGHTER than the
     last (measured peak-to-trough % decline within the pullback).
  3. VOLUME DRY-UP: average volume in the most recent contraction is lower
     than in earlier contractions (volume shelf contraction).
  4. TREND STACK: price above the 50 / 150 / 200 SMAs, and 50 > 150 > 200.
  5. NEAR PIVOT: last close within 5% of the base's high (the pivot point).

Attribution: Mark Minervini, "Trade Like a Stock Market Wizard" (2013),
"Think & Trade Like a Champion" (2016). The 50/150/200 stack is his
canonical "Trend Template" prerequisite.
"""
from __future__ import annotations

from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.registry import register as _register


_MIN_BASE_BARS         = 35    # ~7 weeks
_MAX_BASE_BARS         = 160   # ~32 weeks (longer bases still valid)
_MIN_CONTRACTIONS      = 3
_PIVOT_PROXIMITY       = 0.05  # last close within 5% of base high
_MIN_HISTORY_BARS      = 250   # need ≥ 200 for SMAs + base room


def _find_pivots(series: np.ndarray, order: int = 5) -> list[int]:
    """Return indices of local maxima with neighbor-distance ≥ order."""
    n = len(series)
    pivots: list[int] = []
    for i in range(order, n - order):
        window = series[i - order:i + order + 1]
        if series[i] == window.max() and series[i] > series[i - 1]:
            pivots.append(i)
    return pivots


def _find_contractions(
    highs: np.ndarray, lows: np.ndarray, base_start: int, base_end: int,
) -> list[tuple[int, int, float]]:
    """
    Walk the base from left to right, finding peak→trough pullback pairs.
    Returns list of (peak_idx, trough_idx, pullback_pct).
    """
    sub_high = highs[base_start:base_end + 1]
    sub_low  = lows[base_start:base_end + 1]
    if len(sub_high) < 8:
        return []

    contractions: list[tuple[int, int, float]] = []
    i = 0
    m = len(sub_high)
    while i < m - 2:
        # Advance to the next local peak
        peak_i = i
        while peak_i + 1 < m and sub_high[peak_i + 1] >= sub_high[peak_i]:
            peak_i += 1
        peak_price = sub_high[peak_i]
        # Then walk down to the next local trough
        trough_i = peak_i
        while trough_i + 1 < m and sub_low[trough_i + 1] <= sub_low[trough_i]:
            trough_i += 1
        if trough_i <= peak_i or peak_price <= 0:
            i = peak_i + 1
            continue
        trough_price = sub_low[trough_i]
        pullback = float((peak_price - trough_price) / peak_price)
        if pullback > 0.005:   # at least half a percent — ignore noise
            contractions.append((
                base_start + peak_i,
                base_start + trough_i,
                pullback,
            ))
        i = trough_i + 1
    return contractions


@_register
class VCP:
    scanner_id:        str = "swing.vcp"
    category:          str = "swing"
    display_name:      str = "VCP — Volatility Contraction Pattern"
    attribution:       str | None = "Mark Minervini"
    data_requirements: tuple[str, ...] = ("ohlcv_daily",)
    time_horizon:      str = "medium"

    def detect(
        self, ticker: str, as_of: date, data: dict[str, Any],
    ) -> Detection | None:
        df: pd.DataFrame = data.get("ohlcv_daily")
        if df is None or df.empty:
            raise ValueError("vcp: empty OHLCV")
        if len(df) < _MIN_HISTORY_BARS:
            return None

        closes  = df["close"].astype(float).values
        highs   = df["high"].astype(float).values
        lows    = df["low"].astype(float).values
        volumes = df["volume"].astype(float).values
        n = len(closes)
        last_close = float(closes[-1])

        # Trend stack filter — Minervini's Trend Template prerequisite.
        sma50  = float(np.mean(closes[-50:]))
        sma150 = float(np.mean(closes[-150:])) if n >= 150 else float(np.mean(closes[-100:]))
        sma200 = float(np.mean(closes[-200:]))
        if not (last_close > sma50 > sma150 > sma200):
            return None

        # Search base windows. The base ENDS at the last bar; we test several
        # candidate START bars and pick the longest that produces ≥3 strictly
        # decreasing contractions.
        base_end = n - 1
        best = None
        for base_len in range(_MAX_BASE_BARS, _MIN_BASE_BARS - 1, -5):
            base_start = base_end - base_len
            if base_start < 200:
                continue  # preserve room for the 200 SMA
            contractions = _find_contractions(highs, lows, base_start, base_end)
            if len(contractions) < _MIN_CONTRACTIONS:
                continue

            # Keep only the last `_MIN_CONTRACTIONS+1` contractions: pattern
            # must show monotonic tightening in the tail.
            tail = contractions[-max(_MIN_CONTRACTIONS, 4):]
            pulls = [c[2] for c in tail]
            strict_tighter = all(pulls[i] < pulls[i - 1] for i in range(1, len(pulls)))
            if not strict_tighter:
                continue

            base_high = float(highs[base_start:base_end + 1].max())
            if base_high <= 0:
                continue
            pivot_proximity = (base_high - last_close) / base_high
            if pivot_proximity > _PIVOT_PROXIMITY:
                continue

            # Volume dry-up: compare mean volume of the LAST contraction vs
            # the FIRST among the tail.
            first_pk, first_tr, _ = tail[0]
            last_pk,  last_tr,  _ = tail[-1]
            vol_early = float(np.mean(volumes[first_pk:first_tr + 1])) or 1.0
            vol_late  = float(np.mean(volumes[last_pk:last_tr + 1])) or 1.0
            vol_contraction = max(0.0, min(1.0 - vol_late / vol_early, 1.0))

            # Score components
            n_contractions = len(tail)
            cleanliness = min((n_contractions - 2) / 3.0, 1.0) * 0.5
            # Tightening magnitude — smaller final pullback wins
            tight_final = 1.0 - min(pulls[-1] / 0.20, 1.0)   # 20% pullback = 0
            cleanliness += 0.5 * max(0.0, tight_final)
            cleanliness = max(0.0, min(cleanliness, 1.0))

            volume_profile = vol_contraction

            # Trend context: stack width + distance above 200 SMA
            stack_gap  = min((sma50 / sma200 - 1.0) / 0.30, 1.0) if sma200 > 0 else 0.0
            above_200  = min((last_close / sma200 - 1.0) / 0.50, 1.0) if sma200 > 0 else 0.0
            trend_context = max(0.0, min(0.5 * stack_gap + 0.5 * above_200, 1.0))

            # Pivot proximity → 1.0 at 0% distance, 0 at 5%
            proximity_score = 1.0 - min(pivot_proximity / _PIVOT_PROXIMITY, 1.0)

            # Liquidity
            dollar_vol_50 = float(np.mean(closes[-50:] * volumes[-50:])) if n >= 50 else 0.0
            liquidity = min(dollar_vol_50 / 5_000_000, 1.0)

            candidate = {
                "base_len": base_len,
                "base_start": base_start,
                "n_contractions": n_contractions,
                "last_pull_pct": pulls[-1],
                "vol_contraction": vol_contraction,
                "pivot_proximity": pivot_proximity,
                "components": ScoreComponents(
                    pattern_cleanliness=cleanliness * 0.7 + proximity_score * 0.3,
                    volume_profile=volume_profile,
                    trend_context=trend_context,
                    relative_strength=0.5,
                    liquidity=liquidity,
                ),
                "contractions": tail,
                "base_high": base_high,
            }
            best = candidate
            break  # longest base matching the criteria

        if best is None:
            return None

        last_date_pub = df.index[-1].date() if hasattr(df.index[-1], "date") else pd.Timestamp(df.index[-1]).date()
        base_start_date = df.index[best["base_start"]].date() if hasattr(df.index[best["base_start"]], "date") else pd.Timestamp(df.index[best["base_start"]]).date()

        anchors = [
            Anchor(label="base_start", date=base_start_date, price=float(closes[best["base_start"]])),
            Anchor(label="base_high",  date=last_date_pub,   price=best["base_high"]),
            Anchor(label="pivot",      date=last_date_pub,   price=last_close),
        ]
        # One anchor per contraction trough for reproducibility of the geometry.
        for i, (pk, tr, _p) in enumerate(best["contractions"]):
            tr_date = df.index[tr].date() if hasattr(df.index[tr], "date") else pd.Timestamp(df.index[tr]).date()
            anchors.append(Anchor(
                label=f"contraction_{i+1}_trough",
                date=tr_date, price=float(lows[tr]),
            ))

        return Detection(
            scanner_id=self.scanner_id,
            ticker=ticker.upper(),
            as_of=as_of,
            anchors=tuple(anchors),
            components=best["components"],
            metadata={
                "base_bars": best["base_len"],
                "contractions": best["n_contractions"],
                "last_pullback_pct": round(best["last_pull_pct"] * 100, 2),
                "pivot_proximity_pct": round(best["pivot_proximity"] * 100, 2),
                "vol_contraction": round(best["vol_contraction"], 3),
                "note": (
                    f"{best['base_len']}-bar base with {best['n_contractions']} "
                    f"strictly tightening contractions, last pull "
                    f"{best['last_pull_pct']*100:.1f}%, close within "
                    f"{best['pivot_proximity']*100:.2f}% of pivot"
                ),
            },
        )
