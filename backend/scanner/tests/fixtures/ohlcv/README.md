# OHLCV test fixtures

Real historical bars, committed for reproducibility. Each CSV is a hand-picked
window illustrating a specific pattern. Detector unit tests load these and
assert the detector either fires (and its anchors match the pattern) or
doesn't, depending on the fixture.

## Sourcing

Every fixture is sourced from Yahoo Finance via `yfinance` at the dates noted.
The commit hash at which a fixture is added ties it to a specific run — if
yfinance ever changes its historical adjustments (splits/dividends), the old
fixture still represents the reviewed pattern.

## Adding a new fixture

1. Pick a real ticker + date window that exhibits the pattern clearly.
2. `yfinance.Ticker(T).history(start=..., end=..., auto_adjust=True)` → CSV.
3. Save as `<TICKER>_<pattern>_<YYYY-MM>.csv` (e.g. `NVDA_vcp_2023-02.csv`).
4. Add a row to the table below with: ticker, dates, pattern, source URL.
5. Write the unit test under `backend/scanner/tests/detectors/<category>/`.

## Current fixtures

_v1 ships with the reference detector only — no real-data fixtures yet._

| File | Ticker | Window | Pattern | Notes |
|------|--------|--------|---------|-------|
| (none yet — real detectors land in v1 per the phasing plan) | | | | |
