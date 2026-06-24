"use client";

/**
 * Flow — Options & Market Flow Intelligence
 *
 * Data sources:
 * - Options recommendations: /api/options/recommendations (rule-based, no external key)
 * - Float analysis: /api/float/summary + /api/float/squeeze-candidates
 * - Congressional trades: /api/alpha/congressional (Quiver Quant key needed)
 * - Insider Form 4: /api/alpha/insider (Quiver Quant key needed)
 * - Dark pool / options flow sweep: Unusual Whales key needed — honest empty state shown
 *
 * IMPORTANT: This page shows NO fabricated data. Every number comes from a real
 * computation or a real API call. When data is unavailable, an honest empty state
 * is shown with setup instructions.
 */

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/Card";
import { apiFetch } from "@/lib/api";
import { EmailCapture } from "@/components/flow/EmailCapture";
import {
  Layers, TrendingUp, TrendingDown, Activity, RefreshCw, Loader2,
  AlertTriangle, ExternalLink, Database, Zap, Target, BarChart3,
  Building2, UserCheck, ArrowUpRight, ArrowDownRight, Key, Share2, Check,
} from "lucide-react";

// ─── Types ────────────────────────────────────────────────

interface OptionsRec {
  symbol: string;
  option_type: "CALL" | "PUT";
  strike: number;
  expiry: string;
  composite_score: number;
  rationale: string;
  current_price?: number;
  iv?: number;
  delta?: number;
}

interface FloatProfile {
  symbol: string;
  float_shares: number | null;
  float_category: string | null;
  short_pct_of_float: number | null;
  squeeze_potential: number | null;
  days_to_cover?: number | null;
}

interface CongressTrade {
  politician: string | null;
  ticker: string | null;
  type: string | null;
  date: string | null;
  amount_range: string | null;
}

interface InsiderTrade {
  insider: string | null;
  ticker: string | null;
  transaction_type: string | null;
  shares: number | null;
  price: number | null;
  date: string | null;
  title: string | null;
}

interface SetupStatus {
  api_keys: Record<string, boolean>;
}

// ─── Premium Feature Gate ─────────────────────────────────

function PremiumFeatureCard({ title, desc, provider, docsUrl }: { title: string; desc: string; provider: string; docsUrl?: string }) {
  const pricing: Record<string, string> = {
    "Unusual Whales": "$25/month — unusualwhales.com",
    "Quiver Quant": "$25/month — quiverquantitative.com",
  };
  return (
    <Card className="border border-border/40 bg-bg-secondary/50">
      <div className="flex items-start gap-4 py-3">
        <div className="w-10 h-10 rounded-xl bg-bg-elevated flex items-center justify-center shrink-0 border border-border">
          <Key size={18} className="text-warning" />
        </div>
        <div className="flex-1">
          <div className="flex items-center gap-2 mb-1">
            <h3 className="font-heading font-semibold text-sm text-text-primary">{title}</h3>
            <span className="text-[9px] font-mono px-2 py-0.5 rounded-full bg-warning/10 text-warning border border-warning/20">
              {provider}
            </span>
          </div>
          <p className="text-xs text-text-secondary leading-relaxed">{desc}</p>
          <div className="flex items-center gap-3 mt-3">
            <span className="text-[10px] font-mono text-text-tertiary">
              🔑 {pricing[provider] ?? "API key required"}
            </span>
            <span className="text-[10px] text-text-tertiary">
              Add key to Railway env vars as <code className="font-mono bg-bg-elevated px-1 rounded">
                {provider === "Unusual Whales" ? "UNUSUAL_WHALES_API_KEY" : "QUIVERQUANT_API_KEY"}
              </code>
            </span>
          </div>
        </div>
      </div>
    </Card>
  );
}

// ─── Options Recommendations ──────────────────────────────

function ShareButton({ rec }: { rec: OptionsRec }) {
  const [copied, setCopied] = useState(false);

  const share = useCallback(async () => {
    const params = new URLSearchParams({
      symbol: rec.symbol,
      type: rec.option_type,
      strike: String(rec.strike),
      expiry: rec.expiry,
      score: String(Math.round(rec.composite_score)),
    });
    const url = `${window.location.origin}/flow/share?${params.toString()}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      window.open(url, "_blank");
    }
  }, [rec]);

  return (
    <button
      onClick={share}
      title="Copy shareable card link"
      className="p-1 rounded text-text-tertiary hover:text-text-primary hover:bg-bg-elevated transition-colors shrink-0"
    >
      {copied ? <Check size={12} className="text-profit" /> : <Share2 size={12} />}
    </button>
  );
}

function OptionsFlow({ recs }: { recs: OptionsRec[] }) {
  if (recs.length === 0) {
    return (
      <div className="text-center py-8 text-text-tertiary text-xs">
        <Layers size={20} className="mx-auto mb-2 opacity-30" />
        <p className="font-semibold text-text-secondary">No options plays computed yet</p>
        <p className="mt-1 text-text-tertiary">Connect Polygon key for live options chain data, or visit the <a href="/options" className="text-info hover:underline">Options tab</a> for full analysis</p>
        <p className="font-mono text-[10px] mt-1">Options data requires a Polygon key — contact support</p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {recs.map((rec, i) => {
        const isCall = rec.option_type === "CALL";
        return (
          <div key={i} className={`flex items-start gap-3 p-3 rounded-lg border transition-all ${
            isCall ? "border-profit/20 bg-profit/5" : "border-loss/20 bg-loss/5"
          }`}>
            <div className={`w-8 h-8 rounded flex items-center justify-center shrink-0 font-mono text-xs font-bold ${
              isCall ? "bg-profit/15 text-profit" : "bg-loss/15 text-loss"
            }`}>
              {isCall ? "C" : "P"}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between">
                <span className="font-mono font-bold text-sm">{rec.symbol}</span>
                <div className="flex items-center gap-2">
                  <span className={`text-[9px] font-mono font-bold ${isCall ? "text-profit" : "text-loss"}`}>
                    {isCall ? "CALL" : "PUT"}
                  </span>
                  <span className="font-mono text-xs" style={{ color: rec.composite_score >= 70 ? "#22c55e" : rec.composite_score >= 55 ? "#f59e0b" : "#888" }}>
                    {rec.composite_score.toFixed(0)}
                  </span>
                  <ShareButton rec={rec} />
                </div>
              </div>
              <div className="flex items-center gap-3 mt-0.5">
                <span className="text-[10px] font-mono text-text-secondary">Strike: {rec.strike}</span>
                <span className="text-[10px] font-mono text-text-secondary">Exp: {rec.expiry}</span>
                {rec.iv && <span className="text-[10px] font-mono text-text-tertiary">IV: {(rec.iv * 100).toFixed(0)}%</span>}
              </div>
              {rec.rationale && (
                <p className="text-[10px] text-text-tertiary mt-1 leading-relaxed">{rec.rationale}</p>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── Float / Squeeze Candidates ───────────────────────────

function FloatTable({ floats }: { floats: FloatProfile[] }) {
  if (floats.length === 0) {
    return (
      <div className="text-center py-8 text-text-tertiary text-xs">
        <Database size={20} className="mx-auto mb-2 opacity-30" />
        <p>No float data available — connect Polygon API key</p>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-text-tertiary border-b border-border">
            <th className="text-left py-2 pr-4 font-mono uppercase text-[9px]">Symbol</th>
            <th className="text-right py-2 pr-4 font-mono uppercase text-[9px]">Float</th>
            <th className="text-right py-2 pr-4 font-mono uppercase text-[9px]">Short %</th>
            <th className="text-right py-2 pr-4 font-mono uppercase text-[9px]">D2C</th>
            <th className="text-right py-2 font-mono uppercase text-[9px]">Squeeze</th>
          </tr>
        </thead>
        <tbody>
          {floats.slice(0, 10).map((f) => {
            const squeezeColor = (f.squeeze_potential ?? 0) >= 70 ? "text-profit" : (f.squeeze_potential ?? 0) >= 45 ? "text-warning" : "text-text-secondary";
            const shortPct = f.short_pct_of_float ?? 0;

            return (
              <tr key={f.symbol} className="border-b border-border hover:bg-bg-elevated transition-colors">
                <td className="py-2.5 pr-4 font-mono font-bold text-text-primary">{f.symbol}</td>
                <td className="py-2.5 pr-4 text-right font-mono text-text-secondary">
                  {f.float_shares != null ?
                    f.float_shares >= 1e9 ? `${(f.float_shares / 1e9).toFixed(1)}B` :
                    f.float_shares >= 1e6 ? `${(f.float_shares / 1e6).toFixed(1)}M` :
                    f.float_shares.toLocaleString()
                    : "--"}
                </td>
                <td className={`py-2.5 pr-4 text-right font-mono ${shortPct >= 20 ? "text-loss" : shortPct >= 10 ? "text-warning" : "text-text-secondary"}`}>
                  {f.short_pct_of_float != null ? `${f.short_pct_of_float.toFixed(1)}%` : "--"}
                </td>
                <td className="py-2.5 pr-4 text-right font-mono text-text-secondary">
                  {f.days_to_cover != null ? `${f.days_to_cover.toFixed(1)}d` : "--"}
                </td>
                <td className={`py-2.5 text-right font-mono font-bold ${squeezeColor}`}>
                  {f.squeeze_potential != null ? f.squeeze_potential.toFixed(0) : "--"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ─── Congressional Feed ───────────────────────────────────

function CongressFeed({ trades, loading }: { trades: CongressTrade[]; loading: boolean }) {
  if (loading) return <div className="py-6 flex items-center justify-center"><Loader2 size={16} className="animate-spin text-text-tertiary" /></div>;

  if (trades.length === 0) {
    return (
      <div className="text-center py-6">
        <Building2 size={18} className="mx-auto mb-2 text-text-tertiary opacity-40" />
        <p className="text-xs text-text-tertiary">No congressional data available</p>
        <p className="text-[9px] font-mono text-text-tertiary mt-1">Requires QUIVERQUANT_API_KEY — see docs/SETUP_GUIDE.md</p>
      </div>
    );
  }

  return (
    <div className="space-y-0">
      {trades.slice(0, 8).map((t, i) => {
        const isBuy = t.type?.toLowerCase().includes("purchase") || t.type?.toLowerCase().includes("buy");
        return (
          <div key={i} className={`flex items-center gap-3 py-2.5 ${i > 0 ? "border-t border-border" : ""}`}>
            <div className={`w-2.5 h-2.5 rounded-full shrink-0 ${isBuy ? "bg-profit" : "bg-loss"}`} />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs font-bold">{t.ticker ?? "?"}</span>
                <span className={`text-[9px] font-mono ${isBuy ? "text-profit" : "text-loss"}`}>
                  {t.type ?? "Trade"}
                </span>
              </div>
              <p className="text-[10px] text-text-tertiary truncate">{t.politician ?? "Unknown"}</p>
            </div>
            <div className="text-right shrink-0">
              <p className="text-[10px] font-mono text-text-secondary">{t.amount_range ?? "--"}</p>
              <p className="text-[9px] text-text-tertiary font-mono">{t.date ?? "--"}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── Insider Feed ─────────────────────────────────────────

function InsiderFeed({ trades, loading }: { trades: InsiderTrade[]; loading: boolean }) {
  if (loading) return <div className="py-6 flex items-center justify-center"><Loader2 size={16} className="animate-spin text-text-tertiary" /></div>;

  if (trades.length === 0) {
    return (
      <div className="text-center py-6">
        <UserCheck size={18} className="mx-auto mb-2 text-text-tertiary opacity-40" />
        <p className="text-xs text-text-tertiary">No insider transaction data available</p>
        <p className="text-[9px] font-mono text-text-tertiary mt-1">Requires QUIVERQUANT_API_KEY — see docs/SETUP_GUIDE.md</p>
      </div>
    );
  }

  return (
    <div className="space-y-0">
      {trades.slice(0, 8).map((t, i) => {
        const isBuy = t.transaction_type?.toLowerCase().includes("purchase") || t.transaction_type?.toLowerCase().includes("buy");
        const value = (t.shares ?? 0) * (t.price ?? 0);
        return (
          <div key={i} className={`flex items-center gap-3 py-2.5 ${i > 0 ? "border-t border-border" : ""}`}>
            <div className={`w-2.5 h-2.5 rounded-full shrink-0 ${isBuy ? "bg-profit" : "bg-text-tertiary"}`} />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs font-bold">{t.ticker ?? "?"}</span>
                <span className={`text-[9px] font-mono ${isBuy ? "text-profit" : "text-text-tertiary"}`}>
                  {t.transaction_type ?? "Trade"}
                </span>
              </div>
              <p className="text-[10px] text-text-tertiary truncate">{t.insider ?? "Unknown"} · {t.title ?? ""}</p>
            </div>
            <div className="text-right shrink-0">
              {value > 0 && (
                <p className="text-[10px] font-mono text-text-secondary">
                  {value >= 1e6 ? `$${(value / 1e6).toFixed(1)}M` : value >= 1e3 ? `$${(value / 1e3).toFixed(0)}K` : `$${value.toFixed(0)}`}
                </p>
              )}
              <p className="text-[9px] text-text-tertiary font-mono">{t.date ?? "--"}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────

export default function FlowPage() {
  const router = useRouter();
  const [optionsRecs, setOptionsRecs] = useState<OptionsRec[]>([]);
  const [floats, setFloats] = useState<FloatProfile[]>([]);
  const [congressional, setCongressional] = useState<CongressTrade[]>([]);
  const [insider, setInsider] = useState<InsiderTrade[]>([]);
  const [setupStatus, setSetupStatus] = useState<SetupStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingCongress, setLoadingCongress] = useState(true);
  const [loadingInsider, setLoadingInsider] = useState(true);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    setLoadingCongress(true);
    setLoadingInsider(true);

    const [optsData, floatData, statusData] = await Promise.all([
      apiFetch<{ recommendations: OptionsRec[] }>("/api/options/recommendations"),
      apiFetch<{ profiles: FloatProfile[]; floats?: FloatProfile[] }>("/api/float/summary?symbols=SPY,QQQ,AAPL,NVDA,TSLA,MSFT,AMD,META,AMZN,GOOGL"),
      apiFetch<SetupStatus>("/api/setup/status"),
    ]);

    if (optsData?.recommendations) setOptionsRecs(optsData.recommendations);
    if (floatData?.profiles) setFloats(floatData.profiles);
    else if (floatData?.floats) setFloats(floatData.floats);
    if (statusData) setSetupStatus(statusData);
    setLoading(false);
    setLastUpdate(new Date());

    // Congressional + insider in parallel
    const [congData, insiderData] = await Promise.all([
      apiFetch<{ trades: CongressTrade[] }>("/api/alpha/congressional"),
      apiFetch<{ transactions: InsiderTrade[] }>("/api/alpha/insider"),
    ]);
    if (congData?.trades) setCongressional(congData.trades);
    if (insiderData?.transactions) setInsider(insiderData.transactions);
    setLoadingCongress(false);
    setLoadingInsider(false);
  }, []);

  useEffect(() => {
    fetchAll();
    const t = setInterval(fetchAll, 60_000);
    return () => clearInterval(t);
  }, [fetchAll]);

  const hasUnusualWhales = setupStatus?.api_keys?.unusual_whales ?? false;
  const hasQuiverQuant = setupStatus?.api_keys?.quiver_quant ?? false;

  return (
    <div className="p-4 lg:p-8 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <header className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-3 mb-1">
            <Layers size={20} className="text-blue-500" />
            <h1 className="font-heading text-2xl font-bold">Flow</h1>
          </div>
          <p className="text-text-secondary text-sm">
            Options flow, float analysis, congressional trades, insider Form 4
          </p>
        </div>
        <div className="flex items-center gap-2">
          {lastUpdate && (
            <span className="text-[9px] font-mono text-text-tertiary hidden lg:block">
              Updated {lastUpdate.toLocaleTimeString()}
            </span>
          )}
          <button onClick={fetchAll} className="p-2 rounded-lg hover:bg-bg-elevated transition-colors text-text-tertiary">
            {loading ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
          </button>
        </div>
      </header>

      {/* Data source badges */}
      <div className="flex flex-wrap gap-2">
        {[
          { label: "Options", active: true, source: "Rule-based" },
          { label: "Float", active: true, source: "Polygon" },
          { label: "Congressional", active: hasQuiverQuant, source: "Quiver Quant" },
          { label: "Insider", active: hasQuiverQuant, source: "Quiver Quant" },
          { label: "Dark Pool", active: hasUnusualWhales, source: "Unusual Whales" },
        ].map((s) => (
          <div
            key={s.label}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[9px] font-mono ${
              s.active ? "border-profit/25 text-profit bg-profit/5" : "border-border text-text-tertiary"
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${s.active ? "bg-profit" : "bg-text-tertiary"}`} />
            {s.label}
            <span className={s.active ? "text-profit/60" : "text-text-tertiary/50"}>· {s.source}</span>
          </div>
        ))}
      </div>

      {/* Main grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Options Flow */}
        <div className="lg:col-span-2">
          <h2 className="font-heading text-base font-semibold mb-3 flex items-center gap-2">
            <Layers size={15} className="text-blue-400" />
            Options Intelligence
          </h2>
          <Card>
            <OptionsFlow recs={optionsRecs} />
          </Card>

          {/* Dark Pool — premium gate */}
          {!hasUnusualWhales && (
            <div className="mt-4">
              <h2 className="font-heading text-base font-semibold mb-3 flex items-center gap-2">
                <Database size={15} className="text-text-tertiary" />
                Dark Pool & Sweep Detection
              </h2>
              <PremiumFeatureCard
                title="Real-Time Options Sweep & Dark Pool Prints"
                desc="Detect unusual options sweeps, dark pool block trades, and large-notional prints as they happen. Filter by size, expiry, and sentiment."
                provider="Unusual Whales"
              />
            </div>
          )}
        </div>

        {/* Float / Squeeze */}
        <div>
          <h2 className="font-heading text-base font-semibold mb-3 flex items-center gap-2">
            <Target size={15} className="text-orange-400" />
            Float & Squeeze Watch
          </h2>
          <Card>
            <FloatTable floats={floats} />
          </Card>
        </div>
      </div>

      {/* Congressional + Insider */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div>
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-heading text-base font-semibold flex items-center gap-2">
              <Building2 size={15} className="text-purple-400" />
              Congressional Trades
            </h2>
            <button onClick={() => router.push("/alpha")} className="text-[10px] text-text-tertiary hover:text-text-primary transition-colors">
              Full view →
            </button>
          </div>
          <Card>
            <CongressFeed trades={congressional} loading={loadingCongress} />
          </Card>
        </div>

        <div>
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-heading text-base font-semibold flex items-center gap-2">
              <UserCheck size={15} className="text-cyan-400" />
              Insider Form 4
            </h2>
            <button onClick={() => router.push("/alpha")} className="text-[10px] text-text-tertiary hover:text-text-primary transition-colors">
              Full view →
            </button>
          </div>
          <Card>
            <InsiderFeed trades={insider} loading={loadingInsider} />
          </Card>
        </div>
      </div>

      <EmailCapture />

      {/* Educational disclaimer */}
      <div className="bg-bg-elevated border border-border rounded-lg p-3">
        <p className="text-[9px] text-text-tertiary font-mono text-center">
          EDUCATIONAL TOOL — All flow data is for informational purposes only.
          Congressional disclosures are public filings (STOCK Act) · Insider Form 4 filings are public SEC disclosures.
          Not financial advice. Past flow patterns do not predict future returns.
        </p>
      </div>
    </div>
  );
}
