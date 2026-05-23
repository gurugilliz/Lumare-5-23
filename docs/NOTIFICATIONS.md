# Notifications

Lumare's notification layer. Routes engine events to configurable channels
(Discord, SMS, stdout, on-disk audit log). Every dispatched event is also
persisted to `data/notifications.jsonl` regardless of channel routing so the
Notifications page can show history.

## Event types

| Event | Severity | When it fires |
|---|---|---|
| `trade_opened` | info | A position is opened (paper or live). |
| `trade_closed` | info | A position is closed; includes realized P&L. |
| `kill_switch_activated` | critical | Kill switch flips to active. Halts all trading. |
| `kill_switch_deactivated` | warning | Kill switch manually reset. |
| `daily_loss_cap_breached` | critical | Day P&L exceeds the configured cap. |
| `circuit_breaker_triggered` | warning | Loss streak beyond threshold. |
| `signal_high_score` | info | Scanner finds a symbol scoring above threshold. |
| `system_health` | info | Heartbeat / status summary. |

Severity drives the default channel routing — `critical` always fans out to
every channel, `info` respects the per-channel allow-list.

## Channels

| Channel | Config | Notes |
|---|---|---|
| Discord | `NOTIFICATIONS_DISCORD_WEBHOOK` env | Posts an embed with color by severity. |
| SMS | `NOTIFICATIONS_SMS_TO` + Twilio creds | Only fires on `warning`+ by default. |
| stdout | always on | Pretty-formatted with loguru colors. |
| audit | always on | Append-only JSONL at `data/notifications.jsonl`. |

## API

```
GET  /api/notifications/history?limit=100&event_type=&severity=
```

Returns the most recent events from `data/notifications.jsonl` in reverse
chronological order, optionally filtered.

## Frontend

`/notifications` page polls `/api/notifications/history` every 10s and
surfaces an unread badge on the sidebar bell icon.

## Code

- `backend/notifications/engine.py` — event bus + channel fan-out.
- `backend/notifications/channels/*.py` — per-channel adapters.
- `backend/api/app.py` — `/api/notifications/history` endpoint.
