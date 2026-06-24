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

  // Watchlist
  watchlist: WatchlistItem[];

  // Macro
  marketRegime: MarketRegime;

  // UI state
  activeAsset: string | null;
  setActiveAsset: (ticker: string | null) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;

  // Bot asset class mode
  botAssetClass: AssetClass;
  setBotAssetClass: (cls: AssetClass) => void;
}

export const useAppStore = create<AppState>((set) => ({
  // Sidebar
  sidebarExpanded: true,
  setSidebarExpanded: (expanded) => set({ sidebarExpanded: expanded }),
  toggleSidebar: () =>
    set((state) => ({ sidebarExpanded: !state.sidebarExpanded })),

  // Portfolio — populated from /api/portfolio/summary; zero until backend connects
  netWorth: 0,
  netWorthChange: 0,
  netWorthChangePct: 0,
  positions: [],
  allocations: [],

  // Watchlist — populated from usePriceStream / /api/markets/prices; empty until connected
  watchlist: [],

  // Macro
  marketRegime: "risk-on",

  // UI state
  activeAsset: null,
  setActiveAsset: (ticker) => set({ activeAsset: ticker }),
  searchQuery: "",
  setSearchQuery: (query) => set({ searchQuery: query }),

  // Bot asset class mode
  botAssetClass: "equity",  // equity-first: SPY/QQQ/Mag7 primary focus
  setBotAssetClass: (cls) => set({ botAssetClass: cls }),
}));
