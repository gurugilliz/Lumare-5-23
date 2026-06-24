"use client";

import { useEffect, useState } from "react";
import { Card } from "@/components/ui/Card";
import { API_BASE, formatNumber } from "@/lib/api";
import { getAuthHeaders } from "@/lib/auth";
import { ArrowUpRight, ArrowDownRight, Zap } from "lucide-react";

export interface QuickFill {
  side: "long" | "short";
  price: number;
}

interface FuturesOrderTicketProps {
  symbol: string;
  contractName: string;
  lastPrice: number;
  tickSize: number;
  tickValue: number;
  decimals: number;
  multiplier: number;
  initialMargin: number;
  prefill: QuickFill | null;
  onClearPrefill: () => void;
  onFilled: () => void;
}

type OrderKind = "market" | "limit";

/**
 * Futures order ticket — paper execution only (LUMARE_ALLOW_LIVE=0). Computes
 * notional, margin, and dollar-risk using the contract's real point value
 * (multiplier) so P&L math is correct for futures, not just equities.
 */
export function FuturesOrderTicket({
  symbol,
  contractName,
  lastPrice,
  tickSize,
  tickValue,
  decimals,
  multiplier,
  initialMargin,
  prefill,
  onClearPrefill,
  onFilled,
}: FuturesOrderTicketProps) {
  const [kind, setKind] = useState<OrderKind>("market");
  const [side, setSide] = useState<"long" | "short">("long");
  const [contracts, setContracts] = useState("1");
  const [limitPrice, setLimitPrice] = useState("");
  const [stopTicks, setStopTicks] = useState("8");
  const [targetTicks, setTargetTicks] = useState("16");
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; msg: string } | null>(null);

  // A DOM click pre-fills a one-click limit order
  useEffect(() => {
    if (prefill) {
      setKind("limit");
      setSide(prefill.side);
      // Plain decimal string — type="number" inputs (and parseFloat downstream)
      // reject/truncate the comma-grouped output of formatNumber().
      setLimitPrice(prefill.price.toFixed(decimals));
      setFeedback(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill]);

  const qty = Math.max(1, Math.floor(parseFloat(contracts) || 1));
  const entryPrice = kind === "market" ? lastPrice : parseFloat(limitPrice) || lastPrice;
  const stopDistance = (parseFloat(stopTicks) || 0) * tickSize;
  const targetDistance = (parseFloat(targetTicks) || 0) * tickSize;
  const stopPrice = side === "long" ? entryPrice - stopDistance : entryPrice + stopDistance;
  const targetPrice = side === "long" ? entryPrice + targetDistance : entryPrice - targetDistance;

  const notional = entryPrice * multiplier * qty;
  const marginRequired = initialMargin * qty;
  const riskDollars = stopDistance * multiplier * qty;
  const rewardDollars = targetDistance * multiplier * qty;
  const rrRatio = riskDollars > 0 ? rewardDollars / riskDollars : 0;

  const submit = async () => {
    setSubmitting(true);
    setFeedback(null);
    try {
      const body: Record<string, unknown> = {
        symbol,
        side,
        quantity: qty,
        entry_price: entryPrice,
        multiplier,
      };
      if (parseFloat(stopTicks) > 0) body.stop_loss = parseFloat(stopPrice.toFixed(decimals));
      if (parseFloat(targetTicks) > 0) body.take_profit = parseFloat(targetPrice.toFixed(decimals));

      const res = await fetch(`${API_BASE}/api/paper/order`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.detail || `Order failed (${res.status})`);
      }
      setFeedback({
        type: "success",
        msg: `${side === "long" ? "LONG" : "SHORT"} ${qty} ${symbol} @ ${formatNumber(entryPrice, decimals)} — paper fill`,
      });
      onClearPrefill();
      onFilled();
    } catch (e: unknown) {
      setFeedback({ type: "error", msg: e instanceof Error ? e.message : "Order failed" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card padding="none">
      <div className="px-5 py-4 border-b border-border flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Zap className="w-4 h-4 text-text-secondary" />
          <span className="text-sm font-heading text-text-primary">Order Ticket</span>
        </div>
        <span className="text-xs text-text-tertiary font-mono">{symbol} · {contractName}</span>
      </div>

      <div className="p-5 space-y-4">
        {/* Side toggle */}
        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={() => setSide("long")}
            className={`flex items-center justify-center gap-1.5 py-2 rounded-button text-sm font-heading transition-colors ${
              side === "long" ? "bg-profit/15 text-profit ring-1 ring-profit/40" : "bg-bg-elevated text-text-secondary hover:text-text-primary"
            }`}
          >
            <ArrowUpRight className="w-4 h-4" /> Long
          </button>
          <button
            onClick={() => setSide("short")}
            className={`flex items-center justify-center gap-1.5 py-2 rounded-button text-sm font-heading transition-colors ${
              side === "short" ? "bg-loss/15 text-loss ring-1 ring-loss/40" : "bg-bg-elevated text-text-secondary hover:text-text-primary"
            }`}
          >
            <ArrowDownRight className="w-4 h-4" /> Short
          </button>
        </div>

        {/* Order type */}
        <div className="flex items-center gap-2 text-xs">
          {(["market", "limit"] as const).map((k) => (
            <button
              key={k}
              onClick={() => setKind(k)}
              className={`px-3 py-1 rounded-chip uppercase tracking-wider transition-colors ${
                kind === k ? "bg-bg-elevated text-text-primary ring-1 ring-border" : "text-text-tertiary hover:text-text-secondary"
              }`}
            >
              {k}
            </button>
          ))}
        </div>

        {/* Inputs */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-[10px] text-text-tertiary uppercase tracking-wider">Contracts</label>
            <input
              type="number"
              min={1}
              step={1}
              value={contracts}
              onChange={(e) => setContracts(e.target.value)}
              className="mt-1 w-full bg-bg-elevated border border-border rounded-button px-2.5 py-1.5 text-sm font-mono text-text-primary focus:outline-none focus:ring-1 focus:ring-text-secondary"
            />
          </div>
          <div>
            <label className="text-[10px] text-text-tertiary uppercase tracking-wider">
              {kind === "market" ? "Market Price" : "Limit Price"}
            </label>
            {kind === "market" ? (
              // Read-only readout — avoids binding a controlled input to a
              // continuously-drifting simulated price (causes SSR/hydration
              // text mismatches on a value that updates every render).
              <div className="mt-1 w-full bg-bg-elevated border border-border rounded-button px-2.5 py-1.5 text-sm font-mono text-text-tertiary">
                {formatNumber(lastPrice, decimals)} <span className="text-[10px]">(live)</span>
              </div>
            ) : (
              <input
                type="number"
                step={tickSize}
                value={limitPrice}
                onChange={(e) => setLimitPrice(e.target.value)}
                placeholder={lastPrice.toFixed(decimals)}
                className="mt-1 w-full bg-bg-elevated border border-border rounded-button px-2.5 py-1.5 text-sm font-mono text-text-primary focus:outline-none focus:ring-1 focus:ring-text-secondary"
              />
            )}
          </div>
          <div>
            <label className="text-[10px] text-text-tertiary uppercase tracking-wider">Stop (ticks)</label>
            <input
              type="number"
              min={0}
              value={stopTicks}
              onChange={(e) => setStopTicks(e.target.value)}
              className="mt-1 w-full bg-bg-elevated border border-border rounded-button px-2.5 py-1.5 text-sm font-mono text-text-primary focus:outline-none focus:ring-1 focus:ring-text-secondary"
            />
            <div className="text-[10px] text-text-tertiary font-mono mt-1">{formatNumber(stopPrice, decimals)}</div>
          </div>
          <div>
            <label className="text-[10px] text-text-tertiary uppercase tracking-wider">Target (ticks)</label>
            <input
              type="number"
              min={0}
              value={targetTicks}
              onChange={(e) => setTargetTicks(e.target.value)}
              className="mt-1 w-full bg-bg-elevated border border-border rounded-button px-2.5 py-1.5 text-sm font-mono text-text-primary focus:outline-none focus:ring-1 focus:ring-text-secondary"
            />
            <div className="text-[10px] text-text-tertiary font-mono mt-1">{formatNumber(targetPrice, decimals)}</div>
          </div>
        </div>

        {/* Computed risk readout */}
        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs border-t border-border pt-3">
          <div className="flex justify-between"><span className="text-text-tertiary">Notional</span><span className="font-mono text-text-secondary">${formatNumber(notional, 0)}</span></div>
          <div className="flex justify-between"><span className="text-text-tertiary">Est. margin</span><span className="font-mono text-text-secondary">${formatNumber(marginRequired, 0)}</span></div>
          <div className="flex justify-between"><span className="text-text-tertiary">$ at risk</span><span className="font-mono text-loss">${formatNumber(riskDollars, 0)}</span></div>
          <div className="flex justify-between"><span className="text-text-tertiary">$ at target</span><span className="font-mono text-profit">${formatNumber(rewardDollars, 0)}</span></div>
          <div className="flex justify-between col-span-2"><span className="text-text-tertiary">R:R</span><span className="font-mono text-text-primary">{rrRatio > 0 ? `${rrRatio.toFixed(2)} : 1` : "—"}</span></div>
          <div className="flex justify-between col-span-2"><span className="text-text-tertiary">Tick value</span><span className="font-mono text-text-secondary">${formatNumber(tickValue, 2)} / tick · ${formatNumber(multiplier, 0)} / pt</span></div>
        </div>

        <button
          onClick={submit}
          disabled={submitting}
          className={`w-full py-2.5 rounded-button text-sm font-heading transition-colors disabled:opacity-50 ${
            side === "long" ? "bg-profit/15 text-profit hover:bg-profit/25 ring-1 ring-profit/40" : "bg-loss/15 text-loss hover:bg-loss/25 ring-1 ring-loss/40"
          }`}
        >
          {submitting ? "Submitting…" : `${side === "long" ? "Buy" : "Sell"} ${qty} ${symbol} (paper)`}
        </button>

        {feedback && (
          <div className={`text-xs px-3 py-2 rounded-button ${feedback.type === "success" ? "bg-profit/10 text-profit" : "bg-loss/10 text-loss"}`}>
            {feedback.msg}
          </div>
        )}

        <p className="text-[10px] text-text-tertiary leading-relaxed">
          Paper execution only — routed to LUMARE&apos;s simulated fill engine, not a live exchange (
          <code>LUMARE_ALLOW_LIVE=0</code>). Margin shown is an illustrative retail-SPAN estimate; verify
          current requirements with your broker before sizing real positions.
        </p>
      </div>
    </Card>
  );
}
