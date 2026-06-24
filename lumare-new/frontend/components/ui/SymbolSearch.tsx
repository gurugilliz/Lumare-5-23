"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";

interface TickerResult {
  ticker: string;
  name: string;
  type?: string;
  market?: string;
}

interface SymbolSearchProps {
  value: string;
  onChange: (symbol: string) => void;
  placeholder?: string;
  className?: string;
  compact?: boolean;
}

// Popular symbols always shown when input is blank
const POPULAR_SYMBOLS: TickerResult[] = [
  { ticker: "SPY",    name: "S&P 500 ETF",        type: "ETF" },
  { ticker: "QQQ",    name: "NASDAQ 100 ETF",      type: "ETF" },
  { ticker: "AAPL",   name: "Apple Inc.",          type: "CS" },
  { ticker: "NVDA",   name: "NVIDIA Corp.",        type: "CS" },
  { ticker: "TSLA",   name: "Tesla Inc.",          type: "CS" },
  { ticker: "MSFT",   name: "Microsoft Corp.",     type: "CS" },
  { ticker: "AMZN",   name: "Amazon.com Inc.",     type: "CS" },
  { ticker: "META",   name: "Meta Platforms",      type: "CS" },
  { ticker: "GOOGL",  name: "Alphabet Inc.",       type: "CS" },
  { ticker: "AMD",    name: "AMD",                 type: "CS" },
  { ticker: "BTCUSD", name: "Bitcoin / USD",       type: "CRYPTO" },
  { ticker: "ETHUSD", name: "Ethereum / USD",      type: "CRYPTO" },
  { ticker: "GLD",    name: "Gold ETF",            type: "ETF" },
  { ticker: "TLT",    name: "20Y Treasury ETF",    type: "ETF" },
  { ticker: "COIN",   name: "Coinbase",            type: "CS" },
  { ticker: "PLTR",   name: "Palantir",            type: "CS" },
  { ticker: "MSTR",   name: "MicroStrategy",       type: "CS" },
];

export function SymbolSearch({ value, onChange, placeholder, className, compact }: SymbolSearchProps) {
  const [input, setInput] = useState(value);
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<TickerResult[]>(POPULAR_SYMBOLS);
  const [loading, setLoading] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>();
  const containerRef = useRef<HTMLDivElement>(null);

  // Keep input in sync with external value
  useEffect(() => {
    if (value !== input) setInput(value);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const search = useCallback((q: string) => {
    clearTimeout(debounceRef.current);
    if (!q.trim()) {
      setResults(POPULAR_SYMBOLS);
      return;
    }
    setLoading(true);
    debounceRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/tickers/search?q=${encodeURIComponent(q)}&limit=12&market=stocks`);
        const data = await res.json();
        setResults(data.tickers?.length ? data.tickers.map((t: { ticker: string; name: string; type?: string }) => ({
          ticker: t.ticker, name: t.name, type: t.type
        })) : POPULAR_SYMBOLS.filter(s =>
          s.ticker.includes(q.toUpperCase()) || s.name.toLowerCase().includes(q.toLowerCase())
        ));
      } catch {
        setResults(POPULAR_SYMBOLS);
      }
      setLoading(false);
    }, 250);
  }, []);

  const select = (ticker: string) => {
    setInput(ticker);
    onChange(ticker);
    setOpen(false);
  };

  const handleChange = (v: string) => {
    setInput(v.toUpperCase());
    setOpen(true);
    search(v);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      if (input.trim()) {
        select(input.trim());
      }
    }
    if (e.key === "Escape") setOpen(false);
  };

  return (
    <div ref={containerRef} className={`relative ${className || ""}`}>
      <div className="relative">
        <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-tertiary pointer-events-none" />
        <input
          value={input}
          onChange={(e) => handleChange(e.target.value)}
          onFocus={() => { setOpen(true); if (!input) setResults(POPULAR_SYMBOLS); }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder || "Search any symbol..."}
          className={`w-full bg-bg-card border border-border rounded-lg text-xs font-mono text-text-primary placeholder-text-tertiary focus:outline-none focus:border-accent-hover ${
            compact ? "pl-7 pr-7 py-1.5" : "pl-8 pr-8 py-2"
          }`}
        />
        {input && (
          <button onClick={() => { setInput(""); onChange(""); setResults(POPULAR_SYMBOLS); }}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-primary">
            <X size={11} />
          </button>
        )}
      </div>

      {open && (
        <div className="absolute top-full mt-1 left-0 min-w-[240px] w-full rounded-xl border border-border bg-bg-card shadow-2xl z-[999] max-h-72 overflow-y-auto">
          {loading && (
            <div className="px-3 py-2 text-[10px] text-text-tertiary font-mono">Searching...</div>
          )}
          {!loading && results.length === 0 && (
            <div className="px-3 py-2 text-[10px] text-text-tertiary font-mono">No symbols found</div>
          )}
          {!loading && results.map((r) => (
            <button
              key={r.ticker}
              onMouseDown={(e) => { e.preventDefault(); select(r.ticker); }}
              className="w-full flex items-center gap-3 px-3 py-2 hover:bg-bg-elevated transition-colors text-left"
            >
              <span className="font-mono font-bold text-xs text-text-primary w-14 shrink-0">{r.ticker}</span>
              <span className="text-[11px] text-text-secondary truncate flex-1">{r.name}</span>
              {r.type && <span className="text-[9px] text-text-tertiary shrink-0">{r.type}</span>}
            </button>
          ))}
          {!loading && !input && (
            <div className="px-3 py-1.5 border-t border-border">
              <p className="text-[9px] text-text-tertiary font-mono">Type to search any US stock, ETF, or crypto</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
