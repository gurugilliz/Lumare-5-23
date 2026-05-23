"""
test_eval_harness.py — ``backend.evals.harness.run_eval`` end-to-end.

Mocks the expensive bits (agent invocation, yfinance forward bars) and
verifies:
    * eval rows land in a temp JSONL,
    * action scoring runs for each extracted action,
    * lookahead flags surface from the ContextVar audit list,
    * aggregate roll-up is correct.
"""
from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest


# ---------------------------------------------------------------------------
# Helpers — shared stub data
# ---------------------------------------------------------------------------

def _stub_bars_up_move(n: int = 60) -> list[dict]:
    """60 daily bars with steady uptrend — buy plan with target should hit."""
    out = []
    for i in range(1, n + 1):
        p = 100 + i * 0.5  # +0.5 per day
        out.append({"open": p - 0.2, "high": p + 0.8, "low": p - 0.5,
                    "close": p, "volume": 1_000_000})
    return out


def _stub_bars_flat(n: int = 60) -> list[dict]:
    return [{"open": 100, "high": 101, "low": 99, "close": 100, "volume": 1_000_000}
            for _ in range(n)]


# ---------------------------------------------------------------------------
# run_eval integration — patches agent + forward-bar fetch
# ---------------------------------------------------------------------------

def test_run_eval_happy_path_plan_action_targets_hit(monkeypatch, tmp_path):
    """Agent returns one paper-order action with stop+target; forward bars
    hit target; row is persisted with plan_score outcome='target'."""
    from backend.evals import harness

    # Redirect persistence to a temp file so the test is hermetic.
    monkeypatch.setattr(harness, "_EVALS_PATH", tmp_path / "evals.jsonl")

    # Stub the agent — return a single paper-order action with stop+target.
    async def fake_run_agent_with_tools(**kwargs):
        return {
            "response":      "BUY SPY — reclaim above VAL, target POC.",
            "tool_trace":    [{"name": "place_paper_order", "input":
                               {"symbol": "SPY", "side": "buy", "qty": 10,
                                "entry_price": 100.0, "stop": 95.0, "target": 120.0,
                                "rationale": "below VAL"}}],
            "iterations":    2,
            "actions_taken": [{
                "type": "paper_order", "symbol": "SPY", "side": "buy",
                "qty": 10, "entry_price": 100.0, "stop": 95.0, "target": 120.0,
                "rationale": "below VAL",
                "summary": "paper fill @ $100.04",
            }],
        }

    # Patch the symbol inside backend.api.app since harness imports it lazily.
    import backend.api.app as app_mod
    monkeypatch.setattr(app_mod, "_run_agent_with_tools", fake_run_agent_with_tools)

    # Stub the forward-bar fetch so we don't hit yfinance.
    monkeypatch.setattr(harness, "_fetch_forward_bars_yf",
                        lambda symbol, as_of, horizon_days=60: _stub_bars_up_move(60))

    row = asyncio.run(harness.run_eval(
        agent_id="value-trader",
        message="Find a SPY long that respects value",
        as_of_date="2026-01-01T00:00:00Z",
        horizon_days=60,
    ))

    # Eval record shape
    assert row["agent_id"] == "value-trader"
    assert row["as_of_date"].startswith("2026-01-01")
    assert row["iterations"] == 2
    assert len(row["actions"]) == 1

    act = row["actions"][0]
    assert act["symbol"] == "SPY"
    assert act["score"]["kind"] == "plan"
    assert act["score"]["plan_score"]["outcome"] == "target"
    assert act["score"]["plan_score"]["r_multiple"] == 4.0  # (120-100)/(100-95)

    # Aggregate
    assert row["aggregate"]["n"] == 1
    assert row["aggregate"]["n_targets"] == 1
    assert row["aggregate"]["hit_rate"] == 1.0

    # Persistence — the JSONL file exists and is one line.
    contents = (tmp_path / "evals.jsonl").read_text(encoding="utf-8").strip()
    assert contents, "eval row should have been persisted"
    persisted = json.loads(contents)
    assert persisted["eval_id"] == row["eval_id"]


def test_run_eval_no_actions_yields_empty_aggregate(monkeypatch, tmp_path):
    from backend.evals import harness
    monkeypatch.setattr(harness, "_EVALS_PATH", tmp_path / "evals.jsonl")

    async def fake_run_agent_with_tools(**kwargs):
        return {"response": "I'd watch this one.", "tool_trace": [],
                "iterations": 1, "actions_taken": []}

    import backend.api.app as app_mod
    monkeypatch.setattr(app_mod, "_run_agent_with_tools", fake_run_agent_with_tools)

    row = asyncio.run(harness.run_eval(
        agent_id="portfolio-analyst",
        message="thoughts?",
        as_of_date="2026-01-01T00:00:00Z",
    ))
    assert row["actions"] == []
    assert row["aggregate"]["n"] == 0
    assert row["aggregate"]["hit_rate"] is None


def test_run_eval_lookahead_audit_populates(monkeypatch, tmp_path):
    """If a tool calls note_tool_lookahead during the run, the flag
    surfaces on the persisted eval row."""
    from backend.evals import harness
    from backend.evals import context as eval_ctx

    monkeypatch.setattr(harness, "_EVALS_PATH", tmp_path / "evals.jsonl")

    async def fake_run_agent_with_tools(**kwargs):
        # Simulate a tool that failed to clip to as-of.
        eval_ctx.note_tool_lookahead("run_scanner")
        eval_ctx.note_tool_lookahead("get_fibonacci")
        return {"response": "done", "tool_trace": [], "iterations": 1,
                "actions_taken": []}

    import backend.api.app as app_mod
    monkeypatch.setattr(app_mod, "_run_agent_with_tools", fake_run_agent_with_tools)

    row = asyncio.run(harness.run_eval(
        agent_id="value-trader", message="test",
        as_of_date="2026-01-01T00:00:00Z",
    ))
    assert "run_scanner" in row["lookahead_flags"]
    assert "get_fibonacci" in row["lookahead_flags"]


def test_run_eval_action_without_stop_scores_as_return(monkeypatch, tmp_path):
    from backend.evals import harness
    monkeypatch.setattr(harness, "_EVALS_PATH", tmp_path / "evals.jsonl")

    async def fake_run_agent_with_tools(**kwargs):
        return {
            "response": "watchlist-style",
            "tool_trace": [],
            "iterations": 1,
            "actions_taken": [{
                "type": "paper_order", "symbol": "NVDA", "side": "buy",
                "qty": 1, "entry_price": 100.0,    # no stop, no target
                "rationale": "momentum",
            }],
        }
    import backend.api.app as app_mod
    monkeypatch.setattr(app_mod, "_run_agent_with_tools", fake_run_agent_with_tools)
    monkeypatch.setattr(harness, "_fetch_forward_bars_yf",
                        lambda symbol, as_of, horizon_days=60: _stub_bars_up_move(60))

    row = asyncio.run(harness.run_eval(
        agent_id="value-trader", message="test",
        as_of_date="2026-01-01T00:00:00Z",
    ))
    act = row["actions"][0]
    assert act["score"]["kind"] == "return"
    assert 5 in act["score"]["return_score"]["windows"]
    assert act["score"]["return_score"]["windows"][5] > 0    # up-trend = positive return


def test_run_eval_no_forward_bars_skips_scoring(monkeypatch, tmp_path):
    from backend.evals import harness
    monkeypatch.setattr(harness, "_EVALS_PATH", tmp_path / "evals.jsonl")

    async def fake_run_agent_with_tools(**kwargs):
        return {"response": "x", "tool_trace": [], "iterations": 1,
                "actions_taken": [{"type": "paper_order", "symbol": "ZZZZ",
                                   "side": "buy", "qty": 1,
                                   "entry_price": 100.0, "stop": 95.0, "target": 110.0}]}
    import backend.api.app as app_mod
    monkeypatch.setattr(app_mod, "_run_agent_with_tools", fake_run_agent_with_tools)
    monkeypatch.setattr(harness, "_fetch_forward_bars_yf",
                        lambda *a, **kw: [])

    row = asyncio.run(harness.run_eval(
        agent_id="value-trader", message="test",
        as_of_date="2026-01-01T00:00:00Z",
    ))
    act = row["actions"][0]
    assert act["score"]["skipped"] is True


# ---------------------------------------------------------------------------
# load_evals — filter + ordering
# ---------------------------------------------------------------------------

def test_load_evals_newest_first_filters_by_agent(monkeypatch, tmp_path):
    from backend.evals import harness
    path = tmp_path / "evals.jsonl"
    monkeypatch.setattr(harness, "_EVALS_PATH", path)

    rows = [
        {"eval_id": "a", "agent_id": "x", "created_at": "2026-01-01T00:00:00Z"},
        {"eval_id": "b", "agent_id": "y", "created_at": "2026-01-02T00:00:00Z"},
        {"eval_id": "c", "agent_id": "x", "created_at": "2026-01-03T00:00:00Z"},
    ]
    path.write_text("\n".join(json.dumps(r) for r in rows), encoding="utf-8")

    all_rows = harness.load_evals(limit=10)
    assert [r["eval_id"] for r in all_rows] == ["c", "b", "a"]

    only_x = harness.load_evals(limit=10, agent_id="x")
    assert [r["eval_id"] for r in only_x] == ["c", "a"]


# ---------------------------------------------------------------------------
# Eval context — the as_of ContextVar
# ---------------------------------------------------------------------------

def test_eval_context_set_and_reset():
    from backend.evals.context import eval_as_of, set_eval_as_of
    assert eval_as_of() is None
    with set_eval_as_of("2025-06-15T00:00:00Z"):
        d = eval_as_of()
        assert d is not None
        assert d.year == 2025 and d.month == 6 and d.day == 15
    assert eval_as_of() is None    # reset after exit


def test_note_tool_lookahead_outside_eval_is_noop():
    from backend.evals.context import note_tool_lookahead
    # Should not raise even though no eval is active.
    note_tool_lookahead("some_tool")


def test_note_tool_lookahead_accumulates_within_scope():
    from backend.evals.context import note_tool_lookahead, set_eval_as_of
    with set_eval_as_of("2025-06-15T00:00:00Z") as audit:
        note_tool_lookahead("a")
        note_tool_lookahead("b")
        note_tool_lookahead("a")   # dupes allowed — tells us call count
        assert audit == ["a", "b", "a"]
