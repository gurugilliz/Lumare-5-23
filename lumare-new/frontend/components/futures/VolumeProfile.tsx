"use client";

import { Card } from "@/components/ui/Card";
import { BarChart2 } from "lucide-react";

interface VolumeProfileProps {
  symbol: string;
  high: number;
  low: number;
  vpoc: number;
  vah: number;
  val: number;
  lastPrice: number;
  decimals: number;
  rows?: number;
}

function fmt(n: number, decimals: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/**
 * Horizontal volume-by-price histogram. Shape is derived deterministically
 * from the session's high/low/VPOC (a smooth curve peaking at VPOC, widened
 * across the value area) — there is no tick-level trade-print feed wired up,
 * so this renders the *computed* session levels visually rather than
 * fabricating a synthetic trade tape. Labelled illustrative in the footer.
 */
export function VolumeProfile({ symbol, high, low, vpoc, vah, val, lastPrice, decimals, rows = 24 }: VolumeProfileProps) {
  const range = Math.max(high - low, 1e-9);
  const valueAreaWidth = Math.max(vah - val, range * 0.2);

  const buckets = Array.from({ length: rows }, (_, i) => {
    const price = high - (i / (rows - 1)) * range;
    // Smooth bell shape centered on VPOC; widened plateau across the value area
    const distFromPoc = Math.abs(price - vpoc);
    const sigma = valueAreaWidth / 2.2;
    const weight = Math.exp(-(distFromPoc * distFromPoc) / (2 * sigma * sigma));
    const inValueArea = price <= vah && price >= val;
    return { price, weight, inValueArea };
  });

  const maxWeight = Math.max(...buckets.map((b) => b.weight), 1e-9);

  // Pick the single bucket closest to VPOC — avoids two adjacent rows both
  // qualifying as "the" point of control when bucket spacing is fine-grained.
  let pocIndex = 0;
  let pocDist = Infinity;
  buckets.forEach((b, i) => {
    const dist = Math.abs(b.price - vpoc);
    if (dist < pocDist) {
      pocDist = dist;
      pocIndex = i;
    }
  });

  return (
    <Card padding="none">
      <div className="px-5 py-4 border-b border-border flex items-center justify-between">
        <div className="flex items-center gap-2">
          <BarChart2 className="w-4 h-4 text-text-secondary" />
          <span className="text-sm font-heading text-text-primary">Volume Profile</span>
        </div>
        <span className="text-xs text-text-tertiary font-mono">{symbol} · session</span>
      </div>

      <div className="px-5 py-4">
        <div className="space-y-[3px]">
          {buckets.map((b, i) => {
            const widthPct = Math.max((b.weight / maxWeight) * 100, 3);
            const isPoc = i === pocIndex;
            const nearLast = Math.abs(b.price - lastPrice) < range / rows;
            return (
              <div key={i} className="flex items-center gap-2 group">
                <span className="w-16 text-[10px] font-mono text-text-tertiary text-right tabular-nums">
                  {fmt(b.price, decimals)}
                </span>
                <div className="flex-1 h-3 bg-bg-elevated rounded-sm overflow-hidden relative">
                  <div
                    className={`h-full rounded-sm transition-all ${
                      isPoc ? "bg-text-primary" : b.inValueArea ? "bg-text-secondary/50" : "bg-text-tertiary/25"
                    }`}
                    style={{ width: `${widthPct}%` }}
                  />
                  {nearLast && (
                    <div className="absolute inset-y-0 left-0 right-0 border-y border-text-primary/40 pointer-events-none" />
                  )}
                </div>
                {isPoc && <span className="text-[9px] font-mono text-text-primary">VPOC</span>}
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-4 mt-4 text-[10px] text-text-tertiary">
          <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-text-primary inline-block" /> Point of Control</span>
          <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-text-secondary/50 inline-block" /> Value Area (≈70%)</span>
          <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-text-tertiary/25 inline-block" /> Outside VA</span>
        </div>
      </div>

      <div className="px-5 py-2.5 text-[10px] text-text-tertiary border-t border-border">
        Shape is computed from session VPOC / value-area levels (smoothed distribution) — illustrative until a tick-level
        trade-print feed is wired in. Not a live order-flow read.
      </div>
    </Card>
  );
}
