"""
eval context — an ``as_of_date`` scoping primitive.

When an agent is run inside an eval, any tool that pulls market data
must not see past ``as_of_date`` — otherwise the agent is cheating with
lookahead information and the eval is fraudulent.

This module exposes a ``ContextVar`` that tools consult to clip their
range. Tools that don't yet respect it register to
``LOOKAHEAD_AUDIT`` so the eval result can flag them.

Usage
-----
From a tool (data access side)::

    from backend.evals.context import eval_as_of, note_tool_lookahead
    as_of = eval_as_of()
    if as_of is not None:
        # clip the end of the data range to as_of
        end = min(end or as_of, as_of)
    else:
        note_tool_lookahead("unknown_call_site")  # optional

From the harness::

    with set_eval_as_of("2025-10-01T00:00:00Z"):
        result = await _run_agent_with_tools(...)
    flagged = consume_lookahead_audit()   # list[str] of tool names that
                                          # fetched data without clipping
"""
from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
from typing import Iterator, Optional


# The active as-of date for an eval run. ``None`` outside of evals (i.e.
# normal agent usage — tools use live data like they always have).
_eval_as_of: ContextVar[Optional[datetime]] = ContextVar(
    "_eval_as_of", default=None
)

# Tool names that fetched data during an eval without respecting as_of.
# Populated by `note_tool_lookahead`. Consumed once per eval run.
_lookahead_audit: ContextVar[Optional[list[str]]] = ContextVar(
    "_lookahead_audit", default=None
)


def eval_as_of() -> Optional[datetime]:
    """Return the current eval's as-of datetime, or None if not in an eval."""
    return _eval_as_of.get()


def note_tool_lookahead(tool_name: str) -> None:
    """
    Flag a tool call that happened during eval mode without clipping to
    the as-of date. Accumulated; surfaced on the eval result so we can
    prioritize which tools to harden first.
    """
    if _eval_as_of.get() is None:
        return
    audit = _lookahead_audit.get()
    if audit is None:
        return
    audit.append(tool_name)


@contextmanager
def set_eval_as_of(as_of: str | datetime) -> Iterator[list[str]]:
    """
    Scope a block of code to a specific as-of date. Yields a list that
    will be populated with any tool-name flags for lookahead violations.

    The list is mutable and lives for the duration of the context. Copy
    it before exiting the block if you want to outlive the scope.
    """
    if isinstance(as_of, str):
        as_of_dt = _parse_iso(as_of)
    else:
        as_of_dt = as_of if as_of.tzinfo else as_of.replace(tzinfo=timezone.utc)

    audit: list[str] = []
    t1 = _eval_as_of.set(as_of_dt)
    t2 = _lookahead_audit.set(audit)
    try:
        yield audit
    finally:
        _eval_as_of.reset(t1)
        _lookahead_audit.reset(t2)


def _parse_iso(s: str) -> datetime:
    """Accept ISO-8601 with or without a trailing ``Z``; always return aware UTC."""
    s = s.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt
