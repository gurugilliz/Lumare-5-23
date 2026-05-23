# Lumare Scanner

Standalone rule-based pattern scanner. An AskLivermore-style catalog of
detectors grouped by trading style, each emitting a calibrated grade + full
diagnostic data per hit.

## Architecture at a glance

```
┌─────────────────────┐
│  api/routes.py      │   GET /api/v1/scanner/{catalog, run, run-all,
│  (FastAPI router)   │   detection/<id>, calibration/<id>}, POST /calibrate
└──────────┬──────────┘
           ▼
┌─────────────────────┐       ┌──────────────────────┐
│  runner.py          │──────▶│  registry.py         │   registered detectors
│  (orchestration)    │       └──────────────────────┘
└──────────┬──────────┘
           ▼
┌─────────────────────┐       ┌──────────────────────┐
│  detectors/*        │──────▶│  data_adapters/*     │   ohlcv / fundamentals /
│  (one file each)    │       │                      │   earnings / insider / RS
└──────────┬──────────┘       └──────────────────────┘
           │
           ▼ emits Detection(...)
┌─────────────────────┐       ┌──────────────────────┐
│  scoring.py         │──────▶│  config/weights.yaml │   per-category weights
│  (composite score)  │       └──────────────────────┘
└──────────┬──────────┘
           ▼
┌─────────────────────┐       ┌──────────────────────┐
│  grader.py          │──────▶│  config/grades.yaml  │   calibrated thresholds
│  (score → letter)   │       └──────────────────────┘   (written by calibrate)
└─────────────────────┘
```

Calibration is a separate offline pipeline:

```
┌─────────────────────┐
│  calibrate.py       │   Sweeps universe × dates, scores every detection,
│  (CLI + API)        │   bins by score percentile, computes realized
│                     │   forward returns per bucket, enforces MONOTONICITY.
└──────────┬──────────┘
           ▼ writes (only on monotonic success)
    config/grades.yaml
```

## Quick start

```bash
# 1. Run the scanner for one detector across the lumare7 universe, today
curl 'http://localhost:8000/api/v1/scanner/run?scanner=reference.price_above_200sma&universe=lumare7'

# 2. Run every registered detector
curl 'http://localhost:8000/api/v1/scanner/run-all?universe=lumare7&min_grade=B'

# 3. See the catalog
curl 'http://localhost:8000/api/v1/scanner/catalog'

# 4. Calibrate a detector (CLI)
python -m backend.scanner.calibrate \
    --scanner-id reference.price_above_200sma \
    --universe lumare_extended \
    --start 2021-01-04 --end 2024-12-31 \
    --forward-days 10 --grades coarse

# 5. Or via API (must pass `explicit=true`)
curl -X POST http://localhost:8000/api/v1/scanner/calibrate \
    -H 'Content-Type: application/json' \
    -d '{"scanner_id":"reference.price_above_200sma", "universe":"lumare_extended", "start":"2021-01-04", "end":"2024-12-31", "forward_days":10, "explicit":true}'
```

## Reference detector — framework validation

`detectors/reference/price_above_200sma.py` is the trivial "close > 200 SMA"
detector. It exists permanently as a calibration anchor: the trend-following
"above-200-day" setup has well-documented edge in US equities, so any
framework change that breaks its monotonicity is a framework bug.

Current calibration (2021-01-04 → 2024-12-31, lumare_extended, 10d forward,
coarse 3-grade ladder):

| Grade | Threshold | Count | Mean forward return |
|-------|-----------|-------|---------------------|
| **A+** | score ≥ 0.730 | 1,192 | **+3.88%** |
| **B**  | score ≥ 0.434 | 6,552 | +1.32% |
| **D**  | (residual)    | 4,170 | +1.21% |

Monotonicity: PASSED (strict A+ > B > D).

## Categories + phasing

| Category | v1 | v2 | v3 |
|----------|----|----|----|
| **reference** | price_above_200sma | — | — |
| **swing** | bull_flag, vcp | bear_flag, cup_handle, qullamaggie, livermore_pivotal, pocket_pivot, ascending_triangle, falling_wedge, inverse_hs, hs_distribution, parabolic_short, weinstein_stage1, weinstein_stage3, fib_golden_pocket | short_squeeze |
| **day** | rvol (EOD-stub) | 5% gap, buyable gap up, change in character, high ADR, highest vol, recent doublers, unusual vol spike/surge | — |
| **premarket** | — | premarket_movers, postmarket_movers | — |
| **momentum** | rs_new_high, can_slim | minervini_trend_template, livermore_leaders | — |
| **earnings** | power_earnings_gap | earnings_next_week/month, earnings_watch, peg_flag | — |
| **intelligence** | insider_buying (adapter stub until provider chosen) | recent_ipo_breakout, ipo_base_builder, close_to_bottom | dark_pool_accum, options_flow_imbalance |
| **longterm** | — | buffett_compounder, munger_200wma, dividend_growth, minervini_buffett | — |

Only `reference.price_above_200sma` is live today. v1 detectors land one at
a time per the spec's working-style rule ("one detector at a time, fully
shipped").

## Adding a new detector

1. **Decide which category.** The scanner_id must be `category.name`.
2. **Write the detector** under `detectors/<category>/<name>.py`, decorated
   with `@register` from `backend.scanner.registry`. Implement the
   `Detector` protocol in `base.py`.
3. **Build fixtures** — real historical OHLCV windows illustrating the
   pattern (and counter-examples). Save under
   `tests/fixtures/ohlcv/<TICKER>_<pattern>_<YYYY-MM>.csv` and document in
   the fixtures README.
4. **Write unit tests** at `tests/detectors/<category>/test_<name>.py`
   covering: fires-on-valid-pattern, doesn't-fire-on-counter-example, edge
   cases (insufficient bars, NaN close, etc.).
5. **Register the data adapters** the detector needs via
   `data_requirements`. If a new adapter is required, add it under
   `data_adapters/` and register via `data_adapters.base.register`.
6. **Run calibration** with the `fine` preset (6-grade) and, if
   monotonicity fails, investigate scoring weights or the detector itself
   — do NOT fall back to `coarse` without evidence the signal's edge is
   genuinely tail-only. Per the spec: no threshold-massaging.
7. **Add the scanner to the README table above** with its calibration
   results and the date of the calibration run.

## Non-negotiable guardrails (reinforced from the spec)

1. **No hardcoded trade lists or demo data** — empty/error on missing data.
2. **Grades are monotonic in realized forward returns** or calibration fails.
3. **Every displayed metric is computed live** from stored data.
4. **Every detection is reproducible from its anchors.** `/api/v1/scanner/detection/<id>` exposes enough to re-plot.
5. **Calibration metadata is published.** Sample size, date range, per-grade means, monotonicity status.
6. **Attribution is explicit.** If a detector is named after a methodology, its module docstring cites the source.
7. **`meta.source: "fallback"` is banned.** Data adapters raise `DataNotAvailableError`, they do not stub.

## Files

| File | Purpose |
|------|---------|
| `base.py` | `Detector` protocol, `Detection`, `Anchor`, `ScoreComponents` |
| `registry.py` | Detector registry + `@register` decorator |
| `scoring.py` | Composite score from components + per-category weights |
| `grader.py` | Calibrated score → letter grade |
| `runner.py` | Orchestrates universe × detectors × as_of |
| `calibrate.py` | Offline threshold calibration + monotonicity guard |
| `universe.py` | Named symbol universes |
| `config/weights.yaml` | Per-category scoring weights |
| `config/universes.yaml` | Universe snapshots |
| `config/grades.yaml` | Calibrated thresholds (written by `calibrate.py`) |
| `data_adapters/` | Provider-agnostic data access (OHLCV, fundamentals, earnings, insider, RS) |
| `detectors/` | The detector catalog, grouped by category |
| `api/routes.py` | FastAPI router mounted at `/api/v1/scanner` |
| `tests/` | Unit tests for registry, scoring, grader, calibration monotonicity, reference detector, API |
| `CALIBRATION.md` | Calibration methodology + reproduction notes |
