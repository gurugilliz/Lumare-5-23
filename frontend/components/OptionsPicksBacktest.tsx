"use client";

import { useEffect, useState, useCallback } from "react";
import {
  BarChart3, CheckCircle2, XCircle, Clock, Loader2, RefreshCw,
  TrendingUp, TrendingDown, AlertCircle, ChevronDown, ChevronUp,
  Plus, X, Zap,
} from "lucide-react";
import { apiFetch } from "@/lib/api";

/* ── Types ─────────────────────────────────────────────── */

interface OptionsPick {
  id: number;
  pick_id: string;
  ticker: string;
  option_type: string;
  is_otm: number;
  strike: number;
  expiry: string;
  dte_at_log: number;
  score: number;
  mid_price: number;
  underlying_price: number;
  delta: number | null;
  gamma: number | null;
  theta: number | null;
  vega: number | null;
  iv: number | null;
  iv_rank: number | null;
  volume: number | null;
  open_interest: number | null;
  breakeven: number | null;
  score_breakdown: string | null;
  logged_at: string;
  status: "OPEN" | "WIN" | "LOSS" | "EXPIRED" | "CANCELLED";
  exit_price: number | null;
  exit_underlying_price: number | null;
  resolved_at: string | null;
  pnl_pct: number | null;
  notes: string | null;
  source?: string | null;
  option_ticker?: string | null;
  last_mark_price?: number | null;
  last_mark_pnl_pct?: number | null;
  last_marked_at?: string | null;
}

interface TierStats {
  label: string;
  total: number;
  wins: number;
  win_rate: number | null;
  avg_return_pct: number | null;
}

interface PicksStats {
  total_picks: number;
  open: number;
  resolved: number;
  wins: number;
  losses: number;
  expired: number;
  win_rate: number | null;
  avg_return_pct: number | null;
  by_score_tier: Record<string, TierStats>;
  per_ticker: Record<string, {
    total: number;
    resolved: number;
    wins: number;
    win_rate: number | null;
    avg_return_pct: number | null;
  }>;
}

/* ── Log Modal ──────────────────────────────────────────── */

interface LogModalProps {
  onClose: () => void;
  onLogged: () => void;
}

function LogPickModal({ onClose, onLogged }: LogModalProps) {
  const [form, setForm] = useState({
    ticker: "", option_type: "CALL", is_otm: true,
    strike: "", expiry: "", dte_at_log: "",
    score: "", mid_price: "", underlying_price: "",
    delta: "", gamma: "", theta: "", vega: "",
    iv: "", iv_rank: "", volume: "", open_interest: "",
    breakeven: "", notes: "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const f = (field: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm(prev => ({ ...prev, [field]: e.target.value }));

  const submit = async () => {
    if (!form.ticker || !form.strike || !form.expiry || !form.score || !form.mid_price || !form.underlying_price) {
      setError("Ticker, strike, expiry, score, mid price, and underlying price are required.");
      return;
    }
    setSaving(true);
    setError(null);
    const payload: Record<string, unknown> = {
      ticker: form.ticker.toUpperCase(),
      option_type: form.option_type,
      is_otm: form.is_otm,
      strike: parseFloat(form.strike),
      expiry: form.expiry,
      dte_at_log: parseInt(form.dte_at_log) || 0,
      score: parseFloat(form.score),
      mid_price: parseFloat(form.mid_price),
      underlying_price: parseFloat(form.underlying_price),
    };
    const optionals = ["delta","gamma","theta","vega","iv","iv_rank","volume","open_interest","breakeven"] as const;
    for (const k of optionals) {
      if (form[k]) payload[k] = parseFloat(form[k]);
    }
    if (form.notes) payload.notes = form.notes;

    const res = await apiFetch("/api/options/picks/log", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    setSaving(false);
    if (res) {
      onLogged();
      onClose();
    } else {
      setError("Failed to log pick. Check the API.");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="bg-[#0f1117] border border-white/[0.08] rounded-2xl w-full max-w-lg mx-4 overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.06]">
          <div className="flex items-center gap-2">
            <Plus size={14} className="text-[#8b5cf6]" />
            <span className="font-heading text-sm font-semibold text-white">Log Options Pick</span>
          </div>
          <button onClick={onClose} className="text-white/40 hover:text-white transition-colors">
            <X size={14} />
          </button>
        </div>
        <div className="p-5 space-y-4 max-h-[70vh] overflow-y-auto">
          {error && (
            <div className="text-xs text-[#e05252] bg-[#e05252]/10 border border-[#e05252]/20 rounded px-3 py-2">
              {error}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Ticker *" value={form.ticker} onChange={f("ticker")} placeholder="NVDA" />
            <div>
              <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono mb-1">Type *</p>
              <select value={form.option_type} onChange={f("option_type")}
                className="w-full bg-white/[0.04] border border-white/[0.08] rounded px-2 py-1.5 text-xs font-mono text-white">
                <option>CALL</option>
                <option>PUT</option>
              </select>
            </div>
            <Field label="Strike *" value={form.strike} onChange={f("strike")} placeholder="220" type="number" />
            <Field label="Expiry *" value={form.expiry} onChange={f("expiry")} placeholder="2025-07-17" />
            <Field label="DTE" value={form.dte_at_log} onChange={f("dte_at_log")} placeholder="23" type="number" />
            <Field label="Score * (0-100)" value={form.score} onChange={f("score")} placeholder="90" type="number" />
            <Field label="Mid Price *" value={form.mid_price} onChange={f("mid_price")} placeholder="1.48" type="number" />
            <Field label="Underlying Price *" value={form.underlying_price} onChange={f("underlying_price")} placeholder="198.50" type="number" />
            <Field label="Delta" value={form.delta} onChange={f("delta")} placeholder="0.16" type="number" />
            <Field label="Gamma" value={form.gamma} onChange={f("gamma")} placeholder="1.305" type="number" />
            <Field label="Theta/d" value={form.theta} onChange={f("theta")} placeholder="-0.10" type="number" />
            <Field label="Vega/1%" value={form.vega} onChange={f("vega")} placeholder="0.12" type="number" />
            <Field label="IV %" value={form.iv} onChange={f("iv")} placeholder="37" type="number" />
            <Field label="IV Rank" value={form.iv_rank} onChange={f("iv_rank")} placeholder="40" type="number" />
            <Field label="Volume" value={form.volume} onChange={f("volume")} placeholder="33725" type="number" />
            <Field label="Open Interest" value={form.open_interest} onChange={f("open_interest")} placeholder="79500" type="number" />
            <Field label="Breakeven" value={form.breakeven} onChange={f("breakeven")} placeholder="221.48" type="number" />
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono mb-1">Notes</p>
            <textarea
              value={form.notes}
              onChange={f("notes")}
              rows={2}
              placeholder="Why this pick?"
              className="w-full bg-white/[0.04] border border-white/[0.08] rounded px-2 py-1.5 text-xs font-mono text-white resize-none"
            />
          </div>
        </div>
        <div className="px-5 py-4 border-t border-white/[0.06] flex justify-end gap-2">
          <button onClick={onClose} className="px-3 py-1.5 text-xs font-mono text-white/50 hover:text-white transition-colors">
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={saving}
            className="px-4 py-1.5 bg-[#8b5cf6] hover:bg-[#7c3aed] text-white text-xs font-mono font-semibold rounded transition-colors disabled:opacity-50 flex items-center gap-1.5"
          >
            {saving && <Loader2 size={11} className="animate-spin" />}
            Log Pick
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Resolve Modal ──────────────────────────────────────── */

interface ResolveModalProps {
  pick: OptionsPick;
  onClose: () => void;
  onResolved: () => void;
}

function ResolveModal({ pick, onClose, onResolved }: ResolveModalProps) {
  const [status, setStatus] = useState("WIN");
  const [exitPrice, setExitPrice] = useState("");
  const [exitUnderlying, setExitUnderlying] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    setSaving(true);
    const payload: Record<string, unknown> = { status };
    if (exitPrice) payload.exit_price = parseFloat(exitPrice);
    if (exitUnderlying) payload.exit_underlying_price = parseFloat(exitUnderlying);
    if (notes) payload.notes = notes;

    const res = await apiFetch(`/api/options/picks/${pick.pick_id}/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    setSaving(false);
    if (res) { onResolved(); onClose(); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="bg-[#0f1117] border border-white/[0.08] rounded-2xl w-full max-w-sm mx-4 overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.06]">
          <span className="font-heading text-sm font-semibold text-white">
            Resolve {pick.ticker} {pick.option_type} ${pick.strike}
          </span>
          <button onClick={onClose} className="text-white/40 hover:text-white transition-colors">
            <X size={14} />
          </button>
        </div>
        <div className="p-5 space-y-3">
          <div>
            <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono mb-1">Outcome</p>
            <div className="flex gap-2">
              {(["WIN","LOSS","EXPIRED","CANCELLED"] as const).map(s => (
                <button key={s} onClick={() => setStatus(s)}
                  className={`flex-1 py-1.5 text-[10px] font-mono font-bold rounded border transition-colors ${
                    status === s
                      ? s === "WIN" ? "bg-[#22c55e]/20 border-[#22c55e]/50 text-[#22c55e]"
                        : s === "LOSS" ? "bg-[#e05252]/20 border-[#e05252]/50 text-[#e05252]"
                        : "bg-white/10 border-white/20 text-white"
                      : "bg-transparent border-white/[0.08] text-white/40 hover:border-white/20"
                  }`}>
                  {s}
                </button>
              ))}
            </div>
          </div>
          <Field label="Exit Option Price" value={exitPrice} onChange={e => setExitPrice(e.target.value)} placeholder={`entry: $${pick.mid_price.toFixed(2)}`} type="number" />
          <Field label="Exit Underlying Price" value={exitUnderlying} onChange={e => setExitUnderlying(e.target.value)} placeholder={`entry: $${pick.underlying_price.toFixed(2)}`} type="number" />
          <div>
            <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono mb-1">Notes</p>
            <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2}
              className="w-full bg-white/[0.04] border border-white/[0.08] rounded px-2 py-1.5 text-xs font-mono text-white resize-none" />
          </div>
          {exitPrice && (
            <div className="text-xs font-mono text-white/60">
              Est. P&L:{" "}
              <span className={parseFloat(exitPrice) >= pick.mid_price ? "text-[#22c55e]" : "text-[#e05252]"}>
                {(((parseFloat(exitPrice) - pick.mid_price) / pick.mid_price) * 100).toFixed(1)}%
              </span>
            </div>
          )}
        </div>
        <div className="px-5 py-4 border-t border-white/[0.06] flex justify-end gap-2">
          <button onClick={onClose} className="px-3 py-1.5 text-xs font-mono text-white/50 hover:text-white transition-colors">Cancel</button>
          <button onClick={submit} disabled={saving}
            className="px-4 py-1.5 bg-[#8b5cf6] hover:bg-[#7c3aed] text-white text-xs font-mono font-semibold rounded transition-colors disabled:opacity-50 flex items-center gap-1.5">
            {saving && <Loader2 size={11} className="animate-spin" />}
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Field helper ───────────────────────────────────────── */

function Field({ label, value, onChange, placeholder, type = "text" }: {
  label: string; value: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  placeholder?: string; type?: string;
}) {
  return (
    <div>
      <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono mb-1">{label}</p>
      <input
        type={type}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        className="w-full bg-white/[0.04] border border-white/[0.08] rounded px-2 py-1.5 text-xs font-mono text-white placeholder:text-white/20"
      />
    </div>
  );
}

/* ── Status badge ───────────────────────────────────────── */

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    OPEN: "text-amber-400 bg-amber-400/10 border-amber-400/20",
    WIN: "text-[#22c55e] bg-[#22c55e]/10 border-[#22c55e]/20",
    LOSS: "text-[#e05252] bg-[#e05252]/10 border-[#e05252]/20",
    EXPIRED: "text-white/40 bg-white/[0.04] border-white/[0.08]",
    CANCELLED: "text-white/30 bg-transparent border-white/[0.06]",
  };
  return (
    <span className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded border ${map[status] ?? ""}`}>
      {status}
    </span>
  );
}

/* ── Score badge ────────────────────────────────────────── */

function ScoreBadge({ score }: { score: number }) {
  const color = score >= 80 ? "#22c55e" : score >= 60 ? "#f59e0b" : "#e05252";
  return (
    <span className="font-mono font-bold text-sm" style={{ color }}>{Math.round(score)}</span>
  );
}

/* ── Main component ─────────────────────────────────────── */

export function OptionsPicksBacktest() {
  const [picks, setPicks] = useState<OptionsPick[]>([]);
  const [stats, setStats] = useState<PicksStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [showLogModal, setShowLogModal] = useState(false);
  const [resolvePick, setResolvePick] = useState<OptionsPick | null>(null);
  const [expandedTickers, setExpandedTickers] = useState(false);
  const [running, setRunning] = useState<"log" | "resolve" | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [picksRes, statsRes] = await Promise.all([
      apiFetch<{ picks: OptionsPick[]; total: number }>("/api/options/picks?limit=500"),
      apiFetch<PicksStats>("/api/options/picks/stats"),
    ]);
    if (picksRes) setPicks(picksRes.picks);
    if (statsRes) setStats(statsRes);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const filtered = picks.filter(p =>
    statusFilter === "ALL" ? true : p.status === statusFilter
  );

  const fmtDate = (s: string) => s ? new Date(s).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit" }) : "—";
  const fmtPct = (v: number | null | undefined) => v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;
  const fmtWR = (v: number | null | undefined) => v == null ? "—" : `${(v * 100).toFixed(1)}%`;

  return (
    <div className="space-y-4 mt-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <BarChart3 size={16} className="text-[#8b5cf6]" />
          <h2 className="font-heading text-lg font-semibold text-white">Options Picks Backtest</h2>
          <span className="text-[10px] font-mono uppercase tracking-wider text-white/40 bg-white/[0.04] px-2 py-0.5 rounded">
            verifiable track record
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={async () => { setRunning("log"); await apiFetch("/api/options/picks/run-now", { method: "POST" }); await load(); setRunning(null); }}
            disabled={running !== null}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-[#22c55e]/15 hover:bg-[#22c55e]/25 border border-[#22c55e]/25 text-[#22c55e] text-xs font-mono font-semibold rounded transition-colors disabled:opacity-50"
            title="Generate today's Best OTM Calls from real data and auto-log them"
          >
            {running === "log" ? <Loader2 size={11} className="animate-spin" /> : <Zap size={11} />} Run picks now
          </button>
          <button
            onClick={async () => { setRunning("resolve"); await apiFetch("/api/options/picks/resolve-now", { method: "POST" }); await load(); setRunning(null); }}
            disabled={running !== null}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-white/60 text-xs font-mono font-semibold rounded transition-colors disabled:opacity-50"
            title="Re-mark open picks from real Polygon prices and settle any expired"
          >
            {running === "resolve" ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />} Resolve P&L
          </button>
          <button
            onClick={() => setShowLogModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-[#8b5cf6]/20 hover:bg-[#8b5cf6]/30 border border-[#8b5cf6]/30 text-[#8b5cf6] text-xs font-mono font-semibold rounded transition-colors"
          >
            <Plus size={11} /> Log Pick
          </button>
          <button
            onClick={load}
            className="flex items-center gap-1 px-2 py-1.5 rounded hover:bg-white/[0.06] text-white/40 hover:text-white transition-colors text-xs font-mono"
          >
            <RefreshCw size={11} />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="bg-bg-card rounded-xl border border-white/[0.04] p-8 flex items-center justify-center gap-2">
          <Loader2 size={14} className="animate-spin text-white/40" />
          <span className="text-xs font-mono text-white/40">Loading picks log…</span>
        </div>
      ) : (
        <>
          {/* Summary stat bar */}
          {stats && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <StatCard label="Total Logged" value={stats.total_picks.toString()} sub={`${stats.open} open`} />
              <StatCard
                label="Win Rate"
                value={fmtWR(stats.win_rate)}
                sub={`${stats.wins}W / ${stats.losses}L / ${stats.expired} exp`}
                color={stats.win_rate != null ? (stats.win_rate >= 0.5 ? "#22c55e" : "#e05252") : undefined}
              />
              <StatCard
                label="Avg Return"
                value={fmtPct(stats.avg_return_pct)}
                sub="on resolved picks"
                color={stats.avg_return_pct != null ? (stats.avg_return_pct >= 0 ? "#22c55e" : "#e05252") : undefined}
              />
              <StatCard label="Resolved" value={stats.resolved.toString()} sub={`${stats.total_picks - stats.resolved} still open`} />
            </div>
          )}

          {/* Score tier accuracy */}
          {stats && Object.keys(stats.by_score_tier).length > 0 && (
            <div className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden">
              <div className="px-5 py-3 border-b border-white/[0.04] flex items-center gap-2">
                <TrendingUp size={12} className="text-[#8b5cf6]" />
                <span className="text-sm font-heading font-semibold text-white">Score Tier Accuracy</span>
                <span className="text-[10px] font-mono text-white/40">— do higher-scored picks actually win more?</span>
              </div>
              <div className="grid grid-cols-3 divide-x divide-white/[0.04]">
                {(["A","B","C"] as const).map(tier => {
                  const t = stats.by_score_tier[tier];
                  if (!t) return null;
                  const wr = t.win_rate;
                  const color = wr == null ? "#6b7280" : wr >= 0.6 ? "#22c55e" : wr >= 0.4 ? "#f59e0b" : "#e05252";
                  return (
                    <div key={tier} className="px-5 py-4">
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[10px] font-mono uppercase tracking-wider text-white/50">{t.label}</span>
                        <span className="text-[10px] font-mono text-white/30">{t.total} picks</span>
                      </div>
                      <div className="font-mono font-bold text-2xl mb-0.5" style={{ color }}>
                        {fmtWR(wr)}
                      </div>
                      <div className="text-[10px] font-mono text-white/40">
                        avg {fmtPct(t.avg_return_pct)} · {t.wins}W / {t.total - t.wins}L
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Per-ticker breakdown (collapsible) */}
          {stats && Object.keys(stats.per_ticker).length > 0 && (
            <div className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden">
              <button
                onClick={() => setExpandedTickers(p => !p)}
                className="w-full flex items-center justify-between px-5 py-3 border-b border-white/[0.04] hover:bg-white/[0.02] transition-colors"
              >
                <div className="flex items-center gap-2">
                  <BarChart3 size={12} className="text-white/40" />
                  <span className="text-sm font-heading font-semibold text-white">Per-Ticker Breakdown</span>
                  <span className="text-[10px] font-mono text-white/40">{Object.keys(stats.per_ticker).length} tickers</span>
                </div>
                {expandedTickers ? <ChevronUp size={12} className="text-white/40" /> : <ChevronDown size={12} className="text-white/40" />}
              </button>
              {expandedTickers && (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-[10px] font-mono uppercase tracking-wider text-white/40 border-b border-white/[0.04]">
                        <th className="text-left px-5 py-2">Ticker</th>
                        <th className="text-right px-3 py-2">Total</th>
                        <th className="text-right px-3 py-2">Resolved</th>
                        <th className="text-right px-3 py-2">Win Rate</th>
                        <th className="text-right px-5 py-2">Avg Return</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(stats.per_ticker)
                        .sort(([, a], [, b]) => (b.wins ?? 0) - (a.wins ?? 0))
                        .map(([sym, t]) => (
                          <tr key={sym} className="border-b border-white/[0.04] hover:bg-white/[0.02]">
                            <td className="px-5 py-2 font-mono font-bold text-white">{sym}</td>
                            <td className="text-right px-3 py-2 font-mono text-white/60">{t.total}</td>
                            <td className="text-right px-3 py-2 font-mono text-white/60">{t.resolved}</td>
                            <td className="text-right px-3 py-2 font-mono font-semibold"
                              style={{ color: t.win_rate != null ? (t.win_rate >= 0.5 ? "#22c55e" : "#e05252") : "#6b7280" }}>
                              {fmtWR(t.win_rate)}
                            </td>
                            <td className="text-right px-5 py-2 font-mono font-semibold"
                              style={{ color: t.avg_return_pct != null ? (t.avg_return_pct >= 0 ? "#22c55e" : "#e05252") : "#6b7280" }}>
                              {fmtPct(t.avg_return_pct)}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Picks log table */}
          <div className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden">
            <div className="px-5 py-3 border-b border-white/[0.04] flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <Clock size={12} className="text-white/40" />
                <span className="text-sm font-heading font-semibold text-white">Picks Log</span>
              </div>
              <div className="flex gap-1">
                {(["ALL","OPEN","WIN","LOSS","EXPIRED"] as const).map(s => (
                  <button key={s} onClick={() => setStatusFilter(s)}
                    className={`px-2 py-1 text-[10px] font-mono rounded transition-colors ${
                      statusFilter === s
                        ? "bg-[#8b5cf6]/20 text-[#8b5cf6] border border-[#8b5cf6]/30"
                        : "text-white/40 hover:text-white border border-transparent"
                    }`}>
                    {s}
                  </button>
                ))}
              </div>
            </div>

            {filtered.length === 0 ? (
              <div className="px-5 py-12 text-center">
                <AlertCircle size={24} className="text-white/20 mx-auto mb-3" />
                <p className="text-sm text-white/40 font-mono">No picks logged yet.</p>
                <p className="text-xs text-white/25 mt-1">
                  Click &quot;Log Pick&quot; to start tracking options suggestions from the engine.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[10px] font-mono uppercase tracking-wider text-white/40 border-b border-white/[0.04]">
                      <th className="text-left px-5 py-2">Logged</th>
                      <th className="text-left px-3 py-2">Ticker</th>
                      <th className="text-left px-3 py-2">Type</th>
                      <th className="text-right px-3 py-2">Strike</th>
                      <th className="text-right px-3 py-2">Expiry</th>
                      <th className="text-right px-3 py-2">DTE</th>
                      <th className="text-right px-3 py-2">Score</th>
                      <th className="text-right px-3 py-2">Entry Mid</th>
                      <th className="text-right px-3 py-2">Exit</th>
                      <th className="text-right px-3 py-2">P&L</th>
                      <th className="text-center px-3 py-2">Status</th>
                      <th className="text-right px-5 py-2"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map(pick => (
                      <tr key={pick.pick_id} className="border-b border-white/[0.04] hover:bg-white/[0.02]">
                        <td className="px-5 py-2.5 font-mono text-white/40 text-[10px]">{fmtDate(pick.logged_at)}</td>
                        <td className="px-3 py-2.5 font-mono font-bold text-white">{pick.ticker}</td>
                        <td className="px-3 py-2.5">
                          <span className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${
                            pick.option_type === "CALL"
                              ? "bg-[#22c55e]/10 text-[#22c55e]"
                              : "bg-[#e05252]/10 text-[#e05252]"
                          }`}>
                            {pick.option_type}{pick.is_otm ? " OTM" : ""}
                          </span>
                        </td>
                        <td className="text-right px-3 py-2.5 font-mono text-white/80">${pick.strike}</td>
                        <td className="text-right px-3 py-2.5 font-mono text-white/60">{pick.expiry}</td>
                        <td className="text-right px-3 py-2.5 font-mono text-white/60">{pick.dte_at_log}d</td>
                        <td className="text-right px-3 py-2.5"><ScoreBadge score={pick.score} /></td>
                        <td className="text-right px-3 py-2.5 font-mono text-white/80">${pick.mid_price.toFixed(2)}</td>
                        <td className="text-right px-3 py-2.5 font-mono text-white/60">
                          {pick.exit_price != null
                            ? `$${pick.exit_price.toFixed(2)}`
                            : pick.last_mark_price != null
                              ? <span title={`live mark ${pick.last_marked_at ? "as of " + fmtDate(pick.last_marked_at) : ""}`} className="text-white/50">${pick.last_mark_price.toFixed(2)}*</span>
                              : "—"}
                        </td>
                        <td className="text-right px-3 py-2.5 font-mono font-semibold"
                          style={{ color: (() => { const v = pick.status === "OPEN" ? pick.last_mark_pnl_pct : pick.pnl_pct; return v != null ? (v >= 0 ? "#22c55e" : "#e05252") : "#6b7280"; })() }}>
                          {pick.status === "OPEN"
                            ? (pick.last_mark_pnl_pct != null ? `${fmtPct(pick.last_mark_pnl_pct)}*` : "—")
                            : fmtPct(pick.pnl_pct)}
                        </td>
                        <td className="text-center px-3 py-2.5"><StatusBadge status={pick.status} /></td>
                        <td className="text-right px-5 py-2.5">
                          {pick.status === "OPEN" && (
                            <button
                              onClick={() => setResolvePick(pick)}
                              className="text-[10px] font-mono text-[#8b5cf6] hover:text-white border border-[#8b5cf6]/30 hover:border-white/20 px-2 py-0.5 rounded transition-colors"
                            >
                              Resolve
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Methodology note */}
          <div className="bg-bg-card rounded-xl border border-white/[0.04] px-5 py-3">
            <div className="flex items-start gap-2">
              <AlertCircle size={12} className="text-amber-400 mt-0.5 flex-shrink-0" />
              <p className="text-[11px] text-white/50 leading-relaxed">
                <b className="text-white/70">How this works:</b> The daily cron generates the Best OTM Calls from real Polygon data and auto-logs each pick here with its score, Greeks, and entry mid price.
                Each day the resolver re-prices every open contract from Polygon and records a live mark (P&amp;L shown with a <span className="font-mono">*</span> is an unrealized daily mark, not a closed result).
                At expiry, picks settle from the real underlying close into WIN / LOSS / EXPIRED with final P&amp;L %.
                Score tier accuracy shows whether higher-scored picks (80+) genuinely outperform lower-scored ones over time.
                Use <span className="font-mono text-[#22c55e]">Run picks now</span> / <span className="font-mono">Resolve P&amp;L</span> to trigger either job manually.
              </p>
            </div>
          </div>
        </>
      )}

      {showLogModal && (
        <LogPickModal onClose={() => setShowLogModal(false)} onLogged={load} />
      )}
      {resolvePick && (
        <ResolveModal pick={resolvePick} onClose={() => setResolvePick(null)} onResolved={load} />
      )}
    </div>
  );
}

/* ── StatCard ───────────────────────────────────────────── */

function StatCard({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
  return (
    <div className="bg-bg-card rounded-xl border border-white/[0.04] px-4 py-3">
      <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono mb-1">{label}</p>
      <p className="font-mono font-bold text-xl" style={{ color: color || "white" }}>{value}</p>
      {sub && <p className="text-[10px] font-mono text-white/30 mt-0.5">{sub}</p>}
    </div>
  );
}
