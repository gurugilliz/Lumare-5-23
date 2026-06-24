"use client";

import { useCallback, useEffect, useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { apiFetch } from "@/lib/api";
import { refreshCurrentUser, type User } from "@/lib/auth";
import { createCheckoutSession, isStripeConfigured, STRIPE_PRICE_IDS, type StripePriceTier } from "@/lib/stripe";
import { TIER_LIMITS } from "@/lib/supabase";
import { OPTIONS_PAYWALL_ENABLED } from "@/lib/featureFlags";
import {
  TrendingUp, TrendingDown, Search, RefreshCw, Zap,
  Target, Flame, Star, ArrowUpRight, ArrowDownRight,
  Filter, Globe, Bookmark, BookmarkPlus, X, Trophy, Layers,
  BarChart3, ChevronUp, ChevronDown, Lock, Check, Loader2,
} from "lucide-react";

// ─── Types ────────────────────────────────────────────────

interface DecayPoint {
  dte: number;
  value: number;
  pct_remaining: number;
  theta_impact: number;
}

interface ScoreComponent {
  points: number;
  max: number;
  detail: string;
  iv_rank_is_estimate?: boolean;
  iv_sample_days?: number;
}

interface ScoreBreakdown {
  signal_alignment: ScoreComponent;
  iv_quality: ScoreComponent;
  liquidity: ScoreComponent;
  timing: ScoreComponent;
}

interface OptionContract {
  symbol: string;
  expiration: string;
  dte: number;
  strike: number;
  type: "call" | "put";
  moneyness: "ITM" | "ATM" | "OTM";
  moneyness_pct: number;
  // Black-Scholes Greeks
  delta: number;
  gamma: number;
  theta: number;           // daily $ decay (negative)
  vega: number;            // $ per 1% IV change
  rho: number;
  theoretical_price: number;
  intrinsic_value: number;
  time_value: number;
  breakeven: number;
  days_until_worthless: number | null;
  decay_curve: DecayPoint[];
  // Market data
  iv: number;
  iv_rank: number;
  iv_rank_is_estimate?: boolean;
  asset_class?: "equity" | "etf" | "bond" | "index";
  bid: number;
  ask: number;
  mid: number;
  volume: number;
  open_interest: number;
  last_price: number;
  current_price: number;
  score: number;
  score_breakdown?: ScoreBreakdown;
  contract: string;
  in_the_money: boolean;
}

interface MarketScan {
  itm_calls: OptionContract[];
  otm_calls: OptionContract[];
  itm_puts: OptionContract[];
  otm_puts: OptionContract[];
  best_trade?: OptionContract;
  scanned?: number;
  contracts?: number;
  cached?: boolean;
  cache_age_sec?: number;
  scanning?: boolean;
  error?: string;
}

interface SymbolAnalysis {
  symbol: string;
  current_price?: number;
  itm_calls: OptionContract[];
  otm_calls: OptionContract[];
  itm_puts: OptionContract[];
  otm_puts: OptionContract[];
  all_expirations?: string[];
  error?: string;
}

interface ExpirationAnalysis {
  symbol: string;
  expiration: string;
  dte: number;
  best_call?: OptionContract;
  best_put?: OptionContract;
  best_overall?: OptionContract;
  all_picks?: OptionContract[];
  error?: string;
}

interface BestExpiration {
  symbol: string;
  best_expiration?: string;
  best_dte?: number;
  score?: number;
  reason?: string;
  top_call?: OptionContract;
  top_put?: OptionContract;
  all_expirations?: { expiration: string; dte: number; score: number }[];
  error?: string;
}

// ─── Helpers ──────────────────────────────────────────────

function scoreColor(s: number): string {
  if (s >= 75) return "#22c55e";
  if (s >= 55) return "#f59e0b";
  if (s >= 35) return "#3b82f6";
  return "#6b7280";
}

function scoreBadge(s: number): string {
  if (s >= 75) return "STRONG";
  if (s >= 55) return "GOOD";
  if (s >= 35) return "FAIR";
  return "WEAK";
}

function formatStrike(n: number): string {
  return n >= 1000 ? n.toLocaleString() : n.toFixed(n < 10 ? 2 : 0);
}

function formatAge(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  return `${mins}m`;
}

function moneynessColor(m: string): string {
  if (m === "ITM") return "#22c55e";
  if (m === "OTM") return "#3b82f6";
  return "#f59e0b";
}

// ─── Theta Decay Mini Chart ───────────────────────────────

function ThetaDecayChart({ curve, mid }: { curve: DecayPoint[]; mid: number }) {
  if (!curve || curve.length < 2) return null;
  // Backend's last point is always dte=0 valued at exact intrinsic — an ITM
  // contract's true floor at expiry, never extrapolated down to $0.
  const floorVal = curve[curve.length - 1].value;
  const maxVal = Math.max(...curve.map(p => p.value), mid);
  const w = 200, h = 50;
  const pts = curve.map((p, i) => {
    const x = (i / (curve.length - 1)) * w;
    const y = h - (p.value / maxVal) * h;
    return `${x},${y}`;
  });
  // Add current price point at left
  const allPts = [`0,${h - (mid / maxVal) * h}`, ...pts].join(" ");
  const floorY = h - (floorVal / maxVal) * h;
  return (
    <div>
      <div className="flex items-center justify-between text-[9px] font-mono text-gray-600 mb-1">
        <span>Now</span>
        <span className="text-amber-400">θ Decay to Expiry</span>
        <span>Exp</span>
      </div>
      <svg width="100%" viewBox={`0 0 ${w} ${h}`} className="overflow-visible">
        <defs>
          <linearGradient id="decayGrad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#22c55e" />
            <stop offset="50%" stopColor="#f59e0b" />
            <stop offset="100%" stopColor="#e05252" />
          </linearGradient>
        </defs>
        <polyline
          points={allPts}
          fill="none"
          stroke="url(#decayGrad)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* Floor line — intrinsic value at expiry (0 only when genuinely OTM) */}
        <line x1="0" y1={floorY} x2={w} y2={floorY} stroke="#333" strokeWidth="0.5"
              strokeDasharray={floorVal > 0 ? "2,2" : undefined} />
      </svg>
      <div className="flex justify-between text-[9px] font-mono text-gray-600 mt-0.5">
        <span className="text-green-400">${mid.toFixed(2)}</span>
        <span className="text-red-400">
          {floorVal > 0 ? `$${floorVal.toFixed(2)} floor (intrinsic)` : "$0.00"}
        </span>
      </div>
    </div>
  );
}

// ─── Score Breakdown ──────────────────────────────────────

const SCORE_COMPONENT_LABELS: Record<keyof ScoreBreakdown, string> = {
  signal_alignment: "Signal Alignment",
  iv_quality: "IV Quality",
  liquidity: "Liquidity",
  timing: "Timing / DTE",
};

function ScoreBreakdownPanel({ breakdown }: { breakdown: ScoreBreakdown }) {
  const order: (keyof ScoreBreakdown)[] = ["signal_alignment", "iv_quality", "liquidity", "timing"];
  return (
    <div className="space-y-2.5">
      {order.map((key) => {
        const c = breakdown[key];
        if (!c) return null;
        const pct = c.max > 0 ? Math.min(100, (c.points / c.max) * 100) : 0;
        return (
          <div key={key}>
            <div className="flex items-center justify-between text-[10px] font-mono mb-1">
              <span className="text-gray-400">{SCORE_COMPONENT_LABELS[key]}</span>
              <span className="text-white">{c.points.toFixed(1)} / {c.max.toFixed(0)} pts</span>
            </div>
            <div className="h-1.5 rounded-full overflow-hidden" style={{ background: "#1a1a1a" }}>
              <div className="h-full rounded-full" style={{ width: `${pct}%`, background: scoreColor(pct) }} />
            </div>
            <p className="text-[9px] text-gray-600 mt-1">
              {c.detail}
              {c.iv_rank_is_estimate && (
                <span className="text-amber-500/80"> (estimate only — {c.iv_sample_days ?? 0}/5 days of real history)</span>
              )}
            </p>
          </div>
        );
      })}
    </div>
  );
}

// ─── Option Card ──────────────────────────────────────────

function OptionCard({
  contract, rank, onSave, isSaved,
}: {
  contract: OptionContract;
  rank?: number;
  onSave?: (c: OptionContract) => void;
  isSaved?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showScore, setShowScore] = useState(false);
  const isCall = contract.type === "call";
  const typeColor = isCall ? "#22c55e" : "#e05252";

  return (
    <div className="rounded-xl border transition-all hover:border-[#2a2a2a]"
         style={{ background: "#0a0a0a", borderColor: "#1a1a1a" }}>
      {/* Header row */}
      <div className="p-4 pb-3">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2 flex-wrap">
            {rank && (
              <span className="text-[9px] font-mono px-1.5 py-0.5 rounded" style={{ background: "#1a1a1a", color: "#666" }}>
                #{rank}
              </span>
            )}
            <span className="font-mono font-bold text-sm text-white">{contract.symbol}</span>
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded"
                  style={{ background: `${typeColor}15`, color: typeColor }}>
              {contract.type.toUpperCase()}
            </span>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded"
                  style={{ background: `${moneynessColor(contract.moneyness)}15`, color: moneynessColor(contract.moneyness) }}>
              {contract.moneyness}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {onSave && (
              <button onClick={() => onSave(contract)} className="text-gray-600 hover:text-amber-400 transition-colors">
                {isSaved ? <Bookmark size={13} className="text-amber-400" /> : <BookmarkPlus size={13} />}
              </button>
            )}
            <span className="text-[9px] font-mono font-bold px-2 py-0.5 rounded"
                  style={{ background: `${scoreColor(contract.score)}15`, color: scoreColor(contract.score) }}>
              {scoreBadge(contract.score)}
            </span>
            <span className="text-lg font-bold font-mono" style={{ color: scoreColor(contract.score) }}>
              {contract.score.toFixed(0)}
            </span>
          </div>
        </div>

        {/* Strike + Key levels */}
        <div className="grid grid-cols-4 gap-2 mb-3">
          {[
            { label: "Strike", value: `$${formatStrike(contract.strike)}` },
            { label: "Expiry", value: contract.expiration.slice(5) },
            { label: "DTE", value: `${contract.dte}d`, color: contract.dte <= 14 ? "#f59e0b" : "#22c55e" },
            { label: "Mid", value: `$${contract.mid.toFixed(2)}` },
          ].map(({ label, value, color }) => (
            <div key={label} className="text-center p-2 rounded" style={{ background: "#111" }}>
              <p className="text-[8px] text-gray-600 font-mono uppercase">{label}</p>
              <p className="text-xs font-mono font-bold mt-0.5" style={{ color: color || "white" }}>{value}</p>
            </div>
          ))}
        </div>

        {/* Greeks row */}
        <div className="grid grid-cols-4 gap-2 mb-3">
          {[
            {
              label: "Δ Delta",
              value: contract.delta.toFixed(2),
              color: Math.abs(contract.delta) > 0.6 ? "#22c55e" : "#f59e0b",
              tip: "Directional exposure per $1 move",
            },
            {
              label: "Γ Gamma",
              value: (contract.gamma * 100).toFixed(3),
              color: "#3b82f6",
              tip: "Rate of delta change (acceleration)",
            },
            {
              label: "Θ Theta/d",
              value: `${contract.theta < 0 ? "" : "+"}$${contract.theta.toFixed(2)}`,
              color: contract.theta < -0.1 ? "#e05252" : "#f59e0b",
              tip: `Daily time decay. Costs you $${Math.abs(contract.theta).toFixed(2)}/day`,
            },
            {
              label: "V Vega/1%",
              value: `$${contract.vega.toFixed(2)}`,
              color: "#8b5cf6",
              tip: "$ change per 1% move in IV",
            },
          ].map(({ label, value, color, tip }) => (
            <div key={label} className="text-center p-2 rounded group relative" style={{ background: "#0d0d0d", border: "1px solid #1a1a1a" }}>
              <p className="text-[8px] text-gray-600 font-mono uppercase">{label}</p>
              <p className="text-xs font-mono font-bold mt-0.5" style={{ color }}>{value}</p>
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1 px-2 py-1 rounded text-[9px] text-white whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-10"
                   style={{ background: "#1a1a1a", border: "1px solid #2a2a2a" }}>
                {tip}
              </div>
            </div>
          ))}
        </div>

        {/* Breakeven + time value */}
        <div className="flex items-center gap-4 text-[10px] font-mono text-gray-500 mb-2">
          <span>Breakeven: <span className="text-white">${contract.breakeven.toFixed(2)}</span></span>
          <span>Time value: <span className="text-amber-400">${contract.time_value.toFixed(2)}</span></span>
          {contract.days_until_worthless && (
            <span className="text-red-400">~{contract.days_until_worthless}d until worthless</span>
          )}
        </div>

        {/* Liquidity */}
        <div className="flex items-center justify-between text-[9px] font-mono text-gray-600">
          <span>Vol: <span className="text-gray-400">{contract.volume.toLocaleString()}</span></span>
          <span>OI: <span className="text-gray-400">{contract.open_interest.toLocaleString()}</span></span>
          <span>IV: <span className="text-gray-400">{contract.iv.toFixed(0)}%</span></span>
          <span>IV Rank: <span className="text-gray-400">{contract.iv_rank.toFixed(0)}</span></span>
        </div>
      </div>

      {/* Expand button for score breakdown */}
      {contract.score_breakdown && (
        <>
          <button
            onClick={() => setShowScore(!showScore)}
            className="w-full px-4 py-2 flex items-center justify-between text-[10px] font-mono text-gray-600 hover:text-gray-400 transition-colors border-t border-[#1a1a1a]"
          >
            <span className="flex items-center gap-1">
              <BarChart3 size={10} />
              Why {contract.score.toFixed(0)}? — score breakdown
            </span>
            {showScore ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
          </button>
          {showScore && (
            <div className="px-4 pb-4">
              <ScoreBreakdownPanel breakdown={contract.score_breakdown} />
            </div>
          )}
        </>
      )}

      {/* Expand button for decay curve */}
      {contract.decay_curve && contract.decay_curve.length > 1 && (
        <>
          <button
            onClick={() => setExpanded(!expanded)}
            className="w-full px-4 py-2 flex items-center justify-between text-[10px] font-mono text-gray-600 hover:text-gray-400 transition-colors border-t border-[#1a1a1a]"
          >
            <span className="flex items-center gap-1">
              <BarChart3 size={10} />
              θ Decay curve — how value deteriorates toward expiry
            </span>
            {expanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
          </button>
          {expanded && (
            <div className="px-4 pb-4">
              <ThetaDecayChart curve={contract.decay_curve} mid={contract.mid} />
              <div className="mt-2 text-[9px] text-gray-600">
                <span className="text-green-400">Green</span> = current · <span className="text-amber-400">Amber</span> = halfway · <span className="text-red-400">Red</span> = near expiry
                {contract.theta < 0 && (
                  <span className="ml-2">· Loses <span className="text-red-400">${Math.abs(contract.theta).toFixed(2)}</span> per day from theta decay</span>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ─── Section with 2-column grid ──────────────────────────

function BucketSection({
  title, contracts, icon: Icon, color, emptyMsg, onSave, isInWatchlist,
}: {
  title: string;
  contracts: OptionContract[];
  icon: React.ElementType;
  color: string;
  emptyMsg: string;
  onSave?: (c: OptionContract) => void;
  isInWatchlist?: (c: OptionContract) => boolean;
}) {
  return (
    <div>
      <div className="flex items-center gap-2 mb-3">
        <Icon size={14} style={{ color }} />
        <h3 className="text-sm font-semibold text-white">{title}</h3>
        <span className="text-[10px] font-mono text-gray-600">{contracts.length} picks</span>
      </div>
      {contracts.length === 0 ? (
        <div className="rounded-xl p-6 text-center border border-[#1a1a1a] bg-[#0a0a0a]">
          <p className="text-xs text-gray-600">{emptyMsg}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-3">
          {contracts.map((c, i) => (
            <OptionCard
              key={`${c.contract || c.symbol}-${i}`}
              contract={c}
              rank={i + 1}
              onSave={onSave}
              isSaved={isInWatchlist?.(c)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Main Page (v2 — Bug2/Bug3 fixed) ──────────────────────

type View = "market" | "symbol";

// ─── Best Trade of Day Hero ────────────────────────────────

function BestTradeHero({ contract, onSave, isSaved }: { contract: OptionContract; onSave: (c: OptionContract) => void; isSaved: boolean }) {
  const isCall = contract.type === "call";
  const typeColor = isCall ? "#22c55e" : "#e05252";
  return (
    <div className="rounded-2xl p-5 border mb-6 relative overflow-hidden"
         style={{ background: "linear-gradient(135deg, #0d0d0d 0%, #0a0d0a 100%)", borderColor: "#22c55e30" }}>
      <div className="absolute top-0 right-0 w-48 h-48 rounded-full opacity-5"
           style={{ background: "#22c55e", filter: "blur(40px)", transform: "translate(30%,-30%)" }} />
      <div className="flex items-center gap-2 mb-3">
        <Trophy size={14} className="text-amber-400" />
        <span className="text-[10px] font-mono text-amber-400 uppercase tracking-widest font-bold">Best Trade of the Day</span>
        <span className="text-[9px] text-gray-600 font-mono">— highest-scoring contract across entire market scan</span>
        <button onClick={() => onSave(contract)} className="ml-auto text-gray-600 hover:text-amber-400 transition-colors">
          {isSaved ? <Bookmark size={13} className="text-amber-400" /> : <BookmarkPlus size={13} />}
        </button>
      </div>
      <div className="flex items-center gap-4 flex-wrap">
        <div>
          <span className="font-mono font-bold text-2xl text-white">{contract.symbol}</span>
          <span className="ml-2 text-sm font-mono px-2 py-0.5 rounded" style={{ background: `${typeColor}20`, color: typeColor }}>
            {contract.type.toUpperCase()}
          </span>
          <span className="ml-1 text-sm font-mono px-2 py-0.5 rounded" style={{ background: `${moneynessColor(contract.moneyness)}20`, color: moneynessColor(contract.moneyness) }}>
            {contract.moneyness}
          </span>
        </div>
        <div className="text-center">
          <p className="text-[9px] text-gray-500 font-mono uppercase">Score</p>
          <p className="text-2xl font-bold font-mono" style={{ color: scoreColor(contract.score) }}>{contract.score.toFixed(0)}</p>
        </div>
        <div className="text-center">
          <p className="text-[9px] text-gray-500 font-mono uppercase">Strike</p>
          <p className="font-mono font-bold text-white">${formatStrike(contract.strike)}</p>
        </div>
        <div className="text-center">
          <p className="text-[9px] text-gray-500 font-mono uppercase">Expiry / DTE</p>
          <p className="font-mono text-white">{contract.expiration} <span className="text-green-400">({contract.dte}d)</span></p>
        </div>
        <div className="text-center">
          <p className="text-[9px] text-gray-500 font-mono uppercase">Mid / Breakeven</p>
          <p className="font-mono text-white">${contract.mid.toFixed(2)} / <span className="text-amber-400">${contract.breakeven.toFixed(2)}</span></p>
        </div>
        {contract.theta !== 0 && (
          <div className="text-center">
            <p className="text-[9px] text-gray-500 font-mono uppercase">Θ Daily Decay</p>
            <p className="font-mono text-red-400">${Math.abs(contract.theta).toFixed(2)}/day</p>
          </div>
        )}
        <div className="text-center">
          <p className="text-[9px] text-gray-500 font-mono uppercase">Δ / Γ / V</p>
          <p className="font-mono text-white text-xs">
            <span className="text-blue-400">{contract.delta.toFixed(2)}</span>
            {" / "}
            <span className="text-purple-400">{(contract.gamma * 100).toFixed(3)}</span>
            {" / "}
            <span className="text-violet-400">${contract.vega.toFixed(2)}</span>
          </p>
        </div>
      </div>
      {contract.decay_curve && contract.decay_curve.length > 1 && (
        <div className="mt-4">
          <ThetaDecayChart curve={contract.decay_curve} mid={contract.mid} />
        </div>
      )}
    </div>
  );
}

// ─── Watchlist Panel ───────────────────────────────────────

function WatchlistPanel({ saved, onRemove }: { saved: OptionContract[]; onRemove: (contract: string) => void }) {
  if (saved.length === 0) return null;
  return (
    <div className="mb-6 rounded-xl border border-[#1a1a1a] bg-[#0a0a0a] p-4">
      <div className="flex items-center gap-2 mb-3">
        <Bookmark size={13} className="text-amber-400" />
        <span className="text-xs font-semibold text-amber-400">Watchlist</span>
        <span className="text-[9px] text-gray-600 font-mono">{saved.length} saved plays</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {saved.map((c) => (
          <div key={c.contract || `${c.symbol}-${c.strike}-${c.expiration}`}
               className="flex items-center gap-2 px-2 py-1 rounded border border-[#2a2a2a] bg-[#111] text-[10px] font-mono">
            <span className="text-white font-bold">{c.symbol}</span>
            <span style={{ color: c.type === "call" ? "#22c55e" : "#e05252" }}>{c.type.toUpperCase()}</span>
            <span className="text-gray-400">${formatStrike(c.strike)}</span>
            <span className="text-gray-600">{c.expiration.slice(5)}</span>
            <span style={{ color: scoreColor(c.score) }}>{c.score.toFixed(0)}</span>
            <button onClick={() => onRemove(c.contract || `${c.symbol}-${c.strike}-${c.expiration}`)}
                    className="text-gray-600 hover:text-red-400 transition-colors">
              <X size={10} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}


// ─── Number filter input — fully clearable, validates on blur ─────────────
// Plain `value={n} onChange={parseFloat(e.target.value)||default}` traps the
// user: clearing the box to empty makes parseFloat("") return NaN, which the
// `||default` immediately coerces back to the default, so backspace alone
// never reaches an empty box. This keeps its own string draft so typing and
// clearing are free; only on blur does it parse and commit (empty = no bound).

function NumberFilterInput({
  value, emptyValue, onCommit, className, style, min, max, step,
}: {
  value: number;
  emptyValue: number; // value to commit when the field is left empty — "no bound"
  onCommit: (n: number) => void;
  className?: string;
  style?: React.CSSProperties;
  min?: number;
  max?: number;
  step?: number;
}) {
  const [text, setText] = useState(String(value));

  useEffect(() => {
    setText(String(value));
  }, [value]);

  return (
    <input
      type="number"
      min={min}
      max={max}
      step={step}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        const parsed = text.trim() === "" ? emptyValue : parseFloat(text);
        const committed = Number.isFinite(parsed) ? parsed : emptyValue;
        setText(String(committed));
        onCommit(committed);
      }}
      className={className}
      style={style}
    />
  );
}

// ─── Main Page (v2 — Bug2/Bug3 fixed) ──────────────────────

// ─── Subscription Gate ────────────────────────────────────
// The Options Scanner (market/analyze/expiration/best-expiration) is paid —
// unlike /api/options/recommendations, which backs the free /flow page and
// stays public. The backend independently enforces this (require_active_
// subscription on those four routes); this UI gate is what makes the paid
// product usable, not the only thing standing between a visitor and the data.

const PAID_TIERS: { tier: StripePriceTier; id: string }[] = [
  { tier: "wealth", id: "wealth" },
  { tier: "private", id: "private" },
];

function SubscriptionGate({ user }: { user: User | null }) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function subscribe(tier: StripePriceTier) {
    if (!user) {
      router.push("/login");
      return;
    }
    setError("");
    setPending(tier);
    const url = await createCheckoutSession(tier, user.id, "/options");
    if (!url) {
      setError("Checkout isn't available yet — Stripe products haven't been configured. Check back soon.");
      setPending(null);
      return;
    }
    window.location.href = url;
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-16" style={{ background: "#050505" }}>
      <div className="max-w-3xl w-full">
        <div className="text-center mb-10">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-full mb-4"
               style={{ background: "#1a1a1a" }}>
            <Lock size={20} className="text-amber-400" />
          </div>
          <h1 className="text-2xl font-bold font-heading text-white tracking-tight">
            Options Intelligence is a paid feature
          </h1>
          <p className="text-sm text-gray-500 mt-2 max-w-md mx-auto">
            Quant-scored option contracts across the entire market, real Black-Scholes Greeks,
            and a transparent scoring breakdown for every pick. Free options flow signals are
            still available on <a href="/flow" className="text-blue-400 hover:underline">/flow</a>.
          </p>
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          {PAID_TIERS.map(({ tier, id }) => {
            const info = TIER_LIMITS[tier as keyof typeof TIER_LIMITS];
            if (!info) return null;
            const priceConfigured = Boolean(STRIPE_PRICE_IDS[tier]);
            return (
              <div key={id} className="rounded-2xl p-6 flex flex-col"
                   style={{ background: "#0a0a0a", border: "1px solid #1a1a1a" }}>
                <h2 className="text-lg font-semibold text-white">{info.label}</h2>
                <p className="text-3xl font-bold font-mono text-white mt-1">
                  ${info.price}<span className="text-sm text-gray-500 font-sans">/mo</span>
                </p>
                <ul className="mt-4 space-y-2 flex-1">
                  {info.features.map((f) => (
                    <li key={f} className="flex items-start gap-2 text-xs text-gray-400">
                      <Check size={13} className="text-green-400 mt-0.5 flex-shrink-0" />
                      {f}
                    </li>
                  ))}
                </ul>
                <button
                  onClick={() => subscribe(tier)}
                  disabled={pending !== null || !isStripeConfigured || !priceConfigured}
                  className="mt-5 w-full py-2.5 rounded-lg text-sm font-semibold transition-all flex items-center justify-center gap-2 disabled:opacity-40"
                  style={{ background: "linear-gradient(135deg, #3b82f6, #2563eb)", color: "white" }}
                >
                  {pending === tier ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : !user ? (
                    "Sign in to subscribe"
                  ) : (
                    `Subscribe to ${info.label}`
                  )}
                </button>
                {!priceConfigured && (
                  <p className="text-[10px] text-gray-600 mt-2 text-center">Pricing not yet configured</p>
                )}
              </div>
            );
          })}
        </div>

        {error && (
          <p className="text-sm text-red-400 bg-red-400/10 rounded-lg px-4 py-2.5 border border-red-400/20 mt-6 text-center">
            {error}
          </p>
        )}

        <p className="text-[10px] text-gray-600 text-center mt-8 max-w-xl mx-auto">
          Educational tool only — not investment advice. Lumare does not recommend trades or
          guarantee performance. See full disclaimer on every page.
        </p>
      </div>
    </div>
  );
}

export default function OptionsPage() {
  return (
    <Suspense fallback={<div className="min-h-screen" style={{ background: "#050505" }} />}>
      <OptionsPageInner />
    </Suspense>
  );
}

function OptionsPageInner() {
  const [view, setView] = useState<View>("market");

  // Subscription gate — Options Scanner is paid; /flow stays free.
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const searchParams = useSearchParams();

  useEffect(() => {
    refreshCurrentUser().then((u) => {
      setUser(u);
      setAuthChecked(true);
    });
  // Re-check right after returning from Stripe checkout — the webhook fires
  // server-side and may land a beat before or after this redirect.
  }, [searchParams.get("billing")]);

  // Pre-launch: the paywall is fully off (OPTIONS_PAYWALL_ENABLED is false
  // until flipped) — see PROGRESS.md. Backend mirrors this via
  // LUMARE_OPTIONS_GATE_ENABLED, so the scanner endpoints are open too.
  const subscribed = !OPTIONS_PAYWALL_ENABLED ||
    Boolean(user?.subscription_active && user.subscription_tier !== "core");

  // Market scan
  const [market, setMarket] = useState<MarketScan | null>(null);
  const [marketLoading, setMarketLoading] = useState(false);

  // Symbol analysis
  const [symbolInput, setSymbolInput] = useState("");
  const [symbolData, setSymbolData] = useState<SymbolAnalysis | null>(null);
  const [symbolLoading, setSymbolLoading] = useState(false);
  const [direction, setDirection] = useState<"bullish" | "bearish">("bullish");

  // Selected expiration for the strip (Bug 3)
  const [selectedExp, setSelectedExp] = useState<string | null>(null);
  const [expData, setExpData] = useState<ExpirationAnalysis | null>(null);
  const [expLoading, setExpLoading] = useState(false);

  // Methodology panel — explains the live scoring engine
  const [showMethodology, setShowMethodology] = useState(false);

  // Filter bar (Bug 2) — session-persistent via sessionStorage
  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = useState(() => {
    if (typeof window === "undefined") return defaultFilters();
    try { return JSON.parse(sessionStorage.getItem("lumare_options_filters") || "null") || defaultFilters(); }
    catch { return defaultFilters(); }
  });

  function defaultFilters() {
    return {
      optionType: "both" as "calls" | "puts" | "both",
      expRange: "all" as "thisweek" | "thismonth" | "30-60" | "60-90" | "leaps" | "all",
      minPrice: 0,
      maxPrice: 500,   // high default — don't hide expensive contracts
      minVolume: 0,
      minOI: 0,
      ivMin: 0,
      ivMax: 500,      // high default — don't hide high-IV contracts
      strikeRange: "all" as "atm5" | "atm10" | "atm20" | "itm" | "otm" | "all",
      minScore: 80,    // default quality floor — user-adjustable, 0 = no floor
      assetClasses: ["equity"] as ("equity" | "etf" | "bond" | "index")[],
    };
  }

  const saveFilters = (newFilters: typeof filters) => {
    setFilters(newFilters);
    if (typeof window !== "undefined") {
      sessionStorage.setItem("lumare_options_filters", JSON.stringify(newFilters));
    }
  };

  const activeFilterCount = Object.entries(filters).filter(([k, v]) => {
    const d = (defaultFilters() as Record<string, unknown>)[k];
    if (Array.isArray(v) && Array.isArray(d)) {
      return v.length !== d.length || v.some((x, i) => x !== d[i]);
    }
    return v !== d;
  }).length;

  function applyFilters(contracts: OptionContract[]): OptionContract[] {
    return contracts.filter(c => {
      // Option type
      if (filters.optionType !== "both") {
        if (filters.optionType === "calls" && c.type !== "call") return false;
        if (filters.optionType === "puts"  && c.type !== "put")  return false;
      }
      // Price range — only filter if non-default (0 min, 500 max)
      if (filters.minPrice > 0 && c.mid < filters.minPrice) return false;
      if (filters.maxPrice < 500 && c.mid > filters.maxPrice) return false;
      // Volume / OI — only filter if user has set a value > 0
      if (filters.minVolume > 0 && c.volume < filters.minVolume) return false;
      if (filters.minOI > 0 && c.open_interest < filters.minOI) return false;
      // IV range — only filter if non-default
      if (filters.ivMin > 0 && c.iv < filters.ivMin) return false;
      if (filters.ivMax < 200 && c.iv > filters.ivMax) return false;
      // Score threshold — only filter if user has set a floor > 0
      if (filters.minScore > 0 && c.score < filters.minScore) return false;
      // Asset class — governs visibility, not eligibility; nothing is removed,
      // just hidden from the default Equities-only view unless toggled on
      if (filters.assetClasses.length > 0 && !filters.assetClasses.includes(c.asset_class ?? "equity")) return false;
      // Expiration range
      if (filters.expRange !== "all") {
        const dte = c.dte;
        if (filters.expRange === "thisweek"  && dte > 7)               return false;
        if (filters.expRange === "thismonth" && dte > 30)              return false;
        if (filters.expRange === "30-60"     && (dte < 30 || dte > 60)) return false;
        if (filters.expRange === "60-90"     && (dte < 60 || dte > 90)) return false;
        if (filters.expRange === "leaps"     && dte < 365)             return false;
      }
      // Strike range
      if (filters.strikeRange !== "all") {
        const mp = Math.abs(c.moneyness_pct);
        if (filters.strikeRange === "atm5"  && mp > 5)                return false;
        if (filters.strikeRange === "atm10" && mp > 10)               return false;
        if (filters.strikeRange === "atm20" && mp > 20)               return false;
        if (filters.strikeRange === "itm"   && c.moneyness !== "ITM") return false;
        if (filters.strikeRange === "otm"   && c.moneyness !== "OTM") return false;
      }
      return true;
    });
  }

  // Watchlist — persisted in localStorage
  const [watchlist, setWatchlist] = useState<OptionContract[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      return JSON.parse(localStorage.getItem("lumare_options_watchlist") || "[]");
    } catch { return []; }
  });

  const saveToWatchlist = (contract: OptionContract) => {
    setWatchlist(prev => {
      const key = contract.contract || `${contract.symbol}-${contract.strike}-${contract.expiration}`;
      const exists = prev.some(c => (c.contract || `${c.symbol}-${c.strike}-${c.expiration}`) === key);
      const updated = exists ? prev.filter(c => (c.contract || `${c.symbol}-${c.strike}-${c.expiration}`) !== key) : [...prev, contract];
      localStorage.setItem("lumare_options_watchlist", JSON.stringify(updated));
      return updated;
    });
  };

  const removeFromWatchlist = (key: string) => {
    setWatchlist(prev => {
      const updated = prev.filter(c => (c.contract || `${c.symbol}-${c.strike}-${c.expiration}`) !== key);
      localStorage.setItem("lumare_options_watchlist", JSON.stringify(updated));
      return updated;
    });
  };

  const isInWatchlist = (contract: OptionContract) => {
    const key = contract.contract || `${contract.symbol}-${contract.strike}-${contract.expiration}`;
    return watchlist.some(c => (c.contract || `${c.symbol}-${c.strike}-${c.expiration}`) === key);
  };

  const [bestExp, setBestExp] = useState<BestExpiration | null>(null);

  // Fetch market scan — passes filter params to API for server-side filtering
  const fetchMarket = useCallback(async () => {
    setMarketLoading(true);
    // Build query string from active filters so the API can filter the full 34k contract universe
    const params = new URLSearchParams({ n: "25" });
    if (filters.optionType !== "both") params.set("type", filters.optionType === "calls" ? "call" : "put");
    if (filters.minPrice > 0) params.set("min_price", String(filters.minPrice));
    if (filters.maxPrice < 500) params.set("max_price", String(filters.maxPrice));
    if (filters.minVolume > 0) params.set("min_volume", String(filters.minVolume));
    if (filters.minOI > 0) params.set("min_oi", String(filters.minOI));
    if (filters.expRange !== "all") params.set("exp_range", filters.expRange);
    if (filters.minScore > 0) params.set("min_score", String(filters.minScore));
    if (filters.assetClasses.length > 0) params.set("asset_class", filters.assetClasses.join(","));
    const data = await apiFetch<MarketScan>(`/api/options/market?${params}`);
    if (data) setMarket(data);
    setMarketLoading(false);
  }, [filters]); // re-fetch when filters change

  // Fetch symbol analysis — passes active filters so backend scores within user's parameters
  const fetchSymbol = useCallback(async (sym: string) => {
    if (!sym.trim()) return;
    setSymbolData(null);
    setBestExp(null);
    setSymbolLoading(true);
    const bullish = direction === "bullish";
    // Build filter params for symbol analysis
    const params = new URLSearchParams({ bullish: String(bullish) });
    if (filters.optionType !== "both") params.set("type", filters.optionType === "calls" ? "call" : "put");
    if (filters.minPrice > 0) params.set("min_price", String(filters.minPrice));
    if (filters.maxPrice < 500) params.set("max_price", String(filters.maxPrice));
    if (filters.expRange !== "all") params.set("exp_range", filters.expRange);
    if (filters.minVolume > 0) params.set("min_volume", String(filters.minVolume));
    if (filters.minOI > 0) params.set("min_oi", String(filters.minOI));
    if (filters.minScore > 0) params.set("min_score", String(filters.minScore));
    const [analysis, best] = await Promise.all([
      apiFetch<SymbolAnalysis>(`/api/options/analyze/${sym.toUpperCase()}?${params}`),
      apiFetch<BestExpiration>(`/api/options/best-expiration/${sym.toUpperCase()}?bullish=${bullish}`),
    ]);
    if (analysis) setSymbolData(analysis);
    if (best) setBestExp(best);
    setSymbolLoading(false);
  }, [direction, filters]);

  // Fetch by expiration date (used inline in By Symbol strip — Bug 3)
  const fetchExpiration = useCallback(async (sym: string, expDate: string) => {
    if (!sym.trim() || !expDate) return;
    setSelectedExp(expDate);
    setExpLoading(true);
    setExpData(null);
    const data = await apiFetch<ExpirationAnalysis>(
      `/api/options/expiration/${sym.toUpperCase()}?date=${expDate}&bullish=${direction === "bullish"}`
    );
    if (data) setExpData(data);
    setExpLoading(false);
  }, [direction]);

  // Fetch market on view change OR when filters change (so API re-filters the 34k contracts).
  // Gated on `subscribed` — these are the paid-scanner endpoints; calling them
  // pre-subscription would just hit the backend's 402 for no reason.
  useEffect(() => {
    if (!subscribed) return;
    if (view === "market") fetchMarket();
    else if (view === "symbol" && symbolInput.trim()) fetchSymbol(symbolInput);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, filters, subscribed]);

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: "#050505" }}>
        <Loader2 size={20} className="animate-spin text-gray-600" />
      </div>
    );
  }

  if (!subscribed) {
    return <SubscriptionGate user={user} />;
  }

  return (
    <div className="min-h-screen pb-24" style={{ background: "#050505" }}>
      {/* Header */}
      <div className="px-4 lg:px-8 pt-6 pb-4 border-b border-[#1a1a1a]">
        <div className="flex items-center justify-between flex-wrap gap-3 max-w-[1600px] mx-auto">
          <div>
            <h1 className="text-2xl font-bold font-heading text-white tracking-tight flex items-center gap-2">
              <Flame size={22} className="text-amber-400" />
              Options Intelligence
            </h1>
            <p className="text-xs text-gray-500 mt-1">
              Quant-scored ITM & OTM plays — any ticker, any expiration, entire market
            </p>
          </div>
          {/* Direction toggle */}
          <div className="flex items-center gap-2">
            <button
              onClick={() => setDirection("bullish")}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                direction === "bullish"
                  ? "bg-green-500/20 text-green-400 border border-green-500/30"
                  : "bg-[#1a1a1a] text-gray-500 border border-transparent"
              }`}
            >
              <TrendingUp size={12} /> Bullish
            </button>
            <button
              onClick={() => setDirection("bearish")}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                direction === "bearish"
                  ? "bg-red-500/20 text-red-400 border border-red-500/30"
                  : "bg-[#1a1a1a] text-gray-500 border border-transparent"
              }`}
            >
              <TrendingDown size={12} /> Bearish
            </button>
          </div>
        </div>

        {/* View tabs + filter button */}
        <div className="flex items-center justify-between mt-4 max-w-[1600px] mx-auto flex-wrap gap-2">
          <div className="flex items-center gap-1">
            {[
              { id: "market" as View, label: "Market Top Picks", icon: Globe },
              { id: "symbol" as View, label: "By Symbol", icon: Search },
            ].map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => setView(id)}
                className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium transition-all ${
                  view === id
                    ? "bg-[#1a1a1a] text-white border border-[#2a2a2a]"
                    : "text-gray-500 hover:text-gray-300"
                }`}
              >
                <Icon size={12} />
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            {/* How scoring works */}
            <button
              onClick={() => setShowMethodology(v => !v)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                showMethodology ? "bg-[#1a1a1a] text-white border border-[#2a2a2a]" : "text-gray-500 hover:text-gray-300"
              }`}
            >
              <BarChart3 size={12} />
              How scoring works
            </button>

            {/* Filter button with badge */}
            <button
              onClick={() => setShowFilters(v => !v)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all relative ${
                showFilters ? "bg-[#1a1a1a] text-white border border-[#2a2a2a]" : "text-gray-500 hover:text-gray-300"
              }`}
            >
              <Filter size={12} />
              Filters
              {activeFilterCount > 0 && (
                <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-amber-500 text-[9px] font-bold text-black flex items-center justify-center">
                  {activeFilterCount}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* ═══ METHODOLOGY PANEL ═══ */}
        {showMethodology && (
          <div className="mt-3 max-w-[1600px] mx-auto rounded-xl p-4 border border-[#1a1a1a] space-y-3 text-xs text-gray-400"
               style={{ background: "#0a0a0a" }}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-white">How the 0–100 score is calculated</span>
              <button onClick={() => setShowMethodology(false)} className="text-gray-600 hover:text-gray-300">
                <X size={14} />
              </button>
            </div>
            <p>
              Every contract here comes from a real, live options chain (yfinance) for the ticker&apos;s actual
              market price, strikes, bid/ask, volume, and open interest — not simulated data. The composite score
              blends four weighted factors:
            </p>
            <ul className="space-y-1.5 ml-1">
              <li><span className="text-white font-semibold">Signal Alignment (35 pts max):</span> does this call/put
                match the Bullish/Bearish direction you&apos;ve selected? Full points if yes, a small base score if not
                — so contrary plays can still surface, just ranked lower.</li>
              <li><span className="text-white font-semibold">IV Quality (25 pts max):</span> rewards contracts whose
                implied volatility looks cheap relative to its IV rank (&lt;30 = cheap, 30–50 = fair, &ge;50 = expensive).{" "}
                <span className="text-amber-500/80">IV rank is computed from each symbol&apos;s own trailing IV history,
                accumulated daily as the app runs (no vendor exposes historical IV for free). Until a symbol has at
                least 5 days of real recorded history, its IV rank shows as a flat estimate — clearly labeled wherever
                it appears, never presented as a real computed rank.</span></li>
              <li><span className="text-white font-semibold">Liquidity (25 pts max):</span> real open interest + volume
                (normalized), plus a bonus for a tight bid/ask spread — a wide spread quietly eats your edge on entry/exit.</li>
              <li><span className="text-white font-semibold">Timing / DTE (15 pts max):</span> rewards 21–60 days to
                expiration, the window balancing theta decay against enough time to be right; the score tapers off outside it.</li>
            </ul>
            <p>
              Greeks (Δ Γ Θ V ρ), theoretical price, breakeven, and the decay curve are real Black-Scholes
              calculations off the live strike/spot/IV/DTE — not approximated. Click <span className="text-gray-300">&quot;Why
              this score?&quot;</span> on any card to see the exact point breakdown for that contract.
            </p>
            <p className="text-gray-600">
              Educational only — not investment advice. Scores rank relative attractiveness within the filtered set;
              they are not a probability or guarantee of profit.
            </p>
          </div>
        )}

        {/* ═══ FILTER BAR (Bug 2) ═══ */}
        {showFilters && (
          <div className="mt-3 max-w-[1600px] mx-auto rounded-xl p-4 border border-[#1a1a1a] space-y-3"
               style={{ background: "#0a0a0a" }}>
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-semibold text-white">Filters</span>
              <button onClick={() => saveFilters(defaultFilters())}
                      className="text-[10px] text-gray-500 hover:text-amber-400 transition-colors">
                Reset all
              </button>
            </div>

            {/* Row 1 */}
            <div className="flex flex-wrap gap-4 items-end">
              {/* Option type */}
              <div>
                <p className="text-[9px] text-gray-600 mb-1 uppercase font-mono">Type</p>
                <div className="flex gap-1">
                  {(["both","calls","puts"] as const).map(t => (
                    <button key={t}
                      onClick={() => saveFilters({...filters, optionType: t})}
                      className={`px-2 py-1 rounded text-[10px] font-medium transition-all capitalize ${
                        filters.optionType === t ? "bg-white/10 text-white" : "text-gray-600 hover:text-gray-300"
                      }`}>
                      {t}
                    </button>
                  ))}
                </div>
              </div>

              {/* Expiration range */}
              <div>
                <p className="text-[9px] text-gray-600 mb-1 uppercase font-mono">Expiration</p>
                <div className="flex flex-wrap gap-1">
                  {([
                    ["all","All"],["thisweek","This Wk"],["thismonth","This Mo"],
                    ["30-60","30-60d"],["60-90","60-90d"],["leaps","LEAPS"]
                  ] as const).map(([v,l]) => (
                    <button key={v}
                      onClick={() => saveFilters({...filters, expRange: v})}
                      className={`px-2 py-1 rounded text-[10px] font-medium transition-all ${
                        filters.expRange === v ? "bg-white/10 text-white" : "text-gray-600 hover:text-gray-300"
                      }`}>
                      {l}
                    </button>
                  ))}
                </div>
              </div>

              {/* Strike range */}
              <div>
                <p className="text-[9px] text-gray-600 mb-1 uppercase font-mono">Strike</p>
                <div className="flex flex-wrap gap-1">
                  {([
                    ["all","All"],["atm5","ATM ±5%"],["atm10","ATM ±10%"],
                    ["atm20","ATM ±20%"],["itm","ITM"],["otm","OTM"]
                  ] as const).map(([v,l]) => (
                    <button key={v}
                      onClick={() => saveFilters({...filters, strikeRange: v})}
                      className={`px-2 py-1 rounded text-[10px] font-medium transition-all ${
                        filters.strikeRange === v ? "bg-white/10 text-white" : "text-gray-600 hover:text-gray-300"
                      }`}>
                      {l}
                    </button>
                  ))}
                </div>
              </div>

              {/* Asset class — governs visibility, not eligibility; default Equities only */}
              <div>
                <p className="text-[9px] text-gray-600 mb-1 uppercase font-mono">Asset Class</p>
                <div className="flex flex-wrap gap-1">
                  {([
                    ["equity","Equities"],["etf","ETFs"],["bond","Bonds"],["index","Index"]
                  ] as const).map(([v,l]) => {
                    const active = filters.assetClasses.includes(v);
                    return (
                      <button key={v}
                        onClick={() => {
                          const next = active
                            ? filters.assetClasses.filter((x: typeof v) => x !== v)
                            : [...filters.assetClasses, v];
                          if (next.length === 0) return; // always keep at least one class selected
                          saveFilters({...filters, assetClasses: next});
                        }}
                        className={`px-2 py-1 rounded text-[10px] font-medium transition-all ${
                          active ? "bg-white/10 text-white" : "text-gray-600 hover:text-gray-300"
                        }`}>
                        {l}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Row 2 — numeric filters */}
            <div className="flex flex-wrap gap-4">
              <div>
                <p className="text-[9px] text-gray-600 mb-1 uppercase font-mono">Min Price ($)</p>
                <NumberFilterInput min={0} max={9999} step={0.5}
                  value={filters.minPrice} emptyValue={0}
                  onCommit={(n) => saveFilters({...filters, minPrice: n})}
                  className="w-20 px-2 py-1 rounded text-xs font-mono text-white focus:outline-none"
                  style={{ background: "#151515", border: "1px solid #2a2a2a" }} />
              </div>
              <div>
                <p className="text-[9px] text-gray-600 mb-1 uppercase font-mono">Max Price ($)</p>
                <NumberFilterInput min={0} max={9999} step={1}
                  value={filters.maxPrice} emptyValue={500}
                  onCommit={(n) => saveFilters({...filters, maxPrice: n})}
                  className="w-20 px-2 py-1 rounded text-xs font-mono text-white focus:outline-none"
                  style={{ background: "#151515", border: "1px solid #2a2a2a" }} />
              </div>
              <div>
                <p className="text-[9px] text-gray-600 mb-1 uppercase font-mono">Min Volume</p>
                <NumberFilterInput min={0} step={100}
                  value={filters.minVolume} emptyValue={0}
                  onCommit={(n) => saveFilters({...filters, minVolume: n})}
                  className="w-24 px-2 py-1 rounded text-xs font-mono text-white focus:outline-none"
                  style={{ background: "#151515", border: "1px solid #2a2a2a" }} />
              </div>
              <div>
                <p className="text-[9px] text-gray-600 mb-1 uppercase font-mono">Min OI</p>
                <NumberFilterInput min={0} step={100}
                  value={filters.minOI} emptyValue={0}
                  onCommit={(n) => saveFilters({...filters, minOI: n})}
                  className="w-24 px-2 py-1 rounded text-xs font-mono text-white focus:outline-none"
                  style={{ background: "#151515", border: "1px solid #2a2a2a" }} />
              </div>
              <div>
                <p className="text-[9px] text-gray-600 mb-1 uppercase font-mono">IV %</p>
                <div className="flex items-center gap-1">
                  <NumberFilterInput min={0} max={500}
                    value={filters.ivMin} emptyValue={0}
                    onCommit={(n) => saveFilters({...filters, ivMin: n})}
                    className="w-16 px-2 py-1 rounded text-xs font-mono text-white focus:outline-none"
                    style={{ background: "#151515", border: "1px solid #2a2a2a" }} />
                  <span className="text-gray-600 text-xs">—</span>
                  <NumberFilterInput min={0} max={500}
                    value={filters.ivMax} emptyValue={200}
                    onCommit={(n) => saveFilters({...filters, ivMax: n})}
                    className="w-16 px-2 py-1 rounded text-xs font-mono text-white focus:outline-none"
                    style={{ background: "#151515", border: "1px solid #2a2a2a" }} />
                </div>
              </div>
              <div>
                <p className="text-[9px] text-gray-600 mb-1 uppercase font-mono">Min Score</p>
                <NumberFilterInput min={0} max={100} step={5}
                  value={filters.minScore} emptyValue={0}
                  onCommit={(n) => saveFilters({...filters, minScore: Math.max(0, Math.min(100, n))})}
                  className="w-20 px-2 py-1 rounded text-xs font-mono text-white focus:outline-none"
                  style={{ background: "#151515", border: "1px solid #2a2a2a" }} />
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="px-4 lg:px-8 pt-6 max-w-[1600px] mx-auto">

        {/* ═══ VIEW: MARKET ═══ */}
        {view === "market" && (
          <div className="space-y-8">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 flex-wrap">
                <p className="text-xs text-gray-500">
                  Scanning {market?.scanned ?? "40+"}+ liquid symbols · {market?.contracts ?? "—"} contracts scored
                </p>
                {market && !market.error && (
                  <span className={`inline-flex items-center gap-1 text-[9px] font-mono px-1.5 py-0.5 rounded ${
                    market.scanning ? "bg-amber-500/10 text-amber-400"
                      : market.cached ? "bg-gray-500/10 text-gray-400" : "bg-green-500/10 text-green-400"
                  }`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${
                      market.scanning ? "bg-amber-400 animate-pulse"
                        : market.cached ? "bg-gray-400" : "bg-green-400"
                    }`} />
                    {market.scanning
                      ? "Refreshing…"
                      : market.cached && market.cache_age_sec != null
                        ? `Data as of ${formatAge(market.cache_age_sec)} ago`
                        : "Live just now"}
                  </span>
                )}
              </div>
              <button
                onClick={fetchMarket}
                disabled={marketLoading}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs text-gray-400 hover:text-white transition-colors"
                style={{ background: "#1a1a1a" }}
              >
                <RefreshCw size={12} className={marketLoading ? "animate-spin" : ""} />
                {marketLoading ? "Scanning…" : "Refresh"}
              </button>
            </div>

            {marketLoading && !market && (
              <div className="flex flex-col items-center justify-center py-20 gap-4">
                <div className="w-10 h-10 rounded-full border-2 border-amber-400/30 border-t-amber-400 animate-spin" />
                <p className="text-sm text-gray-500">Scanning market options universe…</p>
                <p className="text-xs text-gray-600">Scoring contracts across 100+ liquid symbols with full Greeks</p>
              </div>
            )}

            {/* Watchlist */}
            <WatchlistPanel saved={watchlist} onRemove={removeFromWatchlist} />

            {market && !market.error && (
              <>
                {/* Best Trade of Day */}
                {market.best_trade && (
                  <BestTradeHero
                    contract={market.best_trade}
                    onSave={saveToWatchlist}
                    isSaved={isInWatchlist(market.best_trade)}
                  />
                )}

                {/* Calls section */}
                <div className="space-y-6">
                  <h2 className="text-base font-semibold text-white flex items-center gap-2">
                    <TrendingUp size={16} className="text-green-400" />
                    Top Calls
                    <span className="text-[10px] font-mono text-gray-600 font-normal">Best across entire market</span>
                  </h2>
                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                    <BucketSection title="Best ITM Calls" contracts={applyFilters(market.itm_calls)}
                      icon={ArrowUpRight} color="#22c55e"
                      emptyMsg="No ITM calls match current filters — try resetting"
                      onSave={saveToWatchlist} isInWatchlist={isInWatchlist} />
                    <BucketSection title="Best OTM Calls" contracts={applyFilters(market.otm_calls)}
                      icon={ArrowUpRight} color="#3b82f6"
                      emptyMsg="No OTM calls match current filters"
                      onSave={saveToWatchlist} isInWatchlist={isInWatchlist} />
                  </div>
                </div>

                <div className="border-t border-[#1a1a1a]" />

                <div className="space-y-6">
                  <h2 className="text-base font-semibold text-white flex items-center gap-2">
                    <TrendingDown size={16} className="text-red-400" />
                    Top Puts
                    <span className="text-[10px] font-mono text-gray-600 font-normal">Best across entire market</span>
                  </h2>
                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                    <BucketSection title="Best ITM Puts" contracts={applyFilters(market.itm_puts)}
                      icon={ArrowDownRight} color="#e05252"
                      emptyMsg="No ITM puts match current filters"
                      onSave={saveToWatchlist} isInWatchlist={isInWatchlist} />
                    <BucketSection title="Best OTM Puts" contracts={applyFilters(market.otm_puts)}
                      icon={ArrowDownRight} color="#8b5cf6"
                      emptyMsg="No OTM puts match current filters"
                      onSave={saveToWatchlist} isInWatchlist={isInWatchlist} />
                  </div>
                </div>
              </>
            )}

            {market?.error && (
              <div className="rounded-xl p-8 text-center border border-[#1a1a1a] bg-[#0a0a0a]">
                <p className="text-sm text-gray-500">{market.error}</p>
                <button onClick={fetchMarket} className="mt-3 text-xs text-blue-400 hover:text-blue-300">
                  Try again
                </button>
              </div>
            )}
          </div>
        )}

        {/* ═══ VIEW: SYMBOL (Bug 3 — Smart Expiration UX) ═══ */}
        {view === "symbol" && (
          <div className="space-y-5">
            {/* Symbol search — single input, that's it */}
            <div className="flex items-center gap-3">
              <div className="relative flex-1 max-w-md">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" />
                <input
                  value={symbolInput}
                  onChange={(e) => {
                    setSymbolInput(e.target.value.toUpperCase());
                    setSymbolData(null);
                    setBestExp(null);
                    setSelectedExp(null);
                    setExpData(null);
                  }}
                  onKeyDown={(e) => e.key === "Enter" && symbolInput.trim() && fetchSymbol(symbolInput)}
                  placeholder="Enter any ticker — NVDA, AAPL, SPY, TSLA..."
                  className="w-full pl-9 pr-4 py-3 rounded-xl text-sm font-mono text-white placeholder-gray-600 focus:outline-none"
                  style={{ background: "#0a0a0a", border: "1px solid #1a1a1a", fontSize: "16px" }}
                />
              </div>
              <button
                onClick={() => symbolInput.trim() && fetchSymbol(symbolInput)}
                disabled={symbolLoading || !symbolInput.trim()}
                className="flex items-center gap-2 px-5 py-3 rounded-xl text-sm font-semibold transition-all disabled:opacity-40"
                style={{ background: "#22c55e20", color: "#22c55e", border: "1px solid #22c55e30" }}
              >
                {symbolLoading ? <RefreshCw size={14} className="animate-spin" /> : <Zap size={14} />}
                Analyze
              </button>
            </div>

            {/* Loading */}
            {symbolLoading && (
              <div className="flex flex-col items-center justify-center py-16 gap-4">
                <div className="w-10 h-10 rounded-full border-2 border-blue-400/30 border-t-blue-400 animate-spin" />
                <p className="text-sm text-gray-400">Fetching full options chain for <span className="font-mono text-white">{symbolInput}</span>…</p>
                <p className="text-xs text-gray-600">Scoring contracts with Black-Scholes Greeks + signal alignment</p>
              </div>
            )}

            {/* Results */}
            {symbolData && !symbolData.error && !symbolLoading && (
              <>
                {/* Price + symbol header */}
                <div className="flex items-center gap-4 py-2">
                  <span className="text-2xl font-bold font-heading text-white">{symbolData.symbol}</span>
                  <span className="font-mono text-2xl font-bold text-white">
                    ${symbolData.current_price?.toFixed(2) ?? "—"}
                  </span>
                  <span className="text-xs text-gray-500 font-mono ml-auto">
                    {symbolData.all_expirations?.length ?? 0} expirations available
                  </span>
                </div>

                {/* ── Best Play — All Expirations (hero card) ── */}
                {bestExp && !bestExp.error && (bestExp.top_call || bestExp.top_put) && (
                  <div className="rounded-2xl p-5 border border-amber-500/30"
                       style={{ background: "linear-gradient(135deg, #0d0b04 0%, #0a0a0a 100%)" }}>
                    <div className="flex items-center gap-2 mb-3">
                      <Trophy size={16} className="text-amber-400" />
                      <span className="text-sm font-bold text-amber-400 uppercase tracking-wider">
                        Best Play — All Expirations
                      </span>
                      {bestExp.score != null && (
                        <span className="ml-auto font-mono text-xs px-2 py-0.5 rounded"
                              style={{ background: `${scoreColor(bestExp.score)}20`, color: scoreColor(bestExp.score) }}>
                          {scoreBadge(bestExp.score)} {bestExp.score.toFixed(0)}
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-3">
                      <div>
                        <p className="text-[9px] text-gray-600 font-mono uppercase">Optimal Exp</p>
                        <p className="font-mono font-bold text-white text-sm">{bestExp.best_expiration}</p>
                      </div>
                      <div>
                        <p className="text-[9px] text-gray-600 font-mono uppercase">DTE</p>
                        <p className="font-mono font-bold text-green-400 text-sm">{bestExp.best_dte}d</p>
                      </div>
                      <div>
                        <p className="text-[9px] text-gray-600 font-mono uppercase">Score</p>
                        <p className="font-mono font-bold text-sm" style={{ color: scoreColor(bestExp.score ?? 0) }}>
                          {bestExp.score?.toFixed(0)} / 100
                        </p>
                      </div>
                      <div>
                        <p className="text-[9px] text-gray-600 font-mono uppercase">Why</p>
                        <p className="text-xs text-gray-300 leading-tight">{bestExp.reason}</p>
                      </div>
                    </div>

                    {/* Top call + put for best expiration */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {bestExp.top_call && (
                        <OptionCard contract={bestExp.top_call} rank={1}
                          onSave={saveToWatchlist} isSaved={isInWatchlist(bestExp.top_call)} />
                      )}
                      {bestExp.top_put && (
                        <OptionCard contract={bestExp.top_put} rank={1}
                          onSave={saveToWatchlist} isSaved={isInWatchlist(bestExp.top_put)} />
                      )}
                    </div>
                  </div>
                )}

                {/* ── Expiration Strip (Bug 3 — horizontal scrollable like Webull) ── */}
                {symbolData.all_expirations && symbolData.all_expirations.length > 0 && (
                  <div>
                    <p className="text-[9px] text-gray-600 font-mono uppercase mb-2">
                      Select Expiration — tap any date to see best plays
                    </p>
                    <div className="flex gap-2 overflow-x-auto pb-2 hide-scrollbar">
                      {/* "All" pill */}
                      <button
                        onClick={() => { setSelectedExp(null); setExpData(null); }}
                        className={`flex-shrink-0 px-4 py-2 rounded-xl text-xs font-mono font-medium transition-all ${
                          !selectedExp
                            ? "text-white border-white/30"
                            : "text-gray-500 hover:text-gray-300 border-transparent"
                        }`}
                        style={{ background: !selectedExp ? "#1a1a1a" : "#0a0a0a", border: "1px solid", borderColor: !selectedExp ? "#333" : "#1a1a1a" }}
                      >
                        All
                      </button>

                      {symbolData.all_expirations.map((exp) => {
                        const isBest = exp === bestExp?.best_expiration;
                        const daysToExp = Math.ceil((new Date(exp).getTime() - Date.now()) / 86400000);
                        const isSelected = selectedExp === exp;
                        return (
                          <button
                            key={exp}
                            onClick={() => fetchExpiration(symbolData.symbol, exp)}
                            className={`flex-shrink-0 flex flex-col items-center px-4 py-2 rounded-xl text-xs font-mono transition-all relative ${
                              isSelected ? "text-white" : isBest ? "text-amber-400" : "text-gray-500 hover:text-gray-300"
                            }`}
                            style={{
                              background: isSelected ? "#1a1a1a" : isBest ? "#0d0b04" : "#0a0a0a",
                              border: `1px solid ${isSelected ? "#333" : isBest ? "#5a4a1a" : "#1a1a1a"}`,
                            }}
                          >
                            {isBest && (
                              <span className="absolute -top-1.5 left-1/2 -translate-x-1/2 text-[8px] bg-amber-500 text-black font-bold px-1.5 rounded-full">
                                BEST
                              </span>
                            )}
                            <span className="font-medium">{exp.slice(5)}</span>
                            <span className={`text-[9px] mt-0.5 ${isBest ? "text-amber-600" : "text-gray-700"}`}>
                              {daysToExp}d
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* ── Best Play — Selected Date ── */}
                {expLoading && (
                  <div className="flex items-center gap-3 py-4">
                    <div className="w-5 h-5 rounded-full border-2 border-blue-400/30 border-t-blue-400 animate-spin flex-shrink-0" />
                    <p className="text-sm text-gray-500">Loading chain for {selectedExp}…</p>
                  </div>
                )}

                {selectedExp && expData && !expData.error && !expLoading && (
                  <div className="rounded-xl p-4 border border-blue-500/20"
                       style={{ background: "#080a10" }}>
                    <div className="flex items-center gap-2 mb-3">
                      <Target size={14} className="text-blue-400" />
                      <span className="text-xs font-bold text-blue-400 uppercase tracking-wider">
                        Best Play — {selectedExp}
                      </span>
                      <span className="text-[10px] text-gray-600 ml-2">{expData.dte}d to expiration</span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {expData.best_call && (
                        <OptionCard contract={expData.best_call} rank={1}
                          onSave={saveToWatchlist} isSaved={isInWatchlist(expData.best_call)} />
                      )}
                      {expData.best_put && (
                        <OptionCard contract={expData.best_put} rank={1}
                          onSave={saveToWatchlist} isSaved={isInWatchlist(expData.best_put)} />
                      )}
                    </div>
                    {expData.all_picks && expData.all_picks.length > 0 && (
                      <div className="mt-4 space-y-2">
                        <p className="text-[9px] text-gray-600 font-mono uppercase">Full chain — {selectedExp}</p>
                        {applyFilters(expData.all_picks).map((c, i) => (
                          <OptionCard key={i} contract={c} rank={i+1}
                            onSave={saveToWatchlist} isSaved={isInWatchlist(c)} />
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* ── All Expirations: 4-bucket grid ── */}
                {!selectedExp && (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    {([
                      { key: "itm_calls" as keyof SymbolAnalysis, label: "Best 2 ITM Calls", icon: TrendingUp, color: "#22c55e" },
                      { key: "otm_calls" as keyof SymbolAnalysis, label: "Best 2 OTM Calls", icon: ArrowUpRight, color: "#3b82f6" },
                      { key: "itm_puts" as keyof SymbolAnalysis, label: "Best 2 ITM Puts", icon: TrendingDown, color: "#e05252" },
                      { key: "otm_puts" as keyof SymbolAnalysis, label: "Best 2 OTM Puts", icon: ArrowDownRight, color: "#8b5cf6" },
                    ]).map(({ key, label, icon: Icon, color }) => {
                      const contracts = applyFilters((symbolData[key] as OptionContract[]) || []);
                      return (
                        <div key={key} className="space-y-3">
                          <p className="text-xs font-semibold flex items-center gap-1.5" style={{ color }}>
                            <Icon size={12} /> {label}
                          </p>
                          {contracts.length === 0 ? (
                            <div className="rounded-lg p-4 text-center border border-[#1a1a1a]"
                                 style={{ background: "#080808" }}>
                              <p className="text-xs text-gray-600">No contracts in range</p>
                              <p className="text-[10px] text-gray-700 mt-1">
                                Try relaxing filters or tap an expiration date above
                              </p>
                            </div>
                          ) : (
                            contracts.map((c, i) => (
                              <OptionCard key={i} contract={c} rank={i + 1}
                                onSave={saveToWatchlist} isSaved={isInWatchlist(c)} />
                            ))
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}

            {symbolData?.error && (
              <div className="rounded-xl p-8 text-center border border-[#1a1a1a] bg-[#0a0a0a]">
                <p className="text-sm text-gray-400">{symbolData.error}</p>
                <p className="text-xs text-gray-600 mt-2">Options data unavailable for this symbol or outside market hours</p>
              </div>
            )}

            {!symbolInput && !symbolLoading && !symbolData && (
              <div className="flex flex-col items-center justify-center py-20 gap-4 text-center">
                <Layers size={40} className="text-gray-700" />
                <p className="text-base font-semibold text-gray-500">Enter any ticker to analyze its options chain</p>
                <div className="flex flex-wrap gap-2 justify-center">
                  {["SPY","QQQ","NVDA","AAPL","TSLA","META","AMZN","MSFT"].map(s => (
                    <button key={s} onClick={() => { setSymbolInput(s); fetchSymbol(s); }}
                            className="px-3 py-1.5 rounded-lg text-xs font-mono text-gray-500 hover:text-white transition-colors border border-[#1a1a1a] hover:border-[#2a2a2a]"
                            style={{ background: "#0a0a0a" }}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* "By Expiration" tab is now folded into "By Symbol" — expiration strip */}

      </div>
    </div>
  );
}
