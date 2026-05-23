"""
position_monitor.py — Stop / target lifecycle for paper positions.

The paper-order endpoint stores stops and targets on each order but does
nothing with them after the fill. This module closes that loop:

1. Scan ``data/paper_orders.jsonl`` for still-open entries (an entry with
   no matching close row).
2. For each, fetch the most recent OHLC bar and check whether the stop
   or target was crossed during that bar.
3. If so, write a **close** event back to the same JSONL (append-only —
   never rewrite) AND update the SQLite ``trades`` row with exit price,
   exit time, realized PnL, and ``status="CLOSED"``.

The monitor is purely reactive — it does not place orders, does not
retry, and does not touch live positions. Everything here is about
making paper P&L honest after the fact.

Same-bar tie-breaking
---------------------
If a single bar crosses BOTH stop and target, we assume the stop hit
first (worst-case for the trader). Without tick-level data we cannot
know the actual sequence, and this is the standard convention in
backtesting libraries.
"""
from __future__ import annotations

import json
import os
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Literal, Optional

from loguru import logger


# ---------------------------------------------------------------------------
# Types
# ---------------------------------------------------------------------------

ExitReason = Literal["stop", "target"]


@dataclass(frozen=True)
class ExitEvent:
    """A single stop-or-target crossing on a specific bar."""
    reason:      ExitReason
    exit_price:  float
    bar_high:    float
    bar_low:     float


# ---------------------------------------------------------------------------
# Pure checker — testable without any IO
# ---------------------------------------------------------------------------

def check_exit(
    *,
    side:        str,                # "buy" (long) | "sell" (short)
    stop:        Optional[float],
    target:      Optional[float],
    bar:         dict[str, Any],     # {"open","high","low","close", ...}
) -> Optional[ExitEvent]:
    """
    Decide whether *bar* triggered a stop or target exit for a position.

    For a long (buy) position:
      - stop hits when ``bar.low  <= stop``    → exit at ``stop``
      - target hits when ``bar.high >= target`` → exit at ``target``
    For a short (sell) position, both conditions are mirrored.

    If both trigger on the same bar, stop wins (conservative). Returns
    ``None`` if neither condition was touched.
    """
    try:
        hi = float(bar.get("high"))   # type: ignore[arg-type]
        lo = float(bar.get("low"))    # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None

    s = side.lower().strip()
    if s == "buy":
        stop_hit   = stop   is not None and lo <= float(stop)
        target_hit = target is not None and hi >= float(target)
        if stop_hit and target_hit:
            # Conservative: assume worst (stop) when we cannot resolve order.
            return ExitEvent(reason="stop", exit_price=float(stop),     # type: ignore[arg-type]
                             bar_high=hi, bar_low=lo)
        if stop_hit:
            return ExitEvent(reason="stop", exit_price=float(stop),     # type: ignore[arg-type]
                             bar_high=hi, bar_low=lo)
        if target_hit:
            return ExitEvent(reason="target", exit_price=float(target), # type: ignore[arg-type]
                             bar_high=hi, bar_low=lo)
        return None

    if s == "sell":
        # Short position: stop is ABOVE entry, target BELOW.
        stop_hit   = stop   is not None and hi >= float(stop)
        target_hit = target is not None and lo <= float(target)
        if stop_hit and target_hit:
            return ExitEvent(reason="stop", exit_price=float(stop),     # type: ignore[arg-type]
                             bar_high=hi, bar_low=lo)
        if stop_hit:
            return ExitEvent(reason="stop", exit_price=float(stop),     # type: ignore[arg-type]
                             bar_high=hi, bar_low=lo)
        if target_hit:
            return ExitEvent(reason="target", exit_price=float(target), # type: ignore[arg-type]
                             bar_high=hi, bar_low=lo)
        return None

    return None


# ---------------------------------------------------------------------------
# PnL math
# ---------------------------------------------------------------------------

def compute_realized_pnl(
    *,
    side:        str,
    entry_price: float,
    exit_price:  float,
    qty:         float,
    fees:        float = 0.0,
) -> dict[str, float]:
    """
    Compute realized P&L for a closed position. Fees already incurred on the
    entry are deducted once here; a closing fee is not modeled (would require
    a second fill simulation). Callers that want a full round-trip should
    pass the **entry fees** and add a close-fill pass on top.
    """
    s = side.lower().strip()
    if s == "buy":
        gross = (exit_price - entry_price) * qty
    else:
        gross = (entry_price - exit_price) * qty
    net     = gross - fees
    notional = entry_price * qty
    pct     = (net / notional) if notional > 0 else 0.0
    return {
        "pnl":     round(net, 4),
        "gross":   round(gross, 4),
        "pnl_pct": round(pct, 6),
    }


def compute_r_multiple(
    *,
    side:        str,
    entry_price: float,
    exit_price:  float,
    stop:        Optional[float],
) -> Optional[float]:
    """
    Return ``pnl / initial_risk_per_share``. Requires the position to have
    had a stop at entry — otherwise R is undefined and we return None.
    """
    if stop is None:
        return None
    s = side.lower().strip()
    if s == "buy":
        risk_per_share = entry_price - float(stop)
        pnl_per_share  = exit_price  - entry_price
    else:
        risk_per_share = float(stop) - entry_price
        pnl_per_share  = entry_price - exit_price
    if risk_per_share <= 0:
        return None
    return round(pnl_per_share / risk_per_share, 3)


# ---------------------------------------------------------------------------
# JSONL-backed open-position loader
# ---------------------------------------------------------------------------

def _paper_orders_path() -> str:
    # Avoid importing app.py just to read the constant; compute it the same way.
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    return os.path.join(root, "data", "paper_orders.jsonl")


def _read_all_rows() -> list[dict[str, Any]]:
    path = _paper_orders_path()
    if not os.path.exists(path):
        return []
    out: list[dict[str, Any]] = []
    try:
        with open(path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    out.append(json.loads(line))
                except json.JSONDecodeError:
                    continue
    except OSError as exc:
        logger.warning("position_monitor: failed reading paper orders: %s", exc)
    return out


def load_open_positions() -> list[dict[str, Any]]:
    """
    Return entry rows that have no corresponding close event.

    Each "open position" is a row with ``event_type`` missing or "entry"
    and status == "FILLED", for which no later row carries
    ``event_type == "close"`` and ``closes_order_id == that entry.id``.
    """
    rows = _read_all_rows()
    closed_ids: set[str] = set()
    for r in rows:
        if r.get("event_type") == "close":
            cid = r.get("closes_order_id")
            if cid:
                closed_ids.add(str(cid))

    open_rows: list[dict[str, Any]] = []
    for r in rows:
        if r.get("event_type") == "close":
            continue
        if r.get("status") != "FILLED":
            continue
        if str(r.get("id")) in closed_ids:
            continue
        open_rows.append(r)
    return open_rows


def append_close_row(row: dict[str, Any]) -> None:
    """Append a close event to paper_orders.jsonl."""
    path = _paper_orders_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(row, default=str) + "\n")


def build_close_row(
    *,
    entry:      dict[str, Any],
    exit_event: ExitEvent,
    exit_time:  str,
    pnl:        dict[str, float],
    r_multiple: Optional[float],
) -> dict[str, Any]:
    """Package an exit into a JSONL-ready row."""
    return {
        "event_type":       "close",
        "id":               f"{entry.get('id')}-close",
        "closes_order_id":  entry.get("id"),
        "symbol":           entry.get("symbol"),
        "side":             entry.get("side"),
        "qty":              float(entry.get("qty") or 0.0),
        "entry_price":      entry.get("fill_price"),
        "exit_price":       round(exit_event.exit_price, 4),
        "exit_reason":      exit_event.reason,
        "bar_high":         round(exit_event.bar_high, 4),
        "bar_low":          round(exit_event.bar_low, 4),
        "pnl":              pnl["pnl"],
        "pnl_pct":          pnl["pnl_pct"],
        "r_multiple":       r_multiple,
        "status":           "CLOSED",
        "mode":             "paper",
        "filled_at":        exit_time,
        "created_at":       exit_time,
    }


def mirror_close_to_sqlite(entry: dict[str, Any], close_row: dict[str, Any]) -> None:
    """
    Update the SQLite trade row for this entry to reflect the close.
    Best-effort; never raises to the caller.
    """
    try:
        # Grab the engine from app state lazily — avoids a circular import at
        # module load time.
        from backend.api.app import _engine   # type: ignore
    except Exception:
        return
    if _engine is None:
        return
    storage = getattr(_engine, "storage", None)
    if storage is None:
        return
    try:
        storage.store_trade({
            "trade_id":     str(entry.get("id")),
            "symbol":       entry.get("symbol"),
            "side":         ("LONG" if entry.get("side") == "buy" else "SHORT"),
            "entry_time":   entry.get("created_at") or entry.get("filled_at"),
            "entry_price":  float(entry.get("fill_price") or 0.0),
            "quantity":     float(entry.get("qty") or 0.0),
            "stop_loss":    entry.get("stop"),
            "take_profit":  entry.get("target"),
            "exit_time":    close_row.get("filled_at"),
            "exit_price":   close_row.get("exit_price"),
            "pnl":          close_row.get("pnl"),
            "pnl_pct":      close_row.get("pnl_pct"),
            "r_multiple":   close_row.get("r_multiple"),
            "status":       "CLOSED",
            "strategy":     entry.get("source"),
            "signal_score": entry.get("signal_score"),
            "notes":        entry.get("notes"),
            "timeframe":    "1d",
            "fees":         float(entry.get("fees") or 0.0),
            "slippage":     float(entry.get("slippage_dollars") or 0.0),
        })
    except Exception as exc:
        logger.debug("position_monitor: SQLite close-mirror failed (non-fatal): %s", exc)


# ---------------------------------------------------------------------------
# Bar fetch + sweep
# ---------------------------------------------------------------------------

def _fetch_bar(symbol: str) -> Optional[dict[str, Any]]:
    """
    Pull the most recent 1m OHLC bar from yfinance. Returns None on any
    error so the sweep can move on to the next symbol.
    """
    try:
        import yfinance as _yfmod
        from backend.api.app import _yf  # symbol-normalizer (^GSPC etc.)
        df = _yfmod.Ticker(_yf(symbol)).history(
            period="1d", interval="1m", auto_adjust=True,
        )
        if df is None or df.empty:
            return None
        last = df.iloc[-1]
        return {
            "open":   float(last["Open"]),
            "high":   float(last["High"]),
            "low":    float(last["Low"]),
            "close":  float(last["Close"]),
            "volume": float(last.get("Volume") or 0.0),
        }
    except Exception as exc:
        logger.debug("position_monitor: bar fetch failed for %s: %s", symbol, exc)
        return None


def sweep() -> dict[str, Any]:
    """
    One-shot sweep: check every open paper position against its current bar
    and record exits for anything that crossed a stop or target.

    Returns::
        {
            "checked": <N positions inspected>,
            "closed":  [<close_row>, ...],     # chronological
            "skipped": [{"id": ..., "reason": ...}],
        }

    Safe to call from a cron, a "tick" endpoint, or interactively.
    """
    openpos = load_open_positions()
    closed:  list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []

    for entry in openpos:
        oid = str(entry.get("id"))
        stop   = entry.get("stop")
        target = entry.get("target")
        if stop is None and target is None:
            skipped.append({"id": oid, "reason": "no stop or target set"})
            continue

        symbol = entry.get("symbol")
        if not symbol:
            skipped.append({"id": oid, "reason": "missing symbol"})
            continue

        bar = _fetch_bar(str(symbol))
        if bar is None:
            skipped.append({"id": oid, "reason": "bar fetch failed"})
            continue

        exit_event = check_exit(
            side=str(entry.get("side") or "buy"),
            stop=float(stop) if stop is not None else None,
            target=float(target) if target is not None else None,
            bar=bar,
        )
        if exit_event is None:
            skipped.append({"id": oid, "reason": "no crossing"})
            continue

        pnl = compute_realized_pnl(
            side=str(entry.get("side") or "buy"),
            entry_price=float(entry.get("fill_price") or 0.0),
            exit_price=exit_event.exit_price,
            qty=float(entry.get("qty") or 0.0),
            fees=float(entry.get("fees") or 0.0),
        )
        r_mult = compute_r_multiple(
            side=str(entry.get("side") or "buy"),
            entry_price=float(entry.get("fill_price") or 0.0),
            exit_price=exit_event.exit_price,
            stop=stop,
        )
        now     = datetime.now(timezone.utc).isoformat()
        row     = build_close_row(
            entry=entry, exit_event=exit_event, exit_time=now,
            pnl=pnl, r_multiple=r_mult,
        )
        append_close_row(row)
        mirror_close_to_sqlite(entry, row)
        logger.info(
            "[PAPER-EXIT] %s %s %s qty=%s → %s @ $%.4f (pnl=$%.2f, R=%s)",
            entry.get("side", "?").upper(),
            entry.get("symbol"),
            oid,
            entry.get("qty"),
            exit_event.reason.upper(),
            exit_event.exit_price,
            pnl["pnl"],
            (f"{r_mult:+.2f}R" if r_mult is not None else "n/a"),
        )
        closed.append(row)

    return {"checked": len(openpos), "closed": closed, "skipped": skipped}
