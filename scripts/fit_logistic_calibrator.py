"""
fit_logistic_calibrator.py — Train the v4 calibrator and measure OOS edge lift.

Walk-forward trains a logistic model per (playbook, direction) on pooled
feature data from data/labeled/*.parquet, persists the final fit to
backend/models/calibrator_<playbook>_<direction>.pkl, and writes a
comparison report: raw-score edge vs calibrated-probability edge at the
same top quantiles.

The honest success criterion: **does the calibrated probability produce
more edge at top-5% threshold than the raw score?** If yes, we ship it.
If not, we keep the raw score.

Run:  python scripts/fit_logistic_calibrator.py
"""
from __future__ import annotations

import json
import logging
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend.backtest.logistic_calibrator import (
    build_features,
    feature_names,
    fit_walk_forward,
    save_model,
    CalibratorModel,
    NUMERIC_FEATURES,
)

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
log = logging.getLogger("fit_calibrator")

LABELED_DIR = Path("data/labeled")
MODEL_DIR = Path("backend/models")
REPORT_PATH = Path("data/labeled/v4_calibration_report.json")

PLAYBOOKS = ["trend", "reversion", "breakout"]
DIRECTIONS = ["long", "short"]

# Walk-forward spec. Train/test in row-count (pooled, sorted by index).
TRAIN_WINDOW = 4000
TEST_WINDOW = 800
PURGE = 25            # slightly larger than max label horizon (20 bars)
MIN_POSITIVES = 30    # need at least this many winners in train


# ---------------------------------------------------------------------------
# Dataset assembly
# ---------------------------------------------------------------------------

def load_pooled_data() -> pd.DataFrame:
    """Concat all labeled parquets. Adds a 'ticker' column and sorts by index."""
    frames: list[pd.DataFrame] = []
    for path in sorted(LABELED_DIR.glob("*.parquet")):
        try:
            df = pd.read_parquet(path)
            df["ticker"] = path.stem
            frames.append(df)
        except Exception as e:
            log.warning("skip %s: %s", path.name, e)
    combined = pd.concat(frames, ignore_index=False)
    # Sort by index (timestamp) so walk-forward is chronological across tickers
    combined = combined.sort_index()
    return combined


# ---------------------------------------------------------------------------
# Edge measurement — honest OOS numbers
# ---------------------------------------------------------------------------

def edge_at_quantile(scores: np.ndarray, labels: np.ndarray, q: float) -> dict:
    """Hit rate at top (1-q) fraction of scores, vs base rate."""
    if len(scores) == 0:
        return {"n": 0, "hit_rate": 0.0, "base_rate": 0.0, "edge_pp": 0.0, "threshold": 0.0}
    thresh = float(np.quantile(scores, q))
    mask = scores >= thresh
    n = int(mask.sum())
    base = float(labels.mean())
    hr = float(labels[mask].mean()) if n > 0 else base
    return {
        "n": n,
        "threshold": round(thresh, 4),
        "hit_rate": round(hr, 4),
        "base_rate": round(base, 4),
        "edge_pp": round((hr - base) * 100, 3),
    }


def compare_scorers(
    raw_scores: np.ndarray,
    v4_probs: np.ndarray,
    labels: np.ndarray,
) -> dict:
    """At the same top-X% quantile, what edge does each produce?"""
    quantiles = [0.95, 0.90, 0.75, 0.50]   # top 5%, 10%, 25%, 50%
    out: dict[str, list[dict]] = {"raw_score": [], "v4_probability": []}
    for q in quantiles:
        out["raw_score"].append({
            "quantile": f"top_{int((1 - q) * 100)}pct",
            **edge_at_quantile(raw_scores, labels, q),
        })
        out["v4_probability"].append({
            "quantile": f"top_{int((1 - q) * 100)}pct",
            **edge_at_quantile(v4_probs, labels, q),
        })
    return out


# ---------------------------------------------------------------------------
# Per-direction orchestration
# ---------------------------------------------------------------------------

def fit_one(combined: pd.DataFrame, playbook: str, direction: str) -> dict | None:
    label_col = f"label_{playbook}_{direction}"
    if label_col not in combined.columns:
        log.warning("no column %s — skipping", label_col)
        return None

    # The source columns needed BEFORE one-hot expansion. build_features()
    # produces the final numeric matrix; here we just need valid data.
    raw_required = list(NUMERIC_FEATURES) + [
        "regime_trend", "regime_vol", "regime_structure",
        label_col, "score",
    ]
    clean = combined.dropna(subset=raw_required).reset_index(drop=True)
    if len(clean) < TRAIN_WINDOW + TEST_WINDOW + PURGE:
        log.warning("[%s %s] only %d rows — need %d. skipping.",
                    playbook, direction, len(clean), TRAIN_WINDOW + TEST_WINDOW + PURGE)
        return None

    log.info("[%s %s] fitting walk-forward on %d pooled rows …",
             playbook, direction, len(clean))

    try:
        model, report = fit_walk_forward(
            df=clean,
            label_col=label_col,
            train_window=TRAIN_WINDOW,
            test_window=TEST_WINDOW,
            purge=PURGE,
            min_positives=MIN_POSITIVES,
        )
    except Exception as e:
        log.warning("[%s %s] fit failed: %s", playbook, direction, e)
        return None

    # Defer save decision until we measure OOS lift — only persist models
    # that actually beat the raw score at top-5%.
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    model_path = MODEL_DIR / f"calibrator_{playbook}_{direction}.pkl"

    # Build OOS comparison by predicting on each window's test set
    # and concatenating. The walk-forward report has per-window Brier/AUC
    # but we also want per-quantile edge numbers.
    X_all = build_features(clean)
    y_all = clean[label_col].astype(int).to_numpy()
    raw_all = clean["score"].astype(float).to_numpy()

    # Re-run walk-forward prediction pass (cheap) to get OOS probs aligned with y
    from sklearn.linear_model import LogisticRegression
    from sklearn.preprocessing import StandardScaler

    oos_p: list[np.ndarray] = []
    oos_y: list[np.ndarray] = []
    oos_raw: list[np.ndarray] = []

    start = 0
    while start + TRAIN_WINDOW + PURGE + TEST_WINDOW <= len(clean):
        train_end = start + TRAIN_WINDOW
        test_start = train_end + PURGE
        test_end = test_start + TEST_WINDOW

        X_tr = X_all.iloc[start:train_end].to_numpy(dtype=float)
        y_tr = y_all[start:train_end]
        X_te = X_all.iloc[test_start:test_end].to_numpy(dtype=float)
        y_te = y_all[test_start:test_end]
        raw_te = raw_all[test_start:test_end]

        if y_tr.sum() >= MIN_POSITIVES and (len(y_tr) - y_tr.sum()) >= MIN_POSITIVES:
            scaler = StandardScaler()
            Xtr = scaler.fit_transform(X_tr)
            Xte = scaler.transform(X_te)
            clf = LogisticRegression(C=0.1, max_iter=2000, class_weight="balanced", solver="lbfgs")
            clf.fit(Xtr, y_tr)
            p_te = clf.predict_proba(Xte)[:, 1]
            oos_p.append(p_te)
            oos_y.append(y_te)
            oos_raw.append(raw_te)
        start += TEST_WINDOW

    if not oos_p:
        log.warning("[%s %s] no OOS windows produced", playbook, direction)
        return None

    p_arr = np.concatenate(oos_p)
    y_arr = np.concatenate(oos_y)
    raw_arr = np.concatenate(oos_raw)

    comparison = compare_scorers(raw_arr, p_arr, y_arr)

    # Summary metrics we most care about
    top5_raw = next((x for x in comparison["raw_score"] if x["quantile"] == "top_5pct"), {})
    top5_v4 = next((x for x in comparison["v4_probability"] if x["quantile"] == "top_5pct"), {})
    lift_top5 = top5_v4.get("edge_pp", 0) - top5_raw.get("edge_pp", 0)

    # Ship threshold: OOS top-5% lift must be ≥ +0.5pp to be worth deploying.
    # Anything below that is worse-or-equal to the raw score and should be
    # skipped to avoid degrading production edge.
    LIFT_SHIP_THRESHOLD = 0.5
    shippable = lift_top5 >= LIFT_SHIP_THRESHOLD
    if shippable:
        save_model(model, model_path)
        log.info(
            "[%s %s] n_oos=%d | base=%.3f | top-5%%  raw=%+.2fpp  v4=%+.2fpp  LIFT=%+.2fpp  → SHIPPING",
            playbook, direction, len(y_arr), float(y_arr.mean()),
            top5_raw.get("edge_pp", 0), top5_v4.get("edge_pp", 0), lift_top5,
        )
    else:
        log.info(
            "[%s %s] n_oos=%d | base=%.3f | top-5%%  raw=%+.2fpp  v4=%+.2fpp  LIFT=%+.2fpp  → skip (below +0.5pp threshold)",
            playbook, direction, len(y_arr), float(y_arr.mean()),
            top5_raw.get("edge_pp", 0), top5_v4.get("edge_pp", 0), lift_top5,
        )
        # Delete any stale model from a previous run that had the wrong sign
        try:
            if model_path.exists():
                model_path.unlink()
        except OSError:
            pass

    return {
        "shippable": shippable,
        "playbook": playbook,
        "direction": direction,
        "model_path": str(model_path),
        "n_train_total": len(clean),
        "n_oos_total": int(len(y_arr)),
        "mean_auc_oos": round(report.mean_auc, 4) if not np.isnan(report.mean_auc) else None,
        "mean_brier_oos": round(report.mean_brier, 4),
        "base_rate": round(float(y_arr.mean()), 4),
        "comparison": comparison,
        "top5_lift_pp": round(lift_top5, 3),
        "feature_order": feature_names(),
        "coefficients": dict(zip(feature_names(), model.model.coef_[0].tolist())),
        "intercept": float(model.model.intercept_[0]),
    }


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> int:
    log.info("Loading labeled parquets …")
    combined = load_pooled_data()
    log.info("Pooled rows: %d  |  tickers: %d", len(combined), combined["ticker"].nunique())

    results: list[dict] = []
    for pb in PLAYBOOKS:
        for d in DIRECTIONS:
            r = fit_one(combined, pb, d)
            if r is not None:
                results.append(r)

    # Compact top-line for the report consumer
    headline = []
    for r in results:
        headline.append({
            "playbook": r["playbook"],
            "direction": r["direction"],
            "base_rate": r["base_rate"],
            "raw_top5_edge_pp": next(
                (b["edge_pp"] for b in r["comparison"]["raw_score"] if b["quantile"] == "top_5pct"),
                None),
            "v4_top5_edge_pp": next(
                (b["edge_pp"] for b in r["comparison"]["v4_probability"] if b["quantile"] == "top_5pct"),
                None),
            "lift_pp": r["top5_lift_pp"],
            "mean_auc_oos": r["mean_auc_oos"],
            "n_oos": r["n_oos_total"],
        })

    # Manifest of shippable combos — runtime reads this to know which
    # (playbook, direction) pairs have a usable v4 model on disk.
    shippable = [r for r in results if r.get("shippable")]
    manifest_path = MODEL_DIR / "manifest.json"
    manifest = {
        "version": "v4.0",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "shippable_combos": [
            {
                "playbook": r["playbook"],
                "direction": r["direction"],
                "model_path": r["model_path"],
                "oos_top5_edge_pp": next(
                    (b["edge_pp"] for b in r["comparison"]["v4_probability"]
                     if b["quantile"] == "top_5pct"),
                    None
                ),
                "oos_lift_vs_raw_pp": r["top5_lift_pp"],
                "mean_auc_oos": r["mean_auc_oos"],
                "base_rate": r["base_rate"],
            }
            for r in shippable
        ],
    }
    with (MODEL_DIR / "manifest.json").open("w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    log.info("Manifest -> %s  (%d shippable combos)", manifest_path, len(shippable))

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "train_window": TRAIN_WINDOW,
        "test_window": TEST_WINDOW,
        "purge": PURGE,
        "tickers": sorted(combined["ticker"].unique().tolist()),
        "headline": headline,
        "per_combo_detail": results,
        "shippable_count": len(shippable),
    }

    REPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    with REPORT_PATH.open("w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, default=str)

    log.info("=" * 78)
    log.info("V4 CALIBRATION RESULTS — top-5%% edge lift vs raw score")
    log.info("-" * 78)
    log.info("%-10s %-7s %-7s %-9s %-9s %-9s  %-5s  %s",
             "playbook", "dir", "base", "raw_top5", "v4_top5", "LIFT", "AUC", "n_oos")
    log.info("-" * 78)
    for h in headline:
        lift_sign = "+" if (h["lift_pp"] or 0) >= 0 else ""
        log.info(
            "%-10s %-7s %-7.3f %-+9.2f %-+9.2f %s%-8.2f  %-5.3f  %d",
            h["playbook"], h["direction"], h["base_rate"],
            h["raw_top5_edge_pp"] or 0, h["v4_top5_edge_pp"] or 0,
            lift_sign, h["lift_pp"] or 0,
            h["mean_auc_oos"] or 0, h["n_oos"],
        )
    log.info("-" * 78)
    total_lift = sum(h["lift_pp"] or 0 for h in headline) / max(1, len(headline))
    log.info("Mean top-5%% edge lift across all combos: %+.2fpp", total_lift)
    log.info("Report -> %s", REPORT_PATH)
    log.info("Models -> %s/", MODEL_DIR)
    return 0


if __name__ == "__main__":
    sys.exit(main())
