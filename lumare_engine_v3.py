"""
Lumare Signal Engine v3 — Regime-Aware Probabilistic Architecture
=================================================================

Architecture:
  1. REGIME ENGINE (computed first — controls everything downstream)
  2. CONDITIONAL SIGNAL ACTIVATION (engines only fire when relevant)
  3. MULTI-DIMENSIONAL SCORING (Structure × Timing × Participation)
  4. ASYMMETRIC PENALTIES (contradictions reduce score heavily)
  5. LIQUIDITY MAPPING (anticipate sweeps/reversals)
  6. PROBABILISTIC OUTPUT (not binary decisions)

Data Flow:
  market_data → regime_classification → active_engines → scoring → penalties → output
"""

import json
import os
import sys
from datetime import datetime
from pathlib import Path
from typing import Optional, Literal

import numpy as np
import pandas as pd


# ══════════════════════════════════════════════════════════════════════════════
#  THRESHOLD CALIBRATION
#  Fixed thresholds (65 LONG, 80 STRONG) sit above the 99th-percentile observed
#  score (~50). They rarely fire. Load calibrated, quantile-fit thresholds from
#  config/v3_threshold_calibration.json if available; else fall back to legacy.
# ══════════════════════════════════════════════════════════════════════════════

_LEGACY_THRESHOLDS = {
    "signal_thresholds": {"strong": 80.0, "standard": 65.0, "watch": 55.0, "no_trade_below": 55.0},
    "grade_thresholds": {
        "A+": 95, "A": 90, "A-": 85, "B+": 80, "B": 75, "B-": 70,
        "C+": 65, "C": 60, "D": 50, "F": 0,
    },
}

def _load_thresholds() -> dict:
    path = Path(__file__).resolve().parent / "config" / "v3_threshold_calibration.json"
    if not path.exists():
        return _LEGACY_THRESHOLDS
    try:
        with path.open("r", encoding="utf-8") as f:
            data = json.load(f)
        return {
            "signal_thresholds": data.get("signal_thresholds", _LEGACY_THRESHOLDS["signal_thresholds"]),
            "grade_thresholds": data.get("grade_thresholds", _LEGACY_THRESHOLDS["grade_thresholds"]),
            "_version": data.get("version"),
        }
    except (json.JSONDecodeError, OSError):
        return _LEGACY_THRESHOLDS

_THRESHOLDS = _load_thresholds()

# ══════════════════════════════════════════════════════════════════════════════
#  HELPERS
# ══════════════════════════════════════════════════════════════════════════════

def _ema(series: pd.Series, period: int) -> pd.Series:
    return series.ewm(span=period, adjust=False).mean()

def _sma(series: pd.Series, period: int) -> pd.Series:
    return series.rolling(period).mean()

def _rsi(series: pd.Series, period: int = 14) -> pd.Series:
    delta = series.diff()
    gain = delta.where(delta > 0, 0.0).rolling(period).mean()
    loss = (-delta.where(delta < 0, 0.0)).rolling(period).mean()
    rs = gain / loss.replace(0, 1e-10)
    return 100 - (100 / (1 + rs))

def _atr(df: pd.DataFrame, period: int = 14) -> pd.Series:
    h, l, c = df["high"], df["low"], df["close"].shift(1)
    tr = pd.concat([h - l, (h - c).abs(), (l - c).abs()], axis=1).max(axis=1)
    return tr.rolling(period).mean()

def _adx(df: pd.DataFrame, period: int = 14) -> dict:
    """
    Wilder's ADX — correctly implemented.

    The previous implementation used Wilder's ACCUMULATION formula
    (out = prev - prev/p + current) for the ADX series, which grows
    unboundedly instead of smoothing. That produced ADX values of
    200-400 (impossible; ADX is bounded [0,100]) and broke every
    downstream check that relied on ADX ≥ 25 meaning "trending."

    Correct method:
      - Smooth TR, +DM, -DM via Wilder accumulation (correct for sums)
      - Derive +DI, -DI, DX per bar from the smoothed sums
      - Smooth DX with Wilder AVERAGING (not accumulation) → ADX
    """
    high = df["high"].values.astype(float)
    low = df["low"].values.astype(float)
    close = df["close"].values.astype(float)
    n = len(high)
    if n < 2 * period + 1:
        return {"adx": 0.0, "plus_di": 0.0, "minus_di": 0.0, "trending": False}

    tr = np.zeros(n)
    pdm = np.zeros(n)
    mdm = np.zeros(n)
    for i in range(1, n):
        hl = high[i] - low[i]
        hpc = abs(high[i] - close[i - 1])
        lpc = abs(low[i] - close[i - 1])
        tr[i] = max(hl, hpc, lpc)
        up = high[i] - high[i - 1]
        down = low[i - 1] - low[i]
        pdm[i] = up if up > down and up > 0 else 0.0
        mdm[i] = down if down > up and down > 0 else 0.0

    # Wilder SUM smoothing for TR, +DM, -DM (correct — these are magnitudes).
    def _wilder_sum(arr: np.ndarray, p: int) -> np.ndarray:
        out = np.zeros(len(arr))
        out[p] = np.sum(arr[1 : p + 1])
        for i in range(p + 1, len(arr)):
            out[i] = out[i - 1] - out[i - 1] / p + arr[i]
        return out

    atr_s = _wilder_sum(tr, period)
    pdm_s = _wilder_sum(pdm, period)
    mdm_s = _wilder_sum(mdm, period)

    with np.errstate(divide="ignore", invalid="ignore"):
        pdi = np.where(atr_s > 0, 100.0 * pdm_s / atr_s, 0.0)
        mdi = np.where(atr_s > 0, 100.0 * mdm_s / atr_s, 0.0)
        dx = np.where((pdi + mdi) > 0, 100.0 * np.abs(pdi - mdi) / (pdi + mdi), 0.0)

    # Wilder AVERAGING for ADX (correct — DX is a rate, not a sum).
    # ADX[first] = mean of DX over the first valid `period` bars.
    # ADX[i]     = (ADX[i-1] * (period - 1) + DX[i]) / period
    adx_s = np.zeros(n)
    first_idx = 2 * period  # first index where both TR smoothing and DX smoothing are stable
    if first_idx < n:
        adx_s[first_idx] = float(np.nanmean(dx[period + 1 : first_idx + 1]))
        for i in range(first_idx + 1, n):
            adx_s[i] = (adx_s[i - 1] * (period - 1) + dx[i]) / period

    return {
        "adx": round(float(adx_s[-1]), 1),
        "plus_di": round(float(pdi[-1]), 1),
        "minus_di": round(float(mdi[-1]), 1),
        "trending": float(adx_s[-1]) >= 25,
    }


# ══════════════════════════════════════════════════════════════════════════════
#  STEP 1: REGIME ENGINE (computed FIRST — controls everything)
# ══════════════════════════════════════════════════════════════════════════════

class Regime:
    """Market regime classification."""
    def __init__(self):
        self.trend: Literal["uptrend", "downtrend", "range"] = "range"
        self.volatility: Literal["expansion", "contraction", "normal"] = "normal"
        self.structure: Literal["accumulation", "distribution", "breakout", "breakdown", "chop"] = "chop"
        self.strength: float = 0.0  # 0-1 confidence in regime classification
        self.details: dict = {}

def classify_regime(df: pd.DataFrame) -> Regime:
    """
    Classify market regime BEFORE any scoring.
    Uses: price vs MAs, ADX, Bollinger bandwidth, market structure.
    """
    r = Regime()
    close = df["close"].values.astype(float)
    high = df["high"].values.astype(float)
    low = df["low"].values.astype(float)
    current = float(close[-1])

    # ── Trend classification ──
    sma50 = float(_sma(pd.Series(close), 50).iloc[-1]) if len(close) >= 50 else current
    sma150 = float(_sma(pd.Series(close), 150).iloc[-1]) if len(close) >= 150 else current
    sma200 = float(_sma(pd.Series(close), 200).iloc[-1]) if len(close) >= 200 else current

    # Slope of 50 SMA (is it rising or falling?)
    sma50_series = _sma(pd.Series(close), 50)
    sma50_slope = float(sma50_series.iloc[-1] - sma50_series.iloc[-20]) / max(sma50_series.iloc[-20], 1) * 100 if len(close) >= 70 else 0

    above_50 = current > sma50
    above_200 = current > sma200
    sma_aligned_bull = sma50 > sma150 > sma200 if len(close) >= 200 else above_50
    sma_aligned_bear = sma50 < sma150 < sma200 if len(close) >= 200 else not above_50

    adx_data = _adx(df)
    adx_val = adx_data["adx"]
    pdi = adx_data.get("plus_di", 0.0)
    mdi = adx_data.get("minus_di", 0.0)

    # Strict-bull: every factor aligned. Gives highest-confidence uptrend.
    strict_bull = (
        sma_aligned_bull and above_50 and above_200 and sma50_slope > 0.5
    )
    strict_bear = (
        sma_aligned_bear and not above_50 and not above_200 and sma50_slope < -0.5
    )
    # Relaxed bull: price above long MA, +DI dominates, short MA not collapsing.
    # Catches "uptrend in pullback" (SPY down 2% from ATH but still above 200d).
    relaxed_bull = (
        above_200 and pdi > mdi + 3 and sma50_slope > -2.0
    )
    relaxed_bear = (
        not above_200 and mdi > pdi + 3 and sma50_slope < 2.0
    )

    if strict_bull:
        r.trend = "uptrend"
    elif strict_bear:
        r.trend = "downtrend"
    elif relaxed_bull:
        r.trend = "uptrend"
    elif relaxed_bear:
        r.trend = "downtrend"
    else:
        r.trend = "range"

    # ── Volatility classification ──
    bb_period = 20
    bb_sma = _sma(pd.Series(close), bb_period)
    bb_std = pd.Series(close).rolling(bb_period).std()
    bandwidth = ((bb_sma.iloc[-1] + 2*bb_std.iloc[-1]) - (bb_sma.iloc[-1] - 2*bb_std.iloc[-1])) / bb_sma.iloc[-1] * 100 if bb_sma.iloc[-1] > 0 else 5
    avg_bandwidth = float(((bb_sma + 2*bb_std) - (bb_sma - 2*bb_std)).div(bb_sma).mul(100).rolling(120).mean().iloc[-1]) if len(close) >= 140 else bandwidth

    if bandwidth < avg_bandwidth * 0.6:
        r.volatility = "contraction"
    elif bandwidth > avg_bandwidth * 1.4:
        r.volatility = "expansion"
    else:
        r.volatility = "normal"

    # ── Structure classification ──
    # Use Wyckoff-lite: price position, volume trend, swing analysis
    lookback = min(60, len(close) - 5)
    recent_high = float(np.max(high[-lookback:]))
    recent_low = float(np.min(low[-lookback:]))
    range_pct = (recent_high - recent_low) / recent_low * 100 if recent_low > 0 else 0

    # Volume trend
    vol = df["volume"].values.astype(float)
    vol_avg_recent = float(np.mean(vol[-20:])) if len(vol) >= 20 else float(np.mean(vol))
    vol_avg_prior = float(np.mean(vol[-60:-20])) if len(vol) >= 60 else vol_avg_recent
    vol_expanding = vol_avg_recent > vol_avg_prior * 1.2

    # HH/HL vs LH/LL
    swing_highs = []
    swing_lows = []
    for i in range(max(len(close)-lookback, 2), len(close)-2):
        if high[i] > high[i-1] and high[i] > high[i+1]:
            swing_highs.append(float(high[i]))
        if low[i] < low[i-1] and low[i] < low[i+1]:
            swing_lows.append(float(low[i]))

    hh = len(swing_highs) >= 2 and swing_highs[-1] > swing_highs[-2] if len(swing_highs) >= 2 else False
    hl = len(swing_lows) >= 2 and swing_lows[-1] > swing_lows[-2] if len(swing_lows) >= 2 else False
    lh = len(swing_highs) >= 2 and swing_highs[-1] < swing_highs[-2] if len(swing_highs) >= 2 else False
    ll = len(swing_lows) >= 2 and swing_lows[-1] < swing_lows[-2] if len(swing_lows) >= 2 else False

    if r.trend == "uptrend" and current > recent_high * 0.98 and vol_expanding:
        r.structure = "breakout"
    elif r.trend == "downtrend" and current < recent_low * 1.02 and vol_expanding:
        r.structure = "breakdown"
    elif r.trend == "uptrend" and lh and ll:
        r.structure = "distribution"
    elif r.trend == "downtrend" and hh and hl:
        r.structure = "accumulation"
    elif r.trend == "range" and hh and hl:
        r.structure = "accumulation"
    elif r.trend == "range" and lh and ll:
        r.structure = "distribution"
    elif range_pct < 10 and adx_val < 20:
        r.structure = "chop"
    else:
        r.structure = "chop"

    # ── Regime strength (confidence) ──
    strength_factors = []
    if adx_val >= 30: strength_factors.append(1.0)
    elif adx_val >= 25: strength_factors.append(0.7)
    elif adx_val >= 20: strength_factors.append(0.4)
    else: strength_factors.append(0.1)

    if sma_aligned_bull or sma_aligned_bear: strength_factors.append(0.8)
    else: strength_factors.append(0.3)

    if vol_expanding: strength_factors.append(0.7)
    else: strength_factors.append(0.4)

    r.strength = round(sum(strength_factors) / len(strength_factors), 2)

    r.details = {
        "adx": adx_data,
        "sma50": round(sma50, 2),
        "sma150": round(sma150, 2),
        "sma200": round(sma200, 2),
        "sma50_slope": round(sma50_slope, 2),
        "bandwidth": round(float(bandwidth), 2),
        "avg_bandwidth": round(float(avg_bandwidth), 2),
        "range_pct": round(range_pct, 1),
        "vol_expanding": vol_expanding,
        "swing_highs": swing_highs[-3:] if swing_highs else [],
        "swing_lows": swing_lows[-3:] if swing_lows else [],
        "hh": hh, "hl": hl, "lh": lh, "ll": ll,
    }

    return r


# ══════════════════════════════════════════════════════════════════════════════
#  STEP 2: REGIME-CONDITIONAL ENGINES
# ══════════════════════════════════════════════════════════════════════════════

def compute_structural_score(df: pd.DataFrame, regime: Regime) -> dict:
    """
    Structural Score (0-100): Stage, Wyckoff, market structure.
    Weighted by regime relevance.
    """
    close = df["close"].values.astype(float)
    high = df["high"].values.astype(float)
    low = df["low"].values.astype(float)
    current = float(close[-1])
    score = 0
    components = []

    # ── Weinstein Stage ──
    sma150 = _sma(pd.Series(close), 150) if len(close) >= 150 else _sma(pd.Series(close), 50)
    sma_val = float(sma150.iloc[-1])
    sma_slope = float(sma150.iloc[-1] - sma150.iloc[-10]) / max(abs(sma150.iloc[-10]), 1) * 100 if len(close) >= 160 else 0

    if current > sma_val and sma_slope > 0.3:
        stage = 2
        stage_pts = 30 if regime.trend == "uptrend" else 15  # Reduced in non-uptrend
        components.append(("Weinstein Stage 2 — advancing", True, stage_pts))
    elif current < sma_val and sma_slope < -0.3:
        stage = 4
        stage_pts = 30 if regime.trend == "downtrend" else 15
        components.append(("Weinstein Stage 4 — declining", True, stage_pts))
    elif abs(sma_slope) < 0.3 and abs(current - sma_val) / sma_val < 0.05:
        stage = 1 if current > sma_val * 0.97 else 3
        stage_pts = 10
        components.append((f"Weinstein Stage {stage} — basing", True, stage_pts))
    else:
        stage = 0
        stage_pts = 0
        components.append(("Weinstein Stage unclear", False, 0))
    score += stage_pts

    # ── Market structure (HH/HL or LH/LL) ──
    if regime.details.get("hh") and regime.details.get("hl"):
        pts = 25 if regime.trend == "uptrend" else 10
        components.append(("Higher Highs + Higher Lows — bullish structure", True, pts))
        score += pts
    elif regime.details.get("lh") and regime.details.get("ll"):
        pts = 25 if regime.trend == "downtrend" else 10
        components.append(("Lower Highs + Lower Lows — bearish structure", True, pts))
        score += pts
    else:
        components.append(("No clear swing structure", False, 0))

    # ── Minervini Template (only in uptrend) ──
    if regime.trend == "uptrend":
        sma50 = regime.details.get("sma50", current)
        sma200 = regime.details.get("sma200", current)
        minervini_checks = [
            current > sma50,
            current > float(regime.details.get("sma150", current)),
            current > sma200,
            sma50 > float(regime.details.get("sma150", 0)),
            regime.details.get("sma50_slope", 0) > 0,
        ]
        passed = sum(1 for c in minervini_checks if c)
        pts = min(20, passed * 4)
        components.append((f"Minervini Template {passed}/5", passed >= 3, pts))
        score += pts
    elif regime.trend == "downtrend":
        # Inverse Minervini for shorts
        sma50 = regime.details.get("sma50", current)
        below_all = current < sma50 and current < float(regime.details.get("sma200", current))
        pts = 15 if below_all else 0
        components.append(("Price below all MAs — bearish confirmation", below_all, pts))
        score += pts

    return {"score": min(100, score), "components": components, "stage": stage}


def compute_timing_score(df: pd.DataFrame, regime: Regime) -> dict:
    """
    Timing Score (0-100): RSI, MACD, TTM, ICT triggers.
    Context-dependent: RSI oversold means different things in trend vs range.
    """
    close = df["close"].values.astype(float)
    high = df["high"].values.astype(float)
    low = df["low"].values.astype(float)
    current = float(close[-1])
    score = 0
    components = []
    penalties = []

    # ── RSI (context-dependent) ──
    rsi_val = float(_rsi(pd.Series(close)).iloc[-1])

    if regime.trend == "uptrend":
        # In uptrend: RSI 40-60 = pullback entry zone (GOOD)
        if 40 <= rsi_val <= 60:
            pts = 15
            components.append((f"RSI {rsi_val:.0f} — pullback entry zone in uptrend", True, pts))
        elif rsi_val > 70:
            pts = 0
            penalties.append((f"RSI {rsi_val:.0f} — overbought in uptrend, wait for pullback", -5))
        elif rsi_val < 30:
            pts = 10
            components.append((f"RSI {rsi_val:.0f} — deeply oversold in uptrend, potential snap-back", True, pts))
        else:
            pts = 5
            components.append((f"RSI {rsi_val:.0f} — neutral", True, pts))
    elif regime.trend == "downtrend":
        if 40 <= rsi_val <= 60:
            pts = 15
            components.append((f"RSI {rsi_val:.0f} — bounce zone in downtrend (short entry)", True, pts))
        elif rsi_val < 30:
            pts = 0
            penalties.append((f"RSI {rsi_val:.0f} — oversold in downtrend, don't chase shorts", -5))
        else:
            pts = 5
            components.append((f"RSI {rsi_val:.0f}", True, pts))
    else:  # range
        if rsi_val < 30:
            pts = 15
            components.append((f"RSI {rsi_val:.0f} — oversold in range, mean reversion long", True, pts))
        elif rsi_val > 70:
            pts = 15
            components.append((f"RSI {rsi_val:.0f} — overbought in range, mean reversion short", True, pts))
        else:
            pts = 5
            components.append((f"RSI {rsi_val:.0f} — mid-range, no edge", True, pts))
    score += pts

    # ── MACD ──
    ema12 = _ema(pd.Series(close), 12)
    ema26 = _ema(pd.Series(close), 26)
    macd_line = ema12 - ema26
    signal_line = _ema(macd_line, 9)
    histogram = macd_line - signal_line
    macd_bull = float(macd_line.iloc[-1]) > float(signal_line.iloc[-1])
    hist_expanding = float(histogram.iloc[-1]) > float(histogram.iloc[-2]) if len(histogram) >= 2 else False

    if regime.trend == "uptrend" and macd_bull and hist_expanding:
        pts = 15
        components.append(("MACD bullish + expanding — momentum accelerating", True, pts))
    elif regime.trend == "downtrend" and not macd_bull and hist_expanding:
        pts = 15
        components.append(("MACD bearish + expanding — downside momentum", True, pts))
    elif macd_bull:
        pts = 8
        components.append(("MACD bullish", True, pts))
    else:
        pts = 3
        components.append(("MACD bearish", False, pts))
    score += pts

    # ── TTM Squeeze ──
    bb_sma = _sma(pd.Series(close), 20)
    bb_std = pd.Series(close).rolling(20).std()
    kc_atr = _atr(df, 20) if len(df) >= 20 else pd.Series(np.zeros(len(df)))
    bb_upper = bb_sma + 2 * bb_std
    bb_lower = bb_sma - 2 * bb_std
    kc_upper = bb_sma + 1.5 * kc_atr
    kc_lower = bb_sma - 1.5 * kc_atr

    squeeze_on = float(bb_upper.iloc[-1]) < float(kc_upper.iloc[-1]) if len(df) >= 20 else False
    momentum_bull = float(close[-1]) > float(bb_sma.iloc[-1]) if len(df) >= 20 else False

    if squeeze_on:
        # Squeeze is regime-dependent
        if regime.volatility == "contraction":
            pts = 20  # High value — breakout imminent from compression
            components.append(("TTM Squeeze ON in contracting volatility — explosive move pending", True, pts))
        else:
            pts = 10
            components.append(("TTM Squeeze ON", True, pts))
        score += pts
    elif regime.volatility == "expansion":
        # Just fired — direction matters
        pts = 12 if momentum_bull == (regime.trend == "uptrend") else 5
        components.append(("Post-squeeze expansion — momentum aligned" if pts > 5 else "Post-squeeze but direction unclear", True, pts))
        score += pts

    # ── ICT: FVG, Order Blocks, Liquidity Sweeps ──
    # Simplified: look for unfilled gaps and stop hunts
    fvg_found = False
    for i in range(len(close)-3, max(len(close)-20, 2), -1):
        if high[i-2] < low[i]:  # Bull FVG
            fvg_found = True
            break
        if low[i-2] > high[i]:  # Bear FVG
            fvg_found = True
            break

    if fvg_found:
        pts = 10 if regime.structure in ("accumulation", "breakout") else 5
        components.append(("ICT Fair Value Gap detected — structural reference", True, pts))
        score += pts

    # ── Divergence detection ──
    rsi_series = _rsi(pd.Series(close)).values
    bull_div = False
    bear_div = False
    if len(close) >= 30:
        # Check last 30 bars for divergence
        for i in range(len(close)-20, len(close)-3):
            if i < 2: continue
            # Bullish: price lower low, RSI higher low
            if close[i] < close[i-5] and rsi_series[i] > rsi_series[i-5]:
                bull_div = True
            if close[i] > close[i-5] and rsi_series[i] < rsi_series[i-5]:
                bear_div = True

    if bull_div and regime.trend != "uptrend":
        pts = 12
        components.append(("Bullish RSI Divergence — momentum shifting up", True, pts))
        score += pts
    if bear_div and regime.trend != "downtrend":
        penalties.append(("Bearish RSI Divergence — momentum fading", -4))

    return {"score": min(100, max(0, score)), "components": components, "penalties": penalties, "rsi": rsi_val, "macd_bull": macd_bull}


def compute_participation_score(df: pd.DataFrame, regime: Regime) -> dict:
    """
    Participation Score (0-100): Volume, OBV, CMF, VWAP.
    Measures institutional commitment to the move.
    """
    close = df["close"].values.astype(float)
    volume = df["volume"].values.astype(float)
    high = df["high"].values.astype(float)
    low = df["low"].values.astype(float)
    current = float(close[-1])
    score = 0
    components = []
    penalties = []

    # ── Volume ratio ──
    vol_20 = float(np.mean(volume[-20:])) if len(volume) >= 20 else float(np.mean(volume))
    vol_ratio = float(volume[-1]) / vol_20 if vol_20 > 0 else 1.0

    if vol_ratio >= 2.0:
        pts = 25
        components.append((f"Volume {vol_ratio:.1f}× average — strong institutional interest", True, pts))
    elif vol_ratio >= 1.5:
        pts = 18
        components.append((f"Volume {vol_ratio:.1f}× average — above normal", True, pts))
    elif vol_ratio >= 1.0:
        pts = 8
        components.append((f"Volume {vol_ratio:.1f}× average — normal", True, pts))
    else:
        pts = 0
        penalties.append((f"Volume {vol_ratio:.1f}× average — below normal, low conviction", -5))
    score += pts

    # ── OBV trend ──
    obv = np.zeros(len(close))
    for i in range(1, len(close)):
        if close[i] > close[i-1]: obv[i] = obv[i-1] + volume[i]
        elif close[i] < close[i-1]: obv[i] = obv[i-1] - volume[i]
        else: obv[i] = obv[i-1]

    obv_slope = float(np.polyfit(range(20), obv[-20:], 1)[0]) if len(obv) >= 20 else 0
    obv_rising = obv_slope > 0

    if regime.trend == "uptrend" and obv_rising:
        pts = 20
        components.append(("OBV rising in uptrend — volume confirms price", True, pts))
    elif regime.trend == "uptrend" and not obv_rising:
        pts = 0
        penalties.append(("OBV falling in uptrend — DIVERGENCE, institutions may be selling", -7))
    elif regime.trend == "downtrend" and not obv_rising:
        pts = 20
        components.append(("OBV falling in downtrend — confirms selling pressure", True, pts))
    elif regime.trend == "downtrend" and obv_rising:
        pts = 5
        components.append(("OBV rising in downtrend — potential accumulation", True, pts))
    else:
        pts = 10
        components.append(("OBV neutral", True, pts))
    score += pts

    # ── CMF ──
    hl_range = high - low
    clv = np.where(hl_range > 0, ((close - low) - (high - close)) / hl_range, 0)
    cmf = float(np.sum(clv[-20:] * volume[-20:]) / np.sum(volume[-20:])) if len(volume) >= 20 else 0

    if cmf > 0.1:
        pts = 20
        components.append((f"CMF +{cmf:.3f} — strong money inflow", True, pts))
    elif cmf > 0:
        pts = 12
        components.append((f"CMF +{cmf:.3f} — mild inflow", True, pts))
    elif cmf > -0.1:
        pts = 5
        components.append((f"CMF {cmf:.3f} — mild outflow", False, pts))
    else:
        pts = 0
        penalties.append((f"CMF {cmf:.3f} — strong money outflow", -5))
    score += pts

    # ── VWAP positioning ──
    typical = (high + low + close) / 3
    cum_vol = np.cumsum(volume)
    cum_tp_vol = np.cumsum(typical * volume)
    vwap = cum_tp_vol[-1] / cum_vol[-1] if cum_vol[-1] > 0 else current

    if regime.trend == "uptrend" and current > vwap:
        pts = 15
        components.append((f"Price above VWAP (${vwap:.2f}) — institutional support below", True, pts))
    elif regime.trend == "downtrend" and current < vwap:
        pts = 15
        components.append((f"Price below VWAP (${vwap:.2f}) — institutions selling above", True, pts))
    else:
        pts = 5
        components.append((f"VWAP ${vwap:.2f} — neutral positioning", True, pts))
    score += pts

    return {"score": min(100, max(0, score)), "components": components, "penalties": penalties, "vol_ratio": vol_ratio, "cmf": cmf, "obv_rising": obv_rising, "vwap": round(float(vwap), 2)}


# ══════════════════════════════════════════════════════════════════════════════
#  STEP 3: LIQUIDITY MAPPING
# ══════════════════════════════════════════════════════════════════════════════

def map_liquidity(df: pd.DataFrame, regime: Regime) -> dict:
    """Identify liquidity pools, equal highs/lows, stop clusters."""
    high = df["high"].values.astype(float)
    low = df["low"].values.astype(float)
    close = df["close"].values.astype(float)
    current = float(close[-1])

    lookback = min(60, len(close) - 2)

    # Equal highs (potential sell-side liquidity)
    equal_highs = []
    for i in range(len(high)-lookback, len(high)-1):
        for j in range(i+1, min(i+10, len(high))):
            if abs(high[i] - high[j]) / high[i] < 0.003:  # Within 0.3%
                equal_highs.append(round(float(high[i]), 2))
                break

    # Equal lows (potential buy-side liquidity)
    equal_lows = []
    for i in range(len(low)-lookback, len(low)-1):
        for j in range(i+1, min(i+10, len(low))):
            if abs(low[i] - low[j]) / low[i] < 0.003:
                equal_lows.append(round(float(low[i]), 2))
                break

    # Nearest liquidity above and below
    liq_above = [h for h in equal_highs if h > current]
    liq_below = [l for l in equal_lows if l < current]

    nearest_above = min(liq_above) if liq_above else None
    nearest_below = max(liq_below) if liq_below else None

    # Proximity to liquidity
    near_liquidity = False
    liq_bias = "neutral"
    if nearest_above and (nearest_above - current) / current < 0.02:
        near_liquidity = True
        liq_bias = "sweep_above_likely"  # Price may sweep stops above before reversing
    if nearest_below and (current - nearest_below) / current < 0.02:
        near_liquidity = True
        liq_bias = "sweep_below_likely"

    return {
        "equal_highs": list(set(equal_highs))[-5:],
        "equal_lows": list(set(equal_lows))[-5:],
        "nearest_above": nearest_above,
        "nearest_below": nearest_below,
        "near_liquidity": near_liquidity,
        "liquidity_bias": liq_bias,
    }


# ══════════════════════════════════════════════════════════════════════════════
#  STEP 4: COMPOSITE SCORING + PENALTIES
# ══════════════════════════════════════════════════════════════════════════════

def compute_composite(
    structural: dict, timing: dict, participation: dict,
    regime: Regime, liquidity: dict,
) -> dict:
    """
    Weighted composite with asymmetric penalties.
    Weights shift based on regime.
    """
    # ── Regime-dependent weights ──
    if regime.trend == "uptrend" and regime.structure == "breakout":
        w_struct, w_time, w_part = 0.30, 0.35, 0.35  # Timing + volume matter most on breakouts
    elif regime.trend == "uptrend":
        w_struct, w_time, w_part = 0.40, 0.35, 0.25  # Structure matters in trends
    elif regime.trend == "downtrend":
        w_struct, w_time, w_part = 0.35, 0.35, 0.30  # Participation confirms selling
    elif regime.structure == "chop":
        w_struct, w_time, w_part = 0.20, 0.45, 0.35  # Timing is everything in chop
    else:  # range
        w_struct, w_time, w_part = 0.30, 0.40, 0.30

    raw_score = (
        structural["score"] * w_struct +
        timing["score"] * w_time +
        participation["score"] * w_part
    )

    # ── Collect all penalties ──
    all_penalties = []
    all_penalties.extend(timing.get("penalties", []))
    all_penalties.extend(participation.get("penalties", []))

    # ── Regime contradiction penalties ──
    if regime.trend == "uptrend" and regime.structure == "distribution":
        all_penalties.append(("Uptrend but distribution structure — potential top", -7))
    if regime.trend == "downtrend" and regime.structure == "accumulation":
        all_penalties.append(("Downtrend but accumulation — potential bottom (don't short)", -7))
    if regime.volatility == "contraction" and regime.structure == "chop":
        all_penalties.append(("Low vol chop — no edge, sit on hands", -5))

    # ── Liquidity proximity adjustment ──
    if liquidity.get("near_liquidity"):
        if liquidity["liquidity_bias"] == "sweep_above_likely" and regime.trend != "uptrend":
            all_penalties.append(("Near equal highs — sweep likely before reversal", -4))
        elif liquidity["liquidity_bias"] == "sweep_below_likely" and regime.trend != "downtrend":
            all_penalties.append(("Near equal lows — sweep likely before reversal", -4))

    total_penalty = sum(p[1] for p in all_penalties)
    final_score = max(0, min(100, raw_score + total_penalty))

    # ── Regime soft caps (gentle — inform, don't block) ──
    if regime.structure == "distribution" and regime.trend != "downtrend":
        final_score = min(final_score, 75)  # Reduce confidence in distribution, don't kill
    if regime.structure == "chop" and regime.volatility == "contraction":
        final_score = min(final_score, 50)  # Cap everything in chop

    return {
        "raw_score": round(raw_score, 1),
        "penalties": all_penalties,
        "total_penalty": total_penalty,
        "final_score": round(final_score, 1),
        "weights": {"structural": w_struct, "timing": w_time, "participation": w_part},
        "sub_scores": {
            "structural": structural["score"],
            "timing": timing["score"],
            "participation": participation["score"],
        },
    }


# ══════════════════════════════════════════════════════════════════════════════
#  STEP 5: OUTPUT GENERATION
# ══════════════════════════════════════════════════════════════════════════════

def generate_output(
    df: pd.DataFrame, regime: Regime, composite: dict,
    structural: dict, timing: dict, participation: dict,
    liquidity: dict, ticker: str, timeframe: str,
) -> dict:
    """Generate Shardi-style 6-section probabilistic output."""
    close = df["close"].values.astype(float)
    high = df["high"].values.astype(float)
    low = df["low"].values.astype(float)
    volume = df["volume"].values.astype(float)
    current = float(close[-1])
    score = composite["final_score"]

    # ══ SHARDI-STYLE CALCULATIONS ══

    # 30-bar Linear Regression Slope (ATR-normalized)
    if len(close) >= 30:
        x = np.arange(30)
        slope = float(np.polyfit(x, close[-30:], 1)[0])
        atr_val = float(_atr(df).iloc[-1]) if len(df) >= 14 else current * 0.02
        lr_slope_norm = round(slope / atr_val, 2) if atr_val > 0 else 0
    else:
        lr_slope_norm = 0
        atr_val = current * 0.02

    # 20-bar and 50-bar returns
    ret_20 = round((current / float(close[-20]) - 1) * 100, 1) if len(close) >= 20 else 0
    ret_50 = round((current / float(close[-50]) - 1) * 100, 1) if len(close) >= 50 else 0

    # Modern Stage 2.0 (EMA50/SMA200/LR Slope)
    ema50 = float(_ema(pd.Series(close), 50).iloc[-1]) if len(close) >= 50 else current
    sma200 = float(_sma(pd.Series(close), 200).iloc[-1]) if len(close) >= 200 else current
    if current > ema50 and ema50 > sma200 and lr_slope_norm > 0:
        modern_stage = "Stage 2 — Advancing"
    elif current < ema50 and ema50 < sma200 and lr_slope_norm < 0:
        modern_stage = "Stage 4 — Declining"
    elif current > sma200 and lr_slope_norm >= -0.02:
        modern_stage = "Stage 1 — Basing (above SMA200)"
    else:
        modern_stage = "Stage 3 — Topping / Distribution"

    # Bollinger Band % position
    bb_sma = float(_sma(pd.Series(close), 20).iloc[-1]) if len(close) >= 20 else current
    bb_std = float(pd.Series(close).rolling(20).std().iloc[-1]) if len(close) >= 20 else current * 0.02
    bb_upper = bb_sma + 2 * bb_std
    bb_lower = bb_sma - 2 * bb_std
    bb_width = round((bb_upper - bb_lower) / bb_sma * 100, 1) if bb_sma > 0 else 0
    bb_pct = round((current - bb_lower) / (bb_upper - bb_lower) * 100, 0) if (bb_upper - bb_lower) > 0 else 50

    # Fibonacci grid (60-bar)
    lookback_fib = min(60, len(high) - 1)
    fib_high = float(np.max(high[-lookback_fib:]))
    fib_low = float(np.min(low[-lookback_fib:]))
    fib_range = fib_high - fib_low
    fib_position = round((current - fib_low) / fib_range * 100, 1) if fib_range > 0 else 50
    fib_levels = {}
    if fib_range > 0:
        for pct in [0, 23.6, 38.2, 50, 61.8, 78.6, 100]:
            fib_levels[f"{pct}%"] = round(fib_low + fib_range * pct / 100, 2)

    # 52-week range
    lookback_52w = min(252, len(high))
    w52_high = float(np.max(high[-lookback_52w:]))
    w52_low = float(np.min(low[-lookback_52w:]))
    pct_from_high = round((w52_high - current) / w52_high * 100, 1) if w52_high > 0 else 0

    # Key levels
    swing_highs = regime.details.get("swing_highs", [])
    swing_lows = regime.details.get("swing_lows", [])
    resistance = min([h for h in swing_highs if h > current], default=fib_high) if swing_highs else fib_high
    support = max([l for l in swing_lows if l < current], default=fib_low) if swing_lows else fib_low
    sma150 = float(_sma(pd.Series(close), 150).iloc[-1]) if len(close) >= 150 else current

    # Volume assessment
    vol_ratio = participation.get("vol_ratio", 1.0)
    vol_assessment = "thin" if vol_ratio < 0.5 else "below average" if vol_ratio < 1.0 else "average" if vol_ratio < 1.5 else "strong" if vol_ratio < 2.0 else "very strong"

    # Structure-based stops (Shardi-style: 1.5×ATR or structure, whichever tighter)
    atr_series = _atr(df)
    atr = float(atr_series.iloc[-1]) if len(atr_series) > 0 else current * 0.02
    atr_pct = round(atr / current * 100, 1)

    # Thesis invalidation
    invalidation = f"Composite Score drops below 50 or LR Slope turns {'negative' if lr_slope_norm > 0 else 'positive'}. Structural exit: weekly close below SMA150 (${sma150:.2f})."

    # ── Market bias ──
    if regime.trend == "uptrend" and score >= 50:
        bias = "bullish"
    elif regime.trend == "downtrend" and score >= 50:
        bias = "bearish"
    elif score >= 65:
        bias = "bullish" if timing.get("macd_bull") else "bearish"
    else:
        bias = "neutral"

    # ── Signal (calibrated thresholds from config/v3_threshold_calibration.json) ──
    _st = _THRESHOLDS["signal_thresholds"]
    if score >= _st["strong"]:
        signal = f"STRONG {'LONG' if bias == 'bullish' else 'SHORT'}"
    elif score >= _st["standard"]:
        signal = "LONG" if bias == "bullish" else "SHORT"
    elif score >= _st["watch"]:
        signal = "WATCH"
    else:
        signal = "NO TRADE"

    # ── Grade (calibrated) ──
    _gt = _THRESHOLDS["grade_thresholds"]
    grade = "F"
    for label in ("A+", "A", "A-", "B+", "B", "B-", "C+", "C", "D"):
        if label in _gt and score >= _gt[label]:
            grade = label
            break

    # ── Playbook type ──
    if regime.structure == "breakout" and bias == "bullish":
        playbook = "breakout_continuation"
    elif regime.trend == "uptrend" and timing.get("rsi", 50) < 45:
        playbook = "pullback_long"
    elif regime.trend == "downtrend" and timing.get("rsi", 50) > 55:
        playbook = "pullback_short"
    elif regime.trend == "range":
        playbook = "mean_reversion"
    elif regime.structure == "accumulation":
        playbook = "accumulation_entry"
    else:
        playbook = "no_setup"

    # ── Trade levels (ATR-based) ──
    atr_series = _atr(df)
    atr = float(atr_series.iloc[-1]) if len(atr_series) > 0 else current * 0.02

    if bias == "bullish":
        entry = current
        stop = current - atr * 2.5
        target1 = current + atr * 3  # ~1.2:1
        target2 = current + atr * 5  # ~2:1
        target3 = current + atr * 7.5  # ~3:1
    elif bias == "bearish":
        entry = current
        stop = current + atr * 2.5
        target1 = current - atr * 3
        target2 = current - atr * 5
        target3 = current - atr * 7.5
    else:
        entry = current; stop = current; target1 = current; target2 = current; target3 = current

    risk = abs(entry - stop)
    rr_1 = round(abs(target1 - entry) / risk, 1) if risk > 0 else 0
    rr_2 = round(abs(target2 - entry) / risk, 1) if risk > 0 else 0

    # ── Position sizing (based on score + conflicts) ──
    if score >= 80: size_rec = "Full position (A/B grade)"
    elif score >= 65: size_rec = "Half position (C grade)"
    elif score >= 55: size_rec = "Starter position only (D grade) — wait for confirmation"
    else: size_rec = "No position — sit on hands"

    conflict_penalty = len(composite.get("penalties", []))
    if conflict_penalty >= 3:
        size_rec = "Reduced size — multiple conflicts detected"

    # ── Confidence (ADX-adjusted) ──
    adx_val = regime.details.get("adx", {}).get("adx", 0)
    if adx_val >= 30: confidence = min(100, score * 1.12)
    elif adx_val >= 25: confidence = min(100, score * 1.05)
    elif adx_val < 18: confidence = score * 0.85
    else: confidence = score

    probability = round(min(99, max(5, confidence * 0.93 + 7)), 1)

    # ── Collect all evidence ──
    all_components = []
    all_components.extend([(c[0], c[1], c[2], "structural") for c in structural.get("components", [])])
    all_components.extend([(c[0], c[1], c[2], "timing") for c in timing.get("components", [])])
    all_components.extend([(c[0], c[1], c[2], "participation") for c in participation.get("components", [])])

    # ── Outlook narrative (Shardi-style) ──
    trend_label = "STRONG UPTREND" if score >= 75 and regime.trend == "uptrend" else \
                  "MODERATE UPTREND" if score >= 50 and regime.trend == "uptrend" else \
                  "STRONG DOWNTREND" if score >= 75 and regime.trend == "downtrend" else \
                  "MODERATE DOWNTREND" if score >= 50 and regime.trend == "downtrend" else \
                  "TRANSITIONAL"

    preferred_zone = f"Pullbacks toward ${support:.2f} on declining volume are the preferred buy zone." if bias == "bullish" else \
                     f"Rallies toward ${resistance:.2f} on declining volume are the preferred short zone." if bias == "bearish" else \
                     "No clear setup — wait for regime to resolve."

    structural_risk = f"Primary structural risk: a close below SMA150 (${sma150:.2f}) on volume." if bias == "bullish" else \
                      f"Primary structural risk: a close above SMA150 (${sma150:.2f}) on volume." if bias == "bearish" else \
                      "No directional thesis active."

    narrative = (
        f"Short-term: {'trend intact' if score >= 50 else 'no clear trend'} "
        f"(Composite Score {score:.0f}/100, {trend_label}). "
        f"RSI {'has room to run' if 40 < timing.get('rsi', 50) < 70 else 'extended'}; "
        f"MACD is {'supportive' if timing.get('macd_bull') else 'bearish'}. "
        f"{preferred_zone} {structural_risk} "
        f"Volume is {vol_assessment} ({vol_ratio:.1f}× average) — "
        f"{'moves on low volume lack conviction' if vol_ratio < 1.0 else 'volume supports the move'}."
    )

    return {
        "ticker": ticker,
        "timeframe": timeframe,
        "timestamp": datetime.now().isoformat(),

        # ── SIGNAL (top-level) ──
        "signal": signal,
        "signal_label": signal,
        "grade": grade,
        "composite_score": round(score, 1),
        "score": round(score, 1),
        "confidence": round(confidence, 1),
        "probability": probability,
        "bias": bias,
        "playbook": playbook,
        "direction": "bullish" if bias == "bullish" else "bearish" if bias == "bearish" else "neutral",
        "position_size": size_rec,

        # ── 1. TREND SECTION (Shardi-style) ──
        "trend": {
            "composite_score": round(score, 1),
            "label": trend_label,
            "minervini_passed": structural.get("stage", 0) == 2,  # simplified
            "lr_slope_norm": lr_slope_norm,
            "lr_regime": "trending" if abs(lr_slope_norm) > 0.05 else "choppy/non-trending",
            "return_20bar": ret_20,
            "return_50bar": ret_50,
            "adx": regime.details.get("adx", {}),
            "modern_stage": modern_stage,
        },

        # ── 2. MOMENTUM SECTION ──
        "momentum": {
            "rsi": timing.get("rsi", 50),
            "rsi_zone": "bullish (above 50)" if timing.get("rsi", 50) > 50 else "bearish (below 50)",
            "macd_bull": timing.get("macd_bull", False),
            "macd_status": "bullish — histogram expanding" if timing.get("macd_bull") else "bearish",
        },

        # ── 3. VOLATILITY SECTION ──
        "volatility": {
            "bb_pct_position": bb_pct,
            "bb_width": bb_width,
            "bb_midline": round(bb_sma, 2),
            "atr_dollar": round(atr, 2),
            "atr_pct": atr_pct,
            "vol_regime": regime.volatility,
        },

        # ── 4. KEY LEVELS SECTION ──
        "key_levels": {
            "resistance": round(resistance, 2),
            "resistance_pct": round((resistance - current) / current * 100, 1),
            "support": round(support, 2),
            "support_pct": round((current - support) / current * 100, 1),
            "fib_grid": fib_levels,
            "fib_position_pct": fib_position,
            "week52_high": round(w52_high, 2),
            "week52_low": round(w52_low, 2),
            "pct_from_52w_high": pct_from_high,
            "sma150": round(sma150, 2),
            "sma200": round(float(sma200), 2),
        },

        # ── 5. OUTLOOK SECTION ──
        "narrative": narrative,
        "outlook": narrative,

        # ── 6. RISK SECTION ──
        "entry": round(entry, 2),
        "stop": round(stop, 2),
        "target": round(target2, 2),
        "target_1": round(target1, 2),
        "target_2": round(target2, 2),
        "target_3": round(target3, 2),
        "rr": f"{rr_2}:1",
        "rr_conservative": rr_1,
        "rr_standard": rr_2,
        "atr": round(atr, 2),
        "invalidation": invalidation,

        # ── REGIME ──
        "regime": {
            "trend": regime.trend,
            "volatility": regime.volatility,
            "structure": regime.structure,
            "strength": regime.strength,
        },

        # ── SCORING BREAKDOWN ──
        "structural_score": composite["sub_scores"]["structural"],
        "timing_score": composite["sub_scores"]["timing"],
        "participation_score": composite["sub_scores"]["participation"],
        "trend_score": composite["sub_scores"]["structural"],
        "signal_score": composite["final_score"],
        "weights": composite["weights"],
        "raw_score": composite["raw_score"],
        "penalties": composite["penalties"],
        "total_penalty": composite["total_penalty"],

        # ── EVIDENCE ──
        "components": all_components,
        "checklist": [{"label": c[0], "pass": c[1], "points": c[2], "tag": "CONFIRM" if c[1] else "FAIL"} for c in all_components],
        "early_warnings": [p[0] for p in composite.get("penalties", []) if p[1] < 0],
        "liquidity": liquidity,

        # ── RAW INDICATORS ──
        "indicators": {
            "rsi": timing.get("rsi", 50),
            "rsi_zone": "bullish" if timing.get("rsi", 50) > 50 else "bearish",
            "macd_bullish": timing.get("macd_bull", False),
            "macd_hist_direction": "expanding" if timing.get("macd_bull") else "contracting",
            "stack": "full bull" if regime.trend == "uptrend" else "full bear" if regime.trend == "downtrend" else "mixed",
            "volume_ratio": participation.get("vol_ratio", 1.0),
            "volume_strong": participation.get("vol_ratio", 1.0) >= 1.5,
            "cmf": participation.get("cmf", 0),
            "cmf_positive": participation.get("cmf", 0) > 0,
            "obv_rising": participation.get("obv_rising", False),
            "atr": round(atr, 2),
            "atr_pct": atr_pct,
        },
        "adx": regime.details.get("adx", {}),
        "vwap": participation.get("vwap", current),
        "vol_ratio": participation.get("vol_ratio", 1.0),
    }


# ══════════════════════════════════════════════════════════════════════════════
#  MAIN ENTRY POINT
# ══════════════════════════════════════════════════════════════════════════════

def analyze_v3(ticker: str, timeframe: str = "1d") -> dict:
    """
    Full regime-aware probabilistic analysis.

    Flow: data → regime → conditional engines → scoring → penalties → output
    """
    import yfinance as yf

    # ── Fetch data ──
    period_map = {"1m": "7d", "5m": "60d", "15m": "60d", "1h": "2y", "4h": "2y", "1d": "5y", "1wk": "10y", "1mo": "max"}
    period = period_map.get(timeframe, "2y")
    df = yf.download(ticker, period=period, interval=timeframe, progress=False)

    if df.empty:
        return {"error": f"No data for {ticker}", "signal": "ERROR"}

    if isinstance(df.columns, pd.MultiIndex):
        df.columns = [c[0].lower() for c in df.columns]
    else:
        df.columns = [c.lower() for c in df.columns]

    if len(df) < 50:
        return {"error": f"Not enough data ({len(df)} bars)", "signal": "ERROR"}

    print(f"\n  LUMARE v3 — {ticker} [{timeframe}]")
    print(f"  {len(df)} bars | Last: ${float(df['close'].iloc[-1]):.2f}")

    # ── Step 1: Regime ──
    print("  1. Classifying regime...")
    regime = classify_regime(df)
    print(f"     Trend: {regime.trend} | Vol: {regime.volatility} | Structure: {regime.structure} | Strength: {regime.strength}")

    # ── Step 2: Conditional engines ──
    print("  2. Running conditional engines...")
    structural = compute_structural_score(df, regime)
    timing = compute_timing_score(df, regime)
    participation = compute_participation_score(df, regime)
    print(f"     Structural: {structural['score']} | Timing: {timing['score']} | Participation: {participation['score']}")

    # ── Step 3: Liquidity mapping ──
    print("  3. Mapping liquidity...")
    liquidity = map_liquidity(df, regime)

    # ── Step 4: Composite scoring ──
    print("  4. Computing composite score...")
    composite = compute_composite(structural, timing, participation, regime, liquidity)
    print(f"     Raw: {composite['raw_score']} | Penalties: {composite['total_penalty']} | Final: {composite['final_score']}")

    # ── Step 5: Generate output ──
    print("  5. Generating output...")
    output = generate_output(df, regime, composite, structural, timing, participation, liquidity, ticker, timeframe)
    print(f"     Signal: {output['signal']} | Grade: {output['grade']} | Score: {output['score']} | Bias: {output['bias']}")
    print(f"     Playbook: {output['playbook']}")
    print(f"     Entry: ${output['entry']} | Stop: ${output['stop']} | Target: ${output['target_2']}")

    if composite['penalties']:
        print(f"     Penalties:")
        for p in composite['penalties']:
            print(f"       {p[1]:+d} {p[0]}")

    return output


# ══════════════════════════════════════════════════════════════════════════════
#  CLI TEST
# ══════════════════════════════════════════════════════════════════════════════

if __name__ == "__main__":
    import sys
    ticker = sys.argv[1] if len(sys.argv) > 1 else "NVDA"
    tf = sys.argv[2] if len(sys.argv) > 2 else "1d"
    import json

    result = analyze_v3(ticker, tf)
    if "error" not in result:
        print(f"\n{'='*60}")
        print(json.dumps({
            "signal": result["signal"], "grade": result["grade"],
            "score": result["score"], "confidence": result["confidence"],
            "probability": result["probability"],
            "bias": result["bias"], "playbook": result["playbook"],
            "regime": f"{result['regime']['trend']} / {result['regime']['volatility']} / {result['regime']['structure']}",
            "structural": result["structural_score"],
            "timing": result["timing_score"],
            "participation": result["participation_score"],
            "penalties": result["total_penalty"],
            "entry": result["entry"], "stop": result["stop"],
            "target": result["target_2"], "rr": result["rr_standard"],
            "position_size": result["position_size"],
        }, indent=2))
