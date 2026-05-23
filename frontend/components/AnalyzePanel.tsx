"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useAppStore } from "@/store";
import { apiFetch } from "@/lib/api";
import { TradingChart } from "@/components/charts/TradingChart";
import {
  X, Loader2, ArrowUpRight, ArrowDownRight, Activity, Zap,
  CheckCircle2, XCircle, Send, Bot, ChevronDown, ChevronUp,
} from "lucide-react";

interface Signal {
  symbol: string;
  composite_score: number;
  confidence?: number;
  signal_label?: string;
  grade?: string;
  probability?: number;
  signal_conflict?: { type: string; message: string } | null;
  direction?: string;
  entry?: number | null;
  stop?: number | null;
  target?: number | null;
  rr?: string;
  narrative?: string;
  early_warnings?: string[];
  adx?: { adx: number; trending: boolean };
  checklist?: Array<{ label: string; pass: boolean; tag?: string }>;
  stage?: { stage: number; sub_stage?: string };
  wyckoff?: { scheme?: string; phase?: string };
  indicators?: Record<string, unknown>;
}

interface ChatMsg { role: "user" | "assistant"; content: string }

const SIGNAL_COLORS: Record<string, string> = {
  "STRONG LONG": "#22c55e", "LONG": "#22c55e", "WATCH": "#f59e0b",
  "NO TRADE": "#6b7280", "SHORT": "#e05252", "STRONG SHORT": "#e05252",
};

function sigColor(label: string, score: number): string {
  return SIGNAL_COLORS[label] || (score >= 70 ? "#22c55e" : score >= 50 ? "#f59e0b" : "#e05252");
}

export function AnalyzePanel() {
  const symbol = useAppStore(s => s.analyzeSymbol);
  const close = useAppStore(s => s.closeAnalyze);

  const [signal, setSignal] = useState<Signal | null>(null);
  const [loading, setLoading] = useState(false);
  const [showChart, setShowChart] = useState(true);
  const [showChat, setShowChat] = useState(false);
  const [chatMsgs, setChatMsgs] = useState<ChatMsg[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [chatLoading, setChatLoading] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);

  const analyze = useCallback(async (sym: string) => {
    setLoading(true);
    setSignal(null);
    setChatMsgs([]);
    const res = await apiFetch<{ signal: Signal | null }>(`/api/scoring/compute/${sym}?direction=long&tf=1d`);
    if (res?.signal) setSignal(res.signal);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (symbol) analyze(symbol);
  }, [symbol, analyze]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMsgs.length]);

  const sendChat = useCallback(async () => {
    if (!chatInput.trim() || chatLoading || !symbol) return;
    const msg = chatInput.trim();
    setChatInput("");
    setChatLoading(true);
    setChatMsgs(prev => [...prev, { role: "user", content: msg }]);

    const resp = await apiFetch<{ response: string }>("/api/intel/chat", {
      method: "POST",
      body: JSON.stringify({
        message: msg, symbol, analysis: signal,
        history: chatMsgs.slice(-8).map(m => ({ role: m.role, content: m.content })),
      }),
    });

    setChatMsgs(prev => [...prev, { role: "assistant", content: resp?.response || "No response" }]);
    setChatLoading(false);
  }, [chatInput, chatLoading, symbol, signal, chatMsgs]);

  if (!symbol) return null;

  const score = signal?.composite_score ?? 0;
  const label = signal?.signal_label ?? "";
  const color = sigColor(label, score);
  const isBull = label.includes("LONG") || signal?.direction === "bullish";
  const isBear = label.includes("SHORT") || signal?.direction === "bearish";

  return (
    <div className="fixed inset-0 z-[100] flex">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={close} />

      {/* Panel — right side slide-over */}
      <div className="absolute right-0 top-0 bottom-0 w-full max-w-xl bg-bg-card border-l border-border overflow-y-auto animate-slide-up"
        style={{ animationDuration: "200ms" }}>

        {/* Header */}
        <div className="sticky top-0 z-10 bg-bg-card border-b border-border px-5 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="font-heading text-lg font-bold">{symbol}</span>
            {signal?.grade && (
              <span className="text-sm font-heading font-black px-2 py-0.5 rounded-lg" style={{
                color, backgroundColor: `${color}15`, border: `1px solid ${color}30`
              }}>{signal.grade}</span>
            )}
            {signal && (
              <span className="text-xs font-mono px-2 py-0.5 rounded" style={{ color, backgroundColor: `${color}15` }}>
                {label}
              </span>
            )}
          </div>
          <button onClick={close} className="p-1.5 rounded-lg hover:bg-bg-elevated text-text-tertiary hover:text-text-primary">
            <X size={18} />
          </button>
        </div>

        {/* Chart toggle */}
        <div className="px-5 pt-3">
          <button onClick={() => setShowChart(p => !p)}
            className="flex items-center gap-1 text-[10px] font-mono text-text-tertiary hover:text-text-secondary mb-2">
            {showChart ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
            {showChart ? "Hide chart" : "Show chart"}
          </button>
          {showChart && (
            <div className="rounded-lg overflow-hidden border border-border mb-4" style={{ height: 300 }}>
              <TradingChart symbol={symbol} height={300} showTimeframes />
            </div>
          )}
        </div>

        {/* Loading */}
        {loading && (
          <div className="flex items-center justify-center gap-2 py-12 text-text-tertiary">
            <Loader2 size={16} className="animate-spin" />
            <span className="text-sm">Analyzing {symbol}...</span>
          </div>
        )}

        {/* Signal Card */}
        {signal && !loading && (
          <div className="px-5 pb-4 space-y-4">
            {/* Score row */}
            <div className="flex items-center gap-4 flex-wrap">
              <div className="flex items-center gap-2">
                {isBull ? <ArrowUpRight size={18} style={{ color }} /> :
                 isBear ? <ArrowDownRight size={18} style={{ color }} /> :
                 <Activity size={18} style={{ color }} />}
                <span className="font-mono text-3xl font-bold" style={{ color }}>{score.toFixed(0)}</span>
                <span className="text-text-tertiary">/100</span>
              </div>
              {signal.probability != null && (
                <div className="text-center">
                  <p className="text-[9px] text-text-tertiary font-mono">PROB</p>
                  <p className="font-mono text-sm font-bold" style={{ color }}>{signal.probability.toFixed(0)}%</p>
                </div>
              )}
              <div className="text-center">
                <p className="text-[9px] text-text-tertiary font-mono">CONF</p>
                <p className="font-mono text-sm font-bold" style={{ color }}>{(signal.confidence ?? score).toFixed(0)}%</p>
              </div>
              {signal.adx && (
                <div className="text-center">
                  <p className="text-[9px] text-text-tertiary font-mono">ADX</p>
                  <p className="font-mono text-sm font-bold" style={{ color: signal.adx.trending ? "#22c55e" : "#f59e0b" }}>
                    {signal.adx.adx.toFixed(0)}
                  </p>
                </div>
              )}
            </div>

            {/* Entry / Stop / Target */}
            {signal.entry != null && (
              <div className="grid grid-cols-4 gap-3">
                {[
                  { label: "Entry", value: signal.entry, color: "#22c55e", sub: "market" },
                  { label: "Stop", value: signal.stop, color: "#e05252", sub: `${signal.stop && signal.entry ? ((Math.abs(signal.entry - signal.stop) / signal.entry) * 100).toFixed(1) : "?"}%` },
                  { label: "Target", value: signal.target, color: "#3b82f6", sub: `${signal.target && signal.entry ? ((Math.abs(signal.target - signal.entry) / signal.entry) * 100).toFixed(1) : "?"}%` },
                  { label: "R:R", value: null, color: "#f59e0b", sub: signal.rr ?? "2:1" },
                ].map(item => (
                  <div key={item.label} className="bg-bg-elevated/50 rounded-lg p-2.5 text-center">
                    <p className="text-[9px] text-text-tertiary font-mono uppercase">{item.label}</p>
                    <p className="font-mono text-sm font-bold mt-0.5" style={{ color: item.color }}>
                      {item.value != null ? `$${item.value.toFixed(2)}` : item.sub}
                    </p>
                    {item.value != null && <p className="text-[9px] text-text-tertiary">{item.sub}</p>}
                  </div>
                ))}
              </div>
            )}

            {/* Signal Conflict */}
            {signal.signal_conflict && (
              <div className="p-3 rounded-lg" style={{ background: "#f59e0b10", border: "1px solid #f59e0b25" }}>
                <div className="flex items-start gap-2">
                  <Zap size={13} className="text-yellow-400 flex-shrink-0 mt-0.5" />
                  <p className="text-xs text-text-secondary leading-relaxed">{signal.signal_conflict.message}</p>
                </div>
              </div>
            )}

            {/* Narrative */}
            {signal.narrative && (
              <p className="text-xs text-text-secondary leading-relaxed">{signal.narrative}</p>
            )}

            {/* Checklist */}
            {signal.checklist && signal.checklist.length > 0 && (
              <div className="space-y-1">
                {[...signal.checklist].sort((a, b) => (b.pass ? 1 : 0) - (a.pass ? 1 : 0)).slice(0, 8).map((item, i) => {
                  const tag = item.tag ?? (item.pass ? "CONFIRM" : "FAIL");
                  return (
                    <div key={i} className="flex items-center gap-2">
                      {item.pass
                        ? <CheckCircle2 size={11} style={{ color: tag === "LEADING" ? "#a855f7" : color }} />
                        : <XCircle size={11} className="text-text-tertiary" />}
                      <span className={`text-xs flex-1 ${item.pass ? "text-text-primary" : "text-text-tertiary"}`}>{item.label}</span>
                      <span className={`text-[8px] font-mono px-1 py-0.5 rounded ${
                        tag === "LEADING" ? "bg-purple-500/15 text-purple-400" :
                        tag === "WARNING" ? "bg-yellow-400/10 text-yellow-400" :
                        tag === "CONFIRM" ? "" : "bg-bg-elevated text-text-tertiary"
                      }`} style={tag === "CONFIRM" ? { backgroundColor: `${color}15`, color } : undefined}>
                        {tag}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Early warnings */}
            {signal.early_warnings && signal.early_warnings.length > 0 && (
              <div className="space-y-1.5">
                {signal.early_warnings.map((w, i) => (
                  <div key={i} className="flex gap-2 p-2 rounded-lg bg-yellow-400/5 border border-yellow-400/10">
                    <Zap size={11} className="text-yellow-400 flex-shrink-0 mt-0.5" />
                    <p className="text-[11px] text-text-secondary leading-relaxed">{w}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* AI Chat */}
        <div className="px-5 pb-5 border-t border-border mt-2 pt-3">
          <button onClick={() => setShowChat(p => !p)}
            className="flex items-center gap-2 text-xs font-mono text-text-tertiary hover:text-text-secondary mb-2">
            <Bot size={12} />
            AI Assistant
            {showChat ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
          </button>

          {showChat && (
            <div className="space-y-2">
              <div className="max-h-48 overflow-y-auto space-y-2">
                {chatMsgs.map((m, i) => (
                  <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                    <div className={`max-w-[85%] rounded-xl px-3 py-2 text-xs leading-relaxed ${
                      m.role === "user" ? "bg-blue-500/10 text-blue-300" : "bg-bg-elevated text-text-primary"
                    }`}>{m.content}</div>
                  </div>
                ))}
                {chatLoading && (
                  <div className="flex justify-start">
                    <div className="bg-bg-elevated rounded-xl px-3 py-2">
                      <Loader2 size={12} className="animate-spin text-text-tertiary" />
                    </div>
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>
              <div className="flex gap-2">
                <input value={chatInput} onChange={e => setChatInput(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter") sendChat(); }}
                  placeholder={`Ask about ${symbol}...`}
                  className="flex-1 bg-bg-elevated rounded-lg px-3 py-2 text-xs outline-none border border-transparent focus:border-blue-500/30 placeholder:text-text-tertiary" />
                <button onClick={sendChat} disabled={chatLoading || !chatInput.trim()}
                  className="p-2 rounded-lg bg-blue-500/10 text-blue-400 hover:bg-blue-500/20 disabled:opacity-30">
                  <Send size={13} />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
