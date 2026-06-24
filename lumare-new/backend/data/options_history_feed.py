"""
options_history_feed.py — Historical options chain data adapter.

Primary:  Polygon.io Options API (requires Starter plan or above)
Fallback: yfinance current chains only (no true historical IV)

Polygon endpoints used:
  GET /v3/snapshot/options/{underlyingAsset}
  GET /v2/aggs/ticker/{optionsTicker}/range/1/day/{from}/{to}
  GET /v3/reference/options/contracts/{optionsTicker}

Set POLYGON_API_KEY in .env to enable Polygon.
"""

from __future__ import annotations

import os
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional

import httpx
from loguru import logger

_POLYGON_BASE = "https://api.polygon.io"
_TIMEOUT = 15.0


def _polygon_key() -> str | None:
    return os.getenv("POLYGON_API_KEY")


def _polygon_enabled() -> bool:
    return bool(_polygon_key())


# ---------------------------------------------------------------------------
# Polygon helpers
# ---------------------------------------------------------------------------

def _get(path: str, params: dict | None = None) -> dict | None:
    key = _polygon_key()
    if not key:
        return None
    try:
        r = httpx.get(
            f"{_POLYGON_BASE}{path}",
            params={"apiKey": key, **(params or {})},
            timeout=_TIMEOUT,
        )
        if r.status_code == 200:
            return r.json()
        logger.warning("Polygon {} → {}", path, r.status_code)
        return None
    except Exception as exc:
        logger.warning("Polygon request failed: {}", exc)
        return None


def fetch_options_snapshot(symbol: str) -> list[dict]:
    """
    Fetch a full options chain snapshot from Polygon for a given underlying.
    Returns a list of contract dicts with greeks, IV, OI, volume.

    Requires Polygon Starter+ plan.
    Returns [] when Polygon is unavailable.
    """
    if not _polygon_enabled():
        logger.debug("Polygon key not set — skipping options snapshot for {}", symbol)
        return []

    data = _get(f"/v3/snapshot/options/{symbol}", {"limit": 250})
    if not data or "results" not in data:
        return []

    results = []
    for r in data.get("results", []):
        details = r.get("details", {})
        greeks  = r.get("greeks", {})
        day     = r.get("day", {})
        results.append({
            "contract":       r.get("ticker", ""),
            "symbol":         symbol,
            "option_type":    details.get("contract_type", "").lower(),
            "strike":         details.get("strike_price"),
            "expiry":         details.get("expiration_date"),
            "underlying_price": r.get("underlying_asset", {}).get("price"),
            "iv":             r.get("implied_volatility"),
            "delta":          greeks.get("delta"),
            "gamma":          greeks.get("gamma"),
            "theta":          greeks.get("theta"),
            "vega":           greeks.get("vega"),
            "open_interest":  r.get("open_interest"),
            "volume":         day.get("volume"),
            "last_price":     day.get("close") or r.get("last_quote", {}).get("midpoint"),
            "bid":            r.get("last_quote", {}).get("bid"),
            "ask":            r.get("last_quote", {}).get("ask"),
            "source":         "polygon",
        })
    return results


def fetch_contract_ohlcv(
    contract_ticker: str,
    start: str,
    end: str,
) -> list[dict]:
    """
    Fetch daily OHLCV for a specific options contract (e.g. O:AAPL251219C00150000).
    Returns list of {date, open, high, low, close, volume}.

    Requires Polygon Starter+ plan.
    """
    if not _polygon_enabled():
        return []

    data = _get(
        f"/v2/aggs/ticker/{contract_ticker}/range/1/day/{start}/{end}",
        {"adjusted": "true", "sort": "asc", "limit": 365},
    )
    if not data or "results" not in data:
        return []

    return [
        {
            "date":   datetime.fromtimestamp(r["t"] / 1000, tz=timezone.utc).date().isoformat(),
            "open":   r.get("o"),
            "high":   r.get("h"),
            "low":    r.get("l"),
            "close":  r.get("c"),
            "volume": r.get("v"),
        }
        for r in data["results"]
    ]


def fetch_contract_metadata(contract_ticker: str) -> dict | None:
    """Fetch reference data for a specific options contract."""
    if not _polygon_enabled():
        return None
    data = _get(f"/v3/reference/options/contracts/{contract_ticker}")
    if not data or "results" not in data:
        return None
    return data["results"]


def fetch_outcome_price(contract_ticker: str, expiry: str) -> float | None:
    """
    Get the closing price of a contract on its expiry date (for outcome tracking).
    Returns None if data is unavailable.
    """
    if not _polygon_enabled():
        return None
    rows = fetch_contract_ohlcv(contract_ticker, expiry, expiry)
    if rows:
        return rows[0].get("close")
    return None


# ---------------------------------------------------------------------------
# yfinance fallback (current chains only — no historical IV)
# ---------------------------------------------------------------------------

def fetch_current_chain_yf(symbol: str) -> list[dict]:
    """
    Fetch the current options chain via yfinance as a fallback.
    NOTE: yfinance does not provide historical chains — only current state.
    This is useful for forward logging but not for historical backtesting.
    """
    try:
        import yfinance as yf
        ticker = yf.Ticker(symbol)
        expirations = ticker.options
        if not expirations:
            return []

        results = []
        # Only fetch nearest two expirations to keep it fast
        for exp in expirations[:2]:
            chain = ticker.option_chain(exp)
            underlying = ticker.info.get("regularMarketPrice") or ticker.fast_info.get("lastPrice")
            for _, row in chain.calls.iterrows():
                results.append(_yf_row(row, symbol, exp, "call", underlying))
            for _, row in chain.puts.iterrows():
                results.append(_yf_row(row, symbol, exp, "put", underlying))
        return results
    except Exception as exc:
        logger.warning("yfinance chain fetch failed for {}: {}", symbol, exc)
        return []


def _yf_row(row: Any, symbol: str, expiry: str, option_type: str, underlying: float | None) -> dict:
    return {
        "contract":        row.get("contractSymbol", ""),
        "symbol":          symbol,
        "option_type":     option_type,
        "strike":          row.get("strike"),
        "expiry":          expiry,
        "underlying_price": underlying,
        "iv":              row.get("impliedVolatility"),
        "delta":           None,
        "open_interest":   row.get("openInterest"),
        "volume":          row.get("volume"),
        "last_price":      row.get("lastPrice"),
        "bid":             row.get("bid"),
        "ask":             row.get("ask"),
        "source":          "yfinance",
    }


# ---------------------------------------------------------------------------
# Public interface
# ---------------------------------------------------------------------------

def fetch_chain(symbol: str) -> list[dict]:
    """
    Fetch options chain — Polygon if available, else yfinance fallback.
    """
    if _polygon_enabled():
        data = fetch_options_snapshot(symbol)
        if data:
            return data
    return fetch_current_chain_yf(symbol)


def polygon_available() -> bool:
    return _polygon_enabled()
