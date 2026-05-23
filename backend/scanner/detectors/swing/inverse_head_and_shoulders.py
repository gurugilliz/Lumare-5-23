"""
inverse_head_and_shoulders — bullish bottom reversal.

Exact geometric mirror of head_and_shoulders.py, with:
  - three TROUGHS instead of three peaks (LS-low, head-LOWEST, RS-low)
  - neckline = line through the two PEAKS between troughs
  - trigger = first close to BREAK ABOVE the neckline on ≥ 1.5× volume
  - "was prior downtrend" reversal context instead of "was prior uptrend"
  - bullish `direction_hint`

Attribution: Edwards & Magee, "Technical Analysis of Stock Trends" —
inverse head & shoulders / H&S bottom, listed as the most reliable major
reversal pattern at a bear cycle's end.
"""
from __future__ import annotations

from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.registry import register as _register
from backend.scanner.detectors.swing.head_and_shoulders import (
    _local_maxima, _local_minima,
    _MIN_HISTORY_BARS, _PIVOT_ORDER, _MIN_SHOULDER_GAP_BARS,
    _MAX_PATTERN_BARS, _SHOULDER_SYMMETRY_TOL, _VOL_BREAKOUT_MULT,
)


@_register
class InverseHeadAndShoulders:
    scanner_id:        str = "swing.inverse_head_and_shoulders"
    category:          str = "swing"
    display_name:      str = "Inverse Head & Shoulders"
    attribution:       str | None = "Edwards & Magee"
    data_requirements: tuple[str, ...] = ("ohlcv_daily",)
    time_horizon:      str = "medium"

    def detect(
        self, ticker: str, as_of: date, data: dict[str, Any],
    ) -> Detection | None:
        df: pd.DataFrame = data.get("ohlcv_daily")
        if df is None or df.empty:
            raise ValueError("inverse_head_and_shoulders: empty OHLCV")
        if len(df) < _MIN_HISTORY_BARS:
            return None

        closes  = df["close"].astype(float).values
        highs   = df["high"].astype(float).values
        lows    = df["low"].astype(float).values
        volumes = df["volume"].astype(float).values
        n = len(closes)

        scan_start = max(0, n - _MAX_PATTERN_BARS - 10)
        highs_r = highs[scan_start:n]
        lows_r  = lows[scan_start:n]
        closes_r = closes[scan_start:n]

        troughs = _local_minima(lows_r, order=_PIVOT_ORDER)
        peaks   = _local_maxima(highs_r, order=_PIVOT_ORDER)
        if len(troughs) < 3 or len(peaks) < 2:
            return None

        best: dict | None = None
        for i_h in range(1, len(troughs) - 1):
            head_t_local = troughs[i_h]
            for i_ls in range(0, i_h):
                ls_t_local = troughs[i_ls]
                if head_t_local - ls_t_local < _MIN_SHOULDER_GAP_BARS:
                    continue
                for i_rs in range(i_h + 1, len(troughs)):
                    rs_t_local = troughs[i_rs]
                    if rs_t_local - head_t_local < _MIN_SHOULDER_GAP_BARS:
                        continue
                    if rs_t_local - ls_t_local > _MAX_PATTERN_BARS:
                        continue

                    ls_v = float(lows_r[ls_t_local])
                    head_v = float(lows_r[head_t_local])
                    rs_v = float(lows_r[rs_t_local])
                    # Head must be the LOWEST
                    if not (head_v < ls_v and head_v < rs_v):
                        continue

                    # Peaks between the troughs
                    peaks_ls_h = [p for p in peaks if ls_t_local < p < head_t_local]
                    peaks_h_rs = [p for p in peaks if head_t_local < p < rs_t_local]
                    if not peaks_ls_h or not peaks_h_rs:
                        continue
                    p_lsh_local = max(peaks_ls_h, key=lambda p: highs_r[p])
                    p_hrs_local = max(peaks_h_rs, key=lambda p: highs_r[p])
                    p_lsh = float(highs_r[p_lsh_local])
                    p_hrs = float(highs_r[p_hrs_local])

                    # Neckline through the two peaks; trigger = close above it
                    x1, x2 = p_lsh_local, p_hrs_local
                    if x2 == x1:
                        continue
                    slope = (p_hrs - p_lsh) / (x2 - x1)
                    intercept = p_lsh - slope * x1

                    trigger_local = len(highs_r) - 1
                    neckline_at_trigger = slope * trigger_local + intercept

                    # Shoulder depth below the neckline — symmetry test
                    ls_depth = (slope * ls_t_local + intercept) - ls_v
                    rs_depth = (slope * rs_t_local + intercept) - rs_v
                    if ls_depth <= 0 or rs_depth <= 0:
                        continue
                    asymmetry = abs(rs_depth - ls_depth) / ls_depth
                    if asymmetry > _SHOULDER_SYMMETRY_TOL:
                        continue

                    head_depth = (slope * head_t_local + intercept) - head_v
                    if head_depth <= 0:
                        continue

                    # Close must break ABOVE the neckline, and the break must
                    # be fresh (most recent below-bar within last 5 bars).
                    if closes_r[trigger_local] <= neckline_at_trigger:
                        continue
                    below_idx = None
                    for k in range(trigger_local, -1, -1):
                        neck_k = slope * k + intercept
                        if closes_r[k] <= neck_k:
                            below_idx = k
                            break
                    if below_idx is None or trigger_local - below_idx > 5:
                        continue

                    trigger_vol = float(volumes[scan_start + trigger_local])
                    avg_vol_50 = float(np.mean(volumes[max(0, scan_start + trigger_local - 50):scan_start + trigger_local])) or 1.0
                    breakout_mult = trigger_vol / avg_vol_50
                    if breakout_mult < _VOL_BREAKOUT_MULT:
                        continue

                    # For bullish reversal we WANT surging volume at the
                    # breakout (not declining volume through formation — that's
                    # the bearish-top fingerprint).
                    vol_ls = float(volumes[scan_start + ls_t_local])
                    vol_head = float(volumes[scan_start + head_t_local])
                    vol_rs = float(volumes[scan_start + rs_t_local])
                    rising_score = 0.0
                    if vol_rs >= vol_head:
                        rising_score += 0.5
                    if vol_rs >= vol_ls * 0.9:   # right shoulder on healthy vol
                        rising_score += 0.5

                    # Scoring ------------------------------------------------
                    symmetry_score = 1.0 - min(asymmetry / _SHOULDER_SYMMETRY_TOL, 1.0)
                    head_prominence = min((max(ls_v, rs_v) / head_v - 1.0) / 0.10, 1.0)
                    head_prominence = max(0.0, head_prominence)
                    pattern_cleanliness = 0.5 * symmetry_score + 0.5 * head_prominence

                    breakout_strength = max(0.0, min((breakout_mult - _VOL_BREAKOUT_MULT) / 2.0, 1.0))
                    volume_profile = 0.5 * rising_score + 0.5 * breakout_strength

                    # Reversal context: was the ticker previously in a downtrend?
                    if scan_start + ls_t_local >= 200:
                        sma200_at_ls = float(np.mean(closes[scan_start + ls_t_local - 200:scan_start + ls_t_local]))
                        was_downtrend = ls_v < sma200_at_ls
                    else:
                        was_downtrend = False
                    trend_context = 0.7 if was_downtrend else 0.3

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
                        "asymmetry":         asymmetry,
                        "head_prominence":   head_prominence,
                        "neckline_at_trigger": neckline_at_trigger,
                        "target_price":      neckline_at_trigger + head_depth,
                        "ls_idx":            scan_start + ls_t_local,
                        "head_idx":          scan_start + head_t_local,
                        "rs_idx":            scan_start + rs_t_local,
                        "p_lsh_idx":         scan_start + p_lsh_local,
                        "p_hrs_idx":         scan_start + p_hrs_local,
                        "breakout_mult":     breakout_mult,
                        "rising_vol_score":  rising_score,
                    }
                    if best is None or candidate["components"].pattern_cleanliness > best["components"].pattern_cleanliness:
                        best = candidate

        if best is None:
            return None

        def _pub(i: int) -> date:
            ix = df.index[i]
            return ix.date() if hasattr(ix, "date") else pd.Timestamp(ix).date()

        anchors = (
            Anchor(label="left_shoulder",   date=_pub(best["ls_idx"]),   price=float(lows[best["ls_idx"]])),
            Anchor(label="peak_lsh",        date=_pub(best["p_lsh_idx"]),price=float(highs[best["p_lsh_idx"]])),
            Anchor(label="head",            date=_pub(best["head_idx"]), price=float(lows[best["head_idx"]])),
            Anchor(label="peak_hrs",        date=_pub(best["p_hrs_idx"]),price=float(highs[best["p_hrs_idx"]])),
            Anchor(label="right_shoulder",  date=_pub(best["rs_idx"]),   price=float(lows[best["rs_idx"]])),
            Anchor(label="neckline_break",  date=_pub(n - 1),            price=float(closes[-1])),
            Anchor(label="measured_target", date=_pub(n - 1),            price=best["target_price"]),
        )

        return Detection(
            scanner_id=self.scanner_id,
            ticker=ticker.upper(),
            as_of=as_of,
            anchors=anchors,
            components=best["components"],
            metadata={
                "asymmetry_pct":        round(best["asymmetry"] * 100, 2),
                "head_prominence_pct":  round(best["head_prominence"] * 100 * 10.0, 2),
                "neckline_at_trigger":  round(float(best["neckline_at_trigger"]), 2),
                "target_price":         round(float(best["target_price"]), 2),
                "breakout_volume_mult": round(best["breakout_mult"], 2),
                "rising_volume":        best["rising_vol_score"] == 1.0,
                "direction_hint":       "bullish",
                "note": (
                    f"Inverse H&S, LS/head/RS symmetric within "
                    f"{best['asymmetry']*100:.1f}%, neckline broken @ "
                    f"${float(closes[-1]):.2f} on {best['breakout_mult']:.1f}x vol; "
                    f"measured target ${best['target_price']:.2f}"
                ),
            },
        )
