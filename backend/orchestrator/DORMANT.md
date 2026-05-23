# orchestrator/ — DORMANT

This package describes a **bus/agent** orchestration design for Lumare:
`spine.py` + `router.py` + `bus.py` + `agents/` (data, signal, risk, execution,
macro, replay).

**It is not wired into the running system.** The live trading path uses the
direct, in-process engines:

```
backend/main.py::LumareEngine
  ├── backend/core/regime_engine.py      RegimeClassifier
  ├── backend/core/scoring_engine.py     ScoringEngine
  ├── backend/core/risk_engine.py        RiskEngine
  ├── backend/core/portfolio_engine.py   PortfolioEngine
  ├── backend/core/equity_governor.py    EquityGovernor
  └── backend/live/runner.py             LiveRunner  ← scanner loop
        or
      backend/backtest/replay_engine.py  ReplayEngine
```

## Why it's here

This was an exploratory refactor to split the monolith into independently
deployable agents (think: one process per concern, message-passing between
them via the bus). It encodes sound architecture but hasn't been brought in
line with the current core API surface.

## Why it's not live

- `backend.core.*` has evolved since these agents were sketched — constructor
  signatures, method names, and return shapes have all shifted.
- No code outside `backend/orchestrator/` imports from it (verified by repo
  grep on 2026-04-19).
- No FastAPI routes proxy through it.

## To revive

Before putting any code here in production:

1. **Diff current core APIs.** Walk each `agents/*.py` and reconcile:
   - `RegimeClassifier` now takes `confirmation_bars: int` positionally.
   - `ScoringEngine.compute_score()` returns `SignalScore` with specific
     fields — check your consumers match.
   - `RiskEngine.check_trade()` signature.
2. **Bus schema.** `bus.py` defines message envelopes; make sure they still
   round-trip the current `SignalScore` / `PortfolioSummary` shapes.
3. **Lifecycle.** Decide whether agents share engine singletons (cheap) or
   own their own instances (isolated but heavier).
4. **Opt-in flag.** Wire a settings flag (`orchestrator_enabled: bool`) so
   the old path stays default until the new one is proven.

## Phase 4.6 closure note

Marked dormant — not deleted, not extended — per docs/ROADMAP.md §4.6.6.
Leaving this code intact is cheap; deleting it would require re-deriving
the architecture later.
