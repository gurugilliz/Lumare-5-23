"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { usePriceStream } from "@/hooks/usePriceStream";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import {
  calculateConcentration, tColor, tSector, fmt$, fmtPct,
  FALLBACK_PRICES, DEFAULT_POS, DEFAULT_ENTRIES, DEFAULT_CAP, DEFAULT_CATS,
  DB, SEC, type Category, type EntryData,
} from "@/lib/concentration";
import { Shield, ArrowDownRight, AlertTriangle, ChevronRight, Info } from "lucide-react";

/* ─── Inverse ETF database ─────────────────────────────── */
interface InverseETF {
  symbol: string;
  name: string;
  leverage: string;
  tracks: string;
  description: string;
  type: "conservative" | "aggressive" | "moderate";
  decayWarning: boolean;
  price: number; // fallback price
}

const INVERSE_ETFS: InverseETF[] = [
  { symbol: "SH", name: "ProShares Short S&P 500", leverage: "1x", tracks: "S&P 500", description: "Conservative hedge, suitable for longer holds. Minimal decay.", type: "conservative", decayWarning: false, price: 37.50 },
  { symbol: "PSQ", name: "ProShares Short QQQ", leverage: "1x", tracks: "Nasdaq 100", description: "Conservative Nasdaq hedge. Good for multi-week protection.", type: "conservative", decayWarning: false, price: 31.80 },
  { symbol: "SDS", name: "ProShares UltraShort S&P 500", leverage: "2x", tracks: "S&P 500", description: "Moderate leverage. More capital-efficient than 1x. Some decay on longer holds.", type: "moderate", decayWarning: true, price: 22.40 },
  { symbol: "QID", name: "ProShares UltraShort QQQ", leverage: "2x", tracks: "Nasdaq 100", description: "2x inverse Nasdaq. Good for swing hedges (days to weeks).", type: "moderate", decayWarning: true, price: 18.90 },
  { symbol: "SPXU", name: "ProShares UltraPro Short S&P 500", leverage: "3x", tracks: "S&P 500", description: "Aggressive short-term hedge. Significant decay — daily rebalancing.", type: "aggressive", decayWarning: true, price: 55.40 },
  { symbol: "SQQQ", name: "ProShares UltraPro Short QQQ", leverage: "3x", tracks: "Nasdaq 100", description: "Aggressive Nasdaq hedge. Day/swing trades only. Decays fast.", type: "aggressive", decayWarning: true, price: 77.45 },
  { symbol: "SDOW", name: "ProShares UltraPro Short Dow30", leverage: "3x", tracks: "Dow Jones", description: "3x inverse Dow. Aggressive, short-term only.", type: "aggressive", decayWarning: true, price: 18.20 },
  { symbol: "TZA", name: "Direxion Daily Small Cap Bear 3x", leverage: "3x", tracks: "Russell 2000", description: "3x inverse small caps. High volatility hedge.", type: "aggressive", decayWarning: true, price: 16.50 },
];

/* ─── Helpers ──────────────────────────────────────────── */
const TYPE_COLORS = {
  conservative: { bg: "bg-blue-500/10", text: "text-blue-400", border: "border-blue-500/20" },
  moderate: { bg: "bg-yellow-500/10", text: "text-yellow-400", border: "border-yellow-500/20" },
  aggressive: { bg: "bg-red-500/10", text: "text-red-400", border: "border-red-500/20" },
};

/* ─── Page ─────────────────────────────────────────────── */
export default function HedgePage() {
  const { priceMap } = usePriceStream();
  const [positions] = useLocalStorage<Record<string, number>>("lumare:concentration:positions", DEFAULT_POS);
  const [entries] = useLocalStorage<Record<string, EntryData>>("lumare:concentration:entries", DEFAULT_ENTRIES);
  const [categories] = useLocalStorage<Category[]>("lumare:concentration:categories", DEFAULT_CATS);
  const [coreCapital] = useLocalStorage<number>("lumare:concentration:capital", DEFAULT_CAP);

  const [coverage, setCoverage] = useState(50);
  const [instrumentFilter, setInstrumentFilter] = useState<"all" | "equity" | "options">("all");

  const allTickers = useMemo(() => [...new Set(categories.flatMap(c => c.tickers))], [categories]);

  const prices = useMemo(() => {
    const r: Record<string, number> = { ...FALLBACK_PRICES };
    priceMap.forEach((d, s) => { r[s] = d.price; });
    return r;
  }, [priceMap]);

  const calc = useMemo(
    () => calculateConcentration(positions, entries, prices, allTickers, coreCapital, 15),
    [positions, entries, prices, allTickers, coreCapital]
  );

  /* ── Portfolio exposure ── */
  const longExposure = useMemo(() => {
    return allTickers.reduce((sum, t) => {
      const pct = positions[t] || 0;
      return sum + (pct / 100) * coreCapital;
    }, 0);
  }, [allTickers, positions, coreCapital]);

  const hedgeAmount = longExposure * (coverage / 100);

  /* ── Position-level analysis ── */
  const positionDetails = useMemo(() => {
    return allTickers
      .filter(t => (positions[t] || 0) > 0)
      .map(t => {
        const pct = positions[t] || 0;
        const e = entries[t] || { shares: 0, entry: 0 };
        const px = prices[t] || e.entry || 0;
        const value = (pct / 100) * coreCapital;
        const pnlPct = e.entry > 0 ? ((px - e.entry) / e.entry) * 100 : 0;
        const sector = tSector(t);
        const beta = DB[t]?.beta ?? 1.0;
        return { ticker: t, pct, value, price: px, pnlPct, sector, beta };
      })
      .sort((a, b) => b.value - a.value);
  }, [allTickers, positions, entries, prices, coreCapital]);

  /* ── Hedge recommendations ── */
  const hedgeRecs = useMemo(() => {
    return INVERSE_ETFS
      .filter(etf => {
        if (instrumentFilter === "options") return false; // options hedges handled separately
        return true;
      })
      .map(etf => {
        const etfPrice = prices[etf.symbol] || etf.price;
        const leverage = parseInt(etf.leverage) || 1;
        const notionalNeeded = hedgeAmount / leverage;
        const shares = Math.ceil(notionalNeeded / etfPrice);
        const cost = shares * etfPrice;

        return {
          ...etf,
          livePrice: etfPrice,
          shares,
          cost,
          coveragePct: longExposure > 0 ? (cost * leverage / longExposure) * 100 : 0,
        };
      })
      .sort((a, b) => {
        const order = { conservative: 0, moderate: 1, aggressive: 2 };
        return order[a.type] - order[b.type];
      });
  }, [hedgeAmount, prices, longExposure, instrumentFilter]);

  /* ── Options hedge suggestions ── */
  const optionsHedges = useMemo(() => {
    if (instrumentFilter === "equity") return [];
    const spyPrice = prices["SPY"] || 550;
    const qqqPrice = prices["QQQ"] || 480;

    return [
      {
        name: "SPY Put Spread",
        description: `Buy SPY $${Math.round(spyPrice * 0.95)} put, Sell SPY $${Math.round(spyPrice * 0.90)} put. 30 DTE.`,
        cost: Math.round(spyPrice * 0.02),
        protection: `Protects ${Math.round(spyPrice * 0.90)}-${Math.round(spyPrice * 0.95)} range (5-10% drop)`,
        type: "moderate" as const,
        maxLoss: "Premium paid",
        maxGain: `$${Math.round(spyPrice * 0.05)} per contract`,
      },
      {
        name: "QQQ Protective Put",
        description: `Buy QQQ $${Math.round(qqqPrice * 0.93)} put. 45 DTE. ATM protection.`,
        cost: Math.round(qqqPrice * 0.035),
        protection: `Full protection below $${Math.round(qqqPrice * 0.93)} (7% cushion)`,
        type: "conservative" as const,
        maxLoss: "Premium paid",
        maxGain: "Unlimited downside protection",
      },
      {
        name: "SPY Collar",
        description: `Buy SPY $${Math.round(spyPrice * 0.95)} put, Sell SPY $${Math.round(spyPrice * 1.05)} call. Zero-cost collar.`,
        cost: 0,
        protection: `Caps upside at +5% but protects downside below -5%. Free.`,
        type: "conservative" as const,
        maxLoss: "Capped upside",
        maxGain: "Free downside protection",
      },
    ];
  }, [prices, instrumentFilter]);

  const coverageLevels = [25, 50, 75, 100];

  return (
    <div className="p-4 lg:p-8 max-w-5xl mx-auto space-y-6 animate-fade-in">
      {/* Header */}
      <header>
        <div className="flex items-center gap-3 mb-1">
          <Shield size={20} className="text-blue-500" />
          <h1 className="font-heading text-2xl font-bold">Hedge Tool</h1>
        </div>
        <p className="text-text-secondary text-sm">
          Protect your long exposure with inverse ETFs or options hedges
        </p>
      </header>

      {/* Portfolio Summary */}
      <div className="grid grid-cols-3 gap-4">
        <div className="bg-bg-card rounded-xl p-4 border border-white/[0.04]">
          <p className="text-[10px] uppercase tracking-wider text-text-tertiary">Long Exposure</p>
          <p className="font-mono text-2xl font-bold text-[#22c55e] mt-1">{fmt$(longExposure)}</p>
          <p className="text-[10px] text-text-tertiary mt-1">{positionDetails.length} positions</p>
        </div>
        <div className="bg-bg-card rounded-xl p-4 border border-white/[0.04]">
          <p className="text-[10px] uppercase tracking-wider text-text-tertiary">Hedge Target</p>
          <p className="font-mono text-2xl font-bold text-[#e05252] mt-1">{fmt$(hedgeAmount)}</p>
          <p className="text-[10px] text-text-tertiary mt-1">{coverage}% of long exposure</p>
        </div>
        <div className="bg-bg-card rounded-xl p-4 border border-white/[0.04]">
          <p className="text-[10px] uppercase tracking-wider text-text-tertiary">Portfolio Beta</p>
          <p className="font-mono text-2xl font-bold mt-1">{calc.portBeta.toFixed(2)}</p>
          <p className="text-[10px] text-text-tertiary mt-1">vs market β 1.00</p>
        </div>
      </div>

      {/* Coverage Slider */}
      <div className="bg-bg-card rounded-xl p-5 border border-white/[0.04]">
        <p className="text-xs text-text-secondary mb-3">Select your coverage level:</p>
        <div className="flex gap-2 mb-4">
          {coverageLevels.map(level => (
            <button key={level} onClick={() => setCoverage(level)}
              className={`flex-1 py-2.5 rounded-lg text-sm font-mono font-bold transition-all ${
                coverage === level
                  ? "bg-[#e05252] text-white"
                  : "bg-bg-elevated text-text-secondary hover:text-white border border-white/[0.04]"
              }`}>
              {level}%
            </button>
          ))}
        </div>
        <div className="h-2 bg-bg-elevated rounded-full overflow-hidden">
          <div className="h-full bg-[#e05252] rounded-full transition-all" style={{ width: `${coverage}%` }} />
        </div>
        <p className="text-[10px] text-text-tertiary mt-2">
          Hedging {fmt$(hedgeAmount)} ({coverage}% of {fmt$(longExposure)} long exposure)
        </p>
      </div>

      {/* Instrument Filter */}
      <div className="flex gap-2">
        {(["all", "equity", "options"] as const).map(f => (
          <button key={f} onClick={() => setInstrumentFilter(f)}
            className={`px-4 py-2 rounded-lg text-xs font-bold uppercase tracking-wider transition-all ${
              instrumentFilter === f
                ? "bg-[#e05252] text-white"
                : "bg-bg-card text-text-secondary border border-white/[0.04] hover:text-white"
            }`}>
            {f === "all" ? "ALL" : f === "equity" ? "EQUITY ONLY" : "OPTIONS ONLY"}
          </button>
        ))}
      </div>

      {/* Position Exposure Bars */}
      <div className="bg-bg-card rounded-xl p-5 border border-white/[0.04]">
        <p className="text-[10px] uppercase tracking-wider text-text-tertiary mb-4">Portfolio Positions</p>
        <div className="space-y-2">
          {positionDetails.map(p => {
            const maxVal = positionDetails[0]?.value || 1;
            const barWidth = (p.value / maxVal) * 100;
            const isProfit = p.pnlPct >= 0;
            return (
              <div key={p.ticker} className="flex items-center gap-3">
                <span className="font-mono text-xs font-bold w-12" style={{ color: tColor(p.ticker) }}>{p.ticker}</span>
                <div className="flex-1 h-5 bg-bg-elevated rounded overflow-hidden relative">
                  <div className={`h-full rounded ${isProfit ? "bg-[#22c55e]" : "bg-[#e05252]"}`}
                    style={{ width: `${barWidth}%`, opacity: 0.7 }} />
                  <span className="absolute right-2 top-0 h-full flex items-center text-[10px] font-mono text-white/70">
                    {fmt$(p.value)} · {fmtPct(p.pnlPct)}
                  </span>
                </div>
                <span className="text-[10px] text-text-tertiary w-8 text-right">{p.pct}%</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Inverse ETF Recommendations */}
      {instrumentFilter !== "options" && (
        <div>
          <p className="text-[10px] uppercase tracking-wider text-text-tertiary mb-3">Inverse ETF Hedges</p>
          <div className="space-y-3">
            {hedgeRecs.map(rec => {
              const tc = TYPE_COLORS[rec.type];
              return (
                <div key={rec.symbol} className={`bg-bg-card rounded-xl p-4 border ${tc.border}`}>
                  <div className="flex items-start justify-between mb-2">
                    <div>
                      <div className="flex items-center gap-2 mb-1">
                        <span className="font-mono text-sm font-bold">{rec.symbol}</span>
                        <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full ${tc.bg} ${tc.text}`}>
                          {rec.leverage} INVERSE ETF
                        </span>
                        {rec.decayWarning && (
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-yellow-500/10 text-yellow-400">DECAY</span>
                        )}
                      </div>
                      <p className="text-[11px] text-text-secondary">{rec.name}</p>
                    </div>
                    <div className="text-right">
                      <p className="font-mono text-sm text-text-secondary">${rec.livePrice.toFixed(2)}</p>
                    </div>
                  </div>

                  <div className="bg-bg-card rounded-lg p-3 mb-2">
                    <p className="text-[#e05252] font-mono text-sm font-bold">
                      Buy {rec.shares} shares @ ${rec.livePrice.toFixed(2)} (-{fmt$(rec.cost)})
                    </p>
                    <p className="text-[10px] text-text-tertiary mt-1">{rec.description}</p>
                  </div>

                  <div className="flex items-center justify-between text-[10px] text-text-tertiary">
                    <span>Tracks: {rec.tracks}</span>
                    <span>Coverage: {rec.coveragePct.toFixed(0)}%</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Options Hedges */}
      {instrumentFilter !== "equity" && optionsHedges.length > 0 && (
        <div>
          <p className="text-[10px] uppercase tracking-wider text-text-tertiary mb-3">Options Hedges</p>
          <div className="space-y-3">
            {optionsHedges.map((oh, i) => {
              const tc = TYPE_COLORS[oh.type];
              return (
                <div key={i} className={`bg-bg-card rounded-xl p-4 border ${tc.border}`}>
                  <div className="flex items-center gap-2 mb-2">
                    <span className="font-heading text-sm font-bold">{oh.name}</span>
                    <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full ${tc.bg} ${tc.text}`}>
                      {oh.type.toUpperCase()}
                    </span>
                  </div>
                  <p className="text-xs text-text-secondary mb-2">{oh.description}</p>
                  <div className="flex gap-4 text-[10px]">
                    <span className="text-[#e05252] font-mono">
                      Cost: {oh.cost === 0 ? "FREE (zero-cost)" : `~$${oh.cost}/contract`}
                    </span>
                    <span className="text-text-secondary">{oh.protection}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Warning */}
      <div className="flex items-start gap-3 p-4 bg-yellow-500/5 rounded-xl border border-yellow-500/10">
        <AlertTriangle size={14} className="text-yellow-400 shrink-0 mt-0.5" />
        <div className="text-xs text-text-secondary leading-relaxed">
          <strong className="text-yellow-400">Leveraged inverse ETFs decay over time.</strong> 3x products (SQQQ, SPXU, SDOW) are designed for daily holding periods only. For hedges lasting more than a few days, prefer 1x products (SH, PSQ) or options strategies (protective puts, collars).
        </div>
      </div>

      {/* Link to Portfolio */}
      <div className="text-center pt-2">
        <Link href="/concentration" className="text-xs text-text-tertiary hover:text-blue-400 transition-colors">
          Back to Portfolio <ChevronRight size={10} className="inline" />
        </Link>
      </div>
    </div>
  );
}
