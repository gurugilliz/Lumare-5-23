/**
 * FibLevelsPanel — renders live auto-Fib levels for the current symbol.
 *
 * Backend computes the swing high/low over `lookback` bars and returns:
 *   levels (0/23.6/38.2/50/61.8/78.6/100), extensions (127.2/161.8/200),
 *   current_zone (which band the price sits in), and nearest_level distance.
 *
 * This is the server-side mirror of pinescripts/auto_fib.pine — same levels,
 * same golden-pocket highlight — but computed on every page load so the data
 * is always fresh.
 */
"use client";

import { useEffect, useState, useCallback } from "react";
import {
  Triangle, RefreshCw, Loader2, ChevronDown, ChevronUp,
  Target, Copy, Check,
} from "lucide-react";
import { apiFetch } from "@/lib/api";

interface FibLevel {
  name: string;
  ratio: number;
  price: number;
  color?: string;
}

interface FibResponse {
  symbol: string;
  timeframe: string;
  lookback_bars: number;
  swing_high: number;
  swing_low: number;
  current_price: number;
  direction: "up" | "down";
  diff: number;
  levels: FibLevel[];
  extensions: FibLevel[];
  current_zone: any;
  nearest_level: { name: string; price: number; distance_pct: number };
  generated_at: string;
}

interface Props {
  symbol: string;
  defaultLookback?: number;
  defaultOpen?: boolean;
}

const LOOKBACKS = [30, 60, 120, 250];

export function FibLevelsPanel({ symbol, defaultLookback = 60, defaultOpen = true }: Props) {
  const [lookback, setLookback] = useState(defaultLookback);
  const [data, setData] = useState<FibResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(defaultOpen);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    if (!symbol) return;
    setLoading(true);
    const res = await apiFetch<FibResponse>(
      `/api/fibonacci/${encodeURIComponent(symbol)}?lookback=${lookback}&tf=1d`,
    );
    if (res) setData(res);
    setLoading(false);
  }, [symbol, lookback]);

  useEffect(() => {
    load();
  }, [load]);

  const copyPineScript = useCallback(async () => {
    try {
      const res = await fetch("/pinescripts/auto_fib.pine");
      if (!res.ok) throw new Error();
      const text = await res.text();
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // Fallback: just copy a link reference
      await navigator.clipboard.writeText("pinescripts/auto_fib.pine — see Lumare repo");
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  }, []);

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="w-full bg-bg-card rounded-xl border border-white/[0.04] px-5 py-2 flex items-center justify-between text-xs font-mono text-white/50 hover:bg-white/[0.02] transition-colors"
      >
        <span className="flex items-center gap-2">
          <Triangle size={12} className="text-[#8b5cf6]" />
          Fibonacci Levels — {symbol}
          {data?.current_zone?.at_golden && (
            <span className="text-[#22c55e]">● at golden pocket</span>
          )}
        </span>
        <ChevronDown size={12} />
      </button>
    );
  }

  return (
    <div className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-5 py-3 border-b border-white/[0.04] flex-wrap gap-3">
        <div className="flex items-center gap-2">
          <Triangle size={13} className="text-[#8b5cf6]" />
          <h3 className="font-heading text-sm font-semibold text-white">
            Fibonacci Levels
          </h3>
          {data && (
            <span className="text-[10px] font-mono uppercase tracking-wider text-white/40">
              {data.symbol} · {data.direction === "up" ? "retrace from high" : "retrace from low"} · {data.lookback_bars}b
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {/* Lookback picker */}
          <div className="flex bg-bg-card rounded border border-white/[0.08] overflow-hidden">
            {LOOKBACKS.map(v => (
              <button
                key={v}
                onClick={() => setLookback(v)}
                className={`px-2 py-1 text-[10px] font-mono transition-colors ${
                  v === lookback
                    ? "bg-[#8b5cf6]/20 text-[#8b5cf6]"
                    : "text-white/40 hover:text-white/70"
                }`}
              >
                {v}b
              </button>
            ))}
          </div>
          <button
            onClick={load}
            disabled={loading}
            className="p-1.5 rounded hover:bg-white/[0.06] text-white/40 hover:text-white transition-colors"
            title="Refresh"
          >
            {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
          </button>
          <button
            onClick={copyPineScript}
            className="flex items-center gap-1 px-2 py-1 rounded text-[10px] font-mono bg-[#8b5cf6]/10 border border-[#8b5cf6]/30 text-[#8b5cf6] hover:bg-[#8b5cf6]/20 transition-colors"
            title="Copy the custom Lumare Auto-Fib Pine Script to paste into TradingView's Pine Editor"
          >
            {copied ? <Check size={10} /> : <Copy size={10} />}
            {copied ? "Copied" : "Pine"}
          </button>
          <button
            onClick={() => setOpen(false)}
            className="p-1 rounded hover:bg-white/[0.06] text-white/40 hover:text-white transition-colors"
          >
            <ChevronUp size={12} />
          </button>
        </div>
      </div>

      {loading && !data && (
        <div className="px-5 py-6 flex items-center justify-center gap-2 text-xs text-white/40">
          <Loader2 size={14} className="animate-spin" /> computing fib levels…
        </div>
      )}

      {data && (
        <>
          {/* Swing summary */}
          <div className="grid grid-cols-3 gap-0 border-b border-white/[0.04]">
            <SwingCell label="Swing High" value={`$${data.swing_high.toLocaleString()}`} color="#e05252" />
            <SwingCell label="Current" value={`$${data.current_price.toLocaleString()}`} color="var(--text-primary)" />
            <SwingCell label="Swing Low" value={`$${data.swing_low.toLocaleString()}`} color="#3b82f6" />
          </div>

          {/* Current zone callout */}
          {data.current_zone && (
            <div className="px-5 py-2 bg-bg-card border-b border-white/[0.04] flex items-center gap-2">
              <Target size={11} className="text-[#8b5cf6] flex-shrink-0" />
              <span className="text-[11px] font-mono text-white/70">
                {data.current_zone.at_golden ? (
                  <span className="text-[#22c55e] font-semibold">
                    Price in golden pocket (38.2%–61.8%) — high-probability reversal zone
                  </span>
                ) : data.current_zone.between ? (
                  <>
                    Price between <span className="text-white font-semibold">{data.current_zone.between[0]}</span>{" "}
                    and <span className="text-white font-semibold">{data.current_zone.between[1]}</span>
                  </>
                ) : data.current_zone.above ? (
                  <>Price above <span className="text-white font-semibold">{data.current_zone.above}</span></>
                ) : (
                  <>Price below <span className="text-white font-semibold">{data.current_zone.below}</span></>
                )}
                {" · "}nearest: <span className="text-white">{data.nearest_level.name}</span>
                {" ("}{data.nearest_level.distance_pct >= 0 ? "+" : ""}
                {data.nearest_level.distance_pct.toFixed(2)}%{")"}
              </span>
            </div>
          )}

          {/* Retracement table */}
          <div className="divide-y divide-white/[0.04]">
            {data.levels.map((lvl) => {
              const isNearest = lvl.name === data.nearest_level.name;
              const isGolden = lvl.name === "61.8%" || lvl.name === "38.2%";
              const aboveCurrent = lvl.price > data.current_price;
              return (
                <div
                  key={lvl.name}
                  className={`flex items-center gap-3 px-5 py-2 text-xs hover:bg-white/[0.02] ${
                    isNearest ? "bg-[#8b5cf6]/5" : ""
                  }`}
                >
                  <div className="flex-shrink-0 w-16 font-mono font-semibold" style={{ color: lvl.color }}>
                    {lvl.name}
                  </div>
                  <div className="flex-shrink-0 w-28 font-mono text-white">
                    ${lvl.price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}
                  </div>
                  <div className="flex-1 min-w-0 flex items-center gap-2">
                    {isGolden && (
                      <span className="text-[9px] font-mono uppercase text-[#22c55e] px-1.5 py-0.5 rounded bg-[#22c55e]/10">
                        Golden
                      </span>
                    )}
                    {isNearest && (
                      <span className="text-[9px] font-mono uppercase text-[#8b5cf6] px-1.5 py-0.5 rounded bg-[#8b5cf6]/10">
                        Nearest
                      </span>
                    )}
                  </div>
                  <div className={`flex-shrink-0 text-[10px] font-mono ${aboveCurrent ? "text-[#22c55e]" : "text-[#e05252]"}`}>
                    {aboveCurrent ? "↑" : "↓"} {((lvl.price - data.current_price) / data.current_price * 100).toFixed(2)}%
                  </div>
                </div>
              );
            })}
          </div>

          {/* Extensions */}
          {data.extensions.length > 0 && (
            <>
              <div className="px-5 py-2 border-t border-white/[0.04] bg-bg-card">
                <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono">
                  Extensions · target zones beyond the swing
                </p>
              </div>
              <div className="divide-y divide-white/[0.04]">
                {data.extensions.map((ext) => (
                  <div key={ext.name} className="flex items-center gap-3 px-5 py-2 text-xs">
                    <div className="flex-shrink-0 w-16 font-mono font-semibold text-[#8b5cf6]">
                      {ext.name}
                    </div>
                    <div className="flex-shrink-0 w-28 font-mono text-white/90">
                      ${ext.price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}
                    </div>
                    <div className="flex-1 text-[10px] font-mono text-white/40">
                      target
                    </div>
                    <div className="flex-shrink-0 text-[10px] font-mono text-[#22c55e]">
                      ↑ {((ext.price - data.current_price) / data.current_price * 100).toFixed(2)}%
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function SwingCell({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <div className="px-5 py-2 border-r border-white/[0.04] last:border-r-0">
      <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono">{label}</p>
      <p className="font-mono text-sm font-bold" style={{ color }}>{value}</p>
    </div>
  );
}
