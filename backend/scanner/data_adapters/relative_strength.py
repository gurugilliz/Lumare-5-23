"""
relative_strength.py — SPY-relative strength helper.

RS line = ticker_close / spy_close, normalized to 1.0 at the start of the
window. Used by momentum detectors (RS New High, CAN SLIM's RS rating, etc.).

Returns a DataFrame with columns:
  - "rs":              normalized RS line
  - "rs_percentile":   ticker's return rank vs the same-window universe
                       (0..100; None when no universe is supplied)
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Any, Iterable

import pandas as pd
from loguru import logger

from backend.scanner.base import DataNotAvailableError
from backend.scanner.data_adapters.base import register, get as _get_adapter


@dataclass(frozen=True)
class RelativeStrengthAdapter:
    key: str = "relative_strength"

    def fetch(self, ticker: str, as_of: date, **kwargs: Any) -> pd.DataFrame:
        """
        Args:
            ticker:         uppercase symbol
            as_of:          RS cutoff (inclusive)
            lookback_days:  window length (default 252 trading days = 1 year)
            benchmark:      benchmark ticker (default "SPY")
            universe:       iterable of tickers for percentile ranking
                            (optional; None → rs_percentile is None)

        Returns DataFrame aligned on the intersection of dates; final row
        = most recent RS value.
        """
        lookback_days = int(kwargs.get("lookback_days", 252))
        benchmark     = str(kwargs.get("benchmark", "SPY")).upper()
        universe: Iterable[str] | None = kwargs.get("universe")

        ohlcv = _get_adapter("ohlcv_daily")
        tdf = ohlcv.fetch(ticker, as_of, lookback_days=lookback_days)
        bdf = ohlcv.fetch(benchmark, as_of, lookback_days=lookback_days)
        if tdf.empty or bdf.empty:
            raise DataNotAvailableError(
                f"RS: missing data for {ticker} or {benchmark}"
            )

        idx = tdf.index.intersection(bdf.index)
        if len(idx) < 20:
            raise DataNotAvailableError(
                f"RS: only {len(idx)} shared bars between {ticker} and {benchmark}"
            )
        rs = (tdf.loc[idx, "close"] / bdf.loc[idx, "close"])
        if rs.iloc[0] == 0:
            raise DataNotAvailableError(f"RS: divide-by-zero for {ticker}")
        rs = rs / rs.iloc[0]

        # Percentile across universe (optional)
        percentile: float | None = None
        if universe:
            returns: list[tuple[str, float]] = []
            for sym in universe:
                try:
                    udf = ohlcv.fetch(sym, as_of, lookback_days=lookback_days)
                    if len(udf) < 20:
                        continue
                    ret = float(udf["close"].iloc[-1] / udf["close"].iloc[0] - 1.0)
                    returns.append((sym, ret))
                except Exception as exc:
                    logger.debug("RS universe fetch failed for {}: {}", sym, exc)
                    continue
            if returns:
                returns.sort(key=lambda x: x[1])
                ranks = {sym: i for i, (sym, _) in enumerate(returns)}
                if ticker.upper() in ranks:
                    r = ranks[ticker.upper()]
                    percentile = 100.0 * r / max(1, len(returns) - 1)

        out = pd.DataFrame({"rs": rs.values}, index=idx)
        out["rs_percentile"] = percentile  # broadcasts or stays None
        return out


register(RelativeStrengthAdapter())
