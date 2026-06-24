-- ============================================================
-- Lumare — Supabase Database Setup
-- Run this in the Supabase SQL Editor after creating your project.
-- See docs/DEPLOY.md for step-by-step instructions.
-- ============================================================

-- ─── User Profiles ──────────────────────────────────────────
-- Extends Supabase auth.users with subscription and preferences

CREATE TABLE IF NOT EXISTS public.profiles (
  id                   UUID REFERENCES auth.users(id) ON DELETE CASCADE PRIMARY KEY,
  email                TEXT,
  display_name         TEXT,
  subscription_tier    TEXT NOT NULL DEFAULT 'core'
                         CHECK (subscription_tier IN ('core', 'wealth', 'private', 'ria')),
  subscription_active  BOOLEAN NOT NULL DEFAULT FALSE,
  stripe_customer_id   TEXT UNIQUE,
  stripe_subscription_id TEXT,
  subscription_expires_at TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.profiles IS
  'Extended user profile with Stripe subscription state. One row per auth.users entry.';
COMMENT ON COLUMN public.profiles.subscription_tier IS
  'core=free, wealth=$49, private=$199. ria=COMPLIANCE GATED — do not set without legal clearance.';

-- Row-Level Security: users may only read/write their own profile
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "users_own_profile_select" ON public.profiles
  FOR SELECT USING (auth.uid() = id);

-- Users can update their own row. Subscription tier changes are handled
-- exclusively by the Stripe webhook (service role), which bypasses RLS.
-- OLD is not available in WITH CHECK (that's a trigger construct) — keep this simple.
CREATE POLICY "users_own_profile_update" ON public.profiles
  FOR UPDATE USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- Service role (Stripe webhook) may update any profile
-- The service role bypasses RLS automatically — no policy needed.


-- ─── Watchlists ───────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.watchlists (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  symbols    JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.watchlists ENABLE ROW LEVEL SECURITY;

CREATE POLICY "users_own_watchlists" ON public.watchlists
  FOR ALL USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);


-- ─── Paper Trade Logs ────────────────────────────────────────
-- Mirrors the paper trades stored locally for cloud sync

CREATE TABLE IF NOT EXISTS public.paper_trades (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  symbol         TEXT NOT NULL,
  side           TEXT NOT NULL CHECK (side IN ('LONG', 'SHORT')),
  entry_price    NUMERIC,
  exit_price     NUMERIC,
  quantity       NUMERIC,
  pnl            NUMERIC,
  pnl_pct        NUMERIC,
  signal_score   INTEGER,
  regime         TEXT,
  entry_time     TIMESTAMPTZ,
  exit_time      TIMESTAMPTZ,
  status         TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  strategy       TEXT,
  notes          TEXT
);

ALTER TABLE public.paper_trades ENABLE ROW LEVEL SECURITY;

CREATE POLICY "users_own_trades" ON public.paper_trades
  FOR ALL USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);


-- ─── Signal Journal ──────────────────────────────────────────
-- Stores fired signals with outcomes for adaptive learning

CREATE TABLE IF NOT EXISTS public.signal_journal (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  symbol         TEXT NOT NULL,
  direction      TEXT NOT NULL,
  composite_score NUMERIC,
  eligibility_tier TEXT,
  regime         TEXT,
  entry_price    NUMERIC,
  stop_price     NUMERIC,
  target_price   NUMERIC,
  fired_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  outcome        TEXT CHECK (outcome IN ('WIN', 'LOSS', 'SCRATCH', 'PENDING')),
  outcome_pnl    NUMERIC,
  notes          TEXT
);

ALTER TABLE public.signal_journal ENABLE ROW LEVEL SECURITY;

CREATE POLICY "users_own_signals" ON public.signal_journal
  FOR ALL USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);


-- ─── Flow page email capture ──────────────────────────────────
-- Public lead-gen signups from the free /flow page. Inserted only via the
-- server-side /api/leads route (service role key) — never directly from the
-- browser — so no anon INSERT policy is needed.

CREATE TABLE IF NOT EXISTS public.flow_email_signups (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email      TEXT NOT NULL,
  source     TEXT NOT NULL DEFAULT 'flow_page',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS flow_email_signups_email_idx
  ON public.flow_email_signups (lower(email));

ALTER TABLE public.flow_email_signups ENABLE ROW LEVEL SECURITY;
-- No policies: only the service role (server-side, bypasses RLS) reads/writes this table.


-- ─── Auto-create profile on signup ───────────────────────────

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, display_name)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'name', NEW.email)
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();


-- ─── Updated-at trigger ───────────────────────────────────────

CREATE OR REPLACE FUNCTION public.update_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

CREATE OR REPLACE TRIGGER watchlists_updated_at
  BEFORE UPDATE ON public.watchlists
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();


-- ─── Verification query ───────────────────────────────────────
-- Run this after setup to confirm all tables and policies exist:

/*
SELECT
  schemaname,
  tablename,
  rowsecurity
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename IN ('profiles', 'watchlists', 'paper_trades', 'signal_journal')
ORDER BY tablename;

SELECT tablename, policyname, cmd
FROM pg_policies
WHERE schemaname = 'public'
ORDER BY tablename, policyname;
*/
