"use client";

import { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { Card } from "@/components/ui/Card";
import { TickerLink } from "@/components/TickerLink";
import { TradingViewAlertsFeed } from "@/components/TradingViewAlertsFeed";
import { usePriceStream } from "@/hooks/usePriceStream";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { DB, tColor, tSector, FALLBACK_PRICES } from "@/lib/concentration";
import {
  Bell,
  BellRing,
  Plus,
  Trash2,
  ToggleLeft,
  ToggleRight,
  TrendingUp,
  TrendingDown,
  Target,
  Clock,
  CheckCircle2,
  XCircle,
  ChevronDown,
  Search,
  Zap,
  BarChart3,
  BellOff,
  History,
} from "lucide-react";

/* ─── Types ─── */

type ConditionType =
  | "price_above"
  | "price_below"
  | "pct_change_above"
  | "pct_change_below";

type AlertStatus = "active" | "triggered" | "disabled";

interface Alert {
  id: string;
  symbol: string;
  condition: ConditionType;
  threshold: number;
  status: AlertStatus;
  enabled: boolean;
  createdAt: string;
  triggeredAt: string | null;
  triggerPrice: number | null;
}

interface HistoryEntry {
  alertId: string;
  symbol: string;
  condition: ConditionType;
  threshold: number;
  triggerPrice: number;
  triggeredAt: string;
}

/* ─── Constants ─── */

const CONDITION_LABELS: Record<ConditionType, string> = {
  price_above: "Price Above",
  price_below: "Price Below",
  pct_change_above: "% Change Above",
  pct_change_below: "% Change Below",
};

const ALL_TICKERS = Object.keys(DB).sort();

/* ─── Helpers ─── */

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function conditionLabel(c: ConditionType, v: number): string {
  if (c === "price_above") return `Price > $${v.toLocaleString()}`;
  if (c === "price_below") return `Price < $${v.toLocaleString()}`;
  if (c === "pct_change_above") return `24h Change > ${v}%`;
  if (c === "pct_change_below") return `24h Change < ${v}%`;
  return String(v);
}

function checkCondition(
  condition: ConditionType,
  threshold: number,
  price: number,
  change24h: number | null
): boolean {
  switch (condition) {
    case "price_above":
      return price >= threshold;
    case "price_below":
      return price <= threshold;
    case "pct_change_above":
      return change24h !== null && change24h >= threshold;
    case "pct_change_below":
      return change24h !== null && change24h <= threshold;
    default:
      return false;
  }
}

function sendBrowserNotification(symbol: string, condition: ConditionType, threshold: number, price: number) {
  if (typeof window === "undefined" || !("Notification" in window)) return;
  if (Notification.permission !== "granted") return;
  const title = `Alert Triggered: ${symbol}`;
  const body = `${conditionLabel(condition, threshold)} -- Current: $${price.toFixed(2)}`;
  try {
    new Notification(title, { body, icon: "/favicon.ico" });
  } catch {
    // Notification API may not be fully supported
  }
}

/* ─── Component ─── */

export default function AlertsPage() {
  const { priceMap, connected } = usePriceStream();
  const [alerts, setAlerts] = useLocalStorage<Alert[]>("lumare:alerts:list", []);
  const [history, setHistory] = useLocalStorage<HistoryEntry[]>("lumare:alerts:history", []);

  const [showForm, setShowForm] = useState(false);
  const [filterStatus, setFilterStatus] = useState<"all" | AlertStatus>("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Form state
  const [formSymbol, setFormSymbol] = useState("");
  const [formCondition, setFormCondition] = useState<ConditionType>("price_above");
  const [formThreshold, setFormThreshold] = useState("");
  const [tickerDropdownOpen, setTickerDropdownOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // Notification toast
  const [toast, setToast] = useState<{ symbol: string; message: string } | null>(null);
  const toastTimeout = useRef<ReturnType<typeof setTimeout>>();

  // Request browser notification permission on mount
  useEffect(() => {
    if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "default") {
      Notification.requestPermission();
    }
  }, []);

  /* ─── Resolve price for a symbol ─── */

  const getPrice = useCallback(
    (symbol: string): number => {
      const live = priceMap.get(symbol);
      if (live) return live.price;
      return FALLBACK_PRICES[symbol] ?? 0;
    },
    [priceMap]
  );

  const getChange24h = useCallback(
    (symbol: string): number | null => {
      const live = priceMap.get(symbol);
      return live?.change_24h ?? null;
    },
    [priceMap]
  );

  /* ─── Live price checking ─── */

  const triggeredIdsRef = useRef<Set<string>>(new Set());

  // Initialize the ref with already-triggered alert IDs
  useEffect(() => {
    const set = new Set<string>();
    alerts.forEach((a) => {
      if (a.status === "triggered") set.add(a.id);
    });
    triggeredIdsRef.current = set;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (priceMap.size === 0) return;

    const newTriggers: { id: string; price: number; alert: Alert }[] = [];

    alerts.forEach((a) => {
      if (a.status !== "active" || !a.enabled) return;
      if (triggeredIdsRef.current.has(a.id)) return;

      const price = getPrice(a.symbol);
      const change24h = getChange24h(a.symbol);
      if (price === 0) return;

      if (checkCondition(a.condition, a.threshold, price, change24h)) {
        newTriggers.push({ id: a.id, price, alert: a });
        triggeredIdsRef.current.add(a.id);
      }
    });

    if (newTriggers.length > 0) {
      const now = new Date().toISOString();

      setAlerts((prev) =>
        prev.map((a) => {
          const t = newTriggers.find((nt) => nt.id === a.id);
          if (!t) return a;
          return { ...a, status: "triggered" as AlertStatus, triggeredAt: now, triggerPrice: t.price };
        })
      );

      const newHistoryEntries: HistoryEntry[] = newTriggers.map((t) => ({
        alertId: t.id,
        symbol: t.alert.symbol,
        condition: t.alert.condition,
        threshold: t.alert.threshold,
        triggerPrice: t.price,
        triggeredAt: now,
      }));

      setHistory((prev) => [...newHistoryEntries, ...prev]);

      // Show toast and browser notification for the first trigger
      const first = newTriggers[0];
      const msg = `${conditionLabel(first.alert.condition, first.alert.threshold)} -- $${first.price.toFixed(2)}`;
      setToast({ symbol: first.alert.symbol, message: msg });
      if (toastTimeout.current) clearTimeout(toastTimeout.current);
      toastTimeout.current = setTimeout(() => setToast(null), 5000);

      newTriggers.forEach((t) => {
        sendBrowserNotification(t.alert.symbol, t.alert.condition, t.alert.threshold, t.price);
      });
    }
  }, [priceMap, alerts, getPrice, getChange24h, setAlerts, setHistory]);

  /* ─── Autocomplete filtering ─── */

  const filteredTickers = useMemo(() => {
    if (!formSymbol.trim()) return ALL_TICKERS;
    const q = formSymbol.toUpperCase().trim();
    return ALL_TICKERS.filter((t) => t.includes(q));
  }, [formSymbol]);

  /* ─── Derived data ─── */

  const counts = useMemo(() => {
    const today = new Date().toDateString();
    return {
      active: alerts.filter((a) => a.status === "active" && a.enabled).length,
      triggeredToday: alerts.filter(
        (a) =>
          a.status === "triggered" &&
          a.triggeredAt &&
          new Date(a.triggeredAt).toDateString() === today
      ).length,
      disabled: alerts.filter((a) => a.status === "disabled" || !a.enabled).length,
      total: alerts.length,
    };
  }, [alerts]);

  const filtered = useMemo(() => {
    return alerts.filter((a) => {
      if (filterStatus !== "all" && a.status !== filterStatus) return false;
      if (filterStatus === "disabled" && a.enabled) return false;
      if (
        searchQuery &&
        !a.symbol.toLowerCase().includes(searchQuery.toLowerCase())
      )
        return false;
      return true;
    });
  }, [alerts, filterStatus, searchQuery]);

  /* ─── Handlers ─── */

  function handleCreate() {
    const sym = formSymbol.toUpperCase().trim();
    if (!sym || !DB[sym]) return;
    const threshold = parseFloat(formThreshold);
    if (isNaN(threshold)) return;

    const newAlert: Alert = {
      id: `alert-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      symbol: sym,
      condition: formCondition,
      threshold,
      status: "active",
      enabled: true,
      createdAt: new Date().toISOString(),
      triggeredAt: null,
      triggerPrice: null,
    };
    setAlerts((prev) => [newAlert, ...prev]);
    setFormSymbol("");
    setFormThreshold("");
    setShowForm(false);
  }

  function handleToggle(id: string) {
    setAlerts((prev) =>
      prev.map((a) => {
        if (a.id !== id) return a;
        const newEnabled = !a.enabled;
        const newStatus: AlertStatus = newEnabled
          ? a.status === "disabled"
            ? "active"
            : a.status
          : "disabled";
        return { ...a, enabled: newEnabled, status: newStatus };
      })
    );
  }

  function handleDelete(id: string) {
    setAlerts((prev) => prev.filter((a) => a.id !== id));
    triggeredIdsRef.current.delete(id);
  }

  function handleClearHistory() {
    setHistory([]);
  }

  /* ─── Status badge ─── */

  function StatusBadge({ status, enabled }: { status: AlertStatus; enabled: boolean }) {
    if (status === "triggered")
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-yellow-500/15 text-yellow-400 animate-pulse">
          <BellRing className="w-3 h-3" /> Triggered
        </span>
      );
    if (status === "disabled" || !enabled)
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-white/5 text-text-muted">
          <BellOff className="w-3 h-3" /> Disabled
        </span>
      );
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-500/15 text-emerald-400">
        <CheckCircle2 className="w-3 h-3" /> Active
      </span>
    );
  }

  /* ─── Render ─── */

  return (
    <div className="min-h-screen bg-bg-primary p-6 space-y-6">
      {/* Toast notification */}
      {toast && (
        <div className="fixed top-6 right-6 z-50 animate-in slide-in-from-top-2 max-w-sm">
          <div className="flex items-center gap-3 px-4 py-3 rounded-lg bg-yellow-500/15 border border-yellow-500/30 backdrop-blur-sm shadow-lg">
            <BellRing className="w-5 h-5 text-yellow-400 shrink-0 animate-pulse" />
            <div>
              <p className="text-sm font-semibold text-yellow-400">{toast.symbol}</p>
              <p className="text-xs text-yellow-400/70">{toast.message}</p>
            </div>
            <button onClick={() => setToast(null)} className="ml-auto text-yellow-400/50 hover:text-yellow-400">
              <XCircle className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* TradingView webhook alerts feed (lives above the price-alert table) */}
      <TradingViewAlertsFeed />

      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-yellow-500/10">
            <Bell className="w-6 h-6 text-yellow-400" />
          </div>
          <div>
            <h1 className="font-heading text-2xl font-bold text-white">Alerts</h1>
            <p className="text-sm text-text-muted">
              Live price alerts with browser notifications
              {connected ? (
                <span className="ml-2 inline-flex items-center gap-1 text-emerald-400">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  Live
                </span>
              ) : (
                <span className="ml-2 inline-flex items-center gap-1 text-text-muted">
                  <span className="w-1.5 h-1.5 rounded-full bg-text-muted" />
                  Fallback
                </span>
              )}
            </p>
          </div>
        </div>
        <button
          onClick={() => setShowForm(!showForm)}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-sm font-medium text-white transition-colors"
        >
          <Plus className="w-4 h-4" />
          New Alert
        </button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="flex items-center gap-4">
          <div className="p-2.5 rounded-lg bg-emerald-500/10">
            <Target className="w-5 h-5 text-emerald-400" />
          </div>
          <div>
            <p className="text-xs text-text-muted uppercase tracking-wider">Active</p>
            <p className="text-2xl font-bold font-mono text-white">{counts.active}</p>
          </div>
        </Card>
        <Card className="flex items-center gap-4">
          <div className="p-2.5 rounded-lg bg-yellow-500/10">
            <BellRing className="w-5 h-5 text-yellow-400" />
          </div>
          <div>
            <p className="text-xs text-text-muted uppercase tracking-wider">Triggered Today</p>
            <p className="text-2xl font-bold font-mono text-white">{counts.triggeredToday}</p>
          </div>
        </Card>
        <Card className="flex items-center gap-4">
          <div className="p-2.5 rounded-lg bg-blue-500/10">
            <BellOff className="w-5 h-5 text-blue-400" />
          </div>
          <div>
            <p className="text-xs text-text-muted uppercase tracking-wider">Disabled</p>
            <p className="text-2xl font-bold font-mono text-white">{counts.disabled}</p>
          </div>
        </Card>
        <Card className="flex items-center gap-4">
          <div className="p-2.5 rounded-lg bg-white/5">
            <BarChart3 className="w-5 h-5 text-text-muted" />
          </div>
          <div>
            <p className="text-xs text-text-muted uppercase tracking-wider">Total Alerts</p>
            <p className="text-2xl font-bold font-mono text-white">{counts.total}</p>
          </div>
        </Card>
      </div>

      {/* Create Alert Form */}
      {showForm && (
        <Card>
          <h2 className="text-sm font-semibold text-white mb-4">Create New Alert</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* Ticker with autocomplete */}
            <div className="relative">
              <label className="block text-xs text-text-muted mb-1">Ticker</label>
              <input
                ref={inputRef}
                type="text"
                placeholder="Search ticker..."
                value={formSymbol}
                onChange={(e) => {
                  setFormSymbol(e.target.value);
                  setTickerDropdownOpen(true);
                }}
                onFocus={() => setTickerDropdownOpen(true)}
                onBlur={() => setTimeout(() => setTickerDropdownOpen(false), 200)}
                className="w-full bg-bg-elevated border border-border rounded-lg px-3 py-2 text-sm text-white placeholder:text-text-muted focus:outline-none focus:border-white/30"
              />
              {tickerDropdownOpen && filteredTickers.length > 0 && (
                <div className="absolute z-20 top-full mt-1 w-full max-h-48 overflow-y-auto bg-bg-elevated border border-border rounded-lg shadow-xl">
                  {filteredTickers.map((t) => (
                    <button
                      key={t}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setFormSymbol(t);
                        setTickerDropdownOpen(false);
                      }}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-white/5 transition-colors flex items-center gap-2"
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: tColor(t) }}
                      />
                      <span className="font-mono font-semibold text-white">{t}</span>
                      <span className="text-xs text-text-muted truncate">{tSector(t)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Condition */}
            <div>
              <label className="block text-xs text-text-muted mb-1">Condition</label>
              <div className="relative">
                <select
                  value={formCondition}
                  onChange={(e) => setFormCondition(e.target.value as ConditionType)}
                  className="w-full appearance-none bg-bg-elevated border border-border rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-white/30"
                >
                  {Object.entries(CONDITION_LABELS).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
                <ChevronDown className="absolute right-2 top-2.5 w-4 h-4 text-text-muted pointer-events-none" />
              </div>
            </div>

            {/* Threshold */}
            <div>
              <label className="block text-xs text-text-muted mb-1">
                {formCondition.includes("pct") ? "Threshold (%)" : "Threshold ($)"}
              </label>
              <input
                type="number"
                step="any"
                placeholder={formCondition.includes("pct") ? "5.0" : "100.00"}
                value={formThreshold}
                onChange={(e) => setFormThreshold(e.target.value)}
                className="w-full bg-bg-elevated border border-border rounded-lg px-3 py-2 text-sm text-white placeholder:text-text-muted focus:outline-none focus:border-white/30"
              />
            </div>

            {/* Create button */}
            <div className="flex items-end">
              <button
                onClick={handleCreate}
                disabled={!formSymbol.trim() || !DB[formSymbol.toUpperCase().trim()] || !formThreshold}
                className="w-full flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-400 text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Zap className="w-4 h-4" />
                Create Alert
              </button>
            </div>
          </div>

          {/* Quick-fill current price */}
          {formSymbol && DB[formSymbol.toUpperCase().trim()] && (
            <div className="mt-3 flex items-center gap-2 text-xs text-text-muted">
              <span>
                Current price:{" "}
                <span className="font-mono text-white">
                  ${getPrice(formSymbol.toUpperCase().trim()).toFixed(2)}
                </span>
              </span>
              {getChange24h(formSymbol.toUpperCase().trim()) !== null && (
                <span
                  className={`font-mono ${
                    (getChange24h(formSymbol.toUpperCase().trim()) ?? 0) >= 0
                      ? "text-emerald-400"
                      : "text-red-400"
                  }`}
                >
                  {(getChange24h(formSymbol.toUpperCase().trim()) ?? 0) >= 0 ? "+" : ""}
                  {(getChange24h(formSymbol.toUpperCase().trim()) ?? 0).toFixed(2)}%
                </span>
              )}
            </div>
          )}
        </Card>
      )}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-3 top-2.5 w-4 h-4 text-text-muted" />
          <input
            type="text"
            placeholder="Search by symbol..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full bg-bg-elevated border border-border rounded-lg pl-9 pr-3 py-2 text-sm text-white placeholder:text-text-muted focus:outline-none focus:border-white/30"
          />
        </div>
        <div className="flex gap-1.5">
          {(["all", "active", "triggered", "disabled"] as const).map((s) => (
            <button
              key={s}
              onClick={() => setFilterStatus(s)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                filterStatus === s
                  ? "bg-white/10 text-white"
                  : "text-text-muted hover:text-white hover:bg-white/5"
              }`}
            >
              {s === "all" ? "All" : s.charAt(0).toUpperCase() + s.slice(1)}
            </button>
          ))}
        </div>
      </div>

      {/* Alert Monitor Table */}
      <Card padding="none">
        <div className="px-5 py-3 border-b border-border flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">Alert Monitor</h2>
          <span className="text-xs text-text-muted">
            {filtered.length} alert{filtered.length !== 1 ? "s" : ""}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-xs text-text-muted uppercase tracking-wider">
                <th className="text-left px-5 py-3 font-medium">Symbol</th>
                <th className="text-left px-5 py-3 font-medium">Condition</th>
                <th className="text-right px-5 py-3 font-medium">Threshold</th>
                <th className="text-right px-5 py-3 font-medium">Current Price</th>
                <th className="text-center px-5 py-3 font-medium">Status</th>
                <th className="text-left px-5 py-3 font-medium">Created</th>
                <th className="text-center px-5 py-3 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-12 text-center text-text-muted text-sm">
                    {alerts.length === 0
                      ? "No alerts yet. Create one to get started."
                      : "No alerts match your filters"}
                  </td>
                </tr>
              ) : (
                filtered.map((a) => {
                  const price = getPrice(a.symbol);
                  const change = getChange24h(a.symbol);
                  return (
                    <tr
                      key={a.id}
                      className={`border-b border-border/50 hover:bg-bg-elevated transition-colors ${
                        a.status === "triggered" ? "bg-yellow-500/[0.03]" : ""
                      }`}
                    >
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: tColor(a.symbol) }}
                          />
                          <TickerLink symbol={a.symbol} className="font-mono font-semibold text-white">
                            {a.symbol}
                          </TickerLink>
                        </div>
                      </td>
                      <td className="px-5 py-3 text-text-muted">
                        {CONDITION_LABELS[a.condition]}
                      </td>
                      <td className="px-5 py-3 text-right font-mono text-white">
                        {a.condition.includes("pct") ? `${a.threshold}%` : `$${a.threshold.toLocaleString()}`}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <div>
                          <span className="font-mono text-white">${price.toFixed(2)}</span>
                          {change !== null && (
                            <span
                              className={`ml-2 text-xs font-mono ${
                                change >= 0 ? "text-emerald-400" : "text-red-400"
                              }`}
                            >
                              {change >= 0 ? "+" : ""}
                              {change.toFixed(2)}%
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-5 py-3 text-center">
                        <StatusBadge status={a.status} enabled={a.enabled} />
                      </td>
                      <td className="px-5 py-3 text-text-muted text-xs">
                        {formatDate(a.createdAt)}
                      </td>
                      <td className="px-5 py-3">
                        <div className="flex items-center justify-center gap-1">
                          <button
                            onClick={() => handleToggle(a.id)}
                            className="p-1.5 rounded hover:bg-white/5 transition-colors"
                            title={a.enabled ? "Disable alert" : "Enable alert"}
                          >
                            {a.enabled ? (
                              <ToggleRight className="w-4 h-4 text-emerald-400" />
                            ) : (
                              <ToggleLeft className="w-4 h-4 text-text-muted" />
                            )}
                          </button>
                          <button
                            onClick={() => handleDelete(a.id)}
                            className="p-1.5 rounded hover:bg-red-500/10 transition-colors"
                            title="Delete alert"
                          >
                            <Trash2 className="w-4 h-4 text-text-muted hover:text-red-400" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Triggered History */}
      <Card padding="none">
        <div className="px-5 py-3 border-b border-border flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
            <History className="w-4 h-4 text-yellow-400" />
            Triggered History
          </h2>
          {history.length > 0 && (
            <button
              onClick={handleClearHistory}
              className="text-xs text-text-muted hover:text-red-400 transition-colors"
            >
              Clear History
            </button>
          )}
        </div>
        <div className="divide-y divide-border/50">
          {history.length === 0 ? (
            <div className="px-5 py-12 text-center text-text-muted text-sm">
              No triggered alerts yet
            </div>
          ) : (
            history.slice(0, 50).map((h, i) => (
              <div
                key={`${h.alertId}-${i}`}
                className="px-5 py-3 flex items-center justify-between hover:bg-bg-elevated transition-colors"
              >
                <div className="flex items-center gap-4">
                  <div className="p-1.5 rounded bg-yellow-500/10">
                    <BellRing className="w-4 h-4 text-yellow-400" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: tColor(h.symbol) }}
                      />
                      <TickerLink symbol={h.symbol} className="font-mono font-semibold text-white">
                        {h.symbol}
                      </TickerLink>
                      <span className="text-xs text-text-muted">
                        {conditionLabel(h.condition, h.threshold)}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="text-right">
                  <p className="font-mono text-sm text-yellow-400">
                    ${h.triggerPrice.toFixed(2)}
                  </p>
                  <p className="text-xs text-text-muted">{formatDate(h.triggeredAt)}</p>
                </div>
              </div>
            ))
          )}
        </div>
      </Card>
    </div>
  );
}
