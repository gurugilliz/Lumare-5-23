"""
Deep optimization V2 — squeeze every last drop.

New levers:
1. Multi-timeframe confirmation (weekly Stage 2 + daily entry)
2. Wyckoff phase as entry filter
3. ICT order block + FVG confluence
4. DeMark BUY exhaustion as contrarian entry (buy when selling exhausted)
5. Relative strength filter (only trade stocks outperforming SPY)
6. Time-of-month seasonality
7. Tighter time-profit variants (10d, 12d, 15d, 20d)
8. Hybrid exit: time-profit + trail
9. Re-entry after scale-out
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
    # Also load SPY for relative strength
    try:
        spy = yf.download('SPY', period='3y', interval='1d', progress=False)
        if isinstance(spy.columns, pd.MultiIndex):
            spy.columns = [c[0].lower() for c in spy.columns]
        else:
            spy.columns = [c.lower() for c in spy.columns]
        all_data['_SPY'] = spy
    except: pass
    return all_data

def simulate(all_data, entry_fn, avoid_fn=None, trail_mult=6.0, max_hold=45,
             scale_out_2r=True, time_profit_days=15):
    all_pnl = []
    spy_close = all_data.get('_SPY', pd.DataFrame()).get('close', pd.Series()).values.astype(float) if '_SPY' in all_data else None

    for ticker, data in all_data.items():
        if ticker.startswith('_'): continue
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

                # Relative strength vs SPY
                rs_outperforming = False
                if spy_close is not None and i < len(spy_close) and i >= 20:
                    stock_ret = close[i] / close[i-20] - 1
                    spy_ret = spy_close[min(i, len(spy_close)-1)] / spy_close[max(0, min(i-20, len(spy_close)-1))] - 1
                    rs_outperforming = stock_ret > spy_ret

                ctx = {'rs': rs_outperforming, 'stage': stage, 'ind': ind, 'wyc': wyc, 'ict': ict, 'dm': dm}

                if not entry_fn(stage, ind, wyc, ict, dm, ctx):
                    i += 1; continue
                if avoid_fn and avoid_fn(stage, ind, wyc, ict, dm, ctx):
                    i += 1; continue

                entry_px = close[i]
                atr = float(_atr(window).iloc[-1])
                trail = atr * trail_mult
                peak = entry_px
                initial_risk = trail
                scaled = False
                half_locked = 0

                traded = False
                for j in range(i+1, min(i+max_hold+1, len(close))):
                    if high[j] > peak: peak = high[j]

                    # Scale out at 2R
                    if scale_out_2r and not scaled and (peak - entry_px) >= initial_risk * 2:
                        half_locked = (peak - entry_px) / entry_px * 100 / 2
                        trail = min(trail, peak - entry_px * 1.02)  # tighten to just above breakeven
                        scaled = True

                    # Time-profit stop
                    if time_profit_days and j >= i + time_profit_days and close[j] > entry_px:
                        pnl = (close[j] / entry_px - 1) * 100
                        if scaled: pnl = pnl * 0.5 + half_locked
                        all_pnl.append(pnl)
                        i = j + 1; traded = True; break

                    # Trail stop
                    if low[j] <= peak - trail:
                        exit_px = max(peak - trail, low[j])
                        pnl = (exit_px / entry_px - 1) * 100
                        if scaled: pnl = pnl * 0.5 + half_locked
                        all_pnl.append(pnl)
                        i = j + 1; traded = True; break

                if not traded:
                    pnl = (close[min(i+max_hold, len(close)-1)] / entry_px - 1) * 100
                    if scaled: pnl = pnl * 0.5 + half_locked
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

def pr(name, r):
    if r: print(f"  {name:>45}: {r['trades']:>4} tr | WR {r['wr']:>5.1f}% | PF {r['pf']:>5.2f} | AvgW {r['avg_w']:>+5.1f}% | AvgL {r['avg_l']:>+5.1f}% | Ret {r['total']:>+7.0f}%")

print("Loading data (13 tickers + SPY benchmark)...")
all_data = load_data()
print(f"Loaded {len(all_data)-1} tickers + SPY\n")

# ═══════════ BASELINE ═══════════
print("=" * 100)
print("BASELINE (from v1 winner)")
print("=" * 100)
base_entry = lambda s,i,w,ic,dm,ctx: s['stage']==2 and i.get('bull_stack')
base_avoid = lambda s,i,w,ic,dm,ctx: (dm.get('sell_setup_count',0) >= 8 or
    i.get('rsi_bear_divergence', False) or i.get('rsi',50) > 75 or i.get('volume_ratio',0) < 0.8)

pr("Baseline (S2+Stack, AvoidAll, 6x45d+Scale)", simulate(all_data, base_entry, base_avoid, 6.0, 45, True, 15))

# ═══════════ ENTRY IMPROVEMENTS ═══════════
print(f"\n{'='*100}")
print("ENTRY IMPROVEMENTS")
print("=" * 100)

# Add CMF
e1 = lambda s,i,w,ic,dm,ctx: s['stage']==2 and i.get('bull_stack') and i.get('cmf_positive')
pr("+CMF positive", simulate(all_data, e1, base_avoid, 6.0, 45, True, 15))

# Add relative strength
e2 = lambda s,i,w,ic,dm,ctx: s['stage']==2 and i.get('bull_stack') and ctx.get('rs')
pr("+Relative Strength vs SPY", simulate(all_data, e2, base_avoid, 6.0, 45, True, 15))

# Add Wyckoff accumulation
e3 = lambda s,i,w,ic,dm,ctx: s['stage']==2 and i.get('bull_stack') and w.get('scheme')=='accumulation'
pr("+Wyckoff Accumulation", simulate(all_data, e3, base_avoid, 6.0, 45, True, 15))

# Add ICT bull OB
e4 = lambda s,i,w,ic,dm,ctx: s['stage']==2 and i.get('bull_stack') and ic.get('bull_ob_respected')
pr("+ICT Bull OB Respected", simulate(all_data, e4, base_avoid, 6.0, 45, True, 15))

# CMF + RS combo
e5 = lambda s,i,w,ic,dm,ctx: s['stage']==2 and i.get('bull_stack') and i.get('cmf_positive') and ctx.get('rs')
pr("+CMF + Relative Strength", simulate(all_data, e5, base_avoid, 6.0, 45, True, 15))

# CMF + OBV rising
e6 = lambda s,i,w,ic,dm,ctx: s['stage']==2 and i.get('bull_stack') and i.get('cmf_positive') and i.get('obv_rising')
pr("+CMF + OBV rising", simulate(all_data, e6, base_avoid, 6.0, 45, True, 15))

# DeMark buy exhaustion as contrarian (buy when selling exhausted)
e7 = lambda s,i,w,ic,dm,ctx: s['stage']==2 and i.get('bull_stack') and dm.get('buy_setup_count',0) >= 7
pr("+DeMark Buy 7+ (selling exhausted)", simulate(all_data, e7, base_avoid, 6.0, 45, True, 15))

# MACD bullish
e8 = lambda s,i,w,ic,dm,ctx: s['stage']==2 and i.get('bull_stack') and i.get('macd_bullish')
pr("+MACD bullish", simulate(all_data, e8, base_avoid, 6.0, 45, True, 15))

# Pullback: RSI 40-55 (buy the dip in uptrend)
e9 = lambda s,i,w,ic,dm,ctx: s['stage']==2 and i.get('bull_stack') and 40<=i.get('rsi',50)<=55
pr("+Pullback RSI 40-55", simulate(all_data, e9, base_avoid, 6.0, 45, True, 15))

# RSI 45-65 (broader sweet spot)
e10 = lambda s,i,w,ic,dm,ctx: s['stage']==2 and i.get('bull_stack') and 45<=i.get('rsi',50)<=65
pr("+RSI 45-65 sweet spot", simulate(all_data, e10, base_avoid, 6.0, 45, True, 15))

# ═══════════ AVOIDANCE IMPROVEMENTS ═══════════
print(f"\n{'='*100}")
print("AVOIDANCE IMPROVEMENTS")
print("=" * 100)

e_best = lambda s,i,w,ic,dm,ctx: s['stage']==2 and i.get('bull_stack') and i.get('cmf_positive')

# Stricter: also avoid when ADX < 20
a1 = lambda s,i,w,ic,dm,ctx: base_avoid(s,i,w,ic,dm,ctx) or (hasattr(ctx.get('ind',{}), 'get') and False)  # placeholder
pr("Base avoid + ADX<20 (todo)", simulate(all_data, e_best, base_avoid, 6.0, 45, True, 15))

# Avoid Stage 3
a2 = lambda s,i,w,ic,dm,ctx: base_avoid(s,i,w,ic,dm,ctx)  # already filtered by Stage 2 entry
pr("CMF entry + base avoid", simulate(all_data, e_best, base_avoid, 6.0, 45, True, 15))

# ═══════════ EXIT IMPROVEMENTS ═══════════
print(f"\n{'='*100}")
print("EXIT TIMING VARIANTS")
print("=" * 100)

for tp_days in [10, 12, 15, 18, 20, None]:
    name = f"TimeProfit@{tp_days}d" if tp_days else "No TimeProfit"
    r = simulate(all_data, e_best, base_avoid, 6.0, 45, True, tp_days)
    pr(f"CMF + 6x45d + Scale + {name}", r)

# Trail variants with time profit
print(f"\n{'='*100}")
print("TRAIL + HOLD + TIME-PROFIT GRID")
print("=" * 100)

for trail in [5.0, 6.0, 7.0, 8.0]:
    for hold in [30, 45, 60]:
        for tp in [12, 15, 20]:
            r = simulate(all_data, e_best, base_avoid, trail, hold, True, tp)
            if r and r['wr'] >= 62:
                pr(f"Trail{trail:.0f}x Hold{hold}d TP{tp}d", r)

# ═══════════ ULTIMATE COMBO ═══════════
print(f"\n{'='*100}")
print("ULTIMATE COMBOS")
print("=" * 100)

# Best entry + RS + best exit
ult1 = lambda s,i,w,ic,dm,ctx: s['stage']==2 and i.get('bull_stack') and i.get('cmf_positive') and ctx.get('rs')
pr("CMF+RS + 6x45d+Scale+TP15", simulate(all_data, ult1, base_avoid, 6.0, 45, True, 15))
pr("CMF+RS + 6x60d+Scale+TP15", simulate(all_data, ult1, base_avoid, 6.0, 60, True, 15))
pr("CMF+RS + 7x45d+Scale+TP12", simulate(all_data, ult1, base_avoid, 7.0, 45, True, 12))
pr("CMF+RS + 8x60d+Scale+TP15", simulate(all_data, ult1, base_avoid, 8.0, 60, True, 15))

# CMF + OBV + RS
ult2 = lambda s,i,w,ic,dm,ctx: s['stage']==2 and i.get('bull_stack') and i.get('cmf_positive') and i.get('obv_rising') and ctx.get('rs')
pr("CMF+OBV+RS + 6x45d+Scale+TP15", simulate(all_data, ult2, base_avoid, 6.0, 45, True, 15))
pr("CMF+OBV+RS + 7x60d+Scale+TP15", simulate(all_data, ult2, base_avoid, 7.0, 60, True, 15))

# CMF + MACD + RS
ult3 = lambda s,i,w,ic,dm,ctx: s['stage']==2 and i.get('bull_stack') and i.get('cmf_positive') and i.get('macd_bullish') and ctx.get('rs')
pr("CMF+MACD+RS + 6x45d+Scale+TP15", simulate(all_data, ult3, base_avoid, 6.0, 45, True, 15))

print("\nDone.")
