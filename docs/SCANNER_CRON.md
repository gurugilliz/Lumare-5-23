# Scanner Cron

The scanner is an async background task that sweeps the configured universe
on a fixed interval, scoring every symbol and surfacing setups to the UI.
Optionally it can auto-execute the top setups — gated by every safety rail.

## Flow

```
┌──────────────────┐
│  FastAPI app     │
│  starts          │
└────────┬─────────┘
         ▼
┌──────────────────┐       ┌──────────────────────┐
│  LiveRunner.     │       │  For each symbol in  │
│  start_scanner() │─────► │  universe:           │
└──────────────────┘       │   1. fetch candles   │
                           │   2. compute score   │
                           │   3. dedupe          │
                           │   4. (maybe) execute │
                           └──────────────────────┘
```

## Config knobs (in `Settings.scanner`)

| Key | Default | Meaning |
|---|---|---|
| `scanner.enabled` | `true` | Master toggle. |
| `scanner.interval_seconds` | `300` | How often to sweep. |
| `scanner.universe` | 30 tickers | Which symbols to scan. |
| `scanner.min_score` | `65` | Min composite score to surface. |
| `scanner.auto_execute` | `false` | If `true`, execute top setups. |
| `scanner.dedupe_window_minutes` | `60` | Don't re-surface the same symbol+direction within N minutes. |

## Dedupe

Each (symbol, direction) tuple is keyed with a last-seen timestamp. If the
scanner produces a repeat signal within `dedupe_window_minutes`, the signal is
dropped before it hits the notifications engine or execution path. This
prevents spamming alerts every loop for the same setup.

## Auto-execute gate

Even with `scanner.auto_execute = true`, every order still passes through:

1. **Kill switch** check (must be inactive)
2. **Daily loss cap** check
3. **Circuit breaker** check
4. **Symbol blocklist**
5. **Per-trade position cap** sizing

See [SAFETY_RAILS.md](./SAFETY_RAILS.md) for details.

## API

```
GET  /api/scanner/scan?universe=...&min_score=65&tf=1d&limit=50
POST /api/scanner/start        # starts the cron (no-op if already running)
POST /api/scanner/stop
GET  /api/scanner/status
```

## Frontend

- `/bot` page shows live scanner feed.
- `frontend/components/ScannerFeed.tsx` component renders the SSE stream.

## Code

- `backend/live/runner.py::LiveRunner` — the cron host.
- `backend/api/app.py` — scanner control + scan endpoints.
- `backend/scheduler/` — async task plumbing.
