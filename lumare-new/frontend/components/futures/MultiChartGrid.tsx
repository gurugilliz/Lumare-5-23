"use client";

import { useState } from "react";
import { Card } from "@/components/ui/Card";
import { TradingViewChart } from "@/components/charts/TradingViewChart";
import { BarChart3, ChevronDown } from "lucide-react";

const TIMEFRAMES: { label: string; interval: string }[] = [
  { label: "1m", interval: "1" },
  { label: "5m", interval: "5" },
  { label: "15m", interval: "15" },
  { label: "1H", interval: "60" },
  { label: "4H", interval: "240" },
  { label: "1D", interval: "D" },
];

type PaneCount = 1 | 2 | 3 | 4;

interface ContractOption {
  symbol: string;
  name: string;
}

interface MultiChartGridProps {
  contracts: ContractOption[];
  defaultSymbol: string;
  /** Shared chart height (px) for a single pane; panes shrink as count grows. */
  baseHeight?: number;
}

interface PaneState {
  symbol: string;
  interval: string;
}

// Mini layout-preview glyphs — drawn with divs so we don't depend on a
// specific lucide icon set being present for "2x2 grid" / "3-pane" shapes.
function LayoutGlyph({ count, active }: { count: PaneCount; active: boolean }) {
  const cell = `rounded-[2px] ${active ? "bg-cyan-400" : "bg-text-tertiary/50"}`;
  const wrap = "grid gap-[2px] w-5 h-5";
  if (count === 1) return <div className={wrap}><div className={`${cell} col-span-1 row-span-1`} /></div>;
  if (count === 2) return (
    <div className={`${wrap} grid-cols-2`}>
      <div className={cell} />
      <div className={cell} />
    </div>
  );
  if (count === 3) return (
    <div className={`${wrap} grid-cols-2 grid-rows-2`}>
      <div className={`${cell} row-span-2`} />
      <div className={cell} />
      <div className={cell} />
    </div>
  );
  return (
    <div className={`${wrap} grid-cols-2 grid-rows-2`}>
      <div className={cell} />
      <div className={cell} />
      <div className={cell} />
      <div className={cell} />
    </div>
  );
}

function ChartPane({
  pane,
  options,
  height,
  onChange,
}: {
  pane: PaneState;
  options: ContractOption[];
  height: number;
  onChange: (next: PaneState) => void;
}) {
  const meta = options.find((o) => o.symbol === pane.symbol);
  return (
    <Card padding="none" className="overflow-hidden flex flex-col">
      <div className="px-4 py-2.5 border-b border-border flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <BarChart3 className="w-3.5 h-3.5 text-text-secondary shrink-0" />
          <div className="relative">
            <select
              value={pane.symbol}
              onChange={(e) => onChange({ ...pane, symbol: e.target.value })}
              className="appearance-none bg-transparent text-sm font-heading text-text-primary pr-5 cursor-pointer outline-none"
            >
              {options.map((o) => (
                <option key={o.symbol} value={o.symbol} className="bg-bg-card text-text-primary">
                  {o.symbol} — {o.name}
                </option>
              ))}
            </select>
            <ChevronDown className="w-3 h-3 text-text-tertiary absolute right-0 top-1/2 -translate-y-1/2 pointer-events-none" />
          </div>
        </div>
        <div className="flex items-center gap-1">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf.interval}
              onClick={() => onChange({ ...pane, interval: tf.interval })}
              className={`px-2 py-1 rounded-chip text-[10px] font-mono transition-colors ${
                pane.interval === tf.interval
                  ? "bg-bg-elevated text-text-primary ring-1 ring-border"
                  : "text-text-tertiary hover:text-text-secondary"
              }`}
            >
              {tf.label}
            </button>
          ))}
        </div>
      </div>
      <TradingViewChart symbol={pane.symbol} height={height} interval={pane.interval} />
      {meta && <span className="sr-only">{meta.name}</span>}
    </Card>
  );
}

/**
 * Multi-instrument chart workspace — pick 1-4 panes and assign any tracked
 * contract + timeframe to each independently (e.g. NQ and ES side by side).
 * This is the "pull up multiple charts at once" layout traders expect from
 * Tradovate/TradingView-style terminals.
 */
export function MultiChartGrid({ contracts, defaultSymbol, baseHeight = 480 }: MultiChartGridProps) {
  const [paneCount, setPaneCount] = useState<PaneCount>(1);
  const [panes, setPanes] = useState<PaneState[]>(() => {
    const fallbacks = contracts.map((c) => c.symbol).filter((s) => s !== defaultSymbol);
    return [defaultSymbol, ...fallbacks].slice(0, 4).map((symbol) => ({ symbol, interval: "60" }));
  });

  const updatePane = (index: number, next: PaneState) => {
    setPanes((prev) => prev.map((p, i) => (i === index ? next : p)));
  };

  const activePanes = panes.slice(0, paneCount);
  // 3-pane layout: one tall chart on the left, two stacked on the right.
  const gridClass =
    paneCount === 1
      ? "grid-cols-1"
      : paneCount === 2
      ? "grid-cols-1 md:grid-cols-2"
      : paneCount === 3
      ? "grid-cols-1 md:grid-cols-2"
      : "grid-cols-1 md:grid-cols-2";
  const height = paneCount === 1 ? baseHeight : Math.round(baseHeight * 0.62);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <span className="text-xs font-mono text-text-tertiary uppercase tracking-wider">Chart Layout</span>
        <div className="flex items-center gap-1.5">
          {([1, 2, 3, 4] as PaneCount[]).map((n) => (
            <button
              key={n}
              onClick={() => setPaneCount(n)}
              title={`${n} chart${n > 1 ? "s" : ""}`}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-chip border transition-colors ${
                paneCount === n
                  ? "border-cyan-400/50 bg-cyan-400/10 text-text-primary"
                  : "border-border text-text-tertiary hover:text-text-secondary hover:border-border-hover"
              }`}
            >
              <LayoutGlyph count={n} active={paneCount === n} />
              <span className="text-[11px] font-mono">{n}</span>
            </button>
          ))}
        </div>
      </div>

      <div className={`grid ${gridClass} gap-3`}>
        {activePanes.map((pane, i) => (
          <div
            key={i}
            className={paneCount === 3 && i === 0 ? "md:row-span-2" : undefined}
          >
            <ChartPane
              pane={pane}
              options={contracts}
              height={paneCount === 3 && i === 0 ? baseHeight : height}
              onChange={(next) => updatePane(i, next)}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
