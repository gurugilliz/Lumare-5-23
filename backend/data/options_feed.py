"""
options_feed.py — Polygon.io options data feed.

Real options data only. Unlike the other feeds in this package, this module
deliberately has NO mock fallback: if Polygon can't be reached or the account
isn't entitled to options data, calls raise OptionsDataUnavailable so the
system fails loudly instead of silently fabricating a chain. That is a product
requirement — the options backtest must be backed by verifiable real prices.

Endpoints used (all require a Polygon *Options* subscription, not just Stocks):
  - GET /v3/snapshot/options/{underlying}          full chain snapshot w/ greeks,
                                                    IV, OI, day bar, last quote
  - GET /v3/snapshot/options/{underlying}/{ticker}  single contract snapshot
  - GET /v2/aggs/ticker/{optionTicker}/prev         prior-day close (P&L marks)
  - GET /v2/aggs/ticker/{optionTicker}/range/...    daily history for a contract
"""
from __future__ import annotations

import asyncio
import os
import time
from datetime import date, datetime, timezone
from typing import Any, Optional

import httpx
from loguru import logger

BASE_URL = "https://api.polygon.io"


class OptionsDataUnavailable(Exception):
    """Raised when real options data cannot be obtained. Never silently mocked."""


# ---------------------------------------------------------------------------
# Shared utilities (mirrors equities_feed so behaviour is consistent)
# ---------------------------------------------------------------------------

class _TTLCache:
    def __init__(self, default_ttl: int = 60):
        self._store: dict[str, tuple[float, Any]] = {}
        self._default_ttl = default_ttl

    def get(self, key: str) -> Any | None:
        entry = self._store.get(key)
        if entry is None:
            return None
        expires, value = entry
        if time.monotonic() > expires:
            del self._store[key]
            return None
        return value

    def set(self, key: str, value: Any, ttl: int | None = None) -> None:
        self._store[key] = (time.monotonic() + (ttl or self._default_ttl), value)


class _RateLimiter:
    def __init__(self, max_calls: int = 5, period: float = 1.0):
        self._max = max_calls
        self._period = period
        self._tokens = float(max_calls)
        self._last = time.monotonic()
        self._lock = asyncio.Lock()

    async def acquire(self) -> None:
        async with self._lock:
            now = time.monotonic()
            elapsed = now - self._last
            self._tokens = min(self._max, self._tokens + elapsed * (self._max / self._period))
            self._last = now
            if self._tokens < 1.0:
                wait = (1.0 - self._tokens) * (self._period / self._max)
                await asyncio.sleep(wait)
                self._tokens = 0.0
            else:
                self._tokens -= 1.0


# ---------------------------------------------------------------------------
# OCC option ticker helpers
# ---------------------------------------------------------------------------

def build_option_ticker(underlying: str, expiry: str, opt_type: str, strike: float) -> str:
    """
    Build a Polygon/OCC option ticker.

    NVDA 2025-07-17 Call $220  ->  O:NVDA250717C00220000

    expiry   : 'YYYY-MM-DD'
    opt_type : 'call'/'put' (or 'C'/'P')
    strike   : dollar strike (e.g. 220 or 217.5)
    """
    d = datetime.strptime(expiry, "%Y-%m-%d").date()
    yymmdd = d.strftime("%y%m%d")
    cp = "C" if opt_type.upper().startswith("C") else "P"
    strike_int = int(round(strike * 1000))
    return f"O:{underlying.upper()}{yymmdd}{cp}{strike_int:08d}"


def parse_option_ticker(ticker: str) -> dict:
    """Inverse of build_option_ticker. Returns underlying/expiry/type/strike."""
    body = ticker[2:] if ticker.startswith("O:") else ticker
    # strike = last 8 digits, type = char before that, date = 6 digits before type
    strike = int(body[-8:]) / 1000.0
    cp = body[-9]
    yymmdd = body[-15:-9]
    underlying = body[:-15]
    d = datetime.strptime(yymmdd, "%y%m%d").date()
    return {
        "underlying": underlying,
        "expiry": d.isoformat(),
        "option_type": "call" if cp == "C" else "put",
        "strike": strike,
    }


# ---------------------------------------------------------------------------
# Feed
# ---------------------------------------------------------------------------

class OptionsFeed:
    """
    Polygon.io options data feed. Real data only — raises on failure.
    """

    def __init__(self, api_key: str | None = None, max_retries: int = 3, cache_ttl: int = 60):
        self.api_key = api_key or os.getenv("POLYGON_API_KEY", "")
        self.max_retries = max_retries
        self._cache = _TTLCache(default_ttl=cache_ttl)
        self._limiter = _RateLimiter(max_calls=5, period=1.0)
        self._client: httpx.AsyncClient | None = None

    @property
    def configured(self) -> bool:
        return bool(self.api_key)

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(
                base_url=BASE_URL,
                timeout=httpx.Timeout(25.0, connect=6.0),
                limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
            )
        return self._client

    async def _request(
        self,
        path: str,
        params: dict | None = None,
        cache_key: str | None = None,
        cache_ttl: int | None = None,
    ) -> Any:
        if not self.api_key:
            raise OptionsDataUnavailable(
                "POLYGON_API_KEY is not set — cannot fetch real options data."
            )
        if cache_key:
            cached = self._cache.get(cache_key)
            if cached is not None:
                return cached

        await self._limiter.acquire()
        client = await self._get_client()
        params = dict(params or {})
        params["apiKey"] = self.api_key

        last_exc: Exception | None = None
        for attempt in range(1, self.max_retries + 1):
            try:
                resp = await client.get(path, params=params)

                if resp.status_code == 429:
                    wait = float(resp.headers.get("Retry-After", 12))
                    logger.warning("Polygon options 429 — waiting {}s ({}/{})", wait, attempt, self.max_retries)
                    await asyncio.sleep(wait)
                    continue

                if resp.status_code in (401, 403):
                    # Entitlement / auth problem — do NOT retry, surface clearly.
                    raise OptionsDataUnavailable(
                        f"Polygon returned {resp.status_code} for {path}. "
                        "Your API key likely lacks an Options subscription "
                        "(Stocks plans do not include options data)."
                    )

                resp.raise_for_status()
                data = resp.json()
                if cache_key:
                    self._cache.set(cache_key, data, cache_ttl)
                return data

            except OptionsDataUnavailable:
                raise
            except (httpx.HTTPStatusError, httpx.TransportError, httpx.TimeoutException) as exc:
                last_exc = exc
                backoff = min(2 ** attempt, 15)
                logger.warning("Polygon options request {} failed ({}/{}): {} — retry in {}s",
                               path, attempt, self.max_retries, exc, backoff)
                await asyncio.sleep(backoff)

        raise OptionsDataUnavailable(f"Polygon options request failed: {path} ({last_exc})")

    # ------------------------------------------------------------------
    # Chain snapshot
    # ------------------------------------------------------------------

    async def get_chain_snapshot(
        self,
        underlying: str,
        contract_type: Optional[str] = None,      # 'call' / 'put' / None
        expiration_date: Optional[str] = None,    # exact 'YYYY-MM-DD'
        expiry_gte: Optional[str] = None,
        expiry_lte: Optional[str] = None,
        strike_gte: Optional[float] = None,
        strike_lte: Optional[float] = None,
        max_contracts: int = 250,
    ) -> list[dict]:
        """
        Fetch a live options chain snapshot from Polygon and normalise each
        contract into a flat dict. Real data only.
        """
        params: dict[str, Any] = {"limit": min(max_contracts, 250)}
        if contract_type:
            params["contract_type"] = contract_type
        if expiration_date:
            params["expiration_date"] = expiration_date
        if expiry_gte:
            params["expiration_date.gte"] = expiry_gte
        if expiry_lte:
            params["expiration_date.lte"] = expiry_lte
        if strike_gte is not None:
            params["strike_price.gte"] = strike_gte
        if strike_lte is not None:
            params["strike_price.lte"] = strike_lte

        cache_key = f"chain:{underlying}:{contract_type}:{expiration_date}:{expiry_gte}:{strike_gte}:{strike_lte}"
        data = await self._request(
            f"/v3/snapshot/options/{underlying.upper()}",
            params=params,
            cache_key=cache_key,
            cache_ttl=30,
        )
        results = data.get("results") or []
        normalised = [self._normalise_contract(r) for r in results]
        # Keep only rows that parsed cleanly
        return [n for n in normalised if n is not None][:max_contracts]

    @staticmethod
    def _normalise_contract(r: dict) -> dict | None:
        try:
            details = r.get("details", {}) or {}
            greeks = r.get("greeks", {}) or {}
            day = r.get("day", {}) or {}
            quote = r.get("last_quote", {}) or {}
            trade = r.get("last_trade", {}) or {}
            under = r.get("underlying_asset", {}) or {}

            bid = quote.get("bid")
            ask = quote.get("ask")
            mid = quote.get("midpoint")
            if mid is None and bid is not None and ask is not None:
                mid = (bid + ask) / 2.0
            if mid is None:
                mid = trade.get("price") or day.get("close")

            return {
                "ticker": details.get("ticker"),
                "underlying": under.get("ticker"),
                "underlying_price": under.get("price"),
                "option_type": details.get("contract_type"),     # 'call'/'put'
                "strike": details.get("strike_price"),
                "expiry": details.get("expiration_date"),
                "bid": bid,
                "ask": ask,
                "mid": round(mid, 4) if mid is not None else None,
                "last": trade.get("price"),
                "iv": r.get("implied_volatility"),
                "delta": greeks.get("delta"),
                "gamma": greeks.get("gamma"),
                "theta": greeks.get("theta"),
                "vega": greeks.get("vega"),
                "volume": day.get("volume"),
                "open_interest": r.get("open_interest"),
                "break_even_price": r.get("break_even_price"),
                "day_close": day.get("close"),
                "day_change_pct": day.get("change_percent"),
            }
        except Exception as exc:
            logger.debug("Failed to normalise options contract: {}", exc)
            return None

    # ------------------------------------------------------------------
    # Single-contract pricing (used by the daily P&L resolver)
    # ------------------------------------------------------------------

    async def get_contract_snapshot(self, underlying: str, option_ticker: str) -> dict | None:
        """Live snapshot for one contract. Returns normalised dict or None."""
        cache_key = f"contract:{option_ticker}"
        data = await self._request(
            f"/v3/snapshot/options/{underlying.upper()}/{option_ticker}",
            cache_key=cache_key,
            cache_ttl=30,
        )
        res = data.get("results")
        if not res:
            return None
        return self._normalise_contract(res)

    async def get_contract_prev_close(self, option_ticker: str) -> float | None:
        """
        Prior-day close for a contract (the daily mark used for P&L).
        Returns the close price, or None if no bar exists yet.
        """
        cache_key = f"prevclose:{option_ticker}:{date.today().isoformat()}"
        data = await self._request(
            f"/v2/aggs/ticker/{option_ticker}/prev",
            params={"adjusted": "true"},
            cache_key=cache_key,
            cache_ttl=3600,
        )
        results = data.get("results") or []
        if not results:
            return None
        return float(results[0].get("c"))

    async def get_underlying_close_on(self, underlying: str, day: str) -> float | None:
        """
        Closing price of the underlying on a specific date 'YYYY-MM-DD'.
        Used to settle picks at expiry from real data.
        """
        cache_key = f"under_close:{underlying}:{day}"
        data = await self._request(
            f"/v1/open-close/{underlying.upper()}/{day}",
            params={"adjusted": "true"},
            cache_key=cache_key,
            cache_ttl=86400,
        )
        c = data.get("close")
        return float(c) if c is not None else None

    async def aclose(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()
