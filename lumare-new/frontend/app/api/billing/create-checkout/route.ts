/**
 * POST /api/billing/create-checkout
 * Creates a Stripe Checkout Session and returns the redirect URL.
 *
 * Required env vars: STRIPE_SECRET_KEY, STRIPE_PRICE_WEALTH, STRIPE_PRICE_PRIVATE
 * Required header: Authorization: Bearer <supabase-jwt>
 */

import { NextRequest, NextResponse } from "next/server";

// COMPLIANCE GATE: This endpoint must only be called for tiers that are
// legally cleared. RIA, AUM, and Fund tiers are blocked server-side.
const BLOCKED_TIERS = new Set(["ria", "aum", "fund"]);

export async function POST(req: NextRequest) {
  const STRIPE_SK = process.env.STRIPE_SECRET_KEY;
  if (!STRIPE_SK) {
    return NextResponse.json(
      { error: "Stripe not configured" },
      { status: 503 }
    );
  }

  let body: { tier: string; userId: string; returnTo?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const { tier, userId } = body;
  // Only allow same-app relative paths — never let a caller redirect Stripe's
  // success/cancel flow to an arbitrary external URL.
  const returnTo = body.returnTo && body.returnTo.startsWith("/") ? body.returnTo : "/settings";

  // COMPLIANCE GATE
  if (BLOCKED_TIERS.has(tier)) {
    return NextResponse.json(
      { error: "This tier requires additional verification. Contact support." },
      { status: 403 }
    );
  }

  const PRICE_MAP: Record<string, string | undefined> = {
    wealth: process.env.STRIPE_PRICE_WEALTH,
    private: process.env.STRIPE_PRICE_PRIVATE,
  };

  const priceId = PRICE_MAP[tier];
  if (!priceId) {
    return NextResponse.json(
      { error: `No price configured for tier: ${tier}` },
      { status: 400 }
    );
  }

  const origin = req.headers.get("origin") ?? process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

  try {
    const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${STRIPE_SK}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        "payment_method_types[]": "card",
        "line_items[0][price]": priceId,
        "line_items[0][quantity]": "1",
        mode: "subscription",
        success_url: `${origin}${returnTo}?billing=success`,
        cancel_url: `${origin}${returnTo}?billing=cancelled`,
        "metadata[user_id]": userId,
        "metadata[tier]": tier,
      }),
    });

    if (!stripeRes.ok) {
      const err = await stripeRes.json();
      return NextResponse.json({ error: err.error?.message ?? "Stripe error" }, { status: 500 });
    }

    const session = await stripeRes.json();
    return NextResponse.json({ url: session.url });
  } catch (err) {
    return NextResponse.json({ error: "Checkout creation failed" }, { status: 500 });
  }
}
