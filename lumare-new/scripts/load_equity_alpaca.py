#!/usr/bin/env python3
"""
load_equity_alpaca.py — Load equity OHLCV via Alpaca API (free tier).

Alpaca provides:
  - Up to 5 years of 5M historical data for US equities
  - Free with paper trading account (no need for live trading)
  - Higher quality data than yfinance (SIP feed, proper timestamps)

This is the preferred data source for equity backtesting.

Usage:
    python scripts/load_equity_alpaca.py
    python scripts/load_equity_alpaca.py --symbols SPY QQQ NVDA --days 365

Requirements:
    ALPACA_API_KEY and ALPACA_API_SECRET in .env
    pip install alpaca-py (already in requirements.txt)
"""

import sys
import os
import argparse
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from dotenv import load_dotenv
load_dotenv()

from loguru import logger
import pandas as pd

from backend.data.storage import Storage

# ─── Default symbols ─────────────────────────────────────────
DEFAULT_SYMBOLS = [
    "SPY", "QQQ",                              # Index ETFs — market regime proxies
    "AAPL", "MSFT", "NVDA", "GOOGL", "META",   # Mag 7 (top 5)
    "AMZN", "TSLA",                             # Rest of Mag 7
]

# ─── Data fetch ───────────────────────────────────────────────

def fetch_alpaca_bars(
    symbol: str,
    start: datetime,
    end: datetime,
    timeframe: str = "5Min",
) -> pd.DataFrame:
    """Fetch OHLCV bars from Alpaca paper/live API."""
    import alpaca.data.historical as hist
    from alpaca.data.requests import StockBarsRequest
    from alpaca.data.timeframe import TimeFrame, TimeFrameUnit

    api_key    = os.getenv("ALPACA_API_KEY",    os.getenv("ALPACA_KEY", ""))
    api_secret = os.getenv("ALPACA_API_SECRET", os.getenv("ALPACA_SECRET", ""))

    if not api_key or not api_secret:
        raise EnvironmentError(
            "ALPACA_API_KEY and ALPACA_API_SECRET are required for this loader. "
            "Set them in .env — a free paper trading account is sufficient."
        )

    client = hist.StockHistoricalDataClient(api_key, api_secret)

    tf_map = {
        "1Min": TimeFrame(1, TimeFrameUnit.Minute),
        "5Min": TimeFrame(5, TimeFrameUnit.Minute),
        "15Min": TimeFrame(15, TimeFrameUnit.Minute),
        "1Hour": TimeFrame(1, TimeFrameUnit.Hour),
        "1Day": TimeFrame(1, TimeFrameUnit.Day),
    }

    req = StockBarsRequest(
        symbol_or_symbols=symbol,
        timeframe=tf_map.get(timeframe, tf_map["5Min"]),
        start=start,
        end=end,
        feed="iex",        # free feed; use "sip" for paid plan
        adjustment="raw",
    )

    bars = client.get_stock_bars(req)
    df_raw = bars.df

    if df_raw is None or df_raw.empty:
        return pd.DataFrame()

    # Alpaca returns MultiIndex (symbol, timestamp) — flatten
    if isinstance(df_raw.index, pd.MultiIndex):
        df_raw = df_raw.loc[symbol] if symbol in df_raw.index.get_level_values(0) else df_raw
        df_raw = df_raw.reset_index()

    # Standardise columns
    col_map = {
        "timestamp": "timestamp",
        "open": "open",
        "high": "high",
        "low": "low",
        "close": "close",
        "volume": "volume",
    }
    df = pd.DataFrame()
    for src, dst in col_map.items():
        if src in df_raw.columns:
            df[dst] = df_raw[src]

    if "timestamp" not in df.columns:
        df["timestamp"] = df_raw.index

    df["timestamp"] = pd.to_datetime(df["timestamp"], utc=True)
    df = df.dropna(subset=["open", "close"]).sort_values("timestamp").reset_index(drop=True)
    return df


def main():
    parser = argparse.ArgumentParser(description="Load equity OHLCV via Alpaca")
    parser.add_argument("--symbols", nargs="+", default=DEFAULT_SYMBOLS)
    parser.add_argument("--days",    type=int, default=365, help="History in days")
    parser.add_argument("--tf",      default="5Min", choices=["1Min","5Min","15Min","1Hour","1Day"])
    parser.add_argument("--db",      default="data/lumare.db")
    args = parser.parse_args()

    # Map CLI timeframe to storage key
    tf_store_map = {
        "1Min": "1M", "5Min": "5M", "15Min": "15M", "1Hour": "1H", "1Day": "1D"
    }
    tf_store = tf_store_map.get(args.tf, "5M")

    storage = Storage(args.db)
    storage.init_db()

    end   = datetime.now(timezone.utc)
    start = end - timedelta(days=args.days)

    logger.info("Loading {} symbols | {} → {} | TF={}", len(args.symbols), start.date(), end.date(), args.tf)

    total = 0
    for sym in args.symbols:
        logger.info("Fetching {} ...", sym)
        try:
            df = fetch_alpaca_bars(sym, start, end, args.tf)
            if df.empty:
                logger.warning("{}: no bars returned", sym)
                continue

            count = storage.store_candles(sym, tf_store, df)
            total += count
            logger.success(
                "Stored {:,} {} bars for {} ({} → {})",
                count, args.tf, sym,
                df["timestamp"].iloc[0].date(),
                df["timestamp"].iloc[-1].date(),
            )

        except EnvironmentError as e:
            logger.error("{}", e)
            sys.exit(1)
        except Exception as exc:
            logger.error("{}: failed — {}", sym, exc)

    logger.info("Done. Total {} bars stored.", total)
    logger.info("Now run: python scripts/run_validation_backtest.py --symbols {} --start {} --end {}",
                " ".join(args.symbols), start.strftime("%Y-%m-%d"), end.strftime("%Y-%m-%d"))


if __name__ == "__main__":
    main()
