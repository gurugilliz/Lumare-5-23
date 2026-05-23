/**
 * ScannerCronPanel — controls the background scanner.
 *
 * When enabled, the cron runs analyze_unified across a universe every
 * N minutes and fires signal.fired events for qualifying setups. Those
 * events flow through the notification engine to Discord/SMS.
 *
 * This is the proactive loop: engine → scanner cron → notifications → user.
 */
"use client";

import { useEffect, useState, useCallback } from "react";
import {
  Zap, Loader2, Play, Pause, RefreshCw, Clock, CheckCircle2,
  AlertCircle,
} from "lucide-react";
import { apiFetch, API_BASE } from "@/lib/api";

interface CronConfig {
  enabled: boolean;
  interval_minutes: number;
  universe: string;
  custom_symbols: string | string[] | null;
  min_score: number;
  dedupe_hours: number;
  quiet_hours_utc: string | null;
  timeframe: string;
}

interface CronStatus {
  running: boolean;
  config: CronConfig;
  dedupe_entries: number;
  last_run: {
    started_at?: string;
    finished_at?: string;
    symbols_scanned?: number;
    qualifying?: number;
    notified?: number;
    errors?: number;
    suppressed_by_dedupe?: number;
    in_quiet_hours?: boolean;
    top_signals?: Array<{ symbol: string; signal: string; score: number; grade: string }>;
  } | null;
}

const UNIVERSE_OPTIONS = ["default", "equities", "etfs", "crypto", "leveraged"];
const INTERVAL_OPTIONS = [5, 15, 30, 60];
const MIN_SCORE_OPTIONS = [55, 60, 65, 70, 75, 80];

function timeAgo(iso?: string): string {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const s = Math.floor((Date.now() - t) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function ScannerCronPanel() {
  const [status, setStatus] = useState<CronStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);

  const load = useCallback(async () => {
    const res = await apiFetch<CronStatus>("/api/scanner/cron");
    if (res) setStatus(res);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, [load]);

  const patch = useCallback(async (updates: Partial<CronConfig>) => {
    setSaving(true);
    const res = await fetch(`${API_BASE}/api/scanner/cron`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updates),
    });
    if (res.ok) await load();
    setSaving(false);
  }, [load]);

  const runNow = useCallback(async () => {
    setRunning(true);
    await fetch(`${API_BASE}/api/scanner/cron/run-now`, { method: "POST" });
    await load();
    setRunning(false);
  }, [load]);

  if (loading) {
    return (
      <div className="bg-bg-card rounded-xl border border-white/[0.04] p-4 flex items-center justify-center gap-2">
        <Loader2 size={14} className="animate-spin text-white/40" />
        <span className="text-xs font-mono text-white/40">Loading scanner cron…</span>
      </div>
    );
  }

  if (!status) {
    return (
      <div className="bg-bg-card rounded-xl border border-white/[0.04] p-4 text-xs text-amber-400">
        Unable to reach scanner cron API.
      </div>
    );
  }

  const cfg = status.config;
  const enabled = cfg.enabled;
  const lr = status.last_run;

  return (
    <div className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-5 py-3 border-b border-white/[0.04] flex-wrap gap-3">
        <div className="flex items-center gap-2">
          <Zap size={14} className={enabled ? "text-[#22c55e]" : "text-white/30"} />
          <h3 className="font-heading text-sm font-semibold text-white">
            Auto-Scanner
          </h3>
          <span className={`text-[10px] font-mono uppercase tracking-wider ${enabled ? "text-[#22c55e]" : "text-white/40"}`}>
            {enabled ? "running" : "paused"}
          </span>
          {saving && <Loader2 size={10} className="animate-spin text-white/40" />}
        </div>
        <div className="flex gap-2">
          <button
            onClick={runNow}
            disabled={running}
            className="flex items-center gap-1 px-2 py-1 rounded bg-[#8b5cf6]/10 border border-[#8b5cf6]/30 text-[#8b5cf6] text-[11px] font-mono hover:bg-[#8b5cf6]/20 disabled:opacity-50 transition-colors"
          >
            {running ? <Loader2 size={10} className="animate-spin" /> : <RefreshCw size={10} />}
            Run Now
          </button>
          <button
            onClick={() => patch({ enabled: !enabled })}
            className={`flex items-center gap-1 px-3 py-1 rounded text-[11px] font-mono border transition-colors ${
              enabled
                ? "bg-[#e05252]/10 border-[#e05252]/40 text-[#e05252] hover:bg-[#e05252]/20"
                : "bg-[#22c55e]/10 border-[#22c55e]/40 text-[#22c55e] hover:bg-[#22c55e]/20"
            }`}
          >
            {enabled ? <Pause size={10} /> : <Play size={10} />}
            {enabled ? "Pause" : "Enable"}
          </button>
        </div>
      </div>

      {/* Config row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-0 border-b border-white/[0.04]">
        <ConfigField label="Interval">
          <select
            value={cfg.interval_minutes}
            onChange={e => patch({ interval_minutes: parseInt(e.target.value) })}
            className="bg-transparent text-[11px] font-mono font-semibold text-white outline-none cursor-pointer"
          >
            {INTERVAL_OPTIONS.map(v => (
              <option key={v} value={v} className="bg-bg-card">{v}m</option>
            ))}
          </select>
        </ConfigField>

        <ConfigField label="Universe">
          <select
            value={cfg.universe}
            onChange={e => patch({ universe: e.target.value })}
            className="bg-transparent text-[11px] font-mono font-semibold text-white outline-none cursor-pointer"
          >
            {UNIVERSE_OPTIONS.map(v => (
              <option key={v} value={v} className="bg-bg-card">{v}</option>
            ))}
          </select>
        </ConfigField>

        <ConfigField label="Min Score">
          <select
            value={cfg.min_score}
            onChange={e => patch({ min_score: parseFloat(e.target.value) })}
            className="bg-transparent text-[11px] font-mono font-semibold text-white outline-none cursor-pointer"
          >
            {MIN_SCORE_OPTIONS.map(v => (
              <option key={v} value={v} className="bg-bg-card">{v}+</option>
            ))}
          </select>
        </ConfigField>

        <ConfigField label="Dedupe">
          <input
            type="number"
            min="1"
            max="72"
            value={cfg.dedupe_hours}
            onChange={e => patch({ dedupe_hours: parseFloat(e.target.value) })}
            className="bg-transparent text-[11px] font-mono font-semibold text-white outline-none w-12"
          />
          <span className="text-[10px] text-white/40 ml-0.5">h</span>
        </ConfigField>
      </div>

      {/* Last run summary */}
      <div className="px-5 py-3">
        <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono mb-1.5">
          Last Run
        </p>
        {!lr ? (
          <div className="flex items-center gap-2 text-xs text-white/40">
            <Clock size={11} /> never — click "Run Now" to test
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center gap-4 text-xs flex-wrap">
              <div className="flex items-center gap-1 text-white/60">
                <Clock size={10} className="text-white/40" />
                {timeAgo(lr.started_at)}
              </div>
              <div className="font-mono text-white/60">
                scanned <span className="text-white">{lr.symbols_scanned}</span>
              </div>
              <div className="font-mono text-[#22c55e]">
                ≥{cfg.min_score}: <span className="font-bold">{lr.qualifying ?? 0}</span>
              </div>
              <div className="font-mono text-[#8b5cf6]">
                notified: <span className="font-bold">{lr.notified ?? 0}</span>
              </div>
              {(lr.suppressed_by_dedupe ?? 0) > 0 && (
                <div className="font-mono text-white/40">
                  dedupe-skipped: {lr.suppressed_by_dedupe}
                </div>
              )}
              {(lr.errors ?? 0) > 0 && (
                <div className="font-mono text-amber-400">
                  errors: {lr.errors}
                </div>
              )}
              {lr.in_quiet_hours && (
                <div className="font-mono text-white/40">quiet hours (no notify)</div>
              )}
            </div>

            {/* Top signals */}
            {lr.top_signals && lr.top_signals.length > 0 && (
              <div className="pt-2 border-t border-white/[0.04]">
                <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono mb-1">
                  Top hits last run
                </p>
                <div className="flex gap-2 flex-wrap">
                  {lr.top_signals.slice(0, 8).map(s => {
                    const color = (s.signal || "").includes("LONG") ? "#22c55e"
                                : (s.signal || "").includes("SHORT") ? "#e05252"
                                : "#f59e0b";
                    return (
                      <a
                        key={s.symbol}
                        href={`/trade?symbol=${encodeURIComponent(s.symbol)}`}
                        className="flex items-center gap-1.5 px-2 py-1 rounded text-[11px] font-mono hover:brightness-125 transition-colors"
                        style={{ backgroundColor: `${color}14`, border: `1px solid ${color}40`, color }}
                      >
                        <span className="font-bold">{s.symbol}</span>
                        <span>{s.signal}</span>
                        <span className="opacity-70">{Math.round(s.score)}</span>
                      </a>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer help */}
      <div className="px-5 py-2 border-t border-white/[0.04] bg-bg-card flex items-start gap-2">
        <AlertCircle size={10} className="text-white/30 mt-0.5 flex-shrink-0" />
        <p className="text-[10px] text-white/40 leading-relaxed">
          When enabled, runs every <b className="text-white/60">{cfg.interval_minutes}m</b> and pings your subscribed channels (Discord/SMS/audit) via the <code className="font-mono">signal.fired</code> event. Dedupe suppresses repeats within the window so you don't get spam.
          {status.dedupe_entries > 0 && <> Tracking <b className="text-white/60">{status.dedupe_entries}</b> dedupe keys.</>}
        </p>
      </div>
    </div>
  );
}

function ConfigField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="px-5 py-3 border-r border-white/[0.04] last:border-r-0">
      <p className="text-[10px] uppercase tracking-wider text-white/40 font-mono mb-0.5">{label}</p>
      <div className="flex items-baseline">{children}</div>
    </div>
  );
}
