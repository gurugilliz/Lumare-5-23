#!/usr/bin/env python3
"""
load_equity_longterm.py — Load 2 years of 1H equity data from yfinance (free).

yfinance provides:
  - 1H interval: up to 730 days (2 years) — free, no API key needed
  - This covers: 2024-2026 bull market, 2024 corrections, multiple market cycles

For 5+ year coverage, use Alpaca (see load_equity_alpaca.py after you have keys).

Usage:
    python scripts/load_equity_longterm.py
    python scripts/load_equity_longterm.py --symbols SPY QQQ AAPL --days 730
"""

import sys
import os
import argparse
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from loguru import logger
import pandas as pd
import yfinance as yf

from backend.data.storage import Storage

DEFAULT_SYMBOLS = [
    "SPY", "QQQ",
    "AAPL", "MSFT", "NVDA", "GOOGL", "META", "AMZN", "TSLA",
]


def main():
    parser = argparse.ArgumentParser(description="Load 2-year 1H equity data from yfinance")
    parser.add_argument("--symbols", nargs="+", default=DEFAULT_SYMBOLS)
    parser.add_argument("--days", type=int, default=730, help="Max 730 for yfinance 1H")
    parser.add_argument("--db", default="data/lumare.db")
    args = parser.parse_args()

    storage = Storage(args.db)
    storage.init_db()

    end   = datetime.now(timezone.utc)
    days  = min(args.days, 720)  # yfinance 1H cap is 730 days; use 720 for safety
    start = end - timedelta(days=days)

    logger.info("Fetching {}d of 1H data for {} symbols via yfinance...",
                days, len(args.symbols))

    total = 0
    for sym in args.symbols:
        logger.info("Fetching {} 1H ...", sym)
        try:
            ticker = yf.Ticker(sym)
            df_raw = ticker.history(
                period="730d",   # use period param instead of explicit start/end
                interval="1h",
                auto_adjust=True,
                prepost=False,
            )

            if df_raw is None or df_raw.empty:
                logger.warning("{}: no 1H data returned", sym)
                continue

            # Standardise columns
            df_raw = df_raw.reset_index()
            df_raw.columns = [c.lower() for c in df_raw.columns]
            ts_col = "datetime" if "datetime" in df_raw.columns else "date"

            df = pd.DataFrame({
                "timestamp": pd.to_datetime(df_raw[ts_col], utc=True),
                "open":   df_raw["open"].astype(float),
                "high":   df_raw["high"].astype(float),
                "low":    df_raw["low"].astype(float),
                "close":  df_raw["close"].astype(float),
                "volume": df_raw["volume"].astype(float),
            })

            # Filter to US RTH (9:00-17:00 UTC = approx 4am-12pm ET; yfinance 1H is already RTH)
            df = df.dropna(subset=["close"])
            df = df[df["close"] > 0]
            df = df.sort_values("timestamp").reset_index(drop=True)

            if df.empty:
                logger.warning("{}: no valid bars after filtering", sym)
                continue

            count = storage.store_candles(sym, "1H", df)
            total += count
            logger.success(
                "Stored {:,} 1H bars for {} ({} → {})",
                count, sym,
                df["timestamp"].iloc[0].strftime("%Y-%m-%d"),
                df["timestamp"].iloc[-1].strftime("%Y-%m-%d"),
            )

        except Exception as exc:
            logger.error("{}: failed — {}", sym, exc)

    logger.info("Done. {} total 1H bars stored.", total)
    logger.info("")
    logger.info("Now run the long-term validation:")
    logger.info("  python scripts/run_validation_backtest_1h.py --symbols {} --days {}",
                " ".join(args.symbols), days)


if __name__ == "__main__":
    main()
