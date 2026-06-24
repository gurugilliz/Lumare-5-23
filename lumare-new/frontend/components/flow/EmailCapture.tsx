"use client";

import { useState, useCallback } from "react";
import { Mail, Loader2, Check } from "lucide-react";
import { apiFetchResult } from "@/lib/api";

export function EmailCapture() {
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [error, setError] = useState<string | null>(null);

  const submit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setStatus("loading");
      setError(null);
      const res = await apiFetchResult<{ ok?: boolean }>("/api/leads", {
        method: "POST",
        body: JSON.stringify({ email, source: "flow_page" }),
      });
      if (res.data?.ok) {
        setStatus("done");
      } else {
        setStatus("error");
        setError(res.error ?? "Couldn't save your email — try again shortly");
      }
    },
    [email],
  );

  if (status === "done") {
    return (
      <div className="rounded-xl border border-profit/25 bg-profit/5 p-4 flex items-center gap-3">
        <Check size={16} className="text-profit shrink-0" />
        <p className="text-xs text-text-secondary">
          You&apos;re on the list — we&apos;ll email you when new Flow signals or features ship.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-bg-elevated p-4">
      <div className="flex items-center gap-2 mb-1">
        <Mail size={14} className="text-blue-400" />
        <h3 className="font-heading text-sm font-semibold text-text-primary">Get notified of new Flow signals</h3>
      </div>
      <p className="text-[11px] text-text-tertiary mb-3">
        No spam — occasional updates when we ship new flow intelligence or open the paid Options scanner.
      </p>
      <form onSubmit={submit} className="flex flex-col sm:flex-row gap-2">
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          className="flex-1 px-3 py-2 rounded-lg bg-bg-secondary border border-border text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-profit/40"
        />
        <button
          type="submit"
          disabled={status === "loading"}
          className="px-4 py-2 rounded-lg bg-profit text-black text-xs font-semibold hover:bg-profit/90 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
        >
          {status === "loading" ? <Loader2 size={13} className="animate-spin" /> : "Notify me"}
        </button>
      </form>
      {status === "error" && error && <p className="text-[10px] text-loss mt-2">{error}</p>}
    </div>
  );
}
