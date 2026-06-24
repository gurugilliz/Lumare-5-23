"use client";

import { Card } from "@/components/ui/Card";
import { FileText, Clock3 } from "lucide-react";
import { FUTURES_SPECS, getContractCycleInfo } from "@/lib/futuresSpecs";

interface FuturesContractSpecsProps {
  symbol: string;
  exchange: string;
  tickSize: number;
  tickValue: number;
  decimals: number;
}

export function FuturesContractSpecs({ symbol, exchange, tickSize, tickValue, decimals }: FuturesContractSpecsProps) {
  const spec = FUTURES_SPECS[symbol];
  const cycle = getContractCycleInfo(symbol);
  if (!spec || !cycle) return null;

  const rollSoon = cycle.daysToRoll <= 5;

  return (
    <Card padding="none">
      <div className="px-5 py-4 border-b border-border flex items-center gap-2">
        <FileText className="w-4 h-4 text-text-secondary" />
        <span className="text-sm font-heading text-text-primary">Contract Specs</span>
      </div>

      <div className="divide-y divide-border/50">
        <Row label="Exchange" value={exchange} />
        <Row label="Contract unit" value={spec.contractUnit} />
        <Row label="Point value" value={`$${spec.multiplier.toLocaleString()} / pt`} />
        <Row label="Tick size / value" value={`${tickSize} = $${tickValue.toFixed(2)}`} />
        <Row label="Settlement" value={spec.settlement} />
        <Row label="Trading hours (ET)" value={spec.tradingHours} small />

        <div className="px-5 py-2.5 flex items-center justify-between">
          <span className="text-xs text-text-secondary">Front month</span>
          <span className="text-xs font-mono text-text-primary">{cycle.frontMonthCode} · {cycle.frontMonthLabel}</span>
        </div>

        <div className="px-5 py-2.5 flex items-center justify-between">
          <span className="text-xs text-text-secondary flex items-center gap-1.5">
            <Clock3 className="w-3.5 h-3.5" /> Last trading day
          </span>
          <span className="text-xs font-mono text-text-primary">
            {cycle.expirationDate.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}
            <span className="text-text-tertiary"> ({cycle.daysToExpiration}d)</span>
          </span>
        </div>

        <div className="px-5 py-2.5 flex items-center justify-between">
          <span className="text-xs text-text-secondary">Roll window</span>
          <span className={`text-xs font-mono px-2 py-0.5 rounded-chip ${rollSoon ? "bg-loss/10 text-loss" : "bg-bg-elevated text-text-secondary"}`}>
            {cycle.isRollWindow ? "ROLL NOW" : `in ${cycle.daysToRoll}d`}
          </span>
        </div>

        <div className="px-5 py-2.5 flex items-start justify-between gap-3">
          <span className="text-xs text-text-secondary whitespace-nowrap">Initial / maint. margin</span>
          <span className="text-xs font-mono text-text-primary text-right">
            ${spec.initialMargin.toLocaleString()} / ${spec.maintenanceMargin.toLocaleString()}
          </span>
        </div>
      </div>

      <div className="px-5 py-2.5 text-[10px] text-text-tertiary border-t border-border leading-relaxed">
        Expiration cycle is computed from the standard CME calendar (3rd-Friday convention for financials).
        Margin figures are illustrative retail-SPAN estimates — they move daily with volatility and vary by
        broker; verify current requirements before sizing real positions.
      </div>
    </Card>
  );
}

function Row({ label, value, small }: { label: string; value: string; small?: boolean }) {
  return (
    <div className="px-5 py-2.5 flex items-center justify-between gap-3">
      <span className="text-xs text-text-secondary whitespace-nowrap">{label}</span>
      <span className={`font-mono text-text-primary text-right ${small ? "text-[10px]" : "text-xs"}`}>{value}</span>
    </div>
  );
}
