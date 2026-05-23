"""
fundamentals.py — EPS/revenue/margin history via yfinance.

Best-effort: yfinance's fundamentals can be sparse or rate-limited. Missing
fields are returned as None in the output dict rather than raising, so
detectors can report a partial score (which downstream scoring handles
through extras[<key>] = 0 if unavailable).

Returns a dict with:
    {
      "pe_trailing":      float | None,
      "pe_forward":       float | None,
      "eps_ttm":          float | None,
      "revenue_ttm":      float | None,
      "roe":              float | None,  # return on equity (decimal)
      "debt_to_equity":   float | None,
      "fcf_yield":        float | None,  # free_cash_flow / market_cap
      "eps_growth_qoq":   float | None,  # most recent quarter vs year-ago
      "eps_growth_annual":float | None,  # most recent annual vs prior annual
      "market_cap":       float | None,
      "shares_float":     float | None,
      "source":           "yfinance",
      "as_of":            ISO date string,
    }

Full DataNotAvailableError is raised ONLY when yfinance returns nothing at
all for the ticker; partial data surfaces as Nones in the result so
callers can decide how to treat gaps.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from functools import lru_cache
from typing import Any

from loguru import logger

from backend.scanner.base import DataNotAvailableError
from backend.scanner.data_adapters.base import register


def _safe(d: dict, key: str) -> Any:
    v = d.get(key)
    if v is None:
        return None
    try:
        if isinstance(v, (int, float)):
            return float(v)
        return v
    except Exception:
        return None


@dataclass(frozen=True)
class FundamentalsAdapter:
    key: str = "fundamentals"

    @staticmethod
    @lru_cache(maxsize=512)
    def _cached(ticker: str, as_of_iso: str) -> dict:
        try:
            import yfinance as yf
        except Exception as exc:
            raise DataNotAvailableError(f"yfinance not installed: {exc}")

        try:
            tkr = yf.Ticker(ticker)
            info = tkr.get_info() if hasattr(tkr, "get_info") else getattr(tkr, "info", {}) or {}
        except Exception as exc:
            logger.debug("fundamentals fetch failed for {}: {}", ticker, exc)
            raise DataNotAvailableError(
                f"yfinance fundamentals degraded for {ticker}: {exc}"
            )
        if not info:
            raise DataNotAvailableError(
                f"no fundamentals returned for {ticker}"
            )

        market_cap = _safe(info, "marketCap")
        fcf        = _safe(info, "freeCashflow")
        fcf_yield = None
        if isinstance(market_cap, (int, float)) and market_cap and isinstance(fcf, (int, float)):
            fcf_yield = float(fcf) / float(market_cap)

        # yfinance `earningsQuarterlyGrowth` is decimal (e.g. 0.25 = +25% YoY)
        eps_q = _safe(info, "earningsQuarterlyGrowth")
        # `revenueGrowth` is also YoY
        rev_growth = _safe(info, "revenueGrowth")

        out = {
            # Originals used by can_slim / power_earnings_gap:
            "pe_trailing":       _safe(info, "trailingPE"),
            "pe_forward":        _safe(info, "forwardPE"),
            "eps_ttm":           _safe(info, "trailingEps"),
            "revenue_ttm":       _safe(info, "totalRevenue"),
            "roe":               _safe(info, "returnOnEquity"),
            "debt_to_equity":    _safe(info, "debtToEquity"),
            "fcf_yield":         fcf_yield,
            "eps_growth_qoq":    eps_q,
            "eps_growth_annual": rev_growth,
            "market_cap":        market_cap,
            "shares_float":      _safe(info, "floatShares"),
            "sector":            info.get("sector"),
            "industry":          info.get("industry"),

            # Extended fields for the longterm/* fundamental detectors.
            # All may be None when the provider doesn't expose them.
            # Altman Z-Score inputs:
            "total_assets":      _safe(info, "totalAssets"),
            "total_debt":        _safe(info, "totalDebt"),
            "total_cash":        _safe(info, "totalCash"),
            "working_capital":   _safe(info, "workingCapital"),
            "retained_earnings": _safe(info, "retainedEarnings"),
            "ebit":              _safe(info, "ebitda"),   # proxy; pure EBIT not in info
            # Piotroski partial inputs:
            "return_on_assets":  _safe(info, "returnOnAssets"),
            "net_income":        _safe(info, "netIncomeToCommon"),
            "operating_cashflow":_safe(info, "operatingCashflow"),
            "free_cashflow":     fcf,
            "gross_margin":      _safe(info, "grossMargins"),
            "operating_margin":  _safe(info, "operatingMargins"),
            "profit_margin":     _safe(info, "profitMargins"),
            "current_ratio":     _safe(info, "currentRatio"),
            "quick_ratio":       _safe(info, "quickRatio"),
            "shares_outstanding":_safe(info, "sharesOutstanding"),
            "book_value":        _safe(info, "bookValue"),

            "source":            "yfinance",
            "as_of":             as_of_iso,
        }
        return out

    def fetch(self, ticker: str, as_of: date, **kwargs: Any) -> dict:
        return self._cached(ticker.upper(), as_of.isoformat())


register(FundamentalsAdapter())
