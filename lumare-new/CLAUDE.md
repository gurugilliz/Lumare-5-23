# LUMARE — Claude Code Living Memory

> This file is the source of truth for the project's architecture, conventions, and current
> phase. Update it as the project evolves. Claude Code reads it on every session start.

---

## 0. NON-NEGOTIABLE OPERATING PRINCIPLES

These override any later instruction:

1. **Never fabricate results.** No hardcoded backtest numbers, no fake equity curves, no
   invented Sharpe ratios. Every performance number must be computed by real code from real
   data, or be clearly labelled `SAMPLE / NOT REAL` in the UI. Empty state > fake state.
2. **Paper-only until validated.** Live-money execution stays behind `LUMARE_ALLOW_LIVE=0`.
   Never flip it. That is a human decision gated on real validation + legal sign-off.
3. **Risk engine vetoes everything.** Built first; no code path may bypass position-sizing,
   portfolio-heat, correlation, or drawdown limits.
4. **No look-ahead bias.** Backtests use point-in-time data only. Flag and exclude any source
   that can leak the future (restated fundamentals, revised macro prints).
5. **Honesty in the UI.** Losses, drawdowns, and "no signal / regime says stand down" states
   are shown as prominently as wins. Credibility is the moat.
6. **Stop and ask before guessing.** When a requirement is ambiguous, ask one sharp question
   rather than inventing an answer.

---

## 1. CURRENT PHASE & STATUS

### Phase Tracker
| Phase | Name | Status |
|-------|------|--------|
| 0 | Scaffold & memory | ✅ Repo exists, ⚠️ CLAUDE.md just created (this file) |
| 1 | Crypto research foundation (paper) | 🟡 Engine built; NO validated strategy (Phase 4.6 withdrawn — see Backtest Status) |
| 2 | Platform (Next.js + auth + billing) | 🔴 Supabase auth + Stripe not yet integrated |
| 3 | Intelligence surfaces | 🟡 Built but wired to mock data; needs real API keys |
| 4 | Equities expansion | 🔴 Framework exists; needs separate validation |

### STRATEGIC PIVOT: Equity-First (2026-05-31) — ⚠️ EVIDENCE RETRACTED (2026-06-10 audit)

The platform focuses on US equity markets (SPY, QQQ, Mag7) as the PRIMARY
trading targets. Crypto (BTC/ETH) remains supported but is secondary.

**⚠️ The original justification for this pivot did not survive larger samples.**
The 60-day window (QQQ Sharpe 5.05, WR 83%, PF 11.42) was 6 trades — statistical noise —
and 4 of the 8 symbols lost money in that same window. When run on real data at scale
(2026-06-10 audit, docs/AUDIT_2026-06-10.md Phase C):
  - QQQ 5-year (2021–2026): 61 trades, WR 41%, PF 1.21, Sharpe −0.83 — FAIL
  - SPY 5-year (2021–2026): 52 trades, WR 32.7%, PF 0.94, Sharpe −1.60 — FAIL (lost money)
  - 3-year 1H run (data/equity_validation_3year.json): all 8 symbols FAIL, all Sharpes negative

What DID hold up: max drawdown stays controlled (7–8% over 5 years) — the risk layer works.
Equity-first may still be right for structural reasons (sessions, VWAP, lower vol), but
**no current configuration passes validation on any asset class.** Do not cite the 60-day
numbers as evidence for anything.

**PAPER DEPLOYMENT BLOCKED by signal quality, not trade count.**

### Backtest Status

**Phase 4.6 — BTC 2024-2025 — ❌ WITHDRAWN (non-reproducible; see docs/PF_INVESTIGATION_REPORT.md)**
The PF 1.93 / WR 57.9% / DD 2.6% table that used to live here is retracted: the DB that
produced it was wiped (likely synthetic `_generate_mock_ohlcv` candles), the regime
classifier was silently broken (always RISK_ON) during the run, and the TP ratio was tuned
on that same data (asset_profiles.py:79). Do not cite Phase 4.6 numbers anywhere.

**Re-run 2026-05-31 — BTC May 2025 - May 2026 (current data, $100-120k era)**
| Metric | Result | Target | Status |
|--------|--------|--------|--------|
| Win Rate | 23.3% | ≥60% | 🔴 FAIL |
| Profit Factor | 0.44 | ≥1.5 | 🔴 FAIL |
| Sharpe Ratio | -2.90 | ≥2.0 | 🔴 FAIL |
| Max Drawdown | 10.3% | ≤15% | ✅ PASS (circuit breaker worked) |
| Total Trades | 30 | ≥300 | 🔴 FAIL — too few signals |

**Definitive re-run 2026-06-10 — v2 HONEST execution model (next-bar-open fills, gap-aware
stops, perp funding, production RiskEngine wired into the replay — docs/PARAMS_MANIFEST.md §2).
All prior runs were systematically flattered; these are the real numbers:**
| Run | Trades | WR | PF | Sharpe | Max DD | Ann. |
|-----|-------:|----|----|--------|--------|------|
| QQQ 2021–2026 | 61 | 41.0% | 1.20 | −0.84 | 7.3% | +1.3% |
| SPY 2021–2026 | 52 | 32.7% | 0.90 | −1.65 | 8.2% | −0.2% |
| BTC 2024–2026 | 187 | 27.3% | 0.67 | −1.96 | 33.8% | −14.2% |
| ETH 2024–2026 | 192 | 33.3% | 0.92 | −0.77 | 22.3% | −4.3% |

Key insight: the previously-celebrated "shallow drawdowns" on crypto were an artifact of
the optimistic fill model — with funding charged and stops filled through gaps, BTC's real
max DD is 33.8%. Winners' vs losers' entry scores still differ by <1.5 pts: the composite
score does not predict. Next step: per-engine attribution (scripts/engine_attribution.py)
to find which engines carry signal; weight/threshold changes only via the pre-registration
rules in docs/PARAMS_MANIFEST.md.

**ROOT CAUSE (2025-2026 period):** Strategy calibrated for BTC $50-70k range.
Current BTC at $120k is in a choppy ATH correction. The ATR-based stops fire correctly
but the market whipsaws through them. Circuit breaker correctly protected capital.
Fix: adaptive volatility scaling + regime-aware stop sizing for different price levels.
Run original 2024-2025 window to confirm Phase 4.6 reproducibility first.

**Complete Phase 5 backtest analysis (2026-05-31) — see docs/BACKTEST_SUMMARY_2026-05-31.md:**

The strategy FAILS validation on all tested periods except the clean Q1 2024 BTC bull run
($40k→$74k). The core pattern:
- WORKS: clean trending bull markets with high ADX and sustained momentum
- FAILS: post-ATH consolidation/chop (BTC $97-108k Dec 2024, $115-121k 2025-2026)

Root causes tested and addressed:
1. ✅ Weight rebalancing enabled (scores recalibrated, threshold 65→70)  
2. ✅ ADX gate (>15) blocks choppy market entries
3. ✅ Regime-adaptive stop multiplier (wider stops in RANGE)
4. ✅ Rolling 30-day drawdown (replaces all-time-high freeze)

Remaining gap: strategy doesn't have a "post-ATH chop" regime detector.
When BTC is near all-time highs with high absolute volatility, the strategy enters
momentum longs that get whipsawed. Fix: add ATH-proximity + volatility-regime detection
to suppress momentum longs in this regime.

DO NOT paper-deploy until Win Rate ≥ 60%, Profit Factor ≥ 1.5, Sharpe ≥ 2.0 on
a clean out-of-sample period. Current: WR 32%, PF 0.95, Sharpe -0.55 (2024 full year).

### Validated Parameters — DO NOT CHANGE WITHOUT FULL BACKTEST
These values were statistically justified during Phase 4.6:
- BTC crypto_v1 threshold: 65 (not the global 70)
- Take-profit ratio: 3.0 ATR (improved from 2.5 — captures trending segments)
- Regime bypass: enabled for crypto_v1
- 20x leverage: DISABLED (`high_leverage_unlocked=False`) until 6-month validation

---

## 2. ARCHITECTURE MAP

```
lumare-project/
├── backend/               Python/FastAPI trading engine
│   ├── api/               FastAPI app, routes, auth, websockets
│   ├── backtest/          replay_engine.py, performance_metrics.py
│   ├── config/            settings.py — master config (dataclasses, no magic numbers)
│   ├── core/              9 signal engines + risk + portfolio + equity_governor
│   ├── data/              feed adapters (crypto, equities, options, congressional, etc.)
│   ├── execution/         alpaca, blowfin, coinbase, polymarket, paper_simulator
│   ├── live/              runner.py, watchdog.py
│   ├── orchestrator/      AI agent spine — autobot, bus, router, strategies
│   └── main.py            CLI: backtest | walk-forward | paper | live | report
├── frontend/              Next.js 14 App Router + TypeScript
│   ├── app/               30+ pages (home, intel, macro, portfolio, risk, markets, ...)
│   ├── components/        layout (Sidebar, MobileNav), charts, ui primitives
│   ├── hooks/             usePriceStream (WebSocket)
│   ├── lib/               api.ts, auth.ts, websocket.ts
│   └── store/             Zustand global state
├── scripts/               backtest runners, data loaders, tuning scripts
├── docs/                  ARCHITECTURE, ALGORITHM_SPEC, RISK_POLICY, ROADMAP, etc.
├── data/                  SQLite DBs (dev) — DO NOT commit real trade data
└── .env.example           All env vars documented with empty values
```

### Data Flow
```
Market APIs → data/ feed adapters → data/storage.py (SQLite/Postgres)
                                        ↓
                              core/ signal engines
                                        ↓
                              scoring_engine (0-100)
                                        ↓
                              risk_engine (veto gate)
                                        ↓
                              portfolio_engine → paper_simulator / live executor
                                        ↓
                              api/ (FastAPI) → frontend (Next.js) via HTTP + WS
```

### Signal Scoring (0–100 = 5 categories × 0–20)
- **Trend** (MA stack / ADX / LR slope)
- **Momentum** (RSI regime / MACD hist / ROC)
- **Structure** (ICT: liquidity sweep, BoS, FVG, displacement vs ATR)
- **Flow** (crypto: funding/OI delta; equities: options imbalance, congressional/insider clusters)
- **Macro/Regime** (vol percentile, liquidity expansion, risk-on confirmation)

Trade threshold: ≥65 (crypto_v1) / ≥70 (global default) / ≥85 elevated tier.

### Regime States (4H + macro)
`RISK_ON | RISK_OFF | RANGE | TREND | EXPANSION | CHAOTIC`
- `CHAOTIC` → no trading
- `RISK_OFF` → no momentum longs

---

## 2b. MOBILE APP — TECH DECISION

**Choice: React Native + Expo**

Rationale:
- Web stack is Next.js (React) — component patterns transfer directly
- Expo provides Expo Go for instant device preview without App Store
- EAS Build handles App Store / Play Store deployment in one command
- Expo SDK covers biometric auth, push notifications, haptics, widgets natively
- React Navigation (bottom tabs + stack) is the standard, production-tested solution
- Capacitor would wrap Next.js server-rendered code — loses native feel, breaks SSR features
- Shared `lib/api.ts` and TypeScript types between web and mobile

Mobile app lives in `mobile/` directory.
Bottom nav: Home · Markets · Intel · Macro · Profile
API: same Railway backend, same authentication

---

## 3. TECH STACK

| Layer | Tech | Notes |
|-------|------|-------|
| Frontend | Next.js 14 (App Router) + TypeScript | Zustand state, Zod validation |
| Charts | lightweight-charts v4 | Upgrade to TradingView Charting Library when licensed |
| Styling | Tailwind CSS v4 | Design system: Space Grotesk / Inter / Space Mono |
| Backend | Python + FastAPI + Uvicorn | Port 8000 |
| Auth | Local JWT today → **Supabase** (target) | Row-level security on all user data |
| DB | SQLite (dev) → **Postgres/Supabase** (prod) | Also: per-feed SQLite caches |
| Payments | **Stripe** (not yet integrated) | Core free / Wealth $49 / Private $199 |
| Hosting | **Vercel** (frontend) + worker host (backend) | Frontend **is live** at https://app.lumare.io (confirmed 2026-06-08 via `vercel project ls`/`vercel ls` — ~15 Ready/Production deploys, most recent ~5h old); backend host TBD |
| Data feeds | Polygon, FRED, Unusual Whales, Quiver Quant, Blowfin | Most keys empty — falls back gracefully |
| Exchange | Alpaca (equities paper), Blowfin (crypto perps), Coinbase | Live gated behind LUMARE_ALLOW_LIVE |

---

## 4. DESIGN SYSTEM

- **Fonts:** Space Grotesk (headings), Inter (body), Space Mono (numbers/tabular)
- **Colors:** `#080808` bg · `#111111` cards · `#ffffff` text · `#888888` secondary
- **Accent:** `#22c55e` gains only · `#e05252` losses only — no other color
- **Desktop target:** Multi-pane terminal (NOT stretched mobile). Persistent left nav, dense
  data grids, resizable panels, ⌘K command palette, keyboard shortcuts (j/k nav, / search)
- **Mobile:** Current mobile layout is clean and premium — preserve it
- **Accessibility:** Contrast, focus states, keyboard nav are requirements, not niceties

---

## 5. ENVIRONMENT VARIABLES (never hardcode)

See `.env.example` for the full list. Key vars:
```
DATABASE_URL          LUMARE_JWT_SECRET     LUMARE_ALLOW_LIVE=0
POLYGON_API_KEY       FRED_API_KEY          UNUSUAL_WHALES_API_KEY
QUIVERQUANT_API_KEY   ANTHROPIC_API_KEY     BLOWFIN_API_KEY / _SECRET / _PASSPHRASE
COINBASE_API_KEY      ALPACA_API_KEY        ALPACA_BASE_URL (paper-api.alpaca.markets)
NEXT_PUBLIC_API_URL   SENTRY_DSN            LUMARE_ENV
```

**Supabase vars (to add when wired):** `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
**Stripe vars (to add):** `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`

---

## 6. COMPLIANCE GATES

These features require legal sign-off before the backend code goes live. Stub the UI,
gate the backend, and leave a `# COMPLIANCE GATE:` comment:

- **Managed AUM / Proprietary Fund** → adviser / fund registration
- **Strategy Marketplace** selling signals + revenue share → adviser / performance-advertising rules
- **Copy trading** → performance-advertising and suitability rules
- **Live order execution** with real customer funds → custody + brokerage rules
- **Performance display** anywhere → advertising rules; show methodology + "past results don't predict future"

---

## 7. DEFINITION OF DONE

A feature is complete when:
- [ ] Unit + integration tests written (risk-engine forbidden paths have tests proving they're unreachable)
- [ ] TypeScript types pass (`tsc --noEmit`)
- [ ] No secrets in code (`git-secrets` scan passes)
- [ ] Security-reviewer subagent cleared any execution/auth changes
- [ ] UI shows honest empty / loss / no-signal states (not fake data)
- [ ] Every performance figure traces to real computed data or is labelled `SAMPLE`
- [ ] Accessibility: contrast, focus states, keyboard nav pass on new UI
- [ ] `CLAUDE.md` updated if architecture changed

---

## 8. CODING CONVENTIONS

- Python: type hints on all function signatures; docstrings only when the WHY is non-obvious
- TypeScript: strict mode; no `any`; prefer `unknown` + type guards at API boundaries
- No hardcoded thresholds without a `# STAT: <justification>` comment
- No averaging down, no martingale, no revenge sizing — these are enforced in code with tests
- API keys always from `os.getenv(...)` → never literal in source
- Backtest data: fixtures in `tests/fixtures/` keyed by feed + date range
- Frontend: server components where sensible; React Query for all data fetching
- File length: prefer <400 lines; split at logical seams, not arbitrary line counts

---

## 9. SUBAGENT ROUTING

See `.claude/agents/` for full configs. Quick reference:
| Agent | Use for | Tools |
|-------|---------|-------|
| `lumare-data-ingestion` | Wiring / validating market-data feeds | read + bash, no UI |
| `lumare-signal-engine` | Signal & scoring code, algorithm work | read + bash + test |
| `lumare-backtest-validator` | Running replays, computing metrics | read-only src, run tests |
| `lumare-frontend` | Next.js / React / UI work | frontend files only |
| `lumare-security-reviewer` | Audit for secrets, auth holes, injection | read-only |
| `lumare-test-runner` | Run suite after changes, report failures | run tests only, no edits |

**Model routing:** Reserve Opus for signal logic, risk math, architecture decisions.
Use Sonnet/Haiku for exploration, docs, and UI scaffolding. Don't over-spawn — use subagents
only when isolation or parallelism genuinely helps.

---

## 10. KNOWN ISSUES & OPEN WORK (update as resolved)

| # | Issue | Priority | Notes |
|---|-------|----------|-------|
| 1 | No validated edge — signal does not predict (winners/losers entry scores differ <1.5 pts) | 🔴 HIGH | Audit 2026-06-10 Phase C: every large-sample run fails gates (PF ~1.0, negative Sharpe). Needs per-engine attribution + research program, not parameter tuning |
| 2 | Real API keys not filled in | 🟡 MED | Polygon, FRED, Unusual Whales, Quiver Quant — see docs/SETUP_GUIDE.md |
| 3 | Supabase + Stripe not live yet (Vercel **is** live) | 🟡 MED | **Correction 2026-06-08**: the frontend IS deployed and serving at https://app.lumare.io (`lumare-frontend` project, confirmed via `vercel project ls`/`vercel ls` — auto-deploy-on-push pipeline appears active, ~15 Ready/Production deploys). What's still pending: create Supabase project (auth/DB migration off local JWT+SQLite) and Stripe products (Core/Wealth/Private tiers). Also note: today's session's fixes are uncommitted locally — they won't reach production until pushed. |
| 4 | Equities backtest not yet run | 🟠 LOW | equity_v1 profile exists; needs its own 1Y out-of-sample validation |
| 5 | Win rate 57.9% (target 60%) | 🟠 LOW | Near miss; further signal improvement needed |
| 6 | TradingView Charting Library | 🟠 LOW | Currently lightweight-charts widget; premium license needed for programmatic overlays |
| 7 | `PortfolioEngine.StorageBackend` Protocol mismatch | 🟠 LOW | `PortfolioEngine` calls `storage.save_position()` / `save_trade_log()` (declared in its `StorageBackend` Protocol at portfolio_engine.py:31-34); `Storage` implements neither — both calls are wrapped in `try/except` and silently log a warning. **Not a functional gap**: the actual persistence path the live/paper runners use is `Storage.store_trade()` + `_close_trade_record()` (see runner.py), which IS wired and verified working. This is a redundant, unused hook left over from `PortfolioEngine`'s original design — either implement `save_position`/`save_trade_log`/`load_positions` on `Storage` to silence the warnings, or remove the dead Protocol methods and the calls that reference them. Do not build a new schema for this — `trades` table already covers the need. |
| 8 | Futures asset class is non-functional scaffolding | 🟠 LOW | `asset_class="futures"` is selectable (UI + `/api/bot/start`), `classify_symbol()` recognises ES/NQ/CL/etc, and `frontend/lib/futuresSpecs.ts` has real CME contract specs — but the live data path routes futures roots through the **equity** feed (`autobot.py:213-214`), which has no knowledge of futures roots and falls back to a `$150` mock price (`equities_feed.py:443-453`). No live futures broker is wired (`autobot.py` explicitly stays on `PaperSimulator`). Contract-multiplier math is now correct end-to-end (fixed 2026-06-07 — see `get_contract_multiplier` in `asset_profiles.py`), but the asset class cannot produce a meaningful paper trade until a real futures price feed is wired. **UI-side honesty fix applied 2026-06-08**: the "futures" pill in `bot/page.tsx`'s asset-class switcher is now `disabled` with a `(no live feed)` badge and a hover tooltip ("Futures isn't tradable yet — no live futures price feed is wired up (would silently use a $150 mock price)"), so nobody can start a bot on it from the UI. The backend `/api/bot/start` still accepts `asset_class="futures"` with no validation (it's a free-text passthrough at `app.py:3617`) — closing that server-side gap too would be a trivial follow-up, but the UI is now the only path a real user takes, and it's honestly gated. The underlying gap (no live futures feed) remains open. |
| 11 | `correlations` page has unused real backend endpoints behind its (now-labeled) sample data | 🟠 LOW | `frontend/app/correlations/page.tsx`'s "Correlation Matrix", "Sector Rotation", and "Pivot Signals" panels are fully procedurally-generated (now labeled "SAMPLE DATA — NOT REAL", fixed 2026-06-07 — see Phase 5 entry above), but **real backend endpoints already exist and sit unused**: `/api/risk/correlation` (`backend/api/app.py:1648` — real pairwise portfolio correlation) and `/api/macro/sector-rotation` (`backend/api/app.py:2899` — real regime-based sector scoring per the Yield Compass framework). Wiring the page to them is a worthwhile follow-up, but requires reshaping all three panels around the real response contracts (matrix dimensions, sector fields, signal definitions don't match the current generators 1:1) — a **new feature**-level redesign, needs sign-off on how each panel should map to the real data shape. |
| 10 | `apiFetch` collapses network errors / HTTP errors / empty responses into one indistinguishable `null`, so pages can't show honest error/stale-data states | 🟡 MED | `frontend/lib/api.ts:24-36` — `apiFetch` returns `null` for a thrown network error, a non-2xx HTTP response, AND a legitimately-empty body, with no way for a caller to tell which happened. All ~17 consuming pages just do `if (data) setX(data)`, so during a real backend outage `risk`/`portfolio`/`live` (and others) keep silently rendering their last-known values forever — a frozen "war room: NORMAL" on the risk dashboard, frozen positions/orders on the live account page — with **zero error banner or stale-data indicator** anywhere (CLAUDE.md #5 — a user has no way to know they're looking at stale data during an incident). This is the root cause that made the now-fixed "Order submitted successfully" bug (live/page.tsx) possible — the `catch` block was unreachable because HTTP errors never threw. **Recommend, but did NOT implement** (would touch the shared fetch contract used by all 17 consumers plus add a new UI pattern — a "new feature"-level UX change needing sign-off on design: e.g. should `apiFetch` throw on HTTP errors / return a `{data, error}` tuple, and should there be a shared "last updated Xs ago / connection lost" banner component mirroring the honest `connected`/`LIVE`/`OFFLINE` pattern that `usePriceStream` and the `trade` page already implement correctly). |
| 9 | Agent-spine (`Spine`/`Orchestrator`) is fully built but never started — dormant parallel risk architecture | 🟡 MED | `backend/api/app.py:79` constructs `Orchestrator(engine=_engine, ...)` at startup, but `.start()` is never called anywhere in the codebase (verified by repo-wide grep) — so `Spine` never spins up `DataAgent`/`SignalAgent`/`RiskAgent`/`ExecutionAgent`/`MacroAgent`. The live trading path is the entirely separate `autobot.py`/`_ApiRunner` implementation. The risk: `spine.py`, `router.py`, `agents/risk.py`, `agents/execution.py` etc. read as a complete, carefully-documented "single point of veto" risk pipeline ("Risk engine vetoes everything", lossless audit log to `data/spine-events.jsonl`) — a reviewer could easily mistake this dormant code for the live risk gate. It is also not at parity with the live path: `agents/execution.py`/`agents/risk.py` compute position sizing, PnL, and portfolio-heat with **no futures contract-multiplier** (`get_contract_multiplier` is never imported there — same bug class as the one fixed 2026-06-07 in `RiskEngine`/`PortfolioEngine`/`PaperSimulator`, just not propagated to this parallel path), though since the spine never runs this is latent, not live-dangerous. Recommend either (a) wiring `Orchestrator.start()` into the API lifespan to make the spine the live path — a **new feature**, needs sign-off and a full parity pass (incl. the multiplier fix) before going live, or (b) at minimum, marking the module docstrings as "not yet wired — autobot.py is the live path" so nobody mistakes dormant code for the active risk gate (a safe documentation/honesty fix). **Option (b) done 2026-06-08**: added prominent "NOT YET WIRED INTO THE LIVE PATH" warning paragraphs to the docstrings of `spine.py`, `router.py`, `agents/risk.py`, and `agents/execution.py`, each naming the real live gate (`autobot.py`'s `_ApiRunner`/`LiveRunner` + `RiskEngine`/`PortfolioEngine`) and cross-referencing this issue, so a reviewer can no longer mistake this dormant pipeline for the active risk gate. Option (a) — actually wiring it up — remains open and still needs sign-off + a full parity pass. Note: `agents/execution.py:116-117` already has the duplicate-symbol-on-hold guard that `autobot.py`/`runner.py` were missing until fixed 2026-06-07 — worth referencing if/when the spine is ever activated. |
| 12 | `_paper_closed_trades` (manual paper-trading ledger) grows unbounded for the life of the process | 🟠 LOW | `backend/api/app.py:2285` — a module-level `list` that every closed manual paper trade is appended to (`app.py:2552`/`2714`), read back by `/api/paper/trades` (reversed) and summed in full by `_paper_realized_pnl()` (`app.py:2315`) to derive the account's running equity. **Deliberately not truncated**: `_paper_realized_pnl` depends on the *entire* history (it's the sole source of the equity curve — there's no margin-debit simulation), so capping or rotating the list would silently corrupt the reported P&L/equity, the opposite of CLAUDE.md #1. A correct fix would persist closed trades to `Storage` (as the live/algo book already does via `AccountLedger`/`store_trade`) and compute the running sum from a query instead of an in-memory accumulator — a **design-level change** to the manual paper book's persistence model, needs sign-off rather than a quick patch. In practice this is a slow, bounded leak (one small dict per manual close, server restarts reset it) — not urgent, but should be the persistence model if the manual paper book is ever meant to survive restarts or scale to many users. |
| 14 | `/alpha` Float Analysis tab's "trade signal" layer has no real backend computation — mock-only | 🟠 LOW | `frontend/app/alpha/page.tsx`'s `FloatProfile` interface and Float Analysis table/cards/sort/filter UI are built around an "enhanced" layer (`trade_score`, `trade_direction`, `trade_rationale`, `momentum_score`/`flow_score`/`squeeze_score`, `risk_level`, `institutional_pct`, `insider_pct`, `free_float_pct`, `dark_pool_pct`, `cost_to_borrow`, `ftd_count`, `avg_volume`) that exists **only** in the page's `MOCK_FLOAT` fictional dataset — the real `/api/float/summary` endpoint (`FloatProfileResponse` in `backend/api/schemas.py:316`) returns raw float metrics only (shares outstanding, squeeze potential, liquidity score, market cap, ...) with no derived trading-signal layer, and even leaves `days_to_cover`/`relative_volume` `null` for every symbol tested (GME/AMC/AAPL via curl). This caused a `.toFixed()`-on-`null` crash (fixed 2026-06-08 — see Phase 5 entry above — by tightening the live/mock detection to require `typeof profiles[0]?.trade_score === "number"`, falling back to the honestly-labeled `MOCK_FLOAT` otherwise). The underlying gap remains: Float Analysis can never show real trade-signal data until someone either (a) builds a real scoring computation for these fields server-side (a **new feature** — needs sign-off on what "trade_score"/"risk_level"/etc. should mean and how they're derived from float metrics + price/volume data), or (b) redesigns the tab's UI around the real `FloatProfileResponse` shape (dropping the signal-overlay concept) — same class of decision as Known Issue #11's correlations-panel redesign. |
| 13 | Synchronous `httpx.Client` calls block the event loop inside async trading-cycle paths when live executors are active | 🟠 LOW | `CoinbaseExecutor`/`AutobotAlpacaExecutor`/`BlowfinExecutor` (`backend/execution/{coinbase,alpaca,blowfin}_executor.py`) use a synchronous `httpx.Client` for `get_portfolio()`/`sync_account_balance()`/order calls. These are invoked directly (no `asyncio.to_thread`/`run_in_executor` wrapper) from inside `async def _run_cycle`/`_process_symbol` — e.g. `autobot.py:96,106,172` and `runner.py:202,596,841,865` — so each live HTTP round-trip blocks the asyncio event loop for its full duration (typically tens to hundreds of ms, longer under broker-side latency/rate-limiting). Currently latent: `autobot.py` only swaps in a live executor when `mode="live"` **and** `LUMARE_ALLOW_LIVE=1` **and** broker keys are present (triple-locked, see `_ApiRunner.__init__`), and the platform is paper-only per CLAUDE.md #2 — `PaperSimulator` has no network I/O, so today's paper-trading cycles never block. Fixing this correctly means wrapping every synchronous executor call site in `asyncio.to_thread` (or rewriting the executors on `httpx.AsyncClient`) across 3 executor files + 2 runner files — broad blast-radius to the live order-placement path, where a wrong refactor could reorder operations around the risk gate (CLAUDE.md #3). Recommend addressing as part of the pre-live-trading validation pass (alongside Known Issue #2's API-key setup), not as a speculative refactor today. |
| 15 | `/options` live scoring's IV-quality component always uses a hardcoded `iv_rank=40.0`, never a real computed value | 🟡 MED | `backend/core/options_engine.py` — every call into `fetch_and_score_options` (market scan, by-symbol analysis, best-expiration) passes/defaults `iv_rank=40.0`; there is no code path anywhere in the file that computes a real historical-IV percentile per symbol. This silently caps/flattens the IV Quality component (25 of 100 pts) to the same "fair value" tier for every contract on every ticker, regardless of that ticker's actual current-vs-historical IV. **Disclosed 2026-06-21**: the per-contract score breakdown (`score_breakdown.iv_quality`) and the page's "How scoring works" panel (`frontend/app/options/page.tsx`) now both explicitly flag this as a flat estimate, not a computed value — so the UI no longer overstates it (CLAUDE.md #1/#5). The underlying gap — wiring a real historical-IV-percentile calculation (e.g. trailing 1Y IV distribution per symbol) into `iv_rank` — remains open; it's a **new feature** (needs a data source for historical IV and a percentile-ranking method), not a quick patch. |

### ✅ Completed in last session (June 21 2026)
- **Sidebar/tabs no longer default to collapsed.** `frontend/store/index.ts`'s `sidebarExpanded` default was
  `false` with no `persist()` middleware, so every fresh page load rendered the icon-only `w-14` sidebar
  (`Sidebar.tsx`) until a user manually expanded it — hiding the nav section labels by default. Flipped the
  default to `true`; no other code path overrides this on load, so this was a complete, one-line fix.
- **Made the live `/options` scoring methodology transparent in the UI**, instead of it being a single opaque
  0–100 number. Confirmed first that `backend/core/options_engine.py` (real yfinance chains + real Black-Scholes
  Greeks, 4-factor score: 35% signal alignment + 25% IV quality + 25% liquidity + 15% timing/DTE) — not the
  separate legacy/mock `options_recommender.py` — is what actually backs the `/options` page's four endpoints.
  `_score_contract` computed all four component scores but only ever returned the summed total, discarding the
  breakdown; changed it to return `(total, breakdown)` with a human-readable detail string per component, and
  threaded `score_breakdown` through `fetch_and_score_options`'s per-contract result dict. On the frontend, added
  a "Why this score?" expandable panel to every `OptionCard` showing the 4 weighted components as point bars with
  their reasoning, plus a page-level "How scoring works" panel (next to the Filters button) explaining the
  methodology in plain language. In the course of this, found and disclosed the Known Issue #15 `iv_rank=40.0`
  gap rather than letting the new breakdown UI silently overstate it as a computed value.

### ✅ Completed in last session (June 8 2026)
- **Fixed the actual root cause of "Waiting for price..." on `/trade`** — it was never a data problem.
  `frontend/lib/api.ts` correctly points `WS_BASE` at `ws://localhost:8000` in local dev (and Railway's
  `wss://...up.railway.app` in production), but `frontend/next.config.mjs`'s `Content-Security-Policy`
  `connect-src` directive never whitelisted `ws://localhost:8000` — only the production Supabase/Stripe/
  Polygon/Kraken/Railway/TradingView origins. The browser silently blocked the socket before it could
  open ("violates CSP directive connect-src ... blocked"), so `usePriceStream`/`useNotifications` never
  connected, `ConnectionManager.active_connections` stayed empty, the backend's broadcast loop
  (`start_price_stream`) sat idle forever (it only calls `_fetch_all_prices` when clients are connected),
  and the trade page's price/entry fields were permanently empty. Fixed by conditionally appending
  `ws://localhost:8000 http://localhost:8000` to `connect-src` only when `!isProd`, so the production CSP
  stays exactly as strict as before. Verified end-to-end in-browser via Playwright: reloading `/trade`
  now shows `Live Price: $737.55 · streaming`, `Entry Price: $737.55`, and a fully populated/enabled
  order ticket — "Notifications: connected" badge confirms the second socket too.
- **Verified the `equities_feed.py` Polygon fail-fast circuit breaker (committed 2026-06-07, untested
  end-to-end until now) is active and working exactly as designed** — once the CSP fix above let a real
  WS client connect and trigger `_fetch_all_prices` → `get_quote`, the log showed the `_unauthorized`
  flag trip immediately and every subsequent symbol fail fast (`"Polygon disabled this session — key/plan
  returned 401/403 earlier"`, DEBUG-level, ~0ms) and fall straight through to yfinance — collapsing what
  was a ~30s-per-symbol retry-and-backoff stall into a complete 6-symbol broadcast cycle every ~2.2s.
  Confirmed via direct Polygon API call that the configured key genuinely returns
  `403 {"status":"NOT_AUTHORIZED",...}` on `/v2/snapshot/locale/us/markets/stocks/tickers/{SYM}` — a
  plan/billing limitation (Polygon's free/lower tiers don't entitle real-time snapshots), not a code bug;
  upgrading the Polygon plan (or switching to a vendor whose tier covers real-time equity quotes) would
  let live quotes flow from Polygon directly, but yfinance is already filling that gap correctly and fast.
- **Fixed the most severe fabrication bug found this project: backend feeds inventing securities
  transactions and attaching them to real, named, identifiable people** (CLAUDE.md #1 & #5 — and the
  exact "defamation/credibility hazard" `alpha/page.tsx`'s own code comments warned the *frontend*
  fallback must avoid, found being violated on the *backend* end of the same pipeline).
  `backend/data/congressional_feed.py` shipped a `MOCK_POLITICIANS` list of 12 sitting members of
  Congress (Pelosi, Tuberville, Greene, etc.) and `_generate_mock_trades()` glued `np.random`-chosen
  tickers/dates/dollar-ranges onto those real names; `backend/data/insider_feed.py` did the same to 16
  real Fortune-500 executives (Nadella, Cook, Huang, Zuckerberg, Dimon, etc.) via `MOCK_INSIDERS` /
  `_generate_mock_filings()`. Both were silently served through the "live" `/api/alpha/*` endpoints with
  **no mock indicator** — and the frontend's mock-detection (`data?.trades?.length ? data.trades : null`)
  can't tell fabricated-but-non-empty data from real data, so it suppressed its own honest "SAMPLE DATA —
  NOT REAL" banner and rendered fake trades as if Nancy Pelosi or Jensen Huang had actually made them.
  Removed both generators (and their `MOCK_*`/`AMOUNT_RANGES`/`np.random` scaffolding) entirely —
  `get_recent_trades`/`get_trades_by_ticker`/`get_recent_filings`/`get_filings_by_ticker` now return
  empty frames when no API key/feed is available, letting the frontend's own honestly-fictional fallback
  (`MOCK_CONGRESS`/`MOCK_INSIDER` — "Rep. Sample A", "Sample Officer A" — with its disclosure banner)
  take over correctly. Verified live: `curl /api/alpha/congressional` → `{"trades":[],"count":0}`, and
  the browser now shows the proper amber "SAMPLE DATA — NOT REAL · Names and figures ... are fictional"
  banner with fictional rows on both tabs.
- **Fixed re-fabrication of real-but-incomplete EDGAR filings through placeholder zeros**: after the fix
  above, `insider_feed.py`'s metadata-only EDGAR fallback (`_parse_efts_metadata`, hit when Form 4 XML
  parsing fails) was returning *real* filings (real names, CIKs, dates, accession numbers) but with
  `ticker: "N/A"`, `shares: 0`, `price: 0.0`, `transaction_type: "Form 4 Filing"` for fields it
  couldn't parse — rendering as "$0.00 / N/A", indistinguishable from fabricated data. Traced the fix
  through *three* pipeline stages where `.fillna(0)` / `NOT NULL DEFAULT 0` would silently re-fabricate
  zeros even after the source emitted `None`: (1) `_parse_efts_metadata` now emits `None` /
  `"Filing only (no transaction detail)"`; (2) removed `.fillna(0)`/`.fillna(0.0)` from
  `_fetch_and_parse_filings` and both SQLite cache-read paths; (3) changed `_INSIDER_SCHEMA` to drop
  `NOT NULL DEFAULT 0`/`DEFAULT 0.0` (nullable columns) and fixed `_insert_rows` to store `None`: the
  stale 100-row cache table (old non-nullable schema) was dropped so it regenerates correctly (safe —
  10-minute-TTL regenerable cache, not user data). Verified live: real EDGAR names now show
  `ticker: null, shares: null, price: null, transaction_type: "Filing only (no transaction detail)"`,
  rendered honestly as "--" by the frontend's pre-existing null-safe cells.
- **Fixed a runtime crash on `/alpha`'s Float Analysis tab**: `TypeError: Cannot read properties of null
  (reading 'toFixed')`. Root cause: the tab's UI was built entirely around `MOCK_FLOAT`'s shape, which
  carries an "enhanced" trade-signal layer (`trade_score`, `trade_direction`, `trade_rationale`,
  `momentum_score`/`flow_score`/`squeeze_score`, `risk_level`, `institutional_pct`, `dark_pool_pct`,
  `cost_to_borrow`, `ftd_count`, etc.) that **the real `/api/float/summary` endpoint never computes** —
  it returns raw float metrics (`FloatProfileResponse`: shares outstanding, squeeze potential, liquidity
  score, ...) with no derived "signal" fields at all, and even returns `null` for `days_to_cover` /
  `relative_volume` (confirmed via curl on GME/AMC/AAPL). The naive `data?.profiles?.length ? ... : null`
  mock-check treated this real-but-incompatible response as usable, and `.toFixed()` was called directly
  on the resulting `null`/`undefined` fields. Fixed (`alpha/page.tsx` float branch of `fetchData`) by
  only treating live float data as usable when it actually carries the enhanced shape the UI renders
  (`typeof liveProfiles[0]?.trade_score === "number"`); otherwise falls back to the honestly-labeled
  `MOCK_FLOAT` + disclosure banner — same pattern as the Congressional/Insider fix above. See new Known
  Issue #14 below for the underlying gap (the "enhanced" signal layer has no real backend computation).
- **Added a missing "SAMPLE DATA — NOT REAL" disclosure to `/tape` ("Order Book & Tape")**: the entire
  Level-2 order book *and* time-and-sales tape are `Math.random()`-generated every 200-500ms — including
  stale base prices (BTC seeded at $67,250 vs. real ≈$120k) — animated continuously to *look* like a
  live exchange feed (CLAUDE.md #1/#5: a feature fintech-pro reviewers would expect to show real Level 2
  depth had **zero** mock-indicator anywhere). Added the same amber disclosure banner pattern used on
  `journal`/`heatmap`/`correlations`/`alpha`. Verified in-browser: banner renders correctly, zero new
  console errors (the WebSocket CSP errors initially observed were stale browser-cache artifacts from
  before a dev-server restart — a fresh navigation confirmed `connect-src` already includes
  `ws://localhost:8000` and the sockets connect cleanly).
- **Swept all 30+ frontend pages + shared chart/UI components for dead/placeholder/fabricated displays**
  (`grep` for `MOCK_`/`Math.random`/`Math.sin`/`generateMock`/`hardcoded`/`fabricat` across
  `frontend/app/**/page.tsx` and `frontend/components/`). Everything else checked out honest:
  `futures` (explicit "Simulated quotes — illustrative" labels), `realestate`/`taxes`/`copy`/`journal`/
  `heatmap`/`correlations`/`marketplace`/`calendar`/`track-record`/`screener`/`watchlist` (all properly
  bannered or honestly-empty), `plan` (legitimate Box-Muller Monte Carlo simulation, correctly described
  as such — not fabricated "live" data), `intel` (the `Math.cos`/`Math.sin` hits are gauge-arc polar
  coordinates, not data), `news`/`notifications` (`Math.random().toString(36)` is just React-key/ID
  generation), `TradingChart.tsx` (already shows a "SIMULATED" badge when its live-candle fetch fails
  and it falls back to `generateMockCandles`), `bot/page.tsx`'s `generateMockPositions`/
  `generateMockClosedTrades` (defined but **never called** — dead code; real `positions`/`closedTrades`
  state is populated only from `/api/bot/positions`/`/api/bot/trades` with empty-array fallbacks, so
  nothing fabricated is ever displayed — left in place per the standing "don't delete portions of the
  project" instruction since it's inert and harmless).
- **Closed the Known Issue #8 honesty gap in the bot-config UI**: the "futures" pill in
  `frontend/app/bot/page.tsx`'s asset-class switcher (~line 896) is now `disabled` with a
  `(no live feed)` badge and a tooltip explaining why ("Futures isn't tradable yet — no live futures
  price feed is wired up — would silently use a $150 mock price"), so a user can no longer start a bot
  on an asset class that has no real price feed (`autobot.py` routes futures roots through the equity
  feed and falls back to a fabricated $150 quote — see Known Issue #8). Verified via Playwright: button
  reads "futures (no live feed)", is visibly disabled, click is blocked, zero new console errors.
- **Closed the Known Issue #9 honesty gap (option b — docs, not a rewrite)**: added prominent
  "NOT YET WIRED INTO THE LIVE PATH" warning paragraphs to the docstrings of `spine.py`, `router.py`,
  `agents/risk.py`, and `agents/execution.py`, each naming the real live gate (`autobot.py`'s
  `_ApiRunner`/`LiveRunner` + `RiskEngine`/`PortfolioEngine`) so a reviewer can no longer mistake this
  carefully-built-but-dormant agent-spine risk pipeline for the active risk gate. Pure docstring edits —
  verified syntactically valid via `ast.parse()`, no runtime behavior changed, no restart needed.
- **Confirmed the project IS deployed to Vercel** at https://app.lumare.io (`lumare-frontend` project,
  ~15 Ready/Production deploys per `vercel ls`, most recent ~5h old at the time of checking) — corrected
  the stale "Not yet deployed" / "Vercel ... not live yet" notes in the tech-stack table (§3) and Known
  Issue #3. Outstanding: Supabase + Stripe are still not live, and today's session's fixes remain
  uncommitted locally — they need to be committed and pushed before they reach production.

### ✅ Completed in last session (June 7 2026)
- Shared AccountLedger (portfolio_snapshots-backed) wired through manual paper-order endpoints + RiskEngine veto
- Term Structure panel: real CME contract-calendar data with honest "forward quote unavailable" empty state
- COT Positioning panel: real CFTC Commitment of Traders data via free Socrata API, correctly routed per
  report type (TFF for financials, Disaggregated for commodities) — no false-equivalence label normalization
- **Fixed dead daily-loss-cap circuit breaker**: `RiskEngine.get_daily_pnl` was calling
  `Storage.get_daily_pnl(date.today())` — a 1-arg call into a `(start, end)`-range method, raising a
  `TypeError` silently swallowed by a bare `except: pass`, permanently returning `0.0`. The breaker had
  never fired. Fixed to query the correct UTC day range and aggregate the returned DataFrame; added a
  regression test (`test_get_daily_pnl_reads_from_storage_when_cache_is_cold`) that exercises the cold-cache
  storage path directly (the existing test only ever hit the cache via `update_daily_pnl`, which masked the bug)
- **Fixed critical SL/TP enforcement gap**: `PortfolioEngine` (the correct, fully-built position-lifecycle
  manager — `add_position`/`manage_stops`/`manage_take_profits`/`close_position`) was never wired into
  `LiveRunner`/`_ApiRunner`. `_manage_positions` was a stub (`pass`), so live/paper positions were opened
  but their stops and take-profits were never enforced — a direct violation of CLAUDE.md #3 ("risk engine
  vetoes everything"). Wired `PortfolioEngine` into both runner paths, rewrote `_manage_positions` to
  submit real closing orders on stop/TP triggers, added partial-TP PnL accumulation across slices
  (`_partial_realized_pnl`) and `_close_trade_record` to finalize trade rows on full close. Verified
  end-to-end on both `LiveRunner` and `_ApiRunner` with a 3-stage smoke test (TP1 partial → TP2 partial →
  trailing-stop full close): final row `status=CLOSED`, `pnl` matched the sum of all partial fills exactly.
- **Fixed dishonest VaR/correlation risk-check reporting**: `RiskEngine.approve_trade` always appended
  `"var_limit"`/`"correlation_limit"` to `checks_passed` even when `portfolio_returns`/`returns_by_symbol`
  were `None` (the production default — neither runner ever supplies return-series data) — fabricating a
  "passed" result for a check that never ran (CLAUDE.md #1/#5). Added `RiskDecision.checks_skipped` and
  `TradeExplanation.risk_checks_skipped` so the engine and the "Why?" panel now honestly report these
  checks as **not evaluated** (with a skip reason) rather than claiming they passed.
- **Fixed futures contract-multiplier gap**: `RiskEngine.calculate_position_size`, `PortfolioEngine`
  (PnL calc), and `PaperSimulator` all treated futures 1:1 like equities/crypto — a $1.00 move on ES
  (worth $50/contract) would size positions ~50x too large and misstate PnL by the same factor (1000x
  for CL). Added `get_contract_multiplier` / `FUTURES_MULTIPLIERS` to `asset_profiles.py` (mirrors the
  already-vetted CME specs in `frontend/lib/futuresSpecs.ts`) and wired it through sizing, notional-value
  capping, and realized/unrealized PnL in all three engines. Verified: ES sizing now produces correctly
  dollar-risk-scaled contract counts, and a 10-point ES move now nets exactly `contracts × 10 × $50`.
  See Known Issue #8 — the futures *data path* is still non-functional scaffolding (routes through the
  equity feed → mock $150 price), so this fix alone doesn't make futures paper-tradable yet.
- **Fixed live-trading order placement always reporting success**: `live/page.tsx::placeOrder` declared
  "Order submitted successfully" unconditionally — `apiFetch` swallows HTTP errors (403/503/5xx from
  `/api/broker/order`, e.g. no credentials, kill-switch active, broker rejection) into `null` rather than
  throwing, so the `catch` branch was unreachable and a *rejected* order was reported as filled (CLAUDE.md
  #5 — a user could believe a real-money position exists when it doesn't). Now checks
  `res?.status === "submitted"` and shows "Order rejected" otherwise.
- **Fixed fabricated live-price broadcasts**: the WebSocket price stream (`websocket.py::_fetch_all_prices`)
  fell back to `CryptoFeed._generate_mock_ticker` — pure `np.random` noise around a hardcoded `$50,000`
  BTC base (real BTC ≈ $120k) — broadcasting it with the identical schema as real Kraken/CoinGecko data and
  the same "LIVE" indicator on the `trade` page (CLAUDE.md #1 — fabrication on the live trade-entry pricing
  path). Now omits the symbol from the broadcast when both real feeds fail; the frontend already renders
  "--"/"Waiting for price..." and disables order entry honestly when a price is absent.
- **Fixed fabricated $0.00 price placeholders**: `/api/markets/prices` returned **HTTP 200** with
  `PriceData(price=0.0, ...)` — schematically identical to a real $0 quote — whenever Kraken or yfinance
  failed, hiding the backend failure inside an apparently-successful response (CLAUDE.md #1/#5). `watchlist`/
  `screener` happened to filter `price > 0` as incidental defense, but any other consumer would silently
  treat $0.00 as real. Now omits the symbol from the response and logs a warning instead.
- **Fixed chatbot fabricating a market regime**: `/api/chat`'s regime-query handler returned
  `"RISK_ON (estimated)"` plus a confident "Full deployment active — trend + momentum strategies running"
  whenever the real `Storage.get_latest_regime` lookup raised — inventing a directionally-significant
  trading signal a user could act on (CLAUDE.md #1, the exact fabrication the principle exists to prevent).
  Now returns an honest "Regime data isn't available right now" when the lookup fails or has no data.
- **Fixed silently-honest-looking Daily P&L on the Risk dashboard**: `app.py::_compute_daily_pnl` collapsed
  *every* exception (bad query, schema mismatch, DB lock) to `0.0`, rendering a calm green "$0.00 OK" tile
  indistinguishable from "flat day, no losses" — the same failure shape as the daily-loss-cap bug fixed
  earlier this session in `RiskEngine.get_daily_pnl` (a separate, parallel implementation). Now returns
  `None` on query failure (vs. `0.0` for a genuine no-trades day) and the dashboard shows `status="unknown"`
  / `--` instead of fabricating a clean number.
- **Fixed unenforced position-cap guardrail**: `get_status()` displayed `"max_concurrent_positions"` and
  the activity log announced `"max {N} concurrent positions"`, but neither `_ApiRunner._process_symbol`
  (autobot.py) nor base `LiveRunner._process_symbol` (runner.py) ever checked it — the bot could open
  unlimited concurrent positions AND stack unlimited duplicate positions on the same symbol every cycle
  (a configured-but-bypassable limit, violating CLAUDE.md #3 and #5). Added two checks before scoring/
  proposal generation in both runners: (1) skip the symbol if `portfolio_engine.open_positions` already
  contains a position for it — for `_ApiRunner`, options positions are keyed by their OCC contract id, so
  the check maps each open position back to its underlying via `_contract_meta` before comparing; (2) skip
  if `len(open_positions) >= max_concurrent` (the configured `self._config["max_concurrent"]`, default 3).
  Both skips log via `_log_activity`/`logger` so the operator can see *why* a high-scoring signal didn't
  fire (CLAUDE.md #5 — honesty). Verified the duplicate-symbol check, the options underlying-mapping, and
  the cap threshold all trip correctly with a smoke test; full suite (40 tests) passes.
- **Added honest "SAMPLE DATA — NOT REAL" labeling to four pages that fabricated data without disclosure**
  (CLAUDE.md #1/#5 — "if data is mock or false, it is bc it is currently a placeholder"; the standing
  instruction is to *label* placeholders honestly, not delete them, until live data is wired):
  - `journal/page.tsx`: the entire "Trade Journal" (47 procedurally-generated trades, P&L, win rate,
    equity curve, streaks) had **zero** mock-data labeling anywhere in the rendered UI — added a banner
    matching the established pattern from `calendar`/`copy`/`taxes`/`realestate`.
  - `heatmap/page.tsx`: subtitle claimed **"Real-time sector performance"** for fully `Math.sin`-seeded
    fabricated data, which was additionally re-generated every 4 seconds with the code comment "slight
    drift … for realism" — i.e. deliberately animated to *look* live. Removed the fake-drift interval
    (and its now-unused `tick` state), changed the subtitle to "Illustrative sector layout", and added
    a SAMPLE DATA banner.
  - `correlations/page.tsx`: "Correlation Matrix", "Sector Rotation", and "Pivot Signals" (with an
    "N ACTIVE" badge implying live-detected signals) were 100% `Math.sin`/`Math.random`-seeded with no
    label — added a SAMPLE DATA banner and changed the badge to "N SAMPLE". **Note**: real backend
    endpoints already exist and are unused — `/api/risk/correlation` (real pairwise portfolio
    correlation) and `/api/macro/sector-rotation` (real regime-based sector scoring, the Yield Compass
    framework) — wiring the page to them would be the proper fix but requires reshaping these three
    panels around real response contracts (a **new feature**, needs sign-off on the redesign).
  - `alpha/page.tsx` "Trade Setup" panel: rendered invented entry/stop/target dollar levels
    (`market_cap ÷ (float_shares × 1.2)` as a price proxy + synthetic ATR) as if they were real signal
    output — and critically, this ran for *every* row regardless of the page's existing `usingMock`
    banner (i.e. fabricated levels were shown even on real float-profile data). Added an inline
    "Illustrative — derived, not a live signal" tag plus a one-line explanation of the approximation,
    so it's honestly scoped independently of the mock-data banner above it.
- **Fixed guaranteed `AttributeError` self-triggering the kill-switch on every bot run**: `_ApiRunner._run_cycle`
  (`autobot.py:172-176`) reads/appends `self._equity_history` (for the equity curve, peak/drawdown tracking,
  and the chat-assistant's portfolio summary at lines 435,448,452,460,542,1046,1049,1073) but it was **never
  initialized** anywhere — not in `_ApiRunner.__init__`, `LiveRunner.__init__`, or any parent class (confirmed
  by exhaustive grep for `_equity_history\s*=` across `autobot.py`/`runner.py`/`watchdog.py`; `watchdog.py`
  only ever read it via defensive `hasattr()` checks — the tell that nobody else initialized it either).
  Since `dict.get(key, default)` eagerly evaluates its default argument, line 172
  (`portfolio.get("total_value", self._equity_history[-1])`) raised `AttributeError:
  '_ApiRunner' object has no attribute '_equity_history'` on the **very first cycle** of every bot run —
  caught by the bare `except Exception` in `_run_cycle`'s symbol loop, but the *portfolio-snapshot* block
  sits outside that try, so the exception would propagate up and could repeatedly trip the kill-switch.
  Verified empirically with an isolated smoke test (instantiate `AutoBot`, call `_run_cycle()` directly) —
  confirmed the `AttributeError` fires pre-fix and the cycle completes cleanly post-fix. Fixed by seeding
  `self._equity_history: List[float] = [self.executor.initial_capital]` immediately after `super().__init__()`
  in `_ApiRunner.__init__` (matches the `100_000.0` fallback pattern already used at line 543 and the
  `PaperSimulator`/`LiveRunner` default starting balance).
- **Fixed unbounded `_RATE_BUCKETS` growth**: `rate_limit()`'s per-`(ip, path)` token-bucket dict
  (`app.py:137`) evicted *expired entries within* each bucket but never removed emptied buckets themselves —
  every distinct `(client_ip, route)` pair ever seen accumulated a permanent (if empty) dict entry for the
  life of the process, a slow unbounded memory leak on a public-facing API. Now prunes empty buckets
  (other than the one just touched) on each rate-limit check.
- **Fixed WebSocket broadcast iterating a mutable set across `await` boundaries**: both `ConnectionManager.broadcast`
  (`websocket.py:35`, price stream) and the notification manager's `broadcast` (`websocket.py:147`) iterated
  `self.active_connections` directly while `await`ing each `send_text` — a concurrent `connect()`/`disconnect()`
  during that window would raise `RuntimeError: Set changed size during iteration` and abort the broadcast
  mid-flight (silently dropping it for all remaining clients, not just the one that connected/disconnected).
  Now iterates a `list(...)` snapshot, which is safe under concurrent mutation.
- Audited and **documented (did not modify)** two further Phase-6 findings where a "fix" would either corrupt
  data or carry too much blast-radius for a speculative change: **Known Issue #12** (`_paper_closed_trades`
  unbounded in-memory growth — capping it would corrupt the running P&L total that depends on full history;
  needs a persistence-model redesign) and **Known Issue #13** (synchronous `httpx.Client` calls block the
  event loop inside async cycle paths when live executors are active — currently latent because the platform
  is paper-only and `PaperSimulator` has no network I/O; a correct fix touches 5 files on the live order path).

### ✅ Completed (May 31 2026)
- Intel page: full 7-tab analysis (Signal gauge, Trend, Momentum, ICT Structure, Flow, Macro, Why?)
- Home dashboard: live regime widget, bot status, real signal feed, market pulse bar, no fake data
- Flow page: replaced fake dark pool/institutional data with real API calls + honest empty states
- Watchlist: replaced price simulation with real Kraken/Polygon prices
- Trade page: signal pre-fill button for order tickets
- Supabase auth + Stripe billing code complete (needs configuration)
- CI/CD + pre-commit hooks + test suite (risk engine forbidden paths)
- Scoring engine: weight rebalancing enabled, score_best_direction() added
- CLAUDE.md, .claude/agents/, vercel.json, SETUP_GUIDE.md, DEPLOY.md

---

## 11. LOCAL DEV QUICK-START

```bash
# Backend
cd backend
pip install -r requirements.txt
cp ../.env.example ../.env   # fill in keys
uvicorn api.app:app --reload --port 8000

# Frontend
cd frontend
npm install
NEXT_PUBLIC_API_URL=http://localhost:8000 npm run dev
# → http://localhost:3000
```

Windows one-liner: `start-lumare.bat` (launches both in separate terminals)
