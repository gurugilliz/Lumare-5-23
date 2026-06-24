"use client";

import { Card } from "@/components/ui/Card";
import { Layers } from "lucide-react";

export interface DOMLevel {
  price: number;
  size: number;
  cumulative: number;
}

interface FuturesDOMProps {
  symbol: string;
  lastPrice: number;
  tickSize: number;
  decimals: number;
  bids: DOMLevel[];
  asks: DOMLevel[];
  onQuickOrder: (side: "long" | "short", price: number) => void;
}

function fmt(n: number, decimals: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/**
 * Tradovate-style DOM ladder: price-centered, one click to work a limit order
 * at any visible level. Built on the same simulated book as the depth panel —
 * this is a paper-trading control surface, not a live exchange connection.
 */
export function FuturesDOM({ symbol, lastPrice, tickSize, decimals, bids, asks, onQuickOrder }: FuturesDOMProps) {
  const maxCum = Math.max(bids[bids.length - 1]?.cumulative ?? 1, asks[asks.length - 1]?.cumulative ?? 1);

  // Highest ask at top, lowest bid at bottom — classic ladder orientation
  const askRows = [...asks].reverse();
  const bidRows = bids;

  const Row = ({ level, side }: { level: DOMLevel; side: "ask" | "bid" }) => {
    const barPct = (level.cumulative / maxCum) * 100;
    const isAsk = side === "ask";
    return (
      <div className="relative grid grid-cols-[1fr_auto_auto_auto] items-center gap-1.5 px-3 py-1 text-xs font-mono group">
        <div
          className={`absolute inset-y-0 ${isAsk ? "right-0 bg-loss/8" : "right-0 bg-profit/8"}`}
          style={{ width: `${barPct}%` }}
        />
        <span className="relative z-10 text-text-tertiary text-right">{level.size}</span>
        <span className={`relative z-10 text-right font-heading ${isAsk ? "text-loss" : "text-profit"} px-2`}>
          {fmt(level.price, decimals)}
        </span>
        <button
          onClick={() => onQuickOrder("long", level.price)}
          className="relative z-10 px-2 py-0.5 rounded-chip text-[10px] font-heading bg-profit/10 text-profit opacity-0 group-hover:opacity-100 transition-opacity hover:bg-profit/20"
          title={`Buy 1 ${symbol} @ ${fmt(level.price, decimals)} (paper limit)`}
        >
          BUY
        </button>
        <button
          onClick={() => onQuickOrder("short", level.price)}
          className="relative z-10 px-2 py-0.5 rounded-chip text-[10px] font-heading bg-loss/10 text-loss opacity-0 group-hover:opacity-100 transition-opacity hover:bg-loss/20"
          title={`Sell 1 ${symbol} @ ${fmt(level.price, decimals)} (paper limit)`}
        >
          SELL
        </button>
      </div>
    );
  };

  return (
    <Card padding="none">
      <div className="px-5 py-4 border-b border-border flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Layers className="w-4 h-4 text-text-secondary" />
          <span className="text-sm font-heading text-text-primary">DOM — Depth Ladder</span>
        </div>
        <span className="text-xs text-text-tertiary font-mono">{symbol} · 1 lot · paper</span>
      </div>

      <div className="px-3 py-1.5 border-b border-border grid grid-cols-[1fr_auto_auto_auto] gap-1.5 text-[10px] text-text-tertiary uppercase tracking-wider">
        <span className="text-right">Size</span>
        <span className="text-right px-2">Price</span>
        <span className="text-right">Click</span>
        <span></span>
      </div>

      <div className="divide-y divide-border/30">
        {askRows.map((lvl, i) => (
          <Row key={`ask-${i}`} level={lvl} side="ask" />
        ))}

        <div className="flex items-center justify-center gap-2 px-3 py-1.5 bg-bg-elevated border-y border-border">
          <span className="text-[10px] text-text-tertiary uppercase tracking-wider">Last</span>
          <span className="text-sm font-mono font-heading text-text-primary">{fmt(lastPrice, decimals)}</span>
          <span className="text-[10px] text-text-tertiary font-mono">tick {tickSize}</span>
        </div>

        {bidRows.map((lvl, i) => (
          <Row key={`bid-${i}`} level={lvl} side="bid" />
        ))}
      </div>

      <div className="px-5 py-2.5 text-[10px] text-text-tertiary border-t border-border">
        Hover a row → one-click paper limit order at that price. Simulated book — illustrative depth, not a live exchange feed.
      </div>
    </Card>
  );
}
