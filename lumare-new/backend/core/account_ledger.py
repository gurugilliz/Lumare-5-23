"""
account_ledger.py — Shared, persisted account-state tracker.

One canonical source of balance / equity-curve / P&L for BOTH the live
trading executor and the manual paper-trading API. Both write through this
class so RiskEngine.approve_trade always evaluates against a real,
restart-safe equity history rather than an in-memory list that resets on
every server restart — see CLAUDE.md #3: "risk engine vetoes everything;
no code path may bypass position-sizing, portfolio-heat, correlation, or
drawdown limits."

`account_id` keeps books separate: a manual paper-trading loss must never
trip the live algo's drawdown/kill-switch checks, and vice versa, even
though both persist to the same `portfolio_snapshots` table.
"""

from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any, Optional

from loguru import logger

from backend.core.risk_engine import PortfolioState
from backend.data.storage import Storage, StorageError


class AccountLedger:
    """Tracks one account's equity over time, persisted per `account_id`."""

    def __init__(self, storage: Storage, account_id: str, starting_balance: float):
        self.storage = storage
        self.account_id = account_id
        self.starting_balance = starting_balance
        self._curve: list[tuple[str, float]] = self._load_curve()

    def _load_curve(self) -> list[tuple[str, float]]:
        """Restore equity history from persisted snapshots so a server
        restart doesn't reset drawdown/daily-loss state to zero."""
        try:
            df = self.storage.get_equity_curve(
                start="2000-01-01T00:00:00Z",
                end=datetime.now(timezone.utc).isoformat(),
                account_id=self.account_id,
            )
            if not df.empty:
                return list(zip(
                    df["timestamp"].astype(str).tolist(),
                    df["total_equity"].astype(float).tolist(),
                ))
        except Exception as exc:
            logger.debug("AccountLedger[{}]: no persisted curve yet ({})", self.account_id, exc)
        return []

    # ─── Derived state ───────────────────────────────────────

    @property
    def equity_curve(self) -> list[float]:
        return [v for _, v in self._curve] or [self.starting_balance]

    @property
    def total_equity(self) -> float:
        return self._curve[-1][1] if self._curve else self.starting_balance

    @property
    def peak_equity(self) -> float:
        curve = self.equity_curve
        return max(curve) if curve else self.starting_balance

    @property
    def current_drawdown(self) -> float:
        peak = self.peak_equity
        return (self.total_equity - peak) / peak if peak > 0 else 0.0

    @property
    def daily_pnl(self) -> float:
        """Change in equity since the first snapshot recorded today (UTC).
        Computed fresh from this account's own persisted curve — not the
        risk engine's process-local cache, which has no account namespace."""
        today = date.today().isoformat()
        todays = [v for ts, v in self._curve if ts[:10] == today]
        if len(todays) < 2:
            return 0.0
        return todays[-1] - todays[0]

    # ─── Mutation ────────────────────────────────────────────

    def record_snapshot(
        self,
        total_equity: float,
        cash: float,
        unrealized_pnl: float = 0.0,
        realized_pnl: float = 0.0,
        open_positions: Optional[list[dict[str, Any]]] = None,
    ) -> None:
        """Append one equity reading to the in-memory curve (immediately
        usable by the risk engine) and persist it (survives restarts)."""
        positions = open_positions or []
        ts = datetime.now(timezone.utc).isoformat()
        peak = max(self.peak_equity, total_equity)
        drawdown = (total_equity - peak) / peak if peak > 0 else 0.0

        self._curve.append((ts, total_equity))

        try:
            self.storage.store_portfolio_snapshot({
                "account_id": self.account_id,
                "timestamp": ts,
                "total_equity": float(total_equity),
                "cash": float(cash),
                "unrealized_pnl": float(unrealized_pnl),
                "realized_pnl": float(realized_pnl),
                "open_positions": len(positions),
                "drawdown_pct": drawdown,
                "peak_equity": float(peak),
                "positions_json": positions or None,
            })
        except StorageError as exc:
            logger.warning("AccountLedger[{}]: snapshot persist failed: {}", self.account_id, exc)

    # ─── Risk-engine bridge ──────────────────────────────────

    def to_portfolio_state(self, open_positions: list[dict[str, Any]]) -> PortfolioState:
        """Build the snapshot RiskEngine.approve_trade evaluates against."""
        return PortfolioState(
            total_value=self.total_equity,
            open_positions=open_positions,
            equity_curve=self.equity_curve,
            daily_pnl=self.daily_pnl,
            peak_equity=self.peak_equity,
        )
