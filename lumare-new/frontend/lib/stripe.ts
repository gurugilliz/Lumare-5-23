/**
 * Stripe utilities for Lumare billing.
 *
 * Environment variables required:
 *   NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY  (client-safe)
 *   STRIPE_SECRET_KEY                   (server-side only — never in client code)
 *   STRIPE_WEBHOOK_SECRET               (server-side only)
 *
 * Pricing tiers:
 *   Core:    Free
 *   Wealth:  $49/month  (Stripe price ID: set in STRIPE_PRICE_WEALTH)
 *   Private: $199/month (Stripe price ID: set in STRIPE_PRICE_PRIVATE)
 *
 * COMPLIANCE GATE: RIA Seat, Managed AUM, and Proprietary Fund tiers are
 * gated and must not be wired to live billing until legal/licensing sign-off.
 * See CLAUDE.md §7 and COMPLIANCE GATE comments below.
 */

export const STRIPE_PK = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? "";
export const isStripeConfigured = Boolean(STRIPE_PK);

// ─── Price IDs ────────────────────────────────────────────
// Set these in your Vercel / .env.local after creating products in Stripe dashboard

export const STRIPE_PRICE_IDS = {
  wealth: process.env.NEXT_PUBLIC_STRIPE_PRICE_WEALTH ?? "",
  private: process.env.NEXT_PUBLIC_STRIPE_PRICE_PRIVATE ?? "",
  // COMPLIANCE GATE: do NOT add ria/aum/fund here until licensed
} as const;

export type StripePriceTier = keyof typeof STRIPE_PRICE_IDS;

// ─── Tier feature gating ──────────────────────────────────

export type FeatureKey =
  | "unlimited_signals"
  | "options_flow"
  | "macro_suite"
  | "portfolio_builder"
  | "strategy_marketplace"
  | "risk_war_room"
  | "alpha_feeds"
  | "priority_support";

export const TIER_FEATURES: Record<string, FeatureKey[]> = {
  core: [],
  wealth: ["unlimited_signals", "options_flow", "macro_suite", "portfolio_builder"],
  private: [
    "unlimited_signals", "options_flow", "macro_suite", "portfolio_builder",
    "strategy_marketplace", "risk_war_room", "alpha_feeds", "priority_support",
  ],
};

export function hasFeature(tier: string, feature: FeatureKey): boolean {
  return TIER_FEATURES[tier]?.includes(feature) ?? false;
}

// ─── Checkout helper (client-side) ───────────────────────

export async function createCheckoutSession(
  tier: StripePriceTier,
  userId: string,
  returnTo?: string,
): Promise<string | null> {
  if (!isStripeConfigured) {
    console.warn("Stripe not configured — cannot create checkout session");
    return null;
  }

  const res = await fetch("/api/billing/create-checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tier, userId, returnTo }),
  });

  if (!res.ok) return null;
  const { url } = await res.json();
  return url;
}

// ─── Portal helper (manage subscription) ─────────────────

export async function createPortalSession(userId: string): Promise<string | null> {
  const res = await fetch("/api/billing/portal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId }),
  });
  if (!res.ok) return null;
  const { url } = await res.json();
  return url;
}
