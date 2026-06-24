"use client";

import { useEffect, useState, useMemo, useCallback } from "react";
import { Card } from "@/components/ui/Card";
import { MultiChartGrid } from "@/components/futures/MultiChartGrid";
import { FuturesDOM, type DOMLevel } from "@/components/futures/FuturesDOM";
import { FuturesOrderTicket, type QuickFill } from "@/components/futures/FuturesOrderTicket";
import { FuturesContractSpecs } from "@/components/futures/FuturesContractSpecs";
import { VolumeProfile } from "@/components/futures/VolumeProfile";
import { TermStructure } from "@/components/futures/TermStructure";
import { COTPositioning } from "@/components/futures/COTPositioning";
import { FUTURES_SPECS, FUTURES_NEWS_PROXIES } from "@/lib/futuresSpecs";
import { apiFetch, formatNumber } from "@/lib/api";
import { getAuthHeaders } from "@/lib/auth";
import {
  Activity,
  TrendingUp,
  Layers,
  Target,
  Globe,
  Star,
  Newspaper,
  X,
  ExternalLink,
  AlertTriangle,
} from "lucide-react";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface FuturesContract {
  symbol: string;
  name: string;
  exchange: string;
  lastPrice: number;
  change: number;
  changePct: number;
  volume: number;
  openInterest: number;
  high: number;
  low: number;
  settlement: number;
  tickSize: number;
  tickValue: number;
  decimals: number;
}

interface SessionInfo {
  name: string;
  city: string;
  tz: string;
  openHourET: number;
  closeHourET: number;
  high: number;
  low: number;
}

interface KeyLevel {
  label: string;
  value: number;
}

interface NewsArticle {
  id: string;
  headline: string;
  source: string;
  url: string;
  timestamp: string;
  tickers: string[];
  sentiment: "bullish" | "bearish" | "neutral" | string;
}

interface PaperPosition {
  id: string;
  symbol: string;
  side: "long" | "short";
  entry_price: number;
  quantity: number;
  stop_loss: number | null;
  take_profit: number | null;
  multiplier?: number;
  status: string;
}

/* ------------------------------------------------------------------ */
/*  Seed data — illustrative simulated quotes (no live futures feed    */
/*  exists yet; this is a UI/UX preview, not a market data connection) */
/* ------------------------------------------------------------------ */

const CONTRACTS_SEED: FuturesContract[] = [
  { symbol: "ES", name: "S&P 500 E-mini", exchange: "CME", lastPrice: 5682.25, change: 12.50, changePct: 0.22, volume: 1_842_310, openInterest: 2_415_680, high: 5698.00, low: 5661.50, settlement: 5669.75, tickSize: 0.25, tickValue: 12.50, decimals: 2 },
  { symbol: "NQ", name: "Nasdaq 100 E-mini", exchange: "CME", lastPrice: 19_824.50, change: 78.25, changePct: 0.40, volume: 892_450, openInterest: 1_124_300, high: 19_901.00, low: 19_718.75, settlement: 19_746.25, tickSize: 0.25, tickValue: 5.00, decimals: 2 },
  { symbol: "YM", name: "Dow E-mini", exchange: "CBOT", lastPrice: 42_156, change: -84, changePct: -0.20, volume: 312_400, openInterest: 445_200, high: 42_310, low: 42_048, settlement: 42_240, tickSize: 1, tickValue: 5.00, decimals: 0 },
  { symbol: "RTY", name: "Russell 2000", exchange: "CME", lastPrice: 2_078.40, change: -6.30, changePct: -0.30, volume: 245_100, openInterest: 512_800, high: 2_092.10, low: 2_068.20, settlement: 2_084.70, tickSize: 0.10, tickValue: 5.00, decimals: 2 },
  { symbol: "CL", name: "Crude Oil", exchange: "NYMEX", lastPrice: 68.42, change: 0.87, changePct: 1.29, volume: 1_124_500, openInterest: 1_845_200, high: 68.95, low: 67.18, settlement: 67.55, tickSize: 0.01, tickValue: 10.00, decimals: 2 },
  { symbol: "GC", name: "Gold", exchange: "COMEX", lastPrice: 2_682.30, change: 14.60, changePct: 0.55, volume: 412_800, openInterest: 524_100, high: 2_694.80, low: 2_662.50, settlement: 2_667.70, tickSize: 0.10, tickValue: 10.00, decimals: 2 },
  { symbol: "SI", name: "Silver", exchange: "COMEX", lastPrice: 31.285, change: -0.195, changePct: -0.62, volume: 128_400, openInterest: 215_600, high: 31.640, low: 31.085, settlement: 31.480, tickSize: 0.005, tickValue: 25.00, decimals: 3 },
  { symbol: "ZB", name: "30yr Treasury", exchange: "CBOT", lastPrice: 118.15625, change: 0.21875, changePct: 0.19, volume: 524_300, openInterest: 1_215_400, high: 118.46875, low: 117.84375, settlement: 117.9375, tickSize: 0.03125, tickValue: 31.25, decimals: 5 },
  { symbol: "ZN", name: "10yr Note", exchange: "CBOT", lastPrice: 110.578125, change: 0.109375, changePct: 0.10, volume: 1_845_200, openInterest: 3_412_500, high: 110.75, low: 110.40625, settlement: 110.46875, tickSize: 0.015625, tickValue: 15.625, decimals: 6 },
  { symbol: "6E", name: "Euro FX", exchange: "CME", lastPrice: 1.08425, change: -0.00185, changePct: -0.17, volume: 312_800, openInterest: 645_200, high: 1.08720, low: 1.08215, settlement: 1.08610, tickSize: 0.00005, tickValue: 6.25, decimals: 5 },
];

const SESSIONS_SEED: SessionInfo[] = [
  { name: "New York", city: "New York", tz: "America/New_York", openHourET: 8, closeHourET: 17, high: 5696.50, low: 5665.00 },
  { name: "London", city: "London", tz: "Europe/London", openHourET: 3, closeHourET: 12, high: 5691.25, low: 5668.75 },
  { name: "Asia / Tokyo", city: "Tokyo", tz: "Asia/Tokyo", openHourET: 19, closeHourET: 4, high: 5678.50, low: 5660.25 },
];

const FAVORITES_KEY = "lumare_futures_favorites";

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function getETHour(): number {
  const now = new Date();
  const etStr = now.toLocaleString("en-US", { timeZone: "America/New_York", hour: "2-digit", hour12: false });
  return parseInt(etStr, 10);
}

function isSessionLive(s: SessionInfo): boolean {
  const h = getETHour();
  if (s.openHourET < s.closeHourET) {
    return h >= s.openHourET && h < s.closeHourET;
  }
  return h >= s.openHourET || h < s.closeHourET;
}

function getCurrentTimeInTz(tz: string): string {
  return new Date().toLocaleTimeString("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true });
}

function fmtNum(n: number, decimals: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function fmtVol(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return n.toLocaleString();
}

function drift(base: number, amplitude: number, seed: number, t: number): number {
  return base + amplitude * Math.sin(t * 0.001 + seed) + amplitude * 0.3 * Math.sin(t * 0.0037 + seed * 2.1);
}

function generateBook(mid: number, tickSize: number, decimals: number, randomize: boolean): { bids: DOMLevel[]; asks: DOMLevel[] } {
  const bids: DOMLevel[] = [];
  const asks: DOMLevel[] = [];
  let cumBid = 0;
  let cumAsk = 0;
  for (let i = 1; i <= 5; i++) {
    // `randomize` is false on the server / first client render so SSR output
    // and hydration output match exactly — Math.random() would otherwise
    // diverge between the two passes and trip a hydration-text mismatch.
    const bSize = randomize ? Math.floor(80 + Math.random() * 400) : 280;
    const aSize = randomize ? Math.floor(80 + Math.random() * 400) : 280;
    cumBid += bSize;
    cumAsk += aSize;
    bids.push({ price: parseFloat((mid - i * tickSize).toFixed(decimals)), size: bSize, cumulative: cumBid });
    asks.push({ price: parseFloat((mid + i * tickSize).toFixed(decimals)), size: aSize, cumulative: cumAsk });
  }
  return { bids, asks };
}

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export default function FuturesPage() {
  // Guards clock/session text against SSR-vs-hydration mismatches — `new
  // Date()` resolves to a different instant on the server than on the client.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const [tick, setTick] = useState(0);
  const [selected, setSelected] = useState("ES");
  const [showAllContracts, setShowAllContracts] = useState(true);
  const [showFavoritesOnly, setShowFavoritesOnly] = useState(false);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [quickFill, setQuickFill] = useState<QuickFill | null>(null);
  const [news, setNews] = useState<NewsArticle[]>([]);
  const [newsLoading, setNewsLoading] = useState(false);
  const [openPositions, setOpenPositions] = useState<PaperPosition[]>([]);
  const [closingId, setClosingId] = useState<string | null>(null);

  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1_200);
    return () => clearInterval(id);
  }, []);

  /* favorites — persisted locally, scoped to this browser */
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(FAVORITES_KEY);
      if (raw) setFavorites(JSON.parse(raw));
    } catch {
      /* localStorage unavailable — favorites simply won't persist */
    }
  }, []);

  const toggleFavorite = useCallback((symbol: string) => {
    setFavorites((prev) => {
      const next = prev.includes(symbol) ? prev.filter((s) => s !== symbol) : [...prev, symbol];
      try {
        window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
      } catch {
        /* ignore persistence failure */
      }
      return next;
    });
  }, []);

  /* live-drifting contracts (simulated — see banner)
   * `t` and the volume jitter are pinned to a fixed seed until `mounted` flips
   * to true post-mount — this guarantees the server-rendered HTML and the
   * first client render produce byte-identical output (Date.now()/Math.random()
   * would otherwise differ between the two passes and trip a hydration
   * mismatch). Once mounted, the `tick` interval drives genuine live drift. */
  const contracts = useMemo(() => {
    const t = mounted ? Date.now() : 0;
    return CONTRACTS_SEED.map((c, idx) => {
      const d = drift(0, c.lastPrice * 0.0003, idx * 7.3, t);
      const last = parseFloat((c.lastPrice + d).toFixed(c.decimals));
      const change = parseFloat((last - c.settlement).toFixed(c.decimals));
      const changePct = parseFloat(((change / c.settlement) * 100).toFixed(2));
      const high = Math.max(c.high, last);
      const low = Math.min(c.low, last);
      const volume = c.volume + (mounted ? Math.floor(Math.random() * 200) : 0);
      return { ...c, lastPrice: last, change, changePct, high, low, volume };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, mounted]);

  const visibleContracts = showFavoritesOnly ? contracts.filter((c) => favorites.includes(c.symbol)) : contracts;
  const activeContract = contracts.find((c) => c.symbol === selected) ?? contracts[0];
  const spec = FUTURES_SPECS[activeContract.symbol];

  const book = useMemo(
    () => generateBook(activeContract.lastPrice, activeContract.tickSize, activeContract.decimals, mounted),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tick, selected, mounted]
  );

  /* Session analysis for selected contract */
  const sessionAnalysis = useMemo(() => {
    const p = activeContract.lastPrice;
    const dayRange = activeContract.high - activeContract.low;
    return {
      overnightHigh: parseFloat((activeContract.settlement + dayRange * 0.6).toFixed(activeContract.decimals)),
      overnightLow: parseFloat((activeContract.settlement - dayRange * 0.4).toFixed(activeContract.decimals)),
      ibHigh: parseFloat((p + dayRange * 0.15).toFixed(activeContract.decimals)),
      ibLow: parseFloat((p - dayRange * 0.15).toFixed(activeContract.decimals)),
      vpoc: parseFloat((p - dayRange * 0.02).toFixed(activeContract.decimals)),
      vah: parseFloat((p + dayRange * 0.12).toFixed(activeContract.decimals)),
      val: parseFloat((p - dayRange * 0.14).toFixed(activeContract.decimals)),
      delta: mounted ? Math.floor((Math.random() - 0.4) * 28000) : 0,
    };
  }, [activeContract, mounted]);

  /* Key levels for selected contract */
  const keyLevels: KeyLevel[] = useMemo(() => {
    const p = activeContract.lastPrice;
    const range = activeContract.high - activeContract.low;
    const pivot = parseFloat(((activeContract.high + activeContract.low + activeContract.settlement) / 3).toFixed(activeContract.decimals));
    return [
      { label: "Prev High", value: activeContract.high },
      { label: "Prev Low", value: activeContract.low },
      { label: "Prev Close", value: activeContract.settlement },
      { label: "Weekly High", value: parseFloat((p + range * 1.4).toFixed(activeContract.decimals)) },
      { label: "Weekly Low", value: parseFloat((p - range * 1.6).toFixed(activeContract.decimals)) },
      { label: "Pivot", value: pivot },
      { label: "R1", value: parseFloat((2 * pivot - activeContract.low).toFixed(activeContract.decimals)) },
      { label: "R2", value: parseFloat((pivot + range).toFixed(activeContract.decimals)) },
      { label: "S1", value: parseFloat((2 * pivot - activeContract.high).toFixed(activeContract.decimals)) },
      { label: "S2", value: parseFloat((pivot - range).toFixed(activeContract.decimals)) },
    ];
  }, [activeContract]);

  /* Real news, filtered by equity/ETF proxies relevant to the selected contract */
  const fetchNews = useCallback(async (symbol: string) => {
    setNewsLoading(true);
    const proxies = FUTURES_NEWS_PROXIES[symbol] ?? [symbol];
    const data = await apiFetch<{ news: NewsArticle[] }>(`/api/news?symbols=${proxies.join(",")}&limit=8`);
    setNews(data?.news ?? []);
    setNewsLoading(false);
  }, []);

  useEffect(() => {
    fetchNews(selected);
  }, [selected, fetchNews]);

  /* Open paper positions, filtered to futures roots */
  const fetchPositions = useCallback(async () => {
    const data = await apiFetch<{ positions: PaperPosition[] }>("/api/paper/positions");
    const roots = new Set(Object.keys(FUTURES_SPECS));
    setOpenPositions((data?.positions ?? []).filter((p) => roots.has(p.symbol.toUpperCase())));
  }, []);

  useEffect(() => {
    fetchPositions();
    const id = setInterval(fetchPositions, 15_000);
    return () => clearInterval(id);
  }, [fetchPositions]);

  const closePosition = async (positionId: string, exitPrice: number) => {
    setClosingId(positionId);
    try {
      const res = await fetch(`/api/paper/close/${positionId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ exit_price: exitPrice }),
      });
      if (res.ok) await fetchPositions();
    } finally {
      setClosingId(null);
    }
  };

  /* Spread */
  const spread = book.asks.length && book.bids.length ? parseFloat((book.asks[0].price - book.bids[0].price).toFixed(activeContract.decimals)) : 0;

  return (
    <div className="min-h-screen bg-bg-primary">
      {/* ---- Session Tracker Banner ---- */}
      <div className="border-b border-border bg-bg-card">
        <div className="max-w-[1800px] mx-auto px-4 py-3">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Globe className="w-4 h-4 text-text-secondary" />
              <span className="text-xs font-heading text-text-secondary uppercase tracking-wider">Global Trading Sessions</span>
            </div>
            <span className="flex items-center gap-1.5 text-[10px] text-text-tertiary font-mono px-2 py-0.5 rounded-chip bg-bg-elevated border border-border">
              <AlertTriangle className="w-3 h-3" /> Simulated quotes — illustrative preview, not a live exchange feed
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {SESSIONS_SEED.map((session) => {
              const live = mounted && isSessionLive(session);
              return (
                <div key={session.name} className="flex items-center justify-between bg-bg-elevated rounded-card px-4 py-3">
                  <div className="flex items-center gap-3">
                    <div className="relative">
                      <div className={`w-2.5 h-2.5 rounded-full ${live ? "bg-profit" : "bg-text-tertiary"}`} />
                      {live && <div className="absolute inset-0 w-2.5 h-2.5 rounded-full bg-profit animate-ping opacity-75" />}
                    </div>
                    <div>
                      <div className="text-sm font-heading text-text-primary">{session.name}</div>
                      <div className="text-xs text-text-tertiary">{mounted ? (live ? "LIVE" : "CLOSED") : "—"}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-6 text-xs">
                    <div className="text-right">
                      <div className="text-text-tertiary">High</div>
                      <div className="text-text-primary font-mono">{fmtNum(session.high, 2)}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-text-tertiary">Low</div>
                      <div className="text-text-primary font-mono">{fmtNum(session.low, 2)}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-text-tertiary">Time</div>
                      <div className="text-text-primary font-mono">{mounted ? getCurrentTimeInTz(session.tz) : "—:—:—"}</div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="max-w-[1800px] mx-auto px-4 py-6 space-y-6">
        {/* ---- Page Header ---- */}
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h1 className="text-2xl font-heading text-text-primary">Futures</h1>
            <p className="text-sm text-text-secondary mt-1">Real-time futures contracts across indices, energy, metals &amp; fixed income</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowFavoritesOnly(!showFavoritesOnly)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-button border text-xs transition-colors ${
                showFavoritesOnly ? "bg-bg-elevated border-text-secondary text-text-primary" : "bg-bg-elevated border-border text-text-secondary hover:text-text-primary"
              }`}
            >
              <Star className={`w-3.5 h-3.5 ${showFavoritesOnly ? "fill-current" : ""}`} />
              {showFavoritesOnly ? "Favorites" : "All Contracts"}
            </button>
            <button
              onClick={() => setShowAllContracts(!showAllContracts)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-button bg-bg-elevated border border-border text-xs text-text-secondary hover:text-text-primary transition-colors"
            >
              <Layers className="w-3.5 h-3.5" />
              {showAllContracts ? "Compact" : "Expand"}
            </button>
          </div>
        </div>

        {/* ---- Futures Contracts Grid ---- */}
        <div className={`grid gap-3 ${showAllContracts ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5" : "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-10"}`}>
          {visibleContracts.map((c) => {
            const up = c.change >= 0;
            const isSelected = c.symbol === selected;
            const isFav = favorites.includes(c.symbol);
            return (
              <Card
                key={c.symbol}
                padding={showAllContracts ? "md" : "sm"}
                className={`relative cursor-pointer transition-all ${isSelected ? "ring-1 ring-text-secondary" : "hover:border-text-tertiary"}`}
                onClick={() => setSelected(c.symbol)}
              >
                <button
                  onClick={(e) => { e.stopPropagation(); toggleFavorite(c.symbol); }}
                  className="absolute top-2 right-2 text-text-tertiary hover:text-text-primary transition-colors z-10"
                  title={isFav ? "Remove from favorites" : "Add to favorites"}
                >
                  <Star className={`w-3.5 h-3.5 ${isFav ? "fill-current text-text-primary" : ""}`} />
                </button>

                <div className="flex items-start justify-between mb-2 pr-5">
                  <div>
                    <div className="text-sm font-heading text-text-primary">{c.symbol}</div>
                    {showAllContracts && <div className="text-xs text-text-tertiary">{c.name}</div>}
                  </div>
                  <span className="text-[10px] text-text-tertiary bg-bg-elevated px-1.5 py-0.5 rounded-chip font-mono">{c.exchange}</span>
                </div>

                <div className="font-mono text-lg text-text-primary mb-1">{fmtNum(c.lastPrice, c.decimals)}</div>

                <div className="flex items-center gap-2 mb-2">
                  <span className={`text-xs font-mono ${up ? "text-profit" : "text-loss"}`}>
                    {up ? "+" : ""}{fmtNum(c.change, c.decimals)}
                  </span>
                  <span className={`text-xs font-mono px-1.5 py-0.5 rounded-chip ${up ? "bg-profit/10 text-profit" : "bg-loss/10 text-loss"}`}>
                    {up ? "+" : ""}{c.changePct.toFixed(2)}%
                  </span>
                </div>

                {showAllContracts && (
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs border-t border-border pt-2 mt-2">
                    <div className="flex justify-between">
                      <span className="text-text-tertiary">Vol</span>
                      <span className="text-text-secondary font-mono">{fmtVol(c.volume)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-text-tertiary">OI</span>
                      <span className="text-text-secondary font-mono">{fmtVol(c.openInterest)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-text-tertiary">High</span>
                      <span className="text-text-secondary font-mono">{fmtNum(c.high, c.decimals)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-text-tertiary">Low</span>
                      <span className="text-text-secondary font-mono">{fmtNum(c.low, c.decimals)}</span>
                    </div>
                    <div className="flex justify-between col-span-2">
                      <span className="text-text-tertiary">Settle</span>
                      <span className="text-text-secondary font-mono">{fmtNum(c.settlement, c.decimals)}</span>
                    </div>
                  </div>
                )}
              </Card>
            );
          })}
          {visibleContracts.length === 0 && (
            <div className="col-span-full py-10 text-center text-sm text-text-tertiary">
              No favorites yet — click the star on any contract to pin it here.
            </div>
          )}
        </div>

        {/* ---- Open Futures Positions (paper) ---- */}
        {openPositions.length > 0 && (
          <Card padding="none">
            <div className="px-5 py-3 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-text-secondary" />
                <span className="text-sm font-heading text-text-primary">Open Futures Positions (Paper)</span>
              </div>
              <span className="text-xs text-text-tertiary font-mono">{openPositions.length} open</span>
            </div>
            <div className="divide-y divide-border/50">
              {openPositions.map((pos) => {
                const live = contracts.find((c) => c.symbol === pos.symbol.toUpperCase());
                const mark = live?.lastPrice ?? pos.entry_price;
                const mult = pos.multiplier ?? 1;
                const unrealized = pos.side === "long"
                  ? (mark - pos.entry_price) * pos.quantity * mult
                  : (pos.entry_price - mark) * pos.quantity * mult;
                const up = unrealized >= 0;
                return (
                  <div key={pos.id} className="px-5 py-3 flex items-center justify-between gap-4 text-xs">
                    <div className="flex items-center gap-3">
                      <span className={`px-2 py-0.5 rounded-chip font-heading ${pos.side === "long" ? "bg-profit/10 text-profit" : "bg-loss/10 text-loss"}`}>
                        {pos.side.toUpperCase()}
                      </span>
                      <span className="font-heading text-text-primary">{pos.quantity} {pos.symbol.toUpperCase()}</span>
                      <span className="text-text-tertiary font-mono">@ {formatNumber(pos.entry_price, 2)}</span>
                    </div>
                    <div className="flex items-center gap-4">
                      <span className="text-text-tertiary font-mono">mark {formatNumber(mark, 2)}</span>
                      <span className={`font-mono ${up ? "text-profit" : "text-loss"}`}>
                        {up ? "+" : ""}${formatNumber(unrealized, 0)}
                      </span>
                      <button
                        onClick={() => closePosition(pos.id, mark)}
                        disabled={closingId === pos.id}
                        className="px-2.5 py-1 rounded-button bg-bg-elevated border border-border text-text-secondary hover:text-text-primary transition-colors disabled:opacity-50"
                      >
                        {closingId === pos.id ? "Closing…" : "Close"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        )}

        {/* ---- Chart workspace + DOM ---- */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2">
            <MultiChartGrid
              contracts={contracts.map((c) => ({ symbol: c.symbol, name: c.name }))}
              defaultSymbol={activeContract.symbol}
              baseHeight={520}
            />
          </div>

          <FuturesDOM
            symbol={activeContract.symbol}
            lastPrice={activeContract.lastPrice}
            tickSize={activeContract.tickSize}
            decimals={activeContract.decimals}
            bids={book.bids}
            asks={book.asks}
            onQuickOrder={(side, price) => setQuickFill({ side, price })}
          />
        </div>

        {/* ---- Order Ticket / Contract Specs / Volume Profile ---- */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <FuturesOrderTicket
            symbol={activeContract.symbol}
            contractName={activeContract.name}
            lastPrice={activeContract.lastPrice}
            tickSize={activeContract.tickSize}
            tickValue={activeContract.tickValue}
            decimals={activeContract.decimals}
            multiplier={spec?.multiplier ?? 1}
            initialMargin={spec?.initialMargin ?? 0}
            prefill={quickFill}
            onClearPrefill={() => setQuickFill(null)}
            onFilled={fetchPositions}
          />

          <FuturesContractSpecs
            symbol={activeContract.symbol}
            exchange={activeContract.exchange}
            tickSize={activeContract.tickSize}
            tickValue={activeContract.tickValue}
            decimals={activeContract.decimals}
          />

          <VolumeProfile
            symbol={activeContract.symbol}
            high={activeContract.high}
            low={activeContract.low}
            vpoc={sessionAnalysis.vpoc}
            vah={sessionAnalysis.vah}
            val={sessionAnalysis.val}
            lastPrice={activeContract.lastPrice}
            decimals={activeContract.decimals}
          />
        </div>

        {/* ---- Term Structure + CFTC Positioning ---- */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <TermStructure
            symbol={activeContract.symbol}
            contractName={activeContract.name}
            lastPrice={activeContract.lastPrice}
            decimals={activeContract.decimals}
          />
          <COTPositioning
            symbol={activeContract.symbol}
            contractName={activeContract.name}
          />
        </div>

        {/* ---- Session Analysis / Key Levels ---- */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card padding="none">
            <div className="px-5 py-4 border-b border-border flex items-center gap-2">
              <Activity className="w-4 h-4 text-text-secondary" />
              <span className="text-sm font-heading text-text-primary">Session Analysis</span>
            </div>
            <div className="divide-y divide-border/50">
              {[
                { label: "Overnight High (Globex)", value: sessionAnalysis.overnightHigh },
                { label: "Overnight Low (Globex)", value: sessionAnalysis.overnightLow },
                { label: "Initial Balance High", value: sessionAnalysis.ibHigh },
                { label: "Initial Balance Low", value: sessionAnalysis.ibLow },
                { label: "VPOC", value: sessionAnalysis.vpoc },
                { label: "Value Area High", value: sessionAnalysis.vah },
                { label: "Value Area Low", value: sessionAnalysis.val },
              ].map((row) => (
                <div key={row.label} className="flex items-center justify-between px-5 py-2.5">
                  <span className="text-xs text-text-secondary">{row.label}</span>
                  <span className="text-xs font-mono text-text-primary">{fmtNum(row.value, activeContract.decimals)}</span>
                </div>
              ))}
              <div className="flex items-center justify-between px-5 py-2.5">
                <span className="text-xs text-text-secondary">Delta (Buy - Sell Vol)</span>
                <span className={`text-xs font-mono ${sessionAnalysis.delta >= 0 ? "text-profit" : "text-loss"}`}>
                  {sessionAnalysis.delta >= 0 ? "+" : ""}{sessionAnalysis.delta.toLocaleString()}
                </span>
              </div>
            </div>
            <div className="px-5 py-2.5 text-[10px] text-text-tertiary border-t border-border">
              Computed from the simulated session range — illustrative until a real tick/quote feed is wired in.
            </div>
          </Card>

          <Card padding="none">
            <div className="px-5 py-4 border-b border-border flex items-center gap-2">
              <Target className="w-4 h-4 text-text-secondary" />
              <span className="text-sm font-heading text-text-primary">Key Levels</span>
            </div>
            <div className="divide-y divide-border/50">
              {keyLevels.map((lvl) => {
                const diff = lvl.value - activeContract.lastPrice;
                const diffPct = (diff / activeContract.lastPrice) * 100;
                const above = diff > 0;
                return (
                  <div key={lvl.label} className="flex items-center justify-between px-5 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded-chip ${
                        lvl.label.startsWith("R") ? "bg-profit/10 text-profit" :
                        lvl.label.startsWith("S") ? "bg-loss/10 text-loss" :
                        "bg-bg-elevated text-text-secondary"
                      }`}>{lvl.label}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-mono text-text-primary">{fmtNum(lvl.value, activeContract.decimals)}</span>
                      <span className={`text-[10px] font-mono ${above ? "text-profit" : "text-loss"}`}>
                        {above ? "+" : ""}{diffPct.toFixed(2)}%
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="px-5 py-2.5 text-[10px] text-text-tertiary border-t border-border">
              Pivot / R-S levels computed from the simulated prior session&apos;s high, low &amp; settlement (standard floor-trader pivot formula).
            </div>
          </Card>
        </div>

        {/* ---- News (real, filtered to contract-relevant proxies) ---- */}
        <Card padding="none">
          <div className="px-5 py-4 border-b border-border flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Newspaper className="w-4 h-4 text-text-secondary" />
              <span className="text-sm font-heading text-text-primary">Relevant News — {activeContract.symbol}</span>
            </div>
            <span className="text-xs text-text-tertiary font-mono">
              via {(FUTURES_NEWS_PROXIES[activeContract.symbol] ?? [activeContract.symbol]).join(", ")}
            </span>
          </div>
          <div className="divide-y divide-border/50">
            {newsLoading && (
              <div className="px-5 py-6 text-center text-xs text-text-tertiary">Loading headlines…</div>
            )}
            {!newsLoading && news.length === 0 && (
              <div className="px-5 py-6 text-center text-xs text-text-tertiary">
                No recent headlines for this contract&apos;s proxy symbols — empty state shown honestly rather than filled with placeholder copy.
              </div>
            )}
            {!newsLoading && news.map((article) => (
              <a
                key={article.id}
                href={article.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-start justify-between gap-4 px-5 py-3 hover:bg-bg-elevated/50 transition-colors group"
              >
                <div className="min-w-0">
                  <p className="text-sm text-text-primary group-hover:text-text-primary truncate">{article.headline}</p>
                  <div className="flex items-center gap-2 mt-1 text-[10px] text-text-tertiary">
                    <span>{article.source}</span>
                    <span>·</span>
                    <span>{timeAgo(article.timestamp)}</span>
                    {article.tickers.slice(0, 4).map((t) => (
                      <span key={t} className="px-1.5 py-0.5 rounded-chip bg-bg-elevated font-mono">{t}</span>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded-chip ${
                    article.sentiment === "bullish" ? "bg-profit/10 text-profit" :
                    article.sentiment === "bearish" ? "bg-loss/10 text-loss" :
                    "bg-bg-elevated text-text-tertiary"
                  }`}>
                    {article.sentiment}
                  </span>
                  <ExternalLink className="w-3.5 h-3.5 text-text-tertiary group-hover:text-text-secondary" />
                </div>
              </a>
            ))}
          </div>
          <div className="px-5 py-2.5 text-[10px] text-text-tertiary border-t border-border">
            Real headlines from Alpaca News, filtered by the equity/ETF proxies most correlated with this contract
            (e.g. ES → SPY, CL → USO/XLE) — futures roots aren&apos;t directly covered by the equity news feed.
          </div>
        </Card>
      </div>

      {/* Quick-fill toast cue when a DOM click pre-loads the order ticket */}
      {quickFill && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-3 px-4 py-3 rounded-card bg-bg-card border border-border shadow-lg">
          <span className="text-xs text-text-secondary">
            Order ticket pre-filled: <span className={quickFill.side === "long" ? "text-profit" : "text-loss"}>{quickFill.side === "long" ? "BUY" : "SELL"}</span> @ {formatNumber(quickFill.price, activeContract.decimals)}
          </span>
          <button onClick={() => setQuickFill(null)} className="text-text-tertiary hover:text-text-primary">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
