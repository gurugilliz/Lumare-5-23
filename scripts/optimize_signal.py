"""Optimize signal criteria for highest win rate + profit factor."""
import os, sys
import numpy as np
import pandas as pd
import yfinance as yf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
os.environ["PYTHONIOENCODING"] = "utf-8"

from lumare_engine import weinstein_stage_engine, indicator_engine, ict_structure_engine, wyckoff_engine, _atr

TICKERS = ['NVDA','MSFT','AAPL','AMZN','META','GOOGL','TSLA','AMD','AVGO','CRWD','QQQ','RKLB','PLTR']
TRAIL_MULT = 5.0
MAX_HOLD = 30

def run_combo(name, criteria_fn):
    all_pnl = []
    for ticker in TICKERS:
        try:
            data = yf.download(ticker, period='3y', interval='1d', progress=False)
            if isinstance(data.columns, pd.MultiIndex):
                data.columns = [c[0].lower() for c in data.columns]
            else:
                data.columns = [c.lower() for c in data.columns]
            close = data['close'].values.astype(float)
            high = data['high'].values.astype(float)
            low = data['low'].values.astype(float)

            i = 200
            while i < len(close) - MAX_HOLD:
                window = data.iloc[:i+1]
                try:
                    stage = weinstein_stage_engine(window, '1d')
                    ind = indicator_engine(window)
                    ict = ict_structure_engine(window)
                    wyc = wyckoff_engine(window, ict)

                    if not criteria_fn(stage, ind, wyc, ict):
                        i += 1; continue

                    entry = close[i]
                    atr = float(_atr(window).iloc[-1])
                    trail = atr * TRAIL_MULT
                    peak = entry

                    traded = False
                    for j in range(i+1, min(i+MAX_HOLD+1, len(close))):
                        if high[j] > peak: peak = high[j]
                        if low[j] <= peak - trail:
                            pnl = (max(peak - trail, low[j]) / entry - 1) * 100
                            all_pnl.append(pnl)
                            i = j + 1; traded = True; break
                    if not traded:
                        pnl = (close[min(i+MAX_HOLD, len(close)-1)] / entry - 1) * 100
                        all_pnl.append(pnl)
                        i += MAX_HOLD + 1
                    continue
                except:
                    i += 1; continue
        except: continue

    if not all_pnl: return None
    wins = sum(1 for r in all_pnl if r > 0)
    wr = wins/len(all_pnl)*100
    avg_w = np.mean([r for r in all_pnl if r > 0]) if wins else 0
    avg_l = np.mean([r for r in all_pnl if r <= 0]) if (len(all_pnl)-wins) > 0 else 0
    w_sum = sum(r for r in all_pnl if r > 0)
    l_sum = sum(r for r in all_pnl if r <= 0)
    pf = abs(w_sum / l_sum) if l_sum != 0 else 999
    sh = np.mean(all_pnl) / np.std(all_pnl) * np.sqrt(12) if np.std(all_pnl) > 0 else 0
    return {"name": name, "trades": len(all_pnl), "wr": wr, "pf": pf, "sharpe": sh,
            "avg_w": avg_w, "avg_l": avg_l, "total": sum(all_pnl)}

combos = {
    "S2+Stack": lambda s,i,w,ic: s['stage']==2 and i.get('bull_stack'),
    "S2+Stack+RSI50-70": lambda s,i,w,ic: s['stage']==2 and i.get('bull_stack') and 50<=i.get('rsi',50)<=70,
    "S2+Stack+RSI40-60": lambda s,i,w,ic: s['stage']==2 and i.get('bull_stack') and 40<=i.get('rsi',50)<=60,
    "S2+Stack+MACD": lambda s,i,w,ic: s['stage']==2 and i.get('bull_stack') and i.get('macd_bullish'),
    "S2+Stack+Vol1.2x": lambda s,i,w,ic: s['stage']==2 and i.get('bull_stack') and i.get('volume_ratio',0)>=1.2,
    "S2+Stack+NoBearDiv": lambda s,i,w,ic: s['stage']==2 and i.get('bull_stack') and not i.get('rsi_bear_divergence'),
    "S2+Pullback(40-55)": lambda s,i,w,ic: s['stage']==2 and i.get('bull_stack') and 40<=i.get('rsi',50)<=55,
    "Breakout(Vol+MACD)": lambda s,i,w,ic: s['stage']==2 and i.get('bull_stack') and i.get('volume_ratio',0)>=1.5 and i.get('macd_bullish'),
    "SqueezeFired": lambda s,i,w,ic: s['stage']==2 and i.get('ttm_squeeze_fired_bull'),
    "WyckSpring": lambda s,i,w,ic: w.get('scheme')=='accumulation' and w.get('phase') in ('C','D') and i.get('bull_stack'),
    "OB_Respected": lambda s,i,w,ic: s['stage']==2 and ic.get('bull_ob_respected') and i.get('bull_stack'),
    "S2+RSI40-55+MACD": lambda s,i,w,ic: s['stage']==2 and i.get('bull_stack') and 40<=i.get('rsi',50)<=55 and i.get('macd_bullish'),
    "S2+Stack+CMF+": lambda s,i,w,ic: s['stage']==2 and i.get('bull_stack') and i.get('cmf_positive'),
    "S2+Stack+OBV": lambda s,i,w,ic: s['stage']==2 and i.get('bull_stack') and i.get('obv_rising'),
    "S2+All_Confirm": lambda s,i,w,ic: s['stage']==2 and i.get('bull_stack') and i.get('macd_bullish') and i.get('obv_rising') and i.get('cmf_positive'),
}

print(f"{'Combo':>25} {'Trades':>6} {'WR%':>6} {'PF':>6} {'Sharpe':>7} {'AvgW':>6} {'AvgL':>6} {'Total':>8}")
print("-" * 78)

results = []
for name, fn in combos.items():
    r = run_combo(name, fn)
    if r:
        results.append(r)
        print(f"{r['name']:>25} {r['trades']:>6} {r['wr']:>5.1f}% {r['pf']:>5.2f} {r['sharpe']:>+6.2f} {r['avg_w']:>+5.1f}% {r['avg_l']:>+5.1f}% {r['total']:>+7.1f}%")

print("\n=== TOP 5 BY WIN RATE ===")
for r in sorted(results, key=lambda x: x['wr'], reverse=True)[:5]:
    print(f"  {r['name']:>25}: WR {r['wr']:.1f}% | PF {r['pf']:.2f} | {r['trades']} trades")

print("\n=== TOP 5 BY PROFIT FACTOR ===")
for r in sorted(results, key=lambda x: x['pf'], reverse=True)[:5]:
    print(f"  {r['name']:>25}: PF {r['pf']:.2f} | WR {r['wr']:.1f}% | {r['trades']} trades")

print("\n=== TOP 5 BY TOTAL RETURN ===")
for r in sorted(results, key=lambda x: x['total'], reverse=True)[:5]:
    print(f"  {r['name']:>25}: +{r['total']:.1f}% | WR {r['wr']:.1f}% | PF {r['pf']:.2f}")
