"""
enrich_features.py — Add price/volume features to labeled parquets.

The logistic calibrator failed OOS because the existing parquet features
(structural/timing/participation/raw_score/penalty/regime_*) are already a
near-optimal combination inside v1's hand-tuned score. The logistic sees
the AGGREGATE, not the raw price action.

This script computes NEW features directly from OHLCV that aren't yet
captured anywhere in the parquet:

  rsi_14              — 14-bar RSI
  vol_z_20            — Volume z-score vs 20-bar mean
  atr_pct             — ATR / close (normalized volatility)
  dist_20h_pct        — % below the 20-bar high (drawdown-from-peak)
  dist_20l_pct        — % above the 20-bar low
  bb_pct_b            — Bollinger %B (20,2)
  ret_5              — 5-bar return
  ret_20              — 20-bar return
  up_streak           — consecutive closes > prior close
  down_streak         — consecutive closes < prior close

These are orthogonal to what's already in the parquet. Appended to every
parquet in data/labeled/*.parquet.
"""
from __future__ import annotations

import logging
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
log = logging.getLogger("enrich_features")

LABELED_DIR = Path("data/labeled")


def rsi(close: pd.Series, period: int = 14) -> pd.Series:
    delta = close.diff()
    gain = delta.where(delta > 0, 0.0).ewm(alpha=1 / period, adjust=False).mean()
    loss = (-delta.where(delta < 0, 0.0)).ewm(alpha=1 / period, adjust=False).mean()
    rs = gain / loss.replace(0, np.nan)
    return (100 - 100 / (1 + rs)).fillna(50.0)


def consecutive_streak(s: pd.Series, direction: str) -> pd.Series:
    """Consecutive-true run length at each index."""
    diff = s.diff()
    if direction == "up":
        signal = (diff > 0).astype(int)
    else:
        signal = (diff < 0).astype(int)
    # Run length: reset on 0, increment on 1
    out = np.zeros(len(signal), dtype=int)
    cnt = 0
    for i, v in enumerate(signal.to_numpy()):
        if v == 1:
            cnt += 1
        else:
            cnt = 0
        out[i] = cnt
    return pd.Series(out, index=s.index)


def enrich_one(df: pd.DataFrame) -> pd.DataFrame:
    """Return a copy of df with new feature columns appended."""
    out = df.copy()
    close = df["close"]
    high = df["high"]
    low = df["low"]
    vol = df["volume"].astype(float)

    # RSI
    out["rsi_14"] = rsi(close, 14)

    # Volume z-score over 20 bars
    vol_mean = vol.rolling(20).mean()
    vol_std = vol.rolling(20).std().replace(0, np.nan)
    out["vol_z_20"] = ((vol - vol_mean) / vol_std).fillna(0.0)

    # ATR as % of price (use existing atr col if present, else compute)
    if "atr" in df.columns and df["atr"].notna().any():
        atr = df["atr"]
    else:
        prev_close = close.shift(1)
        tr = pd.concat([high - low, (high - prev_close).abs(), (low - prev_close).abs()], axis=1).max(axis=1)
        atr = tr.ewm(alpha=1 / 14, adjust=False).mean()
    out["atr_pct"] = (atr / close.replace(0, np.nan)).fillna(0.0)

    # Distance from 20-bar high/low
    h20 = high.rolling(20).max()
    l20 = low.rolling(20).min()
    out["dist_20h_pct"] = ((close - h20) / h20.replace(0, np.nan) * 100).fillna(0.0)
    out["dist_20l_pct"] = ((close - l20) / l20.replace(0, np.nan) * 100).fillna(0.0)

    # Bollinger %B (20, 2)
    sma20 = close.rolling(20).mean()
    sd20 = close.rolling(20).std().replace(0, np.nan)
    upper = sma20 + 2 * sd20
    lower = sma20 - 2 * sd20
    denom = (upper - lower).replace(0, np.nan)
    out["bb_pct_b"] = ((close - lower) / denom).fillna(0.5)

    # Short-term returns
    out["ret_5"] = close.pct_change(5).fillna(0.0)
    out["ret_20"] = close.pct_change(20).fillna(0.0)

    # Streaks
    out["up_streak"] = consecutive_streak(close, "up")
    out["down_streak"] = consecutive_streak(close, "down")

    return out


NEW_FEATURES = [
    "rsi_14", "vol_z_20", "atr_pct", "dist_20h_pct", "dist_20l_pct",
    "bb_pct_b", "ret_5", "ret_20", "up_streak", "down_streak",
]


def main() -> int:
    paths = sorted(LABELED_DIR.glob("*.parquet"))
    if not paths:
        log.error("no parquets in %s", LABELED_DIR)
        return 1

    enriched_count = 0
    for path in paths:
        try:
            df = pd.read_parquet(path)
        except Exception as e:
            log.warning("skip %s: %s", path.name, e)
            continue

        existing = [c for c in NEW_FEATURES if c in df.columns]
        if len(existing) == len(NEW_FEATURES):
            log.info("%s already enriched — skipping", path.stem)
            continue

        enriched = enrich_one(df)
        enriched.to_parquet(path)
        enriched_count += 1
        log.info("%s: +%d new feature cols", path.stem, len(NEW_FEATURES))

    log.info("Done. Enriched %d of %d parquets.", enriched_count, len(paths))
    return 0


if __name__ == "__main__":
    sys.exit(main())
