"""
head_and_shoulders — classic bearish distribution top.

Geometry:
  1. LEFT SHOULDER: a local high (LS).
  2. HEAD: a HIGHER local high, roughly symmetric distance after LS.
  3. RIGHT SHOULDER: a third local high, lower than the head. Textbook says
     right shoulder height is similar to left shoulder — we require within
     ±15% of the left shoulder, measured from the neckline.
  4. NECKLINE: line connecting the two troughs between LS-H and H-RS.
  5. VOLUME: declining through the formation; breakdown bar on ≥ 1.5× avg
     volume is the trigger.
  6. TRIGGER: the most recent close is the first close to break BELOW the
     (extrapolated) neckline on confirming volume.

References:
  - Edwards & Magee, "Technical Analysis of Stock Trends" (11th ed.), ch. on
    H&S Top. "The most reliable of all major reversal patterns."
  - Bulkowski, "Encyclopedia of Chart Patterns" (2005) — head & shoulders
    top: performance rank #1 of reversal patterns, avg decline ~18%.
"""
from __future__ import annotations

from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.registry import register as _register


_MIN_HISTORY_BARS        = 80
_PIVOT_ORDER             = 5     # bars on each side for local extreme
_MIN_SHOULDER_GAP_BARS   = 4     # min spacing between consecutive pivots
_MAX_PATTERN_BARS        = 120   # LS to trigger should be within this
_SHOULDER_SYMMETRY_TOL   = 0.15  # RS within ±15% of LS (measured from neckline)
_VOL_BREAKOUT_MULT       = 1.5


def _local_maxima(series: np.ndarray, order: int = 5) -> list[int]:
    out: list[int] = []
    n = len(series)
    for i in range(order, n - order):
        window = series[i - order:i + order + 1]
        if series[i] == window.max() and series[i] > series[i - 1]:
            out.append(i)
    return out


def _local_minima(series: np.ndarray, order: int = 5) -> list[int]:
    out: list[int] = []
    n = len(series)
    for i in range(order, n - order):
        window = series[i - order:i + order + 1]
        if series[i] == window.min() and series[i] < series[i - 1]:
            out.append(i)
    return out


@_register
class HeadAndShoulders:
    scanner_id:        str = "swing.head_and_shoulders"
    category:          str = "swing"
    display_name:      str = "Head & Shoulders Top"
    attribution:       str | None = "Edwards & Magee"
    data_requirements: tuple[str, ...] = ("ohlcv_daily",)
    time_horizon:      str = "medium"

    def detect(
        self, ticker: str, as_of: date, data: dict[str, Any],
    ) -> Detection | None:
        df: pd.DataFrame = data.get("ohlcv_daily")
        if df is None or df.empty:
            raise ValueError("head_and_shoulders: empty OHLCV")
        if len(df) < _MIN_HISTORY_BARS:
            return None

        closes  = df["close"].astype(float).values
        highs   = df["high"].astype(float).values
        lows    = df["low"].astype(float).values
        volumes = df["volume"].astype(float).values
        n = len(closes)

        # Only inspect the most recent portion of the series for pattern geometry.
        scan_start = max(0, n - _MAX_PATTERN_BARS - 10)
        region = slice(scan_start, n)

        highs_r = highs[region]
        lows_r  = lows[region]
        closes_r = closes[region]

        peaks = _local_maxima(highs_r, order=_PIVOT_ORDER)
        troughs = _local_minima(lows_r, order=_PIVOT_ORDER)
        if len(peaks) < 3 or len(troughs) < 2:
            return None

        # We need: LS_peak < head_peak > RS_peak, in chronological order,
        # with two troughs sandwiched between the three peaks.
        best: dict | None = None
        for i_h in range(1, len(peaks) - 1):
            head_p_local = peaks[i_h]
            for i_ls in range(0, i_h):
                ls_p_local = peaks[i_ls]
                if head_p_local - ls_p_local < _MIN_SHOULDER_GAP_BARS:
                    continue
                for i_rs in range(i_h + 1, len(peaks)):
                    rs_p_local = peaks[i_rs]
                    if rs_p_local - head_p_local < _MIN_SHOULDER_GAP_BARS:
                        continue
                    # RS must be the RIGHTMOST shoulder — last peak before trigger.
                    # We'll enforce that by only accepting when trigger is
                    # within `_MAX_PATTERN_BARS` of ls_p_local.
                    if rs_p_local - ls_p_local > _MAX_PATTERN_BARS:
                        continue

                    ls_p = float(highs_r[ls_p_local])
                    head_p = float(highs_r[head_p_local])
                    rs_p = float(highs_r[rs_p_local])
                    if not (head_p > ls_p and head_p > rs_p):
                        continue

                    # Find the two troughs BETWEEN LS-head and head-RS.
                    troughs_ls_h = [t for t in troughs if ls_p_local < t < head_p_local]
                    troughs_h_rs = [t for t in troughs if head_p_local < t < rs_p_local]
                    if not troughs_ls_h or not troughs_h_rs:
                        continue
                    # Pick the deepest trough in each gap for the neckline.
                    t_lsh_local = min(troughs_ls_h, key=lambda t: lows_r[t])
                    t_hrs_local = min(troughs_h_rs, key=lambda t: lows_r[t])
                    t_lsh = float(lows_r[t_lsh_local])
                    t_hrs = float(lows_r[t_hrs_local])

                    # Neckline: straight line through (t_lsh, lsh_price) and
                    # (t_hrs, hrs_price). Extrapolate to the current bar.
                    x1 = t_lsh_local
                    x2 = t_hrs_local
                    if x2 == x1:
                        continue
                    slope = (t_hrs - t_lsh) / (x2 - x1)
                    intercept = t_lsh - slope * x1

                    trigger_local = len(highs_r) - 1
                    neckline_at_trigger = slope * trigger_local + intercept

                    # Shoulder height from neckline baseline — symmetry test.
                    ls_height_from_neck = ls_p - (slope * ls_p_local + intercept)
                    rs_height_from_neck = rs_p - (slope * rs_p_local + intercept)
                    if ls_height_from_neck <= 0 or rs_height_from_neck <= 0:
                        continue
                    asymmetry = abs(rs_height_from_neck - ls_height_from_neck) / ls_height_from_neck
                    if asymmetry > _SHOULDER_SYMMETRY_TOL:
                        continue

                    # Head height from neckline — used for target projection
                    head_height_from_neck = head_p - (slope * head_p_local + intercept)
                    if head_height_from_neck <= 0:
                        continue

                    # Trigger: TODAY's close must be below the neckline, AND
                    # the most recent bar above-neckline must have been recent
                    # (avoid stale breaks).
                    if closes_r[trigger_local] >= neckline_at_trigger:
                        continue
                    # Find the most recent bar where close was >= neckline.
                    # Require it to be within the last 5 bars (fresh break).
                    above_idx = None
                    for k in range(trigger_local, -1, -1):
                        neck_k = slope * k + intercept
                        if closes_r[k] >= neck_k:
                            above_idx = k
                            break
                    if above_idx is None or trigger_local - above_idx > 5:
                        continue

                    # Volume checks
                    trigger_vol = float(volumes[scan_start + trigger_local])
                    avg_vol_50 = float(np.mean(volumes[max(0, scan_start + trigger_local - 50):scan_start + trigger_local])) or 1.0
                    breakdown_mult = trigger_vol / avg_vol_50
                    if breakdown_mult < _VOL_BREAKOUT_MULT:
                        continue

                    # Volume decline through formation (spec: volume should
                    # DECLINE across LS → head → RS).
                    vol_ls_peak = float(volumes[scan_start + ls_p_local])
                    vol_head    = float(volumes[scan_start + head_p_local])
                    vol_rs      = float(volumes[scan_start + rs_p_local])
                    declining_score = 0.0
                    if vol_ls_peak > 0:
                        # 0.5 for head≤LS, 0.5 for RS≤head
                        if vol_head <= vol_ls_peak:
                            declining_score += 0.5
                        if vol_rs <= vol_head:
                            declining_score += 0.5

                    # Scoring ------------------------------------------------
                    symmetry_score = 1.0 - min(asymmetry / _SHOULDER_SYMMETRY_TOL, 1.0)
                    head_prominence = min((head_p / max(ls_p, rs_p) - 1.0) / 0.10, 1.0)
                    head_prominence = max(0.0, head_prominence)
                    pattern_cleanliness = 0.5 * symmetry_score + 0.5 * head_prominence

                    # Breakdown strength: multiplier over the 1.5× floor
                    breakdown_strength = max(0.0, min((breakdown_mult - _VOL_BREAKOUT_MULT) / 2.0, 1.0))
                    volume_profile = 0.5 * declining_score + 0.5 * breakdown_strength

                    # Trend context — for a bearish setup, we REWARD tickers
                    # that had previously been in an uptrend (only then is
                    # this a reversal, not a continuation of a downtrend).
                    if scan_start + ls_p_local >= 200:
                        sma200_at_ls = float(np.mean(closes[scan_start + ls_p_local - 200:scan_start + ls_p_local]))
                        was_uptrend = ls_p > sma200_at_ls
                    else:
                        was_uptrend = False
                    trend_context = 0.7 if was_uptrend else 0.3

                    # Liquidity
                    dollar_vol_50 = float(np.mean(closes[-50:] * volumes[-50:])) if n >= 50 else 0.0
                    liquidity = min(dollar_vol_50 / 5_000_000, 1.0)

                    candidate = {
                        "components": ScoreComponents(
                            pattern_cleanliness=max(0.0, min(pattern_cleanliness, 1.0)),
                            volume_profile=max(0.0, min(volume_profile, 1.0)),
                            trend_context=trend_context,
                            relative_strength=0.5,
                            liquidity=liquidity,
                        ),
                        "asymmetry":     asymmetry,
                        "head_prominence": head_prominence,
                        "neckline_at_trigger": neckline_at_trigger,
                        "target_price":  neckline_at_trigger - head_height_from_neck,
                        "ls_idx":        scan_start + ls_p_local,
                        "head_idx":      scan_start + head_p_local,
                        "rs_idx":        scan_start + rs_p_local,
                        "t_lsh_idx":     scan_start + t_lsh_local,
                        "t_hrs_idx":     scan_start + t_hrs_local,
                        "breakdown_mult": breakdown_mult,
                        "declining_vol_score": declining_score,
                    }
                    if best is None or candidate["components"].pattern_cleanliness > best["components"].pattern_cleanliness:
                        best = candidate

        if best is None:
            return None

        def _pub(i: int) -> date:
            ix = df.index[i]
            return ix.date() if hasattr(ix, "date") else pd.Timestamp(ix).date()

        anchors = (
            Anchor(label="left_shoulder",  date=_pub(best["ls_idx"]),   price=float(highs[best["ls_idx"]])),
            Anchor(label="trough_lsh",     date=_pub(best["t_lsh_idx"]),price=float(lows[best["t_lsh_idx"]])),
            Anchor(label="head",           date=_pub(best["head_idx"]), price=float(highs[best["head_idx"]])),
            Anchor(label="trough_hrs",     date=_pub(best["t_hrs_idx"]),price=float(lows[best["t_hrs_idx"]])),
            Anchor(label="right_shoulder", date=_pub(best["rs_idx"]),   price=float(highs[best["rs_idx"]])),
            Anchor(label="neckline_break", date=_pub(n - 1),            price=float(closes[-1])),
            Anchor(label="measured_target",date=_pub(n - 1),            price=best["target_price"]),
        )

        return Detection(
            scanner_id=self.scanner_id,
            ticker=ticker.upper(),
            as_of=as_of,
            anchors=anchors,
            components=best["components"],
            metadata={
                "asymmetry_pct":       round(best["asymmetry"] * 100, 2),
                "head_prominence_pct": round(best["head_prominence"] * 100 * 10.0, 2),
                "neckline_at_trigger": round(float(best["neckline_at_trigger"]), 2),
                "target_price":        round(float(best["target_price"]), 2),
                "breakdown_volume_mult": round(best["breakdown_mult"], 2),
                "declining_volume":    best["declining_vol_score"] == 1.0,
                "direction_hint":      "bearish",
                "note": (
                    f"H&S top, LS/head/RS symmetric within "
                    f"{best['asymmetry']*100:.1f}%, neckline broken @ "
                    f"${float(closes[-1]):.2f} on {best['breakdown_mult']:.1f}x vol; "
                    f"measured target ${best['target_price']:.2f}"
                ),
            },
        )
