# Lumare — Capital Intelligence Platform

> **Bloomberg Terminal × Renaissance Technologies × Stripe — for capital allocation.**
> A vertically integrated market intelligence, autonomous trading bot, and portfolio platform
> built from scratch in Python + Next.js.

**Built by [Blake Holley](https://github.com/BlakeFrontier42)**  
`blake.frontierlabs@gmail.com`

---

## What This Is

Lumare is a **full-stack institutional-grade trading platform** with:

- **Multi-signal intelligence engine** — 5 concurrent analytical engines (Trend, Momentum, ICT Structure, Flow, Macro) composited into a 0–100 conviction score with full explainability
- **Autonomous trading bot** — paper execution with real-time risk management, per-regime gating, and circuit breakers
- **7-tab Intel analysis** — Signal, Trend, Momentum, Structure, Flow, Macro, and "Why?" tabs — no black box
- **Risk War Room** — institutional VaR (3 methods), stress tests (2008/2020/2022), correlation matrix
- **Macro Portfolio-Builder** — regime-driven allocation guidance for all 6 regime states
- **Unified wealth dashboard** — live prices, signal feed, bot status, portfolio KPIs
- **Supabase auth + Stripe billing** — production-ready multi-user architecture

Every performance number displayed traces to a real computation or is labeled **SAMPLE / NOT REAL**. No fabricated data anywhere in the stack.

---

## Architecture

```
Frontend (Next.js 14, TypeScript, Tailwind v4)
└── 30+ pages: Home, Intel (7-tab), Macro, Bot, Risk, Trade, Flow, Watchlist, Plan, ...
└── Supabase auth (prod) / local JWT fallback (dev)
└── Stripe billing: Core free / Wealth $49 / Private $199

Backend (Python, FastAPI)
└── Signal engines: Trend, Momentum, ICT Structure, Flow, Macro
└── Risk engine: VaR, drawdown circuit breakers, heat limits, kill switch
└── Execution: PaperSimulator, Alpaca (paper/live), Blowfin (paper/live)
└── 50+ API endpoints + WebSocket streaming
└── Orchestrator: AI agent spine (autobot, bus, router)

Data layer
└── SQLite (dev) / Postgres (prod, via Supabase)
└── Feeds: Kraken (crypto, free), Polygon (equity), FRED (macro), Quiver Quant (congressional/insider)
└── Optional: Unusual Whales (options flow), Blowfin (crypto perps)
```

---

## Backtest Results — The Honest Numbers

**The strategy has not yet passed validation. There is no validated edge in this build.**

An earlier version of this README cited "PF 1.93 / DD 2.6%" from Phase 4.6 as validated.
That claim is withdrawn: the underlying data was wiped and cannot be reproduced, the run
likely used synthetic candles, the regime classifier was silently broken during it, and the
take-profit ratio had been tuned on the same data. Full post-mortem:
`docs/PF_INVESTIGATION_REPORT.md`. Full audit: `docs/AUDIT_2026-06-10.md`.

Current results on real exchange data, using the **v2 honest execution model**
(2026-06-10: next-bar-open fills, gap-aware stops, perp funding, production RiskEngine
in the loop — see `docs/PARAMS_MANIFEST.md` §2; older runs were systematically flattered
by look-ahead fills and missing funding costs):

| Run (v2 engine) | Trades | Win Rate | PF | Sharpe | Max DD | Ann. | Gates |
|-----|-------:|---------|-----|--------|--------|------|-------|
| QQQ 5-year (2021–2026) | 61 | 41.0% | 1.20 | −0.84 | 7.3% | +1.3% | FAIL |
| SPY 5-year (2021–2026) | 52 | 32.7% | 0.90 | −1.65 | 8.2% | −0.2% | FAIL |
| BTC 2.4-year (2024–2026) | 187 | 27.3% | 0.67 | −1.96 | 33.8% | −14.2% | FAIL |
| ETH 2.4-year (2024–2026) | 192 | 33.3% | 0.92 | −0.77 | 22.3% | −4.3% | FAIL |

What this means: the signal does not predict — winners' and losers' average entry scores
differ by under 1.5 points, and once perp funding and honest stop fills are charged, the
crypto book bleeds. Per-engine attribution tooling (`scripts/engine_attribution.py`) now
exists to find which engines carry signal and which add noise. That research is the
current focus; nothing ships on performance claims until the gates pass out-of-sample.

**No paper deployment until all 16 validation gates pass on out-of-sample data.
No live money in this build.**

---

## Quick Start

```bash
# Clone
git clone https://github.com/BlakeFrontier42/lumare-project
cd lumare-project

# Backend
cd backend
pip install -r requirements.txt
cp ../.env.example ../.env   # fill in API keys (see docs/SETUP_GUIDE.md)
uvicorn api.app:app --reload --port 8000

# Frontend (separate terminal)
cd frontend
npm install
NEXT_PUBLIC_API_URL=http://localhost:8000 npm run dev
# → http://localhost:3000
```

Windows: double-click `start-lumare.bat`

---

## Key Pages

| Page | Description |
|------|-------------|
| `/` | Dashboard — market pulse, regime, bot status, signal feed |
| `/intel` | 7-tab analysis: Signal gauge, Trend, Momentum, ICT Structure, Flow, Macro, Why? |
| `/bot` | Autonomous bot control — start/stop, live positions, P&L, signals |
| `/macro` | Regime detection + regime-driven portfolio allocation |
| `/risk` | War Room — VaR (3 methods), stress tests, correlation matrix |
| `/trade` | Paper order tickets with signal pre-fill from the intelligence engine |
| `/plan` | Monte Carlo sim, Compound Calculator, Tax Optimizer, Financial Goals |
| `/flow` | Options flow, float analysis, congressional trades, insider Form 4 |
| `/watchlist` | Live prices from Kraken/Polygon with sortable data grid |

---

## Safety Architecture

The live-trading gate requires **all three** simultaneously:
1. `LUMARE_ALLOW_LIVE=1` in environment
2. Exchange API key + secret configured
3. `mode="live"` passed to the executor at runtime

Without all three, every order goes to the paper simulator. This is enforced in code and tested with mandatory CI tests that prove forbidden paths (averaging down, martingale, revenge sizing) are unreachable.

---

## Tech Stack

| Layer | Stack |
|-------|-------|
| Frontend | Next.js 14 App Router, TypeScript strict, Tailwind CSS v4 |
| State | Zustand, Zod validation |
| Charts | lightweight-charts v4 (TradingView widget for charts) |
| Auth | Supabase (prod) / local JWT (dev) |
| Billing | Stripe checkout + webhooks |
| Backend | Python 3.11, FastAPI, Uvicorn |
| Technical analysis | pandas-ta, numpy, scipy |
| Exchange APIs | ccxt (Blowfin), alpaca-py, yfinance |
| AI | Anthropic Claude (orchestrator agent spine) |
| Database | SQLite (dev) / Postgres/Supabase (prod) |
| Hosting | Vercel (frontend) + Railway/Fly/Render (backend) |
| CI/CD | GitHub Actions — lint, typecheck, tests, secret scan, fake-data guard |

---

## Environment Setup

See `docs/SETUP_GUIDE.md` for step-by-step API key setup.
See `docs/DEPLOY.md` for full production deployment (Vercel + Railway + Supabase + Stripe).

Key vars (copy `.env.example` → `.env`):
```
LUMARE_ALLOW_LIVE=0         # never flip without human review + legal clearance
POLYGON_API_KEY=            # equity prices (free tier available)
FRED_API_KEY=               # macro data (free)
QUIVERQUANT_API_KEY=        # congressional/insider (free tier)
ANTHROPIC_API_KEY=          # AI agent spine
NEXT_PUBLIC_SUPABASE_URL=   # auth + database (production)
STRIPE_SECRET_KEY=          # billing (production)
```

---

## Compliance

Several features carry regulatory weight. Per `CLAUDE.md §7`, these are **built up to the line but not crossed**:
- Managed AUM / Proprietary Fund → adviser/fund registration required
- Strategy Marketplace signals + revenue share → advertising rule compliance required
- Live order execution with customer funds → custody + brokerage rules required

Code comments throughout mark these gates: `# COMPLIANCE GATE:`

---

## Project Status

**Phase 1 (Crypto research foundation):** 🟡 Engine built; strategy NOT yet validated (see Backtest Results above)  
**Phase 2 (Platform):** 🟡 In progress — auth enforced on all trading endpoints; Supabase/Stripe provisioning pending  
**Phase 3 (Intelligence surfaces):** 🟡 Built — wiring real API keys unlocks live data  
**Phase 4 (Expansion):** 🔴 Blocked — equity/options validation required before exposure  

The current blocker for paper deployment is signal quality: no tested configuration passes
the validation gates on a large out-of-sample sample. See `docs/AUDIT_2026-06-10.md` Phase C.

---

*Built solo. All code, architecture, and system design by Blake Holley.*
