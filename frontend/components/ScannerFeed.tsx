/**
 * ScannerFeed — runs the unified engine across a universe, shows top setups.
 *
 * This is what makes Lumare proactive. Instead of "what do I think about
 * SPY?" the scanner asks "what does the engine think of everything?" and
 * surfaces the highest-scoring tickers ranked by conviction.
 *
 * Every row links to /trade with the symbol pre-loaded so the user can
 * one-click from scanner → VerdictCard → Stage Order.
 */
"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import {
  Search, Loader2, RefreshCw, ArrowUpRight, ArrowDownRight, Activity,
  Zap, AlertTriangle, ChevronDown,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useToast } from "@/components/Toast";

interface ScannerResult {
  symbol: string;
  signal: string | null;
  score: number | null;
  grade: string | null;
  bias: string | null;
  entry: number | null;
  stop: number | null;
  target: number | null;
  regime: any;
  playbook: string | null;
  error?: string | null;
}

interface ScannerResponse {
  universe: string;
  min_score: number;
  scanned: number;
  qualified: number;
  errors: number;
  results: ScannerResult[];
  generated_at: string;
}

const UNIVERSES = [
  { value: "default",    label: "Default (13)", desc: "Liquid equities + crypto" },
  { value: "equities",   label: "Equities (12)", desc: "US mega/large caps" },
  { value: "etfs",       label: "ETFs (10)",     desc: "SPY/QQQ/IWM + sectors" },
  { value: "crypto",     label: "Crypto (4)",    desc: "BTC/ETH/SOL/AVAX" },
  { value: "leveraged",  label: "Leveraged (4)", desc: "SOXL/TQQQ/SPXL/UPRO" },
];

const MIN_SCORE_OPTIONS = [30, 45, 55, 65, 75];

function signalColor(label: string | null): string {
  if (!label) return "#6b7280";
  if (label.includes("STRONG LONG") || label === "LONG") return "#22c55e";
  if (label.includes("STRONG SHORT") || label === "SHORT") return "#e05252";
  if (label === "WATCH") return "#f59e0b";
  return "#6b7280";
}

interface ScannerFeedProps {
  defaultUniverse?: string;
  defaultMinScore?: number;
  /** Tighter display for smaller containers */
  compact?: boolean;
}

export function ScannerFeed({
  defaultUniverse = "default",
  defaultMinScore = 55,
  compact = false,
}: ScannerFeedProps) {
  const toast = useToast();
  const [universe, setUniverse] = useState(defaultUniverse);
  const [minScore, setMinScore] = useState(defaultMinScore);
  // Hydrate from sessionStorage so navigating away and back doesn't re-scan.
  const [data, setData] = useState<ScannerResponse | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      const raw = sessionStorage.getItem(`scanner:${defaultUniverse}:${defaultMinScore}`);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const scan = useCallback(async (opts: { silent?: boolean } = {}) => {
    setLoading(true);
    setError(null);
    const res = await apiFetch<ScannerResponse>(
      `/api/scanner/scan?universe=${encodeURIComponent(universe)}&min_score=${minScore}&tf=1d&limit=50`,
    );
    if (!res) {
      setError("Scanner request failed — check API server");
      if (!opts.silent) toast.error("Scan failed", "Check API server on :8000");
    } else {
      setData(res);
      try {
        sessionStorage.setItem(
          `scanner:${universe}:${minScore}`,
          JSON.stringify(res),
        );
      } catch {/* ignore quota */}
      if (!opts.silent) {
        toast.success(
          `Scan · ${res.qualified}/${res.scanned} qualify`,
          res.qualified > 0
            ? `Top: ${res.results[0]?.symbol} ${res.results[0]?.signal} ${Math.round(res.results[0]?.score ?? 0)}`
            : `No signals at score ≥ ${res.min_score}`,
        );
      }
    }
    setLoading(false);
  }, [universe, minScore, toast]);

  // On mount, scan silently if we don't already have cached data.
  // When universe/min_score changes, scan silently too.
  useEffect(() => {
    if (!data) { scan({ silent: true }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [universe, minScore]);

  return (
    <div className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-5 py-3 border-b border-white/[0.04] flex-wrap gap-3">
        <div className="flex items-center gap-2">
          <Zap size={14} className="text-[#8b5cf6]" />
          <h3 className="font-heading text-sm font-semibold text-white">Scanner</h3>
          {data && (
            <span className="text-[10px] font-mono uppercase tracking-wider text-white/40">
              {data.qualified}/{data.scanned} qualify at ≥{data.min_score}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* Universe picker */}
          <select
            value={universe}
            onChange={(e) => setUniverse(e.target.value)}
            className="bg-bg-card border border-white/[0.08] rounded px-2 py-1 text-[11px] font-mono text-white outline-none hover:border-[#8b5cf6]/40 transition-colors"
          >
            {UNIVERSES.map(u => (
              <option key={u.value} value={u.value}>{u.label}</option>
            ))}
          </select>

          {/* Min score */}
          <div className="flex bg-bg-card rounded border border-white/[0.08] overflow-hidden">
            {MIN_SCORE_OPTIONS.map(s => (
              <button
                key={s}
                onClick={() => setMinScore(s)}
                className={`px-2 py-1 text-[10px] font-mono transition-colors ${
                  s === minScore
                    ? "bg-[#8b5cf6]/20 text-[#8b5cf6]"
                    : "text-white/40 hover:text-white/70"
                }`}
                title={`Only show signals scoring ≥ ${s}`}
              >
                ≥{s}
              </button>
            ))}
          </div>

          <button
            onClick={() => scan({ silent: false })}
            disabled={loading}
            className="flex items-center gap-1 px-2 py-1 rounded bg-[#8b5cf6]/10 border border-[#8b5cf6]/30 text-[#8b5cf6] text-[11px] font-mono hover:bg-[#8b5cf6]/20 disabled:opacity-50 transition-colors"
          >
            {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            Scan
          </button>
        </div>
      </div>

      {/* Body */}
      {error && (
        <div className="px-5 py-4 flex items-center gap-2 text-xs text-amber-400">
          <AlertTriangle size={14} /> {error}
        </div>
      )}

      {loading && !data && (
        <div className="px-5 py-8 flex items-center justify-center gap-2 text-xs text-white/40">
          <Loader2 size={14} className="animate-spin" />
          Scanning universe…
        </div>
      )}

      {data && !loading && data.results.length === 0 && (
        <div className="px-5 py-6 text-center text-xs text-white/40">
          No signals at score ≥ {data.min_score}. Try lowering threshold or different universe.
        </div>
      )}

      {data && data.results.length > 0 && (
        <div className="divide-y divide-white/[0.04] max-h-[640px] overflow-y-auto">
          {data.results.map((r) => {
            const color = signalColor(r.signal);
            const isBull = r.bias === "bullish" || (r.signal || "").includes("LONG");
            const isBear = r.bias === "bearish" || (r.signal || "").includes("SHORT");
            const regimeStr = (() => {
              const rg: any = r.regime;
              if (!rg) return "—";
              if (typeof rg === "string") return rg;
              return [rg.trend, rg.structure].filter(Boolean).join(" · ") || "—";
            })();
            return (
              <Link
                key={r.symbol}
                href={`/trade?symbol=${encodeURIComponent(r.symbol)}`}
                className="flex items-center gap-3 px-5 py-2.5 text-xs hover:bg-white/[0.03] transition-colors cursor-pointer"
              >
                {/* Signal icon */}
                <div
                  className="w-7 h-7 rounded flex items-center justify-center flex-shrink-0"
                  style={{ backgroundColor: `${color}14`, border: `1px solid ${color}30` }}
                >
                  {isBull ? <ArrowUpRight size={13} style={{ color }} /> :
                   isBear ? <ArrowDownRight size={13} style={{ color }} /> :
                   <Activity size={13} style={{ color }} />}
                </div>
                {/* Symbol */}
                <div className="flex-shrink-0 w-16 font-mono font-bold text-white">
                  {r.symbol}
                </div>
                {/* Signal label */}
                <div
                  className="flex-shrink-0 w-24 font-mono font-semibold text-[11px]"
                  style={{ color }}
                >
                  {r.signal || "—"}
                </div>
                {/* Score */}
                <div className="flex-shrink-0 w-14 font-mono font-bold text-right" style={{ color }}>
                  {r.score != null ? Math.round(r.score) : "—"}
                  <span className="text-white/30 text-[10px] font-normal">/100</span>
                </div>
                {/* Grade */}
                <div className="flex-shrink-0 w-6 font-mono font-bold text-right" style={{ color }}>
                  {r.grade || ""}
                </div>
                {/* Regime */}
                {!compact && (
                  <div className="flex-shrink-0 w-36 font-mono text-white/60 truncate">
                    {regimeStr}
                  </div>
                )}
                {/* Entry/Stop/Target */}
                {!compact && r.entry != null && (
                  <div className="flex-1 min-w-0 font-mono text-[10px] text-white/50 truncate">
                    entry ${r.entry.toFixed(2)}
                    {r.stop != null && <span className="text-[#e05252]/70"> · stop ${r.stop.toFixed(2)}</span>}
                    {r.target != null && <span className="text-[#22c55e]/70"> · tgt ${r.target.toFixed(2)}</span>}
                  </div>
                )}
                {/* Open arrow */}
                <ChevronDown size={12} className="text-white/30 flex-shrink-0 -rotate-90" />
              </Link>
            );
          })}
        </div>
      )}

      {/* Footer */}
      {data && (
        <div className="px-5 py-2 border-t border-white/[0.04] flex items-center justify-between text-[9px] font-mono text-white/30">
          <span>last scan: {new Date(data.generated_at).toLocaleTimeString()}</span>
          {data.errors > 0 && (
            <span className="text-amber-400/70">{data.errors} errors</span>
          )}
        </div>
      )}
    </div>
  );
}
