"use client";

import { useEffect, useState, useCallback, useMemo, useRef, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { Card } from "@/components/ui/Card";
import { TradingChart } from "@/components/charts/TradingChart";
import { OrderTicket, type OrderPrefill } from "@/components/OrderTicket";
import { apiFetch, API_BASE } from "@/lib/api";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import {
  BarChart3, Layers, TrendingUp, Activity, Eye, Loader2, Gauge,
  ArrowUpRight, ArrowDownRight, RefreshCw, AlertTriangle, Zap,
  CheckCircle2, XCircle, Search, Send, Bot, X, LayoutGrid, Clock,
  Newspaper,
} from "lucide-react";

// ─── Types ───────────────────────────────────────────────────────────────────

interface FullSignal {
  symbol: string;
  timestamp: string | null;
  composite_score: number;
  trend_score: number | null;
  momentum_score: number | null;
  structure_score: number | null;
  flow_score: number | null;
  macro_score: number | null;
  direction: string | null;
  regime: string | null;
  signal_label?: string;
  grade?: string;
  probability?: number;
  signal_conflict?: { type: string; macro_direction: string; short_term: string; message: string } | null;
  entry?: number | null;
  stop?: number | null;
  target?: number | null;
  rr?: string;
  narrative?: string;
  early_warnings?: string[];
  confidence?: number;
  adx?: { adx: number; plus_di: number; minus_di: number; trending: boolean };
  options_play?: {
    spread_type: string; dte: string; buy_strike: number; sell_strike: number;
    buy_delta: string; sell_delta: string; description: string; conviction: number;
  } | null;
  checklist?: Array<{ label: string; pass: boolean; value: string; points: number; tag?: string }>;
  stage?: { stage: number; sub_stage?: string; description?: string; trend?: string };
  wyckoff?: { scheme?: string; phase?: string; events?: Array<{ event: string }> };
  indicators?: {
    rsi?: number; rsi_zone?: string; macd_bullish?: boolean;
    macd_hist_direction?: string; stack?: string; ttm_squeeze_on?: boolean;
    ttm_squeeze_bars?: number; ttm_momentum_direction?: string;
    ttm_squeeze_fired_bull?: boolean; ttm_squeeze_fired_bear?: boolean;
    atr?: number; atr_pct?: number; cmf?: number; obv_rising?: boolean;
    volume_ratio?: number; volume_strong?: boolean;
  };
  ict?: {
    mss_bull?: boolean; mss_bear?: boolean; bull_ob_respected?: boolean;
    bear_ob_respected?: boolean; fvg_below_price?: boolean;
    liquidity_sweep_bull?: boolean; liquidity_sweep_bear?: boolean;
    total_bull_obs?: number; total_bear_obs?: number;
    total_bull_fvgs?: number; total_bear_fvgs?: number;
  };
}

interface MultiframeData {
  composite: number;
  direction: string;
  frames: Record<string, FullSignal>;
  alignment: { bullish_frames: number; bearish_frames: number; total_frames: number };
}

interface ChatMsg { role: "user" | "assistant"; content: string }

// ─── Helpers ─────────────────────────────────────────────────────────────────

const SIGNAL_COLORS: Record<string, string> = {
  "STRONG LONG": "#22c55e",
  "LONG":        "#22c55e",
  "WATCH":       "#f59e0b",
  "NO TRADE":    "#6b7280",
  "SHORT":       "#e05252",
  "STRONG SHORT":"#e05252",
};

function sigColor(label: string, score: number): string {
  if (SIGNAL_COLORS[label]) return SIGNAL_COLORS[label];
  return score >= 70 ? "#22c55e" : score >= 50 ? "#f59e0b" : "#e05252";
}

const CHART_TIMEFRAMES  = ["5M","15M","1H","4H","1D","1W","1M"] as const;
const ANALYSIS_TF_MAP: Record<string, string> = {
  "5M":"5m", "15M":"15m", "1H":"1h", "4H":"4h", "1D":"1d", "1W":"1wk", "1M":"1mo",
};

// ─── Symbol Search ────────────────────────────────────────────────────────────

const POPULAR = [
  "NVDA","AAPL","TSLA","MSFT","META","AMZN","GOOGL","AMD","SPY","QQQ",
  "GLD","TLT","IWM","XLE","XLF","JPM","V","NFLX","BA","WMT",
  "BTCUSDT","ETHUSDT","SOLUSDT","XRPUSDT","AVAXUSDT","ADAUSDT",
];

function SymbolSearch({ value, onChange }: { value: string; onChange: (s: string) => void }) {
  const [open, setOpen]   = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  const filtered = query.trim()
    ? POPULAR.filter((s) => s.toLowerCase().includes(query.toLowerCase()))
    : POPULAR;

  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  const select = (s: string) => { onChange(s); setQuery(""); setOpen(false); };
  const submit = () => { if (query.trim()) select(query.trim().toUpperCase()); };

  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((p) => !p)}
        className="flex items-center gap-2 bg-bg-card border border-border rounded-lg px-3 py-2 text-sm font-mono hover:border-profit transition-colors min-w-[140px]">
        <Search size={13} className="text-text-tertiary" />
        <span className="font-bold">{value}</span>
        <span className="ml-auto text-text-tertiary text-[10px]">▼</span>
      </button>
      {open && (
        <div className="absolute top-full mt-1 left-0 z-50 bg-bg-card border border-border rounded-xl shadow-2xl w-72 overflow-hidden">
          <div className="flex items-center gap-2 p-3 border-b border-border">
            <Search size={13} className="text-text-tertiary flex-shrink-0" />
            <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") submit(); if (e.key === "Escape") setOpen(false); }}
              placeholder="Search or type any ticker…"
              className="flex-1 bg-transparent text-sm font-mono outline-none placeholder:text-text-tertiary" />
            {query && <button onClick={() => setQuery("")} className="text-text-tertiary"><X size={12} /></button>}
          </div>
          {query.trim() && !POPULAR.includes(query.trim().toUpperCase()) && (
            <button onClick={submit}
              className="w-full px-3 py-2.5 text-left text-sm font-mono text-profit hover:bg-profit/10 border-b border-border flex items-center gap-2">
              <Search size={12} /> Analyze "{query.trim().toUpperCase()}"
            </button>
          )}
          <div className="max-h-56 overflow-y-auto">
            {filtered.map((s) => (
              <button key={s} onClick={() => select(s)}
                className={`w-full px-3 py-2 text-left text-sm font-mono hover:bg-bg-elevated flex items-center justify-between ${s === value ? "text-profit" : "text-text-secondary"}`}>
                <span>{s}</span>
                {s === value && <span className="text-[10px] text-profit">ACTIVE</span>}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Action Signal Card ───────────────────────────────────────────────────────

function ActionSignalCard({
  signal, loading, onStageOrder,
}: {
  signal: FullSignal | null;
  loading: boolean;
  onStageOrder: (sig: FullSignal) => void;
}) {
  if (loading && !signal) {
    return (
      <Card className="flex items-center justify-center gap-3 py-8">
        <Loader2 size={18} className="animate-spin text-profit" />
        <span className="text-text-secondary text-sm">Computing signal…</span>
      </Card>
    );
  }
  if (!signal) return null;

  const score      = signal.composite_score;
  const confidence = signal.confidence ?? score;
  const label      = signal.signal_label ?? (score >= 65 ? "BUY" : score >= 55 ? "WATCH" : "NO TRADE");
  const color      = sigColor(label, score);
  const isBull     = label.includes("LONG") || signal.direction === "bullish";
  const isBear     = label.includes("SHORT") || signal.direction === "bearish";
  const adx        = signal.adx;
  const grade      = signal.grade;
  const probability = signal.probability;
  const conflict   = signal.signal_conflict;

  // Item 2 — "F" grade is too aggressive on conflicted or below-threshold
  // signals. Suppress the letter grade whenever (a) signal_conflict is set
  // or (b) the label is NO TRADE. In those cases the grade is misleading:
  // the setup isn't FAILING, it's AMBIGUOUS. Show a WAIT chip instead.
  const gradeSuppressed = !!(conflict || label === "NO TRADE");
  const showPlanAsHypothetical = label === "NO TRADE" && signal.entry != null;
  const hitThreshold = score >= 55;
  const adxThreshold = 25;   // canonical ADX trending cutoff

  // Top checklist reasons (passed first, then failed)
  const reasons = signal.checklist
    ? [...signal.checklist].sort((a, b) => (b.pass ? 1 : 0) - (a.pass ? 1 : 0))
    : [];

  return (
    <div className="rounded-xl p-4 lg:p-5" style={{ background: `linear-gradient(135deg, #0d0d0d 0%, ${color}08 100%)`, border: `1px solid ${color}25` }}>

      {/* Item 3 — Signal Conflict moved ABOVE the score row. When the
          narrative explains WHY macro and micro disagree, that's the
          lead, not an afterthought. */}
      {conflict && (
        <div className="mb-4 p-3 rounded-lg flex items-start gap-2.5"
             style={{ background: "#f59e0b12", border: "1px solid #f59e0b35" }}>
          <Zap size={14} className="text-yellow-400 flex-shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-[10px] font-mono uppercase tracking-widest text-yellow-400 mb-0.5">Signal Conflict</p>
            <p className="text-sm text-text-primary leading-relaxed">{conflict.message}</p>
          </div>
        </div>
      )}

      <div className="flex flex-col lg:flex-row gap-5">

        {/* Signal label + score */}
        <div className="flex items-start gap-4 flex-shrink-0">
          <div className="w-12 h-12 rounded-xl flex items-center justify-center flex-shrink-0"
            style={{ backgroundColor: `${color}15`, border: `1px solid ${color}30` }}>
            {isBull ? <ArrowUpRight size={22} style={{ color }} /> :
             isBear ? <ArrowDownRight size={22} style={{ color }} /> :
             <Activity size={22} style={{ color }} />}
          </div>
          <div>
            <p className="text-[10px] text-text-tertiary uppercase tracking-widest font-mono mb-0.5">Action Signal</p>
            <div className="flex items-center gap-3 mb-1">
              <p className="font-heading text-2xl font-black leading-none" style={{ color }}>{label}</p>

              {/* Item 2 — letter grade only shown when the signal is
                  unambiguous. Conflicted / below-threshold → WAIT chip. */}
              {gradeSuppressed ? (
                <span className="text-[10px] font-mono font-bold px-2 py-1 rounded border"
                      style={{
                        color: "#f59e0b",
                        borderColor: "#f59e0b40",
                        backgroundColor: "#f59e0b10",
                      }}>
                  {conflict ? "CONFLICTED" : "WAIT"}
                </span>
              ) : grade ? (
                <div className="flex items-center justify-center w-10 h-10 rounded-xl border-2"
                     style={{ borderColor: color, backgroundColor: `${color}15` }}>
                  <span className="font-heading text-lg font-black" style={{ color }}>{grade}</span>
                </div>
              ) : null}
            </div>

            {/* Item 5 — Probability gets equal weight to Score. Both shown
                at the same size; Score labeled as a 0-100 rank, Probability
                as a decision-relevant percentage. */}
            <div className="flex items-end gap-5 mt-2 flex-wrap">
              {probability != null && (
                <div>
                  <span className="text-[9px] text-text-tertiary font-mono uppercase block">Probability</span>
                  <span className="font-mono text-2xl font-bold" style={{ color }}>{probability.toFixed(0)}%</span>
                </div>
              )}
              <div>
                <span className="text-[9px] text-text-tertiary font-mono uppercase block">Score</span>
                <span className="font-mono text-2xl font-bold" style={{ color }}>{score.toFixed(0)}</span>
                <span className="text-text-tertiary text-xs ml-0.5">/100</span>
              </div>
              <div>
                <span className="text-[9px] text-text-tertiary font-mono uppercase block">Confidence</span>
                <span className="font-mono text-lg font-bold" style={{ color }}>{confidence.toFixed(0)}%</span>
              </div>
              {adx && (
                <div>
                  {/* Item 7 — ADX pill shows threshold inline */}
                  <span className="text-[9px] text-text-tertiary font-mono uppercase block">
                    ADX {adx.trending ? "· trending" : `· weak (need ${adxThreshold})`}
                  </span>
                  <span className="font-mono text-lg font-bold"
                        style={{ color: adx.trending ? "#22c55e" : "#f59e0b" }}>
                    {adx.adx.toFixed(0)}
                  </span>
                </div>
              )}
              <span className="text-xs font-mono px-2 py-0.5 rounded self-start mt-1"
                    style={{ backgroundColor: `${color}15`, color }}>
                {score >= 80 ? "HIGH CONVICTION" :
                 score >= 65 ? "STANDARD" :
                 score >= 55 ? "WATCH" :
                 "BELOW THRESHOLD"}
              </span>
            </div>
          </div>
        </div>

        {/* Vertical divider */}
        <div className="hidden lg:block w-px bg-border flex-shrink-0" />

        {/* Item 6 — Entry/Stop/Target. Shown full-color when tradeable,
            muted + tagged "hypothetical" on NO-TRADE so the user can still
            see the levels without mistaking them for a live plan. */}
        {signal.entry != null && (
          <div className={`flex flex-col gap-2 flex-shrink-0 ${showPlanAsHypothetical ? "opacity-60" : ""}`}>
            {showPlanAsHypothetical && (
              <p className="text-[9px] font-mono uppercase tracking-widest text-text-tertiary">
                Hypothetical plan · not live because signal is below threshold
              </p>
            )}
            <div className="flex gap-5 items-start">
              <div>
                <p className="text-[10px] text-text-tertiary uppercase tracking-wider font-mono">Entry</p>
                <p className="font-mono text-lg font-bold text-profit mt-0.5">
                  ${signal.entry.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </p>
                <p className="text-[10px] text-text-tertiary">market</p>
              </div>
              <div>
                <p className="text-[10px] text-text-tertiary uppercase tracking-wider font-mono">Stop</p>
                <p className="font-mono text-lg font-bold text-loss mt-0.5">
                  ${signal.stop?.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) ?? "--"}
                </p>
                <p className="text-[10px] text-text-tertiary">2× ATR</p>
              </div>
              <div>
                <p className="text-[10px] text-text-tertiary uppercase tracking-wider font-mono">Target</p>
                <p className="font-mono text-lg font-bold text-blue-400 mt-0.5">
                  ${signal.target?.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) ?? "--"}
                </p>
                <p className="text-[10px] text-text-tertiary">4× ATR</p>
              </div>
              <div>
                <p className="text-[10px] text-text-tertiary uppercase tracking-wider font-mono">R/R</p>
                <p className="font-mono text-lg font-bold text-yellow-400 mt-0.5">{signal.rr ?? "2:1"}</p>
                <p className="text-[10px] text-text-tertiary">ratio</p>
              </div>
              {/* Item 11 — one-click paper-trade, even on NO-TRADE. For NO-TRADE
                  the button opens the order ticket so the user can manually
                  override, but is labeled differently so there's no pretense. */}
              <button
                onClick={() => onStageOrder(signal)}
                className={`self-start mt-1 px-3 py-2 rounded-md text-[10px] font-mono font-bold uppercase tracking-wider transition-colors ${
                  showPlanAsHypothetical
                    ? "bg-yellow-400/10 text-yellow-400 border border-yellow-400/30 hover:bg-yellow-400/20"
                    : "bg-profit/15 text-profit border border-profit/30 hover:bg-profit/25"
                }`}
              >
                {showPlanAsHypothetical ? "Stage anyway" : "Stage order"}
              </button>
            </div>
          </div>
        )}

        {/* Vertical divider */}
        <div className="hidden lg:block w-px bg-border flex-shrink-0" />

        {/* Narrative */}
        {signal.narrative && (
          <div className="flex-1 min-w-0">
            <p className="text-[10px] text-text-tertiary uppercase tracking-wider font-mono mb-1.5">Analysis</p>
            <p className="text-sm text-text-primary leading-relaxed">{signal.narrative}</p>
          </div>
        )}
      </div>

      {/* Checklist reasons */}
      {reasons.length > 0 && (
        <div className="mt-4 pt-4 border-t" style={{ borderColor: `${color}20` }}>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-1.5">
            {reasons.slice(0, 9).map((item, i) => {
              const tag = item.tag ?? (item.pass ? "CONFIRM" : "FAIL");
              const tagCls =
                tag === "LEADING" ? "bg-purple-500/15 text-purple-400" :
                tag === "WARNING" ? "bg-yellow-400/10 text-yellow-400" :
                tag === "FAIL"    ? "bg-bg-elevated text-text-tertiary" :
                                    ""; // CONFIRM: inline style used
              const tagStyle =
                tag === "CONFIRM" ? { backgroundColor: `${color}15`, color } : undefined;
              return (
              <div key={i} className="flex items-start gap-2">
                {item.pass
                  ? <CheckCircle2 size={12} className="flex-shrink-0 mt-0.5" style={{ color: tag === "LEADING" ? "#a855f7" : tag === "WARNING" ? "#facc15" : color }} />
                  : <XCircle size={12} className="text-text-tertiary flex-shrink-0 mt-0.5" />}
                <div className="flex-1 min-w-0 flex items-start justify-between gap-2">
                  <p className={`text-xs leading-snug ${item.pass ? "text-text-primary" : "text-text-tertiary"}`}>
                    {item.label}
                  </p>
                  <span className={`text-[9px] font-mono px-1.5 py-0.5 rounded flex-shrink-0 ${tagCls}`} style={tagStyle}>
                    {tag}
                  </span>
                </div>
              </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Multi-timeframe bar ──────────────────────────────────────────────────────

function MultiframeBar({ data }: { data: MultiframeData }) {
  const frames = ["1H", "4H", "1D", "1W"];
  const composite = data.composite;
  const col = composite >= 65 ? "#22c55e" : composite >= 50 ? "#f59e0b" : "#e05252";
  return (
    <Card padding="sm">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <LayoutGrid size={13} className="text-text-tertiary" />
          <p className="text-[10px] text-text-tertiary uppercase tracking-wider">Multi-Timeframe</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="font-mono text-sm font-bold" style={{ color: col }}>{composite.toFixed(0)} composite</span>
          <span className={`text-[10px] font-mono px-2 py-0.5 rounded ${
            data.alignment.bullish_frames > data.alignment.bearish_frames ? "bg-profit/10 text-profit" :
            data.alignment.bearish_frames > data.alignment.bullish_frames ? "bg-loss/10 text-loss" :
            "bg-bg-elevated text-text-tertiary"
          }`}>
            {data.alignment.bullish_frames}↑ · {data.alignment.bearish_frames}↓
          </span>
        </div>
      </div>
      <div className="grid grid-cols-4 gap-2">
        {frames.map((tf) => {
          const f = data.frames[tf];
          if (!f) return (
            <div key={tf} className="rounded-lg bg-bg-elevated p-2 text-center">
              <p className="text-[10px] text-text-tertiary font-mono">{tf}</p>
              <p className="text-[10px] text-text-tertiary mt-1">—</p>
            </div>
          );
          const c = f.composite_score >= 65 ? "#22c55e" : f.composite_score >= 50 ? "#f59e0b" : "#e05252";
          return (
            <div key={tf} className="rounded-lg bg-bg-elevated p-2 text-center" style={{ borderTop: `2px solid ${c}` }}>
              <p className="text-[10px] text-text-tertiary font-mono">{tf}</p>
              <p className="font-mono text-sm font-bold mt-0.5" style={{ color: c }}>{f.composite_score.toFixed(0)}</p>
              <p className="text-[10px] mt-0.5" style={{ color: c }}>
                {f.direction === "bullish" ? "▲" : f.direction === "bearish" ? "▼" : "—"}
              </p>
              <p className="text-[9px] text-text-tertiary mt-0.5 leading-tight font-mono">
                {(f.signal_label ?? "").replace("STRONG ", "")}
              </p>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

// ─── Score bar ────────────────────────────────────────────────────────────────

function ScoreBar({ label, score, color, maxVal = 20 }: { label: string; score: number | null; color: string; maxVal?: number }) {
  const val = score ?? 0;
  const pct = Math.min(100, Math.max(0, (val / maxVal) * 100));
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-xs">
        <span className="text-text-secondary">{label}</span>
        <span className="font-mono font-bold" style={{ color }}>
          {score != null ? score.toFixed(1) : "--"}
          <span className="text-text-tertiary font-normal">/{maxVal}</span>
        </span>
      </div>
      <div className="h-1.5 bg-bg-elevated rounded-full overflow-hidden">
        <div className="h-full rounded-full transition-all duration-500" style={{ width: `${pct}%`, backgroundColor: color }} />
      </div>
    </div>
  );
}

function StatCell({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div>
      <p className="text-[10px] text-text-tertiary uppercase tracking-wider mb-0.5">{label}</p>
      <p className="font-mono text-sm font-bold" style={color ? { color } : undefined}>{value}</p>
    </div>
  );
}

// ─── AI Chat ──────────────────────────────────────────────────────────────────

function AiChat({ symbol, analysis }: { symbol: string; analysis: FullSignal | null }) {
  const [messages, setMessages]   = useState<ChatMsg[]>([]);
  const [input, setInput]         = useState("");
  const [sending, setSending]     = useState(false);
  const [aiAvailable, setAiAvail] = useState<boolean | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);

  const send = async () => {
    const msg = input.trim();
    if (!msg || sending) return;
    setInput("");
    setMessages((prev) => [...prev, { role: "user", content: msg }]);
    setSending(true);
    try {
      const res = await fetch(`${API_BASE}/api/intel/chat`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: msg, symbol, analysis, history: messages }),
      });
      if (res.ok) {
        const data = await res.json();
        setAiAvail(data.ai_available);
        setMessages((prev) => [...prev, { role: "assistant", content: data.response }]);
      }
    } catch {
      setMessages((prev) => [...prev, { role: "assistant", content: "Connection error — is the API server running?" }]);
    }
    setSending(false);
  };

  return (
    <div style={{ height: "440px" }} className="flex flex-col">
    <Card className="flex flex-col flex-1 min-h-0">
      <div className="flex items-center gap-2 mb-3 flex-shrink-0">
        <Bot size={14} className="text-blue-400" />
        <p className="text-text-secondary text-xs uppercase tracking-wider">AI Chart Assistant</p>
        {aiAvailable === true && <span className="ml-auto text-[9px] font-mono px-1.5 py-0.5 rounded bg-profit/10 text-profit">Claude</span>}
        {aiAvailable === false && <span className="ml-auto text-[9px] font-mono px-1.5 py-0.5 rounded bg-yellow-500/10 text-yellow-400">Add API key</span>}
      </div>
      <div className="flex-1 overflow-y-auto space-y-3 min-h-0 pr-1">
        {messages.length === 0 && (
          <div className="space-y-3">
            <p className="text-xs text-text-tertiary leading-relaxed">
              Ask anything about {symbol} — entries, risk, pattern confirmation, what to watch for.
            </p>
            <div className="flex flex-wrap gap-1.5">
              {["Should I buy here?","What's the risk?","Explain the Wyckoff phase","Is the squeeze firing?","Best entry level?"].map((s) => (
                <button key={s} onClick={() => setInput(s)}
                  className="text-[10px] px-2 py-1 rounded-full border border-border text-text-tertiary hover:border-profit hover:text-profit transition-colors font-mono">
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
            <div className={`max-w-[85%] rounded-xl px-3 py-2 text-xs leading-relaxed ${
              m.role === "user" ? "bg-profit/10 text-profit rounded-br-sm" : "bg-bg-elevated text-text-primary rounded-bl-sm"
            }`}>{m.content}</div>
          </div>
        ))}
        {sending && (
          <div className="flex justify-start">
            <div className="bg-bg-elevated rounded-xl rounded-bl-sm px-3 py-2">
              <Loader2 size={12} className="animate-spin text-text-tertiary" />
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>
      <div className="flex items-center gap-2 pt-3 border-t border-border flex-shrink-0 mt-2">
        <input value={input} onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
          placeholder={analysis ? `Ask about ${symbol}…` : "Run analysis first…"}
          disabled={sending}
          className="flex-1 bg-bg-elevated rounded-lg px-3 py-2 text-xs font-mono outline-none placeholder:text-text-tertiary border border-transparent focus:border-profit/40 transition-colors" />
        <button onClick={send} disabled={sending || !input.trim()}
          className="w-8 h-8 rounded-lg bg-profit/10 text-profit flex items-center justify-center hover:bg-profit/20 disabled:opacity-40">
          <Send size={13} />
        </button>
      </div>
    </Card>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

const AUTO_REFRESH_SEC = 300; // 5 minutes

// ─── Related News Panel ───────────────────────────────────────
// "Thicken the page" — instead of making users hop to /news to see
// what's being said about a symbol, fetch ticker-filtered headlines
// inline. Intel becomes a self-sufficient research surface.
interface NewsArticle {
  title:       string;
  description: string | null;
  source:      string | null;
  url:         string;
  tickers:     string[];
  published:   string;
}

function relativeTime(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.floor((Date.now() - t) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function RelatedNewsPanel({ symbol }: { symbol: string }) {
  const [articles, setArticles] = useState<NewsArticle[]>([]);
  const [loading, setLoading]   = useState(false);

  useEffect(() => {
    if (!symbol) return;
    let cancel = false;
    setLoading(true);
    apiFetch<{ articles: NewsArticle[] }>(
      `/api/news/portfolio?tickers=${encodeURIComponent(symbol)}&limit=8`,
    )
      .then((r) => { if (!cancel) setArticles(r?.articles ?? []); })
      .finally(() => { if (!cancel) setLoading(false); });
    return () => { cancel = true; };
  }, [symbol]);

  if (!loading && articles.length === 0) return null;

  return (
    <Card>
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Newspaper size={14} className="text-blue-400" />
          <p className="text-text-secondary text-xs uppercase tracking-wider">
            Related News · {symbol}
          </p>
        </div>
        <a href={`/news?ticker=${symbol}`}
           className="text-[10px] font-mono text-text-tertiary hover:text-text-primary transition-colors">
          View all →
        </a>
      </div>
      {loading ? (
        <div className="text-xs text-text-tertiary font-mono">loading…</div>
      ) : (
        <div className="space-y-2">
          {articles.slice(0, 6).map((a, i) => (
            <a
              key={i}
              href={a.url}
              target="_blank"
              rel="noopener noreferrer"
              className="block p-2.5 rounded-lg hover:bg-bg-elevated transition-colors border border-transparent hover:border-border"
            >
              <div className="flex items-start gap-2">
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-text-primary line-clamp-2 leading-snug">
                    {a.title}
                  </p>
                  <div className="flex items-center gap-2 mt-1 text-[10px] font-mono text-text-tertiary">
                    {a.source && <span>{a.source}</span>}
                    {a.source && a.published && <span>·</span>}
                    {a.published && <span>{relativeTime(a.published)} ago</span>}
                  </div>
                </div>
              </div>
            </a>
          ))}
        </div>
      )}
    </Card>
  );
}

export default function IntelPage() {
  // Read ?symbol= from URL so cross-page routing (e.g. from /screener)
  // carries context forward. Falls back to NVDA if absent.
  // Wrapped in Suspense-compatible pattern — useSearchParams is safe in client components.
  const searchParams = useSearchParams();
  const initialSymbol = (searchParams?.get("symbol") ?? "NVDA").toUpperCase();
  const [symbol, setSymbol]       = useState(initialSymbol);

  // If the user navigates between /intel?symbol=X and /intel?symbol=Y without
  // unmounting the page, keep state in sync with the URL.
  useEffect(() => {
    const q = searchParams?.get("symbol");
    if (q && q.toUpperCase() !== symbol) setSymbol(q.toUpperCase());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);
  // Chart height — persisted, but with a sane minimum
  const [storedHeight, setChartHeight] = useLocalStorage<number>("lumare:intel:chartHeight2", 520);
  const chartHeight = Math.max(400, storedHeight);
  // Single unified timeframe — changes chart AND triggers analysis
  const [activeTf, setActiveTf]   = useState<string>("1D");
  const [signal, setSignal]       = useState<FullSignal | null>(null);
  const [mfData, setMfData]       = useState<MultiframeData | null>(null);
  const [loading, setLoading]     = useState(false);
  const [mfLoading, setMfLoading] = useState(false);
  const [lastFetched, setLastFetched] = useState<Date | null>(null);
  const [countdown, setCountdown] = useState(AUTO_REFRESH_SEC);
  const countRef = useRef(AUTO_REFRESH_SEC);

  const runAnalysis = useCallback(async (sym: string, tf: string) => {
    setLoading(true);
    setMfLoading(true);
    const yf_tf = ANALYSIS_TF_MAP[tf] ?? "1d";

    const [singleRes, mfRes] = await Promise.all([
      apiFetch<{ signal: FullSignal | null }>(`/api/scoring/compute/${sym}?direction=long&tf=${yf_tf}`),
      apiFetch<MultiframeData>(`/api/scoring/multiframe/${sym}`),
    ]);

    if (singleRes?.signal) { setSignal(singleRes.signal); setLastFetched(new Date()); }
    if (mfRes?.frames)     { setMfData(mfRes); }

    setLoading(false);
    setMfLoading(false);
    countRef.current = AUTO_REFRESH_SEC;
    setCountdown(AUTO_REFRESH_SEC);
  }, []);

  // Auto-analyze when symbol or timeframe changes — single click does everything
  useEffect(() => { runAnalysis(symbol, activeTf); }, [symbol, activeTf, runAnalysis]);

  // Auto-refresh countdown
  useEffect(() => {
    const tick = setInterval(() => {
      countRef.current -= 1;
      setCountdown(countRef.current);
      if (countRef.current <= 0) {
        runAnalysis(symbol, activeTf);
      }
    }, 1000);
    return () => clearInterval(tick);
  }, [symbol, activeTf, runAnalysis]);

  const score  = signal?.composite_score ?? 0;
  const label  = signal?.signal_label ?? "";
  const color  = sigColor(label, score);

  // Item 4 — color the engine breadcrumb by each sub-engine's score.
  // Live signal scores drive pill color; idle pills are muted.
  const engines = useMemo(() => {
    const toPill = (name: string, s: number | null | undefined) => {
      if (s == null) return { name, color: "#4b5563", bg: "#1f2937", label: name };
      const c = s >= 14 ? "#22c55e" : s >= 10 ? "#f59e0b" : s >= 6 ? "#a855f7" : "#e05252";
      return { name, color: c, bg: `${c}15`, label: `${name} ${s.toFixed(0)}` };
    };
    return [
      toPill("Weinstein", signal?.trend_score),
      toPill("Wyckoff",   signal?.structure_score),
      toPill("ICT",       signal?.structure_score),
      toPill("Momentum",  signal?.momentum_score),
      toPill("Flow",      signal?.flow_score),
    ];
  }, [signal]);

  // Item 11 — order ticket wiring, fed by ActionSignalCard's Stage button.
  const [orderTicketOpen, setOrderTicketOpen] = useState(false);
  const [orderPrefill,   setOrderPrefill]   = useState<OrderPrefill | null>(null);
  const stageOrderFromSignal = useCallback((sig: FullSignal) => {
    setOrderPrefill({
      symbol,
      side: (sig.direction === "bearish" || (sig.signal_label ?? "").includes("SHORT")) ? "sell" : "buy",
      entry: sig.entry ?? null,
      stop: sig.stop ?? null,
      target: sig.target ?? null,
      signal_score: sig.composite_score,
      signal_label: sig.signal_label ?? null,
      source: "intel_page",
    });
    setOrderTicketOpen(true);
  }, [symbol]);

  return (
    <div className="p-4 lg:p-6 space-y-5 max-w-[1800px] mx-auto">

      {/* ── Header ──────────────────────────────────────────────
          Item 15 — single horizontal baseline. Title on the left,
          symbol + tf + status all right-aligned on the same row. The
          engine-pill row below is a second line — scannable, color-
          coded by live sub-engine scores rather than static text. */}
      <header className="space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-3">
            <BarChart3 size={19} className="text-blue-500" />
            <h1 className="font-heading text-2xl font-bold">Intel</h1>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <SymbolSearch value={symbol} onChange={setSymbol} />

            {/* Item 9 — unified timeframe lives ONLY here. The chart's
                internal selector is hidden (showTimeframes={false}), so
                there's only one place to change TF. Explicit label so
                users know which surface drives the chart. */}
            <div className="flex items-center gap-1.5">
              <span className="text-[9px] font-mono uppercase tracking-wider text-text-tertiary">
                Timeframe
              </span>
              <div className="flex bg-bg-card border border-border rounded-lg overflow-hidden">
                {CHART_TIMEFRAMES.map((tf) => (
                  <button key={tf} onClick={() => setActiveTf(tf)}
                    className={`px-3 py-2 text-xs font-mono transition-colors ${activeTf === tf
                      ? "bg-profit/20 text-profit font-bold"
                      : "text-text-secondary hover:text-text-primary"}`}>
                    {tf}
                  </button>
                ))}
              </div>
            </div>

            {/* Item 10 + 14 — explicit "Updated … · next in N s" wording.
                Previously "12:28 PM · 204s" was ambiguous (staleness or
                refresh countdown?). Now explicit. */}
            <div className="flex items-center gap-2">
              {loading ? (
                <div className="flex items-center gap-2 text-profit text-xs">
                  <Loader2 size={13} className="animate-spin" />
                  <span className="font-mono">Analyzing…</span>
                </div>
              ) : lastFetched ? (
                <div className="flex items-center gap-2 text-[10px] font-mono text-text-tertiary">
                  <Clock size={10} />
                  <span>Updated {lastFetched.toLocaleTimeString()}</span>
                  <span className="text-text-tertiary/50">·</span>
                  <span>next in {countdown}s</span>
                </div>
              ) : null}
              <button onClick={() => runAnalysis(symbol, activeTf)} disabled={loading}
                className="p-2 rounded-lg bg-bg-elevated text-text-tertiary hover:text-profit hover:bg-profit/10 disabled:opacity-30 transition-colors"
                title="Re-analyze">
                <RefreshCw size={14} />
              </button>
            </div>
          </div>
        </div>

        {/* Item 4 — engine pills. Color-coded by live sub-engine scores.
            A grey pill means the engine hasn't scored yet; strong
            colors mean active confirmation. */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {engines.map((p) => (
            <span key={p.name}
                  className="text-[10px] font-mono px-2 py-0.5 rounded-full border"
                  style={{
                    color: p.color,
                    backgroundColor: p.bg,
                    borderColor: `${p.color}30`,
                  }}>
              {p.label}
            </span>
          ))}
        </div>
      </header>

      {/* ── Chart (top, resizable) ──────────────────────────── */}
      <div className="rounded-xl overflow-hidden relative" style={{ border: "1px solid #1a1a1a", height: chartHeight }}>
        <TradingChart symbol={symbol} initialTimeframe={activeTf} showTimeframes={false} showVolume fullscreenable height={chartHeight} />
        {/* Resize handle */}
        <div
          onMouseDown={(e) => {
            e.preventDefault();
            const startY = e.clientY;
            const startH = chartHeight;
            const onMove = (ev: MouseEvent) => {
              const newH = Math.max(200, Math.min(900, startH + ev.clientY - startY));
              setChartHeight(newH);
            };
            const onUp = () => { document.removeEventListener("mousemove", onMove); document.removeEventListener("mouseup", onUp); };
            document.addEventListener("mousemove", onMove);
            document.addEventListener("mouseup", onUp);
          }}
          className="absolute bottom-0 left-0 right-0 h-2 cursor-row-resize group"
          style={{ background: "transparent" }}
        >
          <div className="mx-auto w-12 h-1 rounded-full bg-text-tertiary/30 group-hover:bg-blue-500/50 transition-colors mt-0.5" />
        </div>
      </div>

      {/* ── Action Signal Card ─────────────────────────────────── */}
      <ActionSignalCard
        signal={signal}
        loading={loading}
        onStageOrder={stageOrderFromSignal}
      />

      {/* Item 11 — order ticket modal, driven by the Stage-order button
          on ActionSignalCard. Works for both "live" plans and
          hypothetical (NO-TRADE override) flows. */}
      <OrderTicket
        open={orderTicketOpen}
        onClose={() => setOrderTicketOpen(false)}
        prefill={orderPrefill}
      />

      {/* ── Multi-timeframe ────────────────────────────────────── */}
      {mfLoading && (
        <Card padding="sm">
          <div className="flex items-center gap-2 text-text-tertiary text-xs">
            <Loader2 size={12} className="animate-spin" />
            Running multi-timeframe analysis (1H · 4H · 1D · 1W)…
          </div>
        </Card>
      )}
      {mfData && !mfLoading && <MultiframeBar data={mfData} />}

      {/* ── Options Play ──────────────────────────────────────── */}
      {signal?.options_play && (
        <div className="rounded-xl p-4" style={{ background: "var(--bg-card)", border: "1px solid #1e1e2e" }}>
          <div className="flex items-center gap-3 mb-3">
            <span className="text-[10px] font-mono uppercase tracking-widest text-text-tertiary">Options Play</span>
            <span className="text-xs font-mono px-2 py-0.5 rounded" style={{
              background: signal.options_play.spread_type.includes("BULL") ? "#22c55e15" : "#e0525215",
              color:      signal.options_play.spread_type.includes("BULL") ? "#22c55e"   : "#e05252",
            }}>
              {signal.options_play.spread_type}
            </span>
            <span className="text-[10px] font-mono text-text-tertiary ml-auto">{signal.options_play.dte} DTE</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-3">
            <div>
              <p className="text-[10px] text-text-tertiary uppercase font-mono">Buy Strike</p>
              <p className="font-mono text-sm font-bold text-profit mt-0.5">${signal.options_play.buy_strike.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
              <p className="text-[9px] text-text-tertiary">{signal.options_play.buy_delta}</p>
            </div>
            <div>
              <p className="text-[10px] text-text-tertiary uppercase font-mono">Sell Strike</p>
              <p className="font-mono text-sm font-bold text-loss mt-0.5">${signal.options_play.sell_strike.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
              <p className="text-[9px] text-text-tertiary">{signal.options_play.sell_delta}</p>
            </div>
            <div>
              <p className="text-[10px] text-text-tertiary uppercase font-mono">DTE</p>
              <p className="font-mono text-sm font-bold text-blue-400 mt-0.5">{signal.options_play.dte} days</p>
            </div>
            <div>
              <p className="text-[10px] text-text-tertiary uppercase font-mono">Conviction</p>
              <p className="font-mono text-sm font-bold text-yellow-400 mt-0.5">{signal.options_play.conviction.toFixed(0)}%</p>
            </div>
          </div>
          <p className="text-xs text-text-secondary leading-relaxed">{signal.options_play.description}</p>
        </div>
      )}

      {/* ── Detail Grid ───────────────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">

        {/* Left: Engine scores + Stage/Wyckoff */}
        <div className="space-y-4">
          <Card>
            <p className="text-text-secondary text-xs uppercase tracking-wider mb-4">Engine Scores</p>
            <div className="space-y-3">
              <ScoreBar label="Trend (Weinstein)"       score={signal?.trend_score ?? null}     color="#3b82f6" />
              <ScoreBar label="Momentum"                score={signal?.momentum_score ?? null}  color="#8b5cf6" />
              <ScoreBar label="Structure (ICT/Wyckoff)" score={signal?.structure_score ?? null} color="#22c55e" />
              <ScoreBar label="Flow (OBV/CMF)"          score={signal?.flow_score ?? null}      color="#f59e0b" />
              <ScoreBar label="Macro"                   score={signal?.macro_score ?? null}     color="#06b6d4" />
            </div>
          </Card>

          {signal?.stage && (
            <Card>
              <p className="text-text-secondary text-xs uppercase tracking-wider mb-3">Stage & Structure</p>
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-text-secondary">Weinstein Stage</span>
                  <span className="font-mono text-sm font-bold" style={{
                    color: signal.stage.stage === 2 ? "#22c55e" : signal.stage.stage === 4 ? "#e05252" : "#f59e0b"
                  }}>
                    Stage {signal.stage.stage}{signal.stage.sub_stage ? ` (${signal.stage.sub_stage})` : ""}
                  </span>
                </div>
                {signal.stage.description && <p className="text-xs text-text-tertiary">{signal.stage.description}</p>}
                {signal.wyckoff && (
                  <>
                    <div className="flex items-center justify-between pt-2 border-t border-border">
                      <span className="text-xs text-text-secondary">Wyckoff</span>
                      <span className="font-mono text-xs font-bold capitalize">
                        {signal.wyckoff.scheme} · Phase {signal.wyckoff.phase}
                      </span>
                    </div>
                    {signal.wyckoff.events && signal.wyckoff.events.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {signal.wyckoff.events.map((ev, i) => (
                          <span key={i} className="text-[10px] font-mono px-2 py-0.5 rounded bg-profit/10 text-profit">{ev.event}</span>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            </Card>
          )}

          {signal?.ict && (
            <Card>
              <p className="text-text-secondary text-xs uppercase tracking-wider mb-3">ICT / Smart Money</p>
              <div className="space-y-1.5 mb-3">
                {[
                  { label: "Bull OB Respected",  val: signal.ict.bull_ob_respected },
                  { label: "Bear OB Respected",  val: signal.ict.bear_ob_respected },
                  { label: "FVG Below Price",    val: signal.ict.fvg_below_price },
                  { label: "Liq Sweep (Bull)",   val: signal.ict.liquidity_sweep_bull },
                  { label: "MSS Bullish",        val: signal.ict.mss_bull },
                  { label: "MSS Bearish",        val: signal.ict.mss_bear },
                ].map((item) => (
                  <div key={item.label} className="flex items-center gap-2">
                    {item.val ? <CheckCircle2 size={11} className="text-profit" /> : <XCircle size={11} className="text-text-tertiary" />}
                    <span className={`text-xs ${item.val ? "text-text-primary" : "text-text-tertiary"}`}>{item.label}</span>
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-4 gap-2 pt-3 border-t border-border">
                <StatCell label="Bull OBs"  value={String(signal.ict.total_bull_obs ?? 0)}  color="#22c55e" />
                <StatCell label="Bear OBs"  value={String(signal.ict.total_bear_obs ?? 0)}  color="#e05252" />
                <StatCell label="Bull FVGs" value={String(signal.ict.total_bull_fvgs ?? 0)} color="#22c55e" />
                <StatCell label="Bear FVGs" value={String(signal.ict.total_bear_fvgs ?? 0)} color="#e05252" />
              </div>
            </Card>
          )}
        </div>

        {/* Center: Indicators + Early Warnings */}
        <div className="space-y-4">
          {signal?.indicators && (
            <Card>
              <div className="flex items-center gap-2 mb-3">
                <Activity size={14} className="text-text-tertiary" />
                <p className="text-text-secondary text-xs uppercase tracking-wider">Indicators</p>
              </div>
              <div className="grid grid-cols-2 gap-x-6 gap-y-3">
                <StatCell label="RSI (14)"
                  value={`${signal.indicators.rsi?.toFixed(1) ?? "--"} (${signal.indicators.rsi_zone ?? ""})`}
                  color={(signal.indicators.rsi ?? 50) >= 70 ? "#e05252" : (signal.indicators.rsi ?? 50) <= 30 ? "#22c55e" : undefined}
                />
                <StatCell label="MACD"
                  value={`${signal.indicators.macd_bullish ? "Bull" : "Bear"} · ${signal.indicators.macd_hist_direction ?? "--"}`}
                  color={signal.indicators.macd_bullish ? "#22c55e" : "#e05252"}
                />
                <StatCell label="EMA Stack" value={signal.indicators.stack ?? "--"}
                  color={signal.indicators.stack?.includes("bull") ? "#22c55e" : signal.indicators.stack?.includes("bear") ? "#e05252" : undefined}
                />
                <StatCell label="CMF" value={signal.indicators.cmf?.toFixed(3) ?? "--"}
                  color={(signal.indicators.cmf ?? 0) > 0 ? "#22c55e" : "#e05252"}
                />
                <StatCell label="OBV" value={signal.indicators.obv_rising ? "Rising" : "Falling"}
                  color={signal.indicators.obv_rising ? "#22c55e" : "#e05252"}
                />
                <StatCell label="Volume" value={`${signal.indicators.volume_ratio?.toFixed(2) ?? "--"}× avg`}
                  color={signal.indicators.volume_strong ? "#22c55e" : undefined}
                />
                <StatCell label="ATR"
                  value={`$${signal.indicators.atr?.toFixed(2) ?? "--"} (${signal.indicators.atr_pct?.toFixed(1) ?? "--"}%)`}
                />
                <StatCell label="TTM Squeeze"
                  value={signal.indicators.ttm_squeeze_on
                    ? `ON · ${signal.indicators.ttm_squeeze_bars}b · ${signal.indicators.ttm_momentum_direction}`
                    : "OFF"}
                  color={signal.indicators.ttm_squeeze_fired_bull ? "#22c55e"
                    : signal.indicators.ttm_squeeze_fired_bear ? "#e05252"
                    : signal.indicators.ttm_squeeze_on ? "#f59e0b" : undefined}
                />
              </div>
            </Card>
          )}

          {signal?.early_warnings && signal.early_warnings.length > 0 && (
            <Card>
              <div className="flex items-center gap-2 mb-3">
                <AlertTriangle size={14} className="text-yellow-400" />
                <p className="text-text-secondary text-xs uppercase tracking-wider">Early Warning Signals</p>
                <span className="ml-auto text-[10px] font-mono px-2 py-0.5 rounded bg-yellow-400/10 text-yellow-400">
                  {signal.early_warnings.length}
                </span>
              </div>
              <div className="space-y-2">
                {signal.early_warnings.map((w, i) => (
                  <div key={i} className="flex gap-2 p-2 rounded-lg bg-yellow-400/5 border border-yellow-400/10">
                    <Zap size={12} className="text-yellow-400 flex-shrink-0 mt-0.5" />
                    <p className="text-xs text-text-secondary leading-relaxed">{w}</p>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {/* Offline state */}
          {!signal && !loading && (
            <Card>
              <div className="text-center py-8">
                <Activity size={24} className="mx-auto mb-2 opacity-30 text-text-tertiary" />
                <p className="text-text-tertiary text-sm">Start the API server to run analysis</p>
                <p className="font-mono text-[10px] mt-2 text-text-tertiary bg-bg-elevated rounded px-3 py-2 inline-block">
                  .venv_new\Scripts\python -m uvicorn backend.api.simple_server:app --port 8000
                </p>
              </div>
            </Card>
          )}
        </div>

        {/* Right: AI Chat */}
        <div className="space-y-4">
          <AiChat symbol={symbol} analysis={signal} />
        </div>
      </div>

      {/* ── Related context — thickens /intel so you don't have to page-hop
           to see what's being written about the symbol you're analyzing. */}
      <RelatedNewsPanel symbol={symbol} />
    </div>
  );
}
