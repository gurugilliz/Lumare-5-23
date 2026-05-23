"""
score_labeled_dataset.py — Stage 2 of scoring calibration.

Reads each labeled parquet (built by build_labeled_dataset.py), runs the
Lumare v3 engine on a point-in-time slice of history up to each bar (no
lookahead), records the final score + sub-scores + regime, and writes the
augmented parquet back.

Then computes a calibration report: hit rate per score band, Brier, expectancy.

Output:
  data/labeled/<ticker>.parquet   (augmented with score columns)
  data/labeled/calibration_report.json

Usage:
  python scripts/score_labeled_dataset.py
  python scripts/score_labeled_dataset.py --tickers SPY,QQQ --min-bars 200
"""
from __future__ import annotations

import argparse
import json
import logging
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from lumare_engine_v3 import (
    classify_regime,
    compute_structural_score,
    compute_timing_score,
    compute_participation_score,
    map_liquidity,
    compute_composite,
)

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
log = logging.getLogger("score_labeled")

LABELED_DIR = Path("data/labeled")
MIN_BARS_DEFAULT = 200


# ---------------------------------------------------------------------------
# Point-in-time scoring
# ---------------------------------------------------------------------------

def score_slice(df_slice: pd.DataFrame) -> dict | None:
    """Run v3 pipeline on a historical slice (df[:t+1]). No lookahead."""
    try:
        regime = classify_regime(df_slice)
        structural = compute_structural_score(df_slice, regime)
        timing = compute_timing_score(df_slice, regime)
        participation = compute_participation_score(df_slice, regime)
        liquidity = map_liquidity(df_slice, regime)
        composite = compute_composite(structural, timing, participation, regime, liquidity)
        return {
            "score": composite["final_score"],
            "raw_score": composite["raw_score"],
            "penalty": composite["total_penalty"],
            "structural": structural["score"],
            "timing": timing["score"],
            "participation": participation["score"],
            "regime_trend": regime.trend,
            "regime_vol": regime.volatility,
            "regime_structure": regime.structure,
            "regime_strength": regime.strength,
        }
    except Exception as e:
        return None


def score_dataframe(df: pd.DataFrame, min_bars: int, ticker: str) -> pd.DataFrame:
    """Score every bar from min_bars onward. Returns df with new columns."""
    T = len(df)
    score_cols = {
        "score": np.full(T, np.nan),
        "raw_score": np.full(T, np.nan),
        "penalty": np.full(T, np.nan),
        "structural": np.full(T, np.nan),
        "timing": np.full(T, np.nan),
        "participation": np.full(T, np.nan),
        "regime_trend": np.full(T, None, dtype=object),
        "regime_vol": np.full(T, None, dtype=object),
        "regime_structure": np.full(T, None, dtype=object),
        "regime_strength": np.full(T, np.nan),
    }

    errors = 0
    t0 = time.time()
    for t in range(min_bars, T):
        slice_df = df.iloc[: t + 1]
        res = score_slice(slice_df)
        if res is None:
            errors += 1
            continue
        for k, v in res.items():
            score_cols[k][t] = v

        if (t - min_bars) % 200 == 199:
            elapsed = time.time() - t0
            rate = (t - min_bars + 1) / elapsed
            remaining = (T - t - 1) / rate if rate > 0 else 0
            log.info("  %s  bar %d/%d  (%.1f bars/s, ~%.0fs left)",
                     ticker, t + 1, T, rate, remaining)

    out = df.copy()
    for k, arr in score_cols.items():
        out[k] = arr

    log.info("%s: scored %d bars (%d errors) in %.1fs",
             ticker, T - min_bars - errors, errors, time.time() - t0)
    return out


# ---------------------------------------------------------------------------
# Calibration analysis
# ---------------------------------------------------------------------------

def _brier(p: np.ndarray, y: np.ndarray) -> float:
    return float(np.mean((p - y) ** 2))


def compute_calibration(df: pd.DataFrame, label_col: str) -> dict:
    """
    Compute hit-rate per score band + per score-quantile + Brier + base.

    Edge is measured vs BASE rate, not 50%. That's the only honest
    benchmark — a coin flip isn't the alternative; doing nothing is.
    """
    mask = df["score"].notna() & df[label_col].notna()
    scores = df.loc[mask, "score"].to_numpy(dtype=float)
    labels = df.loc[mask, label_col].to_numpy(dtype=float)
    n = len(scores)
    if n < 20:
        return {"n": n, "error": "insufficient samples"}

    base = float(labels.mean())

    # --- Fixed-value bands (legacy interpretation) ----------------------
    bands = [(0, 30), (30, 45), (45, 55), (55, 65), (65, 75), (75, 85), (85, 101)]
    band_stats = []
    for lo, hi in bands:
        in_band = (scores >= lo) & (scores < hi)
        k = int(in_band.sum())
        if k == 0:
            band_stats.append({"range": f"[{lo},{hi})", "n": 0,
                              "hit_rate": None, "edge_vs_base": None})
            continue
        hr = float(labels[in_band].mean())
        band_stats.append({
            "range": f"[{lo},{hi})",
            "n": k,
            "hit_rate": round(hr, 4),
            "edge_vs_base": round(hr - base, 4),
        })

    # --- Quantile bands (this is what tells us where tiers should sit) --
    quantile_probes = [0.50, 0.75, 0.90, 0.95, 0.99]
    q_scores = {f"p{int(q*100)}": float(np.quantile(scores, q))
                for q in quantile_probes}
    q_bands = []
    # Top-X% bands: above p50, p75, p90, p95, p99
    for q in quantile_probes:
        threshold = float(np.quantile(scores, q))
        above = scores >= threshold
        k = int(above.sum())
        if k == 0:
            continue
        hr = float(labels[above].mean())
        q_bands.append({
            "quantile": f"top_{int((1 - q) * 100)}pct",
            "score_threshold": round(threshold, 2),
            "n": k,
            "hit_rate": round(hr, 4),
            "edge_vs_base": round(hr - base, 4),
        })

    # --- Brier using score/100 as probability proxy --------------------
    p = np.clip(scores / 100.0, 0.0, 1.0)
    brier = _brier(p, labels)

    return {
        "n": n,
        "base_rate": round(base, 4),
        "overall_hit_rate": round(base, 4),  # alias
        "brier_score": round(brier, 4),
        "score_distribution": {
            "min": round(float(scores.min()), 2),
            "max": round(float(scores.max()), 2),
            "mean": round(float(scores.mean()), 2),
            "std": round(float(scores.std()), 2),
            **{k: round(v, 2) for k, v in q_scores.items()},
        },
        "bands_fixed_value": band_stats,
        "bands_by_quantile": q_bands,
    }


def analyze_all(augmented_paths: list[Path]) -> dict:
    """Aggregate across all tickers and compute per-playbook calibration."""
    frames = []
    for p in augmented_paths:
        try:
            frames.append(pd.read_parquet(p))
        except Exception as e:
            log.warning("Skip %s: %s", p.name, e)
    if not frames:
        return {"error": "no data"}
    combined = pd.concat(frames, ignore_index=True)

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "total_rows": int(len(combined)),
        "scored_rows": int(combined["score"].notna().sum()),
        "tickers": [p.stem for p in augmented_paths],
        "per_label": {},
    }

    label_cols = [c for c in combined.columns if c.startswith("label_")]
    for lbl in sorted(label_cols):
        report["per_label"][lbl] = compute_calibration(combined, lbl)

    return report


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--tickers", default="",
                        help="Comma list; empty = all parquets in data/labeled")
    parser.add_argument("--min-bars", type=int, default=MIN_BARS_DEFAULT)
    parser.add_argument("--skip-scoring", action="store_true",
                        help="Only re-run calibration analysis on existing augmented parquets")
    args = parser.parse_args()

    if args.tickers:
        tickers = [t.strip() for t in args.tickers.split(",") if t.strip()]
        paths = [LABELED_DIR / f"{t.replace('-', '_')}.parquet" for t in tickers]
    else:
        paths = sorted(LABELED_DIR.glob("*.parquet"))

    paths = [p for p in paths if p.exists()]
    log.info("Scoring %d tickers: %s", len(paths), [p.stem for p in paths])

    if not args.skip_scoring:
        for path in paths:
            log.info("=== %s ===", path.stem)
            df = pd.read_parquet(path)
            # Skip if already scored (has non-nan score column with high coverage)
            if "score" in df.columns and df["score"].notna().sum() > 0.5 * len(df):
                log.info("  already scored, skipping (use --force to re-run)")
                continue
            augmented = score_dataframe(df, args.min_bars, path.stem)
            augmented.to_parquet(path)
            log.info("  wrote %s", path)

    log.info("Computing calibration report...")
    report = analyze_all(paths)
    report_path = LABELED_DIR / "calibration_report.json"
    with report_path.open("w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, default=str)
    log.info("Report -> %s", report_path)

    # Pretty-print quantile-band numbers (the useful view)
    if "per_label" in report:
        log.info("=" * 72)
        log.info("EDGE vs BASE RATE — long playbooks, by score quantile:")
        for lbl in sorted(report["per_label"]):
            if "long" not in lbl:
                continue
            r = report["per_label"][lbl]
            if "bands_by_quantile" not in r:
                continue
            dist = r.get("score_distribution", {})
            log.info("  %-22s n=%d  base=%.3f  score p90=%s p99=%s",
                     lbl, r["n"], r["base_rate"],
                     dist.get("p90"), dist.get("p99"))
            for b in r["bands_by_quantile"]:
                edge = b["edge_vs_base"]
                flag = "  **EDGE**" if edge > 0.03 else ("  (bad)" if edge < -0.03 else "")
                log.info("    %-10s  score>=%5.1f  n=%5d  hit=%.3f  edge=%+.3f%s",
                         b["quantile"], b["score_threshold"], b["n"],
                         b["hit_rate"], edge, flag)
    return 0


if __name__ == "__main__":
    sys.exit(main())
