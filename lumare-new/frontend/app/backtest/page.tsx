"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";

interface BucketStat {
  bucket: string;
  total: number;
  wins: number | null;
  avg_pnl: number | null;
}

interface Performance {
  total_signals: number;
  resolved: number;
  win_rate: number | null;
  avg_pnl_pct: number | null;
  best_pnl_pct: number | null;
  worst_pnl_pct: number | null;
  avg_score: number | null;
  by_score_bucket: BucketStat[];
}

interface Report {
  data_source: string;
  polygon_available: boolean;
  performance: Performance;
  open_signals: number;
  note: string;
}

function pct(v: number | null) {
  if (v === null || v === undefined) return "—";
  const color = v >= 0 ? "text-[#22c55e]" : "text-[#e05252]";
  return <span className={color}>{v >= 0 ? "+" : ""}{v.toFixed(1)}%</span>;
}

function winRate(v: number | null) {
  if (v === null) return "—";
  const color = v >= 60 ? "text-[#22c55e]" : v >= 50 ? "text-white" : "text-[#e05252]";
  return <span className={color}>{v.toFixed(1)}%</span>;
}

export default function BacktestPage() {
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [logging, setLogging] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [symbols, setSymbols] = useState("AAPL,TSLA,NVDA,SPY,QQQ,MSFT,META,AMZN");
  const [message, setMessage] = useState<string | null>(null);

  async function fetchReport() {
    setLoading(true);
    const data = await apiFetch<Report>("/api/backtest/options/report");
    setReport(data);
    setLoading(false);
  }

  async function logForward() {
    setLogging(true);
    setMessage(null);
    const symList = symbols.split(",").map((s) => s.trim()).filter(Boolean);
    const result = await apiFetch<{ logged: number; symbols_scanned: number }>(
      "/api/backtest/options/log",
      { method: "POST", body: JSON.stringify({ symbols: symList }) }
    );
    if (result) {
      setMessage(`Logged ${result.logged} signals across ${result.symbols_scanned} symbols.`);
      fetchReport();
    }
    setLogging(false);
  }

  async function resolveOutcomes() {
    setResolving(true);
    setMessage(null);
    const result = await apiFetch<{ resolved: number }>(
      "/api/backtest/options/resolve",
      { method: "POST" }
    );
    if (result) {
      setMessage(`Resolved ${result.resolved} expired signals.`);
      fetchReport();
    }
    setResolving(false);
  }

  useEffect(() => { fetchReport(); }, []);

  const perf = report?.performance;

  return (
    <div className="min-h-screen bg-[#080808] text-white p-6 max-w-5xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold font-['Space_Grotesk']">Options Signal Backtest</h1>
        <p className="text-[#888888] text-sm mt-1 font-['Inter']">
          Forward tracking + historical outcome resolution for scanner recommendations
        </p>
      </div>

      {/* Data source badge */}
      {report && (
        <div className={`inline-flex items-center gap-2 px-3 py-1 rounded text-xs mb-6 font-['Space_Mono'] ${
          report.polygon_available
            ? "bg-[#22c55e]/10 text-[#22c55e] border border-[#22c55e]/20"
            : "bg-[#888888]/10 text-[#888888] border border-[#888888]/20"
        }`}>
          <span className={`w-1.5 h-1.5 rounded-full ${report.polygon_available ? "bg-[#22c55e]" : "bg-[#888888]"}`} />
          {report.polygon_available ? "Polygon — full historical mode" : "yfinance — forward tracking only"}
        </div>
      )}

      {report?.note && (
        <div className="bg-[#111111] border border-[#222] rounded p-4 mb-6 text-[#888888] text-sm font-['Inter']">
          {report.note}
        </div>
      )}

      {/* Stat grid */}
      {loading ? (
        <div className="text-[#888888] font-['Inter']">Loading…</div>
      ) : perf ? (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
            {[
              { label: "Total Signals", value: perf.total_signals ?? 0 },
              { label: "Resolved", value: perf.resolved ?? 0 },
              { label: "Open", value: report?.open_signals ?? 0 },
              { label: "Avg Score", value: perf.avg_score !== null ? perf.avg_score : "—" },
            ].map((s) => (
              <div key={s.label} className="bg-[#111111] rounded-lg p-4 border border-[#1a1a1a]">
                <div className="text-[#888888] text-xs font-['Inter'] mb-1">{s.label}</div>
                <div className="text-xl font-['Space_Mono']">{s.value}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
            <div className="bg-[#111111] rounded-lg p-4 border border-[#1a1a1a]">
              <div className="text-[#888888] text-xs font-['Inter'] mb-1">Win Rate</div>
              <div className="text-xl font-['Space_Mono']">{winRate(perf.win_rate)}</div>
              <div className="text-[#888888] text-xs mt-1">Target ≥60%</div>
            </div>
            <div className="bg-[#111111] rounded-lg p-4 border border-[#1a1a1a]">
              <div className="text-[#888888] text-xs font-['Inter'] mb-1">Avg P&amp;L</div>
              <div className="text-xl font-['Space_Mono']">{pct(perf.avg_pnl_pct)}</div>
            </div>
            <div className="bg-[#111111] rounded-lg p-4 border border-[#1a1a1a]">
              <div className="text-[#888888] text-xs font-['Inter'] mb-1">Best Trade</div>
              <div className="text-xl font-['Space_Mono']">{pct(perf.best_pnl_pct)}</div>
            </div>
            <div className="bg-[#111111] rounded-lg p-4 border border-[#1a1a1a]">
              <div className="text-[#888888] text-xs font-['Inter'] mb-1">Worst Trade</div>
              <div className="text-xl font-['Space_Mono']">{pct(perf.worst_pnl_pct)}</div>
            </div>
          </div>

          {/* Score bucket breakdown */}
          {perf.by_score_bucket.length > 0 && (
            <div className="bg-[#111111] rounded-lg border border-[#1a1a1a] mb-8 overflow-hidden">
              <div className="px-4 py-3 border-b border-[#1a1a1a]">
                <h2 className="text-sm font-['Space_Grotesk'] font-semibold">Performance by Score Bucket</h2>
              </div>
              <table className="w-full text-sm font-['Space_Mono']">
                <thead>
                  <tr className="text-[#888888] text-xs border-b border-[#1a1a1a]">
                    <th className="text-left px-4 py-2">Score</th>
                    <th className="text-right px-4 py-2">Signals</th>
                    <th className="text-right px-4 py-2">Wins</th>
                    <th className="text-right px-4 py-2">Win Rate</th>
                    <th className="text-right px-4 py-2">Avg P&amp;L</th>
                  </tr>
                </thead>
                <tbody>
                  {perf.by_score_bucket.map((b) => {
                    const wr = b.wins !== null && b.total ? b.wins / b.total * 100 : null;
                    return (
                      <tr key={b.bucket} className="border-b border-[#1a1a1a] last:border-0">
                        <td className="px-4 py-3">{b.bucket}</td>
                        <td className="text-right px-4 py-3">{b.total}</td>
                        <td className="text-right px-4 py-3">{b.wins ?? "—"}</td>
                        <td className="text-right px-4 py-3">{winRate(wr)}</td>
                        <td className="text-right px-4 py-3">{pct(b.avg_pnl)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {perf.total_signals === 0 && (
            <div className="text-center py-12 text-[#888888] font-['Inter']">
              <div className="text-4xl mb-3">📊</div>
              <p>No signals logged yet.</p>
              <p className="text-sm mt-1">Use "Log Forward Signals" below to start tracking.</p>
            </div>
          )}
        </>
      ) : (
        <div className="text-[#888888] font-['Inter']">Could not load report — is the backend running?</div>
      )}

      {/* Controls */}
      <div className="bg-[#111111] rounded-lg border border-[#1a1a1a] p-5">
        <h2 className="text-sm font-['Space_Grotesk'] font-semibold mb-4">Controls</h2>

        <div className="mb-4">
          <label className="text-xs text-[#888888] font-['Inter'] mb-1 block">Symbols to scan (comma-separated)</label>
          <input
            value={symbols}
            onChange={(e) => setSymbols(e.target.value)}
            className="w-full bg-[#080808] border border-[#222] rounded px-3 py-2 text-sm font-['Space_Mono'] text-white focus:outline-none focus:border-[#444]"
          />
        </div>

        <div className="flex gap-3 flex-wrap">
          <button
            onClick={logForward}
            disabled={logging}
            className="px-4 py-2 bg-white text-black text-sm font-['Space_Grotesk'] font-semibold rounded hover:bg-[#ddd] disabled:opacity-50 transition"
          >
            {logging ? "Scanning…" : "Log Forward Signals"}
          </button>
          <button
            onClick={resolveOutcomes}
            disabled={resolving}
            className="px-4 py-2 bg-[#1a1a1a] text-white text-sm font-['Space_Grotesk'] border border-[#333] rounded hover:bg-[#222] disabled:opacity-50 transition"
          >
            {resolving ? "Resolving…" : "Resolve Expired Signals"}
          </button>
          <button
            onClick={fetchReport}
            className="px-4 py-2 bg-[#1a1a1a] text-[#888888] text-sm font-['Space_Grotesk'] border border-[#333] rounded hover:bg-[#222] transition"
          >
            Refresh
          </button>
        </div>

        {message && (
          <p className="mt-3 text-sm text-[#22c55e] font-['Inter']">{message}</p>
        )}

        <p className="mt-4 text-xs text-[#555] font-['Inter']">
          Forward signals are logged now and resolved at expiry. Add POLYGON_API_KEY to unlock historical outcome resolution.
        </p>
      </div>
    </div>
  );
}
