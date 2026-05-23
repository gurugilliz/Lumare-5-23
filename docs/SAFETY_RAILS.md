# Safety Rails

Every trade passes a layered enforcement chain before it's allowed to reach
a broker. These rails are the "don't let the bot blow up the account"
guarantees — if any of them fires, trading halts.

## The five rails

### 1. Per-trade position cap
Max dollar exposure per trade as a fraction of `portfolio_value`. Default
**2%** (`risk.per_trade_risk_pct = 0.02`).

### 2. Daily loss cap
Rolling day P&L (UTC) must stay above the cap. Default **-4%**
(`risk.daily_loss_cap = -0.04`). When breached, the kill switch activates
automatically and all new entries are blocked until the next UTC day.

Covered by `tests/test_safety_rails.py::test_daily_loss_cap_blocks_large_losses`.

### 3. Circuit breaker
Consecutive-loss streak threshold. Default **4 losses in a row**
(`risk.circuit_breaker_losses = 4`). Triggers a cool-off window and reduced
position sizing on the next entries.

### 4. Kill switch
Manual or auto-triggered global halt. When active:
- No new entries (`check_trade` returns a deny with reason).
- Open positions are NOT force-closed — that's a separate manual action.
- Activation is persisted via `StorageBackend.set_kill_switch_state()` so a
  crash/restart doesn't secretly re-enable trading.

Covered by `tests/test_safety_rails.py::test_kill_switch_activates_and_deactivates`.

### 5. Symbol blocklist
Per-symbol hard deny list. Configured in settings as
`risk.blocked_symbols: list[str]`. Any trade proposal with a blocked symbol
is rejected immediately, no scoring, no sizing.

## Code

- `backend/core/risk_engine.py::RiskEngine` — implements all five rails.
- `backend/core/risk_engine.py::DEFAULT_SETTINGS` — default thresholds.
- `backend/data/storage.py::StorageBackend.set_kill_switch_state` —
  persistence hook.
- `tests/test_safety_rails.py` — regression coverage for the rails.

## Operating discipline

- **Never relax a rail without a committed backtest showing the change
  improves OOS Sharpe OR reduces tail drawdown.**
- The kill switch has no keyboard shortcut on purpose — you have to go to
  Settings → Risk → Kill Switch and hit the red button.
- Daily-loss-cap breaches are logged to `data/notifications.jsonl` with
  severity `critical` so the history is auditable.
