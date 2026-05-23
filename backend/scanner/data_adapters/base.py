"""
base.py (data_adapters) — DataAdapter protocol.

Adapter key naming convention:
    <domain>_<granularity>[_<qualifier>]

  - "ohlcv_daily"         — daily adjusted OHLCV
  - "ohlcv_intraday_5m"   — v2
  - "fundamentals"        — EPS/revenue/ROE history
  - "earnings_calendar"   — upcoming + historical events
  - "insider_filings"     — SEC Form 4
  - "relative_strength"   — SPY-relative RS helper

Every adapter is a callable accepting (ticker, as_of, **kwargs) returning
provider-specific data. A Detector declares `data_requirements` as a tuple
of these keys; the runner pre-resolves each and hands the detector a
pre-populated dict.
"""
from __future__ import annotations

from datetime import date
from typing import Any, Callable, Protocol, runtime_checkable


@runtime_checkable
class DataAdapter(Protocol):
    key: str

    def fetch(self, ticker: str, as_of: date, **kwargs: Any) -> Any: ...


# Adapter registry. Keys must match what Detectors declare in
# `data_requirements`. Populated by each adapter module at import time.
_ADAPTERS: dict[str, DataAdapter] = {}


def register(adapter: DataAdapter) -> DataAdapter:
    if adapter.key in _ADAPTERS:
        raise ValueError(f"duplicate data adapter key: {adapter.key!r}")
    _ADAPTERS[adapter.key] = adapter
    return adapter


def get(key: str) -> DataAdapter:
    if key not in _ADAPTERS:
        raise KeyError(
            f"no data adapter registered with key={key!r}. "
            f"Known: {sorted(_ADAPTERS)}"
        )
    return _ADAPTERS[key]


def known_keys() -> list[str]:
    return sorted(_ADAPTERS.keys())


def _reset_for_tests() -> None:
    _ADAPTERS.clear()
