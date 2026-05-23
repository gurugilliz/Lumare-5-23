"""
recommendations.py — Portfolio-copilot recommendations queue (Phase 5).

Append-only JSONL store at `data/agent_recommendations.jsonl`. Each entry
captures what an agent suggested — rebalance changes, watchlist adds,
journal entries, etc. — without executing anything. The user reviews
pending recommendations in the UI and chooses to accept or dismiss.

Accepted / dismissed recommendations stay in the file (for audit) with a
`resolved_at` + `resolved_by` stamp rather than being deleted. Status is
derived from presence of those fields.
"""
from __future__ import annotations

import json
import os
import uuid
from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal, Optional


RECS_PATH = Path("data/agent_recommendations.jsonl")


RecommendationType = Literal[
    "rebalance",           # proposed portfolio-level trim/add changes
    "watchlist_add",       # suggest adding a symbol to the watchlist
    "journal_entry",       # a piece of analysis worth persisting
    "alert",               # set an alert on a price / condition (future)
    "generic",             # free-form suggestion
]

Status = Literal["pending", "accepted", "dismissed"]


# ---------------------------------------------------------------------------
# Low-level IO (append + full scan — the file is small in practice)
# ---------------------------------------------------------------------------

def _ensure_parent() -> None:
    RECS_PATH.parent.mkdir(parents=True, exist_ok=True)


def _read_all() -> list[dict[str, Any]]:
    if not RECS_PATH.exists():
        return []
    out: list[dict[str, Any]] = []
    try:
        with RECS_PATH.open("r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    out.append(json.loads(line))
                except json.JSONDecodeError:
                    # Skip a single corrupted row rather than crash the whole endpoint.
                    continue
    except OSError:
        return []
    return out


def _rewrite_all(rows: list[dict[str, Any]]) -> None:
    """Atomic-ish full rewrite — only used on accept/dismiss mutation."""
    _ensure_parent()
    tmp = RECS_PATH.with_suffix(".jsonl.tmp")
    with tmp.open("w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, default=str) + "\n")
    os.replace(tmp, RECS_PATH)


def _append(row: dict[str, Any]) -> None:
    _ensure_parent()
    with RECS_PATH.open("a", encoding="utf-8") as f:
        f.write(json.dumps(row, default=str) + "\n")


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def create_recommendation(
    *,
    type: RecommendationType,
    agent_id: str,
    title: str,
    rationale: str,
    payload: Optional[dict[str, Any]] = None,
    source: str = "agent",
) -> dict[str, Any]:
    """
    Create a new pending recommendation.

    `title`    — short (<=80 chars) headline surfaced in the UI
    `rationale`— one-paragraph WHY that the user sees before accept/dismiss
    `payload`  — type-specific structured data (e.g. rebalance changes)
    `source`   — "agent" | "orchestrator" | "schedule:<schedule_id>" | "manual"
    """
    row = {
        "id":          f"rec-{uuid.uuid4().hex[:10]}",
        "type":        type,
        "agent_id":    agent_id,
        "title":       title[:120],
        "rationale":   rationale[:2000],
        "payload":     payload or {},
        "source":      source,
        "created_at":  datetime.now(timezone.utc).isoformat(),
        "status":      "pending",
        "resolved_at": None,
        "resolved_by": None,
    }
    _append(row)
    return row


def list_recommendations(
    *,
    status: Optional[Status] = None,
    limit: int = 100,
) -> list[dict[str, Any]]:
    """Return recommendations, newest first. Optionally filter by status."""
    rows = _read_all()
    rows.sort(key=lambda r: r.get("created_at", ""), reverse=True)
    if status:
        rows = [r for r in rows if _status_of(r) == status]
    return rows[:limit]


def resolve_recommendation(
    rec_id: str, *, action: Literal["accept", "dismiss"], resolver: str = "user",
) -> Optional[dict[str, Any]]:
    """
    Mark a recommendation accepted or dismissed. Rewrites the file.
    Returns the updated row, or None if not found / already resolved.
    """
    rows = _read_all()
    target = None
    for row in rows:
        if row.get("id") == rec_id:
            if _status_of(row) != "pending":
                return None
            row["status"]      = "accepted" if action == "accept" else "dismissed"
            row["resolved_at"] = datetime.now(timezone.utc).isoformat()
            row["resolved_by"] = resolver
            target = row
            break
    if target is None:
        return None
    _rewrite_all(rows)
    return target


def get_recommendation(rec_id: str) -> Optional[dict[str, Any]]:
    for row in _read_all():
        if row.get("id") == rec_id:
            return row
    return None


def stats() -> dict[str, int]:
    """Counts by status — useful for header badges on the UI."""
    counts = {"pending": 0, "accepted": 0, "dismissed": 0, "total": 0}
    for row in _read_all():
        s = _status_of(row)
        counts[s] = counts.get(s, 0) + 1
        counts["total"] += 1
    return counts


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _status_of(row: dict[str, Any]) -> Status:
    s = row.get("status")
    if s in ("pending", "accepted", "dismissed"):
        return s     # type: ignore[return-value]
    # Back-compat inference: presence of resolved_at implies resolved.
    return "pending" if not row.get("resolved_at") else "accepted"
