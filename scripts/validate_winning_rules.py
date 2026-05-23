"""
validate_winning_rules.py — OOS validation of the "winning rules" discovered
in a prior optimization session:

  ENTRY:   Weinstein Stage 2 + Full Bull EMA Stack (21>50>200) + CMF > 0 + Vol >= 1.0x
  AVOID:   DeMark TD9 sell (count >= 8), bearish RSI divergence, RSI > 75, Vol < 0.8x
  EXIT:    Trailing stop at 6x ATR, max 45-day hold, scale-out half at 2R,
           time-based profit at 15 days if green.

Target (from prior claim): ~73% WR, PF 4.25, +779% return.

Runs a proper event-driven trade simulator on 5y of daily bars for 20 tickers.
No forward-looking bias: signals and indicators computed from bars[:t] only.
"""
from __future__ import annotations

import argparse
import json
import logging
import sys
from dataclasses import dataclass, asdict, field
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend.backtest.labeler import compute_atr

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
log = logging.getLogger("validate_rules")

LABELED_DIR = Path("data/labeled")
OUTPUT_PATH = Path("data/labeled/winning_rules_report.json")

# ---------------------------------------------------------------------------
# Indicator computations — pure, computed once per ticker
# ---------------------------------------------------------------------------

def ema(s: pd.Series, p: int) -> pd.Series:
    return s.ewm(span=p, adjust=False).mean()


def sma(s: pd.Series, p: int) -> pd.Series:
    return s.rolling(p).mean()


def rsi(s: pd.Series, p: int = 14) -> pd.Series:
    delta = s.diff()
    gain = delta.where(delta > 0, 0.0).rolling(p).mean()
    loss = (-delta.where(delta < 0, 0.0)).rolling(p).mean()
    rs = gain / loss.replace(0, np.nan)
    return (100 - 100 / (1 + rs)).fillna(50.0)


def cmf(df: pd.DataFrame, p: int = 20) -> pd.Series:
    hl = (df["high"] - df["low"]).replace(0, np.nan)
    mfm = ((df["close"] - df["low"]) - (df["high"] - df["close"])) / hl
    mfv = (mfm * df["volume"]).fillna(0.0)
    return (mfv.rolling(p).sum() / df["volume"].rolling(p).sum().replace(0, np.nan)).fillna(0.0)


def weinstein_stage(close: pd.Series, sma30w: pd.Series) -> pd.Series:
    """
    Simplified Weinstein stage:
      1 = basing (close near flat SMA)
      2 = advancing (close > SMA, SMA rising)
      3 = topping (close near flat SMA after Stage 2)
      4 = declining (close < SMA, SMA falling)
    """
    slope = sma30w.diff(10) / sma30w.shift(10).abs()
    out = pd.Series(index=close.index, dtype="float64")
    above = close > sma30w
    rising = slope > 0.002
    falling = slope < -0.002
    out[above & rising] = 2.0
    out[(~above) & falling] = 4.0
    # Stage 1: flat SMA, close not far below/above
    flat = ~rising & ~falling
    out[flat & above] = 3.0  # slight tilt — topping if above flat MA
    out[flat & ~above] = 1.0
    # Defaults
    out[out.isna()] = 1.0
    return out


def demark_td9_sell(close: pd.Series) -> pd.Series:
    """
    Simplified DeMark TD sell setup count.
    Counter increments when close > close shifted 4 bars; resets otherwise.
    A count >= 8 means the "setup" is mature → trend exhaustion.
    """
    up = (close > close.shift(4)).astype(int)
    count = pd.Series(0, index=close.index, dtype=int)
    c = 0
    for i, u in enumerate(up.values):
        if u == 1:
            c += 1
        else:
            c = 0
        count.iloc[i] = c
    return count


def bearish_rsi_divergence(
    close: pd.Series, rsi_s: pd.Series, lookback: int = 20
) -> pd.Series:
    """
    Bearish divergence: price made a higher-high over the lookback but RSI
    made a lower-high over the same window.
    """
    out = pd.Series(False, index=close.index)
    for i in range(lookback, len(close)):
        window_c = close.iloc[i - lookback:i + 1]
        window_r = rsi_s.iloc[i - lookback:i + 1]
        if window_c.iloc[-1] == window_c.max() and window_r.iloc[-1] < window_r.max():
            out.iloc[i] = True
    return out


# ---------------------------------------------------------------------------
# Entry / Avoid / Exit rule engines
# ---------------------------------------------------------------------------

@dataclass
class RuleConfig:
    # Entry
    require_stage_2: bool = True
    require_bull_stack: bool = True
    require_cmf_positive: bool = True
    min_volume_ratio: float = 1.0
    # Avoid
    avoid_td9_count: int = 8
    avoid_bearish_divergence: bool = True
    avoid_rsi_above: float = 75.0
    avoid_volume_below: float = 0.8
    # Exit
    trail_atr_mult: float = 6.0
    max_hold_days: int = 45
    scale_out_r_mult: float = 2.0
    time_profit_days: int = 15
    scale_out_fraction: float = 0.5


@dataclass
class Trade:
    ticker: str
    entry_date: str
    entry_price: float
    entry_atr: float
    initial_stop: float
    exit_date: str = ""
    exit_price: float = 0.0
    exit_reason: str = ""
    realized_pnl_pct: float = 0.0
    scale_out_pnl_pct: float = 0.0
    days_held: int = 0


def detect_entries(df: pd.DataFrame, cfg: RuleConfig) -> pd.Series:
    """Boolean Series: True where entry rules fire AND no avoid rules trigger."""
    close = df["close"]
    stage = df["stage"]
    ema21 = df["ema21"]
    ema50 = df["ema50"]
    ema200 = df["ema200"]
    cmf_v = df["cmf"]
    vol_ratio = df["vol_ratio"]
    rsi_v = df["rsi"]
    td9 = df["td9_sell"]
    bear_div = df["bearish_div"]

    entry_ok = pd.Series(True, index=df.index)
    if cfg.require_stage_2:
        entry_ok &= (stage == 2)
    if cfg.require_bull_stack:
        entry_ok &= (ema21 > ema50) & (ema50 > ema200) & (close > ema21)
    if cfg.require_cmf_positive:
        entry_ok &= cmf_v > 0
    entry_ok &= vol_ratio >= cfg.min_volume_ratio

    avoid = pd.Series(False, index=df.index)
    avoid |= td9 >= cfg.avoid_td9_count
    if cfg.avoid_bearish_divergence:
        avoid |= bear_div
    avoid |= rsi_v > cfg.avoid_rsi_above
    avoid |= vol_ratio < cfg.avoid_volume_below

    return entry_ok & ~avoid


def simulate_exits(
    df: pd.DataFrame, entries: pd.Series, cfg: RuleConfig, ticker: str
) -> list[Trade]:
    """
    Walk forward from each entry bar and simulate the exit logic.
    Only one position at a time per ticker (typical for this strategy).
    """
    trades: list[Trade] = []
    i = 0
    n = len(df)
    close = df["close"].to_numpy(dtype=float)
    high = df["high"].to_numpy(dtype=float)
    low = df["low"].to_numpy(dtype=float)
    atr_arr = df["atr"].to_numpy(dtype=float)
    dates = df.index

    entry_signals = entries.to_numpy(dtype=bool)

    while i < n - 1:
        if not entry_signals[i]:
            i += 1
            continue
        entry_price = close[i]
        entry_atr = atr_arr[i]
        if not np.isfinite(entry_atr) or entry_atr <= 0:
            i += 1
            continue
        initial_stop = entry_price - cfg.trail_atr_mult * entry_atr
        # Risk for R multiple calc = entry - initial_stop (positive, long direction)
        R = entry_price - initial_stop
        if R <= 0:
            i += 1
            continue

        highest_since_entry = entry_price
        trail_stop = initial_stop
        scaled_out = False
        scale_pnl_pct = 0.0
        exit_idx = None
        exit_reason = ""
        exit_price = entry_price

        for j in range(i + 1, min(i + 1 + cfg.max_hold_days, n)):
            # Update trail: trail 6xATR below highest close since entry
            if close[j] > highest_since_entry:
                highest_since_entry = close[j]
                trail_stop = max(trail_stop, highest_since_entry - cfg.trail_atr_mult * atr_arr[j])

            # Intrabar: did low break the trail?
            if low[j] <= trail_stop:
                exit_idx = j
                exit_price = trail_stop  # assume fill at trail
                exit_reason = "trail_stop"
                break

            # Scale-out at 2R (half position off at entry + 2R)
            if not scaled_out and high[j] >= entry_price + cfg.scale_out_r_mult * R:
                scaled_out = True
                # Realized half at 2R
                scale_pnl_pct = (cfg.scale_out_fraction) * (cfg.scale_out_r_mult * R / entry_price)

            # Time-based profit stop: if green after N days, take the remaining
            days_held = j - i
            if days_held >= cfg.time_profit_days and close[j] > entry_price:
                exit_idx = j
                exit_price = close[j]
                exit_reason = "time_profit"
                break

            # Max hold reached
            if days_held >= cfg.max_hold_days:
                exit_idx = j
                exit_price = close[j]
                exit_reason = "max_hold"
                break

        if exit_idx is None:
            # Fell off end of data without exiting — skip (can't resolve)
            i += 1
            continue

        # PnL: remaining fraction from entry to exit_price
        remaining_frac = (1 - cfg.scale_out_fraction) if scaled_out else 1.0
        base_pnl_pct = remaining_frac * (exit_price - entry_price) / entry_price
        total_pnl_pct = base_pnl_pct + scale_pnl_pct

        trades.append(Trade(
            ticker=ticker,
            entry_date=str(dates[i].date()) if hasattr(dates[i], "date") else str(dates[i]),
            entry_price=round(entry_price, 4),
            entry_atr=round(entry_atr, 4),
            initial_stop=round(initial_stop, 4),
            exit_date=str(dates[exit_idx].date()) if hasattr(dates[exit_idx], "date") else str(dates[exit_idx]),
            exit_price=round(exit_price, 4),
            exit_reason=exit_reason,
            realized_pnl_pct=round(total_pnl_pct, 5),
            scale_out_pnl_pct=round(scale_pnl_pct, 5),
            days_held=int(exit_idx - i),
        ))
        i = exit_idx + 1  # no overlapping positions

    return trades


# ---------------------------------------------------------------------------
# Per-ticker orchestration
# ---------------------------------------------------------------------------

def prep_ticker(path: Path) -> pd.DataFrame | None:
    """Load a labeled parquet and compute all indicators needed for the rules."""
    df = pd.read_parquet(path)
    needed = {"open", "high", "low", "close", "volume"}
    if not needed.issubset(df.columns):
        return None
    df = df[["open", "high", "low", "close", "volume"]].copy()
    df = df.sort_index()
    if len(df) < 260:
        return None
    # ATR
    df["atr"] = compute_atr(df, 14)
    # EMAs
    df["ema21"] = ema(df["close"], 21)
    df["ema50"] = ema(df["close"], 50)
    df["ema200"] = ema(df["close"], 200)
    # Weinstein 30-week SMA (150 daily bars) for stage
    df["sma30w"] = sma(df["close"], 150)
    df["stage"] = weinstein_stage(df["close"], df["sma30w"])
    # CMF, volume ratio
    df["cmf"] = cmf(df, 20)
    df["vol_avg20"] = df["volume"].rolling(20).mean()
    df["vol_ratio"] = (df["volume"] / df["vol_avg20"].replace(0, np.nan)).fillna(1.0)
    # RSI
    df["rsi"] = rsi(df["close"], 14)
    df["bearish_div"] = bearish_rsi_divergence(df["close"], df["rsi"], 20)
    # DeMark TD9
    df["td9_sell"] = demark_td9_sell(df["close"])
    # Drop warmup
    return df.dropna(subset=["sma30w", "ema200", "atr"]).copy()


# ---------------------------------------------------------------------------
# Aggregate stats
# ---------------------------------------------------------------------------

def compute_stats(trades: list[Trade]) -> dict:
    if not trades:
        return {"n_trades": 0}
    pnl = np.array([t.realized_pnl_pct for t in trades])
    wins = pnl[pnl > 0]
    losses = pnl[pnl <= 0]
    win_rate = float(len(wins) / len(pnl))
    avg_win = float(wins.mean()) if len(wins) else 0.0
    avg_loss = float(losses.mean()) if len(losses) else 0.0
    gross_win = float(wins.sum())
    gross_loss = float(abs(losses.sum()))
    pf = gross_win / gross_loss if gross_loss > 0 else float("inf")
    # Simple compounded return assuming equal sizing
    compounded = float(np.prod(1 + pnl) - 1)
    exit_reasons: dict[str, int] = {}
    for t in trades:
        exit_reasons[t.exit_reason] = exit_reasons.get(t.exit_reason, 0) + 1
    hold_days = [t.days_held for t in trades]

    # Sharpe-ish: annualized from trade returns
    if len(pnl) > 1:
        sharpe = float(pnl.mean() / pnl.std(ddof=1) * np.sqrt(252 / max(np.mean(hold_days), 1)))
    else:
        sharpe = 0.0

    return {
        "n_trades": int(len(trades)),
        "win_rate": round(win_rate, 4),
        "profit_factor": round(pf, 3) if pf != float("inf") else None,
        "avg_win_pct": round(avg_win, 5),
        "avg_loss_pct": round(avg_loss, 5),
        "compounded_return_pct": round(compounded, 4),
        "sharpe_rough": round(sharpe, 3),
        "avg_hold_days": round(float(np.mean(hold_days)), 1),
        "exit_reasons": exit_reasons,
    }


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--tickers", default="")
    args = parser.parse_args()

    cfg = RuleConfig()
    log.info("Rule config: %s", asdict(cfg))

    if args.tickers:
        names = [t.strip() for t in args.tickers.split(",") if t.strip()]
        paths = [LABELED_DIR / f"{n.replace('-', '_')}.parquet" for n in names]
    else:
        paths = sorted(LABELED_DIR.glob("*.parquet"))
        paths = [p for p in paths if p.stem not in ("dataset_summary",)]

    paths = [p for p in paths if p.exists()]
    log.info("Tickers: %s", [p.stem for p in paths])

    all_trades: list[Trade] = []
    per_ticker: dict[str, dict] = {}

    for path in paths:
        df = prep_ticker(path)
        if df is None or df.empty:
            log.warning("%s: insufficient data", path.stem)
            continue
        entries = detect_entries(df, cfg)
        n_signals = int(entries.sum())
        trades = simulate_exits(df, entries, cfg, path.stem)
        stats = compute_stats(trades)
        stats["n_entry_signals"] = n_signals
        per_ticker[path.stem] = stats
        all_trades.extend(trades)
        log.info("%s: %d entries → %d trades  WR=%s  PF=%s  ret=%s  avg_hold=%s",
                 path.stem, n_signals, stats["n_trades"], stats.get("win_rate"),
                 stats.get("profit_factor"), stats.get("compounded_return_pct"),
                 stats.get("avg_hold_days"))

    combined = compute_stats(all_trades)
    log.info("=" * 72)
    log.info("POOLED RESULTS (%d tickers, %d trades)", len(per_ticker), combined.get("n_trades", 0))
    log.info("  Win Rate:      %s", combined.get("win_rate"))
    log.info("  Profit Factor: %s", combined.get("profit_factor"))
    log.info("  Avg Win:       %s", combined.get("avg_win_pct"))
    log.info("  Avg Loss:      %s", combined.get("avg_loss_pct"))
    log.info("  Compounded:    %s", combined.get("compounded_return_pct"))
    log.info("  Sharpe (rough):%s", combined.get("sharpe_rough"))
    log.info("  Exit reasons:  %s", combined.get("exit_reasons"))
    log.info("  Avg hold days: %s", combined.get("avg_hold_days"))

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "rule_config": asdict(cfg),
        "claimed_performance": {"wr": 0.734, "pf": 4.25, "return_pct": 779, "trades": 86},
        "pooled": combined,
        "per_ticker": per_ticker,
        "n_tickers": len(per_ticker),
    }
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    with OUTPUT_PATH.open("w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, default=str)
    log.info("Report -> %s", OUTPUT_PATH)
    return 0


if __name__ == "__main__":
    sys.exit(main())
