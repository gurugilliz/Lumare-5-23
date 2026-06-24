/**
 * POST /api/billing/webhook
 * Receives Stripe webhook events and updates user subscription tier.
 *
 * Required env vars: STRIPE_WEBHOOK_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 *
 * Configure in Stripe Dashboard → Webhooks:
 *   Events: checkout.session.completed, customer.subscription.deleted,
 *            customer.subscription.updated
 *   URL: https://yourdomain.com/api/billing/webhook
 */

import { NextRequest, NextResponse } from "next/server";

// COMPLIANCE GATE: These tiers require legal/regulatory clearance before activation.
// The webhook must never set a user's tier to any of these, regardless of what
// Stripe sends. If a payment is received for a blocked tier, log it but don't activate.
const COMPLIANCE_BLOCKED_TIERS = new Set(["ria", "aum", "fund", "managed"]);

const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET ?? "";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";

// The backend's local JWT/session auth (not Supabase) is the identity system
// real users actually log in with — see PROGRESS.md Phase 3. Subscription
// truth is synced there via a shared-secret internal endpoint; the Supabase
// write below is kept for accounts that opt into NEXT_PUBLIC_USE_SUPABASE_AUTH.
const BACKEND_URL =
  process.env.BACKEND_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  "https://lumare-project-production.up.railway.app";
const INTERNAL_SECRET = process.env.LUMARE_INTERNAL_SECRET ?? "";

// Reject events whose Stripe timestamp is older than this (replay window).
const SIGNATURE_TOLERANCE_SECONDS = 300;

/** Constant-time string comparison — a plain === leaks timing information
 *  an attacker can use to forge signatures byte by byte. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyStripeSignature(body: string, signature: string, secret: string): Promise<boolean> {
  if (!secret) return false;

  // Stripe-Signature format: "t=<unix>,v1=<hex>[,v1=...,v0=...]"
  let timestamp = "";
  const v1Signatures: string[] = [];
  for (const part of signature.split(",")) {
    const [k, v] = part.split("=", 2);
    if (k?.trim() === "t" && v) timestamp = v.trim();
    if (k?.trim() === "v1" && v) v1Signatures.push(v.trim());
  }
  if (!timestamp || v1Signatures.length === 0) return false;

  // Replay protection: refuse stale timestamps.
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > SIGNATURE_TOLERANCE_SECONDS) {
    return false;
  }

  const signedPayload = `${timestamp}.${body}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signedPayload));
  const hex = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return v1Signatures.some((candidate) => timingSafeEqual(hex, candidate));
}

async function updateUserTier(userId: string, tier: string, active: boolean) {
  // COMPLIANCE GATE: Never activate a blocked tier regardless of payment received
  if (active && COMPLIANCE_BLOCKED_TIERS.has(tier.toLowerCase())) {
    console.error(
      `COMPLIANCE GATE: Blocked tier activation attempt for tier="${tier}" userId="${userId}". ` +
      "This tier requires legal/regulatory clearance. Payment received but tier NOT activated."
    );
    return; // do not activate — refund manually if needed
  }

  if (INTERNAL_SECRET) {
    try {
      const res = await fetch(`${BACKEND_URL.replace(/\/$/, "")}/api/internal/update-subscription`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-internal-secret": INTERNAL_SECRET },
        body: JSON.stringify({ user_id: userId, tier, active }),
      });
      if (!res.ok) {
        console.error(`Backend subscription sync failed for userId=${userId}: HTTP ${res.status}`);
      }
    } catch (err) {
      console.error(`Backend subscription sync failed for userId=${userId}:`, err);
    }
  } else {
    console.error("LUMARE_INTERNAL_SECRET not configured — subscription sync to backend skipped");
  }

  // Supabase write kept for accounts on the opt-in Supabase auth path
  // (NEXT_PUBLIC_USE_SUPABASE_AUTH=1) — harmless no-op for everyone else
  // since they have no matching Supabase profiles row.
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return;

  await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}`, {
    method: "PATCH",
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify({
      subscription_tier: active ? tier : "core",
      subscription_active: active,
      updated_at: new Date().toISOString(),
    }),
  });
}

export async function POST(req: NextRequest) {
  const body = await req.text();
  const signature = req.headers.get("stripe-signature") ?? "";

  // FAIL CLOSED: a webhook that can change subscription tiers must never
  // process unsigned events. If the secret isn't configured, reject —
  // previously an unset STRIPE_WEBHOOK_SECRET skipped verification entirely,
  // letting any unsigned POST set a user's tier.
  if (!WEBHOOK_SECRET) {
    console.error("STRIPE_WEBHOOK_SECRET not configured — rejecting webhook event");
    return NextResponse.json({ error: "Webhook not configured" }, { status: 503 });
  }
  if (!(await verifyStripeSignature(body, signature, WEBHOOK_SECRET))) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  let event: { type: string; data: { object: Record<string, unknown> } };
  try {
    event = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      const userId = (session.metadata as Record<string, string>)?.user_id;
      const tier = (session.metadata as Record<string, string>)?.tier;
      if (userId && tier) await updateUserTier(userId, tier, true);
      break;
    }
    case "customer.subscription.deleted": {
      const sub = event.data.object;
      const userId = (sub.metadata as Record<string, string>)?.user_id;
      if (userId) await updateUserTier(userId, "core", false);
      break;
    }
    case "customer.subscription.updated": {
      const sub = event.data.object as Record<string, unknown>;
      const userId = ((sub.metadata as Record<string, string>) ?? {})?.user_id;
      const status = sub.status as string;
      if (userId) {
        const active = status === "active" || status === "trialing";
        const tier = ((sub.metadata as Record<string, string>) ?? {})?.tier ?? "wealth";
        await updateUserTier(userId, tier, active);
      }
      break;
    }
  }

  return NextResponse.json({ received: true });
}
