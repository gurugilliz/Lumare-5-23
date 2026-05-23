"use client";

/**
 * LightweightFibChart — native candle chart with Auto-Fib price lines.
 *
 * Used when the user toggles the Fib overlay in TradingChart. TradingView's
 * embed widget won't accept custom drawings, so we render candles ourselves
 * using lightweight-charts (TradingView's free OSS library) and draw each
 * Fib level as a horizontal price line using `createPriceLine`.
 *
 * Data sources:
 *   • /api/markets/candles/{symbol}?timeframe=T — OHLCV series
 *   • /api/fibonacci/{symbol}?lookback=N       — 0 / 23.6 / 38.2 / 50 /
 *                                                 61.8 / 78.6 / 100 levels
 */

import { useEffect, useRef, useState } from "react";
import { createChart, ColorType, CrosshairMode, LineStyle, IChartApi, ISeriesApi, CandlestickData, UTCTimestamp } from "lightweight-charts";
import { apiFetch, API_BASE } from "@/lib/api";
import { Loader2 } from "lucide-react";

interface Props {
  symbol: string;
  timeframe: string;   // "1M" | "5M" | "15M" | "1H" | "4H" | "1D"
  lookback?: number;   // fib swing lookback, default 60
  className?: string;
}

interface Candle {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

interface FibLevel {
  name: string;
  ratio: number;
  price: number;
  color?: string;
}

interface FibResponse {
  symbol: string;
  timeframe: string;
  swing_high: number;
  swing_low: number;
  levels: FibLevel[];
  extensions?: FibLevel[];
  direction: "up" | "down";
}

// Color + style for each fib ratio. Golden pocket (0.618, 0.65) is emphasized.
function fibStyle(ratio: number): { color: string; lineStyle: LineStyle; width: 1 | 2 | 3 | 4 } {
  if (ratio === 0 || ratio === 1) return { color: "var(--text-secondary)", lineStyle: LineStyle.Solid,  width: 1 };
  if (ratio >= 0.5 && ratio <= 0.7) return { color: "#fbbf24", lineStyle: LineStyle.Solid,  width: 2 }; // golden pocket
  if (ratio === 0.5)                return { color: "#6b7280", lineStyle: LineStyle.Dashed, width: 1 };
  if (ratio < 0.5)                  return { color: "#22c55e", lineStyle: LineStyle.Dashed, width: 1 }; // shallow
  return                                   { color: "#e05252", lineStyle: LineStyle.Dashed, width: 1 }; // deep
}

// Lumare timeframe → candles API timeframe
const TF_TO_API: Record<string, string> = {
  "1m":  "1M",
  "1M":  "1M",
  "5M":  "5M",
  "15M": "15M",
  "1H":  "1H",
  "4H":  "4H",
  "1D":  "1D",
};

export function LightweightFibChart({ symbol, timeframe, lookback = 60, className = "" }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const fibLinesRef = useRef<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fibSummary, setFibSummary] = useState<{ swing_high: number; swing_low: number; dir: "up" | "down" } | null>(null);

  // Create chart instance once
  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;

    const chart = createChart(host, {
      layout: {
        background: { type: ColorType.Solid, color: "var(--bg-primary)" },
        textColor: "#9ca3af",
        fontFamily: "'Space Mono', monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: "var(--bg-elevated)" },
        horzLines: { color: "var(--bg-elevated)" },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "#333333", style: LineStyle.Dashed, width: 1 },
        horzLine: { color: "#333333", style: LineStyle.Dashed, width: 1 },
      },
      rightPriceScale: {
        borderColor: "var(--bg-elevated)",
      },
      timeScale: {
        borderColor: "var(--bg-elevated)",
        timeVisible: true,
        secondsVisible: false,
      },
      autoSize: true,
    });

    const series = chart.addCandlestickSeries({
      upColor: "#22c55e",
      downColor: "#e05252",
      wickUpColor: "#22c55e",
      wickDownColor: "#e05252",
      borderVisible: false,
    });

    chartRef.current = chart;
    seriesRef.current = series;

    const ro = new ResizeObserver(() => {
      if (host) chart.applyOptions({ width: host.clientWidth, height: host.clientHeight });
    });
    ro.observe(host);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, []);

  // Load candles + fib whenever symbol or timeframe changes
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      setLoading(true);
      setError(null);

      const tfApi = TF_TO_API[timeframe] ?? "1H";
      const [candlesRes, fibRes] = await Promise.all([
        apiFetch<{ candles: Candle[] }>(
          `/api/markets/candles/${encodeURIComponent(symbol)}?timeframe=${tfApi}&limit=500`
        ),
        apiFetch<FibResponse>(
          // Endpoint param is `tf`, not `timeframe`
          `/api/fibonacci/${encodeURIComponent(symbol)}?lookback=${lookback}&tf=${encodeURIComponent(tfApi)}`
        ).catch(() => null),
      ]);

      if (cancelled) return;
      const series = seriesRef.current;
      if (!series) return;

      // Candles — backend returns "YYYY-MM-DD HH:MM:SS+00:00" (space-separated,
      // not strictly ISO). Swap the space for 'T' so all browsers parse it.
      const raw = candlesRes?.candles ?? [];
      if (raw.length === 0) {
        setError("No candle data returned. Is the backend running?");
        setLoading(false);
        return;
      }
      const parseTs = (ts: string): number => {
        const iso = typeof ts === "string" ? ts.replace(" ", "T") : ts;
        const ms = new Date(iso).getTime();
        return Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN;
      };
      const data: CandlestickData<UTCTimestamp>[] = raw
        .map((c) => ({
          time: parseTs(c.timestamp) as UTCTimestamp,
          open: c.open,
          high: c.high,
          low:  c.low,
          close: c.close,
        }))
        .filter((d) => Number.isFinite(d.time as number)
          && Number.isFinite(d.open)
          && Number.isFinite(d.high)
          && Number.isFinite(d.low)
          && Number.isFinite(d.close));

      if (data.length === 0) {
        setError(`Candles returned ${raw.length} rows but none parsed. Timestamp format unexpected.`);
        setLoading(false);
        return;
      }

      // lightweight-charts requires strictly-increasing unique timestamps
      const seen = new Set<number>();
      const clean = data.filter((d) => {
        if (seen.has(d.time as number)) return false;
        seen.add(d.time as number);
        return true;
      }).sort((a, b) => (a.time as number) - (b.time as number));

      series.setData(clean);

      // Clear any existing fib lines, then add fresh ones
      for (const line of fibLinesRef.current) {
        try { series.removePriceLine(line); } catch {}
      }
      fibLinesRef.current = [];

      if (fibRes) {
        const all = [...(fibRes.levels ?? []), ...(fibRes.extensions ?? [])];
        for (const lvl of all) {
          const style = fibStyle(lvl.ratio);
          const line = series.createPriceLine({
            price:     lvl.price,
            color:     style.color,
            lineWidth: style.width,
            lineStyle: style.lineStyle,
            axisLabelVisible: true,
            title: `${(lvl.ratio * 100).toFixed(1)}%`,
          });
          fibLinesRef.current.push(line);
        }
        setFibSummary({
          swing_high: fibRes.swing_high,
          swing_low:  fibRes.swing_low,
          dir:        fibRes.direction,
        });
      } else {
        setFibSummary(null);
      }

      // Fit content
      const chart = chartRef.current;
      if (chart) chart.timeScale().fitContent();

      setLoading(false);
    };
    run();
    return () => { cancelled = true; };
  }, [symbol, timeframe, lookback]);

  return (
    <div className={`relative w-full h-full ${className}`}>
      <div ref={containerRef} className="w-full h-full" />

      {/* Loading overlay */}
      {loading && (
        <div className="absolute inset-0 flex items-center justify-center gap-2 bg-bg-primary/70 pointer-events-none">
          <Loader2 size={14} className="animate-spin text-[#8b5cf6]" />
          <span className="text-xs font-mono text-text-tertiary">Loading {symbol} {timeframe}…</span>
        </div>
      )}

      {/* Error overlay */}
      {error && !loading && (
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="bg-bg-card border border-red-500/30 rounded-lg px-4 py-2 text-xs font-mono text-red-400">
            {error}
          </div>
        </div>
      )}

      {/* Fib info badge */}
      {fibSummary && !loading && (
        <div className="absolute top-2 left-2 bg-bg-card/90 backdrop-blur border border-[#8b5cf6]/30 rounded-md px-2 py-1 text-[10px] font-mono text-[#8b5cf6] flex items-center gap-2 shadow-lg">
          <span>φ Auto-Fib · {fibSummary.dir === "up" ? "↑" : "↓"}</span>
          <span className="text-text-tertiary">
            {fibSummary.swing_low.toLocaleString(undefined, { maximumFractionDigits: 2 })} →{" "}
            {fibSummary.swing_high.toLocaleString(undefined, { maximumFractionDigits: 2 })}
          </span>
        </div>
      )}
    </div>
  );
}
