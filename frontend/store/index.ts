import { create } from "zustand";

// ── Types ──────────────────────────────────────────────────────────────────

export interface Position {
  ticker: string;
  shares: number;
  avgCost: number;
  currentPrice: number;
  marketValue: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
}

export interface AssetAllocation {
  label: string;
  value: number;
  percentage: number;
}

export interface WatchlistItem {
  ticker: string;
  name: string;
  price: number;
  change: number;
  changePct: number;
}

export type MarketRegime = "risk-on" | "risk-off" | "transitional";
export type AssetClass = "crypto" | "equity" | "futures" | "options";

// ── App Store ──────────────────────────────────────────────────────────────

interface AppState {
  // Sidebar
  sidebarExpanded: boolean;
  setSidebarExpanded: (expanded: boolean) => void;
  toggleSidebar: () => void;

  // Portfolio
  netWorth: number;
  netWorthChange: number;
  netWorthChangePct: number;
  positions: Position[];
  allocations: AssetAllocation[];
  portfolioLoaded: boolean;
  setPortfolio: (p: {
    netWorth: number;
    netWorthChange: number;
    netWorthChangePct: number;
    positions?: Position[];
    allocations?: AssetAllocation[];
  }) => void;

  // Watchlist
  watchlist: WatchlistItem[];
  setWatchlist: (items: WatchlistItem[]) => void;

  // Macro
  marketRegime: MarketRegime;
  setMarketRegime: (r: MarketRegime) => void;

  // UI state
  activeAsset: string | null;
  setActiveAsset: (ticker: string | null) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;

  // Universal Analyze panel
  analyzeSymbol: string | null;
  openAnalyze: (ticker: string) => void;
  closeAnalyze: () => void;

  // Bot asset class mode
  botAssetClass: AssetClass;
  setBotAssetClass: (ac: AssetClass) => void;
}

export const useAppStore = create<AppState>((set) => ({
  // Sidebar
  sidebarExpanded: true,
  setSidebarExpanded: (expanded) => set({ sidebarExpanded: expanded }),
  toggleSidebar: () =>
    set((state) => ({ sidebarExpanded: !state.sidebarExpanded })),

  // Portfolio — starts empty; hydrated from /api/portfolio/summary on app load
  netWorth: 0,
  netWorthChange: 0,
  netWorthChangePct: 0,
  positions: [],
  allocations: [],
  portfolioLoaded: false,
  setPortfolio: ({ netWorth, netWorthChange, netWorthChangePct, positions, allocations }) =>
    set({
      netWorth,
      netWorthChange,
      netWorthChangePct,
      ...(positions !== undefined ? { positions } : {}),
      ...(allocations !== undefined ? { allocations } : {}),
      portfolioLoaded: true,
    }),

  // Watchlist — hydrated from API on load; empty by default
  watchlist: [],
  setWatchlist: (items) => set({ watchlist: items }),

  // Macro — derived from /api/risk/dashboard or /api/macro
  marketRegime: "transitional",
  setMarketRegime: (r) => set({ marketRegime: r }),

  // UI state
  activeAsset: null,
  setActiveAsset: (ticker) => set({ activeAsset: ticker }),
  searchQuery: "",
  setSearchQuery: (query) => set({ searchQuery: query }),

  // Universal Analyze panel
  analyzeSymbol: null,
  openAnalyze: (ticker) => set({ analyzeSymbol: ticker }),
  closeAnalyze: () => set({ analyzeSymbol: null }),

  // Bot asset class mode
  botAssetClass: "crypto",
  setBotAssetClass: (ac) => set({ botAssetClass: ac }),
}));
