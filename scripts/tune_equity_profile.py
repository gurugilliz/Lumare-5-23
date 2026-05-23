"""
tune_equity_profile.py — Grid-search variants of the equity AssetProfile
on the 7 required symbols (MSFT, GOOGL, NVDA, AAPL, TSLA, SPY, QQQ) across
a 60-day 5m window.

Phase 4.6 closure criterion (a) requires each of the 7 equities to generate
≥20 trades/year on the chosen profile. 60 days ≈ 60/252 of a trading year,
so the equivalent threshold over our window is:
    20 × (60/252) ≈ 4.76 trades  →  ≥5 trades per 60-day window.

Ranking:
    score = min(trades_per_window / 5.0, 1.0) * 0.5     # trade-frequency gate
          + clamp(profit_factor, 0, 2.5) / 2.5 * 0.3    # PF
          + clamp(sharpe, -2, 3) / 3 * 0.2              # Sharpe
  (averaged across 7 symbols)

Writes per-variant-per-symbol metrics to data/equity_tuning_report.json
and prints a ranked table.

Usage:
    python scripts/tune_equity_profile.py
"""
from __future__ import annotations

import json
import os
import sys
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from loguru import logger

from backend.main import LumareEngine
from backend.core.asset_profiles import EQUITY_PROFILE, PROFILES
from backend.backtest.replay_engine import ReplayEngine


SYMBOLS = ["SPY", "QQQ", "AAPL", "MSFT", "NVDA", "GOOGL", "TSLA"]

# (label, threshold, stop_mult, rr_ratio, trailing_mult, short_bonus, regime_mode)
VARIANTS: list[tuple[str, int, float, float, float, int, str]] = [
    ("baseline",            62, 2.2, 2.8, 2.2, 6, "strict"),
    ("threshold_58",        58, 2.2, 2.8, 2.2, 6, "strict"),
    ("threshold_55",        55, 2.2, 2.8, 2.2, 6, "strict"),
    ("permissive_58",       58, 2.2, 2.8, 2.2, 6, "permissive"),
    ("permissive_55",       55, 2.2, 2.8, 2.2, 6, "permissive"),
    ("stop_2.5_rr_3.0",     58, 2.5, 3.0, 2.2, 6, "permissive"),
    ("stop_1.8_rr_2.5",     58, 1.8, 2.5, 1.8, 6, "permissive"),
    ("tight_trail_1.5",     58, 2.2, 2.8, 1.5, 6, "permissive"),
    ("no_shorts_60",        60, 2.2, 2.8, 2.2, 100, "permissive"),  # effective short-block
    ("aggressive_55_rr25",  55, 1.8, 2.5, 1.5, 6, "permissive"),
    ("aggressive_50_rr25",  50, 1.8, 2.5, 1.5, 6, "permissive"),
    ("aggressive_52_rr22",  52, 1.6, 2.2, 1.4, 6, "permissive"),
]


def _safe_dd_pct(m) -> float:
    if m is None:
        return 0.0
    dd = m.max_drawdown
    if isinstance(dd, dict):
        return float(dd.get("max_dd", 0.0)) * 100.0
    return float(dd or 0.0) * 100.0


def _score_variant(metrics_rows: list[dict]) -> float:
    """Average multi-metric score across the symbols.
    Heavy weight on trade-frequency gate, then PF, then Sharpe."""
    if not metrics_rows:
        return 0.0
    parts = []
    for m in metrics_rows:
        trades = m.get("trades", 0)
        pf = m.get("pf") or 0.0
        sh = m.get("sharpe") or 0.0
        freq = min(trades / 5.0, 1.0)                   # 5 trades = full credit
        pf_s = max(0.0, min(pf, 2.5)) / 2.5
        sh_s = max(-2.0, min(sh, 3.0)) / 3.0
        parts.append(0.5 * freq + 0.3 * pf_s + 0.2 * sh_s)
    return sum(parts) / len(parts)


def main() -> int:
    engine = LumareEngine()
    end = datetime.now(timezone.utc)
    start = end - timedelta(days=55)   # keep some breathing room inside the 60d window
    start_str = start.strftime("%Y-%m-%d")
    end_str = end.strftime("%Y-%m-%d")

    logger.info("Equity tuning window: {} → {} ({} symbols)", start_str, end_str, len(SYMBOLS))
    logger.info("Variants: {}", len(VARIANTS))

    report = {
        "started_at": datetime.now(timezone.utc).isoformat(),
        "start": start_str,
        "end":   end_str,
        "symbols": SYMBOLS,
        "variants": [],
    }

    for (label, thr, stop_m, rr, trail, sb, regime_mode) in VARIANTS:
        # Also keep the PROFILES registry in sync for any V1 code paths that
        # happen to read from it (scanner, unified_engine).
        variant_profile = replace(
            EQUITY_PROFILE,
            name=f"equity_{label}",
            score_threshold=thr,
            stop_atr_mult=stop_m,
            rr_ratio=rr,
            trailing_mult=trail,
            short_threshold_bonus=sb,
            regime_mode=regime_mode,
        )
        PROFILES["equity"] = variant_profile

        # ReplayEngine currently reads thresholds from class-level constants,
        # not from AssetProfile. Patch the class attrs so each variant actually
        # affects the backtest. (Phase 5 should wire AssetProfile directly.)
        ReplayEngine.SCORE_THRESHOLD       = thr
        ReplayEngine.STOP_ATR_MULT         = stop_m
        ReplayEngine.RR_RATIO              = rr
        ReplayEngine.TRAILING_MULT         = trail
        ReplayEngine.SHORT_THRESHOLD_BONUS = sb

        logger.info("=" * 70)
        logger.info("VARIANT '{}' | thr={} stop={} rr={} trail={} sb={} regime={}",
                    label, thr, stop_m, rr, trail, sb, regime_mode)
        logger.info("=" * 70)

        per_symbol: list[dict] = []
        for sym in SYMBOLS:
            try:
                result = engine.run_backtest(
                    symbol=sym,
                    start_date=start_str,
                    end_date=end_str,
                    initial_capital=100_000.0,
                )
            except Exception as exc:
                logger.warning("  {} backtest FAILED: {}", sym, exc)
                per_symbol.append({"symbol": sym, "error": str(exc)[:200]})
                continue

            m = result.metrics
            n_trades = len(result.trades or [])
            row = {
                "symbol":     sym,
                "trades":     n_trades,
                "win_rate":   round(m.win_rate, 4)      if m else 0.0,
                "pf":         round(m.profit_factor, 4) if m else 0.0,
                "sharpe":     round(m.sharpe, 4)        if m else 0.0,
                "total_ret":  round(m.total_return * 100, 2) if m else 0.0,
                "max_dd_pct": round(_safe_dd_pct(m), 2),
            }
            per_symbol.append(row)
            logger.info("  {:6s}  trades={:2d}  wr={:.2f}  pf={:.2f}  sh={:.2f}  ret={:+.2f}%",
                        sym, n_trades, row["win_rate"], row["pf"], row["sharpe"], row["total_ret"])

        variant_score = _score_variant([r for r in per_symbol if "error" not in r])
        variant_summary = {
            "label":   label,
            "profile": {
                "score_threshold":       thr,
                "stop_atr_mult":         stop_m,
                "rr_ratio":              rr,
                "trailing_mult":         trail,
                "short_threshold_bonus": sb,
                "regime_mode":           regime_mode,
            },
            "per_symbol": per_symbol,
            "score": round(variant_score, 4),
        }
        report["variants"].append(variant_summary)
        logger.info("→ variant '{}' overall score = {:.4f}", label, variant_score)

    # Rank + print table
    report["variants"].sort(key=lambda v: v["score"], reverse=True)
    report["finished_at"] = datetime.now(timezone.utc).isoformat()
    report["winner"] = report["variants"][0]["label"] if report["variants"] else None

    out_path = Path("data/equity_tuning_report.json")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    logger.info("Wrote {}", out_path)

    print("\n" + "=" * 84)
    print(f"EQUITY TUNING -- WINDOW {start_str} -> {end_str} -- {len(VARIANTS)} variants x {len(SYMBOLS)} symbols")
    print("=" * 84)
    print(f"{'label':<22s} {'score':>7s} | " + "  ".join(f"{s:>5s}T" for s in SYMBOLS))
    print("-" * 84)
    for v in report["variants"]:
        counts = []
        for sym in SYMBOLS:
            row = next((r for r in v["per_symbol"] if r.get("symbol") == sym), {})
            counts.append(f"{row.get('trades', 0):>5d} ")
        ok = "OK" if all((r.get("trades", 0) >= 5) for r in v["per_symbol"]) else "--"
        print(f"{ok} {v['label']:<20s} {v['score']:>7.4f} | " + " ".join(counts))
    print("=" * 84)
    print(f"WINNER: {report['winner']}")
    print("=" * 84)

    return 0


if __name__ == "__main__":
    sys.exit(main())
