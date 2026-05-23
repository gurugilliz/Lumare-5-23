"""
backtest_single.py — Run a single-symbol backtest over a configurable window.

Used for objective-level validation runs (e.g. "BTC 1Y on current crypto_v1").
Reads OHLCV from data/lumare.db (loaded via scripts/load_historical_data.py).
Prints a concise metrics table and exits. Does NOT modify any config.

Usage:
    python scripts/backtest_single.py BTCUSDT 2025-04-19 2026-04-19
    python scripts/backtest_single.py SPY    2025-04-01 2026-04-01
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from loguru import logger

from backend.main import LumareEngine


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("symbol", help="e.g. BTCUSDT, SPY, NVDA")
    parser.add_argument("start", help="YYYY-MM-DD")
    parser.add_argument("end", help="YYYY-MM-DD")
    parser.add_argument("--capital", type=float, default=100_000.0)
    parser.add_argument("--output", default=None, help="optional JSON output path")
    args = parser.parse_args()

    logger.info("Backtest: {} {} → {} (capital=${:,.0f})",
                args.symbol, args.start, args.end, args.capital)

    engine = LumareEngine()
    started_at = datetime.now(timezone.utc)

    try:
        result = engine.run_backtest(
            symbol=args.symbol,
            start_date=args.start,
            end_date=args.end,
            initial_capital=args.capital,
        )
    except Exception as exc:
        logger.exception("Backtest failed")
        return 1

    # Pull metrics from the result dataclass
    m = result.metrics
    trades = result.trades or []
    n_trades = len(trades)
    winners = sum(1 for t in trades if (t.get("pnl") or 0) > 0)
    losers = n_trades - winners

    # MetricsResult (backend.backtest.performance_metrics) uses these attribute
    # names — NOT "_ratio" / "annualized_" variants. `max_drawdown` is a dict
    # with keys {"max_dd", "max_dd_dollar", "longest_dd_bars", ...}.
    def _dd_pct(metrics):
        if metrics is None:
            return None
        dd = metrics.max_drawdown
        if isinstance(dd, dict):
            return round(dd.get("max_dd", 0.0) * 100, 4)
        return round(float(dd) * 100, 4) if dd is not None else None

    summary = {
        "symbol": args.symbol,
        "start": args.start,
        "end": args.end,
        "capital": args.capital,
        "trades": n_trades,
        "winners": winners,
        "losers": losers,
        "win_rate": round(m.win_rate, 4) if m else None,
        "profit_factor": round(m.profit_factor, 4) if m else None,
        "sharpe": round(m.sharpe, 4) if m else None,
        "sortino": round(m.sortino, 4) if m else None,
        "calmar": round(m.calmar, 4) if m else None,
        "max_drawdown_pct": _dd_pct(m),
        "total_return_pct": round(m.total_return * 100, 4) if m else None,
        "annual_return_pct": round(m.annual_return * 100, 4) if m else None,
        "expectancy_per_trade": round(m.expectancy, 4) if m else None,
        "final_equity": round(args.capital + (m.total_return * args.capital), 2) if m else None,
        "initial_capital": args.capital,
        "started_at": started_at.isoformat(),
        "finished_at": datetime.now(timezone.utc).isoformat(),
    }

    # Exit reasons breakdown (useful sanity)
    exit_reasons: dict[str, dict[str, float]] = {}
    for t in trades:
        reason = t.get("exit_reason", "unknown")
        e = exit_reasons.setdefault(reason, {"count": 0, "wins": 0, "pnl": 0.0})
        e["count"] += 1
        pnl = t.get("pnl") or 0.0
        if pnl > 0:
            e["wins"] += 1
        e["pnl"] += pnl
    summary["exit_reasons"] = {
        r: {"count": v["count"],
            "win_rate": round(v["wins"] / v["count"], 4) if v["count"] else 0,
            "total_pnl": round(v["pnl"], 2)}
        for r, v in exit_reasons.items()
    }

    # Pretty print (use ASCII arrows so Windows cp1252 consoles don't crash)
    print("=" * 72)
    print(f"BACKTEST SUMMARY -- {args.symbol}  {args.start} -> {args.end}")
    print("=" * 72)
    for k, v in summary.items():
        if k in ("exit_reasons",):
            continue
        print(f"  {k:22s} {v}")
    print("-" * 72)
    print("  exit_reasons:")
    for r, v in summary["exit_reasons"].items():
        print(f"    {r:15s} count={v['count']:3d}  WR={v['win_rate']:.2f}  PnL=${v['total_pnl']:+,.2f}")
    print("=" * 72)

    if args.output:
        Path(args.output).parent.mkdir(parents=True, exist_ok=True)
        with open(args.output, "w", encoding="utf-8") as f:
            json.dump(summary, f, indent=2, default=str)
        logger.info("Wrote {} to {}", args.symbol, args.output)

    return 0


if __name__ == "__main__":
    sys.exit(main())
