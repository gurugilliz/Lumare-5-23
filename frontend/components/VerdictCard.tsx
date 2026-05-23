/**
 * VerdictCard — the persistent, non-dismissable decision surface.
 *
 * Always-visible. Passes the 3-second test: "what should I do with this
 * symbol right now?" Shows verdict + score + empirical hit rate + regime +
 * timestamp + a single forward action.
 *
 * Honest uncertainty: displays *measured* hit rate from calibration_report.json
 * (20k+ labeled bars, 20 tickers, 5y) instead of false-precision "confidence %".
 */
"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import {
  ArrowUpRight, ArrowDownRight, Activity, Clock, Loader2,
  AlertTriangle, ChevronDown, ChevronUp,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useCalibration } from "@/hooks/useCalibration";
import {
  scoreToEdge, formatEdge, inferPlaybook,
  type Direction, type Playbook,
} from "@/lib/calibration";

// Matches the shape returned by /api/scoring/compute/{symbol}
interface Signal {
  symbol?: string;
  composite_score?: number;
  score?: number;
  signal_label?: string;
  direction?: string;
  regime?:
    | { trend?: string; volatility?: string; structure?: string; strength?: number }
    | string
    | null;
  grade?: string;
  entry?: number | null;
  stop?: number | null;
  target?: number | null;
  rr?: string;
  playbook?: string;
  confidence?: number;
  timestamp?: string;
}

const VERDICT_COLORS: Record<string, string> = {
  "STRONG LONG":  "#22c55e",
  "LONG":         "#22c55e",
  "WATCH":        "#f59e0b",
  "NO TRADE":     "#6b7280",
  "WAIT":         "#6b7280",
  "SHORT":        "#e05252",
  "STRONG SHORT": "#e05252",
};

function colorFor(label: string): string {
  return VERDICT_COLORS[label] ?? "#6b7280";
}

function verdictFromSignal(s: Signal | null, err: string | null): string {
  if (err) return "WAIT";
  if (!s) return "WAIT";
  if (s.signal_label) return s.signal_label;
  const score = s.composite_score ?? s.score ?? 0;
  const dir = s.direction ?? "";
  if (score >= 80) return dir === "bearish" ? "STRONG SHORT" : "STRONG LONG";
  if (score >= 65) return dir === "bearish" ? "SHORT" : "LONG";
  if (score >= 55) return "WATCH";
  return "NO TRADE";
}

function staleness(ts?: string): { label: string; stale: boolean } {
  if (!ts) return { label: "—", stale: true };
  const then = Date.parse(ts);
  if (Number.isNaN(then)) return { label: "—", stale: true };
  const age = (Date.now() - then) / 1000;
  if (age < 60) return { label: `${Math.max(0, Math.round(age))}s ago`, stale: false };
  if (age < 3600) return { label: `${Math.round(age / 60)}m ago`, stale: age > 300 };
  const h = Math.round(age / 3600);
  return { label: `${h}h ago`, stale: true };
}

interface VerdictCardProps {
  symbol: string;
  /** Primary forward action (usually Analyze). */
  onAction?: (signal: Signal | null) => void;
  actionLabel?: string;
  /** Secondary action — Phase 2 wires "Stage Order" here. */
  onSecondaryAction?: (signal: Signal | null) => void;
  secondaryLabel?: string;
  /** Optional collapsed mode for smaller views */
  compact?: boolean;
}

export function VerdictCard({
  symbol,
  onAction,
  actionLabel = "Analyze →",
  onSecondaryAction,
  secondaryLabel,
  compact = false,
}: VerdictCardProps) {
  const { calibration } = useCalibration();
  const [signal, setSignal] = useState<Signal | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [lastFetchAt, setLastFetchAt] = useState<string | null>(null);
  const [tick, setTick] = useState(0);  // forces staleness recompute every 10s
  const symbolRef = useRef(symbol);

  const fetchSignal = useCallback(async (sym: string) => {
    setLoading(true);
    setErr(null);
    const res = await apiFetch<{ signal: Signal | null } | Signal>(
      `/api/scoring/compute/${sym}?direction=long&tf=1d`,
    );
    // Endpoint sometimes wraps as { signal: {...} }, sometimes returns flat
    const s: Signal | null =
      res && typeof res === "object" && "signal" in res
        ? (res as { signal: Signal | null }).signal
        : (res as Signal | null);
    if (symbolRef.current !== sym) return;   // stale response, symbol changed mid-flight
    if (!s) {
      setErr("no data");
      setSignal(null);
    } else {
      setSignal(s);
    }
    setLastFetchAt(new Date().toISOString());
    setLoading(false);
  }, []);

  useEffect(() => {
    symbolRef.current = symbol;
    if (symbol) fetchSignal(symbol);
  }, [symbol, fetchSignal]);

  // Staleness redraw every 10s
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 10_000);
    return () => clearInterval(id);
  }, []);

  const verdict = verdictFromSignal(signal, err);
  const color = colorFor(verdict);
  const isBull = verdict.includes("LONG");
  const isBear = verdict.includes("SHORT");
  const isWait = verdict === "WAIT" || verdict === "NO TRADE";

  const score = signal?.composite_score ?? signal?.score ?? 0;
  const playbook: Playbook = inferPlaybook({
    playbook: signal?.playbook,
    regime: signal?.regime as any,
    signal_label: signal?.signal_label,
  });
  const direction: Direction = isBear ? "short" : "long";
  const edge = scoreToEdge(calibration, score, playbook, direction);
  const edgeLine = formatEdge(edge);

  const regimeStr = (() => {
    const r = signal?.regime;
    if (!r) return "—";
    if (typeof r === "string") return r;
    const parts = [r.trend, r.structure].filter(Boolean);
    return parts.length ? parts.join(" · ") : "—";
  })();

  const stale = staleness(lastFetchAt ?? signal?.timestamp);
  // tick referenced so eslint doesn't complain; also keeps this alive as a dep
  void tick;

  return (
    <div
      className="rounded-xl border overflow-hidden transition-colors"
      style={{
        backgroundColor: `${color}0C`,     // ~5% tint
        borderColor: `${color}40`,          // ~25% tint
      }}
      data-testid="verdict-card"
      data-verdict={verdict}
      data-symbol={symbol}
    >
      <div className={`flex flex-wrap items-center gap-3 sm:gap-4 px-3 sm:px-4 ${compact ? "py-2" : "py-3"}`}>
        {/* Verdict icon */}
        <div
          className="flex-shrink-0 w-10 h-10 rounded-lg flex items-center justify-center"
          style={{ backgroundColor: `${color}18`, border: `1px solid ${color}40` }}
        >
          {loading ? (
            <Loader2 size={18} className="animate-spin" style={{ color }} />
          ) : isBull ? (
            <ArrowUpRight size={20} style={{ color }} />
          ) : isBear ? (
            <ArrowDownRight size={20} style={{ color }} />
          ) : (
            <Activity size={20} style={{ color }} />
          )}
        </div>

        {/* Verdict + symbol */}
        <div className="flex-shrink-0">
          <div className="flex items-baseline gap-2">
            <span
              className="font-heading text-xl sm:text-2xl font-black leading-none tracking-tight"
              style={{ color }}
            >
              {verdict}
            </span>
            <span className="text-[10px] font-mono uppercase text-white/40 tracking-wider">
              {symbol}
            </span>
          </div>
          {err && (
            <p className="text-[10px] text-amber-400 mt-1 flex items-center gap-1">
              <AlertTriangle size={9} /> {err}
            </p>
          )}
        </div>

        {/* Score */}
        <div className="flex-shrink-0 pl-3 sm:pl-4 border-l border-white/[0.08]">
          <p className="text-[9px] uppercase tracking-wider text-white/40 font-mono">Score</p>
          <p className="font-mono text-lg font-bold leading-tight" style={{ color }}>
            {loading && !signal ? "—" : score.toFixed(0)}
            <span className="text-white/30 text-xs font-normal">/100</span>
          </p>
        </div>

        {/* Empirical hit rate — THE differentiator vs Signa */}
        {/* On mobile: full-width next row; on sm+: flex-1 same row */}
        <div className="basis-full sm:basis-0 sm:flex-1 min-w-0 pl-0 sm:pl-4 sm:border-l border-white/[0.08]">
          <p className="text-[9px] uppercase tracking-wider text-white/40 font-mono">
            Historical Edge · {playbook}
          </p>
          <p className="font-mono text-[11px] leading-tight text-white/85 truncate" title={edgeLine}>
            {calibration?.available === false
              ? "calibration offline"
              : loading && !signal
                ? "—"
                : edgeLine}
          </p>
        </div>

        {/* Regime + freshness — hidden on the smallest screens to save room */}
        {!compact && (
          <div className="hidden md:block flex-shrink-0 pl-4 border-l border-white/[0.08] text-right">
            <p className="text-[9px] uppercase tracking-wider text-white/40 font-mono">Regime</p>
            <p className="font-mono text-[11px] text-white/70 leading-tight">{regimeStr}</p>
            <p className="flex items-center gap-1 justify-end mt-0.5 text-[9px] font-mono">
              <span
                className={`w-1.5 h-1.5 rounded-full ${stale.stale ? "bg-amber-400" : "bg-[#22c55e] animate-pulse"}`}
              />
              <Clock size={9} className="text-white/40" />
              <span className={stale.stale ? "text-amber-400" : "text-white/50"}>
                {stale.label}
              </span>
            </p>
          </div>
        )}

        {/* Forward actions — full-width on mobile, inline on desktop */}
        <div className="basis-full sm:basis-auto flex items-center gap-2 sm:flex-shrink-0">
          {onAction && (
            <button
              onClick={() => onAction(signal)}
              className="flex-1 sm:flex-initial px-3 py-2 sm:py-1.5 rounded-lg text-[11px] font-mono uppercase tracking-wider transition-colors hover:brightness-125 border"
              style={{
                backgroundColor: isWait ? "rgba(255,255,255,0.04)" : `${color}22`,
                color: isWait ? "rgba(255,255,255,0.6)" : color,
                borderColor: isWait ? "rgba(255,255,255,0.1)" : `${color}40`,
              }}
            >
              {actionLabel}
            </button>
          )}
          {onSecondaryAction && !isWait && (
            <button
              onClick={() => onSecondaryAction(signal)}
              className="flex-1 sm:flex-initial px-3 py-2 sm:py-1.5 rounded-lg text-[11px] font-mono font-semibold uppercase tracking-wider transition-colors hover:brightness-125 border"
              style={{ backgroundColor: color, color: "var(--bg-card)", borderColor: color }}
              data-testid="stage-order-button"
            >
              {secondaryLabel ?? "Stage Order"}
            </button>
          )}
        </div>
      </div>

      {/* Mobile-only regime line (hidden on md+ where it's in the right column) */}
      {!compact && regimeStr !== "—" && (
        <div className="md:hidden px-4 pb-2 pt-0 flex items-center gap-2 text-[10px] font-mono">
          <span
            className={`w-1.5 h-1.5 rounded-full ${stale.stale ? "bg-amber-400" : "bg-[#22c55e] animate-pulse"}`}
          />
          <span className="text-white/40 uppercase tracking-wider">Regime</span>
          <span className="text-white/70">{regimeStr}</span>
          <span className="flex-1"></span>
          <Clock size={9} className="text-white/40" />
          <span className={stale.stale ? "text-amber-400" : "text-white/50"}>{stale.label}</span>
        </div>
      )}
    </div>
  );
}
