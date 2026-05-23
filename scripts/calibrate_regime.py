"""
calibrate_regime.py — Fit RegimeCalibration from historical daily bars.

Reads OHLCV for a diversified universe, computes regime features per bar,
runs the RAW decision tree (no hysteresis) per bar, and writes a
calibration artifact containing:

  - Per-transition confirmation windows tuned to reject transitions that
    revert within PERSISTENCE_K bars.
  - Empirical transition counts.
  - Fallback normalizers (observed 90th-percentile for adx, volume_ratio).

Run:   python scripts/calibrate_regime.py
Output: config/regime_calibration.json
"""
from __future__ import annotations

import logging
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import yfinance as yf

# Allow running from repo root
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend.core.regime_calibration import RegimeCalibration, DEFAULT_CALIBRATION_PATH
from backend.core.regime_engine import RegimeClassifier, RegimeState, REQUIRED_KEYS

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
log = logging.getLogger("calibrate_regime")

# ---------------------------------------------------------------------------
# Calibration parameters
# ---------------------------------------------------------------------------

UNIVERSE = ["SPY", "QQQ", "IWM", "TLT", "GLD", "DIA", "XLE", "XLK", "BTC-USD"]
PERIOD = "5y"
INTERVAL = "1d"

# A transition raw(A)->raw(B) is "valid" iff the raw state remains B for
# at least this many subsequent bars. False transitions are flickers.
PERSISTENCE_K = 5

# Target: keep transitions where reject_rate * N >= target_bars of suppression.
# We choose N so expected flickers suppressed is ~80% of observed flicker mass.
MIN_N = 1
MAX_N = 7

# ---------------------------------------------------------------------------
# Feature computation
# ---------------------------------------------------------------------------

def _true_range(h: pd.Series, l: pd.Series, c: pd.Series) -> pd.Series:
    c_prev = c.shift(1)
    return pd.concat([h - l, (h - c_prev).abs(), (l - c_prev).abs()], axis=1).max(axis=1)


def _adx(df: pd.DataFrame, period: int = 14) -> pd.Series:
    high, low, close = df["High"], df["Low"], df["Close"]
    up = high.diff()
    down = -low.diff()
    plus_dm = np.where((up > down) & (up > 0), up, 0.0)
    minus_dm = np.where((down > up) & (down > 0), down, 0.0)
    tr = _true_range(high, low, close)
    atr = tr.rolling(period).mean()
    plus_di = 100 * pd.Series(plus_dm, index=df.index).rolling(period).mean() / atr.replace(0, np.nan)
    minus_di = 100 * pd.Series(minus_dm, index=df.index).rolling(period).mean() / atr.replace(0, np.nan)
    dx = 100 * (plus_di - minus_di).abs() / (plus_di + minus_di).replace(0, np.nan)
    return dx.rolling(period).mean().fillna(0.0)


def compute_features(df: pd.DataFrame) -> pd.DataFrame:
    """Produce per-bar feature dict matching REQUIRED_KEYS."""
    close = df["Close"]
    high = df["High"]
    low = df["Low"]
    vol = df["Volume"].astype(float)

    returns = close.pct_change()
    realized_vol_30 = returns.rolling(30).std() * math.sqrt(252)
    vol_pct = realized_vol_30.rolling(252, min_periods=60).rank(pct=True) * 100

    atr14 = _true_range(high, low, close).rolling(14).mean()
    atr_pct = atr14.rolling(252, min_periods=60).rank(pct=True) * 100

    adx = _adx(df, 14)
    vol_avg20 = vol.rolling(20).mean()
    vol_ratio = (vol / vol_avg20.replace(0, np.nan)).fillna(1.0)

    breakout = close > high.rolling(20).max().shift(1)

    out = pd.DataFrame(index=df.index)
    out["vol_percentile"] = vol_pct.fillna(50.0).clip(0, 100)
    out["atr_percentile"] = atr_pct.fillna(50.0).clip(0, 100)
    out["adx"] = adx.clip(0, 100)
    out["volume_ratio"] = vol_ratio.clip(0, 100)
    out["breakout_detected"] = breakout.fillna(False)
    # Macro feeds aren't available here; use neutral defaults. The calibration
    # is primarily for technical-feature-driven regimes.
    out["macro_stress"] = False
    out["macro_liquidity_expanding"] = True
    return out.dropna()


# ---------------------------------------------------------------------------
# Raw classification pass (no hysteresis)
# ---------------------------------------------------------------------------

def raw_classify_series(features: pd.DataFrame) -> list[str]:
    """Run only the decision tree, one bar at a time, returning state names."""
    # Use a disposable classifier; we'll call its private decision-tree.
    clf = RegimeClassifier(confirmation_bars=1)
    states: list[str] = []
    for _, row in features.iterrows():
        data = {k: row[k] for k in REQUIRED_KEYS}
        # Validate & run tree. Bypass hysteresis entirely.
        validated = clf._validate_inputs(data)
        state, _conf, _factors = clf._decision_tree(validated)
        states.append(state.value)
    return states


# ---------------------------------------------------------------------------
# Calibration fitting
# ---------------------------------------------------------------------------

def fit_confirmation_bars(
    states: list[str], persistence_k: int
) -> tuple[dict[str, int], dict[str, int], dict[str, int]]:
    """
    Returns (confirmation_bars_map, transition_counts, flicker_counts).

    For each observed raw transition A->B at index t, it's a 'flicker' iff
    the raw state is NOT still B at t+persistence_k-1.
    """
    trans_count: dict[str, int] = {}
    flicker_count: dict[str, int] = {}
    n = len(states)
    for t in range(1, n):
        a, b = states[t - 1], states[t]
        if a == b:
            continue
        key = f"{a}->{b}"
        trans_count[key] = trans_count.get(key, 0) + 1
        # Check persistence
        end = min(n, t + persistence_k)
        persisted = all(states[i] == b for i in range(t, end))
        if not persisted:
            flicker_count[key] = flicker_count.get(key, 0) + 1

    # N = 1 + ceil(4 * flicker_rate); clamped to [MIN_N, MAX_N]
    conf_map: dict[str, int] = {}
    for key, total in trans_count.items():
        flicker = flicker_count.get(key, 0)
        rate = flicker / total if total > 0 else 0.0
        n_req = 1 + math.ceil(4 * rate)
        conf_map[key] = max(MIN_N, min(MAX_N, n_req))
    return conf_map, trans_count, flicker_count


def fit_fallback_norms(features: pd.DataFrame) -> dict[str, float]:
    """Use the 90th percentile as the normalizer denominator."""
    p90 = lambda s: float(s.quantile(0.90))
    return {
        "adx": p90(features["adx"]),
        "volume_ratio": p90(features["volume_ratio"]),
    }


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> int:
    all_states: list[str] = []
    all_features: list[pd.DataFrame] = []
    tickers_used: list[str] = []

    for ticker in UNIVERSE:
        try:
            df = yf.Ticker(ticker).history(period=PERIOD, interval=INTERVAL, auto_adjust=True)
            if len(df) < 300:
                log.warning("Skipping %s: only %d bars", ticker, len(df))
                continue
            df.columns = [c.title() for c in df.columns]
            feats = compute_features(df)
            if len(feats) < 250:
                log.warning("Skipping %s: only %d usable bars", ticker, len(feats))
                continue
            states = raw_classify_series(feats)
            log.info("%s: %d bars, %d unique states",
                     ticker, len(states), len(set(states)))
            all_states.extend(states)
            all_features.append(feats)
            tickers_used.append(ticker)
        except Exception as e:
            log.warning("Failed %s: %s", ticker, e)

    if not all_states:
        log.error("No data collected. Aborting.")
        return 1

    log.info("Total bars: %d across %d tickers", len(all_states), len(tickers_used))

    conf_map, trans_counts, flicker_counts = fit_confirmation_bars(all_states, PERSISTENCE_K)
    log.info("Observed %d distinct transitions:", len(trans_counts))
    for key, total in sorted(trans_counts.items(), key=lambda kv: -kv[1]):
        flick = flicker_counts.get(key, 0)
        log.info("  %-35s total=%4d  flickers=%4d  N=%d",
                 key, total, flick, conf_map[key])

    combined = pd.concat(all_features, ignore_index=True)
    norms = fit_fallback_norms(combined)
    log.info("Fallback norms: adx.p90=%.2f  volume_ratio.p90=%.2f",
             norms["adx"], norms["volume_ratio"])

    cal = RegimeCalibration(
        version="1.0",
        generated_at=datetime.now(timezone.utc).isoformat(),
        ticker_universe=tickers_used,
        n_bars_analyzed=len(all_states),
        default_confirmation_bars=3,
        confirmation_bars_map=conf_map,
        transition_counts=trans_counts,
        fallback_norms=norms,
        notes=(
            f"Fitted from {PERIOD} {INTERVAL} bars. "
            f"Persistence K={PERSISTENCE_K}, N in [{MIN_N},{MAX_N}]. "
            f"Macro features held at defaults during calibration."
        ),
    )
    cal.save(DEFAULT_CALIBRATION_PATH)
    log.info("Calibration written to %s", DEFAULT_CALIBRATION_PATH)
    return 0


if __name__ == "__main__":
    sys.exit(main())
