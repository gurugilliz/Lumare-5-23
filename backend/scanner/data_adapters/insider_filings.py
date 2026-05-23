"""
insider_filings.py — SEC Form 4 insider transactions.

v1 status: NOT WIRED. Raises DataNotAvailableError on every call. This is
explicit per guardrail #7 — we do not ship a plausible-looking stub.

When the insider filings provider is chosen (SEC EDGAR full-text, OpenInsider,
Finnhub's `/stock/insider-transactions`, FMP, etc.), this adapter gets the
real implementation. The intelligence category's `insider_buying` detector
already declares `data_requirements=("insider_filings",)`, so the moment this
adapter returns real data, the detector starts producing detections.

Until then, `run` endpoints involving insider_buying return a structured
`DataNotAvailableError` that the runner translates to HTTP 503.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Any

from backend.scanner.base import DataNotAvailableError
from backend.scanner.data_adapters.base import register


@dataclass(frozen=True)
class InsiderFilingsAdapter:
    key: str = "insider_filings"

    def fetch(self, ticker: str, as_of: date, **kwargs: Any) -> dict:
        raise DataNotAvailableError(
            "insider_filings adapter is not wired yet. "
            "Pick a provider (SEC EDGAR / OpenInsider / Finnhub / FMP) and "
            "replace backend/scanner/data_adapters/insider_filings.py. No "
            "stub data is returned — per guardrail #7 ('no silent stubs')."
        )


register(InsiderFilingsAdapter())
