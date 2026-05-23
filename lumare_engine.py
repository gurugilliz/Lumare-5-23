#!/usr/bin/env python3
"""
lumare_engine.py — V1 engine (DEPRECATED but still load-bearing)
================================================================
Lumare Trading Signal Analysis Engine — V1.

Combines five analytical frameworks into a single conviction-scored JSON signal:
  1. Weinstein Stage Engine     — 30-week SMA stage classification
  2. Indicator Engine           — EMA/RSI/MACD/OBV/CMF/ATR/TTM Squeeze
  3. ICT Structure Engine       — Order Blocks, FVGs, Liquidity Sweeps, MSS
  4. Wyckoff Engine             — Events, phases, accumulation/distribution
  5. Conviction Scorer          — Point-based scoring → signal label
  6. Signal Output              — Structured JSON
  7. Narrative Generator        — Plain-English 2-3 sentence summary

⚠️  DEPRECATED 2026-04-19 — new work should target `lumare_engine_v3.py` or
    the split engines under `backend/core/*`. This file still has ~10 callers
    across `backend/bot/*`, `backend/api/app.py`, `backend/api/signal_api.py`,
    `backend/core/unified_engine.py`, `scripts/optimize_signal.py`,
    `scripts/deep_optimize.py`, and `test_engine.py`. Ripping it out requires
    a careful per-caller migration (Phase 5). Until then:

      - Don't add NEW callers to V1. Prefer V3 or the `backend/core/*` engines.
      - Existing callers inside app.py are already guarded as fallbacks.
      - When deleting a caller, run `pytest` and the frontend smoke to catch
        any regression before committing.

Migration roadmap: docs/ROADMAP.md §4.6.6 (engine consolidation).

Usage:
    from lumare_engine import analyze
    result = analyze("NVDA", "1d")
"""

import yfinance as yf
import pandas as pd
import numpy as np
import json
from datetime import datetime
from typing import Optional


# ══════════════════════════════════════════════════════════════════════════════
#  DATA FETCHING
# ══════════════════════════════════════════════════════════════════════════════

def fetch_data(ticker: str, timeframe: str = "1d") -> pd.DataFrame:
    """
    Pull OHLCV data from yfinance.  Period is chosen to guarantee enough
    history for the longest indicator (SMA200 on daily → ~200 bars minimum,
    plus buffer for Wyckoff pattern search).
    """
    period_map = {
        "1m":  "7d",
        "5m":  "60d",
        "15m": "60d",
        "30m": "60d",
        "1h":  "730d",
        "4h":  "730d",
        "1d":  "5y",
        "1wk": "15y",
        "1mo": "30y",
    }
    period = period_map.get(timeframe, "5y")

    ticker_obj = yf.Ticker(ticker)
    df = ticker_obj.history(period=period, interval=timeframe, auto_adjust=True)

    if df is None or df.empty:
        raise ValueError(f"No data returned for '{ticker}' on interval '{timeframe}'")

    # Normalise column names; drop adj_close / dividends / splits if present
    df.columns = [c.lower().replace(" ", "_") for c in df.columns]
    keep = [c for c in ["open", "high", "low", "close", "volume"] if c in df.columns]
    df = df[keep].dropna()

    if len(df) < 60:
        raise ValueError(
            f"Insufficient data for '{ticker}' ({len(df)} bars). "
            "Ticker may be delisted or too new."
        )

    return df


# ══════════════════════════════════════════════════════════════════════════════
#  SHARED MATHS HELPERS
# ══════════════════════════════════════════════════════════════════════════════

def _ema(series: pd.Series, period: int) -> pd.Series:
    return series.ewm(span=period, adjust=False).mean()


def _sma(series: pd.Series, period: int) -> pd.Series:
    return series.rolling(window=period).mean()


def _atr(df: pd.DataFrame, period: int = 14) -> pd.Series:
    """Average True Range — Wilder's smoothing (EMA-style)."""
    hl  = df["high"] - df["low"]
    hpc = (df["high"] - df["close"].shift(1)).abs()
    lpc = (df["low"]  - df["close"].shift(1)).abs()
    tr  = pd.concat([hl, hpc, lpc], axis=1).max(axis=1)
    return tr.ewm(span=period, adjust=False).mean()


def _rsi(series: pd.Series, period: int = 14) -> pd.Series:
    delta     = series.diff()
    gain      = delta.clip(lower=0)
    loss      = (-delta).clip(lower=0)
    avg_gain  = gain.ewm(span=period, adjust=False).mean()
    avg_loss  = loss.ewm(span=period, adjust=False).mean()
    rs        = avg_gain / avg_loss.replace(0, np.nan)
    return 100 - (100 / (1 + rs))


def _linreg_slope(series: pd.Series, lookback: int = 10) -> float:
    """
    Normalised linear-regression slope over the last `lookback` bars.
    Returns slope as a % of the mean value so it is scale-independent.
    """
    y = series.dropna().tail(lookback).values
    if len(y) < 2:
        return 0.0
    x = np.arange(len(y), dtype=float)
    m = np.polyfit(x, y, 1)[0]
    mean_val = np.mean(y)
    return float((m / mean_val * 100) if mean_val != 0 else 0.0)


def _obv(close: pd.Series, volume: pd.Series) -> pd.Series:
    """Vectorised On-Balance Volume."""
    direction = np.sign(close.diff().fillna(0))
    return (volume * direction).cumsum()


def _swing_points(df: pd.DataFrame, n: int = 3) -> tuple:
    """
    Identify swing highs and swing lows using an n-bar pivot window.
    Returns (swing_highs_series, swing_lows_series) — NaN where not a pivot.
    """
    h = df["high"]
    l = df["low"]
    sh = h[(h == h.rolling(2 * n + 1, center=True).max())]
    sl = l[(l == l.rolling(2 * n + 1, center=True).min())]
    return sh, sl


# ══════════════════════════════════════════════════════════════════════════════
#  1.  WEINSTEIN STAGE ENGINE
# ══════════════════════════════════════════════════════════════════════════════

def weinstein_stage_engine(df: pd.DataFrame, timeframe: str = "1d") -> dict:
    """
    Stan Weinstein Stage Analysis.

    Stage definitions:
        1 → Basing / Accumulation  (SMA flat, price oscillating around it)
        2 → Advancing / Markup     (price > rising SMA)
        3 → Topping / Distribution (SMA flattening after Stage 2)
        4 → Declining / Markdown   (price < falling SMA)

    Sub-stages (early / mid / late) are determined by distance from the SMA
    and the steepness of the slope.

    For daily data:  30 weeks ≈ 150 trading days.
    For weekly data: 30-period SMA is used directly.
    """
    # ------------------------------------------------------------------
    # Period selection
    # ------------------------------------------------------------------
    if timeframe in ("1wk", "1mo"):
        sma_period = 30
        vol_period = 30
    else:
        # 30 weeks × 5 trading days = 150 bars
        sma_period = 150
        vol_period = 150

    close  = df["close"]
    volume = df["volume"]

    sma_30w  = _sma(close,  sma_period)
    vol_avg  = _sma(volume, vol_period)

    curr_close   = close.iloc[-1]
    curr_sma     = sma_30w.iloc[-1]
    curr_vol     = volume.iloc[-1]
    curr_vol_avg = vol_avg.iloc[-1]

    # Slope of the 30-week SMA (normalised %)
    sma_slope = _linreg_slope(sma_30w, 10)
    SLOPE_FLAT_THRESH = 0.08   # < this absolute value → "flat"

    price_above_sma = curr_close > curr_sma
    sma_rising  = sma_slope >  SLOPE_FLAT_THRESH
    sma_falling = sma_slope < -SLOPE_FLAT_THRESH
    sma_flat    = not sma_rising and not sma_falling

    # ------------------------------------------------------------------
    # Stage classification
    # ------------------------------------------------------------------
    if price_above_sma and sma_rising:
        stage, trend = 2, "bullish"
    elif not price_above_sma and sma_falling:
        stage, trend = 4, "bearish"
    elif price_above_sma and (sma_flat or sma_falling):
        stage, trend = 3, "topping"
    else:
        # Price below or at SMA with flat or rising slope → basing
        stage, trend = 1, "basing"

    # ------------------------------------------------------------------
    # Sub-stage  (early / mid / late)
    # ------------------------------------------------------------------
    pct_from_sma = (curr_close - curr_sma) / curr_sma * 100

    if stage == 2:
        if pct_from_sma < 2 or sma_slope < 0.15:
            sub_stage = "early"
        elif pct_from_sma > 20:
            sub_stage = "late"
        else:
            sub_stage = "mid"

    elif stage == 4:
        if abs(pct_from_sma) < 2 or abs(sma_slope) < 0.15:
            sub_stage = "early"
        elif abs(pct_from_sma) > 20:
            sub_stage = "late"
        else:
            sub_stage = "mid"

    elif stage == 1:
        # Late Stage 1 → SMA turning up, approaching breakout
        sub_stage = "late" if sma_slope > 0 else "mid"

    else:  # Stage 3
        # Early Stage 3 → SMA still rising slightly; Late → SMA already flat/falling
        sub_stage = "early" if sma_slope > 0 else "late"

    # ------------------------------------------------------------------
    # Volume trend vs 30-week average
    # ------------------------------------------------------------------
    vol_ratio = float(curr_vol / curr_vol_avg) if curr_vol_avg > 0 else 1.0

    # Is volume trending up over the last 5 bars vs the 5 bars before that?
    recent_vol = volume.tail(5).mean()
    prior_vol  = volume.iloc[-10:-5].mean()
    vol_trending_up = bool(recent_vol > prior_vol)

    # Volume confirms the move when it's above average AND trending up
    vol_confirmed = bool(vol_ratio > 1.0 and vol_trending_up)

    return {
        "stage":             stage,
        "sub_stage":         sub_stage,
        "trend":             trend,
        "sma_30w":           round(float(curr_sma), 2),
        "sma_slope_pct":     round(sma_slope, 3),
        "pct_from_sma":      round(pct_from_sma, 2),
        "volume_multiplier": round(vol_ratio, 2),
        "volume_trending_up": vol_trending_up,
        "volume_confirmed":  vol_confirmed,
        "description":       f"Stage {stage} ({sub_stage}) — {trend.title()}",
    }


# ══════════════════════════════════════════════════════════════════════════════
#  1b. MINERVINI TREND TEMPLATE
# ══════════════════════════════════════════════════════════════════════════════

def minervini_trend_template(df: pd.DataFrame) -> dict:
    """
    Mark Minervini's Trend Template — 8 criteria for identifying
    the highest-quality uptrends. Used by Shardi/SignaTrading.

    All 8 must pass for a "perfect" trend setup.
    Score: 0-100 based on how many criteria pass + quality.
    """
    try:
        close = df["close"].values.astype(float)
        high = df["high"].values.astype(float)
        low = df["low"].values.astype(float)
        current = float(close[-1])

        # Moving averages
        ema50 = float(_ema(pd.Series(close), 50).iloc[-1])
        sma150 = float(_sma(pd.Series(close), 150).iloc[-1]) if len(close) >= 150 else float(np.mean(close[-100:]))
        sma200 = float(_sma(pd.Series(close), 200).iloc[-1]) if len(close) >= 200 else float(np.mean(close[-150:]))

        # SMA200 slope (is it rising?)
        sma200_20ago = float(_sma(pd.Series(close[:-20]), 200).iloc[-1]) if len(close) >= 220 else sma200
        sma200_rising = sma200 > sma200_20ago

        # 52-week high/low
        lookback_252 = min(252, len(close))
        week52_high = float(np.max(high[-lookback_252:]))
        week52_low = float(np.min(low[-lookback_252:]))

        pct_above_52w_low = ((current - week52_low) / week52_low * 100) if week52_low > 0 else 0
        pct_below_52w_high = ((week52_high - current) / week52_high * 100) if week52_high > 0 else 0

        # The 8 criteria
        criteria = {
            "price_above_ema50": current > ema50,
            "price_above_sma150": current > sma150,
            "price_above_sma200": current > sma200,
            "ema50_above_sma150": ema50 > sma150,
            "sma150_above_sma200": sma150 > sma200,
            "sma200_rising_1mo": sma200_rising,
            "price_25pct_above_52w_low": pct_above_52w_low >= 25,
            "price_within_25pct_of_52w_high": pct_below_52w_high <= 25,
        }

        passed = sum(1 for v in criteria.values() if v)
        total = len(criteria)

        # Trend score (0-100)
        base_score = (passed / total) * 80  # 8/8 = 80
        # Bonus for quality
        if passed == 8:
            base_score += 20  # Perfect template = 100
        elif passed >= 7:
            base_score += 10
        elif passed >= 6:
            base_score += 5

        # Trend label
        if passed == 8:
            label = "STRONG UPTREND"
        elif passed >= 6:
            label = "MODERATE UPTREND"
        elif passed >= 4:
            label = "WEAK UPTREND"
        elif passed >= 2:
            label = "TRANSITIONAL"
        else:
            label = "DOWNTREND"

        # 20-bar momentum surge
        if len(close) >= 20:
            surge_20 = (current / float(close[-20]) - 1) * 100
        else:
            surge_20 = 0

        return {
            "criteria": criteria,
            "passed": passed,
            "total": total,
            "trend_score": round(min(100, base_score), 1),
            "label": label,
            "ema50": round(ema50, 2),
            "sma150": round(sma150, 2),
            "sma200": round(sma200, 2),
            "sma200_rising": sma200_rising,
            "week52_high": round(week52_high, 2),
            "week52_low": round(week52_low, 2),
            "pct_above_52w_low": round(pct_above_52w_low, 1),
            "pct_below_52w_high": round(pct_below_52w_high, 1),
            "surge_20bar": round(surge_20, 1),
        }
    except Exception:
        return {"criteria": {}, "passed": 0, "total": 8, "trend_score": 0, "label": "ERROR"}


# ══════════════════════════════════════════════════════════════════════════════
#  2.  INDICATOR ENGINE
# ══════════════════════════════════════════════════════════════════════════════

def indicator_engine(df: pd.DataFrame) -> dict:
    """
    Calculate all technical indicators.

    Outputs:
        EMA21 / EMA50 / SMA200 stack status
        RSI 14 with divergence flags
        MACD (12/26/9) — line, signal, histogram direction, recent cross
        OBV slope direction
        CMF 20 — positive / negative
        ATR 14 — absolute + % of price
        TTM Squeeze — compression status, bar count, momentum direction, fired flag
        Volume ratio vs 20-bar average
    """
    close  = df["close"]
    high   = df["high"]
    low    = df["low"]
    volume = df["volume"]

    curr_close = float(close.iloc[-1])

    # ── EMA / SMA Stack ────────────────────────────────────────────────
    ema21  = _ema(close, 21)
    ema50  = _ema(close, 50)
    sma200 = _sma(close, 200)

    c21  = float(ema21.iloc[-1])
    c50  = float(ema50.iloc[-1])
    c200 = float(sma200.iloc[-1]) if not np.isnan(sma200.iloc[-1]) else None

    bull_stack = bool(c200 and curr_close > c21 > c50 > c200)
    bear_stack = bool(c200 and curr_close < c21 < c50 < c200)
    stack_status = "full_bull" if bull_stack else "full_bear" if bear_stack else "mixed"

    # ── RSI 14 ─────────────────────────────────────────────────────────
    rsi_series = _rsi(close, 14)
    curr_rsi   = float(rsi_series.iloc[-1])

    # Divergence: compare last bar vs 10 bars ago
    p10_close = float(close.iloc[-10])
    p10_rsi   = float(rsi_series.iloc[-10])
    bull_div  = bool(curr_close < p10_close and curr_rsi > p10_rsi)   # lower low, higher RSI
    bear_div  = bool(curr_close > p10_close and curr_rsi < p10_rsi)   # higher high, lower RSI

    rsi_zone        = "overbought" if curr_rsi > 70 else "oversold" if curr_rsi < 30 else "neutral"
    rsi_bull_zone   = bool(50 <= curr_rsi <= 70)

    # ── MACD (12/26/9) ─────────────────────────────────────────────────
    macd_line   = _ema(close, 12) - _ema(close, 26)
    signal_line = _ema(macd_line, 9)
    histogram   = macd_line - signal_line

    curr_macd = float(macd_line.iloc[-1])
    curr_sig  = float(signal_line.iloc[-1])
    curr_hist = float(histogram.iloc[-1])
    prev_hist = float(histogram.iloc[-2])

    macd_bullish   = bool(curr_macd > curr_sig)
    hist_expanding = bool(abs(curr_hist) > abs(prev_hist))   # histogram growing in magnitude
    hist_direction = "expanding" if hist_expanding else "contracting"

    # Detect a signal-line cross within the last 5 bars
    recent_cross_bull = False
    recent_cross_bear = False
    for i in range(-5, -1):
        if macd_line.iloc[i - 1] < signal_line.iloc[i - 1] and macd_line.iloc[i] > signal_line.iloc[i]:
            recent_cross_bull = True
        if macd_line.iloc[i - 1] > signal_line.iloc[i - 1] and macd_line.iloc[i] < signal_line.iloc[i]:
            recent_cross_bear = True

    # ── OBV ────────────────────────────────────────────────────────────
    obv_series = _obv(close, volume)
    obv_slope  = _linreg_slope(obv_series, 10)
    obv_rising = bool(obv_slope > 0)

    # ── CMF (Chaikin Money Flow, 20) ────────────────────────────────────
    # MFM = [(close - low) - (high - close)] / (high - low)
    # CMF = Σ(MFM × volume, 20) / Σ(volume, 20)
    hl_range = (high - low).replace(0, np.nan)
    mfm      = ((close - low) - (high - close)) / hl_range
    mfv      = mfm * volume
    cmf      = mfv.rolling(20).sum() / volume.rolling(20).sum()
    curr_cmf = float(cmf.iloc[-1]) if not np.isnan(cmf.iloc[-1]) else 0.0
    cmf_positive = bool(curr_cmf > 0)

    # ── ATR 14 ─────────────────────────────────────────────────────────
    atr_series = _atr(df, 14)
    curr_atr   = float(atr_series.iloc[-1])
    atr_pct    = float(curr_atr / curr_close * 100) if curr_close > 0 else 0.0

    # ── TTM Squeeze ────────────────────────────────────────────────────
    # Squeeze = Bollinger Bands (20, 2σ) entirely inside Keltner Channel (20, 1.5×ATR)
    # When squeeze releases (BB expands outside KC), momentum direction = trade bias.
    BB_PERIOD  = 20
    BB_STD     = 2.0
    KC_MULT    = 1.5

    bb_mid = _sma(close, BB_PERIOD)
    bb_std = close.rolling(BB_PERIOD).std()
    bb_upper = bb_mid + BB_STD * bb_std
    bb_lower = bb_mid - BB_STD * bb_std

    kc_mid   = _ema(close, BB_PERIOD)
    kc_range = _atr(df, BB_PERIOD) * KC_MULT
    kc_upper = kc_mid + kc_range
    kc_lower = kc_mid - kc_range

    def _in_squeeze(i: int) -> bool:
        return bool(bb_upper.iloc[i] < kc_upper.iloc[i] and
                    bb_lower.iloc[i] > kc_lower.iloc[i])

    squeeze_on = _in_squeeze(-1)

    # Count consecutive squeeze bars
    squeeze_bars = 0
    for i in range(-1, -min(30, len(df)), -1):
        if _in_squeeze(i):
            squeeze_bars += 1
        else:
            break

    # TTM Momentum: deviation of close from midpoint of BB/range midpoint
    highest_high = high.rolling(BB_PERIOD).max()
    lowest_low   = low.rolling(BB_PERIOD).min()
    mid_range    = (highest_high + lowest_low) / 2
    delta_val    = close - (mid_range + bb_mid) / 2
    momentum_val = delta_val.rolling(BB_PERIOD).mean()

    curr_mom = float(momentum_val.iloc[-1]) if not np.isnan(momentum_val.iloc[-1]) else 0.0
    prev_mom = float(momentum_val.iloc[-2]) if not np.isnan(momentum_val.iloc[-2]) else 0.0

    momentum_direction  = "bullish" if curr_mom > 0 else "bearish"
    momentum_increasing = bool(abs(curr_mom) > abs(prev_mom))

    # "Fired" = squeeze just released (previous bar ON, current bar OFF)
    prev_squeeze_on = _in_squeeze(-2) if len(df) >= 2 else False
    squeeze_fired      = bool(prev_squeeze_on and not squeeze_on)
    squeeze_fired_bull = bool(squeeze_fired and curr_mom > 0)
    squeeze_fired_bear = bool(squeeze_fired and curr_mom < 0)

    # ── Volume ─────────────────────────────────────────────────────────
    vol_20_avg  = float(volume.rolling(20).mean().iloc[-1])
    curr_vol    = float(volume.iloc[-1])
    vol_ratio   = float(curr_vol / vol_20_avg) if vol_20_avg > 0 else 1.0

    return {
        "ema21":                  round(c21,  2),
        "ema50":                  round(c50,  2),
        "sma200":                 round(c200, 2) if c200 else None,
        "stack":                  stack_status,
        "bull_stack":             bull_stack,
        "bear_stack":             bear_stack,
        "rsi":                    round(curr_rsi, 1),
        "rsi_zone":               rsi_zone,
        "rsi_bullish_zone":       rsi_bull_zone,
        "rsi_bull_divergence":    bull_div,
        "rsi_bear_divergence":    bear_div,
        "macd":                   round(curr_macd, 4),
        "macd_signal":            round(curr_sig,  4),
        "macd_histogram":         round(curr_hist, 4),
        "macd_bullish":           macd_bullish,
        "macd_hist_direction":    hist_direction,
        "macd_recent_cross_bull": recent_cross_bull,
        "macd_recent_cross_bear": recent_cross_bear,
        "obv_slope":              round(obv_slope, 3),
        "obv_rising":             obv_rising,
        "cmf":                    round(curr_cmf, 3),
        "cmf_positive":           cmf_positive,
        "atr":                    round(curr_atr, 2),
        "atr_pct":                round(atr_pct,  2),
        "ttm_squeeze_on":         squeeze_on,
        "ttm_squeeze_bars":       squeeze_bars,
        "ttm_momentum_direction": momentum_direction,
        "ttm_momentum_increasing": momentum_increasing,
        "ttm_squeeze_fired_bull": squeeze_fired_bull,
        "ttm_squeeze_fired_bear": squeeze_fired_bear,
        "volume_ratio":           round(vol_ratio, 2),
        "volume_above_avg":       bool(vol_ratio > 1.0),
        "volume_strong":          bool(vol_ratio >= 1.5),
    }


# ══════════════════════════════════════════════════════════════════════════════
#  3.  ICT STRUCTURE ENGINE
# ══════════════════════════════════════════════════════════════════════════════

def ict_structure_engine(df: pd.DataFrame) -> dict:
    """
    ICT (Inner Circle Trader) Concept Detection.

    Order Block (OB):
        Bullish OB — last bearish candle immediately before a 3-bar impulse up.
        Bearish OB — last bullish candle immediately before a 3-bar impulse down.
        A block is "respected" when current price is trading back inside it.

    Fair Value Gap (FVG):
        3-candle imbalance: candle[i-2].high < candle[i].low  (bullish gap)
                            candle[i-2].low  > candle[i].high (bearish gap)

    Liquidity Sweep:
        A bar whose wick exceeds a recent swing high/low but closes back inside.
        Bullish sweep = wick below swing low, closes above → stop hunt + reversal.

    Market Structure Shift (MSS):
        Bullish MSS — price was making lower highs, then breaks above the last
                      swing high.
        Bearish MSS — price was making higher lows, then breaks below the last
                      swing low.
    """
    close  = df["close"]
    high   = df["high"]
    low    = df["low"]
    open_  = df["open"]

    curr_close = float(close.iloc[-1])

    # ── Order Blocks ───────────────────────────────────────────────────
    ob_lookback = min(60, len(df))
    df_ob = df.tail(ob_lookback).copy()

    bull_ob  = None
    bear_ob  = None

    for i in range(len(df_ob) - 4, 2, -1):
        c = df_ob["close"].values
        o = df_ob["open"].values
        h = df_ob["high"].values
        l = df_ob["low"].values

        # Bullish impulse = 3 consecutive higher closes
        if c[i] > c[i - 1] > c[i - 2]:
            # The order block is the last bearish candle just before this impulse
            if c[i - 3] < o[i - 3]:                         # bearish candle
                ob_h = h[i - 3]
                ob_l = l[i - 3]
                if bull_ob is None and curr_close >= ob_l * 0.97:  # price hasn't blown far past
                    bull_ob = {
                        "top":      round(float(ob_h), 2),
                        "bottom":   round(float(ob_l), 2),
                        "respected": bool(ob_l <= curr_close <= ob_h * 1.03),
                    }

        # Bearish impulse = 3 consecutive lower closes
        if c[i] < c[i - 1] < c[i - 2]:
            if c[i - 3] > o[i - 3]:                         # bullish candle
                ob_h = h[i - 3]
                ob_l = l[i - 3]
                if bear_ob is None and curr_close <= ob_h * 1.03:
                    bear_ob = {
                        "top":      round(float(ob_h), 2),
                        "bottom":   round(float(ob_l), 2),
                        "respected": bool(ob_l * 0.97 <= curr_close <= ob_h),
                    }

    # ── Fair Value Gaps ────────────────────────────────────────────────
    fvg_lookback = min(40, len(df))
    df_fvg = df.tail(fvg_lookback).copy()
    h_fvg  = df_fvg["high"].values
    l_fvg  = df_fvg["low"].values

    bull_fvgs = []
    bear_fvgs = []

    for i in range(2, len(df_fvg)):
        # Bullish FVG: gap between candle[i-2] high and candle[i] low
        gap_bottom = h_fvg[i - 2]
        gap_top    = l_fvg[i]
        if gap_top > gap_bottom:
            bull_fvgs.append({
                "top":       round(float(gap_top),    2),
                "bottom":    round(float(gap_bottom), 2),
                "mitigated": bool(curr_close < gap_bottom),   # price traded back into gap
            })

        # Bearish FVG: gap between candle[i-2] low and candle[i] high
        gap_top_b    = l_fvg[i - 2]
        gap_bottom_b = h_fvg[i]
        if gap_top_b > gap_bottom_b:
            bear_fvgs.append({
                "top":       round(float(gap_top_b),    2),
                "bottom":    round(float(gap_bottom_b), 2),
                "mitigated": bool(curr_close > gap_top_b),
            })

    # Nearest unmitigated bull FVG below price (acts as support)
    nearest_bull_fvg = None
    for fvg in reversed(bull_fvgs):
        if fvg["bottom"] < curr_close and not fvg["mitigated"]:
            nearest_bull_fvg = fvg
            break

    fvg_below_price = nearest_bull_fvg is not None

    # ── Swing Points ───────────────────────────────────────────────────
    swing_lookback = min(50, len(df))
    df_sw  = df.tail(swing_lookback).copy()
    sh_arr = []
    sl_arr = []

    for i in range(2, len(df_sw) - 2):
        hv = df_sw["high"].values
        lv = df_sw["low"].values
        if hv[i] == max(hv[i - 2: i + 3]):
            sh_arr.append(float(hv[i]))
        if lv[i] == min(lv[i - 2: i + 3]):
            sl_arr.append(float(lv[i]))

    # ── Liquidity Sweeps ───────────────────────────────────────────────
    # Check last 5 bars for wicks that exceeded a swing point then closed back
    liq_sweep_bull = False
    liq_sweep_bear = False

    recent_5 = df.tail(6)
    for i in range(len(recent_5) - 1):
        bar_low   = float(recent_5["low"].iloc[i])
        bar_high  = float(recent_5["high"].iloc[i])
        bar_close = float(recent_5["close"].iloc[i])

        if sl_arr:
            nearest_sl = min(sl_arr, key=lambda x: abs(x - bar_low))
            if bar_low < nearest_sl and bar_close > nearest_sl:
                liq_sweep_bull = True

        if sh_arr:
            nearest_sh = min(sh_arr, key=lambda x: abs(x - bar_high))
            if bar_high > nearest_sh and bar_close < nearest_sh:
                liq_sweep_bear = True

    # ── Market Structure Shift ─────────────────────────────────────────
    mss_bull = False
    mss_bear = False

    if len(sh_arr) >= 2:
        # Lower highs = downtrend; MSS bull = close breaks above last swing high
        if sh_arr[-1] < sh_arr[-2] and curr_close > sh_arr[-1]:
            mss_bull = True

    if len(sl_arr) >= 2:
        # Higher lows = uptrend; MSS bear = close breaks below last swing low
        if sl_arr[-1] > sl_arr[-2] and curr_close < sl_arr[-1]:
            mss_bear = True

    nearest_sh = min(sh_arr, key=lambda x: abs(x - curr_close)) if sh_arr else None
    nearest_sl = min(sl_arr, key=lambda x: abs(x - curr_close)) if sl_arr else None

    return {
        "bull_order_block":   bull_ob,
        "bear_order_block":   bear_ob,
        "bull_ob_respected":  bool(bull_ob and bull_ob.get("respected", False)),
        "bear_ob_respected":  bool(bear_ob and bear_ob.get("respected", False)),
        "nearest_bull_fvg":   nearest_bull_fvg,
        "fvg_below_price":    fvg_below_price,
        "total_bull_fvgs":    len(bull_fvgs),
        "total_bear_fvgs":    len(bear_fvgs),
        "liquidity_sweep_bull": liq_sweep_bull,
        "liquidity_sweep_bear": liq_sweep_bear,
        "mss_bull":           mss_bull,
        "mss_bear":           mss_bear,
        "swing_high":         round(nearest_sh, 2) if nearest_sh else None,
        "swing_low":          round(nearest_sl, 2) if nearest_sl else None,
    }


# ══════════════════════════════════════════════════════════════════════════════
#  4.  WYCKOFF ENGINE
# ══════════════════════════════════════════════════════════════════════════════

def wyckoff_engine(df: pd.DataFrame, ict_data: Optional[dict] = None) -> dict:
    """
    Wyckoff Method Analysis.

    Events detected:
        Accumulation: PS → SC → AR → ST → Spring → LPS → SOS
        Distribution: PSY → BC → AR → ST → UTAD → LPSY → SOW

    Phases:
        A — Stopping prior trend (climax events)
        B — Building cause (range-bound testing)
        C — Test / shakeout (Spring / UTAD)
        D — Emerging markup / markdown (SOS / SOW + LPS / LPSY)
        E — Trend underway (price outside the trading range)

    Cross-references with ICT:
        ICT liquidity_sweep_bull  → Spring candidate (Phase C)
        ICT bull_ob_respected     → LPS candidate (Phase D)
    """
    close  = df["close"]
    high   = df["high"]
    low    = df["low"]
    volume = df["volume"]

    lookback = min(150, len(df))
    df_w   = df.tail(lookback).copy()
    close_w = df_w["close"]
    high_w  = df_w["high"]
    low_w   = df_w["low"]
    vol_w   = df_w["volume"]

    curr_close = float(close.iloc[-1])
    vol_avg    = float(vol_w.mean())

    # ── Trading Range Boundaries ───────────────────────────────────────
    # Use the inner 70 % of the range to avoid outlier wicks
    tr_high     = float(high_w.quantile(0.85))
    tr_low      = float(low_w.quantile(0.15))
    tr_range    = tr_high - tr_low
    tr_midpoint = (tr_high + tr_low) / 2.0

    in_tr    = bool(tr_low <= curr_close <= tr_high)
    above_tr = bool(curr_close > tr_high)
    below_tr = bool(curr_close < tr_low)

    events = []

    # ── Helper: append event once ──────────────────────────────────────
    def _event(name: str, price: float, desc: str):
        if not any(e["event"] == name for e in events):
            events.append({
                "event":       name,
                "price":       round(price, 2),
                "description": desc,
            })

    # ── SC / PS Detection ──────────────────────────────────────────────
    # SC (Selling Climax): highest volume bar in the lower 33 % of the TR
    lower_zone  = tr_low + tr_range * 0.33
    climax_mask = (low_w < lower_zone) & (vol_w > vol_avg * 2.0)
    sc_detected = False
    sc_price    = None
    ps_detected = False
    ps_price    = None

    if climax_mask.any():
        sc_idx   = vol_w[climax_mask].idxmax()
        sc_price = round(float(df_w.loc[sc_idx, "low"]), 2)
        sc_detected = True
        _event("SC", sc_price, "Selling Climax — high-volume capitulation bar")

        # PS: a high-volume support bar occurring before the SC
        try:
            sc_pos = df_w.index.get_loc(sc_idx)
            pre_sc = df_w.iloc[max(0, sc_pos - 20): sc_pos]
            ps_mask = pre_sc["volume"] > vol_avg * 1.3
            if ps_mask.any():
                ps_price = round(float(pre_sc[ps_mask]["low"].iloc[-1]), 2)
                ps_detected = True
                _event("PS", ps_price, "Preliminary Support — first demand entering")
        except Exception:
            pass

    # ── AR Detection ───────────────────────────────────────────────────
    ar_detected = False
    ar_price    = None

    if sc_detected and sc_price is not None:
        try:
            sc_pos  = df_w.index.get_loc(df_w[df_w["low"] <= sc_price * 1.005].index[-1])
            post_sc = df_w.iloc[sc_pos: min(sc_pos + 20, len(df_w))]
            if not post_sc.empty:
                max_after = float(post_sc["high"].max())
                if max_after > sc_price * 1.03:     # at least 3 % rally
                    ar_price = round(max_after, 2)
                    ar_detected = True
                    _event("AR", ar_price, "Automatic Rally — supply exhaustion bounce")
        except Exception:
            pass

    # ── ST Detection ───────────────────────────────────────────────────
    # ST = a lower-volume test of the SC area that holds
    st_detected = False
    st_price    = None

    if sc_detected and sc_price is not None:
        sc_zone = (sc_price * 0.97, sc_price * 1.03)
        st_mask = (
            (low_w >= sc_zone[0]) &
            (low_w <= sc_zone[1]) &
            (vol_w < vol_avg)
        )
        st_candidates = df_w[st_mask]
        if not st_candidates.empty:
            # Most recent ST
            st_price    = round(float(st_candidates["low"].iloc[-1]), 2)
            st_detected = True
            _event("ST", st_price, "Secondary Test — low-volume retest of SC lows")

    # ── Spring Detection ───────────────────────────────────────────────
    # Spring = a bar that wicks below the TR low then closes back above it
    spring_detected = False
    spring_price    = None

    spring_mask = (df_w["low"] < tr_low) & (df_w["close"] > tr_low)
    if spring_mask.any():
        spring_price    = round(float(df_w[spring_mask]["low"].iloc[-1]), 2)
        spring_detected = True
        _event("Spring", spring_price, "Spring — shakeout below TR, trap for bears")

    # Cross-reference: ICT bullish liquidity sweep = Spring confirmation
    if ict_data and ict_data.get("liquidity_sweep_bull") and not spring_detected:
        spring_price    = round(float(df_w["low"].tail(5).min()), 2)
        spring_detected = True
        _event("Spring", spring_price, "Spring (ICT liquidity sweep confluence)")

    # ── SOS Detection ─────────────────────────────────────────────────
    # SOS = 3+ consecutive up bars with expanding volume, net > 1 %
    sos_detected = False
    sos_price    = None

    for i in range(len(df_w) - 4, 2, -1):
        c = df_w["close"].values
        v = df_w["volume"].values
        h = df_w["high"].values
        up_bars     = c[i] > c[i - 1] > c[i - 2]
        vol_up      = v[i] > v[i - 1]
        net_advance = (c[i] - c[i - 2]) / c[i - 2] > 0.01
        if up_bars and vol_up and net_advance:
            sos_price    = round(float(h[i]), 2)
            sos_detected = True
            _event("SOS", sos_price, "Sign of Strength — strong advance with expanding volume")
            break

    # ── LPS Detection ─────────────────────────────────────────────────
    # LPS = higher low after SOS, on lower volume (smart money re-entry)
    lps_detected = False
    lps_price    = None

    if sos_detected and sos_price is not None:
        post_sos = df_w.tail(15)
        lps_mask = (
            (post_sos["volume"] < vol_avg * 0.85) &
            (post_sos["close"]  > tr_low)
        )
        lps_candidates = post_sos[lps_mask]
        if not lps_candidates.empty:
            candidate_low = float(lps_candidates["low"].min())
            if candidate_low > (spring_price if spring_price else tr_low):
                lps_price    = round(candidate_low, 2)
                lps_detected = True
                _event("LPS", lps_price, "Last Point of Support — higher low, low-volume pullback")

    # ICT bull OB respected → LPS confluence
    if ict_data and ict_data.get("bull_ob_respected") and not lps_detected:
        ob  = ict_data.get("bull_order_block") or {}
        mid = (ob.get("top", 0) + ob.get("bottom", 0)) / 2
        if mid:
            lps_price    = round(mid, 2)
            lps_detected = True
            _event("LPS", lps_price, "LPS (ICT Order Block retest — institutional demand zone)")

    # ── Distribution Events ────────────────────────────────────────────
    # UTAD = false breakout above TR then close back inside (distribution Phase C)
    utad_detected = False
    utad_price    = None

    utad_mask = (df_w["high"] > tr_high) & (df_w["close"] < tr_high)
    if utad_mask.any():
        utad_price    = round(float(df_w[utad_mask]["high"].iloc[-1]), 2)
        utad_detected = True
        _event("UTAD", utad_price, "Upthrust After Distribution — false breakout above TR")

    # SOW = 3+ consecutive down bars with high volume (distribution Phase D)
    sow_detected = False
    sow_price    = None

    for i in range(len(df_w) - 4, 2, -1):
        c = df_w["close"].values
        v = df_w["volume"].values
        l = df_w["low"].values
        down_bars   = c[i] < c[i - 1] < c[i - 2]
        vol_high    = v[i] > vol_avg * 1.5
        net_decline = (c[i - 2] - c[i]) / c[i - 2] > 0.01
        if down_bars and vol_high and net_decline:
            sow_price    = round(float(l[i]), 2)
            sow_detected = True
            _event("SOW", sow_price, "Sign of Weakness — broad decline with heavy volume")
            break

    # LPSY = lower high after UTAD/SOW (distribution Phase D)
    lpsy_detected = False
    lpsy_price    = None

    if utad_detected or sow_detected:
        recent_highs = df_w["high"].tail(20).values
        if len(recent_highs) > 5 and recent_highs[-1] < recent_highs[-5]:
            lpsy_price    = round(float(recent_highs[-1]), 2)
            lpsy_detected = True
            _event("LPSY", lpsy_price, "Last Point of Supply — lower high, weak rally exhausted")

    # ── Accumulation vs Distribution Scoring ──────────────────────────
    accum_score = (
        3 * sc_detected +
        2 * ar_detected +
        2 * st_detected +
        3 * spring_detected +
        3 * sos_detected +
        2 * lps_detected
    )
    dist_score = (
        3 * utad_detected +
        3 * sow_detected +
        2 * lpsy_detected
    )

    # ── Phase Classification ───────────────────────────────────────────
    if accum_score > dist_score:
        scheme = "accumulation"
        if above_tr:
            phase = "E";  phase_desc = "Phase E — Markup underway, price above TR"
        elif lps_detected and sos_detected:
            phase = "D";  phase_desc = "Phase D — Emerging markup; SOS and LPS confirmed"
        elif spring_detected:
            phase = "C";  phase_desc = "Phase C — Spring / shakeout; watch for SOS confirmation"
        elif sc_detected and ar_detected:
            phase = "B";  phase_desc = "Phase B — Cause building; range oscillation expected"
        elif sc_detected:
            phase = "A";  phase_desc = "Phase A — Stopping the downtrend; SC in place"
        else:
            phase = "B";  phase_desc = "Phase B — Potential accumulation, insufficient event sequence"

    elif dist_score > accum_score:
        scheme = "distribution"
        if below_tr:
            phase = "E";  phase_desc = "Phase E — Markdown underway, price below TR"
        elif lpsy_detected and sow_detected:
            phase = "D";  phase_desc = "Phase D — Emerging markdown; SOW and LPSY confirmed"
        elif utad_detected:
            phase = "C";  phase_desc = "Phase C — UTAD upthrust trap detected"
        else:
            phase = "B";  phase_desc = "Phase B — Distribution cause building"

    else:
        scheme = "neutral"
        phase  = "B"
        phase_desc = "Phase B — Range-bound; insufficient directional evidence"

    # ── Bias ──────────────────────────────────────────────────────────
    if scheme == "accumulation":
        bias = "bullish" if phase in ("D", "E") else "bullish_watch" if phase == "C" else "neutral"
    elif scheme == "distribution":
        bias = "bearish" if phase in ("D", "E") else "bearish_watch" if phase == "C" else "neutral"
    else:
        bias = "neutral"

    return {
        "scheme":              scheme,
        "phase":               phase,
        "phase_description":   phase_desc,
        "bias":                bias,
        "trading_range_high":  round(tr_high,     2),
        "trading_range_low":   round(tr_low,      2),
        "trading_range_mid":   round(tr_midpoint, 2),
        "in_trading_range":    in_tr,
        "above_trading_range": above_tr,
        "below_trading_range": below_tr,
        "events":              events,
        "ps_detected":         ps_detected,
        "sc_detected":         sc_detected,
        "ar_detected":         ar_detected,
        "st_detected":         st_detected,
        "spring_detected":     spring_detected,
        "sos_detected":        sos_detected,
        "lps_detected":        lps_detected,
        "utad_detected":       utad_detected,
        "sow_detected":        sow_detected,
        "lpsy_detected":       lpsy_detected,
        "accumulation_score":  accum_score,
        "distribution_score":  dist_score,
    }


# ══════════════════════════════════════════════════════════════════════════════
#  5.  CONVICTION SCORER
# ══════════════════════════════════════════════════════════════════════════════

def conviction_scorer(
    stage:      dict,
    wyckoff:    dict,
    indicators: dict,
    ict:        dict,
) -> dict:
    """
    Score the signal from 0–100 using a point rubric for both long and short.

    Long rubric                              Short rubric (inverted logic)
    ───────────────────────────────────────  ──────────────────────────────
    Stage 2 confirmed            +30         Stage 4 confirmed           +30
    Wyckoff Acc. Phase D or E    +35         Wyckoff Dist. Phase D or E  +35
    Full bull stack              +15         Full bear stack             +15
    RSI 50–70                    +5          RSI 30–50                   +5
    MACD bull + hist expanding   +5          MACD bear + hist expanding  +5
    OBV rising + CMF positive    +5          OBV falling + CMF negative  +5
    Volume ≥ 1.5× avg            +10         Volume ≥ 1.5× avg           +10
    ICT bull OB respected        +10 bonus   ICT bear OB respected       +10 bonus
    ICT FVG below price          +5  bonus   ICT FVG above price         +5  bonus
    TTM Squeeze fired bullish    +10 bonus   TTM Squeeze fired bearish   +10 bonus

    Cap at 100.  Below 55 = NO TRADE.
    """
    long_pts  = 0
    short_pts = 0
    checklist = []

    def _chk(label: str, pass_: bool, value: str, long_val: int, short_val: int = 0):
        nonlocal long_pts, short_pts
        long_pts  += long_val  if pass_ else 0
        short_pts += short_val if pass_ else 0
        checklist.append({
            "label":  label,
            "pass":   pass_,
            "value":  value,
            "points": long_val if long_val else short_val,
        })

    # ══════════════════════════════════════════════════════════════════
    # LONG SCORING — graduated, not binary
    # ══════════════════════════════════════════════════════════════════

    # Weinstein Stage (0-25 graduated)
    stage_num = stage["stage"]
    if stage_num == 2 and stage["trend"] == "bullish":
        sub = stage.get("sub_stage", "mid")
        if sub == "early":
            _chk("Stage 2 Early (Weinstein) — fresh breakout", True, stage["description"], 25)
        elif sub == "mid":
            _chk("Stage 2 Mid (Weinstein) — confirmed advance", True, stage["description"], 22)
        else:
            _chk("Stage 2 Late (Weinstein) — extended, higher risk", True, stage["description"], 15)
    elif stage_num == 1 and stage.get("sub_stage") == "late":
        _chk("Stage 1 Late (Weinstein) — potential breakout", True, stage["description"], 10)
    else:
        _chk("Stage 2 Confirmed (Weinstein)", False, stage["description"], 0)

    # Wyckoff (0-30 graduated by phase)
    scheme = wyckoff.get("scheme", "")
    phase = wyckoff.get("phase", "")
    if scheme == "accumulation":
        if phase in ("D", "E"):
            _chk("Wyckoff Accumulation Phase D/E — markup starting", True,
                 f"Accumulation Phase {phase}", 30)
        elif phase == "C":
            _chk("Wyckoff Accumulation Phase C — spring/test zone", True,
                 f"Accumulation Phase C", 20)
        elif phase == "B":
            _chk("Wyckoff Accumulation Phase B — building cause", True,
                 f"Accumulation Phase B", 10)
        else:
            _chk("Wyckoff Accumulation Phase A — early", True,
                 f"Accumulation Phase {phase}", 5)
    else:
        _chk("Wyckoff Accumulation", False,
             f"{scheme.title()} Phase {phase}" if scheme else "Neutral", 0)

    # Wyckoff event bonuses
    events = [e.get("event", "") for e in wyckoff.get("events", [])] if wyckoff.get("events") else []
    if "Spring" in events:
        _chk("Wyckoff Spring detected — high-probability reversal", True, "Spring", 8)
    if "SOS" in events and "LPS" in events:
        _chk("Wyckoff SOS + LPS — confirmed strength with pullback", True, "SOS+LPS", 7)
    elif "SOS" in events:
        _chk("Wyckoff SOS — Sign of Strength", True, "SOS", 4)

    # EMA Stack (0-12)
    _chk("Full Bull Stack (EMA21 > EMA50 > SMA200)",
         indicators["bull_stack"], indicators["stack"], 12)

    # RSI (0-5)
    _chk("RSI in Bullish Zone (50–70)",
         indicators["rsi_bullish_zone"],
         f"RSI {indicators['rsi']:.1f}", 5)

    # MACD (0-5)
    macd_bull_ok = indicators["macd_bullish"] and indicators["macd_hist_direction"] == "expanding"
    _chk("MACD Bullish + Histogram Expanding", macd_bull_ok,
         f"{'above' if indicators['macd_bullish'] else 'below'} signal, "
         f"hist {indicators['macd_hist_direction']}", 5)

    # OBV + CMF (0-5)
    obv_cmf_bull = indicators["obv_rising"] and indicators["cmf_positive"]
    _chk("OBV Rising + CMF Positive", obv_cmf_bull,
         f"OBV slope {indicators['obv_slope']:.2f}, CMF {indicators['cmf']:.3f}", 5)

    # Volume (0-8)
    _chk("Volume ≥ 1.5× 20-bar Average",
         indicators["volume_strong"],
         f"{indicators['volume_ratio']:.2f}× avg", 8)

    # ICT Order Block (0-8 bonus)
    ob  = ict.get("bull_order_block") or {}
    ob_str = f"${ob.get('bottom', '?')}–${ob.get('top', '?')}" if ob else "None"
    _chk("ICT Bull Order Block Respected",
         ict["bull_ob_respected"], ob_str, 8)

    # ICT FVG (0-5 bonus)
    fvg = ict.get("nearest_bull_fvg") or {}
    fvg_str = f"${fvg.get('bottom','?')}–${fvg.get('top','?')}" if fvg else "None"
    _chk("ICT Fair Value Gap Below Price",
         ict["fvg_below_price"], fvg_str, 5)

    # ICT Liquidity Sweep (0-5 bonus)
    _chk("ICT Bullish Liquidity Sweep",
         ict.get("liquidity_sweep_bull", False),
         "Stops below lows swept", 5)

    # ICT Market Structure Shift (0-5 bonus)
    _chk("ICT Bullish MSS — market structure shift",
         ict.get("mss_bull", False),
         "Higher high after lower low", 5)

    # ── LEADING INDICATORS (weighted higher — predict, don't confirm) ──

    # TTM Squeeze (0-12 — LEADING: predicts explosive move)
    _chk("TTM Squeeze Fired Bullish (LEADING)",
         indicators["ttm_squeeze_fired_bull"],
         f"squeeze {'ON' if indicators['ttm_squeeze_on'] else 'OFF'}, "
         f"momentum {indicators['ttm_momentum_direction']}", 12)

    # TTM Squeeze Active (0-8 — compression building)
    if not indicators["ttm_squeeze_fired_bull"] and indicators.get("ttm_squeeze_on"):
        bars = indicators.get("ttm_squeeze_bars", 0)
        _chk(f"TTM Squeeze Active {bars} bars (LEADING)",
             bars >= 3, f"{bars} bars compressed", 8 if bars >= 5 else 5)

    # RSI Divergence (0-10 — LEADING: momentum shifting before price)
    _chk("Bullish RSI Divergence (LEADING)",
         indicators.get("rsi_bull_divergence", False),
         "Price lower low, RSI higher low — momentum shifting", 10)

    # Volume Dry-Up (0-8 — LEADING: institutional absorption before breakout)
    vol_ratio = indicators.get("volume_ratio", 1.0)
    if vol_ratio < 0.5 and stage_num in (1, 2):
        _chk("Volume Dry-Up (LEADING)",
             True, f"Vol {vol_ratio:.1f}× — absorption pattern, breakout pending", 8)

    # ══════════════════════════════════════════════════════════════════
    # SHORT SCORING — also graduated with checklist logging
    # ══════════════════════════════════════════════════════════════════
    stage4 = stage_num == 4 and stage.get("trend") == "bearish"
    stage3_late = stage_num == 3 and stage.get("sub_stage") in ("mid", "late")
    _chk("Stage 4 Confirmed / Stage 3 Late (Short)", stage4 or stage3_late,
         stage["description"], 0, 25 if stage4 else (15 if stage3_late else 0))

    dist = wyckoff.get("scheme") == "distribution"
    _chk("Wyckoff Distribution (Short)", dist,
         f"Distribution Phase {phase}", 0,
         30 if phase in ("D","E") else (20 if phase == "C" else (10 if dist else 0)))

    _chk("Full Bear Stack (Short)", indicators["bear_stack"],
         indicators["stack"], 0, 12)

    _chk("RSI Bearish Zone 30-50 (Short)", 30 <= indicators["rsi"] <= 50,
         f"RSI {indicators['rsi']:.1f}", 0, 5)

    macd_bear_ok = not indicators["macd_bullish"] and indicators["macd_hist_direction"] == "expanding"
    _chk("MACD Bearish + Expanding (Short)", macd_bear_ok,
         f"hist {indicators['macd_hist_direction']}", 0, 5)

    obv_cmf_bear = not indicators["obv_rising"] and not indicators["cmf_positive"]
    _chk("OBV Falling + CMF Negative (Short)", obv_cmf_bear,
         f"OBV/CMF bearish", 0, 5)

    _chk("Volume Confirmation (Short)", indicators["volume_strong"],
         f"{indicators['volume_ratio']:.2f}× avg", 0, 8)

    _chk("ICT Bear OB Respected (Short)", ict.get("bear_ob_respected", False),
         "Bear order block", 0, 8)

    _chk("TTM Squeeze Fired Bearish (Short)", indicators.get("ttm_squeeze_fired_bear", False),
         "Squeeze fired bear", 0, 8)

    _chk("Bearish RSI Divergence (Short)", indicators.get("rsi_bear_divergence", False),
         "Price higher high, RSI lower high", 0, 5)

    # ── Cap and choose direction ────────────────────────────────────────
    long_pts  = min(100, long_pts)
    short_pts = min(100, short_pts)

    if long_pts > short_pts:
        raw_score = long_pts
        direction = "long"
    elif short_pts > long_pts:
        raw_score = short_pts
        direction = "short"
    else:
        raw_score = 0
        direction = "neutral"

    # ══════════════════════════════════════════════════════════════════
    # BACKTESTED GATE SYSTEM
    # Optimized from 13-ticker, 3-year walk-forward analysis.
    # Each gate is PROVEN to improve WR and PF.
    # Gates are ordered by impact: highest-impact first.
    # ══════════════════════════════════════════════════════════════════

    score = raw_score
    gate_penalties = []

    # GATE 1: CMF FLOW (biggest single WR improver: 57.4% → 62.2%)
    # Positive CMF = money flowing INTO the stock. Negative = money leaving.
    # Backtested: requiring CMF+ improved PF from 2.41 → 2.72
    cmf_positive = indicators.get("cmf_positive", False)
    if direction == "long" and not cmf_positive:
        score = int(score * 0.80)
        gate_penalties.append(f"FLOW GATE: CMF negative ({indicators.get('cmf',0):.3f}) — money flowing OUT, reduced conviction")

    # GATE 2: Volume (second biggest: 57.4% → 58.7%)
    # Below 0.8x = no institutional interest. Backtested penalty.
    vol_ratio = indicators.get("volume_ratio", 1.0)
    if vol_ratio < 0.5:
        score = min(score, 35)
        gate_penalties.append(f"VOLUME GATE: {vol_ratio:.1f}× avg — dead volume, signal killed")
    elif vol_ratio < 0.8:
        score = min(score, 50)
        gate_penalties.append(f"VOLUME GATE: {vol_ratio:.1f}× avg — below threshold, capped")

    # GATE 3: Overbought avoidance (RSI > 75)
    # Backtested: avoiding overbought improved WR 57.4% → 57.5% + prevented blowup losses
    rsi = indicators.get("rsi", 50)
    if direction == "long" and rsi > 75:
        score = int(score * 0.85)
        gate_penalties.append(f"OVERBOUGHT GATE: RSI {rsi:.0f} — extended, poor entry timing")

    # GATE 4: Bearish divergence on long (momentum secretly fading)
    if direction == "long" and indicators.get("rsi_bear_divergence", False):
        score = int(score * 0.80)
        gate_penalties.append("DIVERGENCE GATE: Bearish RSI divergence — momentum fading behind rising price")

    # GATE 5: Stage contradiction
    stage_num = stage.get("stage", 0)
    if direction == "long" and stage_num == 4:
        score = int(score * 0.65)
        gate_penalties.append("STAGE GATE: Long signal in Stage 4 — fighting the primary trend")
    elif direction == "short" and stage_num == 2 and stage.get("trend") == "bullish":
        score = int(score * 0.65)
        gate_penalties.append("STAGE GATE: Short signal in Stage 2 — fighting the primary trend")

    # Ensure score doesn't go negative
    score = max(0, min(100, score))

    # Signal labels (Shardi thresholds: 80+ strong, 58+ trade, 48+ watch, below = no trade)
    if score >= 80:
        signal = f"STRONG {direction.upper()}" if direction != "neutral" else "NO TRADE"
    elif score >= 58:
        signal = direction.upper() if direction != "neutral" else "NO TRADE"
    elif score >= 48:
        signal = "WATCH"
    else:
        signal = "NO TRADE"

    return {
        "signal":            signal,
        "score":             score,
        "raw_score":         raw_score,
        "long_score":        long_pts,
        "short_score":       short_pts,
        "direction":         direction,
        "checklist":         checklist,
        "checks_passed":     sum(1 for c in checklist if c["pass"]),
        "total_checks":      len(checklist),
        "gate_penalties":    gate_penalties,
    }


# ══════════════════════════════════════════════════════════════════════════════
#  6+7.  NARRATIVE GENERATOR
# ══════════════════════════════════════════════════════════════════════════════

def narrative_generator(
    ticker:     str,
    scoring:    dict,
    stage:      dict,
    wyckoff:    dict,
    ict:        dict,
    indicators: dict,
) -> str:
    """
    Compose a 2–3 sentence plain-English summary referencing the most
    significant Wyckoff event, ICT structure, and stage context.
    """
    signal = scoring["signal"]
    score  = scoring["score"]
    parts  = []

    # ── Sentence 1: Stage + Wyckoff context ───────────────────────────
    stage_str = f"Stage {stage['stage']} ({stage['sub_stage']}) {stage['trend']}"
    wy_events = wyckoff.get("events", [])
    recent_ev = wy_events[-1] if wy_events else None

    if recent_ev:
        parts.append(
            f"{ticker} is in a {stage_str} trend exhibiting Wyckoff "
            f"{wyckoff['scheme']} Phase {wyckoff['phase']} dynamics, "
            f"with a {recent_ev['event']} ({recent_ev['description']}) "
            f"identified near ${recent_ev['price']:,.2f}"
        )
    else:
        parts.append(
            f"{ticker} is in a {stage_str} trend showing "
            f"Wyckoff {wyckoff['scheme']} characteristics in Phase {wyckoff['phase']}"
        )

    # ── Sentence 2: ICT structure ─────────────────────────────────────
    ict_notes = []
    if ict["bull_ob_respected"]:
        ob = ict["bull_order_block"]
        ict_notes.append(
            f"price is honouring a bullish Order Block at "
            f"${ob['bottom']:,.2f}–${ob['top']:,.2f}"
        )
    elif ict["bear_ob_respected"]:
        ob = ict["bear_order_block"]
        ict_notes.append(
            f"price is stalling at a bearish Order Block at "
            f"${ob['bottom']:,.2f}–${ob['top']:,.2f}"
        )

    if ict["fvg_below_price"] and ict["nearest_bull_fvg"]:
        fvg = ict["nearest_bull_fvg"]
        ict_notes.append(
            f"a Fair Value Gap at ${fvg['bottom']:,.2f}–${fvg['top']:,.2f} "
            f"provides structural support beneath"
        )

    if ict["liquidity_sweep_bull"]:
        ict_notes.append("a bullish liquidity sweep below recent lows confirms the stop hunt is complete")
    elif ict["liquidity_sweep_bear"]:
        ict_notes.append("a bearish liquidity sweep above recent highs suggests the up-thrust is exhausted")

    if ict["mss_bull"]:
        ict_notes.append("a bullish Market Structure Shift signals a change of character")
    elif ict["mss_bear"]:
        ict_notes.append("a bearish Market Structure Shift signals a change of character")

    if ict_notes:
        parts.append("ICT analysis shows " + "; ".join(ict_notes[:2]))

    # ── Sentence 3: Indicators + conviction ───────────────────────────
    ind_notes = []
    if indicators["bull_stack"]:
        ind_notes.append("full bull stack alignment")
    elif indicators["bear_stack"]:
        ind_notes.append("full bear stack alignment")

    if indicators["ttm_squeeze_fired_bull"]:
        ind_notes.append("TTM Squeeze just fired bullish")
    elif indicators["ttm_squeeze_on"]:
        ind_notes.append(f"TTM Squeeze compressed for {indicators['ttm_squeeze_bars']} bars — explosive move pending")

    if indicators["rsi_bull_divergence"]:
        ind_notes.append("bullish RSI divergence present")
    elif indicators["rsi_bear_divergence"]:
        ind_notes.append("bearish RSI divergence present")

    NO_TRADE = 55
    if score >= NO_TRADE:
        qualifier = ", ".join(ind_notes) if ind_notes else "confluence of frameworks"
        parts.append(
            f"With {qualifier}, the conviction score is {score}/100 — "
            f"signal: {signal}"
        )
    else:
        parts.append(
            f"At a conviction score of {score}/100 the setup does not meet the "
            f"minimum threshold for a trade signal (55 required)"
        )

    return ". ".join(parts) + "."


# ══════════════════════════════════════════════════════════════════════════════
#  MAIN  analyze()
# ══════════════════════════════════════════════════════════════════════════════

def analyze(ticker: str, timeframe: str = "1d") -> dict:
    """
    Run the full Lumare analysis pipeline.

    Args:
        ticker    : yfinance-compatible symbol, e.g. 'NVDA', 'BTC-USD', 'SPY'
        timeframe : yfinance interval string: '1d', '1wk', '1h', etc.

    Returns:
        Structured JSON-serialisable dict containing the full signal object.
    """
    W = 60   # console width

    print(f"\n{'═' * W}")
    print(f"  LUMARE SIGNAL ENGINE  ▸  {ticker}  [{timeframe}]")
    print(f"{'═' * W}")

    # ── 1. Fetch data ─────────────────────────────────────────────────
    print("  ▸ Fetching OHLCV data …")
    try:
        df = fetch_data(ticker, timeframe)
    except Exception as exc:
        error = {
            "ticker":     ticker,
            "timeframe":  timeframe,
            "timestamp":  datetime.now().isoformat(),
            "error":      str(exc),
            "signal":     "ERROR",
            "confidence": 0,
            "score":      0,
        }
        print(f"  ✗ Error: {exc}\n")
        return error

    bar_count  = len(df)
    date_start = df.index[0].strftime("%Y-%m-%d")
    date_end   = df.index[-1].strftime("%Y-%m-%d")
    curr_close = float(df["close"].iloc[-1])

    print(f"  ✓ {bar_count} bars  |  {date_start} → {date_end}  |  last close ${curr_close:,.2f}")

    # ── 2. Run engines ────────────────────────────────────────────────
    print("  ▸ Weinstein Stage Engine …")
    stage = weinstein_stage_engine(df, timeframe)

    print("  ▸ Minervini Trend Template …")
    minervini = minervini_trend_template(df)

    print("  ▸ Indicator Engine …")
    indicators = indicator_engine(df)

    print("  ▸ ICT Structure Engine …")
    ict = ict_structure_engine(df)

    print("  ▸ Wyckoff Engine …")
    wyckoff = wyckoff_engine(df, ict_data=ict)

    print("  ▸ Conviction Scorer …")
    scoring = conviction_scorer(stage, wyckoff, indicators, ict)

    # ── 3. Entry / Stop / Target (2-ATR stop, 4-ATR target → 2:1 R/R) ─
    atr_val = indicators["atr"]
    direction = scoring["direction"]

    if direction == "long":
        entry  = round(curr_close, 2)
        stop   = round(curr_close - 2 * atr_val, 2)
        target = round(curr_close + 4 * atr_val, 2)
    elif direction == "short":
        entry  = round(curr_close, 2)
        stop   = round(curr_close + 2 * atr_val, 2)
        target = round(curr_close - 4 * atr_val, 2)
    else:
        entry  = round(curr_close, 2)
        stop   = round(curr_close - 2 * atr_val, 2)
        target = round(curr_close + 4 * atr_val, 2)

    # ── 4. Early warnings ─────────────────────────────────────────────
    early_warnings = []

    if stage["stage"] == 1 and stage["sub_stage"] == "late":
        early_warnings.append(
            "Stage 1 Late: Breakout above the 30-week SMA could trigger a Stage 2 advance"
        )
    if wyckoff["spring_detected"] and wyckoff["phase"] == "C":
        early_warnings.append(
            "Wyckoff Spring in Phase C: High-probability reversal setup — watch for SOS confirmation"
        )
    if ict["mss_bull"]:
        early_warnings.append(
            "ICT Market Structure Shift (Bullish): Change of character — downtrend may be ending"
        )
    if ict["mss_bear"]:
        early_warnings.append(
            "ICT Market Structure Shift (Bearish): Change of character — uptrend may be ending"
        )
    if indicators["ttm_squeeze_on"] and indicators["ttm_squeeze_bars"] >= 5:
        early_warnings.append(
            f"TTM Squeeze active for {indicators['ttm_squeeze_bars']} bars — "
            f"compression building, explosive move pending ({indicators['ttm_momentum_direction']} bias)"
        )
    if indicators["rsi_bull_divergence"]:
        early_warnings.append("Bullish RSI Divergence: Lower price low met with higher RSI — potential bottom")
    if indicators["rsi_bear_divergence"]:
        early_warnings.append("Bearish RSI Divergence: Higher price high met with lower RSI — potential top")
    if wyckoff["sos_detected"] and not wyckoff["lps_detected"]:
        early_warnings.append(
            "SOS detected without LPS: Wait for a low-volume pullback (LPS) as the lower-risk entry"
        )
    if ict["liquidity_sweep_bull"]:
        early_warnings.append(
            "Bullish Liquidity Sweep: Stops below recent lows were run — potential institutional accumulation"
        )

    # ── 5. Narrative ──────────────────────────────────────────────────
    narrative = narrative_generator(ticker, scoring, stage, wyckoff, ict, indicators)

    # ── 6. Advanced engines ─────────────────────────────────────────────
    print("  \u25B8 VWAP Engine ...")
    vwap = vwap_engine(df)
    print("  \u25B8 Bollinger Engine ...")
    bollinger = bollinger_engine(df)
    print("  \u25B8 Volume Profile Engine ...")
    vol_profile = volume_profile_engine(df)
    print("  \u25B8 Divergence Engine ...")
    divergences = divergence_engine(df)
    print("  \u25B8 Market Structure Engine ...")
    mkt_structure = market_structure_engine(df)
    print("  \u25B8 Fibonacci Engine ...")
    fib = fibonacci_engine(df)
    print("  \u25B8 Relative Strength Engine ...")
    rel_strength = relative_strength_engine(df, ticker)
    print("  \u25B8 Accumulation/Distribution Engine ...")
    acc_dist = accumulation_distribution_engine(df)
    print("  \u25B8 Fundamentals Engine ...")
    fundamentals = fundamentals_engine(ticker)
    print("  \u25B8 DeMark Sequential ...")
    demark = demark_sequential(df)
    print("  \u25B8 Risk/Reward Optimizer ...")
    rr_opt = risk_reward_optimizer(df, "long" if scoring["signal"] in ("LONG", "STRONG LONG") else "short")

    # Add advanced data to early warnings
    if bollinger.get("squeeze") and bollinger.get("squeeze_bars", 0) >= 5:
        early_warnings.append(
            f"Bollinger Squeeze: bandwidth compressed for {bollinger['squeeze_bars']} bars — breakout imminent"
        )
    if vwap.get("extreme_upper"):
        early_warnings.append("Price at extreme upper VWAP band — overextended, mean reversion risk")
    if vwap.get("extreme_lower"):
        early_warnings.append("Price at extreme lower VWAP band — oversold vs VWAP, bounce potential")
    if divergences.get("bullish_macd_div"):
        early_warnings.append("Bullish MACD Divergence: price made lower low but MACD held higher — momentum shifting")
    if mkt_structure.get("structure") == "contracting":
        early_warnings.append("Market structure contracting — squeeze/consolidation pattern, breakout pending")
    if fib.get("at_golden_pocket"):
        early_warnings.append(f"Price at Fibonacci golden pocket (61.8%) — ${fib['levels'].get('0.618', 0):.2f}. High-probability reversal zone.")
    if rel_strength.get("alpha", 0) > 10:
        early_warnings.append(f"Strong relative strength: outperforming SPY by {rel_strength['alpha']:.1f}% over 60 days")
    elif rel_strength.get("alpha", 0) < -10:
        early_warnings.append(f"Weak relative strength: underperforming SPY by {abs(rel_strength['alpha']):.1f}% over 60 days")
    if acc_dist.get("pattern") == "accumulation":
        early_warnings.append("Institutional accumulation detected: AD line rising while price falling — smart money buying")
    elif acc_dist.get("pattern") == "distribution":
        early_warnings.append("Institutional distribution detected: AD line falling while price rising — smart money selling")

    # Fundamental alerts
    if fundamentals.get("pe_alert"):
        early_warnings.append(fundamentals["pe_alert"])
    if fundamentals.get("analyst_upside_pct") and fundamentals["analyst_upside_pct"] > 30:
        early_warnings.append(
            f"Analyst consensus: {fundamentals['analyst_count']} analysts, "
            f"mean target ${fundamentals['analyst_target']:.0f} ({fundamentals['analyst_upside_pct']:+.0f}% upside). "
            f"Recommendation: {fundamentals['recommendation']}"
        )
    if fundamentals.get("pct_from_high") and fundamentals["pct_from_high"] > 25:
        early_warnings.append(
            f"{ticker} is {fundamentals['pct_from_high']:.0f}% below 52-week high "
            f"(${fundamentals['w52_high']:.2f}). Deep pullback — value territory if fundamentals intact."
        )

    # DeMark Sequential warnings
    if demark.get("active_signal") == "BUY_EXHAUSTION":
        strength = demark.get("signal_strength", "")
        early_warnings.append(
            f"DeMark TD9 Buy Exhaustion ({strength}) — downtrend may be nearing completion. "
            f"Watch for reversal confirmation. Count: {demark.get('description', '')}"
        )
    elif demark.get("active_signal") == "SELL_EXHAUSTION":
        strength = demark.get("signal_strength", "")
        early_warnings.append(
            f"DeMark TD9 Sell Exhaustion ({strength}) — uptrend may be nearing completion. "
            f"Consider tightening stops or taking profits. Count: {demark.get('description', '')}"
        )
    elif demark.get("active_signal") == "BUY_FORMING":
        early_warnings.append(f"DeMark Sequential: {demark.get('description', '')} — buy exhaustion forming")
    elif demark.get("active_signal") == "SELL_FORMING":
        early_warnings.append(f"DeMark Sequential: {demark.get('description', '')} — sell exhaustion forming")

    # ── 7. Assemble output ────────────────────────────────────────────
    result = {
        "ticker":        ticker,
        "timeframe":     timeframe,
        "timestamp":     datetime.now().isoformat(),
        "signal":        scoring["signal"],
        "confidence":    scoring["score"],
        "score":         scoring["score"],
        "entry":         entry,
        "stop":          stop,
        "target":        target,
        "rr":            "2.0:1",
        "stage":         stage,
        "wyckoff":       wyckoff,
        "ict":           ict,
        "indicators":    indicators,
        "checklist":     scoring["checklist"],
        "early_warnings": early_warnings,
        "narrative":     narrative,
        "vwap":          vwap,
        "bollinger":     bollinger,
        "volume_profile": vol_profile,
        "divergences":   divergences,
        "market_structure": mkt_structure,
        "fibonacci":     fib,
        "relative_strength": rel_strength,
        "acc_dist":      acc_dist,
        "risk_reward":   rr_opt,
        "fundamentals":  fundamentals,
        "demark":        demark,
        "minervini":     minervini,
        "trend_score":   minervini.get("trend_score", 0),
        "signal_score":  scoring["score"],
    }

    # ── 7. Console summary ────────────────────────────────────────────
    sig    = scoring["signal"]
    score  = scoring["score"]
    checks = f"{scoring['checks_passed']}/{scoring['total_checks']}"

    print(f"\n  {'─' * (W - 2)}")
    print(f"  {'SIGNAL':<14} {sig}")
    print(f"  {'SCORE':<14} {score}/100  ({checks} checks passed)")
    print(f"  {'ENTRY':<14} ${entry:>12,.2f}")
    print(f"  {'STOP':<14} ${stop:>12,.2f}   (2 × ATR)")
    print(f"  {'TARGET':<14} ${target:>12,.2f}   (4 × ATR)")
    print(f"  {'R/R':<14} 2.0:1")
    print(f"  {'─' * (W - 2)}")
    print(f"  {'STAGE':<14} {stage['description']}")
    print(f"  {'WYCKOFF':<14} {wyckoff['scheme'].title()} Phase {wyckoff['phase']}")
    w_events = ", ".join(e["event"] for e in wyckoff.get("events", []))
    if w_events:
        print(f"  {'  Events':<14} {w_events}")
    print(f"  {'STACK':<14} {indicators['stack'].upper()}")
    print(f"  {'RSI':<14} {indicators['rsi']:.1f}  ({indicators['rsi_zone']})")
    print(f"  {'MACD':<14} {'bullish' if indicators['macd_bullish'] else 'bearish'}, "
          f"histogram {indicators['macd_hist_direction']}")
    print(f"  {'ATR':<14} ${atr_val:.2f}  ({indicators['atr_pct']:.1f}% of price)")
    print(f"  {'TTM SQZ':<14} {'ON' if indicators['ttm_squeeze_on'] else 'OFF'} "
          f"({indicators['ttm_squeeze_bars']} bars), "
          f"momentum {indicators['ttm_momentum_direction']}")

    if early_warnings:
        print(f"\n  {'─' * (W - 2)}")
        print("  EARLY WARNINGS:")
        for w in early_warnings:
            # simple word-wrap at W-6
            words = ("⚡ " + w).split()
            line  = "    "
            for word in words:
                if len(line) + len(word) + 1 > W - 2:
                    print(line)
                    line = "      " + word + " "
                else:
                    line += word + " "
            if line.strip():
                print(line)

    print(f"\n  {'─' * (W - 2)}")
    print("  NARRATIVE:")
    words = narrative.split()
    line  = "  "
    for word in words:
        if len(line) + len(word) + 1 > W - 2:
            print(line)
            line = "  " + word + " "
        else:
            line += word + " "
    if line.strip():
        print(line)
    print(f"  {'═' * (W - 2)}\n")

    return result


# ══════════════════════════════════════════════════════════════════════════════
#  ADVANCED ANALYSIS ENGINES
# ══════════════════════════════════════════════════════════════════════════════

def vwap_engine(df: pd.DataFrame) -> dict:
    """Calculate VWAP and VWAP bands (standard deviation envelopes)."""
    try:
        typical = (df["high"] + df["low"] + df["close"]) / 3
        cum_vol = df["volume"].cumsum()
        cum_tp_vol = (typical * df["volume"]).cumsum()

        vwap = cum_tp_vol / cum_vol
        current_vwap = float(vwap.iloc[-1])
        current_price = float(df["close"].iloc[-1])

        # VWAP deviation bands (1 and 2 std)
        squared_diff = ((typical - vwap) ** 2 * df["volume"]).cumsum()
        vwap_std = np.sqrt(squared_diff / cum_vol)
        upper_1 = float((vwap + vwap_std).iloc[-1])
        lower_1 = float((vwap - vwap_std).iloc[-1])
        upper_2 = float((vwap + 2 * vwap_std).iloc[-1])
        lower_2 = float((vwap - 2 * vwap_std).iloc[-1])

        position = "above" if current_price > current_vwap else "below"
        deviation_pct = round((current_price - current_vwap) / current_vwap * 100, 2)

        return {
            "vwap": round(current_vwap, 2),
            "upper_1": round(upper_1, 2),
            "lower_1": round(lower_1, 2),
            "upper_2": round(upper_2, 2),
            "lower_2": round(lower_2, 2),
            "position": position,
            "deviation_pct": deviation_pct,
            "at_upper_band": current_price >= upper_1,
            "at_lower_band": current_price <= lower_1,
            "extreme_upper": current_price >= upper_2,
            "extreme_lower": current_price <= lower_2,
        }
    except Exception:
        return {"vwap": 0, "position": "unknown", "deviation_pct": 0}


def bollinger_engine(df: pd.DataFrame, period: int = 20, std_mult: float = 2.0) -> dict:
    """Bollinger Band analysis with squeeze detection."""
    try:
        close = df["close"]
        sma = close.rolling(period).mean()
        std = close.rolling(period).std()

        upper = sma + std_mult * std
        lower = sma - std_mult * std
        bandwidth = ((upper - lower) / sma * 100)

        current_bw = float(bandwidth.iloc[-1])
        avg_bw = float(bandwidth.rolling(120).mean().iloc[-1]) if len(bandwidth) > 120 else float(bandwidth.mean())
        pct_b = float((close.iloc[-1] - lower.iloc[-1]) / (upper.iloc[-1] - lower.iloc[-1])) if (upper.iloc[-1] - lower.iloc[-1]) > 0 else 0.5

        # Squeeze: bandwidth < 50% of its average
        squeeze = current_bw < avg_bw * 0.5
        # Expansion: bandwidth > 150% of average
        expansion = current_bw > avg_bw * 1.5

        # Count bars in squeeze
        squeeze_bars = 0
        for i in range(len(bandwidth) - 1, -1, -1):
            if float(bandwidth.iloc[i]) < avg_bw * 0.5:
                squeeze_bars += 1
            else:
                break

        return {
            "upper": round(float(upper.iloc[-1]), 2),
            "lower": round(float(lower.iloc[-1]), 2),
            "sma": round(float(sma.iloc[-1]), 2),
            "bandwidth": round(current_bw, 2),
            "avg_bandwidth": round(avg_bw, 2),
            "pct_b": round(pct_b, 3),
            "squeeze": squeeze,
            "expansion": expansion,
            "squeeze_bars": squeeze_bars,
            "position": "above_sma" if close.iloc[-1] > sma.iloc[-1] else "below_sma",
        }
    except Exception:
        return {"squeeze": False, "expansion": False, "bandwidth": 0, "pct_b": 0.5}


def volume_profile_engine(df: pd.DataFrame, num_bins: int = 20) -> dict:
    """Simple volume profile — identify high-volume price zones (support/resistance)."""
    try:
        price_range = float(df["high"].max() - df["low"].min())
        if price_range <= 0:
            return {"poc": 0, "val_high": 0, "val_low": 0, "zones": []}

        bin_size = price_range / num_bins
        low_base = float(df["low"].min())
        bins = np.zeros(num_bins)

        for _, row in df.iterrows():
            bar_low = float(row["low"])
            bar_high = float(row["high"])
            bar_vol = float(row["volume"])
            lo_bin = max(0, int((bar_low - low_base) / bin_size))
            hi_bin = min(num_bins - 1, int((bar_high - low_base) / bin_size))
            spread = max(1, hi_bin - lo_bin + 1)
            for b in range(lo_bin, hi_bin + 1):
                if b < num_bins:
                    bins[b] += bar_vol / spread

        # Point of control (highest volume price)
        poc_bin = int(np.argmax(bins))
        poc_price = round(low_base + (poc_bin + 0.5) * bin_size, 2)

        # Value Area (70% of volume)
        total_vol = np.sum(bins)
        target_vol = total_vol * 0.70
        sorted_bins = sorted(range(num_bins), key=lambda i: bins[i], reverse=True)
        va_vol = 0
        va_bins = set()
        for b in sorted_bins:
            va_vol += bins[b]
            va_bins.add(b)
            if va_vol >= target_vol:
                break

        va_low = round(low_base + min(va_bins) * bin_size, 2)
        va_high = round(low_base + (max(va_bins) + 1) * bin_size, 2)

        current_price = float(df["close"].iloc[-1])
        in_value_area = va_low <= current_price <= va_high

        # Top 5 volume zones
        top_zones = sorted(range(num_bins), key=lambda i: bins[i], reverse=True)[:5]
        zones = [{"price": round(low_base + (b + 0.5) * bin_size, 2), "volume": round(float(bins[b]))} for b in top_zones]

        return {
            "poc": poc_price,
            "val_high": va_high,
            "val_low": va_low,
            "in_value_area": in_value_area,
            "above_poc": current_price > poc_price,
            "zones": zones,
        }
    except Exception:
        return {"poc": 0, "val_high": 0, "val_low": 0, "zones": []}


def divergence_engine(df: pd.DataFrame) -> dict:
    """Detect bullish and bearish divergences on RSI and MACD."""
    try:
        close = df["close"].values.astype(float)
        rsi_vals = _rsi(df["close"]).values

        # MACD
        ema12 = df["close"].ewm(span=12).mean()
        ema26 = df["close"].ewm(span=26).mean()
        macd_line = (ema12 - ema26).values

        lookback = min(50, len(close) - 5)
        divergences = []

        # Find swing lows in price
        for i in range(len(close) - lookback, len(close) - 3):
            if i < 2:
                continue
            # Price makes lower low
            if close[i] < close[i-2] and close[i] < close[i+2]:
                # Check if RSI makes higher low (bullish divergence)
                for j in range(max(0, i - 20), i - 2):
                    if close[j] < close[j-1] if j > 0 else False:
                        if close[i] < close[j] and rsi_vals[i] > rsi_vals[j]:
                            divergences.append({
                                "type": "bullish_rsi",
                                "description": f"Bullish RSI divergence: price lower low but RSI higher low at bar {i}",
                            })
                            break
                # MACD divergence
                for j in range(max(0, i - 20), i - 2):
                    if close[j] < close[j-1] if j > 0 else False:
                        if close[i] < close[j] and macd_line[i] > macd_line[j]:
                            divergences.append({
                                "type": "bullish_macd",
                                "description": f"Bullish MACD divergence: price lower low but MACD higher low",
                            })
                            break

        # Find swing highs in price (bearish divergence)
        for i in range(len(close) - lookback, len(close) - 3):
            if i < 2:
                continue
            if close[i] > close[i-2] and close[i] > close[i+2]:
                for j in range(max(0, i - 20), i - 2):
                    if close[j] > close[j-1] if j > 0 else False:
                        if close[i] > close[j] and rsi_vals[i] < rsi_vals[j]:
                            divergences.append({
                                "type": "bearish_rsi",
                                "description": f"Bearish RSI divergence: price higher high but RSI lower high",
                            })
                            break

        # Deduplicate
        seen = set()
        unique = []
        for d in divergences:
            key = d["type"]
            if key not in seen:
                seen.add(key)
                unique.append(d)

        return {
            "bullish_rsi_div": any(d["type"] == "bullish_rsi" for d in unique),
            "bearish_rsi_div": any(d["type"] == "bearish_rsi" for d in unique),
            "bullish_macd_div": any(d["type"] == "bullish_macd" for d in unique),
            "divergences": unique,
        }
    except Exception:
        return {"bullish_rsi_div": False, "bearish_rsi_div": False, "bullish_macd_div": False, "divergences": []}


def market_structure_engine(df: pd.DataFrame) -> dict:
    """Analyze market structure: higher highs/lows, trend strength, key levels."""
    try:
        highs = df["high"].values.astype(float)
        lows = df["low"].values.astype(float)
        close = df["close"].values.astype(float)

        # Find recent swing points (last 50 bars)
        swing_highs = []
        swing_lows = []
        lookback = min(50, len(close) - 4)

        for i in range(len(close) - lookback, len(close) - 2):
            if i < 2:
                continue
            if highs[i] > highs[i-1] and highs[i] > highs[i-2] and highs[i] > highs[i+1] and highs[i] >= highs[i+2]:
                swing_highs.append(float(highs[i]))
            if lows[i] < lows[i-1] and lows[i] < lows[i-2] and lows[i] < lows[i+1] and lows[i] <= lows[i+2]:
                swing_lows.append(float(lows[i]))

        # Determine structure
        hh = len(swing_highs) >= 2 and swing_highs[-1] > swing_highs[-2] if len(swing_highs) >= 2 else False
        hl = len(swing_lows) >= 2 and swing_lows[-1] > swing_lows[-2] if len(swing_lows) >= 2 else False
        lh = len(swing_highs) >= 2 and swing_highs[-1] < swing_highs[-2] if len(swing_highs) >= 2 else False
        ll = len(swing_lows) >= 2 and swing_lows[-1] < swing_lows[-2] if len(swing_lows) >= 2 else False

        if hh and hl:
            structure = "uptrend"
            description = "Higher highs and higher lows - bullish market structure"
        elif lh and ll:
            structure = "downtrend"
            description = "Lower highs and lower lows - bearish market structure"
        elif hh and ll:
            structure = "expanding"
            description = "Expanding range - volatility increasing"
        elif lh and hl:
            structure = "contracting"
            description = "Contracting range - consolidation/squeeze"
        else:
            structure = "unclear"
            description = "Mixed signals - no clear structure"

        # Key levels
        recent_high = float(max(swing_highs[-3:])) if len(swing_highs) >= 3 else float(df["high"].tail(20).max())
        recent_low = float(min(swing_lows[-3:])) if len(swing_lows) >= 3 else float(df["low"].tail(20).min())

        return {
            "structure": structure,
            "description": description,
            "higher_highs": hh,
            "higher_lows": hl,
            "lower_highs": lh,
            "lower_lows": ll,
            "swing_highs": swing_highs[-5:] if len(swing_highs) >= 5 else swing_highs,
            "swing_lows": swing_lows[-5:] if len(swing_lows) >= 5 else swing_lows,
            "resistance": round(recent_high, 2),
            "support": round(recent_low, 2),
            "num_swing_highs": len(swing_highs),
            "num_swing_lows": len(swing_lows),
        }
    except Exception:
        return {"structure": "unknown", "description": "Analysis failed", "swing_highs": [], "swing_lows": []}


# ══════════════════════════════════════════════════════════════════════════════
#  FIBONACCI ANALYSIS ENGINE
# ══════════════════════════════════════════════════════════════════════════════

def fibonacci_engine(df: pd.DataFrame, lookback: int = 60) -> dict:
    """Auto-detect swing high/low and compute Fibonacci retracement + extension levels."""
    try:
        high = df["high"].values.astype(float)
        low = df["low"].values.astype(float)
        close = df["close"].values.astype(float)

        recent_high = float(np.max(high[-lookback:]))
        recent_low = float(np.min(low[-lookback:]))
        current = float(close[-1])
        diff = recent_high - recent_low

        if diff <= 0:
            return {"levels": {}, "nearest_support": 0, "nearest_resistance": 0}

        # Standard fib levels
        levels = {
            "0.0":   round(recent_high, 2),
            "0.236": round(recent_high - diff * 0.236, 2),
            "0.382": round(recent_high - diff * 0.382, 2),
            "0.500": round(recent_high - diff * 0.500, 2),
            "0.618": round(recent_high - diff * 0.618, 2),
            "0.786": round(recent_high - diff * 0.786, 2),
            "1.0":   round(recent_low, 2),
            # Extensions
            "1.272": round(recent_high + diff * 0.272, 2),
            "1.618": round(recent_high + diff * 0.618, 2),
            "2.0":   round(recent_high + diff * 1.000, 2),
        }

        # Find nearest support and resistance
        supports = [v for v in levels.values() if v < current]
        resistances = [v for v in levels.values() if v > current]
        nearest_support = max(supports) if supports else recent_low
        nearest_resistance = min(resistances) if resistances else recent_high

        # Which fib zone is price in?
        fib_zone = "above 0%"
        for name, level in sorted(levels.items(), key=lambda x: x[1], reverse=True):
            if current <= level:
                fib_zone = f"near {name} ({level})"

        # Distance to key levels
        dist_to_618 = round((levels["0.618"] - current) / current * 100, 2)
        dist_to_382 = round((levels["0.382"] - current) / current * 100, 2)

        return {
            "swing_high": recent_high,
            "swing_low": recent_low,
            "levels": levels,
            "fib_zone": fib_zone,
            "nearest_support": round(nearest_support, 2),
            "nearest_resistance": round(nearest_resistance, 2),
            "dist_to_618_pct": dist_to_618,
            "dist_to_382_pct": dist_to_382,
            "retracement_pct": round((recent_high - current) / diff * 100, 1) if diff > 0 else 0,
            "at_golden_pocket": abs(current - levels["0.618"]) / current < 0.02,  # within 2% of 61.8%
        }
    except Exception:
        return {"levels": {}, "nearest_support": 0, "nearest_resistance": 0}


# ══════════════════════════════════════════════════════════════════════════════
#  RELATIVE STRENGTH ENGINE
# ══════════════════════════════════════════════════════════════════════════════

def relative_strength_engine(df: pd.DataFrame, ticker: str) -> dict:
    """Compare ticker's performance against SPY (market benchmark)."""
    try:
        import yfinance as yf

        # Get SPY data for comparison
        spy = yf.download("SPY", period="6mo", interval="1d", progress=False)
        if spy.empty:
            return {"rs_ratio": 1.0, "outperforming": False, "rs_trend": "neutral"}

        # Align dates
        ticker_close = df["close"].values.astype(float)
        spy_close = spy["Close"].values.astype(float)

        # Use last N common bars
        n = min(len(ticker_close), len(spy_close), 60)
        tc = ticker_close[-n:]
        sc = spy_close[-n:]

        # Relative strength ratio
        ticker_return = (tc[-1] / tc[0] - 1) * 100
        spy_return = (sc[-1] / sc[0] - 1) * 100
        rs_ratio = round(ticker_return / spy_return if spy_return != 0 else 1.0, 2)

        # RS line slope (is relative strength improving?)
        rs_line = tc / sc
        rs_slope = float(np.polyfit(range(len(rs_line)), rs_line, 1)[0])

        # 20-day and 50-day RS
        if n >= 50:
            rs_20d = round((tc[-1] / tc[-20] - 1) / (sc[-1] / sc[-20] - 1) if (sc[-1] / sc[-20] - 1) != 0 else 1.0, 2)
            rs_50d = round((tc[-1] / tc[-50] - 1) / (sc[-1] / sc[-50] - 1) if (sc[-1] / sc[-50] - 1) != 0 else 1.0, 2)
        else:
            rs_20d = rs_ratio
            rs_50d = rs_ratio

        return {
            "rs_ratio": rs_ratio,
            "ticker_return_60d": round(ticker_return, 2),
            "spy_return_60d": round(spy_return, 2),
            "outperforming": ticker_return > spy_return,
            "rs_trend": "improving" if rs_slope > 0 else "deteriorating",
            "rs_20d": rs_20d,
            "rs_50d": rs_50d,
            "alpha": round(ticker_return - spy_return, 2),
        }
    except Exception:
        return {"rs_ratio": 1.0, "outperforming": False, "rs_trend": "neutral", "alpha": 0}


# ══════════════════════════════════════════════════════════════════════════════
#  MULTI-TIMEFRAME RSI ENGINE
# ══════════════════════════════════════════════════════════════════════════════

def multi_tf_rsi_engine(ticker: str) -> dict:
    """Calculate RSI across daily, weekly, monthly for historical context."""
    try:
        import yfinance as yf
        results = {}

        for tf_label, yf_tf, yf_period in [("daily", "1d", "2y"), ("weekly", "1wk", "5y"), ("monthly", "1mo", "10y")]:
            data = yf.download(ticker, period=yf_period, interval=yf_tf, progress=False)
            if data.empty or len(data) < 20:
                continue

            close = data["Close"].values.astype(float).flatten()
            rsi_series = []

            # RSI calculation
            deltas = np.diff(close)
            gains = np.where(deltas > 0, deltas, 0)
            losses = np.where(deltas < 0, -deltas, 0)
            period = 14
            if len(gains) < period + 1:
                continue

            avg_gain = np.mean(gains[:period])
            avg_loss = np.mean(losses[:period])

            for i in range(period, len(gains)):
                avg_gain = (avg_gain * (period - 1) + gains[i]) / period
                avg_loss = (avg_loss * (period - 1) + losses[i]) / period
                rs = avg_gain / avg_loss if avg_loss > 0 else 100
                rsi_series.append(100 - (100 / (1 + rs)))

            if not rsi_series:
                continue

            current_rsi = round(rsi_series[-1], 1)
            rsi_arr = np.array(rsi_series)
            percentile = round(float(np.sum(rsi_arr <= current_rsi) / len(rsi_arr) * 100), 1)

            # Find last time RSI was this low/high
            threshold = 3.0
            bars_since = len(rsi_arr)
            for i in range(len(rsi_arr) - 2, -1, -1):
                if abs(rsi_arr[i] - current_rsi) <= threshold:
                    bars_since = len(rsi_arr) - 1 - i
                    break

            results[tf_label] = {
                "rsi": current_rsi,
                "percentile": percentile,
                "min": round(float(np.min(rsi_arr)), 1),
                "max": round(float(np.max(rsi_arr)), 1),
                "mean": round(float(np.mean(rsi_arr)), 1),
                "bars_since_similar": bars_since,
                "zone": "oversold" if current_rsi < 30 else "overbought" if current_rsi > 70 else "neutral",
                "extreme": percentile <= 5 or percentile >= 95,
            }

        # Generate alerts
        alerts = []
        for tf, data in results.items():
            if data.get("extreme"):
                zone = "oversold" if data["rsi"] < 50 else "overbought"
                alerts.append(f"{ticker} {tf} RSI at {data['rsi']} — {data['percentile']}th percentile ({zone})")

        return {"timeframes": results, "alerts": alerts}
    except Exception:
        return {"timeframes": {}, "alerts": []}


# ══════════════════════════════════════════════════════════════════════════════
#  INSTITUTIONAL ACCUMULATION/DISTRIBUTION ENGINE
# ══════════════════════════════════════════════════════════════════════════════

def accumulation_distribution_engine(df: pd.DataFrame) -> dict:
    """Detect institutional accumulation or distribution using price-volume analysis."""
    try:
        close = df["close"].values.astype(float)
        high = df["high"].values.astype(float)
        low = df["low"].values.astype(float)
        volume = df["volume"].values.astype(float)

        n = len(close)
        lookback = min(50, n - 1)

        # Accumulation/Distribution Line
        ad_line = np.zeros(n)
        for i in range(n):
            hl_range = high[i] - low[i]
            if hl_range > 0:
                clv = ((close[i] - low[i]) - (high[i] - close[i])) / hl_range
                ad_line[i] = clv * volume[i] + (ad_line[i-1] if i > 0 else 0)
            elif i > 0:
                ad_line[i] = ad_line[i-1]

        # AD line trend
        recent_ad = ad_line[-lookback:]
        ad_slope = float(np.polyfit(range(len(recent_ad)), recent_ad, 1)[0])
        ad_rising = ad_slope > 0

        # Price trend
        recent_close = close[-lookback:]
        price_slope = float(np.polyfit(range(len(recent_close)), recent_close, 1)[0])
        price_rising = price_slope > 0

        # Detect divergence (institutional activity)
        if price_rising and not ad_rising:
            pattern = "distribution"
            description = "Price rising but AD line falling — smart money distributing (selling into strength)"
        elif not price_rising and ad_rising:
            pattern = "accumulation"
            description = "Price falling but AD line rising — smart money accumulating (buying the dip)"
        elif price_rising and ad_rising:
            pattern = "confirmed_uptrend"
            description = "Price and AD line both rising — healthy uptrend with institutional support"
        else:
            pattern = "confirmed_downtrend"
            description = "Price and AD line both falling — institutional selling confirms downtrend"

        # On-Balance Volume analysis
        obv = np.zeros(n)
        for i in range(1, n):
            if close[i] > close[i-1]:
                obv[i] = obv[i-1] + volume[i]
            elif close[i] < close[i-1]:
                obv[i] = obv[i-1] - volume[i]
            else:
                obv[i] = obv[i-1]

        obv_slope = float(np.polyfit(range(lookback), obv[-lookback:], 1)[0])
        obv_trend = "rising" if obv_slope > 0 else "falling"

        # Volume-weighted price strength
        recent_vol = volume[-lookback:]
        avg_vol = np.mean(recent_vol)
        high_vol_bars = np.sum(recent_vol > avg_vol * 1.5)
        high_vol_up = 0
        high_vol_down = 0
        for i in range(-lookback, 0):
            if volume[i] > avg_vol * 1.5:
                if close[i] > close[i-1]:
                    high_vol_up += 1
                else:
                    high_vol_down += 1

        return {
            "pattern": pattern,
            "description": description,
            "ad_rising": ad_rising,
            "obv_trend": obv_trend,
            "high_vol_up_bars": int(high_vol_up),
            "high_vol_down_bars": int(high_vol_down),
            "institutional_bias": "bullish" if high_vol_up > high_vol_down else "bearish" if high_vol_down > high_vol_up else "neutral",
            "conviction": "strong" if abs(high_vol_up - high_vol_down) >= 5 else "moderate" if abs(high_vol_up - high_vol_down) >= 2 else "weak",
        }
    except Exception:
        return {"pattern": "unknown", "description": "Analysis failed", "institutional_bias": "neutral"}


# ══════════════════════════════════════════════════════════════════════════════
#  RISK/REWARD OPTIMIZER
# ══════════════════════════════════════════════════════════════════════════════

def risk_reward_optimizer(df: pd.DataFrame, direction: str = "long") -> dict:
    """Calculate optimal entry, stop, and target based on structure + ATR."""
    try:
        close = df["close"].values.astype(float)
        high = df["high"].values.astype(float)
        low = df["low"].values.astype(float)
        current = float(close[-1])

        # ATR for volatility-based stops
        atr_series = []
        for i in range(1, len(close)):
            tr = max(high[i] - low[i], abs(high[i] - close[i-1]), abs(low[i] - close[i-1]))
            atr_series.append(tr)
        atr_14 = float(np.mean(atr_series[-14:])) if len(atr_series) >= 14 else float(np.mean(atr_series))

        # Recent structure levels
        lookback = min(30, len(close) - 4)
        recent_lows = []
        recent_highs = []
        for i in range(len(close) - lookback, len(close) - 2):
            if i < 2:
                continue
            if low[i] < low[i-1] and low[i] < low[i+1]:
                recent_lows.append(float(low[i]))
            if high[i] > high[i-1] and high[i] > high[i+1]:
                recent_highs.append(float(high[i]))

        if direction == "long":
            # Entry: current price or nearest support
            entry = current
            # Stop: below nearest structure low or 2x ATR
            structure_stop = min(recent_lows[-3:]) if len(recent_lows) >= 3 else current - 2 * atr_14
            atr_stop = current - 2 * atr_14
            stop = max(structure_stop, atr_stop)  # Tighter of the two
            # Targets at 2:1, 3:1, 4:1 R:R
            risk = entry - stop
            targets = {
                "2:1": round(entry + risk * 2, 2),
                "3:1": round(entry + risk * 3, 2),
                "4:1": round(entry + risk * 4, 2),
            }
            # Structure target: nearest resistance
            structure_target = max(recent_highs[-3:]) if len(recent_highs) >= 3 else entry + 3 * atr_14
        else:
            entry = current
            structure_stop = max(recent_highs[-3:]) if len(recent_highs) >= 3 else current + 2 * atr_14
            atr_stop = current + 2 * atr_14
            stop = min(structure_stop, atr_stop)
            risk = stop - entry
            targets = {
                "2:1": round(entry - risk * 2, 2),
                "3:1": round(entry - risk * 3, 2),
                "4:1": round(entry - risk * 4, 2),
            }
            structure_target = min(recent_lows[-3:]) if len(recent_lows) >= 3 else entry - 3 * atr_14

        risk_pct = round(abs(entry - stop) / entry * 100, 2)
        reward_pct = round(abs(targets["3:1"] - entry) / entry * 100, 2)

        return {
            "entry": round(entry, 2),
            "stop": round(stop, 2),
            "stop_type": "structure" if abs(stop - (current - 2 * atr_14)) > 0.01 else "atr",
            "targets": targets,
            "structure_target": round(structure_target, 2),
            "risk_pct": risk_pct,
            "reward_pct": reward_pct,
            "rr_ratio": round(reward_pct / risk_pct, 1) if risk_pct > 0 else 0,
            "atr_14": round(atr_14, 2),
            "atr_pct": round(atr_14 / current * 100, 2),
        }
    except Exception:
        return {"entry": 0, "stop": 0, "targets": {}, "rr_ratio": 0}


# ══════════════════════════════════════════════════════════════════════════════
#  FUNDAMENTALS ENGINE
# ══════════════════════════════════════════════════════════════════════════════

def fundamentals_engine(ticker: str) -> dict:
    """
    Pull fundamental data and generate valuation context.
    Compares current PE/PB/PS to historical ranges and flags cheap/expensive.
    """
    try:
        import yfinance as yf
        t = yf.Ticker(ticker)
        info = t.info

        pe = info.get("trailingPE")
        fwd_pe = info.get("forwardPE")
        pb = info.get("priceToBook")
        ps = info.get("priceToSalesTrailing12Months")
        ev_ebitda = info.get("enterpriseToEbitda")
        profit_margin = info.get("profitMargins")
        roe = info.get("returnOnEquity")
        rev_growth = info.get("revenueGrowth")
        earn_growth = info.get("earningsGrowth")
        div_yield = info.get("dividendYield")
        mcap = info.get("marketCap")
        sector = info.get("sector", "Unknown")
        industry = info.get("industry", "Unknown")
        w52_high = info.get("fiftyTwoWeekHigh")
        w52_low = info.get("fiftyTwoWeekLow")
        current = info.get("currentPrice") or info.get("regularMarketPrice", 0)
        target = info.get("targetMeanPrice")
        analyst_count = info.get("numberOfAnalystOpinions", 0)
        recommendation = info.get("recommendationKey", "none")
        debt_equity = info.get("debtToEquity")
        fcf = info.get("freeCashflow")
        revenue = info.get("totalRevenue")
        net_income = info.get("netIncomeToCommon")

        # ── Valuation context ──
        # Sector PE averages (approximate)
        sector_pe_avg = {
            "Technology": 30, "Communication Services": 22, "Consumer Cyclical": 25,
            "Consumer Defensive": 22, "Healthcare": 20, "Financial Services": 14,
            "Industrials": 22, "Energy": 12, "Basic Materials": 16,
            "Real Estate": 35, "Utilities": 18,
        }
        avg_pe = sector_pe_avg.get(sector, 20)

        pe_status = "N/A"
        pe_alert = None
        if pe and pe > 0:
            if pe < avg_pe * 0.7:
                pe_status = "historically_cheap"
                pe_alert = f"{ticker} PE of {pe:.1f} is significantly below sector average of {avg_pe}. Historically cheap — potential value opportunity."
            elif pe < avg_pe * 0.9:
                pe_status = "below_average"
                pe_alert = f"{ticker} PE of {pe:.1f} is below sector average of {avg_pe}. Trading at a discount."
            elif pe > avg_pe * 1.5:
                pe_status = "expensive"
                pe_alert = f"{ticker} PE of {pe:.1f} is well above sector average of {avg_pe}. Premium valuation — growth must justify."
            elif pe > avg_pe * 1.2:
                pe_status = "above_average"
            else:
                pe_status = "fair_value"

        # Analyst upside/downside
        upside_pct = round((target / current - 1) * 100, 1) if target and current else None

        # Quality score (simple fundamental quality)
        quality = 0
        if profit_margin and profit_margin > 0.15: quality += 1
        if roe and roe > 0.15: quality += 1
        if rev_growth and rev_growth > 0.10: quality += 1
        if earn_growth and earn_growth > 0.15: quality += 1
        if debt_equity and debt_equity < 100: quality += 1
        quality_label = "High" if quality >= 4 else "Good" if quality >= 3 else "Average" if quality >= 2 else "Weak"

        return {
            "pe": round(pe, 1) if pe else None,
            "forward_pe": round(fwd_pe, 1) if fwd_pe else None,
            "pb": round(pb, 2) if pb else None,
            "ps": round(ps, 2) if ps else None,
            "ev_ebitda": round(ev_ebitda, 1) if ev_ebitda else None,
            "profit_margin": round(profit_margin * 100, 1) if profit_margin else None,
            "roe": round(roe * 100, 1) if roe else None,
            "revenue_growth": round(rev_growth * 100, 1) if rev_growth else None,
            "earnings_growth": round(earn_growth * 100, 1) if earn_growth else None,
            "dividend_yield": round(div_yield * 100, 2) if div_yield else None,
            "market_cap": mcap,
            "market_cap_fmt": f"${mcap/1e12:.2f}T" if mcap and mcap >= 1e12 else f"${mcap/1e9:.1f}B" if mcap and mcap >= 1e9 else f"${mcap/1e6:.0f}M" if mcap else "N/A",
            "sector": sector,
            "industry": industry,
            "w52_high": w52_high,
            "w52_low": w52_low,
            "pct_from_high": round((w52_high - current) / w52_high * 100, 1) if w52_high and current else None,
            "analyst_target": target,
            "analyst_upside_pct": upside_pct,
            "analyst_count": analyst_count,
            "recommendation": recommendation,
            "debt_to_equity": round(debt_equity, 1) if debt_equity else None,
            "free_cash_flow": fcf,
            "pe_status": pe_status,
            "pe_alert": pe_alert,
            "sector_avg_pe": avg_pe,
            "quality_score": quality,
            "quality_label": quality_label,
        }
    except Exception as e:
        return {"error": str(e), "pe": None, "sector": "Unknown"}


# ══════════════════════════════════════════════════════════════════════════════
#  DEMARK SEQUENTIAL (TD9 / TD13)
# ══════════════════════════════════════════════════════════════════════════════

def demark_sequential(df: pd.DataFrame) -> dict:
    """
    DeMark TD Sequential — identifies trend exhaustion via 9-count and 13-count.

    TD Setup (9-count):
    - Buy setup: 9 consecutive closes BELOW the close 4 bars earlier
    - Sell setup: 9 consecutive closes ABOVE the close 4 bars earlier
    - A completed 9 signals potential trend exhaustion

    TD Countdown (13-count):
    - After a completed setup, count 13 bars where close <= low 2 bars ago (buy)
      or close >= high 2 bars ago (sell)
    - Non-consecutive — the 13 can take many bars to complete
    - A completed 13 is a stronger exhaustion signal

    Multi-timeframe: run on the provided df (which could be daily, weekly, etc.)
    """
    try:
        close = df["close"].values.astype(float)
        high = df["high"].values.astype(float)
        low = df["low"].values.astype(float)
        n = len(close)

        if n < 20:
            return {"buy_setup": 0, "sell_setup": 0, "buy_countdown": 0, "sell_countdown": 0,
                    "active_signal": None, "bars": []}

        # ── TD Setup (9-count) ──
        buy_count = 0
        sell_count = 0
        buy_setup_complete = False
        sell_setup_complete = False
        buy_setup_bar = 0
        sell_setup_bar = 0
        bar_labels = [None] * n

        for i in range(4, n):
            # Buy setup: close < close[i-4]
            if close[i] < close[i - 4]:
                buy_count += 1
                sell_count = 0
                if buy_count >= 9:
                    buy_setup_complete = True
                    buy_setup_bar = i
                    bar_labels[i] = f"BUY_9"
                    buy_count = 0
                elif buy_count >= 7:
                    bar_labels[i] = f"BUY_{buy_count}"
            # Sell setup: close > close[i-4]
            elif close[i] > close[i - 4]:
                sell_count += 1
                buy_count = 0
                if sell_count >= 9:
                    sell_setup_complete = True
                    sell_setup_bar = i
                    bar_labels[i] = f"SELL_9"
                    sell_count = 0
                elif sell_count >= 7:
                    bar_labels[i] = f"SELL_{sell_count}"
            else:
                buy_count = 0
                sell_count = 0

        # ── TD Countdown (13-count) — after setup ──
        buy_countdown = 0
        sell_countdown = 0

        if buy_setup_complete:
            for i in range(buy_setup_bar + 1, n):
                if i >= 2 and close[i] <= low[i - 2]:
                    buy_countdown += 1
                    if buy_countdown >= 13:
                        bar_labels[i] = "BUY_13"
                        break

        if sell_setup_complete:
            for i in range(sell_setup_bar + 1, n):
                if i >= 2 and close[i] >= high[i - 2]:
                    sell_countdown += 1
                    if sell_countdown >= 13:
                        bar_labels[i] = "SELL_13"
                        break

        # ── Current state ──
        # What's the most recent active count?
        current_buy_setup = 0
        current_sell_setup = 0
        for i in range(n - 1, max(n - 15, 3), -1):
            if close[i] < close[i - 4]:
                current_buy_setup += 1
            else:
                break
        for i in range(n - 1, max(n - 15, 3), -1):
            if close[i] > close[i - 4]:
                current_sell_setup += 1
            else:
                break

        # Active signal determination
        active_signal = None
        signal_strength = "none"

        if current_buy_setup >= 9 or buy_countdown >= 13:
            active_signal = "BUY_EXHAUSTION"
            signal_strength = "strong" if buy_countdown >= 13 else "moderate"
        elif current_sell_setup >= 9 or sell_countdown >= 13:
            active_signal = "SELL_EXHAUSTION"
            signal_strength = "strong" if sell_countdown >= 13 else "moderate"
        elif current_buy_setup >= 7:
            active_signal = "BUY_FORMING"
            signal_strength = "early"
        elif current_sell_setup >= 7:
            active_signal = "SELL_FORMING"
            signal_strength = "early"

        return {
            "buy_setup_count": min(current_buy_setup, 9),
            "sell_setup_count": min(current_sell_setup, 9),
            "buy_countdown": buy_countdown,
            "sell_countdown": sell_countdown,
            "buy_setup_complete": buy_setup_complete,
            "sell_setup_complete": sell_setup_complete,
            "active_signal": active_signal,
            "signal_strength": signal_strength,
            "description": (
                f"TD Buy {current_buy_setup}/9" if current_buy_setup >= 7 else
                f"TD Sell {current_sell_setup}/9" if current_sell_setup >= 7 else
                f"TD Buy Countdown {buy_countdown}/13" if buy_countdown >= 8 else
                f"TD Sell Countdown {sell_countdown}/13" if sell_countdown >= 8 else
                "No active DeMark count"
            ),
        }
    except Exception:
        return {"buy_setup_count": 0, "sell_setup_count": 0, "active_signal": None, "signal_strength": "none"}


# ══════════════════════════════════════════════════════════════════════════════
#  SERIALISATION HELPER
# ══════════════════════════════════════════════════════════════════════════════

def to_json(result: dict, indent: int = 2) -> str:
    """
    Serialise the analyze() result to a JSON string.
    Handles numpy scalars and booleans gracefully.
    """
    def _default(obj):
        if isinstance(obj, (np.integer,)):  return int(obj)
        if isinstance(obj, (np.floating,)): return float(obj)
        if isinstance(obj, (np.bool_,)):    return bool(obj)
        if isinstance(obj, (np.ndarray,)):  return obj.tolist()
        raise TypeError(f"Object of type {type(obj)} is not JSON serialisable")

    return json.dumps(result, indent=indent, default=_default)


# ══════════════════════════════════════════════════════════════════════════════
#  ENTRY POINT  (run directly for a quick NVDA test)
# ══════════════════════════════════════════════════════════════════════════════

if __name__ == "__main__":
    result = analyze("NVDA", "1d")
    print(to_json(result))
