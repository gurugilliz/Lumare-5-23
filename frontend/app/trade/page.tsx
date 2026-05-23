"use client";

import { useEffect, useState, useCallback, useRef, useMemo, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { PriceDisplay } from "@/components/ui/PriceDisplay";
import { TradingChart } from "@/components/charts/TradingChart";
import { VerdictCard } from "@/components/VerdictCard";
import { OrderTicket, type OrderPrefill } from "@/components/OrderTicket";
import { FibLevelsPanel } from "@/components/FibLevelsPanel";
import { usePriceStream } from "@/hooks/usePriceStream";
import { useAppStore } from "@/store";
import {
  apiFetch,
  API_BASE,
  formatCurrency,
  formatNumber,
  type PortfolioSummary,
  type TradeRecord,
  type SignalScore,
} from "@/lib/api";
import {
  ArrowUpRight,
  ArrowDownRight,
  ChevronDown,
  ChevronUp,
  TrendingUp,
  TrendingDown,
  Activity,
  Layers,
  BarChart3,
  Globe,
  BookOpen,
  Pause,
  Play,
  Brain,
  Loader2,
  X,
  Send,
  Bot,
  CheckCircle2,
  XCircle,
  Shield,
  Clock,
  GripHorizontal,
} from "lucide-react";

// ── Symbol configs ────────────────────────────────────────────────────────
const CRYPTO_SYMBOLS = [
  { value: "BTCUSDT", label: "BTC/USDT", type: "crypto" },
  { value: "ETHUSDT", label: "ETH/USDT", type: "crypto" },
  { value: "SOLUSDT", label: "SOL/USDT", type: "crypto" },
  { value: "XRPUSDT", label: "XRP/USDT", type: "crypto" },
  { value: "ADAUSDT", label: "ADA/USDT", type: "crypto" },
  { value: "AVAXUSDT", label: "AVAX/USDT", type: "crypto" },
];

const EQUITY_SYMBOLS = [
  { value: "SPY", label: "SPY", type: "equity" },
  { value: "QQQ", label: "QQQ", type: "equity" },
  { value: "AAPL", label: "AAPL", type: "equity" },
  { value: "TSLA", label: "TSLA", type: "equity" },
  { value: "NVDA", label: "NVDA", type: "equity" },
  { value: "AMZN", label: "AMZN", type: "equity" },
  { value: "MSFT", label: "MSFT", type: "equity" },
  { value: "META", label: "META", type: "equity" },
  { value: "AMD", label: "AMD", type: "equity" },
  { value: "GOOGL", label: "GOOGL", type: "equity" },
];

const ALL_SYMBOLS = [...CRYPTO_SYMBOLS, ...EQUITY_SYMBOLS];

// ── Order book symbol config ──────────────────────────────────────────────
// NOTE: tickSize/lotStep are exchange specifications. basePrice is ONLY a
// last-resort fallback for the demo-book visualization when no live price
// is available from the WebSocket. The book/tape generator anchors to the
// real-time price from priceMap whenever possible.
const OB_SYMBOL_CONFIG: Record<string, { fallbackPrice: number; tickSize: number; lotStep: number }> = {
  BTCUSDT: { fallbackPrice: 67000, tickSize: 0.01, lotStep: 0.001 },
  ETHUSDT: { fallbackPrice: 3500, tickSize: 0.01, lotStep: 0.01 },
  SOLUSDT: { fallbackPrice: 150, tickSize: 0.01, lotStep: 0.1 },
  XRPUSDT: { fallbackPrice: 0.50, tickSize: 0.0001, lotStep: 1 },
  ADAUSDT: { fallbackPrice: 0.45, tickSize: 0.0001, lotStep: 1 },
  AVAXUSDT: { fallbackPrice: 35, tickSize: 0.01, lotStep: 0.1 },
  SPY: { fallbackPrice: 520, tickSize: 0.01, lotStep: 1 },
  QQQ: { fallbackPrice: 450, tickSize: 0.01, lotStep: 1 },
  AAPL: { fallbackPrice: 180, tickSize: 0.01, lotStep: 1 },
  TSLA: { fallbackPrice: 250, tickSize: 0.01, lotStep: 1 },
  NVDA: { fallbackPrice: 850, tickSize: 0.01, lotStep: 1 },
  AMZN: { fallbackPrice: 185, tickSize: 0.01, lotStep: 1 },
  MSFT: { fallbackPrice: 420, tickSize: 0.01, lotStep: 1 },
  META: { fallbackPrice: 500, tickSize: 0.01, lotStep: 1 },
  AMD: { fallbackPrice: 165, tickSize: 0.01, lotStep: 1 },
  GOOGL: { fallbackPrice: 155, tickSize: 0.01, lotStep: 1 },
};

const GROUPINGS = [0.01, 0.1, 1, 10, 100];

// ── Signal color helper ──────────────────────────────────────────────────
const SIGNAL_COLORS: Record<string, string> = {
  "STRONG LONG":  "#22c55e",
  "LONG":         "#22c55e",
  "WATCH":        "#f59e0b",
  "NO TRADE":     "#6b7280",
  "SHORT":        "#e05252",
  "STRONG SHORT": "#e05252",
};

function sigColor(label: string, score: number): string {
  if (SIGNAL_COLORS[label]) return SIGNAL_COLORS[label];
  return score >= 70 ? "#22c55e" : score >= 50 ? "#f59e0b" : "#e05252";
}

// ── Order Book Types ──────────────────────────────────────────────────────
interface OrderLevel {
  price: number;
  size: number;
  total: number;
}

interface TapeEntry {
  id: number;
  time: string;
  price: number;
  size: number;
  side: "buy" | "sell";
  notional: number;
}

// ── Analysis Types ───────────────────────────────────────────────────────
interface AnalysisSignal {
  symbol: string;
  composite_score: number;
  confidence?: number;
  signal_label?: string;
  entry?: number | null;
  stop?: number | null;
  target?: number | null;
  rr?: string;
  narrative?: string;
  checklist?: Array<{ label: string; pass: boolean; tag?: string }>;
  direction?: string | null;
  adx?: { adx: number; trending: boolean } | null;
}

interface ChatMsg { role: "user" | "assistant"; content: string }

// ── Mock data generators ──────────────────────────────────────────────────
let tapeIdCounter = 0;

function generateOrderBook(
  basePrice: number,
  tickSize: number,
  grouping: number,
  levels: number
): { bids: OrderLevel[]; asks: OrderLevel[] } {
  const mid = Math.round(basePrice / grouping) * grouping;
  const spreadTicks = Math.max(1, Math.round((basePrice * 0.0001) / grouping));
  const bestBid = mid - spreadTicks * grouping;
  const bestAsk = mid + spreadTicks * grouping;

  const bids: OrderLevel[] = [];
  let bidTotal = 0;
  for (let i = 0; i < levels; i++) {
    const price = bestBid - i * grouping;
    const distFactor = 1 + i * 0.15;
    const size = parseFloat(
      (Math.random() * 5 * distFactor + 0.5).toFixed(
        grouping >= 1 ? 0 : grouping >= 0.1 ? 1 : 3
      )
    );
    bidTotal += size;
    bids.push({ price: parseFloat(price.toFixed(8)), size, total: parseFloat(bidTotal.toFixed(4)) });
  }

  const asks: OrderLevel[] = [];
  let askTotal = 0;
  for (let i = 0; i < levels; i++) {
    const price = bestAsk + i * grouping;
    const distFactor = 1 + i * 0.15;
    const size = parseFloat(
      (Math.random() * 5 * distFactor + 0.5).toFixed(
        grouping >= 1 ? 0 : grouping >= 0.1 ? 1 : 3
      )
    );
    askTotal += size;
    asks.push({ price: parseFloat(price.toFixed(8)), size, total: parseFloat(askTotal.toFixed(4)) });
  }

  return { bids, asks };
}

function mutateBook(
  book: { bids: OrderLevel[]; asks: OrderLevel[] },
  grouping: number
): { bids: OrderLevel[]; asks: OrderLevel[] } {
  const mutateSide = (levels: OrderLevel[]): OrderLevel[] => {
    let cumulative = 0;
    return levels.map((lvl) => {
      const delta = (Math.random() - 0.5) * lvl.size * 0.3;
      const newSize = Math.max(0.001, lvl.size + delta);
      const rounded = parseFloat(
        newSize.toFixed(grouping >= 1 ? 0 : grouping >= 0.1 ? 1 : 3)
      );
      cumulative += rounded;
      return { ...lvl, size: rounded, total: parseFloat(cumulative.toFixed(4)) };
    });
  };
  return { bids: mutateSide(book.bids), asks: mutateSide(book.asks) };
}

function generateTapeEntry(basePrice: number, lotStep: number): TapeEntry {
  const now = new Date();
  const side: "buy" | "sell" = Math.random() > 0.48 ? "buy" : "sell";
  const priceOffset = (Math.random() - 0.5) * basePrice * 0.0005;
  const price = parseFloat((basePrice + priceOffset).toFixed(2));

  const u = Math.random();
  let rawSize: number;
  if (u > 0.995) rawSize = 50 + Math.random() * 200;
  else if (u > 0.97) rawSize = 10 + Math.random() * 40;
  else if (u > 0.85) rawSize = 2 + Math.random() * 8;
  else rawSize = 0.01 + Math.random() * 2;

  const size = parseFloat((rawSize * lotStep).toFixed(lotStep >= 1 ? 0 : 3));
  const notional = price * size;

  const ms = String(now.getMilliseconds()).padStart(3, "0");
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(
    now.getMinutes()
  ).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}.${ms}`;

  return { id: ++tapeIdCounter, time, price, size, side, notional };
}

// ── Price formatters ──────────────────────────────────────────────────────
function obFormatPrice(price: number, grouping: number): string {
  if (grouping >= 1) return price.toFixed(0);
  if (grouping >= 0.1) return price.toFixed(1);
  return price.toFixed(2);
}

function obFormatSize(size: number, lotStep: number): string {
  if (lotStep >= 1) return size.toFixed(0);
  return size.toFixed(3);
}

function obFormatNotional(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

// ── Main page ─────────────────────────────────────────────────────────────
export default function TradePage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-bg-primary p-8 text-text-tertiary">Loading...</div>}>
      <TradePageInner />
    </Suspense>
  );
}

function TradePageInner() {
  const searchParams = useSearchParams();
  const initialSymbol = searchParams.get("symbol") || "BTCUSDT";
  const openAnalyze = useAppStore((s) => s.openAnalyze);

  const [mode, setMode] = useState<"paper" | "live">("paper");
  const [portfolio, setPortfolio] = useState<PortfolioSummary | null>(null);
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const [symbol, setSymbol] = useState(initialSymbol);
  const [signal, setSignal] = useState<SignalScore | null>(null);
  const [symbolDropdownOpen, setSymbolDropdownOpen] = useState(false);
  const { priceMap, connected } = usePriceStream();

  // Chart height — FIXED. Previously had a drag handle that users triggered
  // accidentally, scrunching the chart. Pinned at a comfortable 620px so
  // candles, volume, and indicators always render without flicker.
  const chartHeight = 620;

  // Order book state
  const [showOrderBook, setShowOrderBook] = useState(false);
  const [grouping, setGrouping] = useState(0.01);
  const [showGroupDropdown, setShowGroupDropdown] = useState(false);
  const [tapePaused, setTapePaused] = useState(false);
  const [book, setBook] = useState<{ bids: OrderLevel[]; asks: OrderLevel[] }>({ bids: [], asks: [] });
  const [tape, setTape] = useState<TapeEntry[]>([]);
  const [buyVol, setBuyVol] = useState(0);
  const [sellVol, setSellVol] = useState(0);
  const [blockCount, setBlockCount] = useState(0);

  // AI Analysis state
  const [analysis, setAnalysis] = useState<AnalysisSignal | null>(null);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [showAnalysis, setShowAnalysis] = useState(false);

  // AI Chat state
  const [chatMessages, setChatMessages] = useState<ChatMsg[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [chatSending, setChatSending] = useState(false);

  // Phase 2: order ticket modal
  const [orderTicketOpen, setOrderTicketOpen] = useState(false);
  const [orderPrefill, setOrderPrefill] = useState<OrderPrefill | null>(null);
  const openOrderTicket = useCallback((sig: any) => {
    const dir = (sig?.direction ?? "").toLowerCase();
    const label = (sig?.signal_label ?? "") as string;
    const isSell = dir === "bearish" || label.includes("SHORT");
    setOrderPrefill({
      symbol,
      side: isSell ? "sell" : "buy",
      entry: sig?.entry ?? null,
      stop: sig?.stop ?? null,
      target: sig?.target ?? null,
      signal_score: sig?.composite_score ?? sig?.score ?? null,
      signal_label: sig?.signal_label ?? null,
      source: "verdict_card",
    });
    setOrderTicketOpen(true);
  }, [symbol]);
  const chatBottomRef = useRef<HTMLDivElement>(null);

  const tapeRef = useRef<HTMLDivElement>(null);
  const tapePausedRef = useRef(false);
  const symbolRef = useRef(symbol);

  const currentPrice = priceMap.get(symbol)?.price;
  const priceData = priceMap.get(symbol);
  const symbolInfo = ALL_SYMBOLS.find((s) => s.value === symbol);

  const obConfig = OB_SYMBOL_CONFIG[symbol] ?? { fallbackPrice: 100, tickSize: 0.01, lotStep: 1 };
  // Real-time price drives the synthetic depth — keeps the demo book honest
  // about where price actually is. Falls back to a coarse static price only
  // until the WS hydrates.
  const obAnchorPrice = currentPrice ?? obConfig.fallbackPrice;
  const obIsLive = currentPrice !== undefined;

  // Keep refs in sync
  useEffect(() => { tapePausedRef.current = tapePaused; }, [tapePaused]);
  useEffect(() => { symbolRef.current = symbol; }, [symbol]);

  // Scroll chat on new messages
  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMessages]);

  // (chart resize handlers removed — chart height is now fixed at 620px)

  // Fetch portfolio/signal data
  const fetchData = useCallback(async () => {
    const [portData, tradeData, signalData] = await Promise.all([
      apiFetch<PortfolioSummary>("/api/portfolio/summary"),
      apiFetch<{ trades: TradeRecord[] }>("/api/portfolio/trades?days=30"),
      apiFetch<{ signal: SignalScore | null }>(`/api/scoring/compute/${symbol}?direction=long`),
    ]);
    if (portData) setPortfolio(portData);
    if (tradeData) setTrades(tradeData.trades || []);
    if (signalData?.signal) setSignal(signalData.signal);
  }, [symbol]);

  // Poll every 10s while the tab is visible. Pause on tab-hidden so we
  // don't burn API quota + rate limit on a background tab the user left
  // open yesterday. Re-fetch immediately on visibility return so the view
  // is current when the user flips back.
  useEffect(() => {
    fetchData();
    let interval: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (interval !== null) return;
      interval = setInterval(fetchData, 10_000);
    };
    const stop = () => {
      if (interval !== null) { clearInterval(interval); interval = null; }
    };
    const onVis = () => {
      if (document.visibilityState === "visible") { fetchData(); start(); }
      else stop();
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVis);
    return () => { stop(); document.removeEventListener("visibilitychange", onVis); };
  }, [fetchData]);

  // Run AI analysis
  const runAnalysis = useCallback(async () => {
    setAnalysisLoading(true);
    setShowAnalysis(true);
    try {
      const res = await apiFetch<{ signal: AnalysisSignal | null }>(
        `/api/scoring/compute/${symbol}?direction=long&tf=1d`
      );
      if (res?.signal) {
        setAnalysis(res.signal);
      }
    } catch {
      // silently fail
    }
    setAnalysisLoading(false);
  }, [symbol]);

  // Reset analysis when symbol changes
  useEffect(() => {
    setAnalysis(null);
    setShowAnalysis(false);
    setChatMessages([]);
  }, [symbol]);

  // AI Chat send — surfaces both network AND HTTP errors to the chat stream
  // (previously a non-200 response silently dropped the user's message).
  const sendChat = useCallback(async () => {
    const msg = chatInput.trim();
    if (!msg || chatSending) return;
    setChatInput("");
    setChatMessages((prev) => [...prev, { role: "user", content: msg }]);
    setChatSending(true);
    try {
      const res = await fetch(`${API_BASE}/api/intel/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: msg, symbol, analysis, history: chatMessages }),
      });
      if (res.ok) {
        const data = await res.json();
        setChatMessages((prev) => [...prev, { role: "assistant", content: data.response }]);
      } else {
        let detail = `HTTP ${res.status}`;
        try {
          const body = await res.json();
          if (body?.detail) detail = String(body.detail);
        } catch { /* no body */ }
        setChatMessages((prev) => [
          ...prev,
          { role: "assistant", content: `AI service returned an error: ${detail}` },
        ]);
      }
    } catch (exc: any) {
      setChatMessages((prev) => [
        ...prev,
        { role: "assistant", content: `Connection error — ${exc?.message ?? "is the backend running?"}` },
      ]);
    }
    setChatSending(false);
  }, [chatInput, chatSending, symbol, analysis, chatMessages]);

  // Initialize order book & tape on symbol/grouping change (only when visible)
  useEffect(() => {
    if (!showOrderBook) return;
    const cfg = OB_SYMBOL_CONFIG[symbol] ?? { fallbackPrice: 100, tickSize: 0.01, lotStep: 1 };
    const anchor = currentPrice ?? cfg.fallbackPrice;
    const initial = generateOrderBook(anchor, cfg.tickSize, grouping, 20);
    setBook(initial);
    setTape([]);
    setBuyVol(0);
    setSellVol(0);
    setBlockCount(0);
    tapeIdCounter = 0;

    const seed: TapeEntry[] = [];
    for (let i = 0; i < 30; i++) {
      seed.push(generateTapeEntry(anchor, cfg.lotStep));
    }
    setTape(seed);
    let bv = 0, sv = 0, bc = 0;
    seed.forEach((e) => {
      if (e.side === "buy") bv += e.notional;
      else sv += e.notional;
      if (e.notional >= 100_000) bc++;
    });
    setBuyVol(bv);
    setSellVol(sv);
    setBlockCount(bc);
    // currentPrice intentionally excluded — re-centering happens in the mutation
    // interval below to avoid resetting the book on every WS tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, grouping, showOrderBook]);

  // Order book mutation interval — re-anchors to live mid-price when WS price drifts
  useEffect(() => {
    if (!showOrderBook) return;
    const iv = setInterval(() => {
      setBook((prev) => {
        const cfg = OB_SYMBOL_CONFIG[symbolRef.current] ?? { fallbackPrice: 100, tickSize: 0.01, lotStep: 1 };
        const livePrice = priceMap.get(symbolRef.current)?.price;
        if (livePrice !== undefined && prev.bids.length > 0) {
          const currentMid = (prev.bids[0].price + prev.asks[0].price) / 2;
          const drift = Math.abs(livePrice - currentMid);
          // Re-center book when live price drifts more than half a grouping tick
          if (drift > grouping * 0.5) {
            return generateOrderBook(livePrice, cfg.tickSize, grouping, 20);
          }
        }
        return mutateBook(prev, grouping);
      });
    }, 500);
    return () => clearInterval(iv);
  }, [grouping, symbol, showOrderBook, priceMap]);

  // Tape stream — anchors each synthetic print to the live WS price
  useEffect(() => {
    if (!showOrderBook) return;
    let timeout: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (!tapePausedRef.current) {
        const sym = symbolRef.current;
        const cfg = OB_SYMBOL_CONFIG[sym] ?? { fallbackPrice: 100, tickSize: 0.01, lotStep: 1 };
        const anchor = priceMap.get(sym)?.price ?? cfg.fallbackPrice;
        const entry = generateTapeEntry(anchor, cfg.lotStep);
        setTape((prev) => [entry, ...prev].slice(0, 200));
        if (entry.side === "buy") setBuyVol((v) => v + entry.notional);
        else setSellVol((v) => v + entry.notional);
        if (entry.notional >= 100_000) setBlockCount((c) => c + 1);
      }
      timeout = setTimeout(tick, 200 + Math.random() * 300);
    };
    timeout = setTimeout(tick, 200);
    return () => clearTimeout(timeout);
  }, [symbol, showOrderBook]);

  // Derived order book stats
  const spread = useMemo(() => {
    if (!book.bids.length || !book.asks.length) return { price: 0, pct: 0 };
    const s = book.asks[0].price - book.bids[0].price;
    const mid = (book.asks[0].price + book.bids[0].price) / 2;
    return { price: s, pct: (s / mid) * 100 };
  }, [book]);

  const vwap = useMemo(() => {
    if (!tape.length) return 0;
    let sumPV = 0, sumV = 0;
    tape.forEach((t) => { sumPV += t.price * t.size; sumV += t.size; });
    return sumV > 0 ? sumPV / sumV : 0;
  }, [tape]);

  const totalBidDepth = useMemo(() => book.bids.reduce((s, l) => s + l.size, 0), [book.bids]);
  const totalAskDepth = useMemo(() => book.asks.reduce((s, l) => s + l.size, 0), [book.asks]);
  const imbalance = useMemo(() => {
    const total = totalBidDepth + totalAskDepth;
    return total > 0 ? ((totalBidDepth - totalAskDepth) / total) * 100 : 0;
  }, [totalBidDepth, totalAskDepth]);

  const maxTotal = useMemo(() => {
    const maxBid = book.bids.length ? book.bids[book.bids.length - 1].total : 1;
    const maxAsk = book.asks.length ? book.asks[book.asks.length - 1].total : 1;
    return Math.max(maxBid, maxAsk);
  }, [book]);

  const buyRatio = useMemo(() => {
    const total = buyVol + sellVol;
    return total > 0 ? (buyVol / total) * 100 : 50;
  }, [buyVol, sellVol]);

  const composite = signal?.composite_score ?? 0;
  const signalColor = composite >= 70 ? "#22c55e" : composite >= 50 ? "#f59e0b" : "#ef4444";
  const direction = signal?.direction ?? "neutral";

  const winningTrades = trades.filter((t) => (t.pnl ?? 0) > 0);
  const winRate = trades.length > 0 ? ((winningTrades.length / trades.length) * 100).toFixed(1) : "--";

  // Analysis panel derived values
  const aScore = analysis?.composite_score ?? 0;
  const aConfidence = analysis?.confidence ?? aScore;
  const aLabel = analysis?.signal_label ?? (aScore >= 65 ? "LONG" : aScore >= 55 ? "WATCH" : "NO TRADE");
  const aColor = sigColor(aLabel, aScore);
  const aIsBull = aLabel.includes("LONG") || analysis?.direction === "bullish";
  const aIsBear = aLabel.includes("SHORT") || analysis?.direction === "bearish";
  const aReasons = analysis?.checklist
    ? [...analysis.checklist].sort((a, b) => (b.pass ? 1 : 0) - (a.pass ? 1 : 0))
    : [];

  // Realized P&L from portfolio
  const realizedPnl = portfolio?.realized_pnl ?? null;

  return (
    <div className="min-h-screen bg-bg-primary text-text-primary">
      <div className="max-w-[1600px] mx-auto px-4 lg:px-6 py-4 space-y-4">

        {/* ── 1. Header Row ─────────────────────────────────────────── */}
        <header className="flex items-center justify-between flex-wrap gap-4">
          {/* Left: Symbol selector + price */}
          <div className="flex items-center gap-6">
            {/* Symbol dropdown */}
            <div className="relative">
              <button
                onClick={() => setSymbolDropdownOpen((v) => !v)}
                className="flex items-center gap-2 group"
              >
                <span className="font-heading text-2xl font-bold tracking-tight text-white">
                  {symbolInfo?.label ?? symbol}
                </span>
                <ChevronDown
                  size={16}
                  className={`text-text-tertiary group-hover:text-white transition-colors ${symbolDropdownOpen ? "rotate-180" : ""}`}
                />
              </button>
              {symbolDropdownOpen && (
                <div className="absolute left-0 top-full mt-2 z-50 bg-bg-card border border-white/[0.06] rounded-xl py-2 min-w-[200px] shadow-2xl">
                  <p className="text-[10px] uppercase tracking-wider text-text-tertiary px-3 py-1">Crypto</p>
                  {CRYPTO_SYMBOLS.map((s) => (
                    <button
                      key={s.value}
                      onClick={() => { setSymbol(s.value); setSymbolDropdownOpen(false); }}
                      className={`w-full text-left px-3 py-1.5 text-sm font-mono hover:bg-white/[0.04] transition-colors ${
                        s.value === symbol ? "text-[#8b5cf6]" : "text-white/70"
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                  <div className="border-t border-white/[0.06] my-1" />
                  <p className="text-[10px] uppercase tracking-wider text-text-tertiary px-3 py-1">Equities</p>
                  {EQUITY_SYMBOLS.map((s) => (
                    <button
                      key={s.value}
                      onClick={() => { setSymbol(s.value); setSymbolDropdownOpen(false); }}
                      className={`w-full text-left px-3 py-1.5 text-sm font-mono hover:bg-white/[0.04] transition-colors ${
                        s.value === symbol ? "text-[#8b5cf6]" : "text-white/70"
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Current price + 24h change */}
            <div className="flex items-baseline gap-3">
              <span className="font-mono text-xl font-bold text-white">
                {currentPrice ? `$${formatNumber(currentPrice)}` : "--"}
              </span>
              {priceData?.change_24h != null && (
                <span className={`font-mono text-sm font-semibold flex items-center gap-1 ${
                  priceData.change_24h >= 0 ? "text-[#22c55e]" : "text-[#e05252]"
                }`}>
                  {priceData.change_24h >= 0 ? <TrendingUp size={13} /> : <TrendingDown size={13} />}
                  {priceData.change_24h >= 0 ? "+" : ""}{priceData.change_24h.toFixed(2)}%
                </span>
              )}
              {connected && (
                <span className="flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#22c55e] animate-pulse" />
                  <span className="text-[10px] text-text-tertiary font-mono">LIVE</span>
                </span>
              )}
            </div>
          </div>

          {/* Right: Controls */}
          <div className="flex items-center gap-2">
            {/* Mode pill */}
            <div className="flex bg-bg-card rounded-lg overflow-hidden border border-white/[0.06]">
              {(["paper", "live"] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setMode(m)}
                  className={`px-4 py-1.5 text-[11px] font-mono uppercase tracking-wider transition-colors ${
                    mode === m
                      ? m === "live"
                        ? "bg-[#e05252]/15 text-[#e05252]"
                        : "bg-[#8b5cf6]/15 text-[#8b5cf6]"
                      : "text-text-tertiary hover:text-white/60"
                  }`}
                >
                  {m === "live" && <Shield size={10} className="inline mr-1 -mt-0.5" />}
                  {m}
                </button>
              ))}
            </div>

            {/* Analyze button */}
            <button
              onClick={() => {
                openAnalyze(symbol);
                runAnalysis();
              }}
              disabled={analysisLoading}
              className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-[11px] font-mono uppercase tracking-wider transition-all border ${
                showAnalysis && analysis
                  ? "bg-[#8b5cf6]/15 text-[#8b5cf6] border-[#8b5cf6]/30"
                  : "bg-bg-card text-text-tertiary border-white/[0.06] hover:text-white hover:border-[#8b5cf6]/30"
              }`}
            >
              {analysisLoading ? <Loader2 size={12} className="animate-spin" /> : <Brain size={12} />}
              Analyze
            </button>

            {/* Order Book toggle */}
            <button
              onClick={() => setShowOrderBook((v) => !v)}
              className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-[11px] font-mono uppercase tracking-wider transition-all border ${
                showOrderBook
                  ? "bg-[#8b5cf6]/15 text-[#8b5cf6] border-[#8b5cf6]/30"
                  : "bg-bg-card text-text-tertiary border-white/[0.06] hover:text-white hover:border-white/10"
              }`}
            >
              <BookOpen size={12} />
              Order Book
            </button>
          </div>
        </header>

        {/* ── 1b. Verdict Card (persistent, always-visible, passes 3-second test) ── */}
        <VerdictCard
          symbol={symbol}
          onAction={() => { openAnalyze(symbol); runAnalysis(); }}
          actionLabel="Analyze →"
          onSecondaryAction={(sig) => openOrderTicket(sig)}
          secondaryLabel="Stage Order"
        />

        {/* Order ticket modal (Phase 2 — signal-to-execute loop) */}
        <OrderTicket
          open={orderTicketOpen}
          onClose={() => setOrderTicketOpen(false)}
          prefill={orderPrefill}
          onFilled={() => {
            // keep modal open to show success; user can "Done" to close
          }}
        />

        {/* ── 2. Chart (fixed height to avoid accidental scrunching) ───── */}
        {/* Desktop: 620px. Mobile: 420px so the verdict + order-ticket stay */}
        {/* visible without scroll-chasing. */}
        <div className="bg-bg-card rounded-xl overflow-hidden border border-white/[0.04]">
          <div className="h-[420px] sm:h-[620px] flex flex-col">
            <TradingChart symbol={symbol} initialTimeframe="1H" showTimeframes showVolume fullscreenable />
          </div>
        </div>

        {/* ── 2b. Auto-Fibonacci levels panel (matches pinescripts/auto_fib.pine) ── */}
        <FibLevelsPanel symbol={symbol} defaultLookback={60} defaultOpen={false} />

        {/* ── 3. Quick Stats Row ──────────────────────────────────── */}
        <div className="flex gap-3 overflow-x-auto pb-1 scrollbar-none">
          {/* Bid / Ask */}
          <div className="bg-bg-card rounded-xl px-4 py-3 min-w-[160px] flex-shrink-0 border border-white/[0.04]">
            <p className="text-[10px] uppercase tracking-wider text-text-tertiary mb-1.5">Bid / Ask</p>
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-sm font-semibold text-[#22c55e]">
                {priceData?.bid ? `$${formatNumber(priceData.bid)}` : "--"}
              </span>
              <span className="text-[10px] text-[#333]">/</span>
              <span className="font-mono text-sm font-semibold text-[#e05252]">
                {priceData?.ask ? `$${formatNumber(priceData.ask)}` : "--"}
              </span>
            </div>
            {priceData?.bid && priceData?.ask && (
              <p className="font-mono text-[10px] text-text-tertiary mt-0.5">
                spread {((priceData.ask - priceData.bid) / priceData.ask * 100).toFixed(3)}%
              </p>
            )}
          </div>

          {/* 24h High / Low */}
          <div className="bg-bg-card rounded-xl px-4 py-3 min-w-[160px] flex-shrink-0 border border-white/[0.04]">
            <p className="text-[10px] uppercase tracking-wider text-text-tertiary mb-1.5">24h Range</p>
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-sm font-semibold text-[#e05252]">
                {priceData?.low_24h ? `$${formatNumber(priceData.low_24h)}` : "--"}
              </span>
              <span className="text-[10px] text-[#333]">-</span>
              <span className="font-mono text-sm font-semibold text-[#22c55e]">
                {priceData?.high_24h ? `$${formatNumber(priceData.high_24h)}` : "--"}
              </span>
            </div>
          </div>

          {/* 24h Volume */}
          <div className="bg-bg-card rounded-xl px-4 py-3 min-w-[130px] flex-shrink-0 border border-white/[0.04]">
            <p className="text-[10px] uppercase tracking-wider text-text-tertiary mb-1.5">24h Volume</p>
            <p className="font-mono text-sm font-semibold text-white">
              {priceData?.volume_24h ? `$${(priceData.volume_24h / 1e6).toFixed(1)}M` : "--"}
            </p>
          </div>

          {/* Signal Score */}
          <div className="bg-bg-card rounded-xl px-4 py-3 min-w-[130px] flex-shrink-0 border border-white/[0.04]">
            <p className="text-[10px] uppercase tracking-wider text-text-tertiary mb-1.5">Signal</p>
            <div className="flex items-baseline gap-1.5">
              <span className="font-mono text-sm font-bold" style={{ color: signalColor }}>
                {composite.toFixed(0)}
              </span>
              <span className="font-mono text-[10px] text-text-tertiary">/100</span>
              {direction !== "neutral" && (
                <span className={`text-[9px] font-mono px-1.5 py-0.5 rounded ml-1 ${
                  direction === "bullish" ? "bg-[#22c55e]/10 text-[#22c55e]" :
                  direction === "bearish" ? "bg-[#e05252]/10 text-[#e05252]" :
                  "text-text-tertiary"
                }`}>
                  {direction.toUpperCase()}
                </span>
              )}
            </div>
          </div>

          {/* P&L (if position held) */}
          <div className="bg-bg-card rounded-xl px-4 py-3 min-w-[130px] flex-shrink-0 border border-white/[0.04]">
            <p className="text-[10px] uppercase tracking-wider text-text-tertiary mb-1.5">Realized P&L</p>
            <PriceDisplay value={realizedPnl} format="currency" className="font-mono text-sm font-semibold" />
          </div>
        </div>

        {/* ── 4. Analysis Panel (collapsible) ─────────────────────── */}
        {showAnalysis && (
          <section>
            {analysisLoading && !analysis ? (
              <div className="bg-bg-card rounded-xl border border-[#8b5cf6]/20 p-8 flex items-center justify-center gap-3">
                <Loader2 size={18} className="animate-spin text-[#8b5cf6]" />
                <span className="text-text-tertiary text-sm font-mono">Computing analysis for {symbol}...</span>
              </div>
            ) : analysis ? (
              <div
                className="bg-bg-card rounded-xl overflow-hidden border border-white/[0.04]"
                style={{ borderColor: `${aColor}20` }}
              >
                {/* Analysis Header -- clickable to collapse */}
                <button
                  onClick={() => setShowAnalysis((v) => !v)}
                  className="w-full flex items-center justify-between px-5 py-4 hover:bg-white/[0.02] transition-colors"
                >
                  <div className="flex items-center gap-4">
                    {/* Grade badge */}
                    <div
                      className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0"
                      style={{ backgroundColor: `${aColor}12`, border: `1px solid ${aColor}25` }}
                    >
                      {aIsBull ? <ArrowUpRight size={18} style={{ color: aColor }} /> :
                       aIsBear ? <ArrowDownRight size={18} style={{ color: aColor }} /> :
                       <Activity size={18} style={{ color: aColor }} />}
                    </div>
                    <div className="text-left">
                      <p className="text-[10px] uppercase tracking-wider text-text-tertiary font-mono">Signal</p>
                      <p className="font-heading text-xl font-black leading-none" style={{ color: aColor }}>{aLabel}</p>
                    </div>
                    <div className="flex items-center gap-5 ml-4">
                      <div>
                        <p className="text-[9px] uppercase tracking-wider text-text-tertiary font-mono">Score</p>
                        <p className="font-mono text-lg font-bold" style={{ color: aColor }}>{aScore.toFixed(0)}<span className="text-text-tertiary text-xs font-normal">/100</span></p>
                      </div>
                      <div>
                        <p className="text-[9px] uppercase tracking-wider text-text-tertiary font-mono">Confidence</p>
                        <p className="font-mono text-lg font-bold" style={{ color: aColor }}>{aConfidence.toFixed(0)}%</p>
                      </div>
                      {analysis.adx && (
                        <div>
                          <p className="text-[9px] uppercase tracking-wider text-text-tertiary font-mono">ADX</p>
                          <p className="font-mono text-lg font-bold" style={{ color: analysis.adx.trending ? "#22c55e" : "#f59e0b" }}>
                            {analysis.adx.adx.toFixed(0)}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                  <ChevronUp size={16} className="text-text-tertiary" />
                </button>

                {/* Analysis Body */}
                <div className="px-5 pb-5 space-y-4">
                  {/* Entry / Stop / Target */}
                  <div className="flex flex-wrap gap-3 items-start">
                    {analysis.entry != null && (
                      <>
                        <div className="bg-white/[0.03] rounded-xl px-4 py-3">
                          <p className="text-[10px] uppercase tracking-wider text-text-tertiary font-mono">Entry</p>
                          <p className="font-mono text-base font-bold text-[#22c55e] mt-0.5">
                            ${analysis.entry.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </p>
                        </div>
                        <div className="bg-white/[0.03] rounded-xl px-4 py-3">
                          <p className="text-[10px] uppercase tracking-wider text-text-tertiary font-mono">Stop</p>
                          <p className="font-mono text-base font-bold text-[#e05252] mt-0.5">
                            ${analysis.stop?.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) ?? "--"}
                          </p>
                        </div>
                        <div className="bg-white/[0.03] rounded-xl px-4 py-3">
                          <p className="text-[10px] uppercase tracking-wider text-text-tertiary font-mono">Target</p>
                          <p className="font-mono text-base font-bold text-[#8b5cf6] mt-0.5">
                            ${analysis.target?.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) ?? "--"}
                          </p>
                        </div>
                        <div className="bg-white/[0.03] rounded-xl px-4 py-3">
                          <p className="text-[10px] uppercase tracking-wider text-text-tertiary font-mono">R:R</p>
                          <p className="font-mono text-base font-bold text-amber-400 mt-0.5">{analysis.rr ?? "2:1"}</p>
                        </div>
                      </>
                    )}
                    {analysis.narrative && (
                      <div className="flex-1 min-w-[220px] bg-white/[0.03] rounded-xl px-4 py-3">
                        <p className="text-[10px] uppercase tracking-wider text-text-tertiary font-mono mb-1">Narrative</p>
                        <p className="text-xs text-white/80 leading-relaxed">{analysis.narrative}</p>
                      </div>
                    )}
                  </div>

                  {/* Checklist */}
                  {aReasons.length > 0 && (
                    <div className="pt-3 border-t border-white/[0.04]">
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-1.5">
                        {aReasons.slice(0, 9).map((item, i) => {
                          const tag = item.tag ?? (item.pass ? "CONFIRM" : "FAIL");
                          return (
                            <div key={i} className="flex items-start gap-2">
                              {item.pass
                                ? <CheckCircle2 size={11} className="flex-shrink-0 mt-0.5" style={{ color: tag === "LEADING" ? "#8b5cf6" : tag === "WARNING" ? "#facc15" : aColor }} />
                                : <XCircle size={11} className="text-text-tertiary flex-shrink-0 mt-0.5" />}
                              <div className="flex-1 min-w-0 flex items-start justify-between gap-2">
                                <p className={`text-[11px] leading-snug ${item.pass ? "text-white/80" : "text-text-tertiary"}`}>
                                  {item.label}
                                </p>
                                <span
                                  className={`text-[8px] font-mono px-1.5 py-0.5 rounded flex-shrink-0 ${
                                    tag === "LEADING" ? "bg-[#8b5cf6]/15 text-[#8b5cf6]" :
                                    tag === "WARNING" ? "bg-amber-400/10 text-amber-400" :
                                    tag === "FAIL"    ? "bg-white/[0.04] text-text-tertiary" :
                                    tag === "CONFIRM" ? `text-[${aColor}]` : ""
                                  }`}
                                  style={tag === "CONFIRM" ? { backgroundColor: `${aColor}15`, color: aColor } : undefined}
                                >
                                  {tag}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Signal conflict card */}
                  {analysis.adx && !analysis.adx.trending && aLabel.includes("LONG") && (
                    <div className="bg-amber-500/5 border border-amber-500/15 rounded-xl px-4 py-3">
                      <p className="text-[10px] uppercase tracking-wider text-amber-400 font-mono mb-1">Signal Conflict</p>
                      <p className="text-xs text-white/60">ADX below trending threshold while signal is bullish. Consider reduced sizing.</p>
                    </div>
                  )}

                  {/* Mini AI Chat */}
                  <div className="pt-3 border-t border-white/[0.04]">
                    <div className="flex items-center gap-2 mb-2">
                      <Bot size={12} className="text-[#8b5cf6]" />
                      <span className="text-[10px] uppercase tracking-wider text-text-tertiary font-mono">AI Chat</span>
                    </div>
                    <div className="max-h-[160px] overflow-y-auto space-y-2 mb-2 pr-1">
                      {chatMessages.length === 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {["Should I enter here?", "What's the risk?", "Best stop level?"].map((s) => (
                            <button key={s} onClick={() => setChatInput(s)}
                              className="text-[9px] px-2.5 py-1 rounded-full border border-white/[0.06] text-text-tertiary hover:border-[#8b5cf6]/40 hover:text-[#8b5cf6] transition-colors font-mono">
                              {s}
                            </button>
                          ))}
                        </div>
                      )}
                      {chatMessages.map((m, i) => (
                        <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                          <div className={`max-w-[85%] rounded-lg px-2.5 py-1.5 text-[11px] leading-relaxed ${
                            m.role === "user"
                              ? "bg-[#8b5cf6]/10 text-[#8b5cf6] rounded-br-sm"
                              : "bg-white/[0.04] text-white/80 rounded-bl-sm"
                          }`}>{m.content}</div>
                        </div>
                      ))}
                      {chatSending && (
                        <div className="flex justify-start">
                          <div className="bg-white/[0.04] rounded-lg rounded-bl-sm px-2.5 py-1.5">
                            <Loader2 size={10} className="animate-spin text-text-tertiary" />
                          </div>
                        </div>
                      )}
                      <div ref={chatBottomRef} />
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        value={chatInput}
                        onChange={(e) => setChatInput(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendChat(); } }}
                        placeholder={`Ask about ${symbol}...`}
                        disabled={chatSending}
                        className="flex-1 bg-white/[0.04] rounded-lg px-3 py-1.5 text-xs font-mono outline-none placeholder:text-[#333] border border-transparent focus:border-[#8b5cf6]/40 transition-colors text-white"
                      />
                      <button
                        onClick={sendChat}
                        disabled={chatSending || !chatInput.trim()}
                        className="p-1.5 rounded-lg bg-[#8b5cf6]/15 text-[#8b5cf6] hover:bg-[#8b5cf6]/25 transition-colors disabled:opacity-30"
                      >
                        <Send size={12} />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
          </section>
        )}

        {/* ── 5. Floating Order Book Widget ───────────────────────── */}
        {showOrderBook && (
          <div
            className="fixed right-4 top-[70px] z-50 w-[320px] rounded-xl shadow-2xl overflow-hidden"
            style={{
              maxHeight: "calc(100vh - 100px)",
              backgroundColor: "rgba(17, 17, 17, 0.92)",
              backdropFilter: "blur(16px)",
              border: "1px solid rgba(255,255,255,0.06)",
            }}
          >
            {/* Widget Header */}
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-white/[0.06]">
              <div className="flex items-center gap-2">
                <BookOpen size={13} className="text-[#8b5cf6]" />
                <span className="text-xs font-semibold font-heading text-white">Order Book</span>
                <span className="text-[9px] font-mono text-text-tertiary">{symbolInfo?.label ?? symbol}</span>
                {/* Honest label — this widget is a synthesized depth
                    simulator anchored to live mid-price, not real L2.
                    Guardrail #7: no silent stubs. */}
                <span
                  className={`text-[8px] font-mono font-bold px-1.5 py-0.5 rounded uppercase tracking-wider border ${
                    obIsLive
                      ? "bg-yellow-400/10 text-yellow-400 border-yellow-400/25"
                      : "bg-red-500/10 text-red-400 border-red-500/25"
                  }`}
                  title={
                    obIsLive
                      ? `Depth/tape are synthetic but anchored to live ${symbol} price ($${obAnchorPrice.toFixed(2)}). Real L2 feed not yet wired.`
                      : `No live price for ${symbol}. Showing depth around fallback $${obAnchorPrice.toFixed(2)}. Connect a price source.`
                  }
                >
                  {obIsLive ? "Sim · Live Px" : "Sim · Stale"}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {/* Grouping selector */}
                <div className="relative">
                  <button
                    onClick={() => setShowGroupDropdown((v) => !v)}
                    className="flex items-center gap-1 px-2 py-1 bg-white/[0.04] rounded text-[10px] font-mono text-text-tertiary hover:text-white transition-colors"
                  >
                    {grouping}
                    <ChevronDown size={8} />
                  </button>
                  {showGroupDropdown && (
                    <div className="absolute right-0 top-full mt-1 z-50 bg-bg-card border border-white/[0.06] rounded-xl py-1 min-w-[80px] shadow-xl">
                      {GROUPINGS.map((g) => (
                        <button
                          key={g}
                          onClick={() => { setGrouping(g); setShowGroupDropdown(false); }}
                          className={`w-full text-left px-3 py-1.5 text-[10px] font-mono hover:bg-white/[0.04] transition-colors ${
                            g === grouping ? "text-[#8b5cf6]" : "text-white/50"
                          }`}
                        >
                          {g}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <button
                  onClick={() => setShowOrderBook(false)}
                  className="p-1 rounded hover:bg-white/[0.04] text-text-tertiary hover:text-white transition-colors"
                >
                  <X size={14} />
                </button>
              </div>
            </div>

            {/* Scrollable content */}
            <div className="overflow-y-auto" style={{ maxHeight: "calc(100vh - 150px)" }}>
              {/* Compact Order Book -- bids left, asks right */}
              <div className="grid grid-cols-2 divide-x divide-white/[0.04]">
                {/* Bids */}
                <div>
                  <div className="grid grid-cols-2 px-2 py-1 text-[8px] text-text-tertiary uppercase tracking-wider border-b border-white/[0.04]">
                    <span className="text-right">Size</span>
                    <span className="text-right">Bid</span>
                  </div>
                  {book.bids.slice(0, 12).map((lvl, i) => (
                    <div key={`wb-${i}`} className="relative grid grid-cols-2 px-2 py-[3px] text-[10px] font-mono">
                      <div
                        className="absolute inset-y-0 right-0 bg-[#22c55e]/[0.06]"
                        style={{ width: `${(lvl.total / maxTotal) * 100}%` }}
                      />
                      <span className="relative text-right text-text-tertiary">
                        {obFormatSize(lvl.size, obConfig.lotStep)}
                      </span>
                      <span className="relative text-right text-[#22c55e] font-medium">
                        {obFormatPrice(lvl.price, grouping)}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Asks */}
                <div>
                  <div className="grid grid-cols-2 px-2 py-1 text-[8px] text-text-tertiary uppercase tracking-wider border-b border-white/[0.04]">
                    <span>Ask</span>
                    <span>Size</span>
                  </div>
                  {book.asks.slice(0, 12).map((lvl, i) => (
                    <div key={`wa-${i}`} className="relative grid grid-cols-2 px-2 py-[3px] text-[10px] font-mono">
                      <div
                        className="absolute inset-y-0 left-0 bg-[#e05252]/[0.06]"
                        style={{ width: `${(lvl.total / maxTotal) * 100}%` }}
                      />
                      <span className="relative text-[#e05252] font-medium">
                        {obFormatPrice(lvl.price, grouping)}
                      </span>
                      <span className="relative text-text-tertiary">
                        {obFormatSize(lvl.size, obConfig.lotStep)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Spread */}
              <div className="border-y border-white/[0.04] px-3 py-2 flex items-center justify-between">
                <div className="flex items-center gap-2 text-[10px] font-mono">
                  <span className="text-text-tertiary">Spread</span>
                  <span className="text-white font-medium">{obFormatPrice(spread.price, grouping)}</span>
                  <span className="text-text-tertiary">({spread.pct.toFixed(3)}%)</span>
                </div>
                <div className="flex items-center gap-1 text-[10px] font-mono">
                  <span className={imbalance > 0 ? "text-[#22c55e]" : imbalance < 0 ? "text-[#e05252]" : "text-text-tertiary"}>
                    {imbalance > 0 ? "+" : ""}{imbalance.toFixed(1)}%
                  </span>
                </div>
              </div>

              {/* Mini Tape Feed */}
              <div className="px-2 py-1.5">
                <div className="flex items-center justify-between mb-1">
                  <div className="flex items-center gap-1.5">
                    <Activity size={10} className="text-[#8b5cf6]" />
                    <span className="text-[10px] uppercase tracking-wider text-text-tertiary font-mono">Tape</span>
                  </div>
                  <button
                    onClick={() => setTapePaused((v) => !v)}
                    className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[8px] font-medium transition-colors ${
                      tapePaused
                        ? "bg-[#22c55e]/10 text-[#22c55e]"
                        : "bg-white/[0.04] text-text-tertiary hover:text-white"
                    }`}
                  >
                    {tapePaused ? <><Play size={8} /> Resume</> : <><Pause size={8} /> Pause</>}
                  </button>
                </div>

                {/* Buy/Sell volume bar */}
                <div className="flex items-center justify-between text-[8px] font-mono mb-1">
                  <span className="text-[#22c55e]">{obFormatNotional(buyVol)}</span>
                  <span className="text-text-tertiary">{buyRatio.toFixed(0)}% / {(100 - buyRatio).toFixed(0)}%</span>
                  <span className="text-[#e05252]">{obFormatNotional(sellVol)}</span>
                </div>
                <div className="h-1 rounded-full bg-white/[0.04] overflow-hidden flex mb-2">
                  <div className="h-full bg-[#22c55e]/60 transition-all duration-300" style={{ width: `${buyRatio}%` }} />
                  <div className="h-full bg-[#e05252]/60 transition-all duration-300" style={{ width: `${100 - buyRatio}%` }} />
                </div>

                {/* Tape entries */}
                <div className="grid grid-cols-4 px-1 py-0.5 text-[7px] text-text-tertiary uppercase tracking-wider border-b border-white/[0.04] mb-0.5">
                  <span>Time</span>
                  <span className="text-right">Price</span>
                  <span className="text-right">Size</span>
                  <span className="text-right">Value</span>
                </div>
                <div ref={tapeRef} className="max-h-[220px] overflow-y-auto scrollbar-thin scrollbar-thumb-[#222] scrollbar-track-transparent">
                  {tape.slice(0, 20).map((entry) => {
                    const isBlock = entry.notional >= 100_000;
                    return (
                      <div
                        key={entry.id}
                        className={`grid grid-cols-4 px-1 py-[2px] text-[9px] font-mono ${
                          isBlock ? "border-l border-amber-500 bg-amber-500/[0.03]" : ""
                        }`}
                      >
                        <span className="text-text-tertiary tabular-nums">{entry.time.slice(0, 8)}</span>
                        <span className={`text-right font-medium tabular-nums ${entry.side === "buy" ? "text-[#22c55e]" : "text-[#e05252]"}`}>
                          {entry.price.toFixed(2)}
                        </span>
                        <span className="text-right text-white/40 tabular-nums">
                          {obFormatSize(entry.size, obConfig.lotStep)}
                        </span>
                        <span className="text-right text-text-tertiary tabular-nums">
                          {obFormatNotional(entry.notional)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Compact stats row */}
              <div className="border-t border-white/[0.04] px-3 py-2 grid grid-cols-3 gap-2 text-[9px] font-mono">
                <div>
                  <span className="text-text-tertiary block">VWAP</span>
                  <span className="text-white font-medium">{vwap > 0 ? vwap.toFixed(2) : "--"}</span>
                </div>
                <div>
                  <span className="text-text-tertiary block">Bid Depth</span>
                  <span className="text-[#22c55e] font-medium">{obFormatSize(totalBidDepth, obConfig.lotStep)}</span>
                </div>
                <div>
                  <span className="text-text-tertiary block">Ask Depth</span>
                  <span className="text-[#e05252] font-medium">{obFormatSize(totalAskDepth, obConfig.lotStep)}</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── 6. Portfolio Stats ───────────────────────────────────── */}
        <section>
          <p className="text-[10px] uppercase tracking-wider text-text-tertiary mb-3">Portfolio</p>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="bg-bg-card rounded-xl px-4 py-3 border border-white/[0.04]">
              <p className="text-[10px] uppercase tracking-wider text-text-tertiary">Equity</p>
              <p className="font-heading text-lg font-bold font-mono mt-1 text-white">{formatCurrency(portfolio?.total_equity)}</p>
            </div>
            <div className="bg-bg-card rounded-xl px-4 py-3 border border-white/[0.04]">
              <p className="text-[10px] uppercase tracking-wider text-text-tertiary">Realized P&L</p>
              <PriceDisplay value={portfolio?.realized_pnl ?? null} format="currency" className="text-lg font-heading font-bold mt-1" />
            </div>
            <div className="bg-bg-card rounded-xl px-4 py-3 border border-white/[0.04]">
              <p className="text-[10px] uppercase tracking-wider text-text-tertiary">Win Rate</p>
              <p className="font-heading text-lg font-bold font-mono mt-1 text-white">{winRate}{winRate !== "--" ? "%" : ""}</p>
            </div>
            <div className="bg-bg-card rounded-xl px-4 py-3 border border-white/[0.04]">
              <p className="text-[10px] uppercase tracking-wider text-text-tertiary">Total Trades</p>
              <p className="font-heading text-lg font-bold font-mono mt-1 text-white">{trades.length}</p>
            </div>
            <div className="bg-bg-card rounded-xl px-4 py-3 border border-white/[0.04]">
              <p className="text-[10px] uppercase tracking-wider text-text-tertiary">Drawdown</p>
              <p className="font-heading text-lg font-bold font-mono text-[#e05252] mt-1">
                {portfolio?.drawdown_pct != null ? `${(portfolio.drawdown_pct * 100).toFixed(1)}%` : "--"}
              </p>
            </div>
          </div>
        </section>

        {/* ── 7. Recent Trades Table ──────────────────────────────── */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <p className="text-[10px] uppercase tracking-wider text-text-tertiary">Recent Trades</p>
            <span className="text-[10px] text-text-tertiary font-mono">{trades.length} trades (30d)</span>
          </div>
          <div className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden">
            {trades.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-[10px] text-text-tertiary uppercase tracking-wider">
                      <th className="text-left py-3 px-4 font-normal">Symbol</th>
                      <th className="text-left py-3 px-4 font-normal">Side</th>
                      <th className="text-right py-3 px-4 font-normal">Entry</th>
                      <th className="text-right py-3 px-4 font-normal">Exit</th>
                      <th className="text-right py-3 px-4 font-normal">P&L</th>
                      <th className="text-right py-3 px-4 font-normal">R-Multiple</th>
                      <th className="text-center py-3 px-4 font-normal">Score</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trades.slice(0, 20).map((t, i) => (
                      <tr key={i} className="border-t border-white/[0.04] hover:bg-white/[0.02] transition-colors">
                        <td className="py-2.5 px-4 font-mono text-xs text-white">{t.symbol}</td>
                        <td className="py-2.5 px-4">
                          <span className={`flex items-center gap-1 text-xs font-mono ${t.side === "long" ? "text-[#22c55e]" : "text-[#e05252]"}`}>
                            {t.side === "long" ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
                            {t.side?.toUpperCase()}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-xs text-white/70">
                          {t.entry_price != null ? `$${t.entry_price.toLocaleString()}` : "--"}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-xs text-white/70">
                          {t.exit_price != null ? `$${t.exit_price.toLocaleString()}` : "--"}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          <PriceDisplay value={t.pnl} format="currency" className="text-xs font-mono" />
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-xs text-white/40">
                          {t.r_multiple != null ? `${t.r_multiple.toFixed(1)}R` : "--"}
                        </td>
                        <td className="py-2.5 px-4 text-center font-mono text-xs text-white/40">
                          {t.signal_score ?? "--"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-center py-16 text-text-tertiary text-sm">
                <Clock size={24} className="mx-auto mb-2 opacity-30" />
                <p className="font-mono text-xs">No trades yet</p>
              </div>
            )}
          </div>
        </section>

      </div>
    </div>
  );
}
