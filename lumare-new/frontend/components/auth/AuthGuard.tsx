"use client";

/**
 * AuthGuard — route-level auth wrapper.
 *
 * Deliberately OPEN: the security model (2026-06-10) is public reads,
 * authenticated mutations. Market data, signals, and dashboards render
 * without a session; every state-changing action (orders, bot control,
 * alerts) requires a Bearer token, enforced server-side in
 * backend/api/app.py via require_auth — pages surface a "log in" error
 * at the point of action. Flip this to a session check only if reads
 * themselves ever become per-user.
 */

export function AuthGuard({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
