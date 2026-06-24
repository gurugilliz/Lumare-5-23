"use client";

import { useEffect, useState } from "react";
import { Card } from "@/components/ui/Card";
import { Scale } from "lucide-react";
import { apiFetch } from "@/lib/api";

interface COTReport {
  symbol: string;
  report_date: string;
  contract_name: string;
  open_interest: number | null;
  change_in_open_interest: number | null;
  spec_label: string;
  spec_long: number | null;
  spec_short: number | null;
  comm_label: string;
  comm_long: number | null;
  comm_short: number | null;
  pct_oi_spec_long: number | null;
  pct_oi_spec_short: number | null;
}

interface COTResponse {
  symbol: string;
  supported: boolean;
  reports: COTReport[];
  count: number;
  source: string;
}

interface COTPositioningProps {
  symbol: string;
  contractName: string;
  weeks?: number;
}

function net(long: number | null, short: number | null): number | null {
  if (long == null || short == null) return null;
  return long - short;
}

function fmtCount(n: number | null): string {
  if (n == null) return "—";
  return n.toLocaleString("en-US");
}

function fmtNet(n: number | null): string {
  if (n == null) return "—";
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toLocaleString("en-US")}`;
}

const REAL_SOURCES = new Set(["live_cftc", "sqlite_cache"]);

/**
 * Weekly CFTC Commitment of Traders positioning — REAL data pulled from the
 * CFTC's public Socrata Open Data API (free government data, no key needed).
 * Routes each contract to the CFTC report that actually covers it (Traders in
 * Financial Futures for index/rates/FX, Disaggregated for metals/energy) and
 * preserves that report's own trader-category labels rather than forcing a
 * false equivalence between "Leveraged Funds" and "Managed Money".
 *
 * `source` from the API tells us whether this render is real CFTC data or a
 * mock fallback (e.g. the live endpoint was unreachable) — surfaced honestly
 * in the footer per CLAUDE.md #1 ("empty state > fake state").
 */
export function COTPositioning({ symbol, contractName, weeks = 12 }: COTPositioningProps) {
  const [data, setData] = useState<COTResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    apiFetch<COTResponse>(`/api/alpha/cot/${symbol}?weeks=${weeks}`).then((res) => {
      if (!cancelled) {
        setData(res);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [symbol, weeks]);

  if (!loading && (!data || !data.supported || data.reports.length === 0)) {
    return (
      <Card padding="none">
        <div className="px-5 py-4 border-b border-border flex items-center gap-2">
          <Scale className="w-4 h-4 text-text-secondary" />
          <span className="text-sm font-heading text-text-primary">CFTC Positioning (COT)</span>
        </div>
        <div className="px-5 py-8 text-center text-sm text-text-tertiary">
          No CFTC Commitment of Traders data available for {symbol}.
        </div>
      </Card>
    );
  }

  const reports = data?.reports ?? [];
  const latest = reports[0];
  const isRealData = !!data && REAL_SOURCES.has(data.source);

  const specNets = reports.map((r) => net(r.spec_long, r.spec_short)).filter((n): n is number => n != null);
  const maxAbsNet = Math.max(...specNets.map((n) => Math.abs(n)), 1);
  const latestSpecNet = latest ? net(latest.spec_long, latest.spec_short) : null;
  const latestCommNet = latest ? net(latest.comm_long, latest.comm_short) : null;

  return (
    <Card padding="none">
      <div className="px-5 py-4 border-b border-border flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Scale className="w-4 h-4 text-text-secondary" />
          <span className="text-sm font-heading text-text-primary">CFTC Positioning (COT)</span>
        </div>
        {latest && (
          <span className="text-xs text-text-tertiary font-mono">
            week of {latest.report_date} · {latest.contract_name}
          </span>
        )}
      </div>

      {loading || !latest ? (
        <div className="px-5 py-8 text-center text-sm text-text-tertiary">Loading positioning data…</div>
      ) : (
        <div className="p-5 space-y-5">
          {/* Headline: latest week's net positioning by category */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="rounded-card border border-border p-3">
              <div className="text-[10px] uppercase tracking-wide text-text-tertiary mb-1">{latest.spec_label} (speculators)</div>
              <div className={`text-lg font-heading font-mono ${latestSpecNet != null && latestSpecNet >= 0 ? "text-profit" : "text-loss"}`}>
                {fmtNet(latestSpecNet)} <span className="text-xs text-text-tertiary font-sans">net contracts</span>
              </div>
              <div className="text-xs text-text-tertiary font-mono mt-1">
                long {fmtCount(latest.spec_long)} · short {fmtCount(latest.spec_short)}
                {latest.pct_oi_spec_long != null && ` · ${latest.pct_oi_spec_long}% / ${latest.pct_oi_spec_short}% of OI`}
              </div>
            </div>
            <div className="rounded-card border border-border p-3">
              <div className="text-[10px] uppercase tracking-wide text-text-tertiary mb-1">{latest.comm_label} (hedgers)</div>
              <div className={`text-lg font-heading font-mono ${latestCommNet != null && latestCommNet >= 0 ? "text-profit" : "text-loss"}`}>
                {fmtNet(latestCommNet)} <span className="text-xs text-text-tertiary font-sans">net contracts</span>
              </div>
              <div className="text-xs text-text-tertiary font-mono mt-1">
                long {fmtCount(latest.comm_long)} · short {fmtCount(latest.comm_short)}
              </div>
            </div>
          </div>

          {/* Open interest */}
          <div className="flex items-center gap-6 text-xs text-text-tertiary font-mono">
            <span>Open interest: <span className="text-text-secondary">{fmtCount(latest.open_interest)}</span></span>
            {latest.change_in_open_interest != null && (
              <span>
                Δ vs prior week:{" "}
                <span className={latest.change_in_open_interest >= 0 ? "text-profit" : "text-loss"}>
                  {fmtNet(latest.change_in_open_interest)}
                </span>
              </span>
            )}
          </div>

          {/* Net-positioning history — real weekly net values, oldest to newest */}
          <div>
            <div className="text-[10px] uppercase tracking-wide text-text-tertiary mb-2">
              {latest.spec_label} net positioning — last {reports.length} weeks
            </div>
            <div className="flex items-end gap-1 h-20">
              {[...reports].reverse().map((r) => {
                const n = net(r.spec_long, r.spec_short);
                const heightPct = n == null ? 0 : Math.max(6, (Math.abs(n) / maxAbsNet) * 100);
                const positive = (n ?? 0) >= 0;
                return (
                  <div key={r.report_date} className="flex-1 h-full flex flex-col justify-center" title={`${r.report_date}: ${fmtNet(n)}`}>
                    <div className="w-full h-1/2 flex items-end">
                      {positive && <div className="w-full rounded-t-sm bg-profit/70" style={{ height: `${heightPct / 2}%` }} />}
                    </div>
                    <div className="w-full h-px bg-border" />
                    <div className="w-full h-1/2 flex items-start">
                      {!positive && <div className="w-full rounded-b-sm bg-loss/70" style={{ height: `${heightPct / 2}%` }} />}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex justify-between text-[10px] text-text-tertiary font-mono mt-1">
              <span>{reports[reports.length - 1]?.report_date}</span>
              <span>{reports[0]?.report_date}</span>
            </div>
          </div>
        </div>
      )}

      <div className="px-5 py-2.5 text-[10px] text-text-tertiary border-t border-border leading-relaxed">
        {isRealData ? (
          <>
            Real weekly positioning from the CFTC&apos;s public Commitment of Traders report
            ({latest?.contract_name ?? contractName}) — sourced directly from the CFTC Socrata Open Data API
            (free government data, no API key required). &quot;{latest?.spec_label}&quot; and &quot;{latest?.comm_label}&quot;
            are the CFTC&apos;s own trader-category names for this contract&apos;s report type — not normalized across
            report types, since the categories aren&apos;t equivalent.
          </>
        ) : (
          <>
            <span className="text-loss font-medium">Sample data — not real CFTC figures.</span> The live CFTC endpoint
            was unreachable when this loaded, so synthetic placeholder positioning is shown instead of stale or invented
            real-looking numbers. Refresh to retry the live source.
          </>
        )}
      </div>
    </Card>
  );
}
