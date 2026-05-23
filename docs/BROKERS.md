# Brokers

User-owned broker integrations for order execution. The `/brokers` page lets
users connect brokerage accounts; credentials are encrypted at rest using
Fernet (AES-128 CBC + HMAC).

## Status matrix

| Broker | Status | Paper | Docs |
|---|---|---|---|
| **Alpaca** | ✅ LIVE | ✅ yes | https://alpaca.markets/docs |
| Public | 🟡 UI placeholder | — | https://public.com/ |
| tastytrade | 🟡 UI placeholder | — | https://developer.tastytrade.com/ |
| Coinbase Advanced | 🟡 UI placeholder | — | https://docs.cdp.coinbase.com/advanced-trade/docs/welcome |
| Interactive Brokers | 🔜 coming soon | ✅ yes (when wired) | https://www.interactivebrokers.com/en/trading/ib-api.php |
| Robinhood | 🔜 coming soon | — | https://robinhood.com/ |

Only **Alpaca** has a wired backend today. The other four "Available Now"
cards show the Connect button but the connect flow only handles Alpaca in
the current frontend — wiring the others is a straightforward extension.

## Key storage

Encryption:

1. If `LUMARE_ENCRYPTION_KEY` environment variable is set, it's used as the
   Fernet key.
2. Otherwise, `backend/integrations/broker_store.py` generates a random
   Fernet key on first use and persists it to `data/.enc_key` (chmod 0600
   on POSIX).

Credentials file: `data/brokers.json`. Each entry:

```json
{
  "alpaca": {
    "token": "<fernet ciphertext of {key_id, secret, paper}>",
    "key_id_masked": "PKTE…7890",
    "paper": true
  }
}
```

Only `key_id_masked` ever reaches the frontend. The raw secret is never
logged, never returned by any endpoint.

## Connect flow (Alpaca example)

```
User pastes key_id + secret → frontend POST /api/brokers/alpaca/connect
                              │
                              ▼
                    alpaca_probe(key, secret, paper)   ← hits /v2/account
                              │
                    success? ─┴─ no → 400 with Alpaca's error message
                              │
                              yes
                              │
                              ▼
            broker_store.set_credentials("alpaca", ...) ← encrypts + writes
                              │
                              ▼
            UI shows account balance + position table
```

The key point: credentials are only persisted **after** we've validated
them against Alpaca. A user can't accidentally save a typo and get locked
out later.

## API

| Route | Purpose |
|---|---|
| `GET    /api/brokers/list` | Catalog + per-broker connection state. |
| `POST   /api/brokers/alpaca/connect` | Validate + save Alpaca creds. |
| `DELETE /api/brokers/alpaca` | Remove Alpaca creds. |
| `GET    /api/brokers/alpaca/account` | Live account snapshot. |
| `GET    /api/brokers/alpaca/positions` | Open positions. |
| `GET    /api/brokers/alpaca/orders?status=all&limit=50` | Recent orders. |
| `POST   /api/brokers/alpaca/orders` | Place a new order. |
| `DELETE /api/brokers/alpaca/orders/{order_id}` | Cancel an order. |
| `GET    /api/brokers/alpaca/clock` | Market open/close. |

### Place-order body shape

```json
{
  "symbol": "AAPL",
  "qty": 1,              // or "notional": 100.0
  "side": "buy",         // buy | sell
  "type": "market",      // market | limit | stop | stop_limit | trailing_stop
  "time_in_force": "day",
  "limit_price": null,
  "stop_price": null,
  "extended_hours": false
}
```

Either `qty` (shares) or `notional` (dollars) is required, not both.

## Adding a new broker

Template for extending beyond Alpaca:

1. Add a new file under `backend/integrations/<broker>.py` following the
   `AlpacaClient` pattern — async httpx, context-managed, with a `_with_<broker>`
   convenience wrapper.
2. Add to `_BROKER_CATALOG` in `backend/api/app.py` with `status: "available"`.
3. Wire its endpoints under `/api/brokers/<broker>/*` mirroring the Alpaca
   shape so the frontend tables can reuse the same components.
4. Extend `frontend/app/brokers/page.tsx` — the main change is the
   `onConnect` handler needs to branch on `broker.id` to open the right
   modal (currently hard-codes Alpaca).

## Security notes

- **Keys never leave your machine.** There's no server-side vault — the
  `data/brokers.json` file lives alongside your SQLite DB.
- **The Fernet key is also local.** If you delete `data/.enc_key`, every
  stored credential becomes unrecoverable. That's intentional — it's the
  same security model as GPG: the key is on your machine.
- **Live vs paper.** Alpaca uses completely separate API keys for paper
  and live. The "PAPER / LIVE" toggle in the connect modal just tells us
  which base URL to hit — it doesn't convert a paper key to a live one.

## Code

- `backend/integrations/alpaca.py` — REST client.
- `backend/integrations/broker_store.py` — encrypted at-rest storage.
- `backend/api/app.py` — `/api/brokers/*` routes.
- `frontend/app/brokers/page.tsx` — UI.
