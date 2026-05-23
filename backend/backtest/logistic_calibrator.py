"""
logistic_calibrator.py — Phase 4: turn uncalibrated engine scores into a
calibrated probability.

Inputs (per bar):
  structural, timing, participation, raw_score, penalty, regime_strength,
  regime_trend (categorical), regime_vol (categorical), regime_structure (categorical)

Output:
  p_win in [0, 1] — calibrated probability that the forward label is 1.

Single module:
  - FEATURE_SCHEMA: the contract between fit and predict (same order, same encoding)
  - build_features(df): transforms a DataFrame of raw engine outputs → numeric matrix
  - fit_walk_forward(df, label_col): walk-forward training, returns model + OOS report
  - save_model(model, path), load_model(path)
  - predict_proba(model, features_row) for runtime inference
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

import joblib
import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, roc_auc_score
from sklearn.preprocessing import StandardScaler

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Feature schema — MUST match at fit and predict time
# ---------------------------------------------------------------------------

NUMERIC_FEATURES: tuple[str, ...] = (
    # Engine sub-scores
    "structural",
    "timing",
    "participation",
    "raw_score",
    "penalty",
    "regime_strength",
    # Price-action enrichments (orthogonal to what's already in raw_score)
    "rsi_14",
    "vol_z_20",
    "atr_pct",
    "dist_20h_pct",
    "dist_20l_pct",
    "bb_pct_b",
    "ret_5",
    "ret_20",
    "up_streak",
    "down_streak",
)

REGIME_TREND_VALUES: tuple[str, ...] = ("uptrend", "downtrend", "range")
REGIME_VOL_VALUES:   tuple[str, ...] = ("expansion", "contraction", "normal")
REGIME_STRUCT_VALUES: tuple[str, ...] = (
    "accumulation", "distribution", "breakout", "breakdown", "chop",
)


def _onehot(value: str, vocab: tuple[str, ...], prefix: str) -> dict[str, float]:
    return {f"{prefix}_{v}": (1.0 if value == v else 0.0) for v in vocab}


def build_features(df: pd.DataFrame) -> pd.DataFrame:
    """
    Produce the numeric feature matrix used by the calibrator.
    Column order is deterministic — same at fit and predict.

    V2: regime one-hots removed after OOS testing showed they added noise
    without lift. Kept NUMERIC_FEATURES only (structural/timing/participation/
    raw_score/penalty/regime_strength).
    """
    out = pd.DataFrame(index=df.index)
    for c in NUMERIC_FEATURES:
        out[c] = df[c].astype(float)
    return out


def feature_names() -> list[str]:
    return list(NUMERIC_FEATURES)


# ---------------------------------------------------------------------------
# Fit artifact
# ---------------------------------------------------------------------------

@dataclass
class CalibratorModel:
    """Fitted pipeline: StandardScaler → LogisticRegression."""
    scaler: StandardScaler
    model: LogisticRegression
    feature_order: list[str]
    playbook: str
    direction: str
    n_train: int
    metadata: dict[str, Any] = field(default_factory=dict)

    def predict_proba(self, X: pd.DataFrame) -> np.ndarray:
        X = X[self.feature_order].to_numpy(dtype=float)
        Xs = self.scaler.transform(X)
        return self.model.predict_proba(Xs)[:, 1]


def save_model(m: CalibratorModel, path: Path | str) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(m, path)


def load_model(path: Path | str) -> CalibratorModel:
    return joblib.load(path)


def try_load_model(path: Path | str) -> Optional[CalibratorModel]:
    path = Path(path)
    if not path.exists():
        return None
    try:
        return load_model(path)
    except Exception as e:
        logger.warning("Failed loading calibrator %s: %s", path, e)
        return None


# ---------------------------------------------------------------------------
# Walk-forward fit
# ---------------------------------------------------------------------------

@dataclass
class WalkForwardReport:
    playbook: str
    direction: str
    n_windows: int
    n_total_oos: int
    mean_auc: float
    mean_brier: float
    base_rate: float
    edge_top5pct: float
    edge_top1pct: float
    windows: list[dict] = field(default_factory=list)


def fit_walk_forward(
    df: pd.DataFrame,
    label_col: str,
    train_window: int = 750,   # ~3 trading years pooled-sorted
    test_window: int = 150,
    purge: int = 25,           # slightly > max label horizon (20 bars)
    min_positives: int = 20,
) -> tuple[CalibratorModel, WalkForwardReport]:
    """
    Pooled walk-forward training. Assumes df is sorted by a time-like index.
    Returns: (final_model fit on ALL data, report of OOS metrics over windows).
    """
    playbook = label_col.replace("label_", "").rsplit("_", 1)[0]
    direction = label_col.rsplit("_", 1)[1]

    # Filter to rows with valid SOURCE feature columns (before one-hot expansion)
    # AND label. build_features() maps these to the final numeric matrix.
    feat_cols = feature_names()
    source_required = list(NUMERIC_FEATURES) + [
        "regime_trend", "regime_vol", "regime_structure", label_col,
    ]
    # Only drop on columns that actually exist (forward-compatible)
    source_required = [c for c in source_required if c in df.columns]
    clean = df.dropna(subset=source_required).reset_index(drop=True)
    if len(clean) < train_window + test_window + purge:
        raise ValueError(
            f"Insufficient data for walk-forward on {label_col}: "
            f"{len(clean)} rows, need {train_window + test_window + purge}"
        )

    X_all = build_features(clean)
    y_all = clean[label_col].astype(int).to_numpy()

    all_oos_p: list[np.ndarray] = []
    all_oos_y: list[np.ndarray] = []
    windows: list[dict] = []

    start = 0
    while start + train_window + purge + test_window <= len(clean):
        train_end = start + train_window
        test_start = train_end + purge
        test_end = test_start + test_window

        X_tr = X_all.iloc[start:train_end]
        y_tr = y_all[start:train_end]
        X_te = X_all.iloc[test_start:test_end]
        y_te = y_all[test_start:test_end]

        if y_tr.sum() < min_positives or (len(y_tr) - y_tr.sum()) < min_positives:
            start += test_window
            continue

        scaler = StandardScaler()
        Xtr = scaler.fit_transform(X_tr.to_numpy(dtype=float))
        Xte = scaler.transform(X_te.to_numpy(dtype=float))

        # Strong regularization (small C) to suppress overfit in the pooled
        # time-split setting. L2 penalty prevents the logistic from chasing
        # noise that doesn't generalize OOS.
        clf = LogisticRegression(
            C=0.1, max_iter=2000, class_weight="balanced", solver="lbfgs",
        )
        clf.fit(Xtr, y_tr)
        p_te = clf.predict_proba(Xte)[:, 1]

        try:
            auc = roc_auc_score(y_te, p_te) if len(np.unique(y_te)) > 1 else float("nan")
        except ValueError:
            auc = float("nan")
        brier = brier_score_loss(y_te, p_te)

        windows.append({
            "train_range": [int(start), int(train_end)],
            "test_range": [int(test_start), int(test_end)],
            "n_train": int(len(y_tr)),
            "n_test": int(len(y_te)),
            "train_base": float(y_tr.mean()),
            "test_base": float(y_te.mean()),
            "auc": float(auc) if not np.isnan(auc) else None,
            "brier": float(brier),
        })
        all_oos_p.append(p_te)
        all_oos_y.append(y_te)
        start += test_window

    if not windows:
        raise RuntimeError(f"No valid walk-forward windows for {label_col}")

    oos_p = np.concatenate(all_oos_p)
    oos_y = np.concatenate(all_oos_y)
    base_rate = float(oos_y.mean())

    # Edge at top quantiles vs base
    def edge_at(q: float) -> tuple[float, int, float]:
        thresh = float(np.quantile(oos_p, q))
        mask = oos_p >= thresh
        n = int(mask.sum())
        hr = float(oos_y[mask].mean()) if n > 0 else 0.0
        return hr - base_rate, n, hr

    e5, n5, hr5 = edge_at(0.95)
    e1, n1, hr1 = edge_at(0.99)
    mean_auc = float(np.nanmean([w["auc"] for w in windows if w["auc"] is not None]))
    mean_brier = float(np.mean([w["brier"] for w in windows]))

    report = WalkForwardReport(
        playbook=playbook,
        direction=direction,
        n_windows=len(windows),
        n_total_oos=len(oos_y),
        mean_auc=mean_auc,
        mean_brier=mean_brier,
        base_rate=base_rate,
        edge_top5pct=e5,
        edge_top1pct=e1,
        windows=windows,
    )

    # Final model fit on ALL data for deployment
    scaler = StandardScaler()
    X_full = scaler.fit_transform(X_all.to_numpy(dtype=float))
    clf = LogisticRegression(
        C=1.0, max_iter=1000, class_weight="balanced", solver="lbfgs",
    )
    clf.fit(X_full, y_all)

    final = CalibratorModel(
        scaler=scaler,
        model=clf,
        feature_order=feat_cols,
        playbook=playbook,
        direction=direction,
        n_train=len(clean),
        metadata={
            "label_col": label_col,
            "train_window": train_window,
            "test_window": test_window,
            "purge": purge,
            "mean_auc_oos": mean_auc,
            "mean_brier_oos": mean_brier,
            "base_rate": base_rate,
            "edge_top5pct": e5,
            "edge_top1pct": e1,
            "top5_hit_rate": hr5,
            "top5_n": n5,
        },
    )
    return final, report


# ---------------------------------------------------------------------------
# Convenience runtime predictor
# ---------------------------------------------------------------------------

def predict_one(
    model: CalibratorModel,
    structural: float,
    timing: float,
    participation: float,
    raw_score: float,
    penalty: float,
    regime_strength: float,
    regime_trend: str,
    regime_vol: str,
    regime_structure: str,
) -> float:
    row = {c: 0.0 for c in feature_names()}
    row["structural"] = float(structural)
    row["timing"] = float(timing)
    row["participation"] = float(participation)
    row["raw_score"] = float(raw_score)
    row["penalty"] = float(penalty)
    row["regime_strength"] = float(regime_strength)
    for v in REGIME_TREND_VALUES:
        row[f"trend_{v}"] = 1.0 if regime_trend == v else 0.0
    for v in REGIME_VOL_VALUES:
        row[f"vol_{v}"] = 1.0 if regime_vol == v else 0.0
    for v in REGIME_STRUCT_VALUES:
        row[f"struct_{v}"] = 1.0 if regime_structure == v else 0.0
    X = pd.DataFrame([row], columns=feature_names())
    return float(model.predict_proba(X)[0])
