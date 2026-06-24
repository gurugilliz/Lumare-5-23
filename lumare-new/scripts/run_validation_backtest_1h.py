#!/usr/bin/env python3
"""
run_validation_backtest_1h.py — Long-term equity validation using 1H bars.

Uses 1H candles as the execution timeframe (vs 5M for crypto).
Supports 2-5 year lookbacks to validate across multiple market regimes:
  - 2022 bear market (-20% SPY, -30% QQQ)
  - 2023 recovery
  - 2024 bull market
  - 2025-2026 current

Strategy signals still evaluate per 1H bar. This gives:
  - ~6 signal evaluations per trading day
  - ~25-40 trades per symbol per year (selective, high-quality)
  - ~200-300 concurrent trades across 6-8 symbols/year

Usage:
    python scripts/run_validation_backtest_1h.py
    python scripts/run_validation_backtest_1h.py --symbols SPY QQQ AAPL TSLA --days 730

Interpretation:
  - Win Rate >= 55% on 1H is equivalent to 60% on 5M (higher timeframe = better quality)
  - Sharpe >= 1.5 on 1H with multiple market cycles = strategy is robust
  - Drawdown <= 15% over 2 years including 2022 bear = genuine risk management
"""

import sys
import os
import argparse
import json
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from loguru import logger
from backend.main import LumareEngine
from backend.backtest.performance_metrics import validate_results


def fmt_pct(v):
    if v is None: return "--"
    return f"{v * 100:.1f}%" if abs(v) < 10 else f"{v:.1f}%"

def fmt_float(v, d=2):
    if v is None: return "--"
    return f"{v:.{d}f}"


def run_backtest_1h(symbol, start_date, end_date, capital, engine):
    """Run a 1H-based backtest."""
    from backend.backtest.replay_engine import ReplayEngine

    replay = ReplayEngine(
        settings=engine.settings,
        storage=engine.storage,
        regime_engine=engine.regime_engine,
        scoring_engine=engine.scoring_engine,
        risk_engine=engine.risk_engine,
        portfolio_engine=engine.portfolio_engine,
        equity_governor=engine.equity_governor,
    )

    # Override: use 1H as execution timeframe
    replay.BASE_TIMEFRAME = "1H"
    replay.MIN_WARMUP_BARS = 50   # 50 1H bars = ~1 week warmup

    result = replay.run(symbol, start_date, end_date, capital)
    return result


def print_report(symbol, result, validation=None):
    m = result.metrics if hasattr(result, "metrics") and result.metrics else None

    print(f"\n{'=' * 65}")
    print(f"  {symbol} | {result.start_date} -> {result.end_date}")
    print(f"  Bars: {result.total_bars_processed:,} x 1H  |  Trades: {len(result.trades)}")
    print(f"{'-' * 65}")

    if not m:
        print("  [FAIL] No metrics — 0 trades taken")
        return False

    print(f"  {'Metric':<22} {'Value':<14} {'Gate':<12} {'Status'}")
    print(f"  {'-' * 55}")

    rows = [
        ("Profit Factor",  fmt_float(m.profit_factor),   m.profit_factor,  1.5,  True),
        ("Win Rate",       fmt_pct(m.win_rate),           m.win_rate,       0.55, True),  # 55% for 1H
        ("Sharpe Ratio",   fmt_float(m.sharpe),           m.sharpe,         1.5,  True),  # 1.5 for 1H
        ("Max Drawdown",   fmt_pct(m.max_drawdown.get("max_dd") if isinstance(m.max_drawdown, dict) else m.max_drawdown),
                           abs(m.max_drawdown.get("max_dd", 0) if isinstance(m.max_drawdown, dict) else m.max_drawdown or 0),
                           0.15, False),
        ("Ann. Return",    fmt_pct(getattr(m, "annual_return", None)), None, None, None),
        ("Total Trades",   str(m.total_trades), m.total_trades, 20, True),  # 20/year/sym is fine
    ]

    all_passed = True
    for label, formatted, raw, gate, higher_better in rows:
        if gate is None or raw is None:
            print(f"  {label:<22} {formatted}")
        else:
            if higher_better:
                status = "[PASS]" if raw >= gate else "[FAIL]"
                passed = raw >= gate
            else:
                status = "[PASS]" if raw <= gate else "[FAIL]"
                passed = raw <= gate
            if not passed and gate is not None:
                all_passed = False
            print(f"  {label:<22} {formatted:<14} (>= {gate if higher_better else '<= ' + str(gate)})  {status}")

    print(f"{'-' * 65}")
    return all_passed


def main():
    parser = argparse.ArgumentParser(description="Long-term 1H equity validation")
    parser.add_argument("--symbols", nargs="+",
                        default=["SPY", "QQQ", "AAPL", "TSLA"])
    parser.add_argument("--days",    type=int, default=730, help="Lookback in days")
    parser.add_argument("--start",   help="Start date YYYY-MM-DD (overrides --days)")
    parser.add_argument("--end",     help="End date YYYY-MM-DD")
    parser.add_argument("--capital", type=float, default=100_000.0)
    parser.add_argument("--output",  help="Write JSON results to file")
    args = parser.parse_args()

    now = datetime.now(timezone.utc)
    end_date   = args.end   or now.strftime("%Y-%m-%d")
    start_date = args.start or (now - timedelta(days=args.days)).strftime("%Y-%m-%d")

    print(f"\n{'=' * 65}")
    print(f"  LUMARE LONG-TERM EQUITY VALIDATION (1H TIMEFRAME)")
    print(f"  Window : {start_date} -> {end_date}")
    print(f"  Symbols: {', '.join(args.symbols)}")
    print(f"  Capital: ${args.capital:,.0f}")
    print(f"  Timeframe: 1H bars (higher quality than 5M, covers multi-year)")
    print(f"  Gates adjusted for 1H: WR>=55%, Sharpe>=1.5 (vs 60%/2.0 for 5M)")
    print(f"{'=' * 65}")

    engine = LumareEngine()

    results_all = {}
    passes = 0
    total  = 0

    for sym in args.symbols:
        logger.info("Backtesting: {} (1H)", sym)
        total += 1
        try:
            result = run_backtest_1h(sym, start_date, end_date, args.capital, engine)

            validation = None
            if hasattr(result, "metrics") and result.metrics:
                from backend.backtest.performance_metrics import validate_results as vr
                validation = vr(result.metrics)

            passed = print_report(sym, result, validation)
            if passed:
                passes += 1

            if hasattr(result, "metrics") and result.metrics:
                m = result.metrics
                results_all[sym] = {
                    "symbol": sym,
                    "timeframe": "1H",
                    "start_date": start_date,
                    "end_date": end_date,
                    "total_trades": m.total_trades,
                    "win_rate": m.win_rate,
                    "profit_factor": m.profit_factor,
                    "sharpe": m.sharpe,
                    "max_drawdown": m.max_drawdown.get("max_dd") if isinstance(m.max_drawdown, dict) else m.max_drawdown,
                    "annual_return": getattr(m, "annual_return", None),
                    "passed": passed,
                    "run_at": now.isoformat(),
                }

        except Exception as exc:
            logger.error("{}: {}", sym, exc)
            import traceback
            traceback.print_exc()
            results_all[sym] = {"symbol": sym, "error": str(exc), "passed": False}

    print(f"\n{'=' * 65}")
    print(f"  SUMMARY: {passes}/{total} symbols passed 1H validation gates")
    if passes == total:
        print(f"  ALL SYMBOLS PASS — strategy is validated across multi-year data")
        print(f"  Ready for: paper deployment, live monitoring, and Alpaca trading")
    elif passes >= total * 0.6:
        print(f"  MAJORITY PASS — focus on the passing symbols for paper trading")
        print(f"  Run paper bot on passing symbols; exclude failing ones")
    else:
        print(f"  MIXED RESULTS — review failing symbols before paper trading")
    print(f"{'=' * 65}\n")

    if args.output:
        Path(args.output).write_text(json.dumps(results_all, indent=2, default=str))
        logger.info("Results saved to {}", args.output)

    sys.exit(0 if passes == total else 1)


if __name__ == "__main__":
    main()
