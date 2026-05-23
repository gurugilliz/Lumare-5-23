"""
build_labeled_dataset.py — Stage 1 of scoring calibration.

For each ticker in the universe, pulls historical daily bars, computes
ATR, and produces 0/1/NaN labels for each playbook (trend, reversion,
breakout), both long and short directions.

Output: data/labeled/<ticker>.parquet

Usage:  python scripts/build_labeled_dataset.py
        python scripts/build_labeled_dataset.py --period 10y --tickers SPY,QQQ
"""
from __future__ import annotations

import argparse
import json
import logging
import sys
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd
import yfinance as yf

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend.backtest.labeler import (
    PLAYBOOKS,
    compute_atr,
    label_all_playbooks,
    playbook_summary,
)

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
log = logging.getLogger("build_labeled_dataset")

DEFAULT_UNIVERSE = [
    "SPY", "QQQ", "IWM", "DIA",
    "NVDA", "AAPL", "MSFT",
    "SOXL", "TLT", "GLD",
    "BTC-USD",
]

OUTPUT_DIR = Path("data/labeled")


def fetch_ohlcv(ticker: str, period: str, interval: str) -> pd.DataFrame:
    df = yf.Ticker(ticker).history(period=period, interval=interval, auto_adjust=True)
    if df.empty:
        return df
    df.columns = [c.lower() for c in df.columns]
    df = df[["open", "high", "low", "close", "volume"]].copy()
    df.index.name = "timestamp"
    return df


def build_for_ticker(
    ticker: str,
    period: str,
    interval: str,
    directions: tuple[str, ...],
) -> dict | None:
    df = fetch_ohlcv(ticker, period, interval)
    if df.empty or len(df) < 50:
        log.warning("%s: only %d bars, skipping", ticker, len(df))
        return None

    labels = label_all_playbooks(df, directions=directions)
    merged = df.join(labels)

    # Summary per playbook × direction
    summary: dict = {
        "ticker": ticker,
        "period": period,
        "interval": interval,
        "n_bars": len(merged),
        "first_bar": merged.index[0].isoformat(),
        "last_bar": merged.index[-1].isoformat(),
        "labels": {},
    }
    for col in [c for c in merged.columns if c.startswith("label_")]:
        s = merged[col]
        resolvable = s.notna().sum()
        wins = int((s == 1).sum())
        losses = int((s == 0).sum())
        base_rate = wins / resolvable if resolvable > 0 else 0.0
        summary["labels"][col] = {
            "resolvable_bars": int(resolvable),
            "wins": wins,
            "losses": losses,
            "base_rate": round(base_rate, 4),
        }

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = OUTPUT_DIR / f"{ticker.replace('-', '_')}.parquet"
    merged.to_parquet(out_path)
    log.info("%s -> %s  (%d bars)", ticker, out_path, len(merged))
    return summary


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--period", default="5y")
    parser.add_argument("--interval", default="1d")
    parser.add_argument("--tickers", default=",".join(DEFAULT_UNIVERSE))
    parser.add_argument("--directions", default="long",
                        help="Comma-separated: long,short")
    args = parser.parse_args()

    tickers = [t.strip() for t in args.tickers.split(",") if t.strip()]
    directions = tuple(d.strip() for d in args.directions.split(","))

    log.info("Playbooks: %s", list(PLAYBOOKS.keys()))
    log.info("Directions: %s", directions)
    log.info("Tickers (%d): %s", len(tickers), tickers)

    all_summaries = []
    for t in tickers:
        try:
            s = build_for_ticker(t, args.period, args.interval, directions)
            if s is not None:
                all_summaries.append(s)
        except Exception as e:
            log.warning("%s: %s", t, e)

    if not all_summaries:
        log.error("No datasets built.")
        return 1

    # Aggregate base rates per playbook/direction across the universe
    agg: dict[str, dict[str, int]] = {}
    for s in all_summaries:
        for lbl, stats in s["labels"].items():
            a = agg.setdefault(lbl, {"resolvable_bars": 0, "wins": 0, "losses": 0})
            a["resolvable_bars"] += stats["resolvable_bars"]
            a["wins"] += stats["wins"]
            a["losses"] += stats["losses"]
    for lbl, a in agg.items():
        a["base_rate"] = round(a["wins"] / a["resolvable_bars"], 4) if a["resolvable_bars"] else 0.0

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "period": args.period,
        "interval": args.interval,
        "directions": list(directions),
        "playbook_definitions": playbook_summary(),
        "per_ticker": all_summaries,
        "universe_totals": agg,
    }
    report_path = OUTPUT_DIR / "dataset_summary.json"
    with report_path.open("w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, default=str)
    log.info("Summary -> %s", report_path)

    log.info("=" * 60)
    log.info("UNIVERSE BASE RATES:")
    for lbl, a in sorted(agg.items()):
        log.info("  %-32s  %d wins / %d resolvable = %.3f",
                 lbl, a["wins"], a["resolvable_bars"], a["base_rate"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
