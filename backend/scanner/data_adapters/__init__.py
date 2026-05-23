"""
Data adapters for the scanner module.

Detectors never talk to a raw provider directly — they consume adapter
outputs through the runner. This lets us swap providers without touching
any detector code.

Registered adapter keys (used in a Detector's `data_requirements` tuple):
  - "ohlcv_daily"        — daily adjusted OHLCV DataFrame
  - "relative_strength"  — SPY-relative RS line helper
  - "fundamentals"       — EPS/revenue/margin history
  - "earnings_calendar"  — upcoming + historical earnings events
  - "insider_filings"    — SEC Form 4 insider transactions

Adapters raise backend.scanner.base.DataNotAvailableError (NOT generic
Exception) when a provider is degraded. Guardrail #7: no silent stubs.
"""
