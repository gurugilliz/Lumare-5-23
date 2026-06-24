"""
Scoring engine tests.

Verifies:
- Score below threshold never fires a trade
- CHAOTIC regime always produces NO_TRADE regardless of score
- Weight rebalancing works when engines are inactive
- Regime-adaptive weights apply correctly
"""

import pytest
from unittest.mock import MagicMock

from backend.core.scoring_engine import ScoringEngine, TradeEligibility, TRADE_THRESHOLD
from backend.core.regime_engine import RegimeState


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def make_mock_engine(score: float, confidence: float = 0.8, signals: list = None):
    """Create a mock sub-engine returning a fixed score."""
    m = MagicMock()
    m.score.return_value = {
        "score": score,
        "confidence": confidence,
        "signals": signals or [f"mock_signal_score_{score:.0f}"],
    }
    return m


def make_scoring_engine(
    trend=50.0, momentum=50.0, structure=50.0, flow=50.0, macro=50.0
) -> ScoringEngine:
    return ScoringEngine(
        trend_engine=make_mock_engine(trend),
        momentum_engine=make_mock_engine(momentum),
        structure_engine=make_mock_engine(structure),
        flow_engine=make_mock_engine(flow),
        macro_engine=make_mock_engine(macro),
    )


# ---------------------------------------------------------------------------
# 1. Threshold enforcement
# ---------------------------------------------------------------------------

class TestThresholdEnforcement:
    def test_score_below_threshold_is_not_eligible(self):
        engine = make_scoring_engine(
            trend=40, momentum=40, structure=40, flow=40, macro=40
        )
        result = engine.score({}, RegimeState.RISK_ON, "long")

        assert not result.trade_eligible
        assert result.eligibility_tier == TradeEligibility.NO_TRADE
        assert result.total_score < TRADE_THRESHOLD

    def test_score_above_threshold_is_eligible(self):
        engine = make_scoring_engine(
            trend=85, momentum=85, structure=85, flow=85, macro=85
        )
        result = engine.score({}, RegimeState.RISK_ON, "long")

        assert result.trade_eligible
        assert result.eligibility_tier in (TradeEligibility.STANDARD, TradeEligibility.ELEVATED)

    def test_elevated_tier_requires_higher_score(self):
        standard_engine = make_scoring_engine(70, 70, 70, 70, 70)
        elevated_engine = make_scoring_engine(90, 90, 90, 90, 90)

        standard_result = standard_engine.score({}, RegimeState.RISK_ON, "long")
        elevated_result = elevated_engine.score({}, RegimeState.RISK_ON, "long")

        assert standard_result.eligibility_tier == TradeEligibility.STANDARD
        assert elevated_result.eligibility_tier == TradeEligibility.ELEVATED


# ---------------------------------------------------------------------------
# 2. CHAOTIC regime forces NO_TRADE regardless of score
# ---------------------------------------------------------------------------

class TestChaoticRegime:
    def test_chaotic_forces_no_trade_even_at_max_score(self):
        """Score=100 in CHAOTIC must still produce NO_TRADE."""
        engine = make_scoring_engine(100, 100, 100, 100, 100)
        result = engine.score({}, RegimeState.CHAOTIC, "long")

        assert not result.trade_eligible, "CHAOTIC must force NO_TRADE"
        assert result.eligibility_tier == TradeEligibility.NO_TRADE

    def test_chaotic_forces_no_trade_for_short_side(self):
        engine = make_scoring_engine(100, 100, 100, 100, 100)
        result = engine.score({}, RegimeState.CHAOTIC, "short")

        assert not result.trade_eligible


# ---------------------------------------------------------------------------
# 3. Regime weight adaptation
# ---------------------------------------------------------------------------

class TestRegimeWeightAdaptation:
    def test_trend_regime_boosts_trend_and_momentum(self):
        """In TREND regime, trend and momentum engines have higher weight."""
        # Use regime TREND vs RANGE and verify trend score matters more
        trend_regime_engine = make_scoring_engine(
            trend=100, momentum=50, structure=50, flow=50, macro=50
        )
        range_regime_engine = make_scoring_engine(
            trend=100, momentum=50, structure=50, flow=50, macro=50
        )

        trend_result = trend_regime_engine.score({}, RegimeState.TREND, "long")
        range_result = range_regime_engine.score({}, RegimeState.RANGE, "long")

        # TREND regime gives trend weight=1.3 vs RANGE weight=0.5
        # So TREND regime should produce a higher total score
        assert trend_result.total_score > range_result.total_score, (
            "TREND regime must produce higher score when trend engine is maxed"
        )

    def test_risk_off_downweights_momentum(self):
        """RISK_OFF regime must reduce momentum weight to 0.7."""
        from backend.core.scoring_engine import REGIME_WEIGHTS
        risk_off_weights = REGIME_WEIGHTS[RegimeState.RISK_OFF]
        assert risk_off_weights["momentum"] < 1.0, (
            "Momentum must be downweighted in RISK_OFF regime"
        )

    def test_range_regime_boosts_structure(self):
        from backend.core.scoring_engine import REGIME_WEIGHTS
        range_weights = REGIME_WEIGHTS[RegimeState.RANGE]
        assert range_weights["structure"] > 1.0, (
            "Structure must be upweighted in RANGE regime (mean-reversion signals matter more)"
        )


# ---------------------------------------------------------------------------
# 4. Sub-engine failure handling
# ---------------------------------------------------------------------------

class TestSubEngineFailureHandling:
    def test_failing_engine_defaults_to_zero_score(self):
        """If a sub-engine raises an exception, it should default to 0 score."""
        failing_engine = MagicMock()
        failing_engine.score.side_effect = RuntimeError("Data feed unavailable")

        engine = ScoringEngine(
            trend_engine=failing_engine,
            momentum_engine=make_mock_engine(80),
            structure_engine=make_mock_engine(80),
            flow_engine=make_mock_engine(80),
            macro_engine=make_mock_engine(80),
        )

        # Should not raise, just use 0 for the failing engine
        result = engine.score({}, RegimeState.RISK_ON, "long")
        assert result is not None, "Scoring must not raise on sub-engine failure"
        assert 0 <= result.total_score <= 100


# ---------------------------------------------------------------------------
# 5. Score is in valid range
# ---------------------------------------------------------------------------

class TestScoreRange:
    @pytest.mark.parametrize("scores", [
        (0, 0, 0, 0, 0),
        (100, 100, 100, 100, 100),
        (50, 50, 50, 50, 50),
        (0, 100, 0, 100, 0),
    ])
    def test_total_score_always_in_0_100(self, scores):
        trend, momentum, structure, flow, macro = scores
        engine = make_scoring_engine(trend, momentum, structure, flow, macro)

        for regime in RegimeState:
            result = engine.score({}, regime, "long")
            assert 0.0 <= result.total_score <= 100.0, (
                f"Score out of range for regime={regime}, scores={scores}: {result.total_score}"
            )

    def test_direction_validation(self):
        engine = make_scoring_engine()
        with pytest.raises(ValueError, match="direction"):
            engine.score({}, RegimeState.RISK_ON, "sideways")
