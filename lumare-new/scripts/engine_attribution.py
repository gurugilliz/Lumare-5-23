#!/usr/bin/env python3
"""
engine_attribution.py — Which signal engines actually predict outcomes?

The 2026-06-10 audit found the composite conviction score barely separates
winners from losers (<1.5 pts). This script decomposes that: it runs honest
backtests and, for each of the 5 engines (trend / momentum / structure /
flow / macro), measures whether that engine's raw score at entry predicted
the trade's outcome.

Per engine, per symbol set:
  - mean score in winning vs losing trades (separation)
  - point-biserial correlation between score and win/loss
  - win rate when the engine read strong (>60) vs weak (<40)
  - PnL-weighted score correlation

This is MEASUREMENT, not tuning. The output tells you which engines to
investigate; changing weights based on it must follow the pre-registration
rules in docs/PARAMS_MANIFEST.md.

Usage:
    python scripts/engine_attribution.py --symbols QQQ SPY --start 2021-06-01 --end 2026-05-29
    python scripts/engine_attribution.py --symbols BTCUSDT ETHUSDT --start 2024-01-01 --end 2026-05-31
"""

import argparse
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import numpy as np
from loguru import logger

from backend.main import LumareEngine
from backend.backtest.replay_engine import ReplayEngine

ENGINES = ["trend", "momentum", "structure", "flow", "macro"]


def point_biserial(scores: list[float], outcomes: list[int]) -> float | None:
    """Correlation between a continuous score and a binary outcome."""
    if len(scores) < 8 or len(set(outcomes)) < 2:
        return None
    s = np.asarray(scores, dtype=float)
    o = np.asarray(outcomes, dtype=float)
    if s.std() == 0:
        return None
    return float(np.corrcoef(s, o)[0, 1])


def analyze(trades: list[dict]) -> dict:
    rows = {}
    usable = [t for t in trades if t.get("components_at_entry")]
    for name in ENGINES:
        scores, outcomes, pnls = [], [], []
        for t in usable:
            comp = t["components_at_entry"]
            if name not in comp:
                continue
            scores.append(float(comp[name]))
            outcomes.append(1 if t.get("pnl", 0) > 0 else 0)
            pnls.append(float(t.get("pnl", 0)))

        if not scores:
            rows[name] = {"n": 0}
            continue

        win_scores = [s for s, o in zip(scores, outcomes) if o == 1]
        loss_scores = [s for s, o in zip(scores, outcomes) if o == 0]
        strong = [(o, p) for s, o, p in zip(scores, outcomes, pnls) if s > 60]
        weak = [(o, p) for s, o, p in zip(scores, outcomes, pnls) if s < 40]

        pnl_corr = None
        if len(scores) >= 8 and np.std(scores) > 0 and np.std(pnls) > 0:
            pnl_corr = float(np.corrcoef(scores, pnls)[0, 1])

        rows[name] = {
            "n": len(scores),
            "mean_score_winners": round(float(np.mean(win_scores)), 1) if win_scores else None,
            "mean_score_losers": round(float(np.mean(loss_scores)), 1) if loss_scores else None,
            "separation": round(float(np.mean(win_scores)) - float(np.mean(loss_scores)), 2)
            if win_scores and loss_scores else None,
            "point_biserial_r": round(point_biserial(scores, outcomes), 3)
            if point_biserial(scores, outcomes) is not None else None,
            "pnl_correlation": round(pnl_corr, 3) if pnl_corr is not None else None,
            "winrate_when_strong_gt60": round(sum(o for o, _ in strong) / len(strong), 3) if strong else None,
            "n_strong": len(strong),
            "winrate_when_weak_lt40": round(sum(o for o, _ in weak) / len(weak), 3) if weak else None,
            "n_weak": len(weak),
        }
    rows["_meta"] = {
        "total_trades": len(trades),
        "trades_with_components": len(usable),
    }
    return rows


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--symbols", nargs="+", required=True)
    parser.add_argument("--start", required=True)
    parser.add_argument("--end", required=True)
    parser.add_argument("--capital", type=float, default=100_000.0)
    parser.add_argument("--output", default="data/engine_attribution.json")
    args = parser.parse_args()

    logger.remove()
    logger.add(sys.stderr, level="INFO")

    engine = LumareEngine()
    all_trades: list[dict] = []
    per_symbol: dict[str, dict] = {}

    for symbol in args.symbols:
        replay = ReplayEngine(
            settings=engine.settings,
            storage=engine.storage,
            regime_engine=engine.regime_engine,
            scoring_engine=engine.scoring_engine,
            risk_engine=engine.risk_engine,
            portfolio_engine=engine.portfolio_engine,
            equity_governor=engine.equity_governor,
        )
        result = replay.run(symbol, args.start, args.end, args.capital)
        all_trades.extend(result.trades)
        per_symbol[symbol] = analyze(result.trades)

    combined = analyze(all_trades)

    # Write results BEFORE printing — a console encoding hiccup must never
    # cost a 10-minute computation (it did once: cp1252 vs U+2212).
    out = {"combined": combined, "per_symbol": per_symbol,
           "symbols": args.symbols, "start": args.start, "end": args.end}
    Path(args.output).write_text(json.dumps(out, indent=2))

    print("\n" + "=" * 76)
    print("  PER-ENGINE ATTRIBUTION — does each engine's score predict outcomes?")
    print(f"  {', '.join(args.symbols)} | {args.start} -> {args.end}")
    print("=" * 76)
    header = f"  {'engine':<10} {'n':>4} {'win-avg':>8} {'loss-avg':>9} {'sep':>6} {'r(win)':>7} {'r(pnl)':>7} {'WR>60':>6} {'WR<40':>6}"
    print(header)
    print("  " + "-" * 72)
    for name in ENGINES:
        r = combined.get(name, {})
        if not r.get("n"):
            print(f"  {name:<10} {'0':>4}  (no component data)")
            continue
        fmt = lambda v, pct=False: ("--" if v is None else (f"{v:.0%}" if pct else f"{v}"))
        print(
            f"  {name:<10} {r['n']:>4} {fmt(r['mean_score_winners']):>8} {fmt(r['mean_score_losers']):>9} "
            f"{fmt(r['separation']):>6} {fmt(r['point_biserial_r']):>7} {fmt(r['pnl_correlation']):>7} "
            f"{fmt(r['winrate_when_strong_gt60'], True):>6} {fmt(r['winrate_when_weak_lt40'], True):>6}"
        )
    print("  " + "-" * 72)
    print("  sep      = mean winner score - mean loser score (predictive if clearly > 0)")
    print("  r(win)   = point-biserial correlation with win/loss")
    print("  r(pnl)   = correlation with trade PnL")
    print("  WR>60/<40 = win rate when this engine read strong / weak")
    print("  An engine with sep ~0 and r ~0 is adding noise, not signal.")
    print("=" * 76 + "\n")
    print(f"Full results written to {args.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
