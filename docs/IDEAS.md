# Lumare — Parked Ideas

Running list of scoped ideas that aren't active work yet. Pick off when ready.

---

## Value Area / Volume Profile ("Notes of Works" methodology)

**Concept.** Market Profile / Volume Profile framework. For a symbol over a
lookback window:

- **POC** (Point of Control) — price level with the most traded volume
- **VAH** (Value Area High) — upper bound of the 70% volume distribution
- **VAL** (Value Area Low) — lower bound of the 70% volume distribution

Trading rules:
- Only buy names trading **below VAL** (discount)
- Once price reclaims VAL, target **POC**
- Once price reclaims POC, target **VAH**
- Above VAH = premium → don't chase

**Phase-5-plus scope:**

1. Backend tool `get_value_area(symbol, tf, lookback)` — returns `{val, poc, vah, current_price, zone: "below_value" | "in_value" | "above_value"}`. Computation:
   - Bucket price range into N bins (e.g. 50)
   - For each OHLCV bar, distribute its volume across bins using
     `(H+L+C)/3` as proxy, or TPO-style equal distribution across `[L, H]`
   - POC = bin with max cumulative volume
   - Value Area = grow outward from POC until 70% of total volume is captured; edges = VAL/VAH

2. Backend tool `find_below_value(tickers, tf, lookback)` — filter a ticker list for names currently below VAL, ranked by distance from VAL

3. New agent `value-trader` — specialist system prompt following the
   "only-buy-below-value / reclaim-value-target-POC / reclaim-POC-target-VAH" framework

4. Frontend visualization — price chart overlay showing the three horizontal lines (VAL dashed green, POC solid, VAH dashed red) like a Fibonacci overlay

**Estimated effort.** ~3 hours.
  - ~1hr VAL/POC/VAH math + tool wiring
  - ~30min ranking scan
  - ~30min agent prompt + card
  - ~1hr frontend chart overlay

**Dependencies.** None — OHLCV data adapter already covers it.

---

## Agent platform — post-Phase-5 follow-ups

Phases 1-5 shipped (2026-04-19). None of the below are blockers; pick when
they start costing you.

1. **Live trading path.** Phase 4 stages to paper only. Wiring a live broker
   behind the same `OrderTicket` is its own risk-review project — kill-switch,
   per-symbol caps, daily loss limit, signed confirmation on first live
   order. Not "just another phase."

2. **Agent memory across runs.** Each run is stateless beyond the
   recommendations queue. A small per-agent JSONL ("what did I conclude last
   time on $SYM") + RAG lookup on re-invocation would let scheduled runs
   actually build on prior work instead of re-deriving from scratch.

3. **Cost / latency telemetry surface.** Token counts and per-tool latency
   are logged in `agent_runs.jsonl` but not surfaced in the UI. Matters once
   schedules run 24/7 — right now there's no way to spot a regression except
   the Anthropic bill.

4. **Backtest-the-agent.** Replay an agent against historical bars, capture
   its recommendations, score them against forward returns. Closest thing to
   a real eval — without it we can't tell if `value-trader` actually works
   or is just vibes. Highest-leverage follow-up.

5. **Auth / multi-user.** Recommendations queue, schedules, and paper orders
   are single-tenant files today. Fine until it isn't.

---

## (Add future ideas here)
