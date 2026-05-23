/**
 * OrderTicket — Paper order modal, pre-filled from a signal.
 *
 * Zero-friction path from signal → filled paper trade. User sees a modal
 * with symbol + side + qty + entry + stop + target already populated from
 * the signal that triggered it. One click submits.
 *
 * LIVE mode is gated behind Phase 4 — this component exposes the switch UI
 * but actual live submission is blocked here and in the backend.
 */
"use client";

import { useState, useEffect, useCallback } from "react";
import {
  X, ArrowUpRight, ArrowDownRight, Loader2, CheckCircle2,
  AlertTriangle, Shield, TrendingUp, TrendingDown,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useToast } from "@/components/Toast";

export interface OrderPrefill {
  symbol: string;
  side: "buy" | "sell";
  entry?: number | null;
  stop?: number | null;
  target?: number | null;
  signal_score?: number | null;
  signal_label?: string | null;
  source?: string;
}

interface OrderTicketProps {
  open: boolean;
  onClose: () => void;
  prefill: OrderPrefill | null;
  onFilled?: (order: any) => void;
}

interface FilledOrder {
  id: string;
  symbol: string;
  side: string;
  qty: number;
  fill_price: number;
  stop: number | null;
  target: number | null;
  notional: number;
  status: string;
  filled_at: string;
}

interface SafetyConfig {
  per_trade_notional_max: number;
  daily_loss_cap: number;
  daily_trade_count_max: number;
  live_enabled: boolean;
  circuit_breaker: boolean;
}

export function OrderTicket({ open, onClose, prefill, onFilled }: OrderTicketProps) {
  const toast = useToast();
  const [qty, setQty] = useState<string>("10");
  const [stop, setStop] = useState<string>("");
  const [target, setTarget] = useState<string>("");
  const [mode, setMode] = useState<"paper" | "live">("paper");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filled, setFilled] = useState<FilledOrder | null>(null);
  const [safety, setSafety] = useState<SafetyConfig | null>(null);
  const [liveConfirmArmed, setLiveConfirmArmed] = useState(false);

  // Fetch safety rails config on open so UI reflects current state
  useEffect(() => {
    if (!open) return;
    apiFetch<{ rails: SafetyConfig }>("/api/orders/safety").then(r => {
      if (r?.rails) setSafety(r.rails);
    });
  }, [open]);

  // Global 'close-modal' event (Esc key via KeyboardShortcuts).
  useEffect(() => {
    if (!open) return;
    const onCloseRequest = () => onClose();
    window.addEventListener("lumare:close-modal", onCloseRequest);
    return () => window.removeEventListener("lumare:close-modal", onCloseRequest);
  }, [open, onClose]);

  // Reset / prefill when the signal changes
  useEffect(() => {
    if (!prefill) return;
    setError(null);
    setFilled(null);
    setLiveConfirmArmed(false);
    setStop(prefill.stop != null ? prefill.stop.toFixed(2) : "");
    setTarget(prefill.target != null ? prefill.target.toFixed(2) : "");
    // Keep user's last qty unless this is a brand-new symbol
  }, [prefill?.symbol, prefill?.side]);

  const close = useCallback(() => {
    setFilled(null);
    setError(null);
    setSubmitting(false);
    onClose();
  }, [onClose]);

  const submit = useCallback(async () => {
    if (!prefill) return;
    if (mode === "live") {
      if (!safety?.live_enabled) {
        setError("Live trading is disabled in safety rails. Set live_enabled=true in config/safety_rails.json to enable (after adding broker API keys).");
        return;
      }
      if (!liveConfirmArmed) {
        setError("Tap Arm Live first — this sends real capital.");
        return;
      }
    }
    const qtyNum = parseFloat(qty);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      setError("Invalid quantity");
      return;
    }

    // Client-side guardrail preview: if notional > cap, warn before sending
    if (safety?.per_trade_notional_max && prefill.entry) {
      const notional = qtyNum * prefill.entry;
      if (notional > safety.per_trade_notional_max) {
        setError(`Order notional $${notional.toFixed(2)} exceeds per-trade cap $${safety.per_trade_notional_max.toFixed(2)}. Reduce qty or raise the cap in safety rails.`);
        return;
      }
    }

    setSubmitting(true);
    setError(null);

    const body = {
      symbol: prefill.symbol,
      side: prefill.side,
      qty: qtyNum,
      entry_price: prefill.entry ?? null,
      stop: stop ? parseFloat(stop) : null,
      target: target ? parseFloat(target) : null,
      order_type: "market",
      source: prefill.source ?? "order_ticket",
      signal_score: prefill.signal_score ?? null,
      signal_label: prefill.signal_label ?? null,
    };

    try {
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000"}/api/orders/paper`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (!res.ok) {
        const detail = await res.text();
        throw new Error(detail.slice(0, 140) || `HTTP ${res.status}`);
      }
      const order = await res.json() as FilledOrder;
      setFilled(order);
      onFilled?.(order);
      toast.success(
        `Paper fill · ${order.side.toUpperCase()} ${order.qty} ${order.symbol}`,
        `@ $${order.fill_price.toFixed(2)} · notional $${order.notional.toLocaleString()} · id ${order.id}`,
      );
    } catch (e: any) {
      setError(e?.message ?? "Order failed");
      toast.error("Order failed", e?.message ?? "Unknown error");
    } finally {
      setSubmitting(false);
    }
  }, [prefill, qty, stop, target, mode, onFilled]);

  if (!open || !prefill) return null;

  const isBuy = prefill.side === "buy";
  const sideColor = isBuy ? "#22c55e" : "#e05252";
  const SideIcon = isBuy ? ArrowUpRight : ArrowDownRight;
  const notional = (parseFloat(qty) || 0) * (prefill.entry ?? 0);

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm"
      onClick={close}
      data-testid="order-ticket-modal"
    >
      <div
        className="bg-[#0f0f0f] rounded-2xl border border-white/[0.08] w-[min(460px,92vw)] max-h-[90vh] overflow-y-auto shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-5 py-4 border-b border-white/[0.06]"
          style={{ backgroundColor: `${sideColor}08` }}
        >
          <div className="flex items-center gap-3">
            <div
              className="w-9 h-9 rounded-lg flex items-center justify-center"
              style={{ backgroundColor: `${sideColor}18`, border: `1px solid ${sideColor}40` }}
            >
              <SideIcon size={18} style={{ color: sideColor }} />
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono">
                Stage {mode === "paper" ? "Paper" : "Live"} Order
              </p>
              <p className="font-heading text-xl font-bold text-white leading-tight">
                {isBuy ? "BUY" : "SELL"}{" "}
                <span style={{ color: sideColor }}>{prefill.symbol}</span>
                {prefill.signal_label && (
                  <span className="ml-2 text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-white/[0.06] text-white/60">
                    {prefill.signal_label}
                  </span>
                )}
              </p>
            </div>
          </div>
          <button
            onClick={close}
            className="p-1 rounded hover:bg-white/[0.06] text-white/40 hover:text-white transition-colors"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Filled success state */}
          {filled ? (
            <div className="space-y-3">
              <div
                className="flex items-center gap-3 p-4 rounded-xl border"
                style={{ backgroundColor: `${sideColor}10`, borderColor: `${sideColor}40` }}
              >
                <CheckCircle2 size={20} style={{ color: sideColor }} />
                <div className="flex-1">
                  <p className="font-heading text-sm font-semibold text-white">
                    Paper fill confirmed
                  </p>
                  <p className="text-[11px] font-mono text-white/60">
                    {filled.side.toUpperCase()} {filled.qty} {filled.symbol} @ ${filled.fill_price.toFixed(2)}
                    {" · "}notional ${filled.notional.toFixed(2)}
                  </p>
                  <p className="text-[9px] font-mono text-white/40 mt-1">id: {filled.id}</p>
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => { setFilled(null); }}
                  className="flex-1 py-2 rounded-lg text-xs font-mono uppercase tracking-wider bg-white/[0.04] text-white/70 hover:bg-white/[0.08] transition-colors"
                >
                  Place Another
                </button>
                <button
                  onClick={close}
                  className="flex-1 py-2 rounded-lg text-xs font-mono uppercase tracking-wider bg-white/[0.08] text-white hover:bg-white/[0.12] transition-colors"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Mode toggle */}
              <div className="flex gap-1 p-1 bg-bg-card rounded-lg border border-white/[0.06]">
                <button
                  onClick={() => setMode("paper")}
                  className={`flex-1 py-1.5 text-[11px] font-mono uppercase tracking-wider rounded transition-colors ${
                    mode === "paper"
                      ? "bg-[#8b5cf6]/20 text-[#8b5cf6]"
                      : "text-white/40 hover:text-white/70"
                  }`}
                >
                  Paper
                </button>
                <button
                  onClick={() => setMode("live")}
                  className={`flex-1 py-1.5 text-[11px] font-mono uppercase tracking-wider rounded transition-colors flex items-center justify-center gap-1 ${
                    mode === "live"
                      ? "bg-[#e05252]/20 text-[#e05252]"
                      : "text-white/40 hover:text-white/70"
                  }`}
                >
                  <Shield size={10} /> Live (gated)
                </button>
              </div>

              {mode === "live" && !safety?.live_enabled && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-500/5 border border-amber-500/25">
                  <AlertTriangle size={14} className="text-amber-400 mt-0.5 flex-shrink-0" />
                  <div className="text-[11px] text-white/80 leading-relaxed">
                    <p className="font-semibold text-amber-400">Live trading is disabled.</p>
                    <p className="mt-1">
                      1. Add broker keys (<code className="text-[10px] bg-white/5 px-1">ALPACA_API_KEY</code>) to <code className="text-[10px] bg-white/5 px-1">.env</code>
                    </p>
                    <p>
                      2. Set <code className="text-[10px] bg-white/5 px-1">live_enabled=true</code> in <code className="text-[10px] bg-white/5 px-1">config/safety_rails.json</code>
                    </p>
                    <p>Switch to Paper to place this order now.</p>
                  </div>
                </div>
              )}

              {mode === "live" && safety?.live_enabled && (
                <div className="flex flex-col gap-2 p-3 rounded-lg bg-[#e05252]/10 border border-[#e05252]/40">
                  <div className="flex items-center gap-2">
                    <Shield size={14} className="text-[#e05252]" />
                    <p className="text-[11px] text-[#e05252] font-semibold">
                      LIVE MODE — real capital will be used
                    </p>
                  </div>
                  <p className="text-[10px] text-white/70 leading-relaxed">
                    Rails: per-trade cap ${safety.per_trade_notional_max.toLocaleString()},
                    daily loss cap ${Math.abs(safety.daily_loss_cap).toLocaleString()},
                    daily trade cap {safety.daily_trade_count_max}.
                  </p>
                  <button
                    onClick={() => setLiveConfirmArmed(v => !v)}
                    className={`mt-1 py-2 rounded text-[11px] font-mono uppercase tracking-wider transition-colors ${
                      liveConfirmArmed
                        ? "bg-[#e05252]/30 text-[#e05252] border border-[#e05252]"
                        : "bg-white/[0.04] text-white/60 border border-white/[0.1] hover:bg-white/[0.08]"
                    }`}
                  >
                    {liveConfirmArmed ? "✓ Live Armed — click Submit" : "Arm Live (tap to enable submit)"}
                  </button>
                </div>
              )}

              {safety?.circuit_breaker && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-[#e05252]/10 border border-[#e05252]/40">
                  <AlertTriangle size={14} className="text-[#e05252] mt-0.5 flex-shrink-0" />
                  <p className="text-[11px] text-[#e05252] font-semibold">
                    Circuit breaker active — all orders blocked.
                  </p>
                </div>
              )}

              {/* Qty input */}
              <div>
                <label className="text-[10px] uppercase tracking-wider text-white/40 font-mono">
                  Quantity
                </label>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                  className="w-full mt-1 px-3 py-2 bg-white/[0.04] rounded-lg text-sm font-mono text-white outline-none border border-transparent focus:border-[#8b5cf6]/40 transition-colors"
                />
                {notional > 0 && (
                  <p className="text-[10px] font-mono text-white/40 mt-1">
                    notional ≈ ${notional.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                  </p>
                )}
              </div>

              {/* Entry (read-only) */}
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="text-[10px] uppercase tracking-wider text-white/40 font-mono">
                    Entry
                  </label>
                  <div className="mt-1 px-3 py-2 bg-white/[0.02] rounded-lg text-sm font-mono text-white border border-white/[0.04]">
                    {prefill.entry != null ? `$${prefill.entry.toFixed(2)}` : "mkt"}
                  </div>
                </div>
                <div>
                  <label className="text-[10px] uppercase tracking-wider text-[#e05252]/70 font-mono">
                    Stop
                  </label>
                  <input
                    value={stop}
                    onChange={(e) => setStop(e.target.value)}
                    placeholder="—"
                    className="w-full mt-1 px-3 py-2 bg-white/[0.04] rounded-lg text-sm font-mono text-white outline-none border border-transparent focus:border-[#e05252]/40 transition-colors"
                  />
                </div>
                <div>
                  <label className="text-[10px] uppercase tracking-wider text-[#22c55e]/70 font-mono">
                    Target
                  </label>
                  <input
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                    placeholder="—"
                    className="w-full mt-1 px-3 py-2 bg-white/[0.04] rounded-lg text-sm font-mono text-white outline-none border border-transparent focus:border-[#22c55e]/40 transition-colors"
                  />
                </div>
              </div>

              {/* Error */}
              {error && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-[#e05252]/8 border border-[#e05252]/25">
                  <AlertTriangle size={14} className="text-[#e05252] mt-0.5 flex-shrink-0" />
                  <p className="text-[11px] text-white/80">{error}</p>
                </div>
              )}

              {/* Submit */}
              <button
                onClick={submit}
                disabled={
                  submitting
                  || !!safety?.circuit_breaker
                  || (mode === "live" && (!safety?.live_enabled || !liveConfirmArmed))
                }
                className="w-full py-3 rounded-lg text-sm font-mono font-semibold uppercase tracking-wider transition-all disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                style={{
                  backgroundColor: `${sideColor}22`,
                  color: sideColor,
                  border: `1px solid ${sideColor}60`,
                }}
              >
                {submitting ? (
                  <>
                    <Loader2 size={14} className="animate-spin" /> Placing…
                  </>
                ) : safety?.circuit_breaker ? (
                  <>
                    <Shield size={14} /> Circuit breaker — halted
                  </>
                ) : mode === "paper" ? (
                  <>
                    {isBuy ? <TrendingUp size={14} /> : <TrendingDown size={14} />}
                    {isBuy ? "Buy" : "Sell"} {qty} {prefill.symbol} (paper)
                  </>
                ) : !safety?.live_enabled ? (
                  <>
                    <Shield size={14} /> Live disabled (check rails)
                  </>
                ) : !liveConfirmArmed ? (
                  <>
                    <Shield size={14} /> Arm Live to enable
                  </>
                ) : (
                  <>
                    <Shield size={14} /> SEND LIVE: {isBuy ? "Buy" : "Sell"} {qty} {prefill.symbol}
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
