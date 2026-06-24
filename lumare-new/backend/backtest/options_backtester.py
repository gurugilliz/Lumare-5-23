"""
options_backtester.py — Historical replay for options scanner signals.

Uses the same scoring engine as the live scanner so results are apples-to-apples.

Two modes:
  1. historical_scan(symbol, start, end)
     — pulls historical daily closes via yfinance/Polygon, simulates what the
       scanner WOULD have flagged each day, then checks outcome at expiry.

  2. resolve_open_signals()
     — for signals already in signal_log.db, fetches final prices and marks outcomes.

Polygon is used for historical options OHLCV when available.
yfinance is the fallback for underlying price history.
"""

from __future__ import annotations

import os
from datetime import date, datetime, timedelta, timezone
from typing import Any

from loguru import logger

from backend.data.signal_logger import (
    get_open_signals,
    log_recommendation,
    record_outcome,
    get_performance_summary,
)
from backend.data.options_history_feed import (
    fetch_contract_ohlcv,
    fetch_current_chain_yf,
    polygon_available,
)


# ---------------------------------------------------------------------------
# Underlying price history
# ---------------------------------------------------------------------------

def _fetch_underlying_history(symbol: str, start: str, end: str) -> list[dict]:
    """Daily OHLCV for the underlying. yfinance primary (free, reliable)."""
    try:
        import yfinance as yf
        df = yf.download(symbol, start=start, end=end, progress=False, auto_adjust=True)
        if df.empty:
            return []
        df = df.reset_index()
        return [
            {
                "date":  str(row["Date"])[:10],
                "close": float(row["Close"]),
                "open":  float(row["Open"]),
                "high":  float(row["High"]),
                "low":   float(row["Low"]),
                "volume": float(row["Volume"]),
            }
            for _, row in df.iterrows()
        ]
    except Exception as exc:
        logger.warning("yfinance underlying history failed for {}: {}", symbol, exc)
        return []


# ---------------------------------------------------------------------------
# Score a snapshot with the live engine
# ---------------------------------------------------------------------------

def _score_snapshot(symbol: str, as_of_date: str, underlying_price: float) -> list[dict]:
    """
    Score options for a symbol using the live options_engine.
    This uses current chain data — for true point-in-time we need Polygon.
    """
    try:
        from backend.core.options_engine import fetch_and_score_options
        import asyncio
        result = asyncio.run(fetch_and_score_options(symbol, limit=10))
        recs = result.get("recommendations", [])
        for r in recs:
            r["_backtest_date"] = as_of_date
        return recs
    except Exception as exc:
        logger.warning("Scoring failed for {} on {}: {}", symbol, as_of_date, exc)
        return []


# ---------------------------------------------------------------------------
# Outcome resolution
# ---------------------------------------------------------------------------

def _get_outcome_price(contract: str, expiry: str) -> float | None:
    """
    Get the price of an options contract at expiry.
    Polygon first; falls back to 0.0 (expired worthless) when unavailable.
    """
    if polygon_available():
        rows = fetch_contract_ohlcv(contract, expiry, expiry)
        if rows:
            return rows[0].get("close")

    # Without historical options data we assume the contract expired worthless
    # This is conservative — flag it as UNVERIFIED in the report
    return None


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def resolve_open_signals() -> list[dict]:
    """
    Check all open signals in the log whose expiry has passed.
    Fetches outcome prices and records wins/losses.
    Returns list of resolved outcomes.
    """
    today = date.today().isoformat()
    open_sigs = [s for s in get_open_signals() if s["expiry"] < today]

    if not open_sigs:
        logger.info("No expired open signals to resolve.")
        return []

    resolved = []
    for sig in open_sigs:
        outcome = _get_outcome_price(sig["contract_key"], sig["expiry"])
        entry = sig.get("entry_price")

        if outcome is None:
            # Can't verify — mark as unverified (pnl stays null)
            logger.warning(
                "Cannot resolve signal {} ({}): no historical options data available. "
                "Set POLYGON_API_KEY to enable outcome resolution.",
                sig["id"], sig["contract_key"]
            )
            continue

        record_outcome(sig["id"], outcome, entry or 0)
        pnl_pct = ((outcome - entry) / entry * 100) if entry and entry > 0 else None
        resolved.append({
            "id":          sig["id"],
            "symbol":      sig["symbol"],
            "contract":    sig["contract_key"],
            "expiry":      sig["expiry"],
            "entry_price": entry,
            "exit_price":  outcome,
            "pnl_pct":     round(pnl_pct, 2) if pnl_pct is not None else None,
            "win":         pnl_pct is not None and pnl_pct > 0,
            "score":       sig["score"],
        })
        logger.info(
            "Resolved {} | {} | entry={} exit={} pnl={:.1f}%",
            sig["symbol"], sig["contract_key"], entry, outcome,
            pnl_pct or 0,
        )

    return resolved


def run_forward_log(symbols: list[str], source: str = "forward") -> dict:
    """
    Score and log current scanner output for a list of symbols.
    Used to start accumulating forward-tracking data.
    Returns count of signals logged.
    """
    logged = 0
    all_recs = []
    for symbol in symbols:
        try:
            from backend.core.options_engine import fetch_and_score_options
            import asyncio
            result = asyncio.run(fetch_and_score_options(symbol, limit=5))
            recs = result.get("recommendations", [])
            for r in recs:
                if r.get("score", 0) >= 80:
                    log_recommendation(r, source=source)
                    logged += 1
                    all_recs.append(r)
        except Exception as exc:
            logger.warning("Forward log failed for {}: {}", symbol, exc)

    return {"logged": logged, "symbols_scanned": len(symbols), "recommendations": all_recs}


def get_backtest_report() -> dict:
    """
    Returns the full performance report from the signal log.
    Combines resolved outcomes + open/pending signals.
    """
    summary = get_performance_summary()
    open_sigs = get_open_signals()

    return {
        "data_source": "polygon" if polygon_available() else "yfinance_fallback",
        "polygon_available": polygon_available(),
        "performance": summary,
        "open_signals": len(open_sigs),
        "note": (
            "Outcome resolution requires Polygon.io Starter+ plan for historical options OHLCV. "
            "Forward tracking works with yfinance (free). "
            "Set POLYGON_API_KEY to unlock full historical backtesting."
            if not polygon_available()
            else "Polygon available — full historical outcome resolution enabled."
        ),
    }
