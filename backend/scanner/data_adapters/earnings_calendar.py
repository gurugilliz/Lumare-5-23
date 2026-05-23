"""
earnings_calendar.py — upcoming + historical earnings events via yfinance.

Returns a dict:
    {
      "ticker": str,
      "as_of":  ISO date,
      "next_earnings_date":     ISO date | None,
      "days_to_next":           int | None,
      "last_earnings_date":     ISO date | None,
      "last_eps_actual":        float | None,
      "last_eps_estimate":      float | None,
      "last_revenue_actual":    float | None,
      "last_surprise_pct":      float | None,
      "source":                 "yfinance",
    }

When yfinance returns no earnings history at all (common for recent IPOs or
degraded provider state), raises DataNotAvailableError. Missing individual
fields surface as None.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from functools import lru_cache
from typing import Any

import pandas as pd
from loguru import logger

from backend.scanner.base import DataNotAvailableError
from backend.scanner.data_adapters.base import register


@dataclass(frozen=True)
class EarningsCalendarAdapter:
    key: str = "earnings_calendar"

    @staticmethod
    @lru_cache(maxsize=512)
    def _cached(ticker: str, as_of_iso: str) -> dict:
        try:
            import yfinance as yf
        except Exception as exc:
            raise DataNotAvailableError(f"yfinance not installed: {exc}")

        as_of = pd.Timestamp(as_of_iso)

        try:
            tkr = yf.Ticker(ticker)
            # `get_earnings_dates` returns a DataFrame with historical + upcoming.
            # Columns typically include "EPS Estimate", "Reported EPS", "Surprise(%)"
            df = tkr.get_earnings_dates(limit=16) if hasattr(tkr, "get_earnings_dates") else None
        except Exception as exc:
            logger.debug("earnings dates fetch failed for {}: {}", ticker, exc)
            df = None

        if df is None or df.empty:
            raise DataNotAvailableError(
                f"no earnings data returned for {ticker}"
            )

        # Normalize index to tz-naive date
        df = df.copy()
        try:
            df.index = pd.to_datetime(df.index).tz_localize(None)
        except Exception:
            df.index = pd.to_datetime(df.index, errors="coerce")

        df = df.sort_index()
        past = df[df.index <= as_of]
        future = df[df.index > as_of]

        last_row = past.iloc[-1] if not past.empty else None
        next_row = future.iloc[0] if not future.empty else None

        def _get(row, key):
            if row is None or key not in row.index:
                return None
            v = row[key]
            if pd.isna(v):
                return None
            try:
                return float(v)
            except Exception:
                return None

        def _iso(ts):
            if ts is None:
                return None
            try:
                return pd.Timestamp(ts).date().isoformat()
            except Exception:
                return None

        next_date = _iso(next_row.name if next_row is not None else None)
        days_to_next: int | None = None
        if next_date:
            days_to_next = (pd.Timestamp(next_date) - as_of).days

        out = {
            "ticker":              ticker,
            "as_of":               as_of_iso,
            "next_earnings_date":  next_date,
            "days_to_next":        days_to_next,
            "last_earnings_date":  _iso(last_row.name if last_row is not None else None),
            "last_eps_actual":     _get(last_row, "Reported EPS"),
            "last_eps_estimate":   _get(last_row, "EPS Estimate"),
            "last_revenue_actual": None,  # yfinance doesn't surface revenue directly here
            "last_surprise_pct":   _get(last_row, "Surprise(%)"),
            "source":              "yfinance",
        }
        return out

    def fetch(self, ticker: str, as_of: date, **kwargs: Any) -> dict:
        return self._cached(ticker.upper(), as_of.isoformat())


register(EarningsCalendarAdapter())
