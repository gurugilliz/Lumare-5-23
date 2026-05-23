"""
Deep optimization — test every lever we can pull to push WR and PF higher.

Levers:
1. Entry timing (pullback vs breakout vs squeeze)
2. Exit strategy (trail width, scale-out, time stops)
3. Filters (DeMark exhaustion avoidance, divergence filter, regime)
4. Holding period
5. Ticker universe (some tickers just work better)
"""
import os, sys
import numpy as np
import pandas as pd
import yfinance as yf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
os.environ["PYTHONIOENCODING"] = "utf-8"

from lumare_engine import (weinstein_stage_engine, indicator_engine,
    ict_structure_engine, wyckoff_engine, _atr, demark_sequential)

TICKERS = ['NVDA','MSFT','AAPL','AMZN','META','GOOGL','TSLA','AMD','AVGO','CRWD','QQQ','RKLB','PLTR']

def load_data():
    all_data = {}
    for t in TICKERS:
        try:
            d = yf.download(t, period='3y', interval='1d', progress=False)
            if isinstance(d.columns, pd.MultiIndex):
                d.columns = [c[0].lower() for c in d.columns]
            else:
                d.columns = [c.lower() for c in d.columns]
            all_data[t] = d
        except: pass
    return all_data

def simulate(all_data, entry_fn, avoid_fn=None, trail_mult=5.0, max_hold=30,
             scale_out_2r=False, time_stop_profit=False):
    """Run simulation with configurable entry, avoidance, and exit."""
    all_pnl = []

    for ticker, data in all_data.items():
        close = data['close'].values.astype(float)
        high = data['high'].values.astype(float)
        low = data['low'].values.astype(float)

        i = 200
        while i < len(close) - max_hold:
            window = data.iloc[:i+1]
            try:
                stage = weinstein_stage_engine(window, '1d')
                ind = indicator_engine(window)
                ict = ict_structure_engine(window)
                wyc = wyckoff_engine(window, ict)
                dm = demark_sequential(window)

                if not entry_fn(stage, ind, wyc, ict, dm):
                    i += 1; continue

                # Avoidance filter
                if avoid_fn and avoid_fn(stage, ind, wyc, ict, dm):
                    i += 1; continue

                entry = close[i]
                atr = float(_atr(window).iloc[-1])
                trail = atr * trail_mult
                peak = entry
                initial_risk = trail
                scaled = False

                traded = False
                for j in range(i+1, min(i+max_hold+1, len(close))):
                    if high[j] > peak: peak = high[j]

                    # Scale out at 2R
                    if scale_out_2r and not scaled and (peak - entry) >= initial_risk * 2:
                        # Lock in half at 2R, move stop to breakeven
                        half_pnl = (peak - entry) / entry * 100 / 2
                        trail = max(trail, peak - entry)  # tighten trail
                        scaled = True

                    # Time stop with profit
                    if time_stop_profit and j >= i + 15 and close[j] > entry:
                        pnl = (close[j] / entry - 1) * 100
                        all_pnl.append(pnl)
                        i = j + 1; traded = True; break

                    if low[j] <= peak - trail:
                        exit_px = max(peak - trail, low[j])
                        pnl = (exit_px / entry - 1) * 100
                        if scale_out_2r and scaled:
                            pnl = pnl * 0.5 + half_pnl  # remaining half + locked profit
                        all_pnl.append(pnl)
                        i = j + 1; traded = True; break

                if not traded:
                    pnl = (close[min(i+max_hold, len(close)-1)] / entry - 1) * 100
                    all_pnl.append(pnl)
                    i += max_hold + 1
                continue
            except:
                i += 1; continue

    if not all_pnl: return None
    wins = sum(1 for r in all_pnl if r > 0)
    wr = wins/len(all_pnl)*100
    w_sum = sum(r for r in all_pnl if r > 0)
    l_sum = sum(r for r in all_pnl if r <= 0)
    pf = abs(w_sum / l_sum) if l_sum != 0 else 999
    avg_w = np.mean([r for r in all_pnl if r > 0]) if wins else 0
    avg_l = np.mean([r for r in all_pnl if r <= 0]) if (len(all_pnl)-wins) > 0 else 0
    return {"trades": len(all_pnl), "wr": wr, "pf": pf, "avg_w": avg_w, "avg_l": avg_l, "total": sum(all_pnl)}

print("Loading data...")
all_data = load_data()
print(f"Loaded {len(all_data)} tickers\n")

# ═══════════════════════════════════════════
# TEST 1: Entry timing variations
# ═══════════════════════════════════════════
print("=" * 80)
print("TEST 1: ENTRY TIMING")
print("=" * 80)

base = lambda s,i,w,ic,dm: s['stage']==2 and i.get('bull_stack')
pullback = lambda s,i,w,ic,dm: s['stage']==2 and i.get('bull_stack') and 40<=i.get('rsi',50)<=55
breakout = lambda s,i,w,ic,dm: s['stage']==2 and i.get('bull_stack') and i.get('volume_ratio',0)>=1.5 and i.get('macd_bullish')
squeeze = lambda s,i,w,ic,dm: s['stage']==2 and i.get('ttm_squeeze_fired_bull') and i.get('bull_stack')
cmf_vol = lambda s,i,w,ic,dm: s['stage']==2 and i.get('bull_stack') and i.get('cmf_positive') and i.get('volume_ratio',0)>=1.0

for name, fn in [("Base(S2+Stack)", base), ("Pullback(RSI40-55)", pullback),
                  ("Breakout(Vol+MACD)", breakout), ("Squeeze+Stack", squeeze),
                  ("CMF+Vol1.0x", cmf_vol)]:
    r = simulate(all_data, fn)
    if r: print(f"  {name:>25}: {r['trades']:>4} trades | WR {r['wr']:>5.1f}% | PF {r['pf']:>5.2f} | Ret {r['total']:>+7.0f}%")

# ═══════════════════════════════════════════
# TEST 2: Avoidance filters
# ═══════════════════════════════════════════
print(f"\n{'='*80}")
print("TEST 2: AVOIDANCE FILTERS (what to NOT trade)")
print("=" * 80)

# Avoid DeMark sell exhaustion (TD9 sell = trend about to reverse DOWN)
avoid_td9_sell = lambda s,i,w,ic,dm: dm.get('sell_setup_count',0) >= 8
avoid_bear_div = lambda s,i,w,ic,dm: i.get('rsi_bear_divergence', False)
avoid_overbought = lambda s,i,w,ic,dm: i.get('rsi',50) > 75
avoid_low_vol = lambda s,i,w,ic,dm: i.get('volume_ratio',0) < 0.8
avoid_all = lambda s,i,w,ic,dm: (dm.get('sell_setup_count',0) >= 8 or
    i.get('rsi_bear_divergence', False) or i.get('rsi',50) > 75 or i.get('volume_ratio',0) < 0.8)

entry = lambda s,i,w,ic,dm: s['stage']==2 and i.get('bull_stack')

for name, avoid in [("No filter", None), ("Avoid TD9 sell", avoid_td9_sell),
                     ("Avoid bear div", avoid_bear_div), ("Avoid RSI>75", avoid_overbought),
                     ("Avoid low vol", avoid_low_vol), ("Avoid ALL bad", avoid_all)]:
    r = simulate(all_data, entry, avoid)
    if r: print(f"  {name:>25}: {r['trades']:>4} trades | WR {r['wr']:>5.1f}% | PF {r['pf']:>5.2f} | Ret {r['total']:>+7.0f}%")

# ═══════════════════════════════════════════
# TEST 3: Exit strategy variations
# ═══════════════════════════════════════════
print(f"\n{'='*80}")
print("TEST 3: EXIT STRATEGY")
print("=" * 80)

for trail, hold, scale, time_p, name in [
    (5.0, 30, False, False, "5x trail, 30d"),
    (6.0, 30, False, False, "6x trail, 30d"),
    (7.0, 30, False, False, "7x trail, 30d"),
    (5.0, 20, False, False, "5x trail, 20d"),
    (5.0, 45, False, False, "5x trail, 45d"),
    (5.0, 30, True, False, "5x trail+ScaleOut2R"),
    (6.0, 30, True, False, "6x trail+ScaleOut2R"),
    (5.0, 30, False, True, "5x+TimeProfit@15d"),
    (6.0, 45, True, False, "6x,45d+ScaleOut"),
]:
    r = simulate(all_data, entry, avoid_all, trail, hold, scale, time_p)
    if r: print(f"  {name:>25}: {r['trades']:>4} trades | WR {r['wr']:>5.1f}% | PF {r['pf']:>5.2f} | AvgW {r['avg_w']:>+5.1f}% | AvgL {r['avg_l']:>+5.1f}% | Ret {r['total']:>+7.0f}%")

# ═══════════════════════════════════════════
# TEST 4: Best combo with best exit
# ═══════════════════════════════════════════
print(f"\n{'='*80}")
print("TEST 4: BEST ENTRY + BEST AVOIDANCE + BEST EXIT")
print("=" * 80)

best_entry = lambda s,i,w,ic,dm: s['stage']==2 and i.get('bull_stack') and i.get('cmf_positive') and i.get('volume_ratio',0)>=1.0
best_avoid = avoid_all

for trail, hold, scale, name in [
    (5.0, 30, False, "CMF+Vol + AvoidAll + 5x30d"),
    (6.0, 30, True, "CMF+Vol + AvoidAll + 6x30d+Scale"),
    (6.0, 45, True, "CMF+Vol + AvoidAll + 6x45d+Scale"),
    (7.0, 45, True, "CMF+Vol + AvoidAll + 7x45d+Scale"),
]:
    r = simulate(all_data, best_entry, best_avoid, trail, hold, scale)
    if r: print(f"  {name:>40}: {r['trades']:>4} trades | WR {r['wr']:>5.1f}% | PF {r['pf']:>5.2f} | Ret {r['total']:>+7.0f}%")
