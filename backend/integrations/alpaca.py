"""
alpaca.py — Thin async client for Alpaca Trading API.

Uses the REST API directly via httpx. Paper and live endpoints are identical
in shape; only the base URL differs. Paper = default (safe).

Docs: https://alpaca.markets/docs/api-references/trading-api/
"""

from __future__ import annotations

import asyncio
from typing import Any, Optional

import httpx
from loguru import logger

PAPER_BASE = "https://paper-api.alpaca.markets"
LIVE_BASE  = "https://api.alpaca.markets"
DATA_BASE  = "https://data.alpaca.markets"


class AlpacaError(Exception):
    """Raised when the Alpaca API returns a non-2xx response."""


class AlpacaClient:
    """
    Async Alpaca Trading API client.

    Usage:
        async with AlpacaClient(key_id=..., secret=..., paper=True) as ac:
            account = await ac.get_account()
            positions = await ac.list_positions()
            order = await ac.place_order(symbol="AAPL", qty=1, side="buy")
    """

    def __init__(self, *, key_id: str, secret: str, paper: bool = True, timeout: float = 15.0):
        if not key_id or not secret:
            raise AlpacaError("Alpaca key_id and secret are required")
        self.key_id = key_id
        self.secret = secret
        self.paper = bool(paper)
        self.base_url = PAPER_BASE if self.paper else LIVE_BASE
        self._client: Optional[httpx.AsyncClient] = None
        self._timeout = timeout

    async def __aenter__(self) -> "AlpacaClient":
        self._client = httpx.AsyncClient(
            timeout=self._timeout,
            headers={
                "APCA-API-KEY-ID":     self.key_id,
                "APCA-API-SECRET-KEY": self.secret,
                "accept":              "application/json",
            },
        )
        return self

    async def __aexit__(self, *args: Any) -> None:
        if self._client:
            await self._client.aclose()

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(
                timeout=self._timeout,
                headers={
                    "APCA-API-KEY-ID":     self.key_id,
                    "APCA-API-SECRET-KEY": self.secret,
                    "accept":              "application/json",
                },
            )
        return self._client

    async def _request(self, method: str, path: str, **kwargs: Any) -> Any:
        client = await self._get_client()
        url = f"{self.base_url}{path}"
        try:
            resp = await client.request(method, url, **kwargs)
        except httpx.HTTPError as exc:
            raise AlpacaError(f"network error on {method} {path}: {exc}") from exc
        if resp.status_code >= 400:
            # Alpaca usually returns {"code": N, "message": "..."}
            try:
                payload = resp.json()
            except Exception:
                payload = {"message": resp.text}
            raise AlpacaError(
                f"alpaca {method} {path} → {resp.status_code}: {payload.get('message', payload)}"
            )
        try:
            return resp.json()
        except Exception:
            return resp.text

    # ------------------------------------------------------------------
    # Account
    # ------------------------------------------------------------------

    async def get_account(self) -> dict[str, Any]:
        """
        Account snapshot: balance, buying power, daytrade count, status.

        Key fields: `id`, `status`, `equity`, `cash`, `buying_power`,
        `portfolio_value`, `daytrade_count`, `pattern_day_trader`.
        """
        return await self._request("GET", "/v2/account")

    async def get_clock(self) -> dict[str, Any]:
        """Market clock — `is_open`, `next_open`, `next_close`."""
        return await self._request("GET", "/v2/clock")

    # ------------------------------------------------------------------
    # Positions
    # ------------------------------------------------------------------

    async def list_positions(self) -> list[dict[str, Any]]:
        """Return a list of open positions."""
        return await self._request("GET", "/v2/positions")

    async def get_position(self, symbol: str) -> Optional[dict[str, Any]]:
        try:
            return await self._request("GET", f"/v2/positions/{symbol.upper()}")
        except AlpacaError as exc:
            if "404" in str(exc):
                return None
            raise

    async def close_position(self, symbol: str, percentage: Optional[float] = None) -> dict[str, Any]:
        params: dict[str, Any] = {}
        if percentage is not None:
            params["percentage"] = str(percentage)
        return await self._request("DELETE", f"/v2/positions/{symbol.upper()}", params=params)

    # ------------------------------------------------------------------
    # Orders
    # ------------------------------------------------------------------

    async def list_orders(
        self,
        *,
        status: str = "all",
        limit: int = 50,
        nested: bool = False,
    ) -> list[dict[str, Any]]:
        params = {"status": status, "limit": int(limit), "nested": str(nested).lower()}
        return await self._request("GET", "/v2/orders", params=params)

    async def place_order(
        self,
        *,
        symbol: str,
        qty: Optional[float] = None,
        notional: Optional[float] = None,
        side: str = "buy",
        type: str = "market",
        time_in_force: str = "day",
        limit_price: Optional[float] = None,
        stop_price: Optional[float] = None,
        client_order_id: Optional[str] = None,
        extended_hours: bool = False,
    ) -> dict[str, Any]:
        """
        Place an order. Either `qty` (shares) or `notional` (dollars) required.
        """
        if qty is None and notional is None:
            raise AlpacaError("one of qty or notional is required")
        if side not in ("buy", "sell"):
            raise AlpacaError(f"side must be 'buy' or 'sell', got {side!r}")

        body: dict[str, Any] = {
            "symbol":         symbol.upper(),
            "side":           side,
            "type":           type,
            "time_in_force":  time_in_force,
            "extended_hours": bool(extended_hours),
        }
        if qty is not None:
            body["qty"] = str(qty)
        else:
            body["notional"] = str(notional)
        if limit_price is not None:
            body["limit_price"] = str(limit_price)
        if stop_price is not None:
            body["stop_price"] = str(stop_price)
        if client_order_id:
            body["client_order_id"] = client_order_id
        return await self._request("POST", "/v2/orders", json=body)

    async def cancel_order(self, order_id: str) -> None:
        await self._request("DELETE", f"/v2/orders/{order_id}")

    async def cancel_all_orders(self) -> list[dict[str, Any]]:
        return await self._request("DELETE", "/v2/orders")

    # ------------------------------------------------------------------
    # Assets (tradability check)
    # ------------------------------------------------------------------

    async def get_asset(self, symbol: str) -> dict[str, Any]:
        return await self._request("GET", f"/v2/assets/{symbol.upper()}")


# ---------------------------------------------------------------------------
# Convenience wrappers used by the API layer — pull creds from broker_store
# ---------------------------------------------------------------------------

async def _with_alpaca(fn):
    """
    Run an async `fn(client)` with a live AlpacaClient pulled from broker_store.
    Returns (result, None) on success or (None, error_string) on failure.
    """
    from backend.integrations.broker_store import get_credentials
    creds = get_credentials("alpaca")
    if not creds:
        return None, "Alpaca not connected. Save your API key in the Brokers page."
    try:
        async with AlpacaClient(
            key_id=creds["key_id"],
            secret=creds["secret"],
            paper=creds.get("paper", True),
        ) as ac:
            return await fn(ac), None
    except AlpacaError as exc:
        return None, str(exc)
    except Exception as exc:  # unexpected — still don't leak stacktrace to UI
        logger.exception("Alpaca unexpected error")
        return None, f"unexpected error: {exc}"


async def alpaca_probe(key_id: str, secret: str, paper: bool = True) -> tuple[bool, dict[str, Any] | str]:
    """
    Probe the given credentials without saving them. Used by the 'Connect'
    flow to validate the key BEFORE it hits the disk.

    Returns (True, account_dict) on success, (False, error_string) otherwise.
    """
    try:
        async with AlpacaClient(key_id=key_id, secret=secret, paper=paper) as ac:
            acct = await ac.get_account()
        return True, acct
    except AlpacaError as exc:
        return False, str(exc)
    except Exception as exc:
        return False, f"unexpected: {exc}"
