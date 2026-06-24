/**
 * POST /api/leads
 * Email capture for the free /flow page. Writes to Supabase
 * `flow_email_signups` via the service role key (server-side only).
 *
 * Requires the `flow_email_signups` table — see scripts/supabase_setup.sql.
 * If Supabase isn't configured or the table doesn't exist yet, this returns
 * an honest error rather than a fabricated "subscribed" response.
 */

import { NextRequest, NextResponse } from "next/server";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Basic per-IP cooldown to slow down scripted abuse. Best-effort only —
// resets on cold start, not a substitute for a real rate limiter.
const lastSubmission = new Map<string, number>();
const COOLDOWN_MS = 10_000;

export async function POST(req: NextRequest) {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    return NextResponse.json({ error: "Email capture isn't configured yet" }, { status: 503 });
  }

  let body: { email?: string; source?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const email = (body.email ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    return NextResponse.json({ error: "Enter a valid email address" }, { status: 400 });
  }

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const now = Date.now();
  const last = lastSubmission.get(ip);
  if (last && now - last < COOLDOWN_MS) {
    return NextResponse.json({ error: "Please wait a moment and try again" }, { status: 429 });
  }
  lastSubmission.set(ip, now);

  const res = await fetch(`${SUPABASE_URL}/rest/v1/flow_email_signups`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal,resolution=ignore-duplicates",
    },
    body: JSON.stringify({ email, source: body.source ?? "flow_page" }),
  });

  // 201 = inserted, 409/2xx-with-ignore-duplicates = already on the list — both are a success
  // from the visitor's point of view. Anything else (missing table, bad key, etc.) is honestly
  // reported rather than shown as "subscribed".
  if (!res.ok && res.status !== 409) {
    const detail = await res.text().catch(() => "");
    console.error(`/api/leads insert failed: ${res.status} ${detail}`);
    return NextResponse.json({ error: "Couldn't save your email — try again shortly" }, { status: 502 });
  }

  return NextResponse.json({ ok: true });
}
