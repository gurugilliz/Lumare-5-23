# Lumare — Production Deploy Checklist

Run through every item in order. Do not skip steps. If a step fails, surface the real
failure — never paper over it.

---

## Step 0: Pre-flight (run this first)

```bash
python scripts/pre_deploy_check.py
```

All CRITICAL items must be green. Warnings are acceptable.

---

## Step 1: Load historical data + run validation backtest

```bash
# Load 1 year of BTC/ETH 5M candles from Binance (free, no key required)
python scripts/load_historical_data.py

# Run the validation backtest with the updated scoring engine
python scripts/run_validation_backtest.py --symbol BTCUSDT --months 12
```

Expected output must show:
- Profit Factor ≥ 1.5 ✅
- Max Drawdown ≤ 15% ✅
- Win Rate ≥ 60% (or note if still in gap — do NOT fake it)
- Sharpe Ratio ≥ 2.0 (or note the gap — do NOT deploy without fixing honestly)

**If Sharpe < 2.0:** Do not flip to paper deployment. Document the gap in
`docs/phase4-backtest-report.md` and iterate the strategy.

---

## Step 2: Configure environment variables

### Backend (.env)
```bash
cp .env.example .env
```

Fill in all keys per `docs/SETUP_GUIDE.md`. Minimum required:
```
LUMARE_ALLOW_LIVE=0          # NEVER change this without legal/regulatory clearance
LUMARE_JWT_SECRET=           # generate: openssl rand -hex 32
LUMARE_ENV=production
FRED_API_KEY=                # free at fred.stlouisfed.org
ANTHROPIC_API_KEY=           # needed for AI signals
```

Optional but recommended:
```
POLYGON_API_KEY=             # real equity prices
QUIVERQUANT_API_KEY=         # congressional/insider data
```

### Verify safety gate
```bash
python -c "import os; assert os.getenv('LUMARE_ALLOW_LIVE','0')=='0', 'LIVE GATE OPEN'"
echo "Safety gate: OK"
```

---

## Step 3: Set up Supabase

1. Create project at https://supabase.com (free tier is sufficient for launch)
2. Settings → API → copy Project URL and anon key
3. Run SQL: copy contents of `scripts/supabase_setup.sql` into Supabase SQL Editor, run it
4. Verify tables created:
   ```sql
   SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname='public';
   ```
   Expected: `profiles`, `watchlists`, `paper_trades`, `signal_journal` — all with `rowsecurity=true`
5. Test RLS: try accessing another user's data — should fail with "no rows returned"

---

## Step 4: Set up Stripe

1. Login at https://dashboard.stripe.com
2. Products → Create two products:
   - **Lumare Wealth** — $49/month recurring
   - **Lumare Private** — $199/month recurring
3. Copy price IDs (format: `price_...`) from each product
4. Developers → API Keys → copy publishable key and secret key

---

## Step 5: Deploy backend

### Railway (recommended)
```bash
# In Railway dashboard:
# 1. New Project → Deploy from GitHub → BlakeFrontier42/lumare-project
# 2. Root directory: .  (NOT /backend — Railway handles the Procfile)
# 3. Start command: cd backend && uvicorn api.app:app --host 0.0.0.0 --port $PORT --workers 1
# 4. Add all env vars from .env
# 5. Add PostgreSQL service → DATABASE_URL auto-injected
```

After deploy, verify:
```bash
curl https://YOUR-RAILWAY-URL.railway.app/api/health
# Expected: {"status":"ok",...}

curl https://YOUR-RAILWAY-URL.railway.app/api/health/deep
# Expected: {"status":"ok","checks":{"engine":"ok","live_trading_disabled":true,...}}
```

**CRITICAL:** Verify `live_trading_disabled: true` in the deep health check before proceeding.

---

## Step 6: Deploy frontend to Vercel

```bash
cd frontend
npm ci

# Set environment variables in Vercel Dashboard first, then:
vercel --prod
```

**Required Vercel environment variables:**
```
NEXT_PUBLIC_API_URL=https://YOUR-RAILWAY-URL.railway.app
NEXT_PUBLIC_SUPABASE_URL=https://YOUR-PROJECT.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJ...
SUPABASE_SERVICE_ROLE_KEY=eyJ...     ← server-only, mark sensitive
NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_live_...
STRIPE_SECRET_KEY=sk_live_...        ← server-only, mark sensitive
STRIPE_WEBHOOK_SECRET=whsec_...      ← server-only, mark sensitive
NEXT_PUBLIC_STRIPE_PRICE_WEALTH=price_...
NEXT_PUBLIC_STRIPE_PRICE_PRIVATE=price_...
NEXT_PUBLIC_APP_URL=https://app.lumare.io
NEXT_PUBLIC_LIVE_TRADING_ENABLED=    ← leave blank = UI shows lock icon on LIVE button
```

---

## Step 7: Configure Stripe webhook

1. Stripe Dashboard → Webhooks → Add endpoint
2. URL: `https://app.lumare.io/api/billing/webhook`
3. Events: `checkout.session.completed`, `customer.subscription.deleted`, `customer.subscription.updated`
4. Copy signing secret → add as `STRIPE_WEBHOOK_SECRET` in Vercel env

---

## Step 8: Set up domain

In your DNS provider:
```
A      @      76.76.21.21      (Vercel's IP)
CNAME  app    cname.vercel-dns.com
CNAME  api    YOUR-RAILWAY-APP.railway.app
```

In Vercel Dashboard → Settings → Domains → Add `app.lumare.io`

SSL is automatic. Allow 15 minutes for propagation.

---

## Step 9: Smoke tests

```bash
# Test backend
python scripts/pre_deploy_check.py --api-url https://api.lumare.io

# Test frontend (manual)
# Open https://app.lumare.io in browser
# Verify:
# [ ] Home page loads with Market Pulse bar
# [ ] Intel page loads, tabs are clickable
# [ ] Trade page shows LIVE button with lock icon
# [ ] Macro page shows regime (may be empty if no data yet)
# [ ] Bot page shows "STOPPED" status
# [ ] Settings page loads
# [ ] Clicking "Start Bot" returns a response (even if it's "no data")
```

---

## Step 10: Ongoing

- **Monitor:** Check `/api/health/deep` — set up uptime monitor (UptimeRobot free tier works)
- **Logs:** Railway/Render dashboard shows backend logs; Vercel shows frontend logs
- **Error tracking:** Set `SENTRY_DSN` for production error monitoring
- **Data freshness:** Run `python scripts/load_historical_data.py` weekly or set up a cron job

---

## Safety rules (permanent)

These never change without explicit human + legal decision:

1. `LUMARE_ALLOW_LIVE=0` in all environments until you have:
   - ≥6 months of validated paper trading track record
   - Legal review complete
   - Explicit human decision to flip the flag

2. `NEXT_PUBLIC_LIVE_TRADING_ENABLED` not set → UI shows lock on LIVE button

3. Every performance number displayed traces to a real computation or is labeled SAMPLE

4. The bot's paper track record must match the backtest report exactly — if it doesn't, that's a bug to fix, not paper over

5. Do not modify backtest parameters to reach target metrics — change the strategy

---

*Last updated: 2026-05-31*
