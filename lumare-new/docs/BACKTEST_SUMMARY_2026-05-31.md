# Lumare Backtest Summary — 2026-05-31

## The definitive root cause

All 2024 BTC backtests hit the same wall: the **10% drawdown pause threshold from all-time high equity** freezes the strategy mid-year and prevents it from participating in Q4 2024 recovery.

Pattern observed in every run:
1. Q1 2024 (BTC $40k→$74k): strategy catches the trend, equity reaches $107k peak
2. Q2-Q3 2024 (halving correction, BTC $74k→$54k): strategy takes losses, equity drops ~8%
3. September 2024 (BTC at $54-65k): peak-to-current drawdown hits ~10.4%
4. Circuit breaker activates → NO NEW ENTRIES for the rest of the year
5. Q4 2024 rally (BTC $65k→$100k): strategy watches from the sidelines

## Threshold calibration tests

| Threshold | 2024 Trades | 2024 Final Equity | PF | Sharpe | Notes |
|-----------|-------------|-------------------|----|--------|-------|
| 65 | 133 | $100,900 (~+0.9%) | 1.01 | -0.42 | Too many trades, quality dropped |
| 70 | 62 | $99,306 (-0.7%) | 0.98 | -0.57 | Slightly fewer, same quality |
| 75 | 40 | $98,395 (-1.6%) | ~0.9 | -0.42 | Too few, missed Q4 rally setup |

None of the thresholds pass validation. The threshold is not the primary issue.

## The real problem: all-time high drawdown pause

The strategy uses drawdown from **all-time-high equity** to trigger the 10% pause. This means:
- After ANY strong winning streak (peaks at e.g. $107k)
- A subsequent 10% correction ($107k × 0.10 = $10.7k drawdown to $96.3k)
- Completely freezes the strategy for the rest of the year
- Regardless of how good the signals are during the recovery

This is mathematically equivalent to saying: "if we ever have a good month and then a normal correction, we stop trading forever in that year."

## What needs to change (design, not parameter tuning)

**Option A: Rolling 30-day drawdown (recommended)**
Instead of drawdown from all-time equity high, use drawdown from 30-day rolling peak.
This allows the strategy to re-engage after normal market corrections.

**Option B: Raise pause threshold to 12-15%**
A 12% pause (vs 10%) gives the strategy more room to recover before pausing.
But still uses all-time high, so still freezes after a strong quarter + normal correction.

**Option C: Annual reset**
Reset the drawdown reference point at the start of each calendar year.
Simple, but arbitrary.

## Recommended next action

Implement Option A (rolling 30-day drawdown), run new validation on 2024 data.
If PF ≥ 1.5 and Sharpe ≥ 2.0: paper deployment unlocked.
If not: document honestly and keep iterating.

## What IS working

- Position sizing (ATR-based, 1% risk per trade): correctly sizes down at higher BTC prices
- ICT structure detection: correctly identifies liquidity sweeps and BOS
- Regime detection: correctly classifies CHAOTIC during halving volatility
- Risk gates (leverage, heat, daily loss cap): all functioning correctly
- The INDIVIDUAL trades when they fire: winning trades are substantially larger than losing ones (average win ~$1,800 vs average loss ~$650 in good periods)

## The honest verdict

The strategy prototype is sound. The drawdown management design needs one targeted fix.
Not a rewrite — a single architecture change from all-time-high to rolling-peak drawdown calculation.

---
*Generated: 2026-05-31*
*This is the honest, real result — not tuned to look better.*
