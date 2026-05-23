/**
 * TradingViewAlertsFeed — renders TradingView webhook alerts.
 *
 * Configure TV Alert → "Webhook URL" to POST to
 *   http://<your-host>/api/webhooks/tradingview
 *
 * Alert message body (JSON):
 *   {"symbol": "{{ticker}}", "action": "{{strategy.order.action}}",
 *    "price": {{close}}, "time": "{{time}}", "message": "your note"}
 *
 * Optional: set TV_WEBHOOK_SECRET env + include "secret":"..." in the body.
 */
"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import {
  Radio, Loader2, RefreshCw, ArrowUpRight, ArrowDownRight, Clock,
  AlertCircle,
} from "lucide-react";
import { apiFetch } from "@/lib/api";

interface TVAlert {
  received_at: string;
  symbol: string | null;
  action: string | null;
  price: number | null;
  tv_time: string | null;
  message: string | null;
  strategy: string | null;
  source: string;
}

function timeAgo(iso: string | null): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const s = Math.floor((Date.now() - t) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function sideColor(action: string | null): string {
  const a = (action || "").toLowerCase();
  if (a.includes("buy") || a.includes("long")) return "#22c55e";
  if (a.includes("sell") || a.includes("short")) return "#e05252";
  return "#6b7280";
}

export function TradingViewAlertsFeed() {
  const [alerts, setAlerts] = useState<TVAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const res = await apiFetch<{ alerts: TVAlert[]; count: number }>(
      "/api/webhooks/tradingview?limit=50",
    );
    setAlerts(res?.alerts ?? []);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, 15_000);
    return () => clearInterval(id);
  }, [load]);

  if (loading) {
    return (
      <div className="bg-bg-card rounded-xl border border-white/[0.04] p-4 flex items-center justify-center gap-2">
        <Loader2 size={14} className="animate-spin text-white/40" />
        <span className="text-xs font-mono text-white/40">Loading TradingView alerts…</span>
      </div>
    );
  }

  return (
    <div className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-5 py-3 border-b border-white/[0.04]">
        <div className="flex items-center gap-2">
          <Radio size={14} className="text-[#8b5cf6]" />
          <h3 className="font-heading text-sm font-semibold text-white">TradingView Alerts</h3>
          <span className="text-[10px] font-mono uppercase tracking-wider text-white/40">
            {alerts.length} recent
          </span>
        </div>
        <button
          onClick={() => { setRefreshing(true); load(); }}
          className="p-1.5 rounded hover:bg-white/[0.06] text-white/40 hover:text-white transition-colors"
          title="Refresh"
        >
          <RefreshCw size={12} className={refreshing ? "animate-spin" : ""} />
        </button>
      </div>

      {/* Empty state with setup instructions */}
      {alerts.length === 0 ? (
        <div className="px-5 py-5 text-xs text-white/60 leading-relaxed">
          <div className="flex items-start gap-2 mb-3">
            <AlertCircle size={14} className="text-[#8b5cf6] mt-0.5 flex-shrink-0" />
            <p>
              No TradingView alerts yet. To wire TV → Lumare:
            </p>
          </div>
          <ol className="list-decimal list-inside space-y-1 text-white/50 text-[11px] pl-2">
            <li>On tradingview.com, open any chart → click the alarm icon → Create Alert</li>
            <li>
              Set <span className="font-mono text-white/80">Webhook URL</span> to{" "}
              <span className="font-mono text-[#8b5cf6]">
                http://&lt;your-host&gt;/api/webhooks/tradingview
              </span>
            </li>
            <li>
              Set <span className="font-mono text-white/80">Message</span> to JSON:
              <pre className="mt-1 bg-black/40 p-2 rounded text-[10px] text-white/70 leading-snug">
{`{"symbol":"{{ticker}}","action":"{{strategy.order.action}}",
"price":{{close}},"message":"your note"}`}
              </pre>
            </li>
            <li>Save. Alerts appear here within 15 seconds of firing.</li>
          </ol>
        </div>
      ) : (
        <div className="divide-y divide-white/[0.04] max-h-[480px] overflow-y-auto">
          {alerts.map((a, idx) => {
            const color = sideColor(a.action);
            const isBuy = (a.action || "").toLowerCase().includes("buy")
              || (a.action || "").toLowerCase().includes("long");
            return (
              <div
                key={`${a.received_at}-${idx}`}
                className="flex items-center gap-3 px-5 py-2.5 text-xs hover:bg-white/[0.02]"
              >
                <div
                  className="w-7 h-7 rounded flex items-center justify-center flex-shrink-0"
                  style={{ backgroundColor: `${color}14`, border: `1px solid ${color}30` }}
                >
                  {isBuy ? (
                    <ArrowUpRight size={12} style={{ color }} />
                  ) : (
                    <ArrowDownRight size={12} style={{ color }} />
                  )}
                </div>
                <div className="flex-shrink-0 w-16 font-mono font-semibold uppercase" style={{ color }}>
                  {a.action || "?"}
                </div>
                <div className="flex-shrink-0 w-16 font-mono font-bold text-white">
                  {a.symbol ? (
                    <Link
                      href={`/trade?symbol=${encodeURIComponent(a.symbol)}`}
                      onClick={(e) => e.stopPropagation()}
                      className="hover:underline decoration-[#8b5cf6]/50"
                      title={`Open ${a.symbol} in /trade`}
                    >
                      {a.symbol}
                    </Link>
                  ) : "—"}
                </div>
                <div className="flex-shrink-0 w-24 font-mono text-white/80">
                  {a.price != null ? `$${a.price.toFixed(2)}` : "—"}
                </div>
                <div className="flex-1 min-w-0 text-white/60 truncate">
                  {a.message || a.strategy || "no message"}
                </div>
                <div className="flex-shrink-0 flex items-center gap-1 text-[10px] font-mono text-white/40">
                  <Clock size={9} /> {timeAgo(a.received_at)}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
