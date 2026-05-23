"""
labeler.py — Ground-truth label generation for scoring backtests.

A label says "was this bar a good entry?" given a specific playbook definition.
Per playbook, we encode: hold window N bars, target K × ATR, stop S × ATR.

Label semantics per bar t:
  1 = within N bars, high[t+1..t+N] >= close[t] + K*ATR(t) BEFORE
      low[t+1..t+N] <= close[t] - S*ATR(t)  (for "long" direction)
  0 = stop was hit first, OR neither was hit in window
  NaN = bar has fewer than N future bars (unresolvable); exclude from fits.

Shorts use the symmetric rule (target below, stop above).
"""
from __future__ import annotations

from dataclasses import dataclass, asdict
from typing import Optional

import numpy as np
import pandas as pd


# ---------------------------------------------------------------------------
# Playbook parameters
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Playbook:
    name: str
    n_bars: int       # forward hold window
    k_target: float   # target multiple of ATR
    s_stop: float     # stop multiple of ATR


PLAYBOOKS: dict[str, Playbook] = {
    "trend":     Playbook("trend",     n_bars=20, k_target=2.0, s_stop=1.5),
    "reversion": Playbook("reversion", n_bars=5,  k_target=1.0, s_stop=1.0),
    "breakout":  Playbook("breakout",  n_bars=10, k_target=2.5, s_stop=1.2),
    # Tighter, shorter-horizon probe — tests whether v3 has edge on short-term moves.
    "scalp":     Playbook("scalp",     n_bars=5,  k_target=0.5, s_stop=0.75),
}


# ---------------------------------------------------------------------------
# ATR
# ---------------------------------------------------------------------------

def compute_atr(df: pd.DataFrame, period: int = 14) -> pd.Series:
    """
    Wilder-style ATR. Assumes df has columns high, low, close (lowercase).
    Returns a Series aligned to df.index.
    """
    high, low, close = df["high"], df["low"], df["close"]
    prev_close = close.shift(1)
    tr = pd.concat(
        [high - low, (high - prev_close).abs(), (low - prev_close).abs()],
        axis=1,
    ).max(axis=1)
    # Wilder's smoothing = EWMA with alpha = 1/period
    atr = tr.ewm(alpha=1 / period, adjust=False).mean()
    return atr


# ---------------------------------------------------------------------------
# Labeling
# ---------------------------------------------------------------------------

def _label_one_direction(
    close: np.ndarray,
    high: np.ndarray,
    low: np.ndarray,
    atr: np.ndarray,
    n_bars: int,
    k_target: float,
    s_stop: float,
    direction: str,
) -> np.ndarray:
    """
    Vectorized-per-bar label. Returns float array of {1.0, 0.0, nan}.

    For each bar t we scan bars t+1..t+n_bars in order. Whichever of
    target/stop is touched first determines the label. If neither is
    touched, label = 0. If there aren't enough future bars, label = nan.
    """
    T = len(close)
    out = np.full(T, np.nan, dtype=float)
    if direction not in ("long", "short"):
        raise ValueError(f"direction must be 'long' or 'short', got {direction!r}")

    for t in range(T):
        if t + n_bars >= T:
            break  # rest stays nan
        a = atr[t]
        if not np.isfinite(a) or a <= 0:
            continue
        entry = close[t]
        if direction == "long":
            target = entry + k_target * a
            stop = entry - s_stop * a
        else:
            target = entry - k_target * a
            stop = entry + s_stop * a

        label = 0.0
        for j in range(t + 1, t + 1 + n_bars):
            hi, lo = high[j], low[j]
            if direction == "long":
                hit_target = hi >= target
                hit_stop = lo <= stop
            else:
                hit_target = lo <= target
                hit_stop = hi >= stop

            if hit_target and hit_stop:
                # Both touched on same bar — conservatively assume stop first.
                label = 0.0
                break
            if hit_target:
                label = 1.0
                break
            if hit_stop:
                label = 0.0
                break
        out[t] = label
    return out


def label_bars(
    df: pd.DataFrame,
    playbook: Playbook,
    atr: Optional[pd.Series] = None,
    direction: str = "long",
) -> pd.Series:
    """
    Produce a label Series indexed like df.

    df must have lowercase columns: open, high, low, close.
    If atr is None, it's computed with period=14.
    """
    required = {"open", "high", "low", "close"}
    missing = required - set(df.columns)
    if missing:
        raise ValueError(f"df missing columns: {sorted(missing)}")

    if atr is None:
        atr = compute_atr(df, 14)

    labels = _label_one_direction(
        close=df["close"].to_numpy(dtype=float),
        high=df["high"].to_numpy(dtype=float),
        low=df["low"].to_numpy(dtype=float),
        atr=atr.to_numpy(dtype=float),
        n_bars=playbook.n_bars,
        k_target=playbook.k_target,
        s_stop=playbook.s_stop,
        direction=direction,
    )
    return pd.Series(labels, index=df.index, name=f"label_{playbook.name}_{direction}")


def label_all_playbooks(
    df: pd.DataFrame,
    directions: tuple[str, ...] = ("long",),
    atr: Optional[pd.Series] = None,
) -> pd.DataFrame:
    """
    Convenience: produce labels for every playbook × direction combo.
    Returns a DataFrame with one column per combination.
    """
    if atr is None:
        atr = compute_atr(df, 14)
    cols: dict[str, pd.Series] = {"atr": atr}
    for pb in PLAYBOOKS.values():
        for d in directions:
            cols[f"label_{pb.name}_{d}"] = label_bars(df, pb, atr=atr, direction=d)
    return pd.DataFrame(cols, index=df.index)


def playbook_summary() -> dict:
    return {name: asdict(pb) for name, pb in PLAYBOOKS.items()}
