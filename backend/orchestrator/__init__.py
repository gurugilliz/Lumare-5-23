"""
Lumare orchestrator package — DORMANT.

Status (as of 2026-04-19 / Phase 4.6 closure):
    This package is a parallel architecture for a bus/agent-based orchestrator
    (spine, router, bus, agents/*). It is **not wired into the running system**.
    A repo-wide grep confirms no imports from `backend.orchestrator` exist
    outside the orchestrator package itself — only internal cross-imports.

    The live trading path today goes through:
        backend.main.LumareEngine  →  backend.live.runner  |  backend.backtest.replay_engine

    Keep this package around because:
      1. It's self-contained (won't break anything by sitting here).
      2. It encodes a clean multi-agent design we may adopt in Phase 6+ when
         we split signal generation, execution, and risk into separate
         processes (for isolation + backpressure).

    Before using any of this code again:
      - Audit each `agents/*.py` against the current `backend/core/*` APIs
        (regime, scoring, risk, portfolio engines have evolved).
      - Confirm `bus.py` message schema matches the current SignalScore /
        PortfolioSummary shapes.
      - Decide whether to inherit from the current engine singletons or run
        fresh instances per-agent.

See docs/ROADMAP.md §4.6.6 for the formal dormant-marker rationale.
"""
