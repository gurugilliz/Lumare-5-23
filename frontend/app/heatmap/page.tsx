"use client";

/**
 * Heatmap — proper treemap-style stock heatmap.
 *
 * Uses TradingView's free embeddable Stock Heatmap widget (same one on
 * tradingview.com/markets/stocks-usa/market-movers-heatmap). Tiles are sized
 * by market-cap and colored by % change — matches the user's reference
 * screenshot exactly. No API key required; the widget loads its own data.
 *
 * We keep a lightweight Lumare-styled header on top for selector controls
 * (index, size-by, color-by, sector grouping), which we forward into the
 * widget config via the dataSource / blockColor / blockSize props.
 */

import { useEffect, useRef, useState } from "react";
import { LayoutGrid, Info } from "lucide-react";

type DataSource =
  | "SPX500"
  | "NASDAQ100"
  | "DJI"
  | "RUT"
  | "NDX"
  | "Crypto";

type BlockColor =
  | "change"
  | "change|60"
  | "change|240"
  | "change|W"
  | "change|1M"
  | "change|3M"
  | "change|12M"
  | "Perf.YTD"
  | "Volatility.W"
  | "Volatility.M"
  | "relative_volume_10d_calc";

type BlockSize =
  | "market_cap_basic"
  | "volume"
  | "number_of_employees"
  | "dividends_yield_current"
  | "earnings_per_share_basic_ttm";

const DATA_SOURCES: { key: DataSource; label: string; desc: string }[] = [
  { key: "SPX500",    label: "S&P 500",    desc: "500 largest US companies" },
  { key: "NASDAQ100", label: "NASDAQ 100", desc: "Top 100 non-financial NASDAQ" },
  { key: "DJI",       label: "Dow 30",     desc: "Dow Jones Industrial" },
  { key: "RUT",       label: "Russell 2K", desc: "Small-cap broad index" },
  { key: "NDX",       label: "NDX",        desc: "NASDAQ composite" },
  { key: "Crypto",    label: "Crypto",     desc: "Top crypto assets by cap" },
];

const COLOR_MODES: { key: BlockColor; label: string }[] = [
  { key: "change",         label: "1D Change" },
  { key: "change|60",      label: "1H Change" },
  { key: "change|W",       label: "1W Change" },
  { key: "change|1M",      label: "1M Change" },
  { key: "change|3M",      label: "3M Change" },
  { key: "change|12M",     label: "1Y Change" },
  { key: "Perf.YTD",       label: "YTD" },
  { key: "Volatility.W",   label: "Volatility" },
];

const SIZE_MODES: { key: BlockSize; label: string }[] = [
  { key: "market_cap_basic",          label: "Market Cap" },
  { key: "volume",                    label: "Volume" },
  { key: "dividends_yield_current",   label: "Dividend Yield" },
  { key: "earnings_per_share_basic_ttm", label: "EPS" },
];

function HeatmapWidget({
  dataSource,
  blockColor,
  blockSize,
}: {
  dataSource: DataSource;
  blockColor: BlockColor;
  blockSize: BlockSize;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isCrypto] = useState(dataSource === "Crypto");

  useEffect(() => {
    if (!containerRef.current) return;
    const host = containerRef.current;

    // Clear any previous widget instance
    host.innerHTML = "";

    const script = document.createElement("script");
    script.type = "text/javascript";
    script.async = true;

    if (dataSource === "Crypto") {
      // TradingView has a separate Crypto Coins Heatmap widget
      script.src =
        "https://s3.tradingview.com/external-embedding/embed-widget-crypto-coins-heatmap.js";
      script.innerHTML = JSON.stringify({
        dataSource: "Crypto",
        blockSize: "market_cap_calc",
        blockColor: "24h_close_change|5",
        locale: "en",
        symbolUrl: "",
        colorTheme: "dark",
        hasTopBar: false,
        isDataSetEnabled: false,
        isZoomEnabled: true,
        hasSymbolTooltip: true,
        isMonoSize: false,
        width: "100%",
        height: "100%",
      });
    } else {
      script.src =
        "https://s3.tradingview.com/external-embedding/embed-widget-stock-heatmap.js";
      script.innerHTML = JSON.stringify({
        exchanges: [],
        dataSource,
        grouping: "sector",
        blockSize,
        blockColor,
        locale: "en",
        symbolUrl: "",
        colorTheme: "dark",
        hasTopBar: false,
        isDataSetEnabled: false,
        isZoomEnabled: true,
        hasSymbolTooltip: true,
        isMonoSize: false,
        width: "100%",
        height: "100%",
      });
    }

    host.appendChild(script);

    return () => {
      host.innerHTML = "";
    };
  }, [dataSource, blockColor, blockSize]);

  return (
    <div
      ref={containerRef}
      className="tradingview-widget-container"
      style={{ width: "100%", height: "100%" }}
    >
      <div
        className="tradingview-widget-container__widget"
        style={{ width: "100%", height: "100%" }}
      />
    </div>
  );
}

export default function HeatmapPage() {
  const [dataSource, setDataSource] = useState<DataSource>("SPX500");
  const [blockColor, setBlockColor] = useState<BlockColor>("change");
  const [blockSize, setBlockSize] = useState<BlockSize>("market_cap_basic");
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);

  // Reset the "loaded at" stamp whenever the widget's config changes
  // (the HeatmapWidget remounts on key change anyway).
  useEffect(() => {
    setLoadedAt(new Date());
  }, [dataSource, blockColor, blockSize]);

  const isCrypto = dataSource === "Crypto";

  return (
    <div className="min-h-screen bg-bg-primary text-white">
      <div className="max-w-[1800px] mx-auto px-4 lg:px-6 py-4 space-y-4">
        {/* Header */}
        <header className="flex items-start justify-between flex-wrap gap-4">
          <div>
            <div className="flex items-center gap-2">
              <LayoutGrid size={18} className="text-[#8b5cf6]" />
              <h1 className="font-heading text-2xl font-bold tracking-tight">
                Market Heatmap
              </h1>
            </div>
            <p className="text-xs text-text-tertiary font-mono mt-1">
              {DATA_SOURCES.find((d) => d.key === dataSource)?.desc} · tiles
              sized by {isCrypto ? "market cap" : SIZE_MODES.find((s) => s.key === blockSize)?.label.toLowerCase()}
              , colored by {isCrypto ? "24h change" : COLOR_MODES.find((c) => c.key === blockColor)?.label.toLowerCase()}
            </p>
          </div>

          {/* Legend */}
          <div className="flex items-center gap-2 bg-bg-card border border-white/[0.06] rounded-lg px-3 py-2">
            <span className="text-[10px] font-mono text-text-tertiary">-5%</span>
            <div className="flex h-3">
              {["#7f1d1d", "#b91c1c", "#dc2626", "#1f2937", "#059669", "#10b981", "#34d399"].map((c) => (
                <div key={c} style={{ backgroundColor: c, width: 14 }} />
              ))}
            </div>
            <span className="text-[10px] font-mono text-text-tertiary">+5%</span>
          </div>
        </header>

        {/* Controls row */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Index selector */}
          <div className="flex bg-bg-card rounded-lg overflow-hidden border border-white/[0.06]">
            {DATA_SOURCES.map((d) => (
              <button
                key={d.key}
                onClick={() => setDataSource(d.key)}
                className={`px-3 py-1.5 text-[11px] font-mono uppercase tracking-wider transition-colors ${
                  dataSource === d.key
                    ? "bg-[#8b5cf6]/15 text-[#8b5cf6]"
                    : "text-text-tertiary hover:text-white/60"
                }`}
              >
                {d.label}
              </button>
            ))}
          </div>

          <div className="flex-1" />

          {/* Equity-only controls */}
          {!isCrypto && (
            <>
              {/* Color mode */}
              <div className="flex items-center gap-1.5 bg-bg-card border border-white/[0.06] rounded-lg px-2 py-1">
                <span className="text-[9px] uppercase tracking-wider text-text-tertiary font-mono ml-1">Color</span>
                <select
                  value={blockColor}
                  onChange={(e) => setBlockColor(e.target.value as BlockColor)}
                  className="bg-transparent text-[11px] font-mono text-white/80 outline-none cursor-pointer pr-2"
                >
                  {COLOR_MODES.map((c) => (
                    <option key={c.key} value={c.key} className="bg-bg-card">
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Size mode */}
              <div className="flex items-center gap-1.5 bg-bg-card border border-white/[0.06] rounded-lg px-2 py-1">
                <span className="text-[9px] uppercase tracking-wider text-text-tertiary font-mono ml-1">Size</span>
                <select
                  value={blockSize}
                  onChange={(e) => setBlockSize(e.target.value as BlockSize)}
                  className="bg-transparent text-[11px] font-mono text-white/80 outline-none cursor-pointer pr-2"
                >
                  {SIZE_MODES.map((s) => (
                    <option key={s.key} value={s.key} className="bg-bg-card">
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
        </div>

        {/* Heatmap widget */}
        <div
          className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden"
          style={{ height: "calc(100vh - 210px)", minHeight: 600 }}
        >
          <HeatmapWidget
            key={`${dataSource}-${blockColor}-${blockSize}`}
            dataSource={dataSource}
            blockColor={blockColor}
            blockSize={blockSize}
          />
        </div>

        {/* Footer note — now shows when the widget last re-initialized.
            TradingView's widget handles its own live tile updates, but
            the iframe mount point only re-fires on config change, so
            users can tell how long the current session has been open. */}
        <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-text-tertiary">
          <div className="flex items-center gap-2">
            <Info size={11} />
            <span>
              Heatmap data from TradingView. Click any tile to open the chart in a new tab.
              Zoom with scroll; drag to pan within a sector.
            </span>
          </div>
          {loadedAt && (
            <span title={loadedAt.toLocaleString()}>
              Widget loaded {loadedAt.toLocaleTimeString()}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
