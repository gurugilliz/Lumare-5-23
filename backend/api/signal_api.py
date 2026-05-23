"""
Lumare Signal API — Standalone signal endpoint
================================================
Exposes the original lumare_engine scoring as an independent API
that any bot or external system can consume.

GET /api/signal/{symbol}?tf=1d
Returns: score, grade, signal, entry/stop/target, full analysis

This is YOUR algo — independent of Blake's bot execution layer.
Blake's bot calls this endpoint to get signals, then decides
whether to trade based on asset profiles.
"""

import asyncio
import os
import sys

from fastapi import APIRouter, Query, HTTPException

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

router = APIRouter(tags=["Signal"])

# Import both engines
try:
    from lumare_engine import analyze as v1_analyze, fetch_data as v1_fetch
    from lumare_engine_v3 import analyze_v3
    from backend.core.unified_engine import analyze_unified
    from backend.core.asset_profiles import get_profile, classify_symbol
    _ENGINES_AVAILABLE = True
except ImportError as e:
    _ENGINES_AVAILABLE = False
    _IMPORT_ERROR = str(e)


def _json_safe(obj):
    """Make numpy types JSON-serializable."""
    import numpy as np
    if isinstance(obj, dict): return {k: _json_safe(v) for k, v in obj.items()}
    if isinstance(obj, list): return [_json_safe(v) for v in obj]
    if isinstance(obj, (np.integer,)): return int(obj)
    if isinstance(obj, (np.floating,)): return float(obj)
    if isinstance(obj, (np.bool_,)): return bool(obj)
    if isinstance(obj, (np.ndarray,)): return obj.tolist()
    return obj


@router.get("/api/signal/batch")
async def get_signals_batch_v2(
    symbols: str = Query(description="Comma-separated symbols: NVDA,SPY,BTC-USD"),
    tf: str = Query(default="1d"),
):
    """
    Batch signal scan — registered BEFORE the /{symbol} route so that
    /api/signal/batch does not get caught by the {symbol} matcher.
    Delegates to the original batch handler below.
    """
    return await get_signals_batch(symbols=symbols, tf=tf)


@router.get("/api/signal/{symbol}")
async def get_signal(
    symbol: str,
    tf: str = Query(default="1d", description="Timeframe: 1d, 1wk, 1h, 4h"),
    engine: str = Query(default="unified", description="Engine: v1, v3, unified"),
):
    """
    Get a trading signal for any symbol.

    This is the standalone signal endpoint — your original algo exposed as an API.
    Any bot, webhook, or external system can call this.

    Returns:
    - signal: STRONG LONG / LONG / WATCH / NO TRADE / SHORT / STRONG SHORT
    - score: 0-100 conviction score
    - grade: A+ to F
    - entry/stop/target: trade levels
    - asset_class: auto-detected (crypto/equity/futures/options)
    - profile: which tuning profile was applied
    - Full analysis breakdown
    """
    if not _ENGINES_AVAILABLE:
        raise HTTPException(status_code=500, detail=f"Engine not available: {_IMPORT_ERROR}")

    loop = asyncio.get_event_loop()

    try:
        if engine == "v1":
            result = await loop.run_in_executor(None, v1_analyze, symbol, tf)
            if result.get("signal") == "ERROR":
                raise HTTPException(status_code=400, detail=result.get("error", "Analysis failed"))
            return {"engine": "v1", "signal": _json_safe(result)}

        elif engine == "v3":
            result = await loop.run_in_executor(None, analyze_v3, symbol, tf)
            if result.get("signal") == "ERROR":
                raise HTTPException(status_code=400, detail=result.get("error", "Analysis failed"))
            return {"engine": "v3", "signal": _json_safe(result)}

        else:  # unified (default)
            result = await loop.run_in_executor(None, analyze_unified, symbol, tf)
            if result.get("signal") == "ERROR":
                raise HTTPException(status_code=400, detail=result.get("error", "Analysis failed"))
            return {"engine": "unified", "signal": _json_safe(result)}

    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.get("/api/signal/batch")
async def get_signals_batch(
    symbols: str = Query(description="Comma-separated symbols: NVDA,SPY,BTC-USD"),
    tf: str = Query(default="1d"),
):
    """
    Batch signal scan — run analysis on multiple symbols at once.
    This is what the bot calls to scan its watchlist.
    """
    if not _ENGINES_AVAILABLE:
        raise HTTPException(status_code=500, detail="Engine not available")

    ticker_list = [s.strip().upper() for s in symbols.split(",") if s.strip()]
    if len(ticker_list) > 20:
        raise HTTPException(status_code=400, detail="Max 20 symbols per batch")

    loop = asyncio.get_event_loop()
    results = {}

    for ticker in ticker_list:
        try:
            result = await loop.run_in_executor(None, analyze_unified, ticker, tf)
            if result.get("signal") != "ERROR":
                results[ticker] = {
                    "signal": result.get("signal"),
                    "score": result.get("score"),
                    "grade": result.get("grade"),
                    "bias": result.get("bias"),
                    "confidence": result.get("confidence"),
                    "entry": result.get("entry"),
                    "stop": result.get("stop"),
                    "target": result.get("target"),
                    "asset_class": result.get("asset_class"),
                    "regime": result.get("regime"),
                    "playbook": result.get("playbook"),
                }
        except Exception as e:
            results[ticker] = {"signal": "ERROR", "error": str(e)}

    # Sort by score descending
    sorted_results = dict(sorted(results.items(), key=lambda x: x[1].get("score", 0) if isinstance(x[1].get("score"), (int, float)) else 0, reverse=True))

    return {
        "count": len(sorted_results),
        "timeframe": tf,
        "signals": sorted_results,
        "actionable": {k: v for k, v in sorted_results.items() if isinstance(v.get("score"), (int, float)) and v["score"] >= 55},
    }
