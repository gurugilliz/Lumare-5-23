"""
test_eval_scoring.py — contract tests for the agent-eval scoring functions.

These are pure math tests — no bars fetched, no agent invoked. If these
break, every eval report lies.
"""
from __future__ import annotations

import math

import pytest

from backend.evals.scoring import (
    PlanScore,
    ReturnScore,
    aggregate_plan_scores,
    score_plan,
    score_returns,
)


def bar(o: float, h: float, l: float, c: float) -> dict:
    return {"open": o, "high": h, "low": l, "close": c, "volume": 1_000_000}


# ---------------------------------------------------------------------------
# score_plan — long side
# ---------------------------------------------------------------------------

def test_plan_long_target_hit_on_bar_3():
    bars = [bar(100, 101, 99, 100.5),
            bar(100, 103, 100, 102),
            bar(102, 111, 101, 110)]  # target hit here
    s = score_plan(side="buy", entry_price=100, stop=95, target=110, forward_bars=bars)
    assert s.outcome == "target"
    assert s.exit_price == 110
    assert s.hold_bars == 3
    assert s.r_multiple == 2.0


def test_plan_long_stop_hit_first():
    bars = [bar(100, 101, 94, 95),  # stop hit
            bar(95, 110, 95, 110)]
    s = score_plan(side="buy", entry_price=100, stop=95, target=110, forward_bars=bars)
    assert s.outcome == "stop"
    assert s.hold_bars == 1
    assert s.r_multiple == -1.0
    assert s.pnl < 0


def test_plan_long_timeout_closes_at_last_close():
    bars = [bar(100, 102, 99, 101) for _ in range(10)]
    s = score_plan(side="buy", entry_price=100, stop=90, target=120,
                   forward_bars=bars, max_bars=10)
    assert s.outcome == "timeout"
    assert s.exit_price == 101
    assert s.hold_bars == 10


def test_plan_long_target_and_stop_same_bar_stop_wins():
    """Same whipsaw convention as position_monitor — conservative."""
    bars = [bar(100, 111, 94, 100)]
    s = score_plan(side="buy", entry_price=100, stop=95, target=110, forward_bars=bars)
    assert s.outcome == "stop"


# ---------------------------------------------------------------------------
# score_plan — short side
# ---------------------------------------------------------------------------

def test_plan_short_target_hit():
    # Short entry 100, target 90 (below), stop 105 (above).
    bars = [bar(100, 101, 99, 100),
            bar(99, 100, 89, 90)]  # target (90) hit
    s = score_plan(side="sell", entry_price=100, stop=105, target=90, forward_bars=bars)
    assert s.outcome == "target"
    assert s.exit_price == 90
    assert s.r_multiple == 2.0


def test_plan_short_stop_hit():
    bars = [bar(100, 106, 99, 105)]   # high touched stop 105
    s = score_plan(side="sell", entry_price=100, stop=105, target=90, forward_bars=bars)
    assert s.outcome == "stop"
    assert s.r_multiple == -1.0


# ---------------------------------------------------------------------------
# score_plan — degenerate
# ---------------------------------------------------------------------------

def test_plan_empty_bars_invalid():
    s = score_plan(side="buy", entry_price=100, stop=95, target=110, forward_bars=[])
    assert s.outcome == "invalid"


def test_plan_no_stop_no_target_invalid():
    bars = [bar(100, 101, 99, 100)]
    s = score_plan(side="buy", entry_price=100, stop=None, target=None, forward_bars=bars)
    assert s.outcome == "invalid"
    assert "stop or target" in (s.note or "")


def test_plan_only_stop_set():
    bars = [bar(100, 101, 94, 95)]
    s = score_plan(side="buy", entry_price=100, stop=95, target=None, forward_bars=bars)
    assert s.outcome == "stop"


def test_plan_only_target_set_no_r_multiple():
    bars = [bar(100, 111, 99, 110)]
    s = score_plan(side="buy", entry_price=100, stop=None, target=110, forward_bars=bars)
    assert s.outcome == "target"
    assert s.r_multiple is None   # no stop → no R


def test_plan_max_bars_respected():
    # 100 bars of neutral; max_bars=5 should cap walking at 5.
    bars = [bar(100, 101, 99, 100) for _ in range(100)]
    s = score_plan(side="buy", entry_price=100, stop=90, target=120,
                   forward_bars=bars, max_bars=5)
    assert s.hold_bars == 5
    assert s.outcome == "timeout"


# ---------------------------------------------------------------------------
# score_returns — long + short
# ---------------------------------------------------------------------------

def test_returns_long_positive_move_positive_score():
    bars = [bar(100, 101, 99, 100 + i) for i in range(1, 61)]  # +1 per bar
    r = score_returns(side="buy", entry_price=100, forward_bars=bars,
                      windows=(5, 20, 60))
    # Close at bar 5 = 105, return = 5%.
    assert math.isclose(r.windows[5],  0.05, rel_tol=1e-6)
    assert math.isclose(r.windows[20], 0.20, rel_tol=1e-6)
    assert math.isclose(r.windows[60], 0.60, rel_tol=1e-6)
    assert r.max_favorable > 0


def test_returns_short_drops_score_positive():
    # Price drops from 100 → 40 over 60 bars.
    bars = [bar(100, 101, 99, 100 - i) for i in range(1, 61)]
    r = score_returns(side="sell", entry_price=100, forward_bars=bars,
                      windows=(5, 20, 60))
    # Short sees the drop as a win: (100 - 60)/100 = 0.40 at window 60? Actually
    # close at bar 60 is 100 - 60 = 40, so return = (100 - 40)/100 = 0.60.
    assert r.windows[60] > 0
    assert r.max_favorable > 0


def test_returns_windows_past_horizon_omitted():
    """If we only have 10 bars, windows like 60 should be dropped silently."""
    bars = [bar(100, 101, 99, 100) for _ in range(10)]
    r = score_returns(side="buy", entry_price=100, forward_bars=bars,
                      windows=(5, 20, 60))
    assert 5 in r.windows
    assert 20 not in r.windows
    assert 60 not in r.windows


def test_returns_invalid_inputs():
    r = score_returns(side="buy", entry_price=0, forward_bars=[])
    assert r.note is not None


# ---------------------------------------------------------------------------
# aggregate_plan_scores
# ---------------------------------------------------------------------------

def test_aggregate_empty():
    a = aggregate_plan_scores([])
    assert a["n"] == 0
    assert a["hit_rate"] is None
    assert a["avg_r"] is None


def test_aggregate_mixed_outcomes():
    scores = [
        PlanScore("target", 100, 110, 3, 10.0, 0.10, 2.0, None),
        PlanScore("target", 100, 110, 5, 10.0, 0.10, 2.0, None),
        PlanScore("stop",   100,  95, 1, -5.0, -0.05, -1.0, None),
        PlanScore("timeout",100, 102, 60, 2.0, 0.02, 0.4, None),
    ]
    a = aggregate_plan_scores(scores)
    assert a["n"] == 4
    assert a["n_targets"]  == 2
    assert a["n_stops"]    == 1
    assert a["n_timeouts"] == 1
    # hit_rate = 2 / (2 + 1) = 0.6667
    assert math.isclose(a["hit_rate"], 2/3, rel_tol=1e-3)
    # avg_r = (2 + 2 - 1 + 0.4) / 4 = 0.85
    assert math.isclose(a["avg_r"], 0.85, rel_tol=1e-3)


def test_aggregate_all_invalid_hit_rate_none():
    scores = [PlanScore("invalid", 0, 0, 0, 0, 0, None, "bad") for _ in range(3)]
    a = aggregate_plan_scores(scores)
    assert a["n_invalid"] == 3
    assert a["hit_rate"] is None
    assert a["avg_r"] is None
