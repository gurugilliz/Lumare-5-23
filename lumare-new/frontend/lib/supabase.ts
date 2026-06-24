/**
 * Supabase client utilities for Lumare.
 *
 * Environment variables required (add to Vercel and .env.local):
 *   NEXT_PUBLIC_SUPABASE_URL
 *   NEXT_PUBLIC_SUPABASE_ANON_KEY
 *   SUPABASE_SERVICE_ROLE_KEY  (server-side only — never expose to client)
 *
 * Falls back gracefully when Supabase is not configured (local dev with JWT auth).
 */

import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

export const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

// Browser client — safe to use in client components
export const supabase = isSupabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
  : null;

// ─── Auth helpers ─────────────────────────────────────────

export async function supabaseSignIn(email: string, password: string) {
  if (!supabase) throw new Error("Supabase not configured");
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw new Error(error.message);
  return data;
}

export async function supabaseSignUp(email: string, password: string) {
  if (!supabase) throw new Error("Supabase not configured");
  const { data, error } = await supabase.auth.signUp({ email, password });
  if (error) throw new Error(error.message);
  return data;
}

export async function supabaseSignOut() {
  if (!supabase) return;
  await supabase.auth.signOut();
}

export async function supabaseGetSession() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session;
}

export async function supabaseGetUser() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getUser();
  return data.user;
}

// ─── Subscription tiers ───────────────────────────────────

export type SubscriptionTier = "core" | "wealth" | "private" | "ria";

export const TIER_LIMITS: Record<SubscriptionTier, { label: string; price: number; features: string[] }> = {
  core: {
    label: "Core",
    price: 0,
    features: ["Watchlist", "Basic charts", "Intel (5 signals/day)", "Paper trading"],
  },
  wealth: {
    label: "Wealth",
    price: 49,
    features: ["Everything in Core", "Unlimited signals", "Options flow", "Macro suite", "Portfolio builder"],
  },
  private: {
    label: "Private",
    price: 199,
    features: ["Everything in Wealth", "Strategy Marketplace", "Risk War Room", "Congressional/Insider Alpha", "Priority support"],
  },
  ria: {
    label: "RIA Seat",
    price: 0, // Custom pricing — COMPLIANCE GATE: not for sale until adviser registration
    features: ["Multi-client dashboard", "White-label reports", "API access"],
  },
};

// COMPLIANCE GATE: RIA, Managed AUM, and Fund seats require legal/regulatory
// sign-off before going live. These tiers are stubbed — do not wire billing.
export const COMPLIANCE_GATED_TIERS: SubscriptionTier[] = ["ria"];
