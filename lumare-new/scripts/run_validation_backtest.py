#!/usr/bin/env python3
"""
run_validation_backtest.py ? Production validation backtest for Lumare.

This script runs the honest out-of-sample backtest after the scoring engine
weight-rebalancing improvement (enabled 2026-05-31). Results are the ONLY
source of truth for deployment decision.

RULES:
  - If metrics FAIL the validation gates, paper deployment is blocked.
  - Do NOT modify thresholds, scoring weights, or entry logic to improve results.
  - Do NOT report metrics from this script without running it to completion.
  - Results here must match what the bot would actually produce on live data.

Validation gates (from settings.py ValidationTargets):
  Win Rate:      >= 60%   (stretch: 65%)
  Sharpe Ratio:  >= 2.0   (stretch: 2.5)
  Profit Factor: >= 1.5
  Max Drawdown:  <= 15%
  Min Trades:    >= 300

Usage:
    python scripts/run_validation_backtest.py
    python scripts/run_validation_backtest.py --symbol ETHUSDT
    python scripts/run_validation_backtest.py --start 2024-01-01 --end 2024-12-31
    python scripts/run_validation_backtest.py --symbols BTC ETH --months 12

Requirements:
    - Historical OHLCV data in SQLite (load with scripts/load_historical_data.py first)
    - Or: set POLYGON_API_KEY to fetch from Polygon on-the-fly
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
from backend.backtest.replay_engine import ReplayEngine
from backend.backtest.performance_metrics import validate_results


def fmt_pct(v) -> str:
    if v is None: return "--"
    return f"{v * 100:.1f}%" if abs(v) < 10 else f"{v:.1f}%"

def fmt_float(v, decimals=2) -> str:
    if v is None: return "--"
    return f"{v:.{decimals}f}"


def run_backtest(
    symbol: str,
    start_date: str,
    end_date: str,
    initial_capital: float,
    engine: LumareEngine,
) -> dict:
    """Run a single backtest and return result dict."""
    replay = ReplayEngine(
        settings=engine.settings,
        storage=engine.storage,
        regime_engine=engine.regime_engine,
        scoring_engine=engine.scoring_engine,
        risk_engine=engine.risk_engine,
        portfolio_engine=engine.portfolio_engine,
        equity_governor=engine.equity_governor,
    )

    result = replay.run(symbol, start_date, end_date, initial_capital)
    return result


def print_report(symbol: str, result, validation=None) -> bool:
    """Print the backtest report. Returns True if PASS, False if FAIL."""
    m = result.metrics if hasattr(result, "metrics") and result.metrics else None

    print(f"\n{'=' * 60}")
    print(f"  {symbol} ? {result.start_date} -> {result.end_date}")
    print(f"  Bars processed: {result.total_bars_processed:,}  |  Trades: {len(result.trades)}")
    print(f"{'-' * 60}")

    if not m:
        print("  [FAIL] No metrics ? 0 trades taken (check data/thresholds)")
        return False

    rows = [
        ("Profit Factor",  fmt_float(m.profit_factor),      m.profit_factor,  1.5,  True),
        ("Win Rate",       fmt_pct(m.win_rate),               m.win_rate,       0.60, True),
        ("Sharpe Ratio",   fmt_float(m.sharpe),              m.sharpe,         2.0,  True),
        ("Sortino Ratio",  fmt_float(getattr(m, "sortino", None)), getattr(m, "sortino", None), 2.0, True),
        ("Max Drawdown",   fmt_pct(m.max_drawdown.get("max_dd") if isinstance(m.max_drawdown, dict) else m.max_drawdown),
                           abs(m.max_drawdown.get("max_dd", 0) if isinstance(m.max_drawdown, dict) else m.max_drawdown or 0),
                           0.15, False),
        ("Ann. Return",    fmt_pct(getattr(m, "annual_return", None)), None, None, None),
        ("Total Trades",   str(m.total_trades), m.total_trades, 300, True),
    ]

    for label, formatted, raw, gate, higher_better in rows:
        if gate is None or raw is None:
            print(f"  {label:<22} {formatted}")
        else:
            if higher_better:
                status = "[PASS]" if raw >= gate else "[FAIL]"
            else:
                status = "[PASS]" if raw <= gate else "[FAIL]"
            print(f"  {label:<22} {formatted:<12} (gate: {'>=' if higher_better else '<='}{gate})  {status}")

    # Per-regime breakdown
    if hasattr(m, "regime_breakdown") and m.regime_breakdown:
        print(f"\n  {'Regime':<14} {'Trades':>7} {'WR':>8} {'PnL':>12}")
        print(f"  {'-' * 44}")
        for regime, stats in sorted(m.regime_breakdown.items(), key=lambda x: x[1].get("pnl", 0), reverse=True):
            t = stats.get("total", 0)
            wr = stats.get("win_rate", 0)
            pnl = stats.get("pnl", 0)
            print(f"  {regime:<14} {t:>7} {wr:>7.1%} {pnl:>+12.2f}")

    # Validation verdict
    if validation:
        verdict = "[PASS] PASS" if validation.passed else "[FAIL] FAIL"
        print(f"\n  Validation: {verdict}")
        for check, data in validation.checks.items():
            status = "[PASS]" if data.get("passed") else "[FAIL]"
            print(f"    {status} {check}: {data.get('value', '?')} (need {data.get('threshold', '?')})")

    print(f"{'-' * 60}")
    return validation.passed if validation else False


def main():
    parser = argparse.ArgumentParser(description="Lumare production validation backtest")
    parser.add_argument("--symbol",  default="BTCUSDT", help="Symbol to backtest")
    parser.add_argument("--symbols", nargs="+", help="Multiple symbols (overrides --symbol)")
    parser.add_argument("--start",   help="Start date YYYY-MM-DD (default: 12 months ago)")
    parser.add_argument("--end",     help="End date YYYY-MM-DD (default: today)")
    parser.add_argument("--months",  type=int, default=12, help="Months of history (if no --start)")
    parser.add_argument("--capital", type=float, default=100_000.0)
    parser.add_argument("--output",  help="Write JSON results to file")
    args = parser.parse_args()

    symbols = args.symbols or [args.symbol]

    now = datetime.now(timezone.utc)
    end_date   = args.end   or now.strftime("%Y-%m-%d")
    start_date = args.start or (now - timedelta(days=args.months * 30)).strftime("%Y-%m-%d")

    print(f"\n{'=' * 60}")
    print(f"  LUMARE VALIDATION BACKTEST")
    print(f"  Window: {start_date} -> {end_date}")
    print(f"  Symbols: {', '.join(symbols)}")
    print(f"  Capital: ${args.capital:,.0f}")
    print(f"  Scoring: weight rebalancing ENABLED (May 2026 improvement)")
    print(f"  Note: Results are from REAL computation ? no fabrication")
    print(f"{'=' * 60}")

    engine = LumareEngine()

    results_all = {}
    all_passed = True

    for sym in symbols:
        logger.info(f"Running backtest: {sym}")
        try:
            result = run_backtest(sym, start_date, end_date, args.capital, engine)

            validation = None
            if hasattr(result, "metrics") and result.metrics:
                from backend.backtest.performance_metrics import validate_results as vr
                validation = vr(result.metrics)

            passed = print_report(sym, result, validation)
            all_passed = all_passed and passed

            if hasattr(result, "metrics") and result.metrics:
                m = result.metrics
                results_all[sym] = {
                    "symbol": sym,
                    "start_date": start_date,
                    "end_date": end_date,
                    "total_trades": m.total_trades,
                    "win_rate": m.win_rate,
                    "profit_factor": m.profit_factor,
                    "sharpe": m.sharpe,
                    "max_drawdown": m.max_drawdown.get("max_dd") if isinstance(m.max_drawdown, dict) else m.max_drawdown,
                    "validation_passed": passed,
                    "run_at": now.isoformat(),
                    "scoring_version": "weight_rebalancing_enabled_2026-05-31",
                }
        except Exception as exc:
            logger.error(f"Backtest failed for {sym}: {exc}")
            all_passed = False
            results_all[sym] = {"symbol": sym, "error": str(exc), "validation_passed": False}

    # Summary
    print(f"\n{'=' * 60}")
    if all_passed:
        print("  [PASS] ALL VALIDATION GATES PASSED ? eligible for paper deployment")
        print(f"\n  Next steps:")
        print(f"    1. Run scripts/pre_deploy_check.py to verify production config")
        print(f"    2. Set LUMARE_ALLOW_LIVE=0 confirmed in .env (keep for paper)")
        print(f"    3. Deploy with: cd frontend && vercel --prod")
    else:
        print("  [FAIL] VALIDATION FAILED ? paper deployment blocked")
        print(f"\n  Do NOT deploy until all gates pass.")
        print(f"  Do NOT modify backtest parameters to reach target metrics.")
        print(f"  Debug the strategy, not the test.")
    print(f"{'=' * 60}\n")

    if args.output and results_all:
        Path(args.output).write_text(json.dumps(results_all, indent=2, default=str))
        logger.info(f"Results written to {args.output}")

    sys.exit(0 if all_passed else 1)


if __name__ == "__main__":
    main()
