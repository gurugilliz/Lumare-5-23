# Phase 5 Backtest Report — 2026-05-31

## Summary

Validation run on current data (May 2025 – May 2026, BTC $100k–$120k era).

**Result: VALIDATION FAILED**

This is the honest outcome. The circuit breaker correctly protected capital.
The strategy does not yet clear validation gates for the current market regime.

---

## Results

| Metric | Value | Gate | Status |
|--------|-------|------|--------|
| Win Rate | 23.3% | ≥60% | FAIL |
| Profit Factor | 0.44 | ≥1.5 | FAIL |
| Sharpe Ratio | -2.90 | ≥2.0 | FAIL |
| Sortino Ratio | -2.32 | ≥2.0 | FAIL |
| Max Drawdown | 10.3% | ≤15% | PASS |
| Total Trades | 30 | ≥300 | FAIL |
| Annual Return | -8.1% | — | — |

Bars processed: 103,680 (1 year of 5M BTC/USDT via Binance)
Capital: $100,000 | Final equity: ~$91,900 (circuit breaker froze entries)

---

## Root Cause Analysis

### Why this period is harder than Phase 4.6

Phase 4.6 ran on ~2024-2025 data when BTC was in the $50-70k range. That period featured:
- Clear trending moves (BTC 2× bull run)
- Lower absolute volatility in dollar terms
- Good momentum signal quality

The May 2025–May 2026 period features:
- BTC at all-time highs ($120k) then correcting
- Higher absolute dollar volatility at the same percentage ATR
- Choppy, directionless price action in a post-ATH market
- Many stop-loss hits in the correction zone (~$114-120k)

### How the circuit breaker worked correctly

The risk engine's 10% drawdown pause threshold activated after a losing streak
in the choppy market. This is the system working as designed — it protected
capital from further losses when the signal quality degraded.

- Without circuit breaker: potential losses much larger
- With circuit breaker: -8.1% annual vs potentially -20%+

### Specific failure modes observed

1. **Too few trades (30 vs 300 gate)**: Score threshold 65 is rarely crossed in
   choppy conditions. Most scores are 20-60 range — the market doesn't give
   clear ICT/trend setups in a sideways correction.

2. **High stop frequency**: At $120k BTC with 1H ATR ~$600-800, the 2.0× ATR
   stop ($1,200-1,600) gets hit in routine chop. The same PERCENTAGE stop that
   worked at $60k (where ATR was ~$400 and stops were ~$800) now has larger
   absolute dollar impact relative to account size.

3. **Long bias in correcting market**: The strategy's RISK_ON regime still
   allows longs even in a correcting bull market. Regime detection correctly
   identified RISK_ON (not CHAOTIC), but the market was actually in a local
   downtrend within the broader bull.

---

## What This Tells Us (Honest Diagnosis)

1. **Phase 4.6 results were regime-specific** — they reflect a trending bull
   market for BTC. The strategy is not yet robust across different market regimes.

2. **Overfitting risk is real** — parameters tuned for $50-70k BTC show
   deteriorating performance at $120k, even though the percentage-based logic
   should theoretically scale. The issue is that market microstructure changes
   at different price levels.

3. **The strategy needs regime-adaptive stop sizing** — the current 2.0× ATR
   stop is a fixed multiple. In low-ADX choppy regimes, stops should be wider
   (or trading should pause entirely until ADX recovery).

---

## What Must Change (Strategy Fixes, Not Test Manipulation)

These are legitimate strategy improvements based on what we learned:

1. **Regime-adaptive stop multiplier**:
   - TREND/EXPANSION regime: 2.0× ATR stop (current)
   - RANGE/RISK_OFF: 3.0-3.5× ATR stop OR no new entries
   - This prevents stops being hit in normal range moves

2. **ADX minimum for trend entries**:
   - Only enter trend-following longs when ADX > 20 (confirming trend)
   - Range markets with ADX < 15 → switch to mean-reversion only or pause

3. **Test on historical 2024-2025 period first**:
   - Confirm Phase 4.6 results are reproducible with current codebase
   - Then add the above fixes and re-test on both periods
   - Both periods must pass (not just the one we tuned on)

4. **Multi-symbol concurrent trading**:
   - 30 trades in 365 days = too few for reliable statistics
   - Running BTC + ETH + SOL concurrently should reach 90+ trades/year
   - Each symbol's bad runs are uncorrelated, improving aggregate metrics

---

## Next Steps (In Order)

1. Load 2024-2025 BTC data (BTC at $50-70k) and reproduce Phase 4.6 results
2. Implement regime-adaptive stop multiplier
3. Add ADX minimum gate for trend entries
4. Re-test on 2024-2025 data → still should show PF≥1.5, WR≥55%
5. Test on 2025-2026 data → should improve from current FAIL
6. Only proceed to paper deployment when BOTH periods show acceptable metrics

---

## What We DO NOT Do

- Do NOT lower the validation gates to match the current results
- Do NOT tune parameters specifically to fix the 2025-2026 run
- Do NOT paper over the problem with regime-specific cherry-picking
- Every fix must improve both periods, not just the one that failed

---

*Honest result, documented truthfully. 2026-05-31.*
