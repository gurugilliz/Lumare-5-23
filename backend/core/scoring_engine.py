"""
scoring_engine.py — Master Conviction Scorer

Stateless aggregator. Given 5 sub-engine outputs, a regime, and a direction,
returns a 0-100 conviction score plus eligibility tier. Presentation lives
elsewhere. Dead paths removed. Bugs surface via exceptions, not silent zeros.
"""
from __future__ import annotations

import hashlib
import json
import logging
from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Protocol

from backend.core.regime_engine import RegimeState

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Sub-engine interface
# ---------------------------------------------------------------------------

class SignalEngine(Protocol):
    """Each sub-engine returns {'score': 0-100, 'signals': list[str], 'confidence': 0-1}."""
    def score(self, market_data: dict[str, Any], direction: str) -> dict[str, Any]: ...


# ---------------------------------------------------------------------------
# Enums / constants
# ---------------------------------------------------------------------------

class TradeEligibility(str, Enum):
    NO_TRADE = "NO_TRADE"
    STANDARD = "STANDARD"
    ELEVATED = "ELEVATED"


ENGINE_NAMES: tuple[str, ...] = ("trend", "momentum", "structure", "flow", "macro")

REGIME_WEIGHTS: dict[RegimeState, dict[str, float]] = {
    RegimeState.TREND:     {"trend": 1.3, "momentum": 1.2, "structure": 0.8, "flow": 0.9, "macro": 0.8},
    RegimeState.RANGE:     {"trend": 0.5, "momentum": 1.0, "structure": 1.5, "flow": 1.0, "macro": 1.0},
    RegimeState.EXPANSION: {"trend": 1.0, "momentum": 1.2, "structure": 1.2, "flow": 1.0, "macro": 0.6},
    RegimeState.RISK_OFF:  {"trend": 0.7, "momentum": 0.7, "structure": 1.0, "flow": 1.3, "macro": 1.3},
    RegimeState.RISK_ON:   {"trend": 1.0, "momentum": 1.0, "structure": 1.0, "flow": 1.0, "macro": 1.0},
}

TRADE_THRESHOLD = 65.0
ELEVATED_THRESHOLD = 78.0

WEIGHTS_HASH: str = hashlib.sha1(
    json.dumps({r.value: w for r, w in REGIME_WEIGHTS.items()}, sort_keys=True).encode()
).hexdigest()[:8]


# ---------------------------------------------------------------------------
# Data classes
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class ComponentScore:
    engine_name: str
    raw_score: float
    weight: float
    signals: tuple[str, ...] = ()
    confidence: float = 0.0

    @property
    def weighted_score(self) -> float:
        return self.raw_score * self.weight


@dataclass(frozen=True)
class ScoringResult:
    total_score: float
    component_scores: dict[str, ComponentScore]
    regime: RegimeState
    direction: str
    confidence: float
    eligibility_tier: TradeEligibility
    weights_hash: str = WEIGHTS_HASH
    timestamp: datetime = field(default_factory=lambda: datetime.now(timezone.utc))

    @property
    def trade_eligible(self) -> bool:
        return self.eligibility_tier is not TradeEligibility.NO_TRADE

    @property
    def signals_active(self) -> list[str]:
        return [s for cs in self.component_scores.values() for s in cs.signals]

    @property
    def explanation(self) -> str:
        return (f"{self.total_score:.1f}/100 | {self.regime.value} | "
                f"{self.direction.upper()} | {self.eligibility_tier.value}")

    def to_dict(self) -> dict[str, Any]:
        return {
            "total_score": round(self.total_score, 2),
            "component_scores": {
                n: {
                    "raw_score": round(cs.raw_score, 2),
                    "weight": round(cs.weight, 3),
                    "weighted_score": round(cs.weighted_score, 2),
                    "signals": list(cs.signals),
                    "confidence": round(cs.confidence, 3),
                }
                for n, cs in self.component_scores.items()
            },
            "regime": self.regime.value,
            "direction": self.direction,
            "confidence": round(self.confidence, 4),
            "signals_active": self.signals_active,
            "trade_eligible": self.trade_eligible,
            "eligibility_tier": self.eligibility_tier.value,
            "explanation": self.explanation,
            "weights_hash": self.weights_hash,
            "timestamp": self.timestamp.isoformat(),
        }


# ---------------------------------------------------------------------------
# Scoring Engine
# ---------------------------------------------------------------------------

class ScoringEngine:
    def __init__(
        self,
        trend_engine: SignalEngine,
        momentum_engine: SignalEngine,
        structure_engine: SignalEngine,
        flow_engine: SignalEngine,
        macro_engine: SignalEngine,
        settings: Any = None,  # accepted for backward compat; unused
    ) -> None:
        self._engines: dict[str, SignalEngine] = {
            "trend": trend_engine,
            "momentum": momentum_engine,
            "structure": structure_engine,
            "flow": flow_engine,
            "macro": macro_engine,
        }

    def score(
        self,
        market_data: dict[str, Any],
        regime: RegimeState,
        direction: str,
    ) -> ScoringResult:
        direction = direction.lower()
        if direction not in ("long", "short"):
            raise ValueError(f"direction must be 'long' or 'short', got '{direction}'")

        if regime is RegimeState.CHAOTIC:
            return self._no_trade_result(regime, direction)

        if regime not in REGIME_WEIGHTS:
            raise ValueError(f"Unknown regime: {regime!r}")

        weights = REGIME_WEIGHTS[regime]
        components: dict[str, ComponentScore] = {}
        conf_num = 0.0
        conf_den = 0.0

        for name in ENGINE_NAMES:
            result = self._engines[name].score(market_data, direction)
            raw = self._validate_score(name, result.get("score"))
            conf = float(result.get("confidence", 0.0))
            sigs = tuple(result.get("signals", ()))
            w = weights[name]

            components[name] = ComponentScore(
                engine_name=name,
                raw_score=raw,
                weight=w,
                signals=sigs,
                confidence=conf,
            )
            conf_num += conf * w
            conf_den += w

        total_weight = sum(weights.values())
        total_score = sum(cs.weighted_score for cs in components.values()) / total_weight
        if not 0.0 <= total_score <= 100.0:
            raise AssertionError(
                f"total_score out of range [0,100]: {total_score} "
                f"(regime={regime.value}, direction={direction})"
            )

        confidence = conf_num / conf_den if conf_den > 0 else 0.0

        return ScoringResult(
            total_score=total_score,
            component_scores=components,
            regime=regime,
            direction=direction,
            confidence=confidence,
            eligibility_tier=self._tier(total_score),
        )

    @staticmethod
    def _validate_score(name: str, val: Any) -> float:
        try:
            score = float(val)
        except (TypeError, ValueError) as e:
            raise ValueError(
                f"Engine '{name}' returned non-numeric score: {val!r}"
            ) from e
        if not 0.0 <= score <= 100.0:
            raise ValueError(
                f"Engine '{name}' score out of range [0,100]: {score}"
            )
        return score

    @staticmethod
    def _tier(score: float) -> TradeEligibility:
        if score >= ELEVATED_THRESHOLD:
            return TradeEligibility.ELEVATED
        if score >= TRADE_THRESHOLD:
            return TradeEligibility.STANDARD
        return TradeEligibility.NO_TRADE

    @staticmethod
    def _no_trade_result(regime: RegimeState, direction: str) -> ScoringResult:
        return ScoringResult(
            total_score=0.0,
            component_scores={},
            regime=regime,
            direction=direction,
            confidence=0.0,
            eligibility_tier=TradeEligibility.NO_TRADE,
        )
