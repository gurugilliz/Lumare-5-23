/**
 * POST /api/billing/portal
 * Creates a Stripe Customer Portal session for subscription management.
 */

import { NextRequest, NextResponse } from "next/server";

export async function POST(req: NextRequest) {
  const STRIPE_SK = process.env.STRIPE_SECRET_KEY;
  if (!STRIPE_SK) {
    return NextResponse.json({ error: "Stripe not configured" }, { status: 503 });
  }

  let body: { userId: string; customerId?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const origin = req.headers.get("origin") ?? process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
  const customerId = body.customerId ?? "";

  if (!customerId) {
    return NextResponse.json({ error: "No Stripe customer ID found" }, { status: 400 });
  }

  const stripeRes = await fetch("https://api.stripe.com/v1/billing_portal/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${STRIPE_SK}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      customer: customerId,
      return_url: `${origin}/settings`,
    }),
  });

  if (!stripeRes.ok) {
    return NextResponse.json({ error: "Portal session creation failed" }, { status: 500 });
  }

  const session = await stripeRes.json();
  return NextResponse.json({ url: session.url });
}
