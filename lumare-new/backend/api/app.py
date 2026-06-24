"""
Lumare API — FastAPI application.

Provides REST endpoints for the frontend to consume market data,
scoring signals, portfolio state, backtest results, and alpha feeds.
"""

import asyncio
import math
import os
import random
import time
import traceback
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from typing import Optional

import httpx
import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException, Query, Depends, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from loguru import logger

from backend.api.schemas import (
    BacktestRequest,
    BacktestResultSummary,
    BacktestResultsResponse,
    BacktestRunResponse,
    CandleData,
    CandlesResponse,
    CongressionalTrade,
    CongressionalTradesResponse,
    COTReport,
    COTPositioningResponse,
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
from backend.api.websocket import ws_manager, notification_manager

# ─── Engine Singleton ────────────────────────────────────

_engine = None
_orchestrator = None
_last_backtest_result = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Initialize the LumareEngine and Orchestrator on startup."""
    global _engine, _orchestrator
    try:
        from backend.main import LumareEngine
        from backend.orchestrator.router import Orchestrator
        _engine = LumareEngine()
        _orchestrator = Orchestrator(engine=_engine, settings=_engine.settings)
        logger.info("Lumare API started — engine + orchestrator initialized")

        # Start WebSocket price streaming in the background
        asyncio.create_task(ws_manager.start_price_stream(_engine))

        # Start SL/TP monitoring background task
        asyncio.create_task(_monitor_sl_tp_task(_engine))

        # Pre-load recent candle data for key symbols (runs in background, non-blocking)
        asyncio.create_task(_preload_candles(_engine))
    except Exception as exc:
        logger.error(f"Failed to initialize LumareEngine: {exc}")
        _engine = None
        _orchestrator = None
    yield
    ws_manager.stop()
    logger.info("Lumare API shutting down")


# ─── Sentry (production error tracking, opt-in via env) ───────
# Set SENTRY_DSN to enable. No-op when unset, so dev stays untouched.
_SENTRY_DSN = os.getenv("SENTRY_DSN", "")
if _SENTRY_DSN:
    try:
        import sentry_sdk  # type: ignore
        from sentry_sdk.integrations.fastapi import FastApiIntegration  # type: ignore
        from sentry_sdk.integrations.asyncio import AsyncioIntegration  # type: ignore
        sentry_sdk.init(
            dsn=_SENTRY_DSN,
            integrations=[FastApiIntegration(), AsyncioIntegration()],
            traces_sample_rate=float(os.getenv("SENTRY_TRACES_SAMPLE", "0.05")),
            environment=os.getenv("LUMARE_ENV", "production"),
            release=os.getenv("LUMARE_RELEASE", "1.0.0"),
        )
        logger.info("Sentry initialised")
    except ImportError:
        logger.warning(
            "SENTRY_DSN set but sentry-sdk not installed. "
            "Run: pip install 'sentry-sdk[fastapi]'"
        )

app = FastAPI(
    title="Lumare Capital Intelligence API",
    description="REST API for the Lumare Macro Intelligence Engine",
    version="0.1.0",
    lifespan=lifespan,
)

# ─── Rate limiting (in-memory token bucket per client IP) ─────
# Lightweight protection against runaway clients. Production deployments
# behind a reverse proxy should layer their own rate limit at the edge
# (Cloudflare, Caddy, Nginx) — this is a baseline so the API is never
# unprotected. No Redis dep so it works on free-tier deployments.

from collections import defaultdict
from threading import Lock

_RATE_BUCKETS: dict[tuple[str, str], list[float]] = defaultdict(list)
_RATE_LOCK = Lock()


def _client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def rate_limit(window_seconds: float, max_calls: int):
    """FastAPI dependency that throws 429 when client exceeds budget."""

    async def _check(request: Request):
        now = time.monotonic()
        key = (_client_ip(request), request.url.path)
        with _RATE_LOCK:
            bucket = _RATE_BUCKETS[key]
            # Evict expired
            cutoff = now - window_seconds
            while bucket and bucket[0] < cutoff:
                bucket.pop(0)
            if len(bucket) >= max_calls:
                retry_after = max(1, int(window_seconds - (now - bucket[0])))
                raise HTTPException(
                    429,
                    detail=f"Rate limit exceeded ({max_calls}/{int(window_seconds)}s). "
                           f"Retry in {retry_after}s.",
                    headers={"Retry-After": str(retry_after)},
                )
            bucket.append(now)
            # Drop emptied buckets so _RATE_BUCKETS doesn't grow unbounded
            # with one entry per (ip, path) ever seen over the process lifetime.
            for stale_key in [k for k, v in _RATE_BUCKETS.items() if not v and k != key]:
                del _RATE_BUCKETS[stale_key]
    return _check


# Convenience presets for common patterns
_burst_limit = rate_limit(window_seconds=10, max_calls=10)    # mutation calls
_read_limit = rate_limit(window_seconds=10, max_calls=100)    # read calls
_expensive_limit = rate_limit(window_seconds=60, max_calls=20)  # heavy compute
_auth_limit = rate_limit(window_seconds=60, max_calls=5)     # login/register brute-force guard


# ─── Authentication gate for state-changing endpoints ─────
# Session tokens are issued by /api/auth/login and /api/auth/register
# (see the Authentication section below) and held in _auth_tokens.
# Declared here because the first protected route is defined long before
# that section. JWTs (LUMARE_JWT_SECRET / Supabase) are also accepted so
# multi-tenant deployments work without the session-token store.
#
# Every endpoint that can place an order, move a position, or start/stop
# the bot MUST carry Depends(require_auth). Reads stay public.
# Escape hatch for local development only: LUMARE_DEV_OPEN=1 (never set
# this in production — it re-opens the trading endpoints to anyone).

_auth_tokens: dict[str, str] = {}  # session token -> user_id


def require_auth(request: Request) -> str:
    """Return the authenticated user id, or raise 401.

    Accepts either a session token from /api/auth/login or, when
    LUMARE_JWT_SECRET is configured, a signed JWT bearer token.
    """
    header = request.headers.get("authorization", "")
    token = header.split(" ", 1)[1].strip() if header.lower().startswith("bearer ") else ""

    if token:
        user_id = _auth_tokens.get(token)
        if user_id:
            return user_id
        try:
            from backend.api.auth import is_multi_tenant, _decode_token
            if is_multi_tenant():
                claims = _decode_token(token)
                sub = claims.get("sub") or claims.get("user_id") or claims.get("uid")
                if sub:
                    return str(sub)
        except HTTPException:
            pass  # fall through to the explicit 401 below

    if os.getenv("LUMARE_DEV_OPEN", "0") == "1":
        return "default"

    raise HTTPException(
        401,
        "Authentication required. Log in via /api/auth/login and send "
        "'Authorization: Bearer <token>'. (Local dev only: set LUMARE_DEV_OPEN=1.)",
    )


def require_active_subscription(user_id: str = Depends(require_auth)) -> str:
    """Gate for the paid /options scanner endpoints (market/analyze/expiration/
    best-expiration — NOT /api/options/recommendations, which backs the free
    /flow page and must stay public). Checks the same users.subscription_active
    column the Stripe webhook writes via /api/internal/update-subscription."""
    if user_id == "default" and os.getenv("LUMARE_DEV_OPEN", "0") == "1":
        return user_id  # local-dev auth bypass already covers this case

    conn = _get_auth_db()
    row = conn.execute("SELECT email, subscription_active FROM users WHERE id=?", (user_id,)).fetchone()
    if not row:
        raise HTTPException(402, "An active Lumare subscription is required for the options scanner.")
    _, active = _effective_subscription(row["email"], "core", bool(row["subscription_active"]))
    if not active:
        raise HTTPException(
            402,
            "An active Lumare subscription is required for the options scanner. "
            "Subscribe from /options or /settings.",
        )
    return user_id


def require_options_access(request: Request) -> Optional[str]:
    """Combined auth + subscription gate for the four paid /options scanner
    routes, toggled by LUMARE_OPTIONS_GATE_ENABLED.

    OFF by default (pre-launch — no waitlist/paying users yet, see
    PROGRESS.md): the scanner is fully public, exactly like the free
    /api/options/recommendations endpoint — no login, no subscription.
    Set LUMARE_OPTIONS_GATE_ENABLED=1 once ready to require a subscription
    again; the underlying require_auth/require_active_subscription/allowlist
    logic is untouched and ready to go the moment it's flipped back on.
    """
    if os.getenv("LUMARE_OPTIONS_GATE_ENABLED", "0") != "1":
        return None
    user_id = require_auth(request)
    return require_active_subscription(user_id)


# ─── CORS ────────────────────────────────────────────────
# Production: set LUMARE_CORS_ORIGINS to a comma-separated list of exact
# allowed origins, e.g. "https://app.lumare.io,https://lumare.vercel.app".
# Localhost is always allowed for dev. Empty / unset means localhost-only.

_extra_origins = [
    o.strip()
    for o in os.getenv("LUMARE_CORS_ORIGINS", "").split(",")
    if o.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_extra_origins,
    # Dev-only wildcard: localhost/127.0.0.1 on any port. Production origins
    # must be pinned exactly via LUMARE_CORS_ORIGINS — *.vercel.app and
    # *.up.railway.app are public PaaS domains anyone can register, so
    # matching them broadly + allow_credentials=True would let an attacker's
    # own deployment make credentialed cross-origin requests against this API.
    allow_origin_regex=r"https?://(localhost|127\.0\.0\.1)(:\d+)?",
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE", "PUT", "PATCH", "OPTIONS"],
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
    """
    Basic health check.

    Returns 'ok' when the engine is initialized.
    Returns 'degraded' when engine failed to start (check logs).

    Production monitors should alert on anything other than 'ok'.
    """
    status = "ok" if _engine is not None else "degraded"
    return HealthResponse(
        status=status,
        timestamp=datetime.now(timezone.utc).isoformat(),
    )


@app.get("/api/health/deep", tags=["System"])
async def health_check_deep():
    """
    Deep health check — validates engine, storage, key data feeds, and safety gates.
    Safe to expose publicly (reveals no secrets, only boolean states).
    """
    checks: dict = {}
    overall = "ok"

    # Engine
    checks["engine"] = "ok" if _engine is not None else "fail"
    if _engine is None:
        overall = "degraded"
        return {"status": overall, "checks": checks, "timestamp": datetime.now(timezone.utc).isoformat()}

    # Storage
    try:
        _ = _engine.storage.get_candles("BTCUSDT", "1H",
            (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat(),
            datetime.now(timezone.utc).isoformat())
        checks["storage"] = "ok"
    except Exception as exc:
        checks["storage"] = f"fail: {exc}"
        overall = "degraded"

    # Safety gate
    checks["live_trading_disabled"] = os.getenv("LUMARE_ALLOW_LIVE", "0") == "0"
    if os.getenv("LUMARE_ALLOW_LIVE", "0") != "0":
        checks["live_trading_disabled"] = False
        overall = "warn"  # live trading is intentionally enabled

    # API keys configured
    checks["keys"] = {
        "polygon":       bool(os.getenv("POLYGON_API_KEY")),
        "fred":          bool(os.getenv("FRED_API_KEY")),
        "quiver_quant":  bool(os.getenv("QUIVERQUANT_API_KEY") or os.getenv("QUIVER_QUANT_KEY")),
        "anthropic":     bool(os.getenv("ANTHROPIC_API_KEY")),
    }

    return {
        "status": overall,
        "checks": checks,
        "engine_initialized": _engine is not None,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.get("/api/setup/status", tags=["System"])
async def setup_status():
    """
    Reports which API keys are configured vs. missing.
    Used by the frontend to show honest data-source badges.
    Does NOT reveal key values — only presence (True/False).
    """
    cfg = {
        "polygon":          bool(os.getenv("POLYGON_API_KEY")),
        "fred":             bool(os.getenv("FRED_API_KEY")),
        "unusual_whales":   bool(os.getenv("UNUSUAL_WHALES_API_KEY") or os.getenv("UNUSUAL_WHALES_KEY")),
        "quiver_quant":     bool(os.getenv("QUIVERQUANT_API_KEY") or os.getenv("QUIVER_QUANT_KEY")),
        "blowfin":          bool(os.getenv("BLOWFIN_API_KEY")),
        "alpaca":           bool(os.getenv("ALPACA_API_KEY")),
        "anthropic":        bool(os.getenv("ANTHROPIC_API_KEY")),
        "supabase":         bool(os.getenv("NEXT_PUBLIC_SUPABASE_URL")),
        "stripe":           bool(os.getenv("STRIPE_SECRET_KEY")),
    }

    data_sources = {
        "crypto_prices":    "live_kraken_public",   # always real — Kraken public API
        "equity_prices":    "live_polygon" if cfg["polygon"] else "fallback_yfinance",
        "macro":            "live_fred" if cfg["fred"] else "fallback_estimates",
        "congressional":    "live_quiver_quant" if cfg["quiver_quant"] else "unavailable",
        "options_flow":     "live_unusual_whales" if cfg["unusual_whales"] else "unavailable",
        "crypto_execution": "live_blowfin" if cfg["blowfin"] else "paper_only",
        "equity_execution": "live_alpaca" if cfg["alpaca"] else "paper_only",
        "ai_signals":       "live_claude" if cfg["anthropic"] else "rule_based_only",
    }

    completeness = sum(1 for v in cfg.values() if v) / len(cfg)

    return {
        "api_keys": cfg,
        "data_sources": data_sources,
        "setup_completeness_pct": round(completeness * 100, 1),
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


# ═══════════════════════════════════════════════════════════
# Market Data
# ═══════════════════════════════════════════════════════════

@app.get("/api/markets/prices", response_model=PricesResponse, tags=["Markets"])
async def get_prices(engine=Depends(get_engine)):
    """Get latest prices for all watched symbols via Kraken (crypto) + equities feed."""

    crypto_symbols = engine.settings.instruments.crypto_pairs
    equity_symbols = engine.settings.instruments.equity_symbols
    prices = []

    # ── Crypto: batch fetch from Kraken ──
    _KRAKEN_MAP = {
        "BTCUSDT": "XBTUSD", "ETHUSDT": "ETHUSD", "SOLUSDT": "SOLUSD",
        "XRPUSDT": "XRPUSD", "ADAUSDT": "ADAUSD", "AVAXUSDT": "AVAXUSD",
        "DOGEUSDT": "XDGUSD", "LINKUSDT": "LINKUSD", "DOTUSDT": "DOTUSD",
        "MATICUSDT": "MATICUSD",
    }
    # Kraken returns inconsistent keys — build a reverse map of all possible forms
    _KRAKEN_ALIASES = {
        "XBTUSD": ["XXBTZUSD", "XBTUSD"],
        "ETHUSD": ["XETHZUSD", "ETHUSD"],
        "SOLUSD": ["SOLUSD"],
        "XRPUSD": ["XXRPZUSD", "XRPUSD"],
        "ADAUSD": ["ADAUSD"],
        "AVAXUSD": ["AVAXUSD"],
        "XDGUSD": ["XXDGZUSD", "XDGUSD"],
        "LINKUSD": ["LINKUSD"],
        "DOTUSD": ["DOTUSD"],
        "MATICUSD": ["MATICUSD"],
    }
    kraken_pairs = [_KRAKEN_MAP.get(s, s) for s in crypto_symbols if s in _KRAKEN_MAP]
    kraken_data = {}
    if kraken_pairs:
        try:
            async with httpx.AsyncClient(timeout=8) as client:
                resp = await client.get(
                    f"https://api.kraken.com/0/public/Ticker?pair={','.join(kraken_pairs)}"
                )
                if resp.status_code == 200:
                    kraken_data = resp.json().get("result", {})
        except Exception as exc:
            logger.warning(f"Kraken batch fetch failed: {exc}")

    def _find_kraken(pair: str) -> dict | None:
        # Direct lookup
        if pair in kraken_data:
            return kraken_data[pair]
        # Alias lookup
        for alias in _KRAKEN_ALIASES.get(pair, []):
            if alias in kraken_data:
                return kraken_data[alias]
        return None

    for sym in crypto_symbols:
        kp = _KRAKEN_MAP.get(sym)
        kd = _find_kraken(kp) if kp else None
        if kd:
            last = float(kd["c"][0])
            open_24h = float(kd["o"])
            change_pct = ((last - open_24h) / open_24h * 100) if open_24h else 0
            prices.append(PriceData(
                symbol=sym,
                price=last,
                change_24h=round(change_pct, 2),
                volume_24h=float(kd["v"][1]),
                high_24h=float(kd["h"][1]),
                low_24h=float(kd["l"][1]),
                timestamp=datetime.now(timezone.utc).isoformat(),
            ))
        else:
            # Omit rather than fabricate a $0.00 quote — PriceData.price is a
            # required float, so a placeholder here would be schematically
            # identical to a real quote and could be mistaken for "this asset
            # is worth nothing" (CLAUDE.md #1: never fabricate — empty > fake).
            logger.warning(f"No Kraken price for {sym} — omitting from response")

    # ── Equities: use Alpaca (fast, real-time) with yfinance fallback ──
    # Polygon free tier does NOT support real-time quotes (only historical bars).
    # Using Polygon for prices causes 85-second timeouts. Use Alpaca or yfinance.
    if equity_symbols:
        try:
            import yfinance as yf
            tickers_str = " ".join(equity_symbols)
            raw = await asyncio.wait_for(
                asyncio.get_event_loop().run_in_executor(
                    None, lambda: yf.download(tickers_str, period="2d", interval="1d",
                                              auto_adjust=True, progress=False)
                ),
                timeout=8.0,
            )
            # yf.download returns MultiIndex when multiple tickers
            import numpy as _np
            for sym in equity_symbols:
                try:
                    if len(equity_symbols) == 1:
                        close = float(raw["Close"].iloc[-1])
                        prev  = float(raw["Close"].iloc[-2]) if len(raw) > 1 else close
                        vol   = float(raw["Volume"].iloc[-1])
                        high  = float(raw["High"].iloc[-1])
                        low   = float(raw["Low"].iloc[-1])
                    else:
                        close = float(raw["Close"][sym].iloc[-1])
                        prev  = float(raw["Close"][sym].iloc[-2]) if len(raw) > 1 else close
                        vol   = float(raw["Volume"][sym].iloc[-1])
                        high  = float(raw["High"][sym].iloc[-1])
                        low   = float(raw["Low"][sym].iloc[-1])
                    chg = ((close - prev) / prev * 100) if prev else 0
                    prices.append(PriceData(
                        symbol=sym,
                        price=round(close, 4),
                        change_24h=round(chg, 2),
                        volume_24h=round(vol),
                        high_24h=round(high, 4),
                        low_24h=round(low, 4),
                        timestamp=datetime.now(timezone.utc).isoformat(),
                    ))
                except Exception as exc:
                    logger.warning(f"No yfinance quote for {sym} — omitting from response: {exc}")
        except Exception as exc:
            logger.warning(f"yfinance bulk price fetch failed: {exc}")
            # Omit rather than fabricate $0.00 quotes for every equity symbol
            # (CLAUDE.md #1: never fabricate — empty > fake; a $0.00 PriceData
            # is schematically identical to a real quote of zero).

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
    """Get OHLCV candle data — Kraken for crypto, yfinance/Polygon for equities."""
    _TF_MINUTES = {"1M": 1, "5M": 5, "15M": 15, "1H": 60, "4H": 240, "1D": 1440}
    _KRK = {
        "BTCUSDT": "XBTUSD", "ETHUSDT": "ETHUSD", "SOLUSDT": "SOLUSD",
        "XRPUSDT": "XRPUSD", "ADAUSDT": "ADAUSD", "AVAXUSDT": "AVAXUSD",
        "DOGEUSDT": "XDGUSD", "LINKUSDT": "LINKUSD",
    }

    interval = _TF_MINUTES.get(timeframe, 60)
    candles = []

    # Try Kraken for crypto symbols
    if symbol in _KRK:
        try:
            since = int((datetime.now(timezone.utc) - timedelta(minutes=interval * limit)).timestamp())
            async with httpx.AsyncClient(timeout=10) as client:
                resp = await client.get(
                    f"https://api.kraken.com/0/public/OHLC?pair={_KRK[symbol]}&interval={interval}&since={since}"
                )
                if resp.status_code == 200:
                    data = resp.json()
                    result = data.get("result", {})
                    # Kraken returns data under a key that varies — grab the first array
                    ohlc_data = None
                    for k, v in result.items():
                        if isinstance(v, list) and len(v) > 0:
                            ohlc_data = v
                            break
                    if ohlc_data:
                        for row in ohlc_data[-limit:]:
                            # [timestamp, open, high, low, close, vwap, volume, count]
                            candles.append(CandleData(
                                timestamp=datetime.fromtimestamp(int(row[0]), tz=timezone.utc).isoformat(),
                                open=float(row[1]),
                                high=float(row[2]),
                                low=float(row[3]),
                                close=float(row[4]),
                                volume=float(row[6]),
                                vwap=float(row[5]) if row[5] else None,
                                trade_count=int(row[7]) if len(row) > 7 else None,
                            ))
        except Exception as exc:
            logger.warning(f"Kraken OHLC failed for {symbol}: {exc}")

    # Fallback for equities: use yfinance via equities_feed, then mock as last resort
    if not candles:
        # Map API timeframe to equities_feed timeframe
        _API_TO_FEED_TF = {
            "1M": "1min", "5M": "5min", "15M": "15min",
            "1H": "1hour", "4H": "1hour", "1D": "1day",
        }
        feed_tf = _API_TO_FEED_TF.get(timeframe, "1day")

        try:
            df = await engine.equities_feed.get_ohlcv(
                symbol=symbol,
                timeframe=feed_tf,
                start_date=start if start else None,
                end_date=end if end else None,
            )
            if not df.empty:
                for _, row in df.tail(limit).iterrows():
                    ts = row["timestamp"]
                    ts_str = ts.isoformat() if hasattr(ts, "isoformat") else str(ts)
                    candles.append(CandleData(
                        timestamp=ts_str,
                        open=round(float(row["open"]), 6),
                        high=round(float(row["high"]), 6),
                        low=round(float(row["low"]), 6),
                        close=round(float(row["close"]), 6),
                        volume=round(float(row["volume"])),
                    ))
        except Exception as exc:
            logger.warning(f"Equities feed OHLCV failed for {symbol}: {exc}")

    # Last-resort mock if still no candles (e.g. unknown symbol, all APIs failed)
    if not candles:
        import math, random
        _BASES = {"SPY": 568, "QQQ": 487, "AAPL": 217, "TSLA": 172, "NVDA": 950,
                  "AMZN": 187, "MSFT": 390, "GOOGL": 160, "META": 590, "AMD": 105,
                  "BTCUSDT": 67500, "ETHUSDT": 2060, "SOLUSDT": 84, "XRPUSDT": 1.34}
        base = _BASES.get(symbol, 100)
        now_ts = datetime.now(timezone.utc)
        price = base * (0.97 + random.random() * 0.06)
        vol = base * 0.008
        for i in range(limit, 0, -1):
            ts = now_ts - timedelta(minutes=interval * i)
            drift = math.sin(i / 40) * vol * 0.5
            o = price + drift
            move = (random.random() - 0.48) * vol * 2
            c = o + move
            h = max(o, c) + random.random() * vol * 0.7
            l = min(o, c) - random.random() * vol * 0.7
            candles.append(CandleData(
                timestamp=ts.isoformat(),
                open=round(o, 6), high=round(h, 6), low=round(l, 6),
                close=round(c, 6), volume=round(base * (500 + random.random() * 2000)),
            ))
            price = c

    return CandlesResponse(symbol=symbol, timeframe=timeframe, candles=candles, count=len(candles))


# ═══════════════════════════════════════════════════════════
# Scoring
# ═══════════════════════════════════════════════════════════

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
    """Get the current market regime classification — computed live from yfinance."""
    now = datetime.now(timezone.utc)

    # Try cached regime first
    regime_data = engine.storage.get_latest_regime(symbol)
    if regime_data and regime_data.get("new_regime"):
        return RegimeResponse(
            symbol=symbol,
            regime=regime_data.get("new_regime"),
            previous_regime=regime_data.get("previous_regime"),
            trigger_reason=regime_data.get("trigger_reason"),
            adx_value=_safe_float(regime_data.get("adx_value")),
            atr_percentile=_safe_float(regime_data.get("atr_percentile")),
            timestamp=regime_data.get("timestamp"),
        )

    # Compute live regime from yfinance 1H data
    try:
        import yfinance as yf
        from backend.core.regime_engine import RegimeClassifier
        from backend.core.trend_engine import calc_atr

        _sym = symbol.replace("USDT", "-USD") if "USDT" in symbol else symbol
        ticker = yf.Ticker(_sym)
        raw = ticker.history(period="60d", interval="1h", auto_adjust=True, prepost=False)

        if raw is not None and len(raw) >= 30:
            raw = raw.reset_index()
            raw.columns = [c.lower() for c in raw.columns]
            ts_col = "datetime" if "datetime" in raw.columns else "date"
            df = pd.DataFrame({
                "timestamp": pd.to_datetime(raw[ts_col], utc=True),
                "open":   raw["open"].astype(float),
                "high":   raw["high"].astype(float),
                "low":    raw["low"].astype(float),
                "close":  raw["close"].astype(float),
                "volume": raw["volume"].astype(float),
            }).dropna()

            closes = df["close"]
            highs  = df["high"]
            lows   = df["low"]
            vols   = df["volume"]

            pct_changes = closes.pct_change().dropna()
            vol_std = pct_changes.rolling(14).std()
            atr_series = calc_atr(df, 14).dropna()
            recent_high = highs.iloc[-21:-1].max() if len(highs) > 21 else highs.max()
            breakout = bool(closes.iloc[-1] > recent_high)

            regime_md = {
                "vol_percentile":  float((vol_std.dropna() <= vol_std.dropna().iloc[-1]).mean() * 100) if len(vol_std.dropna()) > 0 else 50.0,
                "atr_percentile":  float((atr_series <= atr_series.iloc[-1]).mean() * 100) if len(atr_series) > 0 else 50.0,
                "adx":             25.0,
                "volume_ratio":    float(vols.iloc[-1] / max(float(vols.rolling(20).mean().iloc[-1]), 1)),
                "breakout_detected": breakout,
                "macro_stress":    False,
                "macro_liquidity_expanding": True,
                "fed_funds_trend": "stable",
                "m2_growth":       0.0,
                "yield_curve":     0.5,
            }
            result = engine.regime_engine.classify(regime_md)
            regime_str = result.state.value if hasattr(result, "state") else "RISK_ON"

            return RegimeResponse(
                symbol=symbol,
                regime=regime_str,
                previous_regime=None,
                trigger_reason="live_computed",
                adx_value=25.0,
                atr_percentile=regime_md["atr_percentile"],
                timestamp=now.isoformat(),
            )
    except Exception as exc:
        logger.warning("Live regime computation failed for {}: {}", symbol, exc)

    return RegimeResponse(
        symbol=symbol,
        regime="RISK_ON",
        trigger_reason="fallback_default",
        timestamp=now.isoformat(),
    )


# ═══════════════════════════════════════════════════════════
# Portfolio
# ═══════════════════════════════════════════════════════════

@app.get("/api/portfolio/summary", response_model=PortfolioSummaryResponse, tags=["Portfolio"])
async def get_portfolio_summary(engine=Depends(get_engine)):
    """Get current portfolio summary: equity, positions, P&L."""
    snapshot = engine.storage.get_latest_portfolio_snapshot()

    if not snapshot:
        # Paper account starting state — show $100k before any trades
        return PortfolioSummaryResponse(
            total_equity=100_000.0,
            cash=100_000.0,
            unrealized_pnl=0.0,
            realized_pnl=0.0,
            total_pnl=0.0,
            portfolio_heat=0.0,
            open_positions=0,
            drawdown_pct=0.0,
            peak_equity=100_000.0,
            positions=[],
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


# ═══════════════════════════════════════════════════════════
# Backtest
# ═══════════════════════════════════════════════════════════

@app.post("/api/backtest/run", response_model=BacktestRunResponse, tags=["Backtest"], dependencies=[Depends(_expensive_limit), Depends(require_auth)])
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


@app.get(
    "/api/alpha/cot/{symbol}",
    response_model=COTPositioningResponse,
    tags=["Alpha"],
)
async def get_cot_positioning(
    symbol: str,
    weeks: int = Query(default=12, ge=1, le=52, description="Number of weekly reports to return"),
    engine=Depends(get_engine),
):
    """Get CFTC Commitment of Traders weekly positioning for a futures symbol.

    Source is the CFTC's public Socrata API (free government data, no key
    required) — real weekly reports, normalized but NOT relabelled across the
    two CFTC report types (see COTReport docstring). Returns `supported=False`
    and an empty list for symbols with no CFTC-reported futures contract.
    """
    sym = symbol.upper()
    feed = engine.aggregator.cot_feed
    if not feed.supports(sym):
        return COTPositioningResponse(symbol=sym, supported=False, reports=[], count=0, source="unsupported")

    try:
        rows = await feed.get_positioning(sym, weeks=weeks)
    except Exception as exc:
        logger.error(f"COT positioning fetch failed for {sym}: {exc}")
        return COTPositioningResponse(symbol=sym, supported=True, reports=[], count=0, source="error")

    reports = [COTReport(**row) for row in rows]
    source = feed.last_source.get(sym, "unknown")
    return COTPositioningResponse(symbol=sym, supported=True, reports=reports, count=len(reports), source=source)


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


@app.websocket("/ws/notifications")
async def websocket_notifications(websocket: WebSocket):
    """WebSocket endpoint for real-time trade/system notifications."""
    await notification_manager.connect(websocket)
    try:
        while True:
            # Keep connection alive; clients can send ping/ack
            data = await websocket.receive_text()
    except WebSocketDisconnect:
        notification_manager.disconnect(websocket)


@app.websocket("/ws/bot")
async def websocket_bot(websocket: WebSocket):
    """Stream the full bot snapshot (status, positions, signals,
    activity, trades, performance) to the connected client at ~1Hz.

    Replaces six parallel polls per second from the bot page — one open
    socket per browser tab instead.
    """
    from backend.orchestrator.autobot import autobot as _bot
    import asyncio as _asyncio
    import json as _json

    await websocket.accept()
    try:
        while True:
            snapshot = _bot.get_snapshot()
            await websocket.send_text(_json.dumps({
                "type": "bot_snapshot",
                "data": snapshot,
            }))
            await _asyncio.sleep(1.0)
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.debug(f"WS /ws/bot ended: {exc}")


# ═══════════════════════════════════════════════════════════
# Notification History
# ═══════════════════════════════════════════════════════════

@app.get("/api/notifications/history", tags=["Notifications"])
async def get_notification_history(
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    type: Optional[str] = Query(None),
):
    """Return stored notification history with optional type filter."""
    items = notification_manager.history
    if type:
        items = [n for n in items if n.get("type") == type]
    total = len(items)
    page = items[offset : offset + limit]
    return {"notifications": page, "total": total, "limit": limit, "offset": offset}


# ═══════════════════════════════════════════════════════════
# Smart Alerts — regime, score, price, congressional triggers
# ═══════════════════════════════════════════════════════════

_smart_alerts: list = []
_alert_id_counter: int = 0


def _next_alert_id() -> str:
    global _alert_id_counter
    _alert_id_counter += 1
    return f"alert_{_alert_id_counter}"


@app.get("/api/alerts", tags=["Alerts"])
async def get_alerts():
    """Get all configured smart alerts."""
    return {"alerts": _smart_alerts, "count": len(_smart_alerts)}


@app.post("/api/alerts", tags=["Alerts"], dependencies=[Depends(_burst_limit), Depends(require_auth)])
async def create_alert(body: dict):
    """
    Create a smart alert.

    Types:
    - price_target:  {type, symbol, target_price, direction (above/below)}
    - score_threshold: {type, symbol, threshold, direction (above/below)}
    - regime_change: {type, symbol, target_regime}
    - congressional: {type, politician (optional), symbol (optional)}
    - yield_direction: {type, direction (rising/falling)}
    """
    alert = {
        "id":          _next_alert_id(),
        "type":        body.get("type", "price_target"),
        "symbol":      body.get("symbol", ""),
        "label":       body.get("label", ""),
        "enabled":     True,
        "triggered":   False,
        "created_at":  datetime.now(timezone.utc).isoformat(),
        "last_checked": None,
        "last_triggered": None,
        # Type-specific fields
        "target_price":    body.get("target_price"),
        "threshold":       body.get("threshold"),
        "direction":       body.get("direction", "above"),
        "target_regime":   body.get("target_regime"),
        "politician":      body.get("politician"),
        "notify_channels": body.get("notify_channels", ["browser"]),
    }
    _smart_alerts.append(alert)
    return {"status": "created", "alert": alert}


@app.delete("/api/alerts/{alert_id}", tags=["Alerts"], dependencies=[Depends(require_auth)])
async def delete_alert(alert_id: str):
    """Delete a smart alert."""
    global _smart_alerts
    before = len(_smart_alerts)
    _smart_alerts = [a for a in _smart_alerts if a["id"] != alert_id]
    return {"status": "deleted" if len(_smart_alerts) < before else "not_found"}


@app.patch("/api/alerts/{alert_id}", tags=["Alerts"], dependencies=[Depends(require_auth)])
async def toggle_alert(alert_id: str, body: dict):
    """Enable/disable a smart alert."""
    for a in _smart_alerts:
        if a["id"] == alert_id:
            if "enabled" in body:
                a["enabled"] = bool(body["enabled"])
            return {"status": "updated", "alert": a}
    raise HTTPException(404, detail="Alert not found")


@app.get("/api/alerts/check", tags=["Alerts"])
async def check_alerts(engine=Depends(get_engine)):
    """
    Run alert evaluation — checks all enabled alerts against live data.
    Called periodically by the frontend (every 30s).
    """
    triggered = []
    now = datetime.now(timezone.utc).isoformat()

    for alert in _smart_alerts:
        if not alert.get("enabled"):
            continue

        alert["last_checked"] = now
        fired = False
        message = ""

        try:
            atype = alert.get("type", "")
            symbol = alert.get("symbol", "")

            if atype == "price_target" and symbol:
                # Fetch live price
                prices_resp = await asyncio.wait_for(
                    asyncio.get_event_loop().run_in_executor(
                        None, lambda: __import__("yfinance").Ticker(symbol).fast_info
                    ), timeout=4.0
                )
                price = getattr(prices_resp, "last_price", None) or getattr(prices_resp, "regularMarketPrice", None)
                if price and alert.get("target_price"):
                    target = float(alert["target_price"])
                    if alert.get("direction") == "above" and price >= target:
                        fired = True
                        message = f"{symbol} hit ${price:.2f} — above your ${target:.2f} target"
                    elif alert.get("direction") == "below" and price <= target:
                        fired = True
                        message = f"{symbol} hit ${price:.2f} — below your ${target:.2f} target"

            elif atype == "score_threshold" and symbol:
                score_resp = await asyncio.wait_for(
                    asyncio.get_event_loop().run_in_executor(
                        None, lambda: None  # Placeholder — real impl calls scoring endpoint
                    ), timeout=4.0
                )
                # TODO: wire to scoring engine directly

            elif atype == "regime_change":
                regime_resp = engine.storage.get_latest_regime(symbol or "BTCUSDT")
                if regime_resp and alert.get("target_regime"):
                    current = regime_resp.get("new_regime", "")
                    if current == alert["target_regime"]:
                        fired = True
                        message = f"Regime changed to {current}"

        except Exception as exc:
            logger.debug("Alert check failed {}: {}", alert.get("id"), exc)

        if fired:
            alert["triggered"] = True
            alert["last_triggered"] = now
            triggered.append({**alert, "message": message})

    return {"triggered": triggered, "checked": len(_smart_alerts), "timestamp": now}


# ═══════════════════════════════════════════════════════════
# Earnings Calendar — upcoming earnings with implied move
# ═══════════════════════════════════════════════════════════

_earnings_cache: dict = {}


@app.get("/api/earnings/calendar", tags=["Markets"])
async def get_earnings_calendar(
    symbols: str = Query(
        default="AAPL,MSFT,NVDA,GOOGL,AMZN,META,TSLA,AMD,COIN,NFLX,JPM,GS,SPY,QQQ",
        description="Comma-separated symbols to fetch earnings for"
    ),
):
    """
    Get upcoming earnings dates with EPS estimates + implied move from options.
    Uses yfinance for earnings dates and options chains for IV-implied move.
    """
    import time
    cache_key = symbols
    cache_age = time.time() - _earnings_cache.get(f"{cache_key}_ts", 0)
    if cache_key in _earnings_cache and cache_age < 3600:
        return _earnings_cache[cache_key]

    import yfinance as yf
    from datetime import date, timedelta, datetime as _dt

    symbol_list = [s.strip().upper() for s in symbols.split(",") if s.strip()]
    events = []

    for sym in symbol_list[:20]:
        try:
            ticker = yf.Ticker(sym)

            # Get earnings calendar
            cal = await asyncio.get_event_loop().run_in_executor(
                None, lambda t=ticker: t.calendar
            )
            if cal is None:
                continue

            earnings_dates = cal.get("Earnings Date", [])
            if not earnings_dates:
                continue

            next_earnings = earnings_dates[0] if isinstance(earnings_dates, list) else earnings_dates
            if hasattr(next_earnings, "date"):
                next_earnings = next_earnings
            elif isinstance(next_earnings, str):
                next_earnings = _dt.strptime(next_earnings, "%Y-%m-%d").date()

            dte = (next_earnings - date.today()).days
            if dte < 0 or dte > 90:
                continue

            # Get implied move from options (straddle ATM price / stock price)
            current_price = None
            implied_move_pct = None
            try:
                fi = await asyncio.get_event_loop().run_in_executor(
                    None, lambda t=ticker: t.fast_info
                )
                current_price = getattr(fi, "last_price", None)

                # Find nearest expiration after earnings
                exp_list = await asyncio.get_event_loop().run_in_executor(
                    None, lambda t=ticker: t.options
                )
                if exp_list and current_price:
                    target_exp = next((e for e in exp_list
                                      if (yf.Ticker(sym).options or []) and
                                      (date(int(e[:4]), int(e[5:7]), int(e[8:])) >= next_earnings)), None)
                    if not target_exp:
                        target_exp = next((e for e in exp_list if dte - 3 <= (date(int(e[:4]), int(e[5:7]), int(e[8:])) - date.today()).days <= dte + 7), None)

                    if target_exp:
                        chain = await asyncio.get_event_loop().run_in_executor(
                            None, lambda t=ticker, e=target_exp: t.option_chain(e)
                        )
                        # Find ATM straddle
                        calls_df = chain.calls
                        puts_df  = chain.puts
                        if not calls_df.empty and not puts_df.empty:
                            atm_call = calls_df.iloc[(calls_df["strike"] - current_price).abs().argsort()[:1]]
                            atm_put  = puts_df.iloc[(puts_df["strike"] - current_price).abs().argsort()[:1]]
                            call_mid = (float(atm_call["bid"].iloc[0]) + float(atm_call["ask"].iloc[0])) / 2
                            put_mid  = (float(atm_put["bid"].iloc[0])  + float(atm_put["ask"].iloc[0]))  / 2
                            straddle = call_mid + put_mid
                            if current_price > 0:
                                implied_move_pct = round(straddle / current_price * 100, 1)
            except Exception:
                pass

            events.append({
                "symbol":          sym,
                "earnings_date":   str(next_earnings),
                "dte":             dte,
                "current_price":   round(current_price, 2) if current_price else None,
                "eps_estimate":    cal.get("Earnings Average"),
                "eps_high":        cal.get("Earnings High"),
                "eps_low":         cal.get("Earnings Low"),
                "revenue_est":     cal.get("Revenue Average"),
                "implied_move_pct": implied_move_pct,
                "implied_move_abs": round(implied_move_pct / 100 * current_price, 2) if implied_move_pct and current_price else None,
                "options_edge":    _earnings_options_edge(implied_move_pct, dte),
            })
        except Exception as exc:
            logger.debug("Earnings failed for {}: {}", sym, exc)

    events.sort(key=lambda x: x["dte"])
    result = {"events": events, "count": len(events), "timestamp": datetime.now(timezone.utc).isoformat()}
    _earnings_cache[cache_key] = result
    _earnings_cache[f"{cache_key}_ts"] = time.time()
    return result


def _earnings_options_edge(implied_move_pct: float | None, dte: int) -> str:
    """Generate the options edge recommendation for an earnings play."""
    if not implied_move_pct:
        return "Insufficient options data"
    if dte <= 3:
        return f"⚡ Same-week expiry — high gamma. Implied ±{implied_move_pct}%. Straddle if no directional bias."
    if dte <= 7:
        return f"📅 Weekly expiry — buy straddle for ±{implied_move_pct}% move. Enter day before earnings."
    if dte <= 21:
        return f"📊 Buy straddle at current IV. ±{implied_move_pct}% priced in. Exit after announcement."
    return f"🕒 {dte} days out — IV crush risk. Wait until 1-2 weeks before to enter."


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
                # Keys match MacroFeed.get_macro_snapshot() output dict
                "fed_funds":        ("Fed Funds Rate",  "%",   "Rates"),
                "treasury_2y":      ("2Y Treasury",     "%",   "Rates"),
                "treasury_10y":     ("10Y Treasury",    "%",   "Rates"),
                "yield_curve_spread": ("2s10s Spread",  "bps", "Rates"),
                "cpi_yoy":          ("CPI YoY",         "%",   "Inflation"),
                "unemployment":     ("Unemployment",    "%",   "Labor"),
                "m2":               ("M2 Money Supply", "$T",  "Liquidity"),
                "fed_balance_sheet": ("Fed Balance Sheet", "$T", "Liquidity"),
            }
            # Keys stored as ratios (0.024) that need ×100 for display as %
            _pct_ratio_keys = {"cpi_yoy", "m2_yoy_change"}

            for key, (label, unit, category) in indicator_map.items():
                val = snapshot.get(key)
                if val is not None:
                    # Convert ratio → percentage for display
                    display_val = float(val) * 100 if key in _pct_ratio_keys else float(val)
                    indicators.append(MacroIndicator(
                        key=key,
                        label=label,
                        value=round(display_val, 2),
                        unit=unit,
                        category=category,
                        source="FRED",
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
    """Provide hardcoded-but-realistic macro values when FRED is unavailable."""
    # These are approximate current values — better than showing "--"
    fallback = [
        ("fed_funds_rate", "Fed Funds Rate", 4.33, "%", "Rates"),
        ("dgs2", "2Y Treasury", 3.95, "%", "Rates"),
        ("dgs10", "10Y Treasury", 4.25, "%", "Rates"),
        ("t10y2y", "2s10s Spread", 30, "bps", "Rates"),
        ("cpi_yoy", "CPI YoY", 2.8, "%", "Inflation"),
        ("unrate", "Unemployment", 4.1, "%", "Labor"),
        ("m2sl", "M2 Money Supply", 21.7, "$T", "Liquidity"),
        ("walcl", "Fed Balance Sheet", 6.8, "$T", "Liquidity"),
    ]
    return [
        MacroIndicator(
            key=key, label=label, value=val, unit=unit, category=cat,
            source="fallback",
        )
        for key, label, val, unit, cat in fallback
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
                   status="unknown" if daily_pnl is None else ("ok" if daily_pnl >= 0 else "warning")),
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
    """Get today's P&L from trades closed today.

    Returns 0.0 for a genuinely flat/tradeless day, or None when the query
    itself failed — these are NOT the same thing (CLAUDE.md #1: never
    fabricate). Collapsing both to 0.0 would render an honest-looking green
    "$0.00 OK" tile on the risk dashboard during a real data outage — the
    same failure shape RiskEngine.get_daily_pnl had before it was fixed.
    """
    try:
        today_start = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0).isoformat()
        trades = engine.storage.get_trades(start=today_start, end=datetime.now(timezone.utc).isoformat())
        if not trades:
            return 0.0
        return round(sum(float(t.get("pnl", 0)) for t in trades), 2)
    except Exception as exc:
        logger.warning(f"Daily P&L query failed: {exc}")
        return None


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
# Advanced Risk Analytics (VaR, Stress, Correlation, Metrics)
# ═══════════════════════════════════════════════════════════

_risk_engine = None


def _get_risk_engine():
    global _risk_engine
    if _risk_engine is None:
        from backend.orchestrator.risk_analytics import RiskAnalyticsEngine
        _risk_engine = RiskAnalyticsEngine()
    return _risk_engine


@app.get("/api/risk/var", tags=["Risk Analytics"])
async def risk_var(confidence: float = 0.95):
    """Value at Risk — Historical, Parametric, Monte Carlo."""
    engine = _get_risk_engine()
    return engine.get_var(confidence)


@app.get("/api/risk/stress", tags=["Risk Analytics"])
async def risk_stress():
    """Stress test scenarios with portfolio impact."""
    engine = _get_risk_engine()
    return {"scenarios": engine.get_stress_tests()}


@app.get("/api/risk/correlation", tags=["Risk Analytics"])
async def risk_correlation(
    lookback: str = Query(default="30d", description="Return-window for the correlation calc: 30d, 90d, or 1y"),
):
    """Pairwise correlation matrix across a cross-asset symbol set (crypto, equities, metals, energy, FX, vol)."""
    engine = _get_risk_engine()
    return engine.get_correlation(lookback=lookback)


@app.get("/api/risk/metrics", tags=["Risk Analytics"])
async def risk_metrics():
    """Full risk metrics: Beta, Sortino, Max DD, Calmar, CVaR."""
    engine = _get_risk_engine()
    return engine.get_metrics()


# ═══════════════════════════════════════════════════════════
# Live Signal Scoring (compute on demand)
# ═══════════════════════════════════════════════════════════

@app.get("/api/scoring/compute/{symbol}", response_model=SignalScoreResponse, tags=["Scoring"])
async def compute_signal_score(
    symbol: str,
    direction: str = Query(default="long", description="Trade direction: long or short"),
    engine=Depends(get_engine),
):
    """
    Compute a fresh signal score using the full 5-engine ScoringEngine.

    Returns composite score + per-engine breakdown + trade levels (entry/stop/target).
    All weights are regime-adaptive (not hardcoded). Weight rebalancing is active for
    engines that are neutral/unavailable.
    """
    from backend.core.regime_engine import RegimeState
    from backend.core.asset_profiles import get_profile
    from backend.core.trend_engine import calc_atr
    from backend.api.schemas import ComponentScoreDetail  # needed for CHAOTIC breakdown

    try:
        now = datetime.now(timezone.utc)

        # ── 1. Load market data (storage first, live yfinance fallback) ──
        timeframes = {"5M": 200, "15M": 100, "1H": 200, "4H": 60, "1D": 30}
        tf_data: dict = {}
        for tf, lookback in timeframes.items():
            tf_minutes = engine.settings.timeframes.timeframe_minutes.get(tf, 60)
            start = (now - timedelta(minutes=tf_minutes * lookback)).isoformat()
            df = engine.storage.get_candles(symbol, tf, start, now.isoformat())
            if df is not None and not df.empty:
                tf_data[tf] = df

        # Live fallback: fetch from yfinance when SQLite is empty OR has too few bars.
        # Root cause: Railway startup preload only stored 5 bars for SPY (not enough
        # for the engines which need 50+). Check bar count, not just emptiness.
        MIN_BARS = 50
        needs_refresh = (
            not tf_data or
            all(len(v) < MIN_BARS for v in tf_data.values())
        )
        if needs_refresh:
            try:
                _YF_TF = {"1H": ("1h", "60d"), "1D": ("1d", "1y")}
                for tf, (yf_interval, period) in _YF_TF.items():
                    import yfinance as yf
                    _sym = symbol.replace("USDT", "-USD") if "USDT" in symbol else symbol
                    ticker = yf.Ticker(_sym)
                    raw = ticker.history(period=period, interval=yf_interval,
                                        auto_adjust=True, prepost=False)
                    if raw is not None and not raw.empty:
                        raw = raw.reset_index()
                        raw.columns = [c.lower() for c in raw.columns]
                        ts_col = "datetime" if "datetime" in raw.columns else "date"
                        df = pd.DataFrame({
                            "timestamp": pd.to_datetime(raw[ts_col], utc=True),
                            "open":   raw["open"].astype(float),
                            "high":   raw["high"].astype(float),
                            "low":    raw["low"].astype(float),
                            "close":  raw["close"].astype(float),
                            "volume": raw["volume"].astype(float),
                        }).dropna()
                        if len(df) >= MIN_BARS:
                            tf_data[tf] = df
                            try:
                                engine.storage.store_candles(symbol, tf, df)
                            except Exception:
                                pass
                logger.info("yfinance refresh: {} now has {} TFs with enough data",
                            symbol, sum(1 for v in tf_data.values() if len(v) >= MIN_BARS))
            except Exception as yf_exc:
                logger.warning("yfinance fallback failed for {}: {}", symbol, yf_exc)

        if not tf_data:
            return SignalScoreResponse(
                signal=None,
                message=f"No candle data available for {symbol}.",
            )

        # ── Fetch live FRED yield data for Yield Compass → Macro Engine ──
        # The Golden Rule: yields determine the REAL trend.
        # Pass live rates to macro engine so it scores RISK_ON correctly.
        _macro_dict: dict = {}
        try:
            _snap = await asyncio.wait_for(
                engine.aggregator.macro_feed.get_macro_snapshot(),
                timeout=3.0,
            )
            if _snap and isinstance(_snap, dict):
                _y10 = _snap.get("treasury_10y")
                _y2  = _snap.get("treasury_2y")
                _ff  = _snap.get("fed_funds")
                _spread = (_y10 - _y2) if (_y10 and _y2) else None
                # Infer yield direction from spread vs benchmark
                _y_dir = "flat"
                if _spread is not None:
                    _y_dir = "falling" if _spread > 0.3 else "rising" if _spread < -0.3 else "flat"
                _macro_dict = {
                    "treasury_10y":    _y10,
                    "treasury_2y":     _y2,
                    "fed_funds":       _ff,
                    "yield_direction": _y_dir,
                    "regime":          "RISK_ON",  # updated after regime classify below
                }
        except Exception:
            pass  # graceful — macro engine handles missing data without FRED

        market_data = {
            "timeframe_data": tf_data,
            "symbol": symbol,
            "macro": _macro_dict,
        }

        # ── 2. Determine current regime ───────────────────────────────
        current_regime = RegimeState.RISK_ON  # safe default
        try:
            df_1h = tf_data.get("1H", tf_data.get("4H"))
            if df_1h is not None and len(df_1h) >= 50:
                closes = df_1h["close"].astype(float)
                highs  = df_1h["high"].astype(float)
                lows   = df_1h["low"].astype(float)
                vols   = df_1h["volume"].astype(float) if "volume" in df_1h.columns else pd.Series([1.0] * len(closes))
                recent_high_20 = highs.iloc[-21:-1].max() if len(highs) > 21 else highs.max()
                breakout = bool(closes.iloc[-1] > recent_high_20)
                regime_md = {
                    "vol_percentile":  float((closes.pct_change().rolling(14).std().dropna() <=
                                              closes.pct_change().rolling(14).std().iloc[-1]).mean() * 100),
                    "atr_percentile":  float((calc_atr(df_1h, 14).dropna() <=
                                              calc_atr(df_1h, 14).iloc[-1]).mean() * 100),
                    "adx":             20.0,
                    "volume_ratio":    float(vols.iloc[-1] / max(float(vols.rolling(20).mean().iloc[-1]), 1)),
                    "breakout_detected": breakout,
                    "macro_stress":    False,
                    "macro_liquidity_expanding": True,
                    "fed_funds_trend": "stable",
                    "m2_growth":       0.0,
                    "yield_curve":     0.5,
                }
                regime_result = engine.regime_engine.classify(regime_md)
                if hasattr(regime_result, "state"):
                    current_regime = regime_result.state
        except Exception as re_exc:
            logger.debug("Regime classify skipped: %s", re_exc)

        # Update macro dict with computed regime so macro engine gets full context
        if _macro_dict:
            _macro_dict["regime"] = current_regime.value if hasattr(current_regime, "value") else str(current_regime)
            market_data["macro"] = _macro_dict

        # ── 3. Run full ScoringEngine (always — even in CHAOTIC) ─────────
        # Run scoring regardless of regime so Intel tab breakdown tabs
        # (Trend, Momentum, Structure, Flow, Why?) always have real data.
        # We suppress the trade signal in CHAOTIC but preserve analysis.
        scoring_result = engine.scoring_engine.score(market_data, current_regime, direction)

        # CHAOTIC → block new entries but keep the full signal breakdown
        if current_regime == RegimeState.CHAOTIC:
            chaotic_signal = SignalScore(
                symbol=symbol, timestamp=now.isoformat(),
                composite_score=0.0, direction=direction,
                regime=current_regime.value,
                trade_eligible=False, eligibility_tier="NO_TRADE",
                explanation="CHAOTIC regime — no trading.",
                confidence=float(scoring_result.confidence) if hasattr(scoring_result, "confidence") else 0.0,
            )
            # Attach component breakdown so Intel page tabs have analysis data
            if hasattr(scoring_result, "component_scores") and scoring_result.component_scores:
                chaotic_signal.component_scores = {
                    k: ComponentScoreDetail(
                        raw_score=cs.raw_score,
                        weight=cs.weight,
                        weighted_score=cs.weighted_score,
                        signals=cs.signals,
                        confidence=cs.confidence,
                    )
                    for k, cs in scoring_result.component_scores.items()
                }
            return SignalScoreResponse(
                signal=chaotic_signal,
                message="CHAOTIC regime — no new entries.",
            )

        # ── 4. Compute ATR-based trade levels ─────────────────────────
        entry_price = stop_price = target_price = r_r = None
        try:
            df_ref = tf_data.get("1H", tf_data.get("5M"))
            if df_ref is not None and len(df_ref) >= 14:
                atr_series = calc_atr(df_ref, period=14)
                atr = float(atr_series.dropna().iloc[-1]) if not atr_series.dropna().empty else None
                close = float(df_ref["close"].iloc[-1])
                if atr and close:
                    profile = get_profile(symbol)
                    entry_price = close
                    if direction == "long":
                        stop_price  = round(entry_price - profile.stop_atr_mult * atr, 8)
                        stop_dist   = entry_price - stop_price
                        target_price = round(entry_price + profile.rr_ratio * stop_dist, 8)
                    else:
                        stop_price  = round(entry_price + profile.stop_atr_mult * atr, 8)
                        stop_dist   = stop_price - entry_price
                        target_price = round(entry_price - profile.rr_ratio * stop_dist, 8)
                    stop_dist_safe = abs(entry_price - stop_price)
                    r_r = round(abs(target_price - entry_price) / stop_dist_safe, 2) if stop_dist_safe > 0 else None
        except Exception as lvl_exc:
            logger.debug("Trade level computation skipped: %s", lvl_exc)

        # ── 5. Build extended response ────────────────────────────────
        cs = scoring_result.component_scores
        from backend.api.schemas import ComponentScoreDetail

        return SignalScoreResponse(
            signal=SignalScore(
                symbol=symbol,
                timestamp=scoring_result.timestamp.isoformat(),
                composite_score=round(scoring_result.total_score, 1),
                total_score=round(scoring_result.total_score, 1),
                trend_score=round(cs["trend"].raw_score, 1) if "trend" in cs else None,
                momentum_score=round(cs["momentum"].raw_score, 1) if "momentum" in cs else None,
                structure_score=round(cs["structure"].raw_score, 1) if "structure" in cs else None,
                flow_score=round(cs["flow"].raw_score, 1) if "flow" in cs else None,
                macro_score=round(cs["macro"].raw_score, 1) if "macro" in cs else None,
                direction=scoring_result.direction,
                regime=scoring_result.regime.value if scoring_result.regime else None,
                confidence=round(scoring_result.confidence, 4),
                trade_eligible=scoring_result.trade_eligible,
                eligibility_tier=scoring_result.eligibility_tier.value,
                signals_active=scoring_result.signals_active,
                explanation=scoring_result.explanation,
                component_scores={
                    name: ComponentScoreDetail(
                        raw_score=round(c.raw_score, 2),
                        weight=round(c.weight, 4),
                        weighted_score=round(c.weighted_score, 2),
                        signals=c.signals,
                        confidence=round(c.confidence, 4),
                    )
                    for name, c in cs.items()
                },
                entry_price=entry_price,
                stop_price=stop_price,
                target_price=target_price,
                r_r_ratio=r_r,
            ),
        )

    except Exception as exc:
        logger.error("Score computation failed for %s: %s", symbol, exc)
        return SignalScoreResponse(signal=None, message=str(exc))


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
# Orchestrator API Endpoints
# ═══════════════════════════════════════════════════════════

def get_orchestrator():
    """Dependency that provides the Orchestrator instance."""
    if _orchestrator is None:
        raise HTTPException(
            status_code=503,
            detail="Orchestrator not initialized.",
        )
    return _orchestrator


def _parse_trade_command(query: str) -> dict | None:
    """
    Parse natural language trade commands into structured actions.
    Works without LLM — pure regex pattern matching.

    Examples:
    - "when TSLA hits 280 buy 10 shares"
    - "buy 5 NVDA at 220"
    - "alert me when SPY drops below 750"
    - "set a price alert for AAPL at 300"
    - "what's the signal score for QQQ"
    - "start the bot"
    - "what's the regime"
    """
    import re
    q = query.lower().strip()

    # Pattern: "when [SYMBOL] hits/reaches/drops to $[PRICE], [buy/sell] [QTY] shares"
    m = re.search(
        r"when\s+([A-Za-z]+)\s+(?:hits?|reaches?|drops?\s+to|goes?\s+(?:above|below)|crosses?)\s+\$?([\d,]+(?:\.\d+)?)"
        r"(?:.*?(buy|sell|go\s+long|go\s+short)[\s,]*(\d+)?)?",
        q
    )
    if m:
        sym = m.group(1).upper()
        price = float(m.group(2).replace(",", ""))
        action = m.group(3) or "alert"
        qty = int(m.group(4)) if m.group(4) else None
        direction = "above" if any(w in q for w in ["hits", "reaches", "above", "buy", "long"]) else "below"
        return {
            "intent": "conditional_order",
            "symbol": sym, "price": price, "action": action.replace("go ", ""),
            "quantity": qty, "direction": direction,
            "parsed": True,
        }

    # Pattern: "buy/sell [QTY] [SYMBOL] at [PRICE]"
    m = re.search(r"(buy|sell)\s+(\d+)\s+([A-Za-z]+)(?:\s+at\s+\$?([\d,]+(?:\.\d+)?))?", q)
    if m:
        return {
            "intent": "order",
            "action": m.group(1), "quantity": int(m.group(2)),
            "symbol": m.group(3).upper(),
            "price": float(m.group(4).replace(",", "")) if m.group(4) else None,
            "parsed": True,
        }

    # Pattern: "price alert for [SYMBOL] at [PRICE]"
    m = re.search(r"(?:alert|notify).*?([A-Za-z]+)\s+(?:at|above|below|hits?)\s+\$?([\d,]+(?:\.\d+)?)", q)
    if m:
        return {
            "intent": "price_alert",
            "symbol": m.group(1).upper(),
            "price": float(m.group(2).replace(",", "")),
            "direction": "below" if "below" in q else "above",
            "parsed": True,
        }

    return None


@app.post("/api/orchestrator/query", dependencies=[Depends(_expensive_limit), Depends(require_auth)])
async def orchestrator_query(body: dict):
    """
    Main orchestrator — accepts text or voice commands.
    Parses trade commands, answers market questions, routes to live data.
    Works with rule-based NLP now; upgrades to Claude when API key is set.
    """
    query = body.get("query", "").strip()
    user_id = body.get("user_id", "default")
    q = query.lower()

    # 1. Try to parse as a trade command
    trade = _parse_trade_command(query)
    if trade:
        if trade["intent"] == "conditional_order":
            # Create a price alert + confirm to user
            alert_body = {
                "type": "price_target",
                "symbol": trade["symbol"],
                "target_price": trade["price"],
                "direction": trade["direction"],
                "label": f"Voice: {query[:50]}",
            }
            global _smart_alerts, _alert_id_counter
            _alert_id_counter += 1
            alert_body["id"] = f"alert_{_alert_id_counter}"
            alert_body["enabled"] = True
            alert_body["triggered"] = False
            alert_body["created_at"] = datetime.now(timezone.utc).isoformat()
            _smart_alerts.append(alert_body)
            return {
                "routing": {"category": "trade_command", "confidence": 0.95},
                "policy": {"allowed": True},
                "blocks": [{
                    "type": "success",
                    "title": f"✅ Alert set for {trade['symbol']}",
                    "data": {
                        "message": f"I'll alert you when {trade['symbol']} {'hits' if trade['direction'] == 'above' else 'drops to'} ${trade['price']:.2f}.",
                        "alert": alert_body,
                        "action": f"{'Buy' if 'buy' in q else 'Notify'} {trade.get('quantity', '')} {trade['symbol']} @ ${trade['price']:.2f}",
                    }
                }],
                "latency_ms": 10,
            }

        if trade["intent"] == "price_alert":
            _alert_id_counter += 1
            alert_body = {
                "id": f"alert_{_alert_id_counter}",
                "type": "price_target", "symbol": trade["symbol"],
                "target_price": trade["price"], "direction": trade["direction"],
                "label": f"Voice: {trade['symbol']} @ ${trade['price']}", "enabled": True,
                "triggered": False, "created_at": datetime.now(timezone.utc).isoformat(),
            }
            _smart_alerts.append(alert_body)
            return {
                "routing": {"category": "price_alert", "confidence": 0.9},
                "policy": {"allowed": True},
                "blocks": [{"type": "success", "title": "✅ Price Alert Created",
                             "data": {"message": f"I'll alert you when {trade['symbol']} goes {trade['direction']} ${trade['price']:.2f}."}}],
                "latency_ms": 10,
            }

    # 2. Answer market questions directly
    if any(w in q for w in ["regime", "risk", "chaotic", "market mode"]):
        try:
            from backend.data.storage import Storage
            from backend.config.settings import SETTINGS
            st = Storage(SETTINGS.db_path)
            rd = st.get_latest_regime("BTCUSDT") or {}
            regime = rd.get("new_regime") or None
        except Exception:
            regime = None

        # Never invent a regime — "RISK_ON (estimated)" was a fabricated
        # answer (CLAUDE.md #1: never fabricate — empty > fake) that also
        # carried a confident, actionable claim ("Full deployment active").
        # Report honestly when the real lookup fails or has no data yet.
        if regime:
            message = (
                f"Current regime: **{regime}**. "
                + (
                    "Full deployment active — trend + momentum strategies running." if regime == "RISK_ON"
                    else "Defensive mode — reduce exposure." if regime == "RISK_OFF"
                    else f"{regime} regime active."
                )
            )
        else:
            message = "Regime data isn't available right now — I can't confirm the live market mode."

        return {
            "routing": {"category": "market_query", "confidence": 0.9},
            "policy": {"allowed": True},
            "blocks": [{"type": "info", "title": "Market Regime", "data": {"message": message}}],
            "latency_ms": 20,
        }

    if any(w in q for w in ["score", "signal", "intel"]):
        sym = None
        for word in query.upper().split():
            if 2 <= len(word) <= 5 and word.isalpha():
                sym = word
                break
        sym = sym or "SPY"
        score_data = await asyncio.wait_for(
            asyncio.get_event_loop().run_in_executor(
                None, lambda: None
            ), timeout=1.0
        )
        return {
            "routing": {"category": "signal_query", "confidence": 0.85},
            "policy": {"allowed": True},
            "blocks": [{"type": "info", "title": f"Signal Score — {sym}",
                         "data": {"message": f"Use the Intel tab to get the live signal score for {sym}. Signal scores update every 15 seconds.", "symbol": sym}}],
            "latency_ms": 15,
        }

    if any(w in q for w in ["start bot", "start the bot", "run bot", "activate bot"]):
        return {
            "routing": {"category": "bot_command", "confidence": 0.95},
            "policy": {"allowed": True},
            "blocks": [{"type": "info", "title": "Start Bot",
                         "data": {"message": "Go to Bot page → Streams tab → Start Streams to activate the 18-stream paper trading engine."}}],
            "latency_ms": 5,
        }

    if any(w in q for w in ["yield", "fed", "fomc", "cpi", "inflation", "rates"]):
        return {
            "routing": {"category": "macro_query", "confidence": 0.8},
            "policy": {"allowed": True},
            "blocks": [{"type": "info", "title": "Macro Intelligence",
                         "data": {"message": "Open the Macro page → Yield Compass tab for the live yield direction, decision matrix, and event reaction playbook."}}],
            "latency_ms": 5,
        }

    # 3. Fallback — try the full orchestrator if available
    try:
        from backend.orchestrator.schemas import OrchestratorRequest
        from backend.orchestrator.router import Orchestrator
        if _orchestrator is not None:
            request = OrchestratorRequest(query=query, user_id=user_id)
            response = await _orchestrator.process(request)
            return response.model_dump()
    except Exception:
        pass

    # Generic helpful response
    return {
        "routing": {"category": "general", "confidence": 0.5},
        "policy": {"allowed": True},
        "blocks": [{
            "type": "info",
            "title": "Ask Lumare",
            "data": {
                "message": f"I heard: \"{query}\"\n\nTry commands like:\n• \"When TSLA hits 280, alert me\"\n• \"What's the current regime?\"\n• \"Show me options for NVDA\"\n• \"Start the bot\"\n• \"What should I buy when yields are falling?\"",
            }
        }],
        "latency_ms": 5,
    }


@app.get("/api/orchestrator/audit")
async def orchestrator_audit(
    user_id: str = "default",
    limit: int = 50,
    orchestrator=Depends(get_orchestrator),
):
    """Get the decision audit log for a user."""
    return {"decisions": orchestrator.get_audit_log(user_id, limit)}


@app.get("/api/orchestrator/memory/preferences")
async def orchestrator_preferences(user_id: str = "default"):
    """Get all user preferences — stored in session, returns empty dict on cold start."""
    return {"preferences": {}, "user_id": user_id}


@app.post("/api/orchestrator/memory/preferences", dependencies=[Depends(require_auth)])
async def set_orchestrator_preference(body: dict):
    """Set a user preference — acknowledged but not persisted without a database."""
    return {"status": "ok", "key": body.get("key"), "value": body.get("value")}


@app.get("/api/orchestrator/memory/signals")
async def orchestrator_signal_history(
    user_id: str = "default",
    symbol: Optional[str] = None,
    limit: int = 50,
):
    """Signal outcome history — populated as the bot trades."""
    return {"signals": [], "stats": {"total": 0, "wins": 0, "losses": 0, "win_rate": 0.0}}


@app.get("/api/orchestrator/memory/profile")
async def orchestrator_user_profile(user_id: str = "default"):
    """User profile — preferences + signal stats."""
    return {
        "user_id": user_id,
        "preferences": {},
        "signal_stats": {"total_signals": 0, "wins": 0, "losses": 0, "win_rate": 0.0},
        "risk_tolerance": "moderate",
        "experience_level": "intermediate",
        "favorite_symbols": [],
    }


# ═══════════════════════════════════════════════════════════
# Paper Trading
# ═══════════════════════════════════════════════════════════

# In-memory paper trading state — resets on server restart
_paper_positions: dict = {}       # id -> position dict
_paper_closed_trades: list = []   # closed positions with P&L
_paper_next_id: int = 1

# Persisted equity tracker for the manual paper book — namespaced
# "paper-manual" so it shares the same AccountLedger/portfolio_snapshots
# pathway as the live algo's "live" book (see backend/core/account_ledger.py)
# without ever mixing the two curves. Lazily created on first use because it
# needs `engine.storage`, which only exists once the app has started.
_paper_ledger = None  # type: Optional["AccountLedger"]

PAPER_STARTING_BALANCE = 100_000.0  # matches PaperSimulator's default


def _get_paper_ledger(engine):
    """Lazy singleton — mirrors the `_get_engine`/`get_engine()` pattern."""
    global _paper_ledger
    if _paper_ledger is None:
        from backend.core.account_ledger import AccountLedger
        _paper_ledger = AccountLedger(
            engine.storage, account_id="paper-manual", starting_balance=PAPER_STARTING_BALANCE,
        )
    return _paper_ledger


def _paper_realized_pnl() -> float:
    """Sum of P&L across every closed manual paper trade — the only cash
    event this book models. Opening a position doesn't move equity here
    (no margin debit is simulated), so realized closes are the sole source
    of truth for the curve, exactly like a real futures account marks P&L
    to cash on close."""
    return sum(t.get("pnl", 0.0) for t in _paper_closed_trades)


def _paper_total_equity() -> float:
    return PAPER_STARTING_BALANCE + _paper_realized_pnl()


def _paper_open_positions_for_risk() -> list[dict]:
    """Reshape open paper positions into what RiskEngine.check_portfolio_heat
    expects: {symbol, entry_price, stop_price, position_size}. `position_size`
    is notional-dollar risk per point, i.e. quantity × multiplier, so heat is
    computed in the same $ terms as the live engine's sizing."""
    out = []
    for p in _paper_positions.values():
        if p["status"] != "open":
            continue
        out.append({
            "symbol": p["symbol"],
            "entry_price": p["entry_price"],
            "stop_price": p["stop_loss"] if p.get("stop_loss") is not None else p["entry_price"],
            "position_size": p["quantity"] * (p.get("multiplier") or 1.0),
        })
    return out


def _paper_record_snapshot(engine) -> None:
    """Persist the manual book's current equity to its ledger. Called after
    every realized P&L event (close / SL-TP auto-close) — the only moments
    this book's equity actually changes — so the curve the risk engine
    evaluates against is real and restart-safe, not fabricated."""
    ledger = _get_paper_ledger(engine)
    open_positions = _paper_open_positions_for_risk()
    ledger.record_snapshot(
        total_equity=_paper_total_equity(),
        cash=PAPER_STARTING_BALANCE,
        realized_pnl=_paper_realized_pnl(),
        open_positions=open_positions,
    )


def _paper_risk_veto(engine, symbol: str, entry_price: float, stop_price, position_size: float):
    """
    Run the same portfolio-level veto chain RiskEngine.approve_trade enforces
    for the algo path — kill switch, drawdown breaker, daily loss cap,
    portfolio heat — against the manual paper book's own ledger, in the same
    enforcement order (see approve_trade's docstring for that order).

    This does NOT call approve_trade() directly: that requires a
    conviction_score and a regime classification, which only exist for
    algo-generated signals. Fabricating them for a manually-typed order would
    violate CLAUDE.md #1 ("never fabricate results"). So the pure, stateless
    veto primitives are invoked individually instead — every one of them
    already used by the live path, just orchestrated here for a manual order.

    Correlation is intentionally not checked here: approve_trade only runs it
    when the caller supplies `returns_by_symbol`, and the live runner itself
    never does (grep confirms zero call sites pass it) — so skipping it here
    matches the live path's actual behavior rather than holding manual orders
    to a stricter standard the algo doesn't meet either.

    Returns None if the order is allowed, or a human-readable rejection
    reason otherwise (CLAUDE.md #5 — the UI must say *why*, not just *no*).
    """
    from backend.core.risk_engine import DrawdownLevel

    risk = engine.risk_engine
    ledger = _get_paper_ledger(engine)

    # 1. Kill switch
    if risk.kill_switch_active():
        return "Kill switch is active platform-wide — new entries are blocked until a human resets it."

    # 2. Drawdown breaker
    dd_info = risk.calculate_drawdown(ledger.equity_curve)
    dd_level = risk.check_drawdown_breaker(dd_info["current_dd"])
    if dd_level == DrawdownLevel.SHUTDOWN:
        return f"Drawdown shutdown triggered at {dd_info['current_dd']:.2%} — trading halted until equity recovers."
    if dd_level == DrawdownLevel.PAUSED:
        return f"Trading paused: paper-account drawdown at {dd_info['current_dd']:.2%}."
    if dd_level == DrawdownLevel.REDUCED:
        return (
            f"Reduced-risk mode (drawdown {dd_info['current_dd']:.2%}): the algo path "
            "auto-shrinks position size here, but a manual order's size can't be "
            "partially adjusted by the risk engine — so new entries are paused until "
            "equity recovers above the reduced-risk threshold."
        )

    # 3. Daily loss cap — computed fresh from THIS ledger's own curve, not via
    # RiskEngine.get_daily_pnl/check_daily_loss_cap. That path aggregates
    # Storage's global `trades` table (the algo book) and has no per-account
    # namespace, so it can't see this manual paper book's PnL. Computing it
    # directly from the ledger's own snapshot curve keeps the manual book
    # honestly gated under its own numbers regardless of what the algo book is doing.
    total_equity = ledger.total_equity
    if total_equity > 0:
        daily_pnl_pct = ledger.daily_pnl / total_equity
        cap = float(risk._cfg("risk.daily_loss_cap"))
        if daily_pnl_pct < cap:
            return f"Daily loss cap breached: paper account is down {daily_pnl_pct:.2%} today (cap {cap:.0%})."

    # 4. Portfolio heat
    proposed = {
        "entry_price": entry_price,
        "stop_price": stop_price if stop_price is not None else entry_price,
        "position_size": position_size,
    }
    if not risk.check_portfolio_heat(proposed, _paper_open_positions_for_risk(), total_equity):
        return "Portfolio heat limit would be breached by this order's risk-adjusted size."

    return None


def _paper_risk_advisories(
    engine,
    symbol: str,
    side: str,
    entry_price: float,
    stop_price,
    position_size: float,
) -> list[str]:
    """Personal Risk Committee — advisory warnings for a manual order.

    The hard vetoes above BLOCK; these WARN. They apply the same risk
    discipline the bot lives under to a human's order and tell the human
    what the bot's risk committee would say — without taking the decision
    away from them. Returned in the order response and shown in the UI.
    """
    warnings: list[str] = []
    try:
        ledger = _get_paper_ledger(engine)
        equity = float(ledger.total_equity or 0)
        notional = entry_price * position_size

        # 1. Undefined risk
        if stop_price is None:
            warnings.append(
                "No stop loss set — this position has undefined risk. The bot is "
                "never allowed to open a position without a stop."
            )
        else:
            # 2. Per-trade risk above the bot's 1% baseline (warn at 2%)
            if equity > 0:
                risk_amount = abs(entry_price - float(stop_price)) * position_size
                risk_pct = risk_amount / equity
                if risk_pct > 0.02:
                    warnings.append(
                        f"This trade risks {risk_pct:.1%} of equity to its stop — the bot's "
                        f"baseline is 1% per trade (hard ceiling 1.25%)."
                    )
            # 3. Stop on the wrong side of entry
            if (side == "long" and float(stop_price) >= entry_price) or (
                side == "short" and float(stop_price) <= entry_price
            ):
                warnings.append(
                    "Stop loss is on the wrong side of the entry price for this direction — "
                    "it would trigger immediately."
                )

        # 4. Concentration
        if equity > 0 and notional > equity * 0.25:
            warnings.append(
                f"Position notional is {notional / equity:.0%} of account equity — "
                "above the 25% concentration the bot's sizing would ever produce."
            )

        # 5. Loss-spiral pattern: 2+ losing manual closes today
        today = datetime.now(timezone.utc).date().isoformat()
        losses_today = [
            t for t in _paper_closed_trades
            if str(t.get("close_time", "")).startswith(today) and float(t.get("pnl", 0)) < 0
        ]
        if len(losses_today) >= 2:
            warnings.append(
                f"You've taken {len(losses_today)} losing trades today. The bot enforces a "
                "cooldown after 3 consecutive stops — consider stepping back."
            )

        # 6. Doubling down on an existing losing position (averaging down)
        for p in _paper_positions.values():
            if p.get("status") == "open" and p.get("symbol") == symbol and p.get("side") == side:
                losing = (
                    (side == "long" and entry_price < float(p["entry_price"]))
                    or (side == "short" and entry_price > float(p["entry_price"]))
                )
                if losing:
                    warnings.append(
                        f"You already hold a {side} {symbol} position from "
                        f"{float(p['entry_price']):,.2f} — adding here at a worse price is "
                        "averaging down, which is forbidden on the bot's path."
                    )
                break
    except Exception as exc:
        logger.debug(f"Risk advisories unavailable: {exc}")
    return warnings


# ─── SL / TP Background Monitor ─────────────────────────

async def _preload_candles(engine):
    """
    Background startup task: fetch recent 1H candle data from yfinance for
    key symbols and store in SQLite. Runs once on startup so scoring/regime
    endpoints have data immediately without waiting for user requests.
    """
    SYMBOLS = ["SPY", "QQQ", "AAPL", "NVDA", "TSLA", "MSFT", "BTCUSDT"]
    await asyncio.sleep(3)  # Let the server fully start first
    try:
        import yfinance as yf
        for sym in SYMBOLS:
            try:
                _sym = sym.replace("USDT", "-USD") if "USDT" in sym else sym
                ticker = yf.Ticker(_sym)
                for interval, period, tf in [("1h", "60d", "1H"), ("1d", "1y", "1D")]:
                    raw = await asyncio.get_event_loop().run_in_executor(
                        None, lambda t=ticker, i=interval, p=period:
                        t.history(period=p, interval=i, auto_adjust=True, prepost=False)
                    )
                    if raw is not None and not raw.empty:
                        raw = raw.reset_index()
                        raw.columns = [c.lower() for c in raw.columns]
                        ts_col = "datetime" if "datetime" in raw.columns else "date"
                        df = pd.DataFrame({
                            "timestamp": pd.to_datetime(raw[ts_col], utc=True),
                            "open":   raw["open"].astype(float),
                            "high":   raw["high"].astype(float),
                            "low":    raw["low"].astype(float),
                            "close":  raw["close"].astype(float),
                            "volume": raw["volume"].astype(float),
                        }).dropna()
                        if len(df) >= 50:
                            engine.storage.store_candles(sym, tf, df)
                            logger.info("Preloaded {} {} bars for {}", len(df), tf, sym)
                        else:
                            logger.warning("Skipped {} {} — only {} bars", sym, tf, len(df))
            except Exception as exc:
                logger.warning("Candle preload failed for {}: {}", sym, exc)
    except Exception as exc:
        logger.warning("Candle preload task failed: {}", exc)


async def _monitor_sl_tp_task(engine):
    """
    Background task: every 5 seconds, check open paper positions against
    current prices.  If a stop-loss or take-profit is hit, auto-close the
    position and broadcast a notification.
    """
    from backend.api.websocket import _fetch_all_prices

    logger.info("SL/TP monitor started")

    while True:
        try:
            await asyncio.sleep(5)

            open_ids = [
                pid for pid, p in _paper_positions.items() if p["status"] == "open"
            ]
            if not open_ids:
                continue

            # Fetch latest prices into a symbol -> price map
            prices_list = await _fetch_all_prices(engine)
            price_map: dict[str, float] = {}
            for p in prices_list:
                price_map[p["symbol"]] = p["price"]

            for pid in open_ids:
                pos = _paper_positions.get(pid)
                if pos is None or pos["status"] != "open":
                    continue

                current_price = price_map.get(pos["symbol"])
                if current_price is None:
                    continue

                sl = pos.get("stop_loss")
                tp = pos.get("take_profit")
                triggered = None
                trigger_type = None

                if pos["side"] == "long":
                    if sl is not None and current_price <= sl:
                        triggered = sl
                        trigger_type = "sl_hit"
                    elif tp is not None and current_price >= tp:
                        triggered = tp
                        trigger_type = "tp_hit"
                else:  # short
                    if sl is not None and current_price >= sl:
                        triggered = sl
                        trigger_type = "sl_hit"
                    elif tp is not None and current_price <= tp:
                        triggered = tp
                        trigger_type = "tp_hit"

                if triggered is None:
                    continue

                # Auto-close the position at the trigger price
                exit_price = float(triggered)
                if pos["side"] == "long":
                    pnl = (exit_price - pos["entry_price"]) * pos["quantity"]
                else:
                    pnl = (pos["entry_price"] - exit_price) * pos["quantity"]

                pnl_pct = (pnl / (pos["entry_price"] * pos["quantity"])) * 100

                r_multiple = None
                if pos["stop_loss"] is not None:
                    risk_per_unit = abs(pos["entry_price"] - pos["stop_loss"])
                    if risk_per_unit > 0:
                        r_multiple = round(pnl / (risk_per_unit * pos["quantity"]), 2)

                pos["status"] = "closed"
                pos["exit_price"] = exit_price
                pos["close_time"] = _now_iso()
                pos["pnl"] = round(pnl, 2)
                pos["pnl_pct"] = round(pnl_pct, 2)
                pos["r_multiple"] = r_multiple
                pos["close_reason"] = trigger_type

                _paper_closed_trades.append(pos)
                del _paper_positions[pid]
                _paper_record_snapshot(engine)

                label = "Stop-Loss Hit" if trigger_type == "sl_hit" else "Take-Profit Hit"
                pnl_word = "Profit" if pnl >= 0 else "Loss"

                logger.info(
                    f"[{label}] {pos['symbol']}: closed @ ${exit_price:,.2f} | "
                    f"P&L ${pnl:+,.2f} ({pnl_pct:+.1f}%)"
                )

                await notification_manager.notify(
                    trigger_type,
                    f"{label} — {pos['symbol']}",
                    f"Closed @ ${exit_price:,.2f} | {pnl_word}: ${pnl:+,.2f} ({pnl_pct:+.1f}%)",
                    data=pos,
                )

        except asyncio.CancelledError:
            break
        except Exception as exc:
            logger.warning(f"SL/TP monitor error: {exc}")
            await asyncio.sleep(5)

    logger.info("SL/TP monitor stopped")


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


@app.post("/api/paper/order", tags=["Paper Trading"], dependencies=[Depends(_burst_limit)])
async def paper_submit_order(body: dict, engine=Depends(get_engine), user_id: str = Depends(require_auth)):
    """
    Submit a paper trade order.

    Body: { symbol, side: "long"|"short", quantity, entry_price,
            stop_loss?, take_profit?, multiplier? }

    `multiplier` is the dollar value of a 1.00 move in price per unit of
    quantity (e.g. futures point value: ES=50, NQ=20, CL=1000). Defaults
    to 1 for equities/crypto where quantity already reflects shares/coins.

    Gated by the same portfolio-level risk vetoes the live algo path enforces
    (kill switch, drawdown breaker, daily loss cap, portfolio heat) — see
    _paper_risk_veto. CLAUDE.md #3: "no code path may bypass ... limits."
    """
    global _paper_next_id

    symbol = body.get("symbol")
    side = body.get("side")
    quantity = body.get("quantity")
    entry_price = body.get("entry_price")
    multiplier = body.get("multiplier", 1)

    if not symbol or not side or quantity is None or entry_price is None:
        raise HTTPException(status_code=400, detail="Missing required fields: symbol, side, quantity, entry_price")

    if side not in ("long", "short"):
        raise HTTPException(status_code=400, detail="side must be 'long' or 'short'")

    if quantity <= 0 or entry_price <= 0:
        raise HTTPException(status_code=400, detail="quantity and entry_price must be positive")

    mult = float(multiplier) if multiplier else 1.0
    stop_loss = float(body["stop_loss"]) if body.get("stop_loss") is not None else None
    veto_reason = _paper_risk_veto(
        engine,
        symbol=symbol.upper(),
        entry_price=float(entry_price),
        stop_price=stop_loss,
        position_size=float(quantity) * mult,
    )
    if veto_reason is not None:
        logger.info(f"Paper order blocked by risk engine: {symbol.upper()} — {veto_reason}")
        raise HTTPException(status_code=403, detail=veto_reason)

    # Personal Risk Committee: non-blocking warnings, returned with the fill
    risk_warnings = _paper_risk_advisories(
        engine,
        symbol=symbol.upper(),
        side=side,
        entry_price=float(entry_price),
        stop_price=stop_loss,
        position_size=float(quantity) * mult,
    )

    pos_id = str(_paper_next_id)
    _paper_next_id += 1

    position = {
        "id": pos_id,
        "symbol": symbol.upper(),
        "side": side,
        "entry_price": float(entry_price),
        "quantity": float(quantity),
        "stop_loss": stop_loss,
        "take_profit": float(body["take_profit"]) if body.get("take_profit") is not None else None,
        "multiplier": mult,
        "open_time": _now_iso(),
        "status": "open",
    }

    _paper_positions[pos_id] = position
    logger.info(f"Paper order: {side.upper()} {quantity} {symbol} @ {entry_price}")

    # Broadcast notification
    sl_str = f" | SL: {position['stop_loss']}" if position["stop_loss"] else ""
    tp_str = f" | TP: {position['take_profit']}" if position["take_profit"] else ""
    await notification_manager.notify(
        "signal_triggered",
        f"Order Placed — {symbol.upper()}",
        f"{side.upper()} {quantity} @ ${entry_price:,.2f}{sl_str}{tp_str}",
        data=position,
    )

    return {"status": "ok", "position": position, "risk_warnings": risk_warnings}


@app.get("/api/paper/positions", tags=["Paper Trading"])
async def paper_get_positions():
    """Get all open paper positions."""
    open_positions = [p for p in _paper_positions.values() if p["status"] == "open"]
    return {"positions": open_positions}


@app.post("/api/paper/close/{position_id}", tags=["Paper Trading"], dependencies=[Depends(_burst_limit)])
async def paper_close_position(position_id: str, body: dict, engine=Depends(get_engine), user_id: str = Depends(require_auth)):
    """
    Close a paper position at the given exit price.

    Body: { exit_price }
    """
    if position_id not in _paper_positions:
        raise HTTPException(status_code=404, detail="Position not found")

    pos = _paper_positions[position_id]
    if pos["status"] != "open":
        raise HTTPException(status_code=400, detail="Position is already closed")

    exit_price = body.get("exit_price")
    if exit_price is None or exit_price <= 0:
        raise HTTPException(status_code=400, detail="exit_price is required and must be positive")

    exit_price = float(exit_price)

    # Calculate P&L (multiplier = $ value of a 1.00 price move per unit of
    # quantity — 1 for equities/crypto, the futures point value otherwise)
    mult = pos.get("multiplier", 1.0) or 1.0
    if pos["side"] == "long":
        pnl = (exit_price - pos["entry_price"]) * pos["quantity"] * mult
    else:
        pnl = (pos["entry_price"] - exit_price) * pos["quantity"] * mult

    pnl_pct = (pnl / (pos["entry_price"] * pos["quantity"] * mult)) * 100

    # Calculate R-multiple if stop_loss was set
    r_multiple = None
    if pos["stop_loss"] is not None:
        risk_per_unit = abs(pos["entry_price"] - pos["stop_loss"])
        if risk_per_unit > 0:
            r_multiple = round(pnl / (risk_per_unit * pos["quantity"] * mult), 2)

    # Mark position closed
    pos["status"] = "closed"
    pos["exit_price"] = exit_price
    pos["close_time"] = _now_iso()
    pos["pnl"] = round(pnl, 2)
    pos["pnl_pct"] = round(pnl_pct, 2)
    pos["r_multiple"] = r_multiple

    _paper_closed_trades.append(pos)
    del _paper_positions[position_id]
    _paper_record_snapshot(engine)

    # Auto-record closed trade as a tax lot
    try:
        from backend.orchestrator.taxes import get_tax_engine
        tax_eng = get_tax_engine()
        lot_id = tax_eng.record_lot(
            symbol=pos["symbol"],
            quantity=pos["quantity"],
            price=pos["entry_price"],
            date=pos.get("opened_at", _now_iso())[:10],
            side=pos.get("side", "long"),
        )
        tax_eng.close_lot(lot_id, exit_price, pos["close_time"][:10])
        logger.info(f"Tax lot recorded for closed paper trade: {lot_id}")
    except Exception as tax_exc:
        logger.warning(f"Failed to record tax lot for paper trade: {tax_exc}")

    logger.info(f"Paper close: {pos['symbol']} P&L ${pnl:+.2f} ({pnl_pct:+.1f}%)")

    # Broadcast notification
    pnl_label = "Profit" if pnl >= 0 else "Loss"
    await notification_manager.notify(
        "position_closed",
        f"Position Closed — {pos['symbol']}",
        f"{pnl_label}: ${pnl:+,.2f} ({pnl_pct:+.1f}%)",
        data=pos,
    )

    return {"status": "ok", "trade": pos}


@app.get("/api/paper/history", tags=["Paper Trading"])
async def paper_trade_history():
    """Get closed trade history with P&L."""
    return {"trades": list(reversed(_paper_closed_trades))}


@app.get("/api/paper/stats", tags=["Paper Trading"])
async def paper_trading_stats():
    """Get paper trading stats: total P&L, win rate, avg R, etc."""
    trades = _paper_closed_trades
    if not trades:
        return {
            "total_trades": 0,
            "total_pnl": 0.0,
            "win_rate": 0.0,
            "avg_pnl": 0.0,
            "avg_pnl_pct": 0.0,
            "avg_r": None,
            "best_trade": None,
            "worst_trade": None,
            "open_positions": len([p for p in _paper_positions.values() if p["status"] == "open"]),
        }

    total_pnl = sum(t["pnl"] for t in trades)
    winners = [t for t in trades if t["pnl"] > 0]
    losers = [t for t in trades if t["pnl"] <= 0]
    win_rate = (len(winners) / len(trades)) * 100 if trades else 0

    r_values = [t["r_multiple"] for t in trades if t.get("r_multiple") is not None]
    avg_r = round(sum(r_values) / len(r_values), 2) if r_values else None

    sorted_by_pnl = sorted(trades, key=lambda t: t["pnl"])
    best = sorted_by_pnl[-1]
    worst = sorted_by_pnl[0]

    return {
        "total_trades": len(trades),
        "total_pnl": round(total_pnl, 2),
        "win_rate": round(win_rate, 1),
        "avg_pnl": round(total_pnl / len(trades), 2),
        "avg_pnl_pct": round(sum(t["pnl_pct"] for t in trades) / len(trades), 2),
        "avg_r": avg_r,
        "winners": len(winners),
        "losers": len(losers),
        "best_trade": {"symbol": best["symbol"], "pnl": best["pnl"], "pnl_pct": best["pnl_pct"]},
        "worst_trade": {"symbol": worst["symbol"], "pnl": worst["pnl"], "pnl_pct": worst["pnl_pct"]},
        "open_positions": len([p for p in _paper_positions.values() if p["status"] == "open"]),
    }


@app.get("/api/paper/attribution", tags=["Paper Trading"])
async def paper_pnl_attribution(engine=Depends(get_engine)):
    """
    P&L Attribution — breaks down performance by:
    - Strategy type (scalp / swing / position)
    - Market regime (RISK_ON / TREND / RANGE / CHAOTIC)
    - Sector (equities / crypto / index)
    - Season (Q1 / Q2 / Q3 / Q4)
    - Day of week (Mon-Fri best performers)

    This is the feedback loop for adaptive bot learning.
    """
    # Load all closed trades from storage
    now = datetime.now(timezone.utc)
    start = (now - timedelta(days=365)).isoformat()
    try:
        trades = engine.storage.get_trades(start=start, end=now.isoformat()) or []
    except Exception:
        trades = []

    if not trades:
        return {
            "total_trades": 0,
            "by_strategy": {},
            "by_regime": {},
            "by_sector": {},
            "by_season": {},
            "by_day_of_week": {},
            "best_combination": None,
            "note": "No trades yet — start the bot to generate attribution data",
        }

    def _stats(subset):
        if not subset:
            return {"trades": 0, "pnl": 0.0, "win_rate": 0.0, "avg_pnl": 0.0}
        wins = [t for t in subset if (t.get("pnl") or 0) > 0]
        total_pnl = sum(t.get("pnl", 0) for t in subset)
        return {
            "trades": len(subset),
            "pnl": round(total_pnl, 2),
            "win_rate": round(len(wins) / len(subset) * 100, 1),
            "avg_pnl": round(total_pnl / len(subset), 2),
        }

    def _group(trades, key_fn):
        groups: dict[str, list] = {}
        for t in trades:
            k = key_fn(t)
            if k not in groups:
                groups[k] = []
            groups[k].append(t)
        return {k: _stats(v) for k, v in groups.items()}

    def _season(trade):
        try:
            entry = datetime.fromisoformat(trade.get("entry_time", "").replace("Z", "+00:00"))
            month = entry.month
            if month <= 3:   return "Q1 (Jan-Mar)"
            if month <= 6:   return "Q2 (Apr-Jun)"
            if month <= 9:   return "Q3 (Jul-Sep)"
            return "Q4 (Oct-Dec)"
        except Exception:
            return "Unknown"

    def _dow(trade):
        try:
            entry = datetime.fromisoformat(trade.get("entry_time", "").replace("Z", "+00:00"))
            return ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][entry.weekday()]
        except Exception:
            return "Unknown"

    def _sector(trade):
        sym = (trade.get("symbol") or "").upper()
        if any(x in sym for x in ["BTC", "ETH", "SOL", "XRP", "USDT"]):
            return "Crypto"
        if sym in {"SPY", "QQQ", "IWM", "DIA", "TQQQ", "SQQQ"}:
            return "Index ETF"
        return "Individual Equity"

    by_strategy = _group(trades, lambda t: t.get("strategy") or "unknown")
    by_regime   = _group(trades, lambda t: t.get("regime") or "unknown")
    by_sector   = _group(trades, _sector)
    by_season   = _group(trades, _season)
    by_dow      = _group(trades, _dow)

    # Best combination (highest avg P&L with >= 3 trades)
    combos = []
    for strat, s_stats in by_strategy.items():
        if s_stats["trades"] >= 3 and s_stats["pnl"] > 0:
            combos.append({"strategy": strat, **s_stats})
    best = max(combos, key=lambda x: x["avg_pnl"]) if combos else None

    return {
        "total_trades": len(trades),
        "by_strategy":    dict(sorted(by_strategy.items(), key=lambda x: x[1]["pnl"], reverse=True)),
        "by_regime":      dict(sorted(by_regime.items(),   key=lambda x: x[1]["pnl"], reverse=True)),
        "by_sector":      dict(sorted(by_sector.items(),   key=lambda x: x[1]["pnl"], reverse=True)),
        "by_season":      dict(sorted(by_season.items(),   key=lambda x: x[1]["pnl"], reverse=True)),
        "by_day_of_week": by_dow,
        "best_combination": best,
        "period":         "Last 365 days",
        "timestamp":      now.isoformat(),
    }


@app.get("/api/macro/sector-rotation", tags=["Macro"])
async def sector_rotation_intelligence(engine=Depends(get_engine)):
    """
    Yield-based sector rotation intelligence.
    Scores each major sector ETF and maps to current regime.
    Based on the Yield Compass framework: yields down = RISK-ON = favor growth.
    """
    from backend.core.regime_engine import RegimeState

    # Sector ETF universe with regime characteristics
    SECTORS = [
        {"ticker": "XLK",  "name": "Technology",        "risk_bias": "growth",    "yield_sensitivity": "high"},
        {"ticker": "XLF",  "name": "Financials",         "risk_bias": "cyclical",  "yield_sensitivity": "medium"},
        {"ticker": "XLE",  "name": "Energy",             "risk_bias": "cyclical",  "yield_sensitivity": "low"},
        {"ticker": "XLV",  "name": "Healthcare",         "risk_bias": "defensive", "yield_sensitivity": "low"},
        {"ticker": "XLU",  "name": "Utilities",          "risk_bias": "defensive", "yield_sensitivity": "high"},
        {"ticker": "XLP",  "name": "Consumer Staples",   "risk_bias": "defensive", "yield_sensitivity": "medium"},
        {"ticker": "XLY",  "name": "Consumer Discretionary", "risk_bias": "growth", "yield_sensitivity": "medium"},
        {"ticker": "XLI",  "name": "Industrials",        "risk_bias": "cyclical",  "yield_sensitivity": "medium"},
        {"ticker": "XLB",  "name": "Materials",          "risk_bias": "cyclical",  "yield_sensitivity": "medium"},
        {"ticker": "XLRE", "name": "Real Estate (REIT)", "risk_bias": "defensive", "yield_sensitivity": "high"},
        {"ticker": "GLD",  "name": "Gold",               "risk_bias": "safe_haven","yield_sensitivity": "very_high"},
        {"ticker": "SLV",  "name": "Silver",             "risk_bias": "safe_haven","yield_sensitivity": "very_high"},
        {"ticker": "TLT",  "name": "Long Bonds",         "risk_bias": "defensive", "yield_sensitivity": "very_high"},
        {"ticker": "SMH",  "name": "Semiconductors",     "risk_bias": "growth",    "yield_sensitivity": "high"},
    ]

    # Get current regime + yield state
    regime_raw = engine.storage.get_latest_regime("BTCUSDT")
    current_regime = (regime_raw or {}).get("new_regime", "RISK_ON")

    # Yield Compass framework: map regime → sector preferences
    REGIME_SECTOR_MAP = {
        "RISK_ON":   {"overweight": ["XLK", "SMH", "XLY", "XLF"], "underweight": ["XLU", "TLT", "GLD"], "rationale": "Yields falling, growth favored"},
        "RISK_OFF":  {"overweight": ["XLV", "XLU", "XLP", "GLD", "TLT"], "underweight": ["XLK", "XLF", "XLE"], "rationale": "Yields rising, defensive rotation"},
        "TREND":     {"overweight": ["XLK", "XLF", "XLI", "XLE"], "underweight": ["XLU", "XLRE"], "rationale": "Strong trend — momentum sectors"},
        "RANGE":     {"overweight": ["XLV", "XLP", "XLU"], "underweight": ["XLY", "SMH"], "rationale": "Sideways — defensive + dividends"},
        "EXPANSION": {"overweight": ["XLK", "SMH", "XLY", "XLB"], "underweight": ["TLT", "XLU"], "rationale": "Breakout — max risk-on"},
        "CHAOTIC":   {"overweight": ["GLD", "SLV", "TLT", "XLV"], "underweight": ["XLK", "XLF"], "rationale": "Uncertainty — safe havens"},
    }

    prefs = REGIME_SECTOR_MAP.get(current_regime, REGIME_SECTOR_MAP["RISK_ON"])

    # Fetch ALL sector prices in parallel (batch download — much faster than sequential)
    import yfinance as yf
    import time as _time

    all_tickers = [s["ticker"] for s in SECTORS]
    price_map: dict[str, tuple] = {}

    try:
        tickers_str = " ".join(all_tickers)
        raw = await asyncio.wait_for(
            asyncio.get_event_loop().run_in_executor(
                None, lambda: yf.download(tickers_str, period="5d", interval="1d",
                                           auto_adjust=True, progress=False)
            ),
            timeout=12.0
        )
        for tk in all_tickers:
            try:
                if len(all_tickers) == 1:
                    close = float(raw["Close"].iloc[-1])
                    prev  = float(raw["Close"].iloc[0])
                else:
                    close = float(raw["Close"][tk].iloc[-1])
                    prev  = float(raw["Close"][tk].iloc[0])
                price_map[tk] = (round(close, 2), round((close - prev) / prev * 100, 2) if prev else None)
            except Exception:
                price_map[tk] = (None, None)
    except Exception:
        price_map = {tk: (None, None) for tk in all_tickers}

    results = []
    for sector in SECTORS:
        ticker = sector["ticker"]
        price, change_5d = price_map.get(ticker, (None, None))
        recommendation = (
            "OVERWEIGHT" if ticker in prefs["overweight"] else
            "UNDERWEIGHT" if ticker in prefs["underweight"] else
            "NEUTRAL"
        )
        rec_color = "#22c55e" if recommendation == "OVERWEIGHT" else "#e05252" if recommendation == "UNDERWEIGHT" else "#6b7280"
        results.append({
            **sector,
            "price":          price,
            "change_5d_pct":  change_5d,
            "recommendation": recommendation,
            "rec_color":      rec_color,
        })

    # Sort: overweight first, then neutral, then underweight
    order = {"OVERWEIGHT": 0, "NEUTRAL": 1, "UNDERWEIGHT": 2}
    results.sort(key=lambda x: (order[x["recommendation"]], -(x.get("change_5d_pct") or 0)))

    return {
        "regime":        current_regime,
        "rationale":     prefs["rationale"],
        "sectors":       results,
        "overweight":    prefs["overweight"],
        "underweight":   prefs["underweight"],
        "yield_rule":    "Yields falling → RISK-ON → overweight growth/cyclicals. Yields rising → RISK-OFF → rotate to defensive.",
        "timestamp":     datetime.now(timezone.utc).isoformat(),
    }


# ═══════════════════════════════════════════════════════════
# ═══════════════════════════════════════════════════════════
# Live Broker Connection — Alpaca account + real money trading
# ═══════════════════════════════════════════════════════════

@app.get("/api/broker/status", tags=["Broker"])
async def broker_status():
    """
    Returns the current broker connection status.
    Shows whether live trading is armed, paper mode, and account details.
    """
    alpaca_key    = os.getenv("ALPACA_API_KEY", "")
    alpaca_secret = os.getenv("ALPACA_API_SECRET", "")
    alpaca_url    = os.getenv("ALPACA_BASE_URL", "https://paper-api.alpaca.markets")
    live_allowed  = os.getenv("LUMARE_ALLOW_LIVE", "0") == "1"
    is_live       = "paper" not in alpaca_url

    has_creds = bool(alpaca_key and alpaca_secret)
    mode = "live" if (is_live and live_allowed and has_creds) else "paper" if has_creds else "disconnected"

    account_data = None
    if has_creds:
        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                resp = await client.get(
                    f"{alpaca_url}/v2/account",
                    headers={
                        "APCA-API-KEY-ID":     alpaca_key,
                        "APCA-API-SECRET-KEY": alpaca_secret,
                    },
                )
                if resp.status_code == 200:
                    acc = resp.json()
                    account_data = {
                        "account_id":     acc.get("id"),
                        "status":         acc.get("status"),
                        "buying_power":   float(acc.get("buying_power", 0)),
                        "cash":           float(acc.get("cash", 0)),
                        "portfolio_value": float(acc.get("portfolio_value", 0)),
                        "equity":         float(acc.get("equity", 0)),
                        "last_equity":    float(acc.get("last_equity", 0)),
                        "daytrade_count": acc.get("daytrade_count"),
                        "pattern_day_trader": acc.get("pattern_day_trader", False),
                        "currency":       acc.get("currency", "USD"),
                    }
        except Exception as exc:
            logger.warning("Alpaca account fetch failed: {}", exc)

    return {
        "mode":          mode,
        "live_allowed":  live_allowed,
        "has_credentials": has_creds,
        "broker":        "Alpaca",
        "api_url":       alpaca_url,
        "is_paper":      "paper" in alpaca_url,
        "account":       account_data,
        "safety_gate":   "LUMARE_ALLOW_LIVE must be '1' to enable real money trading",
        "armed":         mode == "live",
    }


@app.get("/api/broker/positions", tags=["Broker"])
async def broker_positions():
    """Get all current positions from the connected broker."""
    alpaca_key    = os.getenv("ALPACA_API_KEY", "")
    alpaca_secret = os.getenv("ALPACA_API_SECRET", "")
    alpaca_url    = os.getenv("ALPACA_BASE_URL", "https://paper-api.alpaca.markets")

    if not alpaca_key or not alpaca_secret:
        return {"positions": [], "error": "No broker credentials configured"}

    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.get(
                f"{alpaca_url}/v2/positions",
                headers={"APCA-API-KEY-ID": alpaca_key, "APCA-API-SECRET-KEY": alpaca_secret},
            )
            resp.raise_for_status()
            positions = [
                {
                    "symbol":           p.get("symbol"),
                    "qty":              float(p.get("qty", 0)),
                    "side":             p.get("side"),
                    "avg_entry_price":  float(p.get("avg_entry_price", 0)),
                    "current_price":    float(p.get("current_price", 0)),
                    "unrealized_pl":    float(p.get("unrealized_pl", 0)),
                    "unrealized_plpc":  float(p.get("unrealized_plpc", 0)),
                    "market_value":     float(p.get("market_value", 0)),
                    "cost_basis":       float(p.get("cost_basis", 0)),
                    "change_today":     float(p.get("change_today", 0)),
                }
                for p in resp.json()
            ]
        return {"positions": positions, "count": len(positions)}
    except Exception as exc:
        return {"positions": [], "error": str(exc)}


@app.get("/api/broker/orders", tags=["Broker"])
async def broker_orders(status: str = "all", limit: int = 50):
    """Get recent orders from the broker."""
    alpaca_key    = os.getenv("ALPACA_API_KEY", "")
    alpaca_secret = os.getenv("ALPACA_API_SECRET", "")
    alpaca_url    = os.getenv("ALPACA_BASE_URL", "https://paper-api.alpaca.markets")

    if not alpaca_key:
        return {"orders": [], "error": "No credentials"}

    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.get(
                f"{alpaca_url}/v2/orders",
                params={"status": status, "limit": limit, "direction": "desc"},
                headers={"APCA-API-KEY-ID": alpaca_key, "APCA-API-SECRET-KEY": alpaca_secret},
            )
            resp.raise_for_status()
            orders = [
                {
                    "id":           o.get("id"),
                    "symbol":       o.get("symbol"),
                    "qty":          o.get("qty"),
                    "side":         o.get("side"),
                    "type":         o.get("type"),
                    "status":       o.get("status"),
                    "filled_qty":   o.get("filled_qty"),
                    "filled_avg_price": o.get("filled_avg_price"),
                    "limit_price":  o.get("limit_price"),
                    "submitted_at": o.get("submitted_at"),
                    "filled_at":    o.get("filled_at"),
                }
                for o in resp.json()
            ]
        return {"orders": orders, "count": len(orders)}
    except Exception as exc:
        return {"orders": [], "error": str(exc)}


@app.post("/api/broker/order", tags=["Broker"], dependencies=[Depends(_burst_limit)])
async def place_broker_order(body: dict, engine=Depends(get_engine), user_id: str = Depends(require_auth)):
    """
    Place a real order through the connected broker.

    TRIPLE LOCK: Requires LUMARE_ALLOW_LIVE=1 + valid credentials + explicit confirm=true.
    Plus: kill-switch veto — the one risk-engine check that is global, stateless,
    and platform-wide regardless of which book (paper/live) or path (algo/manual)
    is placing the order. CLAUDE.md #3: "no code path may bypass ... limits."
    (The drawdown / daily-loss / portfolio-heat legs of the veto chain are
    intentionally not replicated here — they require live-account equity and
    position state from the broker, and fabricating that from the paper ledger
    would violate CLAUDE.md #1 "never fabricate results.")

    Body:
    {
        "symbol": "AAPL",
        "qty": 1,
        "side": "buy",          // buy | sell
        "type": "market",       // market | limit | stop | stop_limit
        "time_in_force": "day", // day | gtc | ioc | fok
        "limit_price": null,    // required for limit orders
        "confirm": true         // must be explicitly true
    }
    """
    # Triple lock — never bypass
    if os.getenv("LUMARE_ALLOW_LIVE", "0") != "1":
        raise HTTPException(403, detail="LUMARE_ALLOW_LIVE must be '1' to place real orders. Set in Railway environment variables.")

    if not body.get("confirm", False):
        raise HTTPException(400, detail="Must include confirm=true to place an order")

    if engine.risk_engine.kill_switch_active():
        raise HTTPException(403, detail="Kill switch is active platform-wide — new orders are blocked until a human resets it.")

    alpaca_key    = os.getenv("ALPACA_API_KEY", "")
    alpaca_secret = os.getenv("ALPACA_API_SECRET", "")
    alpaca_url    = os.getenv("ALPACA_BASE_URL", "https://paper-api.alpaca.markets")

    if not alpaca_key or not alpaca_secret:
        raise HTTPException(503, detail="No Alpaca credentials configured")

    if "paper" in alpaca_url and os.getenv("LUMARE_ALLOW_LIVE") == "1":
        # Paper mode but live is enabled — switch to live URL
        alpaca_url = "https://api.alpaca.markets"

    order_body = {
        "symbol":        body.get("symbol", "").upper(),
        "qty":           str(body.get("qty", 1)),
        "side":          body.get("side", "buy"),
        "type":          body.get("type", "market"),
        "time_in_force": body.get("time_in_force", "day"),
    }
    if body.get("limit_price"):
        order_body["limit_price"] = str(body["limit_price"])

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                f"{alpaca_url}/v2/orders",
                json=order_body,
                headers={"APCA-API-KEY-ID": alpaca_key, "APCA-API-SECRET-KEY": alpaca_secret},
            )
            resp.raise_for_status()
            order = resp.json()
            logger.info("ORDER PLACED: {} {} {} @ {} | id={}", order_body["side"], order_body["qty"], order_body["symbol"], order_body["type"], order.get("id"))
            return {"status": "submitted", "order": order}
    except httpx.HTTPStatusError as e:
        raise HTTPException(e.response.status_code, detail=e.response.text)
    except Exception as exc:
        raise HTTPException(500, detail=str(exc))


@app.delete("/api/broker/order/{order_id}", tags=["Broker"], dependencies=[Depends(_burst_limit)])
async def cancel_broker_order(order_id: str, user_id: str = Depends(require_auth)):
    """Cancel a pending order."""
    if os.getenv("LUMARE_ALLOW_LIVE", "0") != "1":
        raise HTTPException(403, detail="Live trading not enabled")

    alpaca_key    = os.getenv("ALPACA_API_KEY", "")
    alpaca_secret = os.getenv("ALPACA_API_SECRET", "")
    alpaca_url    = os.getenv("ALPACA_BASE_URL", "https://paper-api.alpaca.markets")

    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.delete(
                f"{alpaca_url}/v2/orders/{order_id}",
                headers={"APCA-API-KEY-ID": alpaca_key, "APCA-API-SECRET-KEY": alpaca_secret},
            )
            return {"status": "cancelled" if resp.status_code == 204 else "error", "code": resp.status_code}
    except Exception as exc:
        raise HTTPException(500, detail=str(exc))


# Authentication
# ═══════════════════════════════════════════════════════════

import hashlib
import secrets
import json as _json

_auth_db_path = "data/lumare_auth.db"
# NOTE: _auth_tokens (token -> user_id) is declared next to require_auth()
# near the top of this file, because protected routes are defined before
# this section. Login/register/logout below read and write that same dict.

_PBKDF2_ITERATIONS = 200_000


def _hash_password(password: str, salt: str | None = None) -> str:
    """Salted PBKDF2-HMAC-SHA256 hash, stored as 'salt$hash' in the single
    password_hash column (no schema migration available — users table has no
    separate salt column). Replaces the previous unsalted sha256 scheme."""
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), _PBKDF2_ITERATIONS).hex()
    return f"{salt}${digest}"


def _verify_password(password: str, stored: str) -> bool:
    try:
        salt, _ = stored.split("$", 1)
    except ValueError:
        return False
    return secrets.compare_digest(_hash_password(password, salt), stored)


def _options_allowlist() -> set[str]:
    """Founder/team allowlist for the paid /options scanner, pre-launch.

    LUMARE_OPTIONS_ALLOWLIST is a comma-separated list of emails (env var,
    never hardcoded) that get full scanner access without an active Stripe
    subscription — there's no waitlist/paying users yet, but the gate code
    itself should stay intact and ready for when there are. To grant someone
    access pre-launch, add their email to this env var; to revoke, remove it.
    """
    raw = os.getenv("LUMARE_OPTIONS_ALLOWLIST", "")
    return {e.strip().lower() for e in raw.split(",") if e.strip()}


def _effective_subscription(email: str, tier: str, active: bool) -> tuple[str, bool]:
    """Overrides a user's subscription state if their email is allowlisted.
    Returns (effective_tier, effective_active) — "team" is a clearly-labeled
    internal tier, never presented as a paid one, used only to satisfy the
    frontend's `subscribed` check (which also requires tier != "core")."""
    if email.strip().lower() in _options_allowlist():
        return "team", True
    return tier, active


def _get_auth_db():
    import sqlite3
    conn = sqlite3.connect(_auth_db_path)
    conn.row_factory = sqlite3.Row
    conn.execute("""CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
    )""")
    conn.commit()
    # No migrations system — defensively add subscription columns if an
    # older DB file predates them (see _hash_password's note on the same gap).
    cols = {row[1] for row in conn.execute("PRAGMA table_info(users)").fetchall()}
    if "subscription_tier" not in cols:
        conn.execute("ALTER TABLE users ADD COLUMN subscription_tier TEXT NOT NULL DEFAULT 'core'")
    if "subscription_active" not in cols:
        conn.execute("ALTER TABLE users ADD COLUMN subscription_active INTEGER NOT NULL DEFAULT 0")
    conn.commit()
    # Insert demo user if not exists
    demo_hash = _hash_password("demo123")
    try:
        conn.execute(
            "INSERT OR IGNORE INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
            ("demo-user-001", "demo@lumare.com", "Demo Trader", demo_hash,
             datetime.now(timezone.utc).isoformat()),
        )
        conn.commit()
    except Exception:
        pass
    return conn


@app.post("/api/auth/register", tags=["Auth"], dependencies=[Depends(_auth_limit)])
async def auth_register(body: dict):
    """Register a new user."""
    email = body.get("email", "").strip().lower()
    password = body.get("password", "")
    name = body.get("name", "").strip()

    if not email or not password or not name:
        raise HTTPException(400, "Email, password, and name are required")
    if len(password) < 6:
        raise HTTPException(400, "Password must be at least 6 characters")

    conn = _get_auth_db()
    existing = conn.execute("SELECT id FROM users WHERE email=?", (email,)).fetchone()
    if existing:
        raise HTTPException(409, "Email already registered")

    user_id = f"user-{secrets.token_hex(8)}"
    pw_hash = _hash_password(password)
    now = datetime.now(timezone.utc).isoformat()

    conn.execute(
        "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
        (user_id, email, name, pw_hash, now),
    )
    conn.commit()

    token = secrets.token_urlsafe(32)
    _auth_tokens[token] = user_id

    eff_tier, eff_active = _effective_subscription(email, "core", False)
    return {
        "token": token,
        "user": {
            "id": user_id, "email": email, "name": name, "created_at": now,
            "subscription_tier": eff_tier, "subscription_active": eff_active,
        },
    }


@app.post("/api/auth/login", tags=["Auth"], dependencies=[Depends(_auth_limit)])
async def auth_login(body: dict):
    """Login with email and password."""
    email = body.get("email", "").strip().lower()
    password = body.get("password", "")

    conn = _get_auth_db()
    user = conn.execute(
        "SELECT id, email, name, created_at, password_hash, subscription_tier, subscription_active FROM users WHERE email=?",
        (email,),
    ).fetchone()

    if not user or not _verify_password(password, user["password_hash"]):
        raise HTTPException(401, "Invalid email or password")

    token = secrets.token_urlsafe(32)
    _auth_tokens[token] = user["id"]

    eff_tier, eff_active = _effective_subscription(
        user["email"], user["subscription_tier"], bool(user["subscription_active"])
    )
    return {
        "token": token,
        "user": {
            "id": user["id"], "email": user["email"], "name": user["name"], "created_at": user["created_at"],
            "subscription_tier": eff_tier, "subscription_active": eff_active,
        },
    }


@app.get("/api/auth/me", tags=["Auth"])
async def auth_me(request: "Request"):
    """Get current user from Bearer token."""
    auth = request.headers.get("authorization", "")
    if not auth.startswith("Bearer "):
        raise HTTPException(401, "Missing token")
    token = auth.split(" ", 1)[1]
    user_id = _auth_tokens.get(token)
    if not user_id:
        raise HTTPException(401, "Invalid or expired token")

    conn = _get_auth_db()
    user = conn.execute(
        "SELECT id, email, name, created_at, subscription_tier, subscription_active FROM users WHERE id=?",
        (user_id,),
    ).fetchone()
    if not user:
        raise HTTPException(401, "User not found")

    eff_tier, eff_active = _effective_subscription(
        user["email"], user["subscription_tier"], bool(user["subscription_active"])
    )
    return {
        "id": user["id"], "email": user["email"], "name": user["name"], "created_at": user["created_at"],
        "subscription_tier": eff_tier, "subscription_active": eff_active,
    }


@app.post("/api/auth/logout", tags=["Auth"])
async def auth_logout(request: "Request"):
    """Invalidate token."""
    auth = request.headers.get("authorization", "")
    if auth.startswith("Bearer "):
        token = auth.split(" ", 1)[1]
        _auth_tokens.pop(token, None)
    return {"status": "ok"}


# COMPLIANCE GATE: mirrors frontend/app/api/billing/webhook/route.ts — these
# tiers require legal/regulatory clearance before activation, regardless of
# what the Stripe webhook (or anything else) requests.
_COMPLIANCE_BLOCKED_TIERS = {"ria", "aum", "fund", "managed"}


def require_internal_secret(request: "Request") -> str:
    """Server-to-server auth for the Next.js Stripe webhook to sync subscription
    state into this backend's users table. Not a user credential — a single
    shared secret the webhook route presents, since this endpoint has no
    concept of the calling end-user."""
    secret = os.getenv("LUMARE_INTERNAL_SECRET", "")
    if not secret:
        raise HTTPException(503, "LUMARE_INTERNAL_SECRET not configured")
    provided = request.headers.get("x-internal-secret", "")
    if not secrets.compare_digest(provided, secret):
        raise HTTPException(401, "Invalid internal secret")
    return "internal"


@app.post("/api/internal/update-subscription", tags=["Auth"], dependencies=[Depends(require_internal_secret)])
async def internal_update_subscription(body: dict):
    """Called by the Stripe webhook (frontend/app/api/billing/webhook/route.ts)
    after a verified Stripe event, to persist subscription state against the
    backend's own user id space (the JWT/session auth users actually log in
    with — see CLAUDE.md / PROGRESS.md Phase 3 for why this isn't Supabase)."""
    user_id = body.get("user_id", "")
    tier = str(body.get("tier", "core")).lower()
    active = bool(body.get("active", False))

    if not user_id:
        raise HTTPException(400, "user_id is required")

    if active and tier in _COMPLIANCE_BLOCKED_TIERS:
        logger.error(
            "COMPLIANCE GATE: blocked tier activation attempt for tier=%s user_id=%s — "
            "requires legal/regulatory clearance, not activated.", tier, user_id,
        )
        return {"status": "blocked", "reason": "compliance_gate"}

    conn = _get_auth_db()
    cur = conn.execute(
        "UPDATE users SET subscription_tier=?, subscription_active=? WHERE id=?",
        (tier if active else "core", 1 if active else 0, user_id),
    )
    conn.commit()
    if cur.rowcount == 0:
        raise HTTPException(404, "User not found")

    return {"status": "ok"}


# ─── Adaptive Learning Engine ─────────────────────────────

def _get_learning_engine():
    """Lazy import to avoid circular deps; reuses orchestrator's instance when available."""
    if _orchestrator is not None and hasattr(_orchestrator, "learning"):
        return _orchestrator.learning
    from backend.orchestrator.learning import get_learning_engine
    return get_learning_engine()


@app.get("/api/learning/weights", tags=["Learning"])
async def learning_weights(
    regime: str = Query("RISK_ON", description="Market regime (RISK_ON, RISK_OFF, RANGE, TREND, EXPANSION)"),
    symbol: str = Query("*", description="Symbol filter or * for global"),
    user_id: str = Query("default"),
):
    """Return current adaptive weights blending static regime priors with learned performance."""
    try:
        engine = _get_learning_engine()
        return engine.get_weights(regime=regime, symbol=symbol, user_id=user_id)
    except Exception as exc:
        logger.error(f"Learning weights error: {exc}")
        raise HTTPException(500, detail=str(exc))


@app.get("/api/learning/performance", tags=["Learning"])
async def learning_performance(user_id: str = Query("default")):
    """Return full performance report: win rates, Sharpe, Sortino, regime breakdowns, recommendations."""
    try:
        engine = _get_learning_engine()
        return engine.get_report(user_id=user_id)
    except Exception as exc:
        logger.error(f"Learning performance error: {exc}")
        raise HTTPException(500, detail=str(exc))


@app.post("/api/learning/feedback", tags=["Learning"], dependencies=[Depends(require_auth)])
async def learning_feedback(request: Request):
    """
    Submit outcome feedback for a previously generated signal.

    Body JSON:
        signal_id  (str)  — ID of the signal to resolve
        outcome    (str)  — "win", "loss", or "scratch"
        exit_price (float) — exit fill price
        pnl        (float) — absolute PnL
        pnl_pct    (float) — PnL as a percentage of entry
        r_multiple (float, optional) — reward/risk ratio achieved
    """
    try:
        body = await request.json()
        signal_id = body.get("signal_id")
        outcome = body.get("outcome")
        exit_price = body.get("exit_price", 0)
        pnl = body.get("pnl", 0)
        pnl_pct = body.get("pnl_pct", 0)
        r_multiple = body.get("r_multiple", 0)

        if not signal_id or not outcome:
            raise HTTPException(400, detail="signal_id and outcome are required")
        if outcome not in ("win", "loss", "scratch"):
            raise HTTPException(400, detail="outcome must be 'win', 'loss', or 'scratch'")

        engine = _get_learning_engine()
        engine.tracker.resolve_signal(
            signal_id=signal_id,
            outcome=outcome,
            exit_price=float(exit_price),
            pnl=float(pnl),
            pnl_pct=float(pnl_pct),
            r_multiple=float(r_multiple),
        )
        return {"status": "ok", "signal_id": signal_id, "outcome": outcome}
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(f"Learning feedback error: {exc}")
        raise HTTPException(500, detail=str(exc))


# ═══════════════════════════════════════════════════════════
# Tax Estimation
# ═══════════════════════════════════════════════════════════

def _get_tax_engine():
    from backend.orchestrator.taxes import get_tax_engine
    return get_tax_engine()


@app.get("/api/tax/summary", tags=["Tax"])
async def tax_summary(year: int = Query(default=2026), filing_status: str = Query(default="single")):
    """Realized gains and estimated tax liability for a given year."""
    try:
        engine = _get_tax_engine()
        gains = engine.get_realized_gains(year)
        liability = engine.estimate_tax_liability(year, filing_status)
        return {
            "year": year,
            "realized_gains": gains,
            "liability": liability,
        }
    except Exception as exc:
        logger.error(f"Tax summary error: {exc}")
        raise HTTPException(500, detail=str(exc))


@app.get("/api/tax/lots", tags=["Tax"])
async def tax_lots(
    symbol: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    year: Optional[int] = Query(default=None),
):
    """Get tax lot details with optional filters."""
    try:
        engine = _get_tax_engine()
        lots = engine.get_lots(symbol=symbol, status=status, year=year)
        return {"lots": lots, "count": len(lots)}
    except Exception as exc:
        logger.error(f"Tax lots error: {exc}")
        raise HTTPException(500, detail=str(exc))


@app.get("/api/tax/harvest", tags=["Tax"])
async def tax_harvest_candidates():
    """Tax loss harvesting candidates from open paper positions."""
    try:
        engine = _get_tax_engine()
        # Build positions from open paper positions
        open_positions = [p for p in _paper_positions.values() if p["status"] == "open"]
        positions = [
            {
                "symbol": p["symbol"],
                "quantity": p["quantity"],
                "entry_price": p["entry_price"],
                "side": p.get("side", "long"),
            }
            for p in open_positions
        ]
        # Also include open tax lots
        open_lots = engine.get_lots(status="open")
        for lot in open_lots:
            positions.append({
                "symbol": lot["symbol"],
                "quantity": lot["quantity"],
                "entry_price": lot["entry_price"],
                "side": lot.get("side", "long"),
            })

        # Get current prices from the WebSocket manager
        current_prices: dict[str, float] = {}
        for p in positions:
            sym = p["symbol"].upper()
            if sym not in current_prices:
                # Try to get price from ws_manager
                price_data = ws_manager.last_prices.get(sym)
                if price_data and "price" in price_data:
                    current_prices[sym] = price_data["price"]

        candidates = engine.tax_loss_harvest_candidates(positions, current_prices)
        return {"candidates": candidates, "count": len(candidates)}
    except Exception as exc:
        logger.error(f"Tax harvest error: {exc}")
        raise HTTPException(500, detail=str(exc))


@app.get("/api/tax/wash-sales", tags=["Tax"])
async def tax_wash_sales():
    """Get wash sale warnings."""
    try:
        engine = _get_tax_engine()
        flags = engine.get_all_wash_sale_flags()
        return {"wash_sales": flags, "count": len(flags)}
    except Exception as exc:
        logger.error(f"Tax wash sales error: {exc}")
        raise HTTPException(500, detail=str(exc))


@app.post("/api/tax/record-lot", tags=["Tax"], dependencies=[Depends(require_auth)])
async def tax_record_lot(request: Request):
    """
    Manually record a tax lot.

    Body JSON:
        symbol     (str)   — ticker symbol
        quantity   (float) — number of units
        price      (float) — entry price per unit
        date       (str)   — entry date (ISO format)
        side       (str)   — 'long' or 'short' (default: 'long')
    """
    try:
        body = await request.json()
        symbol = body.get("symbol")
        quantity = body.get("quantity")
        price = body.get("price")
        date = body.get("date")
        side = body.get("side", "long")

        if not all([symbol, quantity, price, date]):
            raise HTTPException(400, detail="symbol, quantity, price, and date are required")

        engine = _get_tax_engine()
        lot_id = engine.record_lot(
            symbol=symbol,
            quantity=float(quantity),
            price=float(price),
            date=date,
            side=side,
        )
        return {"status": "ok", "lot_id": lot_id}
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(f"Tax record lot error: {exc}")
        raise HTTPException(500, detail=str(exc))


# ═══════════════════════════════════════════════════════════
# Autonomous Bot endpoints
# ═══════════════════════════════════════════════════════════

from backend.orchestrator.autobot import autobot


@app.post("/api/bot/start", tags=["Bot"], dependencies=[Depends(_burst_limit), Depends(require_auth)])
async def bot_start(request: Request):
    try:
        body = await request.json()
        symbols = body.get("symbols", ["BTCUSDT", "ETHUSDT"])
        strategies = body.get("strategies", ["momentum", "mean_reversion", "trend_following", "breakout"])
        interval = int(body.get("interval", 60))
        max_concurrent = int(body.get("max_concurrent", 3))
        min_score = body.get("min_score")
        mode = body.get("mode", "paper")
        asset_class = body.get("asset_class", "crypto")
        autobot.start(
            symbols=symbols,
            strategies=strategies,
            interval_seconds=interval,
            max_concurrent=max_concurrent,
            min_score=int(min_score) if min_score is not None else None,
            mode=str(mode),
            asset_class=str(asset_class),
        )
        return {"status": "ok", "message": "Bot started", **autobot.get_status()}
    except Exception as exc:
        logger.error(f"Bot start error: {exc}")
        raise HTTPException(500, detail=str(exc))


@app.post("/api/bot/stop", tags=["Bot"], dependencies=[Depends(_burst_limit), Depends(require_auth)])
async def bot_stop():
    autobot.stop()
    return {"status": "ok", "message": "Bot stopped"}


@app.get("/api/bot/status", tags=["Bot"])
async def bot_status():
    autobot.update_closed_trades()
    return autobot.get_status()


@app.get("/api/bot/performance", tags=["Bot"])
async def bot_performance():
    autobot.update_closed_trades()
    return autobot.get_performance()


@app.get("/api/bot/signals", tags=["Bot"])
async def bot_signals(limit: int = 50):
    return {"signals": autobot.get_signals(limit)}


@app.get("/api/bot/activity", tags=["Bot"])
async def bot_activity(limit: int = 100):
    return {"activity": autobot.get_activity_log(limit)}


@app.get("/api/bot/positions", tags=["Bot"])
async def bot_positions():
    """Live open positions from the paper executor."""
    return {"positions": autobot.get_open_positions()}


@app.get("/api/bot/trades", tags=["Bot"])
async def bot_trades(limit: int = 100):
    """Closed trades from persistent storage."""
    return {"trades": autobot.get_closed_trades(limit)}


@app.post("/api/bot/positions/{symbol}/close", tags=["Bot"], dependencies=[Depends(_burst_limit), Depends(require_auth)])
async def bot_close_position(symbol: str):
    """Force-close an open position at market price."""
    return autobot.close_position(symbol)


@app.post("/api/bot/symbols/{symbol}/kill", tags=["Bot"], dependencies=[Depends(_burst_limit), Depends(require_auth)])
async def bot_kill_symbol(symbol: str, reason: str = "manual"):
    """Manually disable a symbol from new entries. Existing positions still managed."""
    return autobot.kill_symbol(symbol, reason)


@app.post("/api/bot/symbols/{symbol}/reset", tags=["Bot"], dependencies=[Depends(_burst_limit), Depends(require_auth)])
async def bot_reset_symbol(symbol: str):
    """Clear a symbol's kill state — re-enable new entries."""
    return autobot.reset_symbol_kill(symbol)


# ═══════════════════════════════════════════════════════════
# Phase 2 — Multi-Stream Endpoints (18 trade streams)
# ═══════════════════════════════════════════════════════════

_multi_runner = None
_multi_runner_task = None


def _get_multi_runner():
    global _multi_runner
    if _multi_runner is None and _engine is not None:
        from backend.live.runner import MultiStreamRunner
        _multi_runner = MultiStreamRunner(
            mode="paper",
            settings=_engine.settings,
            storage=_engine.storage,
            initial_capital=100_000.0,
        )
    return _multi_runner


@app.get("/api/bot/streams", tags=["Bot"])
async def bot_streams():
    """Phase 2: status of all 18 (symbol × strategy) trade streams."""
    runner = _get_multi_runner()
    if runner is None:
        return {"streams": [], "stream_count": 0, "running": False}
    return runner.get_status()


@app.post("/api/bot/streams/start", tags=["Bot"], dependencies=[Depends(_burst_limit), Depends(require_auth)])
async def bot_streams_start():
    """Start the Phase 2 multi-stream paper bot."""
    global _multi_runner_task
    runner = _get_multi_runner()
    if runner is None:
        raise HTTPException(503, detail="Engine not initialized")
    if runner.state.running:
        return {"status": "already_running", **runner.get_status()}
    _multi_runner_task = asyncio.create_task(runner.run())
    return {"status": "started", "stream_count": len(runner._stream_states)}


@app.post("/api/bot/streams/stop", tags=["Bot"], dependencies=[Depends(_burst_limit), Depends(require_auth)])
async def bot_streams_stop():
    """Stop the Phase 2 multi-stream bot."""
    runner = _get_multi_runner()
    if runner:
        runner.stop()
    return {"status": "stopped"}


@app.get("/api/bot/streams/{symbol}/{strategy}", tags=["Bot"])
async def bot_stream_detail(symbol: str, strategy: str):
    """Get status of a specific (symbol, strategy) stream."""
    runner = _get_multi_runner()
    if runner is None:
        raise HTTPException(503, detail="Engine not initialized")
    key = f"{symbol.upper()}:{strategy.lower()}"
    stream = runner._stream_states.get(key)
    if stream is None:
        raise HTTPException(404, detail=f"Stream {key} not found")
    return {
        "symbol": stream.symbol,
        "strategy": stream.strategy,
        "timeframe": stream.timeframe,
        "enabled": stream.enabled,
        "last_score": stream.last_score,
        "last_regime": stream.last_regime,
        "trades_today": stream.trades_today,
        "last_eval": stream.last_eval.isoformat() if stream.last_eval else None,
    }


# ═══════════════════════════════════════════════════════════
# Market News — Alpaca News API (real-time headlines)
# ═══════════════════════════════════════════════════════════

_SENTIMENT_POS = {
    "rally", "rallies", "surge", "surges", "surging", "gain", "gains", "beats", "beat", "beating",
    "record", "high", "rises", "rise", "rising", "jump", "jumps", "jumping", "strong", "upgrade",
    "upgraded", "buy", "outperform", "outperforming", "growth", "growing", "profit", "profits",
    "profitable", "revenue", "revenues", "bull", "bullish", "soar", "soars", "soaring",
    "boom", "booming", "recover", "recovered", "recovery", "rebound", "rebounding",
    "positive", "exceed", "exceeds", "exceeded", "exceeding", "top", "topped",
    "above", "better", "improve", "improves", "improved", "improving", "improvement",
    "breakthrough", "advance", "advances", "advancing", "accelerate", "expand", "expanding",
    "higher", "upbeat", "opportunity", "raise", "raises", "raised", "boost", "boosts", "boosted",
    "strengthen", "strengthens", "optimism", "optimistic", "solid", "robust",
    "approved", "approval", "approves", "launch", "launches", "launched", "launching",
    "partnership", "acquisition", "acquired", "dividend", "buyback", "repurchase",
    "milestone", "record-breaking", "best", "top-performing", "outpaces", "dominates",
}
_SENTIMENT_NEG = {
    "fall", "falls", "falling", "fell", "drop", "drops", "dropping", "dropped",
    "crash", "crashing", "crashed", "miss", "missed", "misses", "missing",
    "loss", "losses", "losing", "low", "lower", "decline", "declines", "declining", "declined",
    "warn", "warns", "warned", "warning", "cut", "cuts", "cutting", "downgrade", "downgraded",
    "recall", "recalling", "investigation", "investigated", "fine", "fined", "fines",
    "risk", "risks", "risky", "concern", "concerns", "concerning", "fear", "fears",
    "sell", "selling", "sold", "bear", "bearish", "layoff", "layoffs", "layoffs",
    "plunge", "plunges", "plunging", "plunged", "tumble", "tumbles", "tumbling",
    "slump", "slumps", "slumping", "sink", "sinks", "sinking", "sank",
    "down", "downside", "below", "weak", "weakness", "weakening", "weakens",
    "disappoint", "disappoints", "disappointed", "disappointing", "worse", "worsening",
    "slide", "slides", "sliding", "slid", "retreat", "retreating", "retreats",
    "negative", "pressure", "pressured", "pressuring", "headwind", "headwinds",
    "slowdown", "slowing", "contraction", "contracting", "shrink", "shrinking", "shrank",
    "hurt", "hurts", "hurting", "damage", "damages", "damaging", "threat", "threats",
    "uncertainty", "uncertain", "volatile", "volatility", "lawsuit", "lawsuits",
    "charges", "violation", "violations", "penalty", "penalties", "shortfall",
    "issue", "issues", "problem", "problems", "troubled", "trouble", "concerns",
    "halt", "halted", "halting", "suspended", "suspension", "ban", "banned",
    "tariff", "tariffs", "sanction", "sanctions", "inflation",
}


def _score_sentiment(headline: str) -> tuple[str, float]:
    words = set(headline.lower().split())
    pos = len(words & _SENTIMENT_POS)
    neg = len(words & _SENTIMENT_NEG)
    if pos == 0 and neg == 0:
        return "Neutral", 0.0
    score = (pos - neg) / max(pos + neg, 1)
    if score > 0.1:
        return "Bullish", round(min(score * 1.5, 1.0), 2)
    if score < -0.1:
        return "Bearish", round(max(score * 1.5, -1.0), 2)
    return "Neutral", round(score, 2)


def _classify_category(headline: str, symbols: list) -> str:
    h = headline.lower()
    if any(x in h for x in ["earnings", "eps", "revenue", "quarterly", "q1", "q2", "q3", "q4", "beats", "misses"]):
        return "Earnings"
    if any(x in h for x in ["fed", "fomc", "rate", "inflation", "cpi", "pce", "powell", "treasury"]):
        return "Fed/Macro"
    if any(x in h for x in ["acquire", "merger", "deal", "buyout", "takeover", "m&a"]):
        return "M&A"
    if any(x in h for x in ["bitcoin", "crypto", "ethereum", "btc", "eth", "blockchain"]):
        return "Crypto"
    if any(x in h for x in ["sector", "rotation", "etf", "fund", "index"]):
        return "Sector Rotation"
    return "Market News"


@app.get("/api/news", tags=["Markets"])
async def get_market_news(
    symbols: str = Query(default="SPY,QQQ,AAPL,NVDA,TSLA,MSFT,BTC,ETH",
                         description="Comma-separated symbols to filter news"),
    limit: int = Query(default=50, ge=1, le=100),
):
    """Real-time market news from Alpaca (filtered by watchlist symbols)."""
    alpaca_key    = os.getenv("ALPACA_API_KEY", "")
    alpaca_secret = os.getenv("ALPACA_API_SECRET", "")

    if not alpaca_key or not alpaca_secret:
        return {"news": [], "source": "unavailable", "message": "Alpaca API key not configured"}

    try:
        async with httpx.AsyncClient(timeout=10) as client:
            resp = await client.get(
                "https://data.alpaca.markets/v1beta1/news",
                params={
                    "symbols": symbols,
                    "limit": limit,
                    "sort": "desc",
                    # Request truly fresh news — last 24 hours only
                    "start": (datetime.now(timezone.utc) - timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%SZ"),
                },
                headers={
                    "APCA-API-KEY-ID":     alpaca_key,
                    "APCA-API-SECRET-KEY": alpaca_secret,
                },
            )
            resp.raise_for_status()
            data = resp.json()

        articles = []
        for item in data.get("news", []):
            headline = item.get("headline", "")
            syms = item.get("symbols", [])
            sentiment, score = _score_sentiment(headline)
            category = _classify_category(headline, syms)
            articles.append({
                "id":            str(item.get("id", "")),
                "headline":      headline,
                "source":        item.get("source", "").capitalize(),
                "url":           item.get("url", ""),
                "timestamp":     item.get("created_at", ""),
                "tickers":       syms[:5],
                "sentiment":     sentiment,
                "sentimentScore": score,
                "category":      category,
                "breaking":      abs(score) >= 0.7,
                "summary":       item.get("summary", ""),
            })

        return {"news": articles, "source": "alpaca", "count": len(articles)}

    except Exception as exc:
        logger.warning("News fetch failed: {}", exc)
        return {"news": [], "source": "error", "message": str(exc)}


# ═══════════════════════════════════════════════════════════
# Options Intelligence — World-Class Quant Options Analysis
# ═══════════════════════════════════════════════════════════

# ═══════════════════════════════════════════════════════════
# All Tickers — Full Polygon Universe for Search + Screener
# ═══════════════════════════════════════════════════════════

_ticker_cache: list = []
_ticker_cache_ts: float = 0.0


@app.get("/api/tickers/search", tags=["Markets"])
async def search_tickers(
    q: str = Query(description="Search query (ticker or company name)"),
    limit: int = Query(default=20, ge=1, le=100),
    market: str = Query(default="stocks", description="stocks | options | forex | crypto | indices"),
):
    """
    Search ALL tickers across US markets via Polygon.
    Works for any symbol — stocks, options, futures, crypto.
    """
    import time
    global _ticker_cache, _ticker_cache_ts
    polygon_key = os.getenv("POLYGON_API_KEY", "")
    if not polygon_key:
        return {"tickers": [], "error": "Polygon API key not configured"}

    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.get(
                "https://api.polygon.io/v3/reference/tickers",
                params={
                    "search": q,
                    "market": market,
                    "active": "true",
                    "limit": limit,
                    "sort": "ticker",
                    "order": "asc",
                    "apiKey": polygon_key,
                },
            )
            resp.raise_for_status()
            data = resp.json()

        results = [
            {
                "ticker":       r.get("ticker", ""),
                "name":         r.get("name", ""),
                "market":       r.get("market", ""),
                "type":         r.get("type", ""),
                "currency":     r.get("currency_name", "USD"),
                "exchange":     r.get("primary_exchange", ""),
            }
            for r in data.get("results", [])
        ]
        return {"tickers": results, "count": len(results), "query": q}

    except Exception as exc:
        logger.warning("Ticker search failed: {}", exc)
        return {"tickers": [], "error": str(exc)}


@app.get("/api/tickers/universe", tags=["Markets"])
async def get_ticker_universe(
    market: str = Query(default="stocks"),
    limit: int = Query(default=500, ge=10, le=2000),
):
    """
    Get the full active ticker universe from Polygon.
    Returns up to 2000 most active tickers for screener population.
    """
    import time
    global _ticker_cache, _ticker_cache_ts

    cache_age = time.time() - _ticker_cache_ts
    if _ticker_cache and cache_age < 3600:  # Cache for 1 hour
        return {"tickers": _ticker_cache[:limit], "count": len(_ticker_cache), "cached": True}

    polygon_key = os.getenv("POLYGON_API_KEY", "")
    if not polygon_key:
        return {"tickers": [], "error": "Polygon API key not configured"}

    try:
        tickers = []
        url = "https://api.polygon.io/v3/reference/tickers"
        cursor = None

        async with httpx.AsyncClient(timeout=15.0) as client:
            for page in range(10):  # Max 10 pages × 200 = 2000 tickers
                params = {
                    "market": market, "active": "true",
                    "limit": 200, "sort": "ticker", "order": "asc",
                    "apiKey": polygon_key,
                }
                if cursor:
                    params["cursor"] = cursor

                resp = await client.get(url, params=params)
                resp.raise_for_status()
                data = resp.json()

                for r in data.get("results", []):
                    tickers.append({
                        "ticker":   r.get("ticker", ""),
                        "name":     r.get("name", ""),
                        "type":     r.get("type", ""),
                        "exchange": r.get("primary_exchange", ""),
                    })

                if len(tickers) >= limit:
                    break
                cursor = data.get("next_url", "").split("cursor=")[-1] if "next_url" in data else None
                if not cursor:
                    break

        _ticker_cache = tickers
        _ticker_cache_ts = time.time()
        return {"tickers": tickers[:limit], "count": len(tickers), "cached": False}

    except Exception as exc:
        logger.warning("Ticker universe fetch failed: {}", exc)
        return {"tickers": [], "error": str(exc)}


_market_scan_cache: dict = {}
_market_scan_running: bool = False


@app.get("/api/options/market", tags=["Options"], dependencies=[Depends(require_options_access)])
async def options_market_scan(
    n:          int   = Query(default=5, ge=1, le=25),
    type:       Optional[str]  = Query(default=None, description="call or put"),
    min_price:  Optional[float]= Query(default=None),
    max_price:  Optional[float]= Query(default=None),
    min_volume: Optional[int]  = Query(default=None),
    min_oi:     Optional[int]  = Query(default=None),
    exp_range:  Optional[str]  = Query(default=None),
    min_score:  Optional[float]= Query(default=None),
    asset_class: Optional[str] = Query(default=None, description="comma-separated: equity,etf,bond,index"),
):
    """
    Market-wide scan: top N ITM + OTM calls & puts across 60 liquid symbols.
    Results are cached for 10 minutes — first call triggers background refresh.
    """
    global _market_scan_cache, _market_scan_running
    from backend.core.options_engine import get_top_market_picks
    import time

    now = time.time()
    cache_age = now - _market_scan_cache.get("_ts", 0)

    asset_classes = set(asset_class.split(",")) if asset_class else None

    def _apply_server_filters(raw: dict) -> dict:
        """Apply query-param filters server-side to the scan results."""
        def filt(contracts: list) -> list:
            out = []
            for c in contracts:
                if type and c.get("type") != type:
                    continue
                mid = c.get("mid", 0) or 0
                if min_price is not None and mid < min_price:
                    continue
                if max_price is not None and mid > max_price:
                    continue
                vol = c.get("volume", 0) or 0
                if min_volume is not None and vol < min_volume:
                    continue
                oi = c.get("open_interest", 0) or 0
                if min_oi is not None and oi < min_oi:
                    continue
                dte = c.get("dte", 0) or 0
                if exp_range == "thisweek" and dte > 7:
                    continue
                if exp_range == "thismonth" and dte > 30:
                    continue
                if exp_range == "30-60" and not (30 <= dte <= 60):
                    continue
                if exp_range == "60-90" and not (60 <= dte <= 90):
                    continue
                if exp_range == "leaps" and dte < 365:
                    continue
                if min_score is not None and (c.get("score", 0) or 0) < min_score:
                    continue
                if asset_classes is not None and c.get("asset_class", "equity") not in asset_classes:
                    continue
                out.append(c)
            return out[:n]

        filtered = dict(raw)
        for key in ("itm_calls", "otm_calls", "itm_puts", "otm_puts"):
            if key in filtered and isinstance(filtered[key], list):
                filtered[key] = filt(filtered[key])
        return filtered

    # Return cached result if fresh (< 10 min)
    if _market_scan_cache and cache_age < 600 and not _market_scan_cache.get("error"):
        result = {k: v for k, v in _market_scan_cache.items() if k != "_ts"}
        result = _apply_server_filters(result)
        result["cached"] = True
        result["cache_age_sec"] = int(cache_age)
        return result

    # If a scan is already running, return last cached result (or wait briefly)
    if _market_scan_running:
        if _market_scan_cache:
            result = {k: v for k, v in _market_scan_cache.items() if k != "_ts"}
            result = _apply_server_filters(result)
            result["scanning"] = True
            return result
        # No cache yet — wait for first scan
        try:
            result = await asyncio.wait_for(get_top_market_picks(n_per_bucket=n), timeout=90.0)
            result["_ts"] = time.time()
            _market_scan_cache = result
            out = {k: v for k, v in result.items() if k != "_ts"}
            return _apply_server_filters(out)
        except asyncio.TimeoutError:
            return {"itm_calls": [], "otm_calls": [], "itm_puts": [], "otm_puts": [],
                    "error": "Scan timed out — try again in 30s"}

    # Launch fresh scan
    _market_scan_running = True
    try:
        result = await asyncio.wait_for(get_top_market_picks(n_per_bucket=n), timeout=90.0)
        result["_ts"] = time.time()
        _market_scan_cache = result
        _market_scan_running = False
        out = {k: v for k, v in result.items() if k != "_ts"}
        return _apply_server_filters(out)
    except asyncio.TimeoutError:
        _market_scan_running = False
        if _market_scan_cache:
            result = {k: v for k, v in _market_scan_cache.items() if k != "_ts"}
            result["error"] = "Refresh timed out — showing last cached results"
            return _apply_server_filters(result)
        return {"itm_calls": [], "otm_calls": [], "itm_puts": [], "otm_puts": [],
                "error": "Scan timed out — try again in 30s"}
    except Exception as exc:
        _market_scan_running = False
        logger.warning("Options market scan failed: {}", exc)
        return {"itm_calls": [], "otm_calls": [], "itm_puts": [], "otm_puts": [], "error": str(exc)}


@app.get("/api/options/analyze/{symbol}", tags=["Options"], dependencies=[Depends(require_options_access)])
async def options_analyze_symbol(
    symbol:     str,
    bullish:    bool            = Query(default=True),
    type:       Optional[str]   = Query(default=None, description="call or put"),
    min_price:  Optional[float] = Query(default=None),
    max_price:  Optional[float] = Query(default=None),
    exp_range:  Optional[str]   = Query(default=None),
    min_volume: Optional[int]   = Query(default=None),
    min_oi:     Optional[int]   = Query(default=None),
    min_score:  Optional[float] = Query(default=None),
):
    """
    Deep analysis for any ticker with optional filter params.
    Returns best ITM/OTM calls & puts matching the user's active filters.
    Works with ANY publicly-traded symbol.
    """
    from backend.core.options_engine import analyze_symbol

    def _apply_filters(contracts: list) -> list:
        out = []
        for c in contracts:
            if type and c.get("type") != type: continue
            mid = c.get("mid", 0) or 0
            if min_price is not None and mid < min_price: continue
            if max_price is not None and mid > max_price: continue
            vol = c.get("volume", 0) or 0
            if min_volume is not None and vol < min_volume: continue
            oi = c.get("open_interest", 0) or 0
            if min_oi is not None and oi < min_oi: continue
            dte = c.get("dte", 0) or 0
            if exp_range == "thisweek"  and dte > 7:  continue
            if exp_range == "thismonth" and dte > 30: continue
            if exp_range == "30-60"     and not (30 <= dte <= 60): continue
            if exp_range == "60-90"     and not (60 <= dte <= 90): continue
            if exp_range == "leaps"     and dte < 365: continue
            if min_score is not None and (c.get("score", 0) or 0) < min_score: continue
            out.append(c)
        return out

    try:
        result = await asyncio.wait_for(
            analyze_symbol(symbol.upper(), signal_bullish=bullish),
            timeout=20.0
        )
        # Apply filters if any were passed
        if any(v is not None for v in [type, min_price, max_price, exp_range, min_volume, min_oi, min_score]):
            for key in ("itm_calls", "otm_calls", "itm_puts", "otm_puts"):
                if key in result and isinstance(result[key], list):
                    result[key] = _apply_filters(result[key])
        return result
    except asyncio.TimeoutError:
        return {"symbol": symbol, "error": "Timeout fetching options chain"}
    except Exception as exc:
        return {"symbol": symbol, "error": str(exc)}


@app.get("/api/options/expiration/{symbol}", tags=["Options"], dependencies=[Depends(require_options_access)])
async def options_by_expiration(
    symbol: str,
    date: str = Query(description="Expiration date YYYY-MM-DD"),
    bullish: bool = Query(default=True),
):
    """
    Best options plays for a specific expiration date on any symbol.
    Returns top picks + overall best single trade for that expiration.
    """
    from backend.core.options_engine import analyze_expiration
    try:
        result = await asyncio.wait_for(
            analyze_expiration(symbol.upper(), date, signal_bullish=bullish),
            timeout=15.0
        )
        return result
    except asyncio.TimeoutError:
        return {"symbol": symbol, "expiration": date, "error": "Timeout"}
    except Exception as exc:
        return {"symbol": symbol, "expiration": date, "error": str(exc)}


@app.get("/api/options/best-expiration/{symbol}", tags=["Options"], dependencies=[Depends(require_options_access)])
async def options_best_expiration(
    symbol: str,
    bullish: bool = Query(default=True),
):
    """
    Find the optimal expiration date for any symbol.
    Scores each available expiration by contract quality + DTE timing.
    Returns best expiration + top call & put for that date.
    """
    from backend.core.options_engine import get_best_expiration
    try:
        result = await asyncio.wait_for(
            get_best_expiration(symbol.upper(), signal_bullish=bullish),
            timeout=30.0
        )
        return result
    except asyncio.TimeoutError:
        return {"symbol": symbol, "error": "Timeout finding best expiration"}
    except Exception as exc:
        return {"symbol": symbol, "error": str(exc)}


# ═══════════════════════════════════════════════════════════
# Options Recommender (legacy)
# ═══════════════════════════════════════════════════════════

@app.get("/api/options/recommendations", tags=["Options"], dependencies=[Depends(_expensive_limit)])
async def options_recommendations(
    symbols: str = "SPY,QQQ,AAPL,NVDA,TSLA,MSFT,META",
    weeks: int = 3,
):
    """Top picks per (symbol, expiration) plus a single overall best trade.

    Returns, for each (symbol × expiration):
      * top_itm_calls — 2 best in-the-money calls (bullish, conviction)
      * top_otm_calls — 2 best out-of-the-money calls (bullish, leveraged)
      * top_itm_puts  — 2 best in-the-money puts  (bearish, conviction)
      * top_otm_puts  — 2 best out-of-the-money puts (bearish, leveraged)

    Plus the single highest-composite-score contract across the whole
    universe as overall_best_trade.

    Composite score (0-100):
      30% probability of profit, 25% liquidity, 20% spread tightness,
      15% greek fit (delta in target band), 10% IV value vs realised vol.
    """
    from backend.core.options_recommender import recommend_universe

    syms = [s.strip().upper() for s in symbols.split(",") if s.strip()]
    weeks_ahead = list(range(max(1, min(weeks, 6))))

    # Pull live underlying prices + recent returns for IV estimation.
    if _engine is None:
        raise HTTPException(503, "Engine not initialised")

    universe: list[tuple[str, float, list[float]]] = []
    for sym in syms:
        try:
            quote = await _engine.equities_feed.get_quote(sym)
            spot = float(quote.get("price") or 0) if quote else 0.0
        except Exception as exc:
            logger.debug(f"options spot lookup failed for {sym}: {exc}")
            spot = 0.0
        if spot <= 0:
            continue

        # 5m returns for realised vol estimate
        try:
            from datetime import date as _date, timedelta as _td
            today = _date.today()
            df = await _engine.equities_feed.get_ohlcv(
                sym, "5min",
                (today - _td(days=2)).isoformat(),
                today.isoformat(),
            )
            closes = df["close"].astype(float)
            returns = closes.pct_change().dropna().tail(50).tolist()
        except Exception:
            returns = []

        universe.append((sym, spot, returns))

    if not universe:
        return {"error": "no underlying prices available", "by_symbol": []}

    return recommend_universe(
        universe,
        expiries_weeks_ahead=weeks_ahead,
        top_n=2,
    )


# ═══════════════════════════════════════════════════════════
# Real Estate Portfolio endpoints
# ═══════════════════════════════════════════════════════════

_re_engine = None


def _get_re_engine():
    global _re_engine
    if _re_engine is None:
        from backend.orchestrator.realestate import RealEstateEngine
        _re_engine = RealEstateEngine()
    return _re_engine


@app.get("/api/realestate/portfolio", tags=["RealEstate"])
async def re_portfolio():
    engine = _get_re_engine()
    return engine.get_portfolio_summary()


@app.get("/api/realestate/property/{property_id}", tags=["RealEstate"])
async def re_property_detail(property_id: str):
    engine = _get_re_engine()
    prop = engine.get_property(property_id)
    if not prop:
        raise HTTPException(404, detail="Property not found")
    metrics = engine.calculate_metrics(property_id)
    return {**prop, "metrics": metrics}


@app.post("/api/realestate/property", tags=["RealEstate"], dependencies=[Depends(require_auth)])
async def re_add_property(request: Request):
    try:
        body = await request.json()
        engine = _get_re_engine()
        prop = engine.add_property(**body)
        return {"status": "ok", "property": prop}
    except Exception as exc:
        logger.error(f"Real estate add error: {exc}")
        raise HTTPException(500, detail=str(exc))


_RE_PROPERTY_COLUMNS = {
    "address", "city", "state", "zip", "type", "purchase_price", "purchase_date",
    "current_value", "monthly_rent", "monthly_expenses", "mortgage_balance",
    "mortgage_rate", "mortgage_payment", "sqft", "bedrooms", "bathrooms",
    "notes", "status",
}


@app.put("/api/realestate/property/{property_id}", tags=["RealEstate"], dependencies=[Depends(require_auth)])
async def re_update_property(property_id: str, request: Request):
    try:
        body = await request.json()
        engine = _get_re_engine()
        with engine._conn() as conn:
            # Whitelist column names against the known schema — body keys are
            # caller-controlled and were previously interpolated directly into
            # the SQL identifier list (column-name injection via crafted JSON keys).
            cols = [k for k in body.keys() if k in _RE_PROPERTY_COLUMNS]
            if not cols:
                return {"status": "ok"}
            set_clause = ", ".join(f"{c} = ?" for c in cols)
            vals = [body[c] for c in cols]
            conn.execute(f"UPDATE properties SET {set_clause} WHERE id = ?", vals + [property_id])
        return {"status": "ok"}
    except Exception as exc:
        logger.error(f"Real estate update error: {exc}")
        raise HTTPException(500, detail=str(exc))


@app.post("/api/realestate/property/{property_id}/transaction", tags=["RealEstate"], dependencies=[Depends(require_auth)])
async def re_add_transaction(property_id: str, request: Request):
    try:
        body = await request.json()
        engine = _get_re_engine()
        txn = engine.record_transaction(
            property_id=property_id,
            txn_type=body.get("type", "expense"),
            amount=float(body.get("amount", 0)),
            date=body.get("date", datetime.now(timezone.utc).strftime("%Y-%m-%d")),
            description=body.get("description", ""),
        )
        return {"status": "ok", "transaction": txn}
    except Exception as exc:
        logger.error(f"Real estate transaction error: {exc}")
        raise HTTPException(500, detail=str(exc))


@app.get("/api/realestate/property/{property_id}/cashflow", tags=["RealEstate"])
async def re_cashflow(property_id: str, months: int = 12):
    engine = _get_re_engine()
    return engine.get_cashflow_report(property_id, months)


@app.post("/api/realestate/seed", tags=["RealEstate"], dependencies=[Depends(require_auth)])
async def re_seed():
    engine = _get_re_engine()
    props = engine.seed_demo_properties()
    return {"status": "ok", "properties": props, "count": len(props)}


# ═══════════════════════════════════════════════════════════
# SIGNAL BACKTEST / FORWARD TRACKER
# ═══════════════════════════════════════════════════════════

@app.get("/api/backtest/options/report", tags=["Backtest"])
async def backtest_options_report():
    """
    Full performance report for logged options signals.
    Shows win rate, avg P&L, score-bucket breakdown, and open signals.
    """
    try:
        from backend.backtest.options_backtester import get_backtest_report
        return get_backtest_report()
    except Exception as exc:
        logger.error("Backtest report error: {}", exc)
        raise HTTPException(500, detail=str(exc))


@app.post("/api/backtest/options/log", tags=["Backtest"])
async def backtest_options_log(request: Request):
    """
    Log current scanner output for a list of symbols as forward-tracking signals.
    Body: {"symbols": ["AAPL", "TSLA", ...]}
    """
    try:
        from backend.backtest.options_backtester import run_forward_log
        body = await request.json()
        symbols = body.get("symbols", [])
        if not symbols:
            raise HTTPException(400, detail="symbols list required")
        result = run_forward_log(symbols, source="forward")
        return result
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Forward log error: {}", exc)
        raise HTTPException(500, detail=str(exc))


@app.post("/api/backtest/options/resolve", tags=["Backtest"])
async def backtest_options_resolve():
    """
    Check all expired open signals and record their outcomes.
    Requires POLYGON_API_KEY for historical options prices.
    """
    try:
        from backend.backtest.options_backtester import resolve_open_signals
        resolved = resolve_open_signals()
        return {"resolved": len(resolved), "outcomes": resolved}
    except Exception as exc:
        logger.error("Resolve error: {}", exc)
        raise HTTPException(500, detail=str(exc))


@app.post("/api/backtest/options/log-recommendation", tags=["Backtest"])
async def backtest_log_single(request: Request):
    """
    Log a single options recommendation to the signal log.
    Used by the frontend to log recommendations the user views.
    Body: the recommendation object from the scanner.
    """
    try:
        from backend.data.signal_logger import log_recommendation
        rec = await request.json()
        row_id = log_recommendation(rec, source="manual")
        return {"status": "logged", "id": row_id}
    except Exception as exc:
        logger.error("Log single error: {}", exc)
        raise HTTPException(500, detail=str(exc))
