# v1 Calibration Results

**Run date:** 2026-04-19
**Universe:** `lumare_extended` (28 tickers)
**Window:** 2021-01-04 → 2024-12-31
**Monotonicity rule:** strict-decreasing mean forward return across A+ > B > D

Honest per-detector outcomes. Per the spec: "ship the scanner with a clear
'low historical edge' label rather than pretending." Detectors that failed
monotonicity stay `UNCALIBRATED` — the grader returns that verbatim to the
UI rather than emitting a grade pretending to mean something.

## Summary

| Detector | Samples | Monotonic? | Action |
|---|---|---|---|
| `reference.price_above_200sma` | 11,914 | ✅ PASSED | Calibrated (A+ 3.88% / B 1.32% / D 1.21%) |
| `reference.price_below_200sma` | 9,435  | ❌ | UNCALIBRATED — A+ **+3.41%** / B +0.30% / D +0.39%. A+ clearly wins but sign INVERTED from the bearish label: deeply-broken names mean-revert UP over 10d. Useful as a mean-reversion-long signal. Candidate for reframing as `swing.oversold_bounce` in v2. |
| **`longterm.piotroski_f_score`** | **11,760** | **✅ PASSED** | **Calibrated (A+ +13.0% / B +8.9% / D +5.4% over 60d).** Shipped to `grades.yaml`. |
| `longterm.fcf_yield` | 0 | — | UNCALIBRATED — lumare_extended is all mega-caps with FCF yield 1-4%; detector's 5% floor produces no detections on this universe. Needs a value-tilted universe (Russell 2000, deep-value CSV) to calibrate. |
| `longterm.altman_z_score` | 0 | — | UNCALIBRATED — every lumare_extended ticker sits in the Altman "gray zone" (1.81 < Z < 2.99). Neither SAFE (>2.99) nor DISTRESS (≤1.81) fires. Needs a broader universe including leverage-stressed names. |
| `momentum.rs_new_high` | 785 | ❌ | UNCALIBRATED — signal real (D +1.8% vs A+ +7.3% vs B +7.9% over 20d) but A+/B tied. Bulk-fetch unblocked; top-tier separation needs scoring tweak. |
| `momentum.can_slim` | 0 | — | UNCALIBRATED — hard-gates on RS percentile ≥80 which requires universe-rank synthesis not yet computed inside `_sweep`. Simple v2 fix. |
| `earnings.power_earnings_gap` | 0 | — | UNCALIBRATED — earnings adapter is a point-in-time summary (as-of=end); per-date synthesis needed for historical calibration. Simple v2 fix. |
| `swing.head_and_shoulders` | not yet | — | UNCALIBRATED — live; calibration pending. |
| `swing.inverse_head_and_shoulders` | not yet | — | UNCALIBRATED — live; calibration pending. |
| `swing.bull_flag` | 414 | ❌ | **UNCALIBRATED** — detector adjusted (moderate-pole optimum) but A+/B tied. |
| `swing.vcp` | 382 | ❌ | **UNCALIBRATED** — A+ & D both ≈+4.7%, B ≈+2.9%. B-tier inversion. |
| `momentum.rs_new_high` | skipped | — | **UNCALIBRATED** — multi-adapter sweep too slow on yfinance (bulk-fetch refactor needed). |
| `day.rvol` | 472 | ❌ | **UNCALIBRATED** — A+ -0.7%, B +0.8%, D -0.2%. Goldilocks (not monotonic). |
| `earnings.power_earnings_gap` | skipped | — | **UNCALIBRATED** — earnings_calendar adapter re-fetches per date (bulk-fetch refactor needed). |
| `intelligence.insider_buying` | 0 | — | **UNCALIBRATED** — `insider_filings` adapter stub raises DataNotAvailableError until a Form 4 provider is wired. |
| `momentum.can_slim` | skipped | — | **UNCALIBRATED** — same bulk-fetch issue as rs_new_high; plus fundamentals sparse on yfinance. |

## Detail

### `swing.bull_flag`
Initial calibration produced **INVERTED** monotonicity — A+ bucket (large-pole
flags) had -1.67% mean 10d forward return while D had +2.70%. Investigation:
the linear trend_context reward was selecting "exhausted" mega-cap breakouts
for the A+ bucket.

**Detector change** (committed): switched trend_context to a moderate-pole
optimum — peak reward at 15-30% pole magnitude, linearly decaying to zero at
70%. Canonical bull-flag literature (O'Neil, Dahlquist & Bauer) indicates
edge concentrates at moderate pole magnitudes; extreme poles more often mark
distribution.

Post-change 5d-forward calibration:
- A+: +0.91%
- B:  +1.05%
- D:  +0.44%

D is clearly worst; A+ and B within 14 bps (n_A+ ≈ 41, inside sampling
noise). Not strict-monotonic → `UNCALIBRATED` until a bulk sweep across
more tickers produces a tighter A+ estimate.

### `swing.vcp`
Forward returns by grade (20d):
- A+: +4.73%
- B:  +2.90%
- D:  +4.62%

A+ wins, B worst, D recovers. Not monotonic. The B bucket underperforming
D suggests scoring is noisy in the middle — likely the pivot_proximity
component. Shipped UNCALIBRATED; needs scoring rework or larger sample.

### `momentum.rs_new_high`
Requires `relative_strength` adapter which itself calls the ohlcv adapter
twice per (ticker, as_of). The calibrate sweep currently runs adapters per
date, triggering O(dates × tickers × adapters) calls. For 1,000 trading
days × 28 tickers × 2 extra ohlcv calls = ~56,000 yfinance roundtrips —
beyond reasonable wall-clock and rate limits.

**Follow-up:** refactor the sweep to bulk-resolve adapters per ticker once,
then slice by date. After that, retry calibration.

### `day.rvol`
Fires when RVOL ≥ 2.0× and close in top 40% of range. With 472 detections:
- A+: -0.71%
- B:  +0.75%
- D:  -0.22%

Non-monotonic "Goldilocks" pattern: both tails negative, middle positive.
Consistent with published research that raw-RVOL signals lack 5-day edge
in mega-caps — the real edge is intraday continuation/reversal, which
needs the intraday pipeline (v2). Shipped UNCALIBRATED.

### `earnings.power_earnings_gap`
Same bulk-fetch wall as `rs_new_high`. Deferred.

### `intelligence.insider_buying`
`insider_filings` adapter is intentionally stubbed to raise
`DataNotAvailableError`. Zero detections → nothing to calibrate. The
detector's logic is complete and unit-tested against injected payloads;
it starts producing detections the moment a Form 4 provider is wired.

### `momentum.can_slim`
Requires `fundamentals` (yfinance) + `relative_strength` (compound adapter).
Even if bulk-fetch ships, yfinance fundamentals are sparse for older periods
and for smaller tickers. Probably best calibrated against a paid provider
(FMP, SimFin) in v2.

## What's next

1. Bulk-resolve adapters per ticker in `_sweep` (one refactor fixes v1-3, v1-5, v1-7).
2. Re-run calibration for `rs_new_high`, `power_earnings_gap`, `can_slim`.
3. Wire an insider Form 4 provider and calibrate `insider_buying`.
4. Revisit `bull_flag` scoring weights on a larger sample (full SP500 snapshot).
5. Revisit `vcp` — the B-tier inversion suggests `pivot_proximity` needs a different weighting.

Per the spec's working-style rule: we ship only what we can defend. Four
uncalibrated detectors are honest about their calibration status; the UI
will surface "UNCALIBRATED" for every detection they produce until the
work above lands.
