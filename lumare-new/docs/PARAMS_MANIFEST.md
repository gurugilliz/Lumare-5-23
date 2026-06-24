# Locked Parameter Manifest & Out-of-Sample Designation

> Created 2026-06-10 (audit Batch 3). This file is the contract that makes the word
> "out-of-sample" mean something. Any backtest result is only as honest as the answer to:
> *"were these parameters chosen while looking at this data?"*

---

## 1. The locked parameter set (as of 2026-06-10)

These are the strategy parameters in force, frozen at audit time. Changing ANY of them
re-contaminates every period the change was evaluated on, and requires a new manifest entry.

| Parameter | Value | Where | Tuning history |
|-----------|-------|-------|----------------|
| Crypto score threshold | 65 | `asset_profiles.py` CRYPTO_PROFILE | Tuned on BTC 2024–2026 |
| Equity score threshold | 70 (index) / 72 (single-name) | `asset_profiles.py` | Set during 2026 equity work |
| RR ratio | 3.0 (was 2.5) | `asset_profiles.py:79` | **Explicitly tuned on Phase 4.6 BTC data** (+27% PF) |
| Stop ATR mult | 2.0 crypto / 3.5 equity index | `asset_profiles.py` | Iterated on 2024–2026 data |
| Regime stop scale | TREND 0.9 · RANGE 1.5 etc. | `replay_engine.py` `_REGIME_STOP_SCALE` | Designed after Phase 5 failures |
| ADX entry gate | > 15 | `replay_engine.py` quality gate 3 | Added after Phase 5 chop losses |
| Post-ATH chop detector | 12% crypto / 5%+distribution equity | `replay_engine.py` `_is_post_ath_chop` | Designed on Dec 2024 + 2025–26 BTC failures |
| Rolling drawdown window | 30 days | `replay_engine.py` `_passes_risk_checks` | Replaced all-time-high after 2024 freeze |
| Loss-spiral blackout | 78 bars after 3 SL | `replay_engine.py` quality gate 4 | Shortened from 234 (trade-count motivated) |
| Direction separation | ≥ 5 pts | `replay_engine.py` quality gate 1 | Phase 5 |
| Short threshold bonus | +8 crypto / +6 equity | `asset_profiles.py` | Phase 4.6 era |
| Indicator periods | RSI 14, MACD 12/26/9, ADX 14, ATR 14, MA 20/50/200 | engines | Industry standard — never tuned (good) |

## 2. Execution model (locked 2026-06-10 — Batch 3 integrity fixes)

- Entries fill at the **next bar's open** + slippage (was: signal bar's close — look-ahead).
- Pending entries expire after 3 bars unfilled; equity entries only fill in RTH.
- Trailing stops ratchet from **prior bars only**; exits check before ratchet (was: same-bar
  high could place a trail the same bar's low triggered).
- Stops/TPs gapped over fill at the **bar's open**, not the stop/limit price.
- Stop-loss checked before take-profit within a bar (conservative, unchanged).
- Fees 10 bps taker + 5 bps base slippage + vol component (unchanged).
- Crypto perps accrue **funding** at 0.01%/8h baseline (longs pay, shorts receive).
- Every entry passes the **production `RiskEngine.approve_trade`** (isolated instance,
  `storage=None`) — was: a nonexistent `.check()` whose AttributeError was swallowed.

Results produced before 2026-06-10 used the old (optimistic) execution model and are
**not comparable** to results produced after.

## 3. Data contamination map — what is and isn't out-of-sample

| Data range | Status |
|------------|--------|
| BTC/ETH 5M 2024-01 → 2026-05 | **CONTAMINATED** — thresholds, stops, ADX gate, chop detector, blackout, RR all iterated on this range |
| Equity 5M/1H 2023-07 → 2026-05 | **CONTAMINATED** — equity profiles and pivot decisions evaluated here |
| Equity 5M 2021-06 → 2023-06 | **QUASI-CLEAN** — never referenced in any tuning doc, but the 5-year runs that include it have now been observed once (2026-06-10 audit). One observation ≠ tuning; keep it clean by never tuning on it |
| Anything newer than 2026-05-31 | **CLEAN** — designated forward OOS. Accumulates as time passes |

## 4. The rules going forward

1. **No parameter changes without a pre-registered hypothesis** written BEFORE looking at
   the evaluation window's results (what will change, why, predicted effect).
2. **Tuning happens only on CONTAMINATED ranges** (they're already spent). Evaluation of a
   tuned change happens on CLEAN data once, and that range then moves to CONTAMINATED.
3. **Forward paper trading is the final OOS** — live-paper results may never be filtered,
   restarted, or window-picked.
4. Every published metric states its execution-model version (§2) and data range.
