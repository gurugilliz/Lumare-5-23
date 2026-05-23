"""
harness.py — Run an agent against a historical as-of date, score its calls.

The flow::

    1. Activate eval mode (sets ``_eval_as_of`` ContextVar).
    2. Call ``_run_agent_with_tools()`` with the eval prompt + frozen
       portfolio context.
    3. Extract actionable calls (paper orders) from the tool trace.
    4. For each action, fetch the N forward bars AFTER as_of and call
       ``score_plan`` / ``score_returns`` on it.
    5. Persist the full eval record to ``data/agent_evals.jsonl``.
    6. Return a summary.

Scope bounds — what this harness does NOT do yet
-------------------------------------------------
    * It does not currently restrict agent tool use beyond ``get_candles``.
      Tools like ``run_scanner`` may still see present-day data — the
      lookahead-audit list on the eval result tells you which tool calls
      during the run didn't clip to ``as_of``.
    * It relies on ``_run_agent_with_tools`` importing from
      ``backend.api.app`` at call time. That's a circular-ish dep, so we
      import inside the function.
"""
from __future__ import annotations

import asyncio
import json
import os
import time
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

from loguru import logger

from backend.evals.context import set_eval_as_of
from backend.evals.scoring import (
    PlanScore,
    ReturnScore,
    aggregate_plan_scores,
    score_plan,
    score_returns,
)


# ---------------------------------------------------------------------------
# Persistence
# ---------------------------------------------------------------------------

_EVALS_PATH = Path("data/agent_evals.jsonl")


def _ensure_parent() -> None:
    _EVALS_PATH.parent.mkdir(parents=True, exist_ok=True)


def _append_eval(row: dict[str, Any]) -> None:
    _ensure_parent()
    with _EVALS_PATH.open("a", encoding="utf-8") as f:
        f.write(json.dumps(row, default=str) + "\n")


def load_evals(limit: int = 100, agent_id: Optional[str] = None) -> list[dict[str, Any]]:
    """Return recent eval records, newest first, optionally filtered by agent."""
    if not _EVALS_PATH.exists():
        return []
    rows: list[dict[str, Any]] = []
    with _EVALS_PATH.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    if agent_id:
        rows = [r for r in rows if r.get("agent_id") == agent_id]
    rows.sort(key=lambda r: r.get("created_at", ""), reverse=True)
    return rows[:limit]


# ---------------------------------------------------------------------------
# Forward-bar fetch
# ---------------------------------------------------------------------------

def _fetch_forward_bars_yf(
    symbol: str, as_of: datetime, horizon_days: int = 60,
) -> list[dict[str, Any]]:
    """
    Pull daily bars from ``as_of`` (exclusive) through ``as_of + horizon_days``.

    The eval's ``as_of`` is the instant the agent "saw" the market. Forward
    bars must start STRICTLY AFTER — otherwise we're scoring the decision
    against the data the agent already had.
    """
    try:
        import yfinance as _yfmod
        from backend.api.app import _yf
    except Exception as exc:
        logger.warning("eval.fetch_forward_bars: import failed: %s", exc)
        return []

    start = as_of + timedelta(days=1)
    end   = as_of + timedelta(days=horizon_days + 5)   # small pad for weekends
    try:
        df = _yfmod.Ticker(_yf(symbol)).history(
            start=start.strftime("%Y-%m-%d"),
            end=end.strftime("%Y-%m-%d"),
            interval="1d",
            auto_adjust=True,
        )
    except Exception as exc:
        logger.warning("eval: forward-bar fetch failed for %s: %s", symbol, exc)
        return []
    if df is None or df.empty:
        return []
    bars: list[dict[str, Any]] = []
    for _, row in df.iterrows():
        bars.append({
            "open":   float(row["Open"]),
            "high":   float(row["High"]),
            "low":    float(row["Low"]),
            "close":  float(row["Close"]),
            "volume": float(row.get("Volume") or 0.0),
        })
    return bars[:horizon_days]


# ---------------------------------------------------------------------------
# Action scoring dispatch
# ---------------------------------------------------------------------------

def _score_one_action(
    action: dict[str, Any], as_of: datetime, horizon_days: int = 60,
) -> dict[str, Any]:
    """
    Score a single action dict (as emitted by _extract_actions_taken).

    Actions currently come out of the paper-order extractor only; they have
    ``symbol``, ``side``, ``qty``. If the original tool call also carried
    ``stop`` / ``target`` / ``entry_price`` we use them to score a full
    plan; otherwise we fall back to forward returns.
    """
    symbol = str(action.get("symbol") or "").upper().strip()
    side   = str(action.get("side")   or "buy").lower().strip()
    if not symbol:
        return {"skipped": True, "reason": "no symbol"}

    bars = _fetch_forward_bars_yf(symbol, as_of, horizon_days=horizon_days)
    if not bars:
        return {"skipped": True, "reason": "no forward bars"}

    # Entry reference — prefer the explicit entry price the agent specified,
    # else the first forward bar's open (what a market order would have hit).
    entry_price: Optional[float] = (
        action.get("entry_price") or action.get("entry")
    )
    if entry_price is None:
        entry_price = float(bars[0].get("open") or 0.0)
    try:
        entry_price = float(entry_price)
    except (TypeError, ValueError):
        entry_price = 0.0

    stop   = action.get("stop")
    target = action.get("target")
    has_plan = stop is not None or target is not None

    out: dict[str, Any] = {
        "symbol":       symbol,
        "side":         side,
        "entry_price":  entry_price,
        "stop":         stop,
        "target":       target,
        "horizon_days": horizon_days,
    }

    if has_plan:
        ps = score_plan(
            side=side, entry_price=entry_price,
            stop=float(stop) if stop is not None else None,
            target=float(target) if target is not None else None,
            forward_bars=bars, qty=float(action.get("qty") or 1.0),
            max_bars=horizon_days,
        )
        out["kind"]       = "plan"
        out["plan_score"] = asdict(ps)
    else:
        rs = score_returns(
            side=side, entry_price=entry_price, forward_bars=bars,
            windows=(5, 20, 60),
        )
        out["kind"]         = "return"
        out["return_score"] = {
            "entry_price":   rs.entry_price,
            "windows":       rs.windows,
            "max_favorable": rs.max_favorable,
            "max_adverse":   rs.max_adverse,
            "note":          rs.note,
        }
    return out


# ---------------------------------------------------------------------------
# Top-level runner
# ---------------------------------------------------------------------------

async def run_eval(
    *,
    agent_id:          str,
    message:           str,
    as_of_date:        str,                    # ISO-8601
    portfolio_context: str = "",
    horizon_days:      int = 60,
    max_iterations:    int = 6,
) -> dict[str, Any]:
    """
    Run an agent inside eval mode, score every actionable call it makes,
    persist the result to ``data/agent_evals.jsonl``, and return a summary.
    """
    # Imported lazily — backend.api.app is the big module, don't force it at
    # import time in case a caller just wants scoring.
    from backend.api.app import _run_agent_with_tools

    eval_id   = f"eval-{uuid.uuid4().hex[:10]}"
    started   = time.perf_counter()
    started_at = datetime.now(timezone.utc).isoformat()

    with set_eval_as_of(as_of_date) as lookahead_audit:
        try:
            agent_result = await _run_agent_with_tools(
                agent_id=agent_id,
                message=message,
                portfolio_context=portfolio_context,
                history=[],
                allow_delegation=False,
                max_iterations=max_iterations,
            )
        except Exception as exc:
            logger.exception("eval: agent run failed: %s", exc)
            agent_result = {
                "response": f"[agent error] {exc}",
                "tool_trace": [],
                "iterations": 0,
                "actions_taken": [],
            }
        # Snapshot while the context is still active — `lookahead_audit` is
        # mutated by tools during the run.
        flagged_tools = list(lookahead_audit)

    elapsed_ms = round((time.perf_counter() - started) * 1000, 1)
    actions    = agent_result.get("actions_taken", []) or []

    # Parse as_of → datetime for the scorer
    as_of_dt = _parse_iso(as_of_date)

    scored: list[dict[str, Any]] = []
    plan_scores_only: list[PlanScore] = []
    for act in actions:
        s = _score_one_action(act, as_of_dt, horizon_days=horizon_days)
        scored.append({**act, "score": s})
        if s.get("kind") == "plan" and "plan_score" in s:
            ps_dict = s["plan_score"]
            plan_scores_only.append(PlanScore(
                outcome     = ps_dict["outcome"],
                entry_price = ps_dict["entry_price"],
                exit_price  = ps_dict["exit_price"],
                hold_bars   = ps_dict["hold_bars"],
                pnl         = ps_dict["pnl"],
                pnl_pct     = ps_dict["pnl_pct"],
                r_multiple  = ps_dict.get("r_multiple"),
                note        = ps_dict.get("note"),
            ))

    aggregate = aggregate_plan_scores(plan_scores_only)

    row: dict[str, Any] = {
        "eval_id":            eval_id,
        "agent_id":           agent_id,
        "as_of_date":         as_of_date,
        "message":            message,
        "horizon_days":       horizon_days,
        "created_at":         started_at,
        "elapsed_ms":         elapsed_ms,
        "response":           agent_result.get("response", "")[:4000],
        "iterations":         agent_result.get("iterations"),
        "tool_calls_count":   len(agent_result.get("tool_trace") or []),
        "lookahead_flags":    flagged_tools,          # tools that didn't clip
        "actions":            scored,
        "aggregate":          aggregate,
    }
    _append_eval(row)
    logger.info(
        "[EVAL] %s %s as_of=%s actions=%d hit_rate=%s avg_R=%s elapsed=%sms",
        agent_id, eval_id, as_of_date, len(scored),
        aggregate.get("hit_rate"), aggregate.get("avg_r"), elapsed_ms,
    )
    return row


def _parse_iso(s: str) -> datetime:
    s = s.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt
