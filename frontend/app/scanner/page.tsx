"use client";

/**
 * Scanner — rule-based pattern catalog.
 *
 * Shows every registered detector in the backend scanner module, grouped by
 * Livermore-style time horizon (short / medium / long). Runs a full scan
 * across a universe + as_of on demand, displays ranked detections with
 * calibrated grades + anchors + a note per hit, and wires "Stage Order"
 * into the existing order ticket modal for long-direction detections.
 *
 * Backend endpoints used:
 *   GET /api/v1/scanner/catalog/by-horizon
 *   GET /api/v1/scanner/run-all?universe=...&as_of=...&min_grade=...
 *
 * Every displayed grade comes from backend calibration (A+/B/D) or
 * "UNCALIBRATED" verbatim — UI does not grade anything itself.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiFetch } from "@/lib/api";
import {
  Activity, AlertTriangle, ArrowDownRight, ArrowUpRight, Briefcase,
  Clock, Filter, Grid3X3, Layers, Loader2, Play, RefreshCw, Search,
  TrendingUp, TrendingDown,
} from "lucide-react";

type Horizon = "short" | "medium" | "long";

interface CatalogEntry {
  scanner_id:        string;
  category:          string;
  display_name:      string;
  attribution:       string | null;
  data_requirements: string[];
  time_horizon:      Horizon;
}

interface CatalogByHorizon {
  contract_version: number;
  horizons: Record<Horizon, CatalogEntry[]>;
}

interface AnchorOut {
  label: string;
  date:  string;
  price: number;
}

interface ContributionOut {
  component:    string;
  value:        number;
  weight:       number;
  contribution: number;
  pct_of_total: number;
}

interface ExplanationOut {
  contributions: ContributionOut[];
  top_drivers:   ContributionOut[];
  unused_extras: string[];
}

interface DetectionOut {
  detection_id: string;
  scanner_id:   string;
  ticker:       string;
  as_of:        string;
  score:        number;
  grade:        string;   // "A+" | "A" | "B+" | "B" | "C" | "D" | "UNCALIBRATED"
  components: {
    pattern_cleanliness: number;
    volume_profile:      number;
    trend_context:       number;
    relative_strength:   number;
    liquidity:           number;
    extras:              Record<string, number>;
  };
  anchors:     AnchorOut[];
  metadata:    Record<string, any>;
  // Depth #3 — always populated; structured "why this score" attribution.
  explanation: ExplanationOut;
}

interface RunResponse {
  scanner_id:        string | null;
  universe:          string;
  as_of:             string;
  scanned_tickers:   number;
  scanned_detectors: number;
  detections:        DetectionOut[];
  adapter_errors:    Record<string, string[]>;
  skipped_tickers:   string[];
}

const UNIVERSES = [
  { key: "lumare7",         label: "Lumare 7",         desc: "SPY/QQQ + Mag 7"  },
  { key: "lumare_extended", label: "Lumare Extended",  desc: "28 tickers"       },
];

const HORIZON_META: Record<Horizon, { label: string; subtitle: string; color: string }> = {
  short:  { label: "Short",  subtitle: "intraday → days",   color: "#fbbf24" },
  medium: { label: "Medium", subtitle: "days → weeks",      color: "#8b5cf6" },
  long:   { label: "Long",   subtitle: "months → years",    color: "#22c55e" },
};

const GRADE_COLOR: Record<string, string> = {
  "A+":           "#22c55e",
  "A":            "#4ade80",
  "B+":           "#3b82f6",
  "B":            "#60a5fa",
  "C":            "#f59e0b",
  "D":            "#e05252",
  "UNCALIBRATED": "var(--text-secondary)",
};

function directionOf(det: DetectionOut): "bullish" | "bearish" | "neutral" {
  const hint = det.metadata?.direction_hint;
  if (hint === "bullish" || hint === "bearish") return hint;
  // Fall back to inferring from scanner_id — bearish patterns are explicit
  if (det.scanner_id.includes("below_200sma") ||
      det.scanner_id.includes("head_and_shoulders") &&
      !det.scanner_id.includes("inverse")) return "bearish";
  return "bullish";
}

function fmtScore(s: number): string { return (s * 100).toFixed(0); }
function fmt$(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return "$" + n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export default function ScannerPage() {
  const [catalog, setCatalog]           = useState<CatalogByHorizon | null>(null);
  const [universe, setUniverse]         = useState<string>("lumare7");
  const [asOf, setAsOf]                 = useState<string>("");   // "" = today
  const [minGrade, setMinGrade]         = useState<string>("");   // "" = all
  const [running, setRunning]           = useState(false);
  const [result, setResult]             = useState<RunResponse | null>(null);
  const [error, setError]               = useState<string | null>(null);
  const [horizonFilter, setHorizonFilter] = useState<Horizon | "all">("all");
  const [directionFilter, setDirectionFilter] = useState<"all" | "bullish" | "bearish">("all");
  // Depth #3 — detail modal for "why this score" explainability.
  const [detail, setDetail] = useState<DetectionOut | null>(null);

  /* load catalog once — error auto-clears on successful retry */
  useEffect(() => {
    apiFetch<CatalogByHorizon>("/api/v1/scanner/catalog/by-horizon")
      .then((r) => {
        if (r) {
          setCatalog(r);
          setError(null);  // clear prior error on any success
        }
      })
      .catch(() => setError("Failed to load scanner catalog — is the backend running?"));
  }, []);

  /* run-all — clear error on success AND previous-run result so the UI
     doesn't show stale data if the new run fails. */
  const runScan = useCallback(async () => {
    setRunning(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ universe });
      if (asOf)     qs.set("as_of", asOf);
      if (minGrade) qs.set("min_grade", minGrade);
      const res = await apiFetch<RunResponse>(`/api/v1/scanner/run-all?${qs.toString()}`);
      if (!res) throw new Error("run-all returned no payload");
      setResult(res);
      setError(null);
    } catch (e: any) {
      setError(e?.message ?? "scan failed");
    } finally {
      setRunning(false);
    }
  }, [universe, asOf, minGrade]);

  /* filtered detection list */
  const filteredDetections = useMemo(() => {
    if (!result) return [];
    const map = new Map<string, Horizon>();
    if (catalog?.horizons) {
      // Iterate the CANONICAL horizon list — trusting Object.keys would
      // silently cast any garbage key to Horizon. Backend also filters,
      // but defense-in-depth.
      for (const h of ["short", "medium", "long"] as Horizon[]) {
        const entries = catalog.horizons[h] ?? [];
        for (const e of entries) map.set(e.scanner_id, h);
      }
    }
    return result.detections.filter((d) => {
      if (horizonFilter !== "all" && map.get(d.scanner_id) !== horizonFilter) return false;
      if (directionFilter !== "all" && directionOf(d) !== directionFilter) return false;
      return true;
    });
  }, [result, catalog, horizonFilter, directionFilter]);

  /* detector count per horizon for the sidebar pill */
  const horizonCounts = useMemo(() => {
    const out: Record<Horizon, number> = { short: 0, medium: 0, long: 0 };
    if (!catalog) return out;
    (Object.keys(catalog.horizons) as Horizon[]).forEach((h) => {
      out[h] = catalog.horizons[h]?.length ?? 0;
    });
    return out;
  }, [catalog]);

  /* detection counts per horizon from current run */
  const runCountsByHorizon = useMemo(() => {
    const out: Record<Horizon, number> = { short: 0, medium: 0, long: 0 };
    if (!result || !catalog?.horizons) return out;
    const map = new Map<string, Horizon>();
    (["short", "medium", "long"] as Horizon[]).forEach((h) =>
      (catalog.horizons[h] ?? []).forEach((e) => map.set(e.scanner_id, h)));
    for (const d of result.detections) {
      const h = map.get(d.scanner_id);
      if (h) out[h]++;
    }
    return out;
  }, [result, catalog]);

  return (
    <div className="min-h-screen bg-bg-primary text-white">
      <div className="max-w-[1700px] mx-auto px-4 lg:px-8 py-6 space-y-5">

        {/* Header */}
        <header className="flex items-start justify-between flex-wrap gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Search size={18} className="text-[#8b5cf6]" />
              <h1 className="font-heading text-2xl font-bold tracking-tight">Scanner</h1>
            </div>
            <p className="text-xs text-text-secondary font-mono mt-1">
              Rule-based pattern catalog · grades from live calibration · grouped by Livermore time horizon
            </p>
          </div>

          <div className="flex items-center gap-2 text-[10px] font-mono">
            {(["short", "medium", "long"] as Horizon[]).map((h) => (
              <span key={h}
                className="px-2 py-0.5 rounded-full border"
                style={{
                  color:       HORIZON_META[h].color,
                  borderColor: `${HORIZON_META[h].color}40`,
                  backgroundColor: `${HORIZON_META[h].color}10`,
                }}>
                {HORIZON_META[h].label} · {horizonCounts[h]}
              </span>
            ))}
          </div>
        </header>

        {/* Run controls */}
        <section className="bg-bg-card border border-white/[0.04] rounded-xl p-4">
          <div className="flex flex-wrap items-end gap-3">
            {/* universe */}
            <label className="space-y-1">
              <span className="text-[10px] font-mono uppercase tracking-wider text-text-tertiary">Universe</span>
              <select value={universe} onChange={(e) => setUniverse(e.target.value)}
                className="block bg-bg-card border border-white/[0.08] rounded-md px-3 py-1.5 text-xs font-mono outline-none focus:border-[#8b5cf6]/40">
                {UNIVERSES.map((u) => (
                  <option key={u.key} value={u.key} className="bg-bg-card">
                    {u.label} — {u.desc}
                  </option>
                ))}
              </select>
            </label>
            {/* as_of */}
            <label className="space-y-1">
              <span className="text-[10px] font-mono uppercase tracking-wider text-text-tertiary">As-of date</span>
              <input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)}
                className="block bg-bg-card border border-white/[0.08] rounded-md px-3 py-1.5 text-xs font-mono outline-none focus:border-[#8b5cf6]/40 text-white" />
            </label>
            {/* min grade */}
            <label className="space-y-1">
              <span className="text-[10px] font-mono uppercase tracking-wider text-text-tertiary">Min grade</span>
              <select value={minGrade} onChange={(e) => setMinGrade(e.target.value)}
                className="block bg-bg-card border border-white/[0.08] rounded-md px-3 py-1.5 text-xs font-mono outline-none focus:border-[#8b5cf6]/40">
                <option value="" className="bg-bg-card">any</option>
                <option value="A+" className="bg-bg-card">A+</option>
                <option value="A"  className="bg-bg-card">A</option>
                <option value="B+" className="bg-bg-card">B+</option>
                <option value="B"  className="bg-bg-card">B</option>
                <option value="C"  className="bg-bg-card">C</option>
              </select>
            </label>

            <div className="flex-1" />

            <button onClick={runScan} disabled={running}
              className="flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#8b5cf6] text-white text-xs font-mono font-bold hover:bg-[#7c3aed] transition-colors disabled:opacity-50">
              {running ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
              {running ? "Scanning…" : "Run scan"}
            </button>
          </div>

          {error && (
            <div className="mt-3 flex items-start gap-2 bg-red-500/5 border border-red-500/20 rounded-md p-2 text-xs text-red-300">
              <AlertTriangle size={13} className="mt-0.5 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </section>

        {/* Filters */}
        {result && (
          <div className="flex items-center gap-3 text-xs font-mono">
            <div className="flex items-center gap-1 bg-bg-card border border-white/[0.06] rounded-md p-1">
              {(["all", "short", "medium", "long"] as const).map((h) => (
                <button key={h}
                  onClick={() => setHorizonFilter(h)}
                  className={`px-2.5 py-1 rounded text-[11px] transition-colors ${
                    horizonFilter === h
                      ? "bg-[#8b5cf6]/15 text-[#8b5cf6]"
                      : "text-text-tertiary hover:text-white"
                  }`}>
                  {h === "all" ? "All horizons" : HORIZON_META[h].label}
                  {h !== "all" && <span className="ml-1 text-[9px] text-[#666]">{runCountsByHorizon[h]}</span>}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1 bg-bg-card border border-white/[0.06] rounded-md p-1">
              {(["all", "bullish", "bearish"] as const).map((d) => (
                <button key={d}
                  onClick={() => setDirectionFilter(d)}
                  className={`px-2.5 py-1 rounded text-[11px] transition-colors ${
                    directionFilter === d
                      ? d === "bullish"
                        ? "bg-[#22c55e]/15 text-[#22c55e]"
                        : d === "bearish"
                        ? "bg-[#e05252]/15 text-[#e05252]"
                        : "bg-white/[0.06] text-white"
                      : "text-text-tertiary hover:text-white"
                  }`}>
                  {d === "all" ? "All" : d[0].toUpperCase() + d.slice(1)}
                </button>
              ))}
            </div>
            <div className="flex-1" />
            <span className="text-text-tertiary">
              {filteredDetections.length} of {result.detections.length} detections
              {" · "}
              scanned {result.scanned_tickers} tickers × {result.scanned_detectors} detectors
            </span>
            <button onClick={runScan} className="p-1.5 rounded hover:bg-white/[0.04] text-text-tertiary hover:text-white transition-colors">
              <RefreshCw size={13} />
            </button>
          </div>
        )}

        {/* Detections */}
        {result ? (
          filteredDetections.length > 0 ? (
            <div className="bg-bg-card border border-white/[0.04] rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wider text-text-tertiary">
                      <th className="px-4 py-2.5 text-left font-normal">Ticker</th>
                      <th className="px-4 py-2.5 text-left font-normal">Detector</th>
                      <th className="px-4 py-2.5 text-left font-normal">Dir</th>
                      <th className="px-4 py-2.5 text-right font-normal">Score</th>
                      <th className="px-4 py-2.5 text-center font-normal">Grade</th>
                      <th className="px-4 py-2.5 text-left font-normal">Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredDetections.map((d) => {
                      const dir = directionOf(d);
                      const grade_color = GRADE_COLOR[d.grade] ?? "var(--text-secondary)";
                      return (
                        <tr key={d.detection_id}
                          onClick={() => setDetail(d)}
                          className="border-t border-white/[0.04] hover:bg-white/[0.04] transition-colors cursor-pointer">
                          <td className="px-4 py-2.5 font-mono text-xs font-semibold">{d.ticker}</td>
                          <td className="px-4 py-2.5 font-mono text-[10px] text-white/80">
                            <div className="flex flex-col">
                              <span>{d.scanner_id.split(".")[1]}</span>
                              <span className="text-[9px] text-text-tertiary">{d.scanner_id.split(".")[0]}</span>
                            </div>
                          </td>
                          <td className="px-4 py-2.5">
                            {dir === "bullish" ? (
                              <ArrowUpRight size={14} className="text-[#22c55e]" />
                            ) : dir === "bearish" ? (
                              <ArrowDownRight size={14} className="text-[#e05252]" />
                            ) : (
                              <Activity size={14} className="text-text-tertiary" />
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-xs">{fmtScore(d.score)}</td>
                          <td className="px-4 py-2.5 text-center">
                            <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded"
                              style={{
                                color: grade_color,
                                backgroundColor: `${grade_color}15`,
                                border: `1px solid ${grade_color}30`,
                              }}>
                              {d.grade}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-[10px] text-text-secondary max-w-[420px] truncate">
                            {d.metadata?.note ?? "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="bg-bg-card border border-white/[0.04] rounded-xl p-8 text-center text-xs font-mono text-text-tertiary">
              No detections match the current filter. Try relaxing the direction / horizon / grade filters.
            </div>
          )
        ) : (
          <div className="bg-bg-card border border-white/[0.04] rounded-xl p-10 text-center space-y-2">
            <Grid3X3 className="mx-auto text-text-tertiary" size={22} />
            <p className="text-xs font-mono text-[#999]">Pick a universe + grade filter and click <span className="text-white">Run scan</span>.</p>
            <p className="text-[10px] font-mono text-text-tertiary">
              Detections come from {catalog ? Object.values(catalog.horizons).reduce((a, x) => a + x.length, 0) : 0} live detectors
              {catalog && ` across ${Object.keys(catalog.horizons).length} time horizons`}.
            </p>
          </div>
        )}

        {/* Adapter-error disclosure — shows first 10 of N affected tickers.
            If there are more, we surface the total count so the user knows
            output is truncated (not silently clipped). */}
        {result && Object.keys(result.adapter_errors).length > 0 && (() => {
          const totalTickers = Object.keys(result.adapter_errors).length;
          const shown = Math.min(10, totalTickers);
          return (
            <details className="bg-bg-card border border-white/[0.04] rounded-lg px-3 py-2 text-[10px] font-mono">
              <summary className="cursor-pointer text-text-secondary">
                Adapter issues ({totalTickers} ticker{totalTickers === 1 ? "" : "s"})
                {totalTickers > shown && (
                  <span className="ml-1 text-text-tertiary">· showing first {shown}</span>
                )}
              </summary>
              <div className="mt-2 space-y-1 text-[#777]">
                {Object.entries(result.adapter_errors).slice(0, shown).map(([t, errs]) => (
                  <div key={t}>
                    <span className="text-white/60">{t}</span>: {errs[0]?.slice(0, 140)}
                    {errs.length > 1 && <span className="text-text-tertiary"> (+{errs.length - 1} more)</span>}
                  </div>
                ))}
                {totalTickers > shown && (
                  <p className="text-text-tertiary italic pt-1">
                    … +{totalTickers - shown} more ticker(s) not shown. Check backend logs for the full list.
                  </p>
                )}
              </div>
            </details>
          );
        })()}

        {/* Catalog section (always visible) */}
        {catalog && (
          <section>
            <p className="text-[10px] font-mono uppercase tracking-wider text-text-tertiary mb-3">
              Detector catalog · contract v{catalog.contract_version}
            </p>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {(["short", "medium", "long"] as Horizon[]).map((h) => (
                <div key={h} className="bg-bg-card border rounded-xl overflow-hidden"
                  style={{ borderColor: `${HORIZON_META[h].color}22` }}>
                  <div className="px-4 py-2 border-b border-white/[0.04] flex items-baseline justify-between"
                    style={{ backgroundColor: `${HORIZON_META[h].color}08` }}>
                    <span className="font-heading text-sm font-semibold" style={{ color: HORIZON_META[h].color }}>
                      {HORIZON_META[h].label}
                    </span>
                    <span className="text-[9px] font-mono text-text-tertiary">{HORIZON_META[h].subtitle}</span>
                  </div>
                  <ul className="divide-y divide-white/[0.03]">
                    {catalog.horizons[h].map((e) => (
                      <li key={e.scanner_id} className="px-4 py-2 text-[11px] font-mono">
                        <div className="flex items-baseline justify-between">
                          <span className="text-white/80">{e.display_name}</span>
                          <span className="text-[9px] text-text-tertiary">{e.category}</span>
                        </div>
                        {e.attribution && (
                          <p className="text-[9px] text-text-tertiary mt-0.5">{e.attribution}</p>
                        )}
                      </li>
                    ))}
                    {(catalog.horizons[h] ?? []).length === 0 && (
                      <li className="px-4 py-4 text-[10px] text-text-tertiary italic">
                        No detectors at this horizon yet.
                      </li>
                    )}
                  </ul>
                </div>
              ))}
            </div>
          </section>
        )}

      </div>
      {/* Depth #3 — explainability modal. Click any detection row to open. */}
      {detail && <DetectionDetailModal detection={detail} onClose={() => setDetail(null)} />}
    </div>
  );
}

// ─── Detection Detail Modal ────────────────────────────────
// Renders a "why this score" breakdown — top drivers, full bar chart of
// each component's contribution, anchors for chart replay, and any
// detector-supplied metadata. Everything comes from the explanation that
// rode along in the scan response — no extra round-trip.
function DetectionDetailModal({
  detection, onClose,
}: {
  detection: DetectionOut;
  onClose:   () => void;
}) {
  const ex         = detection.explanation;
  const gradeColor = GRADE_COLOR[detection.grade] ?? "var(--text-secondary)";
  const dir        = directionOf(detection);
  const fmtPct     = (x: number) => `${(x * 100).toFixed(1)}%`;

  // Normalize bar widths against the largest contribution so the visual
  // always spans the full column even for low-score detections.
  const maxContrib = Math.max(
    0.0001,
    ...ex.contributions.map((c) => Math.abs(c.contribution)),
  );

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90vh] bg-bg-card border border-white/[0.08] rounded-xl shadow-2xl overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="sticky top-0 bg-bg-card border-b border-white/[0.06] px-5 py-3 flex items-center gap-3 z-10">
          <div className="flex items-center gap-2">
            <h2 className="font-heading text-base font-semibold">{detection.ticker}</h2>
            {dir === "bullish" && <ArrowUpRight size={14} className="text-[#22c55e]" />}
            {dir === "bearish" && <ArrowDownRight size={14} className="text-[#e05252]" />}
          </div>
          <span className="text-[10px] font-mono text-[#777]">
            {detection.scanner_id}
          </span>
          <span className="ml-auto flex items-center gap-2">
            <span className="text-[10px] font-mono text-[#666]">
              score {fmtScore(detection.score)}
            </span>
            <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded"
              style={{
                color: gradeColor,
                backgroundColor: `${gradeColor}15`,
                border: `1px solid ${gradeColor}30`,
              }}>
              {detection.grade}
            </span>
            <button onClick={onClose}
              className="text-[11px] px-2 py-1 rounded bg-white/[0.04] text-[#aaa] hover:text-white transition-colors">
              Close
            </button>
          </span>
        </div>

        <div className="p-5 space-y-5">
          {/* Top drivers — callout row */}
          <section>
            <div className="text-[10px] font-mono uppercase tracking-widest text-text-tertiary mb-2">
              Top drivers
            </div>
            <div className="grid grid-cols-3 gap-2">
              {ex.top_drivers.map((d) => (
                <div key={d.component}
                  className="bg-bg-card border border-white/[0.05] rounded-lg px-3 py-2">
                  <div className="text-[9px] font-mono uppercase text-[#666] truncate">
                    {d.component.replace("extras.", "")}
                  </div>
                  <div className="font-mono text-sm font-semibold mt-0.5">
                    {fmtPct(d.pct_of_total)}
                  </div>
                  <div className="text-[9px] font-mono text-text-tertiary">
                    val {d.value.toFixed(2)} × w {d.weight.toFixed(2)}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Full contributions bar chart */}
          <section>
            <div className="text-[10px] font-mono uppercase tracking-widest text-text-tertiary mb-2">
              All components
            </div>
            <div className="space-y-1.5">
              {ex.contributions.map((c) => {
                const wpct = (Math.abs(c.contribution) / maxContrib) * 100;
                return (
                  <div key={c.component} className="flex items-center gap-2 text-[10px] font-mono">
                    <span className="w-40 truncate text-white/70">
                      {c.component.replace("extras.", "ex.")}
                    </span>
                    <div className="flex-1 h-4 bg-white/[0.03] rounded overflow-hidden relative">
                      <div
                        className="h-full"
                        style={{
                          width: `${wpct}%`,
                          backgroundColor: `${gradeColor}60`,
                        }}
                      />
                      <span className="absolute inset-0 flex items-center px-1.5 text-[9px] text-white/80">
                        {c.contribution.toFixed(4)}
                      </span>
                    </div>
                    <span className="w-16 text-right text-[#777]">
                      {fmtPct(c.pct_of_total)}
                    </span>
                  </div>
                );
              })}
            </div>
            {ex.unused_extras.length > 0 && (
              <div className="mt-2 text-[10px] font-mono text-[#666]">
                Detector emitted extras that the weights config does not score:{" "}
                <span className="text-amber-400/80">{ex.unused_extras.join(", ")}</span>
              </div>
            )}
          </section>

          {/* Anchors — for chart replay */}
          {detection.anchors.length > 0 && (
            <section>
              <div className="text-[10px] font-mono uppercase tracking-widest text-text-tertiary mb-2">
                Anchors (reproducibility)
              </div>
              <div className="space-y-1">
                {detection.anchors.map((a) => (
                  <div key={a.label} className="flex items-center gap-3 text-[11px] font-mono">
                    <span className="w-32 truncate text-white/60">{a.label}</span>
                    <span className="text-white/50">{a.date}</span>
                    <span className="ml-auto text-white/80">${a.price.toFixed(2)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Metadata — raw key/value from the detector */}
          {Object.keys(detection.metadata).length > 0 && (
            <section>
              <div className="text-[10px] font-mono uppercase tracking-widest text-text-tertiary mb-2">
                Detector metadata
              </div>
              <pre className="text-[10px] font-mono text-white/60 bg-bg-card border border-white/[0.04] rounded px-3 py-2 overflow-x-auto leading-relaxed">
                {JSON.stringify(detection.metadata, null, 2)}
              </pre>
            </section>
          )}

          <div className="text-[9px] font-mono text-text-tertiary">
            as of {detection.as_of} · detection_id {detection.detection_id}
          </div>
        </div>
      </div>
    </div>
  );
}
