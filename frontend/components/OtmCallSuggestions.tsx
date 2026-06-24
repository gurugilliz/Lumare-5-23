"use client";

/**
 * OtmCallSuggestions — the "Best OTM Calls" list, ranked from REAL Polygon
 * options data via /api/options/suggestions. No synthetic fallback: if real
 * data is unavailable it shows an explicit error state explaining why, rather
 * than fabricating a chain.
 */
import { useEffect, useState, useCallback } from "react";
import {
  Loader2, RefreshCw, TrendingUp, ChevronDown, ChevronUp, AlertTriangle,
  BookmarkPlus, Check,
} from "lucide-react";
import { apiFetchDetailed, apiFetch } from "@/lib/api";

interface Pick {
  ticker: string;
  option_ticker: string;
  option_type: string;
  strike: number;
  expiry: string;
  dte: number;
  underlying_price: number;
  mid_price: number;
  bid: number | null;
  ask: number | null;
  delta: number | null;
  gamma: number | null;
  theta: number | null;
  vega: number | null;
  iv: number | null;
  volume: number | null;
  open_interest: number | null;
  breakeven: number | null;
  score: number;
  score_breakdown: Record<string, number>;
  score_weights: Record<string, number>;
}

interface SuggestionsResponse {
  picks: Pick[];
  errors: Record<string, string>;
  generated_at: string;
  scored: number;
  universe_size: number;
}

const COMPONENT_LABELS: Record<string, string> = {
  liquidity: "Liquidity (volume + OI depth)",
  flow: "Flow (volume / open interest)",
  delta_zone: "Delta zone (OTM sweet spot)",
  value: "Value (time premium vs spot)",
  iv_posture: "IV posture (not overpaying)",
};

function scoreColor(s: number): string {
  return s >= 80 ? "#22c55e" : s >= 60 ? "#f59e0b" : "#e05252";
}

function strength(s: number): string {
  return s >= 80 ? "STRONG" : s >= 60 ? "MODERATE" : "WEAK";
}

export function OtmCallSuggestions() {
  const [data, setData] = useState<SuggestionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [logged, setLogged] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiFetchDetailed<SuggestionsResponse>("/api/options/suggestions?top_n=7");
    if (res.ok && res.data) {
      setData(res.data);
    } else {
      setError(res.error || "Failed to load suggestions.");
      setData(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const logPick = async (p: Pick) => {
    const payload = {
      ticker: p.ticker, option_type: "CALL", is_otm: true, strike: p.strike,
      expiry: p.expiry, dte_at_log: p.dte, score: p.score, mid_price: p.mid_price,
      underlying_price: p.underlying_price, delta: p.delta, gamma: p.gamma,
      theta: p.theta, vega: p.vega, iv: p.iv, volume: p.volume,
      open_interest: p.open_interest, breakeven: p.breakeven,
      score_breakdown: p.score_breakdown, notes: "Logged from Best OTM Calls",
    };
    const res = await apiFetch("/api/options/picks/log", {
      method: "POST", body: JSON.stringify(payload),
    });
    if (res) setLogged(prev => ({ ...prev, [p.option_ticker]: true }));
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <TrendingUp size={16} className="text-[#22c55e]" />
          <h2 className="font-heading text-lg font-semibold text-white">Best OTM Calls</h2>
          {data && <span className="text-[10px] font-mono text-white/40">{data.picks.length} picks · real Polygon data</span>}
        </div>
        <button onClick={load}
          className="flex items-center gap-1 px-2 py-1 rounded hover:bg-white/[0.06] text-white/40 hover:text-white transition-colors text-xs font-mono">
          <RefreshCw size={11} /> refresh
        </button>
      </div>

      {loading ? (
        <div className="bg-bg-card rounded-xl border border-white/[0.04] p-8 flex items-center justify-center gap-2">
          <Loader2 size={14} className="animate-spin text-white/40" />
          <span className="text-xs font-mono text-white/40">Loading real options data…</span>
        </div>
      ) : error ? (
        <div className="bg-bg-card rounded-xl border border-amber-500/20 p-5">
          <div className="flex items-start gap-2">
            <AlertTriangle size={16} className="text-amber-400 mt-0.5 flex-shrink-0" />
            <div>
              <p className="text-sm font-semibold text-amber-400 mb-1">Real options data unavailable</p>
              <p className="text-xs text-white/60 leading-relaxed font-mono">{error}</p>
              <p className="text-[11px] text-white/40 mt-2 leading-relaxed">
                No synthetic data is shown here by design — these picks must be backed by real prices.
                Common causes: the environment&apos;s network blocks <code>api.polygon.io</code>, or the Polygon
                key lacks an Options subscription.
              </p>
            </div>
          </div>
        </div>
      ) : data && data.picks.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {data.picks.map((p, i) => {
            const isOpen = expanded === p.option_ticker;
            return (
              <div key={p.option_ticker} className="bg-bg-card rounded-xl border border-white/[0.06] overflow-hidden">
                <div className="px-4 py-3 flex items-center justify-between border-b border-white/[0.04]">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-mono text-white/30">#{i + 1}</span>
                    <span className="font-mono font-bold text-white text-sm">{p.ticker}</span>
                    <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-[#22c55e]/10 text-[#22c55e]">CALL OTM</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded border"
                      style={{ color: scoreColor(p.score), borderColor: `${scoreColor(p.score)}33` }}>
                      {strength(p.score)}
                    </span>
                    <span className="font-mono font-bold text-xl" style={{ color: scoreColor(p.score) }}>
                      {Math.round(p.score)}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-4 divide-x divide-white/[0.04] border-b border-white/[0.04]">
                  <Cell label="STRIKE" value={`$${p.strike}`} />
                  <Cell label="EXPIRY" value={p.expiry.slice(5)} />
                  <Cell label="DTE" value={`${p.dte}d`} />
                  <Cell label="MID" value={`$${p.mid_price.toFixed(2)}`} />
                </div>
                <div className="grid grid-cols-4 divide-x divide-white/[0.04]">
                  <Cell label="Δ DELTA" value={p.delta != null ? p.delta.toFixed(2) : "—"} />
                  <Cell label="Γ GAMMA" value={p.gamma != null ? p.gamma.toFixed(3) : "—"} />
                  <Cell label="Θ THETA" value={p.theta != null ? p.theta.toFixed(2) : "—"} accent={p.theta != null && p.theta < 0 ? "#e05252" : undefined} />
                  <Cell label="V VEGA" value={p.vega != null ? p.vega.toFixed(2) : "—"} />
                </div>

                <div className="px-4 py-2.5 border-t border-white/[0.04] flex items-center justify-between text-[10px] font-mono text-white/40">
                  <span>BE ${p.breakeven?.toFixed(2) ?? "—"}</span>
                  <span>Vol {p.volume?.toLocaleString() ?? "—"}</span>
                  <span>OI {p.open_interest?.toLocaleString() ?? "—"}</span>
                  <span>IV {p.iv != null ? `${(p.iv * 100).toFixed(0)}%` : "—"}</span>
                </div>

                <div className="border-t border-white/[0.04]">
                  <button onClick={() => setExpanded(isOpen ? null : p.option_ticker)}
                    className="w-full flex items-center justify-between px-4 py-2 text-[11px] font-mono text-white/50 hover:text-white hover:bg-white/[0.02] transition-colors">
                    <span>Why {Math.round(p.score)}? — score breakdown</span>
                    {isOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                  </button>
                  {isOpen && (
                    <div className="px-4 pb-3 space-y-1.5">
                      {Object.entries(p.score_breakdown).map(([k, v]) => {
                        const w = p.score_weights?.[k] ?? 0;
                        return (
                          <div key={k} className="flex items-center gap-2">
                            <span className="text-[10px] font-mono text-white/50 w-44 shrink-0">{COMPONENT_LABELS[k] ?? k}</span>
                            <div className="flex-1 h-1.5 bg-bg-elevated rounded-full overflow-hidden">
                              <div className="h-full rounded-full" style={{ width: `${v * 100}%`, background: scoreColor(v * 100) }} />
                            </div>
                            <span className="text-[10px] font-mono text-white/60 w-20 text-right">
                              {(v * 100).toFixed(0)} ×{w.toFixed(2)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="border-t border-white/[0.04] px-4 py-2">
                  <button
                    onClick={() => logPick(p)}
                    disabled={logged[p.option_ticker]}
                    className="w-full flex items-center justify-center gap-1.5 py-1.5 text-[11px] font-mono font-semibold rounded transition-colors disabled:opacity-60 bg-[#8b5cf6]/15 hover:bg-[#8b5cf6]/25 text-[#8b5cf6] border border-[#8b5cf6]/25"
                  >
                    {logged[p.option_ticker]
                      ? <><Check size={11} /> Logged to backtest</>
                      : <><BookmarkPlus size={11} /> Log to backtest</>}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="bg-bg-card rounded-xl border border-white/[0.04] p-8 text-center">
          <p className="text-sm text-white/40 font-mono">No qualifying OTM calls found right now.</p>
        </div>
      )}
    </div>
  );
}

function Cell({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="px-2 py-2 text-center">
      <p className="text-[8px] uppercase tracking-wider text-white/30 font-mono">{label}</p>
      <p className="font-mono font-bold text-xs mt-0.5" style={{ color: accent || "rgba(255,255,255,0.85)" }}>{value}</p>
    </div>
  );
}
