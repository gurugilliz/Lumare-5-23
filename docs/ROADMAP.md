# LUMARE — Roadmap

**Status**: this document supersedes `docs/cocreator-handoff.md` (archived at `docs/archive/cocreator-handoff-2026-04.md`) as the single source of truth for phase scope and completion.

**Last updated**: 2026-04-18
**Current phase**: 4.6 (closure in progress)

Every claim below cites the actual on-disk file or artifact. If it isn't cited, it isn't real.

---

## Phases 0 – 4.5 (shipped)

One-liner each. These are considered closed; regressions against them are blockers for later phases but we are not re-opening their scopes.

- **Phase 0 — Frontend foundation.** Next.js 14 App Router + Tailwind + Zustand + responsive layout. 31 page directories in [`frontend/app/`](../frontend/app/). Deployment to Vercel and `lumare.app` domain remain open (see Phase 5+ scaffolds).
- **Phase 1 — Data infrastructure.** Ingestion modules in [`backend/data/`](../backend/data/): `aggregator.py`, `equities_feed.py`, `crypto_feed.py`, `macro_feed.py`, `congressional_feed.py`, `insider_feed.py`, `options_flow_feed.py`, `float_feed.py`. yfinance paths work without keys; Polygon / Unusual Whales / Quiver / FRED paths degrade to mock when env vars are empty.
- **Phase 2 — Intelligence layer.** `/intel` frontend page + `/api/scoring/compute/{symbol}` + `/api/intel/chat` in [`backend/api/app.py`](../backend/api/app.py). AI narrative path exists behind `ANTHROPIC_API_KEY`.
- **Phase 3 — Crypto engine core.** Engines present in [`backend/core/`](../backend/core/): `regime_engine.py`, `scoring_engine.py`, `risk_engine.py`, `portfolio_engine.py`, `equity_governor.py` + 5 sub-engines (trend, momentum, structure, flow, macro). Replay at [`backend/backtest/replay_engine.py`](../backend/backtest/replay_engine.py). **Validation numbers for BTC/ETH are disputed** — see Phase 4.6 closure criterion (b).
- **Phase 4 — Equity execution (pre-4.6).** Paper-order loop via `POST /api/orders/paper` (file-backed at `data/paper_orders.jsonl`). Alpaca endpoint scaffolded at `POST /api/orders/alpaca-paper` in `app.py` behind `ALPACA_API_KEY` env guard; returns 503 when unset. `/trade` page with `VerdictCard` + `OrderTicket` pre-fill flow shipped.

---

## Phase 4.6 — Current (closure in progress)

Scope derived from what is actually on disk. Status taxonomy:

- **shipped** — code is present, exercised by a user-visible path, and produces a verifiable artifact
- **partial** — code is present but either underperforms targets or is not fully wired to the runtime path
- **blocked** — depends on an external input (API key, human decision) not currently available

### 4.6.1 Multi-asset profile system — **shipped**
- `AssetProfile` dataclass + 4 profiles (crypto_v1, equity_v1, futures_v1, options_v1) in [`backend/core/asset_profiles.py`](../backend/core/asset_profiles.py).
- `classify_symbol()` auto-detection (USDT/USD → crypto; ES/NQ/CL → futures; default → equity).
- Frontend asset-class mode switcher (CRYPTO / EQUITY / FUTURES / OPTIONS pills) on [`frontend/app/bot/page.tsx`](../frontend/app/bot/page.tsx).
- Profiles are imported by [`backend/api/app.py`](../backend/api/app.py), [`backend/api/signal_api.py`](../backend/api/signal_api.py), [`backend/core/unified_engine.py`](../backend/core/unified_engine.py), and [`scripts/tune_crypto_profile.py`](../scripts/tune_crypto_profile.py).
- **Known gap**: [`backend/backtest/replay_engine.py`](../backend/backtest/replay_engine.py) does not yet import `AssetProfile` (grep confirms zero references). Profile params influence scoring but not replay-level trade simulation. Flagged for Phase 5 integration pass.

### 4.6.2 Regime engine v3 — **shipped**
- [`backend/core/regime_engine.py`](../backend/core/regime_engine.py) — 6-state classifier (RISK_ON / RISK_OFF / RANGE / TREND / EXPANSION / CHAOTIC), data-calibrated per-transition confirmation bars, cold-start handling, fast-enter CHAOTIC for safety.
- Calibration artifact committed at [`config/regime_calibration.json`](../config/regime_calibration.json).
- Fit script: [`scripts/calibrate_regime.py`](../scripts/calibrate_regime.py).
- ADX bug (values 200–400) fixed across 5 files including this engine.

### 4.6.3 V3 threshold calibration — **shipped**
- [`config/v3_threshold_calibration.json`](../config/v3_threshold_calibration.json) — signal thresholds fit to empirical score quantiles from 20,058 labeled bars across 20 tickers.
- Auto-loaded by [`lumare_engine_v3.py`](../lumare_engine_v3.py) at import.
- Report at [`data/labeled/calibration_report.json`](../data/labeled/calibration_report.json).

### 4.6.4 V4 logistic calibrator — **shipped (2 of 6 combos)**
- Library: [`backend/backtest/logistic_calibrator.py`](../backend/backtest/logistic_calibrator.py).
- Training driver: [`scripts/fit_logistic_calibrator.py`](../scripts/fit_logistic_calibrator.py).
- Feature enrichment: [`scripts/enrich_features.py`](../scripts/enrich_features.py) (RSI, vol z-score, BB %B, returns, streaks — 10 orthogonal features).
- Runtime endpoint: `GET /api/scoring/v4/{symbol}`, `GET /api/scoring/v4/manifest` in [`backend/api/app.py`](../backend/api/app.py).
- Shippable models (OOS top-5% edge lift ≥ +0.5pp vs raw score):
  - `backend/models/calibrator_reversion_long.pkl` (+4.87pp lift)
  - `backend/models/calibrator_breakout_long.pkl` (+3.79pp lift)
- Manifest: [`backend/models/manifest.json`](../backend/models/manifest.json).
- Other 4 combos (trend/long, trend/short, reversion/short, breakout/short) transparently fall back to raw score — no regression.
- Full comparison report: [`data/labeled/v4_calibration_report.json`](../data/labeled/v4_calibration_report.json).

### 4.6.5 Crypto profile tuning — **BLOCKER (PF 1.38 < 1.5)**
- `crypto_v1` in `asset_profiles.py` at `regime_mode=bypass`, `score_threshold=65`, `rr_ratio=3.0`, `stop_atr_mult=2.0`.
- 2026-04-18 revalidation against fresh 1Y BTCUSDT 5M data (ccxt/Binance, 105,120 candles): **PF 1.38, WR 42.11%, Sharpe −1.26, MaxDD 2.77%, 19 trades, final equity $102,357 on $100k**.
- The "PF 1.93" claim in `asset_profiles.py:71` and in the now-archived `cocreator-handoff.md` is **not supported** by the current code — superseded.
- Fails closure criterion (b) by 0.12 PF. **Do not retune in this closure pass** — flagged as Phase 4.6 blocker; crypto tuning deferred to a follow-up pass.

### 4.6.6 Equity profile tuning — **partial**
- `equity_v1` in `asset_profiles.py` at `regime_mode=strict`, `score_threshold=62`, `rr_ratio=2.8`, `stop_atr_mult=2.2`.
- Per handoff: MSFT and GOOGL generate trades; SPY / AAPL / TSLA produce zero trades on 1Y backtest at current thresholds. Not independently re-verified in this pass.
- No committed per-equity backtest report.
- Tuning template: [`scripts/tune_crypto_profile.py`](../scripts/tune_crypto_profile.py). An equity-specific tuner (`scripts/tune_equity_profile.py`) is not on disk — Phase 4.6 close requires either adapting the crypto tuner or adding one.
- **See closure criterion (a).**

### 4.6.7 Futures & options tuning — **blocked (API key)**
- Profiles `futures_v1` and `options_v1` exist in `asset_profiles.py`.
- No futures data source configured. `POLYGON_API_KEY` is empty in [`config/env.example`](../config/env.example).
- Deferred to Phase 5.

### 4.6.8 Safety rails — **shipped**
- [`backend/execution/safety_rails.py`](../backend/execution/safety_rails.py) with 6 rails: circuit breaker, live kill switch, per-trade notional cap, daily loss cap, daily trade count cap, symbol block list.
- Config: [`config/safety_rails.json`](../config/safety_rails.json) — hot-reloadable (no server restart required).
- Endpoints: `GET /api/orders/safety`, `PUT /api/orders/safety`.
- Enforced inside `POST /api/orders/paper` and `POST /api/orders/alpaca-paper` + `POST /api/orders/blofin` before any broker call.
- UI: [`frontend/components/SafetyRailsCard.tsx`](../frontend/components/SafetyRailsCard.tsx) mounted in Settings Risk tab.

### 4.6.9 Notification engine — **shipped**
- [`backend/notifications/engine.py`](../backend/notifications/engine.py) with 4 channels: Discord webhook, Twilio SMS, stdout, file audit.
- 8 event types: `order.filled`, `order.rejected`, `signal.fired`, `signal.executed`, `regime.changed`, `rail.breached`, `tv.alert`, `system.error`.
- Endpoints: `GET /api/notifications/status`, `PUT /api/notifications/config`, `POST /api/notifications/test`.
- Config: [`config/notifications.json`](../config/notifications.json) (hot-reloadable).
- Audit trail: `data/notifications.jsonl`.
- UI: [`frontend/components/NotificationSettings.tsx`](../frontend/components/NotificationSettings.tsx) + `TradingViewAlertsFeed.tsx`.
- Wired into paper-order fills, rail blocks, and TV webhook receipts.

### 4.6.10 Scanner cron — **shipped**
- [`backend/scheduler/scanner_cron.py`](../backend/scheduler/scanner_cron.py) — async background task runs `analyze_unified` across a universe every N minutes, emits `signal.fired` events for qualifying setups. Dedupe window prevents spam.
- Opt-in via `config/scanner_cron.json` (default off).
- Endpoints: `GET/PUT /api/scanner/cron`, `POST /api/scanner/cron/run-now`.
- UI: [`frontend/components/ScannerCronPanel.tsx`](../frontend/components/ScannerCronPanel.tsx) mounted on `/bot` and `/notifications`.
- Auto-execute mode toggle exists behind `auto_execute_paper=true` — still passes safety rails.

### 4.6.11 TradingView webhooks — **shipped**
- `POST /api/webhooks/tradingview` receives alerts, optional `TV_WEBHOOK_SECRET` env for auth, persists to `data/tv_alerts.jsonl`, fires `tv.alert` event.
- `GET /api/webhooks/tradingview` lists recent alerts.
- Auto-Fib toggle (`φ Fib` button) and split-out RSI/MACD toggle on [`frontend/components/charts/TradingChart.tsx`](../frontend/components/charts/TradingChart.tsx).

### 4.6.12 Fibonacci engine — **shipped**
- `GET /api/fibonacci/{symbol}` in `app.py` — server-side auto-fib from swing high/low over configurable lookback.
- Levels, extensions, current-zone, golden-pocket detection, nearest-level distance.
- UI: [`frontend/components/FibLevelsPanel.tsx`](../frontend/components/FibLevelsPanel.tsx) on `/trade` with "Copy Pine Script" button that serves [`pinescripts/auto_fib.pine`](../pinescripts/auto_fib.pine) from `frontend/public/pinescripts/`.

### 4.6.13 Backtest dashboard — **shipped**
- `GET /api/backtest/dashboard` — pools Lumare v3 calibration, Blake's winning-rules validation, V4 calibrator OOS lift, and historical per-ticker backtests (`backtest_v2_*.json` in repo root).
- UI: [`frontend/components/BacktestDashboard.tsx`](../frontend/components/BacktestDashboard.tsx) mounted on `/bot`.
- Data source 1: [`data/labeled/winning_rules_report.json`](../data/labeled/winning_rules_report.json) — 355 trades / 20 tickers / 80.3% WR / PF 1.585. Validated in [`scripts/validate_winning_rules.py`](../scripts/validate_winning_rules.py).
- Data source 2: [`data/labeled/calibration_report.json`](../data/labeled/calibration_report.json) — 20k labeled bars.
- Data source 3: [`data/labeled/v4_calibration_report.json`](../data/labeled/v4_calibration_report.json).

---

## Closed Phase Definition

Phase 4.6 is **closed** when all three are true:

1. **(a) Equity tuning**: all 7 equity symbols (MSFT, GOOGL, NVDA, AAPL, TSLA, SPY, QQQ) generate ≥ 20 trades/yr on 1Y backtest with `equity_v1` profile. PF ≥ 1.3 and max drawdown ≤ 15% across all 7. Per-symbol results committed to `docs/phase4-equity-validation.md`.
2. **(b) BTC backtest report matches the claimed PF**: re-run BTC 1Y on current `crypto_v1` profile and current code; commit the real numbers to `docs/phase4-backtest-report.md`. If the real PF is below 1.5, escalate as a blocker — do not silently retune in this pass.
3. **(c) This roadmap is committed** as the single source of truth.

All three are required. (a) and (b) are Objectives 2 and 3 of the current closure pass.

---

## Phase 5+ — Early scaffolds (not active)

Items that appear on disk but are **not part of Phase 4.6 scope**. These were built during Phase 4.6 work ahead of their phase; they are scaffolds for future phases, not active systems.

### Phase 5 (Auth & Payments) scaffolds
- [`frontend/lib/auth.ts`](../frontend/lib/auth.ts) — JWT token-management client stubs. No backend endpoints exist (`grep @app.post.*login|register|auth` in [`backend/api/app.py`](../backend/api/app.py) returns empty).
- `/login` page scaffold at [`frontend/app/login/page.tsx`](../frontend/app/login/page.tsx).
- No Supabase or Clerk wiring.
- No Stripe.
- **Not active. Do not treat as shipped.**

### Phase 6 (Portfolio Builder) — not started
- No onboarding flow, no manager-style templates.

### Phase 7 (Marketplace) scaffolds
- `/copy` and `/marketplace` page directories exist as scaffolds. No publishing, subscription, or mirroring logic.
- **Not active.**

### Phase 8 (Risk War Room) scaffolds
- `/risk` and `/hedge` page directories exist. `GET /api/risk/dashboard` endpoint serves basic metrics.
- Full stress-test scenario library and correlation-matrix work is Phase 8 and has not begun.

### Phase 9 (Financial Planning) scaffolds
- `/plan`, `/realestate`, `/taxes` page directories exist. Placeholder UI. No Monte Carlo modeling, no linked-account ingestion.

### Phase 10 (Scale & Polish) early items built during 4.6
- [`backend/notifications/discord_bot.py`](../backend/notifications/discord_bot.py) — standalone Discord bot scaffold for 2-person-confirm consensus. Requires `DISCORD_BOT_TOKEN` + `DISCORD_WATCHED_CHANNEL` env vars. **Runnable but not run.**
- Mobile responsive pass (not a React Native port). PWA install prompt not yet wired.

---

## Not touched in this closure pass

Flagged as known gaps; reserved for a later cleanup pass, not blockers for Phase 4.6:

- [`backend/api/simple_server.py`](../backend/api/simple_server.py) (609 lines) — duplicate/legacy of `app.py`. Delete-or-merge.
- [`lumare_engine.py`](../lumare_engine.py) (V1, 2,642 lines) vs [`lumare_engine_v3.py`](../lumare_engine_v3.py) (V3, 1,086 lines) — both still wired (V1 via `unified_engine`, V3 via `/api/scoring/compute`). Pick canonical, deprecate the other.
- `data/lumare.db` main tables (`candles`, `trades`, `signal_logs`, `regime_logs`, `portfolio_snapshots`, `risk_events`, `performance_snapshots`) are empty. Paper-trading uses file-based JSONL instead. Either wire persistence or drop the schema.
- [`backend/backtest/signal_backtest.py`](../backend/backtest/signal_backtest.py) + [`signal_backtest_v2.py`](../backend/backtest/signal_backtest_v2.py) — two backtest implementations alongside `replay_engine.py`. Pick one.
- [`backend/orchestrator/`](../backend/orchestrator/) agent-spine is fully self-contained — no code outside the directory imports from it. Either wire it to the runner or delete.
- No tests beyond [`test_engine.py`](../test_engine.py) (a smoke-test CLI, not pytest). No CI config. Phase 5 concern.

---

## Tracking conventions

- Every status claim in this document cites a file path.
- If a claim cannot be cited to a file or committed artifact, it is not shipped. Period.
- When a phase is marked closed, a fresh closure report is written to `docs/phase-<N>-closure.md` documenting the verification run and any remaining technical debt.
- The cocreator-handoff pattern (long narrative summary with unverified claims) is discontinued in favor of this file plus per-phase closure reports.
