# V4 Logistic Calibrator

A post-hoc calibration layer that takes raw signal scores + auxiliary
features and maps them to a better-calibrated probability of a winning
trade. Only **2 of 6** combos cleared the shipping bar on OOS lift; the
other 4 transparently fall back to raw score — no regression risk.

## The problem it solves

The 5-component composite score (trend + momentum + structure + flow + macro)
is a weighted sum, not a probability. Two symbols with score 72 might have
very different empirical hit rates. The calibrator maps score + features →
calibrated P(win) using a logistic regression trained on labeled bars.

## Shippable models

Present in `backend/models/`:

| Model file | Combo | OOS top-5% edge lift |
|---|---|---|
| `calibrator_reversion_long.pkl` | reversion / long | **+4.87 pp** |
| `calibrator_breakout_long.pkl` | breakout / long | **+3.79 pp** |

Manifest: [`backend/models/manifest.json`](../backend/models/manifest.json).

The other four combos (trend/long, trend/short, reversion/short,
breakout/short) trained cleanly but failed the `OOS lift ≥ +0.5 pp` gate,
so they are **not shipped**. Callers transparently fall back to the raw
composite score for those combos.

## Features used

In addition to the composite score, each combo's calibrator consumes 10
OHLCV-derived features enriched via `scripts/enrich_features.py`:

- ATR percentile
- ADX
- Volume z-score
- Distance from 20-bar high/low
- RSI 14
- Close position within the day's range
- MACD histogram
- Bollinger %B
- EMA 50 slope
- Regime state (one-hot)

## Training pipeline

```
data/labeled/{symbol}_{tf}.parquet
         │
         ▼
scripts/enrich_features.py          (adds 10 derived features)
         │
         ▼
scripts/fit_logistic_calibrator.py  (per-combo 5-fold CV + OOS test)
         │
         ▼
backend/models/calibrator_<combo>.pkl
backend/models/manifest.json
data/labeled/v4_calibration_report.json
```

## Runtime integration

- `backend/core/scoring_engine.py` loads the manifest on init and keeps
  each `(playbook, side)` → `(pipeline, expected_lift_pp)` in memory.
- When `compute_score()` finishes its raw calculation, it looks up the
  calibrator; if present, it calls `pipe.predict_proba(features)` and
  substitutes the calibrated probability for the raw score.
- If the model is missing or errors, raw score is used — logged at DEBUG
  level, no user-visible change.

## Full report

[`data/labeled/v4_calibration_report.json`](../data/labeled/v4_calibration_report.json)
has every combo's OOS metrics — ROC AUC, Brier score, calibration curve
points, top-5% lift, and the gate decision.

## Why "V4"?

- V1: heuristic weights on components.
- V2: z-scored components.
- V3: regime-aware weight reshaping.
- **V4: data-calibrated probability output (this doc).**

## Code

- `backend/core/scoring_engine.py` — load + apply.
- `scripts/fit_logistic_calibrator.py` — training driver.
- `scripts/enrich_features.py` — feature enricher.
- `backend/models/manifest.json` — shipped model registry.
