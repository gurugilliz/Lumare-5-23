"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { LightweightFibChart } from "./LightweightFibChart";

type ChartType = "candles" | "line" | "area" | "bars";

interface TradingChartProps {
  symbol: string;
  initialTimeframe?: string;
  /** Fixed pixel height. Omit for auto (fills parent). Ignored in fullscreen mode. */
  height?: number;
  className?: string;
  showTimeframes?: boolean;
  showVolume?: boolean;
  /** Show a fullscreen toggle button */
  fullscreenable?: boolean;
  /** Use full TradingView embed (logged-in experience with paid indicators) */
  fullTV?: boolean;
}

const TIMEFRAMES = ["1M", "5M", "15M", "1H", "4H", "1D"] as const;

const CHART_TYPES: { key: ChartType; label: string }[] = [
  { key: "candles", label: "Candles" },
  { key: "line", label: "Line" },
  { key: "area", label: "Area" },
  { key: "bars", label: "Bars" },
];

// Map Lumare timeframe codes → TradingView interval codes
const TF_TO_TV: Record<string, string> = {
  "1m":  "1",
  "5M":  "5",
  "15M": "15",
  "1H":  "60",
  "4H":  "240",
  "1D":  "D",
  "1W":  "W",
  "1M":  "M",
};

// Default visible-range per timeframe. Without this, the TV widget auto-fits
// to the FULL available history — which crushes recent NVDA candles into a
// sliver at the bottom because 2014 data ($0.50) is ~400× smaller than
// current ($201). Pick a sensible window per interval.
// Docs: https://www.tradingview.com/widget-docs/widgets/charts/advanced-chart/
const TF_TO_RANGE: Record<string, string> = {
  "1m":  "1D",    // intraday minute → one day
  "5M":  "5D",    // 5-min → 1 week
  "15M": "5D",
  "1H":  "1M",    // 1 hour → 1 month
  "4H":  "3M",    // 4 hour → 3 months
  "1D":  "12M",   // daily → 1 year (what the user wanted)
  "1W":  "60M",   // weekly → 5 years
  "1M":  "ALL",   // monthly → full history is fine
};

// Map chart type → TradingView style number
// 1=Candles, 2=Line, 3=Area, 4=Bars (OHLC)
const CT_TO_TV: Record<ChartType, number> = {
  candles: 1,
  line:    2,
  area:    3,
  bars:    4,
};

/**
 * Map a Lumare symbol to a fully-qualified TradingView symbol.
 * TradingView widget resolves "NASDAQ:NVDA" → real data automatically.
 */
function toTVSymbol(symbol: string): string {
  // Crypto — use Binance pairs
  const cryptoMap: Record<string, string> = {
    BTCUSDT:  "BINANCE:BTCUSDT",
    ETHUSDT:  "BINANCE:ETHUSDT",
    SOLUSDT:  "BINANCE:SOLUSDT",
    XRPUSDT:  "BINANCE:XRPUSDT",
    ADAUSDT:  "BINANCE:ADAUSDT",
    AVAXUSDT: "BINANCE:AVAXUSDT",
    DOGEUSDT: "BINANCE:DOGEUSDT",
    LINKUSDT: "BINANCE:LINKUSDT",
    DOTUSDT:  "BINANCE:DOTUSDT",
    MATICUSDT:"BINANCE:MATICUSDT",
    // yfinance-style crypto tickers
    "BTC-USD": "BINANCE:BTCUSDT",
    "ETH-USD": "BINANCE:ETHUSDT",
    "SOL-USD": "BINANCE:SOLUSDT",
    "XRP-USD": "BINANCE:XRPUSDT",
  };

  // ETFs — AMEX/NYSE
  const etfMap: Record<string, string> = {
    SPY:  "AMEX:SPY",
    QQQ:  "NASDAQ:QQQ",
    VOO:  "AMEX:VOO",
    IWM:  "AMEX:IWM",
    GLD:  "AMEX:GLD",
    TLT:  "NASDAQ:TLT",
    DIA:  "AMEX:DIA",
    XLF:  "AMEX:XLF",
    XLK:  "AMEX:XLK",
  };

  // Individual stocks — NASDAQ / NYSE
  const stockMap: Record<string, string> = {
    AAPL:  "NASDAQ:AAPL",
    TSLA:  "NASDAQ:TSLA",
    NVDA:  "NASDAQ:NVDA",
    AMZN:  "NASDAQ:AMZN",
    MSFT:  "NASDAQ:MSFT",
    GOOG:  "NASDAQ:GOOG",
    GOOGL: "NASDAQ:GOOGL",
    META:  "NASDAQ:META",
    AMD:   "NASDAQ:AMD",
    INTC:  "NASDAQ:INTC",
    NFLX:  "NASDAQ:NFLX",
    JPM:   "NYSE:JPM",
    V:     "NYSE:V",
    MA:    "NYSE:MA",
    DIS:   "NYSE:DIS",
    BA:    "NYSE:BA",
    WMT:   "NYSE:WMT",
    GS:    "NYSE:GS",
    MS:    "NYSE:MS",
    CRWD:  "NASDAQ:CRWD",
    RKLB:  "NASDAQ:RKLB",
    LMT:   "NYSE:LMT",
    KTOS:  "NASDAQ:KTOS",
    MU:    "NASDAQ:MU",
    COIN:  "NASDAQ:COIN",
    HOOD:  "NASDAQ:HOOD",
    PLTR:  "NASDAQ:PLTR",
    BKSY:  "NYSE:BKSY",
    DOCN:  "NASDAQ:DOCN",
    PL:    "NYSE:PL",
    SMR:   "NYSE:SMR",
    AVGO:  "NASDAQ:AVGO",
    XOM:   "NYSE:XOM",
  };

  return (
    cryptoMap[symbol] ??
    etfMap[symbol] ??
    stockMap[symbol] ??
    symbol  // pass-through — TradingView will try to resolve it
  );
}

export function TradingChart({
  symbol,
  initialTimeframe = "1H",
  height,
  className = "",
  showTimeframes = true,
  fullscreenable = false,
  fullTV = false,
}: TradingChartProps) {
  const [showStudies, setShowStudies] = useState(false);
  // Phase X: separate Fib toggle so users can show JUST fib without RSI/MACD.
  const [showFib, setShowFib] = useState(false);
  const [tvMode, setTvMode] = useState<"widget" | "full">(fullTV ? "full" : "widget");
  const containerRef  = useRef<HTMLDivElement>(null);
  const wrapperRef    = useRef<HTMLDivElement>(null);
  const widgetRef     = useRef<any>(null);
  const [activeTimeframe, setActiveTimeframe] = useState(initialTimeframe);
  const [chartType, setChartType]             = useState<ChartType>("candles");
  const [isFullscreen, setIsFullscreen]       = useState(false);

  const toggleFullscreen = useCallback(() => {
    setIsFullscreen((prev) => !prev);
  }, []);

  // Keyboard escape to exit fullscreen
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setIsFullscreen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Build / rebuild the TradingView widget whenever symbol, timeframe, or type changes
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Clear previous widget
    container.innerHTML = "";

    const tvSymbol   = toTVSymbol(symbol);
    const tvInterval = TF_TO_TV[activeTimeframe] ?? "60";
    const tvStyle    = CT_TO_TV[chartType];

    // TradingView Advanced Chart Widget — fully free, real live data
    const script = document.createElement("script");
    script.type  = "text/javascript";
    script.src   = "https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js";
    script.async = true;
    // Build study list from independent toggles.
    const studies: string[] = [];
    if (showFib) studies.push("STD;Auto%1Fib%1Retracement");
    if (showStudies) {
      studies.push("STD;RSI");
      studies.push("STD;MACD");
    }

    script.innerHTML = JSON.stringify({
      autosize:          true,
      symbol:            tvSymbol,
      interval:          tvInterval,
      // `range` sets the default visible window. Without this, TV defaults
      // to ALL-history which makes long-history names like NVDA unusable
      // at 1D (old $0.50 candles crush the 0-$200 y-axis range).
      range:             TF_TO_RANGE[activeTimeframe] ?? "12M",
      timezone:          "Etc/UTC",
      theme:             "dark",
      style:             String(tvStyle),
      locale:            "en",
      backgroundColor:   "var(--bg-primary)",
      gridColor:         "var(--bg-elevated)",
      hide_top_toolbar:  false,
      hide_legend:       false,
      hide_side_toolbar: false,
      allow_symbol_change: false,
      save_image:        false,
      calendar:          false,
      studies:           studies,
      drawings_access:   { type: "all" },
      support_host:      "https://www.tradingview.com",
      // Brand-consistent candle + volume palette — matches the rest of
      // Lumare's UI (#22c55e / #e05252) instead of TV defaults.
      overrides: {
        "mainSeriesProperties.candleStyle.upColor":         "#22c55e",
        "mainSeriesProperties.candleStyle.downColor":       "#e05252",
        "mainSeriesProperties.candleStyle.wickUpColor":     "#22c55e",
        "mainSeriesProperties.candleStyle.wickDownColor":   "#e05252",
        "mainSeriesProperties.candleStyle.borderUpColor":   "#22c55e",
        "mainSeriesProperties.candleStyle.borderDownColor": "#e05252",
        "volumePaneSize": "small",
      },
    });

    const wrapper = document.createElement("div");
    wrapper.className = "tradingview-widget-container__widget";
    wrapper.style.height = "100%";
    wrapper.style.width  = "100%";

    container.appendChild(wrapper);
    container.appendChild(script);

    widgetRef.current = script;

    return () => {
      container.innerHTML = "";
    };
  }, [symbol, activeTimeframe, chartType, showStudies, showFib]);

  // Fullscreen: fixed overlay covering the whole viewport
  // Normal: fill parent if no height given, else fixed pixel height
  const fillParent = height === undefined && !isFullscreen;

  return (
    <div
      ref={wrapperRef}
      className={`relative ${isFullscreen ? "fixed inset-0 z-[200] bg-bg-primary" : fillParent ? "flex flex-col h-full" : ""} ${className}`}
      style={isFullscreen ? { fontFamily: "'Space Mono', monospace" } : { fontFamily: "'Space Mono', monospace" }}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between px-4 py-3 flex-wrap gap-2"
        style={{ borderBottom: "1px solid #1a1a1a" }}
      >
        <div className="flex items-center gap-3">
          <span className="text-sm font-semibold" style={{ color: "#e0e0e0" }}>
            {symbol}
          </span>
          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-400">
            LIVE
          </span>
        </div>

        <div className="flex items-center gap-3">
          {/* Chart type selector */}
          <div className="flex items-center gap-0.5 bg-bg-card rounded-md p-0.5">
            {CHART_TYPES.map((ct) => (
              <button
                key={ct.key}
                onClick={() => setChartType(ct.key)}
                className="px-2 py-1 text-[10px] rounded transition-all"
                style={{
                  background: chartType === ct.key ? "var(--bg-elevated)" : "transparent",
                  color:      chartType === ct.key ? "#e0e0e0" : "#666",
                  border:     chartType === ct.key ? "1px solid #333" : "1px solid transparent",
                  cursor:     "pointer",
                }}
              >
                {ct.label}
              </button>
            ))}
          </div>

          {/* Timeframe selector */}
          {showTimeframes && (
            <div className="flex items-center gap-0.5 bg-bg-card rounded-md p-0.5">
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf}
                  onClick={() => setActiveTimeframe(tf)}
                  className="px-2.5 py-1 text-xs rounded transition-all"
                  style={{
                    background: activeTimeframe === tf ? "var(--bg-elevated)" : "transparent",
                    color:      activeTimeframe === tf ? "#e0e0e0" : "#666",
                    border:     activeTimeframe === tf ? "1px solid #333" : "1px solid transparent",
                    cursor:     "pointer",
                  }}
                >
                  {tf}
                </button>
              ))}
            </div>
          )}

          {/* Dedicated Auto-Fib toggle — one click to overlay fib levels */}
          <button
            onClick={() => setShowFib(prev => !prev)}
            title={showFib ? "Hide Auto Fib Retracement" : "Show Auto Fib Retracement"}
            data-testid="fib-toggle"
            style={{
              background: showFib ? "#8b5cf620" : "transparent",
              border: showFib ? "1px solid #8b5cf660" : "1px solid #333",
              borderRadius: "6px",
              padding: "4px 8px",
              cursor: "pointer",
              color: showFib ? "#8b5cf6" : "var(--text-secondary)",
              fontSize: "10px",
              fontWeight: 600,
              fontFamily: "'Space Mono', monospace",
              display: "flex",
              alignItems: "center",
              gap: "4px",
            }}
          >
            <span style={{ fontSize: "12px" }}>{"\u03C6"}</span>
            Fib
          </button>

          {/* RSI + MACD indicators toggle (separate from Fib) */}
          <button
            onClick={() => setShowStudies(prev => !prev)}
            title={showStudies ? "Hide RSI + MACD panels" : "Show RSI + MACD panels"}
            style={{
              background: showStudies ? "#3b82f615" : "transparent",
              border: showStudies ? "1px solid #3b82f640" : "1px solid #333",
              borderRadius: "6px",
              padding: "4px 8px",
              cursor: "pointer",
              color: showStudies ? "#3b82f6" : "var(--text-secondary)",
              fontSize: "10px",
              fontWeight: 600,
              fontFamily: "'Space Mono', monospace",
              display: "flex",
              alignItems: "center",
              gap: "4px",
            }}
          >
            RSI/MACD
          </button>

          {/* TV Mode toggle */}
          <button
            onClick={() => setTvMode(prev => prev === "widget" ? "full" : "widget")}
            title={tvMode === "full" ? "Switch to widget mode" : "Switch to full TradingView (with your paid indicators)"}
            style={{
              background: tvMode === "full" ? "#22c55e15" : "transparent",
              border: tvMode === "full" ? "1px solid #22c55e40" : "1px solid #333",
              borderRadius: "6px",
              padding: "4px 8px",
              cursor: "pointer",
              color: tvMode === "full" ? "#22c55e" : "var(--text-secondary)",
              fontSize: "10px",
              fontWeight: 600,
              fontFamily: "'Space Mono', monospace",
            }}
          >
            {tvMode === "full" ? "Full TV" : "Widget"}
          </button>

          {/* Fullscreen toggle */}
          {fullscreenable && (
            <button
              onClick={toggleFullscreen}
              title={isFullscreen ? "Exit fullscreen (Esc)" : "Fullscreen"}
              style={{
                background: "transparent",
                border: "1px solid #333",
                borderRadius: "6px",
                padding: "4px 7px",
                cursor: "pointer",
                color: "var(--text-secondary)",
                display: "flex",
                alignItems: "center",
              }}
            >
              {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>
          )}
        </div>
      </div>

      {/* Chart body:
          - If Fib toggle is on → native lightweight-charts with real fib
            price-lines drawn on the chart (TV embed can't accept overlays).
          - Else if "Full TV" mode → iframe to tradingview.com (uses user's
            logged-in account + paid indicators).
          - Else → TradingView Advanced Chart embed widget. */}
      {showFib ? (
        <div
          className={`w-full ${(fillParent || isFullscreen) ? "flex-1 min-h-0" : ""}`}
          style={
            isFullscreen
              ? { height: "calc(100vh - 54px)" }
              : fillParent
              ? { height: "100%" }
              : { height: height ?? 860 }
          }
        >
          <LightweightFibChart symbol={symbol} timeframe={activeTimeframe} />
        </div>
      ) : tvMode === "full" ? (
        <iframe
          src={`https://www.tradingview.com/chart/?symbol=${toTVSymbol(symbol)}&interval=${TF_TO_TV[activeTimeframe] ?? "60"}&theme=dark`}
          className={`w-full border-0 ${(fillParent || isFullscreen) ? "flex-1 min-h-0" : ""}`}
          style={
            isFullscreen
              ? { height: "calc(100vh - 54px)" }
              : fillParent
              ? { height: "100%" }
              : { height: height ?? 860 }
          }
          allow="fullscreen"
        />
      ) : (
        <div
          ref={containerRef}
          className={`tradingview-widget-container w-full ${(fillParent || isFullscreen) ? "flex-1 min-h-0" : ""}`}
          style={
            isFullscreen
              ? { height: "calc(100vh - 54px)" }
              : fillParent
              ? { height: "100%" }
              : { height: height ?? 860 }
          }
        />
      )}
    </div>
  );
}
