"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import {
  Zap, DollarSign, TrendingUp, TrendingDown, Shield,
  RefreshCw, AlertTriangle, CheckCircle, Lock, Unlock,
  Plus, X, ChevronDown, Activity, BarChart3, Clock,
  ExternalLink,
} from "lucide-react";

// ─── Types ────────────────────────────────────────────────

interface BrokerAccount {
  account_id: string; status: string;
  buying_power: number; cash: number;
  portfolio_value: number; equity: number;
  last_equity: number; daytrade_count: number;
  pattern_day_trader: boolean; currency: string;
}

interface BrokerStatus {
  mode: "live" | "paper" | "disconnected";
  live_allowed: boolean; has_credentials: boolean;
  broker: string; api_url: string; is_paper: boolean;
  account: BrokerAccount | null; armed: boolean;
}

interface Position {
  symbol: string; qty: number; side: string;
  avg_entry_price: number; current_price: number;
  unrealized_pl: number; unrealized_plpc: number;
  market_value: number; cost_basis: number; change_today: number;
}

interface Order {
  id: string; symbol: string; qty: string; side: string;
  type: string; status: string; filled_qty: string;
  filled_avg_price: string; limit_price: string;
  submitted_at: string; filled_at: string;
}

// ─── Order Entry Form ─────────────────────────────────────

function OrderForm({ armed, onSubmit }: { armed: boolean; onSubmit: (o: object) => void }) {
  const [sym, setSym] = useState("");
  const [qty, setQty] = useState("1");
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [type, setType] = useState<"market" | "limit">("market");
  const [limitPrice, setLimitPrice] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    if (!sym || !qty || !confirmed) return;
    setSubmitting(true);
    await onSubmit({ symbol: sym.toUpperCase(), qty: parseFloat(qty), side, type, limit_price: limitPrice || null, confirm: true });
    setSym(""); setQty("1"); setLimitPrice(""); setConfirmed(false);
    setSubmitting(false);
  };

  return (
    <div className="rounded-2xl p-5 border border-[#1a1a1a] bg-[#0a0a0a] space-y-4">
      <h3 className="font-semibold text-white flex items-center gap-2">
        <Zap size={14} className="text-green-400" /> Place Order
        {!armed && <span className="text-[9px] font-mono px-2 py-0.5 rounded bg-amber-500/20 text-amber-400 ml-auto">PAPER MODE</span>}
      </h3>

      <div className="grid grid-cols-2 gap-2">
        <button onClick={() => setSide("buy")}
          className={`py-2.5 rounded-xl text-sm font-bold transition-all ${side === "buy" ? "bg-green-500/20 text-green-400 border border-green-500/30" : "border border-[#1a1a1a] text-gray-600"}`}>
          BUY
        </button>
        <button onClick={() => setSide("sell")}
          className={`py-2.5 rounded-xl text-sm font-bold transition-all ${side === "sell" ? "bg-red-500/20 text-red-400 border border-red-500/30" : "border border-[#1a1a1a] text-gray-600"}`}>
          SELL
        </button>
      </div>

      <input value={sym} onChange={e => setSym(e.target.value.toUpperCase())} placeholder="Symbol (e.g. AAPL)"
        className="w-full px-3 py-2.5 rounded-xl text-sm font-mono text-white border border-[#2a2a2a] bg-[#111] focus:outline-none focus:border-blue-500/50" />

      <div className="flex gap-2">
        <div className="flex-1">
          <label className="text-[9px] text-gray-600 font-mono uppercase mb-1 block">Shares</label>
          <input type="number" value={qty} onChange={e => setQty(e.target.value)} min="0.001" step="1"
            className="w-full px-3 py-2.5 rounded-xl text-sm font-mono text-white border border-[#2a2a2a] bg-[#111] focus:outline-none focus:border-blue-500/50" />
        </div>
        <div>
          <label className="text-[9px] text-gray-600 font-mono uppercase mb-1 block">Type</label>
          <select value={type} onChange={e => setType(e.target.value as "market" | "limit")}
            className="px-3 py-2.5 rounded-xl text-sm text-white border border-[#2a2a2a] bg-[#111] focus:outline-none">
            <option value="market">Market</option>
            <option value="limit">Limit</option>
          </select>
        </div>
      </div>

      {type === "limit" && (
        <input type="number" value={limitPrice} onChange={e => setLimitPrice(e.target.value)} placeholder="Limit price"
          className="w-full px-3 py-2.5 rounded-xl text-sm font-mono text-white border border-[#2a2a2a] bg-[#111] focus:outline-none focus:border-blue-500/50" />
      )}

      <label className="flex items-center gap-2 cursor-pointer">
        <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} className="w-3.5 h-3.5" />
        <span className="text-xs text-gray-400">
          {armed ? "I confirm this is a REAL MONEY order" : "I confirm this paper order"}
        </span>
      </label>

      <button
        onClick={handleSubmit}
        disabled={!sym || !qty || !confirmed || submitting}
        className={`w-full py-3 rounded-xl text-sm font-bold transition-all disabled:opacity-40 ${
          side === "buy"
            ? "bg-green-500/20 text-green-400 border border-green-500/30 hover:bg-green-500/30"
            : "bg-red-500/20 text-red-400 border border-red-500/30 hover:bg-red-500/30"
        }`}
      >
        {submitting ? "Placing..." : `${side.toUpperCase()} ${qty} ${sym || "—"} ${type.toUpperCase()}`}
      </button>

      {armed && (
        <p className="text-[9px] text-amber-400/70 text-center">
          ⚠️ Live trading active — this order uses real money
        </p>
      )}
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────

export default function LivePage() {
  const [status, setStatus] = useState<BrokerStatus | null>(null);
  const [positions, setPositions] = useState<Position[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [orderMsg, setOrderMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const refresh = useCallback(async () => {
    const [s, p, o] = await Promise.all([
      apiFetch<BrokerStatus>("/api/broker/status"),
      apiFetch<{ positions: Position[] }>("/api/broker/positions"),
      apiFetch<{ orders: Order[] }>("/api/broker/orders?status=all&limit=20"),
    ]);
    if (s) setStatus(s);
    if (p?.positions) setPositions(p.positions);
    if (o?.orders) setOrders(o.orders);
    setLoading(false);
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 10_000);
    return () => clearInterval(t);
  }, [refresh]);

  const placeOrder = async (orderBody: object) => {
    try {
      const res = await apiFetch<{ status: string; order: object }>("/api/broker/order", {
        method: "POST",
        body: JSON.stringify(orderBody),
      });
      // apiFetch returns null on any HTTP error (403/503/5xx) without throwing —
      // a missing/non-"submitted" response means the order was REJECTED, not placed.
      // Reporting "success" here would tell the user a trade exists when it doesn't.
      if (!res || res.status !== "submitted") {
        setOrderMsg({ type: "err", text: "Order rejected — check console / broker status" });
      } else {
        setOrderMsg({ type: "ok", text: `Order submitted successfully` });
      }
      setTimeout(() => setOrderMsg(null), 4000);
      await refresh();
    } catch {
      setOrderMsg({ type: "err", text: "Order failed — check console" });
      setTimeout(() => setOrderMsg(null), 4000);
    }
  };

  const acc = status?.account;
  const dayPnl = acc ? acc.equity - acc.last_equity : 0;
  const totalPnl = positions.reduce((s, p) => s + p.unrealized_pl, 0);

  return (
    <div className="min-h-screen pb-24" style={{ background: "#050505" }}>
      {/* Header */}
      <div className="px-4 lg:px-8 pt-6 pb-4 border-b border-[#1a1a1a]">
        <div className="flex items-center justify-between max-w-[1600px] mx-auto">
          <div>
            <h1 className="text-2xl font-bold text-white flex items-center gap-2">
              {status?.armed
                ? <Unlock size={20} className="text-green-400" />
                : <Lock size={20} className="text-amber-400" />
              }
              Live Account
              {status && (
                <span className={`text-xs font-mono px-2 py-0.5 rounded ml-2 ${
                  status.mode === "live" ? "bg-green-500/20 text-green-400" :
                  status.mode === "paper" ? "bg-amber-500/20 text-amber-400" :
                  "bg-gray-500/20 text-gray-500"
                }`}>
                  {status.mode.toUpperCase()}
                </span>
              )}
            </h1>
            <p className="text-xs text-gray-500 mt-1">
              {status?.is_paper
                ? "Paper account — simulated trades, no real money at risk"
                : status?.armed
                  ? "⚠️ Live brokerage — REAL MONEY mode active"
                  : "Connected to Alpaca brokerage"}
            </p>
          </div>
          <button onClick={refresh} className="p-2 rounded-lg border border-[#1a1a1a] text-gray-500 hover:text-white transition-colors">
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      <div className="px-4 lg:px-8 pt-6 max-w-[1600px] mx-auto">
        {/* Live trading gate — instructions for enabling real money */}
        {status && !status.armed && (
          <div className="rounded-2xl p-5 border border-amber-500/30 bg-amber-500/5 mb-6">
            <div className="flex items-center gap-2 mb-3">
              <AlertTriangle size={16} className="text-amber-400" />
              <span className="font-semibold text-amber-400">To enable real money trading</span>
            </div>
            <div className="space-y-2 text-xs text-gray-400">
              {[
                { step: "1", text: "Open a live Alpaca account at alpaca.markets (free, SIPC protected)", done: false },
                { step: "2", text: "Fund your account (any amount — start small)", done: false },
                { step: "3", text: "Get your LIVE API keys from Alpaca dashboard (not the paper keys)", done: false },
                { step: "4", text: "In Railway: update ALPACA_API_KEY + ALPACA_API_SECRET to live keys", done: false },
                { step: "5", text: "In Railway: set ALPACA_BASE_URL=https://api.alpaca.markets", done: false },
                { step: "6", text: "In Railway: set LUMARE_ALLOW_LIVE=1 (your explicit confirmation)", done: false },
              ].map(({ step, text, done }) => (
                <div key={step} className="flex items-start gap-2">
                  <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[9px] font-bold shrink-0 ${done ? "bg-green-500/20 text-green-400" : "bg-[#1a1a1a] text-gray-600"}`}>
                    {done ? "✓" : step}
                  </span>
                  <span>{text}</span>
                </div>
              ))}
            </div>
            <a href="https://alpaca.markets/trading" target="_blank" rel="noopener noreferrer"
               className="inline-flex items-center gap-1.5 mt-4 text-xs text-amber-400 hover:text-amber-300 transition-colors">
              Open Alpaca Account <ExternalLink size={11} />
            </a>
          </div>
        )}

        {status?.armed && (
          <div className="rounded-xl px-4 py-2.5 flex items-center gap-2 border border-red-500/30 bg-red-500/5 mb-4">
            <div className="w-2 h-2 rounded-full bg-red-400 animate-pulse" />
            <span className="text-xs text-red-400 font-mono font-bold">LIVE TRADING ACTIVE — Real money mode. Orders execute immediately.</span>
          </div>
        )}

        {/* Order submitted confirmation */}
        {orderMsg && (
          <div className={`rounded-xl px-4 py-2.5 flex items-center gap-2 border mb-4 ${
            orderMsg.type === "ok" ? "border-green-500/30 bg-green-500/5 text-green-400" : "border-red-500/30 bg-red-500/5 text-red-400"
          }`}>
            {orderMsg.type === "ok" ? <CheckCircle size={13} /> : <AlertTriangle size={13} />}
            <span className="text-xs font-mono">{orderMsg.text}</span>
          </div>
        )}

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          {/* Left: Account + Order Entry */}
          <div className="space-y-4">
            {/* Account Summary */}
            {acc && (
              <div className="rounded-2xl p-5 border border-[#1a1a1a] bg-[#0a0a0a]">
                <h3 className="font-semibold text-sm text-white mb-4 flex items-center gap-2">
                  <DollarSign size={14} className="text-green-400" />
                  Account — {status?.is_paper ? "Paper" : "Live"}
                </h3>
                <div className="space-y-3">
                  {[
                    { label: "Portfolio Value", value: `$${acc.portfolio_value.toLocaleString(undefined, { minimumFractionDigits: 2 })}`, large: true },
                    { label: "Cash / Buying Power", value: `$${acc.buying_power.toLocaleString(undefined, { minimumFractionDigits: 2 })}` },
                    { label: "Day P&L", value: `${dayPnl >= 0 ? "+" : ""}$${dayPnl.toFixed(2)}`, color: dayPnl >= 0 ? "#22c55e" : "#e05252" },
                    { label: "Unrealized P&L", value: `${totalPnl >= 0 ? "+" : ""}$${totalPnl.toFixed(2)}`, color: totalPnl >= 0 ? "#22c55e" : "#e05252" },
                    { label: "Open Positions", value: String(positions.length) },
                  ].map(({ label, value, large, color }) => (
                    <div key={label} className="flex items-center justify-between">
                      <span className="text-xs text-gray-500">{label}</span>
                      <span className={`${large ? "text-lg font-bold" : "text-sm"} font-mono text-white`}
                            style={color ? { color } : {}}>
                        {value}
                      </span>
                    </div>
                  ))}
                </div>
                {acc.pattern_day_trader && (
                  <p className="text-[9px] text-amber-400 mt-3 font-mono">⚠️ Pattern Day Trader status</p>
                )}
              </div>
            )}

            {/* Order Entry */}
            <OrderForm armed={status?.armed ?? false} onSubmit={placeOrder} />
          </div>

          {/* Right: Positions + Orders */}
          <div className="xl:col-span-2 space-y-4">
            {/* Open Positions */}
            <div className="rounded-2xl border border-[#1a1a1a] bg-[#0a0a0a] overflow-hidden">
              <div className="px-4 py-3 border-b border-[#1a1a1a] flex items-center justify-between">
                <h3 className="font-semibold text-sm text-white flex items-center gap-2">
                  <BarChart3 size={14} className="text-blue-400" />
                  Open Positions <span className="text-xs text-gray-600 font-normal">({positions.length})</span>
                </h3>
              </div>
              {positions.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-gray-600">
                  No open positions — use the order form to enter a trade
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-gray-600 border-b border-[#1a1a1a]">
                        {["Symbol", "Qty", "Avg Entry", "Current", "Market Value", "Unrealized P&L", "%"].map(h => (
                          <th key={h} className="px-4 py-2.5 text-left font-mono uppercase text-[9px]">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {positions.map(p => (
                        <tr key={p.symbol} className="border-b border-[#0f0f0f] hover:bg-[#0d0d0d] transition-colors">
                          <td className="px-4 py-2.5 font-mono font-bold text-white">{p.symbol}</td>
                          <td className="px-4 py-2.5 font-mono text-gray-300">{p.qty > 0 ? "+" : ""}{p.qty}</td>
                          <td className="px-4 py-2.5 font-mono text-gray-400">${p.avg_entry_price.toFixed(2)}</td>
                          <td className="px-4 py-2.5 font-mono text-white">${p.current_price.toFixed(2)}</td>
                          <td className="px-4 py-2.5 font-mono text-gray-300">${p.market_value.toLocaleString(undefined, { maximumFractionDigits: 0 })}</td>
                          <td className="px-4 py-2.5 font-mono font-semibold"
                              style={{ color: p.unrealized_pl >= 0 ? "#22c55e" : "#e05252" }}>
                            {p.unrealized_pl >= 0 ? "+" : ""}${p.unrealized_pl.toFixed(2)}
                          </td>
                          <td className="px-4 py-2.5 font-mono"
                              style={{ color: p.unrealized_plpc >= 0 ? "#22c55e" : "#e05252" }}>
                            {(p.unrealized_plpc * 100).toFixed(2)}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Recent Orders */}
            <div className="rounded-2xl border border-[#1a1a1a] bg-[#0a0a0a] overflow-hidden">
              <div className="px-4 py-3 border-b border-[#1a1a1a]">
                <h3 className="font-semibold text-sm text-white flex items-center gap-2">
                  <Clock size={14} className="text-purple-400" />
                  Recent Orders
                </h3>
              </div>
              {orders.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-gray-600">No orders yet</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-gray-600 border-b border-[#1a1a1a]">
                        {["Symbol", "Side", "Qty", "Type", "Status", "Fill Price", "Time"].map(h => (
                          <th key={h} className="px-4 py-2.5 text-left font-mono uppercase text-[9px]">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {orders.slice(0, 15).map(o => (
                        <tr key={o.id} className="border-b border-[#0f0f0f] hover:bg-[#0d0d0d] transition-colors">
                          <td className="px-4 py-2.5 font-mono font-bold text-white">{o.symbol}</td>
                          <td className="px-4 py-2.5 font-mono font-semibold" style={{ color: o.side === "buy" ? "#22c55e" : "#e05252" }}>
                            {o.side.toUpperCase()}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-gray-300">{o.filled_qty || o.qty}</td>
                          <td className="px-4 py-2.5 font-mono text-gray-500 uppercase">{o.type}</td>
                          <td className="px-4 py-2.5">
                            <span className={`text-[9px] font-mono px-1.5 py-0.5 rounded ${
                              o.status === "filled" ? "bg-green-500/20 text-green-400" :
                              o.status === "pending_new" || o.status === "new" ? "bg-blue-500/20 text-blue-400" :
                              o.status === "canceled" ? "bg-red-500/20 text-red-400" :
                              "bg-gray-500/20 text-gray-500"
                            }`}>{o.status}</span>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-gray-400">
                            {o.filled_avg_price ? `$${parseFloat(o.filled_avg_price).toFixed(2)}` : o.limit_price ? `$${parseFloat(o.limit_price).toFixed(2)}` : "—"}
                          </td>
                          <td className="px-4 py-2.5 text-gray-600 text-[9px] font-mono">
                            {o.filled_at ? new Date(o.filled_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) :
                             o.submitted_at ? new Date(o.submitted_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
