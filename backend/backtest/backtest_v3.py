"""Backtest the v3 regime-aware engine."""
import os, sys, numpy as np, pandas as pd
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
os.environ["PYTHONIOENCODING"] = "utf-8"

from loguru import logger
from lumare_engine_v3 import classify_regime, compute_structural_score, compute_timing_score, compute_participation_score, compute_composite, map_liquidity, _atr
import yfinance as yf

def backtest_v3(ticker, period="3y", threshold=50, hold_days=20, atr_stop=3.0, atr_target=6.0, trailing=2.5):
    data = yf.download(ticker, period=period, interval="1d", progress=False)
    if data.empty: return None
    if isinstance(data.columns, pd.MultiIndex):
        data.columns = [c[0].lower() for c in data.columns]
    else:
        data.columns = [c.lower() for c in data.columns]

    n = len(data)
    lb = 200
    if n < lb + 30: return None

    ca = data["close"].values.astype(float)
    ha = data["high"].values.astype(float)
    la = data["low"].values.astype(float)

    # Vol multiplier
    atr_pcts = [max(ha[j]-la[j], abs(ha[j]-ca[j-1]), abs(la[j]-ca[j-1]))/ca[j]*100 for j in range(1, min(200, n))]
    aap = np.mean(atr_pcts)
    vm = 2.0 if aap > 4 else 1.5 if aap > 2.5 else 1.2 if aap > 1.5 else 1.0
    adj_s, adj_t, adj_tr = atr_stop*vm, atr_target*vm, trailing*vm

    sma200 = pd.Series(ca).rolling(200).mean().values
    trades, equity, pos, peak = [], [100000.0], None, 0

    for i in range(lb, n-1):
        cp = float(ca[i]); lp = float(la[i])

        if pos:
            dh = i - pos["bar"]
            pnl = (cp/pos["ep"]-1)*100

            if cp > peak: peak = cp
            ts = peak - pos["atr"]*adj_tr

            if lp <= ts:
                ep = max(ts, lp); pnl = (ep/pos["ep"]-1)*100
                pos["xp"]=round(ep,2); pos["pnl"]=round(pnl,2); pos["xr"]="trail"
                trades.append(pos); equity.append(equity[-1]*(1+pnl/100)); pos=None; continue
            if cp >= pos.get("tgt",1e9):
                pnl = (cp/pos["ep"]-1)*100
                pos["xp"]=round(cp,2); pos["pnl"]=round(pnl,2); pos["xr"]="target"
                trades.append(pos); equity.append(equity[-1]*(1+pnl/100)); pos=None; continue
            if dh >= hold_days:
                pnl = (cp/pos["ep"]-1)*100
                pos["xp"]=round(cp,2); pos["pnl"]=round(pnl,2); pos["xr"]="time"
                trades.append(pos); equity.append(equity[-1]*(1+pnl/100)); pos=None; continue
            continue

        w = data.iloc[max(0,i-lb):i+1].copy()
        try:
            regime = classify_regime(w)
            if not np.isnan(sma200[i]) and cp < sma200[i]: continue

            st = compute_structural_score(w, regime)
            ti = compute_timing_score(w, regime)
            pa = compute_participation_score(w, regime)
            liq = map_liquidity(w, regime)
            comp = compute_composite(st, ti, pa, regime, liq)

            sc = comp["final_score"]
            if sc < threshold: continue
            # Allow trades in uptrend, accumulation, or range with decent score
            if regime.trend == "downtrend" and regime.structure not in ("accumulation",): continue
            if regime.structure in ("distribution", "breakdown"): continue

            atr_s = _atr(w)
            av = float(atr_s.iloc[-1]) if len(atr_s) > 0 else cp*0.02
            stop = cp - av*adj_s; tgt = cp + av*adj_t

            pos = {"ep":round(cp,2), "bar":i, "score":sc, "regime":f"{regime.trend}/{regime.structure}", "atr":av, "tgt":tgt}
            peak = cp
        except Exception as exc:
            # Was bare `except: continue` — that swallowed every error including
            # index/type bugs that silently corrupted P&L. Log and move on.
            logger.debug("backtest_v3 bar {} skipped: {}", i, exc)
            continue

    if pos:
        fp = float(ca[-1]); pnl = (fp/pos["ep"]-1)*100
        pos["xp"]=round(fp,2); pos["pnl"]=round(pnl,2); pos["xr"]="end"
        trades.append(pos); equity.append(equity[-1]*(1+pnl/100))

    if not trades: return {"ticker":ticker,"total_trades":0}

    pnls = [t["pnl"] for t in trades]
    w = [p for p in pnls if p > 0]; l = [p for p in pnls if p <= 0]
    wr = len(w)/len(trades)*100
    pf = abs(sum(w)/sum(l)) if l and sum(l)!=0 else 999
    tr = (equity[-1]/equity[0]-1)*100
    pk=equity[0]; mdd=0
    for e in equity:
        if e>pk: pk=e
        dd=(pk-e)/pk*100
        if dd>mdd: mdd=dd
    rs = np.diff(equity)/equity[:-1] if len(equity)>1 else [0]
    sh = np.mean(rs)/np.std(rs)*np.sqrt(252) if np.std(rs)>0 else 0

    return {
        "ticker":ticker, "total_trades":len(trades), "win_rate":round(wr,1),
        "avg_win":round(np.mean(w),2) if w else 0, "avg_loss":round(np.mean(l),2) if l else 0,
        "profit_factor":round(min(pf,999),2), "total_return":round(tr,2),
        "max_drawdown":round(mdd,2), "sharpe":round(sh,2), "trades":trades,
    }

if __name__ == "__main__":
    tickers = ["SPY","QQQ","SOXL","BTC-USD"]
    results = []
    for t in tickers:
        print(f"\n--- {t} ---")
        r = backtest_v3(t, period="3y", threshold=50, hold_days=25)
        if r and r["total_trades"] > 0:
            results.append(r)
            print(f"  Trades:{r['total_trades']} WR:{r['win_rate']}% PF:{r['profit_factor']} Ret:{r['total_return']:+.1f}% DD:{r['max_drawdown']:.1f}% Sh:{r['sharpe']}")
            for tr in r["trades"]:
                print(f"    {tr.get('regime','?'):>20} Sc:{tr.get('score',0):>4.0f} Entry:${tr['ep']:>8} Exit:${tr.get('xp',0):>8} PnL:{tr.get('pnl',0):>+6.1f}% {tr.get('xr','')}")
        else:
            print("  No trades")

    print(f"\n{'='*65}")
    print(f"  V3 REGIME-AWARE ENGINE — BACKTEST RESULTS")
    print(f"{'='*65}")
    print(f"  {'Ticker':>8}  {'Trades':>6}  {'WR':>6}  {'PF':>6}  {'Return':>8}  {'DD':>6}  {'Sharpe':>7}")
    print(f"  {'─'*58}")
    for r in results:
        print(f"  {r['ticker']:>8}  {r['total_trades']:>6}  {r['win_rate']:>5.1f}%  {r['profit_factor']:>6.2f}  {r['total_return']:>+7.2f}%  {r['max_drawdown']:>5.1f}%  {r['sharpe']:>7.2f}")
    if results:
        tt = sum(r["total_trades"] for r in results)
        ap = np.mean([r["profit_factor"] for r in results if r["profit_factor"]<900])
        tr = sum(r["total_return"] for r in results)
        print(f"  {'─'*58}")
        print(f"  TOTAL: {tt} trades | PF {ap:.2f} | Return {tr:+.2f}%")
    print(f"{'='*65}")
