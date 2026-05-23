# Auto-Fibonacci

Server-side mirror of `pinescripts/auto_fib.pine`. Computes swing high/low
over a configurable lookback, then returns the classic retracement set +
extensions. Used both as a panel (`FibLevelsPanel`) and as overlay price
lines on the native chart (`LightweightFibChart`).

## Output shape

```json
{
  "symbol":      "BTCUSDT",
  "timeframe":   "1d",
  "lookback_bars": 60,
  "swing_high":  78320.68,
  "swing_low":   62553.19,
  "current_price": 75672.45,
  "direction":   "up",
  "diff":        15767.49,
  "levels": [
    { "name": "0%",    "ratio": 0.000, "price": 78320.68, "color": "#e05252" },
    { "name": "23.6%", "ratio": 0.236, "price": 74599.55, "color": "#f59e0b" },
    { "name": "38.2%", "ratio": 0.382, "price": 72297.50, "color": "#f59e0b" },
    { "name": "50%",   "ratio": 0.500, "price": 70436.93, "color": "#22c55e" },
    { "name": "61.8%", "ratio": 0.618, "price": 68576.37, "color": "#22c55e" },
    { "name": "78.6%", "ratio": 0.786, "price": 65927.43, "color": "#3b82f6" },
    { "name": "100%",  "ratio": 1.000, "price": 62553.19, "color": "#3b82f6" }
  ],
  "extensions": [
    { "name": "127.2%", "ratio": 1.272, "price": 82609.44 },
    { "name": "161.8%", "ratio": 1.618, "price": 88064.99 },
    { "name": "200%",   "ratio": 2.000, "price": 94088.17 }
  ],
  "current_zone": { "name": "23.6%", "lower": 74599.55, "upper": 78320.68 },
  "nearest_level": { "name": "23.6%", "price": 74599.55, "distance_pct": 1.42 }
}
```

## API

```
GET /api/fibonacci/{symbol}?lookback=60&tf=1d&direction=auto
```

Query params:

| Name | Type | Default | Notes |
|---|---|---|---|
| `lookback` | int 10..500 | 60 | Number of bars to scan for swing high/low. |
| `tf` | str | `1d` | Bar timeframe. Values: `1M` `5M` `15M` `30M` `1H` `4H` `1D` `1W`. |
| `direction` | `auto` \| `up` \| `down` | `auto` | `up` anchors levels at swing high (retracing down). `auto` picks based on where the current price sits in the range. |

Note: the endpoint param is **`tf`**, not `timeframe`. Historically frontend
code had both — standardized on `tf=` across `LightweightFibChart.tsx` and
`FibLevelsPanel.tsx` on 2026-04-19.

## Frontend

Two surfaces:

1. **`FibLevelsPanel`** (`frontend/components/FibLevelsPanel.tsx`) —
   collapsible panel below the chart showing all levels with copy-to-
   clipboard, golden-pocket highlight, and a "nearest level" readout.

2. **`LightweightFibChart`** (`frontend/components/charts/LightweightFibChart.tsx`)
   — native lightweight-charts candle view with every fib level rendered as
   a `createPriceLine` horizontal line directly on the chart. This is what
   the `φ Fib` toggle on the trade-page chart swaps in, because the
   TradingView embed widget can't accept custom drawings.

## Code

- `backend/api/app.py::get_fibonacci_levels` — endpoint implementation.
- `pinescripts/auto_fib.pine` — TradingView-side equivalent.
- `frontend/components/charts/LightweightFibChart.tsx` — client overlay.
