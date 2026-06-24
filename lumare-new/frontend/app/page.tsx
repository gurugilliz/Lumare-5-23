"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/Card";
import { PriceDisplay } from "@/components/ui/PriceDisplay";
import { usePriceStream } from "@/hooks/usePriceStream";
import {
  apiFetch, formatCurrency, formatNumber, formatVolume,
  type PortfolioSummary, type PriceData,
} from "@/lib/api";
import {
  TrendingUp, TrendingDown, Activity, BarChart3, Shield, Globe, Zap,
  Landmark, Users, Store, Target, Wallet, Bot, Search, Radio,
  AlertTriangle, CheckCircle, XCircle, DollarSign, Percent, ArrowUpRight,
  ArrowDownRight, Minus, RefreshCw, Loader2,
} from "lucide-react";

// ─── Regime config ─────────────────────────────────────────

const REGIME_CONFIG: Record<string, { color: string; bg: string; border: string; desc: string }> = {
  RISK_ON:   { color: "#22c55e", bg: "bg-profit/8",   border: "border-profit/25",  desc: "Full deployment — trend + momentum active" },
  RISK_OFF:  { color: "#e05252", bg: "bg-loss/8",    border: "border-loss/25",    desc: "Defensive posture — reduce exposure" },
  RANGE:     { color: "#3b82f6", bg: "bg-blue-500/8", border: "border-blue-500/25", desc: "Mean-reversion environment — sideways" },
  TREND:     { color: "#06b6d4", bg: "bg-cyan-500/8", border: "border-cyan-500/25", desc: "Strong directional move — trend-follow" },
  EXPANSION: { color: "#f59e0b", bg: "bg-yellow-500/8", border: "border-yellow-500/25", desc: "Breakout conditions — momentum" },
  CHAOTIC:   { color: "#f59e0b", bg: "bg-orange-500/8", border: "border-orange-500/25", desc: "⚠ Extreme uncertainty — NO TRADING" },
};

// ─── Nav pillars ───────────────────────────────────────────

const PILLARS = [
  { name: "Intel",      desc: "7-tab analysis: ICT, Wyckoff, momentum, trend",           icon: BarChart3, href: "/intel",      accent: "#3b82f6" },
  { name: "Macro",      desc: "Regime detection, FOMC calendar, liquidity",               icon: Globe,     href: "/macro",      accent: "#8b5cf6" },
  { name: "Bot",        desc: "Autonomous trading bot with live risk management",         icon: Bot,       href: "/bot",        accent: "#f59e0b" },
  { name: "Risk",       desc: "VaR, stress tests, correlation matrix",                   icon: Shield,    href: "/risk",       accent: "#22c55e" },
  { name: "Portfolio",  desc: "Unified wealth management",                               icon: Wallet,    href: "/portfolio",  accent: "#06b6d4" },
  { name: "Alpha",      desc: "Congressional, insider Form 4, institutional 13F",        icon: Store,     href: "/alpha",      accent: "#ef4444" },
  { name: "Plan",       desc: "Monte Carlo, compound calculator, financial goals",       icon: Target,    href: "/plan",       accent: "#8b5cf6" },
  { name: "Real Estate", desc: "Cap rates, cashflow, appreciation tracking",             icon: Landmark,  href: "/realestate", accent: "#f97316" },
];

// ─── Market Pulse bar ─────────────────────────────────────

function MarketPulse({ prices }: { prices: PriceData[] }) {
  if (prices.length === 0) return null;
  return (
    <div className="w-full overflow-x-auto border-b border-border bg-bg-primary">
      <div className="flex items-center gap-6 px-4 py-2 min-w-max">
        {prices.slice(0, 12).map((p) => (
          <div key={p.symbol} className="flex items-center gap-2 shrink-0">
            <span className="font-mono text-[10px] text-text-secondary">{p.symbol.replace("USDT", "")}</span>
            <span className="font-mono text-[10px] font-bold text-text-primary">
              ${p.price < 10 ? p.price.toFixed(4) : p.price < 1000 ? p.price.toFixed(2) : p.price.toLocaleString(undefined, { maximumFractionDigits: 0 })}
            </span>
            {p.change_24h != null && (
              <span className={`font-mono text-[9px] ${p.change_24h >= 0 ? "text-profit" : "text-loss"}`}>
                {p.change_24h >= 0 ? "+" : ""}{p.change_24h.toFixed(2)}%
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Regime Widget ────────────────────────────────────────

function RegimeWidget({ regime }: { regime: string | null }) {
  const cfg = regime ? REGIME_CONFIG[regime] : null;
  if (!cfg || !regime) {
    return (
      <Card className="flex items-center gap-3 py-3">
        <div className="w-2 h-2 rounded-full bg-text-tertiary" />
        <div>
          <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest">Market Regime</p>
          <p className="font-mono text-sm text-text-tertiary">Detecting market regime...</p>
        </div>
      </Card>
    );
  }

  return (
    <Card className={`flex items-center gap-3 py-3 ${cfg.border} border`} style={{ backgroundColor: cfg.bg.replace("bg-", "") }}>
      <div className="w-2.5 h-2.5 rounded-full animate-pulse shrink-0" style={{ backgroundColor: cfg.color }} />
      <div className="flex-1 min-w-0">
        <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest">Market Regime</p>
        <div className="flex items-center gap-2 mt-0.5">
          <span className="font-mono font-bold text-sm" style={{ color: cfg.color }}>{regime}</span>
          <span className="text-[10px] text-text-secondary truncate">{cfg.desc}</span>
        </div>
      </div>
    </Card>
  );
}

// ─── Bot Status Mini Widget ───────────────────────────────

interface BotMini {
  running: boolean;
  open_positions: number;
  trades_placed: number;
  signals_generated: number;
  mode?: string;
}

function BotStatusWidget({ bot }: { bot: BotMini | null }) {
  const router = useRouter();
  if (!bot) {
    return (
      <Card className="cursor-pointer hover:border-accent-hover transition-colors" onClick={() => router.push("/bot")}>
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-bg-elevated flex items-center justify-center">
            <Bot size={18} className="text-text-tertiary" />
          </div>
          <div>
            <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest">Autonomous Bot</p>
            <p className="text-sm text-text-tertiary">API not connected</p>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <Card className="cursor-pointer hover:border-accent-hover transition-colors" onClick={() => router.push("/bot")}>
      <div className="flex items-center gap-3">
        <div className={`w-9 h-9 rounded-lg flex items-center justify-center ${bot.running ? "bg-profit/10" : "bg-bg-elevated"}`}>
          <Bot size={18} className={bot.running ? "text-profit" : "text-text-tertiary"} />
        </div>
        <div className="flex-1">
          <div className="flex items-center gap-2">
            <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest">Autonomous Bot</p>
            <span className={`text-[8px] font-mono px-1.5 py-0.5 rounded ${bot.running ? "bg-profit/15 text-profit" : "bg-bg-elevated text-text-tertiary"}`}>
              {bot.running ? "RUNNING" : "STOPPED"}
            </span>
          </div>
          <div className="flex items-center gap-3 mt-1">
            <span className="text-[10px] text-text-secondary font-mono">{bot.open_positions} open</span>
            <span className="text-[10px] text-text-tertiary font-mono">{bot.trades_placed} trades</span>
            <span className="text-[10px] text-text-tertiary font-mono">{bot.signals_generated} signals</span>
          </div>
        </div>
        {bot.mode && (
          <span className={`text-[8px] font-mono px-1.5 py-0.5 rounded border ${
            bot.mode === "live" ? "border-loss/30 text-loss" : "border-border text-text-tertiary"
          }`}>
            {bot.mode?.toUpperCase()}
          </span>
        )}
      </div>
    </Card>
  );
}

// ─── Signal Feed ──────────────────────────────────────────

interface BotSignal {
  signal_id?: string;
  symbol: string;
  direction: string;
  confidence?: number;
  timestamp: string;
  acted?: boolean;
  reason?: string;
  entry?: number;
  stop_loss?: number;
  take_profit?: number;
  // Live Intel score fields (used when bot hasn't traded yet)
  score?: number;
  regime?: string;
  eligible?: boolean;
}

function SignalFeed({ signals }: { signals: BotSignal[] }) {
  if (signals.length === 0) {
    return (
      <div className="text-center py-8 text-text-tertiary text-xs">
        <Radio size={20} className="mx-auto mb-2 opacity-30" />
        <p>No signals yet — start the bot to generate real signals</p>
      </div>
    );
  }

  return (
    <div className="space-y-0">
      {signals.slice(0, 6).map((sig, i) => {
        const isLong = sig.direction?.toUpperCase() === "LONG";
        const isShort = sig.direction?.toUpperCase() === "SHORT";
        const score = sig.score ?? Math.round((sig.confidence ?? 0) * 100);
        const timestamp = new Date(sig.timestamp);
        const diff = (Date.now() - timestamp.getTime()) / 1000;
        const timeAgo = diff < 60 ? "just now" : diff < 3600 ? `${Math.floor(diff / 60)}m ago` : `${Math.floor(diff / 3600)}h ago`;

        return (
          <div key={sig.signal_id ?? i} className={`flex items-center gap-3 py-2.5 ${i > 0 ? "border-t border-border" : ""}`}>
            <div className={`w-7 h-7 rounded flex items-center justify-center shrink-0 ${
              isLong ? "bg-profit/10" : isShort ? "bg-loss/10" : "bg-bg-elevated"
            }`}>
              {isLong ? <ArrowUpRight size={14} className="text-profit" /> :
               isShort ? <ArrowDownRight size={14} className="text-loss" /> :
               <Minus size={14} className="text-text-tertiary" />}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-mono text-sm font-bold">{sig.symbol.replace("USDT", "")}</span>
                <span className={`font-mono text-[9px] ${isLong ? "text-profit" : isShort ? "text-loss" : "text-text-tertiary"}`}>
                  {sig.direction?.toUpperCase()}
                </span>
                {sig.acted && <CheckCircle size={10} className="text-profit" />}
              </div>
              {sig.reason && <p className="text-[10px] text-text-tertiary truncate">{sig.reason}</p>}
            </div>
            <div className="text-right shrink-0">
              <p className="font-mono text-sm font-bold" style={{ color: score >= 70 ? "#22c55e" : score >= 55 ? "#f59e0b" : "#e05252" }}>
                {score > 0 ? score : "--"}
              </p>
              <p className="text-[9px] text-text-tertiary font-mono">{timeAgo}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── Activity Feed ────────────────────────────────────────

interface ActivityEntry {
  type: string;
  message: string;
  timestamp: string;
}

function ActivityFeed({ activities }: { activities: ActivityEntry[] }) {
  if (activities.length === 0) {
    return (
      <div className="text-center py-8 text-text-tertiary text-xs">
        <Activity size={20} className="mx-auto mb-2 opacity-30" />
        <p className="font-semibold text-text-secondary">No activity yet</p>
        <p className="mt-1 text-text-tertiary">Start the bot to see live trade events here</p>
      </div>
    );
  }

  const getIcon = (type: string) => {
    switch (type) {
      case "trade": return { icon: CheckCircle, color: "text-profit" };
      case "signal": return { icon: Radio, color: "text-warning" };
      case "close": return { icon: XCircle, color: "text-loss" };
      case "alert": return { icon: AlertTriangle, color: "text-warning" };
      case "bot": return { icon: Bot, color: "text-purple-400" };
      default: return { icon: Activity, color: "text-text-secondary" };
    }
  };

  return (
    <div className="space-y-0">
      {activities.slice(0, 8).map((entry, i) => {
        const { icon: Icon, color } = getIcon(entry.type);
        const diff = (Date.now() - new Date(entry.timestamp).getTime()) / 1000;
        const timeAgo = diff < 60 ? "just now" : diff < 3600 ? `${Math.floor(diff / 60)}m ago` : `${Math.floor(diff / 3600)}h ago`;

        return (
          <div key={i} className={`flex items-center gap-3 py-2.5 ${i > 0 ? "border-t border-border" : ""}`}>
            <Icon size={14} className={`${color} shrink-0`} />
            <p className="flex-1 text-xs text-text-secondary truncate">{entry.message}</p>
            <span className="text-[9px] text-text-tertiary font-mono whitespace-nowrap">{timeAgo}</span>
          </div>
        );
      })}
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────

export default function DashboardPage() {
  const router = useRouter();
  const { prices, connected } = usePriceStream();
  const [portfolio, setPortfolio] = useState<PortfolioSummary | null>(null);
  const [apiStatus, setApiStatus] = useState<"connected" | "disconnected">("disconnected");
  const [regime, setRegime] = useState<string | null>(null);
  const [botStatus, setBotStatus] = useState<BotMini | null>(null);
  const [signals, setSignals] = useState<BotSignal[]>([]);
  const [activities, setActivities] = useState<ActivityEntry[]>([]);
  const [allPrices, setAllPrices] = useState<PriceData[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchAll = useCallback(async () => {
    const [portfolioData, healthData, regimeData, botData, signalData, activityData, pricesData] = await Promise.all([
      apiFetch<PortfolioSummary>("/api/portfolio/summary"),
      apiFetch<{ status: string }>("/api/health"),
      apiFetch<{ regime: string }>("/api/scoring/regime?symbol=SPY"),
      apiFetch<BotMini>("/api/bot/status"),
      apiFetch<{ signals: BotSignal[] }>("/api/bot/signals"),
      apiFetch<{ activities: ActivityEntry[] }>("/api/bot/activity"),
      apiFetch<{ prices: PriceData[] }>("/api/markets/prices"),
    ]);

    if (portfolioData) setPortfolio(portfolioData);
    setApiStatus(healthData ? "connected" : "disconnected");
    if (regimeData?.regime) setRegime(regimeData.regime);
    if (botData) setBotStatus(botData);

    // If bot has no signals yet, populate signal feed with live Intel scores for top symbols
    if (signalData?.signals && signalData.signals.length > 0) {
      setSignals(signalData.signals);
    } else {
      // Fetch live signal scores from Intel engine for display even without bot running
      const topSymbols = ["SPY", "QQQ", "NVDA", "AAPL", "BTCUSDT"];
      const liveScores = await Promise.all(
        topSymbols.map(sym =>
          apiFetch<{ signal: BotSignal | null }>(`/api/scoring/compute/${sym}?direction=long`)
        )
      );
      const syntheticSignals: BotSignal[] = liveScores
        .flatMap((d, i) => {
          if (!d?.signal) return [];
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const sig = d.signal as any;
          return [{
            symbol: topSymbols[i],
            score: Number(sig.composite_score ?? 0),
            direction: String(sig.direction ?? "LONG"),
            regime: String(sig.regime ?? "UNKNOWN"),
            timestamp: new Date().toISOString(),
            eligible: Boolean(sig.trade_eligible ?? false),
            confidence: Number(sig.confidence ?? 0),
          }];
        });
      if (syntheticSignals.length > 0) setSignals(syntheticSignals);
    }
    if (activityData?.activities) setActivities(activityData.activities);
    if (pricesData?.prices) setAllPrices(pricesData.prices);
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchAll();
    const t = setInterval(fetchAll, 10_000);
    return () => clearInterval(t);
  }, [fetchAll]);

  const isLive = connected || apiStatus === "connected";
  const displayPrices = prices.length > 0 ? prices : allPrices;

  const totalPnl = portfolio?.total_pnl ?? null;
  const pnlPositive = totalPnl != null && totalPnl >= 0;

  return (
    <div className="flex flex-col animate-fade-in">
      {/* Market Pulse bar */}
      <MarketPulse prices={displayPrices} />

      <div className="p-4 lg:p-8 space-y-6 max-w-7xl mx-auto w-full">
        {/* Header */}
        <header className="flex items-center justify-between">
          <div>
            <h1 className="font-heading text-2xl lg:text-3xl font-bold tracking-tight">Dashboard</h1>
            <p className="text-text-secondary text-sm mt-1">Capital Intelligence Overview</p>
          </div>
          <div className="flex items-center gap-3">
            {connected && (
              <span className="text-[9px] text-profit font-mono bg-profit/10 px-2 py-0.5 rounded border border-profit/20">
                WS LIVE
              </span>
            )}
            <button onClick={fetchAll} className="flex items-center gap-1.5 text-text-tertiary hover:text-text-primary transition-colors p-1">
              {loading ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            </button>
            <div className="flex items-center gap-1.5">
              <span className={`w-2 h-2 rounded-full ${isLive ? "bg-profit pulse-live" : "bg-text-tertiary"}`} />
              <span className="text-xs text-text-tertiary font-mono">{isLive ? "LIVE" : "OFFLINE"}</span>
            </div>
          </div>
        </header>

        {/* Regime + Bot status */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <RegimeWidget regime={regime} />
          <BotStatusWidget bot={botStatus} />
        </div>

        {/* Portfolio KPIs */}
        <section>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Card className={pnlPositive ? "border-profit/25" : totalPnl != null ? "border-loss/25" : ""}>
              <p className="text-text-secondary text-xs uppercase tracking-wider mb-1">Portfolio Equity</p>
              <p className="font-heading text-2xl font-bold font-mono">
                {portfolio?.total_equity != null ? formatCurrency(portfolio.total_equity) : "--"}
              </p>
              {portfolio?.drawdown_pct != null && portfolio.drawdown_pct !== 0 && (
                <p className="text-[10px] text-loss font-mono mt-1">
                  DD: {(portfolio.drawdown_pct * 100).toFixed(1)}%
                </p>
              )}
            </Card>
            <Card>
              <p className="text-text-secondary text-xs uppercase tracking-wider mb-1">Total P&L</p>
              {totalPnl != null ? (
                <PriceDisplay value={totalPnl} format="currency" className="text-2xl font-heading font-bold" />
              ) : (
                <p className="font-heading text-2xl font-bold text-text-tertiary">--</p>
              )}
            </Card>
            <Card>
              <p className="text-text-secondary text-xs uppercase tracking-wider mb-1">Open Positions</p>
              <p className="font-heading text-2xl font-bold font-mono">
                {portfolio?.open_positions ?? botStatus?.open_positions ?? "--"}
              </p>
            </Card>
            <Card>
              <p className="text-text-secondary text-xs uppercase tracking-wider mb-1">Portfolio Heat</p>
              <p className={`font-heading text-2xl font-bold font-mono ${
                (portfolio?.portfolio_heat ?? 0) > 0.15 ? "text-loss" : (portfolio?.portfolio_heat ?? 0) > 0.08 ? "text-warning" : "text-text-primary"
              }`}>
                {portfolio?.portfolio_heat != null ? `${(portfolio.portfolio_heat * 100).toFixed(1)}%` : "--"}
              </p>
            </Card>
          </div>
        </section>

        {/* Live Markets */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-heading text-base font-semibold">Markets</h2>
            {connected && (
              <span className="text-[9px] text-text-tertiary font-mono flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-profit animate-pulse" /> Streaming
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {displayPrices.length > 0 ? (
              displayPrices.slice(0, 6).map((p) => (
                <Card
                  key={p.symbol}
                  className="cursor-pointer hover:border-accent-hover transition-all group py-3"
                  onClick={() => router.push(`/intel?symbol=${p.symbol}`)}
                >
                  <p className="font-mono text-[10px] text-text-secondary group-hover:text-text-primary transition-colors">
                    {p.symbol.replace("USDT", "")}
                  </p>
                  <p className="font-mono text-sm font-bold mt-1">
                    {p.price < 10 ? `$${p.price.toFixed(4)}` : p.price < 1000 ? `$${p.price.toFixed(2)}` : `$${p.price.toLocaleString(undefined, { maximumFractionDigits: 0 })}`}
                  </p>
                  {p.change_24h != null && (
                    <div className={`flex items-center gap-0.5 mt-1 ${p.change_24h >= 0 ? "text-profit" : "text-loss"}`}>
                      {p.change_24h >= 0 ? <ArrowUpRight size={10} /> : <ArrowDownRight size={10} />}
                      <span className="font-mono text-[10px]">{Math.abs(p.change_24h).toFixed(2)}%</span>
                    </div>
                  )}
                </Card>
              ))
            ) : (
              <Card className="col-span-full">
                <div className="text-center py-6 text-text-tertiary text-xs">
                  <Activity size={20} className="mx-auto mb-2 opacity-30" />
                  <p>Loading market data...</p>
                </div>
              </Card>
            )}
          </div>
        </section>

        {/* Signals + Activity */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section>
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-heading text-base font-semibold">Signal Feed</h2>
              <button onClick={() => router.push("/intel")} className="text-[10px] text-text-tertiary hover:text-text-primary transition-colors">
                View Intel →
              </button>
            </div>
            <Card>
              <SignalFeed signals={signals} />
            </Card>
          </section>

          <section>
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-heading text-base font-semibold">Live Activity</h2>
              <button onClick={() => router.push("/bot")} className="text-[10px] text-text-tertiary hover:text-text-primary transition-colors">
                View Bot →
              </button>
            </div>
            <Card>
              <ActivityFeed activities={activities} />
            </Card>
          </section>
        </div>

        {/* Platform pillars */}
        <section>
          <h2 className="font-heading text-base font-semibold mb-3">Platform</h2>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
            {PILLARS.map((pillar) => {
              const Icon = pillar.icon;
              return (
                <a key={pillar.name} href={pillar.href} className="group">
                  <div className="flex flex-col items-center gap-2 p-3 rounded-card border border-border hover:border-accent-hover bg-bg-card hover:bg-bg-elevated transition-all h-full text-center">
                    <div className="w-9 h-9 rounded-lg flex items-center justify-center" style={{ backgroundColor: `${pillar.accent}15` }}>
                      <Icon size={17} style={{ color: pillar.accent }} />
                    </div>
                    <p className="font-heading font-semibold text-xs">{pillar.name}</p>
                  </div>
                </a>
              );
            })}
          </div>
        </section>

        <footer className="text-center text-text-tertiary text-[10px] py-6 border-t border-border">
          Lumare Capital Intelligence Platform · Paper trading · All signals educational only
        </footer>
      </div>
    </div>
  );
}
