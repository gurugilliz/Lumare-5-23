"""
Lumare Automated Paper Trading Bot
===================================
Scans watchlist tickers on a schedule, runs the scoring engine,
and executes trades on Alpaca paper trading when confidence >= threshold.

Usage:
    python -m backend.bot.trading_bot --threshold 75 --interval 30 --capital 100000

The bot:
1. Scans configured tickers every N minutes
2. Runs lumare_engine.analyze() on each
3. Computes ADX-adjusted confidence via _derive_scores()
4. If confidence >= threshold: places an order on Alpaca paper
5. Manages positions with stop-loss and take-profit orders
6. Logs everything to a JSON file for the journal
"""

import asyncio
import json
import os
import sys
import time
import argparse
from datetime import datetime, timezone
from typing import Optional

import numpy as np
import pandas as pd

# Path setup
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from dotenv import load_dotenv
load_dotenv(os.path.join(ROOT, ".env"))

from lumare_engine import analyze, fetch_data

# ─── Config ──────────────────────────────────────────────────────────────────

DEFAULT_TICKERS = [
    "NVDA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "TSLA",
    "SPY", "QQQ", "AMD", "CRWD", "RKLB", "LMT", "COIN", "PLTR",
]

LOG_FILE = os.path.join(ROOT, "bot_trades.json")


# ─── ADX + Score derivation (same as app.py) ─────────────────────────────────

def compute_adx(df: pd.DataFrame, period: int = 14) -> dict:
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
        return {"adx": round(float(adx_s[-1]), 1), "trending": float(adx_s[-1]) >= 25}
    except Exception:
        return {"adx": 0.0, "trending": False}


def derive_confidence(result: dict, adx_data: dict) -> dict:
    """Extract signal, score, confidence, direction, entry/stop/target."""
    score = float(result.get("score", 0))
    signal = result.get("signal", "NO TRADE")
    indicators = result.get("indicators", {})
    stage_num = int(result.get("stage", {}).get("stage", 0))

    # Direction
    sig_up = signal.upper()
    if "LONG" in sig_up:
        direction = "long"
    elif "SHORT" in sig_up:
        direction = "short"
    else:
        direction = "neutral"

    # ADX confidence adjustment
    adx = adx_data.get("adx", 0)
    if adx >= 30:
        confidence = min(100, score * 1.15)
    elif adx >= 25:
        confidence = min(100, score * 1.07)
    elif adx < 20:
        confidence = score * 0.88
    else:
        confidence = score

    # Grade
    if confidence >= 95: grade = "A+"
    elif confidence >= 90: grade = "A"
    elif confidence >= 85: grade = "A-"
    elif confidence >= 80: grade = "B+"
    elif confidence >= 75: grade = "B"
    elif confidence >= 70: grade = "B-"
    elif confidence >= 65: grade = "C+"
    else: grade = "C"

    return {
        "signal": signal,
        "score": round(score, 1),
        "confidence": round(confidence, 1),
        "grade": grade,
        "direction": direction,
        "entry": result.get("entry"),
        "stop": result.get("stop"),
        "target": result.get("target"),
        "narrative": result.get("narrative", ""),
        "stage": stage_num,
    }


# ─── Alpaca Integration ──────────────────────────────────────────────────────

class AlpacaTrader:
    def __init__(self):
        self.api_key = os.getenv("ALPACA_API_KEY", "")
        self.secret_key = os.getenv("ALPACA_SECRET_KEY", "")
        self.base_url = os.getenv("ALPACA_BASE_URL", "https://paper-api.alpaca.markets")
        self.client = None

        if self.api_key and self.secret_key:
            try:
                from alpaca.trading.client import TradingClient
                self.client = TradingClient(self.api_key, self.secret_key, paper=True)
                print(f"[Bot] Alpaca connected (paper trading)")
            except Exception as e:
                print(f"[Bot] Alpaca connection failed: {e}")
        else:
            print("[Bot] No Alpaca keys — running in simulation mode (no real orders)")

    def get_account(self) -> dict:
        if not self.client:
            return {"equity": 100000, "cash": 100000, "buying_power": 200000}
        try:
            acc = self.client.get_account()
            return {
                "equity": float(acc.equity),
                "cash": float(acc.cash),
                "buying_power": float(acc.buying_power),
            }
        except Exception as e:
            print(f"[Bot] Account fetch failed: {e}")
            return {"equity": 0, "cash": 0, "buying_power": 0}

    def get_positions(self) -> list:
        if not self.client:
            return []
        try:
            positions = self.client.get_all_positions()
            return [{"symbol": p.symbol, "qty": float(p.qty), "avg_entry": float(p.avg_entry_price),
                      "current_price": float(p.current_price), "pnl": float(p.unrealized_pl)} for p in positions]
        except Exception:
            return []

    def place_order(self, symbol: str, qty: int, side: str, stop: float = None, target: float = None) -> Optional[dict]:
        if not self.client:
            print(f"[Bot] SIMULATED {side.upper()} {qty} {symbol}")
            return {"simulated": True, "symbol": symbol, "qty": qty, "side": side}

        try:
            from alpaca.trading.requests import MarketOrderRequest, OrderSide, TimeInForce
            order_side = OrderSide.BUY if side == "long" else OrderSide.SELL
            req = MarketOrderRequest(
                symbol=symbol,
                qty=qty,
                side=order_side,
                time_in_force=TimeInForce.DAY,
            )
            order = self.client.submit_order(req)
            print(f"[Bot] ORDER PLACED: {side.upper()} {qty} {symbol} — ID: {order.id}")

            # Place bracket orders for stop/target if provided
            # (Alpaca supports OCO orders but requires specific setup)

            return {"id": str(order.id), "symbol": symbol, "qty": qty, "side": side, "status": str(order.status)}
        except Exception as e:
            print(f"[Bot] Order failed for {symbol}: {e}")
            return None

    def close_position(self, symbol: str) -> bool:
        if not self.client:
            print(f"[Bot] SIMULATED CLOSE {symbol}")
            return True
        try:
            self.client.close_position(symbol)
            print(f"[Bot] CLOSED position: {symbol}")
            return True
        except Exception as e:
            print(f"[Bot] Close failed for {symbol}: {e}")
            return False


# ─── Trade Logger ─────────────────────────────────────────────────────────────

def log_trade(trade: dict):
    trades = []
    if os.path.exists(LOG_FILE):
        try:
            with open(LOG_FILE, "r") as f:
                trades = json.load(f)
        except Exception:
            trades = []

    trades.append({**trade, "timestamp": datetime.now(timezone.utc).isoformat()})

    with open(LOG_FILE, "w") as f:
        json.dump(trades, f, indent=2)


# ─── Scanner ──────────────────────────────────────────────────────────────────

def scan_ticker(ticker: str, timeframe: str = "1d") -> Optional[dict]:
    """Run full analysis on a single ticker."""
    try:
        result = analyze(ticker, timeframe)
        if result.get("signal") == "ERROR":
            return None

        df = fetch_data(ticker, timeframe)
        adx = compute_adx(df)
        signal_data = derive_confidence(result, adx)
        signal_data["ticker"] = ticker
        signal_data["timeframe"] = timeframe
        return signal_data

    except Exception as e:
        print(f"[Bot] Scan failed for {ticker}: {e}")
        return None


def calculate_position_size(capital: float, risk_pct: float, entry: float, stop: float) -> int:
    """Calculate shares based on fixed % risk per trade."""
    if not entry or not stop or entry == stop:
        return 0
    risk_per_share = abs(entry - stop)
    risk_dollars = capital * (risk_pct / 100)
    shares = int(risk_dollars / risk_per_share)
    # Cap at 10% of capital per position
    max_shares = int((capital * 0.10) / entry)
    return min(shares, max_shares, 100)  # Max 100 shares for paper trading safety


# ─── Main Loop ────────────────────────────────────────────────────────────────

async def run_bot(
    tickers: list[str],
    threshold: float = 75.0,
    interval_min: int = 30,
    capital: float = 100000,
    risk_pct: float = 1.0,
    timeframe: str = "1d",
    max_positions: int = 5,
):
    print(f"\n{'='*60}")
    print(f"  LUMARE TRADING BOT")
    print(f"  Threshold: {threshold}% confidence")
    print(f"  Interval: {interval_min} min")
    print(f"  Capital: ${capital:,.0f}")
    print(f"  Risk/trade: {risk_pct}%")
    print(f"  Max positions: {max_positions}")
    print(f"  Tickers: {', '.join(tickers)}")
    print(f"  Timeframe: {timeframe}")
    print(f"{'='*60}\n")

    trader = AlpacaTrader()
    account = trader.get_account()
    print(f"[Bot] Account equity: ${account['equity']:,.2f}")
    print(f"[Bot] Buying power: ${account['buying_power']:,.2f}\n")

    cycle = 0
    while True:
        cycle += 1
        now = datetime.now()
        print(f"\n--- Scan #{cycle} at {now.strftime('%H:%M:%S')} ---")

        # Get current positions
        positions = trader.get_positions()
        held_symbols = {p["symbol"] for p in positions}
        open_slots = max_positions - len(positions)

        print(f"[Bot] Open positions: {len(positions)}/{max_positions}")
        for p in positions:
            pnl_str = f"+${p['pnl']:.2f}" if p['pnl'] >= 0 else f"-${abs(p['pnl']):.2f}"
            print(f"  {p['symbol']}: {p['qty']} shares @ ${p['avg_entry']:.2f} | Now ${p['current_price']:.2f} | P&L {pnl_str}")

        # Check existing positions for stop/target hits
        for p in positions:
            # Simple trailing stop: close if down > 5% from entry
            if p["pnl"] < 0 and abs(p["pnl"]) > p["avg_entry"] * p["qty"] * 0.05:
                print(f"[Bot] STOP HIT: {p['symbol']} down >{5}% — closing")
                trader.close_position(p["symbol"])
                log_trade({
                    "action": "CLOSE_STOP", "symbol": p["symbol"], "qty": p["qty"],
                    "entry": p["avg_entry"], "exit": p["current_price"], "pnl": p["pnl"],
                    "reason": "Stop loss hit (5% trailing)",
                })

            # Take profit: close if up > 10%
            if p["pnl"] > 0 and p["pnl"] > p["avg_entry"] * p["qty"] * 0.10:
                print(f"[Bot] TARGET HIT: {p['symbol']} up >{10}% — closing")
                trader.close_position(p["symbol"])
                log_trade({
                    "action": "CLOSE_TARGET", "symbol": p["symbol"], "qty": p["qty"],
                    "entry": p["avg_entry"], "exit": p["current_price"], "pnl": p["pnl"],
                    "reason": "Target hit (10% profit)",
                })

        # Scan for new setups
        if open_slots > 0:
            signals = []
            for ticker in tickers:
                if ticker in held_symbols:
                    continue
                print(f"  Scanning {ticker}...", end=" ", flush=True)
                sig = scan_ticker(ticker, timeframe)
                if sig:
                    print(f"{sig['signal']} | {sig['confidence']:.0f}% ({sig['grade']}) | {sig['direction']}")
                    if sig["confidence"] >= threshold and sig["direction"] in ("long", "short"):
                        signals.append(sig)
                else:
                    print("SKIP")

            # Sort by confidence, take top N
            signals.sort(key=lambda s: s["confidence"], reverse=True)
            trades_to_make = signals[:open_slots]

            for sig in trades_to_make:
                entry = sig["entry"] or 0
                stop = sig["stop"] or 0
                shares = calculate_position_size(capital, risk_pct, entry, stop)

                if shares <= 0:
                    print(f"[Bot] Skip {sig['ticker']}: position size = 0")
                    continue

                print(f"\n[Bot] >>> TRADE SIGNAL <<<")
                print(f"  {sig['ticker']} | {sig['signal']} | {sig['confidence']:.0f}% ({sig['grade']})")
                print(f"  Entry: ${entry:.2f} | Stop: ${stop:.2f} | Target: ${sig['target']:.2f}")
                print(f"  Shares: {shares} | Risk: ${abs(entry-stop)*shares:.2f}")
                print(f"  Narrative: {sig['narrative'][:100]}...")

                order = trader.place_order(sig["ticker"], shares, sig["direction"], stop, sig.get("target"))
                if order:
                    log_trade({
                        "action": "OPEN", "symbol": sig["ticker"], "side": sig["direction"],
                        "qty": shares, "entry": entry, "stop": stop, "target": sig.get("target"),
                        "confidence": sig["confidence"], "grade": sig["grade"],
                        "signal": sig["signal"], "narrative": sig["narrative"],
                        "order": order,
                    })

        # Report
        updated_positions = trader.get_positions()
        total_pnl = sum(p["pnl"] for p in updated_positions)
        print(f"\n[Bot] Total open P&L: ${total_pnl:,.2f}")
        print(f"[Bot] Next scan in {interval_min} minutes...")

        # Wait
        await asyncio.sleep(interval_min * 60)


# ─── CLI ──────────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Lumare Paper Trading Bot")
    parser.add_argument("--threshold", type=float, default=75, help="Minimum confidence to trade (default: 75)")
    parser.add_argument("--interval", type=int, default=30, help="Scan interval in minutes (default: 30)")
    parser.add_argument("--capital", type=float, default=100000, help="Trading capital (default: 100000)")
    parser.add_argument("--risk", type=float, default=1.0, help="Risk per trade in %% (default: 1.0)")
    parser.add_argument("--timeframe", type=str, default="1d", help="Analysis timeframe (default: 1d)")
    parser.add_argument("--max-positions", type=int, default=5, help="Max simultaneous positions (default: 5)")
    parser.add_argument("--tickers", type=str, default=None, help="Comma-separated tickers (default: built-in list)")
    args = parser.parse_args()

    tickers = args.tickers.split(",") if args.tickers else DEFAULT_TICKERS

    try:
        asyncio.run(run_bot(
            tickers=tickers,
            threshold=args.threshold,
            interval_min=args.interval,
            capital=args.capital,
            risk_pct=args.risk,
            timeframe=args.timeframe,
            max_positions=args.max_positions,
        ))
    except KeyboardInterrupt:
        print("\n[Bot] Shutting down...")
