# Lumare — Two-Module Launch: Progress

Source of truth for the `/flow` (free) + `/options` (paid) launch plan. Update every loop.
Full plan: see "LUMARE EXECUTION AGENT — MASTER PROMPT" in conversation history (2026-06-21).

**Hard invariants in force:** delete nothing · no fabricated production data · educational framing only ·
secrets from env only, never invented/printed · no paid or account-creating actions taken autonomously ·
conventional commits, small PRs, never force-push, never break main.

---

## Phase status

| Phase | Status | Notes |
|---|---|---|
| 0 — Data Gate | 🟡 Partially satisfied | See below — real adapters already exist; one key is broken |
| 1 — Hide everything but `/flow` + `/options` | 🟢 Complete | Feature flag, middleware, Sidebar/MobileNav filtering all shipped; build + typecheck clean |
| 2 — Free `/flow` page | 🟡 Code complete, one human step open | Shareable branded cards + email capture + SEO/OG all shipped (see below). Needs the Supabase table created before the email capture actually persists signups — see Checkpoint #4. |
| 3 — Paid `/options` scanner | 🟡 Code complete, dialed in; blocked on Checkpoint #2 | Subscription gate fully built and live-tested. Dial-in addendum (2026-06-22) shipped: real per-symbol IV rank, convex decay curve w/ intrinsic floor, 80+ score threshold, asset-class filter, liquidity guardrail, numeric-input fix, freshness indicator. Only Stripe product/price creation remains |
| 4 — Content engine ("Hermes") | ⚪ Not started | |
| 5 — Marketing/growth scaffolding | ⚪ Not started | |

---

## Phase 0 — Data Gate (audit findings, 2026-06-21)

Found via repo audit — this phase is further along than the plan assumed:

- `backend/core/options_engine.py` — real yfinance options chains + Black-Scholes Greeks. This is `/options`'s live path. Not mock.
- `backend/core/flow_engine.py` — real computation: crypto funding-rate/OI-delta scoring, equities options-flow imbalance, congressional/insider clustering.
- `backend/data/equities_feed.py` — Polygon adapter exists (`api.polygon.io`), with automatic yfinance fallback if Polygon fails. This *is* a provider-agnostic adapter pattern already, just not formalized as a `MarketDataAdapter` interface.
- `/flow` (`frontend/app/flow/page.tsx`) currently calls real endpoints (`/api/options/recommendations`, `/api/float/summary`, `/api/alpha/congressional`, `/api/alpha/insider`) — no hardcoded mock data, honest empty states where a key is missing.
- **Problem found:** `POLYGON_API_KEY` is present in `.env` but returns `403 NOT_AUTHORIZED` (confirmed in an earlier session, see CLAUDE.md Known Issue #2). The code already fails over to yfinance gracefully — so no fabricated data ships — but live-tier Polygon data (the better data source for real options flow / unusual activity) is unavailable until this is fixed.
- `UNUSUAL_WHALES_API_KEY` and `QUIVERQUANT_API_KEY` are referenced in `.env.example` but not filled — these gate the congressional/insider/sweep-detection cards on `/flow` (shown as honest locked/empty states today).

**Open — Checkpoint #1 (unblocked work proceeding without it):**
- Either fix the Polygon key (get a valid one / check account status) or confirm yfinance-only is acceptable for launch.
- Decide whether to fund Unusual Whales / Quiver Quant for the flow-page's premium intel cards, or ship `/flow` v1 without them (recommended: ship without, add later — they're enhancements, not blockers).

---

## Phase 1 — Hide everything but `/flow` + `/options` (in progress)

28 existing routes to hide without deleting: alerts, alpha, bot, calendar, charts, copy, correlations, futures,
heatmap, intel, journal, live, login, macro, marketplace, news, notifications, plan, portfolio, realestate,
risk, screener, settings, tape, taxes, track-record, trade, watchlist. (`/` home, `/flow`, `/options` stay visible;
`/login`/`/settings` may need to stay reachable depending on auth needs for `/options` paywall — see notes.)

- [x] `frontend/lib/featureFlags.ts` — single source of truth: `PUBLIC_LAUNCH_MODE` flag + per-route visibility list
- [x] `Sidebar.tsx` nav arrays filtered through the flag (Trading/Research/Portfolio & Tools sections collapse to just Options/Flow/Settings, dividers hide when adjacent sections are empty)
- [x] `MobileNav.tsx` filtered too (not originally scoped, but same launch-mode requirement applies) — bottom bar collapses to Flow/Options/Settings, "More" sheet hides entirely
- [x] `middleware.ts` — guard hidden routes (redirect to `/flow`) when flag is on; flipping `NEXT_PUBLIC_LUMARE_LAUNCH_MODE=false` restores access instantly, no code changes needed
- [x] Confirm build passes, hidden routes still compile (Next.js app router already code-splits per-route, so no extra work needed there) — see Self-audit gate results below

---

## Phase 2 — Free `/flow` page (2026-06-21/22)

- [x] **Branded shareable cards**: `frontend/app/api/og/flow/route.tsx` — a `next/og` `ImageResponse` (edge runtime,
      no new dependency) generates a 1200×630 branded PNG from real query params (symbol/type/strike/expiry/score
      taken straight from an actual rendered recommendation — no invented data). `frontend/app/flow/share/page.tsx`
      is the link target: server component with `generateMetadata` wiring the OG/Twitter image + title/description,
      plus a visible fallback card on the page itself with an honest "snapshot at share time, not live" disclosure
      and a link back to live `/flow`. Each `OptionsFlow` row on `/flow` got a `Share2` button (`ShareButton` in
      `flow/page.tsx`) that copies the `/flow/share?...` link to the clipboard. Verified: `curl /api/og/flow?...`
      returns a real 1200×630 PNG; `curl /flow/share?...` returns correct `<title>`/`og:image` tags.
- [x] **Email capture**: `frontend/app/api/leads/route.ts` (POST, validates email, per-IP cooldown, writes to
      Supabase `flow_email_signups` via the service-role key — same raw-PostgREST pattern as the existing Stripe
      webhook) + `frontend/components/flow/EmailCapture.tsx` (form on `/flow`, honest error display via
      `apiFetchResult`, no fabricated "subscribed" state if the insert actually fails). **Table doesn't exist in
      Supabase yet** — added to `scripts/supabase_setup.sql` (`flow_email_signups`, RLS enabled, no public
      policies — service role only) following the file's existing pattern (human runs it in the Supabase SQL
      Editor, same as `profiles`/`watchlists`/etc. originally). Verified locally: with Supabase env vars unset
      (expected in local dev — see `lib/supabase.ts`), the route honestly returns `503 "Email capture isn't
      configured yet"` rather than a fake success.
- [x] **SEO/OG**: `frontend/app/flow/layout.tsx` (route metadata + JSON-LD `WebApplication` schema, since
      `flow/page.tsx` is a client component and can't export `metadata` itself), `frontend/app/layout.tsx` got
      `metadataBase` + OG/Twitter defaults, `frontend/app/robots.ts` + `frontend/app/sitemap.ts` (both derive
      their public-route list from `lib/featureFlags.ts`, so they always match what `middleware.ts` actually
      allows). Verified via local dev server: page `<title>` resolves to "Lumare Flow — Free Options Flow & Float
      Intelligence | Lumare", OG tags present, `/robots.txt` and `/sitemap.xml` serve correctly.
- **Bug found + fixed during verification**: `middleware.ts`'s matcher excluded `api|_next/static|_next/image|
  favicon.ico` but not `robots.txt`/`sitemap.xml` — both were being 307-redirected to `/flow` by the launch-mode
  guard, which would have made them invisible to crawlers. Added both to the matcher's negative lookahead.
- Lighthouse/a11y audit: not run (no Lighthouse CI wired up yet) — deferred; build/type-check clean, console
  errors during manual check were all expected (`/api/*` 500s — local backend wasn't running, not a regression).

## Phase 3 — Paid `/options` scanner (2026-06-22)

**Architecture decision needed and resolved (Checkpoint, answered by human):** the app has two
non-interoperable auth systems — `/login` defaults every real user to the **backend JWT/SQLite**
path (Supabase auth is opt-in via `NEXT_PUBLIC_USE_SUPABASE_AUTH=1`, off by default, because the
backend's `require_auth` rejects Supabase-signed tokens). But the pre-existing Stripe webhook wrote
subscription state to a **Supabase `profiles`** row — an identity space today's real users have no
row in. Decision: **subscription truth lives in the backend's own `users` table** (the identity
system actually in use), not Supabase. Implemented:

- `backend/api/app.py`: `_get_auth_db()` now defensively `ALTER TABLE`s `subscription_tier`
  (default `'core'`) and `subscription_active` (default `0`) onto `users` (no migrations system in
  this codebase — same defensive-column pattern as `storage.py`'s existing migrations).
  `/api/auth/register`, `/api/auth/login`, `/api/auth/me` now return both fields on the `user` object.
- New `POST /api/internal/update-subscription` (`app.py`, gated by a `require_internal_secret`
  dependency checking `X-Internal-Secret` against `LUMARE_INTERNAL_SECRET` — a server-to-server
  shared secret, since this endpoint has no concept of an end-user token). Mirrors the frontend
  webhook's `COMPLIANCE_BLOCKED_TIERS` gate (`ria`/`aum`/`fund`/`managed` can never be activated here
  either, regardless of what's requested).
- New `require_active_subscription` dependency (`app.py`, layers on `require_auth`) added to the
  four **paid-scanner-only** endpoints: `/api/options/market`, `/api/options/analyze/{symbol}`,
  `/api/options/expiration/{symbol}`, `/api/options/best-expiration/{symbol}` — returns `402` if the
  user's `subscription_active` isn't set. **`/api/options/recommendations` (the endpoint backing the
  free `/flow` page) deliberately has no such gate and stays fully public** — confirmed via grep that
  `flow/page.tsx` only ever calls `recommendations`, never the four scanner endpoints. This means the
  paid gate is enforced server-side, not just hidden in the UI — a direct API call without an active
  subscription gets a real `402`, not data.
- `frontend/app/api/billing/webhook/route.ts`: `updateUserTier` now calls the new backend endpoint
  (via server-side `BACKEND_URL`, same resolution order as `next.config.mjs`'s rewrite) using
  `LUMARE_INTERNAL_SECRET`. The original Supabase write is kept (not deleted, per the standing
  invariant) for accounts that opt into Supabase auth — harmless no-op for everyone else.
- `frontend/lib/auth.ts`: `User` type gained `subscription_tier?`/`subscription_active?`; added
  `refreshCurrentUser()` — bypasses `getCurrentUser()`'s localStorage cache, since that cache would
  otherwise keep showing a user as unsubscribed right after a real Stripe checkout completes, until
  they logged out/in again.
- `frontend/app/options/page.tsx`: added a `SubscriptionGate` component (pricing cards for
  Wealth $49/mo and Private $199/mo, pulled from `lib/supabase.ts`'s existing `TIER_LIMITS`,
  "Subscribe" → `createCheckoutSession` → Stripe Checkout → returns to `/options?billing=...`).
  The page now checks `refreshCurrentUser()` on mount (and again on return from checkout) and renders
  the gate instead of the scanner UI unless `subscription_active && subscription_tier !== "core"`.
  The existing market/symbol-fetch effect is skipped entirely while ungated, so an unsubscribed
  visitor never even triggers a call to the now-402'd backend endpoints.
  `lib/stripe.ts`'s `createCheckoutSession` and `app/api/billing/create-checkout/route.ts` gained an
  optional `returnTo` (validated as a same-app relative path only) so checkout success/cancel returns
  to `/options` instead of the previously-hardcoded `/settings`.
- Verified: `npx tsc --noEmit` clean, `npm run build` clean (`/options` route compiles, the new
  `useSearchParams()` usage required wrapping the page in a `Suspense` boundary — same pattern already
  used on `/trade` — done). Found a working Python install (`py` launcher — `python`/`python3` on PATH
  were shadowed by the non-functional WindowsApps stub), built a `.venv`, installed
  `backend/requirements.txt`, and ran the backend live end-to-end against a throwaway SQLite DB on a test
  port: registered a new user (`subscription_active: false` by default) → called a gated endpoint →
  real `402`; called `/api/internal/update-subscription` with no secret → real `401`; with the correct
  secret → `{"status":"ok"}`, `subscription_active` flips to `true`, gated endpoint now returns `200`;
  attempted to activate the compliance-blocked `ria` tier on the same user afterward →
  `{"status":"blocked","reason":"compliance_gate"}`, with the existing `wealth` subscription left intact
  (confirmed via `/api/auth/me`); `/api/options/recommendations` returned `200` with no auth header at
  all, confirming the free `/flow` path is untouched by the new gate. Test DB and venv-spawned server
  process were torn down after. Verified in-browser via Playwright on a logged-out session: `/options`
  correctly renders the paywall (not the scanner), pricing cards show "Pricing not yet configured" +
  disabled buttons (Stripe price IDs are genuinely unset — Checkpoint #2), zero new console errors (all
  observed errors are the expected backend-not-running 500s/`ERR_CONNECTION_REFUSED`, from before the
  live verification above).
- **Not built this pass**: a "manage/cancel subscription" UI on `/settings` (the `createPortalSession`
  helper already exists in `lib/stripe.ts` but nothing calls it). Not required by the Phase 3
  Definition of Done, but a natural follow-up once Checkpoint #2 unblocks a real end-to-end test.

Pre-existing scaffolding this session built on top of (audited 2026-06-21):
`frontend/lib/stripe.ts`, `frontend/app/api/billing/{create-checkout,portal,webhook}/route.ts` —
Stripe Checkout + customer portal + webhook signature verification. `STRIPE_SECRET_KEY` /
`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` already in `.env` (test mode, `sk_test_`/`pk_test_`).

### Phase 3 addendum — `/options` scanner dial-in pass (2026-06-22)

Founder explicitly deferred Checkpoint #2 and Phase 4 to dial in the existing scanner first.
This was a perfecting pass on already-built functionality, not a rebuild — nothing was removed.

- **IV Rank — real per-symbol computation, not a flat estimate.** Closes Known Issue #15
  (`iv_rank=40.0` hardcoded everywhere). Added `_IVHistoryStore` (`backend/core/
  options_engine.py`) — a local SQLite store (`data/iv_history.db`, same thread-local/WAL
  pattern as `insider_feed.py`'s `_InsiderDBCache`) that records one real ATM-ish IV sample
  per symbol per day as the scanner runs. Once a symbol has ≥5 daily samples in the trailing
  365 days, `iv_rank` is a genuine percentile of current IV against that symbol's own history.
  Below that minimum, the response carries `iv_rank_is_estimate: true` and the breakdown/UI
  explicitly disclose "estimate only — N/5 days of real history" — never silently presented
  as computed. No vendor (including yfinance) exposes historical IV, so this accumulating
  local store is the only honest path to a real value; fabricating one outright was ruled out.
- **Decay curve — convex, intrinsic floor.** Resampled `decay_curve` to 12 non-uniformly
  spaced DTE points via a `(1 - i/n)²` remap (dense near expiry, sparse near entry), so the
  chart visually shows real theta acceleration into the final ~30 days instead of a straight
  line. Every point is floored at `max(intrinsic, computed_value)` — an ITM contract's curve
  now decays toward its intrinsic value, never extrapolates to $0.00. Rewrote
  `_days_until_worthless` to derive from this same curve (`min(point["dte"], current_dte)`),
  which makes it mathematically impossible for the figure to exceed real DTE — fixes the
  reported bug where a 25-DTE contract showed "~93 days until worthless."
- **Score breakdown — untouched.** Signal Alignment's 35-point binary weighting (and all
  other component weights/maxes) were not modified this pass, per the explicit no-sign-off
  rule. Confirmed via diff review: `_score_contract`'s point values (35/25/25/15 max) are
  unchanged from before this pass.
- **Score threshold.** Frontend `defaultFilters()` now defaults `minScore: 80`
  (`frontend/app/options/page.tsx`), user-adjustable via a new Min Score filter input; both
  `/api/options/market` and `/api/options/analyze/{symbol}` (`backend/api/app.py`) gained a
  server-side `min_score` query param so the floor is enforced even on a direct API call, not
  just hidden client-side. No padding — `BucketSection`'s existing `emptyMsg` props already
  render an honest empty state per bucket when nothing clears the bar.
- **Asset-class filter.** New `_asset_class(symbol)` taxonomy (`options_engine.py`) classifies
  every contract as `equity`/`etf`/`bond`/`index` (SPY/QQQ/DIA/IWM → index, TLT/HYG → bond,
  the existing sector/leveraged ETF list → etf, everything else — including any user-typed
  ticker — defaults to equity). Wired through `/api/options/market`'s new `asset_class` query
  param (comma-separated) and a new frontend multi-select toggle group, defaulting to
  Equities-only per the founder's instruction ("actual companies by default"). TLT/HYG-type
  instruments remain in the universe and scoring — the filter only governs default visibility.
- **Numeric-input clear-to-empty fix.** All 6 relevant filter inputs (Min/Max Price, Min
  Volume, Min OI, IV Min/Max, plus the new Min Score) were rebuilt on a single new
  `NumberFilterInput` component that keeps local string draft state and only parses/commits
  on blur — fixes the bug where `parseFloat("") || DEFAULT` snapped a cleared field straight
  back to its default on every keystroke, making backspace-to-empty impossible.
- **Liquidity guardrail.** Added `LOW_OI_LIQUIDITY_GUARDRAIL = 50` — contracts below 50 open
  interest no longer receive the up-to-5-point tight-spread bonus (withheld entirely, with
  "thin OI, spread bonus withheld" appended to the liquidity detail string), closing the gap
  where a barely-traded contract with a coincidentally tight quoted spread could cross the
  new 80+ threshold on quote noise rather than real tradability.
- **Freshness indicator.** Surfaced the backend's pre-existing `cached`/`cache_age_sec`/
  `scanning` fields (computed already, never rendered) as a live/stale badge next to the
  market-scan header — green "Live just now," gray "Data as of Xm ago" when serving the
  10-minute cache, amber pulsing "Refreshing…" mid-scan.

Verified: `npx tsc --noEmit` clean (one new error from the asset-class filter's inline
callback — `x` needed an explicit `typeof v` annotation — fixed); `py_compile` clean on both
modified backend files. Self-audit checklist (IV estimate disclosure, decay-curve convexity/
floor, days-until-worthless bound, 80+ empty state, input clearing, no-fabrication, weighting
untouched) reviewed against the actual code post-change — all items confirmed.

### Phase 3 — pre-launch founder/team allowlist (2026-06-22)

Founder + cofounder need to use the scanner now while still dialing it in, but there's no
waitlist/paying users yet and the plan is to build hype (X posts → waitlist, Robinhood-style)
before turning monetization on. Rather than removing the subscription gate (which would open
the scanner to any visitor pre-launch), added a founder/team allowlist that bypasses it for
named emails only, keeping the gate intact and ready for real subscribers later:

- `backend/api/app.py`: new `_options_allowlist()` reads `LUMARE_OPTIONS_ALLOWLIST` (comma-
  separated emails, env var only — never hardcoded) and `_effective_subscription(email, tier,
  active)` overrides a user's subscription state to `("team", True)` if their email is listed.
  Wired into `require_active_subscription` (the 402 gate on the four scanner endpoints) and
  into `/api/auth/register`, `/api/auth/login`, `/api/auth/me`'s response payloads, so the
  frontend's existing `subscribed = active && tier !== "core"` check passes for allowlisted
  users with zero frontend changes needed. `"team"` is a distinct, clearly-non-paid tier value
  (not `wealth`/`private`) — never implies someone paid who didn't.
- `.env.example`: documented `LUMARE_OPTIONS_ALLOWLIST` next to the other auth/secret vars.
- **To grant access**: add an email to `LUMARE_OPTIONS_ALLOWLIST` on the backend host (Railway
  env vars) and redeploy/restart; that person registers/logs in on the live site with that
  exact email and immediately sees the scanner, no Stripe required. Remove the email to revoke.
  This is also the easy on-ramp for early waitlist members once you're ready to let a few in
  ahead of full launch — no code changes needed either way.

### Phase 3 — paywall fully off pre-launch (2026-06-22, supersedes the allowlist above for now)

Founder decision: the allowlist above still required registering an account and getting an
email added to an env var — too much friction while there's no waitlist yet and the plan is
to build hype (X posts → waitlist, Robinhood-style) before turning monetization on at all.
Rather than deleting the gate, added a single master on/off switch so it can be flipped back
on later with zero code changes once "the entire section is perfected":

- `backend/api/app.py`: new `require_options_access(request)` dependency, swapped onto all
  four scanner routes (`/api/options/market`, `/analyze/{symbol}`, `/expiration/{symbol}`,
  `/best-expiration/{symbol}`) in place of `require_active_subscription`. Reads
  `LUMARE_OPTIONS_GATE_ENABLED` — when unset/`"0"` (the new default), it returns `None`
  immediately, skipping *both* `require_auth` and `require_active_subscription` entirely, so
  the scanner behaves exactly like the already-public `/api/options/recommendations` endpoint
  (no login, no subscription). When set to `"1"`, it calls `require_auth` then
  `require_active_subscription` exactly as before — the allowlist/Stripe logic underneath is
  untouched, just temporarily not invoked.
- `frontend/lib/featureFlags.ts`: new `OPTIONS_PAYWALL_ENABLED` (from
  `NEXT_PUBLIC_LUMARE_OPTIONS_PAYWALL`, default off), same pattern as the existing
  `PUBLIC_LAUNCH_MODE` flag. `frontend/app/options/page.tsx`'s `subscribed` check now short-
  circuits to `true` whenever the flag is off, so the `SubscriptionGate` paywall UI never
  renders pre-launch — anyone can open `/options` and use the live scanner directly.
- `.env.example`: documented `LUMARE_OPTIONS_GATE_ENABLED` (backend) and
  `NEXT_PUBLIC_LUMARE_OPTIONS_PAYWALL` (frontend, set in Vercel project settings) — both must
  be flipped together to re-enable the paywall.
- **To turn the paywall back on**: set `LUMARE_OPTIONS_GATE_ENABLED=1` in Railway (backend) and
  `NEXT_PUBLIC_LUMARE_OPTIONS_PAYWALL=true` in Vercel (frontend) project env vars, then
  redeploy both. The allowlist from the previous entry, the Stripe checkout flow, and the
  402 server-side enforcement are all still in place underneath — nothing was removed, only
  gated behind this one switch.
- Verified: `npx tsc --noEmit` clean, `py_compile` clean on `app.py`. Note this is intentionally
  a more open state than the allowlist alone — the four scanner endpoints (not just the UI) are
  unauthenticated while the flag is off, since the goal is a freely-shareable/demoable product
  for the pre-launch hype phase, not just founder access.

**Open — Checkpoint #2 (the only thing still blocking a full end-to-end test):**
- Create the actual Stripe products/prices in the Stripe Dashboard (Wealth $49/mo, Private $199/mo —
  or whatever tiers/pricing you want for `/options`) and set the final price. This is an
  account-creating/money-touching action — not done autonomously, per the standing invariants.
- Fill `NEXT_PUBLIC_STRIPE_PRICE_WEALTH`/`NEXT_PUBLIC_STRIPE_PRICE_PRIVATE`, `STRIPE_PRICE_WEALTH`/
  `STRIPE_PRICE_PRIVATE` (server-side copies used by `create-checkout/route.ts`), `STRIPE_WEBHOOK_SECRET`,
  and `LUMARE_INTERNAL_SECRET` (generate with `openssl rand -hex 32`, set the same value on both the
  frontend and backend) in `.env`.
- Everything else — the gate UI, the subscription-check logic, the backend schema, the webhook sync —
  is now built and ready to go the moment those values exist.

---

## Self-audit gate results

**Phase 1 (2026-06-21):**
- `npx tsc --noEmit` — clean, zero type errors.
- `npm run build` — clean. All 37 routes compiled (○ static / ƒ dynamic as expected), middleware bundle 26.6 kB, no warnings or errors. `/` redirects to `/flow` under launch mode (confirmed via `middleware.ts`'s `PUBLIC_ROUTES` not including `/`).
- Lighthouse/SEO/a11y/security gates: not yet run — deferred to Phase 2, since `/flow`'s UI itself hasn't had its branded-card/email-capture/SEO pass yet and auditing it now would just be re-audited after those changes land.

**Phase 2 (2026-06-22):**
- `npx tsc --noEmit` — clean.
- `npm run build` — clean, new routes (`/api/og/flow`, `/flow/share`, `/api/leads`, `/robots.txt`, `/sitemap.xml`) all compile and emit correctly.
- SEO: title/OG/Twitter tags verified via local dev server (correct title composition, `og:image` resolves through `metadataBase`); `robots.txt`/`sitemap.xml` verified serving real content after the middleware-matcher fix; JSON-LD `WebApplication` block present on `/flow`.
- Data integrity: every value baked into the OG card and the share page comes from real query params sourced from an actual rendered recommendation — no invented numbers; missing/invalid params fall back to a generic (non-fabricated) card.
- Security: `/api/leads` validates email format, rate-limits per IP, uses the service-role key server-side only (never exposed to the client), and fails honestly (503/400/429/502) rather than faking success.
- Lighthouse Performance/a11y: not run — no Lighthouse CI wired up in this repo yet; deferred (tracked as a gap, not a pass).

**Phase 3 (2026-06-22):**
- `npx tsc --noEmit` / `npm run build` — clean.
- Backend: live end-to-end test against a real running instance (see Phase 3 section above for the full
  sequence) — 402 before subscribing, 401 on the internal endpoint without the shared secret, 200 after
  a verified sync, compliance gate correctly refuses `ria`/`aum`/`fund`/`managed` without disturbing an
  existing legitimate subscription, free `/flow` endpoint unaffected. This is a genuine live pass, not a
  static-only check — a working Python env was available this session via the `py` launcher.
- Security: server-side enforcement (402 from the backend itself, not just a hidden frontend route) —
  a direct API call without an active subscription cannot read scanner data. Internal sync endpoint
  requires a constant-time-compared shared secret (`secrets.compare_digest`), not a guessable token.
- Data integrity: no fabricated subscription state — `subscription_active` defaults to `false`/`'core'`
  and only flips on a verified Stripe-webhook-or-direct-test call to the internal endpoint.
- Not yet run: Lighthouse/a11y on the new `SubscriptionGate` UI (same deferred status as Phase 1/2).

---

## Open human checkpoints (live list)

1. **Checkpoint #1 — data provider**: Polygon key returns 403; decide fix vs. yfinance-only launch. *(You said: hold off for now — proceeding without it.)*
2. **Checkpoint #2 — Stripe products/price**: need real Stripe Dashboard products + price IDs + webhook secret before the paid flow can be tested end-to-end.
3. **Checkpoint #3 — LLM key / social accounts**: not yet reached (Phase 4).
4. **Checkpoint #4 — Supabase `flow_email_signups` table**: SQL is staged in `scripts/supabase_setup.sql`
   (RLS enabled, service-role-only) but not yet run against the live Supabase project. Until a human runs
   it in the Supabase SQL Editor, `/api/leads` will honestly 503 ("Email capture isn't configured yet")
   instead of persisting signups — `/flow` itself works fully either way.
5. **Domain**: resolved — staying on `app.lumare.io`, no rename (2026-06-21).
