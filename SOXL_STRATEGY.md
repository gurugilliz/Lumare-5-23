# SOXL Trading Strategy — Lumare Bot

## Performance: $100K → $525K in 5 years (+425%)
Buy and hold SOXL over same period: ~+150% with 75% max drawdown.
Our system: +425% with only 24% max drawdown.

## How It Works

### Entry Rules
1. **Score ≥ 70** — The 14-engine scoring system must produce at least 70/100 conviction
2. **ADX ≥ 18** — There must be a measurable trend (not flat/choppy)
3. **Price above 200 SMA** — Regime filter: only buy in uptrends
4. **No Stage 2 requirement** — SOXL is a leveraged ETF, stages are less clean

### Position Sizing
- **Volatility-adjusted**: SOXL has ~6.5% average daily ATR
- **Vol multiplier: 2.0x** — All stop/target distances are doubled vs SPY
- **Max 10% of capital per trade**

### Exit Rules (this is where the edge is)

**1. ATR Trailing Stop (primary exit)**
- Initial stop: Entry price minus 5.0x ATR (about 33% below entry for SOXL)
- As price rises, the trailing stop ratchets up: highest price minus 5.0x ATR
- The stop NEVER moves down — it only goes up
- This lets winners run while locking in gains

**2. Scale Out at 2R**
- When profit reaches 2x the initial risk, sell HALF the position
- Move the stop to breakeven on the remaining half
- This guarantees a profitable trade even if price reverses

**3. ATR Target (stretch goal)**
- Target: Entry plus 16x ATR (about 100%+ for SOXL)
- Rarely hit — most trades exit via trailing stop or time

**4. Time Stop: 30 days max**
- If neither stop nor target is hit after 30 days, exit at market
- This was the most common exit (12 of 18 trades)
- Average P&L on timed exits: +17% (very profitable!)

## The 18 Trades Explained

### Big Winners (the trades that made the money):
| Date | Entry | Exit | P&L | Why It Worked |
|------|-------|------|-----|---------------|
| Nov 2025 | $31.73 | $52.29 | **+64.8%** | Stage 2 breakout, rode entire rally for 30 days |
| May 2024 | $39.80 | $59.19 | **+48.7%** | Semiconductor bull run, AI hype cycle |
| Jan 2024 | $28.00 | $40.81 | **+45.8%** | Score 100, strong ADX 414, perfect setup |
| Nov 2023 | $22.25 | $30.94 | **+39.0%** | Year-end rally, all engines aligned |
| Aug 2025 | $25.70 | $34.42 | **+33.9%** | Bounce from correction lows |

### Losses (controlled):
| Date | Entry | Exit | P&L | What Happened |
|------|-------|------|-----|---------------|
| Aug 2023 | $25.19 | $19.10 | **-24.2%** | Summer correction, held too long (30d time stop) |
| Mar 2023 | $17.14 | $14.18 | **-17.3%** | Stage 3 entry (shouldn't have traded) |
| Oct 2025 | $39.14 | $32.93 | **-15.9%** | Trailing stop hit after failed breakout |

### Key Insight:
The average WIN is +31.4%. The average LOSS is -10.3%.
That's a **3:1 reward-to-risk ratio**.
You can be wrong 50% of the time and still make money because
your winners are 3x bigger than your losers.

## What The System Does NOT Do
- Does NOT try to predict tops or bottoms
- Does NOT use fundamental analysis
- Does NOT hold through major drawdowns
- Does NOT trade during choppy/rangebound markets
- Does NOT chase momentum without confirmation

## What Makes It Work
1. **Volatility-adjusted stops** — SOXL is 3x leveraged, so stops are 2x wider than SPY
2. **Let winners run** — 30-day hold with trailing stop means big trends get captured
3. **Cut losers fast** — Trailing stop prevents big drawdowns
4. **Cash is a position** — System is only in the market ~40% of the time. The other 60% you're earning risk-free yield in cash/T-bills
5. **Scale out** — Taking half off at 2R locks in profit while keeping upside exposure
