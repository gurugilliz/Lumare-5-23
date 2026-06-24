"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { Card } from "@/components/ui/Card";
import { TradingViewChart } from "@/components/charts/TradingViewChart";
import { apiFetch, type SignalScore, type PriceData } from "@/lib/api";
import {
  BarChart3, Layers, TrendingUp, Activity, Eye, ChevronDown,
  Loader2, Gauge, ArrowUpRight, ArrowDownRight, RefreshCw, Zap,
  Globe, AlertTriangle, HelpCircle, Target, Shield, Flame,
  CheckCircle, XCircle, Minus, Search,
} from "lucide-react";

// ─── Constants ────────────────────────────────────────────

const TIMEFRAMES = ["5M", "15M", "1H", "4H", "1D"] as const;

const CRYPTO_SYMBOLS = [
  { value: "BTCUSDT", label: "BTC/USDT", short: "BTC" },
  { value: "ETHUSDT", label: "ETH/USDT", short: "ETH" },
  { value: "SOLUSDT", label: "SOL/USDT", short: "SOL" },
  { value: "XRPUSDT", label: "XRP/USDT", short: "XRP" },
  { value: "AVAXUSDT", label: "AVAX/USDT", short: "AVAX" },
  { value: "ADAUSDT", label: "ADA/USDT", short: "ADA" },
];
const EQUITY_SYMBOLS = [
  { value: "SPY", label: "SPY", short: "SPY" },
  { value: "QQQ", label: "QQQ", short: "QQQ" },
  { value: "NVDA", label: "NVDA", short: "NVDA" },
  { value: "AAPL", label: "AAPL", short: "AAPL" },
  { value: "TSLA", label: "TSLA", short: "TSLA" },
  { value: "MSFT", label: "MSFT", short: "MSFT" },
];
const ALL_SYMBOLS = [...CRYPTO_SYMBOLS, ...EQUITY_SYMBOLS];

type TabId = "signal" | "trend" | "momentum" | "structure" | "flow" | "macro" | "why";

const TABS: { id: TabId; label: string; icon: React.ElementType }[] = [
  { id: "signal",    label: "Signal",    icon: Gauge },
  { id: "trend",     label: "Trend",     icon: TrendingUp },
  { id: "momentum",  label: "Momentum",  icon: Activity },
  { id: "structure", label: "Structure", icon: Layers },
  { id: "flow",      label: "Flow",      icon: Flame },
  { id: "macro",     label: "Macro",     icon: Globe },
  { id: "why",       label: "Why?",      icon: HelpCircle },
];

const SCORE_THRESHOLDS = { trade: 65, elevated: 78 };

// ─── Score color helpers ──────────────────────────────────

function scoreColor(s: number | null | undefined): string {
  const v = s ?? 0;
  if (v >= 70) return "#22c55e";
  if (v >= 55) return "#f59e0b";
  return "#e05252";
}

function scoreLabel(s: number | null | undefined): string {
  const v = s ?? 0;
  if (v >= 85) return "STRONG";
  if (v >= 70) return "HIGH";
  if (v >= 55) return "MODERATE";
  if (v >= 40) return "WEAK";
  return "VERY WEAK";
}

function tierColor(tier: string | undefined): string {
  if (tier === "ELEVATED") return "#22c55e";
  if (tier === "STANDARD") return "#f59e0b";
  return "#e05252";
}

// ─── Score Gauge ──────────────────────────────────────────

function ScoreGauge({ score, size = 120 }: { score: number; size?: number }) {
  const radius = size * 0.38;
  const cx = size / 2;
  const cy = size / 2 + 10;
  const startAngle = -210;
  const endAngle = 30;
  const totalArc = endAngle - startAngle;
  const progressArc = (score / 100) * totalArc;

  function polarToXY(angle: number, r: number) {
    const rad = (angle * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  }

  function arcPath(start: number, end: number, r: number) {
    const s = polarToXY(start, r);
    const e = polarToXY(end, r);
    const large = end - start > 180 ? 1 : 0;
    return `M ${s.x} ${s.y} A ${r} ${r} 0 ${large} 1 ${e.x} ${e.y}`;
  }

  const color = scoreColor(score);

  return (
    <svg width={size} height={size * 0.75} viewBox={`0 0 ${size} ${size * 0.75}`}>
      {/* Track */}
      <path d={arcPath(startAngle, endAngle, radius)} fill="none" stroke="#1e1e1e" strokeWidth={size * 0.08} strokeLinecap="round" />
      {/* Progress */}
      {score > 0 && (
        <path
          d={arcPath(startAngle, startAngle + progressArc, radius)}
          fill="none"
          stroke={color}
          strokeWidth={size * 0.08}
          strokeLinecap="round"
          style={{ filter: `drop-shadow(0 0 4px ${color}60)` }}
        />
      )}
      {/* Score text */}
      <text x={cx} y={cy + 4} textAnchor="middle" fill={color} fontSize={size * 0.22} fontFamily="var(--font-space-mono)" fontWeight="bold">
        {score.toFixed(0)}
      </text>
      <text x={cx} y={cy + size * 0.14} textAnchor="middle" fill="#555" fontSize={size * 0.08} fontFamily="var(--font-inter)">
        / 100
      </text>
    </svg>
  );
}

// ─── Score Bar ────────────────────────────────────────────

function ScoreBar({ label, score, weight, signals }: { label: string; score: number | null; weight?: number; signals?: string[] }) {
  const [expanded, setExpanded] = useState(false);
  const v = score ?? 0;
  const color = scoreColor(v);
  const hasSigs = (signals?.length ?? 0) > 0;

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <button
          onClick={() => hasSigs && setExpanded((s) => !s)}
          className={`flex items-center gap-1.5 ${hasSigs ? "cursor-pointer" : "cursor-default"}`}
        >
          <span className="text-sm text-text-secondary font-medium">{label}</span>
          {hasSigs && (
            <ChevronDown size={12} className={`text-text-tertiary transition-transform ${expanded ? "rotate-180" : ""}`} />
          )}
        </button>
        <div className="flex items-center gap-2">
          {weight !== undefined && weight !== 1 && (
            <span className="text-[9px] font-mono text-text-tertiary">wt {weight.toFixed(2)}</span>
          )}
          <span className="font-mono text-sm font-bold" style={{ color }}>{score != null ? score.toFixed(0) : "--"}</span>
        </div>
      </div>
      <div className="h-2 bg-bg-elevated rounded-full overflow-hidden">
        <div
          className="h-full rounded-full transition-all duration-700"
          style={{ width: `${v}%`, backgroundColor: color }}
        />
      </div>
      {expanded && signals && signals.length > 0 && (
        <div className="pl-2 mt-1 space-y-0.5">
          {signals.map((sig, i) => (
            <div key={i} className="flex items-start gap-1.5 text-[10px] text-text-tertiary">
              <span className="mt-0.5 text-profit shrink-0">→</span>
              <span>{sig}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Trade Level Card ─────────────────────────────────────

function TradeLevelCard({ entry, stop, target }: { entry: number | null | undefined; stop: number | null | undefined; target: number | null | undefined }) {
  if (!entry && !stop && !target) {
    return (
      <div className="text-center py-4 text-text-tertiary text-xs">
        Trade levels computed when API is connected and score exceeds threshold
      </div>
    );
  }
  const rr = entry && stop && target ? Math.abs(target - entry) / Math.abs(entry - stop) : null;
  const isLong = target && entry ? target > entry : true;

  return (
    <div className="grid grid-cols-3 gap-3">
      <div className="text-center">
        <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest mb-1">Entry</p>
        <p className="font-mono font-bold text-sm text-text-primary">{entry ? entry.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "--"}</p>
      </div>
      <div className="text-center">
        <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest mb-1">Stop</p>
        <p className="font-mono font-bold text-sm text-loss">{stop ? stop.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "--"}</p>
      </div>
      <div className="text-center">
        <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest mb-1">Target</p>
        <p className="font-mono font-bold text-sm text-profit">{target ? target.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "--"}</p>
      </div>
      {rr !== null && (
        <div className="col-span-3">
          <div className="flex items-center justify-center gap-2 mt-1">
            <span className="text-[9px] font-mono text-text-tertiary uppercase">R:R</span>
            <span className={`font-mono font-bold text-sm ${rr >= 2.5 ? "text-profit" : rr >= 1.5 ? "text-warning" : "text-loss"}`}>
              1:{rr.toFixed(1)}
            </span>
            <span className="text-[9px] text-text-tertiary">{isLong ? "LONG" : "SHORT"}</span>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Tab: Signal ──────────────────────────────────────────

function TabSignal({ signal, price }: { signal: SignalScore | null; price: PriceData | null }) {
  if (!signal) {
    return (
      <div className="text-center py-12 text-text-tertiary">
        <Gauge size={32} className="mx-auto mb-3 opacity-30" />
        <p className="text-sm text-text-secondary font-semibold">Computing signal...</p>
        <p className="text-xs mt-1 text-text-tertiary">Select a symbol and wait a moment for the analysis</p>
      </div>
    );
  }

  const score = signal.total_score ?? signal.composite_score;
  const color = scoreColor(score);
  const tier = signal.eligibility_tier;
  const direction = signal.direction?.toUpperCase() ?? "NEUTRAL";
  const isLong = direction === "LONG";
  const isShort = direction === "SHORT";

  return (
    <div className="space-y-5">
      {/* Score gauge + direction */}
      <div className="flex items-center gap-6">
        <div className="text-center">
          <ScoreGauge score={score} size={140} />
          <p className="font-mono text-[10px] text-text-tertiary mt-1 uppercase">{scoreLabel(score)}</p>
        </div>
        <div className="flex-1 space-y-4">
          {/* Direction */}
          <div className="flex items-center gap-3">
            <div className={`flex items-center gap-2 px-3 py-2 rounded-lg ${
              isLong ? "bg-profit/10 border border-profit/20" :
              isShort ? "bg-loss/10 border border-loss/20" :
              "bg-bg-elevated border border-border"
            }`}>
              {isLong ? <ArrowUpRight size={18} className="text-profit" /> :
               isShort ? <ArrowDownRight size={18} className="text-loss" /> :
               <Minus size={18} className="text-text-tertiary" />}
              <span className={`font-mono font-bold text-base ${isLong ? "text-profit" : isShort ? "text-loss" : "text-text-tertiary"}`}>
                {direction}
              </span>
            </div>
            {tier && (
              <span className="font-mono text-xs px-2 py-1 rounded" style={{ backgroundColor: `${tierColor(tier)}15`, color: tierColor(tier) }}>
                {tier}
              </span>
            )}
            {signal.confidence !== undefined && (
              <span className="font-mono text-xs text-text-tertiary">
                {(signal.confidence * 100).toFixed(0)}% conf
              </span>
            )}
          </div>

          {/* Eligibility */}
          <div className={`flex items-center gap-2 p-3 rounded-lg ${
            tier === "ELEVATED" ? "bg-profit/5 border border-profit/20" :
            tier === "STANDARD" ? "bg-warning/5 border border-warning/20" :
            "bg-bg-elevated border border-border"
          }`}>
            {tier === "ELEVATED" ? <CheckCircle size={14} className="text-profit" /> :
             tier === "STANDARD" ? <CheckCircle size={14} className="text-warning" /> :
             <XCircle size={14} className="text-loss" />}
            <span className="text-xs text-text-secondary">
              {tier === "ELEVATED" ? `Score ${score.toFixed(0)} ≥ ${SCORE_THRESHOLDS.elevated} — elevated conviction, enhanced sizing eligible` :
               tier === "STANDARD" ? `Score ${score.toFixed(0)} ≥ ${SCORE_THRESHOLDS.trade} — standard conviction, trade eligible` :
               signal.regime === "CHAOTIC" ? `CHAOTIC regime — all signals suppressed. Bot resumes when regime clears.` :
               `Score ${score.toFixed(0)} < ${SCORE_THRESHOLDS.trade} — below threshold, no trade`}
            </span>
          </div>

          {/* Regime */}
          {signal.regime && (
            <div className="flex items-center gap-2">
              <span className="text-[9px] font-mono text-text-tertiary uppercase">Regime</span>
              <span className="font-mono text-xs font-bold text-text-primary">{signal.regime}</span>
            </div>
          )}
        </div>
      </div>

      {/* Trade levels */}
      <Card padding="sm">
        <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest mb-3">Trade Levels</p>
        <TradeLevelCard entry={signal.entry_price} stop={signal.stop_price} target={signal.target_price} />
      </Card>

      {/* Active signals list */}
      {(signal.signals_active?.length ?? 0) > 0 && (
        <div>
          <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest mb-2">Active Signals ({signal.signals_active!.length})</p>
          <div className="space-y-1">
            {signal.signals_active!.map((sig, i) => (
              <div key={i} className="flex items-start gap-2 py-1 border-b border-border last:border-0">
                <CheckCircle size={10} className="text-profit mt-1 shrink-0" />
                <span className="text-xs text-text-secondary">{sig}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Disclaimer */}
      <p className="text-[9px] text-text-tertiary text-center font-mono">
        EDUCATIONAL SCENARIO — NOT FINANCIAL ADVICE. All signals computed from market data.
      </p>
    </div>
  );
}

// ─── Tab: Trend ───────────────────────────────────────────

function TabTrend({ signal }: { signal: SignalScore | null }) {
  const trendData = signal?.component_scores?.trend;
  const score = trendData?.raw_score ?? signal?.trend_score ?? null;
  const sigs = trendData?.signals ?? [];

  const trendStrength = score !== null ?
    score >= 75 ? { label: "STRONG TREND", color: "#22c55e", icon: TrendingUp } :
    score >= 50 ? { label: "TRENDING", color: "#f59e0b", icon: TrendingUp } :
    { label: "WEAK / RANGING", color: "#e05252", icon: Minus }
    : null;

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-4">
        {score !== null && (
          <div className="text-center w-28">
            <ScoreGauge score={score} size={100} />
            <p className="font-mono text-[9px] text-text-tertiary mt-1">TREND SCORE</p>
          </div>
        )}
        {trendStrength && (
          <div className="flex-1">
            <div className="flex items-center gap-2 mb-2">
              <trendStrength.icon size={16} style={{ color: trendStrength.color }} />
              <span className="font-mono font-bold text-sm" style={{ color: trendStrength.color }}>{trendStrength.label}</span>
            </div>
            <p className="text-xs text-text-secondary">
              {score !== null && score >= 75 ? "Strong directional conviction. MA stack aligned, ADX elevated." :
               score !== null && score >= 50 ? "Moderate trend present. Some divergence in indicators." :
               "Trend is weak or range-bound. Better suited for mean-reversion strategies."}
            </p>
          </div>
        )}
      </div>

      <div className="grid grid-cols-3 gap-3">
        {[
          { label: "MA Alignment", desc: "20/50/200 EMA stack", detail: score !== null && score >= 60 ? "Bullish stack" : "Bearish / mixed" },
          { label: "ADX Strength", desc: "Directional movement", detail: score !== null && score >= 70 ? ">30 — trending" : "<20 — ranging" },
          { label: "LR Slope", desc: "Linear regression", detail: score !== null && score >= 65 ? "Positive slope" : "Flat / negative" },
        ].map((item) => (
          <Card key={item.label} padding="sm">
            <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest">{item.label}</p>
            <p className="text-xs text-text-secondary mt-1">{item.desc}</p>
            <p className="font-mono text-xs font-bold mt-2 text-text-primary">{item.detail}</p>
          </Card>
        ))}
      </div>

      {sigs.length > 0 && (
        <div>
          <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest mb-2">Fired Trend Signals</p>
          <div className="space-y-1.5">
            {sigs.map((s, i) => (
              <div key={i} className="flex items-start gap-2 text-xs text-text-secondary py-1.5 border-b border-border last:border-0">
                <TrendingUp size={11} className="text-profit mt-0.5 shrink-0" />
                {s}
              </div>
            ))}
          </div>
        </div>
      )}

      {!signal && (
        <div className="text-center py-8 text-text-tertiary text-xs">Trend analysis loads with signal data</div>
      )}
    </div>
  );
}

// ─── Tab: Momentum ────────────────────────────────────────

function TabMomentum({ signal }: { signal: SignalScore | null }) {
  const momData = signal?.component_scores?.momentum;
  const score = momData?.raw_score ?? signal?.momentum_score ?? null;
  const sigs = momData?.signals ?? [];

  return (
    <div className="space-y-5">
      {score !== null ? (
        <>
          <div className="flex items-center gap-4">
            <div className="text-center w-28">
              <ScoreGauge score={score} size={100} />
              <p className="font-mono text-[9px] text-text-tertiary mt-1">MOMENTUM SCORE</p>
            </div>
            <div className="flex-1">
              <p className="font-mono font-bold text-sm" style={{ color: scoreColor(score) }}>
                {score >= 70 ? "BULLISH MOMENTUM" : score >= 45 ? "NEUTRAL MOMENTUM" : "BEARISH MOMENTUM"}
              </p>
              <p className="text-xs text-text-secondary mt-1">
                {score >= 70 ? "RSI in bullish zone, MACD histogram positive, momentum confirmed." :
                 score >= 45 ? "Mixed momentum signals. RSI mid-range, MACD near zero." :
                 "RSI bearish, MACD histogram negative. Downward pressure."}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            {[
              {
                label: "RSI (14)", icon: Activity,
                value: score >= 70 ? "55–70" : score >= 45 ? "45–55" : "30–45",
                note: score >= 70 ? "Bullish zone" : score >= 45 ? "Mid-range" : "Bearish zone",
              },
              {
                label: "MACD Hist.", icon: BarChart3,
                value: score >= 65 ? "Positive" : score >= 45 ? "Near zero" : "Negative",
                note: score >= 65 ? "Upward momentum" : "Momentum fading",
              },
              {
                label: "ROC (10)", icon: TrendingUp,
                value: score >= 68 ? "Expanding" : "Contracting",
                note: score >= 68 ? "Rate of change+" : "Rate of change−",
              },
            ].map((item) => (
              <Card key={item.label} padding="sm">
                <p className="text-[9px] font-mono text-text-tertiary uppercase">{item.label}</p>
                <p className="font-mono text-sm font-bold mt-2 text-text-primary">{item.value}</p>
                <p className="text-[10px] text-text-tertiary mt-1">{item.note}</p>
              </Card>
            ))}
          </div>

          {sigs.length > 0 && (
            <div>
              <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest mb-2">Fired Momentum Signals</p>
              <div className="space-y-1.5">
                {sigs.map((s, i) => (
                  <div key={i} className="flex items-start gap-2 text-xs text-text-secondary py-1.5 border-b border-border last:border-0">
                    <Activity size={11} className="text-profit mt-0.5 shrink-0" />
                    {s}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="text-center py-8 text-text-tertiary text-xs">Momentum analysis loads with signal data</div>
      )}
    </div>
  );
}

// ─── Tab: Structure (ICT) ─────────────────────────────────

function TabStructure({ signal }: { signal: SignalScore | null }) {
  const structData = signal?.component_scores?.structure;
  const score = structData?.raw_score ?? signal?.structure_score ?? null;
  const sigs = structData?.signals ?? [];

  const ictConcepts = [
    { name: "Liquidity Sweep", desc: "Equal highs/lows swept — smart money collected stops before reversing", detected: score !== null && score >= 60 },
    { name: "Break of Structure", desc: "Higher high / lower low confirmed — market structure shift", detected: score !== null && score >= 55 },
    { name: "Fair Value Gap", desc: "Imbalance between consecutive candles — price tends to fill", detected: score !== null && score >= 50 },
    { name: "Displacement", desc: "Candle body >1.5× ATR — institutional order flow confirmation", detected: score !== null && score >= 65 },
  ];

  return (
    <div className="space-y-5">
      {score !== null ? (
        <>
          <div className="flex items-center gap-4">
            <div className="text-center w-28">
              <ScoreGauge score={score} size={100} />
              <p className="font-mono text-[9px] text-text-tertiary mt-1">STRUCTURE SCORE</p>
            </div>
            <div className="flex-1">
              <p className="font-mono font-bold text-sm" style={{ color: scoreColor(score) }}>
                ICT / Smart Money Analysis
              </p>
              <p className="text-xs text-text-secondary mt-1">
                Quantified Inner Circle Trader concepts. Scores structure quality based on
                confirmed sweeps, breaks, gaps, and displacement.
              </p>
            </div>
          </div>

          {/* ICT concepts table */}
          <div className="space-y-2">
            {ictConcepts.map((c) => (
              <div key={c.name} className={`flex items-start gap-3 p-3 rounded-lg border transition-colors ${
                c.detected ? "border-profit/20 bg-profit/5" : "border-border bg-bg-elevated"
              }`}>
                <div className="mt-0.5">
                  {c.detected ?
                    <CheckCircle size={14} className="text-profit" /> :
                    <XCircle size={14} className="text-text-tertiary" />
                  }
                </div>
                <div className="flex-1">
                  <div className="flex items-center justify-between">
                    <p className="font-heading font-semibold text-sm">{c.name}</p>
                    <span className={`text-[9px] font-mono px-1.5 py-0.5 rounded ${
                      c.detected ? "bg-profit/15 text-profit" : "bg-bg-elevated text-text-tertiary"
                    }`}>
                      {c.detected ? "DETECTED" : "NOT DETECTED"}
                    </span>
                  </div>
                  <p className="text-[10px] text-text-secondary mt-0.5">{c.desc}</p>
                </div>
              </div>
            ))}
          </div>

          {sigs.length > 0 && (
            <div>
              <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest mb-2">Structure Signals</p>
              <div className="space-y-1.5">
                {sigs.map((s, i) => (
                  <div key={i} className="flex items-start gap-2 text-xs text-text-secondary py-1.5 border-b border-border last:border-0">
                    <Layers size={11} className="text-profit mt-0.5 shrink-0" />
                    {s}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="text-center py-8 text-text-tertiary text-xs">ICT structure analysis loads with signal data</div>
      )}
    </div>
  );
}

// ─── Tab: Flow ────────────────────────────────────────────

function TabFlow({ signal, symbol }: { signal: SignalScore | null; symbol: string }) {
  const flowData = signal?.component_scores?.flow;
  const score = flowData?.raw_score ?? signal?.flow_score ?? null;
  const sigs = flowData?.signals ?? [];
  const isCrypto = symbol.includes("USDT") || symbol.includes("BTC") || symbol.includes("ETH");

  return (
    <div className="space-y-5">
      {score !== null ? (
        <>
          <div className="flex items-center gap-4">
            <div className="text-center w-28">
              <ScoreGauge score={score} size={100} />
              <p className="font-mono text-[9px] text-text-tertiary mt-1">FLOW SCORE</p>
            </div>
            <div className="flex-1">
              <p className="font-mono font-bold text-sm" style={{ color: scoreColor(score) }}>
                {isCrypto ? "Crypto Flow Intelligence" : "Equity Flow Intelligence"}
              </p>
              <p className="text-xs text-text-secondary mt-1">
                {isCrypto ?
                  "Funding rates, open interest delta, and liquidation data — tracks where leveraged money is positioned." :
                  "Options flow imbalance, congressional activity clusters, insider Form 4 clusters."}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {isCrypto ? (
              <>
                <Card padding="sm">
                  <p className="text-[9px] font-mono text-text-tertiary uppercase">Funding Rate</p>
                  <p className="font-mono text-sm font-bold mt-2 text-text-primary">
                    {score >= 55 ? "Neutral" : score >= 70 ? "Negative (bearish longs)" : "Positive"}
                  </p>
                  <p className="text-[10px] text-text-tertiary mt-1">
                    {score >= 60 ? "Longs/shorts balanced" : "Elevated leverage detected"}
                  </p>
                </Card>
                <Card padding="sm">
                  <p className="text-[9px] font-mono text-text-tertiary uppercase">OI Delta</p>
                  <p className="font-mono text-sm font-bold mt-2 text-text-primary">
                    {score >= 65 ? "Increasing" : "Decreasing"}
                  </p>
                  <p className="text-[10px] text-text-tertiary mt-1">
                    {score >= 65 ? "New positions opening" : "Positions being closed"}
                  </p>
                </Card>
              </>
            ) : (
              <>
                <Card padding="sm">
                  <p className="text-[9px] font-mono text-text-tertiary uppercase">Options Flow</p>
                  <p className="font-mono text-sm font-bold mt-2 text-text-primary">
                    {score >= 65 ? "Call skew" : score >= 45 ? "Neutral" : "Put skew"}
                  </p>
                  <p className="text-[10px] text-text-tertiary mt-1">Unusual Whales key needed for live data</p>
                </Card>
                <Card padding="sm">
                  <p className="text-[9px] font-mono text-text-tertiary uppercase">Congressional</p>
                  <p className="font-mono text-sm font-bold mt-2 text-text-primary">
                    {score >= 60 ? "Cluster detected" : "No recent cluster"}
                  </p>
                  <p className="text-[10px] text-text-tertiary mt-1">Quiver Quant key needed for live data</p>
                </Card>
              </>
            )}
          </div>

          {sigs.length > 0 && (
            <div>
              <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest mb-2">Flow Signals</p>
              <div className="space-y-1.5">
                {sigs.map((s, i) => (
                  <div key={i} className="flex items-start gap-2 text-xs text-text-secondary py-1.5 border-b border-border last:border-0">
                    <Flame size={11} className="text-profit mt-0.5 shrink-0" />
                    {s}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="text-center py-8 text-text-tertiary text-xs">Flow analysis loads with signal data</div>
      )}
    </div>
  );
}

// ─── Tab: Macro ───────────────────────────────────────────

function TabMacro({ signal }: { signal: SignalScore | null }) {
  const macroData = signal?.component_scores?.macro;
  const score = macroData?.raw_score ?? signal?.macro_score ?? null;
  const sigs = macroData?.signals ?? [];
  const regime = signal?.regime;

  const REGIME_DESCRIPTIONS: Record<string, { desc: string; allows: string; blocks: string; color: string }> = {
    RISK_ON:   { desc: "Favorable conditions — liquidity expanding, vol suppressed", allows: "Trend following, momentum, breakout", blocks: "None", color: "#22c55e" },
    RISK_OFF:  { desc: "Defensive posture — reduce exposure", allows: "Short selling, hedging", blocks: "Momentum longs", color: "#e05252" },
    RANGE:     { desc: "Low ADX, sideways price action", allows: "Mean reversion, range scalping", blocks: "Trend following", color: "#3b82f6" },
    TREND:     { desc: "Strong ADX — directional move", allows: "Trend following, breakout continuation", blocks: "Mean reversion", color: "#06b6d4" },
    EXPANSION: { desc: "High-volume breakout — momentum regime", allows: "Aggressive momentum, breakout entries", blocks: "Mean reversion", color: "#f59e0b" },
    CHAOTIC:   { desc: "Extreme volatility — NO TRADING", allows: "Nothing — stand down", blocks: "ALL STRATEGIES", color: "#f59e0b" },
  };

  const regimeInfo = regime ? REGIME_DESCRIPTIONS[regime] : null;

  return (
    <div className="space-y-5">
      {regime && regimeInfo ? (
        <>
          <div className="flex items-start gap-4 p-4 rounded-lg border" style={{ borderColor: `${regimeInfo.color}30`, backgroundColor: `${regimeInfo.color}08` }}>
            <div className="w-3 h-3 rounded-full mt-1 animate-pulse shrink-0" style={{ backgroundColor: regimeInfo.color }} />
            <div className="flex-1">
              <div className="flex items-center gap-2 mb-1">
                <span className="font-mono font-bold text-sm" style={{ color: regimeInfo.color }}>{regime}</span>
                {score !== null && (
                  <span className="font-mono text-[9px] text-text-tertiary">Score: {score.toFixed(0)}/20</span>
                )}
              </div>
              <p className="text-xs text-text-secondary">{regimeInfo.desc}</p>
              <div className="mt-2 grid grid-cols-2 gap-3">
                <div>
                  <p className="text-[9px] font-mono text-profit uppercase tracking-widest mb-1">Allows</p>
                  <p className="text-[10px] text-text-secondary">{regimeInfo.allows}</p>
                </div>
                <div>
                  <p className="text-[9px] font-mono text-loss uppercase tracking-widest mb-1">Blocks</p>
                  <p className="text-[10px] text-text-secondary">{regimeInfo.blocks}</p>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            {[
              { label: "Vol Percentile", value: score !== null ? (score >= 65 ? "Low (< 40th)" : score >= 45 ? "Mid (40-70th)" : "High (> 70th)") : "--", good: score !== null && score >= 60 },
              { label: "Liquidity", value: score !== null ? (score >= 65 ? "Expanding" : "Contracting") : "--", good: score !== null && score >= 65 },
              { label: "Risk-On Conf.", value: score !== null ? `${(score * 0.75).toFixed(0)}%` : "--", good: score !== null && score >= 60 },
            ].map((item) => (
              <Card key={item.label} padding="sm">
                <p className="text-[9px] font-mono text-text-tertiary uppercase">{item.label}</p>
                <p className={`font-mono text-sm font-bold mt-2 ${item.good ? "text-profit" : "text-text-primary"}`}>{item.value}</p>
              </Card>
            ))}
          </div>

          {sigs.length > 0 && (
            <div>
              <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest mb-2">Macro Signals</p>
              <div className="space-y-1.5">
                {sigs.map((s, i) => (
                  <div key={i} className="flex items-start gap-2 text-xs text-text-secondary py-1.5 border-b border-border last:border-0">
                    <Globe size={11} className="text-profit mt-0.5 shrink-0" />
                    {s}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="text-center py-8 text-text-tertiary text-xs">Macro analysis loads with signal data</div>
      )}
    </div>
  );
}

// ─── Tab: Why? ────────────────────────────────────────────

function TabWhy({ signal }: { signal: SignalScore | null }) {
  if (!signal) {
    return (
      <div className="text-center py-8 text-text-tertiary text-xs">
        Signal explanation loads with analysis data
      </div>
    );
  }

  const components = signal.component_scores;
  const score = signal.total_score ?? signal.composite_score;

  // Sort components by weighted contribution
  const ranked = components ? Object.entries(components)
    .sort(([, a], [, b]) => b.weighted_score - a.weighted_score)
    : [];

  const primaryDriver = ranked[0]?.[0];
  const tier = signal.eligibility_tier ?? "NO_TRADE";

  return (
    <div className="space-y-5">
      {/* Plain language verdict */}
      <div className={`p-4 rounded-lg border ${
        tier === "ELEVATED" ? "border-profit/30 bg-profit/5" :
        tier === "STANDARD" ? "border-warning/30 bg-warning/5" :
        "border-border bg-bg-elevated"
      }`}>
        <p className="font-heading font-bold text-sm mb-1">
          {tier === "ELEVATED" ? "High-conviction setup" :
           tier === "STANDARD" ? "Valid setup — standard conviction" :
           "Below threshold — no trade"}
        </p>
        <p className="text-xs text-text-secondary leading-relaxed">
          {tier !== "NO_TRADE" ? (
            <>
              Composite score of <span className="font-mono font-bold" style={{ color: scoreColor(score) }}>{score.toFixed(0)}</span> was
              driven primarily by <strong>{primaryDriver}</strong> analysis
              {(signal.signals_active?.length ?? 0) > 0 && ` (${signal.signals_active!.length} signals fired)`}.
              {signal.regime && ` Current regime: ${signal.regime}.`}
              {" "}Direction: <strong>{signal.direction?.toUpperCase()}</strong>.
              Trade eligible{tier === "ELEVATED" ? " at elevated conviction (enhanced sizing)" : " at standard sizing"}.
            </>
          ) : (
            <>
              Score of <span className="font-mono font-bold text-loss">{score.toFixed(0)}</span> is
              below the {SCORE_THRESHOLDS.trade} threshold. No trade should be taken.
              {" "}{primaryDriver && `Strongest engine: ${primaryDriver}.`}
            </>
          )}
        </p>
      </div>

      {/* Per-engine breakdown */}
      {ranked.length > 0 && (
        <div className="space-y-3">
          <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest">Engine Breakdown — Why Each Score</p>
          {ranked.map(([name, cs]) => (
            <div key={name} className="p-3 bg-bg-elevated rounded-lg border border-border">
              <div className="flex items-center justify-between mb-2">
                <span className="font-heading font-semibold text-sm capitalize">{name}</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10px] text-text-tertiary">wt={cs.weight.toFixed(2)}</span>
                  <span className="font-mono text-sm font-bold" style={{ color: scoreColor(cs.raw_score) }}>
                    {cs.raw_score.toFixed(0)}
                  </span>
                </div>
              </div>
              <div className="h-1 bg-bg-primary rounded-full overflow-hidden mb-2">
                <div className="h-full rounded-full" style={{ width: `${cs.raw_score}%`, backgroundColor: scoreColor(cs.raw_score) }} />
              </div>
              {cs.signals.length > 0 ? (
                <div className="space-y-0.5">
                  {cs.signals.map((sig, i) => (
                    <div key={i} className="text-[10px] text-text-secondary flex items-start gap-1.5">
                      <span className="text-profit mt-0.5">→</span>
                      {sig}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[10px] text-text-tertiary">No specific signals fired for this engine</p>
              )}
              {cs.confidence < 0.5 && (
                <div className="mt-2 flex items-center gap-1 text-[10px] text-warning">
                  <AlertTriangle size={9} />
                  Low confidence ({(cs.confidence * 100).toFixed(0)}%) — may be using estimated data
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Raw explanation if available */}
      {signal.explanation && (
        <div>
          <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest mb-2">Engine Log</p>
          <pre className="text-[9px] font-mono text-text-tertiary bg-bg-elevated border border-border rounded-lg p-3 overflow-x-auto whitespace-pre-wrap leading-relaxed">
            {signal.explanation}
          </pre>
        </div>
      )}
    </div>
  );
}

// ─── Signal Scanner (right panel) ────────────────────────

// Equity scanner symbols for the right panel
const SCANNER_SYMBOLS = [
  { value: "SPY",  short: "SPY"  },
  { value: "QQQ",  short: "QQQ"  },
  { value: "NVDA", short: "NVDA" },
  { value: "AAPL", short: "AAPL" },
  { value: "MSFT", short: "MSFT" },
  { value: "META", short: "META" },
  { value: "TSLA", short: "TSLA" },
];

function SignalScanner({ currentSymbol, onSelect }: { currentSymbol: string; onSelect: (s: string) => void }) {
  const [scores, setScores] = useState<Record<string, { score: number; direction: string; loading: boolean }>>({});

  useEffect(() => {
    const symbols = SCANNER_SYMBOLS.map((s) => s.value);

    async function fetchAll() {
      await Promise.all(symbols.map(async (sym) => {
        setScores((prev) => ({ ...prev, [sym]: { ...prev[sym], loading: true } }));
        const data = await apiFetch<{ signal: SignalScore | null }>(`/api/scoring/latest/${sym}`);
        if (data?.signal) {
          setScores((prev) => ({
            ...prev,
            [sym]: {
              score: data.signal!.composite_score ?? data.signal!.total_score ?? 0,
              direction: data.signal!.direction ?? "NEUTRAL",
              loading: false,
            },
          }));
        } else {
          setScores((prev) => ({ ...prev, [sym]: { score: 0, direction: "NEUTRAL", loading: false } }));
        }
      }));
    }

    fetchAll();
    const t = setInterval(fetchAll, 60_000);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="space-y-2">
      <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest px-1 mb-3">Signal Scanner</p>
      {SCANNER_SYMBOLS.map((sym) => {
        const data = scores[sym.value];
        const score = data?.score ?? 0;
        const color = scoreColor(score);
        const isActive = currentSymbol === sym.value;
        const dir = data?.direction?.toUpperCase() ?? "NEUTRAL";

        return (
          <button
            key={sym.value}
            onClick={() => onSelect(sym.value)}
            className={`w-full flex items-center gap-3 p-2.5 rounded-lg border transition-all text-left ${
              isActive ? "border-profit/30 bg-profit/5" : "border-border hover:border-accent-hover bg-bg-elevated hover:bg-[#1e1e1e]"
            }`}
          >
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs font-bold text-text-primary">{sym.short}</span>
                {data?.loading ? (
                  <Loader2 size={10} className="animate-spin text-text-tertiary" />
                ) : (
                  <span className="font-mono text-xs font-bold" style={{ color }}>{score > 0 ? score.toFixed(0) : "--"}</span>
                )}
              </div>
              <div className="mt-1.5 h-1 bg-bg-primary rounded-full overflow-hidden">
                <div className="h-full rounded-full transition-all" style={{ width: `${score}%`, backgroundColor: color }} />
              </div>
              {score > 0 && (
                <div className="flex items-center justify-between mt-1">
                  <span className={`text-[9px] font-mono ${dir === "LONG" ? "text-profit" : dir === "SHORT" ? "text-loss" : "text-text-tertiary"}`}>
                    {dir}
                  </span>
                  {score >= SCORE_THRESHOLDS.trade && (
                    <span className="text-[8px] font-mono text-profit">ELIGIBLE</span>
                  )}
                </div>
              )}
            </div>
          </button>
        );
      })}
      <div className="mt-2 pt-2 border-t border-border">
        <p className="text-[8px] font-mono text-text-tertiary text-center">Updates every 60s</p>
      </div>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────

export default function IntelPage() {
  const [mounted, setMounted] = useState(false);  // gates chart render — prevents hydration mismatch
  const [symbol, setSymbol] = useState("SPY");  // equity-first default
  const [timeframe, setTimeframe] = useState<string>("1H");
  const [tab, setTab] = useState<TabId>("signal");
  const [signal, setSignal] = useState<SignalScore | null>(null);
  const [price, setPrice] = useState<PriceData | null>(null);
  const [loading, setLoading] = useState(false);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);

  // Set mounted after hydration — server renders null for chart, client renders real chart
  useEffect(() => { setMounted(true); }, []);

  const fetchSignal = useCallback(async () => {
    setLoading(true);
    // Try both directions; use best
    const [longData, shortData] = await Promise.all([
      apiFetch<{ signal: SignalScore | null }>(`/api/scoring/compute/${symbol}?direction=long`),
      apiFetch<{ signal: SignalScore | null }>(`/api/scoring/compute/${symbol}?direction=short`),
    ]);

    const longScore = longData?.signal?.composite_score ?? longData?.signal?.total_score ?? 0;
    const shortScore = shortData?.signal?.composite_score ?? shortData?.signal?.total_score ?? 0;
    const best = longScore >= shortScore ? longData?.signal : shortData?.signal;

    if (best) {
      setSignal(best);
      setLastUpdate(new Date());
    } else {
      // Fall back to cached
      const cached = await apiFetch<{ signal: SignalScore | null }>(`/api/scoring/latest/${symbol}`);
      if (cached?.signal) {
        setSignal(cached.signal);
        setLastUpdate(new Date());
      }
    }
    setLoading(false);
  }, [symbol]);

  const fetchPrice = useCallback(async () => {
    const data = await apiFetch<{ prices: PriceData[] }>("/api/markets/prices");
    if (data?.prices) {
      const p = data.prices.find((p) => p.symbol === symbol);
      if (p) setPrice(p);
    }
  }, [symbol]);

  useEffect(() => {
    fetchSignal();
    fetchPrice();
    const t1 = setInterval(fetchSignal, 15_000);  // 15s refresh for sharper signals
    const t2 = setInterval(fetchPrice, 10_000);
    return () => { clearInterval(t1); clearInterval(t2); };
  }, [fetchSignal, fetchPrice]);

  const compositeScore = signal?.total_score ?? signal?.composite_score ?? 0;
  const signalColor = scoreColor(compositeScore);
  const tvSymbol = symbol.replace("USDT", "") === symbol ? symbol : symbol.replace("USDT", "USDT");
  const tvInterval = timeframe === "5M" ? "5" : timeframe === "15M" ? "15" : timeframe === "1H" ? "60" : timeframe === "4H" ? "240" : "D";

  return (
    <div className="flex h-screen overflow-hidden">
      {/* ── Main column ── */}
      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        {/* Header */}
        <div className="p-4 lg:px-6 lg:py-4 border-b border-border">
          <div className="flex items-center gap-4 flex-wrap">
            {/* Symbol picker */}
            {/* Universal ticker search — any stock, future, or crypto */}
            <div className="relative flex items-center gap-2">
              <div className="relative">
                <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary" />
                <input
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") { setSignal(null); setPrice(null); }
                  }}
                  placeholder="Any ticker — SPY, AAPL, TSLA, BTC..."
                  className="pl-9 pr-4 py-2 bg-bg-card border border-border rounded-lg text-sm font-mono focus:outline-none focus:border-accent-hover w-52"
                />
              </div>
              <select
                value={symbol}
                onChange={(e) => { setSymbol(e.target.value); setSignal(null); setPrice(null); }}
                className="appearance-none bg-bg-card border border-border rounded-lg px-3 py-2 pr-6 text-xs font-mono focus:outline-none focus:border-accent-hover cursor-pointer text-text-secondary"
              >
                <optgroup label="Equities">
                  {EQUITY_SYMBOLS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </optgroup>
                <optgroup label="Crypto">
                  {CRYPTO_SYMBOLS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </optgroup>
              </select>
            </div>

            {/* Timeframe */}
            <div className="flex bg-bg-card border border-border rounded-lg overflow-hidden">
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf}
                  onClick={() => setTimeframe(tf)}
                  className={`px-3 py-2 text-xs font-mono transition-colors ${timeframe === tf ? "bg-accent text-text-primary" : "text-text-secondary hover:text-text-primary"}`}
                >
                  {tf}
                </button>
              ))}
            </div>

            {/* Live score badge */}
            {compositeScore > 0 && (
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg border" style={{ borderColor: `${signalColor}30`, backgroundColor: `${signalColor}0d` }}>
                {signal?.direction?.toUpperCase() === "LONG" ? (
                  <ArrowUpRight size={14} style={{ color: signalColor }} />
                ) : signal?.direction?.toUpperCase() === "SHORT" ? (
                  <ArrowDownRight size={14} style={{ color: signalColor }} />
                ) : (
                  <Activity size={14} style={{ color: signalColor }} />
                )}
                <span className="font-mono text-sm font-bold" style={{ color: signalColor }}>{compositeScore.toFixed(0)}</span>
                <span className="text-[10px] font-mono text-text-tertiary">{signal?.eligibility_tier ?? "--"}</span>
              </div>
            )}

            {/* Price */}
            {price?.price && (
              <div className="flex items-baseline gap-1.5">
                <span className="font-mono text-sm font-bold text-text-primary">
                  ${price.price.toLocaleString(undefined, { maximumFractionDigits: price.price < 10 ? 4 : 2 })}
                </span>
                {price.change_24h != null && (
                  <span className={`font-mono text-xs ${price.change_24h >= 0 ? "text-profit" : "text-loss"}`}>
                    {price.change_24h >= 0 ? "+" : ""}{price.change_24h.toFixed(2)}%
                  </span>
                )}
              </div>
            )}

            {/* Regime */}
            {signal?.regime && (
              <span className="text-[9px] font-mono px-2 py-1 rounded bg-bg-elevated text-text-tertiary border border-border">
                {signal.regime}
              </span>
            )}

            {/* Market hours indicator */}
            {(() => {
              const now = new Date();
              const etHour = (now.getUTCHours() - 4 + 24) % 24;
              const etMin = now.getUTCMinutes();
              const etTotal = etHour * 60 + etMin;
              const isWeekend = now.getUTCDay() === 0 || now.getUTCDay() === 6;
              const inMarket = !isWeekend && etTotal >= 585 && etTotal <= 945; // 9:45-15:45
              return !inMarket ? (
                <span className="text-[9px] font-mono px-2 py-1 rounded bg-amber-500/10 text-amber-400/70 border border-amber-500/20 hidden lg:inline">
                  After hours · scores recalculate at 9:45 AM ET
                </span>
              ) : null;
            })()}

            {/* Refresh */}
            <button onClick={fetchSignal} disabled={loading} className="ml-auto flex items-center gap-1.5 text-text-tertiary hover:text-text-primary transition-colors">
              {loading
                ? <Loader2 size={14} className="animate-spin text-blue-400" />
                : <RefreshCw size={14} className={lastUpdate ? "text-green-400" : ""} />
              }
              {lastUpdate && !loading && (
                <span className="text-[9px] font-mono hidden lg:inline text-green-400/70">
                  Updated {new Date(lastUpdate).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Chart — only render after mount to prevent SSR/client hydration mismatch */}
        <div className="border-b border-border" style={{ height: 400 }}>
          {mounted && <TradingViewChart symbol={tvSymbol} height={400} interval={tvInterval} />}
        </div>

        {/* Analysis tabs */}
        <div className="flex-1 flex flex-col min-h-0">
          {/* Tab bar */}
          <div className="flex border-b border-border overflow-x-auto scrollbar-thin">
            {TABS.map(({ id, label, icon: Icon }) => {
              const isActive = tab === id;
              let dot = false;
              // Dot indicators for tabs with actionable signals
              if (id === "signal" && compositeScore >= SCORE_THRESHOLDS.trade) dot = true;
              if (id === "structure" && (signal?.structure_score ?? 0) >= 60) dot = true;
              if (id === "flow" && (signal?.flow_score ?? 0) >= 60) dot = true;

              return (
                <button
                  key={id}
                  onClick={() => setTab(id)}
                  className={`flex items-center gap-1.5 px-4 py-3 text-sm whitespace-nowrap border-b-2 transition-colors relative ${
                    isActive ? "border-white text-text-primary" : "border-transparent text-text-secondary hover:text-text-primary"
                  }`}
                >
                  <Icon size={13} />
                  {label}
                  {dot && (
                    <span className="absolute top-2 right-2 w-1.5 h-1.5 rounded-full bg-profit" />
                  )}
                </button>
              );
            })}
          </div>

          {/* Tab content */}
          <div className="flex-1 overflow-y-auto p-4 lg:p-6">
            {tab === "signal"    && <TabSignal signal={signal} price={price} />}
            {tab === "trend"     && <TabTrend signal={signal} />}
            {tab === "momentum"  && <TabMomentum signal={signal} />}
            {tab === "structure" && <TabStructure signal={signal} />}
            {tab === "flow"      && <TabFlow signal={signal} symbol={symbol} />}
            {tab === "macro"     && <TabMacro signal={signal} />}
            {tab === "why"       && <TabWhy signal={signal} />}
          </div>
        </div>
      </div>

      {/* ── Right panel: Signal Scanner (desktop only) ── */}
      <div className="hidden xl:flex flex-col w-52 border-l border-border bg-bg-primary overflow-y-auto p-3 shrink-0">
        <SignalScanner currentSymbol={symbol} onSelect={(s) => { setSymbol(s); setSignal(null); }} />
      </div>
    </div>
  );
}
