"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { Card } from "@/components/ui/Card";
import { useRouter } from "next/navigation";
import {
  Newspaper,
  TrendingUp,
  TrendingDown,
  Minus,
  Search,
  Zap,
  Clock,
  Filter,
  BarChart3,
  ArrowUpRight,
  RefreshCw,
  ChevronRight,
  ExternalLink,
} from "lucide-react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
type Sentiment = "Bullish" | "Bearish" | "Neutral";
type Category =
  | "Market News"
  | "Earnings"
  | "M&A"
  | "Fed/Macro"
  | "Crypto"
  | "Sector Rotation";

interface NewsItem {
  id: string;
  headline: string;
  source: string;
  url: string;
  timestamp: Date;
  tickers: string[];
  sentiment: Sentiment;
  sentimentScore: number; // -1 to 1
  category: Category;
  breaking: boolean;
}

// ---------------------------------------------------------------------------
// Sentiment config
// ---------------------------------------------------------------------------
const SENTIMENT_COLOR: Record<Sentiment, string> = {
  Bullish: "#22c55e",
  Bearish: "#e05252",
  Neutral: "#888888",
};

const SENTIMENT_ICON: Record<Sentiment, typeof TrendingUp> = {
  Bullish: TrendingUp,
  Bearish: TrendingDown,
  Neutral: Minus,
};

const CATEGORIES: Category[] = [
  "Market News",
  "Earnings",
  "M&A",
  "Fed/Macro",
  "Crypto",
  "Sector Rotation",
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function generateId(): string {
  return Math.random().toString(36).substring(2, 10);
}

function formatTimestamp(date: Date): string {
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs < 24) return `${diffHrs}h ago`;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

function SentimentDistributionBar({
  items,
}: {
  items: NewsItem[];
}) {
  const total = items.length || 1;
  const bullish = items.filter((n) => n.sentiment === "Bullish").length;
  const bearish = items.filter((n) => n.sentiment === "Bearish").length;
  const neutral = items.filter((n) => n.sentiment === "Neutral").length;
  const bPct = Math.round((bullish / total) * 100);
  const bearPct = Math.round((bearish / total) * 100);
  const nPct = 100 - bPct - bearPct;

  return (
    <Card className="mb-6">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <BarChart3 size={16} className="text-text-secondary" />
          <span className="text-sm font-semibold text-text-primary">
            Sentiment Distribution
          </span>
        </div>
        <span className="text-xs text-text-tertiary font-mono">
          {items.length} headlines today
        </span>
      </div>

      {/* Bar */}
      <div className="flex h-4 rounded-full overflow-hidden bg-[#1a1a1a]">
        {bPct > 0 && (
          <div
            className="h-full transition-all duration-700"
            style={{ width: `${bPct}%`, backgroundColor: "#22c55e" }}
          />
        )}
        {nPct > 0 && (
          <div
            className="h-full transition-all duration-700"
            style={{ width: `${nPct}%`, backgroundColor: "#888888" }}
          />
        )}
        {bearPct > 0 && (
          <div
            className="h-full transition-all duration-700"
            style={{ width: `${bearPct}%`, backgroundColor: "#e05252" }}
          />
        )}
      </div>

      {/* Legend */}
      <div className="flex items-center gap-6 mt-3">
        {[
          { label: "Bullish", count: bullish, pct: bPct, color: "#22c55e" },
          { label: "Neutral", count: neutral, pct: nPct, color: "#888888" },
          { label: "Bearish", count: bearish, pct: bearPct, color: "#e05252" },
        ].map((s) => (
          <div key={s.label} className="flex items-center gap-2">
            <div
              className="w-2.5 h-2.5 rounded-full"
              style={{ backgroundColor: s.color }}
            />
            <span className="text-xs text-text-secondary">
              {s.label}{" "}
              <span className="font-mono font-bold" style={{ color: s.color }}>
                {s.pct}%
              </span>{" "}
              <span className="text-text-tertiary">({s.count})</span>
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
}

function SentimentBadge({ sentiment }: { sentiment: Sentiment }) {
  const Icon = SENTIMENT_ICON[sentiment];
  const color = SENTIMENT_COLOR[sentiment];
  return (
    <span
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-semibold"
      style={{
        color,
        backgroundColor: `${color}15`,
        border: `1px solid ${color}30`,
      }}
    >
      <Icon size={12} />
      {sentiment}
    </span>
  );
}

function BreakingBadge() {
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-bold text-red-400 bg-red-500/10 border border-red-500/20 animate-pulse">
      <Zap size={11} />
      BREAKING
    </span>
  );
}

function NewsItemRow({
  item,
  onTickerClick,
}: {
  item: NewsItem;
  onTickerClick: (ticker: string) => void;
}) {
  const borderColor = SENTIMENT_COLOR[item.sentiment];
  const router = useRouter();

  return (
    <div
      className="group flex items-start gap-4 px-4 py-3 rounded-lg transition-all duration-200 hover:bg-[#111111]"
      style={{ borderLeft: `3px solid ${borderColor}` }}
    >
      {/* Timestamp */}
      <div className="flex-shrink-0 w-16 pt-0.5">
        <span className="text-text-tertiary text-xs font-mono">
          {formatTimestamp(item.timestamp)}
        </span>
      </div>

      {/* Content */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1">
          {item.breaking && <BreakingBadge />}
          <SentimentBadge sentiment={item.sentiment} />
          <span className="text-xs text-text-tertiary px-1.5 py-0.5 rounded bg-[#1a1a1a]">
            {item.category}
          </span>
        </div>

        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-start gap-1.5 text-sm text-text-primary leading-snug mb-1.5 group-hover:text-blue-400 transition-colors cursor-pointer"
          onClick={(e) => e.stopPropagation()}
        >
          <span>{item.headline}</span>
          <ExternalLink size={12} className="flex-shrink-0 mt-0.5 opacity-0 group-hover:opacity-100 transition-opacity" />
        </a>

        <div className="flex items-center gap-3 flex-wrap">
          <span className="text-text-secondary text-xs">{item.source}</span>
          {item.tickers.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap">
              {item.tickers.map((ticker) => (
                <button
                  key={ticker}
                  onClick={() => {
                    onTickerClick(ticker);
                    router.push(`/trade?symbol=${ticker}`);
                  }}
                  className="inline-flex items-center gap-0.5 bg-blue-500/10 text-blue-400 rounded px-2 py-0.5 text-xs font-mono hover:bg-blue-500/20 transition-colors cursor-pointer"
                >
                  {ticker}
                  <ArrowUpRight size={10} />
                </button>
              ))}
            </div>
          )}
          <span className="text-text-tertiary text-xs font-mono ml-auto">
            Score: {item.sentimentScore > 0 ? "+" : ""}
            {item.sentimentScore.toFixed(2)}
          </span>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
export default function NewsPage() {
  const [feed, setFeed] = useState<NewsItem[]>([]);
  const [sentimentFilter, setSentimentFilter] = useState<
    "All" | Sentiment
  >("All");
  const [categoryFilter, setCategoryFilter] = useState<"All" | Category>(
    "All"
  );
  const [tickerSearch, setTickerSearch] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [newCount, setNewCount] = useState(0);
  const [mounted, setMounted] = useState(false);
  const feedRef = useRef<HTMLDivElement>(null);
  const headlineIndexRef = useRef(0);

  // "loading" until the first response lands; thereafter reflects exactly what
  // the backend told us — never papered over with synthetic headlines.
  // CLAUDE.md #1: empty state > fake state, especially for content attributed
  // to named outlets (Reuters, Bloomberg, ...) where fabrication would be a
  // direct credibility/reputational hazard, not just a cosmetic placeholder.
  const [status, setStatus] = useState<"loading" | "live" | "empty" | "unavailable" | "error">("loading");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => setMounted(true), []);

  // Fetch real news from Alpaca via backend proxy — no mock fallback.
  const fetchNews = async () => {
    try {
      const { API_BASE } = await import("@/lib/api");
      const res = await fetch(`${API_BASE}/api/news?symbols=SPY,QQQ,AAPL,NVDA,TSLA,MSFT,BTC,ETH&limit=50`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      if (data.news && data.news.length > 0) {
        const items: NewsItem[] = data.news.map((n: {
          id: string; headline: string; source: string; url: string;
          timestamp: string; tickers: string[]; sentiment: string;
          sentimentScore: number; category: string; breaking: boolean;
        }) => ({
          id: n.id || generateId(),
          headline: n.headline,
          source: n.source || "Unknown",
          url: n.url || `https://www.google.com/search?q=${encodeURIComponent(n.headline)}`,
          timestamp: new Date(n.timestamp),
          tickers: n.tickers || [],
          sentiment: (n.sentiment as Sentiment) || "Neutral",
          sentimentScore: n.sentimentScore ?? 0,
          category: (n.category as Category) || "Market News",
          breaking: n.breaking || false,
        }));
        setFeed(items);
        setStatus("live");
        setStatusMessage(null);
        return;
      }

      setFeed([]);
      if (data.source === "unavailable") {
        setStatus("unavailable");
        setStatusMessage(data.message || "Live news source not configured.");
      } else {
        setStatus("empty");
        setStatusMessage(null);
      }
    } catch (err) {
      setFeed([]);
      setStatus("error");
      setStatusMessage(err instanceof Error ? err.message : "Failed to reach the news service.");
    }
  };

  useEffect(() => {
    fetchNews();
    // Refresh every 5 minutes
    const interval = setInterval(fetchNews, 5 * 60 * 1000);
    return () => clearInterval(interval);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reset new count on interaction
  useEffect(() => {
    if (newCount > 0) {
      const timeout = setTimeout(() => setNewCount(0), 3000);
      return () => clearTimeout(timeout);
    }
  }, [newCount]);

  // Filter logic
  const filtered = useMemo(() => {
    let items = feed;
    if (sentimentFilter !== "All") {
      items = items.filter((n) => n.sentiment === sentimentFilter);
    }
    if (categoryFilter !== "All") {
      items = items.filter((n) => n.category === categoryFilter);
    }
    if (tickerSearch.trim()) {
      const q = tickerSearch.trim().toUpperCase();
      items = items.filter((n) =>
        n.tickers.some((t) => t.includes(q))
      );
    }
    return items;
  }, [feed, sentimentFilter, categoryFilter, tickerSearch]);

  const handleTickerClick = (ticker: string) => {
    // Could also set search filter, but navigation is primary
  };

  if (!mounted) return null;

  return (
    <div className="min-h-screen p-6 max-w-6xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-blue-500/10 flex items-center justify-center">
            <Newspaper size={20} className="text-blue-400" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-text-primary">
              Market News Feed
            </h1>
            <p className="text-xs text-text-tertiary">
              Live headlines with keyword-based sentiment scoring
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {newCount > 0 && (
            <span className="text-xs font-mono text-blue-400 bg-blue-500/10 px-2.5 py-1 rounded animate-pulse">
              +{newCount} new
            </span>
          )}
          <button
            onClick={() => setAutoScroll(!autoScroll)}
            className={`flex items-center gap-1.5 text-xs px-3 py-1.5 rounded border transition-colors ${
              autoScroll
                ? "border-green-500/30 text-green-400 bg-green-500/10"
                : "border-[#1a1a1a] text-text-tertiary bg-[#0d0d0d]"
            }`}
          >
            <RefreshCw
              size={12}
              className={autoScroll ? "animate-spin" : ""}
              style={autoScroll ? { animationDuration: "3s" } : {}}
            />
            {autoScroll ? "Live" : "Paused"}
          </button>
        </div>
      </div>

      {/* Sentiment distribution */}
      <SentimentDistributionBar items={feed} />

      {/* Filters */}
      <Card className="mb-4" padding="sm">
        <div className="flex flex-col gap-3">
          {/* Row 1: Sentiment filter + ticker search */}
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-1.5">
              <Filter size={14} className="text-text-tertiary" />
              <span className="text-xs text-text-secondary font-medium">
                Sentiment:
              </span>
            </div>
            {(["All", "Bullish", "Bearish", "Neutral"] as const).map((s) => {
              const active = sentimentFilter === s;
              const color =
                s === "All" ? "#3b82f6" : SENTIMENT_COLOR[s as Sentiment];
              return (
                <button
                  key={s}
                  onClick={() =>
                    setSentimentFilter(s === "All" ? "All" : (s as Sentiment))
                  }
                  className="text-xs px-2.5 py-1 rounded border transition-all"
                  style={{
                    borderColor: active ? `${color}50` : "#1a1a1a",
                    backgroundColor: active ? `${color}15` : "transparent",
                    color: active ? color : "#888",
                  }}
                >
                  {s}
                </button>
              );
            })}

            <div className="ml-auto relative">
              <Search
                size={14}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-tertiary"
              />
              <input
                type="text"
                placeholder="Search ticker..."
                value={tickerSearch}
                onChange={(e) => setTickerSearch(e.target.value)}
                className="bg-[#0d0d0d] border border-[#1a1a1a] rounded px-3 py-1.5 pl-8 text-xs text-text-primary placeholder-text-tertiary w-40 focus:outline-none focus:border-blue-500/50 transition-colors font-mono"
              />
            </div>
          </div>

          {/* Row 2: Category tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto">
            <span className="text-xs text-text-secondary font-medium mr-1">
              Category:
            </span>
            {(["All", ...CATEGORIES] as const).map((cat) => {
              const active = categoryFilter === cat;
              return (
                <button
                  key={cat}
                  onClick={() =>
                    setCategoryFilter(
                      cat === "All" ? "All" : (cat as Category)
                    )
                  }
                  className={`text-xs px-2.5 py-1 rounded whitespace-nowrap transition-all ${
                    active
                      ? "bg-blue-500/15 text-blue-400 border border-blue-500/30"
                      : "text-text-tertiary hover:text-text-secondary border border-transparent hover:border-[#1a1a1a]"
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>
        </div>
      </Card>

      {/* Feed count */}
      <div className="flex items-center justify-between mb-3 px-1">
        <span className="text-xs text-text-tertiary">
          Showing {filtered.length} of {feed.length} headlines
        </span>
        <div className="flex items-center gap-1 text-text-tertiary">
          <Clock size={12} />
          <span className="text-xs font-mono">
            {new Date().toLocaleTimeString("en-US", {
              hour: "2-digit",
              minute: "2-digit",
              hour12: true,
            })}
          </span>
        </div>
      </div>

      {/* News feed */}
      <Card padding="none" className="overflow-hidden">
        <div ref={feedRef} className="divide-y divide-[#1a1a1a]">
          {feed.length === 0 && status !== "live" ? (
            <div className="flex flex-col items-center justify-center py-16 text-text-tertiary">
              {status === "loading" ? (
                <>
                  <RefreshCw size={32} className="mb-3 opacity-40 animate-spin" />
                  <p className="text-sm">Loading live headlines…</p>
                </>
              ) : status === "unavailable" ? (
                <>
                  <Newspaper size={32} className="mb-3 opacity-40" />
                  <p className="text-sm">Live news feed not available</p>
                  <p className="text-xs mt-1 max-w-sm text-center">
                    {statusMessage || "The news source is not configured for this deployment."}
                  </p>
                  <p className="text-xs mt-3 text-loss">
                    No headlines shown — empty state displayed honestly rather than filled with placeholder copy.
                  </p>
                </>
              ) : status === "error" ? (
                <>
                  <Newspaper size={32} className="mb-3 opacity-40" />
                  <p className="text-sm">Couldn&apos;t reach the news service</p>
                  <p className="text-xs mt-1 max-w-sm text-center">
                    {statusMessage || "Retrying on the next refresh cycle."}
                  </p>
                </>
              ) : (
                <>
                  <Newspaper size={32} className="mb-3 opacity-40" />
                  <p className="text-sm">No recent headlines for the tracked symbols</p>
                  <p className="text-xs mt-1">Check back shortly — the feed refreshes every 5 minutes</p>
                </>
              )}
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-text-tertiary">
              <Search size={32} className="mb-3 opacity-40" />
              <p className="text-sm">No headlines match your filters</p>
              <p className="text-xs mt-1">
                Try adjusting sentiment, category, or ticker search
              </p>
            </div>
          ) : (
            filtered.map((item) => (
              <NewsItemRow
                key={item.id}
                item={item}
                onTickerClick={handleTickerClick}
              />
            ))
          )}
        </div>
      </Card>

      {/* Footer */}
      <div className="flex items-center justify-center mt-4 gap-2 text-text-tertiary">
        <ChevronRight size={12} />
        <span className="text-xs">
          Sentiment scored by Lumare&apos;s keyword-based engine — not an AI model
        </span>
      </div>
    </div>
  );
}
