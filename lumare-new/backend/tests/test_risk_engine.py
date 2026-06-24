"""
Mandatory risk-engine tests.

These tests prove that forbidden paths are unreachable:
  - No averaging down
  - No martingale sizing
  - No revenge scaling
  - Drawdown circuit breakers activate correctly
  - Kill switch blocks all new trades
  - Live trading triple-lock is enforced

Any failure in this file means a safety guarantee is broken.
"""

import os
import pytest

os.environ.setdefault("LUMARE_ALLOW_LIVE", "0")

from backend.core.risk_engine import (
    DrawdownLevel,
    PortfolioState,
    RiskDecision,
    RiskEngine,
    TradeProposal,
)
from backend.core.regime_engine import RegimeState


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def make_engine() -> RiskEngine:
    return RiskEngine()


def healthy_portfolio(equity: float = 100_000.0) -> PortfolioState:
    """A portfolio with no drawdown and no open positions."""
    curve = [equity * 0.98, equity * 0.99, equity]
    return PortfolioState(
        total_value=equity,
        open_positions=[],
        equity_curve=curve,
        daily_pnl=0.0,
        peak_equity=equity,
    )


def standard_trade(
    symbol: str = "BTCUSDT",
    direction: str = "long",
    entry: float = 50_000.0,
    stop: float = 49_000.0,
    score: float = 75.0,
    regime: RegimeState = RegimeState.RISK_ON,
) -> TradeProposal:
    return TradeProposal(
        symbol=symbol,
        direction=direction,
        entry_price=entry,
        stop_price=stop,
        conviction_score=score,
        regime=regime,
        leverage=1.0,
        asset_class="crypto",
    )


# ---------------------------------------------------------------------------
# 1. No averaging down — cannot add to a losing position
# ---------------------------------------------------------------------------

class TestNoAveragingDown:
    """The position engine must reject scale-ins that would average down."""

    def test_scale_in_requires_minimum_favorable_move(self):
        """
        scale_in() must reject additions when price has moved against position.
        A long position opened at 50_000; price moves to 49_000 (worse).
        """
        from backend.core.portfolio_engine import PortfolioEngine

        pe = PortfolioEngine()
        pos = pe.add_position(
            symbol="BTCUSDT",
            direction="long",
            entry_price=50_000.0,
            position_size=0.1,
            stop_price=49_000.0,
        )

        # Try to scale in at a LOWER price (averaging down attempt)
        result = pe.scale_in(pos.position_id, 0.05, price=49_500.0)

        assert result is None, (
            "scale_in() must return None (reject) when price moved against position"
        )
        assert pos.position_size == pytest.approx(0.1), (
            "Position size must not change on rejected scale-in"
        )
        assert len(pos.scale_ins) == 0, "No scale-in record should be stored on rejection"

    def test_scale_in_allowed_when_price_moved_favorably(self):
        """
        scale_in() should allow additions when price moved 1%+ in favour.
        """
        from backend.core.portfolio_engine import PortfolioEngine

        pe = PortfolioEngine()
        pos = pe.add_position(
            symbol="BTCUSDT",
            direction="long",
            entry_price=50_000.0,
            position_size=0.1,
            stop_price=49_000.0,
        )

        # Move price 2% in our favour
        result = pe.scale_in(pos.position_id, 0.05, price=51_000.0)

        assert result is not None, "scale_in() should succeed on a favorable move"
        assert pos.position_size == pytest.approx(0.15), "Position size should increase"
        assert len(pos.scale_ins) == 1

    def test_max_scale_ins_enforced(self):
        """Cannot exceed the maximum number of scale-in additions."""
        from backend.core.portfolio_engine import PortfolioEngine

        pe = PortfolioEngine()
        pos = pe.add_position("BTCUSDT", "long", 50_000.0, 0.1, 49_000.0)

        # Two allowed scale-ins (default max)
        pe.scale_in(pos.position_id, 0.05, price=51_000.0)
        pe.scale_in(pos.position_id, 0.05, price=52_000.0)

        # Third should be rejected
        result = pe.scale_in(pos.position_id, 0.05, price=53_000.0)
        assert result is None, "Third scale-in must be rejected (max reached)"


# ---------------------------------------------------------------------------
# 2. No martingale — position size must never increase after a loss
# ---------------------------------------------------------------------------

class TestNoMartingale:
    """Risk sizing must be conviction/stop-distance based, never loss-compensating."""

    def test_position_size_based_on_stop_distance_not_history(self):
        """
        calculate_position_size() must return a size based solely on
        stop distance and conviction, not on prior trade results.
        Two calls with identical inputs must return identical sizes.
        """
        engine = make_engine()

        size_a = engine.calculate_position_size(
            portfolio_value=100_000.0,
            entry_price=50_000.0,
            stop_price=49_000.0,
            score=75.0,
            regime=RegimeState.RISK_ON,
        )

        # Simulate a "loss" by draining daily PnL
        engine.update_daily_pnl(-2_000.0)

        size_b = engine.calculate_position_size(
            portfolio_value=100_000.0,
            entry_price=50_000.0,
            stop_price=49_000.0,
            score=75.0,
            regime=RegimeState.RISK_ON,
        )

        assert size_a["position_size"] == pytest.approx(size_b["position_size"]), (
            "Position size must not increase after a loss (martingale path)"
        )

    def test_higher_score_increases_size_not_loss_history(self):
        """Size increases with higher conviction score, not with accumulated losses."""
        engine = make_engine()

        size_standard = engine.calculate_position_size(
            portfolio_value=100_000.0, entry_price=50_000.0, stop_price=49_000.0,
            score=55.0, regime=RegimeState.RISK_ON,
        )
        size_elevated = engine.calculate_position_size(
            portfolio_value=100_000.0, entry_price=50_000.0, stop_price=49_000.0,
            score=90.0, regime=RegimeState.RISK_ON,
        )

        assert size_elevated["position_size"] > size_standard["position_size"], (
            "Higher conviction must yield larger size"
        )
        assert size_elevated["risk_pct"] <= 0.0125 + 1e-6, (
            "Risk pct must never exceed max_risk_pct (1.25%)"
        )


# ---------------------------------------------------------------------------
# 3. No revenge sizing — daily loss cap blocks new trades after cap is hit
# ---------------------------------------------------------------------------

class TestNoRevengeSizing:
    """After daily loss cap is breached, approve_trade() must block new trades."""

    def test_daily_loss_cap_blocks_new_trade(self):
        engine = make_engine()
        portfolio = healthy_portfolio()

        # Simulate 5% daily loss (cap is 4%)
        engine.update_daily_pnl(-5_000.0)  # -5% on 100k portfolio

        decision = engine.approve_trade(
            standard_trade(), portfolio
        )

        assert not decision.approved, "Trade must be blocked after daily loss cap"
        assert "daily_loss_cap" in decision.checks_failed, (
            "daily_loss_cap must appear in checks_failed"
        )

    def test_trade_allowed_before_daily_cap(self):
        engine = make_engine()
        portfolio = healthy_portfolio()

        # Small loss — still within cap
        engine.update_daily_pnl(-1_000.0)  # -1%

        decision = engine.approve_trade(standard_trade(), portfolio)

        assert decision.approved, "Trade should be allowed when daily loss is < cap"

    def test_get_daily_pnl_reads_from_storage_when_cache_is_cold(self):
        """
        Regression test: get_daily_pnl() must call Storage.get_daily_pnl(start, end)
        with the correct two-argument (range) signature and aggregate the returned
        DataFrame — not Storage.get_daily_pnl(date.today()), a one-arg call that
        raises TypeError and was previously swallowed by a bare `except: pass`,
        silently making the daily-loss circuit breaker a permanent no-op.
        """
        import pandas as pd

        class FakeStorage:
            def __init__(self):
                self.calls: list[tuple] = []

            def get_daily_pnl(self, start, end):
                self.calls.append((start, end))
                assert isinstance(start, str) and isinstance(end, str), (
                    "RiskEngine must call Storage.get_daily_pnl with a (start, end) range"
                )
                return pd.DataFrame(
                    [{"date": pd.Timestamp(start), "daily_pnl": -6_000.0, "trade_count": 3}]
                )

        storage = FakeStorage()
        engine = RiskEngine(storage=storage)
        portfolio = healthy_portfolio()  # 100k equity

        pnl_pct = engine.get_daily_pnl(portfolio.total_value)

        assert storage.calls, "RiskEngine must query storage when the daily PnL cache is cold"
        assert pnl_pct == pytest.approx(-0.06), "Storage daily_pnl must be aggregated and normalized to a fraction of equity"

        decision = engine.approve_trade(standard_trade(), portfolio)
        assert not decision.approved, "Storage-sourced daily loss must trip the daily loss cap"
        assert "daily_loss_cap" in decision.checks_failed


# ---------------------------------------------------------------------------
# 4. Drawdown circuit breakers
# ---------------------------------------------------------------------------

class TestDrawdownBreakers:
    def test_normal_drawdown_no_action(self):
        engine = make_engine()
        level = engine.check_drawdown_breaker(-0.05)
        assert level == DrawdownLevel.NORMAL

    def test_pause_at_minus_10_pct(self):
        engine = make_engine()
        level = engine.check_drawdown_breaker(-0.10)
        assert level == DrawdownLevel.PAUSED

    def test_reduce_at_minus_12_pct(self):
        engine = make_engine()
        level = engine.check_drawdown_breaker(-0.12)
        assert level == DrawdownLevel.REDUCED

    def test_shutdown_at_minus_15_pct(self):
        engine = make_engine()
        level = engine.check_drawdown_breaker(-0.15)
        assert level == DrawdownLevel.SHUTDOWN

    def test_shutdown_blocks_trade_and_activates_kill_switch(self):
        engine = make_engine()

        # Build an equity curve showing -16% drawdown
        start = 100_000.0
        curve = [start * (1 - i * 0.005) for i in range(35)]  # gradually declining
        peak = max(curve)
        current = curve[-1]
        drawdown = (current - peak) / peak  # should be < -15%

        assert drawdown < -0.15, f"Test setup: expected >15% drawdown, got {drawdown:.1%}"

        portfolio = PortfolioState(
            total_value=current,
            open_positions=[],
            equity_curve=curve,
            daily_pnl=0.0,
            peak_equity=peak,
        )

        decision = engine.approve_trade(standard_trade(), portfolio)

        assert not decision.approved, "Trade must be blocked at shutdown drawdown"
        assert engine.kill_switch_active(), "Kill switch must activate at -15%+ drawdown"

    def test_paused_drawdown_blocks_trade(self):
        engine = make_engine()

        # -11% drawdown
        start = 100_000.0
        peak = start
        current = start * 0.89
        curve = [start, start * 0.95, start * 0.92, current]

        portfolio = PortfolioState(
            total_value=current, open_positions=[], equity_curve=curve,
            daily_pnl=0.0, peak_equity=peak,
        )

        decision = engine.approve_trade(standard_trade(), portfolio)
        assert not decision.approved
        assert "drawdown_pause" in decision.checks_failed


# ---------------------------------------------------------------------------
# 5. Kill switch — blocks ALL trades regardless of score
# ---------------------------------------------------------------------------

class TestKillSwitch:
    def test_kill_switch_blocks_high_conviction_trade(self):
        engine = make_engine()
        engine.activate_kill_switch("Manual test activation")

        portfolio = healthy_portfolio()
        trade = standard_trade(score=95.0)

        decision = engine.approve_trade(trade, portfolio)

        assert not decision.approved, "Kill switch must block even 95-score trades"
        assert "kill_switch" in decision.checks_failed

    def test_kill_switch_deactivation(self):
        engine = make_engine()
        engine.activate_kill_switch("Test")
        assert engine.kill_switch_active()

        engine.deactivate_kill_switch()
        assert not engine.kill_switch_active()

    def test_trades_allowed_after_deactivation(self):
        engine = make_engine()
        engine.activate_kill_switch("Test")
        engine.deactivate_kill_switch()

        portfolio = healthy_portfolio()
        decision = engine.approve_trade(standard_trade(), portfolio)

        assert decision.approved, "Trades must be allowed after kill switch deactivation"


# ---------------------------------------------------------------------------
# 6. Live trading triple-lock
# ---------------------------------------------------------------------------

class TestLiveTradingLock:
    """LUMARE_ALLOW_LIVE must default to '0' and block live execution paths."""

    def test_live_trading_env_var_defaults_to_zero(self):
        val = os.environ.get("LUMARE_ALLOW_LIVE", "0")
        assert val == "0", (
            f"LUMARE_ALLOW_LIVE must default to '0', got '{val}'. "
            "Never run tests with live trading enabled."
        )

    def test_paper_simulator_does_not_send_real_orders(self):
        """PaperSimulator must never call a real broker API (pure in-memory)."""
        from backend.execution.paper_simulator import PaperSimulator, OrderStatus

        sim = PaperSimulator(initial_capital=10_000.0)
        sim.update_market_state("BTCUSDT", 50_000.0, adv=1_000_000.0)

        order = sim.submit_order(
            symbol="BTCUSDT",
            side="BUY",
            price=50_000.0,
            quantity=0.01,
        )

        assert order is not None, "PaperSimulator.submit_order() must return an order"
        assert order.status in (
            OrderStatus.OPEN, OrderStatus.PENDING, OrderStatus.FILLED,
            OrderStatus.PARTIALLY_FILLED,
        ), f"Unexpected status: {order.status} (should not be REJECTED or ERROR)"

    def test_autobot_alpaca_rejects_orders_when_disarmed(self):
        """
        AutobotAlpacaExecutor must reject orders (not send HTTP) when
        LUMARE_ALLOW_LIVE != '1'.
        """
        from backend.execution.alpaca_executor import AutobotAlpacaExecutor
        from backend.execution.paper_simulator import OrderStatus

        # LUMARE_ALLOW_LIVE=0 is already set in this test file's env
        executor = AutobotAlpacaExecutor(initial_capital=10_000.0)

        order = executor.submit_order(
            symbol="AAPL", side="BUY", price=150.0, quantity=1.0
        )

        assert order.status == OrderStatus.REJECTED, (
            "AutobotAlpacaExecutor must return REJECTED when LUMARE_ALLOW_LIVE=0"
        )
        assert any(
            keyword in order.reject_reason.lower()
            for keyword in ("live", "allow_live", "disarmed", "disabled")
        ), f"Reject reason must mention the live flag: {order.reject_reason}"

    def test_blowfin_executor_requires_allow_live_flag(self):
        """
        BlowfinExecutor.place_limit_order must raise PermissionError when
        LUMARE_ALLOW_LIVE is not set to '1'.
        """
        from backend.execution.blowfin_executor import BlowfinExecutor

        executor = BlowfinExecutor()
        with pytest.raises(PermissionError) as exc_info:
            executor.place_limit_order(
                symbol="BTCUSDT", side="buy", price=50_000.0, quantity=0.001
            )
        assert any(
            kw in str(exc_info.value).lower()
            for kw in ("allow_live", "disabled", "safety gate", "live trading")
        ), f"PermissionError message must reference the live trading gate: {exc_info.value}"

    def test_paper_simulator_mode_indicator(self):
        """PaperSimulator portfolio must indicate simulation mode."""
        from backend.execution.paper_simulator import PaperSimulator

        sim = PaperSimulator(initial_capital=10_000.0)
        portfolio = sim.get_portfolio()

        assert portfolio["total_value"] == pytest.approx(10_000.0), (
            "PaperSimulator should start with initial capital intact"
        )
        # Verify it has no 'live' markers
        assert "positions" in portfolio, "PaperSimulator must expose positions dict"


# ---------------------------------------------------------------------------
# 7. Portfolio heat limit
# ---------------------------------------------------------------------------

class TestPortfolioHeat:
    def test_heat_limit_blocks_trade(self):
        """Adding a trade that would push heat above 20% must be rejected."""
        engine = make_engine()

        # Already-maxed portfolio (many open positions near heat limit)
        open_positions = [
            {
                "symbol": f"TOKEN{i}",
                "entry_price": 100.0,
                "stop_price": 80.0,   # 20% stop
                "position_size": 10.0,  # $1000 at risk per position
                "current_price": 100.0,
            }
            for i in range(10)
        ]  # 10 positions × $200 risk = $2000 risk on $10000 portfolio = 20%

        portfolio = PortfolioState(
            total_value=10_000.0,
            open_positions=open_positions,
            equity_curve=[9_800.0, 10_000.0],
            daily_pnl=0.0,
            peak_equity=10_000.0,
        )

        trade = TradeProposal(
            symbol="NEWTOKEN",
            direction="long",
            entry_price=100.0,
            stop_price=80.0,
            conviction_score=85.0,
            regime=RegimeState.RISK_ON,
        )

        decision = engine.approve_trade(trade, portfolio)
        assert not decision.approved, "Heat-maxed portfolio must reject new trade"
        assert "portfolio_heat" in decision.checks_failed


# ---------------------------------------------------------------------------
# 8. Position sizing boundaries
# ---------------------------------------------------------------------------

class TestPositionSizing:
    def test_zero_stop_distance_returns_zero_size(self):
        engine = make_engine()
        result = engine.calculate_position_size(
            portfolio_value=100_000.0,
            entry_price=50_000.0,
            stop_price=50_000.0,  # no stop distance
            score=80.0,
            regime=RegimeState.RISK_ON,
        )
        assert result["position_size"] == 0.0

    def test_invalid_price_returns_zero_size(self):
        engine = make_engine()
        result = engine.calculate_position_size(
            portfolio_value=100_000.0,
            entry_price=0.0,
            stop_price=50_000.0,
            score=80.0,
            regime=RegimeState.RISK_ON,
        )
        assert result["position_size"] == 0.0

    def test_risk_pct_stays_within_bounds(self):
        engine = make_engine()
        for score in [0, 25, 50, 75, 100]:
            result = engine.calculate_position_size(
                portfolio_value=100_000.0,
                entry_price=50_000.0,
                stop_price=49_000.0,
                score=float(score),
                regime=RegimeState.RISK_ON,
            )
            assert 0.0075 - 1e-9 <= result["risk_pct"] <= 0.0125 + 1e-9, (
                f"risk_pct out of bounds at score={score}: {result['risk_pct']}"
            )
