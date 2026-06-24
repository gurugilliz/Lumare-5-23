#!/usr/bin/env python3
"""
Load 2024-2025 historical data (BTC/ETH at $50-70k era).
This covers the original Phase 4.6 validation period.

Usage:
    python scripts/load_historical_data_2024.py
"""

import sys
import os
from datetime import datetime, timezone, timedelta

import ccxt
import pandas as pd
from loguru import logger

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from backend.data.storage import Storage


def fetch_ohlcv_range(
    exchange, symbol_ccxt: str, timeframe: str,
    start: datetime, end: datetime,
) -> pd.DataFrame:
    """Fetch OHLCV in a specific date range."""
    since_ms = int(start.timestamp() * 1000)
    end_ms   = int(end.timestamp() * 1000)
    all_bars = []

    logger.info("Fetching {} {} from {} to {} ...", symbol_ccxt, timeframe,
                start.date(), end.date())

    while since_ms < end_ms:
        bars = exchange.fetch_ohlcv(symbol_ccxt, timeframe, since=since_ms, limit=1000)
        if not bars:
            break
        filtered = [b for b in bars if b[0] < end_ms]
        all_bars.extend(filtered)
        last_ts = bars[-1][0]
        since_ms = last_ts + 1
        logger.debug("  fetched {} bars, total: {}", len(bars), len(all_bars))
        if len(bars) < 1000 or not filtered:
            break

    if not all_bars:
        return pd.DataFrame()

    df = pd.DataFrame(all_bars, columns=["timestamp", "open", "high", "low", "close", "volume"])
    df["timestamp"] = pd.to_datetime(df["timestamp"], unit="ms", utc=True)
    return df.sort_values("timestamp").reset_index(drop=True)


def main():
    storage = Storage("data/lumare.db")
    storage.init_db()

    exchange = None
    for ex_id, ex_opts in [
        ("binanceus", {"enableRateLimit": True}),
        ("kraken",    {"enableRateLimit": True}),
    ]:
        try:
            candidate = getattr(ccxt, ex_id)(ex_opts)
            candidate.load_markets()
            exchange = candidate
            logger.info("Using exchange: {}", ex_id)
            break
        except Exception as exc:
            logger.warning("Exchange {} unavailable: {}", ex_id, exc)

    if exchange is None:
        logger.error("No exchange available.")
        return

    # Load 2024-01-01 to 2025-01-01 (covers Phase 4.6 period, BTC $40-70k)
    start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    end   = datetime(2025, 1, 1, tzinfo=timezone.utc)

    btc_sym = "BTC/USDT"
    eth_sym = "ETH/USDT"

    # Store under the standard keys so the crypto asset profile is used correctly
    for symbol_ccxt, symbol_db in [(btc_sym, "BTCUSDT"), (eth_sym, "ETHUSDT")]:
        df = fetch_ohlcv_range(exchange, symbol_ccxt, "5m", start, end)
        if df.empty:
            logger.error("No data for {}", symbol_ccxt)
            continue

        count = storage.store_candles(symbol_db, "5M", df)
        logger.success(
            "Stored {:,} 5M candles for {} ({}–{})",
            count, symbol_db,
            df["timestamp"].iloc[0].date(),
            df["timestamp"].iloc[-1].date(),
        )

    logger.info("Done. Now run: python scripts/run_validation_backtest.py --symbol BTCUSDT_2024 --start 2024-01-01 --end 2025-01-01")


if __name__ == "__main__":
    main()
