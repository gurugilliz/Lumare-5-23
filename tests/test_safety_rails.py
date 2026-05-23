"""
test_safety_rails.py — kill switch + daily loss cap guardrails.

These are the critical "don't let the bot blow up the account" rails. If any
of these tests start failing, the live engine should not ship.
"""
from __future__ import annotations

from backend.core.risk_engine import RiskEngine


def test_kill_switch_starts_inactive():
    r = RiskEngine()
    assert r.kill_switch_active() is False


def test_kill_switch_activates_and_deactivates():
    r = RiskEngine()
    r.activate_kill_switch("test reason")
    assert r.kill_switch_active() is True
    assert r._kill_switch_reason == "test reason"

    r.deactivate_kill_switch()
    assert r.kill_switch_active() is False
    assert r._kill_switch_reason == ""


def test_daily_loss_cap_allows_small_losses():
    r = RiskEngine()
    # Default daily_loss_cap is -0.04 (= -4% of portfolio).
    # A 1% loss on a $100k portfolio = -$1000 → within cap.
    r.update_daily_pnl(-1000.0)
    assert r.check_daily_loss_cap(100_000.0) is True


def test_daily_loss_cap_blocks_large_losses():
    r = RiskEngine()
    # A 5% loss ($5000 on $100k) exceeds the -4% cap → trading blocked.
    r.update_daily_pnl(-5000.0)
    assert r.check_daily_loss_cap(100_000.0) is False


def test_daily_loss_cap_handles_zero_portfolio():
    """get_daily_pnl divides by portfolio_value — must not blow up on 0."""
    r = RiskEngine()
    r.update_daily_pnl(-100.0)
    # Should not raise ZeroDivisionError
    _ = r.check_daily_loss_cap(0.0)


def test_update_daily_pnl_accumulates():
    r = RiskEngine()
    r.update_daily_pnl(-500.0)
    r.update_daily_pnl(-300.0)
    # -800 on $100k = -0.8%, comfortably within the -4% cap
    pnl_pct = r.get_daily_pnl(100_000.0)
    assert -0.009 < pnl_pct < -0.007  # ≈ -0.8%
