"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { Card } from "@/components/ui/Card";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { apiFetch } from "@/lib/api";
import { tColor, DEFAULT_POS, DEFAULT_CATS, type Category } from "@/lib/concentration";
import {
  Globe, RefreshCw, Loader2, ArrowRight, Calendar, TrendingUp, TrendingDown,
  AlertTriangle, Send, Plus, Trash2, Brain, Activity, MessageSquare,
} from "lucide-react";

// ─── Types ───────────────────────────────────────────────
interface RSIData {
  timeframe: string;
  current_rsi: number;
  rsi_min: number;
  rsi_max: number;
  rsi_mean: number;
  percentile: number;
  bars_analyzed: number;
  time_since_similar: string;
  alert: string | null;
  zone: string;
}

interface Take {
  id: string;
  author: string;
  content: string;
  tickers: string[];
  sentiment: string;
  confidence: number;
  summary: string;
  timeframe?: string;
  ai_analyzed: boolean;
  timestamp: number;
}

interface MacroSnapshot {
  regime: string | null;
}

// ─── Calendar Events (compact) ───────────────────────────
const UPCOMING_EVENTS = [
  { date: "2026-04-04", event: "NFP Report", impact: "HIGH" },
  { date: "2026-04-10", event: "CPI Release", impact: "HIGH" },
  { date: "2026-04-25", event: "PCE Inflation", impact: "MEDIUM" },
  { date: "2026-05-01", event: "NFP Report", impact: "HIGH" },
  { date: "2026-05-07", event: "FOMC Decision", impact: "HIGH" },
  { date: "2026-05-13", event: "CPI Release", impact: "HIGH" },
].filter(e => new Date(e.date + "T00:00:00") >= new Date());

function daysUntil(d: string) {
  return Math.ceil((new Date(d + "T00:00:00").getTime() - Date.now()) / 86400000);
}

function formatDate(d: string) {
  return new Date(d + "T00:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

// ─── Page ────────────────────────────────────────────────
export default function MacroPage() {
  const [regime, setRegime] = useState<string | null>(null);
  const [rsiData, setRsiData] = useState<Record<string, Record<string, RSIData>>>({});
  const [rsiAlerts, setRsiAlerts] = useState<string[]>([]);
  const [rsiLoading, setRsiLoading] = useState(false);
  const [takes, setTakes] = useLocalStorage<Take[]>("lumare:takes", []);
  const [newAuthor, setNewAuthor] = useState("");
  const [newContent, setNewContent] = useState("");
  const [newTickers, setNewTickers] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [activeTab, setActiveTab] = useState<"sentiment" | "rsi" | "calendar">("sentiment");
  const [loading, setLoading] = useState(false);

  const [positions] = useLocalStorage<Record<string, number>>("lumare:concentration:positions", DEFAULT_POS);
  const [categories] = useLocalStorage<Category[]>("lumare:concentration:categories", DEFAULT_CATS);
  const portfolioTickers = [...new Set(categories.flatMap(c => c.tickers))].filter(t => (positions[t] || 0) > 0);

  // Fetch regime
  useEffect(() => {
    setLoading(true);
    apiFetch<MacroSnapshot>("/api/macro/snapshot").then(d => {
      if (d?.regime) setRegime(d.regime);
      setLoading(false);
    });
  }, []);

  // RSI scan across portfolio
  const runRSIScan = useCallback(async () => {
    setRsiLoading(true);
    const tickers = portfolioTickers.slice(0, 10); // Top 10 by weight
    const allAlerts: string[] = [];
    const allData: Record<string, Record<string, RSIData>> = {};

    for (const ticker of tickers) {
      const res = await apiFetch<{ symbol: string; timeframes: Record<string, RSIData>; alerts: string[] }>(
        `/api/rsi/historical/${ticker}?timeframes=1d,1wk,1mo`
      );
      if (res) {
        allData[ticker] = res.timeframes;
        allAlerts.push(...res.alerts);
      }
    }
    setRsiData(allData);
    setRsiAlerts(allAlerts);
    setRsiLoading(false);
  }, [portfolioTickers]);

  // Submit a take for analysis
  const submitTake = useCallback(async () => {
    if (!newContent.trim()) return;
    setAnalyzing(true);

    const res = await apiFetch<Take>("/api/takes/analyze", {
      method: "POST",
      body: JSON.stringify({
        author: newAuthor.trim() || "Anonymous",
        content: newContent.trim(),
        tickers: newTickers.split(",").map(t => t.trim().toUpperCase()).filter(Boolean),
      }),
    });

    if (res) {
      setTakes(prev => [{ ...res, id: Date.now().toString(), timestamp: Date.now() }, ...prev].slice(0, 50));
    }
    setNewAuthor(""); setNewContent(""); setNewTickers("");
    setAnalyzing(false);
  }, [newAuthor, newContent, newTickers, setTakes]);

  const deleteTake = (id: string) => setTakes(prev => prev.filter(t => t.id !== id));

  // Aggregate sentiment
  const recentTakes = takes.filter(t => Date.now() - t.timestamp < 7 * 86400000);
  const bullCount = recentTakes.filter(t => t.sentiment === "bullish").length;
  const bearCount = recentTakes.filter(t => t.sentiment === "bearish").length;
  const totalSentiment = recentTakes.length > 0
    ? bullCount > bearCount ? "Bullish" : bearCount > bullCount ? "Bearish" : "Mixed"
    : "No data";

  const REGIMES: Record<string, { color: string; desc: string }> = {
    RISK_ON: { color: "text-profit", desc: "Favorable — trend-following active" },
    RISK_OFF: { color: "text-loss", desc: "Defensive — reduce exposure" },
    RANGE: { color: "text-blue-400", desc: "Sideways — mean-reversion" },
    TREND: { color: "text-cyan-400", desc: "Directional — trend-following" },
  };
  const regimeInfo = regime ? REGIMES[regime] || REGIMES.RANGE : null;

  const tabs = [
    { id: "sentiment" as const, label: "Smart Money Pulse" },
    { id: "rsi" as const, label: "RSI Scanner" },
    { id: "calendar" as const, label: "Calendar" },
  ];

  return (
    <div className="p-4 lg:p-8 space-y-6 max-w-5xl mx-auto animate-fade-in">
      {/* Header */}
      <header className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-3 mb-1">
            <Globe size={20} className="text-blue-500" />
            <h1 className="font-heading text-2xl font-bold">Macro & Sentiment</h1>
          </div>
          <p className="text-text-secondary text-sm">Market regime, RSI scanner, and curated takes</p>
        </div>
        {regimeInfo && (
          <div className="text-right">
            <p className="text-[10px] text-text-tertiary uppercase tracking-wider">Regime</p>
            <p className={`font-heading text-lg font-bold ${regimeInfo.color}`}>{regime}</p>
          </div>
        )}
      </header>

      {/* Tabs */}
      <div className="flex gap-1 bg-bg-card border border-border rounded-lg p-1 w-fit">
        {tabs.map(t => (
          <button key={t.id} onClick={() => setActiveTab(t.id)}
            className={`px-4 py-2 rounded-md text-xs font-medium transition-colors ${
              activeTab === t.id ? "bg-bg-elevated text-text-primary" : "text-text-tertiary hover:text-text-secondary"
            }`}>{t.label}</button>
        ))}
      </div>

      {/* ── Smart Money Pulse ─────────────────────────────── */}
      {activeTab === "sentiment" && (
        <div className="space-y-6">
          {/* Aggregate Sentiment */}
          <div className="grid grid-cols-3 gap-4">
            <Card>
              <p className="text-text-tertiary text-[10px] uppercase tracking-wider">7-Day Consensus</p>
              <p className={`font-heading text-2xl font-bold mt-1 ${
                totalSentiment === "Bullish" ? "text-profit" : totalSentiment === "Bearish" ? "text-loss" : "text-text-secondary"
              }`}>{totalSentiment}</p>
              <p className="text-text-tertiary text-xs mt-1">{recentTakes.length} takes this week</p>
            </Card>
            <Card>
              <p className="text-text-tertiary text-[10px] uppercase tracking-wider">Bull / Bear Split</p>
              <div className="flex items-center gap-2 mt-2">
                <div className="flex-1 h-2 bg-bg-elevated rounded-full overflow-hidden">
                  <div className="h-full bg-profit rounded-full" style={{
                    width: recentTakes.length > 0 ? `${(bullCount / recentTakes.length) * 100}%` : "50%"
                  }} />
                </div>
                <span className="font-mono text-xs text-text-secondary">
                  {recentTakes.length > 0 ? `${Math.round(bullCount / recentTakes.length * 100)}%` : "--"}
                </span>
              </div>
            </Card>
            <Card>
              <p className="text-text-tertiary text-[10px] uppercase tracking-wider">Avg Confidence</p>
              <p className="font-mono text-2xl font-bold mt-1">
                {recentTakes.length > 0 ? `${Math.round(recentTakes.reduce((s, t) => s + t.confidence, 0) / recentTakes.length)}%` : "--"}
              </p>
            </Card>
          </div>

          {/* Add Take */}
          <Card>
            <p className="text-text-secondary text-xs uppercase tracking-wider mb-3">Add a Take</p>
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <input value={newAuthor} onChange={e => setNewAuthor(e.target.value)}
                  placeholder="Author (@handle or name)"
                  className="bg-bg-elevated border border-border rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-500/30 placeholder:text-text-tertiary" />
                <input value={newTickers} onChange={e => setNewTickers(e.target.value.toUpperCase())}
                  placeholder="Tickers (SPY, BTC, NVDA)"
                  className="bg-bg-elevated border border-border rounded-lg px-3 py-2 text-xs font-mono outline-none focus:border-blue-500/30 placeholder:text-text-tertiary" />
              </div>
              <textarea value={newContent} onChange={e => setNewContent(e.target.value)}
                placeholder="Paste the trading take, opinion, or analysis..."
                rows={3}
                className="w-full bg-bg-elevated border border-border rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-500/30 resize-none placeholder:text-text-tertiary" />
              <button onClick={submitTake} disabled={analyzing || !newContent.trim()}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-500/10 text-blue-400 text-xs font-semibold hover:bg-blue-500/20 disabled:opacity-40">
                {analyzing ? <Loader2 size={12} className="animate-spin" /> : <Brain size={12} />}
                {analyzing ? "Analyzing..." : "Analyze Sentiment"}
              </button>
            </div>
          </Card>

          {/* Takes Feed */}
          {takes.length === 0 && (
            <div className="text-center py-12 text-text-tertiary text-sm">
              No takes yet. Paste trading opinions from your favorite analysts above.
            </div>
          )}
          {takes.map(take => (
            <div key={take.id} className="border border-border rounded-xl p-4 hover:border-border/80 transition-colors">
              <div className="flex items-start justify-between mb-2">
                <div className="flex items-center gap-2">
                  <span className="font-heading text-sm font-semibold">{take.author}</span>
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                    take.sentiment === "bullish" ? "bg-profit/10 text-profit" :
                    take.sentiment === "bearish" ? "bg-loss/10 text-loss" :
                    "bg-bg-elevated text-text-tertiary"
                  }`}>{take.sentiment.toUpperCase()}</span>
                  <span className="font-mono text-[10px] text-text-tertiary">{take.confidence}% conf</span>
                  {take.timeframe && <span className="text-[10px] text-text-tertiary">{take.timeframe}</span>}
                  {take.ai_analyzed && <Brain size={10} className="text-blue-400" />}
                </div>
                <button onClick={() => deleteTake(take.id)} className="text-text-tertiary hover:text-loss">
                  <Trash2 size={12} />
                </button>
              </div>
              <p className="text-xs text-text-secondary leading-relaxed mb-2">{take.summary || take.content}</p>
              {take.tickers.length > 0 && (
                <div className="flex gap-1 flex-wrap">
                  {take.tickers.map(t => (
                    <span key={t} className="text-[10px] font-mono px-1.5 py-0.5 rounded" style={{
                      backgroundColor: tColor(t) + "15", color: tColor(t)
                    }}>{t}</span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* ── RSI Scanner ───────────────────────────────────── */}
      {activeTab === "rsi" && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <p className="text-text-secondary text-sm">Multi-timeframe RSI analysis across your portfolio</p>
            <button onClick={runRSIScan} disabled={rsiLoading}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-500/10 text-blue-400 text-xs font-semibold hover:bg-blue-500/20 disabled:opacity-40">
              {rsiLoading ? <Loader2 size={12} className="animate-spin" /> : <Activity size={12} />}
              {rsiLoading ? "Scanning..." : "Scan Portfolio RSI"}
            </button>
          </div>

          {/* RSI Alerts */}
          {rsiAlerts.length > 0 && (
            <Card className="border-yellow-400/20">
              <div className="flex items-center gap-2 mb-3">
                <AlertTriangle size={14} className="text-yellow-400" />
                <p className="text-xs font-semibold text-yellow-400">Historical RSI Alerts</p>
              </div>
              <div className="space-y-2">
                {rsiAlerts.map((alert, i) => (
                  <div key={i} className="flex gap-2 p-2 rounded-lg bg-yellow-400/5 border border-yellow-400/10">
                    <AlertTriangle size={11} className="text-yellow-400 flex-shrink-0 mt-0.5" />
                    <p className="text-xs text-text-secondary leading-relaxed">{alert}</p>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {/* RSI Table */}
          {Object.keys(rsiData).length > 0 && (
            <Card padding="none">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border text-text-tertiary">
                      <th className="text-left py-3 px-4">Ticker</th>
                      <th className="text-center py-3 px-2">Daily</th>
                      <th className="text-center py-3 px-2">Weekly</th>
                      <th className="text-center py-3 px-2">Monthly</th>
                      <th className="text-center py-3 px-2">Percentile</th>
                      <th className="text-left py-3 px-4">Context</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(rsiData).map(([ticker, tfs]) => (
                      <tr key={ticker} className="border-b border-border hover:bg-bg-elevated/50">
                        <td className="py-3 px-4">
                          <span className="font-mono font-bold" style={{ color: tColor(ticker) }}>{ticker}</span>
                        </td>
                        {["1d", "1wk", "1mo"].map(tf => {
                          const d = tfs[tf];
                          if (!d) return <td key={tf} className="text-center py-3 px-2 text-text-tertiary">--</td>;
                          return (
                            <td key={tf} className="text-center py-3 px-2">
                              <span className={`font-mono font-bold ${
                                d.current_rsi < 30 ? "text-profit" : d.current_rsi > 70 ? "text-loss" : "text-text-primary"
                              }`}>{d.current_rsi}</span>
                            </td>
                          );
                        })}
                        <td className="text-center py-3 px-2">
                          <span className="font-mono text-text-secondary">
                            {tfs["1d"]?.percentile ? `${tfs["1d"].percentile.toFixed(0)}th` : "--"}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-text-tertiary">
                          {tfs["1d"]?.time_since_similar ? `Last similar: ${tfs["1d"].time_since_similar} ago` : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {Object.keys(rsiData).length === 0 && !rsiLoading && (
            <div className="text-center py-12 text-text-tertiary text-sm">
              Click "Scan Portfolio RSI" to analyze your holdings across daily, weekly, and monthly timeframes.
            </div>
          )}
        </div>
      )}

      {/* ── Calendar ──────────────────────────────────────── */}
      {activeTab === "calendar" && (
        <div className="space-y-4">
          <p className="text-text-secondary text-sm">Upcoming economic events</p>
          {UPCOMING_EVENTS.length === 0 && (
            <p className="text-text-tertiary text-sm text-center py-8">No upcoming events.</p>
          )}
          {UPCOMING_EVENTS.map((evt, i) => {
            const days = daysUntil(evt.date);
            return (
              <div key={i} className={`flex items-center justify-between px-4 py-3 rounded-lg border transition-colors ${
                days <= 3 ? "bg-blue-500/5 border-blue-500/20" : "bg-bg-card border-border"
              }`}>
                <div className="flex items-center gap-4">
                  <span className="font-mono text-xs text-text-tertiary w-24">{formatDate(evt.date)}</span>
                  <span className="text-sm font-medium">{evt.event}</span>
                  <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${
                    evt.impact === "HIGH" ? "bg-loss/10 text-loss" : "bg-yellow-500/10 text-yellow-400"
                  }`}>{evt.impact}</span>
                </div>
                <span className="font-mono text-xs text-text-tertiary">{days === 0 ? "TODAY" : `${days}d`}</span>
              </div>
            );
          })}
          <Link href="/calendar" className="block text-center text-xs text-blue-400 hover:text-blue-300 pt-2">
            Full calendar {"\u2192"}
          </Link>
        </div>
      )}
    </div>
  );
}
