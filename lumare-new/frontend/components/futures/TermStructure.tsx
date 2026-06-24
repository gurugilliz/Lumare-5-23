"use client";

import { Card } from "@/components/ui/Card";
import { GitBranch } from "lucide-react";
import { getContractCalendar } from "@/lib/futuresSpecs";

interface TermStructureProps {
  symbol: string;
  contractName: string;
  lastPrice: number;
  decimals: number;
  months?: number;
}

function fmt(n: number, decimals: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/**
 * Term structure / curve view across the front N contract months.
 *
 * What's REAL here: the contract calendar (codes, expiration dates, days to
 * expiry) is computed directly from CME's published cycle rules — see
 * getContractCalendar(). The front-month price is the same simulated quote
 * shown everywhere else on this page.
 *
 * What's NOT shown: forward prices for the back months. A real contango /
 * backwardation curve requires a live futures-chain feed (separate quotes per
 * expiration) that this platform doesn't have. Deriving "illustrative" back-
 * month prices from the front-month quote plus an assumed cost-of-carry slope
 * would render numbers that *look* like a real curve — exactly the fabricated-
 * data trap CLAUDE.md #1 forbids ("Empty state > fake state"). So those cells
 * are shown as an honest empty state instead of invented figures.
 */
export function TermStructure({ symbol, contractName, lastPrice, decimals, months = 6 }: TermStructureProps) {
  const calendar = getContractCalendar(symbol, months);
  if (calendar.length === 0) return null;

  const maxDte = Math.max(...calendar.map((c) => c.daysToExpiration), 1);

  return (
    <Card padding="none">
      <div className="px-5 py-4 border-b border-border flex items-center justify-between">
        <div className="flex items-center gap-2">
          <GitBranch className="w-4 h-4 text-text-secondary" />
          <span className="text-sm font-heading text-text-primary">Term Structure</span>
        </div>
        <span className="text-xs text-text-tertiary font-mono">{symbol} · front {calendar.length} months</span>
      </div>

      <div className="p-5">
        {/* Curve axis: front-month price is real (simulated quote); back
            months are an honest empty state — no live chain feed exists. */}
        <div className="relative h-32 mb-1">
          <div className="absolute left-0 right-0 bottom-8 h-px bg-border" />
          <div className="absolute inset-0 flex items-end justify-between px-2">
            {calendar.map((c) => {
              const heightPct = 8 + (c.daysToExpiration / maxDte) * 28; // purely positional spacing, not a price axis
              return (
                <div key={c.code} className="flex-1 flex flex-col items-center justify-end h-full gap-2">
                  {c.isFrontMonth ? (
                    <>
                      <span className="text-xs font-mono text-text-primary">{fmt(lastPrice, decimals)}</span>
                      <div
                        className="w-2.5 h-2.5 rounded-full bg-text-primary ring-4 ring-text-primary/15"
                        style={{ marginBottom: `${heightPct}px` }}
                      />
                    </>
                  ) : (
                    <>
                      <span className="text-xs font-mono text-text-tertiary">—</span>
                      <div className="w-2 h-2 rounded-full border border-dashed border-text-tertiary/40" style={{ marginBottom: `${heightPct}px` }} />
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Calendar row — this part is real, computed reference data */}
        <div className="grid gap-2 pt-3 border-t border-border" style={{ gridTemplateColumns: `repeat(${calendar.length}, minmax(0, 1fr))` }}>
          {calendar.map((c) => (
            <div key={c.code} className="text-center">
              <div className={`text-xs font-mono ${c.isFrontMonth ? "text-text-primary" : "text-text-secondary"}`}>{c.code}</div>
              <div className="text-[10px] text-text-tertiary mt-0.5">{c.label}</div>
              <div className="text-[10px] text-text-tertiary font-mono mt-0.5">{c.daysToExpiration}d</div>
              {c.isFrontMonth && (
                <span className="inline-block mt-1 text-[9px] font-mono px-1.5 py-0.5 rounded-chip bg-bg-elevated text-text-secondary">FRONT</span>
              )}
            </div>
          ))}
        </div>

        <div className="flex items-center gap-4 mt-4 text-[10px] text-text-tertiary">
          <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-text-primary inline-block" /> Live quote (front month)</span>
          <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full border border-dashed border-text-tertiary/40 inline-block" /> No forward quote available</span>
        </div>
      </div>

      <div className="px-5 py-2.5 text-[10px] text-text-tertiary border-t border-border leading-relaxed">
        Contract calendar (codes, expirations, days-to-expiry) is computed directly from {contractName}&apos;s CME cycle rules —
        real reference data. Forward prices for the {calendar.length - 1} back-month expirations require a live futures-chain
        feed (per-expiration quotes), which isn&apos;t connected yet — shown honestly as unavailable rather than estimated,
        so no contango/backwardation read is implied without real data behind it.
      </div>
    </Card>
  );
}
