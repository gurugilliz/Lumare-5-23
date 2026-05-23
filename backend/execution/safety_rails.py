"""
safety_rails.py — Risk guardrails for ALL order submissions (paper + live).

Every order — paper or live — passes through `check_order()`. Any violation
raises RailViolation with a human-readable reason; API endpoints return 400
with that reason.

Configuration lives in config/safety_rails.json (auto-created with safe
defaults if missing). Hot-reloadable: read on each check so ops can tune
without restarting the server.

Rails enforced:
  1. per_trade_notional_max       — single order ≤ $X
  2. daily_loss_cap               — cumulative realized loss today ≥ $X → block
  3. daily_trade_count_max        — N fills/day cap, prevents runaway
  4. symbol_block_list            — never submit for these tickers
  5. live_enabled                 — master live kill switch (default: false)
  6. circuit_breaker              — manual halt flag (default: false)
"""
from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Optional

logger = logging.getLogger(__name__)

DEFAULT_CONFIG_PATH = Path("config/safety_rails.json")

DEFAULT_CONFIG: dict[str, Any] = {
    "per_trade_notional_max": 10000.0,   # single paper trade ≤ $10k
    "daily_loss_cap": -2000.0,           # block if realized P&L today ≤ -$2,000
    "daily_trade_count_max": 50,         # max 50 fills/day
    "symbol_block_list": [],             # e.g. ["MEME", "ILLIQUID"]
    "live_enabled": False,               # MASTER LIVE KILL SWITCH
    "circuit_breaker": False,            # manual halt
    "notes": (
        "Safety rails for order submission. live_enabled=false blocks all "
        "non-paper orders. circuit_breaker=true blocks ALL orders. Reload is "
        "automatic on next check (no server restart)."
    ),
}


class RailViolation(Exception):
    """Raised when an order fails a safety check."""
    def __init__(self, rail: str, reason: str):
        super().__init__(reason)
        self.rail = rail
        self.reason = reason


# ---------------------------------------------------------------------------
# Config load / save
# ---------------------------------------------------------------------------

def _load_config(path: Path | str = DEFAULT_CONFIG_PATH) -> dict[str, Any]:
    p = Path(path)
    if not p.exists():
        p.parent.mkdir(parents=True, exist_ok=True)
        with p.open("w", encoding="utf-8") as f:
            json.dump(DEFAULT_CONFIG, f, indent=2)
        logger.info("Created default safety_rails.json at %s", p)
        return dict(DEFAULT_CONFIG)
    try:
        with p.open("r", encoding="utf-8") as f:
            cfg = json.load(f)
    except (json.JSONDecodeError, OSError) as e:
        logger.warning("Failed to read %s: %s — using defaults", p, e)
        return dict(DEFAULT_CONFIG)
    # Merge missing keys from defaults (config forward-compat)
    for k, v in DEFAULT_CONFIG.items():
        cfg.setdefault(k, v)
    return cfg


def get_config() -> dict[str, Any]:
    """Fresh read each call — hot-reloadable."""
    return _load_config()


def save_config(updates: dict[str, Any], path: Path | str = DEFAULT_CONFIG_PATH) -> dict[str, Any]:
    cfg = _load_config(path)
    cfg.update(updates)
    p = Path(path)
    with p.open("w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)
    return cfg


# ---------------------------------------------------------------------------
# Order check
# ---------------------------------------------------------------------------

@dataclass
class OrderProposal:
    """What we're about to submit, normalized for rail checks."""
    symbol: str
    side: str                        # "buy" | "sell"
    qty: float
    estimated_fill_price: float
    mode: str                        # "paper" | "live"

    @property
    def notional(self) -> float:
        return abs(self.qty) * abs(self.estimated_fill_price)


def check_order(
    order: OrderProposal,
    todays_orders: Iterable[dict],
    config: Optional[dict[str, Any]] = None,
) -> None:
    """
    Raise RailViolation on the first failed check. Quiet on success.

    `todays_orders`: iterable of already-filled orders today (from the paper
    order book OR the broker). Used for count + realized P&L rails.
    """
    cfg = config if config is not None else get_config()

    # 1. Circuit breaker (blocks EVERYTHING)
    if cfg.get("circuit_breaker"):
        raise RailViolation("circuit_breaker",
                            "Circuit breaker is active — all order submission halted")

    # 2. Live kill switch
    if order.mode == "live" and not cfg.get("live_enabled", False):
        raise RailViolation("live_enabled",
                            "Live trading is disabled (live_enabled=false in safety_rails.json)")

    # 3. Symbol block list
    blocked = {s.upper() for s in cfg.get("symbol_block_list", [])}
    if order.symbol.upper() in blocked:
        raise RailViolation("symbol_block_list",
                            f"{order.symbol} is in the block list")

    # 4. Per-trade notional cap
    cap = float(cfg.get("per_trade_notional_max", 0) or 0)
    if cap > 0 and order.notional > cap:
        raise RailViolation("per_trade_notional_max",
                            f"Order notional ${order.notional:.2f} exceeds cap ${cap:.2f}")

    # 5. Daily trade count
    today_iso = datetime.now(timezone.utc).date().isoformat()
    today_fills = [o for o in todays_orders
                   if _order_date(o) == today_iso and o.get("status") == "FILLED"]
    max_count = int(cfg.get("daily_trade_count_max", 0) or 0)
    if max_count > 0 and len(today_fills) >= max_count:
        raise RailViolation("daily_trade_count_max",
                            f"Daily trade count {len(today_fills)} meets cap {max_count}")

    # 6. Daily realized loss cap
    #    We don't track position-closes here explicitly; approximate: sum of
    #    (sell_notional - buy_notional) for the same symbol today. For a
    #    simple cap-check this is enough. Conservative: only subtract when
    #    we've seen both sides.
    loss_cap = float(cfg.get("daily_loss_cap", 0) or 0)
    if loss_cap < 0:
        pnl_today = _estimate_realized_pnl(today_fills)
        if pnl_today <= loss_cap:
            raise RailViolation("daily_loss_cap",
                                f"Realized P&L today ${pnl_today:.2f} breaches cap ${loss_cap:.2f}")


def _order_date(order: dict) -> str:
    ts = order.get("filled_at") or order.get("created_at") or ""
    return ts[:10]  # "YYYY-MM-DD"


def _estimate_realized_pnl(fills: list[dict]) -> float:
    """
    Conservative realized-P&L estimator.

    For each symbol, track running qty (buys add, sells subtract) and running
    notional. A symbol is "closed" only when the sum of (buy qty) and
    (sell qty) match. For closed positions, realized P&L = sell_notional
    - buy_notional. Unmatched buys or sells represent OPEN positions and
    are treated as P&L=0 (not a realized loss).

    This avoids the false positive where paper-buying a symbol without a
    matching sell would get read as a $X "loss" and trip the daily cap.
    """
    per_sym_buy_qty: dict[str, float] = {}
    per_sym_sell_qty: dict[str, float] = {}
    per_sym_buy_notional: dict[str, float] = {}
    per_sym_sell_notional: dict[str, float] = {}

    for o in fills:
        sym = o.get("symbol", "")
        notional = float(o.get("notional") or 0.0)
        qty = float(o.get("qty") or 0.0)
        side = (o.get("side") or "").lower()
        if side == "buy":
            per_sym_buy_qty[sym] = per_sym_buy_qty.get(sym, 0.0) + qty
            per_sym_buy_notional[sym] = per_sym_buy_notional.get(sym, 0.0) + notional
        elif side == "sell":
            per_sym_sell_qty[sym] = per_sym_sell_qty.get(sym, 0.0) + qty
            per_sym_sell_notional[sym] = per_sym_sell_notional.get(sym, 0.0) + notional

    total_realized = 0.0
    # For each symbol: closed portion = min(buys, sells). Realized P&L on that
    # closed portion is (sell_avg - buy_avg) * closed_qty.
    for sym in set(per_sym_buy_qty) | set(per_sym_sell_qty):
        bq = per_sym_buy_qty.get(sym, 0.0)
        sq = per_sym_sell_qty.get(sym, 0.0)
        closed = min(bq, sq)
        if closed <= 0:
            continue  # open-only position: no realized P&L
        buy_avg = per_sym_buy_notional[sym] / bq if bq else 0.0
        sell_avg = per_sym_sell_notional[sym] / sq if sq else 0.0
        total_realized += (sell_avg - buy_avg) * closed
    return total_realized
