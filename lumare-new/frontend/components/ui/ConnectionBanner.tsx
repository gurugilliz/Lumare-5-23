"use client";

/**
 * ConnectionBanner — honest stale-data indicator.
 *
 * Subscribes to the shared API health tracker (lib/api.ts). When the
 * backend stops responding (3+ consecutive failures), every page is by
 * definition rendering last-known values — this banner says so instead of
 * letting a frozen "NORMAL" risk dashboard masquerade as live (CLAUDE.md #5).
 */

import { useEffect, useState } from "react";
import { WifiOff } from "lucide-react";
import { getApiHealth, subscribeApiHealth, type ApiHealth } from "@/lib/api";

function ageSeconds(ts: number | null): number | null {
  if (ts == null) return null;
  return Math.max(0, Math.round((Date.now() - ts) / 1000));
}

export function ConnectionBanner() {
  const [health, setHealth] = useState<ApiHealth | null>(null);
  const [, forceTick] = useState(0);

  useEffect(() => {
    setHealth(getApiHealth());
    const unsubscribe = subscribeApiHealth(setHealth);
    // Re-render every 5s while offline so the "Xs ago" stays honest
    const tick = setInterval(() => forceTick((n) => n + 1), 5_000);
    return () => {
      unsubscribe();
      clearInterval(tick);
    };
  }, []);

  if (!health || health.online) return null;

  const age = ageSeconds(health.lastSuccess);
  return (
    <div
      role="alert"
      className="fixed top-0 inset-x-0 z-[100] flex items-center justify-center gap-2 bg-loss/95 text-white text-xs font-mono py-1.5 px-3"
    >
      <WifiOff size={13} aria-hidden />
      <span className="font-semibold uppercase tracking-widest">Connection lost</span>
      <span className="opacity-90">
        — displayed data may be stale
        {age != null ? ` (last update ${age < 120 ? `${age}s` : `${Math.round(age / 60)}m`} ago)` : " (no successful update this session)"}
      </span>
    </div>
  );
}
