"""
risk_analytics.py — Portfolio risk analysis engine.

Provides VaR, stress tests, correlation, and performance metrics
based on the paper trading portfolio stored in SQLite.
"""

from __future__ import annotations

import math
import os
from datetime import datetime, timezone, timedelta
from typing import Any

import numpy as np
import pandas as pd
from loguru import logger


class RiskAnalyticsEngine:
    """
    Computes risk metrics from the live paper portfolio.
    Falls back to sensible defaults when no trade history exists.
    """

    def __init__(self):
        try:
            from backend.config.settings import SETTINGS
            from backend.data.storage import Storage
            self._storage = Storage(SETTINGS.db_path)
        except Exception as exc:
            logger.warning("RiskAnalyticsEngine: storage init failed: {}", exc)
            self._storage = None

    # ─── Portfolio equity curve ───────────────────────────────

    def _get_equity_curve(self) -> pd.Series:
        """Load portfolio equity from latest snapshot (single point for now)."""
        try:
            if self._storage is None:
                return pd.Series(dtype=float)
            snap = self._storage.get_latest_portfolio_snapshot()
            if snap and snap.get("total_equity"):
                return pd.Series([100_000.0, float(snap["total_equity"])],
                                  index=pd.to_datetime(["2026-01-01", snap.get("timestamp", "2026-06-01")], utc=True))
            return pd.Series(dtype=float)
        except Exception:
            return pd.Series(dtype=float)

    def _get_returns(self) -> pd.Series:
        """Daily percentage returns from equity curve."""
        equity = self._get_equity_curve()
        if len(equity) < 2:
            return pd.Series(dtype=float)
        return equity.pct_change().dropna()

    # ─── VaR ────────────────────────────────────────────────

    def get_var(self, confidence: float = 0.95) -> dict:
        """Historical, Parametric, and Monte Carlo VaR."""
        returns = self._get_returns()
        equity = self._get_equity_curve()
        current = float(equity.iloc[-1]) if len(equity) > 0 else 100_000.0

        if len(returns) < 5:
            # No trade history — return defaults
            return {
                "current_equity": current,
                "confidence": confidence,
                "historical_var": 0.0,
                "parametric_var": 0.0,
                "monte_carlo_var": 0.0,
                "var_1d_pct": 0.0,
                "note": "Insufficient trade history — start the bot to compute real VaR",
            }

        alpha = 1 - confidence
        hist_var = float(returns.quantile(alpha)) * current
        param_var = float(returns.mean() - returns.std() * 1.645) * current  # 95% normal approx

        # Monte Carlo: simulate 1000 paths
        try:
            mu, sigma = returns.mean(), returns.std()
            sim = np.random.normal(mu, sigma, 10_000)
            mc_var = float(np.percentile(sim, alpha * 100)) * current
        except Exception:
            mc_var = hist_var

        var_pct = abs(hist_var) / current * 100 if current > 0 else 0

        return {
            "current_equity": round(current, 2),
            "confidence": confidence,
            "historical_var": round(abs(hist_var), 2),
            "parametric_var": round(abs(param_var), 2),
            "monte_carlo_var": round(abs(mc_var), 2),
            "var_1d_pct": round(var_pct, 2),
            "returns_count": len(returns),
        }

    # ─── Stress Tests ────────────────────────────────────────

    def get_stress_tests(self) -> list[dict]:
        """Standard stress scenarios based on historical market events."""
        equity = self._get_equity_curve()
        current = float(equity.iloc[-1]) if len(equity) > 0 else 100_000.0

        # Position data for exposure calculation
        positions_count = 0
        try:
            if self._storage:
                now = datetime.now(timezone.utc).isoformat()
                start = (datetime.now(timezone.utc) - timedelta(days=90)).isoformat()
                trades = self._storage.get_trades(start=start, end=now, status="OPEN")
                positions_count = len(trades) if trades else 0
        except Exception:
            pass

        heat = min(positions_count * 0.01, 0.06)  # 1% per position, max 6%

        scenarios = [
            {
                "name": "2008 Financial Crisis",
                "description": "S&P -56% peak-to-trough over 17 months",
                "market_shock": -0.56,
                "portfolio_impact": round(current * heat * -0.56, 2),
                "portfolio_impact_pct": round(heat * -56, 2),
                "survives": abs(heat * 0.56) < 0.20,
                "severity": "SEVERE",
            },
            {
                "name": "COVID Crash (Mar 2020)",
                "description": "S&P -34% in 33 days",
                "market_shock": -0.34,
                "portfolio_impact": round(current * heat * -0.34, 2),
                "portfolio_impact_pct": round(heat * -34, 2),
                "survives": abs(heat * 0.34) < 0.15,
                "severity": "HIGH",
            },
            {
                "name": "2022 Bear Market",
                "description": "S&P -25%, QQQ -35% over 10 months",
                "market_shock": -0.25,
                "portfolio_impact": round(current * heat * -0.25, 2),
                "portfolio_impact_pct": round(heat * -25, 2),
                "survives": abs(heat * 0.25) < 0.10,
                "severity": "MODERATE",
            },
            {
                "name": "Flash Crash",
                "description": "Single-day 10% intraday spike down",
                "market_shock": -0.10,
                "portfolio_impact": round(current * heat * -0.10, 2),
                "portfolio_impact_pct": round(heat * -10, 2),
                "survives": True,
                "severity": "LOW",
            },
            {
                "name": "Black Swan +30% Rally",
                "description": "Unexpected 30% market rally (short positions at risk)",
                "market_shock": 0.30,
                "portfolio_impact": round(current * heat * 0.30, 2),
                "portfolio_impact_pct": round(heat * 30, 2),
                "survives": True,
                "severity": "UPSIDE",
            },
        ]
        return scenarios

    # ─── Correlation ──────────────────────────────────────────

    def get_correlation(self, lookback: str = "30d") -> dict:
        """Returns pairwise correlation for tracked symbols over the given lookback window."""
        # Trading-day counts to slice from the daily-returns series (not calendar days,
        # since markets are closed weekends/holidays).
        window = {"30d": 30, "90d": 90, "1y": 252}.get(lookback, 30)
        try:
            import yfinance as yf
            # Yahoo Finance ticker -> display label, covering the cross-asset set
            # the /correlations UI shows (crypto, equities, metals, energy, FX, vol).
            ticker_map = {
                "BTC-USD": "BTC", "ETH-USD": "ETH", "SOL-USD": "SOL",
                "SPY": "SPY", "QQQ": "QQQ", "AAPL": "AAPL", "TSLA": "TSLA", "NVDA": "NVDA",
                "GC=F": "GC", "CL=F": "CL", "DX-Y.NYB": "DXY", "^VIX": "VIX",
            }
            # Fetch enough history to cover the longest lookback (1y = 252 trading
            # days) plus the leading pct_change() row that gets dropped.
            fetch_period = "2y" if window > 90 else "6mo"
            prices = {}
            for ticker, label in ticker_map.items():
                try:
                    hist = yf.Ticker(ticker).history(period=fetch_period, interval="1d")
                    if not hist.empty:
                        s = hist["Close"].astype(float)
                        # Equities close ~4pm ET (shows as 04:00 UTC next day) while
                        # crypto bars stamp 00:00 UTC — combining the raw tz-aware
                        # indices leaves every row with at least one NaN, so corr()
                        # degenerates to all-null. Re-key by each series' own
                        # calendar date (drop tz) so trading days align across markets.
                        s.index = pd.to_datetime(s.index.date)
                        s = s[~s.index.duplicated(keep="last")]
                        prices[label] = s
                except Exception:
                    pass

            if len(prices) < 2:
                return {"matrix": {}, "symbols": [], "note": "Insufficient data"}

            returns = pd.DataFrame(prices).pct_change().dropna()
            windowed = returns.tail(window)
            corr = windowed.corr().round(3)

            matrix = {}
            for sym in corr.columns:
                matrix[sym] = {
                    s: (float(corr.loc[sym, s]) if not pd.isna(corr.loc[sym, s]) else None)
                    for s in corr.columns
                }

            return {
                "matrix": matrix,
                "symbols": list(corr.columns),
                "lookback": lookback,
                "data_points": len(windowed),
            }
        except Exception as exc:
            logger.warning("Correlation calc failed: {}", exc)
            return {"matrix": {}, "symbols": [], "error": str(exc)}

    # ─── Performance Metrics ──────────────────────────────────

    def get_metrics(self) -> dict:
        """Sharpe, Sortino, Max Drawdown, Calmar, Beta, CVaR."""
        returns = self._get_returns()
        equity = self._get_equity_curve()
        current = float(equity.iloc[-1]) if len(equity) > 0 else 100_000.0
        initial = float(equity.iloc[0]) if len(equity) > 0 else 100_000.0

        if len(returns) < 5:
            return {
                "current_equity": current,
                "total_return_pct": 0.0,
                "sharpe_ratio": None,
                "sortino_ratio": None,
                "max_drawdown_pct": 0.0,
                "calmar_ratio": None,
                "win_rate": 0.0,
                "profit_factor": None,
                "cvar_95": 0.0,
                "note": "Start the bot to compute live performance metrics",
            }

        # Risk-free rate daily (assume 4.5% annual)
        rf_daily = 0.045 / 252

        total_return = (current - initial) / initial * 100 if initial > 0 else 0
        excess = returns - rf_daily
        sharpe = float(excess.mean() / returns.std() * math.sqrt(252)) if returns.std() > 0 else None
        downside = returns[returns < 0].std()
        sortino = float(excess.mean() / downside * math.sqrt(252)) if downside > 0 else None

        # Max drawdown
        peak = equity.cummax()
        dd = (equity - peak) / peak
        max_dd = float(dd.min()) * 100

        calmar = (total_return / 252 / abs(max_dd / 100)) if max_dd != 0 else None

        # CVaR (expected shortfall at 95%)
        cvar_threshold = returns.quantile(0.05)
        cvar = float(returns[returns <= cvar_threshold].mean()) * current if len(returns[returns <= cvar_threshold]) > 0 else 0

        # Win rate from closed trades
        win_rate = 0.0
        profit_factor = None
        try:
            if self._storage:
                now = datetime.now(timezone.utc).isoformat()
                start = (datetime.now(timezone.utc) - timedelta(days=365)).isoformat()
                trades = self._storage.get_trades(start=start, end=now, status="CLOSED")
                if trades and len(trades) > 0:
                    wins = [t for t in trades if (t.get("pnl") or 0) > 0]
                    losses = [t for t in trades if (t.get("pnl") or 0) <= 0]
                    win_rate = len(wins) / len(trades) * 100
                    total_wins = sum(t.get("pnl", 0) for t in wins)
                    total_losses = abs(sum(t.get("pnl", 0) for t in losses))
                    profit_factor = total_wins / total_losses if total_losses > 0 else None
        except Exception:
            pass

        return {
            "current_equity": round(current, 2),
            "initial_equity": round(initial, 2),
            "total_return_pct": round(total_return, 2),
            "sharpe_ratio": round(sharpe, 3) if sharpe is not None else None,
            "sortino_ratio": round(sortino, 3) if sortino is not None else None,
            "max_drawdown_pct": round(max_dd, 2),
            "calmar_ratio": round(calmar, 3) if calmar is not None else None,
            "win_rate": round(win_rate, 1),
            "profit_factor": round(profit_factor, 3) if profit_factor is not None else None,
            "cvar_95": round(abs(cvar), 2),
            "data_points": len(returns),
        }
