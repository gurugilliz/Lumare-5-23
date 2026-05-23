/**
 * PaperTradesLog — reads /api/orders/paper and renders recent paper fills
 * plus any close events (stop/target hits) from the position monitor.
 *
 * Depth #1 additions:
 *   • Entry rows surface slippage_bps + fees as a tooltip on the fill price.
 *   • Close rows render with a STOP/TARGET badge + realized PnL + R-multiple.
 *   • "Run tick" button calls POST /api/orders/paper/tick to force a sweep.
 *
 * Auto-refreshes every 10 seconds so trades show up without manual refresh.
 */
"use client";

import { useEffect, useState, useCallback } from "react";
import {
  TrendingUp, TrendingDown, Clock, RefreshCw, Activity,
  Target as TargetIcon, ShieldOff,
} from "lucide-react";
import { apiFetch, API_BASE } from "@/lib/api";
import { Skeleton } from "@/components/Skeleton";
import { FreshnessBadge } from "@/components/FreshnessBadge";

type EventType = "entry" | "close";

interface PaperOrder {
  id: string;
  event_type?: EventType;               // undefined/missing = "entry" (legacy)
  closes_order_id?: string;
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  fill_price?: number;                  // entry rows
  exit_price?: number;                  // close rows
  exit_reason?: "stop" | "target";      // close rows
  stop: number | null;
  target: number | null;
  notional?: number;
  status: string;
  source?: string;
  signal_score?: number | null;
  signal_label?: string | null;
  filled_at: string;
  cancelled_at?: string;
  // Fill-model attribution (entry rows only)
  slippage_bps?: number;
  slippage_dollars?: number;
  fees?: number;
  impact_bps?: number;
  fill_sources?: {
    bar?: string;
    adv?: string;
    atr?: string;
  };
  // Realized-PnL fields (close rows only)
  pnl?: number;
  pnl_pct?: number;
  r_multiple?: number | null;
}

function timeAgo(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const s = Math.floor((Date.now() - t) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function fmtMoney(n: number | undefined | null): string {
  if (n == null || Number.isNaN(n)) return "—";
  const sign = n < 0 ? "-" : "";
  return `${sign}$${Math.abs(n).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

export function PaperTradesLog() {
  const [orders, setOrders] = useState<PaperOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [ticking, setTicking] = useState(false);
  const [tickMsg, setTickMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await apiFetch<{ orders: PaperOrder[]; count: number }>(
      "/api/orders/paper?limit=50",
    );
    setOrders(res?.orders ?? []);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, 10_000);
    return () => clearInterval(id);
  }, [load]);

  const refresh = () => { setRefreshing(true); load(); };

  const runTick = useCallback(async () => {
    setTicking(true);
    setTickMsg(null);
    try {
      const r = await fetch(`${API_BASE}/api/orders/paper/tick`, { method: "POST" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      const nClosed = (data?.closed ?? []).length;
      setTickMsg(nClosed > 0
        ? `${nClosed} position${nClosed > 1 ? "s" : ""} closed`
        : `checked ${data?.checked ?? 0} · none hit stop/target`);
      await load();
    } catch (e: any) {
      setTickMsg(`sweep failed: ${e?.message ?? "unknown"}`);
    } finally {
      setTicking(false);
      // Auto-hide the message after 5 seconds so it doesn't crowd the header.
      setTimeout(() => setTickMsg(null), 5000);
    }
  }, [load]);

  if (loading) {
    return (
      <div className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3 border-b border-white/[0.04]">
          <Skeleton className="h-4 w-32 block" />
          <Skeleton className="h-4 w-4 block" rounded="sm" />
        </div>
        <div className="divide-y divide-white/[0.04]">
          {[0, 1, 2].map(i => (
            <div key={i} className="flex items-center gap-3 px-5 py-3">
              <Skeleton className="h-7 w-7 block" rounded="sm" />
              <Skeleton className="h-3 w-12 block" />
              <Skeleton className="h-3 w-14 block" />
              <Skeleton className="h-3 w-16 block" />
              <Skeleton className="h-3 w-16 block" />
              <div className="flex-1" />
              <Skeleton className="h-2 w-8 block" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!orders.length) {
    return (
      <div className="bg-bg-card rounded-xl border border-white/[0.04] px-5 py-5">
        <div className="flex items-center gap-2 mb-2">
          <h3 className="font-heading text-sm font-semibold text-white">Paper Trades</h3>
          <span className="text-[10px] font-mono uppercase tracking-wider text-white/40">
            auto-logged from Stage Order
          </span>
        </div>
        <p className="text-xs text-white/50 leading-relaxed">
          No paper orders yet. Go to{" "}
          <a href="/trade?symbol=SPY" className="text-[#8b5cf6] hover:underline font-mono">/trade</a>
          {", "}click a verdict card&apos;s <b className="text-white/80">Stage Order</b> button,
          and fills will auto-appear here with realized P&amp;L once stop/target is hit.
        </p>
      </div>
    );
  }

  return (
    <div className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden">
      <div className="flex items-center justify-between px-5 py-3 border-b border-white/[0.04]">
        <div className="flex items-center gap-2">
          <h3 className="font-heading text-sm font-semibold text-white">Paper Trades</h3>
          <span className="text-[10px] font-mono uppercase tracking-wider text-white/40">
            {orders.length} recent
          </span>
          {tickMsg && (
            <span className="text-[10px] font-mono text-blue-400">{tickMsg}</span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={runTick}
            disabled={ticking}
            className="p-1.5 rounded hover:bg-white/[0.06] text-white/40 hover:text-white transition-colors disabled:opacity-40"
            title="Sweep open positions — close any whose bar crossed stop or target"
          >
            <Activity size={12} className={ticking ? "animate-pulse" : ""} />
          </button>
          <button
            onClick={refresh}
            className="p-1.5 rounded hover:bg-white/[0.06] text-white/40 hover:text-white transition-colors"
            title="Refresh"
          >
            <RefreshCw size={12} className={refreshing ? "animate-spin" : ""} />
          </button>
        </div>
      </div>
      <div className="divide-y divide-white/[0.04]">
        {orders.map((o) => {
          const isClose = o.event_type === "close";
          if (isClose) return <CloseRow key={`${o.id}-close`} o={o} />;
          return <EntryRow key={`${o.id}-${o.status}`} o={o} />;
        })}
      </div>
    </div>
  );
}

// ─── Entry row ──────────────────────────────────────────────
// An opening fill. Shows side, symbol, qty, fill price (with slippage/fee
// tooltip), notional, signal badge, and time-ago.
function EntryRow({ o }: { o: PaperOrder }) {
  const isBuy = o.side === "buy";
  const color = isBuy ? "#22c55e" : "#e05252";
  const isCancelled = o.status === "CANCELLED";

  const slipPart = o.slippage_bps != null
    ? `slip ${o.slippage_bps.toFixed(1)}bps`
    : null;
  const feesPart = o.fees != null && o.fees > 0
    ? `fees ${fmtMoney(o.fees)}`
    : null;
  const attributionTitle = [slipPart, feesPart].filter(Boolean).join(" · ")
    || "no fill-attribution data (pre-Depth-#1 order)";

  return (
    <div
      className={`flex items-center gap-2 sm:gap-3 px-3 sm:px-5 py-2.5 text-xs ${isCancelled ? "opacity-40" : ""}`}
    >
      <div
        className="w-7 h-7 rounded flex items-center justify-center flex-shrink-0"
        style={{ backgroundColor: `${color}14`, border: `1px solid ${color}30` }}
      >
        {isBuy ? <TrendingUp size={12} style={{ color }} /> : <TrendingDown size={12} style={{ color }} />}
      </div>
      <div className="flex-shrink-0 w-12 sm:w-16 font-mono font-semibold" style={{ color }}>
        {isBuy ? "BUY" : "SELL"}
      </div>
      <div className="flex-shrink-0 w-14 sm:w-16 font-mono font-semibold text-white">
        {o.symbol}
      </div>
      <div className="flex-shrink-0 w-14 sm:w-20 font-mono text-white/60 text-[10px] sm:text-xs">
        {o.qty.toLocaleString()} sh
      </div>
      <div
        className="flex-shrink-0 w-20 sm:w-24 font-mono text-white/80 text-[10px] sm:text-xs cursor-help"
        title={attributionTitle}
      >
        ${(o.fill_price ?? 0).toFixed(2)}
        {o.slippage_bps != null && o.slippage_bps > 0 && (
          <span className="ml-1 text-[9px] text-white/30">
            ±{o.slippage_bps.toFixed(0)}
          </span>
        )}
      </div>
      <div className="hidden sm:block flex-shrink-0 w-28 font-mono text-white/60">
        {o.notional != null ? `$${o.notional.toLocaleString()}` : "—"}
      </div>
      <div className="hidden sm:flex flex-1 min-w-0 items-center gap-2">
        {o.signal_label && (
          <span
            className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded"
            style={{ backgroundColor: `${color}14`, color }}
          >
            {o.signal_label}
          </span>
        )}
        {o.signal_score != null && (
          <span className="text-[10px] font-mono text-white/40">
            {o.signal_score.toFixed(0)}/100
          </span>
        )}
        {isCancelled && (
          <span className="text-[9px] font-mono uppercase text-amber-400">cancelled</span>
        )}
      </div>
      {isCancelled && (
        <span className="sm:hidden text-[9px] font-mono uppercase text-amber-400">cancel</span>
      )}
      {/* Depth #4 — provenance for the fill price. Tiny dot shows whether
          the bar data used was live / stale / mock at fill time. */}
      <div className="hidden sm:flex flex-shrink-0 ml-auto items-center gap-2">
        <FreshnessBadge
          fetchedAt={o.filled_at}
          source={o.fill_sources?.bar ?? "unavailable"}
          kind="daily_bar"
        />
        <div className="flex items-center gap-1 text-[10px] font-mono text-white/40">
          <Clock size={9} />
          {timeAgo(o.filled_at)}
        </div>
      </div>
      {/* Mobile: just the time-ago */}
      <div className="sm:hidden flex-shrink-0 flex items-center gap-1 text-[10px] font-mono text-white/40 ml-auto">
        <Clock size={9} />
        {timeAgo(o.filled_at)}
      </div>
    </div>
  );
}

// ─── Close row ──────────────────────────────────────────────
// An exit event — stop or target hit. Rendered with a distinct badge + PnL.
function CloseRow({ o }: { o: PaperOrder }) {
  const win = (o.pnl ?? 0) >= 0;
  const color = win ? "#22c55e" : "#e05252";
  const reasonIcon = o.exit_reason === "stop" ? ShieldOff : TargetIcon;
  const ReasonIcon = reasonIcon;
  const reasonLabel = o.exit_reason === "stop" ? "STOP" : "TGT";

  return (
    <div className="flex items-center gap-2 sm:gap-3 px-3 sm:px-5 py-2.5 text-xs bg-white/[0.015]">
      <div
        className="w-7 h-7 rounded flex items-center justify-center flex-shrink-0"
        style={{
          backgroundColor: `${color}14`,
          border: `1px solid ${color}30`,
        }}
      >
        <ReasonIcon size={12} style={{ color }} />
      </div>
      <div className="flex-shrink-0 w-12 sm:w-16 font-mono font-semibold text-white/60">
        EXIT
      </div>
      <div className="flex-shrink-0 w-14 sm:w-16 font-mono font-semibold text-white">
        {o.symbol}
      </div>
      <div className="flex-shrink-0 w-14 sm:w-20 font-mono text-white/50 text-[10px] sm:text-xs">
        {(o.qty ?? 0).toLocaleString()} sh
      </div>
      <div className="flex-shrink-0 w-20 sm:w-24 font-mono text-white/80 text-[10px] sm:text-xs">
        ${(o.exit_price ?? 0).toFixed(2)}
      </div>
      <span
        className="hidden sm:inline-flex flex-shrink-0 text-[9px] font-mono uppercase px-1.5 py-0.5 rounded"
        style={{ backgroundColor: `${color}14`, color }}
      >
        {reasonLabel}
      </span>
      <div className="flex-1 min-w-0 flex items-center gap-2">
        <span className="font-mono font-semibold text-[11px]" style={{ color }}>
          {fmtMoney(o.pnl)}
        </span>
        {o.pnl_pct != null && (
          <span className="font-mono text-[10px]" style={{ color: `${color}aa` }}>
            {(o.pnl_pct * 100 >= 0 ? "+" : "")}{(o.pnl_pct * 100).toFixed(2)}%
          </span>
        )}
        {o.r_multiple != null && (
          <span className="font-mono text-[10px] text-white/50">
            {o.r_multiple >= 0 ? "+" : ""}{o.r_multiple.toFixed(2)}R
          </span>
        )}
      </div>
      <div className="flex-shrink-0 flex items-center gap-1 text-[10px] font-mono text-white/40 ml-auto">
        <Clock size={9} />
        {timeAgo(o.filled_at)}
      </div>
    </div>
  );
}
