"use client";

import { useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/Card";
import { usePriceStream } from "@/hooks/usePriceStream";
import {
  DB,
  tColor,
  tSector,
  tTheme,
  tBeta,
  SEC,
  FALLBACK_PRICES,
  fmtBeta,
} from "@/lib/concentration";
import {
  Search,
  ChevronUp,
  ChevronDown,
  ArrowUpDown,
  Filter,
  Zap,
  Shield,
  TrendingDown,
  Cpu,
  Layers,
  Wifi,
  WifiOff,
} from "lucide-react";

/* ------------------------------------------------------------------ */
/*  TYPES                                                              */
/* ------------------------------------------------------------------ */

interface ScreenerRow {
  symbol: string;
  sector: string;
  price: number;
  change: number | null;
  volume: number | null;
  beta: number;
  theme: string;
  color: string;
}

type SortKey = "symbol" | "sector" | "price" | "change" | "volume" | "beta" | "theme";
type SortDir = "asc" | "desc";

interface Filters {
  search: string;
  sector: string;
  minPrice: string;
  maxPrice: string;
  minBeta: string;
  maxBeta: string;
}

interface PresetScan {
  id: string;
  label: string;
  icon: React.ReactNode;
  filter: (row: ScreenerRow) => boolean;
}

/* ------------------------------------------------------------------ */
/*  CONSTANTS                                                          */
/* ------------------------------------------------------------------ */

const ALL_TICKERS = Object.keys(DB);

const SECTORS = Array.from(new Set(ALL_TICKERS.map((t) => tSector(t)))).sort();

const DEFAULT_FILTERS: Filters = {
  search: "",
  sector: "",
  minPrice: "",
  maxPrice: "",
  minBeta: "",
  maxBeta: "",
};

const PRESET_SCANS: PresetScan[] = [
  {
    id: "high-beta",
    label: "High Beta",
    icon: <Zap className="w-3.5 h-3.5" />,
    filter: (r) => r.beta > 1.5,
  },
  {
    id: "low-beta",
    label: "Low Beta",
    icon: <TrendingDown className="w-3.5 h-3.5" />,
    filter: (r) => r.beta < 0.8,
  },
  {
    id: "tech",
    label: "Tech Only",
    icon: <Cpu className="w-3.5 h-3.5" />,
    filter: (r) => r.sector === "Technology",
  },
  {
    id: "defense",
    label: "Defense",
    icon: <Shield className="w-3.5 h-3.5" />,
    filter: (r) => r.sector === "Defense",
  },
  {
    id: "etfs",
    label: "ETFs",
    icon: <Layers className="w-3.5 h-3.5" />,
    filter: (r) => r.sector === "ETF",
  },
];

/* ------------------------------------------------------------------ */
/*  HELPERS                                                            */
/* ------------------------------------------------------------------ */

function fmtVol(n: number | null): string {
  if (n == null) return "--";
  if (n >= 1e9) return (n / 1e9).toFixed(1) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(0) + "K";
  return n.toFixed(0);
}

function fmtPrice(n: number | null | undefined): string {
  if (n == null) return "--";
  return "$" + n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtChange(n: number | null | undefined): string {
  if (n == null) return "--";
  return (n >= 0 ? "+" : "") + n.toFixed(2) + "%";
}

/* ------------------------------------------------------------------ */
/*  MAIN PAGE                                                          */
/* ------------------------------------------------------------------ */

export default function ScreenerPage() {
  const router = useRouter();
  const { priceMap, connected } = usePriceStream();
  const [filters, setFilters] = useState<Filters>({ ...DEFAULT_FILTERS });
  const [sortKey, setSortKey] = useState<SortKey>("symbol");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [activePreset, setActivePreset] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const set = (key: keyof Filters, val: string) => {
    setFilters((p) => ({ ...p, [key]: val }));
    setActivePreset(null);
  };

  const clearAll = () => {
    setFilters({ ...DEFAULT_FILTERS });
    setActivePreset(null);
  };

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir(key === "symbol" || key === "sector" || key === "theme" ? "asc" : "desc");
    }
  };

  const applyPreset = (scan: PresetScan) => {
    setFilters({ ...DEFAULT_FILTERS });
    setActivePreset((prev) => (prev === scan.id ? null : scan.id));
  };

  /* Build rows from DB + live prices */
  const rows: ScreenerRow[] = useMemo(() => {
    return ALL_TICKERS.map((symbol) => {
      const live = priceMap.get(symbol);
      const price = live?.price ?? FALLBACK_PRICES[symbol] ?? 0;
      const change = live?.change_24h ?? null;
      const volume = live?.volume_24h ?? null;
      return {
        symbol,
        sector: tSector(symbol),
        price,
        change,
        volume,
        beta: tBeta(symbol),
        theme: tTheme(symbol),
        color: tColor(symbol),
      };
    });
  }, [priceMap]);

  /* Filter + sort */
  const results = useMemo(() => {
    let data = [...rows];

    // Text search
    if (filters.search) {
      const q = filters.search.toLowerCase();
      data = data.filter(
        (r) =>
          r.symbol.toLowerCase().includes(q) ||
          r.theme.toLowerCase().includes(q)
      );
    }

    // Sector
    if (filters.sector) data = data.filter((r) => r.sector === filters.sector);

    // Price range
    if (filters.minPrice) data = data.filter((r) => r.price >= +filters.minPrice);
    if (filters.maxPrice) data = data.filter((r) => r.price <= +filters.maxPrice);

    // Beta range
    if (filters.minBeta) data = data.filter((r) => r.beta >= +filters.minBeta);
    if (filters.maxBeta) data = data.filter((r) => r.beta <= +filters.maxBeta);

    // Preset scan
    if (activePreset) {
      const scan = PRESET_SCANS.find((s) => s.id === activePreset);
      if (scan) data = data.filter(scan.filter);
    }

    // Sort
    data.sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === "string" && typeof bv === "string")
        return sortDir === "asc" ? av.localeCompare(bv) : bv.localeCompare(av);
      return sortDir === "asc" ? +av - +bv : +bv - +av;
    });

    return data;
  }, [rows, filters, sortKey, sortDir, activePreset]);

  const activeFilterCount = [
    filters.sector,
    filters.minPrice,
    filters.maxPrice,
    filters.minBeta,
    filters.maxBeta,
  ].filter(Boolean).length + (activePreset ? 1 : 0);

  /* Sort header component */
  const SortHeader = ({
    label,
    k,
    align,
  }: {
    label: string;
    k: SortKey;
    align?: "right";
  }) => (
    <th
      onClick={() => handleSort(k)}
      className={`px-3 py-2.5 text-[11px] uppercase tracking-wider text-text-tertiary font-medium cursor-pointer hover:text-text-secondary select-none whitespace-nowrap ${
        align === "right" ? "text-right" : "text-left"
      }`}
    >
      <span className={`inline-flex items-center gap-1 ${align === "right" ? "justify-end" : ""}`}>
        {label}
        {sortKey === k && (
          <ArrowUpDown className="w-3 h-3 text-text-secondary" />
        )}
      </span>
    </th>
  );

  return (
    <div className="min-h-screen bg-bg-primary p-6">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-heading font-bold text-text-primary tracking-tight">
            Stock Screener
          </h1>
          <p className="text-sm text-text-secondary mt-1">
            {ALL_TICKERS.length} tickers from Lumare universe
          </p>
        </div>
        <div className="flex items-center gap-3">
          {/* Connection status */}
          <div className="flex items-center gap-1.5 text-xs text-text-tertiary">
            {connected ? (
              <Wifi className="w-3.5 h-3.5 text-profit" />
            ) : (
              <WifiOff className="w-3.5 h-3.5 text-loss" />
            )}
            <span className="font-mono">{connected ? "Live" : "Fallback"}</span>
          </div>
          {/* Results badge */}
          <div className="flex items-center gap-2 bg-bg-card border border-border rounded-chip px-3 py-1.5">
            <Filter className="w-3.5 h-3.5 text-text-tertiary" />
            <span className="text-xs font-mono text-text-secondary">
              <span className="text-text-primary font-semibold">{results.length}</span> results
            </span>
          </div>
        </div>
      </div>

      {/* Preset Scans */}
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <span className="text-[11px] text-text-tertiary uppercase tracking-wider font-medium mr-1">
          Scans
        </span>
        {PRESET_SCANS.map((scan) => (
          <button
            key={scan.id}
            onClick={() => applyPreset(scan)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-chip text-xs font-medium transition-colors border ${
              activePreset === scan.id
                ? "bg-accent/15 border-accent/40 text-accent"
                : "bg-bg-card border-border text-text-secondary hover:bg-bg-elevated hover:text-text-primary"
            }`}
          >
            {scan.icon}
            {scan.label}
          </button>
        ))}
      </div>

      {/* Search + filter toggle */}
      <div className="flex items-center gap-3 mb-4">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-tertiary" />
          <input
            type="text"
            value={filters.search}
            onChange={(e) => set("search", e.target.value)}
            placeholder="Search ticker or theme..."
            className="w-full bg-bg-card border border-border rounded-chip pl-9 pr-3 py-2 text-sm font-mono text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-text-tertiary transition-colors"
          />
        </div>
        <button
          onClick={() => setFiltersOpen((p) => !p)}
          className={`flex items-center gap-2 px-3 py-2 rounded-chip text-xs font-medium transition-colors border ${
            filtersOpen
              ? "bg-accent/15 border-accent/40 text-accent"
              : "bg-bg-card border-border text-text-secondary hover:bg-bg-elevated"
          }`}
        >
          <Filter className="w-3.5 h-3.5" />
          Filters
          {activeFilterCount > 0 && (
            <span className="bg-accent text-white text-[10px] font-bold rounded-full w-4 h-4 flex items-center justify-center">
              {activeFilterCount}
            </span>
          )}
          {filtersOpen ? (
            <ChevronUp className="w-3.5 h-3.5" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" />
          )}
        </button>
        {activeFilterCount > 0 && (
          <button
            onClick={clearAll}
            className="text-xs text-text-tertiary hover:text-text-secondary transition-colors"
          >
            Clear all
          </button>
        )}
      </div>

      {/* Filter panel */}
      {filtersOpen && (
        <Card className="mb-4" padding="sm">
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4 p-2">
            {/* Sector */}
            <div>
              <label className="text-[11px] text-text-tertiary uppercase tracking-wider mb-1 block">
                Sector
              </label>
              <select
                value={filters.sector}
                onChange={(e) => set("sector", e.target.value)}
                className="w-full bg-bg-elevated border border-border rounded-chip px-3 py-1.5 text-xs text-text-primary focus:outline-none focus:border-text-tertiary transition-colors appearance-none"
              >
                <option value="">All</option>
                {SECTORS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            {/* Min Price */}
            <div>
              <label className="text-[11px] text-text-tertiary uppercase tracking-wider mb-1 block">
                Min Price
              </label>
              <input
                type="text"
                value={filters.minPrice}
                onChange={(e) => set("minPrice", e.target.value)}
                placeholder="Any"
                className="w-full bg-bg-elevated border border-border rounded-chip px-3 py-1.5 text-xs font-mono text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-text-tertiary transition-colors"
              />
            </div>
            {/* Max Price */}
            <div>
              <label className="text-[11px] text-text-tertiary uppercase tracking-wider mb-1 block">
                Max Price
              </label>
              <input
                type="text"
                value={filters.maxPrice}
                onChange={(e) => set("maxPrice", e.target.value)}
                placeholder="Any"
                className="w-full bg-bg-elevated border border-border rounded-chip px-3 py-1.5 text-xs font-mono text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-text-tertiary transition-colors"
              />
            </div>
            {/* Min Beta */}
            <div>
              <label className="text-[11px] text-text-tertiary uppercase tracking-wider mb-1 block">
                Min Beta
              </label>
              <input
                type="text"
                value={filters.minBeta}
                onChange={(e) => set("minBeta", e.target.value)}
                placeholder="Any"
                className="w-full bg-bg-elevated border border-border rounded-chip px-3 py-1.5 text-xs font-mono text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-text-tertiary transition-colors"
              />
            </div>
            {/* Max Beta */}
            <div>
              <label className="text-[11px] text-text-tertiary uppercase tracking-wider mb-1 block">
                Max Beta
              </label>
              <input
                type="text"
                value={filters.maxBeta}
                onChange={(e) => set("maxBeta", e.target.value)}
                placeholder="Any"
                className="w-full bg-bg-elevated border border-border rounded-chip px-3 py-1.5 text-xs font-mono text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-text-tertiary transition-colors"
              />
            </div>
          </div>
        </Card>
      )}

      {/* Table */}
      <Card padding="none">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-border">
                <SortHeader label="Ticker" k="symbol" />
                <SortHeader label="Sector" k="sector" />
                <SortHeader label="Price" k="price" align="right" />
                <SortHeader label="Change %" k="change" align="right" />
                <SortHeader label="Volume" k="volume" align="right" />
                <SortHeader label="Beta" k="beta" align="right" />
                <SortHeader label="Theme" k="theme" />
              </tr>
            </thead>
            <tbody>
              {results.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="text-center py-12 text-sm text-text-tertiary"
                  >
                    No tickers match your filters
                  </td>
                </tr>
              ) : (
                results.map((row) => {
                  const sectorColor = SEC[row.sector] ?? "#525252";
                  return (
                    <tr
                      key={row.symbol}
                      onClick={() => router.push(`/intel?symbol=${row.symbol}`)}
                      className="border-b border-border/50 hover:bg-bg-elevated/60 cursor-pointer transition-colors group"
                    >
                      {/* Ticker */}
                      <td className="px-3 py-2.5">
                        <span
                          className="text-sm font-mono font-semibold group-hover:underline"
                          style={{ color: row.color }}
                        >
                          {row.symbol}
                        </span>
                      </td>
                      {/* Sector */}
                      <td className="px-3 py-2.5">
                        <span
                          className="inline-block text-[10px] font-medium uppercase tracking-wider px-2 py-0.5 rounded-full"
                          style={{
                            color: sectorColor,
                            backgroundColor: sectorColor + "18",
                          }}
                        >
                          {row.sector}
                        </span>
                      </td>
                      {/* Price */}
                      <td className="px-3 py-2.5 text-right text-sm font-mono text-text-primary">
                        {fmtPrice(row.price)}
                      </td>
                      {/* Change % */}
                      <td className="px-3 py-2.5 text-right">
                        {row.change != null ? (
                          <span
                            className={`text-sm font-mono font-medium ${
                              row.change >= 0 ? "text-profit" : "text-loss"
                            }`}
                          >
                            {fmtChange(row.change)}
                          </span>
                        ) : (
                          <span className="text-sm font-mono text-text-tertiary">--</span>
                        )}
                      </td>
                      {/* Volume */}
                      <td className="px-3 py-2.5 text-right text-sm font-mono text-text-secondary">
                        {fmtVol(row.volume)}
                      </td>
                      {/* Beta */}
                      <td className="px-3 py-2.5 text-right">
                        <span
                          className={`text-sm font-mono ${
                            row.beta > 1.5
                              ? "text-loss"
                              : row.beta < 0.8
                              ? "text-profit"
                              : "text-text-secondary"
                          }`}
                        >
                          {fmtBeta(row.beta)}
                        </span>
                      </td>
                      {/* Theme */}
                      <td className="px-3 py-2.5 text-xs text-text-secondary max-w-[200px] truncate">
                        {row.theme}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
