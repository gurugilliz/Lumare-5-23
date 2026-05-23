# Calibration

How Lumare turns raw composite scores into graded letter outputs, why we
enforce monotonicity, and how to reproduce any grade in `config/grades.yaml`.

## The principle

A detector emits a Detection with a `ScoreComponents` block. The scoring
layer turns that into a composite score in `[0, 1]`. A raw score is
meaningless without reference — does 0.73 mean "pretty good" or "rarely
this good"? The only way to know is to compute, on historical data, the
realized forward return distribution of detections grouped by score
percentile, and publish those numbers alongside the thresholds.

That's calibration.

## The monotonicity guard

For grades to be trustworthy, higher letters must correspond to higher
realized forward returns:

```
mean_return(A+) > mean_return(A) > mean_return(B+) > mean_return(B)
                                                   > mean_return(C)
                                                   > mean_return(D)
```

Strict monotonicity. If this fails, `calibrate.py` exits with a non-zero
status and refuses to write `config/grades.yaml`. The spec is explicit:

> "If monotonicity fails, calibration exits with a non-zero status and
> does NOT write the config. The failure mode is: investigate the detector
> or scoring weights, not the thresholds. Do not add ad-hoc overrides."

## Grade ladder presets

Some detectors have legitimate edge only at the tails — their middle
grades are noise. Rather than pretend to distinguish A vs B+ vs B vs C
when the forward-return spread across those buckets is under a basis point,
calibrate supports two presets:

| Preset | Grades | Percentile cutoffs |
|--------|--------|--------------------|
| `fine`   | A+ / A / B+ / B / C / D | 0.90 / 0.75 / 0.55 / 0.35 / 0.15 |
| `coarse` | A+ / B / D              | 0.90 / 0.35                     |

Pick `fine` first. Drop to `coarse` only if monotonicity fails AND you've
confirmed the detector + scoring are correct (i.e. the edge is genuinely
tail-only, not a bug). Document this choice in the detector's module
docstring.

The reference detector (`reference.price_above_200sma`) uses `coarse`
because "close > 200 SMA" is a broad filter; the edge concentrates in the
top 10% (strongly-trending names) vs the bottom 35% (barely above).

## CLI

```bash
python -m backend.scanner.calibrate \
    --scanner-id   <category.name> \
    --universe     lumare7 | lumare_extended | custom:A,B,C \
    --start        YYYY-MM-DD \
    --end          YYYY-MM-DD \
    --forward-days 10 \
    --holdout-days 0 \
    --grades       fine | coarse
```

Exit codes:
- **0** — calibration passed, `grades.yaml` updated.
- **1** — unexpected error (bug, crash).
- **2** — `CalibrationFailed` (monotonicity failure or insufficient sample).

## HTTP API

```
POST /api/v1/scanner/calibrate
{
  "scanner_id":   "swing.bull_flag",
  "universe":     "lumare_extended",
  "start":        "2021-01-04",
  "end":          "2024-12-31",
  "forward_days": 10,
  "holdout_days": 0,
  "explicit":     true
}
```

`explicit: true` is required — calibration is a heavy backtest and we
don't want it firing on a casual browser fetch.

Response on success: the calibration report. On monotonicity failure:
HTTP 422 with the failure message.

## Reading a `grades.yaml` entry

```yaml
reference:
  price_above_200sma:
    A+: 0.729753                # score threshold for A+ bucket
    B:  0.434054                # score threshold for B bucket
    forward_return_window_days: 10
    calibration:
      sample_size: 11914
      date_range: ["2021-01-04", "2024-12-31"]
      realized_forward_return_by_grade:
        A+: 0.038822            # +3.88% 10d mean forward return
        B:  0.013206            # +1.32%
        D:  0.012142            # +1.21%
      monotonicity_check: PASSED
```

Anything not in the `realized_forward_return_by_grade` dict uses the
"residual" bucket (D for 3-grade; C for 5-grade; always bottom).

## Reproducibility checklist

Every calibration run captures:

- Universe snapshot (ticker list at the time of the run)
- Date range
- Forward-return window
- Sample size per grade
- Realized mean return per grade
- Monotonicity status
- (Optional) Holdout-window monotonicity status

If you need to re-run an existing calibration: the universe yaml is
committed, the date range is in the report, and the forward-return window
is part of the entry. Every piece of information needed to reproduce is
in-tree.

## When calibration fails — diagnostic checklist

1. **Sample size too small** — raise the window length or universe size.
   Minimum enforced floor: 50 detections.
2. **Scoring weights misallocated** — if the signal-bearing component
   only gets 10% of the weight, noise dominates the ordering in the
   middle buckets. Look at the component value distribution per bucket.
3. **Detector signal is tail-only** — fine-grade monotonicity fails but
   coarse-grade passes. Document why (in the detector's docstring) and
   switch to `--grades coarse`.
4. **Detector bug** — e.g. saturating scoring functions that flatten the
   signal in the middle. The reference detector hit this originally (a
   linear clip at +30% above the 200 SMA flattened everything above 30%).
   Fix: use a soft-saturating curve like `x / (x + k)`.

Never respond to a failure by hand-editing the thresholds.

## The trivial reference as a canary

`reference.price_above_200sma` is kept permanently because its calibration
is a regression test for the framework. If a framework change breaks its
monotonicity without any detector-side change, something upstream is wrong
(scoring weights, adapter data, compute_score arithmetic).
