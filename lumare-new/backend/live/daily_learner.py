"""
daily_learner.py — End-of-day learning loop.

Runs at 4:30 PM ET after each trading day. Analyzes all trades closed
today, identifies which signal components predicted wins vs losses, and
adjusts signal weights accordingly.

This is the core of the adaptive bot: every day it gets a little smarter
by learning from what actually worked in today's market conditions.

Learning algorithm (simple gradient):
  - For each closed trade: tag it as W (win) or L (loss)
  - For wins: the signal components that scored highest get +weight
  - For losses: the signal components that scored highest get -weight
  - Apply a decay factor so old lessons don't dominate
  - Update persists to SQLite for the next day

Future: replace with proper RL/ML once enough data accumulates (500+ trades).
"""
from __future__ import annotations

import json
import os
from datetime import datetime, timezone, date
from typing import Any
from pathlib import Path

from loguru import logger


class DailyLearner:
    """
    Analyzes end-of-day trade performance and updates signal weights.

    Signal weight file: data/signal_weights.json
    Format: {"trend": 1.0, "momentum": 1.0, "structure": 1.0, "flow": 1.0, "macro": 1.0}
    Default weights all = 1.0. Weights drift based on what actually predicted profits.
    """

    WEIGHTS_FILE = Path("data/signal_weights.json")
    LEARNING_RATE = 0.03      # 3% adjustment per insight — slow, stable learning
    DECAY_FACTOR  = 0.98      # weights drift back toward 1.0 at 2%/day
    MIN_WEIGHT    = 0.5       # never reduce a signal below 50% of base
    MAX_WEIGHT    = 1.8       # never let a signal dominate beyond 180%

    ENGINE_NAMES = ["trend", "momentum", "structure", "flow", "macro"]

    def __init__(self, storage: Any):
        self._storage = storage
        self._weights = self._load_weights()
        logger.info("DailyLearner: loaded weights — {}", self._weights)

    def _load_weights(self) -> dict[str, float]:
        """Load persisted weights or start from equal (1.0) weights."""
        try:
            if self.WEIGHTS_FILE.exists():
                data = json.loads(self.WEIGHTS_FILE.read_text())
                weights = {k: float(data.get(k, 1.0)) for k in self.ENGINE_NAMES}
                return weights
        except Exception:
            pass
        return {k: 1.0 for k in self.ENGINE_NAMES}

    def _save_weights(self) -> None:
        """Persist weights to disk."""
        try:
            self.WEIGHTS_FILE.parent.mkdir(parents=True, exist_ok=True)
            self.WEIGHTS_FILE.write_text(json.dumps(self._weights, indent=2))
        except Exception as exc:
            logger.warning("DailyLearner: could not save weights — {}", exc)

    def run_end_of_day(self, today: date | None = None) -> dict:
        """
        Main entry point. Called at 4:30 PM ET.
        Returns summary of what was learned.
        """
        today = today or date.today()
        logger.info("DailyLearner: running end-of-day analysis for {}", today)

        # Fetch today's closed trades
        trades = self._get_todays_trades(today)
        if not trades:
            logger.info("DailyLearner: no trades today — no updates")
            return {"trades": 0, "updated": False}

        wins  = [t for t in trades if (t.get("pnl") or 0) > 0]
        losses= [t for t in trades if (t.get("pnl") or 0) <= 0]
        win_rate = len(wins) / len(trades) if trades else 0

        logger.info(
            "DailyLearner: {} trades — {} W / {} L | WR={:.0%}",
            len(trades), len(wins), len(losses), win_rate
        )

        # Apply decay first — old weights drift toward 1.0
        for k in self.ENGINE_NAMES:
            self._weights[k] = 1.0 + (self._weights[k] - 1.0) * self.DECAY_FACTOR

        # Learn from wins
        weight_deltas = {k: 0.0 for k in self.ENGINE_NAMES}
        samples = 0

        for trade in trades:
            components = self._extract_component_scores(trade)
            if not components:
                continue

            is_win = (trade.get("pnl") or 0) > 0
            pnl_mag = abs(trade.get("pnl") or 0)
            size_factor = min(2.0, max(0.5, pnl_mag / 100))  # normalize by $100

            for engine in self.ENGINE_NAMES:
                raw_score = components.get(engine, {}).get("raw_score", 50.0)
                # Signal strength: how much did this engine contribute?
                signal_strength = (raw_score - 50.0) / 50.0  # -1 to +1

                if is_win:
                    # If the engine gave a strong signal and we won: boost it
                    weight_deltas[engine] += self.LEARNING_RATE * signal_strength * size_factor
                else:
                    # If the engine gave a strong signal and we lost: reduce it
                    weight_deltas[engine] -= self.LEARNING_RATE * signal_strength * size_factor * 0.5

            samples += 1

        # Apply deltas and clamp
        insights = []
        for engine in self.ENGINE_NAMES:
            if samples > 0:
                delta = weight_deltas[engine] / samples
                old_w = self._weights[engine]
                new_w = max(self.MIN_WEIGHT, min(self.MAX_WEIGHT, old_w + delta))
                self._weights[engine] = new_w
                if abs(new_w - old_w) > 0.01:
                    direction = "↑" if new_w > old_w else "↓"
                    insights.append(f"{engine}: {old_w:.2f} → {new_w:.2f} {direction}")

        self._save_weights()

        summary = {
            "date":       str(today),
            "trades":     len(trades),
            "wins":       len(wins),
            "losses":     len(losses),
            "win_rate":   round(win_rate, 3),
            "weights":    dict(self._weights),
            "insights":   insights,
            "updated":    bool(insights),
        }

        logger.info(
            "DailyLearner: complete — weights updated: {}",
            insights or "no significant changes"
        )

        # Store the learning summary to SQLite for the track record page
        try:
            self._storage.store_learning_summary(summary)
        except Exception:
            pass

        return summary

    def get_current_weights(self) -> dict[str, float]:
        """Return current signal weights for the scoring engine to apply."""
        return dict(self._weights)

    def _get_todays_trades(self, today: date) -> list[dict]:
        """Fetch all trades closed today from storage."""
        try:
            start = f"{today}T00:00:00+00:00"
            end   = f"{today}T23:59:59+00:00"
            trades = self._storage.get_trades(start, end, status="CLOSED")
            return trades or []
        except Exception as exc:
            logger.warning("DailyLearner: could not fetch trades — {}", exc)
            return []

    def _extract_component_scores(self, trade: dict) -> dict:
        """Extract signal component scores from trade metadata."""
        try:
            meta = trade.get("metadata") or trade.get("signal_metadata")
            if isinstance(meta, str):
                meta = json.loads(meta)
            if isinstance(meta, dict):
                return meta.get("component_scores", {})
        except Exception:
            pass
        return {}
