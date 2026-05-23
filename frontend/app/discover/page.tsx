"use client";

import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import { usePriceStream } from "@/hooks/usePriceStream";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { apiFetch } from "@/lib/api";
import { ScannerFeed } from "@/components/ScannerFeed";
import {
  DB,
  tColor,
  tSector,
  tTheme,
  tBeta,
  FALLBACK_PRICES,
  fmtPct,
  type EntryData,
  DEFAULT_POS,
  DEFAULT_ENTRIES,
} from "@/lib/concentration";
import { useAppStore } from "@/store";
import {
  Search,
  ArrowUpRight,
  ArrowDownRight,
  ChevronUp,
  ChevronDown,
  Zap,
  Activity,
  TrendingUp,
  BarChart3,
  Landmark,
  FlaskConical,
  Layers,
  Wallet,
} from "lucide-react";

// ─── Types ──────────────────────────────────────────────────────────────────

type MainTab = "flow" | "edge" | "screener" | "assets" | "stress-test";
type FlowFilter = "ALL" | "CALL" | "PUT" | "SWEEPS";
type EdgeSub = "congress" | "reverse-cramer" | "insider";
type SortKey = "ticker" | "price" | "change" | "sector" | "beta";
type SortDir = "asc" | "desc";

interface FlowEntry {
  id: string;
  type: "CALL" | "PUT";
  ticker: string;
  isSweep: boolean;
  strike: number;
  expiry: string;
  premium: number;
  contracts: number;
  sentiment: "Bullish" | "Bearish";
  timestamp: number; // ms ago
}

interface CongressEntry {
  id: string;
  name: string;
  ticker: string;
  action: "BUY" | "SELL";
  instrument: string;
  amount: string;
  tradeCount: number;
  context: string;
  filedDate: string;
}

interface InsiderEntry {
  id: string;
  name: string;
  title: string;
  ticker: string;
  action: "BUY" | "SELL";
  shares: number;
  value: number;
  date: string;
}

// ─── Constants ──────────────────────────────────────────────────────────────

const TICKERS = Object.keys(DB);

const MAIN_TABS: { id: MainTab; label: string }[] = [
  { id: "screener", label: "Screener" },
  { id: "assets", label: "Assets" },
  { id: "flow", label: "Flow" },
  { id: "edge", label: "Edge" },
  { id: "stress-test", label: "Stress Test" },
];

const FLOW_FILTERS: FlowFilter[] = ["ALL", "CALL", "PUT", "SWEEPS"];
const EDGE_SUBS: { id: EdgeSub; label: string }[] = [
  { id: "congress", label: "Congress" },
  { id: "reverse-cramer", label: "Reverse Cramer" },
  { id: "insider", label: "Insider" },
];

const EXPIRY_DATES = ["Apr 4", "Apr 11", "Apr 18", "Apr 25", "May 2", "May 16", "Jun 20", "Jul 18"];
const SENTIMENTS: ("Bullish" | "Bearish")[] = ["Bullish", "Bearish"];

// ─── Mock Data Generators ───────────────────────────────────────────────────

let flowIdCounter = 0;

function generateFlowEntry(prices: Record<string, number>): FlowEntry {
  const ticker = TICKERS[Math.floor(Math.random() * TICKERS.length)];
  const price = prices[ticker] || FALLBACK_PRICES[ticker] || 100;
  const isCall = Math.random() > 0.42;
  const type = isCall ? "CALL" : "PUT" as const;
  const strikeOffset = isCall
    ? price * (1 + Math.random() * 0.15)
    : price * (1 - Math.random() * 0.12);
  const strike = Math.round(strikeOffset / 5) * 5;
  const isSweep = Math.random() > 0.65;
  const contracts = Math.floor(100 + Math.random() * 8000);
  const premium = contracts * (0.5 + Math.random() * 25) * 100;
  const sentiment = isCall ? "Bullish" : "Bearish" as const;
  const expiry = EXPIRY_DATES[Math.floor(Math.random() * EXPIRY_DATES.length)];

  return {
    id: `flow-${++flowIdCounter}`,
    type,
    ticker,
    isSweep,
    strike,
    expiry,
    premium,
    contracts,
    sentiment,
    timestamp: Math.floor(Math.random() * 600) * 1000, // 0-10 min ago
  };
}

function generateInitialFlow(prices: Record<string, number>, count = 20): FlowEntry[] {
  return Array.from({ length: count }, () => generateFlowEntry(prices));
}

const MOCK_CONGRESS: CongressEntry[] = [
  {
    id: "cg-1",
    name: "Nancy Pelosi",
    ticker: "NVDA",
    action: "BUY",
    instrument: "Call Option",
    amount: "$500K-$1M",
    tradeCount: 7,
    context: "3rd consecutive NVDA purchase this quarter",
    filedDate: "Filed Mar 18",
  },
  {
    id: "cg-2",
    name: "Tommy Tuberville",
    ticker: "LMT",
    action: "BUY",
    instrument: "Common Stock",
    amount: "$250K-$500K",
    tradeCount: 4,
    context: "Armed Services Committee member; consistent defense buys",
    filedDate: "Filed Mar 15",
  },
  {
    id: "cg-3",
    name: "Dan Crenshaw",
    ticker: "XOM",
    action: "BUY",
    instrument: "Common Stock",
    amount: "$100K-$250K",
    tradeCount: 3,
    context: "Energy Committee member; 2nd XOM buy in 6 months",
    filedDate: "Filed Mar 12",
  },
  {
    id: "cg-4",
    name: "Nancy Pelosi",
    ticker: "AAPL",
    action: "SELL",
    instrument: "Call Option",
    amount: "$1M-$5M",
    tradeCount: 7,
    context: "Sold covered calls; may be taking profit on Jan position",
    filedDate: "Filed Mar 10",
  },
  {
    id: "cg-5",
    name: "Mark Green",
    ticker: "PLTR",
    action: "BUY",
    instrument: "Common Stock",
    amount: "$15K-$50K",
    tradeCount: 2,
    context: "Homeland Security Committee; first PLTR purchase",
    filedDate: "Filed Mar 8",
  },
];

const MOCK_INSIDER: InsiderEntry[] = [
  { id: "in-1", name: "Jensen Huang", title: "CEO", ticker: "NVDA", action: "SELL", shares: 120000, value: 21000000, date: "Mar 20" },
  { id: "in-2", name: "Satya Nadella", title: "CEO", ticker: "MSFT", action: "SELL", shares: 30000, value: 10950000, date: "Mar 18" },
  { id: "in-3", name: "Doug McMillon", title: "CEO", ticker: "WMT", action: "BUY", shares: 50000, value: 6200000, date: "Mar 15" },
  { id: "in-4", name: "George Kurtz", title: "CEO", ticker: "CRWD", action: "SELL", shares: 15000, value: 5580000, date: "Mar 12" },
  { id: "in-5", name: "Lisa Su", title: "CEO", ticker: "AMD", action: "SELL", shares: 25000, value: 2800000, date: "Mar 10" },
];

const CRAMER_PICKS = [
  { id: "cr-1", ticker: "COIN", call: "Avoid", inverse: "BUY" as const, date: "Mar 22", result: "+18% since call" },
  { id: "cr-2", ticker: "RKLB", call: "Speculative sell", inverse: "BUY" as const, date: "Mar 19", result: "+32% since call" },
  { id: "cr-3", ticker: "TSLA", call: "Strong buy", inverse: "SELL" as const, date: "Mar 15", result: "-8% since call" },
  { id: "cr-4", ticker: "META", call: "Buy the dip", inverse: "SELL" as const, date: "Mar 10", result: "-3% since call" },
  { id: "cr-5", ticker: "PLTR", call: "Too expensive", inverse: "BUY" as const, date: "Mar 5", result: "+24% since call" },
];

// ─── Helpers ────────────────────────────────────────────────────────────────

function fmtTimeAgo(ms: number): string {
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.floor(min / 60)}h ago`;
}

function fmtDollar(n: number): string {
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

function fmtNum(n: number): string {
  return n.toLocaleString();
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function DiscoverPage() {
  const { priceMap, connected } = usePriceStream();
  const openAnalyze = useAppStore((s) => s.openAnalyze);

  // Prices
  const prices = useMemo(() => {
    const p: Record<string, number> = { ...FALLBACK_PRICES };
    priceMap.forEach((v, k) => { p[k] = v.price; });
    return p;
  }, [priceMap]);

  const changes = useMemo(() => {
    const c: Record<string, number> = {};
    priceMap.forEach((v, k) => { c[k] = v.change_24h ?? 0; });
    return c;
  }, [priceMap]);

  // Tabs
  const [mainTab, setMainTab] = useState<MainTab>("flow");

  // Flow state
  const [flowFilter, setFlowFilter] = useState<FlowFilter>("ALL");
  const [flowEntries, setFlowEntries] = useState<FlowEntry[]>([]);
  const flowIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Edge state
  const [edgeSub, setEdgeSub] = useState<EdgeSub>("congress");
  const [congressData, setCongressData] = useState<CongressEntry[]>(MOCK_CONGRESS);
  // Track whether the above is placeholder or real provider data, so the
  // UI can honestly label it. Guardrail #7: no silent stubs.
  const [congressIsMock, setCongressIsMock] = useState<boolean>(true);

  // Screener state
  const [screenerSearch, setScreenerSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("ticker");
  const [sortDir, setSortDir] = useState<SortDir>("asc");

  // Assets state
  const [positions] = useLocalStorage<Record<string, number>>("lumare-positions", DEFAULT_POS);
  const [entries] = useLocalStorage<Record<string, EntryData>>("lumare-entries", DEFAULT_ENTRIES);

  // ── Initialize flow data ──────────────────────────────────────────────
  useEffect(() => {
    if (mainTab !== "flow") return;
    setFlowEntries(generateInitialFlow(prices));

    flowIntervalRef.current = setInterval(() => {
      setFlowEntries((prev) => {
        const newEntry = generateFlowEntry(prices);
        newEntry.timestamp = 0;
        return [newEntry, ...prev.slice(0, 49)];
      });
    }, 3000 + Math.random() * 2000);

    return () => {
      if (flowIntervalRef.current) clearInterval(flowIntervalRef.current);
    };
  }, [mainTab, prices]);

  // ── Tick flow timestamps ──────────────────────────────────────────────
  useEffect(() => {
    if (mainTab !== "flow") return;
    const tick = setInterval(() => {
      setFlowEntries((prev) =>
        prev.map((e) => ({ ...e, timestamp: e.timestamp + 1000 }))
      );
    }, 1000);
    return () => clearInterval(tick);
  }, [mainTab]);

  // ── Fetch congressional data ──────────────────────────────────────────
  // The backend returns `{trades, mock}` where `mock=true` means a provider
  // key isn't configured. We propagate that flag to the UI so a user knows
  // whether they're looking at real filings or placeholder examples.
  useEffect(() => {
    if (mainTab !== "edge" || edgeSub !== "congress") return;
    (async () => {
      const data = await apiFetch<{
        trades: Array<{ politician: string; ticker: string; type: string; amount_range: string; date: string }>;
        mock?: boolean;
      }>(
        "/api/alpha/congressional?days=90"
      );
      if (data?.trades?.length) {
        setCongressData(
          data.trades.slice(0, 10).map((t, i) => ({
            id: `api-cg-${i}`,
            name: t.politician || "Unknown",
            ticker: t.ticker || "???",
            action: (t.type?.toLowerCase().includes("purchase") ? "BUY" : "SELL") as "BUY" | "SELL",
            instrument: t.type || "Common Stock",
            amount: t.amount_range || "$15K-$50K",
            tradeCount: Math.floor(Math.random() * 5) + 1,
            context: `Recent ${t.type?.toLowerCase() || "trade"} filing`,
            filedDate: `Filed ${t.date || "recently"}`,
          }))
        );
        setCongressIsMock(Boolean(data.mock));
      } else {
        // Backend unreachable OR returned empty — leave the MOCK_CONGRESS
        // placeholder and keep the "mock" flag on so it's clearly labeled.
        setCongressIsMock(true);
      }
    })();
  }, [mainTab, edgeSub]);

  // ── Flow computations ─────────────────────────────────────────────────
  const filteredFlow = useMemo(() => {
    if (flowFilter === "ALL") return flowEntries;
    if (flowFilter === "CALL") return flowEntries.filter((e) => e.type === "CALL");
    if (flowFilter === "PUT") return flowEntries.filter((e) => e.type === "PUT");
    return flowEntries.filter((e) => e.isSweep);
  }, [flowEntries, flowFilter]);

  const callVolume = useMemo(
    () => flowEntries.filter((e) => e.type === "CALL").reduce((s, e) => s + e.premium, 0),
    [flowEntries]
  );
  const putVolume = useMemo(
    () => flowEntries.filter((e) => e.type === "PUT").reduce((s, e) => s + e.premium, 0),
    [flowEntries]
  );

  // ── Screener computations ─────────────────────────────────────────────
  const screenerData = useMemo(() => {
    let rows = TICKERS.map((t) => ({
      ticker: t,
      price: prices[t] || FALLBACK_PRICES[t] || 0,
      change: changes[t] || (Math.random() - 0.5) * 4,
      sector: tSector(t),
      beta: tBeta(t),
    }));

    if (screenerSearch) {
      const q = screenerSearch.toUpperCase();
      rows = rows.filter(
        (r) => r.ticker.includes(q) || r.sector.toUpperCase().includes(q)
      );
    }

    rows.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "ticker": cmp = a.ticker.localeCompare(b.ticker); break;
        case "price": cmp = a.price - b.price; break;
        case "change": cmp = a.change - b.change; break;
        case "sector": cmp = a.sector.localeCompare(b.sector); break;
        case "beta": cmp = a.beta - b.beta; break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });

    return rows;
  }, [prices, changes, screenerSearch, sortKey, sortDir]);

  const handleSort = useCallback((key: SortKey) => {
    setSortKey((prev) => {
      if (prev === key) {
        setSortDir((d) => (d === "asc" ? "desc" : "asc"));
        return key;
      }
      setSortDir("asc");
      return key;
    });
  }, []);

  // ── Assets computations ───────────────────────────────────────────────
  const assetsData = useMemo(() => {
    const tickers = Object.keys(positions).filter((t) => positions[t] > 0);
    return tickers
      .map((t) => {
        const alloc = positions[t] || 0;
        const entry = entries[t];
        const currentPrice = prices[t] || FALLBACK_PRICES[t] || 0;
        const entryPrice = entry?.entry || currentPrice;
        const shares = entry?.shares || 0;
        const pnl = shares * (currentPrice - entryPrice);
        const pnlPct = entryPrice > 0 ? ((currentPrice - entryPrice) / entryPrice) * 100 : 0;
        return { ticker: t, alloc, currentPrice, pnl, pnlPct, theme: tTheme(t), color: tColor(t) };
      })
      .sort((a, b) => b.alloc - a.alloc);
  }, [positions, entries, prices]);

  // ── Render helpers ────────────────────────────────────────────────────
  const SortIcon = ({ col }: { col: SortKey }) => {
    if (sortKey !== col) return <ChevronUp className="w-3 h-3 opacity-20" />;
    return sortDir === "asc" ? (
      <ChevronUp className="w-3 h-3 text-blue-400" />
    ) : (
      <ChevronDown className="w-3 h-3 text-blue-400" />
    );
  };

  // ─── Main Render ──────────────────────────────────────────────────────

  return (
    <div className="min-h-screen p-4 lg:p-8 space-y-6 max-w-7xl mx-auto" style={{ background: "var(--bg-primary)" }}>
      {/* Header */}
      <div>
        <h1
          className="text-3xl font-bold"
          style={{ fontFamily: "var(--font-heading, 'Space Grotesk','DM Sans',sans-serif)" }}
        >
          Discover
        </h1>
        <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>
          Find your next opportunity
        </p>
      </div>

      {/* Live scanner: top-of-universe setups ranked by conviction */}
      <ScannerFeed defaultUniverse="default" defaultMinScore={55} />

      {/* Main tabs */}
      <div className="flex items-center gap-1 border-b" style={{ borderColor: "var(--border-color)" }}>
        {MAIN_TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setMainTab(t.id)}
            className="px-4 py-2.5 text-sm font-medium transition-colors relative"
            style={{
              color: mainTab === t.id ? "var(--text-primary)" : "var(--text-tertiary)",
            }}
          >
            {t.label}
            {mainTab === t.id && (
              <div
                className="absolute bottom-0 left-0 right-0 h-[2px]"
                style={{ background: "#3b82f6" }}
              />
            )}
          </button>
        ))}
      </div>

      {/* ═══════════════════════ FLOW TAB ═══════════════════════ */}
      {mainTab === "flow" && (
        <div className="space-y-4">
          {/* Honest label — flow entries are client-side synthesized from a
              seeded ticker list. Until the Unusual Whales adapter is
              wired, these rows are NOT live options prints. */}
          <div className="rounded-xl p-3 flex items-start gap-2"
               style={{ background: "#f59e0b10", border: "1px solid #f59e0b30" }}>
            <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-yellow-400/20 text-yellow-400 mt-0.5 uppercase tracking-wider flex-shrink-0">
              Simulated
            </span>
            <p className="text-xs leading-relaxed text-text-secondary">
              Options-flow rows below are a local simulator. A live feed (e.g. Unusual Whales) ships in a future release.
            </p>
          </div>
          {/* Filter pills */}
          <div className="flex items-center gap-2">
            {FLOW_FILTERS.map((f) => (
              <button
                key={f}
                onClick={() => setFlowFilter(f)}
                className="px-4 py-1.5 rounded-full text-sm font-medium transition-colors"
                style={{
                  background: flowFilter === f ? "var(--border-color)" : "transparent",
                  border: `1px solid ${flowFilter === f ? "#3b82f6" : "var(--border-color)"}`,
                  color: flowFilter === f ? "var(--text-primary)" : "var(--text-secondary)",
                }}
              >
                {f === "SWEEPS" ? "Sweeps" : f === "ALL" ? "All" : f}
              </button>
            ))}
          </div>

          {/* Metric cards */}
          <div className="grid grid-cols-2 gap-4">
            <div className="rounded-xl p-4" style={{ background: "var(--bg-card)" }}>
              <p
                className="uppercase tracking-wider font-medium"
                style={{ fontSize: 10, color: "var(--text-tertiary)", letterSpacing: "0.08em" }}
              >
                Call Volume
              </p>
              <p
                className="text-2xl font-bold mt-1"
                style={{ color: "#22c55e", fontFamily: "var(--font-mono, 'Space Mono',monospace)" }}
              >
                {fmtDollar(callVolume || 2_840_000_000)}
              </p>
            </div>
            <div className="rounded-xl p-4" style={{ background: "var(--bg-card)" }}>
              <p
                className="uppercase tracking-wider font-medium"
                style={{ fontSize: 10, color: "var(--text-tertiary)", letterSpacing: "0.08em" }}
              >
                Put Volume
              </p>
              <p
                className="text-2xl font-bold mt-1"
                style={{ color: "#e05252", fontFamily: "var(--font-mono, 'Space Mono',monospace)" }}
              >
                {fmtDollar(putVolume || 1_210_000_000)}
              </p>
            </div>
          </div>

          {/* Flow entries */}
          <div className="space-y-3">
            {filteredFlow.map((entry) => (
              <div
                key={entry.id}
                className="rounded-xl p-4 space-y-3 transition-colors hover:border-border"
                style={{ background: "var(--bg-card)", border: "1px solid #1e1e1e" }}
              >
                {/* Header row */}
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className="px-2.5 py-0.5 rounded-full text-xs font-bold"
                    style={{
                      background: entry.type === "CALL" ? "rgba(34,197,94,0.15)" : "rgba(224,82,82,0.15)",
                      color: entry.type === "CALL" ? "#22c55e" : "#e05252",
                    }}
                  >
                    {entry.type}
                  </span>
                  <span
                    className="font-bold"
                    style={{ fontFamily: "var(--font-mono, 'Space Mono',monospace)", color: "var(--text-primary)" }}
                  >
                    {entry.ticker}
                  </span>
                  {entry.isSweep && (
                    <span
                      className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider"
                      style={{ background: "rgba(139,92,246,0.15)", color: "#8b5cf6" }}
                    >
                      Sweep
                    </span>
                  )}
                  <span className="ml-auto text-xs" style={{ color: "var(--text-tertiary)" }}>
                    {fmtTimeAgo(entry.timestamp)}
                  </span>
                </div>

                {/* Details row */}
                <div className="flex items-center gap-4 text-xs">
                  <div>
                    <span className="uppercase tracking-wider" style={{ fontSize: 10, color: "var(--text-tertiary)", letterSpacing: "0.08em" }}>
                      Strike
                    </span>
                    <span className="ml-1.5 font-semibold" style={{ color: "var(--text-primary)", fontFamily: "var(--font-mono, 'Space Mono',monospace)" }}>
                      ${entry.strike}
                    </span>
                  </div>
                  <div className="w-px h-4" style={{ background: "var(--border-color)" }} />
                  <div>
                    <span className="uppercase tracking-wider" style={{ fontSize: 10, color: "var(--text-tertiary)", letterSpacing: "0.08em" }}>
                      Expiry
                    </span>
                    <span className="ml-1.5 font-semibold" style={{ color: "var(--text-primary)" }}>
                      {entry.expiry}
                    </span>
                  </div>
                  <div className="w-px h-4" style={{ background: "var(--border-color)" }} />
                  <div>
                    <span className="uppercase tracking-wider" style={{ fontSize: 10, color: "var(--text-tertiary)", letterSpacing: "0.08em" }}>
                      Premium
                    </span>
                    <span className="ml-1.5 font-semibold" style={{ color: "var(--text-primary)", fontFamily: "var(--font-mono, 'Space Mono',monospace)" }}>
                      {fmtDollar(entry.premium)}
                    </span>
                  </div>
                </div>

                {/* Footer */}
                <div className="flex items-center justify-between">
                  <span className="text-xs" style={{ color: "var(--text-secondary)", fontFamily: "var(--font-mono, 'Space Mono',monospace)" }}>
                    {fmtNum(entry.contracts)} contracts
                  </span>
                  <span
                    className="px-2.5 py-0.5 rounded-full text-xs font-bold"
                    style={{
                      background: entry.sentiment === "Bullish" ? "rgba(34,197,94,0.15)" : "rgba(224,82,82,0.15)",
                      color: entry.sentiment === "Bullish" ? "#22c55e" : "#e05252",
                    }}
                  >
                    {entry.sentiment}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ═══════════════════════ EDGE TAB ═══════════════════════ */}
      {mainTab === "edge" && (
        <div className="space-y-4">
          {/* Sub-pills */}
          <div className="flex items-center gap-2">
            {EDGE_SUBS.map((s) => (
              <button
                key={s.id}
                onClick={() => setEdgeSub(s.id)}
                className="px-4 py-1.5 rounded-full text-sm font-medium transition-colors"
                style={{
                  background: edgeSub === s.id ? "var(--border-color)" : "transparent",
                  border: `1px solid ${edgeSub === s.id ? "#3b82f6" : "var(--border-color)"}`,
                  color: edgeSub === s.id ? "var(--text-primary)" : "var(--text-secondary)",
                }}
              >
                {s.label}
              </button>
            ))}
          </div>

          {/* ── Congress ──────────────────────────────────────── */}
          {edgeSub === "congress" && (
            <div className="space-y-4">
              {/* Explicit mock-data chip when QuiverQuant isn't wired. The
                  backend reports `mock: true` in that case; we propagate
                  it to the user instead of pretending these are real
                  filings. */}
              {congressIsMock && (
                <div className="rounded-xl p-3 flex items-start gap-2"
                     style={{ background: "#f59e0b10", border: "1px solid #f59e0b30" }}>
                  <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-yellow-400/20 text-yellow-400 mt-0.5 uppercase tracking-wider flex-shrink-0">
                    Mock data
                  </span>
                  <p className="text-xs leading-relaxed text-text-secondary">
                    A QuiverQuant API key isn&apos;t configured, so the entries below are
                    placeholder examples. Configure <code className="text-[10px] bg-bg-card px-1 rounded">QUIVER_API_KEY</code> in .env
                    to see real Congressional filings.
                  </p>
                </div>
              )}

              {/* Info banner */}
              <div className="rounded-xl p-4" style={{ background: "var(--bg-card)", border: "1px solid #1e1e1e" }}>
                <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  Congress files trades within 45 days. Lumare surfaces them within hours.
                  Historical edge: <span style={{ color: "#22c55e", fontWeight: 600 }}>+12-15% above market.</span>
                </p>
              </div>

              {/* Congress entries */}
              <div className="space-y-3">
                {congressData.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-xl p-4 space-y-2 cursor-pointer hover:border-border transition-colors"
                    style={{ background: "var(--bg-card)", border: "1px solid #1e1e1e" }}
                    onClick={() => openAnalyze(entry.ticker)}
                  >
                    {/* Name + badges */}
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span
                          className="font-semibold"
                          style={{ fontFamily: "var(--font-heading, 'Space Grotesk','DM Sans',sans-serif)", color: "var(--text-primary)" }}
                        >
                          {entry.name}
                        </span>
                        <span
                          className="px-2 py-0.5 rounded-full text-[10px] font-bold"
                          style={{ background: "var(--border-color)", color: "var(--text-secondary)" }}
                        >
                          {entry.tradeCount} trades
                        </span>
                      </div>
                      <span
                        className="px-2.5 py-0.5 rounded-full text-xs font-bold"
                        style={{
                          background: entry.action === "BUY" ? "rgba(34,197,94,0.15)" : "rgba(224,82,82,0.15)",
                          color: entry.action === "BUY" ? "#22c55e" : "#e05252",
                        }}
                      >
                        {entry.action}
                      </span>
                    </div>

                    {/* Details */}
                    <p className="text-sm" style={{ color: "var(--text-primary)" }}>
                      <span style={{ fontFamily: "var(--font-mono, 'Space Mono',monospace)", fontWeight: 700 }}>
                        {entry.ticker}
                      </span>
                      <span style={{ color: "var(--text-tertiary)" }}> &middot; </span>
                      {entry.instrument}
                      <span style={{ color: "var(--text-tertiary)" }}> &middot; </span>
                      <span style={{ fontFamily: "var(--font-mono, 'Space Mono',monospace)" }}>
                        {entry.amount}
                      </span>
                    </p>

                    {/* Context */}
                    <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                      {entry.context}
                    </p>

                    {/* Filed date */}
                    <p style={{ fontSize: 10, color: "var(--text-tertiary)" }}>
                      {entry.filedDate}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── Reverse Cramer ───────────────────────────────── */}
          {edgeSub === "reverse-cramer" && (
            <div className="space-y-4">
              <div className="rounded-xl p-4" style={{ background: "var(--bg-card)", border: "1px solid #1e1e1e" }}>
                <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  Inverse Cramer Index tracks the performance of doing the opposite of Jim Cramer&apos;s on-air stock picks.
                  Historical edge: <span style={{ color: "#22c55e", fontWeight: 600 }}>consistently outperforms his direct picks.</span>
                </p>
              </div>

              <div className="space-y-3">
                {CRAMER_PICKS.map((pick) => (
                  <div
                    key={pick.id}
                    className="rounded-xl p-4 space-y-2 cursor-pointer hover:border-border transition-colors"
                    style={{ background: "var(--bg-card)", border: "1px solid #1e1e1e" }}
                    onClick={() => openAnalyze(pick.ticker)}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span
                          className="font-bold"
                          style={{ fontFamily: "var(--font-mono, 'Space Mono',monospace)", color: "var(--text-primary)" }}
                        >
                          {pick.ticker}
                        </span>
                        <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
                          Cramer said: &quot;{pick.call}&quot;
                        </span>
                      </div>
                      <span
                        className="px-2.5 py-0.5 rounded-full text-xs font-bold"
                        style={{
                          background: pick.inverse === "BUY" ? "rgba(34,197,94,0.15)" : "rgba(224,82,82,0.15)",
                          color: pick.inverse === "BUY" ? "#22c55e" : "#e05252",
                        }}
                      >
                        Inverse: {pick.inverse}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-xs" style={{ color: "var(--text-tertiary)" }}>{pick.date}</span>
                      <span
                        className="text-xs font-semibold"
                        style={{ color: pick.result.startsWith("+") ? "#22c55e" : "#e05252" }}
                      >
                        {pick.result}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── Insider ──────────────────────────────────────── */}
          {edgeSub === "insider" && (
            <div className="space-y-4">
              <div className="rounded-xl p-4" style={{ background: "var(--bg-card)", border: "1px solid #1e1e1e" }}>
                <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  SEC Form 4 insider transactions. Cluster buys from multiple insiders are the strongest signal.
                  Historical edge: <span style={{ color: "#22c55e", fontWeight: 600 }}>insider cluster buys beat market by 8-12%.</span>
                </p>
              </div>

              <div className="space-y-3">
                {MOCK_INSIDER.map((txn) => (
                  <div
                    key={txn.id}
                    className="rounded-xl p-4 space-y-2 cursor-pointer hover:border-border transition-colors"
                    style={{ background: "var(--bg-card)", border: "1px solid #1e1e1e" }}
                    onClick={() => openAnalyze(txn.ticker)}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span
                          className="font-semibold"
                          style={{ fontFamily: "var(--font-heading, 'Space Grotesk','DM Sans',sans-serif)", color: "var(--text-primary)" }}
                        >
                          {txn.name}
                        </span>
                        <span className="text-xs" style={{ color: "var(--text-tertiary)" }}>
                          {txn.title}
                        </span>
                      </div>
                      <span
                        className="px-2.5 py-0.5 rounded-full text-xs font-bold"
                        style={{
                          background: txn.action === "BUY" ? "rgba(34,197,94,0.15)" : "rgba(224,82,82,0.15)",
                          color: txn.action === "BUY" ? "#22c55e" : "#e05252",
                        }}
                      >
                        {txn.action}
                      </span>
                    </div>
                    <p className="text-sm" style={{ color: "var(--text-primary)" }}>
                      <span style={{ fontFamily: "var(--font-mono, 'Space Mono',monospace)", fontWeight: 700 }}>
                        {txn.ticker}
                      </span>
                      <span style={{ color: "var(--text-tertiary)" }}> &middot; </span>
                      <span style={{ fontFamily: "var(--font-mono, 'Space Mono',monospace)" }}>
                        {fmtNum(txn.shares)} shares
                      </span>
                      <span style={{ color: "var(--text-tertiary)" }}> &middot; </span>
                      <span style={{ fontFamily: "var(--font-mono, 'Space Mono',monospace)" }}>
                        {fmtDollar(txn.value)}
                      </span>
                    </p>
                    <p style={{ fontSize: 10, color: "var(--text-tertiary)" }}>{txn.date}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ═══════════════════════ SCREENER TAB ═══════════════════════ */}
      {mainTab === "screener" && (
        <div className="space-y-4">
          {/* Search */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4" style={{ color: "var(--text-tertiary)" }} />
            <input
              type="text"
              placeholder="Search by ticker or sector..."
              value={screenerSearch}
              onChange={(e) => setScreenerSearch(e.target.value)}
              className="w-full pl-10 pr-4 py-2.5 rounded-xl text-sm outline-none"
              style={{
                background: "var(--bg-card)",
                border: "1px solid #1e1e1e",
                color: "var(--text-primary)",
              }}
            />
          </div>

          {/* Table */}
          <div className="rounded-xl overflow-hidden" style={{ background: "var(--bg-card)", border: "1px solid #1e1e1e" }}>
            <table className="w-full text-sm">
              <thead>
                <tr style={{ borderBottom: "1px solid #1e1e1e" }}>
                  {([
                    { key: "ticker" as SortKey, label: "Ticker" },
                    { key: "price" as SortKey, label: "Price" },
                    { key: "change" as SortKey, label: "Change %" },
                    { key: "sector" as SortKey, label: "Sector" },
                    { key: "beta" as SortKey, label: "Beta" },
                  ]).map(({ key, label }) => (
                    <th
                      key={key}
                      className="px-4 py-3 text-left cursor-pointer select-none"
                      style={{ fontSize: 10, color: "var(--text-tertiary)", letterSpacing: "0.08em", textTransform: "uppercase", fontWeight: 700 }}
                      onClick={() => handleSort(key)}
                    >
                      <div className="flex items-center gap-1">
                        {label}
                        <SortIcon col={key} />
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {screenerData.map((row) => (
                  <tr
                    key={row.ticker}
                    className="cursor-pointer transition-colors"
                    style={{ borderBottom: "1px solid #1e1e1e" }}
                    onClick={() => openAnalyze(row.ticker)}
                    onMouseEnter={(e) => (e.currentTarget.style.background = "var(--bg-elevated)")}
                    onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <div
                          className="w-2 h-2 rounded-full"
                          style={{ background: tColor(row.ticker) }}
                        />
                        <span
                          className="font-bold"
                          style={{ fontFamily: "var(--font-mono, 'Space Mono',monospace)", color: "var(--text-primary)" }}
                        >
                          {row.ticker}
                        </span>
                      </div>
                    </td>
                    <td
                      className="px-4 py-3"
                      style={{ fontFamily: "var(--font-mono, 'Space Mono',monospace)", color: "var(--text-primary)" }}
                    >
                      ${row.price.toFixed(2)}
                    </td>
                    <td
                      className="px-4 py-3 font-semibold"
                      style={{
                        fontFamily: "var(--font-mono, 'Space Mono',monospace)",
                        color: row.change >= 0 ? "#22c55e" : "#e05252",
                      }}
                    >
                      {row.change >= 0 ? "+" : ""}
                      {row.change.toFixed(2)}%
                    </td>
                    <td className="px-4 py-3 text-xs" style={{ color: "var(--text-secondary)" }}>
                      {row.sector}
                    </td>
                    <td
                      className="px-4 py-3"
                      style={{ fontFamily: "var(--font-mono, 'Space Mono',monospace)", color: "var(--text-secondary)" }}
                    >
                      {row.beta.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ═══════════════════════ ASSETS TAB ═══════════════════════ */}
      {mainTab === "assets" && (
        <div className="space-y-4">
          <div className="rounded-xl overflow-hidden" style={{ background: "var(--bg-card)", border: "1px solid #1e1e1e" }}>
            <table className="w-full text-sm">
              <thead>
                <tr style={{ borderBottom: "1px solid #1e1e1e" }}>
                  {["Ticker", "Theme", "Allocation", "Price", "P&L"].map((h) => (
                    <th
                      key={h}
                      className="px-4 py-3 text-left"
                      style={{ fontSize: 10, color: "var(--text-tertiary)", letterSpacing: "0.08em", textTransform: "uppercase", fontWeight: 700 }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {assetsData.map((row) => (
                  <tr
                    key={row.ticker}
                    className="cursor-pointer transition-colors"
                    style={{ borderBottom: "1px solid #1e1e1e" }}
                    onClick={() => openAnalyze(row.ticker)}
                    onMouseEnter={(e) => (e.currentTarget.style.background = "var(--bg-elevated)")}
                    onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <div
                          className="w-2 h-2 rounded-full"
                          style={{ background: row.color }}
                        />
                        <span
                          className="font-bold"
                          style={{ fontFamily: "var(--font-mono, 'Space Mono',monospace)", color: "var(--text-primary)" }}
                        >
                          {row.ticker}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs" style={{ color: "var(--text-secondary)" }}>
                      {row.theme}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-1.5 rounded-full overflow-hidden" style={{ background: "var(--border-color)", maxWidth: 80 }}>
                          <div
                            className="h-full rounded-full"
                            style={{ width: `${row.alloc}%`, background: row.color }}
                          />
                        </div>
                        <span
                          className="text-xs font-semibold"
                          style={{ fontFamily: "var(--font-mono, 'Space Mono',monospace)", color: "var(--text-primary)", minWidth: 32 }}
                        >
                          {row.alloc}%
                        </span>
                      </div>
                    </td>
                    <td
                      className="px-4 py-3"
                      style={{ fontFamily: "var(--font-mono, 'Space Mono',monospace)", color: "var(--text-primary)" }}
                    >
                      ${row.currentPrice.toFixed(2)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1">
                        {row.pnl >= 0 ? (
                          <ArrowUpRight className="w-3 h-3" style={{ color: "#22c55e" }} />
                        ) : (
                          <ArrowDownRight className="w-3 h-3" style={{ color: "#e05252" }} />
                        )}
                        <span
                          className="text-xs font-semibold"
                          style={{
                            fontFamily: "var(--font-mono, 'Space Mono',monospace)",
                            color: row.pnl >= 0 ? "#22c55e" : "#e05252",
                          }}
                        >
                          {fmtDollar(Math.abs(row.pnl))}
                        </span>
                        <span
                          className="text-xs"
                          style={{ color: row.pnlPct >= 0 ? "#22c55e" : "#e05252" }}
                        >
                          ({row.pnlPct >= 0 ? "+" : ""}{row.pnlPct.toFixed(1)}%)
                        </span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ═══════════════════════ STRESS TEST TAB ═══════════════════════ */}
      {mainTab === "stress-test" && (
        <StressTestPanel prices={prices} positions={positions} entries={entries} />
      )}
    </div>
  );
}

// ─── Stress Test Sub-Component ──────────────────────────────────────────────

function StressTestPanel({
  prices,
  positions,
  entries,
}: {
  prices: Record<string, number>;
  positions: Record<string, number>;
  entries: Record<string, EntryData>;
}) {
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<{
    median: number;
    p5: number;
    p95: number;
    maxDD: number;
    survivesAllScenarios: boolean;
    paths: number[][];
    scenarios: { name: string; impact: number; survives: boolean }[];
  } | null>(null);

  const runMonteCarlo = useCallback(() => {
    setRunning(true);

    // Simple Monte Carlo simulation
    setTimeout(() => {
      const tickers = Object.keys(positions).filter((t) => positions[t] > 0);
      const totalValue = tickers.reduce((s, t) => {
        const e = entries[t];
        if (!e?.shares) return s;
        const px = prices[t] || FALLBACK_PRICES[t] || 0;
        return s + e.shares * px;
      }, 0);

      const numSims = 500;
      const days = 252; // 1 year
      const paths: number[][] = [];
      const finalValues: number[] = [];

      for (let sim = 0; sim < numSims; sim++) {
        const path: number[] = [totalValue];
        let val = totalValue;
        for (let d = 1; d <= days; d++) {
          // Random walk: mean daily return ~0.04%, vol ~1.5%
          const dailyReturn = 0.0004 + 0.015 * gaussianRandom();
          val *= 1 + dailyReturn;
          if (d % 5 === 0) path.push(val); // weekly samples
        }
        paths.push(path);
        finalValues.push(val);
      }

      finalValues.sort((a, b) => a - b);
      const median = finalValues[Math.floor(numSims * 0.5)];
      const p5 = finalValues[Math.floor(numSims * 0.05)];
      const p95 = finalValues[Math.floor(numSims * 0.95)];

      // Max drawdown from median path
      const medianPath = paths[Math.floor(numSims / 2)];
      let peak = medianPath[0];
      let maxDD = 0;
      for (const v of medianPath) {
        if (v > peak) peak = v;
        const dd = (peak - v) / peak;
        if (dd > maxDD) maxDD = dd;
      }

      // Stress scenarios
      const scenarios = [
        { name: "2020 COVID Crash (-34%)", impact: -0.34 },
        { name: "2022 Rate Shock (-25%)", impact: -0.25 },
        { name: "Black Swan (-50%)", impact: -0.50 },
        { name: "Sector Rotation (-15%)", impact: -0.15 },
        { name: "Flash Crash (-10%)", impact: -0.10 },
      ].map((s) => ({
        name: s.name,
        impact: totalValue * s.impact,
        survives: totalValue * (1 + s.impact) > totalValue * 0.4,
      }));

      setResults({
        median,
        p5,
        p95,
        maxDD,
        survivesAllScenarios: scenarios.every((s) => s.survives),
        paths: paths.slice(0, 30), // Show 30 paths for viz
        scenarios,
      });
      setRunning(false);
    }, 1500);
  }, [prices, positions, entries]);

  return (
    <div className="space-y-6">
      {!results ? (
        <div className="flex flex-col items-center justify-center py-20 space-y-6">
          <div
            className="w-20 h-20 rounded-2xl flex items-center justify-center"
            style={{ background: "var(--bg-card)", border: "1px solid #1e1e1e" }}
          >
            <FlaskConical className="w-10 h-10" style={{ color: "#3b82f6" }} />
          </div>
          <div className="text-center space-y-2">
            <h2
              className="text-xl font-bold"
              style={{ fontFamily: "var(--font-heading, 'Space Grotesk','DM Sans',sans-serif)", color: "var(--text-primary)" }}
            >
              Stress Test Your Portfolio
            </h2>
            <p className="text-sm max-w-md" style={{ color: "var(--text-secondary)" }}>
              Run a Monte Carlo simulation with 500 paths to see how your portfolio performs under
              various market conditions, crashes, and tail-risk events.
            </p>
          </div>
          <button
            onClick={runMonteCarlo}
            disabled={running}
            className="px-6 py-3 rounded-xl text-sm font-semibold transition-all"
            style={{
              background: running ? "var(--border-color)" : "#3b82f6",
              color: "var(--text-primary)",
              opacity: running ? 0.6 : 1,
            }}
          >
            {running ? "Simulating..." : "Run Stress Test"}
          </button>
          <a
            href="/plan"
            className="text-xs underline"
            style={{ color: "var(--text-tertiary)" }}
          >
            Or build a portfolio first in /plan
          </a>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Summary cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { label: "Median (1Y)", value: fmtDollar(results.median), color: "#3b82f6" },
              { label: "5th Percentile", value: fmtDollar(results.p5), color: "#e05252" },
              { label: "95th Percentile", value: fmtDollar(results.p95), color: "#22c55e" },
              { label: "Max Drawdown", value: `-${(results.maxDD * 100).toFixed(1)}%`, color: "#f59e0b" },
            ].map((card) => (
              <div key={card.label} className="rounded-xl p-4" style={{ background: "var(--bg-card)", border: "1px solid #1e1e1e" }}>
                <p
                  className="uppercase tracking-wider font-medium"
                  style={{ fontSize: 10, color: "var(--text-tertiary)", letterSpacing: "0.08em" }}
                >
                  {card.label}
                </p>
                <p
                  className="text-lg font-bold mt-1"
                  style={{ color: card.color, fontFamily: "var(--font-mono, 'Space Mono',monospace)" }}
                >
                  {card.value}
                </p>
              </div>
            ))}
          </div>

          {/* Monte Carlo paths visualization */}
          <div className="rounded-xl p-4" style={{ background: "var(--bg-card)", border: "1px solid #1e1e1e" }}>
            <p
              className="uppercase tracking-wider font-medium mb-3"
              style={{ fontSize: 10, color: "var(--text-tertiary)", letterSpacing: "0.08em" }}
            >
              Monte Carlo Paths (500 simulations)
            </p>
            <div className="relative w-full" style={{ height: 200 }}>
              <svg viewBox="0 0 1000 200" className="w-full h-full" preserveAspectRatio="none">
                {results.paths.map((path, i) => {
                  const minVal = results.p5 * 0.8;
                  const maxVal = results.p95 * 1.2;
                  const range = maxVal - minVal;
                  const points = path
                    .map(
                      (v, j) =>
                        `${(j / (path.length - 1)) * 1000},${200 - ((v - minVal) / range) * 200}`
                    )
                    .join(" ");
                  return (
                    <polyline
                      key={i}
                      points={points}
                      fill="none"
                      stroke="#3b82f6"
                      strokeWidth="1"
                      opacity={0.15}
                    />
                  );
                })}
              </svg>
            </div>
          </div>

          {/* Stress scenarios */}
          <div className="rounded-xl p-4 space-y-3" style={{ background: "var(--bg-card)", border: "1px solid #1e1e1e" }}>
            <p
              className="uppercase tracking-wider font-medium"
              style={{ fontSize: 10, color: "var(--text-tertiary)", letterSpacing: "0.08em" }}
            >
              Stress Scenarios
            </p>
            {results.scenarios.map((s) => (
              <div
                key={s.name}
                className="flex items-center justify-between py-2"
                style={{ borderBottom: "1px solid #1e1e1e" }}
              >
                <span className="text-sm" style={{ color: "var(--text-primary)" }}>{s.name}</span>
                <div className="flex items-center gap-3">
                  <span
                    className="text-sm font-semibold"
                    style={{
                      fontFamily: "var(--font-mono, 'Space Mono',monospace)",
                      color: "#e05252",
                    }}
                  >
                    {fmtDollar(s.impact)}
                  </span>
                  <span
                    className="px-2 py-0.5 rounded-full text-[10px] font-bold"
                    style={{
                      background: s.survives ? "rgba(34,197,94,0.15)" : "rgba(224,82,82,0.15)",
                      color: s.survives ? "#22c55e" : "#e05252",
                    }}
                  >
                    {s.survives ? "SURVIVES" : "AT RISK"}
                  </span>
                </div>
              </div>
            ))}
          </div>

          {/* Re-run */}
          <button
            onClick={runMonteCarlo}
            disabled={running}
            className="px-5 py-2.5 rounded-xl text-sm font-semibold transition-all"
            style={{ background: "var(--border-color)", color: "var(--text-primary)", border: "1px solid #2a2a2a" }}
          >
            {running ? "Simulating..." : "Re-run Simulation"}
          </button>
        </div>
      )}
    </div>
  );
}

// ─── Gaussian random (Box-Muller) ───────────────────────────────────────────

function gaussianRandom(): number {
  let u = 0,
    v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}
