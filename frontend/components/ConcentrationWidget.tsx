"use client";

import { useMemo } from "react";
import Link from "next/link";
import { usePriceStream } from "@/hooks/usePriceStream";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { FreshnessBadge } from "@/components/FreshnessBadge";
import {
  calculateConcentration,
  FALLBACK_PRICES,
  DEFAULT_POS,
  DEFAULT_CATS,
  DEFAULT_ENTRIES,
  DEFAULT_CAP,
  tColor,
  fmt$,
  fmtPct,
  fmtBeta,
  type Category,
  type EntryData,
} from "@/lib/concentration";

export function ConcentrationWidget() {
  const { priceMap, connected } = usePriceStream();

  const [positions] = useLocalStorage<Record<string, number>>("lumare:concentration:positions", DEFAULT_POS);
  const [categories] = useLocalStorage<Category[]>("lumare:concentration:categories", DEFAULT_CATS);
  const [entries] = useLocalStorage<Record<string, EntryData>>("lumare:concentration:entries", DEFAULT_ENTRIES);
  const [coreCapital] = useLocalStorage<number>("lumare:concentration:capital", DEFAULT_CAP);

  const allTickers = useMemo(() => [...new Set(categories.flatMap(c => c.tickers))], [categories]);

  const prices = useMemo(() => {
    const result: Record<string, number> = { ...FALLBACK_PRICES };
    priceMap.forEach((data, symbol) => { result[symbol] = data.price; });
    return result;
  }, [priceMap]);

  // Depth #4 — derive the STALEST freshness across the tickers this widget
  // actually cares about. The widget's numbers are only as fresh as the
  // oldest price feeding them, so we show that lower bound, not the best
  // case. Mock sources dominate (always shown) so degraded feeds are never
  // hidden behind a fresher real feed.
  const freshness = useMemo(() => {
    let oldest: string | undefined;
    let oldestMs = Infinity;
    let degraded: string | undefined;
    for (const ticker of allTickers) {
      const p = priceMap.get(ticker);
      if (!p) continue;
      if (p.source && ["mock", "stub"].includes(p.source.toLowerCase())) {
        degraded = p.source;
      }
      if (p.fetched_at) {
        const t = Date.parse(p.fetched_at);
        if (!Number.isNaN(t) && t < oldestMs) {
          oldestMs = t;
          oldest = p.fetched_at;
        }
      }
    }
    return {
      fetchedAt: oldest ?? null,
      source: degraded ?? "live",
    };
  }, [priceMap, allTickers]);

  const calc = useMemo(
    () => calculateConcentration(positions, entries, prices, allTickers, coreCapital, 15),
    [positions, entries, prices, allTickers, coreCapital]
  );

  const top3 = allTickers
    .map(t => ({ ticker: t, pct: positions[t] || 0 }))
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 3);

  const riskStatus = calc.totalMag7 > 60 ? "risk" : calc.totalMag7 > 50 ? "watch" : "ok";
  const riskLabel = { ok: "Healthy", watch: "Watch", risk: "Elevated" }[riskStatus];
  const riskColor = { ok: "#22c55e", watch: "#f59e0b", risk: "#e05252" }[riskStatus];

  return (
    <div className="bg-bg-card border border-border rounded-card p-5">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <h3 className="font-heading text-sm font-semibold text-text-primary">
            Concentration
          </h3>
          {connected && (
            <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-profit/10 text-profit font-bold">
              LIVE
            </span>
          )}
          <FreshnessBadge
            fetchedAt={freshness.fetchedAt}
            source={freshness.source}
            kind="intraday_price"
          />
        </div>
        <Link
          href="/concentration"
          className="text-xs text-blue-500 hover:text-blue-400 transition-colors"
        >
          Full Map {"\u2192"}
        </Link>
      </div>

      {/* Key metrics row */}
      <div className="grid grid-cols-4 gap-3 mb-4">
        <div>
          <p className="text-text-tertiary text-[9px] uppercase tracking-wider mb-1">Mag 7</p>
          <p className={`font-mono text-lg font-bold ${
            calc.totalMag7 > 60 ? "text-loss" : calc.totalMag7 > 50 ? "text-yellow-500" : "text-profit"
          }`}>
            {calc.totalMag7.toFixed(1)}%
          </p>
        </div>
        <div>
          <p className="text-text-tertiary text-[9px] uppercase tracking-wider mb-1">Beta</p>
          <p className={`font-mono text-lg font-bold ${
            calc.portBeta > 2 ? "text-loss" : calc.portBeta > 1.5 ? "text-yellow-500" : "text-text-primary"
          }`}>
            {fmtBeta(calc.portBeta)}
          </p>
        </div>
        <div>
          <p className="text-text-tertiary text-[9px] uppercase tracking-wider mb-1">P&L</p>
          <p className={`font-mono text-lg font-bold ${
            calc.totalPnL >= 0 ? "text-profit" : "text-loss"
          }`}>
            {calc.totalPnL >= 0 ? "+" : ""}{fmt$(calc.totalPnL)}
          </p>
        </div>
        <div>
          <p className="text-text-tertiary text-[9px] uppercase tracking-wider mb-1">Status</p>
          <span className="inline-block text-[10px] font-bold px-2 py-0.5 rounded-full mt-1" style={{
            background: riskColor + "18",
            color: riskColor,
          }}>
            {riskLabel}
          </span>
        </div>
      </div>

      {/* Top 3 positions */}
      <div className="space-y-2">
        {top3.map(({ ticker, pct }) => (
          <div key={ticker} className="flex items-center gap-2">
            <div className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: tColor(ticker) }} />
            <span className="font-mono text-xs font-bold w-12" style={{ color: tColor(ticker) }}>
              {ticker}
            </span>
            <div className="flex-1 h-1 bg-bg-elevated rounded-full overflow-hidden">
              <div
                className="h-full rounded-full"
                style={{ width: `${pct}%`, background: tColor(ticker) }}
              />
            </div>
            <span className="font-mono text-xs text-text-secondary w-8 text-right">{pct}%</span>
          </div>
        ))}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between mt-4 pt-3 border-t border-border">
        <span className="text-[10px] text-text-tertiary">
          {calc.deployed}% deployed {"\u00B7"} {fmt$(coreCapital)} capital
        </span>
        <span className="text-[10px] text-text-tertiary">
          {allTickers.length} positions
        </span>
      </div>
    </div>
  );
}
