"""
Lumare SOXL Bot
===============
Dedicated bot for trading SOXL using the optimized parameters from backtesting.

Performance: +425% over 5 years | PF 3.05 | Sharpe 7.40 | Max DD 24%

Parameters:
- Threshold: 70 (conviction score)
- ATR Stop: 6.0x (vol-adjusted from 3.0x base * 2.0 vol_mult)
- ATR Target: 16.0x
- Trailing Stop: 5.0x ATR
- Max Hold: 30 days
- Scale out at 2R
- Regime filter: above 200 SMA
- Min ADX: 18

Usage:
    python -m backend.bot.soxl_bot
    python -m backend.bot.soxl_bot --live  (requires Alpaca keys)
"""

import asyncio
import json
import os
import sys
import time
from datetime import datetime, timezone

import numpy as np
import pandas as pd

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

os.environ["PYTHONIOENCODING"] = "utf-8"

from dotenv import load_dotenv
load_dotenv(os.path.join(ROOT, ".env"))

from lumare_engine import analyze, fetch_data

# ─── Config ──────────────────────────────────────────────
TICKER = "SOXL"
THRESHOLD = 70
ATR_STOP_MULT = 6.0      # Volatility-adjusted (3.0 base * 2.0 vol_mult)
ATR_TARGET_MULT = 16.0
TRAILING_MULT = 5.0
MAX_HOLD_DAYS = 30
MIN_ADX = 18
RISK_PER_TRADE = 0.05     # 5% of capital per trade
SCALE_OUT_AT_2R = True
SCAN_INTERVAL_MIN = 30    # Check every 30 min during market hours
LOG_FILE = os.path.join(ROOT, "soxl_bot_trades.json")
STATE_FILE = os.path.join(ROOT, "soxl_bot_state.json")


def compute_adx(df, period=14):
    try:
        high = df["high"].values.astype(float)
        low = df["low"].values.astype(float)
        close = df["close"].values.astype(float)
        n = len(high)
        tr = np.zeros(n); plus_dm = np.zeros(n); minus_dm = np.zeros(n)
        for i in range(1, n):
            hl = high[i] - low[i]; hpc = abs(high[i] - close[i-1]); lpc = abs(low[i] - close[i-1])
            tr[i] = max(hl, hpc, lpc)
            up = high[i] - high[i-1]; down = low[i-1] - low[i]
            plus_dm[i] = up if up > down and up > 0 else 0.0
            minus_dm[i] = down if down > up and down > 0 else 0.0
        def _wilder(arr, p):
            out = np.zeros(len(arr)); out[p] = np.sum(arr[1:p+1])
            for i in range(p+1, len(arr)): out[i] = out[i-1] - out[i-1]/p + arr[i]
            return out
        atr_s = _wilder(tr, period); pdm_s = _wilder(plus_dm, period); mdm_s = _wilder(minus_dm, period)
        with np.errstate(divide="ignore", invalid="ignore"):
            pdi = np.where(atr_s > 0, 100 * pdm_s / atr_s, 0)
            mdi = np.where(atr_s > 0, 100 * mdm_s / atr_s, 0)
            dx = np.where((pdi+mdi) > 0, 100 * np.abs(pdi-mdi) / (pdi+mdi), 0)
        # ADX requires AVERAGING of DX (prior bug: Wilder sum produced ADX > 100)
        adx_s = np.zeros(len(dx))
        first_idx = 2 * period
        if first_idx < len(dx):
            adx_s[first_idx] = float(np.nanmean(dx[period + 1 : first_idx + 1]))
            for i in range(first_idx + 1, len(dx)):
                adx_s[i] = (adx_s[i-1] * (period - 1) + dx[i]) / period
        return float(adx_s[-1])
    except Exception:
        return 0.0


def compute_atr(df, period=14):
    close = df["close"].values.astype(float)
    high = df["high"].values.astype(float)
    low = df["low"].values.astype(float)
    atr_vals = []
    for i in range(1, len(close)):
        tr = max(high[i] - low[i], abs(high[i] - close[i-1]), abs(low[i] - close[i-1]))
        atr_vals.append(tr)
    return float(np.mean(atr_vals[-period:])) if len(atr_vals) >= period else float(np.mean(atr_vals))


def compute_sma(df, period=200):
    close = df["close"].values.astype(float)
    if len(close) < period:
        return float(np.mean(close))
    return float(np.mean(close[-period:]))


class SOXLBot:
    def __init__(self, paper=True):
        self.paper = paper
        self.position = None
        self.peak_price = 0
        self.scaled_out = False
        self.capital = 100000
        self.trades = []

        # Load state
        if os.path.exists(STATE_FILE):
            try:
                with open(STATE_FILE) as f:
                    state = json.load(f)
                    self.position = state.get("position")
                    self.peak_price = state.get("peak_price", 0)
                    self.scaled_out = state.get("scaled_out", False)
                    self.capital = state.get("capital", 100000)
                    print(f"[SOXL Bot] Loaded state: {'IN POSITION' if self.position else 'FLAT'}")
            except Exception:
                pass

        # Alpaca
        self.alpaca = None
        api_key = os.getenv("ALPACA_API_KEY", "")
        secret = os.getenv("ALPACA_SECRET_KEY", "")
        if api_key and secret:
            try:
                from alpaca.trading.client import TradingClient
                self.alpaca = TradingClient(api_key, secret, paper=paper)
                acc = self.alpaca.get_account()
                self.capital = float(acc.equity)
                print(f"[SOXL Bot] Alpaca {'PAPER' if paper else 'LIVE'} | Equity: ${self.capital:,.2f}")
            except Exception as e:
                print(f"[SOXL Bot] Alpaca failed: {e} — running in simulation mode")

    def save_state(self):
        state = {
            "position": self.position,
            "peak_price": self.peak_price,
            "scaled_out": self.scaled_out,
            "capital": self.capital,
            "last_update": datetime.now(timezone.utc).isoformat(),
        }
        with open(STATE_FILE, "w") as f:
            json.dump(state, f, indent=2, default=str)

    def log_trade(self, trade):
        self.trades.append(trade)
        all_trades = []
        if os.path.exists(LOG_FILE):
            try:
                with open(LOG_FILE) as f:
                    all_trades = json.load(f)
            except Exception:
                all_trades = []
        all_trades.append(trade)
        with open(LOG_FILE, "w") as f:
            json.dump(all_trades, f, indent=2, default=str)

    def place_order(self, side, qty):
        if not self.alpaca:
            print(f"[SOXL Bot] SIMULATED: {side.upper()} {qty} SOXL")
            return True
        try:
            from alpaca.trading.requests import MarketOrderRequest, OrderSide, TimeInForce
            req = MarketOrderRequest(
                symbol=TICKER, qty=qty,
                side=OrderSide.BUY if side == "buy" else OrderSide.SELL,
                time_in_force=TimeInForce.DAY,
            )
            order = self.alpaca.submit_order(req)
            print(f"[SOXL Bot] ORDER: {side.upper()} {qty} SOXL — {order.id}")
            return True
        except Exception as e:
            print(f"[SOXL Bot] Order failed: {e}")
            return False

    async def scan(self):
        now = datetime.now()
        print(f"\n{'─'*50}")
        print(f"[SOXL Bot] Scan at {now.strftime('%Y-%m-%d %H:%M:%S')}")

        # Fetch data
        try:
            result = analyze(TICKER, "1d")
            df = fetch_data(TICKER, "1d")
        except Exception as e:
            print(f"[SOXL Bot] Analysis failed: {e}")
            return

        current_price = float(df["close"].iloc[-1])
        atr = compute_atr(df)
        adx = compute_adx(df)
        sma_200 = compute_sma(df, 200)
        score = result.get("score", 0)
        signal = result.get("signal", "NO TRADE")

        print(f"  Price: ${current_price:.2f} | ATR: ${atr:.2f} | ADX: {adx:.0f}")
        print(f"  Score: {score} | Signal: {signal} | 200 SMA: ${sma_200:.2f}")

        # ── Manage existing position ──
        if self.position:
            entry = self.position["entry_price"]
            days_held = (now - datetime.fromisoformat(self.position["entry_date"])).days
            pnl_pct = (current_price / entry - 1) * 100

            print(f"  POSITION: {self.position['shares']} shares @ ${entry:.2f}")
            print(f"  P&L: {pnl_pct:+.1f}% | Days: {days_held} | Trail stop: ${self.position.get('trailing_stop', 0):.2f}")

            # Update trailing stop
            if current_price > self.peak_price:
                self.peak_price = current_price
                self.position["trailing_stop"] = self.peak_price - atr * TRAILING_MULT
                print(f"  Trail stop updated: ${self.position['trailing_stop']:.2f}")

            # Scale out at 2R
            if SCALE_OUT_AT_2R and not self.scaled_out:
                risk = self.position.get("initial_risk", atr * ATR_STOP_MULT)
                if current_price >= entry + risk * 2:
                    half = self.position["shares"] // 2
                    if half > 0:
                        print(f"  >>> SCALE OUT: Selling {half} shares at 2R (+{pnl_pct:.1f}%)")
                        self.place_order("sell", half)
                        self.position["shares"] -= half
                        self.position["trailing_stop"] = entry  # Move stop to breakeven
                        self.scaled_out = True
                        self.log_trade({
                            "action": "SCALE_OUT", "price": current_price, "shares": half,
                            "pnl_pct": round(pnl_pct, 2), "timestamp": now.isoformat(),
                        })

            # Check trailing stop
            if current_price <= self.position.get("trailing_stop", 0):
                print(f"  >>> TRAILING STOP HIT at ${current_price:.2f}")
                self.place_order("sell", self.position["shares"])
                self.log_trade({
                    "action": "EXIT_TRAILING", "entry": entry, "exit": current_price,
                    "shares": self.position["shares"], "pnl_pct": round(pnl_pct, 2),
                    "days_held": days_held, "timestamp": now.isoformat(),
                })
                self.position = None
                self.scaled_out = False

            # Max hold
            elif days_held >= MAX_HOLD_DAYS:
                print(f"  >>> TIME EXIT at ${current_price:.2f} (day {days_held})")
                self.place_order("sell", self.position["shares"])
                self.log_trade({
                    "action": "EXIT_TIME", "entry": entry, "exit": current_price,
                    "shares": self.position["shares"], "pnl_pct": round(pnl_pct, 2),
                    "days_held": days_held, "timestamp": now.isoformat(),
                })
                self.position = None
                self.scaled_out = False

            self.save_state()
            return

        # ── Look for new entry ──
        # Filters
        if score < THRESHOLD:
            print(f"  SKIP: Score {score} < {THRESHOLD}")
            return
        if adx < MIN_ADX:
            print(f"  SKIP: ADX {adx:.0f} < {MIN_ADX}")
            return
        if current_price < sma_200:
            print(f"  SKIP: Price ${current_price:.2f} below 200 SMA ${sma_200:.2f}")
            return
        if "LONG" not in signal and "SHORT" not in signal:
            print(f"  SKIP: No directional signal ({signal})")
            return

        # Calculate position size
        stop = current_price - atr * ATR_STOP_MULT
        risk_per_share = current_price - stop
        risk_dollars = self.capital * RISK_PER_TRADE
        shares = int(risk_dollars / risk_per_share)
        max_shares = int(self.capital * 0.10 / current_price)
        shares = min(shares, max_shares)

        if shares <= 0:
            print(f"  SKIP: Position size = 0")
            return

        target = current_price + atr * ATR_TARGET_MULT

        print(f"\n  >>> ENTRY SIGNAL <<<")
        print(f"  Score: {score} | Signal: {signal} | ADX: {adx:.0f}")
        print(f"  Entry: ${current_price:.2f} | Stop: ${stop:.2f} | Target: ${target:.2f}")
        print(f"  Shares: {shares} | Risk: ${risk_per_share * shares:.2f}")

        if self.place_order("buy", shares):
            self.position = {
                "entry_price": current_price,
                "entry_date": now.isoformat(),
                "shares": shares,
                "stop": stop,
                "target": target,
                "trailing_stop": stop,
                "initial_risk": risk_per_share,
                "score": score,
                "signal": signal,
            }
            self.peak_price = current_price
            self.scaled_out = False
            self.log_trade({
                "action": "ENTRY", "price": current_price, "shares": shares,
                "stop": round(stop, 2), "target": round(target, 2),
                "score": score, "signal": signal, "adx": round(adx, 1),
                "timestamp": now.isoformat(),
            })
            self.save_state()

    async def run(self):
        print(f"\n{'='*50}")
        print(f"  LUMARE SOXL BOT")
        print(f"  {'PAPER' if self.paper else 'LIVE'} TRADING")
        print(f"  Capital: ${self.capital:,.2f}")
        print(f"  Threshold: {THRESHOLD} | ADX: {MIN_ADX}+")
        print(f"  Stop: {ATR_STOP_MULT}x ATR | Target: {ATR_TARGET_MULT}x ATR")
        print(f"  Trailing: {TRAILING_MULT}x ATR | Hold: {MAX_HOLD_DAYS}d")
        print(f"  Scan interval: {SCAN_INTERVAL_MIN}min")
        print(f"{'='*50}\n")

        while True:
            try:
                await self.scan()
            except Exception as e:
                print(f"[SOXL Bot] Error: {e}")
            print(f"\n[SOXL Bot] Next scan in {SCAN_INTERVAL_MIN} min...")
            await asyncio.sleep(SCAN_INTERVAL_MIN * 60)


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--live", action="store_true", help="Use live trading (default: paper)")
    args = parser.parse_args()

    bot = SOXLBot(paper=not args.live)
    try:
        asyncio.run(bot.run())
    except KeyboardInterrupt:
        print("\n[SOXL Bot] Shutting down...")
        bot.save_state()
