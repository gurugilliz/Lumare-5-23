/**
 * ApiHealthBanner — fixed banner that appears when the backend API is down.
 *
 * Subscribes to apiFetch's internal health tracker. Shows after 2 consecutive
 * failures and disappears on the first success. Manual retry button.
 */
"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { subscribeApiHealth, apiFetch, API_BASE } from "@/lib/api";

export function ApiHealthBanner() {
  const [up, setUp] = useState(true);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    return subscribeApiHealth(setUp);
  }, []);

  if (up) return null;

  const retry = async () => {
    setRetrying(true);
    await apiFetch("/api/health");
    // apiFetch will flip health up if the request succeeds
    setRetrying(false);
  };

  return (
    <div
      className="fixed top-0 inset-x-0 z-[300] px-3 py-2 bg-[#e05252]/95 backdrop-blur border-b border-[#e05252] flex items-center justify-center gap-3 shadow-lg"
      role="alert"
    >
      <AlertTriangle size={14} className="text-white flex-shrink-0" />
      <div className="text-xs font-mono text-white/95 flex-1 min-w-0">
        <span className="font-semibold">API offline</span>
        <span className="hidden sm:inline text-white/75 ml-2">
          — signals, scanner, and journal won&apos;t update. Check backend on{" "}
          <code className="text-white">{API_BASE}</code>.
        </span>
      </div>
      <button
        onClick={retry}
        disabled={retrying}
        className="flex items-center gap-1 px-2 py-1 rounded bg-white/15 text-white text-[11px] font-mono hover:bg-white/25 disabled:opacity-50 transition-colors"
      >
        <RefreshCw size={10} className={retrying ? "animate-spin" : ""} />
        Retry
      </button>
    </div>
  );
}
