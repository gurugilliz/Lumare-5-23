# Lumare Signal Engine — Algorithm Documentation

## Overview

The Lumare scoring engine is a **14-engine system** that analyzes any ticker across multiple dimensions to produce a single conviction score (0-100) with a directional signal. It combines classical technical analysis (Weinstein, Wyckoff) with modern quantitative methods (ICT, volume profile, Fibonacci) and institutional flow analysis.

## How It Works — The 5-Step Pipeline

```
1. FETCH DATA (yfinance) → OHLCV bars
2. RUN 5 CORE ENGINES → stage, indicators, ICT, Wyckoff, conviction
3. RUN 9 ADVANCED ENGINES → VWAP, Bollinger, volume profile, divergences,
                             market structure, Fibonacci, relative strength,
                             accumulation/distribution, risk/reward
4. SCORE & GRADE → 0-100 score, letter grade, probability, signal conflict
5. GENERATE NARRATIVE → human-readable analysis with early warnings
```

---

## Core Engines (Scoring)

### 1. Weinstein Stage Engine (Trend)
**What it does:** Classifies the stock into one of 4 stages based on its relationship to the 30-week (150-day) SMA.

- **Stage 1 — Basing/Accumulation**: Price oscillates around a flat SMA. Smart money is quietly accumulating.
- **Stage 2 — Advancing/Markup**: Price is ABOVE a rising SMA. This is where you want to be LONG. The trend is your friend.
- **Stage 3 — Topping/Distribution**: SMA flattens after a Stage 2 advance. Smart money is selling to retail.
- **Stage 4 — Declining/Markdown**: Price is BELOW a falling SMA. This is where you SHORT or stay in cash.

**Sub-stages** (early/mid/late): Based on distance from the SMA and slope steepness. Stage 2 early = just broke out, Stage 2 late = extended and risky.

**Scoring impact:** Stage 2 confirmed = +30 points (long). Stage 4 confirmed = +30 points (short).

### 2. Indicator Engine (Momentum)
**What it does:** Calculates 10+ technical indicators to assess momentum strength.

| Indicator | What It Tells You |
|-----------|-------------------|
| RSI (14) | Overbought (>70) or oversold (<30) |
| MACD (12,26,9) | Momentum direction + histogram expansion/contraction |
| EMA Stack (21/50/200) | Full bull (all aligned up), full bear (all aligned down), or mixed |
| OBV | On-Balance Volume — is volume confirming the price move? |
| CMF | Chaikin Money Flow — are institutions buying or selling? |
| TTM Squeeze | Bollinger Bands inside Keltner Channels = compression → explosive move coming |
| ATR (14) | Average True Range — volatility measurement for stop placement |
| Volume Ratio | Current volume vs 20-bar average — high volume = conviction |

### 3. ICT Structure Engine (Smart Money)
**What it does:** Detects institutional order flow patterns using ICT (Inner Circle Trader) concepts.

- **Order Blocks**: Price zones where institutions placed large orders. Price tends to reverse at these levels.
- **Fair Value Gaps (FVGs)**: Three-candle patterns that leave unfilled price gaps. Price often returns to fill these.
- **Liquidity Sweeps**: When price runs above/below recent highs/lows to trigger stop losses, then reverses. This is how institutions get filled.
- **Market Structure Shifts (MSS)**: When the pattern of higher highs/higher lows (or lower highs/lower lows) breaks — signals a potential trend change.

### 4. Wyckoff Engine (Institutional Behavior)
**What it does:** Identifies whether institutions are accumulating (buying) or distributing (selling) using the Wyckoff method.

**Accumulation** (bullish — institutions are loading up):
- Phase A: Selling climax, automatic rally
- Phase B: Building a cause (trading range)
- Phase C: Spring (false breakdown below support — the trap)
- Phase D: Signs of Strength — breakout with volume
- Phase E: Markup begins

**Distribution** (bearish — institutions are unloading):
- Same phases but inverted. The "UTAD" (Upthrust After Distribution) is the false breakout above resistance.

**Key events detected**: Spring, SOS (Sign of Strength), LPS (Last Point of Support), UTAD, SOW (Sign of Weakness)

### 5. Conviction Scorer (Signal Generation)
**What it does:** Combines all engine outputs into a single 0-100 score.

**Long scoring (0-100):**
| Criterion | Points |
|-----------|--------|
| Stage 2 confirmed | +30 |
| Wyckoff Accumulation Phase D/E | +35 |
| Full bull EMA stack | +15 |
| RSI 50-70 (bullish zone) | +5 |
| MACD bullish + expanding | +5 |
| OBV rising + CMF positive | +5 |
| Volume ≥ 1.5× average | +10 |
| ICT bull OB respected (bonus) | +10 |
| ICT FVG below price (bonus) | +5 |
| TTM Squeeze fired bullish (bonus) | +10 |

**Signal labels:**
- 80+ → **STRONG LONG** or **STRONG SHORT**
- 65-79 → **LONG** or **SHORT**
- 55-64 → **WATCH**
- <55 → **NO TRADE**

**ADX Confidence Adjustment:**
- ADX ≥ 30 (strong trend): confidence = score × 1.15
- ADX ≥ 25 (trending): confidence = score × 1.07
- ADX < 20 (ranging): confidence = score × 0.88

**Letter grades** (based on confidence):
A+ (95+), A (90+), A- (85+), B+ (80+), B (75+), B- (70+), C+ (65+), C (60+), D (50+), F (<50)

---

## Advanced Engines (Depth)

### 6. VWAP Engine
Volume-Weighted Average Price with 1σ/2σ deviation bands. Tells you if price is overextended relative to where the volume actually traded.

### 7. Bollinger Engine
Bandwidth squeeze detection. When Bollinger Bands compress tightly, a big move is imminent. The engine counts how many bars the squeeze has been active.

### 8. Volume Profile Engine
Identifies the **Point of Control** (price with most volume) and the **Value Area** (where 70% of volume traded). If price is above the POC, bulls are in control.

### 9. Divergence Engine
Detects RSI and MACD divergences:
- **Bullish divergence**: price makes lower low, but RSI/MACD makes higher low → momentum shifting up
- **Bearish divergence**: price makes higher high, but RSI/MACD makes lower high → momentum fading

### 10. Market Structure Engine
Analyzes swing highs/lows to determine:
- **Uptrend**: Higher highs + higher lows
- **Downtrend**: Lower highs + lower lows
- **Contracting**: Range is tightening → breakout imminent
- **Expanding**: Volatility increasing

### 11. Fibonacci Engine
Auto-detects swing high/low over the lookback period and calculates all fib levels (0%, 23.6%, 38.2%, 50%, 61.8%, 78.6%, 100%) plus extensions (127.2%, 161.8%, 200%). Flags when price is at the "golden pocket" (61.8%) — high-probability reversal zone.

### 12. Relative Strength Engine
Compares the ticker's performance against SPY. If your stock is outperforming the market, it has positive alpha. The engine tracks 20-day and 50-day relative strength and whether it's improving or deteriorating.

### 13. Accumulation/Distribution Engine
Uses price-volume analysis to detect institutional buying or selling:
- AD line rising + price falling = **accumulation** (smart money buying the dip)
- AD line falling + price rising = **distribution** (smart money selling into strength)

### 14. Risk/Reward Optimizer
Calculates optimal entry, stop, and target based on both ATR (volatility) and structure (swing points). Provides 2:1, 3:1, and 4:1 R:R targets.

---

## Signal Conflict Detection

When the macro trend and short-term momentum disagree, the engine flags a **Signal Conflict**:

- **Bearish macro + bullish momentum** → "Short on bounces" — the overall trend is down, but there's a short-term bounce opportunity
- **Bullish macro + bearish momentum** → "Buy the dip" — the overall trend is up, but there's a pullback

This prevents you from getting caught offsides.

---

## How to Explain It

**Elevator pitch:**
"Lumare uses 14 analysis engines to score any stock from 0-100. It combines Weinstein stage analysis (trend), Wyckoff accumulation patterns (institutional behavior), ICT smart money concepts (order flow), and 10 quantitative indicators. It only signals trades above 55/100, and grades confidence from A+ to F. The system also detects when the macro trend conflicts with short-term momentum, so you never get caught on the wrong side."

**For investors:**
"It's a CMT-grade technical analysis system that automates what a professional chartist does manually. Instead of spending 2 hours analyzing a chart, you get a score and narrative in 10 seconds."

**For traders:**
"It runs Weinstein stage classification, Wyckoff accumulation/distribution detection, ICT order block and FVG analysis, RSI/MACD/TTM squeeze momentum scoring, and Fibonacci retracement/extension levels — all automatically. Then it scores conviction 0-100 and gives you entry, stop, and target with the R:R ratio."
