#!/usr/bin/env python3
"""
test_engine.py
==============
Runs the Lumare analysis engine against four representative instruments:
    NVDA    — high-momentum tech stock
    AAPL    — large-cap blue chip
    BTC-USD — crypto asset
    SPY     — broad market ETF

Usage:
    python test_engine.py                 # daily bars for all four
    python test_engine.py --tf 1wk        # weekly bars
    python test_engine.py --ticker TSLA   # add an extra ticker
"""

import argparse
import json
import sys
import time
from typing import Optional

try:
    from lumare_engine import analyze, to_json
except ImportError as e:
    print(f"\n[ERROR] Could not import lumare_engine: {e}")
    print("Make sure lumare_engine.py is in the same directory and dependencies are installed.")
    print("  pip install yfinance pandas numpy\n")
    sys.exit(1)


# ── Default test suite ──────────────────────────────────────────────────────

DEFAULT_TICKERS = ["NVDA", "AAPL", "BTC-USD", "SPY"]


# ── Helpers ─────────────────────────────────────────────────────────────────

def _signal_colour(signal: str) -> str:
    """Return a simple ASCII tag reflecting the signal bias."""
    signal_upper = signal.upper()
    if "STRONG LONG" in signal_upper:   return "  ▲▲ STRONG LONG"
    if "LONG"        in signal_upper:   return "  ▲  LONG"
    if "WATCH"       in signal_upper:   return "  ◆  WATCH"
    if "NO TRADE"    in signal_upper:   return "  ──  NO TRADE"
    if "STRONG SHORT" in signal_upper:  return "  ▼▼ STRONG SHORT"
    if "SHORT"       in signal_upper:   return "  ▼  SHORT"
    if "ERROR"       in signal_upper:   return "  ✗  ERROR"
    return f"  ?  {signal}"


def _checklist_table(checklist: list) -> str:
    """Format the checklist as a compact ASCII table."""
    rows = []
    for item in checklist:
        mark  = "✓" if item["pass"] else "✗"
        pts   = f"+{item['points']}" if item["pass"] and item["points"] > 0 else ""
        rows.append(f"    [{mark}] {item['label']:<46} {pts:>4}  {item['value']}")
    return "\n".join(rows)


def _summary_table(results: list) -> None:
    """Print a single comparison table for all analysed tickers."""
    cols = ["Ticker", "Signal", "Score", "Stage", "Wyckoff", "RSI", "Stack", "Entry", "Stop", "Target"]
    widths = [8, 16, 6, 18, 24, 6, 12, 10, 10, 10]

    header = "  " + "  ".join(f"{c:<{w}}" for c, w in zip(cols, widths))
    sep    = "  " + "  ".join("─" * w for w in widths)

    print("\n" + "═" * 110)
    print("  LUMARE  —  COMPARISON SUMMARY")
    print("═" * 110)
    print(header)
    print(sep)

    for r in results:
        if "error" in r:
            row = [r["ticker"], "ERROR", "--", "--", "--", "--", "--", "--", "--", "--"]
        else:
            stage_str  = r["stage"]["description"][:17]
            wy_str     = f"{r['wyckoff']['scheme'].title()[:6]} Ph.{r['wyckoff']['phase']}"
            row = [
                r["ticker"],
                r["signal"],
                str(r["score"]),
                stage_str,
                wy_str,
                f"{r['indicators']['rsi']:.1f}",
                r["indicators"]["stack"][:11],
                f"${r['entry']:,.2f}",
                f"${r['stop']:,.2f}",
                f"${r['target']:,.2f}",
            ]
        print("  " + "  ".join(f"{v:<{w}}" for v, w in zip(row, widths)))

    print("═" * 110 + "\n")


# ── Per-ticker detailed print ────────────────────────────────────────────────

def print_detailed(result: dict) -> None:
    """Pretty-print a single result dict with checklist and narrative."""
    if "error" in result:
        print(f"\n  ✗  {result['ticker']} — {result['error']}\n")
        return

    W = 70
    ticker  = result["ticker"]
    signal  = result["signal"]
    score   = result["score"]
    stage   = result["stage"]
    wyckoff = result["wyckoff"]
    ind     = result["indicators"]

    print(f"\n{'━' * W}")
    print(f"  {ticker}  [{result['timeframe']}]   {_signal_colour(signal)}   {score}/100")
    print(f"{'━' * W}")

    print(f"  Entry  ${result['entry']:>10,.2f}   "
          f"Stop  ${result['stop']:>10,.2f}   "
          f"Target  ${result['target']:>10,.2f}   R/R 2:1")

    print(f"\n  Weinstein : {stage['description']}  "
          f"(SMA30w ${stage['sma_30w']:,.2f}, slope {stage['sma_slope_pct']:+.2f}%)")
    print(f"  Wyckoff   : {wyckoff['scheme'].title()} Phase {wyckoff['phase']}  — "
          f"{wyckoff['phase_description']}")

    events = wyckoff.get("events", [])
    if events:
        ev_str = "  ".join(f"{e['event']}@${e['price']:,.2f}" for e in events)
        print(f"  Events    : {ev_str}")

    print(f"\n  RSI {ind['rsi']:.1f} ({ind['rsi_zone']})   "
          f"MACD {'▲' if ind['macd_bullish'] else '▼'} {ind['macd_hist_direction']}   "
          f"OBV {'↑' if ind['obv_rising'] else '↓'}   "
          f"CMF {ind['cmf']:+.3f}   "
          f"ATR ${ind['atr']:.2f} ({ind['atr_pct']:.1f}%)")
    print(f"  TTM Squeeze {'ON' if ind['ttm_squeeze_on'] else 'OFF'} "
          f"({ind['ttm_squeeze_bars']}b)  momentum {ind['ttm_momentum_direction']}  "
          f"{'FIRED BULL! ' if ind['ttm_squeeze_fired_bull'] else ''}"
          f"{'FIRED BEAR! ' if ind['ttm_squeeze_fired_bear'] else ''}")
    print(f"  Stack: {ind['stack'].upper()}   "
          f"EMA21 ${ind['ema21']:,.2f}  EMA50 ${ind['ema50']:,.2f}  "
          f"SMA200 ${ind['sma200']:,.2f}" if ind['sma200'] else
          f"  Stack: {ind['stack'].upper()} (SMA200 not available)")
    print(f"  Volume: {ind['volume_ratio']:.2f}× avg  {'▲ STRONG' if ind['volume_strong'] else ''}")

    ict = result["ict"]
    ict_items = []
    if ict["bull_ob_respected"]:
        ob = ict["bull_order_block"]
        ict_items.append(f"Bull OB ${ob['bottom']:,.2f}–${ob['top']:,.2f} (respected)")
    if ict["bear_ob_respected"]:
        ob = ict["bear_order_block"]
        ict_items.append(f"Bear OB ${ob['bottom']:,.2f}–${ob['top']:,.2f} (respected)")
    if ict["fvg_below_price"] and ict["nearest_bull_fvg"]:
        fvg = ict["nearest_bull_fvg"]
        ict_items.append(f"Bull FVG ${fvg['bottom']:,.2f}–${fvg['top']:,.2f} below")
    if ict["liquidity_sweep_bull"]:
        ict_items.append("Liquidity sweep (bullish)")
    if ict["liquidity_sweep_bear"]:
        ict_items.append("Liquidity sweep (bearish)")
    if ict["mss_bull"]:
        ict_items.append("MSS Bullish")
    if ict["mss_bear"]:
        ict_items.append("MSS Bearish")

    if ict_items:
        print(f"\n  ICT: " + "  |  ".join(ict_items))

    # Checklist
    print(f"\n  CONVICTION CHECKLIST  ({result['score']}/100)")
    print(_checklist_table(result["checklist"]))

    # Early warnings
    if result["early_warnings"]:
        print(f"\n  EARLY WARNINGS:")
        for w in result["early_warnings"]:
            print(f"    ⚡ {w}")

    # Narrative
    print(f"\n  NARRATIVE:")
    words = result["narrative"].split()
    line  = "  "
    for word in words:
        if len(line) + len(word) + 1 > W:
            print(line)
            line = "  " + word + " "
        else:
            line += word + " "
    if line.strip():
        print(line)

    print(f"{'━' * W}")


# ── Main ─────────────────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(
        description="Lumare Signal Engine — Test Runner",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  python test_engine.py
  python test_engine.py --tf 1wk
  python test_engine.py --ticker MSFT --ticker AMZN
  python test_engine.py --json out.json
        """,
    )
    parser.add_argument(
        "--tf", "--timeframe",
        default="1d",
        help="yfinance interval: 1d, 1wk, 1h, etc. (default: 1d)",
    )
    parser.add_argument(
        "--ticker",
        action="append",
        dest="extra_tickers",
        default=[],
        metavar="SYM",
        help="Add an extra ticker (can be used multiple times)",
    )
    parser.add_argument(
        "--only",
        action="append",
        dest="only_tickers",
        default=[],
        metavar="SYM",
        help="Only run these tickers (replaces defaults)",
    )
    parser.add_argument(
        "--json",
        metavar="FILE",
        help="Write all results to a JSON file",
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="Skip per-ticker detailed output; show only summary table",
    )
    args = parser.parse_args()

    timeframe = args.tf
    tickers   = args.only_tickers if args.only_tickers else DEFAULT_TICKERS + args.extra_tickers

    print(f"\n{'═' * 70}")
    print(f"  LUMARE ENGINE — TEST RUN")
    print(f"  Timeframe : {timeframe}")
    print(f"  Tickers   : {', '.join(tickers)}")
    print(f"{'═' * 70}")

    all_results = []

    for i, ticker in enumerate(tickers):
        if i > 0:
            # Small courtesy delay to avoid rate-limiting yfinance
            time.sleep(1.5)

        try:
            result = analyze(ticker, timeframe)
        except Exception as exc:
            result = {
                "ticker":    ticker,
                "timeframe": timeframe,
                "error":     str(exc),
                "signal":    "ERROR",
                "score":     0,
            }
            print(f"  ✗ Exception for {ticker}: {exc}")

        all_results.append(result)

        if not args.quiet:
            print_detailed(result)

    # Summary comparison table
    _summary_table(all_results)

    # Optionally write JSON
    if args.json:
        try:
            from lumare_engine import to_json as _to_json
            with open(args.json, "w", encoding="utf-8") as f:
                f.write(_to_json({"results": all_results}, indent=2))
            print(f"  JSON written to: {args.json}\n")
        except Exception as exc:
            print(f"  Could not write JSON: {exc}\n")


if __name__ == "__main__":
    main()
