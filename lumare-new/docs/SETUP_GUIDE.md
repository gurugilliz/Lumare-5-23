# Lumare — API Keys Setup Guide

This guide explains how to obtain and configure each API key. All keys go in
`.env` (backend) and `.env.local` (frontend). **Never commit keys to git.**

Check your setup completeness via `GET /api/setup/status` after starting the server.

---

## 1. Polygon.io — Equity price data
**Free tier available.** $29/month for "Starter" (includes delayed data + aggregates).

1. Register at [polygon.io](https://polygon.io)
2. Navigate to Dashboard → API Keys
3. Copy your API key
4. Add to `.env`:
   ```
   POLYGON_API_KEY=your_key_here
   ```
**Without this key:** equity prices fall back to yfinance (Yahoo Finance free data).
Crypto prices always use Kraken public API — no key needed.

---

## 2. FRED — Macroeconomic data
**Completely free.** No rate limits for personal/research use.

1. Request at [fred.stlouisfed.org/docs/api/api_key.html](https://fred.stlouisfed.org/docs/api/api_key.html)
2. Confirm your email
3. Add to `.env`:
   ```
   FRED_API_KEY=your_key_here
   ```
**Without this key:** macro dashboard shows estimated/fallback values labeled "est."

---

## 3. Unusual Whales — Options flow
**Paid subscription required.** ~$50/month.

1. Subscribe at [unusualwhales.com](https://unusualwhales.com)
2. Navigate to API Access in account settings
3. Add to `.env`:
   ```
   UNUSUAL_WHALES_API_KEY=your_key_here
   ```
**Without this key:** options flow feed is unavailable; the Flow tab shows an
empty state explaining the key is needed.

---

## 4. Quiver Quant — Congressional & Insider trades
**Free tier available** (limited endpoints). Paid tier for full access.

1. Register at [quiverquant.com](https://quiverquant.com)
2. Navigate to API → Keys
3. Add to `.env`:
   ```
   QUIVERQUANT_API_KEY=your_key_here
   ```
**Without this key:** Alpha tab (congressional/insider) shows empty state.

---

## 5. Blowfin — Crypto perpetual futures execution
**Required only for live crypto trading.** Paper trading works without it.

1. Create account at [blowfin.com](https://blowfin.com)
2. API Management → Create API Key (set IP whitelist for production)
3. Add to `.env`:
   ```
   BLOWFIN_API_KEY=your_key_here
   BLOWFIN_API_SECRET=your_secret_here
   BLOWFIN_PASSPHRASE=your_passphrase_here
   ```
**Without this key:** all crypto execution uses paper simulator.
**IMPORTANT:** `LUMARE_ALLOW_LIVE=0` must also be changed to `1` to enable
live orders — this is a conscious human decision, not a default.

---

## 6. Alpaca — Equity execution
**Free paper trading account.** Live trading requires funded account.

1. Create account at [alpaca.markets](https://alpaca.markets)
2. Paper Trading → API Keys (default) OR Live Trading → API Keys (requires ID verification)
3. Add to `.env`:
   ```
   ALPACA_API_KEY=your_key_here
   ALPACA_API_SECRET=your_secret_here
   ALPACA_BASE_URL=https://paper-api.alpaca.markets
   ```
   For live: change `ALPACA_BASE_URL` to `https://api.alpaca.markets`
**IMPORTANT:** Also requires `LUMARE_ALLOW_LIVE=1` for live orders.

---

## 7. Anthropic — Claude AI signals
**Required for AI-powered features** (orchestrator, intelligence signals, portfolio analysis).

1. Get API key at [console.anthropic.com](https://console.anthropic.com)
2. Add to `.env`:
   ```
   ANTHROPIC_API_KEY=your_key_here
   ```
**Without this key:** AI-driven analysis falls back to rule-based signals only.

---

## 8. Supabase — Production auth + database
**Free tier: 500MB database, 50K monthly active users.**

1. Create project at [supabase.com](https://supabase.com)
2. Settings → API → Copy "Project URL" and "anon public" key
3. Settings → API → Copy "service_role" key (for server-side operations)
4. Add to frontend `.env.local`:
   ```
   NEXT_PUBLIC_SUPABASE_URL=https://your-project-id.supabase.co
   NEXT_PUBLIC_SUPABASE_ANON_KEY=your_anon_key
   SUPABASE_SERVICE_ROLE_KEY=your_service_role_key
   ```
5. Run the following SQL in Supabase SQL Editor to create the profiles table:
   ```sql
   CREATE TABLE profiles (
     id UUID REFERENCES auth.users ON DELETE CASCADE PRIMARY KEY,
     email TEXT,
     subscription_tier TEXT DEFAULT 'core',
     subscription_active BOOLEAN DEFAULT FALSE,
     stripe_customer_id TEXT,
     created_at TIMESTAMPTZ DEFAULT NOW(),
     updated_at TIMESTAMPTZ DEFAULT NOW()
   );
   -- Enable Row Level Security
   ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
   -- Users can only read/write their own profile
   CREATE POLICY "users_own_profile" ON profiles
     FOR ALL USING (auth.uid() = id);
   ```
**Without Supabase:** auth is bypassed (single-user local dev mode).

---

## 9. Stripe — Billing
**Test mode:** free. Live mode requires business verification.

1. Create account at [dashboard.stripe.com](https://dashboard.stripe.com)
2. Developers → API Keys → Copy publishable key and secret key
3. Create two products (Wealth at $49/mo, Private at $199/mo)
4. Copy their price IDs
5. Add to frontend `.env.local`:
   ```
   NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_live_...
   STRIPE_SECRET_KEY=sk_live_...
   STRIPE_WEBHOOK_SECRET=whsec_...
   NEXT_PUBLIC_STRIPE_PRICE_WEALTH=price_...
   NEXT_PUBLIC_STRIPE_PRICE_PRIVATE=price_...
   ```
6. Configure webhook at Dashboard → Webhooks:
   - URL: `https://yourdomain.com/api/billing/webhook`
   - Events: `checkout.session.completed`, `customer.subscription.deleted`,
     `customer.subscription.updated`

**COMPLIANCE GATE:** Do not add RIA/AUM/Fund tiers until you have securities
adviser registration and legal clearance. See CLAUDE.md §7.

---

## Quick check after setup

```bash
# Start the backend
cd backend && uvicorn api.app:app --reload --port 8000

# Check setup status
curl http://localhost:8000/api/setup/status | python -m json.tool
```

Expected output will show which keys are configured and the estimated data-source
quality for each feed.
