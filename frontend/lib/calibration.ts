/**
 * calibration.ts — Map raw signal scores to measured historical hit rate.
 *
 * Reads /api/scoring/calibration once (cached via useCalibration hook), then
 * scoreToEdge(score, playbook) returns the quantile band + hit rate + edge
 * vs base rate, derived from 20k+ labeled bars across 20 tickers (5y).
 *
 * No fake precision. Single-number "confidence 72%" is a lie; this returns
 * a band lookup like "score >= 44 → hit rate 49.2% (n=997, +4.8pp over base)".
 */

export interface QuantileBand {
  quantile: string;             // "top_50pct" | "top_25pct" | "top_9pct" | "top_5pct" | "top_1pct"
  score_threshold: number;
  n: number;
  hit_rate: number;             // 0.0-1.0
  edge_vs_base: number;         // delta from base_rate
}

export interface LabelCalibration {
  n: number;
  base_rate: number;
  brier_score: number;
  score_distribution: Record<string, number>;
  bands_by_quantile: QuantileBand[];
}

export interface CalibrationReport {
  available: boolean;
  reason?: string;
  generated_at?: string;
  tickers?: string[];
  total_rows?: number;
  scored_rows?: number;
  per_label?: Record<string, LabelCalibration>;
}

export type Playbook = "trend" | "reversion" | "breakout" | "scalp";
export type Direction = "long" | "short";

/**
 * Given a raw score and playbook, return the tightest matching quantile band
 * plus deltas for display. Returns null if calibration unavailable or score
 * is below the lowest band threshold.
 */
export function scoreToEdge(
  cal: CalibrationReport | null | undefined,
  score: number,
  playbook: Playbook = "trend",
  direction: Direction = "long",
): {
  hit_rate: number;
  base_rate: number;
  edge_pp: number;     // percentage points (e.g. +4.8)
  n: number;
  band_label: string;  // "top 5%", "top 25%", etc
} | null {
  if (!cal?.available || !cal.per_label) return null;
  const key = `label_${playbook}_${direction}`;
  const label = cal.per_label[key];
  if (!label || !label.bands_by_quantile?.length) return null;

  // Find the TIGHTEST band the score clears (e.g. top_1pct beats top_5pct).
  // Bands are ordered from loosest to tightest in the artifact.
  const cleared = label.bands_by_quantile.filter(b => score >= b.score_threshold);
  if (cleared.length === 0) {
    // Score below top-50pct threshold — show base rate, no edge.
    return {
      hit_rate: label.base_rate,
      base_rate: label.base_rate,
      edge_pp: 0,
      n: label.n,
      band_label: "below-universe",
    };
  }
  const tightest = cleared.reduce((a, b) =>
    a.score_threshold >= b.score_threshold ? a : b,
  );

  return {
    hit_rate: tightest.hit_rate,
    base_rate: label.base_rate,
    edge_pp: (tightest.hit_rate - label.base_rate) * 100,
    n: tightest.n,
    band_label: tightest.quantile.replace("_", " ").replace("pct", "%"),
  };
}

/**
 * Format an edge lookup into a human-readable one-liner for the verdict card.
 * Intentionally terse to respect low-noise UI; ~30-50 chars.
 *
 * Examples:
 *   "hit 49.2% vs 44.5% base (+4.8pp · n=997)"
 *   "no historical edge at this score"
 */
export function formatEdge(edge: ReturnType<typeof scoreToEdge>): string {
  if (!edge) return "calibration unavailable";
  const hitPct = (edge.hit_rate * 100).toFixed(1);
  const basePct = (edge.base_rate * 100).toFixed(1);
  const edgeStr = edge.edge_pp >= 0 ? `+${edge.edge_pp.toFixed(1)}pp` : `${edge.edge_pp.toFixed(1)}pp`;
  if (Math.abs(edge.edge_pp) < 0.5) {
    return `hit ${hitPct}% ≈ ${basePct}% base  (n=${edge.n})`;
  }
  return `hit ${hitPct}% vs ${basePct}% base  (${edgeStr} · n=${edge.n})`;
}

/**
 * Pick the most-likely playbook from a signal's tags/regime hints.
 * Falls back to "trend" which has the most measured positive edge.
 */
export function inferPlaybook(signal: {
  signal_label?: string;
  regime?: { trend?: string; structure?: string } | string | null;
  playbook?: string;
}): Playbook {
  const pb = signal.playbook?.toLowerCase() ?? "";
  if (pb.includes("breakout")) return "breakout";
  if (pb.includes("reversion") || pb.includes("mean")) return "reversion";
  if (pb.includes("scalp")) return "scalp";

  const regime = signal.regime;
  if (typeof regime === "object" && regime !== null) {
    // Clear breakout → breakout playbook regardless of trend.
    if (regime.structure === "breakout") return "breakout";

    // IF trend is directional (up/down), prefer "trend" playbook even if
    // structure is chop (uptrend-pulling-back is still a trend setup).
    const isTrending = regime.trend === "uptrend" || regime.trend === "downtrend";
    if (isTrending) return "trend";

    // Only true range/chop (no directional bias) uses reversion.
    if (regime.structure === "chop") return "reversion";
  }
  return "trend";
}
