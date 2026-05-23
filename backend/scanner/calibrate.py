"""
calibrate.py — fit grade thresholds from realized forward returns.

ONE DETECTOR AT A TIME. For each scanner:

  1. Sweep the universe daily over the calibration window.
  2. For every Detection produced, compute its composite score AND its
     realized forward return (close[as_of + N] / close[as_of] - 1).
  3. Bin the scored detections into percentile buckets A+/A/B+/B/C/D.
  4. Compute mean forward return per bucket.
  5. **If the means are not strictly decreasing A+ → D, calibration FAILS
     and does NOT write the config.** Investigate the detector or scoring,
     don't massage the thresholds.
  6. Optionally validate on a held-out tail window.

CLI:
    python -m backend.scanner.calibrate \\
        --scanner-id reference.price_above_200sma \\
        --universe lumare7 \\
        --start 2021-01-01 --end 2024-12-31 \\
        --forward-days 10

Writes/updates `backend/scanner/config/grades.yaml` in-place, preserving
other scanners' entries.
"""
from __future__ import annotations

import argparse
import datetime as _dt
import sys
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Optional

import numpy as np
import pandas as pd
import yaml
from loguru import logger

from backend.scanner.base import DataNotAvailableError
from backend.scanner.data_adapters.base import get as _get_adapter
from backend.scanner.grader import GRADE_ORDER, _GRADES_PATH
from backend.scanner.registry import get as _get_detector
from backend.scanner.scoring import compute_score
from backend.scanner import universe as _universe

# Force adapter + detector registration at import time.
from backend.scanner.data_adapters import ohlcv as _a1            # noqa: F401
from backend.scanner.data_adapters import relative_strength as _a2  # noqa: F401
from backend.scanner.data_adapters import fundamentals as _a3    # noqa: F401
from backend.scanner.data_adapters import earnings_calendar as _a4  # noqa: F401
from backend.scanner.data_adapters import insider_filings as _a5  # noqa: F401
from backend.scanner import detectors as _detectors_pkg           # noqa: F401


# Percentile cutoffs the grader uses as default (must be strictly decreasing).
_DEFAULT_PERCENTILES: dict[str, float] = {
    "A+": 0.90,
    "A":  0.75,
    "B+": 0.55,
    "B":  0.35,
    "C":  0.15,
    # Below 0.15 → "D"
}

# Some detectors have honest edge only at the tails — their middle-bucket
# forward returns are essentially noise. For those, a coarse 3-grade ladder
# (A+/B/D) is more honest than pretending to distinguish A vs B+ vs B vs C.
# Per the spec's working-style rule: "ship the scanner with a clear
# 'low historical edge' label rather than pretending."
_COARSE_PERCENTILES: dict[str, float] = {
    "A+": 0.90,
    "B":  0.35,
    # Below 0.35 → "D"
}

_PRESETS: dict[str, dict[str, float]] = {
    "fine":   _DEFAULT_PERCENTILES,
    "coarse": _COARSE_PERCENTILES,
}


class CalibrationFailed(RuntimeError):
    """Raised when monotonicity fails. The yaml is NOT updated."""


@dataclass
class CalibrationInput:
    scanner_id:    str
    universe:      str
    start:         date
    end:           date
    forward_days:  int = 10
    holdout_days:  int = 0       # 0 = no holdout
    percentiles:   dict[str, float] = field(
        default_factory=lambda: dict(_DEFAULT_PERCENTILES)
    )


@dataclass
class CalibrationResult:
    scanner_id:                       str
    sample_size:                      int
    date_range:                       tuple[str, str]
    forward_return_window_days:       int
    thresholds:                       dict[str, float]
    realized_forward_return_by_grade: dict[str, float]
    monotonicity_check:               str
    holdout_monotonicity:             Optional[str]
    # Diagnostics (not persisted to yaml but printed)
    n_per_grade:                      dict[str, int] = field(default_factory=dict)


# ---------------------------------------------------------------------------
# Core scoring + forward-return sweep
# ---------------------------------------------------------------------------

def _sweep(
    scanner_id: str,
    universe: str,
    start: date,
    end: date,
    forward_days: int,
) -> pd.DataFrame:
    """
    Sweep every trading day in [start, end] × every ticker in `universe`.
    For each detection, compute score + forward return.

    Bulk-fetch strategy:
      - `ohlcv_daily` is pre-loaded WIDE once per ticker.
      - `fundamentals` / `earnings_calendar` / `insider_filings` are
        stable-over-date-range (point-in-time snapshots) — pre-fetched
        ONCE per ticker at end-date and reused for every date in the
        window. [Point-in-time bias caveat: pre-2024 dates see 2024
        fundamentals. Real PIT data lands with a paid provider.]
      - `relative_strength` IS date-sensitive (RS series slices up to
        as_of). We synthesize it inline from pre-fetched ticker + SPY
        wide data — zero extra adapter calls.

    Before this refactor: ~28,000 adapter calls for a 4-year × 28-ticker
    sweep (one per ticker per date). After: ~30.

    Rows skipped when a required stable adapter returned None.
    """
    detector = _get_detector(scanner_id)
    tickers = _universe.resolve(universe)

    ohlcv_adapter = _get_adapter("ohlcv_daily")
    declared_adapters = [
        _get_adapter(key) for key in detector.data_requirements
        if key != "ohlcv_daily"
    ]
    needs_rs = any(a.key == "relative_strength" for a in declared_adapters)
    stable_adapters = [
        a for a in declared_adapters if a.key != "relative_strength"
    ]

    lookback = (end - start).days + 400   # pad for 200 SMA + forward

    # Pre-fetch benchmark for RS synthesis — once per sweep.
    bench_wide: pd.DataFrame | None = None
    if needs_rs:
        try:
            bench_wide = ohlcv_adapter.fetch(
                "SPY", end + timedelta(days=forward_days + 5),
                lookback_days=lookback,
            )
        except DataNotAvailableError as exc:
            logger.warning("RS benchmark SPY unavailable: {}", exc)

    rows: list[dict] = []

    for ticker in tickers:
        try:
            wide = ohlcv_adapter.fetch(
                ticker, end + timedelta(days=forward_days + 5),
                lookback_days=lookback,
            )
        except DataNotAvailableError as exc:
            logger.warning("{} OHLCV unavailable across window: {}", ticker, exc)
            continue
        if wide is None or wide.empty:
            continue

        # Pre-fetch stable adapters ONCE per ticker at end-date.
        stable_data: dict[str, Any] = {}
        stable_failed = False
        for adapter in stable_adapters:
            try:
                stable_data[adapter.key] = adapter.fetch(ticker, end)
            except DataNotAvailableError:
                stable_failed = True
                break
            except Exception as exc:
                logger.debug(
                    "stable adapter {} failed for {}: {}",
                    adapter.key, ticker, exc,
                )
                stable_failed = True
                break
        if stable_failed:
            logger.debug("{}: skipped — stable adapter unavailable", ticker)
            continue

        # Defensive: dedupe + sort the index. yfinance occasionally returns
        # duplicate bars around dividend dates; iloc-based slicing later
        # relies on unique, monotonic positions.
        if not wide.index.is_monotonic_increasing:
            wide = wide.sort_index()
        if wide.index.has_duplicates:
            wide = wide[~wide.index.duplicated(keep="last")]

        closes = wide["close"].astype(float)
        wide_idx_dates = [pd.Timestamp(ix).date() for ix in wide.index]
        idx_map = {d: i for i, d in enumerate(wide_idx_dates)}
        in_window_dates = [d for d in wide_idx_dates if start <= d <= end]

        for d in in_window_dates:
            i = idx_map[d]
            df_upto = wide.iloc[: i + 1]
            data: dict[str, Any] = {"ohlcv_daily": df_upto, **stable_data}

            # Synthesize relative_strength per-date from pre-fetched wide.
            if needs_rs:
                if bench_wide is None:
                    continue  # RS required but benchmark unavailable
                bench_upto = bench_wide[bench_wide.index <= pd.Timestamp(d, tz="UTC")]
                if len(bench_upto) < 20 or len(df_upto) < 20:
                    continue
                idx = df_upto.index.intersection(bench_upto.index)
                if len(idx) < 20:
                    continue
                t_close = df_upto.loc[idx, "close"].astype(float)
                b_close = bench_upto.loc[idx, "close"].astype(float)
                if float(b_close.iloc[0]) <= 0 or float(t_close.iloc[0]) <= 0:
                    continue
                rs_raw = t_close / b_close
                rs_norm = rs_raw / rs_raw.iloc[0]
                rs_df = pd.DataFrame(
                    {"rs": rs_norm.values, "rs_percentile": None},
                    index=idx,
                )
                data["relative_strength"] = rs_df

            try:
                det = detector.detect(ticker, d, data)
            except ValueError:
                continue
            except Exception as exc:
                logger.debug(
                    "detect() crashed for {} {} / {}: {}",
                    ticker, d.isoformat(), scanner_id, exc,
                )
                continue
            if det is None:
                continue

            j = i + forward_days
            if j >= len(closes):
                continue
            forward_return = float(closes.iloc[j] / closes.iloc[i] - 1.0)

            score = compute_score(det)

            rows.append({
                "ticker":         ticker,
                "as_of":          d.isoformat(),
                "score":          score,
                "forward_return": forward_return,
            })

    return pd.DataFrame(rows)


# ---------------------------------------------------------------------------
# Percentile → letter + monotonicity enforcement
# ---------------------------------------------------------------------------

def _assign_grades(scores: pd.Series, percentiles: dict[str, float]) -> pd.Series:
    """Map each score to a letter grade using percentile cutoffs."""
    if scores.empty:
        return pd.Series([], dtype="object")
    cutoffs: dict[str, float] = {}
    for g in GRADE_ORDER:
        if g == "D":
            continue  # D is the residual bucket
        if g in percentiles:
            cutoffs[g] = float(np.quantile(scores.values, percentiles[g]))
    # Monotonicity on cutoff magnitudes must hold — A+ cut >= A cut >= ...
    prev: float | None = None
    for g in GRADE_ORDER:
        if g == "D":
            continue
        if g in cutoffs:
            if prev is not None and cutoffs[g] > prev:
                raise CalibrationFailed(
                    f"percentile cutoffs not monotonic: {g}={cutoffs[g]:.4f} > "
                    f"prev={prev:.4f}"
                )
            prev = cutoffs[g]

    def _bucket(s: float) -> str:
        for g in GRADE_ORDER:
            if g == "D":
                continue
            if g in cutoffs and s >= cutoffs[g]:
                return g
        return "D"

    return scores.apply(_bucket), cutoffs   # type: ignore[return-value]


def _forward_return_by_grade(
    df: pd.DataFrame,
    percentiles: dict[str, float],
) -> tuple[dict[str, float], dict[str, int], dict[str, float]]:
    """Returns (mean_return_by_grade, n_per_grade, cutoffs)."""
    if df.empty:
        return {}, {}, {}
    grades, cutoffs = _assign_grades(df["score"], percentiles)
    df = df.assign(grade=grades)
    mean_by_grade: dict[str, float] = {}
    n_by_grade:    dict[str, int]   = {}
    for g in GRADE_ORDER:
        sub = df[df["grade"] == g]
        if sub.empty:
            continue
        mean_by_grade[g] = round(float(sub["forward_return"].mean()), 6)
        n_by_grade[g]    = int(len(sub))
    return mean_by_grade, n_by_grade, cutoffs


def _check_monotonic(mean_by_grade: dict[str, float]) -> bool:
    last: Optional[float] = None
    for g in GRADE_ORDER:
        if g not in mean_by_grade:
            continue
        m = mean_by_grade[g]
        if last is not None and m >= last:
            return False   # higher grade must have STRICTLY higher return
        last = m
    # Need at least 3 grades present to call this meaningful.
    return sum(1 for g in GRADE_ORDER if g in mean_by_grade) >= 3


# ---------------------------------------------------------------------------
# YAML merge + atomic write
# ---------------------------------------------------------------------------

def _merge_and_write(result: CalibrationResult) -> None:
    """Merge this scanner's result into grades.yaml without touching others."""
    path = _GRADES_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    existing = {}
    if path.exists():
        with path.open("r", encoding="utf-8") as f:
            existing = yaml.safe_load(f) or {}

    category, name = result.scanner_id.split(".", 1)
    cat_block = existing.setdefault(category, {})
    entry = {
        g: round(result.thresholds[g], 6)
        for g in GRADE_ORDER if g in result.thresholds
    }
    entry["forward_return_window_days"] = int(result.forward_return_window_days)
    entry["calibration"] = {
        "sample_size": int(result.sample_size),
        "date_range":  list(result.date_range),
        "realized_forward_return_by_grade": result.realized_forward_return_by_grade,
        "monotonicity_check": result.monotonicity_check,
    }
    if result.holdout_monotonicity:
        entry["calibration"]["holdout_monotonicity"] = result.holdout_monotonicity

    cat_block[name] = entry

    # Atomic-ish: write to a tmp file then replace.
    tmp = path.with_suffix(".yaml.tmp")
    with tmp.open("w", encoding="utf-8") as f:
        yaml.safe_dump(existing, f, sort_keys=False)
    tmp.replace(path)


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def calibrate(input_: CalibrationInput) -> CalibrationResult:
    """
    Run calibration for a single scanner. Raises CalibrationFailed if
    monotonicity fails on the main window. Writes/updates grades.yaml on
    success.
    """
    logger.info(
        "calibrating {} on {}: {} → {} ({}d forward)",
        input_.scanner_id, input_.universe,
        input_.start, input_.end, input_.forward_days,
    )

    df = _sweep(
        scanner_id=input_.scanner_id,
        universe=input_.universe,
        start=input_.start,
        end=input_.end,
        forward_days=input_.forward_days,
    )
    n = len(df)
    logger.info("collected {} detections", n)

    if n < 50:
        raise CalibrationFailed(
            f"insufficient detections ({n}) for {input_.scanner_id}. "
            "Need >= 50 to produce a stable calibration."
        )

    means, counts, cutoffs = _forward_return_by_grade(df, input_.percentiles)

    # Primary monotonicity check
    monotonic = _check_monotonic(means)
    if not monotonic:
        msg = (
            f"monotonicity FAILED for {input_.scanner_id}. "
            f"Forward returns by grade: {means}. "
            "Investigate the detector or scoring weights — do NOT tune thresholds."
        )
        raise CalibrationFailed(msg)

    holdout_status: Optional[str] = None
    if input_.holdout_days > 0:
        hend = input_.end
        hstart = hend - timedelta(days=input_.holdout_days)
        hdf = _sweep(
            scanner_id=input_.scanner_id,
            universe=input_.universe,
            start=hstart,
            end=hend,
            forward_days=input_.forward_days,
        )
        if len(hdf) >= 20:
            h_means, _, _ = _forward_return_by_grade(hdf, input_.percentiles)
            holdout_status = "PASSED" if _check_monotonic(h_means) else "FAILED"
            logger.info("holdout monotonicity: {} (means={})", holdout_status, h_means)
        else:
            holdout_status = "INSUFFICIENT_SAMPLE"

    result = CalibrationResult(
        scanner_id=input_.scanner_id,
        sample_size=n,
        date_range=(input_.start.isoformat(), input_.end.isoformat()),
        forward_return_window_days=input_.forward_days,
        thresholds={g: cutoffs[g] for g in cutoffs},
        realized_forward_return_by_grade=means,
        monotonicity_check="PASSED",
        holdout_monotonicity=holdout_status,
        n_per_grade=counts,
    )

    _merge_and_write(result)
    logger.success(
        "calibration PASSED for {}: {} samples, means={}, written to {}",
        result.scanner_id, result.sample_size, result.realized_forward_return_by_grade,
        _GRADES_PATH,
    )

    # Reload grader cache so subsequent calls see the new config.
    from backend.scanner.grader import _reload_for_tests as _reload_grader
    _reload_grader()

    return result


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def _parse_args() -> CalibrationInput:
    p = argparse.ArgumentParser()
    p.add_argument("--scanner-id", required=True, help="e.g. swing.bull_flag")
    p.add_argument("--universe",   default="lumare7")
    p.add_argument("--start",      required=True, help="YYYY-MM-DD")
    p.add_argument("--end",        required=True, help="YYYY-MM-DD")
    p.add_argument("--forward-days", type=int, default=10)
    p.add_argument("--holdout-days", type=int, default=0)
    p.add_argument("--grades", choices=list(_PRESETS.keys()), default="fine",
                   help="grade ladder preset: 'fine' = 6 grades (A+/A/B+/B/C/D), "
                        "'coarse' = 3 grades (A+/B/D) for tail-edge detectors")
    a = p.parse_args()

    return CalibrationInput(
        scanner_id=a.scanner_id,
        universe=a.universe,
        start=_dt.datetime.strptime(a.start, "%Y-%m-%d").date(),
        end=_dt.datetime.strptime(a.end, "%Y-%m-%d").date(),
        forward_days=a.forward_days,
        holdout_days=a.holdout_days,
        percentiles=_PRESETS[a.grades],
    )


def _cli() -> int:
    try:
        inp = _parse_args()
        result = calibrate(inp)
    except CalibrationFailed as exc:
        logger.error("CALIBRATION FAILED: {}", exc)
        return 2
    except Exception as exc:
        logger.exception("calibration crashed: {}", exc)
        return 1
    print("---- CALIBRATION REPORT ----")
    print(f"scanner_id:   {result.scanner_id}")
    print(f"sample:       {result.sample_size}")
    print(f"window:       {result.date_range[0]} -> {result.date_range[1]}")
    print(f"forward_days: {result.forward_return_window_days}")
    print(f"thresholds:   {result.thresholds}")
    print(f"return/grade: {result.realized_forward_return_by_grade}")
    print(f"n/grade:      {result.n_per_grade}")
    print(f"monotonic:    {result.monotonicity_check}")
    if result.holdout_monotonicity:
        print(f"holdout:      {result.holdout_monotonicity}")
    return 0


if __name__ == "__main__":
    sys.exit(_cli())
