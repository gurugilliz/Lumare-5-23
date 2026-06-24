"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/Card";
import { apiFetch, type MacroIndicator } from "@/lib/api";
import {
  Globe,
  Activity,
  TrendingUp,
  TrendingDown,
  AlertTriangle,
  Calendar,
  RefreshCw,
  Loader2,
  ArrowRight,
  Shield,
  Zap,
  BarChart2,
  Compass,
  ChevronUp,
  ChevronDown,
  Minus,
  Target,
  DollarSign,
  Flame,
  Star,
} from "lucide-react";

interface MacroSnapshot {
  indicators: MacroIndicator[];
  regime: string | null;
  regime_timestamp: string | null;
  timestamp: string;
}

const REGIMES = [
  { name: "RISK_ON", color: "text-profit", bg: "bg-profit/10", border: "border-profit/30", desc: "Favorable conditions — trend-following and momentum strategies active" },
  { name: "RISK_OFF", color: "text-loss", bg: "bg-loss/10", border: "border-loss/30", desc: "Defensive posture — reduce exposure, favor cash and hedges" },
  { name: "RANGE", color: "text-blue-400", bg: "bg-blue-500/10", border: "border-blue-500/30", desc: "Mean-reversion environment — sideways, low ADX" },
  { name: "TREND", color: "text-cyan-400", bg: "bg-cyan-500/10", border: "border-cyan-500/30", desc: "Strong directional move — trend-following strategies dominant" },
  { name: "EXPANSION", color: "text-yellow-400", bg: "bg-yellow-500/10", border: "border-yellow-500/30", desc: "Breakout conditions — high volume expansion with directional momentum" },
  { name: "CHAOTIC", color: "text-warning", bg: "bg-warning/10", border: "border-warning/30", desc: "Extreme uncertainty — NO TRADING, all positions reduced" },
];

const CATEGORY_ORDER = ["Rates", "Inflation", "Labor", "Liquidity", "Volatility", "FX"];

// ─── Regime-Driven Allocation Engine ─────────────────────
// Outputs educational scenario allocations, NOT financial advice.

interface AssetAllocation {
  asset: string;
  label: string;
  pct: number;
  rationale: string;
  direction: "overweight" | "underweight" | "neutral";
}

interface RegimeAllocationPlan {
  regime: string;
  postureSummary: string;
  riskModifier: number;       // 0.5 = half size, 1.0 = normal, 0 = no new trades
  strategies: string[];
  signals: string[];
  allocations: AssetAllocation[];
  redFlags: string[];
}

const REGIME_ALLOCATION_PLANS: Record<string, RegimeAllocationPlan> = {
  RISK_ON: {
    regime: "RISK_ON",
    postureSummary: "Favorable conditions. Trend-following and momentum are dominant. Full deployment appropriate.",
    riskModifier: 1.0,
    strategies: ["Trend Following", "Momentum", "Breakout", "Long Equities", "Long Crypto"],
    signals: ["Rising equity markets", "Strong breadth", "Low vol percentile", "Positive M2 growth"],
    allocations: [
      { asset: "equities", label: "Equities", pct: 45, rationale: "Full exposure — momentum longs active", direction: "overweight" },
      { asset: "crypto", label: "Crypto", pct: 20, rationale: "Risk-on environment favors high-beta assets", direction: "overweight" },
      { asset: "alternatives", label: "Alternatives / Options", pct: 10, rationale: "Theta capture and vol strategies", direction: "neutral" },
      { asset: "bonds", label: "Bonds / Fixed Income", pct: 10, rationale: "Underweight duration in risk-on", direction: "underweight" },
      { asset: "commodities", label: "Commodities", pct: 10, rationale: "Energy and industrial metals benefit from growth", direction: "neutral" },
      { asset: "cash", label: "Cash / T-Bills", pct: 5, rationale: "Minimal cash drag when signals are clear", direction: "underweight" },
    ],
    redFlags: ["VIX > 30 override", "Yield curve inversion deepening"],
  },
  RISK_OFF: {
    regime: "RISK_OFF",
    postureSummary: "Defensive posture. Reduce exposure, favor cash and hedges. No momentum longs.",
    riskModifier: 0.5,
    strategies: ["Short Selling", "Hedging", "Defensive Rotation", "Cash Preservation"],
    signals: ["Falling equity markets", "Credit spreads widening", "VIX elevation", "Yield curve stress"],
    allocations: [
      { asset: "cash", label: "Cash / T-Bills", pct: 35, rationale: "Capital preservation is priority in RISK_OFF", direction: "overweight" },
      { asset: "bonds", label: "Bonds / Fixed Income", pct: 25, rationale: "Flight to quality — long duration favored", direction: "overweight" },
      { asset: "commodities", label: "Gold / Commodities", pct: 15, rationale: "Safe-haven demand supports gold", direction: "overweight" },
      { asset: "equities", label: "Defensive Equities", pct: 15, rationale: "Utilities, staples, healthcare only", direction: "underweight" },
      { asset: "crypto", label: "Crypto", pct: 5, rationale: "Reduce crypto — high-beta in risk-off", direction: "underweight" },
      { asset: "alternatives", label: "Alternatives", pct: 5, rationale: "Managed futures, long/short hedges", direction: "neutral" },
    ],
    redFlags: ["CHAOTIC transition risk", "Liquidity crunch signals"],
  },
  RANGE: {
    regime: "RANGE",
    postureSummary: "Sideways, low-ADX environment. Mean-reversion strategies dominate. Reduce trend exposure.",
    riskModifier: 0.75,
    strategies: ["Mean Reversion", "Grid Trading", "Sector Rotation", "Range Scalping"],
    signals: ["ADX < 20", "Flat equity indices", "Declining volume", "Neutral breadth"],
    allocations: [
      { asset: "equities", label: "Equities (sector rotation)", pct: 35, rationale: "Rotate into lagging sectors — mean reversion", direction: "neutral" },
      { asset: "bonds", label: "Bonds", pct: 20, rationale: "Duration neutral in low-conviction regime", direction: "neutral" },
      { asset: "alternatives", label: "Options / Vol Selling", pct: 15, rationale: "Premium capture favored in low-vol ranging markets", direction: "overweight" },
      { asset: "commodities", label: "Commodities", pct: 10, rationale: "Range-bound commodity plays", direction: "neutral" },
      { asset: "crypto", label: "Crypto", pct: 10, rationale: "Range strategies on BTC/ETH only", direction: "underweight" },
      { asset: "cash", label: "Cash", pct: 10, rationale: "Elevated cash — reduced conviction", direction: "overweight" },
    ],
    redFlags: ["ADX spike indicating breakout", "Vol expansion breaking range"],
  },
  TREND: {
    regime: "TREND",
    postureSummary: "Strong directional move. Trend-following across all asset classes. Let winners run.",
    riskModifier: 1.0,
    strategies: ["Trend Following", "Momentum", "Breakout Continuation", "Position Sizing Up"],
    signals: ["ADX > 40", "Price above all major MAs", "Volume expansion", "Strong breadth"],
    allocations: [
      { asset: "equities", label: "Trending Equities", pct: 50, rationale: "Full allocation to leaders — strong trend regime", direction: "overweight" },
      { asset: "crypto", label: "Crypto", pct: 20, rationale: "Trend in crypto amplifies returns in TREND regime", direction: "overweight" },
      { asset: "commodities", label: "Commodities", pct: 15, rationale: "Commodity trends often accompany equity trends", direction: "overweight" },
      { asset: "bonds", label: "Bonds", pct: 10, rationale: "Underweight when risk assets are trending strongly", direction: "underweight" },
      { asset: "cash", label: "Cash", pct: 5, rationale: "Minimal cash — deploy fully in confirmed trend", direction: "underweight" },
      { asset: "alternatives", label: "Alternatives", pct: 0, rationale: "Trend-following removes need for hedging", direction: "underweight" },
    ],
    redFlags: ["Trend exhaustion signals", "Divergences in breadth"],
  },
  EXPANSION: {
    regime: "EXPANSION",
    postureSummary: "Breakout conditions. High-volume expansion. Aggressive momentum sizing.",
    riskModifier: 1.15,
    strategies: ["Aggressive Momentum", "Breakout Entries", "Sector Leaders", "High-Beta Longs"],
    signals: ["Volume 1.5x+ average", "Price breaking multi-month highs", "Expansion in open interest"],
    allocations: [
      { asset: "equities", label: "High-Beta Equities", pct: 45, rationale: "Expansion favors high-beta sector leaders", direction: "overweight" },
      { asset: "crypto", label: "Crypto", pct: 25, rationale: "Crypto outperforms in expansion phases", direction: "overweight" },
      { asset: "commodities", label: "Commodities", pct: 15, rationale: "Commodity breakouts often accompany equity expansion", direction: "overweight" },
      { asset: "bonds", label: "Bonds", pct: 10, rationale: "Underweight — rotate to risk assets", direction: "underweight" },
      { asset: "cash", label: "Cash", pct: 5, rationale: "Minimal cash in expansion", direction: "underweight" },
      { asset: "alternatives", label: "Alternatives", pct: 0, rationale: "Not needed in clean expansion", direction: "underweight" },
    ],
    redFlags: ["Vol exhaustion after breakout", "Distribution signs on leading stocks"],
  },
  CHAOTIC: {
    regime: "CHAOTIC",
    postureSummary: "EXTREME UNCERTAINTY — NO NEW TRADES. Move to defensive allocation. Protect capital.",
    riskModifier: 0.0,
    strategies: ["CAPITAL PRESERVATION ONLY", "All positions size-reduced", "No new entries"],
    signals: ["Vol percentile > 90", "Extreme ATR readings", "Correlation spikes", "Liquidity breakdown"],
    allocations: [
      { asset: "cash", label: "Cash / T-Bills", pct: 50, rationale: "CHAOTIC = protect capital above all else", direction: "overweight" },
      { asset: "bonds", label: "US Treasuries", pct: 25, rationale: "Flight to quality — short duration", direction: "overweight" },
      { asset: "commodities", label: "Gold", pct: 15, rationale: "Safe haven in chaotic conditions", direction: "overweight" },
      { asset: "equities", label: "Defensive Equities", pct: 10, rationale: "Minimal equity exposure — staples/utilities only", direction: "underweight" },
      { asset: "crypto", label: "Crypto", pct: 0, rationale: "ZERO crypto in CHAOTIC — highest beta", direction: "underweight" },
      { asset: "alternatives", label: "Alternatives", pct: 0, rationale: "Close any open positions — not adding risk", direction: "underweight" },
    ],
    redFlags: ["This IS the red flag. Exit risk, preserve capital."],
  },
};

function RegimePortfolioPanel({ regime }: { regime: string | null }) {
  const router = useRouter();
  const plan = regime ? REGIME_ALLOCATION_PLANS[regime] ?? null : null;

  if (!plan) {
    return (
      <Card className="opacity-60">
        <div className="text-center py-8">
          <BarChart2 size={24} className="text-text-tertiary mx-auto mb-3" />
          <p className="text-text-secondary text-sm">Waiting for regime classification...</p>
          <p className="text-text-tertiary text-xs mt-1">Connect the backend to get live regime data</p>
        </div>
      </Card>
    );
  }

  const isRiskOff = regime === "RISK_OFF" || regime === "CHAOTIC";
  const regimeConfig = REGIMES.find((r) => r.name === regime);

  return (
    <div className="space-y-4">
      <div className="bg-amber-500/10 border border-amber-500/20 rounded-lg p-3">
        <p className="text-[10px] text-amber-400/80 uppercase tracking-widest">
          EDUCATIONAL SCENARIO — NOT FINANCIAL ADVICE. Allocations are regime-derived models, not advice. Consult a financial advisor before making investment decisions.
        </p>
      </div>

      {/* Posture summary */}
      <Card className={`${regimeConfig?.border ?? "border-border"}`}>
        <div className="flex items-start gap-4">
          <div className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 ${regimeConfig?.bg ?? "bg-bg-elevated"}`}>
            {regime === "CHAOTIC" ? <AlertTriangle size={22} className="text-warning" /> :
             isRiskOff ? <Shield size={22} className="text-loss" /> :
             <Zap size={22} className={regimeConfig?.color ?? "text-profit"} />}
          </div>
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className={`font-mono text-sm font-bold ${regimeConfig?.color ?? ""}`}>{regime}</span>
              <span className="font-mono text-[10px] text-text-tertiary">
                Risk modifier: {(plan.riskModifier * 100).toFixed(0)}%
              </span>
            </div>
            <p className="text-sm text-text-secondary leading-relaxed">{plan.postureSummary}</p>
          </div>
        </div>
      </Card>

      {/* Allocation bars */}
      <div>
        <p className="text-text-secondary text-[10px] uppercase tracking-widest mb-3">Regime-Appropriate Allocation</p>
        <div className="space-y-3">
          {plan.allocations.filter((a) => a.pct > 0).map((a) => (
            <div key={a.asset}>
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-2">
                  <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                    a.direction === "overweight" ? "bg-profit/15 text-profit" :
                    a.direction === "underweight" ? "bg-loss/15 text-loss" :
                    "bg-bg-elevated text-text-tertiary"
                  }`}>
                    {a.direction === "overweight" ? "OW" : a.direction === "underweight" ? "UW" : "N"}
                  </span>
                  <span className="text-sm font-medium">{a.label}</span>
                </div>
                <span className="font-mono text-sm font-bold">{a.pct}%</span>
              </div>
              <div className="h-2 bg-bg-elevated rounded-full overflow-hidden mb-1">
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    width: `${a.pct}%`,
                    backgroundColor: a.direction === "overweight" ? "#22c55e" : a.direction === "underweight" ? "#e05252" : "#555",
                  }}
                />
              </div>
              <p className="text-text-tertiary text-[10px] leading-relaxed">{a.rationale}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Strategies */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Card padding="sm">
          <p className="text-text-secondary text-[10px] uppercase tracking-wider mb-2">Active Strategies</p>
          <div className="flex flex-wrap gap-1.5">
            {plan.strategies.map((s) => (
              <span key={s} className="text-[10px] font-mono px-2 py-1 bg-bg-elevated rounded border border-border">
                {s}
              </span>
            ))}
          </div>
        </Card>
        <Card padding="sm">
          <p className="text-[10px] text-loss uppercase tracking-wider mb-2">Watch For</p>
          <div className="space-y-1">
            {plan.redFlags.map((f) => (
              <div key={f} className="flex items-start gap-1.5">
                <AlertTriangle size={10} className="text-loss mt-0.5 shrink-0" />
                <p className="text-[10px] text-text-secondary">{f}</p>
              </div>
            ))}
          </div>
        </Card>
      </div>

      {/* CTA */}
      <button
        onClick={() => router.push("/plan")}
        className="w-full py-3 rounded-card bg-white text-black font-heading font-semibold text-sm hover:bg-gray-200 transition-colors flex items-center justify-center gap-2"
      >
        Build Regime Portfolio in Plan Tab
        <ArrowRight size={15} />
      </button>
    </div>
  );
}

const FOMC_DATES = [
  { date: "2026-01-29", event: "FOMC Decision", impact: "HIGH" },
  { date: "2026-03-19", event: "FOMC Decision + SEP", impact: "HIGH" },
  { date: "2026-05-07", event: "FOMC Decision", impact: "HIGH" },
  { date: "2026-06-18", event: "FOMC Decision + SEP", impact: "HIGH" },
  { date: "2026-07-30", event: "FOMC Decision", impact: "HIGH" },
  { date: "2026-04-04", event: "NFP Report", impact: "HIGH" },
  { date: "2026-04-10", event: "CPI Release", impact: "HIGH" },
  { date: "2026-03-28", event: "PCE Inflation", impact: "MEDIUM" },
];

// ═══════════════════════════════════════════════════════════
// YIELD COMPASS — Blake's macro framework as live intelligence
// ═══════════════════════════════════════════════════════════

interface YieldCompassState {
  yield10y: number | null;
  yield2y: number | null;
  spread: number | null;
  yieldDirection: "rising" | "falling" | "flat";
  usdDirection: "rising" | "falling" | "flat";
  regime: "RISK_ON" | "RISK_OFF" | "NEUTRAL";
  strength: "STRONG" | "MODERATE" | "WEAK";
}

const ASSET_REACTIONS: Record<string, { yields_down: string; yields_up: string; icon: string; best_for: string }> = {
  Silver:  { yields_down: "🚀 Strongest mover — buy immediately", yields_up: "🔴 Short — hardest hit", icon: "Ag", best_for: "CPI/NFP events" },
  BTC:     { yields_down: "🚀 Strongest on dovish — buy", yields_up: "🔴 Short — risk-off", icon: "₿", best_for: "Dovish signals" },
  Gold:    { yields_down: "✅ Buy — stable response", yields_up: "🔴 Short — yields dominate", icon: "Au", best_for: "Stable macro hedge" },
  "S&P":   { yields_down: "✅ Buy — slower but reliable", yields_up: "⚠️ Dip then stabilize (NFP)", icon: "SPX", best_for: "Trend following" },
  Metals:  { yields_down: "✅ Buy — both yield+USD down", yields_up: "🔴 Short — yields dominate", icon: "M", best_for: "Any yield drop" },
};

const EVENTS_PLAYBOOK = [
  { event: "CPI HOT", yields: "↑", usd: "↑", action: "SHORT stocks, metals, BTC", color: "#e05252", emoji: "🔴" },
  { event: "CPI COLD", yields: "↓", usd: "↓", action: "BUY stocks, metals, BTC — strongest signal", color: "#22c55e", emoji: "🟢" },
  { event: "NFP STRONG", yields: "↑", usd: "↑", action: "SHORT metals, BTC — stocks dip then stabilize", color: "#e05252", emoji: "🔴" },
  { event: "NFP WEAK", yields: "↓", usd: "↓", action: "BUY everything", color: "#22c55e", emoji: "🟢" },
  { event: "Unemployment HIGH", yields: "↓↓", usd: "↓", action: "BUY metals ↑↑, BTC ↑, stocks ↑ (watch recession fears)", color: "#f59e0b", emoji: "🟡" },
  { event: "Rate CUT", yields: "↓↓↓", usd: "↓", action: "BUY metals 🚀, BTC 🚀🚀, stocks ↑↑", color: "#22c55e", emoji: "🚀" },
  { event: "Hawkish FOMC", yields: "↑", usd: "↑", action: "RISK-OFF — reduce exposure", color: "#e05252", emoji: "🔴" },
  { event: "Dovish FOMC", yields: "↓", usd: "↓", action: "RISK-ON — go long, hold", color: "#22c55e", emoji: "🟢" },
];

const DECISION_MATRIX = [
  { yields: "↓", usd: "↓", action: "BUY metals, BTC, stocks", strength: "STRONGEST", color: "#22c55e", bg: "bg-green-500/10" },
  { yields: "↑", usd: "↑", action: "SHORT metals, BTC, stocks", strength: "STRONG SHORT", color: "#e05252", bg: "bg-red-500/10" },
  { yields: "↓", usd: "↑", action: "BUY metals (yields dominate)", strength: "MODERATE", color: "#f59e0b", bg: "bg-amber-500/10" },
  { yields: "↑", usd: "↓", action: "SHORT metals (yields dominate)", strength: "MODERATE SHORT", color: "#f59e0b", bg: "bg-amber-500/10" },
];

function YieldCompass({ indicators }: { indicators: MacroIndicator[] }) {
  const yield10y = indicators.find(i => i.key === "treasury_10y")?.value ?? null;
  const yield2y  = indicators.find(i => i.key === "treasury_2y")?.value ?? null;
  const spread   = yield10y !== null && yield2y !== null ? yield10y - yield2y : null;

  // Derive yield direction from spread trend (negative spread = inverted = rising short rates)
  const yieldDir: "rising" | "falling" | "flat" =
    spread !== null ? (spread < -0.1 ? "rising" : spread > 0.3 ? "falling" : "flat") : "flat";

  // Infer USD direction from 2Y yield (higher 2Y = stronger USD)
  const usdDir: "rising" | "falling" | "flat" =
    yield2y !== null ? (yield2y > 4.5 ? "rising" : yield2y < 3.5 ? "falling" : "flat") : "flat";

  const regime: "RISK_ON" | "RISK_OFF" | "NEUTRAL" =
    yieldDir === "falling" ? "RISK_ON" :
    yieldDir === "rising"  ? "RISK_OFF" : "NEUTRAL";

  const currentMatrix = DECISION_MATRIX.find(m =>
    m.yields === (yieldDir === "rising" ? "↑" : yieldDir === "falling" ? "↓" : "—") &&
    m.usd    === (usdDir   === "rising" ? "↑" : usdDir   === "falling" ? "↓" : "—")
  );

  const regimeColor = regime === "RISK_ON" ? "#22c55e" : regime === "RISK_OFF" ? "#e05252" : "#f59e0b";

  return (
    <div className="space-y-6">
      {/* The Golden Rule Banner */}
      <div className="rounded-2xl p-5 border border-amber-500/30 relative overflow-hidden"
           style={{ background: "linear-gradient(135deg, #0d0c08, #0a0d0a)" }}>
        <div className="absolute top-0 right-0 w-64 h-64 rounded-full opacity-5"
             style={{ background: "#f59e0b", filter: "blur(60px)", transform: "translate(30%,-30%)" }} />
        <div className="flex items-center gap-2 mb-2">
          <Star size={14} className="text-amber-400" />
          <span className="text-[10px] font-mono text-amber-400 uppercase tracking-widest font-bold">The Golden Rule</span>
        </div>
        <p className="text-lg font-bold text-white leading-snug">
          Yields determine the <span className="text-amber-400">REAL</span> trend.
        </p>
        <p className="text-sm text-gray-400 mt-1">
          If yields are <span className="text-green-400 font-semibold">falling</span> → nearly everything goes up.
          If yields are <span className="text-red-400 font-semibold">rising</span> → nearly everything goes down.
          Everything else (USD, CPI, NFP) is secondary.
        </p>
      </div>

      {/* Live State */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* 10Y Yield Direction */}
        <div className="rounded-xl p-4 border" style={{ background: "#0a0a0a", borderColor: "#1a1a1a" }}>
          <p className="text-[9px] font-mono text-gray-500 uppercase tracking-wider mb-2">10Y Treasury Yield</p>
          <div className="flex items-center gap-3">
            <span className="text-2xl font-bold font-mono text-white">
              {yield10y !== null ? `${yield10y.toFixed(3)}%` : "--"}
            </span>
            {yieldDir === "falling" ? <ChevronDown size={20} className="text-green-400" /> :
             yieldDir === "rising"  ? <ChevronUp size={20} className="text-red-400" /> :
             <Minus size={20} className="text-gray-500" />}
          </div>
          <p className="text-xs mt-1" style={{ color: yieldDir === "falling" ? "#22c55e" : yieldDir === "rising" ? "#e05252" : "#6b7280" }}>
            {yieldDir === "falling" ? "Falling → RISK-ON signal" : yieldDir === "rising" ? "Rising → RISK-OFF signal" : "Flat — watching"}
          </p>
        </div>

        {/* 2s10s Spread */}
        <div className="rounded-xl p-4 border" style={{ background: "#0a0a0a", borderColor: "#1a1a1a" }}>
          <p className="text-[9px] font-mono text-gray-500 uppercase tracking-wider mb-2">2s10s Spread (Yield Curve)</p>
          <div className="flex items-center gap-3">
            <span className={`text-2xl font-bold font-mono ${spread !== null && spread < 0 ? "text-red-400" : "text-green-400"}`}>
              {spread !== null ? `${spread >= 0 ? "+" : ""}${(spread * 100).toFixed(1)} bps` : "--"}
            </span>
          </div>
          <p className="text-xs mt-1 text-gray-500">
            {spread !== null && spread < 0 ? "⚠️ Inverted curve — recession watch" :
             spread !== null && spread > 0.5 ? "✅ Normal curve — expansion" : "Flattening — transition"}
          </p>
        </div>

        {/* Current Regime */}
        <div className="rounded-xl p-4 border" style={{ background: "#0a0a0a", borderColor: `${regimeColor}30` }}>
          <p className="text-[9px] font-mono text-gray-500 uppercase tracking-wider mb-2">Yield Compass Signal</p>
          <div className="flex items-center gap-3">
            <div className="w-3 h-3 rounded-full animate-pulse" style={{ background: regimeColor }} />
            <span className="text-2xl font-bold font-mono" style={{ color: regimeColor }}>{regime}</span>
          </div>
          <p className="text-xs mt-1" style={{ color: regimeColor }}>
            {regime === "RISK_ON" ? "Full deployment — buy dips in metals, BTC, stocks" :
             regime === "RISK_OFF" ? "Defensive — reduce exposure, consider shorts" :
             "Watching — wait for yield direction to confirm"}
          </p>
        </div>
      </div>

      {/* Decision Matrix */}
      <div>
        <h3 className="text-sm font-semibold text-white mb-3 flex items-center gap-2">
          <Target size={14} className="text-blue-400" />
          Live Decision Matrix
          <span className="text-[9px] font-mono text-gray-600">— yields + USD = trade direction</span>
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {DECISION_MATRIX.map((m, i) => {
            const isActive =
              m.yields === (yieldDir === "rising" ? "↑" : yieldDir === "falling" ? "↓" : "—") &&
              m.usd    === (usdDir   === "rising" ? "↑" : usdDir   === "falling" ? "↓" : "—");
            return (
              <div key={i}
                   className={`rounded-xl p-4 border transition-all ${isActive ? "border-opacity-60" : "border-[#1a1a1a]"}`}
                   style={{
                     background: isActive ? `${m.color}08` : "#0a0a0a",
                     borderColor: isActive ? `${m.color}40` : "#1a1a1a",
                     boxShadow: isActive ? `0 0 20px ${m.color}15` : "none",
                   }}>
                <div className="flex items-center gap-3 mb-2">
                  <div className="flex items-center gap-1 font-mono text-xs">
                    <span className="text-gray-400">Yields</span>
                    <span style={{ color: m.yields === "↓" ? "#22c55e" : "#e05252" }} className="font-bold text-base">{m.yields}</span>
                    <span className="text-gray-600 mx-1">+</span>
                    <span className="text-gray-400">USD</span>
                    <span style={{ color: m.usd === "↓" ? "#22c55e" : "#e05252" }} className="font-bold text-base">{m.usd}</span>
                  </div>
                  {isActive && (
                    <span className="ml-auto text-[9px] font-mono font-bold px-2 py-0.5 rounded"
                          style={{ background: `${m.color}20`, color: m.color }}>
                      ● ACTIVE NOW
                    </span>
                  )}
                </div>
                <p className="text-sm font-semibold" style={{ color: m.color }}>{m.action}</p>
                <p className="text-[10px] font-mono text-gray-600 mt-1">{m.strength}</p>
              </div>
            );
          })}
        </div>
      </div>

      {/* Asset Reaction Guide */}
      <div>
        <h3 className="text-sm font-semibold text-white mb-3 flex items-center gap-2">
          <Flame size={14} className="text-amber-400" />
          Best-in-Class Assets
          <span className="text-[9px] font-mono text-gray-600">— reaction when yields move</span>
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {Object.entries(ASSET_REACTIONS).map(([asset, data]) => (
            <div key={asset} className="rounded-xl p-4 border border-[#1a1a1a] bg-[#0a0a0a]">
              <div className="flex items-center gap-2 mb-3">
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-[#1a1a1a] text-gray-400">{data.icon}</span>
                <span className="font-semibold text-white">{asset}</span>
                <span className="text-[9px] text-gray-600 ml-auto">{data.best_for}</span>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-start gap-2">
                  <ChevronDown size={12} className="text-green-400 mt-0.5 shrink-0" />
                  <p className="text-[11px] text-gray-300">{data.yields_down}</p>
                </div>
                <div className="flex items-start gap-2">
                  <ChevronUp size={12} className="text-red-400 mt-0.5 shrink-0" />
                  <p className="text-[11px] text-gray-300">{data.yields_up}</p>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Events Playbook */}
      <div>
        <h3 className="text-sm font-semibold text-white mb-3 flex items-center gap-2">
          <Calendar size={14} className="text-purple-400" />
          Event Reaction Playbook
          <span className="text-[9px] font-mono text-gray-600">— what to do on each release</span>
        </h3>
        <div className="rounded-xl border border-[#1a1a1a] overflow-hidden">
          {EVENTS_PLAYBOOK.map((e, i) => (
            <div key={i}
                 className={`flex items-center gap-4 px-4 py-3 ${i > 0 ? "border-t border-[#1a1a1a]" : ""} hover:bg-[#0d0d0d] transition-colors`}>
              <span className="text-base w-6 shrink-0">{e.emoji}</span>
              <div className="w-36 shrink-0">
                <p className="text-xs font-bold font-mono text-white">{e.event}</p>
                <p className="text-[9px] font-mono text-gray-600">Yields {e.yields} · USD {e.usd}</p>
              </div>
              <p className="text-xs flex-1" style={{ color: e.color }}>{e.action}</p>
            </div>
          ))}
        </div>
      </div>

      {/* FOMC Playbook */}
      <div>
        <h3 className="text-sm font-semibold text-white mb-3 flex items-center gap-2">
          <DollarSign size={14} className="text-green-400" />
          FOMC Playbook
        </h3>
        <div className="rounded-xl p-4 border border-[#1a1a1a] bg-[#0a0a0a] space-y-3">
          {[
            { rule: "Do NOT trade the first statement candle", detail: "First move is almost always a fake-out / liquidity sweep", color: "#f59e0b" },
            { rule: "Wait for Powell's tone in Q&A", detail: "Real direction reveals itself after the press conference begins", color: "#3b82f6" },
            { rule: "Dovish + yields fall → GO LONG and hold", detail: "Strongest signal. Ride it to the next liquidity zone.", color: "#22c55e" },
            { rule: "Hawkish + yields rise → SHORT", detail: "Risk-off across the board. Reduce all exposure.", color: "#e05252" },
          ].map((r, i) => (
            <div key={i} className="flex items-start gap-3">
              <div className="w-1.5 h-1.5 rounded-full mt-1.5 shrink-0" style={{ background: r.color }} />
              <div>
                <p className="text-sm font-semibold" style={{ color: r.color }}>{r.rule}</p>
                <p className="text-xs text-gray-500 mt-0.5">{r.detail}</p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Entry / Exit Rules */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="rounded-xl p-4 border border-green-500/20 bg-[#0a0d0a]">
          <h4 className="text-sm font-semibold text-green-400 mb-3 flex items-center gap-2">
            <TrendingUp size={13} /> Entry Strategy
          </h4>
          {[
            "1. Wait for the first big candle after CPI/NFP — it's usually FAKE",
            "2. Identify the liquidity sweep (the wick that takes stops)",
            "3. Enter on the BREAK in the REAL direction (confirmed by yield move)",
            "4. Stop goes under/above the sweep candle low/high",
          ].map((s, i) => (
            <p key={i} className="text-xs text-gray-300 mb-1.5 leading-relaxed">{s}</p>
          ))}
        </div>
        <div className="rounded-xl p-4 border border-red-500/20 bg-[#0d0a0a]">
          <h4 className="text-sm font-semibold text-red-400 mb-3 flex items-center gap-2">
            <Shield size={13} /> Exit Strategy
          </h4>
          {[
            "• Exit at next major liquidity zone (H1 or H4 high/low)",
            "• OR exit on yield reversal — if yields flip, the trade is done",
            "• OR exit when price hits VWAP",
            "• Never hold through the NEXT CPI/NFP without reassessing",
          ].map((s, i) => (
            <p key={i} className="text-xs text-gray-300 mb-1.5 leading-relaxed">{s}</p>
          ))}
        </div>
      </div>
    </div>
  );
}


interface SectorData {
  ticker: string; name: string; risk_bias: string;
  price: number | null; change_5d_pct: number | null;
  recommendation: "OVERWEIGHT" | "NEUTRAL" | "UNDERWEIGHT";
  rec_color: string;
}
interface SectorRotation {
  regime: string; rationale: string;
  sectors: SectorData[];
  overweight: string[]; underweight: string[];
  yield_rule: string;
}

export default function MacroPage() {
  const [snapshot, setSnapshot] = useState<MacroSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [showAllocation, setShowAllocation] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [activeTab, setActiveTab] = useState<"overview" | "compass" | "sectors">("overview");
  const [sectorRotation, setSectorRotation] = useState<SectorRotation | null>(null);
  useEffect(() => setMounted(true), []);

  async function fetchMacro() {
    setLoading(true);
    const data = await apiFetch<MacroSnapshot>("/api/macro/snapshot");
    if (data) setSnapshot(data);

    // Fallback: also try the regime endpoint directly
    if (!data?.regime) {
      const regimeData = await apiFetch<{ regime: string; timestamp: string }>(
        "/api/scoring/regime?symbol=BTCUSDT"
      );
      if (regimeData && !data?.regime) {
        setSnapshot((prev) => prev ? { ...prev, regime: regimeData.regime } : null);
      }
    }
    setLoading(false);
  }

  useEffect(() => {
    // Fetch sector rotation when sectors tab is opened
    if (activeTab === "sectors" && !sectorRotation) {
      apiFetch<SectorRotation>("/api/macro/sector-rotation").then(d => {
        if (d) setSectorRotation(d);
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  useEffect(() => {
    fetchMacro();
    const interval = setInterval(fetchMacro, 60_000); // Refresh every 60s
    return () => clearInterval(interval);
  }, []);

  const regime = snapshot?.regime;

  // Group indicators by category
  const grouped: Record<string, MacroIndicator[]> = {};
  for (const ind of snapshot?.indicators || []) {
    if (!grouped[ind.category]) grouped[ind.category] = [];
    grouped[ind.category].push(ind);
  }

  // Prevent React hydration mismatch — FRED data differs between SSR and client
  if (!mounted) return null;

  return (
    <div className="p-4 lg:p-8 space-y-6 max-w-7xl mx-auto">
      <header className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <div className="flex items-center gap-3 mb-1">
            <Globe size={20} className="text-purple-500" />
            <h1 className="font-heading text-2xl font-bold">Macro</h1>
          </div>
          <p className="text-text-secondary text-sm">
            Regime detection, economic indicators, FOMC calendar, liquidity tracking
          </p>
        </div>
        <button
          onClick={fetchMacro}
          className="p-2 rounded-lg hover:bg-bg-elevated transition-colors text-text-tertiary hover:text-text-primary"
        >
          {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
        </button>
      </header>

      {/* Tab navigation */}
      <div className="flex items-center gap-1 border-b border-[#1a1a1a] pb-0">
        {[
          { id: "overview" as const, label: "Overview", icon: Globe },
          { id: "compass" as const, label: "Yield Compass", icon: Compass },
          { id: "sectors" as const, label: "Sector Rotation", icon: BarChart2 },
        ].map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setActiveTab(id)}
            className={`flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium border-b-2 transition-all -mb-px ${
              activeTab === id
                ? "border-amber-400 text-white"
                : "border-transparent text-gray-500 hover:text-gray-300"
            }`}
          >
            <Icon size={13} className={activeTab === id ? "text-amber-400" : ""} />
            {label}
            {id === "compass" && (
              <span className="text-[8px] font-mono px-1 py-0.5 rounded bg-amber-400/20 text-amber-400 ml-1">NEW</span>
            )}
          </button>
        ))}
      </div>

      {/* Yield Compass tab */}
      {/* Sector Rotation tab */}
      {activeTab === "sectors" && (
        <div className="space-y-4">
          {!sectorRotation ? (
            <div className="flex items-center justify-center py-12">
              <div className="text-center">
                <BarChart2 size={28} className="text-blue-400 mx-auto mb-2 animate-pulse" />
                <p className="text-sm text-gray-400">Loading sector rotation analysis...</p>
              </div>
            </div>
          ) : (
            <>
              <div className="rounded-xl p-4 border border-[#1a1a1a] bg-[#0a0a0a]">
                <div className="flex items-center gap-2 mb-1">
                  <Compass size={13} className="text-amber-400" />
                  <span className="text-[10px] font-mono text-amber-400 uppercase">Yield Compass → Sector Signal</span>
                </div>
                <p className="text-sm font-semibold text-white">
                  {sectorRotation.regime} — {sectorRotation.rationale}
                </p>
                <p className="text-xs text-gray-500 mt-1">{sectorRotation.yield_rule}</p>
              </div>
              {/* Compute max absolute change for relative bars */}
              {(() => {
                const maxAbs = Math.max(1, ...sectorRotation.sectors.map(s => Math.abs(s.change_5d_pct ?? 0)));
                return (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {sectorRotation.sectors.map((s) => {
                      const pct = s.change_5d_pct ?? 0;
                      const barWidth = Math.min(100, (Math.abs(pct) / maxAbs) * 100);
                      const barColor = pct >= 0 ? "#22c55e" : "#e05252";
                      return (
                        <div key={s.ticker}
                             className="rounded-xl p-4 border transition-all hover:border-[#2a2a2a]"
                             style={{
                               background: "#0a0a0a",
                               borderColor: s.recommendation === "OVERWEIGHT" ? `${s.rec_color}30` : s.recommendation === "UNDERWEIGHT" ? "#2a0a0a" : "#1a1a1a",
                             }}>
                          <div className="flex items-center justify-between mb-2">
                            <div>
                              <span className="font-mono font-bold text-sm text-white">{s.ticker}</span>
                              <span className="text-[9px] text-gray-500 ml-2">{s.name}</span>
                            </div>
                            <span className="text-[9px] font-mono font-bold px-2 py-0.5 rounded"
                                  style={{ background: `${s.rec_color}15`, color: s.rec_color }}>
                              {s.recommendation}
                            </span>
                          </div>
                          <div className="flex items-center gap-3 text-xs font-mono mb-2">
                            {s.price && <span className="text-white">${s.price.toFixed(2)}</span>}
                            {s.change_5d_pct !== null && (
                              <span className="font-bold" style={{ color: barColor }}>
                                {pct >= 0 ? "+" : ""}{pct.toFixed(1)}% 5d
                              </span>
                            )}
                            <span className="text-gray-600 ml-auto text-[9px]">{s.risk_bias}</span>
                          </div>
                          {/* Relative momentum bar */}
                          {s.change_5d_pct !== null && (
                            <div className="h-1 rounded-full bg-[#1a1a1a] overflow-hidden">
                              <div
                                className="h-full rounded-full transition-all duration-700"
                                style={{ width: `${barWidth}%`, background: barColor, opacity: 0.8 }}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </>
          )}
        </div>
      )}

      {activeTab === "compass" && snapshot && (
        <YieldCompass indicators={snapshot.indicators} />
      )}
      {activeTab === "compass" && !snapshot && (
        <div className="flex items-center justify-center py-16">
          <div className="text-center">
            <Compass size={32} className="text-amber-400 mx-auto mb-3 animate-pulse" />
            <p className="text-sm text-gray-400">Loading yield data...</p>
          </div>
        </div>
      )}

      {/* Overview tab */}
      {activeTab === "overview" && (
      <>

      {/* Current Regime */}
      <section>
        <h2 className="font-heading text-lg font-semibold mb-4">Market Regime</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {REGIMES.map((r) => {
            const isActive = regime === r.name;
            return (
              <Card
                key={r.name}
                className={`transition-all ${
                  isActive ? `${r.border} ring-1 ring-current shadow-lg` : "opacity-60"
                }`}
              >
                <div className="flex items-center justify-between">
                  <div>
                    <span className={`font-mono text-sm font-bold ${r.color}`}>
                      {r.name}
                    </span>
                    <p className="text-text-tertiary text-xs mt-1 leading-relaxed">{r.desc}</p>
                  </div>
                  {isActive && (
                    <div className="flex flex-col items-end gap-1">
                      <span className={`px-2 py-1 rounded text-[10px] font-mono font-bold ${r.bg} ${r.color}`}>
                        ACTIVE
                      </span>
                      <span className="w-2 h-2 rounded-full bg-profit animate-pulse" />
                    </div>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      </section>

      {/* Macro Indicators */}
      <section>
        <h2 className="font-heading text-lg font-semibold mb-4">Key Indicators</h2>
        {(snapshot?.indicators?.length ?? 0) > 0 ? (
          <div className="space-y-4">
            {CATEGORY_ORDER.filter((cat) => grouped[cat]).map((cat) => (
              <div key={cat}>
                <h3 className="text-text-tertiary text-[10px] uppercase tracking-widest mb-2 font-mono">{cat}</h3>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  {grouped[cat].map((ind) => (
                    <Card key={ind.key} className="py-3">
                      <p className="text-text-secondary text-xs">{ind.label}</p>
                      <div className="flex items-baseline gap-1.5 mt-1">
                        <p className="font-mono text-lg font-bold">
                          {ind.value != null ? ind.value.toLocaleString() : "--"}
                        </p>
                        {ind.unit && (
                          <span className="text-text-tertiary text-xs font-mono">{ind.unit}</span>
                        )}
                      </div>
                      {ind.source === "fallback" && (
                        <p className="text-text-tertiary text-[9px] mt-0.5 font-mono">est.</p>
                      )}
                    </Card>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[...Array(8)].map((_, i) => (
              <Card key={i} className="animate-pulse">
                <div className="h-4 bg-bg-elevated rounded w-20 mb-2" />
                <div className="h-6 bg-bg-elevated rounded w-16" />
              </Card>
            ))}
          </div>
        )}
      </section>

      {/* Portfolio Allocation — regime-driven builder flow */}
      <section>
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-heading text-lg font-semibold flex items-center gap-2">
            <BarChart2 size={18} />
            Portfolio Allocation
          </h2>
          <button
            onClick={() => setShowAllocation((s) => !s)}
            className="flex items-center gap-1 text-sm text-text-secondary hover:text-text-primary transition-colors"
          >
            {showAllocation ? "Hide" : "Show regime allocation"}
            <ArrowRight size={13} className={`transition-transform ${showAllocation ? "rotate-90" : ""}`} />
          </button>
        </div>
        {showAllocation && <RegimePortfolioPanel regime={regime ?? null} />}
        {!showAllocation && (
          <Card
            className="cursor-pointer hover:border-profit/40 transition-colors group"
            onClick={() => setShowAllocation(true)}
          >
            <div className="flex items-center gap-4 py-1">
              <div className="w-10 h-10 rounded-lg bg-bg-elevated flex items-center justify-center">
                <BarChart2 size={18} className="text-text-secondary group-hover:text-profit transition-colors" />
              </div>
              <div className="flex-1">
                <p className="font-heading font-semibold text-sm">Regime-Driven Allocation</p>
                <p className="text-text-secondary text-xs">
                  See how the current {regime ?? "market"} regime should shape your portfolio allocation
                </p>
              </div>
              <ArrowRight size={16} className="text-text-tertiary group-hover:text-profit transition-colors" />
            </div>
          </Card>
        )}
      </section>

      {/* Economic Calendar */}
      <section>
        <h2 className="font-heading text-lg font-semibold mb-4">
          <Calendar size={16} className="inline mr-2" />
          Economic Calendar
        </h2>
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-text-tertiary text-xs border-b border-border">
                  <th className="text-left py-2 pr-4">Date</th>
                  <th className="text-left py-2 pr-4">Event</th>
                  <th className="text-center py-2">Impact</th>
                  <th className="text-right py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {FOMC_DATES
                  .sort((a, b) => a.date.localeCompare(b.date))
                  .map((evt, i) => {
                    const isPast = new Date(evt.date) < new Date();
                    const isToday = evt.date === new Date().toISOString().slice(0, 10);
                    return (
                      <tr key={i} className={`border-b border-border-subtle ${isToday ? "bg-warning/5" : ""}`}>
                        <td className="py-2.5 pr-4 font-mono text-xs">
                          {new Date(evt.date).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                        </td>
                        <td className="py-2.5 pr-4 text-xs">{evt.event}</td>
                        <td className="py-2.5 text-center">
                          <span className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${
                            evt.impact === "HIGH" ? "bg-loss/10 text-loss" : "bg-warning/10 text-warning"
                          }`}>
                            {evt.impact}
                          </span>
                        </td>
                        <td className="py-2.5 text-right text-xs text-text-tertiary font-mono">
                          {isToday ? "TODAY" : isPast ? "PAST" : "UPCOMING"}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </Card>
      </section>
      </>
      )}
    </div>
  );
}
