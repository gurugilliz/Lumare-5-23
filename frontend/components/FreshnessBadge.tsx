/**
 * FreshnessBadge — inline indicator of "how fresh is this number?"
 *
 * Depth #4. Any price-backed figure the user sees should be able to
 * answer where it came from and how old it is. This component renders
 * that in a minimal, non-intrusive way: a tiny colored dot + a short
 * age string, with a tooltip showing the full source + fetched_at.
 *
 * Usage
 * -----
 *   <FreshnessBadge fetchedAt={price.fetched_at} source={price.source}
 *                   kind="intraday_price" />
 *
 * Colors
 * ------
 *   green   — fresh (age < threshold)
 *   amber   — stale (age > threshold)
 *   gray    — unknown (no fetched_at supplied)
 *   red     — mock / degraded source (regardless of age)
 */
"use client";

import { useEffect, useState } from "react";

type Kind =
  | "intraday_price"
  | "intraday_bar_1m"
  | "intraday_bar_5m"
  | "daily_bar"
  | "fundamentals"
  | "earnings_calendar"
  | "default";

// Must match STALENESS_THRESHOLD_SECONDS in backend/data/provenance.py.
// If these diverge, the visual and the /api/health/data page will disagree.
const THRESHOLD_S: Record<Kind, number> = {
  intraday_price:    60,
  intraday_bar_1m:   120,
  intraday_bar_5m:   600,
  daily_bar:         25 * 3600,
  fundamentals:      14 * 86400,
  earnings_calendar: 7 * 86400,
  default:           600,
};

// Sources that signal the feed has degraded. These get a red dot even if
// the data is "fresh" — mock prices are never trustworthy.
const DEGRADED_SOURCES = new Set(["mock", "stub", "synthetic"]);

function ageSeconds(fetchedAt?: string | null): number | null {
  if (!fetchedAt) return null;
  const t = Date.parse(fetchedAt);
  if (Number.isNaN(t)) return null;
  return Math.max(0, (Date.now() - t) / 1000);
}

function fmtAge(seconds: number): string {
  if (seconds < 60)    return `${Math.floor(seconds)}s`;
  if (seconds < 3600)  return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

export function FreshnessBadge({
  fetchedAt,
  source,
  kind = "default",
  showSource = false,
  className = "",
}: {
  fetchedAt?: string | null;
  source?:    string;
  kind?:      Kind;
  /** If true, the source tag is rendered inline next to the age. */
  showSource?: boolean;
  className?:  string;
}) {
  // Tick once per second so the age stays accurate without parent rerenders.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => (t + 1) % 1_000_000), 1000);
    return () => clearInterval(id);
  }, []);

  const age       = ageSeconds(fetchedAt);
  const threshold = THRESHOLD_S[kind] ?? THRESHOLD_S.default;
  const degraded  = !!source && DEGRADED_SOURCES.has(source.toLowerCase());
  const unknown   = age === null;
  const stale     = !unknown && age! > threshold;

  const color =
    degraded ? "#e05252" :
    unknown  ? "var(--text-tertiary)"    :
    stale    ? "#f59e0b" :
    "#22c55e";

  const title =
    `${source ?? "unknown source"}` +
    (fetchedAt ? ` · fetched ${fetchedAt}` : "") +
    (age !== null ? ` · ${age.toFixed(0)}s old` : "") +
    (stale   ? " · STALE"     : "") +
    (degraded ? " · DEGRADED" : "");

  return (
    <span
      className={`inline-flex items-center gap-1 text-[9px] font-mono ${className}`}
      title={title}
    >
      <span
        className="inline-block w-1.5 h-1.5 rounded-full"
        style={{ backgroundColor: color }}
      />
      <span className="text-white/40">
        {unknown ? "—" : fmtAge(age!)}
      </span>
      {showSource && source && (
        <span className="text-white/30">· {source}</span>
      )}
      {degraded && (
        <span className="text-red-400/80 uppercase tracking-wider">mock</span>
      )}
    </span>
  );
}
