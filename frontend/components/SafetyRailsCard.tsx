/**
 * SafetyRailsCard — live view + edit of the guardrails that govern every
 * paper and live order. Backed by config/safety_rails.json via
 * GET/PUT /api/orders/safety.
 *
 * Drop into any settings/risk tab. Stateless externally — reads + writes
 * fresh each time.
 */
"use client";

import { useEffect, useState, useCallback } from "react";
import {
  Shield, Loader2, CheckCircle2, AlertTriangle, Save,
} from "lucide-react";
import { apiFetch, API_BASE } from "@/lib/api";
import { useToast } from "@/components/Toast";

interface SafetyRails {
  per_trade_notional_max: number;
  daily_loss_cap: number;
  daily_trade_count_max: number;
  symbol_block_list: string[];
  live_enabled: boolean;
  circuit_breaker: boolean;
  notes?: string;
}

export function SafetyRailsCard() {
  const toast = useToast();
  const [rails, setRails] = useState<SafetyRails | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState<Partial<SafetyRails>>({});

  const load = useCallback(async () => {
    setLoading(true);
    const res = await apiFetch<{ rails: SafetyRails }>("/api/orders/safety");
    if (res?.rails) {
      setRails(res.rails);
      setDirty({});
    }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const edit = <K extends keyof SafetyRails>(key: K, value: SafetyRails[K]) => {
    setDirty(d => ({ ...d, [key]: value }));
  };

  const save = useCallback(async () => {
    if (!rails || !Object.keys(dirty).length) return;
    setSaving(true);
    const res = await fetch(`${API_BASE}/api/orders/safety`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dirty),
    });
    if (res.ok) {
      const body = await res.json();
      setRails(body.rails);
      setDirty({});
      toast.success("Safety rails updated", Object.keys(dirty).join(", "));
    } else {
      toast.error("Failed to save rails", `HTTP ${res.status}`);
    }
    setSaving(false);
  }, [rails, dirty, toast]);

  if (loading) {
    return (
      <div className="bg-bg-card rounded-xl border border-white/[0.04] p-4 flex items-center gap-2">
        <Loader2 size={14} className="animate-spin text-white/40" />
        <span className="text-xs text-white/40 font-mono">Loading safety rails...</span>
      </div>
    );
  }

  if (!rails) {
    return (
      <div className="bg-bg-card rounded-xl border border-amber-500/25 p-4 flex items-center gap-2">
        <AlertTriangle size={14} className="text-amber-400" />
        <span className="text-xs text-amber-400 font-mono">
          Could not load safety rails — check API is running.
        </span>
      </div>
    );
  }

  const v = (k: keyof SafetyRails) => (dirty[k] !== undefined ? dirty[k] : rails[k]);
  const hasChanges = Object.keys(dirty).length > 0;

  return (
    <div className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-5 py-3 border-b border-white/[0.04]">
        <div className="flex items-center gap-2">
          <Shield size={14} className="text-[#8b5cf6]" />
          <h3 className="font-heading text-sm font-semibold text-white">Live Safety Rails</h3>
          <span className="text-[10px] font-mono uppercase tracking-wider text-white/40">
            enforced on every order
          </span>
        </div>
        {hasChanges && (
          <button
            onClick={save}
            disabled={saving}
            className="flex items-center gap-1 px-3 py-1.5 rounded bg-[#22c55e]/15 border border-[#22c55e]/40 text-[#22c55e] text-xs font-mono hover:bg-[#22c55e]/25 disabled:opacity-50 transition-colors"
          >
            {saving ? <Loader2 size={11} className="animate-spin" /> : <Save size={11} />}
            Save {Object.keys(dirty).length} change{Object.keys(dirty).length > 1 ? "s" : ""}
          </button>
        )}
      </div>

      {/* Master toggles */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-0 border-b border-white/[0.04]">
        <MasterToggle
          label="Live Trading"
          description="Master kill switch for all live orders. Paper orders unaffected."
          checked={!!v("live_enabled")}
          onChange={(c) => edit("live_enabled", c)}
          danger
        />
        <MasterToggle
          label="Circuit Breaker"
          description="Blocks ALL orders (paper + live) immediately. Flip after regret."
          checked={!!v("circuit_breaker")}
          onChange={(c) => edit("circuit_breaker", c)}
          danger
        />
      </div>

      {/* Numeric caps */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-0">
        <NumericField
          label="Per-Trade Notional Cap"
          unit="$"
          value={v("per_trade_notional_max") as number}
          onChange={(n) => edit("per_trade_notional_max", n)}
          help="Single order notional ≤ this"
        />
        <NumericField
          label="Daily Loss Cap"
          unit="$"
          value={v("daily_loss_cap") as number}
          onChange={(n) => edit("daily_loss_cap", n)}
          help="Block new orders when realized P&L today ≤ this (negative)"
        />
        <NumericField
          label="Daily Trade Count Cap"
          unit="orders"
          value={v("daily_trade_count_max") as number}
          onChange={(n) => edit("daily_trade_count_max", n)}
          help="Max fills per day"
        />
      </div>

      {rails.notes && (
        <div className="px-5 py-2 border-t border-white/[0.04] bg-bg-card">
          <p className="text-[10px] text-white/40 font-mono leading-relaxed">{rails.notes}</p>
        </div>
      )}
    </div>
  );
}


function MasterToggle({
  label, description, checked, onChange, danger,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (c: boolean) => void;
  danger?: boolean;
}) {
  const activeColor = danger ? "#e05252" : "#22c55e";
  return (
    <div className="px-5 py-3 border-r border-white/[0.04] last:border-r-0 flex items-start gap-3">
      <button
        onClick={() => onChange(!checked)}
        role="switch"
        aria-checked={checked}
        className="mt-0.5 relative w-10 h-6 rounded-full flex-shrink-0 transition-colors"
        style={{
          backgroundColor: checked ? `${activeColor}` : "#333",
        }}
      >
        <span
          className="absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform"
          style={{
            transform: checked ? "translateX(16px)" : "translateX(0)",
          }}
        />
      </button>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-xs font-mono font-semibold text-white">{label}</span>
          <span
            className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded"
            style={{
              backgroundColor: checked ? `${activeColor}20` : "rgba(255,255,255,0.05)",
              color: checked ? activeColor : "rgba(255,255,255,0.4)",
            }}
          >
            {checked ? "ON" : "OFF"}
          </span>
        </div>
        <p className="text-[10px] text-white/40 mt-0.5 leading-relaxed">{description}</p>
      </div>
    </div>
  );
}


function NumericField({
  label, value, onChange, unit, help,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  unit: string;
  help: string;
}) {
  return (
    <div className="px-5 py-3 border-r border-white/[0.04] last:border-r-0">
      <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono mb-1">
        {label}
      </p>
      <div className="flex items-baseline gap-1">
        {unit === "$" && <span className="text-white/40 text-xs font-mono">$</span>}
        <input
          type="number"
          value={value}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          className="flex-1 bg-transparent text-white font-mono text-sm font-semibold outline-none border-b border-white/[0.08] focus:border-[#8b5cf6]/40 transition-colors pb-0.5"
        />
        {unit !== "$" && <span className="text-white/40 text-[10px] font-mono ml-1">{unit}</span>}
      </div>
      <p className="text-[10px] text-white/40 mt-1 leading-relaxed">{help}</p>
    </div>
  );
}
