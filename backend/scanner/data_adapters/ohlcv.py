"""
ohlcv.py — daily adjusted OHLCV adapter.

Resolves bars by:
  1. Trying the existing `backend.data.storage.Storage.get_candles` (SQLite).
  2. Falling back to yfinance (adjusted=True) on miss.
  3. Caching the combined DataFrame per (ticker, as_of, lookback_days) for
     the duration of the process (`functools.lru_cache`).

Output contract: a pandas DataFrame with columns
    ["open", "high", "low", "close", "volume"]
indexed by tz-aware UTC Timestamps, sorted ascending, covering approximately
`lookback_days` trading days up to and including `as_of`. No missing values
in the required columns — rows with NaN close are dropped.

Raises `DataNotAvailableError` when no provider yields usable data.
"""
from __future__ import annotations

import datetime as _dt
from dataclasses import dataclass
from datetime import date
from functools import lru_cache
from typing import Any

import pandas as pd
from loguru import logger

from backend.scanner.base import DataNotAvailableError
from backend.scanner.data_adapters.base import register


_REQUIRED_COLS: tuple[str, ...] = ("open", "high", "low", "close", "volume")


def _via_storage(ticker: str, start: _dt.datetime, end: _dt.datetime) -> pd.DataFrame | None:
    """Try the app's existing SQLite store. Returns None on miss/error."""
    try:
        from backend.main import get_storage_singleton  # late import to avoid cycles
    except Exception:
        # Storage singleton helper not available — fall through.
        pass

    try:
        # Reuse the API layer's engine singleton if present.
        import backend.api.app as _app
        eng = getattr(_app, "_engine", None)
        if eng is None:
            return None
        storage = getattr(eng, "storage", None)
        if storage is None:
            return None
        df = storage.get_candles(ticker, "1D", start.isoformat(), end.isoformat())
        if df is None or df.empty:
            return None
        df = df.rename(columns=str.lower)
        for c in _REQUIRED_COLS:
            if c not in df.columns:
                return None
        df.index = pd.to_datetime(df.index, utc=True, errors="coerce")
        df = df.dropna(subset=["close"])
        return df[list(_REQUIRED_COLS)].sort_index()
    except Exception as exc:
        logger.debug("ohlcv via storage failed for {}: {}", ticker, exc)
        return None


def _via_yfinance(
    ticker: str, as_of: _dt.datetime, lookback_days: int,
) -> pd.DataFrame | None:
    """
    Fetch via yfinance with explicit start/end dates tied to `as_of`. Using
    `period=` (rolling-from-today) makes historical calibration runs return
    near-empty frames when as_of is far in the past.
    """
    try:
        import yfinance as yf
    except Exception:
        return None
    try:
        # Pad by ~80 trading days of headroom for 200 SMA + weekends/holidays.
        # yfinance expects naive datetimes or strings — use ISO date strings.
        end = as_of + _dt.timedelta(days=5)
        start = as_of - _dt.timedelta(days=int(lookback_days * 1.6) + 50)
        df = yf.Ticker(ticker).history(
            start=start.date().isoformat(),
            end=end.date().isoformat(),
            interval="1d",
            auto_adjust=True,
        )
        if df is None or df.empty:
            return None
        df = df.rename(columns=str.lower)
        for c in _REQUIRED_COLS:
            if c not in df.columns:
                return None
        df.index = pd.to_datetime(df.index, utc=True, errors="coerce")
        df = df.dropna(subset=["close"])
        return df[list(_REQUIRED_COLS)].sort_index()
    except Exception as exc:
        logger.debug("yfinance ohlcv failed for {}: {}", ticker, exc)
        return None


@dataclass(frozen=True)
class OhlcvDailyAdapter:
    key: str = "ohlcv_daily"

    @staticmethod
    @lru_cache(maxsize=1024)
    def _cached_fetch(ticker: str, as_of_iso: str, lookback_days: int) -> pd.DataFrame:
        as_of = _dt.datetime.fromisoformat(as_of_iso).replace(tzinfo=_dt.timezone.utc)
        start = as_of - _dt.timedelta(days=lookback_days * 2)  # pad for weekends/holidays

        df = _via_storage(ticker, start, as_of)
        if df is None or len(df) < 10:
            df = _via_yfinance(ticker, as_of, lookback_days)
        if df is None or df.empty:
            raise DataNotAvailableError(
                f"ohlcv_daily unavailable for {ticker} near {as_of_iso}"
            )

        # Clip to the requested window. Keep bars up to `as_of` inclusive.
        df = df[df.index <= pd.Timestamp(as_of)]
        if df.empty:
            raise DataNotAvailableError(
                f"ohlcv_daily for {ticker}: no bars <= {as_of_iso}"
            )
        # Trim to the requested lookback window.
        df = df.tail(lookback_days)
        return df

    def fetch(self, ticker: str, as_of: date, **kwargs: Any) -> pd.DataFrame:
        """
        Args:
            ticker:        uppercase symbol
            as_of:         bar cutoff (inclusive)
            lookback_days: how many trading days of history to include
                           (default 260 ≈ 1 year)
        """
        lookback_days = int(kwargs.get("lookback_days", 260))
        if lookback_days <= 0:
            raise ValueError(f"lookback_days must be positive, got {lookback_days}")
        as_of_iso = as_of.isoformat()
        return self._cached_fetch(ticker.upper(), as_of_iso, lookback_days)


register(OhlcvDailyAdapter())
