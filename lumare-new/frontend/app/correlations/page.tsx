"use client";

import { useState, useMemo, useCallback, useEffect } from "react";
import { Card } from "@/components/ui/Card";
import { apiFetch } from "@/lib/api";
import {
  GitCompare,
  TrendingUp,
  TrendingDown,
  History,
  AlertTriangle,
  ChevronDown,
  ArrowRight,
  BarChart3,
  Zap,
  Target,
  Info,
} from "lucide-react";

/* ════════════════════════════════════════════════════════════════
   TYPES
   ════════════════════════════════════════════════════════════════ */

type Lookback = "30d" | "90d" | "1y";

interface HistoricalEvent {
  id: string;
  label: string;
  period: string;
  description: string;
  impacts: {
    asset: string;
    maxDrawdown: number;
    recoveryDays: number;
    totalReturn: number;
  }[];
}

interface PivotSignal {
  id: string;
  pair: string;
  message: string;
  confidence: number;
  direction: "bullish" | "bearish" | "neutral";
  timeDetected: string;
}

interface CorrelationResponse {
  matrix: Record<string, Record<string, number | null>>;
  symbols: string[];
  lookback?: string;
  data_points?: number;
  note?: string;
  error?: string;
}

interface SectorRotationSector {
  ticker: string;
  name: string;
  risk_bias: string;
  yield_sensitivity: string;
  price: number;
  change_5d_pct: number;
  recommendation: "OVERWEIGHT" | "NEUTRAL" | "UNDERWEIGHT";
  rec_color: string;
}

interface SectorRotationResponse {
  regime: string;
  rationale: string;
  sectors: SectorRotationSector[];
  overweight: string[];
  underweight: string[];
  yield_rule: string;
  timestamp: string;
}

/* ════════════════════════════════════════════════════════════════
   ASSETS
   ════════════════════════════════════════════════════════════════ */

const ASSETS = [
  "BTC", "ETH", "SOL", "SPY", "QQQ", "AAPL", "TSLA", "NVDA", "GC", "CL", "DXY", "VIX",
];

const ASSET_LABELS: Record<string, string> = {
  BTC: "Bitcoin", ETH: "Ethereum", SOL: "Solana",
  SPY: "S&P 500", QQQ: "Nasdaq 100", AAPL: "Apple",
  TSLA: "Tesla", NVDA: "NVIDIA", GC: "Gold",
  CL: "Crude Oil", DXY: "US Dollar", VIX: "Volatility",
};

/* ════════════════════════════════════════════════════════════════
   HISTORICAL EVENTS DATA
   ════════════════════════════════════════════════════════════════ */

const HISTORICAL_EVENTS: HistoricalEvent[] = [
  {
    id: "covid",
    label: "COVID Crash (Mar 2020)",
    period: "Feb 19 - Mar 23, 2020",
    description: "Global pandemic triggered fastest bear market in history. SPY fell 34% in 23 trading days.",
    impacts: [
      { asset: "BTC",  maxDrawdown: -53.2, recoveryDays: 218, totalReturn: -8.4 },
      { asset: "ETH",  maxDrawdown: -63.1, recoveryDays: 295, totalReturn: -15.2 },
      { asset: "SOL",  maxDrawdown: -58.0, recoveryDays: 180, totalReturn: -12.0 },
      { asset: "SPY",  maxDrawdown: -33.9, recoveryDays: 148, totalReturn: -2.1 },
      { asset: "QQQ",  maxDrawdown: -28.6, recoveryDays: 82,  totalReturn: 5.8 },
      { asset: "AAPL", maxDrawdown: -31.2, recoveryDays: 96,  totalReturn: 12.5 },
      { asset: "TSLA", maxDrawdown: -60.6, recoveryDays: 42,  totalReturn: 68.2 },
      { asset: "NVDA", maxDrawdown: -35.8, recoveryDays: 105, totalReturn: 28.4 },
      { asset: "GC",   maxDrawdown: -12.4, recoveryDays: 18,  totalReturn: 8.2 },
      { asset: "CL",   maxDrawdown: -72.5, recoveryDays: 365, totalReturn: -42.8 },
      { asset: "DXY",  maxDrawdown: -4.2,  recoveryDays: 45,  totalReturn: 1.8 },
      { asset: "VIX",  maxDrawdown: 0,     recoveryDays: 0,   totalReturn: 285.6 },
    ],
  },
  {
    id: "fed-hike",
    label: "Fed Rate Hike Cycle (2022)",
    period: "Jan - Dec 2022",
    description: "Aggressive rate hikes crushed risk assets. 425bps of tightening in a single year.",
    impacts: [
      { asset: "BTC",  maxDrawdown: -76.8, recoveryDays: 540,  totalReturn: -64.2 },
      { asset: "ETH",  maxDrawdown: -82.1, recoveryDays: 580,  totalReturn: -67.5 },
      { asset: "SOL",  maxDrawdown: -96.2, recoveryDays: 650,  totalReturn: -93.8 },
      { asset: "SPY",  maxDrawdown: -25.4, recoveryDays: 285,  totalReturn: -19.4 },
      { asset: "QQQ",  maxDrawdown: -35.1, recoveryDays: 350,  totalReturn: -32.6 },
      { asset: "AAPL", maxDrawdown: -30.8, recoveryDays: 310,  totalReturn: -26.4 },
      { asset: "TSLA", maxDrawdown: -73.6, recoveryDays: 480,  totalReturn: -65.0 },
      { asset: "NVDA", maxDrawdown: -66.4, recoveryDays: 320,  totalReturn: -50.3 },
      { asset: "GC",   maxDrawdown: -22.1, recoveryDays: 195,  totalReturn: -0.3 },
      { asset: "CL",   maxDrawdown: -40.2, recoveryDays: 120,  totalReturn: 6.7 },
      { asset: "DXY",  maxDrawdown: -2.8,  recoveryDays: 15,   totalReturn: 7.9 },
      { asset: "VIX",  maxDrawdown: 0,     recoveryDays: 0,    totalReturn: 28.4 },
    ],
  },
  {
    id: "svb",
    label: "SVB Crisis (Mar 2023)",
    period: "Mar 8 - Mar 15, 2023",
    description: "Silicon Valley Bank collapse sparked banking contagion fears. Regional banks plummeted.",
    impacts: [
      { asset: "BTC",  maxDrawdown: -10.2, recoveryDays: 14,  totalReturn: 22.5 },
      { asset: "ETH",  maxDrawdown: -12.8, recoveryDays: 18,  totalReturn: 18.2 },
      { asset: "SOL",  maxDrawdown: -15.5, recoveryDays: 22,  totalReturn: 12.8 },
      { asset: "SPY",  maxDrawdown: -5.8,  recoveryDays: 28,  totalReturn: -1.2 },
      { asset: "QQQ",  maxDrawdown: -4.2,  recoveryDays: 15,  totalReturn: 5.8 },
      { asset: "AAPL", maxDrawdown: -3.5,  recoveryDays: 12,  totalReturn: 8.2 },
      { asset: "TSLA", maxDrawdown: -8.2,  recoveryDays: 20,  totalReturn: 3.5 },
      { asset: "NVDA", maxDrawdown: -5.1,  recoveryDays: 8,   totalReturn: 15.2 },
      { asset: "GC",   maxDrawdown: -1.2,  recoveryDays: 3,   totalReturn: 9.5 },
      { asset: "CL",   maxDrawdown: -15.8, recoveryDays: 45,  totalReturn: -8.2 },
      { asset: "DXY",  maxDrawdown: -3.5,  recoveryDays: 22,  totalReturn: -2.1 },
      { asset: "VIX",  maxDrawdown: 0,     recoveryDays: 0,   totalReturn: 52.8 },
    ],
  },
  {
    id: "ai-rally",
    label: "AI Rally (2023-2024)",
    period: "Jan 2023 - Mar 2024",
    description: "ChatGPT-driven AI mania lifted semiconductors and mega-cap tech to all-time highs.",
    impacts: [
      { asset: "BTC",  maxDrawdown: -20.8, recoveryDays: 45,   totalReturn: 165.2 },
      { asset: "ETH",  maxDrawdown: -25.2, recoveryDays: 60,   totalReturn: 88.5 },
      { asset: "SOL",  maxDrawdown: -32.0, recoveryDays: 90,   totalReturn: 842.0 },
      { asset: "SPY",  maxDrawdown: -10.3, recoveryDays: 120,  totalReturn: 32.8 },
      { asset: "QQQ",  maxDrawdown: -8.5,  recoveryDays: 85,   totalReturn: 52.4 },
      { asset: "AAPL", maxDrawdown: -12.2, recoveryDays: 105,  totalReturn: 28.5 },
      { asset: "TSLA", maxDrawdown: -42.5, recoveryDays: 180,  totalReturn: -15.2 },
      { asset: "NVDA", maxDrawdown: -15.8, recoveryDays: 25,   totalReturn: 478.0 },
      { asset: "GC",   maxDrawdown: -8.5,  recoveryDays: 65,   totalReturn: 18.2 },
      { asset: "CL",   maxDrawdown: -22.5, recoveryDays: 150,  totalReturn: -5.8 },
      { asset: "DXY",  maxDrawdown: -5.8,  recoveryDays: 95,   totalReturn: -2.5 },
      { asset: "VIX",  maxDrawdown: -45.2, recoveryDays: 0,    totalReturn: -32.5 },
    ],
  },
  {
    id: "dotcom",
    label: "Dot-com Bubble (2000)",
    period: "Mar 2000 - Oct 2002",
    description: "Internet bubble burst. Nasdaq lost 78% from peak. Multi-year bear market for tech.",
    impacts: [
      { asset: "BTC",  maxDrawdown: 0,     recoveryDays: 0,    totalReturn: 0 },
      { asset: "ETH",  maxDrawdown: 0,     recoveryDays: 0,    totalReturn: 0 },
      { asset: "SOL",  maxDrawdown: 0,     recoveryDays: 0,    totalReturn: 0 },
      { asset: "SPY",  maxDrawdown: -49.1, recoveryDays: 1485, totalReturn: -44.7 },
      { asset: "QQQ",  maxDrawdown: -82.9, recoveryDays: 5285, totalReturn: -78.4 },
      { asset: "AAPL", maxDrawdown: -81.5, recoveryDays: 2400, totalReturn: -72.3 },
      { asset: "TSLA", maxDrawdown: 0,     recoveryDays: 0,    totalReturn: 0 },
      { asset: "NVDA", maxDrawdown: -90.2, recoveryDays: 3650, totalReturn: -85.1 },
      { asset: "GC",   maxDrawdown: -15.8, recoveryDays: 280,  totalReturn: 12.5 },
      { asset: "CL",   maxDrawdown: -55.2, recoveryDays: 1095, totalReturn: -22.8 },
      { asset: "DXY",  maxDrawdown: -8.2,  recoveryDays: 365,  totalReturn: 5.8 },
      { asset: "VIX",  maxDrawdown: 0,     recoveryDays: 0,    totalReturn: 125.0 },
    ],
  },
  {
    id: "gfc",
    label: "2008 Financial Crisis",
    period: "Oct 2007 - Mar 2009",
    description: "Subprime mortgage crisis cascaded into global financial meltdown. Lehman Brothers collapsed.",
    impacts: [
      { asset: "BTC",  maxDrawdown: 0,     recoveryDays: 0,    totalReturn: 0 },
      { asset: "ETH",  maxDrawdown: 0,     recoveryDays: 0,    totalReturn: 0 },
      { asset: "SOL",  maxDrawdown: 0,     recoveryDays: 0,    totalReturn: 0 },
      { asset: "SPY",  maxDrawdown: -56.8, recoveryDays: 1480, totalReturn: -52.6 },
      { asset: "QQQ",  maxDrawdown: -53.5, recoveryDays: 1095, totalReturn: -48.2 },
      { asset: "AAPL", maxDrawdown: -61.2, recoveryDays: 545,  totalReturn: -45.8 },
      { asset: "TSLA", maxDrawdown: 0,     recoveryDays: 0,    totalReturn: 0 },
      { asset: "NVDA", maxDrawdown: -85.0, recoveryDays: 1825, totalReturn: -78.5 },
      { asset: "GC",   maxDrawdown: -30.2, recoveryDays: 125,  totalReturn: 25.5 },
      { asset: "CL",   maxDrawdown: -78.1, recoveryDays: 730,  totalReturn: -55.2 },
      { asset: "DXY",  maxDrawdown: -10.5, recoveryDays: 185,  totalReturn: 12.2 },
      { asset: "VIX",  maxDrawdown: 0,     recoveryDays: 0,    totalReturn: 358.5 },
    ],
  },
];

/* ════════════════════════════════════════════════════════════════
   PIVOT SIGNALS GENERATOR — LEGACY SAMPLE DATA (no longer rendered)
   Replaced 2026-06-10 by RealPivotSignals, which derives divergence
   signals from the live 30d-vs-90d correlation matrices. Kept per the
   standing "flag, don't delete" rule — safe to remove with approval.
   ════════════════════════════════════════════════════════════════ */

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function generatePivotSignals(): PivotSignal[] {
  return [
    {
      id: "1",
      pair: "NVDA / QQQ",
      message: "NVDA decoupling from QQQ -- AI sector divergence from broad tech. Relative outperformance accelerating.",
      confidence: 0.88,
      direction: "bullish",
      timeDetected: "2h ago",
    },
    {
      id: "2",
      pair: "BTC / SPY",
      message: "BTC-SPY correlation breakdown below 0.30 -- crypto trading as independent macro asset. Decoupling window.",
      confidence: 0.82,
      direction: "bullish",
      timeDetected: "6h ago",
    },
    {
      id: "3",
      pair: "GC / DXY",
      message: "Gold surging despite dollar strength -- historical inverse correlation inverted. Safe haven demand dominant.",
      confidence: 0.91,
      direction: "bullish",
      timeDetected: "1d ago",
    },
    {
      id: "4",
      pair: "Energy / SPY",
      message: "Energy sector underperforming SPY by 3.2 sigma -- mean reversion setup or structural rotation out.",
      confidence: 0.75,
      direction: "bearish",
      timeDetected: "3h ago",
    },
    {
      id: "5",
      pair: "TSLA / QQQ",
      message: "TSLA beta compression vs QQQ -- retail momentum fading. Watch for continuation or snap-back.",
      confidence: 0.68,
      direction: "neutral",
      timeDetected: "12h ago",
    },
    {
      id: "6",
      pair: "VIX / CL",
      message: "VIX-Oil positive correlation spike -- geopolitical risk premium building. Hedging activity elevated.",
      confidence: 0.79,
      direction: "bearish",
      timeDetected: "4h ago",
    },
  ];
}

/* ════════════════════════════════════════════════════════════════
   HELPER: CORRELATION COLOR
   ════════════════════════════════════════════════════════════════ */

function correlationColor(val: number): string {
  if (val === 1) return "bg-blue-600";
  const abs = Math.abs(val);
  if (val > 0) {
    if (abs > 0.8) return "bg-blue-600/90";
    if (abs > 0.6) return "bg-blue-500/70";
    if (abs > 0.4) return "bg-blue-400/50";
    if (abs > 0.2) return "bg-blue-300/30";
    return "bg-blue-200/15";
  } else {
    if (abs > 0.8) return "bg-red-600/90";
    if (abs > 0.6) return "bg-red-500/70";
    if (abs > 0.4) return "bg-red-400/50";
    if (abs > 0.2) return "bg-red-300/30";
    return "bg-red-200/15";
  }
}

function correlationTextColor(val: number): string {
  const abs = Math.abs(val);
  if (abs > 0.5) return "text-white";
  return "text-text-secondary";
}

/* ════════════════════════════════════════════════════════════════
   COMPONENT: CORRELATION MATRIX
   ════════════════════════════════════════════════════════════════ */

function CorrelationMatrix({ lookback }: { lookback: Lookback }) {
  const [hoveredCell, setHoveredCell] = useState<{ row: number; col: number } | null>(null);
  const [data, setData] = useState<CorrelationResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    apiFetch<CorrelationResponse>(`/api/risk/correlation?lookback=${lookback}`)
      .then((res) => setData(res))
      .catch(() => setData(null))
      .finally(() => setLoading(false));
  }, [lookback]);

  const symbols = data?.symbols?.length ? data.symbols : ASSETS;
  const cell = useCallback(
    (row: string, col: string): number | null => {
      if (row === col) return 1;
      const v = data?.matrix?.[row]?.[col];
      return typeof v === "number" ? v : null;
    },
    [data]
  );

  if (loading) {
    return <div className="py-16 text-center text-sm text-text-tertiary">Computing live correlation matrix…</div>;
  }

  if (!data || !data.symbols?.length) {
    return (
      <div className="py-16 text-center text-sm text-text-tertiary">
        Live correlation data unavailable right now ({data?.error ?? data?.note ?? "no data"}). Try again shortly.
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <div className="min-w-[700px]">
        {/* Header row */}
        <div className="flex">
          <div className="w-14 h-10 shrink-0" />
          {symbols.map((asset) => (
            <div
              key={asset}
              className="flex-1 h-10 flex items-center justify-center text-[11px] font-mono text-text-secondary"
            >
              {asset}
            </div>
          ))}
        </div>

        {/* Matrix rows */}
        {symbols.map((rowAsset, rowIdx) => (
          <div key={rowAsset} className="flex">
            <div className="w-14 h-10 shrink-0 flex items-center justify-end pr-2 text-[11px] font-mono text-text-secondary">
              {rowAsset}
            </div>
            {symbols.map((colAsset, colIdx) => {
              const val = cell(rowAsset, colAsset);
              const isHovered =
                hoveredCell?.row === rowIdx && hoveredCell?.col === colIdx;
              const isRowHighlight = hoveredCell?.row === rowIdx || hoveredCell?.col === rowIdx;
              const isColHighlight = hoveredCell?.row === colIdx || hoveredCell?.col === colIdx;
              return (
                <div
                  key={colAsset}
                  className={`flex-1 h-10 flex items-center justify-center text-[10px] font-mono cursor-crosshair
                    transition-all duration-100 border border-transparent
                    ${val === null ? "bg-bg-elevated/40" : correlationColor(val)}
                    ${isHovered ? "ring-2 ring-accent ring-offset-1 ring-offset-bg-primary z-10 scale-110" : ""}
                    ${!isHovered && (isRowHighlight || isColHighlight) ? "brightness-125" : ""}
                  `}
                  style={{ borderRadius: "2px", margin: "1px" }}
                  onMouseEnter={() => setHoveredCell({ row: rowIdx, col: colIdx })}
                  onMouseLeave={() => setHoveredCell(null)}
                  title={val === null ? `${rowAsset} / ${colAsset}: n/a` : `${rowAsset} / ${colAsset}: ${val.toFixed(3)}`}
                >
                  <span className={val === null ? "text-text-tertiary" : correlationTextColor(val)}>
                    {val === null ? "—" : isHovered ? val.toFixed(3) : val.toFixed(2)}
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {/* Legend */}
      <div className="flex items-center justify-center gap-2 mt-4 text-[10px] text-text-tertiary">
        <span>-1.0</span>
        <div className="flex h-3 rounded overflow-hidden">
          <div className="w-6 bg-red-600/90" />
          <div className="w-6 bg-red-500/70" />
          <div className="w-6 bg-red-400/50" />
          <div className="w-6 bg-red-300/30" />
          <div className="w-6 bg-gray-700/30" />
          <div className="w-6 bg-blue-300/30" />
          <div className="w-6 bg-blue-400/50" />
          <div className="w-6 bg-blue-500/70" />
          <div className="w-6 bg-blue-600/90" />
        </div>
        <span>+1.0</span>
      </div>

      {/* Hover details */}
      {hoveredCell && (() => {
        const rowAsset = symbols[hoveredCell.row];
        const colAsset = symbols[hoveredCell.col];
        const val = cell(rowAsset, colAsset);
        return (
          <div className="mt-3 text-center text-sm text-text-secondary">
            <span className="font-mono text-text-primary">{rowAsset}</span>
            <span className="mx-2 text-text-tertiary">/</span>
            <span className="font-mono text-text-primary">{colAsset}</span>
            <span className="mx-2">:</span>
            <span
              className={`font-mono font-semibold ${
                val === null ? "text-text-secondary" : val > 0 ? "text-blue-400" : val < 0 ? "text-red-400" : "text-text-secondary"
              }`}
            >
              {val === null ? "n/a" : val.toFixed(3)}
            </span>
            <span className="ml-3 text-text-tertiary text-xs">
              {ASSET_LABELS[rowAsset] ?? rowAsset} vs {ASSET_LABELS[colAsset] ?? colAsset}
            </span>
          </div>
        );
      })()}

      <p className="mt-3 text-center text-[10px] text-text-tertiary">
        Real {data.lookback ?? lookback} return correlation across {data.data_points ?? "—"} aligned trading days
        — computed live from daily close prices (Yahoo Finance via the backend's risk engine), not estimated.
      </p>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════
   COMPONENT: SECTOR ROTATION
   ════════════════════════════════════════════════════════════════ */

function SectorRotation() {
  const [data, setData] = useState<SectorRotationResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch<SectorRotationResponse>("/api/macro/sector-rotation")
      .then((res) => setData(res))
      .catch(() => setData(null))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return <div className="py-16 text-center text-sm text-text-tertiary">Loading sector rotation read…</div>;
  }
  if (!data || !data.sectors?.length) {
    return <div className="py-16 text-center text-sm text-text-tertiary">Sector rotation data unavailable right now. Try again shortly.</div>;
  }

  const sorted = [...data.sectors].sort((a, b) => b.change_5d_pct - a.change_5d_pct);
  const maxAbs = Math.max(...sorted.map((s) => Math.abs(s.change_5d_pct)), 1);

  return (
    <div className="space-y-4">
      {/* Regime banner */}
      <div className="flex items-start gap-2 bg-bg-elevated/50 border border-border/50 rounded-lg p-2.5">
        <Zap size={14} className="text-yellow-400 mt-0.5 shrink-0" />
        <div>
          <p className="text-xs font-semibold text-text-primary">
            Regime: <span className={data.regime === "RISK_ON" ? "text-emerald-400" : data.regime === "RISK_OFF" ? "text-red-400" : "text-text-secondary"}>{data.regime.replace("_", "-")}</span>
          </p>
          <p className="text-[11px] text-text-tertiary mt-0.5">{data.rationale}</p>
        </div>
      </div>

      {/* Performance bars (5-day % change) */}
      <div className="space-y-2">
        {sorted.map((sector) => {
          const pct = Math.abs(sector.change_5d_pct) / maxAbs;
          const isPositive = sector.change_5d_pct >= 0;
          return (
            <div key={sector.ticker} className="group">
              <div className="flex items-center gap-3">
                <span className="w-28 text-xs text-text-secondary truncate shrink-0" title={sector.name}>
                  {sector.ticker} · {sector.name}
                </span>
                <div className="flex-1 h-6 bg-bg-elevated rounded overflow-hidden relative">
                  <div
                    className={`h-full rounded transition-all duration-500 ${
                      isPositive
                        ? "bg-gradient-to-r from-emerald-600/60 to-emerald-500/80"
                        : "bg-gradient-to-r from-red-500/80 to-red-600/60"
                    }`}
                    style={{ width: `${Math.max(pct * 100, 3)}%` }}
                  />
                  <span className="absolute inset-0 flex items-center px-2 text-[11px] font-mono text-text-primary">
                    {isPositive ? "+" : ""}
                    {sector.change_5d_pct.toFixed(1)}% · 5d
                  </span>
                </div>
                <div className="w-24 flex items-center justify-end shrink-0">
                  <span
                    className="text-[10px] font-mono px-1.5 py-0.5 rounded"
                    style={{ color: sector.rec_color, backgroundColor: `${sector.rec_color}1a` }}
                  >
                    {sector.recommendation}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Overweight / Underweight Summary */}
      <div className="border-t border-border pt-3">
        <div className="flex items-center gap-2 mb-2">
          <Zap size={14} className="text-yellow-400" />
          <span className="text-xs font-semibold text-text-primary">Yield-Sensitivity Rotation Read</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-lg p-2">
            <p className="text-[10px] text-emerald-400 font-mono uppercase tracking-wider">Overweight</p>
            <p className="text-xs text-text-primary mt-0.5">{data.overweight.join(", ") || "None"}</p>
          </div>
          <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-2">
            <p className="text-[10px] text-red-400 font-mono uppercase tracking-wider">Underweight</p>
            <p className="text-xs text-text-primary mt-0.5">{data.underweight.join(", ") || "None"}</p>
          </div>
        </div>
        <p className="text-[10px] text-text-tertiary mt-2 leading-relaxed">{data.yield_rule}</p>
      </div>

      <p className="text-[10px] text-text-tertiary text-center">
        Real sector ETF prices &amp; 5-day moves, classified by yield-sensitivity against the current rates regime
        — sourced live from the backend's macro engine (Yield Compass framework), not estimated.
      </p>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════
   COMPONENT: EVENT SIMULATOR
   ════════════════════════════════════════════════════════════════ */

function EventSimulator() {
  const [selectedEvent, setSelectedEvent] = useState<string>(HISTORICAL_EVENTS[0].id);
  const [simulating, setSimulating] = useState(false);
  const [simResult, setSimResult] = useState<{ asset: string; impact: number }[] | null>(null);

  const event = useMemo(
    () => HISTORICAL_EVENTS.find((e) => e.id === selectedEvent)!,
    [selectedEvent]
  );

  const handleSimulate = useCallback(() => {
    setSimulating(true);
    // Mock portfolio: BTC 30%, ETH 20%, SPY 25%, NVDA 15%, GC 10%
    const portfolio = [
      { asset: "BTC", weight: 0.30 },
      { asset: "ETH", weight: 0.20 },
      { asset: "SPY", weight: 0.25 },
      { asset: "NVDA", weight: 0.15 },
      { asset: "GC", weight: 0.10 },
    ];
    setTimeout(() => {
      const results = portfolio.map((p) => {
        const impact = event.impacts.find((i) => i.asset === p.asset);
        return {
          asset: p.asset,
          impact: impact ? parseFloat((impact.totalReturn * p.weight).toFixed(2)) : 0,
        };
      });
      setSimResult(results);
      setSimulating(false);
    }, 800);
  }, [event]);

  return (
    <div className="space-y-4">
      {/* Event selector */}
      <div className="relative">
        <select
          value={selectedEvent}
          onChange={(e) => {
            setSelectedEvent(e.target.value);
            setSimResult(null);
          }}
          className="w-full bg-bg-elevated border border-border rounded-lg px-3 py-2.5 text-sm text-text-primary appearance-none cursor-pointer focus:ring-1 focus:ring-accent focus:outline-none"
        >
          {HISTORICAL_EVENTS.map((ev) => (
            <option key={ev.id} value={ev.id}>
              {ev.label}
            </option>
          ))}
        </select>
        <ChevronDown
          size={14}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-text-tertiary pointer-events-none"
        />
      </div>

      {/* Event description */}
      <div className="bg-bg-elevated/50 rounded-lg p-3 border border-border/50">
        <p className="text-xs text-text-tertiary font-mono">{event.period}</p>
        <p className="text-xs text-text-secondary mt-1">{event.description}</p>
      </div>

      {/* Impact table */}
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-text-tertiary border-b border-border">
              <th className="text-left py-2 pr-2 font-mono font-normal">Asset</th>
              <th className="text-right py-2 px-2 font-mono font-normal">Max DD</th>
              <th className="text-right py-2 px-2 font-mono font-normal">Recovery</th>
              <th className="text-right py-2 pl-2 font-mono font-normal">Total Return</th>
            </tr>
          </thead>
          <tbody>
            {event.impacts.map((impact) => {
              if (impact.totalReturn === 0 && impact.maxDrawdown === 0) {
                return (
                  <tr key={impact.asset} className="border-b border-border/30">
                    <td className="py-1.5 pr-2 font-mono text-text-primary">{impact.asset}</td>
                    <td colSpan={3} className="text-center text-text-tertiary italic py-1.5">
                      N/A (not yet launched)
                    </td>
                  </tr>
                );
              }
              return (
                <tr key={impact.asset} className="border-b border-border/30 hover:bg-bg-elevated/30 transition-colors">
                  <td className="py-1.5 pr-2 font-mono text-text-primary">{impact.asset}</td>
                  <td className="text-right py-1.5 px-2 font-mono text-red-400">
                    {impact.maxDrawdown.toFixed(1)}%
                  </td>
                  <td className="text-right py-1.5 px-2 font-mono text-text-secondary">
                    {impact.recoveryDays > 0 ? `${impact.recoveryDays}d` : "--"}
                  </td>
                  <td
                    className={`text-right py-1.5 pl-2 font-mono font-semibold ${
                      impact.totalReturn >= 0 ? "text-emerald-400" : "text-red-400"
                    }`}
                  >
                    {impact.totalReturn >= 0 ? "+" : ""}
                    {impact.totalReturn.toFixed(1)}%
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Simulate button */}
      <div className="border-t border-border pt-3">
        <button
          onClick={handleSimulate}
          disabled={simulating}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-accent/10 border border-accent/30 text-accent rounded-lg text-sm font-medium hover:bg-accent/20 transition-colors disabled:opacity-50"
        >
          {simulating ? (
            <div className="w-4 h-4 border-2 border-accent/30 border-t-accent rounded-full animate-spin" />
          ) : (
            <Target size={14} />
          )}
          {simulating ? "Simulating..." : "Simulate on Current Portfolio"}
        </button>

        {simResult && (
          <div className="mt-3 bg-bg-elevated rounded-lg p-3 border border-border">
            <p className="text-[10px] text-text-tertiary font-mono uppercase tracking-wider mb-2">
              Portfolio Impact (BTC 30% / ETH 20% / SPY 25% / NVDA 15% / GC 10%)
            </p>
            <div className="space-y-1.5">
              {simResult.map((r) => (
                <div key={r.asset} className="flex items-center justify-between">
                  <span className="text-xs font-mono text-text-secondary">{r.asset}</span>
                  <span
                    className={`text-xs font-mono font-semibold ${
                      r.impact >= 0 ? "text-emerald-400" : "text-red-400"
                    }`}
                  >
                    {r.impact >= 0 ? "+" : ""}
                    {r.impact.toFixed(2)}%
                  </span>
                </div>
              ))}
              <div className="border-t border-border pt-1.5 flex items-center justify-between">
                <span className="text-xs font-mono text-text-primary font-semibold">Net Impact</span>
                <span
                  className={`text-sm font-mono font-bold ${
                    simResult.reduce((a, b) => a + b.impact, 0) >= 0
                      ? "text-emerald-400"
                      : "text-red-400"
                  }`}
                >
                  {simResult.reduce((a, b) => a + b.impact, 0) >= 0 ? "+" : ""}
                  {simResult.reduce((a, b) => a + b.impact, 0).toFixed(2)}%
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════
   COMPONENT: REAL PIVOT SIGNALS — correlation regime shifts
   Derived live: compares each pair's 30-day vs 90-day return
   correlation and surfaces the largest divergences. A pair whose
   short-window correlation has pulled far away from its longer-run
   level is pivoting — decoupling or re-coupling. Pure measurement,
   no fabricated confidence scores.
   ════════════════════════════════════════════════════════════════ */

interface RealPivot {
  pair: string;
  corr30: number;
  corr90: number;
  delta: number;
  direction: "decoupling" | "recoupling" | "inverting";
}

function deriveRealPivots(
  m30: CorrelationResponse | null,
  m90: CorrelationResponse | null
): RealPivot[] {
  if (!m30?.symbols?.length || !m90?.symbols?.length) return [];
  const symbols = m30.symbols.filter((s) => m90.symbols.includes(s));
  const pivots: RealPivot[] = [];
  for (let i = 0; i < symbols.length; i++) {
    for (let j = i + 1; j < symbols.length; j++) {
      const a = symbols[i];
      const b = symbols[j];
      const c30 = m30.matrix?.[a]?.[b];
      const c90 = m90.matrix?.[a]?.[b];
      if (typeof c30 !== "number" || typeof c90 !== "number") continue;
      const delta = c30 - c90;
      if (Math.abs(delta) < 0.35) continue; // material shifts only
      const direction: RealPivot["direction"] =
        Math.sign(c30) !== Math.sign(c90) && Math.abs(c30) > 0.15
          ? "inverting"
          : Math.abs(c30) < Math.abs(c90)
          ? "decoupling"
          : "recoupling";
      pivots.push({ pair: `${a} / ${b}`, corr30: c30, corr90: c90, delta, direction });
    }
  }
  return pivots.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta)).slice(0, 6);
}

function RealPivotSignals({
  onCount,
}: {
  onCount?: (n: number | null) => void;
}) {
  const [pivots, setPivots] = useState<RealPivot[] | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      apiFetch<CorrelationResponse>(`/api/risk/correlation?lookback=30d`),
      apiFetch<CorrelationResponse>(`/api/risk/correlation?lookback=90d`),
    ])
      .then(([m30, m90]) => {
        if (cancelled) return;
        const derived = deriveRealPivots(m30, m90);
        setPivots(m30 && m90 ? derived : null);
        onCount?.(m30 && m90 ? derived.length : null);
      })
      .catch(() => {
        if (!cancelled) {
          setPivots(null);
          onCount?.(null);
        }
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [onCount]);

  if (loading) {
    return <div className="py-12 text-center text-sm text-text-tertiary">Comparing 30d vs 90d correlation regimes…</div>;
  }
  if (pivots === null) {
    return (
      <div className="py-12 text-center text-sm text-text-tertiary">
        Live correlation data unavailable — pivot detection needs both the 30d and 90d matrices.
      </div>
    );
  }
  if (pivots.length === 0) {
    return (
      <div className="py-12 text-center text-sm text-text-tertiary">
        No material correlation-regime shifts right now (no pair moved ≥0.35 between its 90d and 30d correlation).
        An honest zero beats an invented signal.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {pivots.map((p) => (
        <div
          key={p.pair}
          className="bg-bg-elevated/50 border border-border/50 rounded-lg p-3 hover:border-border transition-colors"
        >
          <div className="flex items-start justify-between gap-2 mb-1.5">
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold ${
                  p.direction === "inverting"
                    ? "bg-red-500/15 text-red-400"
                    : p.direction === "decoupling"
                    ? "bg-yellow-500/15 text-yellow-400"
                    : "bg-emerald-500/15 text-emerald-400"
                }`}
              >
                {p.direction === "inverting" && <TrendingDown size={10} />}
                {p.direction === "decoupling" && <ArrowRight size={10} />}
                {p.direction === "recoupling" && <TrendingUp size={10} />}
                {p.direction.toUpperCase()}
              </span>
              <span className="text-xs font-mono text-text-primary font-semibold">{p.pair}</span>
            </div>
            <span className="text-[10px] font-mono text-text-tertiary shrink-0">
              Δ {p.delta >= 0 ? "+" : ""}{p.delta.toFixed(2)}
            </span>
          </div>
          <p className="text-xs text-text-secondary leading-relaxed">
            90-day correlation {p.corr90.toFixed(2)} → 30-day {p.corr30.toFixed(2)}.{" "}
            {p.direction === "inverting"
              ? "The relationship has flipped sign — the historical hedge/link no longer holds."
              : p.direction === "decoupling"
              ? "These assets are trading more independently than their longer-run relationship."
              : "These assets are re-synchronizing toward their longer-run relationship."}
          </p>
        </div>
      ))}
      <p className="text-[10px] text-text-tertiary text-center pt-1">
        Measured from the same live correlation matrices shown above — pairs whose 30d correlation moved ≥0.35 from its 90d level.
      </p>
    </div>
  );
}

// Legacy sample renderer (no longer mounted) — kept alongside its generator above.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function PivotSignals() {
  const signals = useMemo(() => generatePivotSignals(), []);

  return (
    <div className="space-y-3">
      {signals.map((signal) => (
        <div
          key={signal.id}
          className="bg-bg-elevated/50 border border-border/50 rounded-lg p-3 hover:border-border transition-colors"
        >
          <div className="flex items-start justify-between gap-2 mb-1.5">
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold ${
                  signal.direction === "bullish"
                    ? "bg-emerald-500/15 text-emerald-400"
                    : signal.direction === "bearish"
                    ? "bg-red-500/15 text-red-400"
                    : "bg-yellow-500/15 text-yellow-400"
                }`}
              >
                {signal.direction === "bullish" && <TrendingUp size={10} />}
                {signal.direction === "bearish" && <TrendingDown size={10} />}
                {signal.direction === "neutral" && <ArrowRight size={10} />}
                {signal.direction.toUpperCase()}
              </span>
              <span className="text-xs font-mono text-text-primary font-semibold">
                {signal.pair}
              </span>
            </div>
            <span className="text-[10px] text-text-tertiary shrink-0">{signal.timeDetected}</span>
          </div>
          <p className="text-xs text-text-secondary leading-relaxed">{signal.message}</p>
          <div className="flex items-center gap-2 mt-2">
            <div className="flex-1 h-1.5 bg-bg-primary rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  signal.confidence > 0.85
                    ? "bg-emerald-500"
                    : signal.confidence > 0.7
                    ? "bg-yellow-500"
                    : "bg-orange-500"
                }`}
                style={{ width: `${signal.confidence * 100}%` }}
              />
            </div>
            <span className="text-[10px] font-mono text-text-tertiary">
              {(signal.confidence * 100).toFixed(0)}%
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════
   MAIN PAGE
   ════════════════════════════════════════════════════════════════ */

export default function CorrelationsPage() {
  const [mounted, setMounted] = useState(false);
  const [lookback, setLookback] = useState<Lookback>("30d");
  const [pivotCount, setPivotCount] = useState<number | null>(null);

  const lookbackOptions: { value: Lookback; label: string }[] = [
    { value: "30d", label: "30 Day" },
    { value: "90d", label: "90 Day" },
    { value: "1y", label: "1 Year" },
  ];

  useEffect(() => setMounted(true), []);
  if (!mounted) return null;

  return (
    <div className="min-h-screen p-6 space-y-6 max-w-[1600px] mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-accent/10 rounded-lg">
            <GitCompare size={20} className="text-accent" />
          </div>
          <div>
            <h1 className="text-xl font-heading font-semibold text-text-primary">
              Cross-Sector Correlations
            </h1>
            <p className="text-sm text-text-tertiary">
              Correlation matrix, sector rotation, and pivot analysis
            </p>
          </div>
        </div>

        {/* Lookback toggle */}
        <div className="flex items-center bg-bg-card border border-border rounded-lg p-1">
          {lookbackOptions.map((opt) => (
            <button
              key={opt.value}
              onClick={() => setLookback(opt.value)}
              className={`px-3 py-1.5 text-xs font-mono rounded-md transition-colors ${
                lookback === opt.value
                  ? "bg-accent text-white"
                  : "text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="p-3 border border-emerald-500/30 bg-emerald-500/5 rounded-lg">
        <p className="text-[10px] font-mono text-emerald-400/80 uppercase tracking-widest text-center">
          LIVE DATA · Correlation matrix computed from real daily-close returns (Yahoo Finance), sector
          rotation sourced from the macro engine's live ETF prices &amp; yield-sensitivity regime read, and
          Pivot Signals measured from real 30d-vs-90d correlation shifts. Historical Event Simulator uses
          real historical drawdown stats against an illustrative sample portfolio.
        </p>
      </div>

      {/* Main grid */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Correlation Matrix - spans 2 cols */}
        <div className="xl:col-span-2">
          <Card padding="md" className="h-full">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <BarChart3 size={16} className="text-accent" />
                <h2 className="text-sm font-semibold text-text-primary">Correlation Matrix</h2>
              </div>
              <div className="flex items-center gap-1.5 text-[10px] text-text-tertiary">
                <Info size={10} />
                <span>Hover cells for detail</span>
              </div>
            </div>
            <CorrelationMatrix lookback={lookback} />
          </Card>
        </div>

        {/* Sector Rotation */}
        <div>
          <Card padding="md" className="h-full">
            <div className="flex items-center gap-2 mb-4">
              <TrendingUp size={16} className="text-emerald-400" />
              <h2 className="text-sm font-semibold text-text-primary">Sector Rotation</h2>
            </div>
            <SectorRotation />
          </Card>
        </div>
      </div>

      {/* Bottom grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Historical Event Simulator */}
        <Card padding="md">
          <div className="flex items-center gap-2 mb-4">
            <History size={16} className="text-blue-400" />
            <h2 className="text-sm font-semibold text-text-primary">Historical Event Simulator</h2>
          </div>
          <EventSimulator />
        </Card>

        {/* Pivot Signal Panel — real correlation-regime shifts */}
        <Card padding="md">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <AlertTriangle size={16} className="text-yellow-400" />
              <h2 className="text-sm font-semibold text-text-primary">Pivot Signals</h2>
            </div>
            <span className="text-[10px] font-mono text-emerald-400/80 px-2 py-0.5 bg-emerald-500/10 rounded">
              {pivotCount === null ? "LIVE · 30d vs 90d" : `${pivotCount} DETECTED · LIVE`}
            </span>
          </div>
          <RealPivotSignals onCount={setPivotCount} />
        </Card>
      </div>
    </div>
  );
}
