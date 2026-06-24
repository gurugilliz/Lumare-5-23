"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import {
  Bell, BellRing, Plus, Trash2, ToggleLeft, ToggleRight,
  TrendingUp, TrendingDown, Activity, Zap, Target,
  CheckCircle2, X, ChevronDown, Search, Flame,
  RefreshCw, AlertTriangle, DollarSign, Building2,
  Compass, Globe,
} from "lucide-react";

// ─── Types ────────────────────────────────────────────────

type AlertType = "price_target" | "score_threshold" | "regime_change" | "congressional" | "yield_direction";

interface SmartAlert {
  id: string;
  type: AlertType;
  symbol: string;
  label: string;
  enabled: boolean;
  triggered: boolean;
  created_at: string;
  last_triggered: string | null;
  target_price?: number;
  threshold?: number;
  direction?: "above" | "below" | "rising" | "falling";
  target_regime?: string;
  politician?: string;
}

const ALERT_TYPE_CONFIG: Record<AlertType, { label: string; icon: React.ElementType; color: string; desc: string }> = {
  price_target:    { label: "Price Target",    icon: Target,     color: "#3b82f6", desc: "Alert when price crosses a level" },
  score_threshold: { label: "Signal Score",    icon: Zap,        color: "#f59e0b", desc: "Alert when signal score crosses threshold" },
  regime_change:   { label: "Regime Change",   icon: Globe,      color: "#8b5cf6", desc: "Alert when market regime changes" },
  congressional:   { label: "Congressional",   icon: Building2,  color: "#22c55e", desc: "Alert on new congressional trade filing" },
  yield_direction: { label: "Yield Direction", icon: Compass,    color: "#06b6d4", desc: "Alert when yields change direction" },
};

const REGIMES = ["RISK_ON", "RISK_OFF", "RANGE", "TREND", "EXPANSION", "CHAOTIC"];

// ─── Alert Card ───────────────────────────────────────────

function AlertCard({ alert, onDelete, onToggle }: {
  alert: SmartAlert;
  onDelete: (id: string) => void;
  onToggle: (id: string, enabled: boolean) => void;
}) {
  const cfg = ALERT_TYPE_CONFIG[alert.type];
  const Icon = cfg.icon;

  return (
    <div className={`rounded-xl p-4 border transition-all ${alert.triggered ? "border-amber-500/40" : alert.enabled ? "border-[#1a1a1a]" : "border-[#111] opacity-50"}`}
         style={{ background: alert.triggered ? "#0d0c08" : "#0a0a0a" }}>
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
             style={{ background: `${cfg.color}15` }}>
          <Icon size={16} style={{ color: cfg.color }} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold text-sm text-white">{alert.label || cfg.label}</span>
            {alert.symbol && (
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#1a1a1a] text-gray-400">{alert.symbol}</span>
            )}
            {alert.triggered && (
              <span className="text-[9px] font-mono font-bold px-2 py-0.5 rounded bg-amber-500/20 text-amber-400 flex items-center gap-1">
                <BellRing size={9} /> TRIGGERED
              </span>
            )}
          </div>
          <p className="text-[11px] text-gray-500 mt-0.5">
            {alert.type === "price_target" && `${alert.symbol} ${alert.direction} $${alert.target_price?.toFixed(2)}`}
            {alert.type === "score_threshold" && `${alert.symbol} score ${alert.direction} ${alert.threshold}`}
            {alert.type === "regime_change" && `Market enters ${alert.target_regime}`}
            {alert.type === "congressional" && `Congressional filing${alert.politician ? ` from ${alert.politician}` : ""}${alert.symbol ? ` for ${alert.symbol}` : ""}`}
            {alert.type === "yield_direction" && `Yields turn ${alert.direction}`}
          </p>
          {alert.last_triggered && (
            <p className="text-[9px] text-amber-400/70 mt-1">
              Last fired: {new Date(alert.last_triggered).toLocaleString()}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button onClick={() => onToggle(alert.id, !alert.enabled)} className="text-gray-600 hover:text-white transition-colors">
            {alert.enabled ? <ToggleRight size={18} className="text-green-400" /> : <ToggleLeft size={18} />}
          </button>
          <button onClick={() => onDelete(alert.id)} className="text-gray-700 hover:text-red-400 transition-colors">
            <Trash2 size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Create Alert Form ────────────────────────────────────

function CreateAlertForm({ onCreated, onClose }: { onCreated: () => void; onClose: () => void }) {
  const [type, setType] = useState<AlertType>("price_target");
  const [symbol, setSymbol] = useState("SPY");
  const [label, setLabel] = useState("");
  const [targetPrice, setTargetPrice] = useState("");
  const [direction, setDirection] = useState<"above" | "below" | "rising" | "falling">("above");
  const [threshold, setThreshold] = useState("65");
  const [targetRegime, setTargetRegime] = useState("RISK_OFF");
  const [politician, setPolitician] = useState("");
  const [saving, setSaving] = useState(false);

  const handleCreate = async () => {
    setSaving(true);
    const body: Record<string, unknown> = {
      type, symbol: symbol.toUpperCase(), label,
      direction, target_regime: targetRegime, politician,
    };
    if (type === "price_target") body.target_price = parseFloat(targetPrice);
    if (type === "score_threshold") body.threshold = parseFloat(threshold);

    await apiFetch("/api/alerts", { method: "POST", body: JSON.stringify(body) });
    setSaving(false);
    onCreated();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.8)" }}>
      <div className="rounded-2xl p-6 w-full max-w-md border border-[#2a2a2a]" style={{ background: "#0d0d0d" }}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-semibold text-white flex items-center gap-2">
            <Plus size={14} className="text-green-400" /> New Smart Alert
          </h3>
          <button onClick={onClose} className="text-gray-600 hover:text-white"><X size={16} /></button>
        </div>

        {/* Type selector */}
        <div className="grid grid-cols-2 gap-2 mb-4">
          {(Object.entries(ALERT_TYPE_CONFIG) as [AlertType, typeof ALERT_TYPE_CONFIG[AlertType]][]).map(([t, cfg]) => {
            const Icon = cfg.icon;
            return (
              <button
                key={t}
                onClick={() => setType(t)}
                className={`flex items-center gap-2 p-3 rounded-xl text-xs font-medium border transition-all ${
                  type === t ? "border-opacity-50" : "border-[#1a1a1a] text-gray-500"
                }`}
                style={type === t ? { borderColor: `${cfg.color}50`, background: `${cfg.color}10`, color: cfg.color } : {}}
              >
                <Icon size={12} />
                {cfg.label}
              </button>
            );
          })}
        </div>

        {/* Symbol */}
        {["price_target", "score_threshold", "congressional"].includes(type) && (
          <div className="mb-3">
            <label className="text-[10px] text-gray-500 font-mono uppercase mb-1 block">Symbol</label>
            <input value={symbol} onChange={e => setSymbol(e.target.value.toUpperCase())}
              className="w-full px-3 py-2 rounded-lg text-sm font-mono text-white border border-[#2a2a2a] bg-[#111] focus:outline-none focus:border-blue-500/50" />
          </div>
        )}

        {/* Type-specific fields */}
        {type === "price_target" && (
          <div className="flex gap-2 mb-3">
            <div className="flex-1">
              <label className="text-[10px] text-gray-500 font-mono uppercase mb-1 block">Target Price</label>
              <input type="number" value={targetPrice} onChange={e => setTargetPrice(e.target.value)} placeholder="280.00"
                className="w-full px-3 py-2 rounded-lg text-sm font-mono text-white border border-[#2a2a2a] bg-[#111] focus:outline-none focus:border-blue-500/50" />
            </div>
            <div>
              <label className="text-[10px] text-gray-500 font-mono uppercase mb-1 block">Direction</label>
              <select value={direction} onChange={e => setDirection(e.target.value as "above" | "below")}
                className="px-3 py-2 rounded-lg text-sm text-white border border-[#2a2a2a] bg-[#111] focus:outline-none">
                <option value="above">Above ↑</option>
                <option value="below">Below ↓</option>
              </select>
            </div>
          </div>
        )}

        {type === "score_threshold" && (
          <div className="flex gap-2 mb-3">
            <div className="flex-1">
              <label className="text-[10px] text-gray-500 font-mono uppercase mb-1 block">Score Threshold</label>
              <input type="number" value={threshold} onChange={e => setThreshold(e.target.value)} min="0" max="100"
                className="w-full px-3 py-2 rounded-lg text-sm font-mono text-white border border-[#2a2a2a] bg-[#111] focus:outline-none focus:border-blue-500/50" />
            </div>
            <div>
              <label className="text-[10px] text-gray-500 font-mono uppercase mb-1 block">Direction</label>
              <select value={direction} onChange={e => setDirection(e.target.value as "above" | "below")}
                className="px-3 py-2 rounded-lg text-sm text-white border border-[#2a2a2a] bg-[#111] focus:outline-none">
                <option value="above">Crosses above</option>
                <option value="below">Drops below</option>
              </select>
            </div>
          </div>
        )}

        {type === "regime_change" && (
          <div className="mb-3">
            <label className="text-[10px] text-gray-500 font-mono uppercase mb-1 block">Alert when regime becomes</label>
            <select value={targetRegime} onChange={e => setTargetRegime(e.target.value)}
              className="w-full px-3 py-2 rounded-lg text-sm text-white border border-[#2a2a2a] bg-[#111] focus:outline-none">
              {REGIMES.map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
        )}

        {type === "congressional" && (
          <div className="mb-3">
            <label className="text-[10px] text-gray-500 font-mono uppercase mb-1 block">Politician (optional)</label>
            <input value={politician} onChange={e => setPolitician(e.target.value)} placeholder="e.g. Nancy Pelosi"
              className="w-full px-3 py-2 rounded-lg text-sm text-white border border-[#2a2a2a] bg-[#111] focus:outline-none focus:border-blue-500/50" />
          </div>
        )}

        {type === "yield_direction" && (
          <div className="mb-3">
            <label className="text-[10px] text-gray-500 font-mono uppercase mb-1 block">Alert when yields are</label>
            <select value={direction} onChange={e => setDirection(e.target.value as "rising" | "falling")}
              className="w-full px-3 py-2 rounded-lg text-sm text-white border border-[#2a2a2a] bg-[#111] focus:outline-none">
              <option value="rising">Rising ↑ (RISK-OFF signal)</option>
              <option value="falling">Falling ↓ (RISK-ON signal)</option>
            </select>
          </div>
        )}

        {/* Label */}
        <div className="mb-4">
          <label className="text-[10px] text-gray-500 font-mono uppercase mb-1 block">Custom Label (optional)</label>
          <input value={label} onChange={e => setLabel(e.target.value)} placeholder="e.g. TSLA support entry"
            className="w-full px-3 py-2 rounded-lg text-sm text-white border border-[#2a2a2a] bg-[#111] focus:outline-none focus:border-blue-500/50" />
        </div>

        <div className="flex gap-2">
          <button onClick={onClose} className="flex-1 py-2.5 rounded-xl text-sm text-gray-400 border border-[#2a2a2a] hover:border-[#3a3a3a] transition-colors">
            Cancel
          </button>
          <button
            onClick={handleCreate}
            disabled={saving}
            className="flex-1 py-2.5 rounded-xl text-sm font-semibold text-white transition-all"
            style={{ background: "linear-gradient(135deg, #22c55e, #16a34a)" }}
          >
            {saving ? "Creating..." : "Create Alert"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────

export default function AlertsPage() {
  const [alerts, setAlerts] = useState<SmartAlert[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [checking, setChecking] = useState(false);
  const [lastCheck, setLastCheck] = useState<string | null>(null);
  const [triggered, setTriggered] = useState<SmartAlert[]>([]);
  const [filterType, setFilterType] = useState<AlertType | "all">("all");

  const fetchAlerts = useCallback(async () => {
    const data = await apiFetch<{ alerts: SmartAlert[] }>("/api/alerts");
    if (data?.alerts) setAlerts(data.alerts);
  }, []);

  const checkAlerts = useCallback(async () => {
    setChecking(true);
    const data = await apiFetch<{ triggered: SmartAlert[]; timestamp: string }>("/api/alerts/check");
    if (data) {
      setTriggered(data.triggered);
      setLastCheck(data.timestamp);
      await fetchAlerts();
    }
    setChecking(false);
  }, [fetchAlerts]);

  const deleteAlert = async (id: string) => {
    await apiFetch(`/api/alerts/${id}`, { method: "DELETE" });
    await fetchAlerts();
  };

  const toggleAlert = async (id: string, enabled: boolean) => {
    await apiFetch(`/api/alerts/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    });
    await fetchAlerts();
  };

  useEffect(() => {
    fetchAlerts();
    const interval = setInterval(checkAlerts, 30_000);
    return () => clearInterval(interval);
  }, [fetchAlerts, checkAlerts]);

  const filtered = filterType === "all" ? alerts : alerts.filter(a => a.type === filterType);
  const enabledCount = alerts.filter(a => a.enabled).length;
  const triggeredCount = alerts.filter(a => a.triggered).length;

  return (
    <div className="p-4 lg:p-8 max-w-4xl mx-auto space-y-6 min-h-screen" style={{ background: "#050505" }}>
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <Bell size={20} className="text-amber-400" />
            Smart Alerts
          </h1>
          <p className="text-xs text-gray-500 mt-1">
            Regime changes · Signal thresholds · Price targets · Congressional filings · Yield direction
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={checkAlerts}
            disabled={checking}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs text-gray-400 hover:text-white transition-colors border border-[#1a1a1a]"
          >
            <RefreshCw size={12} className={checking ? "animate-spin" : ""} />
            {checking ? "Checking..." : "Check Now"}
          </button>
          <button
            onClick={() => setShowCreate(true)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold text-white transition-all"
            style={{ background: "linear-gradient(135deg, #22c55e, #16a34a)" }}
          >
            <Plus size={12} />
            New Alert
          </button>
        </div>
      </div>

      {/* Stats row */}
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: "Total Alerts", value: alerts.length, color: "#3b82f6" },
          { label: "Active", value: enabledCount, color: "#22c55e" },
          { label: "Triggered", value: triggeredCount, color: "#f59e0b" },
        ].map(({ label, value, color }) => (
          <div key={label} className="rounded-xl p-3 border border-[#1a1a1a] bg-[#0a0a0a] text-center">
            <p className="text-[9px] font-mono text-gray-600 uppercase">{label}</p>
            <p className="text-xl font-bold font-mono mt-1" style={{ color }}>{value}</p>
          </div>
        ))}
      </div>

      {/* Last check */}
      {lastCheck && (
        <p className="text-[10px] text-gray-700 font-mono">
          Last checked: {new Date(lastCheck).toLocaleTimeString()} · Auto-checks every 30s
        </p>
      )}

      {/* Triggered banner */}
      {triggered.length > 0 && (
        <div className="rounded-xl p-4 border border-amber-500/30 bg-amber-500/5">
          <div className="flex items-center gap-2 mb-2">
            <BellRing size={14} className="text-amber-400" />
            <span className="text-sm font-semibold text-amber-400">{triggered.length} alert{triggered.length > 1 ? "s" : ""} triggered</span>
          </div>
          {triggered.map((t, i) => (
            <p key={i} className="text-xs text-gray-300 mb-1">
              <span className="text-amber-400 font-mono">{t.symbol || t.type}</span> — {t.label || ALERT_TYPE_CONFIG[t.type].label}
            </p>
          ))}
        </div>
      )}

      {/* Filter tabs */}
      <div className="flex items-center gap-1 flex-wrap">
        <button onClick={() => setFilterType("all")}
          className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${filterType === "all" ? "bg-[#1a1a1a] text-white" : "text-gray-600 hover:text-gray-400"}`}>
          All ({alerts.length})
        </button>
        {(Object.entries(ALERT_TYPE_CONFIG) as [AlertType, typeof ALERT_TYPE_CONFIG[AlertType]][]).map(([t, cfg]) => {
          const count = alerts.filter(a => a.type === t).length;
          if (count === 0) return null;
          return (
            <button key={t} onClick={() => setFilterType(t)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${filterType === t ? "bg-[#1a1a1a] text-white" : "text-gray-600 hover:text-gray-400"}`}>
              {cfg.label} ({count})
            </button>
          );
        })}
      </div>

      {/* Alert list */}
      {filtered.length === 0 ? (
        <div className="rounded-2xl p-12 text-center border border-[#1a1a1a] bg-[#0a0a0a]">
          <Bell size={32} className="text-gray-700 mx-auto mb-3" />
          <p className="text-sm font-semibold text-gray-400 mb-1">No alerts yet</p>
          <p className="text-xs text-gray-600 mb-4">
            Get notified when the market moves your way — regime changes, score thresholds, price targets, congressional filings, and more.
          </p>
          <button onClick={() => setShowCreate(true)}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold text-white mx-auto"
            style={{ background: "linear-gradient(135deg, #22c55e, #16a34a)" }}>
            <Plus size={12} />
            Create Your First Alert
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((alert) => (
            <AlertCard key={alert.id} alert={alert} onDelete={deleteAlert} onToggle={toggleAlert} />
          ))}
        </div>
      )}

      {/* Quick-create suggestions */}
      <div>
        <p className="text-[10px] text-gray-600 font-mono uppercase mb-2">Quick Create</p>
        <div className="flex flex-wrap gap-2">
          {[
            { label: "RISK_OFF regime", type: "regime_change" as AlertType, target_regime: "RISK_OFF", symbol: "" },
            { label: "Yields rising", type: "yield_direction" as AlertType, direction: "rising", symbol: "" },
            { label: "Nancy Pelosi files", type: "congressional" as AlertType, politician: "Nancy Pelosi", symbol: "" },
            { label: "SPY score > 70", type: "score_threshold" as AlertType, threshold: 70, symbol: "SPY", direction: "above" },
          ].map((preset, i) => (
            <button
              key={i}
              onClick={async () => {
                await apiFetch("/api/alerts", { method: "POST", body: JSON.stringify({ ...preset, label: preset.label }) });
                await fetchAlerts();
              }}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-mono border border-[#2a2a2a] text-gray-500 hover:text-white hover:border-[#3a3a3a] transition-colors"
            >
              <Plus size={10} />
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {showCreate && (
        <CreateAlertForm onCreated={fetchAlerts} onClose={() => setShowCreate(false)} />
      )}
    </div>
  );
}
