# Lumare

**Institutional-grade autonomous multi-asset trading platform.** Python/FastAPI
backend + Next.js 14 frontend + Zustand + SQLite + Electron launcher.

> **Status:** Phase 4.6 closure in progress. See
> [`docs/ROADMAP.md`](./docs/ROADMAP.md) for the single source of truth on
> what's shipped, what's partial, and what's blocked.

---

## Quick start

```bash
# 1. Install backend deps
pip install -r backend/requirements.txt

# 2. Install frontend deps
cd frontend && npm install && cd ..

# 3. Launch the desktop app (spawns backend + frontend + Electron window)
./Lumare.bat          # Windows
# equivalent on macOS/Linux: cd electron && npx electron .
```

`Lumare.bat` auto-cleans any zombie processes on ports 3000-3005 and 8000
before launch, so you won't have to debug stuck-loading Electron windows.

**Or** run the two servers yourself:

```bash
# Terminal 1 — backend
python -m uvicorn backend.api.app:app --port 8000 --reload

# Terminal 2 — frontend
cd frontend && npm run dev

# Open http://localhost:3000
```

---

## Architecture (3,000-ft view)

```
┌──────────────────┐    WebSocket: /ws/prices     ┌──────────────────┐
│   Next.js UI     │ ◄─────────────────────────►  │   FastAPI        │
│   (frontend/)    │    REST: /api/*              │   backend/api/   │
│   Zustand store  │                              │   app.py         │
└────────┬─────────┘                              └────────┬─────────┘
         │                                                  │
         │ localStorage for UI-only state                   │
         ▼                                                  ▼
   holdings, watchlists,                        ┌──────────────────────┐
   active agent, etc.                           │   LumareEngine        │
                                                │   (backend/main.py)   │
                                                │                       │
                                                │   ├─ RegimeClassifier │
                                                │   ├─ ScoringEngine    │
                                                │   ├─ RiskEngine       │
                                                │   ├─ PortfolioEngine  │
                                                │   ├─ EquityGovernor   │
                                                │   ├─ DataAggregator   │
                                                │   └─ LiveRunner       │
                                                └───────────┬──────────┘
                                                            │
                                    ┌───────────────────────┼───────────────────────┐
                                    ▼                       ▼                       ▼
                            ┌──────────────┐       ┌──────────────┐        ┌─────────────┐
                            │  SQLite       │      │  Kraken       │        │  yfinance    │
                            │  data/        │      │  (crypto     │        │  (equity     │
                            │  lumare.db    │      │   ticker)    │        │   fallback) │
                            └──────────────┘       └──────────────┘        └─────────────┘
```

### Canonical code paths (as of 2026-04-19)

| Concern | File | Notes |
|---|---|---|
| Top-level engine | `backend/main.py` → `LumareEngine` | Instantiates every sub-engine. |
| Regime state | `backend/core/regime_engine.py` → `RegimeClassifier` | 6 states, confirmation-bar hysteresis, calibration-aware. |
| Signal scoring | `backend/core/scoring_engine.py` → `ScoringEngine` | 5 components + V4 logistic calibrator. |
| Risk | `backend/core/risk_engine.py` → `RiskEngine` | Position sizing + kill switch + daily loss cap. |
| Backtesting | `backend/backtest/replay_engine.py` → `ReplayEngine` | Bar-by-bar, no look-ahead. |
| Live runner | `backend/live/runner.py` → `LiveRunner` | Scanner cron + auto-execute gate. |
| FastAPI | `backend/api/app.py` | 60+ routes, grouped by section banner. |
| WebSocket | `backend/api/websocket.py` | Price stream, Kraken primary / CoinGecko fallback. |

### Deprecated / dormant

- `backend/api/simple_server.py` — duplicate of `app.py`, slated for deletion.
- `backend/orchestrator/` — parallel bus/agent design, not wired in. See
  [`backend/orchestrator/DORMANT.md`](./backend/orchestrator/DORMANT.md).
- `lumare_engine.py` (repo root) — V1 monolith. `lumare_engine_v3.py` is the
  current head. The V1 file is still read by a few legacy routes; planned
  removal in Phase 6.

---

## Subsystem docs

In addition to [`docs/ROADMAP.md`](./docs/ROADMAP.md), each subsystem has its
own deep-dive document under [`docs/`](./docs/):

- [`NOTIFICATIONS.md`](./docs/NOTIFICATIONS.md) — 8 event types × 4 channels
  (Discord / SMS / stdout / audit log).
- [`SAFETY_RAILS.md`](./docs/SAFETY_RAILS.md) — per-trade cap, daily loss cap,
  circuit breaker, live kill switch, symbol blocklist.
- [`SCANNER_CRON.md`](./docs/SCANNER_CRON.md) — async scanner loop, dedupe
  window, auto-execute gate.
- [`FIBONACCI.md`](./docs/FIBONACCI.md) — Auto-Fib engine backing
  `/api/fibonacci/` and the `LightweightFibChart` overlay.
- [`V4_CALIBRATOR.md`](./docs/V4_CALIBRATOR.md) — logistic calibrator, 2/6
  shippable combos, OOS edge lift methodology.
- [`BROKERS.md`](./docs/BROKERS.md) — broker integration layer, Fernet key
  storage, Alpaca paper trading flow.

---

## Development

### Run tests

```bash
pytest                    # discovers tests/ via pytest.ini
```

Currently 18 tests covering the regime classifier, the bounded-confidence
aggregator, and the kill-switch / daily-loss-cap rails. Runs in <1s.

### Type-check the frontend

```bash
cd frontend && npx tsc --noEmit --project tsconfig.json
```

### CI

[`.github/workflows/test.yml`](./.github/workflows/test.yml) runs on every
push/PR: backend tests on Python 3.11 + 3.12, and a `tsc --noEmit` + `next
build` smoke for the frontend.

### Running a single-symbol backtest

```bash
python scripts/backtest_single.py BTCUSDT 2025-04-19 2026-04-19
python scripts/backtest_single.py SPY    2025-04-01 2026-04-01
```

### Loading fresh historical data

```bash
python scripts/load_historical_data.py   # ccxt + Binance, 1Y of 5M candles
```

---

## API surface

The backend exposes ~60 routes. The most useful ones:

| Route | Purpose |
|---|---|
| `GET  /api/health` | liveness |
| `GET  /api/system/status` | engine + data freshness |
| `GET  /api/markets/candles/{symbol}` | OHLCV, storage → yfinance fallback |
| `GET  /api/scoring/compute/{symbol}` | live signal score |
| `GET  /api/fibonacci/{symbol}` | Auto-Fib levels |
| `GET  /api/scanner/scan` | sweep universe for setups |
| `POST /api/agent/strategy` | Claude-powered strategy agents |
| `GET  /api/brokers/list` | broker catalog + connection state |
| `POST /api/brokers/alpaca/connect` | save + validate Alpaca keys |
| `POST /api/brokers/alpaca/orders` | place order (paper or live) |
| `WS   /ws/prices` | live price stream |

Open `http://localhost:8000/docs` with the backend running for the full
Swagger UI.

---

## Frontend pages

Every nav item in `frontend/components/layout/Sidebar.tsx` is a working page:

**Core:** Discover · Trade · Bot · Portfolio · Analyze
**Markets:** Charts · Watchlist · Screener · Heatmap · Flow · Options · Futures
**Tools:** AI Agents · Hedge · News · Macro · Alpha · Correlations · Journal ·
Calendar · Alerts · Risk · Plan · Brokers · Settings

Pages under Phase 9 (Taxes / Real Estate) exist in `frontend/app/` but are
hidden from the sidebar until their backends are wired up.

---

## License

Proprietary — all rights reserved by the project owner.
