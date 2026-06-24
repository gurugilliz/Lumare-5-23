"""
cot_feed.py - CFTC Commitment of Traders (COT) positioning data connector.

Provides weekly futures positioning by trader category (speculators vs.
commercial hedgers) for the platform's tradable futures contracts, sourced
from the CFTC's public Socrata Open Data API — free government data, no API
key required. Includes caching, rate limiting, retries, SQLite persistence,
and mock fallback (mirrors congressional_feed.py / crypto_feed.py conventions).

CFTC publishes two relevant weekly reports, which classify traders differently:
  - "Traders in Financial Futures" (TFF): equity index, rates, FX contracts.
    Speculator proxy = Leveraged Funds; hedger proxy = Dealer/Intermediary.
  - "Disaggregated" report: physical-commodity contracts (metals, energy).
    Speculator proxy = Managed Money; hedger proxy = Producer/Merchant.
Each contract is routed to the report that actually covers it (see
COT_CONTRACTS) and the category labels returned reflect that report's own
terminology — never relabelled to make the two reports look uniform.
"""

from __future__ import annotations

import asyncio
import os
import sqlite3
import time
import threading
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from enum import Enum
from pathlib import Path
from typing import Any, Optional

import httpx
import numpy as np
from loguru import logger

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

BASE_URL = "https://publicreporting.cftc.gov/resource"

# Socrata dataset ids (confirmed live against publicreporting.cftc.gov):
#   gpe5-46if = "TFF - Futures Only" (Traders in Financial Futures)
#   72hh-3qpy = "Disaggregated - Futures Only"
_TFF_DATASET = "gpe5-46if"
_DISAGG_DATASET = "72hh-3qpy"


class COTCategorySet(str, Enum):
    """Which weekly report (and therefore which trader-category labels) a contract uses."""
    TFF = "tff"
    DISAGGREGATED = "disaggregated"


@dataclass(frozen=True)
class COTContractRef:
    dataset: str
    contract_code: str   # cftc_contract_market_code, exact match against the live dataset
    contract_name: str   # display name (CFTC market_and_exchange_names, shortened)
    category_set: COTCategorySet


# Routing table: tradable-symbol -> CFTC report + contract code.
# Codes were looked up live against the CFTC Socrata datasets above (not guessed)
# so `$where=cftc_contract_market_code = '...'` matches real rows.
COT_CONTRACTS: dict[str, COTContractRef] = {
    "ES":  COTContractRef(_TFF_DATASET,    "13874A", "E-mini S&P 500 (CME)",        COTCategorySet.TFF),
    "NQ":  COTContractRef(_TFF_DATASET,    "20974+", "Nasdaq-100 Consolidated (CME)", COTCategorySet.TFF),
    "YM":  COTContractRef(_TFF_DATASET,    "124603", "DJIA x $5 (CBOT)",            COTCategorySet.TFF),
    "RTY": COTContractRef(_TFF_DATASET,    "239742", "Russell E-mini (CME)",        COTCategorySet.TFF),
    "ZB":  COTContractRef(_TFF_DATASET,    "020601", "U.S. Treasury Bond (CBOT)",   COTCategorySet.TFF),
    "ZN":  COTContractRef(_TFF_DATASET,    "043602", "UST 10-Year Note (CBOT)",     COTCategorySet.TFF),
    "6E":  COTContractRef(_TFF_DATASET,    "099741", "Euro FX (CME)",               COTCategorySet.TFF),
    "CL":  COTContractRef(_DISAGG_DATASET, "067651", "Crude Oil, Light Sweet (NYMEX)", COTCategorySet.DISAGGREGATED),
    "GC":  COTContractRef(_DISAGG_DATASET, "088691", "Gold (COMEX)",                COTCategorySet.DISAGGREGATED),
    "SI":  COTContractRef(_DISAGG_DATASET, "084691", "Silver (COMEX)",              COTCategorySet.DISAGGREGATED),
}

REPORT_COLUMNS = [
    "symbol", "report_date", "contract_name",
    "open_interest", "change_in_open_interest",
    "spec_label", "spec_long", "spec_short",
    "comm_label", "comm_long", "comm_short",
    "pct_oi_spec_long", "pct_oi_spec_short",
]

_COT_SCHEMA = """
CREATE TABLE IF NOT EXISTS cot_reports (
    symbol                  TEXT    NOT NULL,
    report_date             TEXT    NOT NULL,
    contract_name           TEXT    NOT NULL,
    open_interest           INTEGER,
    change_in_open_interest INTEGER,
    spec_label              TEXT    NOT NULL,
    spec_long               INTEGER,
    spec_short              INTEGER,
    comm_label              TEXT    NOT NULL,
    comm_long               INTEGER,
    comm_short              INTEGER,
    pct_oi_spec_long        REAL,
    pct_oi_spec_short       REAL,
    fetched_at              TEXT    NOT NULL,
    PRIMARY KEY (symbol, report_date)
);
CREATE INDEX IF NOT EXISTS idx_cot_symbol ON cot_reports(symbol);
"""


# ---------------------------------------------------------------------------
# Shared utilities (TTL cache + token-bucket rate limiter — same shape as
# the other feed adapters; duplicated rather than shared per repo convention)
# ---------------------------------------------------------------------------

class TTLCache:
    def __init__(self, default_ttl: int = 3600):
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

    def clear(self) -> None:
        self._store.clear()


class RateLimiter:
    def __init__(self, max_calls: int = 2, period: float = 1.0):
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
# SQLite cache layer
# ---------------------------------------------------------------------------

class _COTDBCache:
    """Thread-safe SQLite cache for normalized weekly COT reports."""

    def __init__(self, db_path: str):
        self._db_path = db_path
        self._local = threading.local()
        Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _conn(self) -> sqlite3.Connection:
        if not hasattr(self._local, "conn") or self._local.conn is None:
            self._local.conn = sqlite3.connect(self._db_path, timeout=10)
            self._local.conn.row_factory = sqlite3.Row
            self._local.conn.execute("PRAGMA journal_mode=WAL")
            self._local.conn.execute("PRAGMA busy_timeout=5000")
        return self._local.conn

    def _init_schema(self) -> None:
        conn = self._conn()
        conn.executescript(_COT_SCHEMA)
        conn.commit()

    def get_cached(self, symbol: str, weeks: int, max_age_seconds: int = 6 * 3600) -> list[dict] | None:
        """Return cached weekly reports (most recent first) if fresh enough, else None."""
        conn = self._conn()
        cutoff = (datetime.now(timezone.utc) - timedelta(seconds=max_age_seconds)).isoformat()
        row = conn.execute(
            "SELECT MAX(fetched_at) as latest FROM cot_reports WHERE symbol = ?", (symbol,),
        ).fetchone()
        if row is None or row["latest"] is None or row["latest"] < cutoff:
            return None

        rows = conn.execute(
            "SELECT * FROM cot_reports WHERE symbol = ? ORDER BY report_date DESC LIMIT ?",
            (symbol, weeks),
        ).fetchall()
        if not rows:
            return None
        return [{k: r[k] for k in REPORT_COLUMNS} for r in rows]

    def store(self, symbol: str, reports: list[dict]) -> None:
        if not reports:
            return
        conn = self._conn()
        now = datetime.now(timezone.utc).isoformat()
        rows = [
            (
                r["symbol"], r["report_date"], r["contract_name"],
                r["open_interest"], r["change_in_open_interest"],
                r["spec_label"], r["spec_long"], r["spec_short"],
                r["comm_label"], r["comm_long"], r["comm_short"],
                r["pct_oi_spec_long"], r["pct_oi_spec_short"],
                now,
            )
            for r in reports
        ]
        conn.executemany(
            "INSERT OR REPLACE INTO cot_reports "
            "(symbol, report_date, contract_name, open_interest, change_in_open_interest, "
            " spec_label, spec_long, spec_short, comm_label, comm_long, comm_short, "
            " pct_oi_spec_long, pct_oi_spec_short, fetched_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            rows,
        )
        conn.commit()
        logger.debug("Cached {} COT reports for {} in SQLite", len(rows), symbol)


# ---------------------------------------------------------------------------
# Normalization
# ---------------------------------------------------------------------------

def _to_int(value: Any) -> Optional[int]:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return None


def _to_float(value: Any) -> Optional[float]:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _normalize_row(symbol: str, ref: COTContractRef, row: dict) -> dict:
    """Map a raw Socrata row into REPORT_COLUMNS, preserving each report's own
    trader-category terminology (never relabelled to force a false equivalence
    between the TFF and Disaggregated category sets)."""
    if ref.category_set == COTCategorySet.TFF:
        spec_label, comm_label = "Leveraged Funds", "Dealer / Intermediary"
        spec_long, spec_short = _to_int(row.get("lev_money_positions_long")), _to_int(row.get("lev_money_positions_short"))
        comm_long, comm_short = _to_int(row.get("dealer_positions_long_all")), _to_int(row.get("dealer_positions_short_all"))
        pct_long, pct_short = _to_float(row.get("pct_of_oi_lev_money_long")), _to_float(row.get("pct_of_oi_lev_money_short"))
    else:
        spec_label, comm_label = "Managed Money", "Producer / Merchant"
        spec_long, spec_short = _to_int(row.get("m_money_positions_long_all")), _to_int(row.get("m_money_positions_short_all"))
        comm_long, comm_short = _to_int(row.get("prod_merc_positions_long")), _to_int(row.get("prod_merc_positions_short"))
        pct_long, pct_short = _to_float(row.get("pct_of_oi_m_money_long_all")), _to_float(row.get("pct_of_oi_m_money_short_all"))

    return {
        "symbol": symbol,
        "report_date": str(row.get("report_date_as_yyyy_mm_dd", ""))[:10],
        "contract_name": ref.contract_name,
        "open_interest": _to_int(row.get("open_interest_all")),
        "change_in_open_interest": _to_int(row.get("change_in_open_interest_all")),
        "spec_label": spec_label, "spec_long": spec_long, "spec_short": spec_short,
        "comm_label": comm_label, "comm_long": comm_long, "comm_short": comm_short,
        "pct_oi_spec_long": pct_long, "pct_oi_spec_short": pct_short,
    }


# ---------------------------------------------------------------------------
# Mock data (clearly synthetic — used only when use_mock=True or the live
# CFTC API is unreachable; never silently presented as real)
# ---------------------------------------------------------------------------

def _generate_mock_positioning(symbol: str, ref: COTContractRef, weeks: int) -> list[dict]:
    rng = np.random.default_rng(abs(hash(symbol)) % (2**32))
    spec_label, comm_label = (
        ("Leveraged Funds", "Dealer / Intermediary")
        if ref.category_set == COTCategorySet.TFF
        else ("Managed Money", "Producer / Merchant")
    )
    oi = int(rng.uniform(150_000, 1_500_000))
    spec_net = int(rng.uniform(-40_000, 40_000))
    today = datetime.now(timezone.utc).date()
    reports = []
    for i in range(weeks):
        report_date = today - timedelta(weeks=i, days=today.weekday() - 1)  # Tuesdays
        oi = max(10_000, oi + int(rng.normal(0, oi * 0.01)))
        spec_net = int(np.clip(spec_net + rng.normal(0, oi * 0.01), -oi * 0.5, oi * 0.5))
        spec_long = max(0, int(oi * 0.22) + max(spec_net, 0))
        spec_short = max(0, spec_long - spec_net)
        comm_long = max(0, int(oi * 0.18) + max(-spec_net, 0) // 2)
        comm_short = max(0, comm_long + spec_net // 2)
        reports.append({
            "symbol": symbol,
            "report_date": report_date.isoformat(),
            "contract_name": ref.contract_name,
            "open_interest": oi,
            "change_in_open_interest": int(rng.normal(0, oi * 0.02)),
            "spec_label": spec_label, "spec_long": spec_long, "spec_short": spec_short,
            "comm_label": comm_label, "comm_long": comm_long, "comm_short": comm_short,
            "pct_oi_spec_long": round(100 * spec_long / oi, 1),
            "pct_oi_spec_short": round(100 * spec_short / oi, 1),
        })
    return reports


# ---------------------------------------------------------------------------
# COT Feed
# ---------------------------------------------------------------------------

class COTFeed:
    """
    CFTC Commitment of Traders positioning feed.

    Unlike the Quiver-backed feeds, the CFTC Socrata API is free public data
    and needs no API key — ``use_mock`` exists only as an explicit override
    (e.g. for tests) and as the fallback when the live endpoint is unreachable.

    Parameters
    ----------
    use_mock : bool
        Force synthetic data (tests / offline dev). Real fetches still fall
        back to mock automatically on any network/parse error.
    cache_ttl : int
        In-memory cache TTL in seconds. COT reports are published weekly
        (Fridays, for the prior Tuesday), so a multi-hour TTL is appropriate.
    db_path : str | None
        Path for the SQLite persistent cache. Defaults to ``data/cot_cache.db``.
    """

    def __init__(
        self,
        use_mock: bool = False,
        cache_ttl: int = 6 * 3600,
        db_path: str | None = None,
        max_retries: int = 3,
    ) -> None:
        self.use_mock = use_mock
        self.max_retries = max_retries

        self._cache = TTLCache(default_ttl=cache_ttl)
        self._limiter = RateLimiter(max_calls=2, period=1.0)
        self._client: httpx.AsyncClient | None = None

        # Per-symbol provenance of the most recent fetch — lets API consumers
        # show an honest "data source" label instead of assuming live==success.
        # One of: "live_cftc" | "sqlite_cache" | "mock" | "mock_fallback".
        self.last_source: dict[str, str] = {}

        _db = db_path or os.path.join("data", "cot_cache.db")
        self._db = _COTDBCache(_db)

    # ------------------------------------------------------------------
    # HTTP
    # ------------------------------------------------------------------

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            headers = {"Accept": "application/json"}
            app_token = os.getenv("CFTC_SOCRATA_APP_TOKEN")
            if app_token:
                headers["X-App-Token"] = app_token
            self._client = httpx.AsyncClient(
                base_url=BASE_URL,
                timeout=httpx.Timeout(20.0, connect=5.0),
                limits=httpx.Limits(max_connections=10, max_keepalive_connections=5),
                headers=headers,
            )
        return self._client

    async def _fetch_live(self, ref: COTContractRef, weeks: int) -> list[dict]:
        last_exc: Exception | None = None
        for attempt in range(1, self.max_retries + 1):
            try:
                await self._limiter.acquire()
                client = await self._get_client()
                resp = await client.get(
                    f"/{ref.dataset}.json",
                    params={
                        "$where": f"cftc_contract_market_code = '{ref.contract_code}'",
                        "$order": "report_date_as_yyyy_mm_dd DESC",
                        "$limit": str(weeks),
                    },
                )
                if resp.status_code == 429:
                    wait = float(resp.headers.get("Retry-After", 10))
                    logger.warning("CFTC Socrata 429 -- waiting {}s", wait)
                    await asyncio.sleep(wait)
                    continue
                resp.raise_for_status()
                return resp.json()
            except (httpx.HTTPStatusError, httpx.TransportError, httpx.TimeoutException) as exc:
                last_exc = exc
                backoff = min(2 ** attempt, 15)
                logger.warning("CFTC COT fetch failed (attempt {}/{}): {}", attempt, self.max_retries, exc)
                await asyncio.sleep(backoff)
        raise last_exc  # type: ignore[misc]

    # ------------------------------------------------------------------
    # Public API
    # ------------------------------------------------------------------

    async def get_positioning(self, symbol: str, weeks: int = 12) -> list[dict]:
        """
        Get the last N weekly COT positioning reports for a tradable symbol.

        Returns a list of dicts (most recent first) shaped per REPORT_COLUMNS,
        or ``[]`` if the symbol has no CFTC-reported futures contract mapped.

        Checks in order: in-memory cache -> SQLite cache -> CFTC API -> mock fallback.
        """
        sym = symbol.upper()
        ref = COT_CONTRACTS.get(sym)
        if ref is None:
            return []

        weeks = max(1, min(weeks, 52))
        mem_key = f"cot:{sym}:{weeks}"
        cached = self._cache.get(mem_key)
        if cached is not None:
            return cached

        if self.use_mock:
            reports = _generate_mock_positioning(sym, ref, weeks)
            self.last_source[sym] = "mock"
            self._cache.set(mem_key, reports)
            return reports

        db_cached = self._db.get_cached(sym, weeks)
        if db_cached is not None:
            self.last_source[sym] = "sqlite_cache"
            self._cache.set(mem_key, db_cached)
            logger.debug("Served {} COT reports for {} from SQLite cache", len(db_cached), sym)
            return db_cached

        try:
            raw = await self._fetch_live(ref, weeks)
            if not raw:
                raise ValueError("empty response")
            reports = [_normalize_row(sym, ref, r) for r in raw]
            reports.sort(key=lambda r: r["report_date"], reverse=True)
            self._db.store(sym, reports)
            self.last_source[sym] = "live_cftc"
            self._cache.set(mem_key, reports)
            logger.info("Fetched {} CFTC COT reports for {} ({})", len(reports), sym, ref.contract_name)
            return reports
        except Exception as exc:
            logger.warning("CFTC COT live fetch failed for {}: {} -- using mock fallback", sym, exc)
            reports = _generate_mock_positioning(sym, ref, weeks)
            self.last_source[sym] = "mock_fallback"
            self._cache.set(mem_key, reports, ttl=300)  # short TTL so a recovered API is retried soon
            return reports

    @staticmethod
    def supports(symbol: str) -> bool:
        return symbol.upper() in COT_CONTRACTS

    # ------------------------------------------------------------------
    # Lifecycle
    # ------------------------------------------------------------------

    async def close(self) -> None:
        if self._client and not self._client.is_closed:
            await self._client.aclose()
            logger.debug("COTFeed HTTP client closed")

    async def __aenter__(self) -> "COTFeed":
        return self

    async def __aexit__(self, *args: Any) -> None:
        await self.close()
