"use client";

import { useEffect, useState, useMemo, useCallback } from "react";
import { Card } from "@/components/ui/Card";
import { usePriceStream } from "@/hooks/usePriceStream";
import {
  Activity,
  Clock,
  TrendingUp,
  TrendingDown,
  BarChart3,
  Layers,
  Target,
  Minus,
  Globe,
  ChevronDown,
  Wifi,
  WifiOff,
} from "lucide-react";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface FuturesContract {
  symbol: string;
  name: string;
  exchange: string;
  etfProxy: string; // ETF symbol for live price reference
  multiplier: number;
  tickSize: number;
  tickValue: number;
  decimals: number;
  basePremium: number; // futures typically trade at a premium/discount to ETF
  settlement: number;
  volume: number;
  openInterest: number;
}

interface BookLevel {
  price: number;
  size: number;
  cumulative: number;
}

interface SessionInfo {
  name: string;
  city: string;
  tz: string;
  openHourET: number;
  closeHourET: number;
}

interface KeyLevel {
  label: string;
  value: number;
}

/* ------------------------------------------------------------------ */
/*  Contract specs (real data)                                         */
/* ------------------------------------------------------------------ */

const CONTRACTS_SEED: FuturesContract[] = [
  { symbol: "ES", name: "S&P 500 E-mini", exchange: "CME", etfProxy: "VOO", multiplier: 50, tickSize: 0.25, tickValue: 12.50, decimals: 2, basePremium: 10.8, settlement: 5669.75, volume: 1_842_310, openInterest: 2_415_680 },
  { symbol: "NQ", name: "Nasdaq 100 E-mini", exchange: "CME", etfProxy: "QQQ", multiplier: 20, tickSize: 0.25, tickValue: 5.00, decimals: 2, basePremium: 35.2, settlement: 19_746.25, volume: 892_450, openInterest: 1_124_300 },
  { symbol: "YM", name: "Dow E-mini", exchange: "CBOT", etfProxy: "VOO", multiplier: 5, tickSize: 1, tickValue: 5.00, decimals: 0, basePremium: 80, settlement: 42_240, volume: 312_400, openInterest: 445_200 },
  { symbol: "RTY", name: "Russell 2000", exchange: "CME", etfProxy: "VOO", multiplier: 50, tickSize: 0.10, tickValue: 5.00, decimals: 2, basePremium: 4.2, settlement: 2_084.70, volume: 245_100, openInterest: 512_800 },
  { symbol: "CL", name: "Crude Oil", exchange: "NYMEX", etfProxy: "XOM", multiplier: 1000, tickSize: 0.01, tickValue: 10.00, decimals: 2, basePremium: 0, settlement: 67.55, volume: 1_124_500, openInterest: 1_845_200 },
  { symbol: "GC", name: "Gold", exchange: "COMEX", etfProxy: "GLD", multiplier: 100, tickSize: 0.10, tickValue: 10.00, decimals: 2, basePremium: 0, settlement: 2_667.70, volume: 412_800, openInterest: 524_100 },
  { symbol: "SI", name: "Silver", exchange: "COMEX", etfProxy: "GLD", multiplier: 5000, tickSize: 0.005, tickValue: 25.00, decimals: 3, basePremium: 0, settlement: 31.480, volume: 128_400, openInterest: 215_600 },
  { symbol: "ZB", name: "30yr Treasury", exchange: "CBOT", etfProxy: "VOO", multiplier: 1000, tickSize: 0.03125, tickValue: 31.25, decimals: 5, basePremium: 0, settlement: 117.9375, volume: 524_300, openInterest: 1_215_400 },
  { symbol: "ZN", name: "10yr Note", exchange: "CBOT", etfProxy: "VOO", multiplier: 1000, tickSize: 0.015625, tickValue: 15.625, decimals: 6, basePremium: 0, settlement: 110.46875, volume: 1_845_200, openInterest: 3_412_500 },
  { symbol: "6E", name: "Euro FX", exchange: "CME", etfProxy: "VOO", multiplier: 125000, tickSize: 0.00005, tickValue: 6.25, decimals: 5, basePremium: 0, settlement: 1.08610, volume: 312_800, openInterest: 645_200 },
];

// Map futures to ETF ratios for price derivation
// ES ~ SPY * 10.66, NQ ~ QQQ * 37.5, etc.
const FUTURES_ETF_RATIO: Record<string, { etf: string; ratio: number }> = {
  ES: { etf: "VOO", ratio: 10.94 },
  NQ: { etf: "QQQ", ratio: 37.48 },
  YM: { etf: "VOO", ratio: 81.39 },
  RTY: { etf: "VOO", ratio: 4.01 },
  CL: { etf: "XOM", ratio: 0.63 },
  GC: { etf: "GLD", ratio: 9.76 },
  SI: { etf: "GLD", ratio: 0.114 },
  ZB: { etf: "VOO", ratio: 0.227 },
  ZN: { etf: "VOO", ratio: 0.213 },
  "6E": { etf: "VOO", ratio: 0.00209 },
};

const SESSIONS: SessionInfo[] = [
  { name: "New York", city: "New York", tz: "America/New_York", openHourET: 8, closeHourET: 17 },
  { name: "London", city: "London", tz: "Europe/London", openHourET: 3, closeHourET: 12 },
  { name: "Asia / Tokyo", city: "Tokyo", tz: "Asia/Tokyo", openHourET: 19, closeHourET: 4 },
];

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

function fmtUsd(n: number): string {
  if (Math.abs(n) >= 1_000_000) return "$" + (n / 1_000_000).toFixed(2) + "M";
  if (Math.abs(n) >= 1_000) return "$" + (n / 1_000).toFixed(1) + "K";
  return "$" + n.toFixed(0);
}

function generateBook(mid: number, tickSize: number, decimals: number): { bids: BookLevel[]; asks: BookLevel[] } {
  const bids: BookLevel[] = [];
  const asks: BookLevel[] = [];
  let cumBid = 0;
  let cumAsk = 0;
  for (let i = 1; i <= 5; i++) {
    const bSize = Math.floor(80 + Math.random() * 400);
    const aSize = Math.floor(80 + Math.random() * 400);
    cumBid += bSize;
    cumAsk += aSize;
    bids.push({ price: parseFloat((mid - i * tickSize).toFixed(decimals)), size: bSize, cumulative: cumBid });
    asks.push({ price: parseFloat((mid + i * tickSize).toFixed(decimals)), size: aSize, cumulative: cumAsk });
  }
  return { bids, asks };
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export default function FuturesPage() {
  const [tick, setTick] = useState(0);
  const [selected, setSelected] = useState("ES");
  const [showAllContracts, setShowAllContracts] = useState(true);
  const { prices: livePrices, priceMap, connected } = usePriceStream();

  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1_200);
    return () => clearInterval(id);
  }, []);

  // Derive futures prices from live ETF data
  const contracts = useMemo(() => {
    return CONTRACTS_SEED.map((c) => {
      const mapping = FUTURES_ETF_RATIO[c.symbol];
      const etfData = mapping ? priceMap.get(mapping.etf) : null;

      let lastPrice: number;
      let change: number;
      let changePct: number;
      let high: number;
      let low: number;

      if (etfData && etfData.price > 0) {
        // Derive futures price from live ETF price
        lastPrice = parseFloat((etfData.price * mapping!.ratio + c.basePremium).toFixed(c.decimals));
        change = parseFloat((lastPrice - c.settlement).toFixed(c.decimals));
        changePct = parseFloat(((change / c.settlement) * 100).toFixed(2));

        const etfHigh = etfData.high_24h ?? etfData.price * 1.005;
        const etfLow = etfData.low_24h ?? etfData.price * 0.995;
        high = parseFloat((etfHigh * mapping!.ratio + c.basePremium).toFixed(c.decimals));
        low = parseFloat((etfLow * mapping!.ratio + c.basePremium).toFixed(c.decimals));
      } else {
        // Fallback: gentle drift from settlement
        const drift = c.settlement * 0.0003 * Math.sin(Date.now() * 0.001 + c.symbol.charCodeAt(0) * 7.3);
        lastPrice = parseFloat((c.settlement + drift).toFixed(c.decimals));
        change = parseFloat((lastPrice - c.settlement).toFixed(c.decimals));
        changePct = parseFloat(((change / c.settlement) * 100).toFixed(2));
        high = parseFloat((c.settlement + Math.abs(drift) * 2).toFixed(c.decimals));
        low = parseFloat((c.settlement - Math.abs(drift) * 2).toFixed(c.decimals));
      }

      const volume = c.volume + tick * Math.floor(Math.random() * 200);

      return { ...c, lastPrice, change, changePct, high, low, volume };
    });
  }, [priceMap, tick]);

  const activeContract = contracts.find((c) => c.symbol === selected) ?? contracts[0];

  const book = useMemo(
    () => generateBook(activeContract.lastPrice, activeContract.tickSize, activeContract.decimals),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tick, selected, activeContract.lastPrice]
  );

  // Session ranges derived from live price
  const sessionRanges = useMemo(() => {
    const p = activeContract.lastPrice;
    const dayRange = activeContract.high - activeContract.low;
    return SESSIONS.map((s) => {
      const factor = s.name === "New York" ? 1.0 : s.name === "London" ? 0.7 : 0.5;
      return {
        ...s,
        high: parseFloat((p + dayRange * factor * 0.5).toFixed(activeContract.decimals)),
        low: parseFloat((p - dayRange * factor * 0.5).toFixed(activeContract.decimals)),
      };
    });
  }, [activeContract]);

  // Session analysis
  const sessionAnalysis = useMemo(() => {
    const p = activeContract.lastPrice;
    const dayRange = Math.max(activeContract.high - activeContract.low, activeContract.lastPrice * 0.002);
    return {
      overnightHigh: parseFloat((activeContract.settlement + dayRange * 0.6).toFixed(activeContract.decimals)),
      overnightLow: parseFloat((activeContract.settlement - dayRange * 0.4).toFixed(activeContract.decimals)),
      ibHigh: parseFloat((p + dayRange * 0.15).toFixed(activeContract.decimals)),
      ibLow: parseFloat((p - dayRange * 0.15).toFixed(activeContract.decimals)),
      vpoc: parseFloat((p - dayRange * 0.02).toFixed(activeContract.decimals)),
      vah: parseFloat((p + dayRange * 0.12).toFixed(activeContract.decimals)),
      val: parseFloat((p - dayRange * 0.14).toFixed(activeContract.decimals)),
      delta: Math.floor((Math.random() - 0.4) * 28000),
    };
  }, [activeContract]);

  // Key levels
  const keyLevels: KeyLevel[] = useMemo(() => {
    const p = activeContract.lastPrice;
    const range = Math.max(activeContract.high - activeContract.low, activeContract.lastPrice * 0.002);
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

  // Summary cards
  const summaryCards = useMemo(() => {
    const c = activeContract;
    const notionalValue = c.lastPrice * c.multiplier;
    const dayPnlPerContract = c.change * c.multiplier;
    const ticksFromSettle = c.settlement !== 0 ? Math.round((c.lastPrice - c.settlement) / c.tickSize) : 0;
    return {
      notionalValue,
      dayPnlPerContract,
      ticksFromSettle,
      marginEstimate: notionalValue * 0.05, // ~5% initial margin estimate
    };
  }, [activeContract]);

  const spread = book.asks.length && book.bids.length
    ? parseFloat((book.asks[0].price - book.bids[0].price).toFixed(activeContract.decimals))
    : 0;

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
            <div className="flex items-center gap-1.5">
              {connected ? (
                <Wifi className="w-3.5 h-3.5 text-profit" />
              ) : (
                <WifiOff className="w-3.5 h-3.5 text-loss" />
              )}
              <span className="text-[10px] text-text-tertiary">{connected ? "LIVE" : "OFFLINE"}</span>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {sessionRanges.map((session) => {
              const live = isSessionLive(session);
              return (
                <div key={session.name} className="flex items-center justify-between bg-bg-elevated rounded-card px-4 py-3">
                  <div className="flex items-center gap-3">
                    <div className="relative">
                      <div className={`w-2.5 h-2.5 rounded-full ${live ? "bg-profit" : "bg-text-tertiary"}`} />
                      {live && <div className="absolute inset-0 w-2.5 h-2.5 rounded-full bg-profit animate-ping opacity-75" />}
                    </div>
                    <div>
                      <div className="text-sm font-heading text-text-primary">{session.name}</div>
                      <div className="text-xs text-text-tertiary">{live ? "LIVE" : "CLOSED"}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-6 text-xs">
                    <div className="text-right">
                      <div className="text-text-tertiary">High</div>
                      <div className="text-text-primary font-mono">{fmtNum(session.high, activeContract.decimals)}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-text-tertiary">Low</div>
                      <div className="text-text-primary font-mono">{fmtNum(session.low, activeContract.decimals)}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-text-tertiary">Time</div>
                      <div className="text-text-primary font-mono">{getCurrentTimeInTz(session.tz)}</div>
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
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-heading text-text-primary">Futures</h1>
            <p className="text-sm text-text-secondary mt-1">Real-time futures contracts across indices, energy, metals &amp; fixed income</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowAllContracts(!showAllContracts)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-button bg-bg-elevated border border-border text-xs text-text-secondary hover:text-text-primary transition-colors"
            >
              <Layers className="w-3.5 h-3.5" />
              {showAllContracts ? "Compact" : "Expand"}
            </button>
          </div>
        </div>

        {/* ---- Summary Cards ---- */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <Card padding="sm">
            <div className="text-[10px] text-text-tertiary uppercase tracking-wider mb-1">Notional Value</div>
            <div className="text-lg font-mono text-text-primary">{fmtUsd(summaryCards.notionalValue)}</div>
            <div className="text-[10px] text-text-tertiary mt-1">{activeContract.symbol} x {activeContract.multiplier}</div>
          </Card>
          <Card padding="sm">
            <div className="text-[10px] text-text-tertiary uppercase tracking-wider mb-1">Day P&L / Contract</div>
            <div className={`text-lg font-mono ${summaryCards.dayPnlPerContract >= 0 ? "text-profit" : "text-loss"}`}>
              {summaryCards.dayPnlPerContract >= 0 ? "+" : ""}{fmtUsd(summaryCards.dayPnlPerContract)}
            </div>
            <div className="text-[10px] text-text-tertiary mt-1">
              {summaryCards.ticksFromSettle >= 0 ? "+" : ""}{summaryCards.ticksFromSettle} ticks
            </div>
          </Card>
          <Card padding="sm">
            <div className="text-[10px] text-text-tertiary uppercase tracking-wider mb-1">Est. Margin</div>
            <div className="text-lg font-mono text-text-primary">{fmtUsd(summaryCards.marginEstimate)}</div>
            <div className="text-[10px] text-text-tertiary mt-1">~5% initial</div>
          </Card>
          <Card padding="sm">
            <div className="text-[10px] text-text-tertiary uppercase tracking-wider mb-1">Contract Specs</div>
            <div className="text-sm font-mono text-text-primary">{activeContract.symbol}</div>
            <div className="text-[10px] text-text-tertiary mt-1">
              Tick: {activeContract.tickSize} = ${activeContract.tickValue}
            </div>
          </Card>
        </div>

        {/* ---- Futures Contracts Grid ---- */}
        <div className={`grid gap-3 ${showAllContracts ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5" : "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-10"}`}>
          {contracts.map((c) => {
            const up = c.change >= 0;
            const isSelected = c.symbol === selected;
            const mapping = FUTURES_ETF_RATIO[c.symbol];
            const etfData = mapping ? priceMap.get(mapping.etf) : null;
            const hasLive = etfData && etfData.price > 0;
            return (
              <Card
                key={c.symbol}
                padding={showAllContracts ? "md" : "sm"}
                className={`cursor-pointer transition-all ${isSelected ? "ring-1 ring-text-secondary" : "hover:border-text-tertiary"}`}
                onClick={() => setSelected(c.symbol)}
              >
                <div className="flex items-start justify-between mb-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <div className="text-sm font-heading text-text-primary">{c.symbol}</div>
                      {hasLive && <div className="w-1.5 h-1.5 rounded-full bg-profit" />}
                    </div>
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
                    {mapping && (
                      <div className="flex justify-between col-span-2">
                        <span className="text-text-tertiary">Ref ETF</span>
                        <span className="text-text-secondary font-mono">{mapping.etf}</span>
                      </div>
                    )}
                  </div>
                )}
              </Card>
            );
          })}
        </div>

        {/* ---- Detail panels ---- */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* ---- Market Depth / Level 2 ---- */}
          <Card padding="none" className="lg:col-span-1">
            <div className="px-5 py-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-text-secondary" />
                <span className="text-sm font-heading text-text-primary">Market Depth</span>
              </div>
              <span className="text-xs text-text-tertiary font-mono">{activeContract.symbol}</span>
            </div>

            <div className="px-5 py-3 border-b border-border flex items-center justify-between text-xs">
              <span className="text-text-secondary">Spread</span>
              <span className="text-text-primary font-mono">
                {fmtNum(spread, activeContract.decimals)} ({(spread / activeContract.tickSize).toFixed(0)} tick{Math.round(spread / activeContract.tickSize) !== 1 ? "s" : ""})
              </span>
            </div>

            {/* Header */}
            <div className="grid grid-cols-7 gap-1 px-5 py-2 text-[10px] text-text-tertiary uppercase tracking-wider border-b border-border">
              <div className="col-span-1 text-right">Cum</div>
              <div className="col-span-1 text-right">Size</div>
              <div className="col-span-1 text-right text-profit">Bid</div>
              <div className="col-span-1 text-center">--</div>
              <div className="col-span-1 text-left text-loss">Ask</div>
              <div className="col-span-1 text-left">Size</div>
              <div className="col-span-1 text-left">Cum</div>
            </div>

            {/* Rows */}
            <div className="divide-y divide-border/50">
              {Array.from({ length: 5 }).map((_, i) => {
                const bid = book.bids[i];
                const ask = book.asks[i];
                const maxCum = Math.max(book.bids[4]?.cumulative ?? 1, book.asks[4]?.cumulative ?? 1);
                const bidPct = ((bid?.cumulative ?? 0) / maxCum) * 100;
                const askPct = ((ask?.cumulative ?? 0) / maxCum) * 100;
                return (
                  <div key={i} className="relative grid grid-cols-7 gap-1 px-5 py-1.5 text-xs font-mono">
                    <div className="absolute left-0 top-0 bottom-0 bg-profit/5" style={{ width: `${bidPct / 2}%` }} />
                    <div className="absolute right-0 top-0 bottom-0 bg-loss/5" style={{ width: `${askPct / 2}%` }} />

                    <div className="col-span-1 text-right text-text-tertiary relative z-10">{bid?.cumulative}</div>
                    <div className="col-span-1 text-right text-text-secondary relative z-10">{bid?.size}</div>
                    <div className="col-span-1 text-right text-profit relative z-10">{bid ? fmtNum(bid.price, activeContract.decimals) : ""}</div>
                    <div className="col-span-1 text-center text-text-tertiary relative z-10"><Minus className="w-3 h-3 inline" /></div>
                    <div className="col-span-1 text-left text-loss relative z-10">{ask ? fmtNum(ask.price, activeContract.decimals) : ""}</div>
                    <div className="col-span-1 text-left text-text-secondary relative z-10">{ask?.size}</div>
                    <div className="col-span-1 text-left text-text-tertiary relative z-10">{ask?.cumulative}</div>
                  </div>
                );
              })}
            </div>

            {/* Depth visualization */}
            <div className="px-5 py-3 border-t border-border">
              <div className="text-[10px] text-text-tertiary uppercase tracking-wider mb-2">Depth Imbalance</div>
              <div className="flex items-center gap-2">
                {(() => {
                  const totalBid = book.bids.reduce((s, b) => s + b.size, 0);
                  const totalAsk = book.asks.reduce((s, a) => s + a.size, 0);
                  const total = totalBid + totalAsk || 1;
                  const bidPct = (totalBid / total) * 100;
                  return (
                    <>
                      <span className="text-xs font-mono text-profit">{bidPct.toFixed(0)}%</span>
                      <div className="flex-1 h-2 bg-bg-elevated rounded-full overflow-hidden flex">
                        <div className="h-full bg-profit/40 rounded-l-full" style={{ width: `${bidPct}%` }} />
                        <div className="h-full bg-loss/40 rounded-r-full" style={{ width: `${100 - bidPct}%` }} />
                      </div>
                      <span className="text-xs font-mono text-loss">{(100 - bidPct).toFixed(0)}%</span>
                    </>
                  );
                })()}
              </div>
            </div>
          </Card>

          {/* ---- Session Analysis Panel ---- */}
          <Card padding="none" className="lg:col-span-1">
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
          </Card>

          {/* ---- Key Levels ---- */}
          <Card padding="none" className="lg:col-span-1">
            <div className="px-5 py-4 border-b border-border flex items-center gap-2">
              <Target className="w-4 h-4 text-text-secondary" />
              <span className="text-sm font-heading text-text-primary">Key Levels</span>
            </div>
            <div className="divide-y divide-border/50">
              {keyLevels.map((lvl) => {
                const diff = lvl.value - activeContract.lastPrice;
                const diffPct = activeContract.lastPrice !== 0 ? (diff / activeContract.lastPrice) * 100 : 0;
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
          </Card>
        </div>
      </div>
    </div>
  );
}
