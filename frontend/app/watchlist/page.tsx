"use client";

import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/Card";
import {
  Eye, Plus, X, Search, ChevronUp, ChevronDown,
  ArrowUpDown, TrendingUp, BarChart3, type LucideIcon,
} from "lucide-react";
import { usePriceStream } from "@/hooks/usePriceStream";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import {
  DB, tColor, tSector, SEC, FALLBACK_PRICES,
} from "@/lib/concentration";
import type { PriceData } from "@/lib/api";

// ─── Types ──────────────────────────────────────────────────────────────────

type SortKey = "name" | "changePct" | "volume";
type SortDir = "asc" | "desc";

const DEFAULT_ITEMS = ["NVDA", "AAPL", "MSFT", "TSLA", "BTC", "ETH", "AMZN"];

// ─── Helpers ────────────────────────────────────────────────────────────────

function fmtPrice(n: number): string {
  if (n >= 10_000) return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n >= 1) return n.toFixed(2);
  return n.toFixed(4);
}

function fmtVolume(n: number): string {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return n.toFixed(0);
}

function getPrice(symbol: string, priceMap: Map<string, PriceData>): PriceData | null {
  const live = priceMap.get(symbol);
  if (live) return live;
  const fb = FALLBACK_PRICES[symbol];
  if (fb != null) {
    return {
      symbol,
      price: fb,
      change_24h: null,
      volume_24h: null,
      high_24h: null,
      low_24h: null,
      bid: null,
      ask: null,
      asset_class: DB[symbol]?.sector ?? undefined,
    };
  }
  return null;
}

// ─── Sector Badge ───────────────────────────────────────────────────────────

function SectorBadge({ sector }: { sector: string }) {
  const color = SEC[sector] || SEC.Custom || "#525252";
  return (
    <span
      className="text-[10px] font-medium px-1.5 py-0.5 rounded-chip whitespace-nowrap"
      style={{ color, backgroundColor: `${color}18`, border: `1px solid ${color}30` }}
    >
      {sector}
    </span>
  );
}

// ─── Sort Button ────────────────────────────────────────────────────────────

function SortButton({
  label,
  icon: Icon,
  sortKey: key,
  currentSort,
  currentDir,
  onClick,
}: {
  label: string;
  icon: LucideIcon;
  sortKey: SortKey;
  currentSort: SortKey;
  currentDir: SortDir;
  onClick: (k: SortKey) => void;
}) {
  const active = currentSort === key;
  return (
    <button
      onClick={() => onClick(key)}
      className={`flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-button border transition-colors ${
        active
          ? "bg-bg-elevated text-white border-border"
          : "text-text-secondary border-transparent hover:bg-bg-card hover:border-border"
      }`}
    >
      <Icon className="w-3.5 h-3.5" />
      {label}
      {active && (
        currentDir === "asc"
          ? <ChevronUp className="w-3 h-3" />
          : <ChevronDown className="w-3 h-3" />
      )}
    </button>
  );
}

// ─── Main Component ─────────────────────────────────────────────────────────

export default function WatchlistPage() {
  const router = useRouter();
  const { priceMap, connected } = usePriceStream();

  const [items, setItems] = useLocalStorage<string[]>("lumare:watchlist:items", DEFAULT_ITEMS);
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [flash, setFlash] = useState<Record<string, "up" | "down" | null>>({});
  const prevPricesRef = useRef<Record<string, number>>({});
  const searchRef = useRef<HTMLDivElement>(null);

  // ── Flash detection ─────────────────────────────────────────────────────
  useEffect(() => {
    const newFlash: Record<string, "up" | "down" | null> = {};
    const prev = prevPricesRef.current;
    for (const sym of items) {
      const pd = priceMap.get(sym);
      if (!pd) continue;
      if (prev[sym] !== undefined && prev[sym] !== pd.price) {
        newFlash[sym] = pd.price > prev[sym] ? "up" : "down";
      }
      prev[sym] = pd.price;
    }
    if (Object.keys(newFlash).length > 0) {
      setFlash(newFlash);
      const to = setTimeout(() => setFlash({}), 600);
      return () => clearTimeout(to);
    }
  }, [priceMap, items]);

  // ── Close search on outside click ───────────────────────────────────────
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // ── Search autocomplete (DB keys + allow custom ticker) ─────────────────
  const dbKeys = useMemo(() => Object.keys(DB), []);

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toUpperCase();
    if (!q) return [];
    const inList = new Set(items);
    const matches = dbKeys
      .filter((k) => !inList.has(k) && k.includes(q))
      .slice(0, 8);
    // Allow adding arbitrary ticker if not already in results or list
    if (q.length >= 1 && !inList.has(q) && !matches.includes(q)) {
      matches.push(q);
    }
    return matches;
  }, [searchQuery, items, dbKeys]);

  // ── Sorted items ────────────────────────────────────────────────────────
  const sortedItems = useMemo(() => {
    const copy = [...items];
    copy.sort((a, b) => {
      const pa = getPrice(a, priceMap);
      const pb = getPrice(b, priceMap);
      let cmp = 0;
      switch (sortKey) {
        case "name":
          cmp = a.localeCompare(b);
          break;
        case "changePct":
          cmp = (pa?.change_24h ?? 0) - (pb?.change_24h ?? 0);
          break;
        case "volume":
          cmp = (pa?.volume_24h ?? 0) - (pb?.volume_24h ?? 0);
          break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
    return copy;
  }, [items, sortKey, sortDir, priceMap]);

  // ── Actions ─────────────────────────────────────────────────────────────
  const toggleSort = useCallback((key: SortKey) => {
    setSortKey((prev) => {
      if (prev === key) {
        setSortDir((d) => (d === "asc" ? "desc" : "asc"));
        return prev;
      }
      setSortDir("desc");
      return key;
    });
  }, []);

  const addSymbol = useCallback((symbol: string) => {
    const s = symbol.toUpperCase();
    setItems((prev) => (prev.includes(s) ? prev : [...prev, s]));
    setSearchQuery("");
    setSearchOpen(false);
  }, [setItems]);

  const removeSymbol = useCallback((symbol: string) => {
    setItems((prev) => prev.filter((s) => s !== symbol));
  }, [setItems]);

  return (
    <div className="min-h-screen bg-bg-primary p-6">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <Eye className="w-6 h-6 text-text-secondary" />
          <h1 className="font-heading text-2xl font-bold text-white">Watchlist</h1>
          <span className="text-xs text-text-tertiary font-mono bg-bg-elevated px-2 py-0.5 rounded-chip">
            {items.length} symbols
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 text-xs font-mono px-2 py-0.5 rounded-chip ${
              connected
                ? "text-profit bg-profit/10"
                : "text-text-tertiary bg-bg-elevated"
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${connected ? "bg-profit" : "bg-text-tertiary"}`} />
            {connected ? "Live" : "Offline"}
          </span>
        </div>
      </div>

      {/* Sort Controls */}
      <div className="flex items-center gap-2 mb-4">
        <span className="text-xs text-text-tertiary mr-1">Sort:</span>
        <SortButton label="Name" icon={ArrowUpDown} sortKey="name" currentSort={sortKey} currentDir={sortDir} onClick={toggleSort} />
        <SortButton label="Change %" icon={TrendingUp} sortKey="changePct" currentSort={sortKey} currentDir={sortDir} onClick={toggleSort} />
        <SortButton label="Volume" icon={BarChart3} sortKey="volume" currentSort={sortKey} currentDir={sortDir} onClick={toggleSort} />
      </div>

      {/* Search + Table */}
      <Card padding="none" className="overflow-hidden">
        {/* Search Bar */}
        <div className="p-3 border-b border-border" ref={searchRef}>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-tertiary" />
            <input
              type="text"
              placeholder="Search symbols to add..."
              value={searchQuery}
              onChange={(e) => { setSearchQuery(e.target.value); setSearchOpen(true); }}
              onFocus={() => setSearchOpen(true)}
              className="w-full bg-bg-primary border border-border rounded-button pl-9 pr-4 py-2 text-sm text-white placeholder-text-tertiary outline-none focus:border-text-secondary transition-colors"
            />
            {searchOpen && searchResults.length > 0 && (
              <div className="absolute top-full left-0 right-0 mt-1 bg-bg-card border border-border rounded-card z-50 max-h-64 overflow-y-auto shadow-2xl">
                {searchResults.map((sym) => {
                  const info = DB[sym];
                  return (
                    <button
                      key={sym}
                      onClick={() => addSymbol(sym)}
                      className="w-full flex items-center justify-between px-4 py-2.5 hover:bg-bg-elevated transition-colors text-left"
                    >
                      <div className="flex items-center gap-3">
                        <span
                          className="text-sm font-mono font-semibold"
                          style={{ color: tColor(sym) }}
                        >
                          {sym}
                        </span>
                        {info && (
                          <span className="text-xs text-text-secondary">{info.theme}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {info && <SectorBadge sector={info.sector} />}
                        <Plus className="w-3.5 h-3.5 text-text-tertiary" />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Table */}
        {items.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-text-tertiary">
            <Eye className="w-10 h-10 mb-3 opacity-30" />
            <p className="text-sm">No symbols in your watchlist</p>
            <p className="text-xs mt-1">Use the search above to add symbols</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-border bg-bg-primary/50">
                <tr>
                  <th className="px-4 py-2.5 text-left text-xs font-medium text-text-secondary uppercase tracking-wider">Symbol</th>
                  <th className="px-3 py-2.5 text-left text-xs font-medium text-text-secondary uppercase tracking-wider">Sector</th>
                  <th className="px-3 py-2.5 text-right text-xs font-medium text-text-secondary uppercase tracking-wider">Price</th>
                  <th className="px-3 py-2.5 text-right text-xs font-medium text-text-secondary uppercase tracking-wider">24h %</th>
                  <th className="px-3 py-2.5 text-right text-xs font-medium text-text-secondary uppercase tracking-wider">Volume</th>
                  <th className="px-3 py-2.5 text-right text-xs font-medium text-text-secondary uppercase tracking-wider">Bid</th>
                  <th className="px-3 py-2.5 text-right text-xs font-medium text-text-secondary uppercase tracking-wider">Ask</th>
                  <th className="w-8 py-2.5" />
                </tr>
              </thead>
              <tbody>
                {sortedItems.map((sym) => {
                  const pd = getPrice(sym, priceMap);
                  const price = pd?.price ?? 0;
                  const change = pd?.change_24h ?? null;
                  const volume = pd?.volume_24h ?? null;
                  const bid = pd?.bid ?? null;
                  const ask = pd?.ask ?? null;
                  const pos = change !== null ? change >= 0 : true;
                  const flashState = flash[sym];
                  const sector = tSector(sym);

                  return (
                    <tr
                      key={sym}
                      onClick={() => router.push(`/trade?symbol=${sym}`)}
                      className={`border-b border-border/50 hover:bg-bg-elevated cursor-pointer transition-colors ${
                        flashState === "up"
                          ? "animate-flash-green"
                          : flashState === "down"
                          ? "animate-flash-red"
                          : ""
                      }`}
                    >
                      {/* Symbol */}
                      <td className="px-4 py-2.5">
                        <span
                          className="font-mono text-sm font-semibold"
                          style={{ color: tColor(sym) }}
                        >
                          {sym}
                        </span>
                      </td>
                      {/* Sector */}
                      <td className="px-3 py-2.5">
                        <SectorBadge sector={sector} />
                      </td>
                      {/* Price */}
                      <td className="px-3 py-2.5 text-right">
                        <span className="font-mono text-sm text-white">
                          {price > 0 ? `$${fmtPrice(price)}` : "\u2014"}
                        </span>
                      </td>
                      {/* 24h Change % */}
                      <td className="px-3 py-2.5 text-right">
                        {change !== null ? (
                          <span className={`font-mono text-sm ${pos ? "text-profit" : "text-loss"}`}>
                            {pos ? "+" : ""}{change.toFixed(2)}%
                          </span>
                        ) : (
                          <span className="font-mono text-sm text-text-tertiary">&mdash;</span>
                        )}
                      </td>
                      {/* Volume */}
                      <td className="px-3 py-2.5 text-right">
                        {volume !== null ? (
                          <span className="font-mono text-xs text-text-secondary">{fmtVolume(volume)}</span>
                        ) : (
                          <span className="font-mono text-xs text-text-tertiary">&mdash;</span>
                        )}
                      </td>
                      {/* Bid */}
                      <td className="px-3 py-2.5 text-right">
                        {bid != null ? (
                          <span className="font-mono text-xs text-text-secondary">${fmtPrice(bid)}</span>
                        ) : (
                          <span className="font-mono text-xs text-text-tertiary">&mdash;</span>
                        )}
                      </td>
                      {/* Ask */}
                      <td className="px-3 py-2.5 text-right">
                        {ask != null ? (
                          <span className="font-mono text-xs text-text-secondary">${fmtPrice(ask)}</span>
                        ) : (
                          <span className="font-mono text-xs text-text-tertiary">&mdash;</span>
                        )}
                      </td>
                      {/* Remove */}
                      <td className="pr-3 py-2.5">
                        <button
                          onClick={(e) => { e.stopPropagation(); removeSymbol(sym); }}
                          className="p-1 text-text-tertiary/40 hover:text-loss transition-colors rounded"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Flash Animations */}
      <style jsx global>{`
        @keyframes flash-green {
          0% { background-color: rgba(34, 197, 94, 0.15); }
          100% { background-color: transparent; }
        }
        @keyframes flash-red {
          0% { background-color: rgba(224, 82, 82, 0.15); }
          100% { background-color: transparent; }
        }
        .animate-flash-green { animation: flash-green 0.6s ease-out; }
        .animate-flash-red { animation: flash-red 0.6s ease-out; }
      `}</style>
    </div>
  );
}
