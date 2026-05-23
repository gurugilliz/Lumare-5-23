/**
 * PerformanceDashboard — live mark-to-market of paper trading.
 *
 * Reads /api/orders/performance. Shows: realized, unrealized, total P&L,
 * equity curve (from closed legs), open positions (live yfinance mark), and
 * per-symbol breakdown. Auto-refresh every 15 seconds.
 */
"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import {
  TrendingUp, TrendingDown, Activity, Loader2, RefreshCw, DollarSign,
  Target, Percent,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { Skeleton } from "@/components/Skeleton";

interface OpenPosition {
  symbol: string;
  qty: number;
  avg_cost: number;
  mark: number;
  unrealized_pnl: number;
  unrealized_pct: number;
  notional: number;
}

interface EquityPoint {
  t: string;
  cumulative_pnl: number;
}

interface PerSymbol {
  realized_pnl: number;
  trades: number;
  wins: number;
  open_qty?: number;
  unrealized_pnl?: number;
  mark?: number;
}

interface PerfData {
  lookback_days: number;
  total_fills: number;
  realized_legs: number;
  realized_pnl: number;
  unrealized_pnl: number;
  total_pnl: number;
  win_rate: number;
  winners: number;
  losers: number;
  avg_win_pct: number;
  avg_loss_pct: number;
  open_positions: OpenPosition[];
  equity_curve: EquityPoint[];
  per_symbol: Record<string, PerSymbol>;
  generated_at: string;
}

function fmtUSD(v: number): string {
  const sign = v < 0 ? "-" : v > 0 ? "+" : "";
  return `${sign}$${Math.abs(v).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

function fmtPct(v: number, decimals = 2): string {
  const pct = v * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(decimals)}%`;
}

/** SVG sparkline of cumulative P&L. Scales to container width. */
function EquitySpark({ points }: { points: EquityPoint[] }) {
  if (points.length < 2) {
    return (
      <div className="h-16 flex items-center justify-center text-[10px] font-mono text-white/30">
        No closed trades yet — equity curve appears after first sell fill
      </div>
    );
  }
  const vals = points.map(p => p.cumulative_pnl);
  const min = Math.min(...vals, 0);
  const max = Math.max(...vals, 0);
  const range = max - min || 1;
  const w = 320;
  const h = 56;
  const step = points.length > 1 ? w / (points.length - 1) : 0;
  const pathD = points.map((p, i) => {
    const x = i * step;
    const y = h - ((p.cumulative_pnl - min) / range) * h;
    return `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(" ");
  const last = points[points.length - 1].cumulative_pnl;
  const color = last >= 0 ? "#22c55e" : "#e05252";
  const zeroY = h - ((0 - min) / range) * h;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-16" preserveAspectRatio="none">
      <line x1={0} y1={zeroY} x2={w} y2={zeroY} stroke="rgba(255,255,255,0.15)" strokeDasharray="2,3" />
      <path d={pathD} fill="none" stroke={color} strokeWidth={1.8} strokeLinejoin="round" />
    </svg>
  );
}

export function PerformanceDashboard() {
  const [data, setData] = useState<PerfData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const res = await apiFetch<PerfData>("/api/orders/performance?lookback_days=30");
    if (res) setData(res);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, 15_000);
    return () => clearInterval(id);
  }, [load]);

  const totalPnlColor = useMemo(() => {
    if (!data) return "#6b7280";
    if (data.total_pnl > 0) return "#22c55e";
    if (data.total_pnl < 0) return "#e05252";
    return "#6b7280";
  }, [data]);

  if (loading) {
    // Structural skeleton: header + 4 metric cells + equity curve area.
    return (
      <div className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3 border-b border-white/[0.04]">
          <Skeleton className="h-4 w-32 block" />
          <Skeleton className="h-3 w-20 block" />
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-0 border-b border-white/[0.04]">
          {[0, 1, 2, 3].map(i => (
            <div key={i} className="px-5 py-3 border-r border-white/[0.04] last:border-r-0">
              <Skeleton className="h-2 w-16 block mb-2" />
              <Skeleton className="h-5 w-20 block" />
              <Skeleton className="h-2 w-12 block mt-1" />
            </div>
          ))}
        </div>
        <div className="px-5 py-3">
          <Skeleton className="h-2 w-32 block mb-2" />
          <Skeleton className="h-16 w-full block" />
        </div>
      </div>
    );
  }

  if (!data || data.total_fills === 0) {
    return (
      <div className="bg-bg-card rounded-xl border border-white/[0.04] p-5">
        <h3 className="font-heading text-sm font-semibold text-white mb-2">Performance</h3>
        <p className="text-xs text-white/50 leading-relaxed">
          No paper trades in the last 30 days. Go to{" "}
          <a href="/trade?symbol=SPY" className="text-[#8b5cf6] hover:underline font-mono">/trade</a>
          , click <b className="text-white/80">Stage Order</b> on any verdict card, and this panel
          will show realized + unrealized P&amp;L, win rate, equity curve, and live marks.
        </p>
      </div>
    );
  }

  return (
    <div className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-5 py-3 border-b border-white/[0.04]">
        <div className="flex items-center gap-2">
          <h3 className="font-heading text-sm font-semibold text-white">Performance</h3>
          <span className="text-[10px] font-mono uppercase tracking-wider text-white/40">
            last {data.lookback_days}d · {data.total_fills} fills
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

      {/* Metric row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-0 border-b border-white/[0.04]">
        <MetricCell
          label="Total P&L"
          value={fmtUSD(data.total_pnl)}
          color={totalPnlColor}
          icon={<DollarSign size={12} />}
        />
        <MetricCell
          label="Realized"
          value={fmtUSD(data.realized_pnl)}
          color={data.realized_pnl >= 0 ? "#22c55e" : "#e05252"}
          subLabel={`${data.realized_legs} legs`}
        />
        <MetricCell
          label="Unrealized"
          value={fmtUSD(data.unrealized_pnl)}
          color={data.unrealized_pnl >= 0 ? "#22c55e" : "#e05252"}
          subLabel={`${data.open_positions.length} open`}
        />
        <MetricCell
          label="Win Rate"
          value={`${(data.win_rate * 100).toFixed(0)}%`}
          color="#8b5cf6"
          subLabel={`${data.winners}W / ${data.losers}L`}
          icon={<Percent size={12} />}
        />
      </div>

      {/* Equity curve */}
      <div className="px-5 py-3 border-b border-white/[0.04]">
        <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono mb-1">
          Equity Curve · cumulative realized P&L
        </p>
        <EquitySpark points={data.equity_curve} />
      </div>

      {/* Open positions */}
      {data.open_positions.length > 0 && (
        <div>
          <div className="px-5 py-2.5 border-b border-white/[0.04]">
            <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono">
              Open positions · live mark
            </p>
          </div>
          <div className="divide-y divide-white/[0.04]">
            {data.open_positions.map((pos) => {
              const color = pos.unrealized_pnl >= 0 ? "#22c55e" : "#e05252";
              const Icon = pos.unrealized_pnl >= 0 ? TrendingUp : TrendingDown;
              return (
                <div key={pos.symbol} className="flex items-center gap-3 px-5 py-2.5 text-xs">
                  <div
                    className="w-7 h-7 rounded flex items-center justify-center flex-shrink-0"
                    style={{ backgroundColor: `${color}14`, border: `1px solid ${color}30` }}
                  >
                    <Icon size={12} style={{ color }} />
                  </div>
                  <div className="flex-shrink-0 w-14 font-mono font-bold text-white">{pos.symbol}</div>
                  <div className="flex-shrink-0 w-20 font-mono text-white/60">
                    {pos.qty.toLocaleString()} sh
                  </div>
                  <div className="flex-shrink-0 w-28 font-mono text-white/60">
                    @ ${pos.avg_cost.toFixed(2)}
                  </div>
                  <div className="flex-shrink-0 w-28 font-mono text-white/80">
                    mark ${pos.mark.toFixed(2)}
                  </div>
                  <div className="flex-1 min-w-0 text-right">
                    <span className="font-mono font-semibold" style={{ color }}>
                      {fmtUSD(pos.unrealized_pnl)}
                    </span>
                    <span className="ml-2 font-mono text-[10px]" style={{ color }}>
                      {fmtPct(pos.unrealized_pct)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function MetricCell({
  label, value, color, subLabel, icon,
}: {
  label: string;
  value: string;
  color: string;
  subLabel?: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="px-5 py-3 border-r border-white/[0.04] last:border-r-0">
      <div className="flex items-center gap-1 mb-0.5">
        {icon && <span style={{ color }}>{icon}</span>}
        <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono">
          {label}
        </p>
      </div>
      <p className="font-mono text-xl font-bold leading-tight" style={{ color }}>
        {value}
      </p>
      {subLabel && (
        <p className="text-[10px] font-mono text-white/40 mt-0.5">{subLabel}</p>
      )}
    </div>
  );
}
