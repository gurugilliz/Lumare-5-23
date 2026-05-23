"""
regime_engine.py — 6-State Market Regime Classifier

Global filter that determines what trading strategies are allowed.
States: RISK_ON, RISK_OFF, RANGE, TREND, EXPANSION, CHAOTIC.

Hysteresis rules:
  - Cold start (no prior classification): accept raw state immediately.
  - CHAOTIC entry: fast-enter without confirmation (trader safety).
  - All other transitions: require N-bar confirmation (default 3).

Required market_data keys: vol_percentile, atr_percentile, adx, volume_ratio,
breakout_detected, macro_stress, macro_liquidity_expanding.
"""
from __future__ import annotations

import logging
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Optional

from backend.core.regime_calibration import RegimeCalibration

logger = logging.getLogger(__name__)


class RegimeState(str, Enum):
    RISK_ON = "RISK_ON"
    RISK_OFF = "RISK_OFF"
    RANGE = "RANGE"
    TREND = "TREND"
    EXPANSION = "EXPANSION"
    CHAOTIC = "CHAOTIC"


@dataclass(frozen=True)
class RegimeResult:
    state: RegimeState
    confidence: float
    transition_from: Optional[RegimeState]
    contributing_factors: dict[str, Any]
    timestamp: datetime = field(default_factory=lambda: datetime.now(timezone.utc))
    pending_transition: Optional[RegimeState] = None
    bars_confirming: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "state": self.state.value,
            "confidence": round(self.confidence, 4),
            "transition_from": self.transition_from.value if self.transition_from else None,
            "contributing_factors": self.contributing_factors,
            "timestamp": self.timestamp.isoformat(),
            "pending_transition": self.pending_transition.value if self.pending_transition else None,
            "bars_confirming": self.bars_confirming,
        }


# ---------------------------------------------------------------------------
# Thresholds — every decision-tree constant in one named place
# ---------------------------------------------------------------------------

class T:
    """Regime decision thresholds. All magic numbers live here."""
    CHAOTIC_VOL_PCT = 90.0
    CHAOTIC_ATR_PCT = 80.0
    RISK_OFF_VOL_PCT = 75.0
    TREND_ADX = 25.0
    TREND_VOL_PCT_MAX = 75.0
    EXPANSION_VOL_RATIO = 1.5
    RANGE_ADX_MAX = 15.0
    RANGE_VOL_PCT_MAX = 50.0
    RISK_ON_VOL_PCT_MAX = 60.0


ALLOWED_STRATEGIES: dict[RegimeState, list[str]] = {
    RegimeState.RISK_ON: ["trend_following", "momentum", "breakout", "mean_reversion", "swing", "position"],
    RegimeState.RISK_OFF: ["mean_reversion", "hedging", "defensive", "short_selling"],
    RegimeState.RANGE: ["mean_reversion", "grid", "scalping", "range_bound"],
    RegimeState.TREND: ["trend_following", "momentum", "breakout", "swing", "position"],
    RegimeState.EXPANSION: ["breakout", "momentum", "trend_following", "aggressive_momentum"],
    RegimeState.CHAOTIC: [],
}

POSITION_SIZE_MODIFIERS: dict[RegimeState, float] = {
    RegimeState.RISK_ON: 1.0,
    RegimeState.RISK_OFF: 0.5,
    RegimeState.RANGE: 0.75,
    RegimeState.TREND: 1.0,
    RegimeState.EXPANSION: 1.15,
    RegimeState.CHAOTIC: 0.0,
}

# Fallback scoring weights — used only when the decision tree matches no rule.
STATE_SCORE_FEATURES: dict[RegimeState, dict[str, float]] = {
    RegimeState.CHAOTIC:   {"vol_pct": 1.2, "atr_pct": 1.0, "adx": -0.3, "vol_ratio": 0.2, "macro_stress": 0.5},
    RegimeState.RISK_OFF:  {"vol_pct": 0.8, "atr_pct": 0.3, "adx": -0.1, "vol_ratio": 0.1, "macro_stress": 1.0},
    RegimeState.EXPANSION: {"vol_pct": -0.3, "atr_pct": 0.3, "adx": 0.8, "vol_ratio": 1.0, "macro_stress": -0.3},
    RegimeState.TREND:     {"vol_pct": -0.2, "atr_pct": 0.2, "adx": 1.0, "vol_ratio": 0.3, "macro_stress": -0.2},
    RegimeState.RANGE:     {"vol_pct": -0.5, "atr_pct": -0.4, "adx": -1.0, "vol_ratio": -0.3, "macro_stress": -0.1},
    RegimeState.RISK_ON:   {"vol_pct": -0.4, "atr_pct": -0.2, "adx": 0.2, "vol_ratio": 0.2, "macro_stress": -0.8},
}

REQUIRED_KEYS: tuple[str, ...] = (
    "vol_percentile", "atr_percentile", "adx", "volume_ratio",
    "breakout_detected", "macro_stress", "macro_liquidity_expanding",
)


# ---------------------------------------------------------------------------
# Generic bounded-confidence helper
# ---------------------------------------------------------------------------

def _confidence(
    base: float,
    *components: tuple[float, float],
    lo: float = 0.5,
    hi: float = 1.0,
) -> float:
    """
    base + Σ (weight × clamped_signal), clipped to [lo, hi].

    Each component is (weight, signal_in_[0,1]). Signals are clamped
    defensively so upstream arithmetic cannot blow the bound.
    """
    score = base
    for weight, signal in components:
        score += weight * max(0.0, min(1.0, signal))
    return max(lo, min(hi, score))


# ---------------------------------------------------------------------------
# Classifier
# ---------------------------------------------------------------------------

class RegimeClassifier:
    DEFAULT_CONFIRMATION_BARS = 3

    def __init__(
        self,
        confirmation_bars: int = DEFAULT_CONFIRMATION_BARS,
        max_history: int = 500,
        calibration: Optional[RegimeCalibration] = None,
        auto_load_calibration: bool = False,
    ) -> None:
        self.confirmation_bars = confirmation_bars
        self.max_history = max_history

        # Calibration is explicit opt-in. Default: None → preserves original
        # hardcoded-threshold behavior for every existing caller (notably
        # Blake's regime engine in unified_engine.py). Callers that want
        # the calibrated per-transition N must pass calibration=... or
        # auto_load_calibration=True.
        if calibration is not None:
            self.calibration: Optional[RegimeCalibration] = calibration
        elif auto_load_calibration:
            self.calibration = RegimeCalibration.try_load()
        else:
            self.calibration = None

        if self.calibration is not None:
            logger.info(
                "RegimeClassifier loaded calibration v=%s (%d bars, %d transition-keys)",
                self.calibration.version,
                self.calibration.n_bars_analyzed,
                len(self.calibration.confirmation_bars_map),
            )

        self._current_state: Optional[RegimeState] = None  # None = cold start
        self._current_confidence: float = 0.5
        self._pending_state: Optional[RegimeState] = None
        self._pending_bars: int = 0
        self._history: deque[RegimeResult] = deque(maxlen=max_history)

    def _confirmation_bars_for(
        self, from_state: RegimeState, to_state: RegimeState
    ) -> int:
        if self.calibration is None:
            return self.confirmation_bars
        return self.calibration.confirmation_bars_for(
            from_state.value, to_state.value
        )

    # --- Public API -----------------------------------------------------

    def classify(self, market_data: dict[str, Any]) -> RegimeResult:
        validated = self._validate_inputs(market_data)
        raw_state, confidence, factors = self._decision_tree(validated)

        transition_from: Optional[RegimeState] = None

        if self._current_state is None:
            # Cold start — accept immediately. No history to confirm against.
            self._current_state = raw_state
            self._current_confidence = confidence
        elif raw_state == self._current_state:
            # Stable — drop any pending candidate, refresh confidence.
            self._pending_state = None
            self._pending_bars = 0
            self._current_confidence = confidence
        elif raw_state == RegimeState.CHAOTIC:
            # Fast-enter CHAOTIC — skip confirmation for trader safety.
            transition_from = self._current_state
            self._current_state = RegimeState.CHAOTIC
            self._current_confidence = confidence
            self._pending_state = None
            self._pending_bars = 0
            logger.warning(
                "Regime fast-entered CHAOTIC from %s (confidence=%.2f)",
                transition_from.value, confidence,
            )
        else:
            # Standard confirmation path.
            if self._pending_state == raw_state:
                self._pending_bars += 1
            else:
                self._pending_state = raw_state
                self._pending_bars = 1

            required = self._confirmation_bars_for(self._current_state, raw_state)
            if self._pending_bars >= required:
                transition_from = self._current_state
                self._current_state = raw_state
                self._current_confidence = confidence
                self._pending_state = None
                self._pending_bars = 0
                logger.info(
                    "Regime transition confirmed: %s -> %s (N=%d, confidence=%.2f)",
                    transition_from.value, raw_state.value, required, confidence,
                )
            else:
                # Hold old state; surface candidate for transparency.
                confidence = self._current_confidence
                factors["pending_transition"] = raw_state.value
                factors["bars_confirming"] = self._pending_bars

        result = RegimeResult(
            state=self._current_state,
            confidence=confidence,
            transition_from=transition_from,
            contributing_factors=factors,
            pending_transition=self._pending_state,
            bars_confirming=self._pending_bars,
        )
        self._history.append(result)
        return result

    @property
    def current_regime(self) -> RegimeState:
        # Pre-cold-start readers get RISK_ON for backward compat.
        return self._current_state or RegimeState.RISK_ON

    @property
    def history(self) -> list[RegimeResult]:
        return list(self._history)

    @staticmethod
    def get_allowed_strategies(regime: RegimeState) -> list[str]:
        return list(ALLOWED_STRATEGIES.get(regime, []))

    @staticmethod
    def get_position_size_modifier(regime: RegimeState) -> float:
        return POSITION_SIZE_MODIFIERS.get(regime, 1.0)

    def get_regime_duration(self) -> int:
        if not self._history:
            return 0
        state = self._history[-1].state
        count = 0
        for r in reversed(self._history):
            if r.state != state:
                break
            count += 1
        return count

    def get_transition_count(self, lookback: int = 100) -> int:
        if len(self._history) < 2:
            return 0
        start = max(0, len(self._history) - lookback)
        prev = self._history[start].state
        transitions = 0
        for i in range(start + 1, len(self._history)):
            s = self._history[i].state
            if s != prev:
                transitions += 1
                prev = s
        return transitions

    def reset(self) -> None:
        self._current_state = None
        self._current_confidence = 0.5
        self._pending_state = None
        self._pending_bars = 0
        self._history.clear()
        logger.info("RegimeClassifier reset to initial state.")

    # --- Decision tree --------------------------------------------------

    def _decision_tree(
        self, d: dict[str, Any]
    ) -> tuple[RegimeState, float, dict[str, Any]]:
        vol_pct = d["vol_percentile"]
        atr_pct = d["atr_percentile"]
        adx = d["adx"]
        vol_ratio = d["volume_ratio"]
        breakout = d["breakout_detected"]
        macro_stress = d["macro_stress"]
        macro_liq = d["macro_liquidity_expanding"]

        factors: dict[str, Any] = {
            "vol_percentile": vol_pct,
            "atr_percentile": atr_pct,
            "adx": adx,
            "volume_ratio": vol_ratio,
            "breakout_detected": breakout,
            "macro_stress": macro_stress,
            "macro_liquidity_expanding": macro_liq,
            "matched_state": "",
        }

        if vol_pct > T.CHAOTIC_VOL_PCT and atr_pct > T.CHAOTIC_ATR_PCT:
            state = RegimeState.CHAOTIC
            conf = _confidence(
                0.5,
                (0.25, (vol_pct - T.CHAOTIC_VOL_PCT) / 10),
                (0.25, (atr_pct - T.CHAOTIC_ATR_PCT) / 20),
            )
        elif vol_pct > T.RISK_OFF_VOL_PCT and macro_stress:
            state = RegimeState.RISK_OFF
            conf = _confidence(
                0.6,
                (0.15, 1.0),
                (0.25, (vol_pct - T.RISK_OFF_VOL_PCT) / 25),
            )
        elif (adx > T.TREND_ADX and vol_pct < T.TREND_VOL_PCT_MAX
              and vol_ratio > T.EXPANSION_VOL_RATIO and breakout):
            state = RegimeState.EXPANSION
            conf = _confidence(
                0.55,
                (0.15, (adx - T.TREND_ADX) / 25),
                (0.15, (vol_ratio - T.EXPANSION_VOL_RATIO) / 1.5),
                (0.10, 1.0 - vol_pct / 100),
            )
        elif adx > T.TREND_ADX and vol_pct < T.TREND_VOL_PCT_MAX:
            state = RegimeState.TREND
            conf = _confidence(
                0.55,
                (0.25, (adx - T.TREND_ADX) / 25),
                (0.15, 1.0 - vol_pct / T.TREND_VOL_PCT_MAX),
            )
        elif adx < T.RANGE_ADX_MAX and vol_pct < T.RANGE_VOL_PCT_MAX:
            state = RegimeState.RANGE
            conf = _confidence(
                0.55,
                (0.25, (T.RANGE_ADX_MAX - adx) / T.RANGE_ADX_MAX),
                (0.15, (T.RANGE_VOL_PCT_MAX - vol_pct) / T.RANGE_VOL_PCT_MAX),
            )
        elif macro_liq and vol_pct < T.RISK_ON_VOL_PCT_MAX:
            state = RegimeState.RISK_ON
            conf = _confidence(
                0.55,
                (0.20, 1.0),
                (0.15, (T.RISK_ON_VOL_PCT_MAX - vol_pct) / T.RISK_ON_VOL_PCT_MAX),
            )
        else:
            state, conf = self._weighted_fallback(d)

        factors["matched_state"] = state.value
        return state, conf, factors

    def _weighted_fallback(self, data: dict[str, Any]) -> tuple[RegimeState, float]:
        # Defaults preserve prior behavior when no calibration loaded.
        cal = self.calibration
        adx_scale = cal.fallback_norms.get("adx", 50.0) if cal else 50.0
        vr_scale = cal.fallback_norms.get("volume_ratio", 3.0) if cal else 3.0

        feature_vec = {
            "vol_pct": data["vol_percentile"] / 100,
            "atr_pct": data["atr_percentile"] / 100,
            "adx": min(1.0, data["adx"] / adx_scale) if adx_scale > 0 else 0.0,
            "vol_ratio": min(1.0, data["volume_ratio"] / vr_scale) if vr_scale > 0 else 0.0,
            "macro_stress": 1.0 if data["macro_stress"] else 0.0,
        }
        scores = {
            state: sum(w * feature_vec[k] for k, w in weights.items())
            for state, weights in STATE_SCORE_FEATURES.items()
        }
        best_state = max(scores, key=scores.get)
        lo, hi = min(scores.values()), max(scores.values())
        if hi > lo:
            confidence = 0.4 + 0.4 * ((scores[best_state] - lo) / (hi - lo))
        else:
            confidence = 0.4
        return best_state, confidence

    # --- Validation -----------------------------------------------------

    @staticmethod
    def _validate_inputs(data: dict[str, Any]) -> dict[str, Any]:
        missing = [k for k in REQUIRED_KEYS if k not in data]
        if missing:
            raise ValueError(f"Missing required market data keys: {missing}")

        validated = dict(data)
        for k in ("vol_percentile", "atr_percentile", "adx"):
            validated[k] = float(max(0.0, min(100.0, data[k])))
        validated["volume_ratio"] = float(max(0.0, data["volume_ratio"]))
        for k in ("breakout_detected", "macro_stress", "macro_liquidity_expanding"):
            v = data[k]
            if not isinstance(v, (bool, int)):
                raise TypeError(f"{k!r} must be bool, got {type(v).__name__}")
            validated[k] = bool(v)
        return validated
