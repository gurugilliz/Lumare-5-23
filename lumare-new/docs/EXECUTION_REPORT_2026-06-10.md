# Execution Report — Audit Remediation Session (2026-06-10)

> Companion to `docs/AUDIT_2026-06-10.md`. Everything below was implemented, verified, and
> re-verified this session per the approved gap menu (Batches 1–6). Verification evidence
> is listed per batch. Nothing was deleted except one item, flagged explicitly in §7.

---

## Batch 1 — Security ✅

**Implemented:**
- `require_auth` dependency (`backend/api/app.py`, defined beside the rate limiters):
  accepts session tokens from `/api/auth/login` (shared `_auth_tokens` store) or signed
  JWTs when `LUMARE_JWT_SECRET` is set. `LUMARE_DEV_OPEN=1` is the documented dev-only bypass.
- Applied to all 19 state-changing endpoints: paper order/close, broker order/cancel,
  bot start/stop/close/kill/reset, streams start/stop, backtest run, alerts (POST/DELETE/
  PATCH), orchestrator query + preferences, learning feedback, tax record-lot, real-estate
  (×4). Burst rate limits added to the order endpoints.
- Web: `apiFetch` and all 5 raw-fetch order paths now send `Authorization` automatically.
- Mobile: token stored in **SecureStore** (hardware-backed); `login()`/`logout()` in
  `mobile/src/lib/api.ts`; sign-in form in Settings.
- Stripe webhook: **fail-closed** when secret unset, timing-safe signature compare,
  5-minute replay window (`frontend/app/api/billing/webhook/route.ts`).
- `pyjwt` pinned in requirements.

**Verified:** 22-check TestClient suite (`_audit_verify_batch1.py`) — all PASS: 401 on every
mutation without token; demo token accepted (broker order correctly falls through to the
403 live-trading gate); reads public; bad token rejected; dev bypass works. Re-verified
end-to-end in the browser: unauth order → 401, login → 200, order → filled. 40/40 pytest.

**Still yours to do:** rotate the Alpaca / Polygon / FRED / Stripe / Supabase keys that sat
in `.env`, and **push these commits** — the public Railway backend stays unprotected until
this code deploys.

## Batch 2 — Truth ✅

README and CLAUDE.md §1 no longer claim PF 1.93 or the 6-trade equity Sharpe numbers as
validated; both now carry the honest v2 table and link the post-mortems.
`EQUITY_BACKTEST_2026-05-31.md` carries a retraction header. Swept the repo: no remaining
performance claims outside retraction context.

## Batch 3 — Backtest integrity ✅

**The v2 honest execution model** (`backend/backtest/replay_engine.py`):
1. Entries fill at the **next bar's open** (was: signal bar's close — look-ahead L1).
2. Trailing stops ratchet from prior bars only; exits checked before ratchet (was: same-bar
   high→low sequence assumption — L2).
3. **Gap-aware fills**: stops/TPs gapped over fill at the bar's open (was: filled at the
   stop price even through gaps — L3, the big one for overnight equity holds).
4. **Perp funding** accrued every 8h on crypto positions (0.01%/8h baseline; longs pay).
5. **The production `RiskEngine.approve_trade` now runs on every backtest entry** via an
   isolated instance (`storage=None`, so a simulated drawdown can never arm the real
   kill switch). Fails CLOSED. (Was: a call to a method that didn't exist, silently
   swallowed — L4. No backtest had ever exercised the production risk engine.)
6. Per-engine component scores recorded on every trade (`components_at_entry`).
7. Pending entries expire after 3 bars; equity fills respect RTH.

**OOS discipline:** `docs/PARAMS_MANIFEST.md` — locked parameter table with tuning history,
the v2 execution-model contract, a data-contamination map (2021-23 equity 5M = quasi-clean;
post-2026-05-31 = clean forward OOS), and pre-registration rules. Walk-forward harness now
carries an honesty note (it never fit params per-window; its IS/OOS comparison measures
regime stability). `BACKTEST_METHODOLOGY.md` §9.4 carries the violation correction.

**The v2 honest numbers (full re-run, all four books):**

| Run | Trades | WR | PF | Sharpe | Sortino | Max DD | Ann. |
|-----|-------:|----|----|--------|---------|--------|------|
| QQQ 2021–2026 | 61 | 41.0% | 1.20 | −0.84 | −0.79 | 7.3% | +1.3% |
| SPY 2021–2026 | 52 | 32.7% | 0.90 | −1.65 | −1.41 | 8.2% | −0.2% |
| BTC 2024–2026 | 187 | 27.3% | 0.67 | −1.96 | −2.69 | **33.8%** | −14.2% |
| ETH 2024–2026 | 192 | 33.3% | 0.92 | −0.77 | −1.25 | 22.3% | −4.3% |

The honest engine reveals the celebrated "shallow crypto drawdowns" were a fill-model
artifact. Reproducibility verified: the attribution run reproduced QQQ exactly
(61 trades, Sharpe −0.84, DD 7.3%).

## Batch 4 — Honest UX ✅

- `lib/api.ts`: API health tracker + `apiFetchResult` (typed `{data, error, status}`);
  `apiFetch` keeps its legacy contract but feeds the tracker.
- **ConnectionBanner** mounted in the root layout — browser-verified: killed the backend
  and the banner appeared: *"Connection lost — displayed data may be stale (last update
  19s ago)"*. The frozen-stale-data bug class (Known Issue #10) is closed at the root.
- ErrorBoundary already existed in the layout (audit corrected); AuthGuard comment updated
  to document the real public-reads/authed-mutations model.
- `/correlations`: matrix and sector rotation were already live (Known Issue #11 stale);
  **Pivot Signals replaced with real measurement** — pairs whose 30d correlation moved
  ≥0.35 from their 90d level, honest zero-state included. Browser-verified: "2 DETECTED ·
  LIVE" with real values (e.g. "90-day 0.44 → 30-day 0.88, re-synchronizing").

## Batch 5 — Edge program ✅ (tooling + discipline; the edge itself is research, not code)

- **Per-engine attribution**: replay engine records each trade's 5-engine breakdown;
  `scripts/engine_attribution.py` reports per-engine winner/loser separation,
  point-biserial correlation, PnL correlation, strong/weak-bucket win rates.
  First results: §6 below.
- **Personal Risk Committee**: manual paper orders return advisory `risk_warnings`
  (undefined risk, >2% risk-to-stop, wrong-side stop, >25% concentration, loss-spiral,
  averaging-down detection) rendered in the trade ticket. Browser-verified: a no-stop,
  60%-of-equity order filled with exactly the two expected warnings.
- **Why Not? panel** on the bot dashboard: live feed of risk-engine vetoes and regime
  blocks with reasons (the data the activity log already captured, made first-class).

## Batch 6 — Platform ✅

- **Cmd+K slash navigation**: type `/` in the command bar for a 20-route palette; Enter
  jumps. Browser-verified: `/risk` → match → navigated to `/risk`. Zero console errors.
- Mobile login (Batch 1 item, completes parity) + **mobile typecheck fixed** — it was
  failing on 4 pre-existing errors (missing interface fields, `api.apiFetch`, a broken
  import of a never-created Sparkline component). Now exit 0.
- Production build: all 31 pages compile (`next build` exit 0).

## 6. First attribution results (QQQ+SPY, 5-year, v2 engine, n=113 trades)

| Engine | Winner avg | Loser avg | Separation | r(win) | r(PnL) | WR when >60 | WR when <40 |
|--------|-----------:|----------:|-----------:|-------:|-------:|------------:|------------:|
| trend | 78.5 | 76.9 | +1.55 | 0.047 | 0.045 | 38% | 33% |
| momentum | 82.9 | 85.1 | **−2.28** | −0.086 | −0.054 | 37% | — |
| **structure** | 44.2 | 41.2 | **+2.99** | **0.191** | **0.185** | **100%** | 28% |
| flow | 50.0 | 50.0 | 0.00 | — | — | — | — |
| macro | 51.1 | 53.0 | −1.89 | −0.084 | −0.026 | 29% | 67% |

**What this says (measured, not assumed — sample sizes checked per the suspicion test):**
1. **Structure (ICT) is the only engine with predictive signal.** The evidence that holds:
   r≈0.19 with both win/loss and PnL across all 113 trades, and the inverse bucket — when
   structure read WEAK (<40, n=25), trades won only 28%. The flashy "100% WR when >60" is
   **n=2 and means nothing** (the suspicion test applies to our own findings too).
2. **Momentum is anti-predictive at entry** (robust: 107 of 113 entries had momentum >60) —
   losers carried HIGHER momentum scores than winners. The engine rewards chasing extended
   moves; this is the whipsaw failure mode, quantified.
3. **Flow contributes literally zero information in backtests** (constant neutral-50) yet
   still anchors the composite toward 50 wherever weight rebalancing doesn't zero it.
4. **Macro mildly inverse** (its 67% WR-when-weak is n=3 — ignore it; the negative
   separation across n=113 is the meaningful part) — its inputs barely vary in replay
   (no point-in-time FRED series), so it adds noise, not macro.
5. The composite's <1.5-pt winner/loser separation is now explained: one weakly-predictive
   engine averaged with one anti-predictive engine and two dead ones. Also note: 98 of 113
   entries had trend >60 and 107 had momentum >60 — the quality gates make these engines
   near-constant at entry, so they cannot discriminate *among* taken trades.

**Pre-registered hypothesis candidates** (to be tested per PARAMS_MANIFEST rules — written
here BEFORE evaluation, as the rules require): (H1) raising structure's weight and capping
momentum's improves OOS expectancy; (H2) momentum as a *fade* filter (block entries when
momentum >85) reduces stop-outs; (H3) excluding flow/macro from the composite when their
inputs are static (true neutrality, not 50-anchoring) widens winner/loser separation.

## 7. Deletions & flagged items

**Deleted (1, flagged):** `mobile/src/screens/MarketsScreen.tsx:14` — an unused import of
`../components/charts/Sparkline`, a component that never existed; it failed the build.
A comment marks the removal in place.

**Created session artifacts (yours to keep or remove):** `_audit_db_inventory.py`,
`_audit_verify_batch1.py`, `_audit_read_attribution.py`, `data/_audit_*.json`,
`data/engine_attribution_equity.json`, `docs/AUDIT_2026-06-10.md`, this file.

**Still flagged, untouched (need your call):** dormant agent-spine; `bot/page.tsx` unused
mock generators; legacy `PivotSignals`/`generatePivotSignals` (now unmounted, marked
legacy); `PortfolioEngine.StorageBackend` protocol stubs; `ui/` archive; duplicate
`*_2024` candle tables; `/api/realestate/seed` references a module
(`backend.orchestrator.realestate`) that doesn't exist — pre-existing break, surfaced
during auth verification.

## 8. What 10/10 still requires (the honest list)

1. **The edge** — code can't conjure it. The attribution table says where to dig; the
   manifest says how to test changes without lying to yourself; the 90-day paper run is
   the final exam. This is weeks of research.
2. **Key rotation + push to production** — your hands, today.
3. **Supabase/Stripe provisioning** and real tier gating — config + dashboards.
4. **Market-data depth** — a paid equity feed and a real options-flow key.
5. Glass-box public track record — the elevation feature that turns the honesty
   architecture into the product. Buildable next session on top of today's foundations.
