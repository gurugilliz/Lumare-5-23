"use client";

/**
 * Brokers — connect brokerage accounts for order execution.
 *
 * - Lists available integrations with an explicit "AVAILABLE NOW" / "COMING SOON"
 *   split (mirrors Signa's UX).
 * - Alpaca paper trading is LIVE: click Connect → paste API key + secret → we
 *   probe the Alpaca API, and on success encrypt the creds at rest (Fernet)
 *   and show the balance from `/api/brokers/alpaca/account`.
 * - Other brokers show a "Coming soon" chip until their backend is wired up.
 */

import { useEffect, useMemo, useState, useCallback } from "react";
import { apiFetch, API_BASE } from "@/lib/api";
import {
  CheckCircle2, AlertTriangle, X, Loader2, ExternalLink, Shield, Link2,
  TrendingUp, Wallet, Briefcase, Zap, RefreshCw, Lock, Unplug,
} from "lucide-react";

// ─────────────────────────────────────────────────────────────────────────
// Types — must match the backend /api/brokers/list payload
// ─────────────────────────────────────────────────────────────────────────

interface BrokerCatalogEntry {
  id: string;
  name: string;
  tagline: string;
  description: string;
  tags: string[];
  color: string;
  status: "available" | "coming_soon";
  paper_supported: boolean;
  docs_url: string;
  connected: boolean;
  key_id_masked: string | null;
  connected_paper: boolean | null;
}

interface AlpacaAccount {
  id: string;
  account_number?: string;
  status: string;
  currency: string;
  cash: string;
  portfolio_value: string;
  buying_power: string;
  equity: string;
  last_equity?: string;
  daytrade_count?: number;
  pattern_day_trader?: boolean;
  created_at?: string;
}

interface AlpacaPosition {
  symbol: string;
  qty: string;
  side: string;
  avg_entry_price: string;
  market_value: string;
  current_price: string;
  unrealized_pl: string;
  unrealized_plpc: string;
  change_today: string;
}

interface AlpacaOrder {
  id: string;
  symbol: string;
  qty?: string;
  notional?: string;
  side: string;
  type: string;
  status: string;
  filled_qty?: string;
  filled_avg_price?: string;
  created_at: string;
  submitted_at?: string;
}

// ─────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────

const fmt$ = (v: string | number | undefined | null): string => {
  if (v == null) return "—";
  const n = typeof v === "string" ? parseFloat(v) : v;
  if (!Number.isFinite(n)) return "—";
  return "$" + n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

const fmtPct = (v: string | number | undefined | null): string => {
  if (v == null) return "—";
  const n = typeof v === "string" ? parseFloat(v) : v;
  if (!Number.isFinite(n)) return "—";
  const pct = n * 100;
  return (pct >= 0 ? "+" : "") + pct.toFixed(2) + "%";
};

const brokerIconSvg = (id: string): React.ReactNode => {
  // Simple mono-initial circle per broker. Colors from catalog.color.
  const initials: Record<string, string> = {
    alpaca: "α",
    public: "◎",
    tastytrade: "t",
    coinbase: "◉",
    ibkr: "IB",
    robinhood: "R",
  };
  return <span className="font-mono text-lg font-bold">{initials[id] ?? id.slice(0, 2).toUpperCase()}</span>;
};

// ─────────────────────────────────────────────────────────────────────────
// Connect-modal component
// ─────────────────────────────────────────────────────────────────────────

function AlpacaConnectModal({
  open,
  onClose,
  onConnected,
}: {
  open: boolean;
  onClose: () => void;
  onConnected: () => void;
}) {
  const [keyId, setKeyId] = useState("");
  const [secret, setSecret] = useState("");
  const [paper, setPaper] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setKeyId(""); setSecret(""); setPaper(true); setLoading(false); setError(null);
    }
  }, [open]);

  const submit = useCallback(async () => {
    if (!keyId.trim() || !secret.trim()) {
      setError("Both API key and secret are required");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/api/brokers/alpaca/connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key_id: keyId.trim(), secret: secret.trim(), paper }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ detail: "connect failed" }));
        throw new Error(typeof body.detail === "string" ? body.detail : "connect failed");
      }
      onConnected();
      onClose();
    } catch (e: any) {
      setError(e?.message ?? "connect failed");
    } finally {
      setLoading(false);
    }
  }, [keyId, secret, paper, onConnected, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4" onClick={onClose}>
      <div
        className="w-full max-w-md bg-bg-card border border-white/[0.08] rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.06]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#ffd700]/15 text-[#ffd700] flex items-center justify-center font-mono text-lg font-bold">
              α
            </div>
            <div>
              <p className="font-heading text-base font-semibold">Connect Alpaca</p>
              <p className="text-[11px] text-text-tertiary font-mono">Keys are encrypted at rest</p>
            </div>
          </div>
          <button onClick={onClose} className="text-text-tertiary hover:text-white transition-colors">
            <X size={18} />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Paper / Live toggle */}
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => setPaper(true)}
              className={`px-3 py-2 rounded-lg border text-xs font-mono transition-colors ${
                paper
                  ? "bg-[#8b5cf6]/15 border-[#8b5cf6]/40 text-[#8b5cf6]"
                  : "bg-transparent border-white/[0.08] text-text-tertiary hover:text-white"
              }`}
            >
              PAPER — safe sandbox
            </button>
            <button
              onClick={() => setPaper(false)}
              className={`px-3 py-2 rounded-lg border text-xs font-mono transition-colors ${
                !paper
                  ? "bg-[#e05252]/15 border-[#e05252]/40 text-[#e05252]"
                  : "bg-transparent border-white/[0.08] text-text-tertiary hover:text-white"
              }`}
            >
              LIVE — real money
            </button>
          </div>
          {!paper && (
            <div className="flex items-start gap-2 bg-[#e05252]/5 border border-[#e05252]/20 rounded-md px-3 py-2 text-[11px] text-[#e05252]">
              <AlertTriangle size={13} className="mt-0.5 flex-shrink-0" />
              <span>Live mode places real orders against your account. Double-check sizing and risk caps before placing orders.</span>
            </div>
          )}

          <label className="block space-y-1.5">
            <span className="text-[10px] font-mono uppercase tracking-wider text-text-tertiary">API Key ID</span>
            <input
              value={keyId}
              onChange={(e) => setKeyId(e.target.value)}
              placeholder="PK… (paper) or AK… (live)"
              spellCheck={false}
              autoComplete="off"
              className="w-full bg-bg-card border border-white/[0.08] rounded-md px-3 py-2 text-sm font-mono outline-none focus:border-[#8b5cf6]/40 transition-colors"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-[10px] font-mono uppercase tracking-wider text-text-tertiary">Secret</span>
            <input
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder="Your Alpaca secret key"
              spellCheck={false}
              autoComplete="off"
              className="w-full bg-bg-card border border-white/[0.08] rounded-md px-3 py-2 text-sm font-mono outline-none focus:border-[#8b5cf6]/40 transition-colors"
            />
          </label>

          <p className="text-[11px] text-text-tertiary leading-relaxed">
            Get your keys at{" "}
            <a
              href={paper ? "https://app.alpaca.markets/paper/dashboard/overview" : "https://app.alpaca.markets/brokerage/dashboard/overview"}
              target="_blank" rel="noreferrer"
              className="text-[#8b5cf6] hover:underline inline-flex items-center gap-0.5"
            >
              app.alpaca.markets
              <ExternalLink size={10} />
            </a>
            {" "}→ API Keys. Paper and live use separate keys.
          </p>

          {error && (
            <div className="flex items-start gap-2 bg-[#e05252]/5 border border-[#e05252]/20 rounded-md px-3 py-2 text-[11px] text-[#e05252]">
              <AlertTriangle size={13} className="mt-0.5 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-white/[0.06] bg-bg-card">
          <button
            onClick={onClose}
            disabled={loading}
            className="px-3 py-1.5 rounded-md text-xs font-mono text-text-tertiary hover:text-white transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={loading || !keyId.trim() || !secret.trim()}
            className="px-4 py-1.5 rounded-md text-xs font-mono font-bold bg-[#ffd700] text-black hover:bg-[#f5d016] transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5"
          >
            {loading ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} />}
            {loading ? "Validating…" : "Connect"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────
// Alpaca account pane — shown when connected
// ─────────────────────────────────────────────────────────────────────────

function AlpacaAccountPane({ onDisconnected }: { onDisconnected: () => void }) {
  const [account, setAccount] = useState<AlpacaAccount | null>(null);
  const [positions, setPositions] = useState<AlpacaPosition[]>([]);
  const [orders, setOrders] = useState<AlpacaOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastSynced, setLastSynced] = useState<Date | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const [acctRes, posRes, ordRes] = await Promise.all([
        fetch(`${API_BASE}/api/brokers/alpaca/account`).then(r => r.ok ? r.json() : Promise.reject(r)),
        fetch(`${API_BASE}/api/brokers/alpaca/positions`).then(r => r.ok ? r.json() : Promise.reject(r)),
        fetch(`${API_BASE}/api/brokers/alpaca/orders?status=all&limit=20`).then(r => r.ok ? r.json() : Promise.reject(r)),
      ]);
      setAccount(acctRes);
      setPositions(posRes.positions ?? []);
      setOrders(ordRes.orders ?? []);
      setLastSynced(new Date());
    } catch (e: any) {
      const msg = typeof e?.text === "function" ? (await e.text()) : (e?.message ?? "failed to load Alpaca account");
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const disconnect = useCallback(async () => {
    if (!confirm("Disconnect Alpaca? The encrypted credentials will be removed from this install.")) return;
    await fetch(`${API_BASE}/api/brokers/alpaca`, { method: "DELETE" });
    onDisconnected();
  }, [onDisconnected]);

  if (loading) {
    return (
      <div className="bg-bg-card border border-white/[0.04] rounded-xl p-8 flex items-center justify-center gap-2">
        <Loader2 size={14} className="animate-spin text-[#8b5cf6]" />
        <span className="text-xs font-mono text-text-tertiary">Loading Alpaca account…</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-bg-card border border-[#e05252]/30 rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2 text-[#e05252]">
          <AlertTriangle size={14} />
          <span className="font-mono text-sm font-semibold">Alpaca error</span>
        </div>
        <p className="text-xs text-[#999] font-mono">{error}</p>
        <div className="flex gap-2">
          <button onClick={refresh} className="text-xs font-mono px-3 py-1.5 rounded bg-white/[0.04] hover:bg-white/[0.08] transition-colors">
            Retry
          </button>
          <button onClick={disconnect} className="text-xs font-mono px-3 py-1.5 rounded bg-[#e05252]/10 text-[#e05252] hover:bg-[#e05252]/20 transition-colors">
            Disconnect
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Account stat grid */}
      <div className="bg-bg-card border border-white/[0.04] rounded-xl p-5">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-md bg-[#ffd700]/15 text-[#ffd700] flex items-center justify-center font-mono font-bold">α</div>
            <div>
              <p className="text-sm font-heading font-semibold">Alpaca · {account?.status ?? "—"}</p>
              <p className="text-[10px] font-mono text-text-tertiary">
                Account {account?.account_number ?? account?.id?.slice(0, 8)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {/* Synced-at timestamp — so users can tell at a glance if the
                account snapshot is fresh or stale. */}
            {lastSynced && (
              <span className="text-[10px] font-mono text-text-tertiary"
                    title={lastSynced.toLocaleString()}>
                Synced {lastSynced.toLocaleTimeString()}
              </span>
            )}
            <button onClick={refresh} title="Refresh"
              className="p-1.5 rounded hover:bg-white/[0.04] text-text-tertiary hover:text-white transition-colors">
              <RefreshCw size={13} />
            </button>
            <button onClick={disconnect} title="Disconnect"
              className="p-1.5 rounded hover:bg-[#e05252]/10 text-text-tertiary hover:text-[#e05252] transition-colors">
              <Unplug size={13} />
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Stat label="Portfolio Value" value={fmt$(account?.portfolio_value)} icon={<Wallet size={12} />} />
          <Stat label="Cash" value={fmt$(account?.cash)} icon={<Briefcase size={12} />} />
          <Stat label="Buying Power" value={fmt$(account?.buying_power)} icon={<Zap size={12} />} />
          <Stat label="Equity" value={fmt$(account?.equity)} icon={<TrendingUp size={12} />} />
        </div>
      </div>

      {/* Positions */}
      <div className="bg-bg-card border border-white/[0.04] rounded-xl">
        <div className="px-5 py-3 border-b border-white/[0.04] flex items-center justify-between">
          <p className="text-xs font-mono uppercase tracking-wider text-text-tertiary">Open Positions</p>
          <span className="text-[10px] font-mono text-text-tertiary">{positions.length} positions</span>
        </div>
        {positions.length === 0 ? (
          <div className="py-8 text-center text-xs font-mono text-text-tertiary">No open positions</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-[10px] uppercase tracking-wider text-text-tertiary">
                  <th className="px-4 py-2 text-left font-normal">Symbol</th>
                  <th className="px-4 py-2 text-right font-normal">Qty</th>
                  <th className="px-4 py-2 text-right font-normal">Avg Entry</th>
                  <th className="px-4 py-2 text-right font-normal">Mark</th>
                  <th className="px-4 py-2 text-right font-normal">Market Value</th>
                  <th className="px-4 py-2 text-right font-normal">Unrealized P&L</th>
                </tr>
              </thead>
              <tbody>
                {positions.map((p) => {
                  const pnl = parseFloat(p.unrealized_pl);
                  return (
                    <tr key={p.symbol} className="border-t border-white/[0.04]">
                      <td className="px-4 py-2.5 font-mono text-xs font-semibold">{p.symbol}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs text-white/70">{p.qty}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs text-white/70">{fmt$(p.avg_entry_price)}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs text-white/70">{fmt$(p.current_price)}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs text-white">{fmt$(p.market_value)}</td>
                      <td className={`px-4 py-2.5 text-right font-mono text-xs ${pnl >= 0 ? "text-[#22c55e]" : "text-[#e05252]"}`}>
                        {fmt$(p.unrealized_pl)}
                        <span className="ml-1 text-text-tertiary">({fmtPct(p.unrealized_plpc)})</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Orders */}
      <div className="bg-bg-card border border-white/[0.04] rounded-xl">
        <div className="px-5 py-3 border-b border-white/[0.04] flex items-center justify-between">
          <p className="text-xs font-mono uppercase tracking-wider text-text-tertiary">Recent Orders</p>
          <span className="text-[10px] font-mono text-text-tertiary">{orders.length} shown</span>
        </div>
        {orders.length === 0 ? (
          <div className="py-8 text-center text-xs font-mono text-text-tertiary">No orders yet</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-[10px] uppercase tracking-wider text-text-tertiary">
                  <th className="px-4 py-2 text-left font-normal">Time</th>
                  <th className="px-4 py-2 text-left font-normal">Symbol</th>
                  <th className="px-4 py-2 text-left font-normal">Side</th>
                  <th className="px-4 py-2 text-right font-normal">Qty</th>
                  <th className="px-4 py-2 text-left font-normal">Type</th>
                  <th className="px-4 py-2 text-left font-normal">Status</th>
                  <th className="px-4 py-2 text-right font-normal">Fill Px</th>
                </tr>
              </thead>
              <tbody>
                {orders.slice(0, 20).map((o) => (
                  <tr key={o.id} className="border-t border-white/[0.04]">
                    <td className="px-4 py-2 font-mono text-[10px] text-text-tertiary">
                      {new Date(o.created_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </td>
                    <td className="px-4 py-2 font-mono text-xs font-semibold">{o.symbol}</td>
                    <td className={`px-4 py-2 font-mono text-xs ${o.side === "buy" ? "text-[#22c55e]" : "text-[#e05252]"}`}>
                      {o.side.toUpperCase()}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-xs text-white/70">{o.qty ?? o.notional ?? "—"}</td>
                    <td className="px-4 py-2 font-mono text-[10px] text-[#999]">{o.type}</td>
                    <td className="px-4 py-2 font-mono text-[10px]">
                      <span className={`px-1.5 py-0.5 rounded ${
                        o.status === "filled" ? "bg-[#22c55e]/10 text-[#22c55e]" :
                        o.status === "canceled" || o.status === "rejected" ? "bg-[#e05252]/10 text-[#e05252]" :
                        "bg-white/[0.04] text-[#999]"
                      }`}>
                        {o.status}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-xs text-white/70">{o.filled_avg_price ? fmt$(o.filled_avg_price) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, icon }: { label: string; value: string; icon?: React.ReactNode }) {
  return (
    <div className="bg-bg-card rounded-md px-3 py-2.5">
      <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-text-tertiary font-mono">
        {icon} {label}
      </div>
      <p className="font-mono text-base font-bold mt-1">{value}</p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────
// Main page
// ─────────────────────────────────────────────────────────────────────────

export default function BrokersPage() {
  const [catalog, setCatalog] = useState<BrokerCatalogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);

  const loadCatalog = useCallback(async () => {
    const res = await apiFetch<{ brokers: BrokerCatalogEntry[] }>("/api/brokers/list");
    if (res?.brokers) setCatalog(res.brokers);
    setLoading(false);
  }, []);

  useEffect(() => { loadCatalog(); }, [loadCatalog]);

  const available = useMemo(() => catalog.filter((b) => b.status === "available"), [catalog]);
  const comingSoon = useMemo(() => catalog.filter((b) => b.status === "coming_soon"), [catalog]);
  const alpaca = useMemo(() => catalog.find((b) => b.id === "alpaca"), [catalog]);

  return (
    <div className="min-h-screen bg-bg-primary text-white">
      <div className="max-w-[1400px] mx-auto px-4 lg:px-8 py-6 space-y-8">

        {/* Header */}
        <header>
          <h1 className="font-heading text-3xl font-bold tracking-tight">
            Connected <span className="text-[#22c55e]">Brokers</span>
          </h1>
          <p className="text-sm text-text-secondary mt-1 flex items-center gap-2">
            <Lock size={12} className="text-text-tertiary" />
            Connect your brokerage to execute trades directly from Lumare signals. Keys are encrypted at rest.
          </p>
        </header>

        {/* Connected Alpaca account snapshot */}
        {alpaca?.connected && (
          <section>
            <p className="text-[10px] font-mono uppercase tracking-wider text-text-tertiary mb-2 flex items-center gap-2">
              <CheckCircle2 size={11} className="text-[#22c55e]" />
              Active Connection · {alpaca.connected_paper ? "PAPER" : "LIVE"} · key {alpaca.key_id_masked}
            </p>
            <AlpacaAccountPane onDisconnected={loadCatalog} />
          </section>
        )}

        {/* AVAILABLE NOW */}
        <section>
          <div className="flex items-center gap-3 mb-4">
            <p className="text-[10px] font-mono uppercase tracking-wider text-text-tertiary">Available Now</p>
            <span className="text-[10px] font-mono text-[#666]">{available.length}</span>
            <div className="flex-1 border-t border-white/[0.04]" />
          </div>
          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {[0, 1].map((i) => (
                <div key={i} className="bg-bg-card border border-white/[0.04] rounded-xl h-[280px] animate-pulse" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {available.map((b) => (
                <BrokerCard key={b.id} broker={b}
                  onConnect={() => { if (b.id === "alpaca") setModalOpen(true); }}
                />
              ))}
            </div>
          )}
        </section>

        {/* COMING SOON */}
        {comingSoon.length > 0 && (
          <section>
            <div className="flex items-center gap-3 mb-4">
              <p className="text-[10px] font-mono uppercase tracking-wider text-text-tertiary">Coming Soon</p>
              <span className="text-[10px] font-mono text-[#666]">{comingSoon.length}</span>
              <div className="flex-1 border-t border-white/[0.04]" />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {comingSoon.map((b) => (
                <BrokerCard key={b.id} broker={b} onConnect={() => {}} />
              ))}
            </div>
          </section>
        )}

        {/* Security footer */}
        <div className="flex items-start gap-3 bg-bg-card border border-white/[0.04] rounded-xl p-4">
          <Shield size={16} className="text-[#22c55e] flex-shrink-0 mt-0.5" />
          <div className="text-xs text-text-secondary space-y-1">
            <p className="font-semibold text-white text-sm">Security</p>
            <p>Credentials never leave your machine. Keys are encrypted with Fernet (AES-128 CBC + HMAC) using a per-install key stored at <code className="text-[10px] bg-bg-card px-1 rounded">data/.enc_key</code> (or the <code className="text-[10px] bg-bg-card px-1 rounded">LUMARE_ENCRYPTION_KEY</code> env var if set).</p>
            <p>Only the first and last 4 characters of each key_id are ever sent to the UI. Your secret is never readable from disk without the encryption key.</p>
          </div>
        </div>

      </div>

      {/* Connect modal */}
      <AlpacaConnectModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onConnected={loadCatalog}
      />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────
// Broker card
// ─────────────────────────────────────────────────────────────────────────

function BrokerCard({
  broker,
  onConnect,
}: {
  broker: BrokerCatalogEntry;
  onConnect: () => void;
}) {
  const isAvailable = broker.status === "available";
  const isConnected = broker.connected;
  const accent = broker.color;

  return (
    <div className={`bg-bg-card border rounded-xl overflow-hidden transition-colors ${
      isConnected ? "border-[#22c55e]/40" : "border-white/[0.04] hover:border-white/[0.08]"
    }`}>
      <div className="p-5 space-y-3">
        {/* Header row */}
        <div className="flex items-start justify-between">
          <div
            className="w-11 h-11 rounded-md flex items-center justify-center flex-shrink-0"
            style={{ backgroundColor: `${accent}22`, color: accent }}
          >
            {brokerIconSvg(broker.id)}
          </div>
          <div>
            {isAvailable ? (
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#22c55e]/10 text-[#22c55e] border border-[#22c55e]/20">
                {isConnected ? "Connected" : "Available"}
              </span>
            ) : (
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-400/10 text-amber-400 border border-amber-400/20">
                Coming Soon
              </span>
            )}
          </div>
        </div>

        {/* Name + tagline chip */}
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="font-heading text-lg font-bold">{broker.name}</h3>
            {broker.paper_supported && isAvailable && (
              <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-amber-400/10 text-amber-400 uppercase tracking-wider">
                Paper Trading
              </span>
            )}
          </div>
          <p className="text-sm text-text-secondary mt-0.5">{broker.tagline}</p>
        </div>

        <p className="text-xs text-[#777] leading-relaxed">{broker.description}</p>

        {/* Tags */}
        <div className="flex flex-wrap gap-1.5">
          {broker.tags.map((t) => (
            <span key={t}
              className="text-[10px] font-mono px-2 py-0.5 rounded-full border border-white/[0.06] text-text-secondary">
              {t}
            </span>
          ))}
        </div>
      </div>

      {/* Action row */}
      <div className="border-t border-white/[0.04] px-5 py-3 bg-bg-card">
        <div className="flex items-center gap-2">
          {isAvailable ? (
            <button
              onClick={onConnect}
              disabled={broker.id !== "alpaca" || isConnected}
              className="flex-1 px-3 py-2 rounded-md font-mono text-xs font-bold transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              style={{
                backgroundColor: isConnected ? `${accent}22` : accent,
                color: isConnected ? accent : (accent === "var(--text-primary)" ? "#000" : "#000"),
              }}
            >
              {isConnected ? "Connected ✓" : broker.id === "alpaca" ? "Connect →" : "Coming soon"}
            </button>
          ) : (
            <button className="flex-1 px-3 py-2 rounded-md font-mono text-xs text-amber-400 bg-amber-400/5 border border-amber-400/20 cursor-default">
              Notify me when available
            </button>
          )}
          <a
            href={broker.docs_url}
            target="_blank" rel="noreferrer"
            className="px-3 py-2 rounded-md border border-white/[0.08] text-xs font-mono text-text-secondary hover:text-white hover:border-white/[0.12] transition-colors inline-flex items-center gap-1"
          >
            Docs <ExternalLink size={10} />
          </a>
        </div>
      </div>
    </div>
  );
}
