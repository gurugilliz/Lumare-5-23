"""
symbol_scanner.py — Dynamic market-wide symbol scanner.

Runs every 30 minutes during market hours. Scores the full universe
of 80+ liquid symbols, ranks by conviction, and returns the top N
symbols for the MultiStreamRunner to trade.

This replaces the hardcoded 12-symbol list with a living, breathing
set that rotates based on real signal quality.

Ranking factors (equal weight):
  1. Composite signal score (0-100)
  2. Regime fit (RISK_ON + long-biased scores higher)
  3. ADX momentum (trending markets produce cleaner signals)
  4. Score consistency (last 3 evaluations all high = more conviction)
"""
from __future__ import annotations

import asyncio
import os
from datetime import datetime, timezone
from typing import Any, Optional
from dataclasses import dataclass, field

import pandas as pd
from loguru import logger


@dataclass
class SymbolRanking:
    symbol:       str
    score:        float          # composite 0-100
    direction:    str            # "long" | "short"
    regime:       str            # current regime
    regime_fit:   float          # 0-1 how well direction fits regime
    adx:          float          # trend strength
    conviction:   float          # 0-1 final conviction rank
    asset_class:  str            # equity | crypto | etf
    timestamp:    datetime = field(default_factory=lambda: datetime.now(timezone.utc))


class SymbolScanner:
    """
    Market-wide symbol scanner. Evaluates the full universe and surfaces
    the highest-conviction opportunities for the bot to trade.
    """

    # How many top symbols to return for active trading
    TOP_N_ACTIVE = 8

    # Minimum score to even be considered (below this = noise, not signal)
    MIN_SCORE_THRESHOLD = 62.0

    # Regimes that allow longs / shorts
    LONG_REGIMES  = {"RISK_ON", "EXPANSION", "TREND"}
    SHORT_REGIMES = {"RISK_OFF", "CHAOTIC"}
    RANGE_REGIMES = {"RANGE"}

    def __init__(self, engine: Any):
        self._engine = engine
        self._last_rankings: list[SymbolRanking] = []
        self._last_scan_time: Optional[datetime] = None
        self._scan_history: dict[str, list[float]] = {}  # symbol → last 3 scores

    async def scan(self, symbols: list[str] | None = None) -> list[SymbolRanking]:
        """
        Score all symbols, rank by conviction, return top N.
        Called every 30 minutes during market hours.
        """
        from backend.core.asset_profiles import FULL_SCAN_UNIVERSE, classify_symbol

        universe = symbols or FULL_SCAN_UNIVERSE
        logger.info("SymbolScanner: evaluating {} symbols...", len(universe))

        rankings: list[SymbolRanking] = []

        # Get current regime for the broad market (SPY as proxy)
        regime = await self._get_regime("SPY")

        # Score all symbols concurrently in batches of 10
        batch_size = 10
        for i in range(0, len(universe), batch_size):
            batch = universe[i:i + batch_size]
            results = await asyncio.gather(
                *[self._score_symbol(sym, regime) for sym in batch],
                return_exceptions=True
            )
            for sym, result in zip(batch, results):
                if isinstance(result, Exception):
                    logger.debug("Scanner: {} failed — {}", sym, result)
                    continue
                if result is not None:
                    rankings.append(result)

        # Sort by conviction (combined score × regime fit × consistency)
        rankings.sort(key=lambda r: r.conviction, reverse=True)

        self._last_rankings = rankings
        self._last_scan_time = datetime.now(timezone.utc)

        top = rankings[:self.TOP_N_ACTIVE]
        logger.info(
            "SymbolScanner: top {} | {}",
            len(top),
            " | ".join(f"{r.symbol}({r.direction[:1].upper()} {r.score:.0f})" for r in top[:5]),
        )
        return top

    async def _score_symbol(self, symbol: str, market_regime: str) -> Optional[SymbolRanking]:
        """Score one symbol, compute conviction rank."""
        try:
            from backend.core.asset_profiles import classify_symbol

            # Fetch candle data from storage or yfinance fallback
            df_1h = await self._get_candles(symbol, "1H", lookback=200)
            if df_1h is None or len(df_1h) < 50:
                return None

            market_data = {"timeframe_data": {"1H": df_1h}, "symbol": symbol, "macro": {}}

            # Score both directions, take the better one
            from backend.core.regime_engine import RegimeState
            regime_state = RegimeState.RISK_ON  # default
            try:
                regime_map = {
                    "RISK_ON": RegimeState.RISK_ON, "RISK_OFF": RegimeState.RISK_OFF,
                    "RANGE": RegimeState.RANGE, "TREND": RegimeState.TREND,
                    "EXPANSION": RegimeState.EXPANSION, "CHAOTIC": RegimeState.CHAOTIC,
                }
                regime_state = regime_map.get(market_regime, RegimeState.RISK_ON)
            except Exception:
                pass

            long_result  = self._engine.scoring_engine.score(market_data, regime_state, "long")
            short_result = self._engine.scoring_engine.score(market_data, regime_state, "short")

            long_score  = float(long_result.total_score  if hasattr(long_result,  "total_score") else long_result.composite_score)
            short_score = float(short_result.total_score if hasattr(short_result, "total_score") else short_result.composite_score)

            # Pick best direction
            direction = "long" if long_score >= short_score else "short"
            score = max(long_score, short_score)

            if score < self.MIN_SCORE_THRESHOLD:
                return None

            # Regime fit: how well does the direction match the current regime?
            regime_fit = self._calc_regime_fit(direction, market_regime)
            if regime_fit < 0.2:  # strongly contradicts regime — skip
                return None

            # Score consistency (boost if last 3 evals were also high)
            history = self._scan_history.get(symbol, [])
            consistency = 1.0
            if len(history) >= 2:
                avg_hist = sum(history[-2:]) / len(history[-2:])
                consistency = 0.8 + 0.2 * (avg_hist / 100)

            # Update history
            history.append(score)
            self._scan_history[symbol] = history[-3:]

            # ADX proxy from price volatility
            closes = df_1h["close"].astype(float)
            adx_proxy = float(closes.pct_change().rolling(14).std().iloc[-1] * 100 * 10)
            adx_proxy = min(50, max(10, adx_proxy))

            # Final conviction: score × regime_fit × consistency
            conviction = (score / 100) * regime_fit * consistency * (adx_proxy / 50)

            return SymbolRanking(
                symbol=symbol,
                score=round(score, 1),
                direction=direction,
                regime=market_regime,
                regime_fit=round(regime_fit, 2),
                adx=round(adx_proxy, 1),
                conviction=round(conviction, 3),
                asset_class=classify_symbol(symbol),
            )

        except Exception as exc:
            logger.debug("Scanner._score_symbol {} failed: {}", symbol, exc)
            return None

    def _calc_regime_fit(self, direction: str, regime: str) -> float:
        """How well does the trade direction fit the current regime? 0-1."""
        if regime == "CHAOTIC":
            return 0.0  # never trade in CHAOTIC
        if regime == "RISK_OFF" and direction == "long":
            return 0.2  # strongly discouraged but not impossible
        if regime == "RISK_OFF" and direction == "short":
            return 0.9
        if regime == "RISK_ON" and direction == "long":
            return 1.0
        if regime == "RISK_ON" and direction == "short":
            return 0.3
        if regime == "RANGE":
            return 0.6  # both directions ok in range
        if regime == "TREND" and direction == "long":
            return 0.9
        if regime in ("EXPANSION", "TREND") and direction == "short":
            return 0.25
        return 0.7  # default neutral

    async def _get_regime(self, symbol: str) -> str:
        """Get current regime for the market proxy (SPY)."""
        try:
            latest = self._engine.storage.get_latest_regime(symbol)
            if latest and latest.get("new_regime"):
                return latest["new_regime"]
        except Exception:
            pass
        return "RISK_ON"  # safe fallback

    async def _get_candles(self, symbol: str, timeframe: str, lookback: int) -> Optional[pd.DataFrame]:
        """Get candles from storage, fall back to yfinance."""
        try:
            from datetime import timedelta
            now = datetime.now(timezone.utc)
            tf_minutes = {"1H": 60, "4H": 240, "1D": 1440}.get(timeframe, 60)
            start = (now - timedelta(minutes=tf_minutes * lookback)).isoformat()
            df = self._engine.storage.get_candles(symbol, timeframe, start, now.isoformat())
            if df is not None and len(df) >= 50:
                return df
        except Exception:
            pass

        # Yfinance fallback
        try:
            import yfinance as yf
            ticker = yf.Ticker(symbol)
            raw = ticker.history(period="60d", interval="1h", auto_adjust=True, prepost=False)
            if raw is not None and not raw.empty:
                raw = raw.reset_index()
                raw.columns = [c.lower() for c in raw.columns]
                ts_col = "datetime" if "datetime" in raw.columns else "date"
                df = pd.DataFrame({
                    "timestamp": pd.to_datetime(raw[ts_col], utc=True),
                    "open": raw["open"].astype(float),
                    "high": raw["high"].astype(float),
                    "low":  raw["low"].astype(float),
                    "close":raw["close"].astype(float),
                    "volume":raw["volume"].astype(float),
                }).dropna()
                return df if len(df) >= 50 else None
        except Exception:
            pass
        return None

    @property
    def last_rankings(self) -> list[SymbolRanking]:
        return self._last_rankings

    @property
    def last_scan_time(self) -> Optional[datetime]:
        return self._last_scan_time
