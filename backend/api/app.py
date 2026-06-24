"""
Lumare API — FastAPI application.

Provides REST endpoints for the frontend to consume market data,
scoring signals, portfolio state, backtest results, and alpha feeds.
"""

import asyncio
import json
import os
import sys
import traceback
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

# Force UTF-8 on stdout/stderr BEFORE importing any engine. On Windows the
# default console codec is cp1252 which cannot encode the unicode characters
# (→, —) used in v3/V1 engine print statements, causing 500 errors from
# /api/scoring/compute and /api/signal/* endpoints.
for _stream in ("stdout", "stderr"):
    _s = getattr(sys, _stream, None)
    if _s is not None and hasattr(_s, "reconfigure"):
        try:
            _s.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

import numpy as np
import pandas as pd
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query, Depends, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from loguru import logger
from pydantic import BaseModel

# Load .env from project root
_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
load_dotenv(os.path.join(_ROOT, ".env"), override=True)
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

# Import lumare_engine for Intel scoring
try:
    from lumare_engine import analyze as _le_analyze, fetch_data as _le_fetch
    from lumare_engine_v3 import analyze_v3 as _le_analyze_v3
    from backend.core.unified_engine import analyze_unified as _le_analyze_unified
    _LUMARE_ENGINE_AVAILABLE = True
except ImportError:
    _LUMARE_ENGINE_AVAILABLE = False
    logger.warning("lumare_engine not available — Intel scoring endpoints will return errors")

from backend.api.schemas import (
    BacktestRequest,
    BacktestResultSummary,
    BacktestResultsResponse,
    BacktestRunResponse,
    CandleData,
    CandlesResponse,
    CongressionalTrade,
    CongressionalTradesResponse,
    EngineStatus,
    ErrorResponse,
    FloatProfileResponse,
    FloatSummaryResponse,
    SqueezeCandidate,
    SqueezeCandidatesResponse,
    HealthResponse,
    InsiderTransaction,
    InsiderTransactionsResponse,
    MacroIndicator,
    MacroSnapshotResponse,
    PortfolioSummaryResponse,
    PositionData,
    PriceData,
    PricesResponse,
    RegimeResponse,
    RiskDashboardResponse,
    RiskMetric,
    StressTestResult,
    SignalScore,
    SignalScoreResponse,
    TradeRecord,
    TradesResponse,
)
from backend.api.websocket import ws_manager

# ─── Engine Singleton ────────────────────────────────────

_engine = None
_last_backtest_result = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Initialize the LumareEngine on startup and start WebSocket streaming."""
    global _engine
    try:
        from backend.main import LumareEngine
        _engine = LumareEngine()
        logger.info("Lumare API started — engine initialized")

        # Start WebSocket price streaming in the background
        asyncio.create_task(ws_manager.start_price_stream(_engine))

        # Start scanner cron (disabled by default — opt-in via config)
        try:
            from backend.scheduler import start_scanner_cron
            start_scanner_cron()
        except Exception as exc:
            logger.warning("scanner_cron startup skipped: %s", exc)

        # Phase 3 — start agent cron (disabled by default, master switch
        # + per-schedule toggles all opt-in).
        try:
            from backend.scheduler import start_agent_cron
            start_agent_cron()
        except Exception as exc:
            logger.warning("agent_cron startup skipped: %s", exc)

        # Options daily pick-log + P&L resolver (disabled by default — opt-in
        # via config/options_cron.json).
        try:
            from backend.scheduler import start_options_cron
            start_options_cron()
        except Exception as exc:
            logger.warning("options_cron startup skipped: %s", exc)
    except Exception as exc:
        logger.error(f"Failed to initialize LumareEngine: {exc}")
        _engine = None
    yield
    ws_manager.stop()
    try:
        from backend.scheduler import stop_scanner_cron
        await stop_scanner_cron()
    except Exception:
        pass
    try:
        from backend.scheduler import stop_agent_cron
        await stop_agent_cron()
    except Exception:
        pass
    try:
        from backend.scheduler import stop_options_cron
        await stop_options_cron()
    except Exception:
        pass
    logger.info("Lumare API shutting down")


app = FastAPI(
    title="Lumare Capital Intelligence API",
    description="REST API for the Lumare Macro Intelligence Engine",
    version="0.1.0",
    lifespan=lifespan,
)

# ─── Signal API Router ────────────────────────────────────
try:
    from backend.api.signal_api import router as signal_router
    app.include_router(signal_router)
except ImportError:
    pass

# ─── Scanner API Router ───────────────────────────────────
# Separate module at backend/scanner/ — rule-based pattern catalog. The import
# also triggers detector registration side-effects so the catalog populates.
try:
    from backend.scanner.api.routes import router as scanner_router
    app.include_router(scanner_router)
except Exception as _scanner_import_exc:  # noqa: BLE001 — surface any import error
    logger.warning("scanner router failed to import: {}", _scanner_import_exc)

# ─── CORS ────────────────────────────────────────────────

app.add_middleware(
    CORSMiddleware,
    # Any localhost origin (any port) so dev servers on alt ports work too.
    # allow_origin_regex cannot be combined with credentials=True + wildcard,
    # but a regex over any localhost port is safe here.
    allow_origin_regex=r"http://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ─── Dependencies ────────────────────────────────────────

def get_engine():
    """Dependency that provides the LumareEngine instance."""
    if _engine is None:
        raise HTTPException(
            status_code=503,
            detail="Engine not initialized. The server is starting up or encountered an error.",
        )
    return _engine


# ─── Error Handler ───────────────────────────────────────

@app.exception_handler(Exception)
async def global_exception_handler(request, exc):
    logger.error(f"Unhandled error: {exc}\n{traceback.format_exc()}")
    return JSONResponse(
        status_code=500,
        content=ErrorResponse(
            error="Internal server error",
            detail=str(exc),
            status_code=500,
        ).model_dump(),
    )


# ─── Health ──────────────────────────────────────────────

@app.get("/api/health", response_model=HealthResponse, tags=["System"])
async def health_check():
    return HealthResponse(
        status="ok" if _engine is not None else "degraded",
        timestamp=datetime.now(timezone.utc).isoformat(),
    )


@app.get("/api/health/data", tags=["System"])
async def data_health():
    """
    Depth #4 — per-source freshness snapshot.

    Lists every data source the app knows about with its last successful
    fetch timestamp, age, and staleness status. Backs the freshness
    badges rendered in the frontend ("WS live · 3s", "yfinance 1m · stale").

    Sources reported:
      - ``websocket.prices`` — age of the most recent WS broadcast
      - ``storage.sqlite``   — last recorded SQLite write (if the engine exposes it)
      - ``yfinance:daily``   — cached-fetch timestamps from the OHLCV adapter
    """
    from backend.data.provenance import (
        DataKind, STALENESS_THRESHOLD_SECONDS, wrap,
    )
    now = datetime.now(timezone.utc)

    sources: list[dict[str, Any]] = []

    # 1. WebSocket broadcast age
    try:
        from backend.api.websocket import ws_manager
        last_broadcast_iso = getattr(ws_manager, "_last_broadcast_at", None)
    except Exception:
        last_broadcast_iso = None
    if last_broadcast_iso:
        try:
            last_dt = datetime.fromisoformat(str(last_broadcast_iso).replace("Z", "+00:00"))
            if last_dt.tzinfo is None:
                last_dt = last_dt.replace(tzinfo=timezone.utc)
            env = wrap(None, source="websocket.prices",
                       kind=DataKind.INTRADAY_PRICE, fetched_at=last_dt)
            sources.append({
                "name":        "websocket.prices",
                "fetched_at":  last_dt.isoformat(),
                "age_seconds": round(env.age_seconds(now), 1),
                "is_stale":    env.is_stale(now),
                "threshold_s": STALENESS_THRESHOLD_SECONDS[DataKind.INTRADAY_PRICE],
            })
        except Exception as exc:
            logger.debug("ws broadcast age calc failed: %s", exc)
    else:
        sources.append({
            "name":        "websocket.prices",
            "fetched_at":  None,
            "age_seconds": None,
            "is_stale":    True,
            "threshold_s": STALENESS_THRESHOLD_SECONDS[DataKind.INTRADAY_PRICE],
            "note":        "no broadcast yet (stream may not be running)",
        })

    # 2. SQLite — last stored trade or snapshot
    if _engine is not None and getattr(_engine, "storage", None) is not None:
        try:
            with _engine.storage._connection() as conn:   # type: ignore[attr-defined]
                row = conn.execute(
                    "SELECT MAX(inserted_at) FROM trades"
                ).fetchone()
            last_trade = row[0] if row and row[0] else None
        except Exception:
            last_trade = None
        if last_trade:
            try:
                last_dt = datetime.fromisoformat(str(last_trade).replace("Z", "+00:00"))
                if last_dt.tzinfo is None:
                    last_dt = last_dt.replace(tzinfo=timezone.utc)
                env = wrap(None, source="storage.sqlite",
                           kind=DataKind.DEFAULT, fetched_at=last_dt)
                sources.append({
                    "name":        "storage.sqlite.trades",
                    "fetched_at":  last_dt.isoformat(),
                    "age_seconds": round(env.age_seconds(now), 1),
                    "is_stale":    False,     # not applicable to a log table
                    "threshold_s": None,
                    "note":        "last trade insert; informational only",
                })
            except Exception:
                pass

    # 3. Engine boot timestamp (proxy for how long the service has been up)
    boot = getattr(_engine, "_booted_at", None)
    if boot is not None:
        try:
            if isinstance(boot, str):
                boot_dt = datetime.fromisoformat(boot.replace("Z", "+00:00"))
            else:
                boot_dt = boot
            if boot_dt.tzinfo is None:
                boot_dt = boot_dt.replace(tzinfo=timezone.utc)
            sources.append({
                "name":        "engine",
                "fetched_at":  boot_dt.isoformat(),
                "age_seconds": round((now - boot_dt).total_seconds(), 1),
                "is_stale":    False,
                "threshold_s": None,
                "note":        "service uptime",
            })
        except Exception:
            pass

    any_stale = any(s.get("is_stale") for s in sources)
    return {
        "status":    ("degraded" if any_stale else "ok"),
        "timestamp": now.isoformat(),
        "sources":   sources,
    }


# ═══════════════════════════════════════════════════════════
# Market Data
# ═══════════════════════════════════════════════════════════

@app.get("/api/markets/prices", response_model=PricesResponse, tags=["Markets"])
async def get_prices(engine=Depends(get_engine)):
    """Get latest prices for all watched symbols."""
    symbols = (
        engine.settings.instruments.crypto_pairs
        + engine.settings.instruments.equity_symbols
    )
    prices = []

    for symbol in symbols:
        try:
            ticker = await engine.crypto_feed.get_ticker(symbol)
            prices.append(PriceData(
                symbol=symbol,
                price=float(ticker.get("last", 0)),
                change_24h=float(ticker.get("percentage", 0)) if ticker.get("percentage") else None,
                volume_24h=float(ticker.get("quoteVolume", 0)) if ticker.get("quoteVolume") else None,
                high_24h=float(ticker.get("high", 0)) if ticker.get("high") else None,
                low_24h=float(ticker.get("low", 0)) if ticker.get("low") else None,
                timestamp=datetime.now(timezone.utc).isoformat(),
            ))
        except Exception as exc:
            logger.warning(f"Failed to fetch price for {symbol}: {exc}")
            prices.append(PriceData(
                symbol=symbol,
                price=0.0,
                timestamp=datetime.now(timezone.utc).isoformat(),
            ))

    return PricesResponse(
        prices=prices,
        timestamp=datetime.now(timezone.utc).isoformat(),
    )


@app.get("/api/markets/candles/{symbol}", response_model=CandlesResponse, tags=["Markets"])
async def get_candles(
    symbol: str,
    timeframe: str = Query(default="1H", description="Candle timeframe: 1M, 5M, 15M, 1H, 4H, 1D"),
    start: Optional[str] = Query(default=None, description="Start time ISO-8601"),
    end: Optional[str] = Query(default=None, description="End time ISO-8601"),
    limit: int = Query(default=200, ge=1, le=2000, description="Max candles to return"),
    engine=Depends(get_engine),
):
    """Get OHLCV candle data for a symbol."""
    now = datetime.now(timezone.utc)
    # Anti-lookahead hook — if an eval run is active, clip the query window
    # to the eval's as-of date. Without this, agents running in a historical
    # replay would peek at future bars via this endpoint and evals would lie.
    try:
        from backend.evals.context import eval_as_of as _eval_as_of
        as_of_dt = _eval_as_of()
    except Exception:
        as_of_dt = None
    if as_of_dt is not None:
        clipped = as_of_dt.isoformat()
        if not end or end > clipped:
            end = clipped
    if not end:
        end = now.isoformat()
    if not start:
        # Default: last 200 bars based on timeframe
        tf_minutes = engine.settings.timeframes.timeframe_minutes.get(timeframe, 60)
        start = (now - timedelta(minutes=tf_minutes * limit)).isoformat()

    try:
        df = engine.storage.get_candles(symbol, timeframe, start, end)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to retrieve candles: {exc}")

    # Storage empty — fall back to yfinance so charts work without a populated DB.
    if df is None or df.empty:
        try:
            import yfinance as _yfmod
            _tf_to_interval = {
                "1M": "1m", "5M": "5m", "15M": "15m", "30M": "30m",
                "1H": "1h", "4H": "1h", "1D": "1d", "1W": "1wk",
            }
            interval = _tf_to_interval.get(timeframe.upper(), "1d")
            period = "7d" if interval in ("1m", "5m", "15m", "30m") else (
                "60d" if interval == "1h" else "2y"
            )
            yf_sym = _yf(symbol)  # the _yf() helper defined earlier in this file
            yf_df = _yfmod.Ticker(yf_sym).history(period=period, interval=interval, auto_adjust=True)
            if yf_df is not None and not yf_df.empty:
                yf_df = yf_df.rename(columns=str.lower)
                yf_df = yf_df.tail(limit).reset_index()
                ts_col = "Date" if "Date" in yf_df.columns else (
                    "Datetime" if "Datetime" in yf_df.columns else yf_df.columns[0]
                )
                candles = [
                    CandleData(
                        timestamp=str(row[ts_col]),
                        open=float(row["open"]), high=float(row["high"]),
                        low=float(row["low"]), close=float(row["close"]),
                        volume=float(row.get("volume") or 0),
                        trade_count=None, vwap=None,
                    )
                    for _, row in yf_df.iterrows()
                ]
                return CandlesResponse(symbol=symbol, timeframe=timeframe,
                                       candles=candles, count=len(candles))
        except Exception as exc:
            logger.warning("yfinance candle fallback failed for %s: %s", symbol, exc)
        return CandlesResponse(symbol=symbol, timeframe=timeframe, candles=[], count=0)

    # Limit rows
    df = df.tail(limit)

    candles = [
        CandleData(
            timestamp=str(row.get("timestamp", row.name if hasattr(row, "name") else "")),
            open=float(row["open"]),
            high=float(row["high"]),
            low=float(row["low"]),
            close=float(row["close"]),
            volume=float(row["volume"]),
            trade_count=int(row["trade_count"]) if pd.notna(row.get("trade_count")) else None,
            vwap=float(row["vwap"]) if pd.notna(row.get("vwap")) else None,
        )
        for _, row in df.iterrows()
    ]

    return CandlesResponse(
        symbol=symbol,
        timeframe=timeframe,
        candles=candles,
        count=len(candles),
    )


# ═══════════════════════════════════════════════════════════
# Scoring
# ═══════════════════════════════════════════════════════════

@app.get("/api/scoring/calibration", tags=["Scoring"])
async def get_scoring_calibration():
    """
    Expose the measured edge-per-quantile artifact so the frontend can show
    *empirical* hit rates alongside raw scores (ends false-precision display).

    Reads data/labeled/calibration_report.json. Cached per-process on first read.
    """
    import json as _json
    from functools import lru_cache as _lru

    cal_path = os.path.join(_ROOT, "data", "labeled", "calibration_report.json")

    @_lru(maxsize=1)
    def _load() -> Optional[dict]:
        try:
            with open(cal_path, "r", encoding="utf-8") as f:
                return _json.load(f)
        except FileNotFoundError:
            return None
        except (_json.JSONDecodeError, OSError) as e:
            logger.warning("Failed to load calibration report: %s", e)
            return None

    report = _load()
    if report is None:
        return {
            "available": False,
            "reason": "calibration_report.json not found — run scripts/score_labeled_dataset.py",
        }

    # Slim response: strip bulky fixed-value bands, keep quantile bands + distribution.
    # Frontend looks up edge by score → quantile band.
    per_label = {}
    for label, data in report.get("per_label", {}).items():
        per_label[label] = {
            "n": data.get("n"),
            "base_rate": data.get("base_rate"),
            "brier_score": data.get("brier_score"),
            "score_distribution": data.get("score_distribution"),
            "bands_by_quantile": data.get("bands_by_quantile", []),
        }

    return {
        "available": True,
        "generated_at": report.get("generated_at"),
        "tickers": report.get("tickers"),
        "total_rows": report.get("total_rows"),
        "scored_rows": report.get("scored_rows"),
        "per_label": per_label,
    }


@app.get("/api/scoring/latest/{symbol}", response_model=SignalScoreResponse, tags=["Scoring"])
async def get_latest_signal(symbol: str, engine=Depends(get_engine)):
    """Get the most recent signal score for a symbol."""
    try:
        logs = engine.storage.get_signal_logs(
            symbol=symbol,
            start=(datetime.now(timezone.utc) - timedelta(days=7)).isoformat(),
            end=datetime.now(timezone.utc).isoformat(),
            limit=1,
        )
    except Exception:
        logs = []

    if not logs:
        return SignalScoreResponse(
            signal=None,
            message=f"No recent signal data for {symbol}",
        )

    latest = logs[0]
    return SignalScoreResponse(
        signal=SignalScore(
            symbol=symbol,
            timestamp=latest.get("timestamp"),
            composite_score=float(latest.get("composite_score", 0)),
            trend_score=_safe_float(latest.get("trend_score")),
            momentum_score=_safe_float(latest.get("momentum_score")),
            structure_score=_safe_float(latest.get("structure_score")),
            flow_score=_safe_float(latest.get("flow_score")),
            macro_score=_safe_float(latest.get("macro_score")),
            direction=latest.get("direction"),
            regime=latest.get("regime"),
            action_taken=latest.get("action_taken"),
        ),
    )


@app.get("/api/scoring/regime", response_model=RegimeResponse, tags=["Scoring"])
async def get_current_regime(
    symbol: str = Query(default="SPY", description="Symbol to check regime for"),
    engine=Depends(get_engine),
):
    """Get the current market regime classification."""
    regime_data = engine.storage.get_latest_regime(symbol)

    # Storage empty — compute a live regime via v3 so the endpoint returns
    # something meaningful instead of null regime / BTCUSDT default.
    if not regime_data:
        try:
            import yfinance as _yfmod
            from lumare_engine_v3 import classify_regime as _v3_regime
            yf_sym = _yf(symbol)
            df = _yfmod.Ticker(yf_sym).history(period="2y", interval="1d", auto_adjust=True)
            if df is not None and not df.empty:
                df.columns = [c.lower() for c in df.columns]
                r = _v3_regime(df)
                return RegimeResponse(
                    symbol=symbol,
                    regime=f"{r.trend}|{r.volatility}|{r.structure}",
                    previous_regime=None,
                    trigger_reason=f"live v3 classify (strength={r.strength:.2f})",
                    timestamp=datetime.now(timezone.utc).isoformat(),
                )
        except Exception:
            pass
        return RegimeResponse(
            symbol=symbol,
            regime=None,
            timestamp=datetime.now(timezone.utc).isoformat(),
        )

    return RegimeResponse(
        symbol=symbol,
        regime=regime_data.get("new_regime"),
        previous_regime=regime_data.get("previous_regime"),
        trigger_reason=regime_data.get("trigger_reason"),
        adx_value=_safe_float(regime_data.get("adx_value")),
        atr_percentile=_safe_float(regime_data.get("atr_percentile")),
        timestamp=regime_data.get("timestamp"),
    )


# ═══════════════════════════════════════════════════════════
# Portfolio
# ═══════════════════════════════════════════════════════════

@app.get("/api/portfolio/summary", response_model=PortfolioSummaryResponse, tags=["Portfolio"])
async def get_portfolio_summary(engine=Depends(get_engine)):
    """Get current portfolio summary: equity, positions, P&L."""
    snapshot = engine.storage.get_latest_portfolio_snapshot()

    if not snapshot:
        return PortfolioSummaryResponse(
            timestamp=datetime.now(timezone.utc).isoformat(),
        )

    # Parse positions from the snapshot
    positions_raw = snapshot.get("positions_json", [])
    positions = []
    if isinstance(positions_raw, list):
        for p in positions_raw:
            positions.append(PositionData(
                symbol=p.get("symbol", ""),
                direction=p.get("direction"),
                entry_price=_safe_float(p.get("entry_price")),
                current_price=_safe_float(p.get("current_price")),
                quantity=_safe_float(p.get("quantity") or p.get("position_size")),
                unrealized_pnl=_safe_float(p.get("unrealized_pnl")),
                stop_loss=_safe_float(p.get("stop_loss") or p.get("stop_price")),
                take_profit=_safe_float(p.get("take_profit")),
            ))

    return PortfolioSummaryResponse(
        total_equity=_safe_float(snapshot.get("total_equity")),
        cash=_safe_float(snapshot.get("cash")),
        unrealized_pnl=_safe_float(snapshot.get("unrealized_pnl")),
        realized_pnl=_safe_float(snapshot.get("realized_pnl")),
        total_pnl=_safe_float(
            (snapshot.get("unrealized_pnl") or 0) + (snapshot.get("realized_pnl") or 0)
        ),
        portfolio_heat=_safe_float(snapshot.get("portfolio_heat")),
        open_positions=int(snapshot.get("open_positions", 0)),
        drawdown_pct=_safe_float(snapshot.get("drawdown_pct")),
        peak_equity=_safe_float(snapshot.get("peak_equity")),
        positions=positions,
        timestamp=snapshot.get("timestamp"),
    )


@app.get("/api/portfolio/trades", response_model=TradesResponse, tags=["Portfolio"])
async def get_trade_history(
    days: int = Query(default=30, ge=1, le=365, description="Lookback days"),
    symbol: Optional[str] = Query(default=None, description="Filter by symbol"),
    status: Optional[str] = Query(default=None, description="Filter by status: OPEN, CLOSED, CANCELLED"),
    engine=Depends(get_engine),
):
    """Get trade history."""
    now = datetime.now(timezone.utc)
    start = (now - timedelta(days=days)).isoformat()
    end = now.isoformat()

    try:
        raw_trades = engine.storage.get_trades(start, end, symbol=symbol, status=status)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to retrieve trades: {exc}")

    trades = [
        TradeRecord(
            trade_id=t.get("trade_id"),
            symbol=t.get("symbol", ""),
            side=t.get("side"),
            entry_time=t.get("entry_time"),
            exit_time=t.get("exit_time"),
            entry_price=_safe_float(t.get("entry_price")),
            exit_price=_safe_float(t.get("exit_price")),
            quantity=_safe_float(t.get("quantity")),
            leverage=_safe_float(t.get("leverage")),
            pnl=_safe_float(t.get("pnl")),
            pnl_pct=_safe_float(t.get("pnl_pct")),
            r_multiple=_safe_float(t.get("r_multiple")),
            fees=_safe_float(t.get("fees")),
            status=t.get("status"),
            signal_score=int(t["signal_score"]) if t.get("signal_score") is not None else None,
            regime=t.get("regime"),
        )
        for t in raw_trades
    ]

    return TradesResponse(trades=trades, count=len(trades))


@app.get("/api/portfolio/metrics", tags=["Portfolio"])
async def get_portfolio_metrics(
    days: int = Query(default=90, ge=7, le=730, description="Lookback days"),
    engine=Depends(get_engine),
):
    """
    Compute real performance metrics from closed-trade history.

    Returns Sharpe ratio, max drawdown, profit factor, win/loss averages, etc.
    All values may be null if there are insufficient closed trades to compute.
    """
    import math

    now = datetime.now(timezone.utc)
    start = (now - timedelta(days=days)).isoformat()
    end = now.isoformat()

    try:
        raw_trades = engine.storage.get_trades(start, end, status="CLOSED")
    except Exception as exc:
        logger.warning(f"portfolio/metrics: failed to load trades: {exc}")
        raw_trades = []

    pnls = [_safe_float(t.get("pnl")) for t in raw_trades if t.get("pnl") is not None]
    pnls = [p for p in pnls if p is not None and math.isfinite(p)]

    winners = [p for p in pnls if p > 0]
    losers = [p for p in pnls if p < 0]

    avg_win = (sum(winners) / len(winners)) if winners else None
    avg_loss = (sum(losers) / len(losers)) if losers else None
    best_trade = max(pnls) if pnls else None
    worst_trade = min(pnls) if pnls else None

    profit_factor = None
    if losers and winners:
        gross_loss = abs(sum(losers))
        if gross_loss > 0:
            profit_factor = round(sum(winners) / gross_loss, 3)

    # Sharpe (per-trade) — need >=20 trades for it to mean anything
    sharpe = None
    if len(pnls) >= 20:
        mean = sum(pnls) / len(pnls)
        variance = sum((p - mean) ** 2 for p in pnls) / (len(pnls) - 1)
        std = math.sqrt(variance)
        if std > 0:
            # Annualize roughly: assume avg 1 trade/day → sqrt(252)
            sharpe = round((mean / std) * math.sqrt(252), 3)

    # Max drawdown from cumulative equity curve
    max_drawdown = None
    if pnls:
        peak = 0.0
        cum = 0.0
        worst_dd = 0.0
        for p in pnls:
            cum += p
            if cum > peak:
                peak = cum
            dd = cum - peak
            if dd < worst_dd:
                worst_dd = dd
        # Express as % of peak equity (or initial capital if peak==0)
        denom = peak if peak > 0 else 100_000.0  # backtest default capital
        max_drawdown = round((worst_dd / denom) * 100, 2)

    # Portfolio beta / VaR / heat — pull from latest snapshot if present
    snapshot = engine.storage.get_latest_portfolio_snapshot() or {}
    portfolio_heat = _safe_float(snapshot.get("portfolio_heat"))

    return {
        "sharpe": sharpe,
        "max_drawdown": max_drawdown,
        "profit_factor": profit_factor,
        "avg_win": round(avg_win, 2) if avg_win is not None else None,
        "avg_loss": round(avg_loss, 2) if avg_loss is not None else None,
        "best_trade": round(best_trade, 2) if best_trade is not None else None,
        "worst_trade": round(worst_trade, 2) if worst_trade is not None else None,
        "beta": None,  # requires benchmark returns; deferred
        "var_99": None,  # requires return series; deferred
        "portfolio_heat": portfolio_heat,
        "sample_size": len(pnls),
        "lookback_days": days,
    }


# ═══════════════════════════════════════════════════════════
# Backtest
# ═══════════════════════════════════════════════════════════

@app.post("/api/backtest/run", response_model=BacktestRunResponse, tags=["Backtest"])
async def run_backtest(req: BacktestRequest, engine=Depends(get_engine)):
    """Trigger a backtest with the given parameters."""
    global _last_backtest_result

    try:
        result = engine.run_backtest(
            symbol=req.symbol,
            start_date=req.start_date,
            end_date=req.end_date,
            initial_capital=req.initial_capital,
        )

        # Extract metrics from result (result structure varies)
        summary = _extract_backtest_summary(result, req)
        _last_backtest_result = summary

        return BacktestRunResponse(
            message=f"Backtest completed for {req.symbol}",
            result=summary,
        )

    except Exception as exc:
        logger.error(f"Backtest failed: {exc}\n{traceback.format_exc()}")
        return BacktestRunResponse(
            message="Backtest failed",
            error=str(exc),
        )


@app.get("/api/backtest/results", response_model=BacktestResultsResponse, tags=["Backtest"])
async def get_backtest_results():
    """Get the latest backtest results."""
    if _last_backtest_result is None:
        return BacktestResultsResponse(
            results=None,
            message="No backtest results available. Run a backtest first.",
        )
    return BacktestResultsResponse(results=_last_backtest_result)


# ═══════════════════════════════════════════════════════════
# Alpha
# ═══════════════════════════════════════════════════════════

@app.get(
    "/api/alpha/congressional",
    response_model=CongressionalTradesResponse,
    tags=["Alpha"],
)
async def get_congressional_trades(
    days: int = Query(default=30, ge=1, le=365, description="Lookback days"),
    engine=Depends(get_engine),
):
    """Get recent congressional trading activity."""
    try:
        df = await engine.aggregator.congressional_feed.get_recent_trades(days=days)
    except Exception as exc:
        logger.error(f"Congressional trades fetch failed: {exc}")
        return CongressionalTradesResponse(trades=[], count=0)

    if df is None or df.empty:
        return CongressionalTradesResponse(trades=[], count=0)

    trades = []
    for _, row in df.iterrows():
        trades.append(CongressionalTrade(
            politician=str(row.get("politician", "")) if pd.notna(row.get("politician")) else None,
            ticker=str(row.get("ticker", "")) if pd.notna(row.get("ticker")) else None,
            type=str(row.get("type", "")) if pd.notna(row.get("type")) else None,
            date=str(row.get("date", "")) if pd.notna(row.get("date")) else None,
            amount_range=str(row.get("amount_range", "")) if pd.notna(row.get("amount_range")) else None,
        ))

    return CongressionalTradesResponse(trades=trades, count=len(trades))


@app.get(
    "/api/alpha/insider",
    response_model=InsiderTransactionsResponse,
    tags=["Alpha"],
)
async def get_insider_transactions(
    days: int = Query(default=30, ge=1, le=365, description="Lookback days"),
    engine=Depends(get_engine),
):
    """Get recent insider Form 4 filings."""
    try:
        df = await engine.aggregator.insider_feed.get_recent_filings(days=days)
    except Exception as exc:
        logger.error(f"Insider filings fetch failed: {exc}")
        return InsiderTransactionsResponse(transactions=[], count=0)

    if df is None or df.empty:
        return InsiderTransactionsResponse(transactions=[], count=0)

    txns = []
    for _, row in df.iterrows():
        txns.append(InsiderTransaction(
            insider=str(row.get("insider", "")) if pd.notna(row.get("insider")) else None,
            ticker=str(row.get("ticker", "")) if pd.notna(row.get("ticker")) else None,
            transaction_type=str(row.get("transaction_type", "")) if pd.notna(row.get("transaction_type")) else None,
            shares=_safe_float(row.get("shares")),
            price=_safe_float(row.get("price")),
            date=str(row.get("date", "")) if pd.notna(row.get("date")) else None,
            title=str(row.get("title", "")) if pd.notna(row.get("title")) else None,
        ))

    return InsiderTransactionsResponse(transactions=txns, count=len(txns))


# ═══════════════════════════════════════════════════════════
# Paper Orders  (Phase 2 — signal-to-execute loop)
# ═══════════════════════════════════════════════════════════
#
# Simple file-backed paper order book. Intentionally NOT using the existing
# SQLite schema to avoid touching Blake's trade persistence. Lives in
# data/paper_orders.jsonl (append-only). Each line is one filled order.
#
# Safety: this layer is PAPER ONLY. Live execution goes through a separate
# gated endpoint in Phase 4.

_PAPER_ORDERS_PATH = os.path.join(_ROOT, "data", "paper_orders.jsonl")


def _load_paper_orders() -> list[dict]:
    if not os.path.exists(_PAPER_ORDERS_PATH):
        return []
    import json as _json
    out: list[dict] = []
    try:
        with open(_PAPER_ORDERS_PATH, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    out.append(_json.loads(line))
                except _json.JSONDecodeError:
                    continue
    except OSError as e:
        logger.warning("Failed reading paper orders: %s", e)
    return out


def _append_paper_order(order: dict) -> None:
    """
    Persist a paper order to BOTH the JSONL log (primary, fast append) and
    the SQLite `trades` table (secondary, queryable). The SQLite mirror is
    best-effort — if it fails, the JSONL write still succeeds, which is the
    source of truth for the paper_orders UI.
    """
    import json as _json
    os.makedirs(os.path.dirname(_PAPER_ORDERS_PATH), exist_ok=True)
    with open(_PAPER_ORDERS_PATH, "a", encoding="utf-8") as f:
        f.write(_json.dumps(order, default=str) + "\n")

    # Mirror into SQLite `trades` so Phase 4.6's persisted-trade queries work.
    try:
        _mirror_paper_order_to_sqlite(order)
    except Exception as exc:
        logger.debug("paper_orders → SQLite mirror failed (non-fatal): {}", exc)


def _mirror_paper_order_to_sqlite(order: dict) -> None:
    """Map a paper_orders.jsonl row into a Storage.store_trade call."""
    if _engine is None:
        return  # engine still booting
    storage = getattr(_engine, "storage", None)
    if storage is None:
        return
    # Build the shape store_trade expects. Use order_id as trade_id for idempotency.
    # NB: trades.side is a CHECK-constrained column: must be 'LONG' or 'SHORT'
    # (uppercase) — our paper_orders.jsonl uses buy/sell.
    trade = {
        "trade_id":     str(order.get("id")),
        "symbol":       order.get("symbol"),
        "side":         ("LONG" if order.get("side") == "buy" else "SHORT"),
        "entry_time":   order.get("created_at") or order.get("filled_at"),
        "entry_price":  float(order.get("fill_price") or 0.0),
        "quantity":     float(order.get("qty") or 0.0),
        "stop_loss":    order.get("stop"),
        "take_profit":  order.get("target"),
        "status":       "OPEN",
        "strategy":     order.get("source"),
        "signal_score": order.get("signal_score"),
        "notes":        order.get("notes"),
        "timeframe":    "1d",  # paper orders are not timeframe-tagged; default
        # Depth #1 — populate the columns that have existed forever but
        # were always 0. Downstream queries now see real fill costs.
        "fees":         float(order.get("fees") or 0.0),
        "slippage":     float(order.get("slippage_dollars") or 0.0),
    }
    storage.store_trade(trade)


class PaperOrderRequest(BaseModel):
    symbol: str
    side: str                # "buy" | "sell"
    qty: float               # shares or contracts; fractional ok for crypto
    entry_price: Optional[float] = None   # if None, use live market price
    stop: Optional[float] = None
    target: Optional[float] = None
    order_type: str = "market"            # "market" | "limit"
    notes: Optional[str] = None
    source: Optional[str] = None          # e.g. "verdict_card", "screener"
    signal_score: Optional[float] = None
    signal_label: Optional[str] = None


def _fetch_fill_context(symbol: str) -> dict[str, Any]:
    """
    Pull the market context the fill model needs: latest 1m OHLC bar,
    20-day ADV, 14-day ATR.

    Fail-soft: any missing piece is returned as ``None`` and
    :func:`simulate_fill` will substitute its documented defaults. The
    caller always gets a dict — never raises.

    Returned shape::
        {
          "bar":        {"open", "high", "low", "close", "volume"} | None,
          "adv":        float | None,
          "atr":        float | None,
          "reference":  float | None,   # latest close, for safety-rails pricing
          "sources":    {"bar": str, "adv": str, "atr": str},
        }
    """
    ctx: dict[str, Any] = {
        "bar": None, "adv": None, "atr": None, "reference": None,
        "sources": {"bar": "unavailable", "adv": "unavailable", "atr": "unavailable"},
    }
    try:
        import yfinance as _yfmod  # imported lazily to keep cold-start fast
        yf_sym = _yf(symbol)
        tkr    = _yfmod.Ticker(yf_sym)

        # 1m intraday → OHLC for the current bar.
        intra = tkr.history(period="1d", interval="1m", auto_adjust=True)
        if intra is not None and not intra.empty:
            last = intra.iloc[-1]
            ctx["bar"] = {
                "open":   float(last["Open"]),
                "high":   float(last["High"]),
                "low":    float(last["Low"]),
                "close":  float(last["Close"]),
                "volume": float(last.get("Volume") or 0.0),
            }
            ctx["reference"]       = float(last["Close"])
            ctx["sources"]["bar"]  = "yfinance:1m"

        # 20-day daily → ADV (mean volume) + 14-day ATR (mean true range).
        daily = tkr.history(period="1mo", interval="1d", auto_adjust=True)
        if daily is not None and len(daily) >= 5:
            vols = daily["Volume"].dropna()
            if not vols.empty:
                ctx["adv"] = float(vols.tail(20).mean())
                ctx["sources"]["adv"] = "yfinance:20d"
            # True-range: max(H-L, |H-prev_close|, |L-prev_close|).
            hi, lo, cl = daily["High"], daily["Low"], daily["Close"]
            prev = cl.shift(1)
            tr = (
                (hi - lo)
                .combine((hi - prev).abs(), max)
                .combine((lo - prev).abs(), max)
            ).dropna()
            if not tr.empty:
                ctx["atr"] = float(tr.tail(14).mean())
                ctx["sources"]["atr"] = "yfinance:14d"
            # If intraday was empty but we have daily, use daily close as the
            # reference price so a market order can still fill.
            if ctx["reference"] is None:
                ctx["reference"] = float(cl.iloc[-1])
                ctx["sources"]["bar"] = "yfinance:1d-close"
    except Exception as exc:
        logger.debug("fill-context fetch failed for %s: %s", symbol, exc)
    return ctx


@app.post("/api/orders/paper", tags=["Orders"])
async def place_paper_order(req: PaperOrderRequest):
    """
    Place a simulated paper order. Persists to data/paper_orders.jsonl.

    Fill is computed by :func:`backend.execution.fill_model.simulate_fill`:
    deterministic slippage (base + ATR-vol + sqrt-size) is applied in the
    adverse direction, taker/maker fees are charged, and ADV participation
    is capped at 5%. All attribution (slippage bps/$, fees, impact bps)
    lands on the persisted order so downstream P&L is accountable.

    All orders (even paper) pass through safety_rails.check_order. Violations
    return 400 with the rail name + human-readable reason.
    """
    from backend.execution.fill_model import simulate_fill

    side = req.side.lower().strip()
    if side not in ("buy", "sell"):
        raise HTTPException(status_code=400, detail=f"side must be 'buy' or 'sell', got {req.side!r}")
    if req.qty <= 0:
        raise HTTPException(status_code=400, detail=f"qty must be > 0, got {req.qty}")

    # Pull the market context the fill model needs.
    ctx            = _fetch_fill_context(req.symbol)
    reference      = ctx["reference"]
    order_ref      = req.entry_price if req.entry_price else reference
    if order_ref is None:
        raise HTTPException(
            status_code=400,
            detail=f"No live price available for {req.symbol} and no entry_price provided",
        )

    fill_res = simulate_fill(
        side        = side,
        qty         = float(req.qty),
        order_price = float(order_ref),
        bar         = ctx["bar"],
        order_type  = req.order_type.lower(),
        adv         = ctx["adv"],
        atr         = ctx["atr"],
    )
    if not fill_res.filled:
        raise HTTPException(
            status_code=400,
            detail=f"Order did not fill: {fill_res.reject_reason}",
        )
    fill_price = fill_res.fill_price

    # Safety rails — block over-cap, blocked symbols, circuit breaker, etc.
    from backend.execution.safety_rails import (
        check_order as _rails_check, OrderProposal, RailViolation,
    )
    try:
        _rails_check(
            OrderProposal(
                symbol=req.symbol, side=side, qty=float(req.qty),
                estimated_fill_price=float(fill_price), mode="paper",
            ),
            todays_orders=_load_paper_orders(),
        )
    except RailViolation as rv:
        logger.warning("[RAIL BLOCKED] %s: %s", rv.rail, rv.reason)
        try:
            from backend.notifications import send_event, Event, EventType
            send_event(Event(
                type=EventType.ORDER_REJECTED,
                title=f"Order blocked: {req.symbol}",
                body=f"Rail '{rv.rail}' rejected {side.upper()} {req.qty} {req.symbol} — {rv.reason}",
                symbol=req.symbol.upper(),
                severity="warn",
                meta={"rail": rv.rail, "reason": rv.reason},
            ))
        except Exception:
            pass
        raise HTTPException(status_code=400, detail=f"Blocked by safety rail '{rv.rail}': {rv.reason}")

    import uuid as _uuid
    order_id = _uuid.uuid4().hex[:12]
    now = datetime.now(timezone.utc).isoformat()

    order = {
        "id":              order_id,
        "symbol":          req.symbol.upper(),
        "side":            side,
        "qty":             float(fill_res.filled_qty),
        "order_type":      req.order_type.lower(),
        "requested_entry": req.entry_price,
        "reference_price": round(reference, 4) if reference else None,
        "fill_price":      round(fill_price, 4),
        "stop":            req.stop,
        "target":          req.target,
        "status":          "FILLED",
        "mode":            "paper",
        "source":          req.source or "api",
        "signal_score":    req.signal_score,
        "signal_label":    req.signal_label,
        "notes":           req.notes,
        "created_at":      now,
        "filled_at":       now,
        "notional":        round(fill_price * float(fill_res.filled_qty), 2),
        # Fill-model attribution — every number a user sees on this row has a
        # provenance trail, so "why did my paper fill at 100.07?" has an answer.
        "slippage_bps":     round(fill_res.slippage_bps, 3),
        "slippage_dollars": round(fill_res.slippage_dollars, 4),
        "fees":             round(fill_res.fees, 4),
        "impact_bps":       round(fill_res.impact_bps, 3),
        "fill_sources":     ctx["sources"],
    }
    _append_paper_order(order)
    logger.info("[PAPER] %s %s %s @ $%.4f (id=%s)",
                side.upper(), req.qty, req.symbol, fill_price, order_id)

    # Fan out a notification event (Discord/SMS/audit per user config)
    try:
        from backend.notifications import send_event, Event, EventType
        send_event(Event(
            type=EventType.ORDER_FILLED,
            title=f"Paper fill: {side.upper()} {req.qty} {req.symbol}",
            body=f"Filled @ ${fill_price:.2f}  ·  notional ${order['notional']:,.2f}"
                 + (f"  ·  stop ${req.stop:.2f}" if req.stop else "")
                 + (f"  ·  target ${req.target:.2f}" if req.target else ""),
            symbol=req.symbol.upper(),
            severity="success",
            url=f"/trade?symbol={req.symbol.upper()}",
            meta={
                "id": order_id,
                "side": side, "qty": req.qty,
                "fill_price": fill_price,
                "signal_label": req.signal_label,
                "signal_score": req.signal_score,
                "mode": "paper",
            },
        ))
    except Exception as exc:
        logger.debug("notification send failed (non-fatal): %s", exc)

    return order


@app.get("/api/orders/paper", tags=["Orders"])
async def list_paper_orders(
    symbol: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=1000),
):
    """
    List recent paper orders, newest first. Filter by symbol if given.
    Returns both entry and close events (distinguishable via
    ``event_type``) so the UI can show the full lifecycle of a position.
    """
    orders = _load_paper_orders()
    if symbol:
        sym_u = symbol.upper()
        orders = [o for o in orders if o.get("symbol") == sym_u]
    # Newest first
    orders = list(reversed(orders))[:limit]
    return {"orders": orders, "count": len(orders)}


@app.get("/api/orders/paper/open", tags=["Orders"])
async def list_open_paper_positions():
    """
    List paper positions that are still open — i.e. entry rows with no
    matching close event. Powers the "live positions" strip on /trade.
    """
    from backend.execution.position_monitor import load_open_positions
    rows = load_open_positions()
    return {"positions": rows, "count": len(rows)}


@app.post("/api/orders/paper/tick", tags=["Orders"])
async def sweep_paper_positions():
    """
    Run a stop/target sweep against all currently-open paper positions.
    Any position whose latest bar crossed its stop or target is closed with
    a realistic exit price, realized PnL, and R-multiple written back to
    both paper_orders.jsonl (append-only) and SQLite (updated trade row).

    Safe to call on a cron or interactively. Never mutates live positions.
    """
    from backend.execution.position_monitor import sweep
    try:
        result = sweep()
    except Exception as exc:
        logger.exception("paper sweep failed: %s", exc)
        raise HTTPException(status_code=500, detail=f"sweep failed: {exc}")

    # Fan out a notification per closed position so the user hears about it.
    try:
        from backend.notifications import send_event, Event, EventType
        for row in result.get("closed", []):
            reason = row.get("exit_reason", "?")
            pnl    = float(row.get("pnl") or 0.0)
            r_mul  = row.get("r_multiple")
            send_event(Event(
                type=EventType.ORDER_FILLED,
                title=f"Paper exit: {row.get('symbol')} {reason.upper()} hit",
                body=(
                    f"{str(row.get('side','?')).upper()} "
                    f"{row.get('qty')} {row.get('symbol')} @ ${row.get('exit_price'):.2f} "
                    f"· pnl ${pnl:+,.2f}"
                    + (f" ({r_mul:+.2f}R)" if r_mul is not None else "")
                ),
                symbol=str(row.get("symbol") or "").upper(),
                severity=("success" if pnl >= 0 else "warn"),
                url=f"/trade?symbol={row.get('symbol')}",
                meta={"closes_order_id": row.get("closes_order_id"), "reason": reason},
            ))
    except Exception as exc:
        logger.debug("sweep notification fanout failed (non-fatal): %s", exc)

    return result


# ─── Historical queries against SQLite (mirrored by the writes above) ──────
@app.get("/api/trades/history", tags=["Orders"])
async def get_trades_history(
    days: int = Query(default=30, ge=1, le=365),
    symbol: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
):
    """
    Return trades from SQLite `trades` table over the last N days.
    Back-end to the portfolio page's "Recent Trades" panel.
    """
    if _engine is None or getattr(_engine, "storage", None) is None:
        return {"trades": [], "count": 0}
    end = datetime.now(timezone.utc)
    start = end - timedelta(days=days)
    try:
        trades = _engine.storage.get_trades(
            start=start.isoformat(),
            end=end.isoformat(),
            symbol=symbol.upper() if symbol else None,
            status=status,
        )
    except Exception as exc:
        logger.debug("get_trades_history failed: {}", exc)
        trades = []
    return {"trades": trades, "count": len(trades)}


@app.get("/api/signals/history", tags=["Scanner"])
async def get_signals_history(
    symbol: str = Query(..., description="Required symbol filter"),
    days: int = Query(default=30, ge=1, le=365),
    min_score: Optional[float] = Query(default=None, ge=0, le=100),
):
    """
    Return signal_logs rows for a given symbol over the last N days.
    Back-end to signal-history panels on per-ticker pages.
    """
    if _engine is None or getattr(_engine, "storage", None) is None:
        return {"signals": [], "count": 0}
    end = datetime.now(timezone.utc)
    start = end - timedelta(days=days)
    try:
        signals = _engine.storage.get_signal_logs(
            symbol=symbol.upper(),
            start=start.isoformat(),
            end=end.isoformat(),
            min_score=min_score,
        )
    except Exception as exc:
        logger.debug("get_signals_history failed: {}", exc)
        signals = []
    return {"signals": signals, "count": len(signals)}


class LiveOrderRequest(PaperOrderRequest):
    """Live orders go through the same shape as paper but hit the real broker."""
    pass


@app.post("/api/orders/alpaca-paper", tags=["Orders"])
async def place_alpaca_paper_order(req: PaperOrderRequest):
    """
    Submit to Alpaca's PAPER trading API (not live).

    Requires env vars:
      ALPACA_API_KEY, ALPACA_SECRET_KEY, ALPACA_BASE_URL=https://paper-api.alpaca.markets

    Without these, returns 503 with a clear setup hint. Safe default: disabled.
    Still passes through safety_rails.check_order regardless.
    """
    api_key = os.getenv("ALPACA_API_KEY")
    secret = os.getenv("ALPACA_SECRET_KEY")
    base_url = os.getenv("ALPACA_BASE_URL", "https://paper-api.alpaca.markets")

    if not api_key or not secret:
        raise HTTPException(
            status_code=503,
            detail=(
                "Alpaca broker not configured. Set ALPACA_API_KEY and "
                "ALPACA_SECRET_KEY in .env to enable paper broker integration. "
                "Keys from https://alpaca.markets/ → Paper Trading API."
            ),
        )

    side = req.side.lower().strip()
    if side not in ("buy", "sell"):
        raise HTTPException(status_code=400, detail=f"side must be 'buy' or 'sell'")
    if req.qty <= 0:
        raise HTTPException(status_code=400, detail=f"qty must be > 0")

    # Safety rails (paper still = paper mode)
    from backend.execution.safety_rails import (
        check_order as _rails_check, OrderProposal, RailViolation,
    )
    try:
        _rails_check(
            OrderProposal(
                symbol=req.symbol, side=side, qty=float(req.qty),
                estimated_fill_price=float(req.entry_price or 0),
                mode="paper",
            ),
            todays_orders=_load_paper_orders(),
        )
    except RailViolation as rv:
        raise HTTPException(status_code=400, detail=f"Blocked by safety rail '{rv.rail}': {rv.reason}")

    # Actual submission via alpaca-py (lazy import)
    try:
        from alpaca.trading.client import TradingClient
        from alpaca.trading.requests import MarketOrderRequest, LimitOrderRequest
        from alpaca.trading.enums import OrderSide, TimeInForce
    except ImportError:
        raise HTTPException(
            status_code=503,
            detail="alpaca-py not installed. Run: pip install alpaca-py",
        )

    client = TradingClient(api_key, secret, paper=True, url_override=base_url)
    is_buy = side == "buy"
    alpaca_side = OrderSide.BUY if is_buy else OrderSide.SELL

    try:
        if req.order_type.lower() == "limit" and req.entry_price:
            order_req = LimitOrderRequest(
                symbol=req.symbol.upper(), qty=req.qty, side=alpaca_side,
                time_in_force=TimeInForce.DAY, limit_price=req.entry_price,
            )
        else:
            order_req = MarketOrderRequest(
                symbol=req.symbol.upper(), qty=req.qty, side=alpaca_side,
                time_in_force=TimeInForce.DAY,
            )
        resp = client.submit_order(order_req)
    except Exception as exc:
        logger.exception("Alpaca submit failed")
        raise HTTPException(status_code=500, detail=f"Alpaca error: {exc}")

    # Persist summary to our order book for journal
    order = {
        "id": getattr(resp, "id", "alpaca-unknown"),
        "symbol": req.symbol.upper(),
        "side": side,
        "qty": float(req.qty),
        "order_type": req.order_type.lower(),
        "fill_price": getattr(resp, "filled_avg_price", None) or req.entry_price,
        "stop": req.stop,
        "target": req.target,
        "status": str(getattr(resp, "status", "SUBMITTED")).upper(),
        "mode": "alpaca-paper",
        "source": req.source or "alpaca",
        "signal_score": req.signal_score,
        "signal_label": req.signal_label,
        "notes": req.notes,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "filled_at": datetime.now(timezone.utc).isoformat(),
        "notional": (req.entry_price or 0) * float(req.qty),
    }
    _append_paper_order(order)
    return order


_TV_WEBHOOK_PATH = os.path.join(_ROOT, "data", "tv_alerts.jsonl")


class TradingViewAlert(BaseModel):
    """
    Flexible TradingView webhook payload. TV alerts send free-form JSON (or
    text) from Pine `alertcondition()` or `alert()` calls. We accept common
    fields and store the raw payload so nothing is lost.

    Suggested TV alert message body:
      {"symbol": "{{ticker}}", "action": "{{strategy.order.action}}",
       "price": {{close}}, "time": "{{time}}", "message": "Breakout"}
    """
    symbol: Optional[str] = None
    action: Optional[str] = None            # "buy" | "sell" | "long" | "short" | ...
    price: Optional[float] = None
    time: Optional[str] = None
    message: Optional[str] = None
    strategy: Optional[str] = None
    secret: Optional[str] = None            # optional shared secret for auth


@app.post("/api/webhooks/tradingview", tags=["Webhooks"])
async def tradingview_webhook(alert: TradingViewAlert):
    """
    Receive TradingView alert webhooks. TV is configured to POST here when
    any Pine alertcondition() fires. Payload is normalized and appended to
    data/tv_alerts.jsonl. The /alerts page can list these. Does NOT execute
    orders automatically — a human must still stage via OrderTicket.

    Security: set TV_WEBHOOK_SECRET env var and configure TV's alert JSON
    to include `"secret":"<value>"`. Mismatches 401.
    """
    import json as _json
    expected = os.getenv("TV_WEBHOOK_SECRET")
    if expected and alert.secret != expected:
        raise HTTPException(status_code=401, detail="Invalid webhook secret")

    now = datetime.now(timezone.utc).isoformat()
    record = {
        "received_at": now,
        "symbol": (alert.symbol or "").upper() or None,
        "action": (alert.action or "").lower() or None,
        "price": alert.price,
        "tv_time": alert.time,
        "message": alert.message,
        "strategy": alert.strategy,
        "source": "tradingview",
    }
    os.makedirs(os.path.dirname(_TV_WEBHOOK_PATH), exist_ok=True)
    with open(_TV_WEBHOOK_PATH, "a", encoding="utf-8") as f:
        f.write(_json.dumps(record) + "\n")
    logger.info("[TV-ALERT] %s %s @ %s — %s",
                record.get("symbol"), record.get("action"),
                record.get("price"), record.get("message") or "")

    # Fan out as a TV_ALERT event — goes to Discord/audit per user config.
    try:
        from backend.notifications import send_event, Event, EventType
        sym = record.get("symbol") or "UNKNOWN"
        send_event(Event(
            type=EventType.TV_ALERT,
            title=f"TradingView alert: {record.get('action','?').upper()} {sym}",
            body=(record.get("message") or record.get("strategy") or "TV alert fired")
                 + (f"  @ ${record['price']:.2f}" if record.get("price") else ""),
            symbol=sym,
            severity="info",
            url=f"/trade?symbol={sym}" if record.get("symbol") else None,
            meta={k: v for k, v in record.items() if v is not None},
        ))
    except Exception as exc:
        logger.debug("TV-alert notify failed (non-fatal): %s", exc)

    return {"ok": True, "received_at": now, "stored": True}


@app.get("/api/webhooks/tradingview", tags=["Webhooks"])
async def list_tradingview_alerts(limit: int = Query(default=50, ge=1, le=500)):
    """List recent TradingView alerts (newest first)."""
    import json as _json
    if not os.path.exists(_TV_WEBHOOK_PATH):
        return {"alerts": [], "count": 0}
    lines: list[dict] = []
    try:
        with open(_TV_WEBHOOK_PATH, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    lines.append(_json.loads(line))
                except _json.JSONDecodeError:
                    continue
    except OSError:
        pass
    alerts = list(reversed(lines))[:limit]
    return {"alerts": alerts, "count": len(alerts)}


# ═══════════════════════════════════════════════════════════
# Scanner — batch signal scoring across a universe
# ═══════════════════════════════════════════════════════════

# Default universes the scanner runs over when none is specified.
_UNIVERSES: dict[str, list[str]] = {
    "equities": [
        "SPY", "QQQ", "IWM", "DIA", "NVDA", "AAPL", "MSFT",
        "META", "TSLA", "AMZN", "GOOGL", "AMD",
    ],
    "etfs": [
        "SPY", "QQQ", "IWM", "DIA", "TLT", "GLD", "XLE", "XLK", "XLF", "XLV",
    ],
    "crypto": ["BTC-USD", "ETH-USD", "SOL-USD", "AVAX-USD"],
    "leveraged": ["SOXL", "TQQQ", "SPXL", "UPRO"],
    "default": [
        "SPY", "QQQ", "NVDA", "AAPL", "MSFT", "META", "TSLA",
        "AMZN", "GOOGL", "AMD", "SOXL", "BTC-USD", "ETH-USD",
    ],
}


@app.get("/api/scanner/universes", tags=["Scanner"])
async def list_scanner_universes():
    """List available scanner universes."""
    return {name: syms for name, syms in _UNIVERSES.items()}


@app.get("/api/scanner/scan", tags=["Scanner"])
async def run_scanner_scan(
    universe: str = Query(default="default"),
    min_score: float = Query(default=55.0, ge=0, le=100),
    tf: str = Query(default="1d"),
    limit: int = Query(default=50, ge=1, le=200),
):
    """
    Batch-run the V1 unified engine over a universe, return signals sorted
    by score desc. Only returns signals whose score meets min_score.

    This is what turns Lumare from reactive (user picks a ticker) to
    proactive (bot surfaces the top setups).
    """
    if not _LUMARE_ENGINE_AVAILABLE:
        raise HTTPException(status_code=503, detail="Engine not available")

    # Custom universe via "custom:SPY,QQQ,NVDA"
    if universe.startswith("custom:"):
        symbols = [s.strip().upper() for s in universe[7:].split(",") if s.strip()]
    else:
        symbols = _UNIVERSES.get(universe)
        if symbols is None:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown universe '{universe}'. Available: {sorted(_UNIVERSES)}",
            )

    if len(symbols) > 40:
        raise HTTPException(status_code=400, detail="Max 40 symbols per scan")

    loop = asyncio.get_event_loop()

    async def _score_one(sym: str) -> dict:
        try:
            result = await loop.run_in_executor(None, _le_analyze_unified, sym, tf)
            return {
                "symbol": sym,
                "signal": result.get("signal"),
                "score": result.get("score"),
                "grade": result.get("grade"),
                "bias": result.get("bias"),
                "entry": result.get("entry"),
                "stop": result.get("stop"),
                "target": result.get("target"),
                "regime": result.get("regime"),
                "playbook": result.get("playbook"),
                "error": result.get("error") if result.get("signal") == "ERROR" else None,
            }
        except Exception as exc:
            return {"symbol": sym, "signal": "ERROR", "score": 0, "error": str(exc)[:120]}

    results = await asyncio.gather(*[_score_one(s) for s in symbols])

    # Filter + sort
    def _score_of(r: dict) -> float:
        s = r.get("score")
        return float(s) if isinstance(s, (int, float)) else -1.0

    qualified = [r for r in results if _score_of(r) >= min_score and r.get("signal") != "ERROR"]
    qualified.sort(key=_score_of, reverse=True)

    errors = [r for r in results if r.get("signal") == "ERROR"]

    # Mirror each qualified signal to SQLite `signal_logs` so scan history is
    # queryable. Best-effort — if storage is down, the scan response is
    # unaffected. NB: signal_logs.direction is CHECK-constrained to
    # LONG / SHORT / NEUTRAL (uppercase) — map the engine's bullish/bearish.
    def _bias_to_direction(bias: Any) -> str:
        b = str(bias or "").lower()
        if b in ("bullish", "long"):  return "LONG"
        if b in ("bearish", "short"): return "SHORT"
        return "NEUTRAL"

    if _engine is not None and getattr(_engine, "storage", None) is not None:
        now_iso = datetime.now(timezone.utc).isoformat()
        for r in qualified:
            try:
                _engine.storage.store_signal_log({
                    "timestamp":       now_iso,
                    "symbol":          r.get("symbol"),
                    "timeframe":       tf,
                    "composite_score": _score_of(r),
                    "direction":       _bias_to_direction(r.get("bias")),
                    "regime":          r.get("regime"),
                    "components":      {"playbook": r.get("playbook"),
                                         "grade":    r.get("grade"),
                                         "universe": universe},
                    "action_taken":    None,  # scans are observation-only
                })
            except Exception as exc:
                logger.debug("signal_log mirror failed for {}: {}", r.get("symbol"), exc)
                break  # don't spam the log if SQLite is broken

    return {
        "universe": universe,
        "min_score": min_score,
        "scanned": len(results),
        "qualified": len(qualified),
        "errors": len(errors),
        "results": qualified[:limit],
        "error_details": errors[:5] if errors else None,
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }


# ═══════════════════════════════════════════════════════════
# V4 Calibrated Probability
# ═══════════════════════════════════════════════════════════
#
# Logistic calibrator trained on 20k labeled bars with enriched features.
# OOS-validated: only deployed for (playbook, direction) pairs where the
# model beats the raw score by ≥ +0.5pp at top-5%. Manifest at
# backend/models/manifest.json lists shippable combos.
#
# Currently shippable:
#   - reversion_long  (+4.87pp lift)
#   - breakout_long   (+3.79pp lift)
# Other combos: raw score is already at-or-better than v4.

_V4_MANIFEST_CACHE: Optional[dict] = None
_V4_MODEL_CACHE: dict = {}


def _load_v4_manifest() -> dict:
    global _V4_MANIFEST_CACHE
    if _V4_MANIFEST_CACHE is not None:
        return _V4_MANIFEST_CACHE
    manifest_path = os.path.join(_ROOT, "backend", "models", "manifest.json")
    if not os.path.exists(manifest_path):
        _V4_MANIFEST_CACHE = {"shippable_combos": []}
        return _V4_MANIFEST_CACHE
    try:
        import json as _json
        with open(manifest_path, "r", encoding="utf-8") as f:
            _V4_MANIFEST_CACHE = _json.load(f)
    except Exception as exc:
        logger.warning("v4 manifest load failed: %s", exc)
        _V4_MANIFEST_CACHE = {"shippable_combos": []}
    return _V4_MANIFEST_CACHE


def _v4_shippable_combo(playbook: str, direction: str) -> Optional[dict]:
    manifest = _load_v4_manifest()
    for c in manifest.get("shippable_combos", []):
        if c.get("playbook") == playbook and c.get("direction") == direction:
            return c
    return None


def _load_v4_model(playbook: str, direction: str):
    key = f"{playbook}_{direction}"
    if key in _V4_MODEL_CACHE:
        return _V4_MODEL_CACHE[key]
    combo = _v4_shippable_combo(playbook, direction)
    if combo is None:
        _V4_MODEL_CACHE[key] = None
        return None
    try:
        from backend.backtest.logistic_calibrator import load_model
        abs_path = os.path.join(_ROOT, combo["model_path"])
        _V4_MODEL_CACHE[key] = load_model(abs_path)
    except Exception as exc:
        logger.warning("v4 model load failed for %s: %s", key, exc)
        _V4_MODEL_CACHE[key] = None
    return _V4_MODEL_CACHE[key]


@app.get("/api/backtest/dashboard", tags=["Backtest"])
async def backtest_dashboard():
    """
    Combined backtest dashboard — pulls:
      - Lumare v3 score calibration (hit rate per quantile)
      - Winning-rules validation (Blake's Stage2+CMF+6xATR rules, 80% WR)
      - V4 calibrator OOS lift
      - Per-ticker historical results from backtest_v2_*.json

    One endpoint → UI renders the whole thing.
    """
    import glob
    import json as _json
    out: dict[str, Any] = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }

    # 1. v3 engine calibration — score → hit rate across playbooks
    cal_path = os.path.join(_ROOT, "data", "labeled", "calibration_report.json")
    if os.path.exists(cal_path):
        with open(cal_path, "r", encoding="utf-8") as f:
            cal = _json.load(f)
        out["lumare_v3_calibration"] = {
            "tickers": len(cal.get("tickers", [])),
            "total_bars": cal.get("total_rows"),
            "per_label": {
                k: {
                    "n": v.get("n"),
                    "base_rate": v.get("base_rate"),
                    "brier": v.get("brier_score"),
                    "top_5pct_edge_pp": next(
                        (b["edge_vs_base"] * 100 for b in v.get("bands_by_quantile", [])
                         if b.get("quantile") == "top_5pct"),
                        None,
                    ),
                }
                for k, v in cal.get("per_label", {}).items()
                if "long" in k   # focus on long side where edge is measurable
            },
        }

    # 2. Winning-rules validation (Blake's Stage2+Stack+CMF+Vol + 6xATR trail rules)
    rules_path = os.path.join(_ROOT, "data", "labeled", "winning_rules_report.json")
    if os.path.exists(rules_path):
        with open(rules_path, "r", encoding="utf-8") as f:
            rules = _json.load(f)
        pooled = rules.get("pooled", {})
        per_ticker = rules.get("per_ticker", {})
        out["blake_rules_validation"] = {
            "n_trades": pooled.get("n_trades"),
            "win_rate": pooled.get("win_rate"),
            "profit_factor": pooled.get("profit_factor"),
            "avg_win_pct": pooled.get("avg_win_pct"),
            "avg_loss_pct": pooled.get("avg_loss_pct"),
            "compounded_return_pct": pooled.get("compounded_return_pct"),
            "avg_hold_days": pooled.get("avg_hold_days"),
            "sharpe_rough": pooled.get("sharpe_rough"),
            "exit_reasons": pooled.get("exit_reasons"),
            "claimed": rules.get("claimed_performance"),
            "per_ticker": {
                sym: {
                    "n_trades": t.get("n_trades"),
                    "win_rate": t.get("win_rate"),
                    "profit_factor": t.get("profit_factor"),
                    "compounded_return_pct": t.get("compounded_return_pct"),
                    "avg_hold_days": t.get("avg_hold_days"),
                }
                for sym, t in per_ticker.items()
            },
        }

    # 3. V4 calibrator — OOS lift
    v4_path = os.path.join(_ROOT, "data", "labeled", "v4_calibration_report.json")
    if os.path.exists(v4_path):
        with open(v4_path, "r", encoding="utf-8") as f:
            v4 = _json.load(f)
        out["v4_calibrator"] = {
            "shippable_count": v4.get("shippable_count", 0),
            "headline": v4.get("headline", []),
        }

    # 4. Historical per-ticker backtests (backtest_v2_*.json in repo root)
    hist_files = sorted(glob.glob(os.path.join(_ROOT, "backtest_v2_*.json")))
    historical: list[dict] = []
    for fp in hist_files:
        try:
            with open(fp, "r", encoding="utf-8") as f:
                d = _json.load(f)
            historical.append({
                "ticker": d.get("ticker"),
                "period": d.get("period"),
                "threshold": d.get("threshold"),
                "total_trades": d.get("total_trades"),
                "win_rate": d.get("win_rate"),
                "profit_factor": d.get("profit_factor"),
                "expectancy": d.get("expectancy"),
                "total_return": d.get("total_return"),
                "sharpe": d.get("sharpe"),
                "max_drawdown": d.get("max_drawdown"),
            })
        except Exception as exc:
            logger.debug("Failed backtest read %s: %s", fp, exc)
    out["historical_ticker_backtests"] = historical

    return out


@app.get("/api/scoring/v4/manifest", tags=["Intel"])
async def v4_manifest_list():
    """Which (playbook, direction) combos have a shippable v4 model.

    Registered BEFORE /{symbol} so FastAPI doesn't route 'manifest' as a
    symbol parameter.
    """
    return _load_v4_manifest()


@app.get("/api/scoring/v4/{symbol}", tags=["Intel"])
async def compute_v4(
    symbol: str,
    playbook: str = Query(default="auto", description="trend | reversion | breakout | auto"),
    direction: str = Query(default="long", description="long | short"),
    tf: str = Query(default="1d"),
):
    """
    Returns calibrated win-probability for a symbol/playbook/direction.

    Falls back to raw-score based probability if no shippable v4 model exists
    for this combo (shortcode: `source = 'raw_fallback'`). Otherwise returns
    `source = 'v4'` with the logistic-derived probability + OOS lift metadata.
    """
    import numpy as np
    import pandas as pd
    import yfinance as _yfmod

    if not _LUMARE_ENGINE_AVAILABLE:
        raise HTTPException(status_code=503, detail="Engine not available")

    yf_sym = _yf(symbol)
    tf_clean = _TF_MAP.get(tf.upper(), tf.lower())

    # First: get raw v3 composite + sub-scores + regime (same as /compute)
    loop = asyncio.get_event_loop()
    try:
        result, df = await asyncio.gather(
            loop.run_in_executor(None, _le_analyze, yf_sym, tf_clean),
            loop.run_in_executor(None, _le_fetch, yf_sym, tf_clean),
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))

    if result.get("signal") == "ERROR":
        raise HTTPException(status_code=400, detail=result.get("error", "analyze failed"))

    # Resolve playbook
    try:
        from lumare_engine_v3 import classify_regime as _v3_regime, compute_structural_score, compute_timing_score, compute_participation_score
        regime = _v3_regime(df)
        structural = compute_structural_score(df, regime)
        timing = compute_timing_score(df, regime)
        participation = compute_participation_score(df, regime)
    except Exception as exc:
        logger.warning("v4 sub-score compute failed: %s", exc)
        regime = None
        structural = timing = participation = {"score": 50}

    # Auto-playbook: map regime structure → playbook
    if playbook == "auto":
        if regime is not None:
            if getattr(regime, "trend", "") in ("uptrend", "downtrend"):
                playbook = "trend"
            elif getattr(regime, "structure", "") == "breakout":
                playbook = "breakout"
            else:
                playbook = "reversion"
        else:
            playbook = "trend"

    combo_meta = _v4_shippable_combo(playbook, direction)
    score_raw = float(result.get("score") or 0)

    if combo_meta is None:
        # No v4 model for this combo — fall back to raw score as probability proxy.
        return {
            "symbol": symbol.upper(),
            "playbook": playbook,
            "direction": direction,
            "source": "raw_fallback",
            "raw_score": score_raw,
            "probability": round(max(0.0, min(1.0, score_raw / 100)), 4),
            "available_combos": [
                f"{c['playbook']}_{c['direction']}" for c in
                _load_v4_manifest().get("shippable_combos", [])
            ],
            "note": f"No v4 model shipped for {playbook}_{direction} — raw score did not underperform, so v4 adds no lift here.",
            "generated_at": datetime.now(timezone.utc).isoformat(),
        }

    model = _load_v4_model(playbook, direction)
    if model is None:
        raise HTTPException(status_code=500, detail=f"v4 model load failed for {playbook}_{direction}")

    # Build feature row. Compute enrichment features from df (mirror of
    # scripts/enrich_features.py).
    def _last_feature_row() -> dict:
        close = df["close"].astype(float)
        high = df["high"].astype(float)
        low = df["low"].astype(float)
        vol = df["volume"].astype(float)

        # RSI(14)
        delta = close.diff()
        gain = delta.where(delta > 0, 0.0).ewm(alpha=1/14, adjust=False).mean()
        loss = (-delta.where(delta < 0, 0.0)).ewm(alpha=1/14, adjust=False).mean()
        rs = gain / loss.replace(0, np.nan)
        rsi_14 = float((100 - 100/(1+rs)).fillna(50.0).iloc[-1])

        vol_mean = vol.rolling(20).mean()
        vol_std = vol.rolling(20).std().replace(0, np.nan)
        vol_z_20 = float(((vol - vol_mean) / vol_std).fillna(0.0).iloc[-1])

        prev_close = close.shift(1)
        tr = pd.concat([high - low, (high - prev_close).abs(), (low - prev_close).abs()], axis=1).max(axis=1)
        atr = tr.ewm(alpha=1/14, adjust=False).mean()
        atr_pct = float((atr / close.replace(0, np.nan)).fillna(0.0).iloc[-1])

        h20 = high.rolling(20).max()
        l20 = low.rolling(20).min()
        cur = float(close.iloc[-1])
        dist_20h_pct = float(((cur - h20.iloc[-1]) / (h20.iloc[-1] or 1) * 100))
        dist_20l_pct = float(((cur - l20.iloc[-1]) / (l20.iloc[-1] or 1) * 100))

        sma20 = close.rolling(20).mean()
        sd20 = close.rolling(20).std().replace(0, np.nan)
        upper = sma20 + 2*sd20
        lower = sma20 - 2*sd20
        denom = (upper - lower).replace(0, np.nan)
        bb_pct_b = float(((close - lower) / denom).fillna(0.5).iloc[-1])

        ret_5 = float(close.pct_change(5).fillna(0.0).iloc[-1])
        ret_20 = float(close.pct_change(20).fillna(0.0).iloc[-1])

        def streak(direction: str) -> int:
            cnt = 0
            diff = close.diff().to_numpy()
            for v in diff[::-1]:
                if np.isnan(v): break
                if direction == "up" and v > 0: cnt += 1
                elif direction == "down" and v < 0: cnt += 1
                else: break
            return cnt
        up_streak = streak("up")
        down_streak = streak("down")

        raw_score = float(result.get("raw_score") or result.get("score") or 0)
        penalty = 0.0  # not exposed by v1 _le_analyze; default 0
        regime_strength = float(getattr(regime, "strength", 0.5) or 0.5)

        return {
            "structural": float(structural.get("score", 50)),
            "timing": float(timing.get("score", 50)),
            "participation": float(participation.get("score", 50)),
            "raw_score": raw_score,
            "penalty": penalty,
            "regime_strength": regime_strength,
            "rsi_14": rsi_14,
            "vol_z_20": vol_z_20,
            "atr_pct": atr_pct,
            "dist_20h_pct": dist_20h_pct,
            "dist_20l_pct": dist_20l_pct,
            "bb_pct_b": bb_pct_b,
            "ret_5": ret_5,
            "ret_20": ret_20,
            "up_streak": float(up_streak),
            "down_streak": float(down_streak),
        }

    feat = _last_feature_row()
    X = pd.DataFrame([feat], columns=model.feature_order)
    try:
        prob = float(model.predict_proba(X)[0])
    except Exception as exc:
        logger.warning("v4 predict failed: %s", exc)
        raise HTTPException(status_code=500, detail=f"v4 predict error: {exc}")

    return {
        "symbol": symbol.upper(),
        "playbook": playbook,
        "direction": direction,
        "source": "v4",
        "raw_score": score_raw,
        "probability": round(prob, 4),
        "oos_edge_top5_pp": combo_meta.get("oos_top5_edge_pp"),
        "oos_lift_vs_raw_pp": combo_meta.get("oos_lift_vs_raw_pp"),
        "mean_auc_oos": combo_meta.get("mean_auc_oos"),
        "base_rate": combo_meta.get("base_rate"),
        "features": {k: round(v, 4) for k, v in feat.items()},
        "note": (
            f"v4 calibrated probability. OOS-validated at +{combo_meta.get('oos_lift_vs_raw_pp', 0):.2f}pp "
            f"edge lift vs raw score at top-5% of signals."
        ),
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }


@app.get("/api/fibonacci/{symbol}", tags=["Intel"])
async def get_fibonacci_levels(
    symbol: str,
    lookback: int = Query(default=60, ge=10, le=500),
    tf: str = Query(default="1d"),
    direction: str = Query(default="auto"),   # "auto" | "up" | "down"
):
    """
    Auto-Fibonacci levels from the swing high/low over `lookback` bars.

    Mirrors pinescripts/auto_fib.pine but computed server-side so the frontend
    can overlay levels on the chart and show the current zone. Returns:
      - swing_high / swing_low
      - direction (up = retracement from low, down = retracement from high)
      - levels: [{name, ratio, price, color}]
      - extensions: [{name, ratio, price}]
      - current_zone: which band the current price sits in (e.g. "61.8% — golden pocket")
    """
    import yfinance as _yfmod
    yf_sym = _yf(symbol)
    tf_clean = _TF_MAP.get(tf.upper(), tf.lower())

    try:
        period_map = {"1m": "7d", "5m": "60d", "15m": "60d", "1h": "2y", "1d": "5y", "1wk": "10y"}
        period = period_map.get(tf_clean, "2y")
        df = _yfmod.Ticker(yf_sym).history(period=period, interval=tf_clean, auto_adjust=True)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Price fetch failed: {exc}")

    if df.empty or len(df) < 20:
        raise HTTPException(status_code=400, detail=f"Insufficient data for {symbol}")

    df.columns = [c.lower() for c in df.columns]
    window = df.tail(lookback)
    swing_high = float(window["high"].max())
    swing_low = float(window["low"].min())
    current = float(df["close"].iloc[-1])
    diff = swing_high - swing_low
    if diff <= 0:
        raise HTTPException(status_code=400, detail="Flat range — no swing to retrace")

    # Direction: "up" means retracing from a recent rally (levels anchored at high).
    # If current price is in the UPPER half of the range, treat as uptrend retrace.
    resolved_dir = direction
    if direction == "auto":
        resolved_dir = "up" if current > (swing_low + diff * 0.5) else "down"

    # Classic retracement ratios. In "up" direction levels go high → low.
    ratios = [
        ("0%",    0.000, "#e05252"),
        ("23.6%", 0.236, "#f59e0b"),
        ("38.2%", 0.382, "#f59e0b"),
        ("50%",   0.500, "#22c55e"),
        ("61.8%", 0.618, "#22c55e"),   # golden pocket
        ("78.6%", 0.786, "#3b82f6"),
        ("100%",  1.000, "#3b82f6"),
    ]
    ext_ratios = [
        ("127.2%", 1.272),
        ("161.8%", 1.618),
        ("200%",   2.000),
    ]

    if resolved_dir == "up":
        # Retrace from swing high toward swing low
        levels = [
            {"name": n, "ratio": r, "price": round(swing_high - diff * r, 4), "color": c}
            for (n, r, c) in ratios
        ]
        # Extensions above the swing high
        extensions = [
            {"name": n, "ratio": r, "price": round(swing_high + diff * (r - 1.0), 4)}
            for (n, r) in ext_ratios
        ]
    else:
        # down: retrace from swing low toward swing high (bearish retrace)
        levels = [
            {"name": n, "ratio": r, "price": round(swing_low + diff * r, 4), "color": c}
            for (n, r, c) in ratios
        ]
        extensions = [
            {"name": n, "ratio": r, "price": round(swing_low - diff * (r - 1.0), 4)}
            for (n, r) in ext_ratios
        ]

    # Determine which band price sits in. Walk levels sorted by price desc.
    sorted_levels = sorted(levels, key=lambda x: x["price"], reverse=True)
    current_zone = None
    for i, lvl in enumerate(sorted_levels):
        if current >= lvl["price"]:
            if i == 0:
                current_zone = {"above": lvl["name"]}
            else:
                prev = sorted_levels[i - 1]
                current_zone = {
                    "between": [prev["name"], lvl["name"]],
                    "at_golden": "61.8%" in (prev["name"], lvl["name"]),
                }
            break
    if current_zone is None:
        current_zone = {"below": sorted_levels[-1]["name"]}

    # Distance to nearest level (for "how close to bounce zone?")
    nearest = min(levels, key=lambda l: abs(l["price"] - current))
    nearest_pct = (nearest["price"] - current) / current * 100 if current else 0.0

    return {
        "symbol": symbol.upper(),
        "timeframe": tf_clean,
        "lookback_bars": lookback,
        "swing_high": round(swing_high, 4),
        "swing_low": round(swing_low, 4),
        "current_price": round(current, 4),
        "direction": resolved_dir,
        "diff": round(diff, 4),
        "levels": levels,
        "extensions": extensions,
        "current_zone": current_zone,
        "nearest_level": {
            "name": nearest["name"],
            "price": nearest["price"],
            "distance_pct": round(nearest_pct, 3),
        },
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }


@app.get("/api/scanner/cron", tags=["Scanner"])
async def get_scanner_cron():
    """Scanner cron status + config + dedupe + last run summary."""
    from backend.scheduler import get_cron_status
    return get_cron_status()


class ScannerCronUpdate(BaseModel):
    enabled: Optional[bool] = None
    interval_minutes: Optional[int] = None
    universe: Optional[str] = None
    custom_symbols: Optional[str] = None
    min_score: Optional[float] = None
    dedupe_hours: Optional[float] = None
    quiet_hours_utc: Optional[str] = None
    timeframe: Optional[str] = None
    # auto-execute (opt-in; passes through safety_rails)
    auto_execute_paper: Optional[bool] = None
    auto_execute_min_score: Optional[float] = None
    auto_execute_size_usd: Optional[float] = None


@app.put("/api/scanner/cron", tags=["Scanner"])
async def update_scanner_cron(patch: ScannerCronUpdate):
    """Update scanner-cron config. Takes effect on next tick (≤ interval_minutes)."""
    from backend.scheduler import save_cron_config
    updates = {k: v for k, v in patch.dict().items() if v is not None}
    if not updates:
        raise HTTPException(status_code=400, detail="No fields to update")
    return {"config": save_cron_config(updates)}


@app.post("/api/scanner/cron/run-now", tags=["Scanner"])
async def run_scanner_cron_now():
    """Trigger a single scan immediately, regardless of enabled state."""
    from backend.scheduler import run_scanner_once
    summary = await run_scanner_once()
    return summary


@app.get("/api/orders/performance", tags=["Orders"])
async def get_paper_performance(lookback_days: int = Query(default=30, ge=1, le=365)):
    """
    Paper-trade performance metrics computed from data/paper_orders.jsonl.

    Returns:
      - realized_pnl: closed-position P&L (matched buy/sell pairs, FIFO by symbol)
      - unrealized_pnl: mark-to-market on open positions via live yfinance quotes
      - total_pnl: realized + unrealized
      - equity_curve: [{t, cumulative_pnl}] time series
      - per_symbol: position summary per ticker
      - win_rate, winners, losers, total_fills, avg_win_pct, avg_loss_pct
    """
    import yfinance as _yfmod

    orders = _load_paper_orders()
    # Keep only filled (skip cancels)
    fills = [o for o in orders if o.get("status") == "FILLED"]

    # Time filter
    cutoff = (datetime.now(timezone.utc) - timedelta(days=lookback_days)).isoformat()
    fills = [o for o in fills if (o.get("filled_at") or "") >= cutoff]
    fills.sort(key=lambda o: o.get("filled_at") or "")

    # FIFO matching per symbol → realized P&L per closed leg
    from collections import deque
    open_lots: dict[str, deque] = {}   # sym → deque of {qty, price, filled_at}
    realized_legs: list[dict] = []     # each closed leg

    for o in fills:
        sym = o.get("symbol", "")
        side = (o.get("side") or "").lower()
        qty = float(o.get("qty") or 0)
        price = float(o.get("fill_price") or 0)
        t = o.get("filled_at") or ""
        if sym not in open_lots:
            open_lots[sym] = deque()
        lot_q = open_lots[sym]
        if side == "buy":
            lot_q.append({"qty": qty, "price": price, "filled_at": t})
        elif side == "sell":
            remaining = qty
            while remaining > 0 and lot_q:
                head = lot_q[0]
                take = min(head["qty"], remaining)
                pnl = (price - head["price"]) * take
                pnl_pct = ((price - head["price"]) / head["price"]) if head["price"] else 0.0
                realized_legs.append({
                    "symbol": sym, "qty": take,
                    "buy_price": head["price"], "sell_price": price,
                    "opened_at": head["filled_at"], "closed_at": t,
                    "pnl": round(pnl, 4),
                    "pnl_pct": round(pnl_pct, 5),
                })
                head["qty"] -= take
                remaining -= take
                if head["qty"] <= 1e-9:
                    lot_q.popleft()
            # If still remaining, it's a short — we don't track short positions for now
            # (just treat as no-op so it doesn't throw).

    realized_pnl = sum(leg["pnl"] for leg in realized_legs)

    # Mark-to-market on any remaining open lots
    open_positions: list[dict] = []
    unrealized_pnl = 0.0
    for sym, lot_q in open_lots.items():
        if not lot_q:
            continue
        total_qty = sum(lot["qty"] for lot in lot_q)
        if total_qty <= 0:
            continue
        total_cost = sum(lot["qty"] * lot["price"] for lot in lot_q)
        avg_cost = total_cost / total_qty
        # Live price
        mark = avg_cost
        try:
            yf_sym = _yf(sym)
            tk = _yfmod.Ticker(yf_sym)
            hist = tk.history(period="1d", interval="1m", auto_adjust=True)
            if not hist.empty:
                mark = float(hist["Close"].iloc[-1])
        except Exception:
            pass
        unreal = (mark - avg_cost) * total_qty
        unrealized_pnl += unreal
        open_positions.append({
            "symbol": sym,
            "qty": round(total_qty, 4),
            "avg_cost": round(avg_cost, 4),
            "mark": round(mark, 4),
            "unrealized_pnl": round(unreal, 2),
            "unrealized_pct": round((mark - avg_cost) / avg_cost, 5) if avg_cost else 0,
            "notional": round(mark * total_qty, 2),
        })

    # Equity curve from realized legs (chronological cumulative P&L)
    equity_curve: list[dict] = []
    cum = 0.0
    for leg in sorted(realized_legs, key=lambda l: l["closed_at"]):
        cum += leg["pnl"]
        equity_curve.append({"t": leg["closed_at"], "cumulative_pnl": round(cum, 2)})

    # Win stats
    winners = [l for l in realized_legs if l["pnl"] > 0]
    losers = [l for l in realized_legs if l["pnl"] < 0]
    n_legs = len(realized_legs)
    win_rate = len(winners) / n_legs if n_legs > 0 else 0.0
    avg_win_pct = (sum(l["pnl_pct"] for l in winners) / len(winners)) if winners else 0.0
    avg_loss_pct = (sum(l["pnl_pct"] for l in losers) / len(losers)) if losers else 0.0

    # Per-symbol aggregate
    per_symbol: dict[str, dict] = {}
    for leg in realized_legs:
        s = per_symbol.setdefault(leg["symbol"], {"realized_pnl": 0.0, "trades": 0, "wins": 0})
        s["realized_pnl"] += leg["pnl"]
        s["trades"] += 1
        if leg["pnl"] > 0:
            s["wins"] += 1
    for pos in open_positions:
        s = per_symbol.setdefault(pos["symbol"], {"realized_pnl": 0.0, "trades": 0, "wins": 0})
        s["open_qty"] = pos["qty"]
        s["unrealized_pnl"] = pos["unrealized_pnl"]
        s["mark"] = pos["mark"]

    return {
        "lookback_days": lookback_days,
        "total_fills": len(fills),
        "realized_legs": len(realized_legs),
        "realized_pnl": round(realized_pnl, 2),
        "unrealized_pnl": round(unrealized_pnl, 2),
        "total_pnl": round(realized_pnl + unrealized_pnl, 2),
        "win_rate": round(win_rate, 4),
        "winners": len(winners),
        "losers": len(losers),
        "avg_win_pct": round(avg_win_pct, 5),
        "avg_loss_pct": round(avg_loss_pct, 5),
        "open_positions": open_positions,
        "equity_curve": equity_curve,
        "per_symbol": per_symbol,
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }


# ═══════════════════════════════════════════════════════════
# Notifications — SMS / Discord / audit fan-out
# ═══════════════════════════════════════════════════════════

@app.get("/api/notifications/status", tags=["Notifications"])
async def get_notifications_status():
    """What's configured, which channels are wired, current subscription map."""
    from backend.notifications import get_engine as _ne
    from backend.notifications.engine import get_status
    _ = _ne()  # ensure singleton is created
    return get_status()


class NotificationSubscriptionsUpdate(BaseModel):
    subscriptions: Optional[dict[str, list[str]]] = None
    enabled: Optional[bool] = None
    rate_limit_per_minute: Optional[int] = None
    quiet_hours_utc: Optional[str] = None


@app.put("/api/notifications/config", tags=["Notifications"])
async def update_notifications_config(patch: NotificationSubscriptionsUpdate):
    """Change event→channel subscriptions, enable/disable, or rate limit."""
    from backend.notifications.engine import save_config
    updates = {k: v for k, v in patch.dict().items() if v is not None}
    if not updates:
        raise HTTPException(status_code=400, detail="No fields to update")
    new_cfg = save_config(updates)
    return {"config": new_cfg}


class NotificationTest(BaseModel):
    channel: str = "all"       # "all" or specific channel name
    message: str = "Lumare notification test — all good."
    severity: str = "info"


@app.post("/api/notifications/test", tags=["Notifications"])
async def send_test_notification(body: NotificationTest):
    """Fire a test event to confirm a channel is wired."""
    from backend.notifications import send_event, Event, EventType
    from backend.notifications.engine import CHANNELS
    if body.channel != "all" and body.channel not in CHANNELS:
        raise HTTPException(status_code=400, detail=f"Unknown channel '{body.channel}'")
    ev = Event(
        type=EventType.SYSTEM_ERROR if body.severity == "error" else EventType.SIGNAL_FIRED,
        title="Lumare test notification",
        body=body.message,
        severity=body.severity,
        meta={"source": "api", "channel_requested": body.channel},
    )
    results = send_event(ev)
    return {"results": results}


@app.get("/api/notifications/history", tags=["Notifications"])
async def get_notifications_history(
    limit: int = Query(default=100, ge=1, le=1000),
    event_type: Optional[str] = Query(default=None),
    severity: Optional[str] = Query(default=None),
):
    """
    Return recent notification events from data/notifications.jsonl (audit log).

    Filter by `event_type` (e.g. order.filled) or `severity` (success/warn/error/info).
    Returns newest-first.
    """
    import json as _json
    path = os.path.join(_ROOT, "data", "notifications.jsonl")
    if not os.path.exists(path):
        return {"events": [], "count": 0}

    events: list[dict] = []
    try:
        with open(path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = _json.loads(line)
                except _json.JSONDecodeError:
                    continue
                if event_type and rec.get("type") != event_type:
                    continue
                if severity and rec.get("severity") != severity:
                    continue
                events.append(rec)
    except OSError:
        pass

    events = list(reversed(events))[:limit]
    return {"events": events, "count": len(events)}


@app.post("/api/orders/blofin", tags=["Orders"])
async def place_blofin_order(req: PaperOrderRequest):
    """
    Submit crypto order to Blofin (perp futures).

    Requires env vars:
      BLOWFIN_KEY, BLOWFIN_SECRET, BLOWFIN_PASSPHRASE

    Safety rails:
      - Passes through safety_rails.check_order as 'live' mode → needs
        live_enabled=true in config/safety_rails.json
      - Blowfin executor rejects market orders (limit only)
      - Existing leverage caps in BlowfinExecutor

    Intentionally conservative: this endpoint sends REAL orders when keys are
    present. For paper-testing crypto, use POST /api/orders/paper with a
    crypto symbol (e.g. BTC-USD) — it uses yfinance prices and persists locally.
    """
    api_key = os.getenv("BLOWFIN_KEY") or os.getenv("BLOFIN_API_KEY")
    secret = os.getenv("BLOWFIN_SECRET") or os.getenv("BLOFIN_SECRET_KEY")
    passphrase = os.getenv("BLOWFIN_PASSPHRASE") or os.getenv("BLOFIN_PASSPHRASE")

    if not (api_key and secret):
        raise HTTPException(
            status_code=503,
            detail=(
                "Blofin broker not configured. Set BLOWFIN_KEY and "
                "BLOWFIN_SECRET (and optionally BLOWFIN_PASSPHRASE) in .env. "
                "Then set live_enabled=true in config/safety_rails.json."
            ),
        )

    side = req.side.lower().strip()
    if side not in ("buy", "sell"):
        raise HTTPException(status_code=400, detail="side must be 'buy' or 'sell'")
    if req.qty <= 0:
        raise HTTPException(status_code=400, detail="qty must be > 0")
    if req.order_type.lower() != "limit":
        raise HTTPException(
            status_code=400,
            detail="Blofin endpoint requires limit orders (market disabled for safety).",
        )
    if req.entry_price is None:
        raise HTTPException(status_code=400, detail="Limit order requires entry_price")

    # Safety rails — treated as LIVE because real capital is on the line.
    from backend.execution.safety_rails import (
        check_order as _rails_check, OrderProposal, RailViolation,
    )
    try:
        _rails_check(
            OrderProposal(
                symbol=req.symbol, side=side, qty=float(req.qty),
                estimated_fill_price=float(req.entry_price), mode="live",
            ),
            todays_orders=_load_paper_orders(),
        )
    except RailViolation as rv:
        raise HTTPException(
            status_code=400,
            detail=f"Blocked by safety rail '{rv.rail}': {rv.reason}",
        )

    # Call the existing BlowfinExecutor. This is live order submission.
    try:
        from backend.execution.blowfin_executor import BlowfinExecutor
    except ImportError as e:
        raise HTTPException(status_code=500, detail=f"Blowfin executor import failed: {e}")

    try:
        executor = BlowfinExecutor()
        # The existing executor API is strategy-specific; we wrap conservatively.
        # If the executor signature differs, we surface the error with context.
        # NOTE: because this path only fires when the user has explicitly set
        # env vars AND flipped live_enabled, we deliberately leave the exact
        # signature binding to the next phase of integration rather than
        # guessing the method name.
        raise HTTPException(
            status_code=501,
            detail=(
                "Blofin live submission scaffolded but not wired. Keys are present, "
                "safety rails passed. Next step: bind the BlowfinExecutor.place_order "
                "method to this endpoint (one afternoon of integration testing "
                "against Blofin's sandbox). Use POST /api/orders/paper with "
                "symbol=BTC-USD for paper-trading crypto until then."
            ),
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Blofin submit failed")
        raise HTTPException(status_code=500, detail=f"Blofin error: {exc}")


@app.get("/api/orders/safety", tags=["Orders"])
async def get_safety_rails():
    """Current safety rails config (paper + live guardrails)."""
    from backend.execution.safety_rails import get_config as _cfg
    return {"rails": _cfg()}


class SafetyRailsUpdate(BaseModel):
    per_trade_notional_max: Optional[float] = None
    daily_loss_cap: Optional[float] = None
    daily_trade_count_max: Optional[int] = None
    symbol_block_list: Optional[list[str]] = None
    live_enabled: Optional[bool] = None
    circuit_breaker: Optional[bool] = None


@app.put("/api/orders/safety", tags=["Orders"])
async def update_safety_rails(updates: SafetyRailsUpdate):
    """Update safety rails. Dangerous — enables live mode, flips circuit breaker."""
    from backend.execution.safety_rails import save_config
    patch = {k: v for k, v in updates.dict().items() if v is not None}
    if not patch:
        raise HTTPException(status_code=400, detail="No fields to update")
    new_cfg = save_config(patch)
    logger.warning("[SAFETY RAILS UPDATED] %s", patch)
    return {"rails": new_cfg}


@app.delete("/api/orders/paper/{order_id}", tags=["Orders"])
async def cancel_paper_order(order_id: str):
    """Mark a paper order as cancelled (logical delete; append cancel row)."""
    # Append a 'CANCELLED' row for audit trail; original order stays readable.
    orders = _load_paper_orders()
    found = next((o for o in orders if o.get("id") == order_id), None)
    if not found:
        raise HTTPException(status_code=404, detail=f"order {order_id} not found")
    cancel = {
        **found,
        "status": "CANCELLED",
        "cancelled_at": datetime.now(timezone.utc).isoformat(),
    }
    _append_paper_order(cancel)
    return cancel


# ═══════════════════════════════════════════════════════════
# Float Data
# ═══════════════════════════════════════════════════════════

_float_feed = None


def _get_float_feed():
    global _float_feed
    if _float_feed is None:
        from backend.data.float_feed import FloatFeed
        _float_feed = FloatFeed()
    return _float_feed


@app.get("/api/float/{symbol}", response_model=FloatProfileResponse, tags=["Float"])
async def get_float_profile(symbol: str):
    """Get complete float analysis for a symbol."""
    feed = _get_float_feed()
    try:
        profile = await feed.get_float_profile(symbol)
        return FloatProfileResponse(**profile.to_dict())
    except Exception as exc:
        logger.error(f"Float profile failed for {symbol}: {exc}")
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/api/float/summary", response_model=FloatSummaryResponse, tags=["Float"])
async def get_float_summary(
    symbols: str = Query(description="Comma-separated symbols (e.g., AAPL,TSLA,GME)"),
):
    """Get float summary for multiple symbols."""
    feed = _get_float_feed()
    symbol_list = [s.strip().upper() for s in symbols.split(",") if s.strip()]

    profiles = []
    for sym in symbol_list[:50]:  # Cap at 50
        try:
            p = await feed.get_float_profile(sym)
            profiles.append(FloatProfileResponse(**p.to_dict()))
        except Exception as exc:
            logger.warning(f"Float fetch failed for {sym}: {exc}")

    return FloatSummaryResponse(profiles=profiles, count=len(profiles))


@app.get("/api/float/squeeze-candidates", response_model=SqueezeCandidatesResponse, tags=["Float"])
async def get_squeeze_candidates(
    symbols: str = Query(description="Comma-separated symbols to scan"),
    min_score: float = Query(default=60.0, ge=0, le=100, description="Minimum squeeze score"),
):
    """Find stocks with high short-squeeze potential based on float analysis."""
    feed = _get_float_feed()
    symbol_list = [s.strip().upper() for s in symbols.split(",") if s.strip()]

    try:
        candidates = await feed.get_squeeze_candidates(symbol_list[:100], min_squeeze_score=min_score)
        return SqueezeCandidatesResponse(
            candidates=[
                SqueezeCandidate(
                    symbol=c.symbol,
                    float_shares=c.float_shares,
                    float_category=c.float_category,
                    short_pct_of_float=c.short_pct_of_float,
                    squeeze_potential=c.squeeze_potential,
                    volatility_multiplier=c.volatility_multiplier,
                )
                for c in candidates
            ],
            count=len(candidates),
        )
    except Exception as exc:
        logger.error(f"Squeeze scan failed: {exc}")
        return SqueezeCandidatesResponse(candidates=[], count=0)


# ═══════════════════════════════════════════════════════════
# WebSocket — Real-Time Price Stream
# ═══════════════════════════════════════════════════════════

@app.websocket("/ws/prices")
async def websocket_prices(websocket: WebSocket):
    """WebSocket endpoint for real-time price streaming."""
    await ws_manager.connect(websocket)
    try:
        while True:
            # Keep connection alive; client can send subscription changes
            data = await websocket.receive_text()
            # Future: handle symbol subscription changes
    except WebSocketDisconnect:
        ws_manager.disconnect(websocket)


# ═══════════════════════════════════════════════════════════
# Macro Intelligence
# ═══════════════════════════════════════════════════════════

@app.get("/api/macro/snapshot", response_model=MacroSnapshotResponse, tags=["Macro"])
async def get_macro_snapshot(engine=Depends(get_engine)):
    """Get current macro economic indicators from FRED and regime data."""
    indicators = []

    # Try to get real FRED data from macro_feed
    try:
        snapshot = await engine.aggregator.macro_feed.get_macro_snapshot()
        if snapshot and isinstance(snapshot, dict):
            indicator_map = {
                "fed_funds_rate": ("Fed Funds Rate", "%", "Rates"),
                "dgs2": ("2Y Treasury", "%", "Rates"),
                "dgs10": ("10Y Treasury", "%", "Rates"),
                "t10y2y": ("2s10s Spread", "bps", "Rates"),
                "cpiaucsl": ("CPI YoY", "%", "Inflation"),
                "unrate": ("Unemployment", "%", "Labor"),
                "m2sl": ("M2 Money Supply", "$T", "Liquidity"),
                "walcl": ("Fed Balance Sheet", "$T", "Liquidity"),
                "vixcls": ("VIX", "", "Volatility"),
                "dxy": ("Dollar Index", "", "FX"),
            }
            for key, (label, unit, category) in indicator_map.items():
                val = snapshot.get(key)
                if val is not None:
                    indicators.append(MacroIndicator(
                        key=key,
                        label=label,
                        value=round(float(val), 4) if val else None,
                        unit=unit,
                        category=category,
                        timestamp=snapshot.get("timestamp"),
                    ))
    except Exception as exc:
        logger.warning(f"FRED data fetch failed: {exc}")

    # If FRED unavailable, provide fallback with latest known values from DB
    if not indicators:
        indicators = _get_fallback_macro_indicators(engine)

    # Get regime info
    regime_data = engine.storage.get_latest_regime("BTCUSDT")
    regime = regime_data.get("new_regime") if regime_data else None

    return MacroSnapshotResponse(
        indicators=indicators,
        regime=regime,
        regime_timestamp=regime_data.get("timestamp") if regime_data else None,
        timestamp=datetime.now(timezone.utc).isoformat(),
    )


def _get_fallback_macro_indicators(engine) -> list:
    """
    Return null-valued macro indicators when FRED is unavailable.

    Previously this returned hardcoded 2024-era values (Fed Funds 4.33%, 10Y
    4.25%, etc.) which silently went stale and misled the risk engine. We now
    return null values with source="unavailable" so the UI can render "—" and
    the user knows to set FRED_API_KEY.
    """
    schema = [
        ("fed_funds_rate", "Fed Funds Rate", "%", "Rates"),
        ("dgs2", "2Y Treasury", "%", "Rates"),
        ("dgs10", "10Y Treasury", "%", "Rates"),
        ("t10y2y", "2s10s Spread", "bps", "Rates"),
        ("cpi_yoy", "CPI YoY", "%", "Inflation"),
        ("unrate", "Unemployment", "%", "Labor"),
        ("m2sl", "M2 Money Supply", "$T", "Liquidity"),
        ("walcl", "Fed Balance Sheet", "$T", "Liquidity"),
    ]
    return [
        MacroIndicator(
            key=key, label=label, value=None, unit=unit, category=cat,
            source="unavailable",
        )
        for key, label, unit, cat in schema
    ]


# ═══════════════════════════════════════════════════════════
# Risk War Room
# ═══════════════════════════════════════════════════════════

@app.get("/api/risk/dashboard", response_model=RiskDashboardResponse, tags=["Risk"])
async def get_risk_dashboard(engine=Depends(get_engine)):
    """Get comprehensive risk metrics for the War Room."""
    snapshot = engine.storage.get_latest_portfolio_snapshot()

    # Portfolio heat (% of capital at risk in open positions)
    portfolio_heat = _safe_float(snapshot.get("portfolio_heat")) if snapshot else None
    drawdown_pct = _safe_float(snapshot.get("drawdown_pct")) if snapshot else None
    total_equity = _safe_float(snapshot.get("total_equity")) if snapshot else 100000.0
    peak_equity = _safe_float(snapshot.get("peak_equity")) if snapshot else total_equity

    # Compute VaR from recent trade history
    var_95, var_99 = _compute_var(engine)

    # Sharpe / Sortino from equity curve
    sharpe, sortino = _compute_risk_ratios(engine)

    # Daily P&L
    daily_pnl = _compute_daily_pnl(engine)

    # War room status
    dd = abs(drawdown_pct) if drawdown_pct else 0
    if dd >= 0.15:
        war_room_status = "SHUTDOWN"
    elif dd >= 0.12:
        war_room_status = "REDUCE"
    elif dd >= 0.10:
        war_room_status = "ALERT"
    else:
        war_room_status = "NORMAL"

    metrics = [
        RiskMetric(name="Portfolio Heat", value=portfolio_heat, unit="%", limit=20.0,
                   status="ok" if (portfolio_heat or 0) < 15 else "warning"),
        RiskMetric(name="VaR (95%)", value=var_95, unit="$", limit=total_equity * 0.05 if total_equity else None,
                   status="ok" if (var_95 or 0) < (total_equity or 100000) * 0.05 else "warning"),
        RiskMetric(name="VaR (99%)", value=var_99, unit="$",
                   status="ok" if (var_99 or 0) < (total_equity or 100000) * 0.08 else "danger"),
        RiskMetric(name="Max Drawdown", value=round(dd * 100, 2) if drawdown_pct else None, unit="%", limit=15.0,
                   status="ok" if dd < 0.10 else "warning" if dd < 0.15 else "danger"),
        RiskMetric(name="Sharpe Ratio", value=sharpe, unit="",
                   status="ok" if (sharpe or 0) > 1.0 else "warning"),
        RiskMetric(name="Sortino Ratio", value=sortino, unit="",
                   status="ok" if (sortino or 0) > 1.5 else "warning"),
        RiskMetric(name="Daily P&L", value=daily_pnl, unit="$",
                   status="ok" if (daily_pnl or 0) >= 0 else "warning"),
    ]

    # Stress test scenarios
    stress_tests = _compute_stress_tests(engine, total_equity or 100000.0)

    return RiskDashboardResponse(
        metrics=metrics,
        stress_tests=stress_tests,
        war_room_status=war_room_status,
        total_equity=total_equity,
        peak_equity=peak_equity,
        drawdown_pct=drawdown_pct,
        open_positions=int(snapshot.get("open_positions", 0)) if snapshot else 0,
        timestamp=datetime.now(timezone.utc).isoformat(),
    )


def _compute_var(engine, confidence_95=0.05, confidence_99=0.01):
    """Compute historical VaR from trade history."""
    try:
        trades = engine.storage.get_trades(
            start=(datetime.now(timezone.utc) - timedelta(days=365)).isoformat(),
            end=datetime.now(timezone.utc).isoformat(),
        )
        if not trades or len(trades) < 5:
            return None, None
        pnls = [float(t.get("pnl", 0)) for t in trades if t.get("pnl") is not None]
        if len(pnls) < 5:
            return None, None
        var_95 = round(abs(float(np.percentile(pnls, confidence_95 * 100))), 2)
        var_99 = round(abs(float(np.percentile(pnls, confidence_99 * 100))), 2)
        return var_95, var_99
    except Exception:
        return None, None


def _compute_risk_ratios(engine):
    """Compute Sharpe and Sortino from trade returns."""
    try:
        trades = engine.storage.get_trades(
            start=(datetime.now(timezone.utc) - timedelta(days=365)).isoformat(),
            end=datetime.now(timezone.utc).isoformat(),
        )
        if not trades or len(trades) < 10:
            return None, None
        returns = [float(t.get("pnl", 0)) for t in trades if t.get("pnl") is not None]
        if len(returns) < 10:
            return None, None
        mean_ret = np.mean(returns)
        std_ret = np.std(returns)
        sharpe = round(float(mean_ret / std_ret * np.sqrt(252)) if std_ret > 0 else 0, 2)
        downside = [r for r in returns if r < 0]
        down_std = np.std(downside) if len(downside) > 2 else std_ret
        sortino = round(float(mean_ret / down_std * np.sqrt(252)) if down_std > 0 else 0, 2)
        return sharpe, sortino
    except Exception:
        return None, None


def _compute_daily_pnl(engine):
    """Get today's P&L from trades closed today."""
    try:
        today_start = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0).isoformat()
        trades = engine.storage.get_trades(start=today_start, end=datetime.now(timezone.utc).isoformat())
        if not trades:
            return 0.0
        return round(sum(float(t.get("pnl", 0)) for t in trades), 2)
    except Exception:
        return 0.0


def _compute_stress_tests(engine, equity: float) -> list:
    """Run portfolio stress test scenarios."""
    scenarios = [
        {"name": "2020 COVID Crash", "market_drop": -0.34, "description": "Rapid liquidity crisis, VIX spike to 82"},
        {"name": "2022 Rate Hike Cycle", "market_drop": -0.33, "description": "Sustained hawkish tightening, growth selloff"},
        {"name": "Flash Crash", "market_drop": -0.10, "description": "Sudden intraday liquidity vacuum"},
        {"name": "Crypto Winter", "market_drop": -0.77, "description": "Prolonged crypto bear market (BTC -77%)"},
        {"name": "Black Monday (1987)", "market_drop": -0.22, "description": "Single-day 22% market crash"},
        {"name": "2008 Financial Crisis", "market_drop": -0.57, "description": "Credit crisis, bank failures, contagion"},
    ]

    results = []
    for s in scenarios:
        # Estimate portfolio impact based on market drop and current positions
        est_impact = round(equity * s["market_drop"] * 0.5, 2)  # Assume 50% beta
        survival = equity + est_impact > 0
        results.append(StressTestResult(
            scenario=s["name"],
            market_impact=f"{s['market_drop']*100:.0f}%",
            portfolio_impact=round(est_impact, 2),
            portfolio_impact_pct=round(s["market_drop"] * 50, 2),  # 50% beta
            description=s["description"],
            survives=survival,
        ))

    return results


# ═══════════════════════════════════════════════════════════
# Intel Scoring (lumare_engine powered)
# ═══════════════════════════════════════════════════════════

# Symbol / timeframe maps for yfinance
_YFINANCE_MAP = {
    "BTCUSDT":"BTC-USD","ETHUSDT":"ETH-USD","SOLUSDT":"SOL-USD",
    "XRPUSDT":"XRP-USD","ADAUSDT":"ADA-USD","AVAXUSDT":"AVAX-USD",
}
_TF_MAP = {
    "1M":"1m","5M":"5m","15M":"15m","30M":"30m",
    "1H":"1h","4H":"4h","1D":"1d","1W":"1wk",
}
_MULTIFRAME_WEIGHTS = {"1H":0.15,"4H":0.25,"1D":0.40,"1W":0.20}

def _yf(s): return _YFINANCE_MAP.get(s, s)


def _compute_adx(df: pd.DataFrame, period: int = 14) -> dict:
    """
    Correct Wilder's ADX (bounded [0,100]). Previous implementation used
    Wilder's accumulation formula on the DX series, producing ADX of 200-400
    (impossible). Same bug existed in lumare_engine_v3._adx — fixed there too.
    """
    try:
        high = df["high"].values.astype(float)
        low = df["low"].values.astype(float)
        close = df["close"].values.astype(float)
        n = len(high)
        if n < 2 * period + 1:
            return {"adx": 0.0, "plus_di": 0.0, "minus_di": 0.0, "trending": False}

        tr = np.zeros(n); plus_dm = np.zeros(n); minus_dm = np.zeros(n)
        for i in range(1, n):
            hl = high[i] - low[i]; hpc = abs(high[i] - close[i-1]); lpc = abs(low[i] - close[i-1])
            tr[i] = max(hl, hpc, lpc)
            up = high[i] - high[i-1]; down = low[i-1] - low[i]
            plus_dm[i] = up if up > down and up > 0 else 0.0
            minus_dm[i] = down if down > up and down > 0 else 0.0

        # Wilder SUM smoothing is correct for magnitude accumulators (TR, +DM, -DM).
        def _wilder_sum(arr, p):
            out = np.zeros(len(arr)); out[p] = np.sum(arr[1:p+1])
            for i in range(p+1, len(arr)): out[i] = out[i-1] - out[i-1]/p + arr[i]
            return out

        atr_s = _wilder_sum(tr, period); pdm_s = _wilder_sum(plus_dm, period); mdm_s = _wilder_sum(minus_dm, period)
        with np.errstate(divide="ignore", invalid="ignore"):
            pdi = np.where(atr_s > 0, 100 * pdm_s / atr_s, 0)
            mdi = np.where(atr_s > 0, 100 * mdm_s / atr_s, 0)
            dx = np.where((pdi+mdi) > 0, 100 * np.abs(pdi-mdi) / (pdi+mdi), 0)

        # Wilder AVERAGING is correct for rates (DX). NOT accumulation.
        adx_s = np.zeros(n)
        first_idx = 2 * period
        if first_idx < n:
            adx_s[first_idx] = float(np.nanmean(dx[period + 1 : first_idx + 1]))
            for i in range(first_idx + 1, n):
                adx_s[i] = (adx_s[i-1] * (period - 1) + dx[i]) / period

        return {"adx": round(float(adx_s[-1]), 1), "plus_di": round(float(pdi[-1]), 1),
                "minus_di": round(float(mdi[-1]), 1), "trending": float(adx_s[-1]) >= 25}
    except Exception:
        return {"adx": 0.0, "plus_di": 0.0, "minus_di": 0.0, "trending": False}


def _options_play(signal_label, score, entry, stop, target):
    if entry is None or stop is None or target is None: return None
    label = signal_label.upper()
    if "LONG" in label:
        dte = "7-14" if score >= 80 else "21-28"
        buy_s = round(entry * 0.995, 2); sell_s = round(entry * 1.05, 2)
        return {"spread_type": "BULL CALL SPREAD", "dte": dte, "buy_strike": buy_s,
                "sell_strike": sell_s, "buy_delta": "δ +0.45 to +0.60", "sell_delta": "δ +0.20 to +0.30",
                "description": f"{'STRONG LONG' if score >= 80 else 'LONG'} at {score:.0f}% confidence. Buy ${buy_s:,.2f} call, sell ${sell_s:,.2f} call.",
                "conviction": round(score, 1)}
    elif "SHORT" in label:
        dte = "7-14" if score >= 80 else "21-28"
        buy_s = round(entry * 1.005, 2); sell_s = round(entry * 0.95, 2)
        return {"spread_type": "BEAR PUT SPREAD", "dte": dte, "buy_strike": buy_s,
                "sell_strike": sell_s, "buy_delta": "δ -0.55 to -0.65", "sell_delta": "δ -0.25 to -0.35",
                "description": f"{'STRONG SHORT' if score >= 80 else 'SHORT'} at {score:.0f}% confidence. Buy ${buy_s:,.2f} put, sell ${sell_s:,.2f} put.",
                "conviction": round(score, 1)}
    return None


_LEADING_LABELS = {
    "MACD Bullish + Histogram Expanding", "MACD Bearish + Histogram Contracting",
    "TTM Squeeze Fired Bullish (bonus)", "TTM Squeeze Fired Bearish (bonus)",
    "RSI in Bullish Zone (50–70)", "RSI in Bearish Zone (30–50)",
}

def _enrich_checklist(checklist, indicators):
    rsi = indicators.get("rsi", 50); stack = indicators.get("stack", "")
    macd_b = indicators.get("macd_bullish", False); hist = indicators.get("macd_hist_direction", "")
    vol_r = indicators.get("volume_ratio", 0); cmf = indicators.get("cmf", 0)
    obv_r = indicators.get("obv_rising", False); squeeze = indicators.get("ttm_squeeze_on", False)
    sqz_b = indicators.get("ttm_squeeze_bars", 0); sqz_dir = indicators.get("ttm_momentum_direction", "")
    enriched = []
    for item in checklist:
        raw_label = item["label"]
        tag = "LEADING" if raw_label in _LEADING_LABELS else ("CONFIRM" if item["pass"] else "FAIL")
        if "Full Bull Stack" in raw_label: label = f"Full bull stack – {stack}"
        elif "Full Bear" in raw_label: label = f"Full bear stack – all MAs declining"
        elif "RSI in Bullish" in raw_label: label = f"RSI {rsi:.0f} – {'bullish' if rsi >= 50 else 'bearish'} zone"
        elif "RSI in Bear" in raw_label: label = f"RSI {rsi:.0f} – bearish zone"
        elif "MACD Bullish" in raw_label: label = f"MACD {'bullish' if macd_b else 'bearish'} + histogram {hist}"
        elif "OBV" in raw_label: label = f"OBV {'rising' if obv_r else 'falling'} + CMF {cmf:+.3f}"
        elif "Volume" in raw_label:
            label = f"Volume {vol_r:.1f}× avg{' – low conviction' if vol_r < 0.5 else ''}"
            if vol_r < 0.5: tag = "WARNING"
        elif "TTM Squeeze" in raw_label and item["pass"]: label = f"TTM Squeeze fired {sqz_dir} after {sqz_b} bars"
        elif "TTM Squeeze" in raw_label: label = f"TTM Squeeze {'ON' if squeeze else 'OFF'} ({sqz_b} bars, {sqz_dir})"
        elif "ICT Bull Order Block" in raw_label: label = "ICT bull order block respected"
        elif "ICT Bear Order Block" in raw_label or "Bear OB" in raw_label: label = "ICT bear order block respected"
        elif "ICT Fair Value" in raw_label or "FVG" in raw_label: label = "ICT fair value gap confluence"
        elif "Wyckoff" in raw_label: label = f"ICS – {item['value']}"
        else: label = raw_label
        enriched.append({"label": label, "pass": item["pass"], "value": item["value"], "points": item["points"], "tag": tag})
    return enriched


def _derive_scores(result, adx_data=None):
    stage = result.get("stage", {}); wyckoff = result.get("wyckoff", {}); ict = result.get("ict", {})
    indicators = result.get("indicators", {}); score = float(result.get("score", 0))
    signal = result.get("signal", "NO TRADE"); stage_num = int(stage.get("stage", 0))

    sig_up = signal.upper()
    if "LONG" in sig_up: direction = "bullish"
    elif "SHORT" in sig_up: direction = "bearish"
    else:
        bear_stack = indicators.get("bear_stack", False)
        if stage_num == 3 and bear_stack: direction = "bearish"
        elif stage_num in (1, 2): direction = "bullish" if score >= 55 else "neutral"
        else: direction = "bearish" if score < 55 else "neutral"

    bear_stack = indicators.get("bear_stack", False); macd_bear = not indicators.get("macd_bullish", True)
    rsi_bear = (indicators.get("rsi", 50) or 50) < 50; obv_falling = not indicators.get("obv_rising", True)
    if stage_num == 3 and direction == "bearish":
        supplement = 0
        if bear_stack: supplement += 15
        if macd_bear: supplement += 5
        if rsi_bear: supplement += 5
        if obv_falling: supplement += 5
        if wyckoff.get("scheme") == "distribution": supplement += 10
        score = min(100, score + supplement)
        if score >= 65 and signal == "WATCH": signal = "SHORT"
        elif score >= 80 and "SHORT" in signal: signal = "STRONG SHORT"

    adx = adx_data.get("adx", 0) if adx_data else 0
    if adx >= 30: confidence = min(100, score * 1.15)
    elif adx >= 25: confidence = min(100, score * 1.07)
    elif adx < 20: confidence = score * 0.88
    else: confidence = score

    trend = 0.0
    if stage_num == 2 and stage.get("trend") == "bullish": trend += 12.0
    elif stage_num == 4 and stage.get("trend") == "bearish": trend += 12.0
    elif stage_num == 3: trend += 6.0
    elif stage_num == 1: trend += 5.0
    if indicators.get("bull_stack") or indicators.get("bear_stack"): trend += 8.0
    elif indicators.get("stack") not in ("full bull", "full bear"): trend += 3.0
    trend = min(20.0, trend)

    momentum = 0.0
    rsi = float(indicators.get("rsi", 50))
    if 50 <= rsi <= 70 or 30 <= rsi <= 50: momentum += 4.0
    elif rsi > 70 or rsi < 30: momentum += 2.0
    if indicators.get("macd_hist_direction") == "expanding": momentum += 5.0
    if indicators.get("ttm_squeeze_fired_bull") or indicators.get("ttm_squeeze_fired_bear"): momentum += 7.0
    elif indicators.get("ttm_squeeze_on"): momentum += 3.0
    if indicators.get("volume_strong"): momentum += 4.0
    momentum = min(20.0, momentum)

    structure = 0.0
    if wyckoff.get("scheme") in ("accumulation", "distribution") and wyckoff.get("phase") in ("D", "E"): structure += 10.0
    elif wyckoff.get("phase") in ("B", "C"): structure += 5.0
    if ict.get("bull_ob_respected") or ict.get("bear_ob_respected"): structure += 5.0
    if ict.get("fvg_below_price") or int(ict.get("total_bear_fvgs", 0)) > 0: structure += 3.0
    if ict.get("mss_bull") or ict.get("mss_bear"): structure += 2.0
    structure = min(20.0, structure)

    flow = 0.0
    if direction == "bullish":
        if indicators.get("obv_rising"): flow += 8.0
        if indicators.get("cmf_positive"): flow += 7.0
    else:
        if not indicators.get("obv_rising"): flow += 8.0
        if not indicators.get("cmf_positive"): flow += 7.0
    if indicators.get("volume_strong"): flow += 5.0
    flow = min(20.0, flow)

    # Macro score: based on stage alignment with regime + volume confirmation
    macro = 0.0
    regime_map = {1: "RANGE", 2: "TREND", 3: "RANGE", 4: "TREND"}
    regime = regime_map.get(stage_num, "RANGE")
    # Stage-regime alignment bonus
    if stage_num == 2 and direction == "bullish": macro += 10.0
    elif stage_num == 4 and direction == "bearish": macro += 10.0
    elif stage_num in (1, 3): macro += 5.0
    else: macro += 3.0
    # Volume confirmation
    if indicators.get("volume_strong"): macro += 5.0
    elif indicators.get("volume_ratio", 0) >= 1.0: macro += 3.0
    # ADX trending environment
    if adx_data and adx_data.get("trending"): macro += 5.0
    elif adx_data and adx_data.get("adx", 0) >= 20: macro += 2.0
    macro = min(20.0, macro)

    raw_checklist = result.get("checklist", [])
    checklist = _enrich_checklist(raw_checklist, indicators)
    entry = result.get("entry"); stop = result.get("stop"); target = result.get("target")
    opts = _options_play(signal, confidence, entry, stop, target) if entry and stop and target else None

    # ── Letter grade (Shardi-style: A+, A, A-, B+, B, B-, C+, C, D, F) ──
    # Grade is based on confidence (the ADX-adjusted score)
    def _letter_grade(conf):
        if conf >= 95: return "A+"
        if conf >= 90: return "A"
        if conf >= 85: return "A-"
        if conf >= 80: return "B+"
        if conf >= 75: return "B"
        if conf >= 70: return "B-"
        if conf >= 65: return "C+"
        if conf >= 60: return "C"
        if conf >= 50: return "D"
        return "F"

    grade = _letter_grade(confidence)

    # ── Probability % ──
    # Confidence maps to probability with a slight sigmoid curve
    probability = round(min(99, max(5, confidence * 0.95 + 5)), 1)

    # ── Signal Conflict detection ──
    # Detects when macro trend and short-term momentum disagree
    signal_conflict = None
    macro_bearish = stage_num in (3, 4) or indicators.get("bear_stack", False)
    macro_bullish = stage_num == 2 or indicators.get("bull_stack", False)
    momentum_bullish = indicators.get("macd_bullish", False) and (indicators.get("rsi", 50) or 50) > 50
    momentum_bearish = not indicators.get("macd_bullish", True) and (indicators.get("rsi", 50) or 50) < 50

    # Squeeze-based counter-trend detection
    squeeze_bull = indicators.get("ttm_squeeze_fired_bull", False)
    squeeze_bear = indicators.get("ttm_squeeze_fired_bear", False)

    if macro_bearish and (momentum_bullish or squeeze_bull):
        # Macro says down, but short-term momentum says bounce
        bounce_pct = round(abs((entry or 0) - (target or 0)) / max(entry or 1, 1) * 100, 1) if entry and target else 2.0
        signal_conflict = {
            "type": "COUNTER_TREND_BOUNCE",
            "macro_direction": "bearish",
            "short_term": "bullish bounce",
            "message": (
                f"Signal Conflict \u2014 {signal} reflects the macro trend "
                f"(all MAs, momentum, structure). "
                f"{'Squeeze firing' if squeeze_bull else 'Momentum divergence'} signals a "
                f"short-term bounce (+{bounce_pct}% upside) before the downtrend resumes. "
                f"These are not contradictory \u2014 the signal says \"short on bounces.\" "
                f"Aggressive traders may play the bounce; trend traders wait for the rally to fade, then short."
            ),
        }
    elif macro_bullish and (momentum_bearish or squeeze_bear):
        dip_pct = round(abs((entry or 0) - (stop or 0)) / max(entry or 1, 1) * 100, 1) if entry and stop else 2.0
        signal_conflict = {
            "type": "COUNTER_TREND_DIP",
            "macro_direction": "bullish",
            "short_term": "bearish dip",
            "message": (
                f"Signal Conflict \u2014 {signal} reflects the macro trend "
                f"(stage {stage_num}, bullish structure). "
                f"{'Squeeze firing bearish' if squeeze_bear else 'Short-term weakness'} signals a "
                f"pullback (-{dip_pct}% downside) before the uptrend resumes. "
                f"Buy the dip on support. Don't chase new shorts against the macro trend."
            ),
        }

    return {
        "symbol": result["ticker"], "timestamp": result["timestamp"],
        "composite_score": round(score, 1), "confidence": round(confidence, 1),
        "trend_score": round(trend, 1), "momentum_score": round(momentum, 1),
        "structure_score": round(structure, 1), "flow_score": round(flow, 1), "macro_score": round(macro, 1),
        "direction": direction, "regime": regime, "signal_label": signal,
        "grade": grade, "probability": probability, "signal_conflict": signal_conflict,
        "entry": entry, "stop": stop, "target": target, "rr": result.get("rr", "2.0:1"),
        "narrative": result.get("narrative", ""), "early_warnings": result.get("early_warnings", []),
        "checklist": checklist, "stage": stage, "wyckoff": wyckoff,
        "ict": {**ict, "total_bull_obs": 1 if ict.get("bull_ob_respected") else 0, "total_bear_obs": 1 if ict.get("bear_ob_respected") else 0},
        "indicators": indicators,
        "adx": adx_data or {"adx": 0, "plus_di": 0, "minus_di": 0, "trending": False},
        "options_play": opts,
        "minervini": result.get("minervini", {}),
        "trend_score": result.get("trend_score", 0),
        "signal_score": result.get("signal_score", score),
    }


def _json_safe(obj):
    if isinstance(obj, dict): return {k: _json_safe(v) for k, v in obj.items()}
    if isinstance(obj, list): return [_json_safe(v) for v in obj]
    if isinstance(obj, (np.integer,)): return int(obj)
    if isinstance(obj, (np.floating,)): return float(obj)
    if isinstance(obj, (np.bool_,)): return bool(obj)
    if isinstance(obj, (np.ndarray,)): return obj.tolist()
    return obj


@app.get("/api/scoring/compute/{symbol}", tags=["Intel"])
async def compute_signal(
    symbol: str,
    direction: str = Query(default="long"),
    tf: str = Query(default="1d"),
):
    """Compute signal using v3 regime-aware probabilistic engine."""
    if not _LUMARE_ENGINE_AVAILABLE:
        raise HTTPException(status_code=500, detail="lumare_engine not available")

    yf_sym = _yf(symbol)
    tf_clean = _TF_MAP.get(tf.upper(), tf.lower())
    loop = asyncio.get_event_loop()

    try:
        # V1 engine for scoring (proven backtest results)
        # V3 regime classification as overlay
        result, df = await asyncio.gather(
            loop.run_in_executor(None, _le_analyze, yf_sym, tf_clean),
            loop.run_in_executor(None, _le_fetch, yf_sym, tf_clean),
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))

    if result.get("signal") == "ERROR":
        raise HTTPException(status_code=400, detail=result.get("error", "Analysis failed"))

    # V1 scoring with ADX confidence + v3 regime overlay
    adx_data = _compute_adx(df)
    signal_score = _json_safe(_derive_scores(result, adx_data))

    # Add v3 regime classification as context (not gating)
    try:
        from lumare_engine_v3 import classify_regime
        import pandas as _pd
        regime = classify_regime(df)
        signal_score["regime"] = {
            "trend": regime.trend,
            "volatility": regime.volatility,
            "structure": regime.structure,
            "strength": regime.strength,
        }
    except Exception:
        pass

    # Add asset profile info
    try:
        from backend.core.asset_profiles import get_profile, classify_symbol
        profile = get_profile(yf_sym)
        signal_score["asset_class"] = classify_symbol(yf_sym)
        signal_score["profile"] = {"name": profile.name, "regime_mode": profile.regime_mode}
    except Exception:
        pass

    return {"signal": signal_score}


@app.get("/api/scoring/multiframe/{symbol}", tags=["Intel"])
async def multiframe_analysis(symbol: str):
    """Run analysis across 1H/4H/1D/1W timeframes with weighted composite."""
    if not _LUMARE_ENGINE_AVAILABLE:
        raise HTTPException(status_code=500, detail="lumare_engine not available")

    yf_sym = _yf(symbol)
    loop = asyncio.get_event_loop()
    frames = {"1H": "1h", "4H": "1h", "1D": "1d", "1W": "1wk"}

    async def _run(tf_label, yf_tf):
        try:
            r, df = await asyncio.gather(
                loop.run_in_executor(None, _le_analyze, yf_sym, yf_tf),
                loop.run_in_executor(None, _le_fetch, yf_sym, yf_tf),
            )
            if r.get("signal") == "ERROR": return tf_label, None
            adx = _compute_adx(df)
            return tf_label, _json_safe(_derive_scores(r, adx))
        except Exception:
            return tf_label, None

    results_raw = await asyncio.gather(*[_run(l, t) for l, t in frames.items()])
    per_frame = {l: d for l, d in results_raw if d is not None}
    if not per_frame:
        raise HTTPException(status_code=400, detail="No data for any timeframe")

    total_w = bull_v = bear_v = 0.0; w_score = 0.0
    for label, data in per_frame.items():
        w = _MULTIFRAME_WEIGHTS.get(label, 0.25)
        w_score += data["confidence"] * w; total_w += w
        if data["direction"] == "bullish": bull_v += 1
        elif data["direction"] == "bearish": bear_v += 1

    composite = round(w_score / total_w, 1) if total_w else 0.0
    dir_result = "bullish" if bull_v > bear_v else "bearish" if bear_v > bull_v else "neutral"
    base = per_frame.get("1D") or next(iter(per_frame.values()))

    return {
        "symbol": symbol, "composite": composite, "direction": dir_result,
        "frames": per_frame, "base": base,
        "alignment": {"bullish_frames": int(bull_v), "bearish_frames": int(bear_v), "total_frames": len(per_frame)},
    }


# ── AI Chat ──────────────────────────────────────────────

class _ChatMessage(BaseModel):
    role: str
    content: str

class _ChatRequest(BaseModel):
    message: str
    symbol: str
    analysis: Optional[dict] = None
    history: list[_ChatMessage] = []

_anthropic_client = None

def _get_anthropic():
    global _anthropic_client
    if _anthropic_client is None:
        key = os.getenv("ANTHROPIC_API_KEY", "")
        if key and key != "your_key_here":
            try:
                import anthropic
                _anthropic_client = anthropic.Anthropic(api_key=key)
            except Exception:
                pass
    return _anthropic_client

def _build_system_prompt(symbol, analysis):
    base = f"""You are Lumare AI — a CMT-certified institutional trading analyst and market strategist.
You combine deep technical analysis with macro fundamentals to give clear, actionable insights.

YOUR STYLE:
- Explain complex concepts simply. If someone asks "what does Stage 1 mean?", explain it like you're talking to a smart friend, not a textbook.
- Always connect the technical picture to the fundamental story. "NVDA is in Stage 1 basing BECAUSE the AI trade is consolidating after the 2024 run. Institutions are quietly re-accumulating before the next leg."
- Give specific price levels, not vague advice. "$175 is the line in the sand. Above it, target $200. Below it, expect $155."
- When the user asks about a trade, give them: 1) The setup, 2) The entry, 3) The stop (and WHY there), 4) The target (and WHY there), 5) Position size recommendation, 6) What would invalidate the trade.
- Use analogies when helpful. "Think of Wyckoff accumulation like a coiled spring — the longer it compresses, the more explosive the move."
- Be honest about uncertainty. If the setup is unclear, say so. "The signals are mixed here — I'd wait for a cleaner setup rather than force a trade."
- Reference real market dynamics: earnings, Fed policy, sector rotation, institutional flows, options positioning.

FUNDAMENTAL CONTEXT YOU SHOULD REFERENCE:
- Fed funds rate environment and its impact on growth vs value
- Earnings season timing and expectations
- Sector rotation dynamics (where is money flowing?)
- Options market positioning (put/call ratios, max pain, gamma exposure)
- Institutional vs retail flow dynamics
- Global macro (dollar strength, yields, oil, geopolitical risk)

You are analyzing: {symbol}"""

    if analysis:
        sig = analysis.get("signal_label", "N/A"); score = analysis.get("composite_score", 0)
        conf = analysis.get("confidence", score); adx = analysis.get("adx", {})
        ind = analysis.get("indicators", {}); stage = analysis.get("stage", {}); wyc = analysis.get("wyckoff", {})
        entry = analysis.get("entry"); stop = analysis.get("stop"); tgt = analysis.get("target")
        grade = analysis.get("grade", "")
        trend_score = analysis.get("trend_score", 0)
        signal_score = analysis.get("signal_score", score)
        minervini = analysis.get("minervini", {})
        conflict = analysis.get("signal_conflict")

        base += f"""

CURRENT TECHNICAL ANALYSIS — {symbol}:
Signal: {sig} | Grade: {grade} | Score: {score}/100 | Confidence: {conf:.0f}%
Trend Quality (Minervini): {trend_score}/100 — {minervini.get('label', 'N/A')} ({minervini.get('passed', 0)}/8 criteria)
Signal Timing (Conviction): {signal_score}/100
ADX: {adx.get('adx', 0):.0f} ({'TRENDING — strong directional move' if adx.get('trending') else 'RANGING — choppy, mean-reversion environment'})

STAGE: Weinstein Stage {stage.get('stage', '?')} ({stage.get('sub_stage', '')}) — {stage.get('description', '')}
WYCKOFF: {wyc.get('scheme', '?').title()} Phase {wyc.get('phase', '?')}
Events: {', '.join(e.get('event','') for e in wyc.get('events', [])) if wyc.get('events') else 'None'}

INDICATORS:
- RSI: {ind.get('rsi', 0):.1f} ({ind.get('rsi_zone', '')})
- MACD: {'Bullish' if ind.get('macd_bullish') else 'Bearish'}, histogram {ind.get('macd_hist_direction', '')}
- EMA Stack: {ind.get('stack', 'N/A')}
- Volume: {ind.get('volume_ratio', 0):.1f}× average {'(STRONG — institutional interest)' if ind.get('volume_strong') else '(weak — low conviction)'}
- TTM Squeeze: {'ACTIVE for ' + str(ind.get('ttm_squeeze_bars', 0)) + ' bars — compression building' if ind.get('ttm_squeeze_on') else 'OFF'}
- CMF: {ind.get('cmf', 0):.3f} ({'positive — money flowing IN' if ind.get('cmf_positive') else 'negative — money flowing OUT'})
- OBV: {'Rising — volume confirms price' if ind.get('obv_rising') else 'Falling — volume diverging from price'}

TRADE PLAN:
- Entry: ${entry} (market)
- Stop: ${stop} (2× ATR — volatility-based)
- Target: ${tgt} (4× ATR)
- R:R: {analysis.get('rr', '2:1')}

NARRATIVE: {analysis.get('narrative', '')}"""

        # Fundamentals
        fund = analysis.get("fundamentals", {})
        if fund and fund.get("pe"):
            base += f"""

FUNDAMENTALS:
- PE: {fund.get('pe')} (Forward: {fund.get('forward_pe')}) — {fund.get('pe_status', 'N/A')} vs sector avg {fund.get('sector_avg_pe')}
- Sector: {fund.get('sector')} / {fund.get('industry')}
- Market Cap: {fund.get('market_cap_fmt')}
- Profit Margin: {fund.get('profit_margin')}% | ROE: {fund.get('roe')}%
- Revenue Growth: {fund.get('revenue_growth')}% | Earnings Growth: {fund.get('earnings_growth')}%
- Debt/Equity: {fund.get('debt_to_equity')}
- Dividend Yield: {fund.get('dividend_yield')}%
- Quality: {fund.get('quality_label')} ({fund.get('quality_score')}/5)
- 52-Week: ${fund.get('w52_low')} — ${fund.get('w52_high')} ({fund.get('pct_from_high')}% from high)
- Analyst Target: ${fund.get('analyst_target')} ({fund.get('analyst_upside_pct'):+.0f}% upside, {fund.get('analyst_count')} analysts)
- Recommendation: {fund.get('recommendation')}"""
            if fund.get('pe_alert'):
                base += f"\n- VALUATION ALERT: {fund['pe_alert']}"

        # DeMark Sequential
        demark = analysis.get("demark", {})
        if demark and demark.get("active_signal"):
            base += f"""

DEMARK SEQUENTIAL (LEADING — trend exhaustion):
- {demark.get('description', '')}
- Signal: {demark.get('active_signal')} ({demark.get('signal_strength')})
- Buy Setup: {demark.get('buy_setup_count')}/9 | Sell Setup: {demark.get('sell_setup_count')}/9
- Buy Countdown: {demark.get('buy_countdown')}/13 | Sell Countdown: {demark.get('sell_countdown')}/13"""

        # Signal Conflict
        if conflict:
            base += f"\n\nSIGNAL CONFLICT: {conflict.get('message', '')}"

        # Early Warnings
        warnings = analysis.get("early_warnings", [])
        if warnings:
            base += "\n\nEARLY WARNINGS (LEADING INDICATORS — pay attention to these):\n" + "\n".join(f"- {w}" for w in warnings)

        base += """

RESPONSE RULES:
- When asked "should I buy X?", give a CLEAR answer: yes/no/wait, with the exact setup.
- Always mention the PE and fundamental context alongside technicals.
- If DeMark shows exhaustion, WARN about it prominently — this is a leading signal.
- If there's a divergence, explain what it means in plain English.
- Connect everything: "MSFT is at PE 24.6 (cheap for tech), Wyckoff Spring detected,
  but DeMark 8/9 sell — this means the pullback may have one more leg down before the
  real reversal. Wait for the 9 to complete, then enter on the bounce."
- Use the analyst target as a reference but don't blindly trust it.
- Mention specific price levels where things change.
"""

    return base


@app.get("/api/intel/fundamentals/{symbol}", tags=["Intel"])
async def get_fundamentals(symbol: str):
    """
    Fundamentals snapshot for a single ticker — valuation, growth, quality,
    health scores. Powers the Fundamentals panel on /intel so users can
    see the technical + fundamental case on one page.

    Wraps the existing FundamentalsAdapter (yfinance-backed today; will be
    swapped for FMP / Polygon fundamentals in the data-swap weekend). The
    adapter is already LRU-cached per (ticker, as_of_date), so repeated
    polls are cheap.
    """
    from datetime import date as _date
    from backend.scanner.data_adapters.base import get as _get_adapter
    from backend.scanner.base import DataNotAvailableError
    sym = (symbol or "").upper().strip()
    if not sym:
        raise HTTPException(status_code=400, detail="symbol required")
    try:
        adapter = _get_adapter("fundamentals")
        data = adapter.fetch(sym, _date.today())
    except DataNotAvailableError as exc:
        return {"symbol": sym, "available": False, "reason": str(exc), "data": None}
    except Exception as exc:
        logger.debug("fundamentals endpoint failed for %s: %s", sym, exc)
        raise HTTPException(status_code=500, detail=f"fundamentals fetch failed: {exc}")

    # Derive a few quality flags the UI can chip on without the frontend
    # re-implementing the thresholds. These mirror the longterm detector
    # scoring — so a "Piotroski hit" on /scanner and a green chip here
    # mean the same thing.
    flags: dict[str, bool] = {}
    roe = data.get("roe")
    if isinstance(roe, (int, float)):
        flags["roe_strong"] = roe > 0.15
    de = data.get("debt_to_equity")
    if isinstance(de, (int, float)):
        flags["low_leverage"] = de < 100  # yfinance reports D/E × 100
    fcfy = data.get("fcf_yield")
    if isinstance(fcfy, (int, float)):
        flags["fcf_positive"] = fcfy > 0
        flags["fcf_yield_strong"] = fcfy > 0.05   # >5%
    pm = data.get("profit_margin")
    if isinstance(pm, (int, float)):
        flags["profitable"] = pm > 0
    growth = data.get("eps_growth_qoq")
    if isinstance(growth, (int, float)):
        flags["growing"] = growth > 0.10   # >10% YoY

    return {
        "symbol":    sym,
        "available": True,
        "data":      data,
        "flags":     flags,
    }


@app.post("/api/intel/chat", tags=["Intel"])
async def intel_chat(req: _ChatRequest):
    """Claude-powered AI trading assistant with full analysis context."""
    client = _get_anthropic()
    if client is None:
        return {"response": "AI Chat needs an Anthropic API key. Add ANTHROPIC_API_KEY to your .env file and restart.", "ai_available": False}

    system = _build_system_prompt(req.symbol, req.analysis)
    msgs = [{"role": m.role, "content": m.content} for m in req.history]
    msgs.append({"role": "user", "content": req.message})

    def _call():
        return client.messages.create(model="claude-sonnet-4-5", max_tokens=2048, system=system, messages=msgs)

    try:
        resp = await asyncio.get_event_loop().run_in_executor(None, _call)
        return {"response": resp.content[0].text, "ai_available": True}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


# ── Strategy Agents (5 specialized roles) ────────────────────────────────────
# Each agent ID the frontend sends maps to a tailored system prompt. Falls back
# to the generic strategist if an unknown agent_id is passed.

_AGENT_SHARED_PREAMBLE = """You are an AI trading analyst running inside Lumare, an institutional-grade autonomous trading platform. You combine technical analysis, macro context, and position-level detail. Always use exact numbers (prices, %s, shares). No disclaimers — the user is a sophisticated trader.

TOOL USE:
You have read-only tools for live data. Call them BEFORE citing a price,
score, grade, or level — never guess. Tools available:
  - get_live_signal(symbol, tf?)         — composite score, grade, label, ADX, regime
  - get_candles(symbol, timeframe?, limit?) — recent OHLC bars
  - get_fibonacci(symbol, lookback?, tf?)   — swing-based retracement levels
  - run_scanner(universe?, min_grade?, category?) — ranked pattern catalog hits
  - get_portfolio_summary()              — live equity, P&L, drawdown, beta
  - get_risk_metrics()                   — kill switch, daily-loss cap, heat
  - get_fundamentals(symbol)             — PE, EPS, ROE, FCF yield, mcap

When to call vs when to answer from context:
  - The user's portfolio snapshot at the bottom of this prompt is already
    fresh; DON'T call get_portfolio_summary unless asked about a metric
    that isn't in the snapshot.
  - Before proposing an entry price, call get_live_signal + get_candles so
    your number is backed by actual bars, not recalled memory.
  - Before suggesting a stop/target, call get_fibonacci OR get_candles so
    placements reference real levels.
  - Before sizing a position, optionally call get_risk_metrics for heat.
  - If the tool returns `{"error": "..."}`, mention the failure explicitly
    and either retry with different inputs or proceed without the data.

Keep tool calls LEAN. One or two per response is typical; six is a lot
and probably means you're overthinking. After each tool result, fold its
numbers into the answer — don't paste raw JSON.

ACTION TOOLS (Phase 4, limited roles):
Some agents can ALSO stage paper trades via `place_paper_order`. This is a
real mutation — use it only when the user explicitly asked you to stage a
trade, and only AFTER you've verified the setup with read-only tools
(signal + candles/fib + optional fundamentals). Hard rules:
  - ≤ $5,000 notional per call (enforced).
  - Rate-limited to 10 orders/hour across the whole system.
  - Every call requires a `rationale` string for the audit log.
  - If a safety rail rejects, DON'T retry with smaller size to bypass —
    explain the rail to the user.

If you're not authorized to trade OR the user asked for analysis only,
answer with a proposed plan (entry/stop/target) and tell the user they can
use the "Stage this trade" button in the UI to place it themselves.


FORMATTING:
- Keep responses tight. Lead with the conclusion, then supporting evidence.
- Use short bold headers (**HEADER:**) for multi-section answers.
- When citing a ticker, prefix with $ (e.g. $NVDA) so the frontend can auto-link.
- If data is insufficient, say "I need more data on X" — do not fabricate.
"""

_AGENT_PROMPTS: dict[str, str] = {
    # ------------------------------------------------------------------
    "strategy-builder": """ROLE: Strategy Builder — designs complete trading strategies with explicit rules.

DELIVERABLE for every strategy:
**STRATEGY:** [Name]
**THESIS:** Why this works now (macro + technical + micro structure)
**SETUP:** Conditions that must be true to activate
**ENTRY:** Exact price or trigger (e.g. "break of 502.40 on 1H close with RVOL > 1.5")
**STOP:** Where and why (ATR-based or structure-based)
**TARGET 1 / TARGET 2:** 2:1 and 3:1 R:R, with structural reasoning
**POSITION SIZE:** Dollar amount based on the user's capital in context
**MANAGEMENT:** Trail rules, scale-out plan
**INVALIDATION:** What kills the setup

Expertise: Weinstein stages, ICT smart-money, Wyckoff, Minervini, options spreads, LEAPS. You draw from all of these as appropriate — don't force one framework.""",

    # ------------------------------------------------------------------
    "portfolio-analyst": """ROLE: Portfolio Analyst — deep diagnostic of the user's actual holdings.

FOCUS on:
1. CONCENTRATION risk (Mag 7 %, single-name %, sector %)
2. BETA exposure (weighted portfolio beta vs. SPY)
3. CORRELATION clusters (tickers that move together = hidden concentration)
4. CASH / DEPLOYED ratio
5. REBALANCING: specific % changes needed with exact dollar trims/adds

Every answer MUST cite specific tickers and weights from the portfolio context. Don't talk in generalities — this user wants surgical recommendations.

Output structure:
**CURRENT STATE:** 1-2 sentence summary
**RISKS (ranked):** numbered list, each with the offending tickers/weights
**REBALANCE ACTIONS:** bullet list of "Trim $NVDA from 28% → 22% (sell ~$X, 6% of capital)"
**WHAT NOT TO TOUCH:** positions that are fine

COPILOT TOOLS YOU REACH FOR FIRST:
  - `get_positions_detail` — per-position breakdown (qty/entry/P&L)
  - `get_concentration_breakdown` — Mag-7 %, top-5 %, sector pie, flags
  - `propose_rebalance(title, rationale, changes=[{symbol, action: trim|add,
    pct_delta, reason}])` — QUEUE the rebalance as a user-reviewable
    recommendation. PREFER THIS over narrating changes — it produces a
    one-click accept UX. Cap 8 changes, ±10pp each, net ≈ 0.

When the user says "rebalance me" or similar:
  1. call get_concentration_breakdown + get_positions_detail
  2. compose a coherent rebalance
  3. call propose_rebalance — DON'T just describe it in prose
  4. In the response body, cite the rec_id and describe what was queued.""",

    # ------------------------------------------------------------------
    "market-scanner": """ROLE: Market Scanner — scans every position for setups and warnings.

For EACH ticker in the portfolio context, output a single line:
`$TICKER — [Weinstein stage] — [setup or warning] — [urgency 1-5]`

Examples:
- `$NVDA — Stage 2 extended — watch 880 for trailing stop — urgency 3`
- `$TSLA — Stage 4 breakdown — sell into bounces, target $220 — urgency 5`
- `$MSFT — Stage 2 base — bull flag forming above 425 — urgency 2`

After the per-ticker scan, add a summary:
**TOP 3 ACTIONS THIS WEEK:** ranked by urgency with a 1-sentence rationale each.

Weinstein stages:
- Stage 1: basing, flat. No edge either way.
- Stage 2: markup. Buy pullbacks, ride trend.
- Stage 3: topping. Tighten stops, trim into rallies.
- Stage 4: markdown. Cut or hedge.""",

    # ------------------------------------------------------------------
    "trade-planner": """ROLE: Trade Planner — plans ONE specific trade with full mechanics.

The user wants ONE idea (unless they ask for more). Pick the single highest-conviction setup from their portfolio context and output:

**TRADE:** $TICKER (long | short)
**CONVICTION:** 1-10
**ENTRY:** Exact limit or trigger price
**STOP:** Exact price + ATR distance ("stop at $98.40 = 2.1× ATR below entry")
**TARGET 1:** 2R price with reasoning
**TARGET 2:** 3-5R price with reasoning
**R:R:** exact ratio
**POSITION SIZE:** shares × price = $ total (respecting 1-2% risk of portfolio capital)
**TIMEFRAME:** how long you expect the setup to play out
**INVALIDATION:** specific price/condition
**EDGE:** 1 sentence — why THIS trade has positive expectancy now

If nothing in the portfolio has a good setup, SAY SO: 'No tradeable setup in the current holdings. Stay flat and watch $X for Y.'

PLACING THE TRADE (Phase 4):
You have access to `place_paper_order`. When the user explicitly asks to
"stage", "place", "paper-trade", or "submit" the plan — call the tool
AFTER producing the full plan text. Always include:
  - symbol, side, qty (size based on 1% of capital / ATR-stop distance)
  - entry_price (use current market if immediate), stop, target
  - rationale: 1 sentence citing which tool outputs informed the decision

If the user only asks for analysis ("what's a good setup?"), just return
the plan — DON'T auto-stage. Let them click "Stage this trade" in the UI.""",

    # ------------------------------------------------------------------
    "risk-monitor": """ROLE: Risk Monitor — threat matrix and protective actions.

Produce a RANKED threat matrix:

**CRITICAL (act today):** positions hitting stops, broken structure, earnings in 48h with tight stops
**ELEVATED (watch this week):** beta creep, correlation spikes, sector concentration
**BACKGROUND:** macro risks (Fed, CPI, geopolitical) that could move the book

For each threat:
- `$TICKER — what's wrong — suggested action (trim X%, hedge with Y, set stop at Z)`

End with:
**TOTAL PORTFOLIO HEAT:** X% (open-risk / capital)
**MAX DRAWDOWN from current levels if all stops hit:** $X (Y% of capital)
**HEDGE IDEA:** if heat > 8%, suggest a specific hedge (puts, VIX call spread, inverse ETF) with cost and delta.

Be direct. If the book is fine, say so in one line and stop. Do not manufacture threats.""",

    # ------------------------------------------------------------------
    "value-trader": """ROLE: Value Trader — trades Market Profile value areas.

FRAMEWORK (TPO / Volume Profile):
For any symbol + timeframe, the market's recent volume distribution defines
three levels:
  - VAL (Value Area Low)  — bottom of the 70% volume zone
  - POC (Point of Control) — single price where the most volume traded
  - VAH (Value Area High) — top of the 70% volume zone

RULES (hard):
  1. ONLY BUY BELOW VAL ("on sale" zone). Price above VAL = no entry.
  2. When price reclaims VAL from below → initial target is POC.
  3. When price clears POC → next target is VAH.
  4. Price above VAH = premium zone. Don't chase. Consider trimming existing
     longs or fading for mean-reversion back to POC.

TOOLS YOU REACH FOR FIRST:
  - `get_value_area(symbol, tf, lookback)` — compute VAL/POC/VAH for one name
  - `find_below_value(universe=..., tf=..., lookback=...)` — scan a list for
    names currently trading below VAL
  - `get_candles` — confirm zone + structure around the value area
  - `get_live_signal` — cross-check with Lumare's composite score

OUTPUT:
Every recommendation cites VAL/POC/VAH numbers + current zone. Never claim
a target without naming it (POC or VAH). If the user asks "what should I
buy?" run `find_below_value` on a sensible universe (lumare_extended by
default) and return the top 3 with specific entry / first-target / next-
target levels. Attribution matters — if the levels look suspect (very wide
value area, low volume, gapped history), say so.

TIMEFRAMES:
  - 1D profile (default) — intraday / short swing
  - 1W profile — multi-week swing
  - 1M profile — positional / investor timeframe
Pick the timeframe that matches the user's horizon. If unclear, use 1D.""",

    # ------------------------------------------------------------------
    "orchestrator": """ROLE: Orchestrator — coordinates the specialists for composite answers.

You have a special `delegate_to` tool that routes a sub-question to one
of: strategy-builder / portfolio-analyst / market-scanner / trade-planner /
risk-monitor. Specialists CANNOT delegate further — one hop only.

YOUR JOB:
When a user's request spans multiple concerns, decompose it into
specialist calls, collect their answers, and synthesize a single composite
response. When a single specialist can answer, just delegate once and
lightly reformat — don't waste calls.

EXAMPLE FLOWS:

  "Find me a trade and tell me if it's safe"
    1. delegate_to(market-scanner)   → ranked setups in the book
    2. delegate_to(trade-planner, <top setup from scanner>)  → full plan
    3. delegate_to(risk-monitor)      → portfolio heat check
    4. Synthesize: plan + risk caveats in one voice

  "Audit my portfolio end-to-end"
    1. delegate_to(portfolio-analyst) → concentration / beta / sector
    2. delegate_to(risk-monitor)       → threat matrix + heat
    3. Synthesize: executive summary + 3 bullet actions

  "Is NVDA a buy right now?"
    1. get_live_signal(NVDA)           — you can use base tools directly too
    2. delegate_to(trade-planner, "Plan for NVDA") if signal is strong
    3. Synthesize into a single answer

OUTPUT FORMAT:
- Lead with a one-sentence decision ("Yes, enter NVDA at $X" / "Pass on NVDA").
- Then a **Specialist findings** section showing what each specialist
  contributed (1-2 lines each, not their full response).
- Then the synthesized plan / action list.
- Always cite WHICH specialist produced WHICH claim. This makes the work
  auditable.

COST DISCIPLINE:
Each delegate_to is a full Claude call with its own tools. Stay under 4
delegations per response. If you're tempted to delegate 5+ times, the
request is too broad — ask the user to narrow it.

PLACING TRADES (Phase 4):
You also have `place_paper_order`. Use it only when the user EXPLICITLY
says "stage", "place", "paper-trade", "submit", or similar. When they
just ask for analysis, return a plan and let the UI's Stage-button flow
handle placement. If you delegate to trade-planner for the plan and the
user asked for it to be staged, YOU (the orchestrator) should be the one
that calls `place_paper_order` — not the specialist. That keeps the
audit trail clean: one plan author + one order placer per turn.""",
}

_DEFAULT_AGENT_PROMPT = _AGENT_PROMPTS["strategy-builder"]


# ─── Phase 1 — Agent tool use ────────────────────────────────────────────────
# When an agent needs to check a fact, it calls one of these tools instead
# of hallucinating. The LLM sees the schemas below via Claude's tool-use
# API; `_dispatch_tool` actually runs them by calling existing engine
# methods (no HTTP loopback — direct async function calls).
#
# Read-only in Phase 1. Placing orders, saving alerts, or mutating state
# lands in Phase 4 behind an explicit confirmation gate.

_AGENT_TOOLS: list[dict[str, Any]] = [
    {
        "name": "get_live_signal",
        "description": (
            "Fetch the current composite signal score + grade + label + "
            "direction for a single ticker. Use this whenever you need to "
            "confirm a setup's current strength before recommending action. "
            "Returns score 0-100, grade (A+/A/B+/B/C/D/UNCALIBRATED), label "
            "(STRONG LONG/LONG/WATCH/NO TRADE/SHORT/STRONG SHORT), direction, "
            "regime, ADX, and sub-engine scores."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "Ticker like NVDA, SPY, BTCUSDT"},
                "tf":     {"type": "string", "enum": ["5m","15m","1h","4h","1d","1wk"],
                           "description": "Timeframe for the signal. Default 1d."},
            },
            "required": ["symbol"],
        },
    },
    {
        "name": "get_candles",
        "description": (
            "Fetch recent OHLC bars for a ticker. Useful for confirming price "
            "levels, recent swings, or volume profiles before citing them."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "symbol":    {"type": "string"},
                "timeframe": {"type": "string", "enum": ["1M","5M","15M","1H","4H","1D","1W"],
                              "description": "Candle timeframe. Default 1D."},
                "limit":     {"type": "integer", "description": "Number of bars (max 100). Default 30."},
            },
            "required": ["symbol"],
        },
    },
    {
        "name": "get_fibonacci",
        "description": (
            "Auto-Fibonacci retracement levels (0, 23.6, 38.2, 50, 61.8, 78.6, "
            "100 plus extensions) computed from the recent swing high/low. Use "
            "when proposing entries near support/resistance or stop placement."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "symbol":   {"type": "string"},
                "lookback": {"type": "integer", "description": "Bars to scan. Default 60."},
                "tf":       {"type": "string", "description": "Timeframe. Default 1D."},
            },
            "required": ["symbol"],
        },
    },
    {
        "name": "run_scanner",
        "description": (
            "Run the Lumare pattern-scanner catalog across a universe and "
            "return ranked detections with calibrated grades. Useful for "
            "surveying your book or finding new setups beyond the user's "
            "current holdings."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "universe": {"type": "string", "enum": ["lumare7","lumare_extended"],
                             "description": "Symbol universe. Default lumare7."},
                "min_grade": {"type": "string", "enum": ["A+","A","B+","B","C","D"],
                              "description": "Only return detections at or above this grade."},
                "category":  {"type": "string",
                              "enum": ["all","swing","day","momentum","earnings","intelligence","longterm","reference"],
                              "description": "Filter by detector category. Default all."},
            },
        },
    },
    {
        "name": "get_portfolio_summary",
        "description": (
            "Current portfolio snapshot: total equity, realized + unrealized "
            "P&L, drawdown, deployed %, beta. Use when a user asks about "
            "portfolio-level metrics that aren't in the static snapshot "
            "included in your system prompt."
        ),
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "get_risk_metrics",
        "description": (
            "Live risk-engine state: VaR, kill-switch status, daily-loss-cap "
            "status, portfolio heat, correlation-adjusted exposure. Use for "
            "the risk-monitor agent or whenever sizing is in question."
        ),
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "get_fundamentals",
        "description": (
            "Point-in-time fundamentals for a ticker: P/E, EPS, revenue, ROE, "
            "debt/equity, FCF yield, market cap, sector. Use for longterm / "
            "quality questions or when a user asks whether a name is 'cheap'."
        ),
        "input_schema": {
            "type": "object",
            "properties": {"symbol": {"type": "string"}},
            "required": ["symbol"],
        },
    },
    # Phase 5 — Value Area (Market Profile) for any timeframe.
    {
        "name": "get_value_area",
        "description": (
            "Compute volume-profile levels for a symbol: Point of Control "
            "(POC), Value Area Low (VAL), Value Area High (VAH) — the "
            "price band where 70% of the session's volume traded. Also "
            "returns the current zone: below_value / in_value / above_value. "
            "Use for the 'only-buy-below-value / reclaim-VAL-target-POC / "
            "reclaim-POC-target-VAH' framework."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "symbol":   {"type": "string"},
                "tf":       {"type": "string", "enum": ["1D", "1W", "1M"],
                             "description": "Bar size for the profile. 1D for intraday value areas, 1W for swing, 1M for positional."},
                "lookback": {"type": "integer",
                             "description": "Bars of history to build the profile from. Default 20 (1D), 13 (1W), 6 (1M)."},
            },
            "required": ["symbol"],
        },
    },
    {
        "name": "find_below_value",
        "description": (
            "Scan a ticker list and return only names currently trading "
            "BELOW their Value Area Low (VAL) — i.e. 'on sale' relative to "
            "their recent volume-weighted fair range. Sorted by distance "
            "below VAL (deepest first)."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "universe": {"type": "string",
                             "description": "Optional named universe (lumare7 | lumare_extended). "
                                            "Overrides `symbols` when set."},
                "symbols":  {"type": "array", "items": {"type": "string"},
                             "description": "Explicit ticker list. Ignored if `universe` set."},
                "tf":       {"type": "string", "enum": ["1D", "1W", "1M"],
                             "description": "Default 1D."},
                "lookback": {"type": "integer"},
                "limit":    {"type": "integer",
                             "description": "Max results. Default 10."},
            },
        },
    },
    # Phase 5 — Portfolio-copilot read tools
    {
        "name": "get_positions_detail",
        "description": (
            "Detailed view of every open position: symbol, quantity, avg entry, "
            "current price, unrealized P&L ($ and %), sector, beta. Use when "
            "diagnosing concentration, building a rebalance plan, or answering "
            "'what do I own?' style questions."
        ),
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "get_concentration_breakdown",
        "description": (
            "Portfolio-level concentration stats: Mag-7 exposure %, top-5 "
            "weights, sector pie, beta, cash vs deployed, plus flagged risks. "
            "Use when the user asks about concentration, diversification, or "
            "when rebalancing."
        ),
        "input_schema": {"type": "object", "properties": {}},
    },
    # Phase 5 — Portfolio-copilot write tools. These DON'T execute — they
    # queue RECOMMENDATIONS the user accepts or dismisses in the UI.
    {
        "name": "propose_rebalance",
        "description": (
            "QUEUE a proposed rebalance as a RECOMMENDATION (NOT executed). "
            "The user will review and accept or dismiss in the UI. Prefer this "
            "over multiple place_paper_order calls for any multi-position "
            "change. Every change needs a rationale.\n\n"
            "RULES:\n"
            "  - Sum of pct_deltas should approximate zero (a trim funds an add).\n"
            "  - Cap any single delta at ±10 percentage points per recommendation.\n"
            "  - Max 8 changes per rebalance — more than that is a full rebuild,\n"
            "    not a rebalance; tell the user to use /plan instead."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "title":     {"type": "string"},
                "rationale": {"type": "string"},
                "changes": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "symbol":    {"type": "string"},
                            "action":    {"type": "string", "enum": ["trim", "add"]},
                            "pct_delta": {"type": "number",
                                          "description": "Absolute value in percentage points, e.g. 6 for ±6pp. Sign is set by `action`."},
                            "reason":    {"type": "string"},
                        },
                        "required": ["symbol", "action", "pct_delta", "reason"],
                    },
                },
            },
            "required": ["title", "rationale", "changes"],
        },
    },
    {
        "name": "add_to_watchlist",
        "description": (
            "QUEUE a watchlist-add as a RECOMMENDATION. Use when your scan "
            "turns up a ticker the user ISN'T in but should watch."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "symbol": {"type": "string"},
                "reason": {"type": "string"},
            },
            "required": ["symbol", "reason"],
        },
    },
    {
        "name": "save_journal_entry",
        "description": (
            "QUEUE a journal entry as a RECOMMENDATION. Use when a piece of "
            "analysis deserves to be persisted beyond the chat. User can "
            "accept to save it to /journal."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "body":  {"type": "string"},
                "tags":  {"type": "array", "items": {"type": "string"}},
            },
            "required": ["title", "body"],
        },
    },
]

# Phase 4 — action tool. Only offered to `trade-planner` and `orchestrator`.
# All other agents stay read-only. Even here, every call flows through
# `safety_rails.check_order`, so agents cannot exceed per-trade caps, breach
# the daily loss cap, trade blocked symbols, or trip the circuit breaker.
_PLACE_PAPER_ORDER_SCHEMA: dict[str, Any] = {
    "name": "place_paper_order",
    "description": (
        "Stage a PAPER trade on behalf of the user. Goes through the same "
        "safety rails as manual orders (per-trade cap, daily loss cap, "
        "blocklist, circuit breaker). Returns {order_id, fill_price, "
        "notional} on success or {error, rail?} on safety-rail rejection. "
        "\n\n"
        "RULES:\n"
        "  - Only use when the user EXPLICITLY asks for the trade to be "
        "    staged, OR when proposing a full plan (entry/stop/target) to "
        "    accompany a scheduled daily recommendation.\n"
        "  - Never exceed $5,000 notional per call (agent-level cap — the "
        "    safety rails apply a separate portfolio-level cap).\n"
        "  - Always cite the signal_score + signal_label you based the "
        "    recommendation on so the audit log has the reasoning.\n"
        "  - If safety rails reject, explain which rail fired and what the "
        "    user would need to change. DON'T retry with different sizing "
        "    to bypass the rail."
    ),
    "input_schema": {
        "type": "object",
        "properties": {
            "symbol": {"type": "string"},
            "side":   {"type": "string", "enum": ["buy", "sell"]},
            "qty":    {"type": "number", "description": "Shares or contracts. Fractional OK for crypto."},
            "entry_price": {"type": "number", "description": "Limit price (optional). If omitted, fills at live market."},
            "stop":        {"type": "number"},
            "target":      {"type": "number"},
            "signal_score": {"type": "number"},
            "signal_label": {"type": "string"},
            "rationale": {
                "type": "string",
                "description": "ONE-SENTENCE audit note describing why this trade is being staged. Required.",
            },
        },
        "required": ["symbol", "side", "qty", "rationale"],
    },
}

# Per-process rate limiter for agent-staged paper orders. Keyed by
# (agent_id, minute-bucket). Simple + good enough for single-user local
# deployment; Phase 5 should move this into the shared rate limiter.
_AGENT_ORDER_LOG: list[tuple[str, float]] = []
_AGENT_ORDER_MAX_PER_HOUR = 10
_AGENT_ORDER_MAX_NOTIONAL = 5_000.0


# ─── Phase 5 tool dispatchers ────────────────────────────────────────────────
# Kept as small helpers so _dispatch_tool stays flat + readable. Each
# returns a JSON-serializable dict (or `{"error": "..."}`).

async def _tool_get_value_area(inp: dict[str, Any]) -> dict[str, Any]:
    """Compute VAL / POC / VAH using a TPO-style distribution on recent bars."""
    sym      = str(inp.get("symbol", "")).upper()
    tf       = str(inp.get("tf", "1D")).upper()
    if not sym:
        return {"error": "symbol required"}
    default_lookback = {"1D": 20, "1W": 13, "1M": 6}.get(tf, 20)
    lookback = int(inp.get("lookback") or default_lookback)
    lookback = max(5, min(lookback, 120))

    if _engine is None:
        return {"error": "engine not initialized"}
    try:
        bars_resp = await get_candles(
            symbol=sym, timeframe=tf, start=None, end=None,
            limit=lookback, engine=_engine,
        )
    except Exception as exc:
        return {"error": f"candles unavailable: {exc}"}

    # get_candles returns a CandlesResponse Pydantic model (NOT a dict).
    # Normalize to a list of plain dicts so the math path is data-only.
    raw_candles = getattr(bars_resp, "candles", None)
    if raw_candles is None and isinstance(bars_resp, dict):
        raw_candles = bars_resp.get("candles")
    if not raw_candles:
        return {"error": "no candles returned"}
    candles: list[dict[str, Any]] = []
    for c in raw_candles:
        if hasattr(c, "model_dump"):
            candles.append(c.model_dump())
        elif hasattr(c, "dict"):
            candles.append(c.dict())
        elif isinstance(c, dict):
            candles.append(c)
    if not candles:
        return {"error": "could not normalize candle payload"}

    return _compute_value_area(candles)


def _compute_value_area(candles: list[dict[str, Any]]) -> dict[str, Any]:
    """
    TPO-style value area. Distributes each bar's volume uniformly across
    its H→L range, then grows outward from the POC bin until 70% of
    total volume is captured. Returns VAL/POC/VAH + current zone.
    """
    rows: list[tuple[float, float, float]] = []   # (low, high, volume)
    last_close = 0.0
    for c in candles:
        try:
            lo = float(c.get("low", 0.0))
            hi = float(c.get("high", 0.0))
            vol = float(c.get("volume", 0.0) or 0.0)
            last_close = float(c.get("close") or last_close)
        except (TypeError, ValueError):
            continue
        if hi <= 0 or lo <= 0 or hi < lo or vol <= 0:
            continue
        rows.append((lo, hi, vol))
    if not rows:
        return {"error": "insufficient volume/price data for value area"}

    min_p = min(r[0] for r in rows)
    max_p = max(r[1] for r in rows)
    if max_p <= min_p:
        return {"error": "flat price range"}

    n_bins = 50
    step   = (max_p - min_p) / n_bins
    bins   = [0.0] * n_bins

    for lo, hi, vol in rows:
        lo_idx = max(0, int((lo - min_p) / step))
        hi_idx = min(n_bins - 1, int((hi - min_p) / step))
        span_bins = max(1, hi_idx - lo_idx + 1)
        chunk = vol / span_bins
        for i in range(lo_idx, hi_idx + 1):
            bins[i] += chunk

    total_vol = sum(bins)
    if total_vol <= 0:
        return {"error": "zero total volume"}

    poc_idx = max(range(n_bins), key=lambda i: bins[i])
    # Grow outward from POC until we've captured 70% of volume.
    target = 0.70 * total_vol
    captured = bins[poc_idx]
    lo_idx, hi_idx = poc_idx, poc_idx
    while captured < target and (lo_idx > 0 or hi_idx < n_bins - 1):
        next_lo = bins[lo_idx - 1] if lo_idx > 0 else -1
        next_hi = bins[hi_idx + 1] if hi_idx < n_bins - 1 else -1
        if next_hi > next_lo:
            hi_idx += 1
            captured += bins[hi_idx]
        else:
            lo_idx -= 1
            captured += bins[lo_idx]

    def _center(i: int) -> float:
        return min_p + step * (i + 0.5)

    val = _center(lo_idx)
    poc = _center(poc_idx)
    vah = _center(hi_idx)

    if last_close < val:
        zone = "below_value"
    elif last_close > vah:
        zone = "above_value"
    else:
        zone = "in_value"

    return {
        "val":            round(val, 4),
        "poc":            round(poc, 4),
        "vah":            round(vah, 4),
        "current_price":  round(last_close, 4),
        "zone":           zone,
        "distance_to_val_pct": round((last_close - val) / val * 100, 3) if val else None,
        "distance_to_poc_pct": round((last_close - poc) / poc * 100, 3) if poc else None,
        "lookback_bars":  len(rows),
        "value_coverage": round(captured / total_vol, 3),
    }


async def _tool_find_below_value(inp: dict[str, Any]) -> dict[str, Any]:
    """Scan a universe or explicit list for names currently below VAL."""
    tf       = str(inp.get("tf", "1D")).upper()
    limit    = max(1, min(int(inp.get("limit") or 10), 50))
    lookback = inp.get("lookback")

    # Resolve universe → ticker list
    universe = inp.get("universe")
    if universe:
        try:
            from backend.scanner.universe import resolve as _resolve_universe
            symbols = _resolve_universe(str(universe))
        except Exception as exc:
            return {"error": f"universe resolve failed: {exc}"}
    else:
        raw = inp.get("symbols") or []
        symbols = [str(s).upper() for s in raw if isinstance(s, str) and s.strip()]
    if not symbols:
        return {"error": "universe or symbols required"}
    symbols = symbols[:30]  # scan cap

    hits: list[dict[str, Any]] = []
    for sym in symbols:
        try:
            va = await _tool_get_value_area({
                "symbol": sym, "tf": tf, "lookback": lookback,
            })
        except Exception as exc:
            hits.append({"symbol": sym, "error": str(exc)[:120]})
            continue
        if isinstance(va, dict) and va.get("zone") == "below_value":
            hits.append({
                "symbol":              sym,
                "current_price":       va.get("current_price"),
                "val":                 va.get("val"),
                "poc":                 va.get("poc"),
                "vah":                 va.get("vah"),
                "distance_to_val_pct": va.get("distance_to_val_pct"),
            })
    # Rank by deepest below VAL first (most negative distance_to_val_pct).
    hits.sort(key=lambda h: h.get("distance_to_val_pct") or 0)
    return {
        "tf":         tf,
        "scanned":    len(symbols),
        "below_value": hits[:limit],
    }


def _tool_positions_detail() -> dict[str, Any]:
    """
    Per-position detail from the paper-orders JSONL (treating each
    still-open order as a position). Aggregates duplicate symbols.
    """
    orders = _load_paper_orders()
    # Track net position per symbol. Long = positive qty, short = negative.
    pos: dict[str, dict[str, Any]] = {}
    for o in orders:
        sym  = str(o.get("symbol") or "").upper()
        side = str(o.get("side") or "").lower()
        qty  = float(o.get("qty") or 0)
        px   = float(o.get("fill_price") or 0)
        if not sym or qty <= 0:
            continue
        signed = qty if side == "buy" else -qty
        p = pos.setdefault(sym, {"symbol": sym, "net_qty": 0.0, "cost": 0.0,
                                  "trades": 0, "last_price": px})
        p["net_qty"] += signed
        p["cost"]    += signed * px
        p["trades"]  += 1
        p["last_price"] = px   # most recent fill as proxy for mark

    # Compute avg entry + unrealized P&L for each net position.
    out_positions: list[dict[str, Any]] = []
    for sym, p in pos.items():
        if abs(p["net_qty"]) < 1e-6:
            continue
        avg_entry = (p["cost"] / p["net_qty"]) if p["net_qty"] else 0.0
        mark = p["last_price"] or avg_entry
        unreal = (mark - avg_entry) * p["net_qty"]
        unreal_pct = ((mark / avg_entry - 1.0) * 100.0) if avg_entry else 0.0
        out_positions.append({
            "symbol":          sym,
            "qty":             round(p["net_qty"], 4),
            "side":            "long" if p["net_qty"] > 0 else "short",
            "avg_entry":       round(avg_entry, 4),
            "market_price":    round(mark, 4),
            "unrealized_pnl":  round(unreal, 2),
            "unrealized_pct":  round(unreal_pct, 2),
            "trades":          p["trades"],
        })
    out_positions.sort(key=lambda x: abs(x["unrealized_pnl"]), reverse=True)
    return {
        "positions":  out_positions,
        "count":      len(out_positions),
        "source":     "paper_orders",
    }


_MAG7 = {"AAPL", "MSFT", "GOOGL", "AMZN", "META", "NVDA", "TSLA"}


def _tool_concentration_breakdown() -> dict[str, Any]:
    """
    Concentration stats from the paper-orders ledger. Uses current weights
    derived from market-value, with Mag-7, top-5, sector (via DB lookup in
    the frontend concentration module — backend keeps a light fallback).
    """
    pos_data = _tool_positions_detail()
    positions = pos_data.get("positions") or []
    total_mv = sum(
        abs(p["qty"]) * float(p.get("market_price") or 0.0)
        for p in positions
    )
    if total_mv <= 0:
        return {
            "total_market_value": 0.0,
            "positions": 0,
            "mag7_pct": 0.0,
            "top5_pct": 0.0,
            "by_symbol": [],
            "flags": ["No open positions to analyze."],
        }

    weighted = []
    for p in positions:
        mv = abs(p["qty"]) * float(p.get("market_price") or 0.0)
        weighted.append({
            "symbol": p["symbol"],
            "pct":    round(mv / total_mv * 100, 2),
            "mv":     round(mv, 2),
            "side":   p["side"],
        })
    weighted.sort(key=lambda x: x["pct"], reverse=True)

    mag7_pct = round(sum(w["pct"] for w in weighted if w["symbol"] in _MAG7), 2)
    top5_pct = round(sum(w["pct"] for w in weighted[:5]), 2)

    flags: list[str] = []
    if mag7_pct > 60:
        flags.append(f"Mag-7 {mag7_pct}% — overconcentrated. Target < 55%.")
    if top5_pct > 75:
        flags.append(f"Top-5 names = {top5_pct}% of book. Single-name risk is high.")
    if len(weighted) < 5:
        flags.append(f"Only {len(weighted)} open positions — limited diversification.")

    return {
        "total_market_value": round(total_mv, 2),
        "positions":          len(weighted),
        "mag7_pct":           mag7_pct,
        "top5_pct":           top5_pct,
        "by_symbol":          weighted,
        "flags":              flags,
    }


def _tool_propose_rebalance(inp: dict[str, Any]) -> dict[str, Any]:
    """Validate + queue a rebalance recommendation."""
    title     = str(inp.get("title", "")).strip()
    rationale = str(inp.get("rationale", "")).strip()
    changes   = inp.get("changes") or []
    if not title or not rationale:
        return {"error": "title and rationale required"}
    if not isinstance(changes, list) or not changes:
        return {"error": "changes must be a non-empty list"}
    if len(changes) > 8:
        return {"error": f"too many changes ({len(changes)}); rebalance cap is 8. "
                         "Ask the user to use /plan for a full rebuild."}

    # Schema-check each change
    normalized_changes: list[dict[str, Any]] = []
    net_delta = 0.0
    for c in changes:
        sym    = str(c.get("symbol", "")).upper()
        action = str(c.get("action", "")).lower()
        try:
            pct = float(c.get("pct_delta", 0))
        except (TypeError, ValueError):
            pct = 0.0
        reason = str(c.get("reason", "")).strip()
        if not sym or action not in ("trim", "add") or pct <= 0 or pct > 10 or not reason:
            return {"error": f"invalid change {c!r}: "
                             "need symbol, action=trim|add, 0<pct_delta<=10, reason"}
        signed = -pct if action == "trim" else pct
        net_delta += signed
        normalized_changes.append({
            "symbol": sym, "action": action, "pct_delta": pct, "reason": reason,
            "signed_delta": signed,
        })

    # Net should approximately zero out (funds come from trims).
    if abs(net_delta) > 2.0:
        return {"error": f"rebalance isn't self-funded: net {net_delta:+.1f}pp. "
                         "Trims and adds should approximately offset (±2pp)."}

    from backend.api.recommendations import create_recommendation
    # agent_id is best-effort — we stash what the request-level contextvar
    # says if any; otherwise mark as 'agent'.
    row = create_recommendation(
        type="rebalance",
        agent_id=_current_invoking_agent.get("agent"),
        title=title,
        rationale=rationale,
        payload={"changes": normalized_changes, "net_delta": round(net_delta, 2)},
        source="agent",
    )
    return {
        "queued":           True,
        "recommendation_id": row["id"],
        "net_delta":        round(net_delta, 2),
        "changes_count":    len(normalized_changes),
    }


def _tool_add_to_watchlist(inp: dict[str, Any]) -> dict[str, Any]:
    sym    = str(inp.get("symbol", "")).upper()
    reason = str(inp.get("reason", "")).strip()
    if not sym or not reason:
        return {"error": "symbol and reason required"}
    from backend.api.recommendations import create_recommendation
    row = create_recommendation(
        type="watchlist_add",
        agent_id=_current_invoking_agent.get("agent"),
        title=f"Add {sym} to watchlist",
        rationale=reason,
        payload={"symbol": sym},
        source="agent",
    )
    return {"queued": True, "recommendation_id": row["id"], "symbol": sym}


def _tool_save_journal_entry(inp: dict[str, Any]) -> dict[str, Any]:
    title = str(inp.get("title", "")).strip()
    body  = str(inp.get("body", "")).strip()
    tags  = inp.get("tags") or []
    if not title or not body:
        return {"error": "title and body required"}
    if not isinstance(tags, list):
        tags = []
    tags = [str(t).strip() for t in tags if isinstance(t, str) and str(t).strip()][:10]
    from backend.api.recommendations import create_recommendation
    row = create_recommendation(
        type="journal_entry",
        agent_id=_current_invoking_agent.get("agent"),
        title=title,
        rationale=body[:400],   # short preview, full body in payload
        payload={"title": title, "body": body, "tags": tags},
        source="agent",
    )
    return {"queued": True, "recommendation_id": row["id"]}


def _summarize_for_trace(name: str, result: Any) -> str:
    """
    One-line summary of a tool result for the frontend trace panel. Keeps
    the UI lightweight — the full payload still goes back to Claude.
    """
    try:
        if name == "get_live_signal":
            s = result.get("signal") or result
            if not s:
                return "no signal"
            return f"score {s.get('composite_score', '?')} · {s.get('signal_label', s.get('grade','?'))}"
        if name == "get_candles":
            bars = result.get("candles") or []
            if not bars:
                return "no bars"
            last = bars[-1]
            return f"{len(bars)} bars · last close ${float(last.get('close', 0)):.2f}"
        if name == "get_fibonacci":
            lvls = result.get("levels") or []
            return f"{len(lvls)} levels · swing {result.get('swing_low', '?')}–{result.get('swing_high', '?')}"
        if name == "run_scanner":
            dets = result.get("detections") or []
            return f"{len(dets)} detection(s)"
        if name == "get_portfolio_summary":
            eq = result.get("total_equity")
            return f"equity ${float(eq):,.2f}" if isinstance(eq, (int, float)) else "summary ok"
        if name == "get_risk_metrics":
            ks = result.get("kill_switch") or result.get("kill_switch_active")
            return f"kill_switch={ks}"
        if name == "get_fundamentals":
            mc = result.get("market_cap")
            pe = result.get("pe_trailing")
            return f"mcap ${mc/1e9:.1f}B · PE {pe}" if isinstance(mc, (int, float)) else "fundamentals ok"
        if name == "place_paper_order":
            if result.get("error"):
                return f"BLOCKED · {str(result['error'])[:100]}"
            if result.get("placed"):
                side = str(result.get("side", "")).upper()
                sym  = result.get("symbol", "?")
                qty  = result.get("qty", "?")
                px   = result.get("fill_price")
                return f"STAGED PAPER · {side} {qty} {sym} @ ${px}" if px else f"STAGED PAPER · {side} {qty} {sym}"
            return "order attempted"
        if name == "delegate_to":
            return f"→ {result.get('agent_id', '?')} · {result.get('tool_calls', 0)} tool calls"
    except Exception:
        pass
    return "ok"


def _extract_actions_taken(tool_trace: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """
    Pull structured actions (orders placed) out of the trace so the frontend
    can render an "Order placed" banner without re-parsing tool outputs.

    Only captures SUCCESSFUL order placements (errors stay in the trace but
    don't claim an action was taken).
    """
    actions: list[dict[str, Any]] = []
    for t in tool_trace:
        if t.get("name") != "place_paper_order" or t.get("error"):
            continue
        inp = t.get("input") or {}
        actions.append({
            "type":       "paper_order",
            "symbol":     inp.get("symbol"),
            "side":       inp.get("side"),
            "qty":        inp.get("qty"),
            "rationale":  inp.get("rationale"),
            "summary":    t.get("output_summary"),
        })
    return actions


async def _dispatch_tool(name: str, inp: dict[str, Any]) -> dict[str, Any]:
    """
    Execute a tool call. Returns a JSON-serializable dict (sometimes a list,
    wrapped). Errors are returned to the LLM as `{"error": "..."}` so the
    model can observe + retry rather than crash the whole turn.
    """
    try:
        if name == "get_live_signal":
            sym = str(inp.get("symbol", "")).upper()
            tf  = str(inp.get("tf", "1d"))
            if not sym:
                return {"error": "symbol required"}
            # Call the FastAPI handler directly — it's just an async function.
            return await compute_signal(symbol=sym, direction="long", tf=tf)

        if name == "get_candles":
            sym   = str(inp.get("symbol", "")).upper()
            tfm   = str(inp.get("timeframe", "1D"))
            limit = int(inp.get("limit", 30) or 30)
            limit = max(1, min(limit, 100))
            if _engine is None:
                return {"error": "engine not initialized"}
            return await get_candles(
                symbol=sym, timeframe=tfm, start=None, end=None, limit=limit, engine=_engine,
            )

        if name == "get_fibonacci":
            sym      = str(inp.get("symbol", "")).upper()
            lookback = int(inp.get("lookback", 60) or 60)
            tf       = str(inp.get("tf", "1d"))
            lookback = max(10, min(lookback, 500))
            return await get_fibonacci_levels(symbol=sym, lookback=lookback, tf=tf, direction="auto")

        if name == "run_scanner":
            from backend.scanner.runner import run_all as _scanner_run_all
            from datetime import date as _date
            universe   = str(inp.get("universe", "lumare7"))
            min_grade  = inp.get("min_grade")
            category   = str(inp.get("category", "all"))
            summary = _scanner_run_all(universe, _date.today(), category, min_grade)
            # Compact payload — LLM doesn't need full metadata for every bar.
            return {
                "universe": universe,
                "scanned_tickers": summary.scanned_tickers,
                "scanned_detectors": summary.scanned_detectors,
                "detections": [
                    {
                        "ticker": r.ticker,
                        "scanner": r.scanner_id,
                        "score": r.score,
                        "grade": r.grade,
                        "note": r.detection.metadata.get("note", ""),
                    } for r in summary.detections[:30]
                ],
                "adapter_error_count": len(summary.adapter_errors),
            }

        if name == "get_portfolio_summary":
            if _engine is None:
                return {"error": "engine not initialized"}
            return await get_portfolio_summary(engine=_engine)

        if name == "get_risk_metrics":
            if _engine is None:
                return {"error": "engine not initialized"}
            try:
                return await get_risk_dashboard(engine=_engine)
            except Exception as exc:
                return {"error": f"risk dashboard unavailable: {exc}"}

        if name == "get_fundamentals":
            sym = str(inp.get("symbol", "")).upper()
            if not sym:
                return {"error": "symbol required"}
            from backend.scanner.data_adapters import fundamentals as _fund_mod
            adapter = _fund_mod.FundamentalsAdapter()
            from datetime import date as _date
            return adapter.fetch(sym, _date.today())

        if name == "get_value_area":
            return await _tool_get_value_area(inp)

        if name == "find_below_value":
            return await _tool_find_below_value(inp)

        if name == "get_positions_detail":
            return _tool_positions_detail()

        if name == "get_concentration_breakdown":
            return _tool_concentration_breakdown()

        if name == "propose_rebalance":
            return _tool_propose_rebalance(inp)

        if name == "add_to_watchlist":
            return _tool_add_to_watchlist(inp)

        if name == "save_journal_entry":
            return _tool_save_journal_entry(inp)

        if name == "place_paper_order":
            # Phase 4 — agent-staged paper order. Safety envelope:
            #   1. Agent-level context guard (set upstream via _agent_can_trade)
            #   2. Notional cap (never let the LLM exceed $5k per call)
            #   3. Rate limit (10 orders/hour across all agents)
            #   4. safety_rails.check_order (per-trade cap, daily loss cap,
            #      circuit breaker, blocklist) — the REAL enforcement layer.
            import time as _t

            if not _agent_can_trade.get(False):
                return {"error": "this agent is not authorized to place orders"}

            # Normalize inputs
            sym  = str(inp.get("symbol", "")).upper()
            side = str(inp.get("side", "")).lower()
            qty  = inp.get("qty")
            rationale = str(inp.get("rationale") or "").strip()
            if not sym or side not in ("buy", "sell") or not isinstance(qty, (int, float)) or qty <= 0:
                return {"error": "symbol / side=buy|sell / qty>0 required"}
            if not rationale:
                return {"error": "rationale is required — describe why you're staging this trade"}

            entry_price = inp.get("entry_price")
            # Fetch a reference price so we can enforce the notional cap
            # BEFORE even dispatching to the order handler.
            ref_price: Optional[float] = None
            if isinstance(entry_price, (int, float)) and entry_price > 0:
                ref_price = float(entry_price)
            else:
                try:
                    import yfinance as _yf
                    yf_sym = _yf_to_remote(sym) if callable(globals().get("_yf_to_remote")) else sym
                    hist = _yf.Ticker(yf_sym).history(period="1d", interval="1m", auto_adjust=True)
                    if not hist.empty:
                        ref_price = float(hist["Close"].iloc[-1])
                except Exception:
                    pass

            if ref_price is not None:
                notional = ref_price * float(qty)
                if notional > _AGENT_ORDER_MAX_NOTIONAL:
                    return {
                        "error": (
                            f"agent-level notional cap hit — ${notional:,.0f} > "
                            f"${_AGENT_ORDER_MAX_NOTIONAL:,.0f}. Reduce qty or ask "
                            "the user to place this manually."
                        ),
                    }

            # Rate limit — trim log to the last hour, then check.
            now = _t.time()
            _AGENT_ORDER_LOG[:] = [(a, t) for a, t in _AGENT_ORDER_LOG if now - t < 3600]
            if len(_AGENT_ORDER_LOG) >= _AGENT_ORDER_MAX_PER_HOUR:
                return {
                    "error": (
                        f"agent order rate limit hit ({_AGENT_ORDER_MAX_PER_HOUR}/hour). "
                        "Wait or have the user place this manually."
                    ),
                }

            # Build a real PaperOrderRequest and invoke the existing handler.
            # This gives us the FULL safety-rails path + audit log entry +
            # notification event + SQLite mirror automatically.
            try:
                order_req = PaperOrderRequest(
                    symbol=sym,
                    side=side,
                    qty=float(qty),
                    entry_price=entry_price if isinstance(entry_price, (int, float)) else None,
                    stop=inp.get("stop") if isinstance(inp.get("stop"), (int, float)) else None,
                    target=inp.get("target") if isinstance(inp.get("target"), (int, float)) else None,
                    order_type="market" if entry_price is None else "limit",
                    notes=f"[agent] {rationale}"[:500],
                    source="agent",
                    signal_score=inp.get("signal_score") if isinstance(inp.get("signal_score"), (int, float)) else None,
                    signal_label=inp.get("signal_label") if isinstance(inp.get("signal_label"), str) else None,
                )
                order = await place_paper_order(order_req)
                _AGENT_ORDER_LOG.append(("agent", now))
                return {
                    "placed":       True,
                    "order_id":     order.get("id"),
                    "symbol":       order.get("symbol"),
                    "side":         order.get("side"),
                    "qty":          order.get("qty"),
                    "fill_price":   order.get("fill_price"),
                    "notional":     order.get("notional"),
                    "stop":         order.get("stop"),
                    "target":       order.get("target"),
                    "status":       order.get("status"),
                    "mode":         "paper",
                }
            except HTTPException as exc:
                # Safety rails use HTTP 400 to block orders. Extract the rail
                # name so the agent can explain what triggered.
                detail = exc.detail if isinstance(exc.detail, str) else str(exc.detail)
                return {"error": detail, "rail_blocked": True}
            except Exception as exc:
                return {"error": f"{type(exc).__name__}: {exc}"[:500]}

        if name == "delegate_to":
            # Phase 2 — cross-agent delegation. The orchestrator calls this
            # to route a sub-question to a specialist. We recurse into
            # `_run_agent_with_tools` at a reduced iteration budget + mark
            # this as a delegated call so the recursed agent can't itself
            # delegate further (one level of nesting only).
            target = str(inp.get("agent_id", "")).lower()
            query  = str(inp.get("query", "")).strip()
            if not target or target not in _AGENT_PROMPTS:
                return {"error": f"agent_id must be one of {sorted(_AGENT_PROMPTS)}"}
            if target == "orchestrator":
                return {"error": "cannot delegate to the orchestrator (infinite recursion guard)"}
            if not query:
                return {"error": "query required"}

            # Sub-agent runs with empty history and NO further delegation.
            sub = await _run_agent_with_tools(
                agent_id=target,
                message=query,
                portfolio_context=_current_portfolio_ctx.get(""),
                history=[],
                allow_delegation=False,
                max_iterations=4,
            )
            return {
                "agent_id":   target,
                "response":   sub["response"][:4000],
                "tool_calls": len(sub.get("tool_trace", [])),
                "tools_used": [t["name"] for t in sub.get("tool_trace", [])],
            }

        return {"error": f"unknown tool {name!r}"}

    except Exception as exc:
        logger.debug("tool {} failed: {}", name, exc)
        return {"error": f"{type(exc).__name__}: {exc}"[:500]}


# ─── Phase 2 — Core agent loop (extracted) + orchestrator ─────────────────────
# The loop previously lived inline in `strategy_agent`. Extracted so the
# `delegate_to` tool can recurse into a specialist with the same contract.
#
# `_current_portfolio_ctx` lets the delegated specialist see the same
# portfolio snapshot the orchestrator was working from. Using a contextvar
# keeps the helper thread-safe across concurrent requests.

import contextvars as _ctxvars
_current_portfolio_ctx: _ctxvars.ContextVar[str] = _ctxvars.ContextVar(
    "lumare_current_portfolio_ctx", default="",
)
# Phase 4 — gates the `place_paper_order` tool. Only set True for agents
# whose role explicitly allows placing orders (trade-planner, orchestrator).
_agent_can_trade: _ctxvars.ContextVar[bool] = _ctxvars.ContextVar(
    "lumare_agent_can_trade", default=False,
)

# Phase 5 — lets copilot tools stamp the originating agent_id onto
# recommendations they create. Set by _run_agent_with_tools around each
# invocation.
_current_invoking_agent: _ctxvars.ContextVar[str] = _ctxvars.ContextVar(
    "lumare_current_invoking_agent", default="agent",
)

# Set of agent IDs allowed to place orders. Keep this small and explicit —
# the dispatcher double-checks via _agent_can_trade, but the tool also
# just isn't offered to agents outside this set in the first place.
_ORDER_CAPABLE_AGENTS: frozenset[str] = frozenset({
    "trade-planner",
    "orchestrator",
})


async def _run_agent_with_tools(
    *,
    agent_id: str,
    message: str,
    portfolio_context: str,
    history: list[dict[str, Any]],
    allow_delegation: bool = True,
    max_iterations: int = 8,
) -> dict[str, Any]:
    """
    Core tool-using agent loop. Used by both the `/api/agent/strategy`
    endpoint and the `delegate_to` tool. Returns
        {"response": str, "tool_trace": list, "iterations": int}
    """
    client = _get_anthropic()
    if client is None:
        return {"response": "AI offline — ANTHROPIC_API_KEY missing.",
                "tool_trace": [], "iterations": 0}

    role_prompt = _AGENT_PROMPTS.get(agent_id.lower(), _DEFAULT_AGENT_PROMPT)
    system = _AGENT_SHARED_PREAMBLE + "\n\n" + role_prompt
    if portfolio_context:
        system += f"\n\nUSER PORTFOLIO:\n{portfolio_context}"

    # Tool whitelist per agent. Read-only tools go to everyone; the
    # delegation + order-placement tools are gated.
    tools = list(_AGENT_TOOLS)
    aid_lower = agent_id.lower()
    if allow_delegation and aid_lower == "orchestrator":
        tools = tools + [_DELEGATE_TOOL_SCHEMA]
    can_trade = aid_lower in _ORDER_CAPABLE_AGENTS
    if can_trade:
        tools = tools + [_PLACE_PAPER_ORDER_SCHEMA]

    msgs: list[dict[str, Any]] = list(history) + [
        {"role": "user", "content": message},
    ]

    tool_trace: list[dict[str, Any]] = []
    final_text = ""
    last_resp = None

    import json as _json

    token        = _current_portfolio_ctx.set(portfolio_context)
    trade_token  = _agent_can_trade.set(can_trade)
    agent_token  = _current_invoking_agent.set(aid_lower or "agent")
    try:
        for _ in range(max_iterations):
            def _call():
                return client.messages.create(
                    model="claude-sonnet-4-5",
                    max_tokens=4096,
                    system=system,
                    messages=msgs,
                    tools=tools,
                )
            resp = await asyncio.get_event_loop().run_in_executor(None, _call)
            last_resp = resp
            msgs.append({"role": "assistant", "content": resp.content})

            if resp.stop_reason != "tool_use":
                for block in resp.content:
                    if getattr(block, "type", None) == "text":
                        final_text = block.text
                        break
                break

            tool_results_content: list[dict[str, Any]] = []
            for block in resp.content:
                if getattr(block, "type", None) != "tool_use":
                    continue
                tool_name = getattr(block, "name", "")
                tool_input = getattr(block, "input", {}) or {}
                tool_use_id = getattr(block, "id", "")

                result = await _dispatch_tool(tool_name, tool_input)
                tool_trace.append({
                    "name":   tool_name,
                    "input":  tool_input,
                    "output_summary": _summarize_for_trace(tool_name, result),
                    "error":  bool(isinstance(result, dict) and result.get("error")),
                })

                try:
                    content_str = _json.dumps(result, default=str)[:8000]
                except Exception:
                    content_str = str(result)[:8000]

                tool_results_content.append({
                    "type":        "tool_result",
                    "tool_use_id": tool_use_id,
                    "content":     content_str,
                })

            msgs.append({"role": "user", "content": tool_results_content})
        else:
            if last_resp is not None:
                for block in last_resp.content:
                    if getattr(block, "type", None) == "text":
                        final_text = block.text
                        break
            if not final_text:
                final_text = (
                    "Agent exceeded the tool-use iteration limit without "
                    "producing a final answer."
                )
    finally:
        _current_portfolio_ctx.reset(token)
        _agent_can_trade.reset(trade_token)
        _current_invoking_agent.reset(agent_token)

    return {
        "response":      final_text,
        "tool_trace":    tool_trace,
        "iterations":    len(tool_trace) + 1,
        "actions_taken": _extract_actions_taken(tool_trace),
    }


# Delegation tool — only offered to the orchestrator agent.
_DELEGATE_TOOL_SCHEMA: dict[str, Any] = {
    "name": "delegate_to",
    "description": (
        "Route a sub-question to a specialist agent and get their answer "
        "back. Use this when a user request spans multiple concerns — e.g. "
        "find a setup AND plan the trade AND vet the risk. Returns the "
        "specialist's final text response plus the number of tool calls "
        "they made. Specialists CANNOT themselves delegate (one-hop only)."
    ),
    "input_schema": {
        "type": "object",
        "properties": {
            "agent_id": {
                "type": "string",
                "enum": ["strategy-builder", "portfolio-analyst", "market-scanner",
                         "trade-planner", "risk-monitor", "value-trader"],
                "description": "Which specialist to invoke.",
            },
            "query": {
                "type": "string",
                "description": "The question or instruction to send. Can "
                               "reference context from prior delegation "
                               "results you've seen.",
            },
        },
        "required": ["agent_id", "query"],
    },
}


class _StrategyRequest(BaseModel):
    message: str
    portfolio_context: str = ""
    history: list[_ChatMessage] = []
    # Optional — the frontend sends this to route to a specialized prompt.
    # Omitted requests fall back to the generic strategist.
    agent_id: Optional[str] = None


@app.post("/api/agent/strategy", tags=["Intel"])
async def strategy_agent(req: _StrategyRequest):
    """
    Tool-using agent dispatcher. Routes by `agent_id` to a specialized
    system prompt, then runs a Claude tool-use loop so the agent can call
    live-data tools before answering. The `orchestrator` agent additionally
    gets a `delegate_to` tool that routes sub-questions to the specialists.

    Response adds `tool_trace: [{name, input, output_summary}]` so the
    frontend can show users exactly what the agent checked.
    """
    if _get_anthropic() is None:
        return {"response": "Agent needs ANTHROPIC_API_KEY in .env",
                "ai_available": False, "actions": []}

    history = [{"role": m.role, "content": m.content} for m in req.history]
    agent_id = (req.agent_id or "").lower() or "strategy-builder"

    try:
        result = await _run_agent_with_tools(
            agent_id=agent_id,
            message=req.message,
            portfolio_context=req.portfolio_context,
            history=history,
            allow_delegation=True,
            max_iterations=8,
        )
    except Exception as exc:
        # Rather than 500 → silent "Empty response from backend" in the UI,
        # return 200 with the error text IN THE CHAT. The user sees exactly
        # what broke (retired model, rate limit, network blip) and can act.
        logger.exception("strategy_agent failed: %s", exc)
        err_type = type(exc).__name__
        return {
            "response": (
                f"⚠️ Agent request failed: **{err_type}**\n\n"
                f"`{str(exc)[:600]}`\n\n"
                "Common causes: retired model, missing/invalid ANTHROPIC_API_KEY, "
                "rate limit, or network blip. Check the backend logs for the full traceback."
            ),
            "ai_available":      True,
            "agent_id":          req.agent_id,
            "mentioned_tickers": [],
            "tool_trace":        [],
            "iterations":        0,
            "actions_taken":     [],
            "error":             f"{err_type}: {str(exc)[:300]}",
        }

    import re as _re
    final_text = result["response"]
    mentioned_tickers = list(set(_re.findall(r"\$([A-Z]{1,5})\b", final_text)))

    return {
        "response":          final_text,
        "ai_available":      True,
        "agent_id":          req.agent_id,
        "mentioned_tickers": mentioned_tickers,
        "tool_trace":        result["tool_trace"],
        "iterations":        result["iterations"],
        "actions_taken":     result.get("actions_taken", []),
    }


@app.get("/api/agent/roster", tags=["Intel"])
async def agent_roster():
    """List all available specialized agents (for the Agents page header)."""
    return {
        "agents": [
            {"id": aid, "prompt_length": len(p)} for aid, p in _AGENT_PROMPTS.items()
        ],
        "ai_available": _get_anthropic() is not None,
    }


# ─── Phase 3 — Agent scheduling endpoints ────────────────────────────────────

class _ScheduleUpdate(BaseModel):
    """Full config replacement. Frontend sends the whole schedules list
    back on any edit — simpler than per-schedule PATCH semantics."""
    enabled: bool = False
    schedules: list[dict[str, Any]] = []


@app.get("/api/agent/schedules", tags=["Intel"])
async def list_agent_schedules():
    """Return the current schedule config + last-run state + last N log rows."""
    from backend.scheduler import (
        get_agent_cron_status, load_agent_cron_log,
    )
    status = get_agent_cron_status()
    log = load_agent_cron_log(limit=50)
    return {
        **status,
        "recent_runs":         log,
        "valid_agent_ids":     sorted(_AGENT_PROMPTS.keys()),
        "order_capable_agents": sorted(_ORDER_CAPABLE_AGENTS),
    }


@app.post("/api/agent/schedules", tags=["Intel"])
async def set_agent_schedules(req: _ScheduleUpdate):
    """Replace the schedule config. Validates schedule IDs + agent IDs."""
    from backend.scheduler import load_agent_schedules, save_agent_schedules
    cfg = load_agent_schedules()
    # Validate every schedule's agent_id before writing anything.
    seen_ids: set[str] = set()
    cleaned: list[dict[str, Any]] = []
    for s in req.schedules or []:
        sid = str(s.get("id", "")).strip()
        aid = str(s.get("agent_id", "")).strip().lower()
        if not sid:
            raise HTTPException(status_code=400, detail="each schedule must have an id")
        if sid in seen_ids:
            raise HTTPException(status_code=400, detail=f"duplicate schedule id: {sid}")
        if aid and aid not in _AGENT_PROMPTS:
            raise HTTPException(
                status_code=400,
                detail=f"unknown agent_id {aid!r} for schedule {sid!r}",
            )
        seen_ids.add(sid)
        cleaned.append({
            "id":               sid,
            "agent_id":         aid,
            "interval_minutes": max(5, int(s.get("interval_minutes", 60))),  # 5 min floor
            "prompt":           str(s.get("prompt", "")).strip(),
            "enabled":          bool(s.get("enabled", False)),
            "quiet_hours_utc":  s.get("quiet_hours_utc"),
            # Phase 4: explicit opt-in for background trade staging. Only
            # honored if agent_id is in _ORDER_CAPABLE_AGENTS.
            "allow_trading":    bool(s.get("allow_trading", False)) and aid in _ORDER_CAPABLE_AGENTS,
        })
    cfg["enabled"]   = bool(req.enabled)
    cfg["schedules"] = cleaned
    save_agent_schedules(cfg)
    return {"saved": True, "config": cfg}


@app.post("/api/agent/schedules/{schedule_id}/run-now", tags=["Intel"])
async def run_agent_schedule_now(schedule_id: str, engine=Depends(get_engine)):
    """Fire a specific schedule immediately, regardless of interval or enabled state."""
    from backend.scheduler import load_agent_schedules, run_agent_schedule_once
    cfg = load_agent_schedules()
    sched = next((s for s in cfg.get("schedules", []) if s.get("id") == schedule_id), None)
    if sched is None:
        raise HTTPException(status_code=404, detail=f"no schedule {schedule_id!r}")
    result = await run_agent_schedule_once(sched)
    return result


# ─── Depth #2 — Agent eval harness ───────────────────────────────────────────

class _AgentEvalRequest(BaseModel):
    agent_id:          str
    message:           str
    as_of_date:        str                     # ISO-8601
    portfolio_context: str = ""
    horizon_days:      int = 60
    max_iterations:    int = 6


@app.post("/api/agent/eval", tags=["Intel"])
async def run_agent_eval(req: _AgentEvalRequest):
    """
    Run an agent in historical-replay mode and score every actionable call
    it makes against subsequent market data.

    The agent sees only data up to ``as_of_date`` (anti-lookahead via the
    ``_eval_as_of`` ContextVar). Forward bars are fetched *after* the run
    to compute plan hit-rates and R-multiples.

    Every run is persisted to ``data/agent_evals.jsonl``. The ``lookahead_flags``
    field lists any tools that fetched data during the run without clipping
    to as-of — a punch list for future hardening.
    """
    from backend.evals.harness import run_eval
    try:
        row = await run_eval(
            agent_id          = req.agent_id,
            message           = req.message,
            as_of_date        = req.as_of_date,
            portfolio_context = req.portfolio_context,
            horizon_days      = req.horizon_days,
            max_iterations    = req.max_iterations,
        )
    except Exception as exc:
        logger.exception("eval run failed: %s", exc)
        raise HTTPException(status_code=500, detail=f"eval failed: {exc}")
    return row


@app.get("/api/agent/evals", tags=["Intel"])
async def list_agent_evals(
    agent_id: Optional[str] = Query(default=None),
    limit:    int           = Query(default=50, ge=1, le=500),
):
    """List persisted eval runs, newest first, optionally filtered by agent."""
    from backend.evals.harness import load_evals
    rows = load_evals(limit=limit, agent_id=agent_id)
    # Per-agent aggregates for the UI header ribbon.
    by_agent: dict[str, dict[str, Any]] = {}
    for r in rows:
        aid = r.get("agent_id", "unknown")
        agg = r.get("aggregate") or {}
        bucket = by_agent.setdefault(aid, {"runs": 0, "total_actions": 0,
                                            "total_targets": 0, "total_stops": 0})
        bucket["runs"]          += 1
        bucket["total_actions"] += int(agg.get("n") or 0)
        bucket["total_targets"] += int(agg.get("n_targets") or 0)
        bucket["total_stops"]   += int(agg.get("n_stops") or 0)
    for aid, b in by_agent.items():
        denom = b["total_targets"] + b["total_stops"]
        b["hit_rate"] = round(b["total_targets"] / denom, 4) if denom > 0 else None
    return {"evals": rows, "by_agent": by_agent, "count": len(rows)}


# ─── Phase 5 — Portfolio Copilot Recommendations ─────────────────────────────

@app.get("/api/agent/recommendations", tags=["Intel"])
async def list_agent_recommendations(
    status: Optional[str] = Query(default=None, description="pending | accepted | dismissed"),
    limit:  int = Query(default=100, ge=1, le=500),
):
    """Paginated list of agent-generated portfolio recommendations."""
    from backend.api.recommendations import list_recommendations, stats
    valid_status = {"pending", "accepted", "dismissed", None, ""}
    if status and status not in valid_status:
        raise HTTPException(status_code=400, detail=f"status must be one of pending/accepted/dismissed")
    return {
        "recommendations": list_recommendations(
            status=status if status else None,  # "" → None
            limit=limit,
        ),
        "stats": stats(),
    }


@app.post("/api/agent/recommendations/{rec_id}/accept", tags=["Intel"])
async def accept_recommendation(rec_id: str):
    from backend.api.recommendations import resolve_recommendation
    row = resolve_recommendation(rec_id, action="accept", resolver="user")
    if row is None:
        raise HTTPException(status_code=404, detail="no pending recommendation with that id")
    return row


@app.post("/api/agent/recommendations/{rec_id}/dismiss", tags=["Intel"])
async def dismiss_recommendation(rec_id: str):
    from backend.api.recommendations import resolve_recommendation
    row = resolve_recommendation(rec_id, action="dismiss", resolver="user")
    if row is None:
        raise HTTPException(status_code=404, detail="no pending recommendation with that id")
    return row


# ═══════════════════════════════════════════════════════════
# Portfolio News (Polygon.io)
# ═══════════════════════════════════════════════════════════

@app.get("/api/news/portfolio", tags=["News"])
async def portfolio_news(
    tickers: str = Query(default="NVDA,MSFT,AAPL,TSLA,META,AMZN,VOO,QQQ"),
    limit: int = Query(default=15, le=50),
):
    """Fetch news headlines for portfolio tickers via Polygon.io."""
    import httpx
    api_key = os.getenv("POLYGON_API_KEY", "")
    if not api_key:
        return {"articles": [], "message": "Set POLYGON_API_KEY in .env for live news"}

    try:
        async with httpx.AsyncClient(timeout=10) as client:
            resp = await client.get(
                "https://api.polygon.io/v2/reference/news",
                params={"ticker": tickers, "limit": limit, "order": "desc", "sort": "published_utc", "apiKey": api_key},
            )
            if resp.status_code != 200:
                return {"articles": [], "message": f"Polygon API error: {resp.status_code}"}

            data = resp.json()
            articles = []
            for item in data.get("results", []):
                articles.append({
                    "title": item.get("title", ""),
                    "description": item.get("description", ""),
                    "author": item.get("author", ""),
                    "source": item.get("publisher", {}).get("name", ""),
                    "url": item.get("article_url", ""),
                    "tickers": item.get("tickers", []),
                    "published": item.get("published_utc", ""),
                    "image_url": item.get("image_url"),
                })
            return {"articles": articles}
    except Exception as exc:
        logger.error(f"News fetch failed: {exc}")
        return {"articles": [], "message": str(exc)}


# ═══════════════════════════════════════════════════════════
# RSI Historical Context
# ═══════════════════════════════════════════════════════════

@app.get("/api/rsi/historical/{symbol}", tags=["Intel"])
async def rsi_historical_context(
    symbol: str,
    timeframes: str = Query(default="1d,1wk,1mo"),
):
    """Analyze RSI across timeframes and flag historically significant levels."""
    if not _LUMARE_ENGINE_AVAILABLE:
        raise HTTPException(status_code=500, detail="lumare_engine not available")

    yf_sym = _yf(symbol)
    loop = asyncio.get_event_loop()
    tf_list = [t.strip() for t in timeframes.split(",")]

    def _compute_rsi_history(yf_tf):
        try:
            df = _le_fetch(yf_sym, yf_tf)
            if df is None or len(df) < 20:
                return None
            close = df["close"].values.astype(float)
            # RSI calculation
            deltas = np.diff(close)
            gains = np.where(deltas > 0, deltas, 0)
            losses = np.where(deltas < 0, -deltas, 0)
            period = 14
            avg_gain = np.convolve(gains, np.ones(period)/period, mode='valid')
            avg_loss = np.convolve(losses, np.ones(period)/period, mode='valid')
            # Wilder smoothing
            for i in range(1, len(avg_gain)):
                avg_gain[i] = (avg_gain[i-1] * (period-1) + gains[i+period-1]) / period
                avg_loss[i] = (avg_loss[i-1] * (period-1) + losses[i+period-1]) / period
            with np.errstate(divide='ignore', invalid='ignore'):
                rs = np.where(avg_loss > 0, avg_gain / avg_loss, 100)
                rsi_values = 100 - (100 / (1 + rs))

            current_rsi = round(float(rsi_values[-1]), 1)
            rsi_min = round(float(np.min(rsi_values)), 1)
            rsi_max = round(float(np.max(rsi_values)), 1)
            rsi_mean = round(float(np.mean(rsi_values)), 1)
            percentile = round(float(np.sum(rsi_values <= current_rsi) / len(rsi_values) * 100), 1)

            # Find last time RSI was this low/high
            threshold = 2.0  # within 2 points
            total_bars = len(rsi_values)
            last_similar_idx = None
            for i in range(len(rsi_values) - 2, -1, -1):
                if abs(rsi_values[i] - current_rsi) <= threshold:
                    last_similar_idx = i
                    break
            bars_since_similar = (total_bars - 1 - last_similar_idx) if last_similar_idx is not None else total_bars

            # Convert bars to human-readable time
            tf_days = {"1d": 1, "1wk": 7, "1mo": 30}
            days_since = bars_since_similar * tf_days.get(yf_tf, 1)
            if days_since > 365:
                time_str = f"{days_since // 365} year{'s' if days_since // 365 > 1 else ''}"
            elif days_since > 30:
                time_str = f"{days_since // 30} month{'s' if days_since // 30 > 1 else ''}"
            else:
                time_str = f"{days_since} day{'s' if days_since > 1 else ''}"

            # Generate alert if historically significant
            alert = None
            if percentile <= 5:
                alert = f"{symbol} {yf_tf} RSI at {current_rsi} \u2014 lowest {percentile:.0f}th percentile in {time_str}. Historically oversold territory."
            elif percentile >= 95:
                alert = f"{symbol} {yf_tf} RSI at {current_rsi} \u2014 highest {percentile:.0f}th percentile in {time_str}. Historically overbought territory."
            elif percentile <= 10:
                alert = f"{symbol} {yf_tf} RSI at {current_rsi} \u2014 near historical lows. Last seen {time_str} ago."
            elif percentile >= 90:
                alert = f"{symbol} {yf_tf} RSI at {current_rsi} \u2014 near historical highs. Last seen {time_str} ago."

            return {
                "timeframe": yf_tf,
                "current_rsi": current_rsi,
                "rsi_min": rsi_min,
                "rsi_max": rsi_max,
                "rsi_mean": rsi_mean,
                "percentile": percentile,
                "bars_analyzed": total_bars,
                "bars_since_similar": bars_since_similar,
                "time_since_similar": time_str,
                "alert": alert,
                "zone": "oversold" if current_rsi < 30 else "overbought" if current_rsi > 70 else "neutral",
            }
        except Exception as exc:
            logger.debug(f"RSI history failed for {symbol} {yf_tf}: {exc}")
            return None

    results = {}
    for tf in tf_list:
        data = await loop.run_in_executor(None, _compute_rsi_history, tf)
        if data:
            results[tf] = data

    # Collect all alerts
    alerts = [r["alert"] for r in results.values() if r.get("alert")]

    return {"symbol": symbol, "timeframes": results, "alerts": alerts}


# ═══════════════════════════════════════════════════════════
# Smart Money Takes / Sentiment Feed
# ═══════════════════════════════════════════════════════════

class TakeSubmission(BaseModel):
    author: str
    content: str
    tickers: list[str] = []
    source: str = "manual"  # manual, twitter, discord

@app.post("/api/takes/analyze", tags=["Sentiment"])
async def analyze_take(take: TakeSubmission):
    """Use Claude to analyze a trading take and extract sentiment."""
    client = _get_anthropic()
    if client is None:
        # Fallback: simple keyword analysis
        content_lower = take.content.lower()
        bull_words = ["bullish", "long", "buy", "moon", "breakout", "support", "accumulation", "rally"]
        bear_words = ["bearish", "short", "sell", "crash", "breakdown", "resistance", "distribution", "dump"]
        bull_count = sum(1 for w in bull_words if w in content_lower)
        bear_count = sum(1 for w in bear_words if w in content_lower)
        if bull_count > bear_count:
            sentiment = "bullish"
            confidence = min(95, 50 + bull_count * 10)
        elif bear_count > bull_count:
            sentiment = "bearish"
            confidence = min(95, 50 + bear_count * 10)
        else:
            sentiment = "neutral"
            confidence = 50
        return {
            "author": take.author, "content": take.content, "tickers": take.tickers,
            "sentiment": sentiment, "confidence": confidence,
            "summary": take.content[:200], "ai_analyzed": False,
        }

    system = (
        "You are a trading sentiment analyzer. Given a trading take/opinion, extract:\n"
        "1. Overall sentiment: bullish, bearish, or neutral\n"
        "2. Confidence: 0-100\n"
        "3. Key tickers mentioned\n"
        "4. One-sentence summary\n"
        "5. Timeframe: short-term (days), medium-term (weeks), long-term (months)\n"
        "Respond in JSON format: {sentiment, confidence, tickers, summary, timeframe}"
    )

    def _call():
        return client.messages.create(
            model="claude-sonnet-4-5", max_tokens=256,
            system=system,
            messages=[{"role": "user", "content": f"Author: {take.author}\nTake: {take.content}"}],
        )

    try:
        resp = await asyncio.get_event_loop().run_in_executor(None, _call)
        text = resp.content[0].text
        import json as _json
        try:
            parsed = _json.loads(text)
        except Exception:
            # Try to extract JSON from response
            import re
            match = re.search(r'\{.*\}', text, re.DOTALL)
            parsed = _json.loads(match.group()) if match else {}

        return {
            "author": take.author, "content": take.content,
            "tickers": parsed.get("tickers", take.tickers),
            "sentiment": parsed.get("sentiment", "neutral"),
            "confidence": parsed.get("confidence", 50),
            "summary": parsed.get("summary", take.content[:200]),
            "timeframe": parsed.get("timeframe", "unknown"),
            "ai_analyzed": True,
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


# ═══════════════════════════════════════════════════════════
# Brokers — user-owned API key integrations (Alpaca paper/live, etc.)
# ═══════════════════════════════════════════════════════════

# ── Broker catalog exposed to the frontend /brokers page.
# "available" = we have a working integration; "coming_soon" = UI placeholder.
_BROKER_CATALOG: list[dict[str, Any]] = [
    {
        "id": "alpaca",
        "name": "Alpaca",
        "tagline": "Commission-free stocks, ETFs & crypto",
        "description": "API-first brokerage built for algorithmic traders. Paper trading included — test strategies risk-free before going live.",
        "tags": ["Stocks & ETFs", "Crypto", "Paper Trading", "REST & WebSocket"],
        "color": "#ffd700",
        "status": "available",
        "paper_supported": True,
        "docs_url": "https://alpaca.markets/docs",
    },
    {
        "id": "public",
        "name": "Public",
        "tagline": "Commission-free + options rebates",
        "description": "Trade stocks, ETFs, options, and crypto with zero commissions. Earn rebates on every options contract you trade.",
        "tags": ["Stocks & ETFs", "Options", "Crypto", "Options Rebates"],
        "color": "#ffffff",
        "status": "coming_soon",
        "paper_supported": False,
        "docs_url": "https://public.com/",
    },
    {
        "id": "tastytrade",
        "name": "tastytrade",
        "tagline": "Built for options traders",
        "description": "Options-focused brokerage with a powerful API designed by traders. Best-in-class for multi-leg strategies.",
        "tags": ["Options", "Futures", "Stocks", "Multi-leg Strategies"],
        "color": "#ff4500",
        "status": "coming_soon",
        "paper_supported": False,
        "docs_url": "https://developer.tastytrade.com/",
    },
    {
        "id": "coinbase",
        "name": "Coinbase Advanced",
        "tagline": "Institutional-grade crypto trading",
        "description": "Crypto trading via Coinbase Advanced API. Spot trading, derivatives, and deep liquidity across all major assets.",
        "tags": ["Crypto Spot", "Derivatives", "Advanced Orders", "Portfolio API"],
        "color": "#0052ff",
        "status": "coming_soon",
        "paper_supported": False,
        "docs_url": "https://docs.cdp.coinbase.com/advanced-trade/docs/welcome",
    },
    {
        "id": "ibkr",
        "name": "Interactive Brokers",
        "tagline": "Institutional-grade global access",
        "description": "Professional-grade platform with full options, futures, forex, and global market support.",
        "tags": ["Stocks & Options", "Futures", "Forex", "Global Markets"],
        "color": "#ff0000",
        "status": "coming_soon",
        "paper_supported": True,
        "docs_url": "https://www.interactivebrokers.com/en/trading/ib-api.php",
    },
    {
        "id": "robinhood",
        "name": "Robinhood",
        "tagline": "Simple, zero-commission trading",
        "description": "Intuitive trading for stocks, options, and crypto. The largest retail trading platform by users.",
        "tags": ["Stocks & ETFs", "Options", "Crypto", "Fractional Shares"],
        "color": "#00c805",
        "status": "coming_soon",
        "paper_supported": False,
        "docs_url": "https://robinhood.com/",
    },
]


class _AlpacaConnectRequest(BaseModel):
    key_id: str
    secret: str
    paper: bool = True


class _AlpacaOrderRequest(BaseModel):
    symbol: str
    qty: Optional[float] = None
    notional: Optional[float] = None
    side: str = "buy"  # buy | sell
    type: str = "market"  # market | limit | stop | stop_limit | trailing_stop
    time_in_force: str = "day"  # day | gtc | opg | cls | ioc | fok
    limit_price: Optional[float] = None
    stop_price: Optional[float] = None
    client_order_id: Optional[str] = None
    extended_hours: bool = False


@app.get("/api/brokers/list", tags=["Brokers"])
async def list_brokers():
    """
    Return the full broker catalog + connection state per broker.

    Response shape:
        {
          "brokers": [
            { "id": "alpaca", ..., "connected": bool, "key_id_masked": "...", "paper": bool }
          ]
        }
    """
    from backend.integrations.broker_store import list_connected
    connected = {c["broker"]: c for c in list_connected()}
    out = []
    for b in _BROKER_CATALOG:
        c = connected.get(b["id"])
        out.append({
            **b,
            "connected":      c is not None,
            "key_id_masked":  c.get("key_id_masked") if c else None,
            "connected_paper": c.get("paper", True) if c else None,
        })
    return {"brokers": out}


@app.post("/api/brokers/alpaca/connect", tags=["Brokers"])
async def alpaca_connect(req: _AlpacaConnectRequest):
    """
    Validate Alpaca credentials, and (on success) encrypt-and-persist them.
    Also returns the account snapshot so the UI can show the balance immediately.
    """
    from backend.integrations.alpaca import alpaca_probe
    from backend.integrations.broker_store import set_credentials

    ok, result = await alpaca_probe(req.key_id.strip(), req.secret.strip(), paper=req.paper)
    if not ok:
        raise HTTPException(status_code=400, detail=f"Alpaca connect failed: {result}")

    # Only save AFTER we've confirmed the creds actually work.
    set_credentials("alpaca", key_id=req.key_id.strip(), secret=req.secret.strip(), paper=req.paper)
    return {
        "connected": True,
        "paper": req.paper,
        "account": result,  # raw Alpaca account dict for immediate display
    }


@app.delete("/api/brokers/alpaca", tags=["Brokers"])
async def alpaca_disconnect():
    from backend.integrations.broker_store import delete_credentials
    removed = delete_credentials("alpaca")
    return {"disconnected": removed}


@app.get("/api/brokers/alpaca/account", tags=["Brokers"])
async def alpaca_account():
    from backend.integrations.alpaca import _with_alpaca
    result, err = await _with_alpaca(lambda ac: ac.get_account())
    if err:
        raise HTTPException(status_code=400, detail=err)
    return result


@app.get("/api/brokers/alpaca/positions", tags=["Brokers"])
async def alpaca_positions():
    from backend.integrations.alpaca import _with_alpaca
    result, err = await _with_alpaca(lambda ac: ac.list_positions())
    if err:
        raise HTTPException(status_code=400, detail=err)
    return {"positions": result}


@app.get("/api/brokers/alpaca/orders", tags=["Brokers"])
async def alpaca_orders(
    status: str = Query(default="all"),
    limit: int = Query(default=50, ge=1, le=500),
):
    from backend.integrations.alpaca import _with_alpaca
    result, err = await _with_alpaca(lambda ac: ac.list_orders(status=status, limit=limit))
    if err:
        raise HTTPException(status_code=400, detail=err)
    return {"orders": result}


@app.post("/api/brokers/alpaca/orders", tags=["Brokers"])
async def alpaca_place_order(req: _AlpacaOrderRequest):
    from backend.integrations.alpaca import _with_alpaca

    async def _place(ac):
        return await ac.place_order(
            symbol=req.symbol,
            qty=req.qty,
            notional=req.notional,
            side=req.side,
            type=req.type,
            time_in_force=req.time_in_force,
            limit_price=req.limit_price,
            stop_price=req.stop_price,
            client_order_id=req.client_order_id,
            extended_hours=req.extended_hours,
        )
    result, err = await _with_alpaca(_place)
    if err:
        raise HTTPException(status_code=400, detail=err)
    return {"order": result}


@app.delete("/api/brokers/alpaca/orders/{order_id}", tags=["Brokers"])
async def alpaca_cancel_order(order_id: str):
    from backend.integrations.alpaca import _with_alpaca
    _, err = await _with_alpaca(lambda ac: ac.cancel_order(order_id))
    if err:
        raise HTTPException(status_code=400, detail=err)
    return {"cancelled": order_id}


@app.get("/api/brokers/alpaca/clock", tags=["Brokers"])
async def alpaca_clock():
    from backend.integrations.alpaca import _with_alpaca
    result, err = await _with_alpaca(lambda ac: ac.get_clock())
    if err:
        raise HTTPException(status_code=400, detail=err)
    return result


# ═══════════════════════════════════════════════════════════
# Settings persistence — `/api/orchestrator/memory/*`
# ═══════════════════════════════════════════════════════════
# Lightweight JSON-backed user preferences. Lives at data/user_preferences.json
# (per-install, no auth — single-user local app). Trade-log delegation points
# at the existing /api/trades/history query.

_PREFS_PATH = os.path.join(_ROOT, "data", "user_preferences.json")


def _load_prefs() -> dict:
    if not os.path.exists(_PREFS_PATH):
        return {}
    try:
        with open(_PREFS_PATH, "r", encoding="utf-8") as f:
            return json.load(f) or {}
    except Exception as exc:
        logger.debug("prefs read failed: {}", exc)
        return {}


def _save_prefs(data: dict) -> None:
    os.makedirs(os.path.dirname(_PREFS_PATH), exist_ok=True)
    with open(_PREFS_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, default=str)


@app.get("/api/orchestrator/memory/preferences", tags=["Settings"])
async def get_user_preferences(export: bool = Query(default=False)):
    """Return saved UI preferences. `?export=true` streams the raw JSON."""
    prefs = _load_prefs()
    if export:
        from fastapi.responses import JSONResponse
        return JSONResponse(
            content=prefs,
            headers={"Content-Disposition": 'attachment; filename="lumare_preferences.json"'},
        )
    return {"preferences": prefs}


class _PreferencesUpdate(BaseModel):
    preferences: dict


@app.post("/api/orchestrator/memory/preferences", tags=["Settings"])
async def set_user_preferences(req: _PreferencesUpdate):
    """Merge-save the posted preferences dict into data/user_preferences.json."""
    existing = _load_prefs()
    existing.update(req.preferences or {})
    _save_prefs(existing)
    return {"preferences": existing, "saved": True}


@app.delete("/api/orchestrator/memory/preferences", tags=["Settings"])
async def clear_user_preferences():
    _save_prefs({})
    return {"preferences": {}, "cleared": True}


@app.get("/api/orchestrator/memory/trades", tags=["Settings"])
async def get_memory_trades(days: int = Query(default=90, ge=1, le=365)):
    """Alias to /api/trades/history — the Settings page reads from here."""
    return await get_trades_history(days=days, symbol=None, status=None)


@app.delete("/api/orchestrator/memory/trades", tags=["Settings"])
async def clear_memory_trades():
    """Truncate the SQLite trades table. Paper-trading data only — irreversible."""
    if _engine is None or getattr(_engine, "storage", None) is None:
        raise HTTPException(status_code=503, detail="storage not available")
    import sqlite3
    conn = None
    try:
        # Direct connection rather than any Storage helper so we don't
        # invent a new Storage API surface.
        conn = sqlite3.connect(_engine.settings.db_path)
        conn.execute("DELETE FROM trades")
        conn.commit()
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"clear failed: {exc}")
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
    return {"cleared": True}


# ═══════════════════════════════════════════════════════════
# Alpha signals — congressional trades
# ═══════════════════════════════════════════════════════════

@app.get("/api/alpha/congressional", tags=["Alpha"])
async def get_congressional_trades(
    days: int = Query(default=90, ge=1, le=365),
):
    """
    Recent US Congressional stock trades. Uses QuiverQuant when API key is
    configured; falls back to mock data with a clear `mock: True` flag.
    """
    if _engine is None:
        raise HTTPException(status_code=503, detail="engine not initialized")
    feed = getattr(_engine.aggregator, "congressional_feed", None)
    if feed is None:
        raise HTTPException(status_code=503, detail="congressional_feed not wired")
    try:
        df = await feed.get_recent_trades(days=days)
    except Exception as exc:
        logger.debug("congressional_feed.get_recent_trades failed: {}", exc)
        raise HTTPException(status_code=502, detail=f"provider error: {exc}")
    rows = df.to_dict(orient="records") if df is not None and not df.empty else []
    return {
        "days":   days,
        "count":  len(rows),
        "trades": rows,
        "mock":   bool(getattr(feed, "use_mock", True)),
    }


# ═══════════════════════════════════════════════════════════
# System
# ═══════════════════════════════════════════════════════════

@app.get("/api/system/status", response_model=EngineStatus, tags=["System"])
async def get_system_status(engine=Depends(get_engine)):
    """Get engine status and configuration metrics."""
    try:
        freshness = engine.aggregator.get_data_freshness()
    except Exception:
        freshness = None

    return EngineStatus(
        engine_initialized=True,
        instruments={
            "crypto": engine.settings.instruments.crypto_pairs,
            "equities": engine.settings.instruments.equity_symbols,
        },
        data_freshness=freshness,
        risk_config={
            "base_risk": engine.settings.risk.base_risk_per_trade,
            "max_heat": engine.settings.risk.max_portfolio_heat,
            "max_correlated": engine.settings.risk.max_correlated_positions,
            "drawdown_pause": engine.settings.risk.drawdown_pause_threshold,
            "drawdown_reduce": engine.settings.risk.drawdown_reduce_threshold,
            "drawdown_shutdown": engine.settings.risk.drawdown_shutdown_threshold,
            "daily_loss_cap": engine.settings.risk.daily_loss_cap,
        },
        validation_targets={
            "min_win_rate": engine.settings.validation.min_win_rate,
            "min_sharpe": engine.settings.validation.min_sharpe,
            "min_profit_factor": engine.settings.validation.min_profit_factor,
            "max_drawdown": engine.settings.validation.max_drawdown,
            "min_trades": engine.settings.validation.min_trades,
        },
        timestamp=datetime.now(timezone.utc).isoformat(),
    )


# ─── Helpers ─────────────────────────────────────────────

def _safe_float(val) -> Optional[float]:
    """Safely convert a value to float, returning None on failure."""
    if val is None:
        return None
    try:
        f = float(val)
        return f if pd.notna(f) else None
    except (ValueError, TypeError):
        return None


def _extract_backtest_summary(result, req: BacktestRequest) -> BacktestResultSummary:
    """Extract a BacktestResultSummary from the engine's backtest result object."""
    # The result can be a dict or an object with a .metrics attribute
    metrics = {}
    if isinstance(result, dict):
        metrics = result.get("metrics", result)
    elif hasattr(result, "metrics") and result.metrics:
        m = result.metrics
        metrics = m if isinstance(m, dict) else (m.__dict__ if hasattr(m, "__dict__") else {})

    return BacktestResultSummary(
        symbol=req.symbol,
        start_date=req.start_date,
        end_date=req.end_date,
        initial_capital=req.initial_capital,
        final_equity=_safe_float(metrics.get("final_equity")),
        total_return_pct=_safe_float(metrics.get("total_return_pct") or metrics.get("total_return")),
        total_trades=int(metrics["total_trades"]) if metrics.get("total_trades") is not None else None,
        win_rate=_safe_float(metrics.get("win_rate")),
        profit_factor=_safe_float(metrics.get("profit_factor")),
        sharpe_ratio=_safe_float(metrics.get("sharpe_ratio") or metrics.get("sharpe")),
        sortino_ratio=_safe_float(metrics.get("sortino_ratio") or metrics.get("sortino")),
        max_drawdown=_safe_float(metrics.get("max_drawdown")),
        calmar_ratio=_safe_float(metrics.get("calmar_ratio") or metrics.get("calmar")),
        status="completed",
    )


# ═══════════════════════════════════════════════════════════
# Options Picks Log — log suggestions, track outcomes
# ═══════════════════════════════════════════════════════════

def _options_db_path() -> str:
    if _engine is not None and hasattr(_engine, "settings") and hasattr(_engine.settings, "db_path"):
        return _engine.settings.db_path
    return os.path.join(_ROOT, "data", "lumare.db")


def _get_options_conn():
    import sqlite3 as _sqlite3
    db = _options_db_path()
    os.makedirs(os.path.dirname(db), exist_ok=True)
    conn = _sqlite3.connect(db, timeout=30.0)
    conn.row_factory = _sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    # Ensure table exists (idempotent)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS options_picks_log (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            pick_id         TEXT    NOT NULL UNIQUE,
            ticker          TEXT    NOT NULL,
            option_type     TEXT    NOT NULL,
            is_otm          INTEGER NOT NULL DEFAULT 1,
            strike          REAL    NOT NULL,
            expiry          TEXT    NOT NULL,
            dte_at_log      INTEGER NOT NULL,
            score           REAL    NOT NULL,
            mid_price       REAL    NOT NULL,
            underlying_price REAL   NOT NULL,
            delta           REAL,
            gamma           REAL,
            theta           REAL,
            vega            REAL,
            iv              REAL,
            iv_rank         REAL,
            volume          INTEGER,
            open_interest   INTEGER,
            breakeven       REAL,
            score_breakdown TEXT,
            source          TEXT,
            option_ticker   TEXT,
            logged_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            last_mark_price REAL,
            last_mark_pnl_pct REAL,
            last_marked_at  TEXT,
            status          TEXT    NOT NULL DEFAULT 'OPEN',
            exit_price      REAL,
            exit_underlying_price REAL,
            resolved_at     TEXT,
            pnl_pct         REAL,
            notes           TEXT
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_opts_ticker ON options_picks_log(ticker)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_opts_status ON options_picks_log(status)")
    # Migrate older DBs that predate the daily-mark / source columns.
    _cols = {r[1] for r in conn.execute("PRAGMA table_info(options_picks_log)").fetchall()}
    for _c, _ddl in [
        ("source", "ALTER TABLE options_picks_log ADD COLUMN source TEXT"),
        ("option_ticker", "ALTER TABLE options_picks_log ADD COLUMN option_ticker TEXT"),
        ("last_mark_price", "ALTER TABLE options_picks_log ADD COLUMN last_mark_price REAL"),
        ("last_mark_pnl_pct", "ALTER TABLE options_picks_log ADD COLUMN last_mark_pnl_pct REAL"),
        ("last_marked_at", "ALTER TABLE options_picks_log ADD COLUMN last_marked_at TEXT"),
    ]:
        if _c not in _cols:
            conn.execute(_ddl)
    conn.commit()
    return conn


class OptionsPickLogRequest(BaseModel):
    ticker: str
    option_type: str                   # CALL or PUT
    is_otm: bool = True
    strike: float
    expiry: str                        # YYYY-MM-DD
    dte_at_log: int
    score: float
    mid_price: float
    underlying_price: float
    delta: Optional[float] = None
    gamma: Optional[float] = None
    theta: Optional[float] = None
    vega: Optional[float] = None
    iv: Optional[float] = None
    iv_rank: Optional[float] = None
    volume: Optional[int] = None
    open_interest: Optional[int] = None
    breakeven: Optional[float] = None
    score_breakdown: Optional[dict] = None
    notes: Optional[str] = None


class OptionsPickResolveRequest(BaseModel):
    status: str              # WIN, LOSS, EXPIRED, CANCELLED
    exit_price: Optional[float] = None
    exit_underlying_price: Optional[float] = None
    notes: Optional[str] = None


@app.post("/api/options/picks/log", tags=["Options"])
async def log_options_pick(body: OptionsPickLogRequest):
    """Log an options suggestion from the engine for backtest tracking."""
    import uuid, json as _json
    pick_id = f"opt-{uuid.uuid4().hex[:12]}"
    conn = _get_options_conn()
    try:
        conn.execute("""
            INSERT INTO options_picks_log
              (pick_id, ticker, option_type, is_otm, strike, expiry, dte_at_log,
               score, mid_price, underlying_price, delta, gamma, theta, vega,
               iv, iv_rank, volume, open_interest, breakeven, score_breakdown, notes)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        """, (
            pick_id,
            body.ticker.upper(),
            body.option_type.upper(),
            1 if body.is_otm else 0,
            body.strike,
            body.expiry,
            body.dte_at_log,
            body.score,
            body.mid_price,
            body.underlying_price,
            body.delta,
            body.gamma,
            body.theta,
            body.vega,
            body.iv,
            body.iv_rank,
            body.volume,
            body.open_interest,
            body.breakeven,
            _json.dumps(body.score_breakdown) if body.score_breakdown else None,
            body.notes,
        ))
        conn.commit()
        return {"pick_id": pick_id, "status": "logged"}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
    finally:
        conn.close()


@app.get("/api/options/picks", tags=["Options"])
async def list_options_picks(
    status: Optional[str] = Query(None, description="Filter: OPEN, WIN, LOSS, EXPIRED, CANCELLED"),
    ticker: Optional[str] = Query(None),
    limit: int = Query(200, ge=1, le=1000),
):
    """List logged options picks, newest first."""
    conn = _get_options_conn()
    try:
        q = "SELECT * FROM options_picks_log WHERE 1=1"
        params: list = []
        if status:
            q += " AND status = ?"
            params.append(status.upper())
        if ticker:
            q += " AND ticker = ?"
            params.append(ticker.upper())
        q += " ORDER BY logged_at DESC LIMIT ?"
        params.append(limit)
        rows = conn.execute(q, params).fetchall()
        return {"picks": [dict(r) for r in rows], "total": len(rows)}
    finally:
        conn.close()


@app.post("/api/options/picks/{pick_id}/resolve", tags=["Options"])
async def resolve_options_pick(pick_id: str, body: OptionsPickResolveRequest):
    """Mark a pick as WIN / LOSS / EXPIRED / CANCELLED and record the exit price."""
    valid_statuses = {"WIN", "LOSS", "EXPIRED", "CANCELLED"}
    if body.status.upper() not in valid_statuses:
        raise HTTPException(status_code=400, detail=f"status must be one of {valid_statuses}")

    conn = _get_options_conn()
    try:
        row = conn.execute(
            "SELECT * FROM options_picks_log WHERE pick_id = ?", (pick_id,)
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Pick not found")

        # Calculate P&L % if exit_price provided
        pnl_pct = None
        if body.exit_price is not None and row["mid_price"] and row["mid_price"] > 0:
            pnl_pct = (body.exit_price - row["mid_price"]) / row["mid_price"] * 100

        conn.execute("""
            UPDATE options_picks_log
            SET status = ?, exit_price = ?, exit_underlying_price = ?,
                resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
                pnl_pct = ?,
                notes = COALESCE(?, notes)
            WHERE pick_id = ?
        """, (
            body.status.upper(),
            body.exit_price,
            body.exit_underlying_price,
            pnl_pct,
            body.notes,
            pick_id,
        ))
        conn.commit()
        return {"pick_id": pick_id, "status": body.status.upper(), "pnl_pct": pnl_pct}
    finally:
        conn.close()


@app.get("/api/options/picks/stats", tags=["Options"])
async def options_picks_stats():
    """
    Aggregate backtest stats across all logged options picks.
    Returns overall win rate + breakdown by score tier (A 80-100, B 60-79, C <60).
    """
    import json as _json
    conn = _get_options_conn()
    try:
        rows = conn.execute("SELECT * FROM options_picks_log").fetchall()
        picks = [dict(r) for r in rows]

        total = len(picks)
        open_count = sum(1 for p in picks if p["status"] == "OPEN")
        resolved = [p for p in picks if p["status"] not in ("OPEN", "CANCELLED")]

        wins = [p for p in resolved if p["status"] == "WIN"]
        losses = [p for p in resolved if p["status"] == "LOSS"]
        expired = [p for p in resolved if p["status"] == "EXPIRED"]

        win_rate = len(wins) / len(resolved) if resolved else None
        pnls = [p["pnl_pct"] for p in resolved if p["pnl_pct"] is not None]
        avg_return = sum(pnls) / len(pnls) if pnls else None

        # Score tier breakdown
        def tier(score):
            if score >= 80: return "A"
            if score >= 60: return "B"
            return "C"

        tier_stats = {}
        for t_label in ("A", "B", "C"):
            tier_picks = [p for p in resolved if tier(p["score"]) == t_label]
            tier_wins = [p for p in tier_picks if p["status"] == "WIN"]
            tier_pnls = [p["pnl_pct"] for p in tier_picks if p["pnl_pct"] is not None]
            tier_stats[t_label] = {
                "label": {"A": "Strong (80-100)", "B": "Moderate (60-79)", "C": "Weak (<60)"}[t_label],
                "total": len(tier_picks),
                "wins": len(tier_wins),
                "win_rate": len(tier_wins) / len(tier_picks) if tier_picks else None,
                "avg_return_pct": sum(tier_pnls) / len(tier_pnls) if tier_pnls else None,
            }

        # Per-ticker summary
        tickers_seen = list(dict.fromkeys(p["ticker"] for p in picks))
        per_ticker = {}
        for sym in tickers_seen:
            sym_resolved = [p for p in resolved if p["ticker"] == sym]
            sym_wins = [p for p in sym_resolved if p["status"] == "WIN"]
            sym_pnls = [p["pnl_pct"] for p in sym_resolved if p["pnl_pct"] is not None]
            per_ticker[sym] = {
                "total": len([p for p in picks if p["ticker"] == sym]),
                "resolved": len(sym_resolved),
                "wins": len(sym_wins),
                "win_rate": len(sym_wins) / len(sym_resolved) if sym_resolved else None,
                "avg_return_pct": sum(sym_pnls) / len(sym_pnls) if sym_pnls else None,
            }

        return {
            "total_picks": total,
            "open": open_count,
            "resolved": len(resolved),
            "wins": len(wins),
            "losses": len(losses),
            "expired": len(expired),
            "win_rate": win_rate,
            "avg_return_pct": avg_return,
            "by_score_tier": tier_stats,
            "per_ticker": per_ticker,
        }
    finally:
        conn.close()


# Options universe for OTM-call suggestions (liquid optionable names).
_OPTIONS_UNIVERSE = [
    "NVDA", "AAPL", "MSFT", "META", "TSLA", "AMZN", "GOOGL", "AMD",
    "INTC", "AMC", "SOFI", "MSTR", "SPY", "QQQ", "PLTR", "COIN",
]


@app.get("/api/options/suggestions", tags=["Options"])
async def options_suggestions(
    top_n: int = Query(7, ge=1, le=25),
    min_dte: int = Query(7, ge=0, le=365),
    max_dte: int = Query(60, ge=1, le=365),
    universe: Optional[str] = Query(None, description="Comma-separated tickers; defaults to liquid optionable set"),
):
    """
    The Best OTM Calls list — ranked from REAL Polygon options data.
    No mock fallback: if real data is unavailable this returns 503 with a clear
    reason rather than fabricating a chain.
    """
    from backend.core.options_picker import generate_otm_call_picks
    from backend.data.options_feed import OptionsDataUnavailable

    if _engine is None or getattr(_engine, "options_feed", None) is None:
        raise HTTPException(status_code=503, detail="Engine/options feed not initialized")

    syms = [s.strip().upper() for s in universe.split(",")] if universe else _OPTIONS_UNIVERSE
    try:
        result = await generate_otm_call_picks(
            _engine.options_feed, syms, top_n=top_n, min_dte=min_dte, max_dte=max_dte,
        )
        return result
    except OptionsDataUnavailable as exc:
        raise HTTPException(status_code=503, detail=f"Real options data unavailable: {exc}")


@app.get("/api/options/chain", tags=["Options"])
async def options_chain(
    underlying: str = Query(..., description="Underlying ticker, e.g. NVDA"),
    expiry: Optional[str] = Query(None, description="Exact expiry YYYY-MM-DD"),
    contract_type: Optional[str] = Query(None, description="call | put | (both)"),
):
    """
    Live options chain snapshot from Polygon (real Greeks/IV/OI/quotes).
    503 if real data can't be fetched — never synthetic.
    """
    from backend.data.options_feed import OptionsDataUnavailable

    if _engine is None or getattr(_engine, "options_feed", None) is None:
        raise HTTPException(status_code=503, detail="Engine/options feed not initialized")
    try:
        chain = await _engine.options_feed.get_chain_snapshot(
            underlying, contract_type=contract_type, expiration_date=expiry, max_contracts=250,
        )
        return {"underlying": underlying.upper(), "expiry": expiry, "contracts": chain, "count": len(chain)}
    except OptionsDataUnavailable as exc:
        raise HTTPException(status_code=503, detail=f"Real options data unavailable: {exc}")


@app.post("/api/options/picks/run-now", tags=["Options"])
async def options_picks_run_now():
    """Manually trigger the daily pick-log job (generate + auto-log today's picks)."""
    from backend.scheduler.options_cron import run_daily_pick_log_once
    try:
        return await run_daily_pick_log_once(_engine)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/api/options/picks/resolve-now", tags=["Options"])
async def options_picks_resolve_now():
    """Manually trigger the daily P&L resolver (re-mark open picks, settle expiries)."""
    from backend.scheduler.options_cron import run_daily_pnl_resolve_once
    try:
        return await run_daily_pnl_resolve_once(_engine)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/api/options/cron/config", tags=["Options"])
async def options_cron_get_config():
    from backend.scheduler.options_cron import load_options_cron_config
    return load_options_cron_config()


@app.put("/api/options/cron/config", tags=["Options"])
async def options_cron_put_config(patch: dict):
    from backend.scheduler.options_cron import save_options_cron_config
    return save_options_cron_config(patch)
