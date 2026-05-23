"""
test_position_monitor.py — stop / target lifecycle correctness.

These tests cover the PURE functions only — no yfinance calls, no IO, no
SQLite. The sweep orchestration is exercised end-to-end via the API
integration tests.
"""
from __future__ import annotations

import math

from backend.execution.position_monitor import (
    ExitEvent,
    build_close_row,
    check_exit,
    compute_r_multiple,
    compute_realized_pnl,
)


# ---------------------------------------------------------------------------
# check_exit — long positions
# ---------------------------------------------------------------------------

def test_long_stop_triggers_when_bar_low_dips_below():
    bar = {"open": 100, "high": 101, "low": 94.5, "close": 95.0, "volume": 0}
    r = check_exit(side="buy", stop=95.0, target=110.0, bar=bar)
    assert r is not None
    assert r.reason == "stop"
    assert r.exit_price == 95.0


def test_long_target_triggers_when_bar_high_reaches():
    bar = {"open": 100, "high": 111.0, "low": 99.5, "close": 110.5, "volume": 0}
    r = check_exit(side="buy", stop=95.0, target=110.0, bar=bar)
    assert r is not None
    assert r.reason == "target"
    assert r.exit_price == 110.0


def test_long_no_trigger_when_bar_stays_in_range():
    bar = {"open": 100, "high": 102, "low": 98, "close": 101, "volume": 0}
    r = check_exit(side="buy", stop=95.0, target=110.0, bar=bar)
    assert r is None


def test_long_both_hit_same_bar_stop_wins_conservative():
    """Whipsaw bar: L < stop AND H > target. Conservative convention = stop."""
    bar = {"open": 100, "high": 111.0, "low": 94.0, "close": 100.5, "volume": 0}
    r = check_exit(side="buy", stop=95.0, target=110.0, bar=bar)
    assert r is not None
    assert r.reason == "stop"
    assert r.exit_price == 95.0


def test_long_only_stop_set_no_target():
    bar = {"open": 100, "high": 102, "low": 94, "close": 95, "volume": 0}
    r = check_exit(side="buy", stop=95.0, target=None, bar=bar)
    assert r is not None
    assert r.reason == "stop"


def test_long_only_target_set_no_stop():
    bar = {"open": 100, "high": 111, "low": 99, "close": 110.5, "volume": 0}
    r = check_exit(side="buy", stop=None, target=110.0, bar=bar)
    assert r is not None
    assert r.reason == "target"


# ---------------------------------------------------------------------------
# check_exit — short positions
# ---------------------------------------------------------------------------

def test_short_stop_triggers_when_bar_high_pops_above():
    """Short: stop is above entry. Bar high touching it closes the short."""
    bar = {"open": 100, "high": 106, "low": 99, "close": 105, "volume": 0}
    r = check_exit(side="sell", stop=105.0, target=90.0, bar=bar)
    assert r is not None
    assert r.reason == "stop"
    assert r.exit_price == 105.0


def test_short_target_triggers_when_bar_low_reaches():
    bar = {"open": 100, "high": 101, "low": 89, "close": 90.5, "volume": 0}
    r = check_exit(side="sell", stop=105.0, target=90.0, bar=bar)
    assert r is not None
    assert r.reason == "target"
    assert r.exit_price == 90.0


def test_short_both_hit_same_bar_stop_wins():
    bar = {"open": 100, "high": 106, "low": 89, "close": 100, "volume": 0}
    r = check_exit(side="sell", stop=105.0, target=90.0, bar=bar)
    assert r is not None
    assert r.reason == "stop"


# ---------------------------------------------------------------------------
# Degenerate inputs
# ---------------------------------------------------------------------------

def test_no_stop_or_target_returns_none():
    bar = {"open": 100, "high": 120, "low": 80, "close": 100, "volume": 0}
    assert check_exit(side="buy", stop=None, target=None, bar=bar) is None


def test_missing_bar_fields_returns_none():
    assert check_exit(side="buy", stop=95.0, target=110.0, bar={}) is None


def test_unknown_side_returns_none():
    bar = {"open": 100, "high": 105, "low": 95, "close": 100, "volume": 0}
    assert check_exit(side="long", stop=95.0, target=110.0, bar=bar) is None


# ---------------------------------------------------------------------------
# PnL math
# ---------------------------------------------------------------------------

def test_long_winning_trade_pnl():
    pnl = compute_realized_pnl(side="buy", entry_price=100.0, exit_price=110.0,
                                qty=10, fees=5.0)
    # Gross = (110 - 100) × 10 = 100. Net = 100 - 5 = 95.
    assert pnl["gross"] == 100.0
    assert pnl["pnl"]   == 95.0
    assert math.isclose(pnl["pnl_pct"], 95.0 / 1000.0, rel_tol=1e-6)


def test_long_losing_trade_pnl():
    pnl = compute_realized_pnl(side="buy", entry_price=100.0, exit_price=95.0,
                                qty=10, fees=5.0)
    # Gross = -50; net = -55.
    assert pnl["gross"] == -50.0
    assert pnl["pnl"]   == -55.0


def test_short_winning_trade_pnl():
    pnl = compute_realized_pnl(side="sell", entry_price=100.0, exit_price=90.0,
                                qty=10, fees=5.0)
    # Short wins when price drops: gross = (100 - 90) × 10 = 100.
    assert pnl["gross"] == 100.0
    assert pnl["pnl"]   == 95.0


def test_short_losing_trade_pnl():
    pnl = compute_realized_pnl(side="sell", entry_price=100.0, exit_price=110.0,
                                qty=10, fees=5.0)
    assert pnl["gross"] == -100.0


# ---------------------------------------------------------------------------
# R-multiple
# ---------------------------------------------------------------------------

def test_r_multiple_winning_long_at_target():
    # Entry 100, stop 95 (risk=5), exit 110 (reward=10) → R = +2.0
    r = compute_r_multiple(side="buy", entry_price=100.0, exit_price=110.0, stop=95.0)
    assert r == 2.0


def test_r_multiple_losing_long_at_stop():
    # Entry 100, stop 95, exit 95 → R = -1.0
    r = compute_r_multiple(side="buy", entry_price=100.0, exit_price=95.0, stop=95.0)
    assert r == -1.0


def test_r_multiple_without_stop_is_none():
    r = compute_r_multiple(side="buy", entry_price=100.0, exit_price=110.0, stop=None)
    assert r is None


def test_r_multiple_short_winning_at_target():
    # Short entry 100, stop 105 (risk=5), exit 90 (reward=10) → R = +2.0
    r = compute_r_multiple(side="sell", entry_price=100.0, exit_price=90.0, stop=105.0)
    assert r == 2.0


def test_r_multiple_with_invalid_stop_direction_is_none():
    """Long with stop above entry is nonsense; we return None rather than bogus R."""
    r = compute_r_multiple(side="buy", entry_price=100.0, exit_price=110.0, stop=105.0)
    assert r is None


# ---------------------------------------------------------------------------
# build_close_row — schema contract
# ---------------------------------------------------------------------------

def test_build_close_row_carries_full_attribution():
    entry = {
        "id": "abc123", "symbol": "SPY", "side": "buy",
        "qty": 10, "fill_price": 100.0, "stop": 95.0, "target": 110.0,
        "fees": 1.0, "slippage_dollars": 0.5,
    }
    event = ExitEvent(reason="target", exit_price=110.0, bar_high=111.0, bar_low=109.0)
    pnl = {"pnl": 100.0, "pnl_pct": 0.1, "gross": 100.0}
    row = build_close_row(entry=entry, exit_event=event,
                          exit_time="2026-04-19T12:00:00Z",
                          pnl=pnl, r_multiple=2.0)
    assert row["event_type"]      == "close"
    assert row["closes_order_id"] == "abc123"
    assert row["exit_reason"]     == "target"
    assert row["exit_price"]      == 110.0
    assert row["pnl"]             == 100.0
    assert row["r_multiple"]      == 2.0
    assert row["status"]          == "CLOSED"
