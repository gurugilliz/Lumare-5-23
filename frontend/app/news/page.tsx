"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import Link from "next/link";
import { Card } from "@/components/ui/Card";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { apiFetch } from "@/lib/api";
import { tColor, DEFAULT_POS } from "@/lib/concentration";
import {
  Newspaper,
  Search,
  Clock,
  RefreshCw,
  ExternalLink,
  AlertCircle,
  Loader2,
  Tag,
} from "lucide-react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
interface Article {
  title: string;
  description: string | null;
  author: string | null;
  source: string | null;
  url: string;
  tickers: string[];
  published: string;
  image_url: string | null;
}

interface NewsResponse {
  articles: Article[];
}

type FilterTab = "all" | "portfolio" | "macro";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function relativeTime(iso: string): string {
  const now = Date.now();
  const then = new Date(iso).getTime();
  const diffMs = now - then;
  if (diffMs < 0) return "Just now";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

// ---------------------------------------------------------------------------
// Skeleton loader
// ---------------------------------------------------------------------------
function SkeletonRow() {
  return (
    <div className="px-4 py-4 animate-pulse">
      <div className="flex items-start gap-4">
        <div className="flex-1 space-y-3">
          <div className="h-4 bg-bg-elevated rounded w-3/4" />
          <div className="flex items-center gap-2">
            <div className="h-3 bg-bg-elevated rounded w-20" />
            <div className="h-3 bg-bg-elevated rounded w-14" />
            <div className="h-5 bg-bg-elevated rounded w-12" />
            <div className="h-5 bg-bg-elevated rounded w-12" />
          </div>
          <div className="h-3 bg-bg-elevated rounded w-5/6" />
        </div>
      </div>
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <Card padding="none" className="overflow-hidden divide-y divide-border">
      {Array.from({ length: 8 }).map((_, i) => (
        <SkeletonRow key={i} />
      ))}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Article row
// ---------------------------------------------------------------------------
function ArticleRow({ article }: { article: Article }) {
  return (
    <div className="group px-4 py-4 transition-colors hover:bg-bg-elevated/50">
      <div className="flex items-start gap-4">
        {/* Content */}
        <div className="flex-1 min-w-0">
          {/* Headline */}
          <a
            href={article.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-semibold text-text-primary leading-snug hover:underline inline-flex items-start gap-1.5 group/link"
          >
            <span>{article.title}</span>
            <ExternalLink
              size={12}
              className="flex-shrink-0 mt-0.5 opacity-0 group-hover/link:opacity-60 transition-opacity text-text-tertiary"
            />
          </a>

          {/* Meta row: source, time, tickers */}
          <div className="flex items-center gap-3 flex-wrap mt-1.5">
            {article.source && (
              <span className="text-xs text-text-secondary font-medium">
                {article.source}
              </span>
            )}
            <span className="text-xs text-text-tertiary font-mono flex items-center gap-1">
              <Clock size={11} />
              {relativeTime(article.published)}
            </span>

            {article.tickers.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap">
                {article.tickers.slice(0, 6).map((ticker) => {
                  const color = tColor(ticker);
                  return (
                    /* Ticker chips link to /trade?symbol=TICKER so a user
                       reading a news story can jump straight to the chart
                       + signal for that name. `onClick` stopPropagation
                       prevents the parent article card from also firing. */
                    <Link
                      key={ticker}
                      href={`/trade?symbol=${encodeURIComponent(ticker)}`}
                      onClick={(e) => e.stopPropagation()}
                      className="inline-flex items-center gap-0.5 rounded px-2 py-0.5 text-xs font-mono font-semibold hover:opacity-80 transition-opacity"
                      style={{
                        color,
                        backgroundColor: `${color}15`,
                        border: `1px solid ${color}30`,
                      }}
                    >
                      {ticker}
                    </Link>
                  );
                })}
                {article.tickers.length > 6 && (
                  <span className="text-xs text-text-tertiary">
                    +{article.tickers.length - 6}
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Description preview */}
          {article.description && (
            <p className="text-xs text-text-tertiary leading-relaxed mt-1.5 line-clamp-2">
              {article.description}
            </p>
          )}
        </div>

        {/* Thumbnail */}
        {article.image_url && (
          <div className="flex-shrink-0 hidden sm:block">
            <img
              src={article.image_url}
              alt=""
              className="w-24 h-16 object-cover rounded-md border border-border"
              loading="lazy"
              onError={(e) => {
                (e.target as HTMLImageElement).style.display = "none";
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
export default function NewsPage() {
  const [positions] = useLocalStorage<Record<string, number>>(
    "lumare:concentration:positions",
    DEFAULT_POS
  );

  const [articles, setArticles] = useState<Article[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [activeTab, setActiveTab] = useState<FilterTab>("all");
  const [tickerSearch, setTickerSearch] = useState("");
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const portfolioTickers = useMemo(
    () => Object.keys(positions).filter((t) => (positions[t] || 0) > 0),
    [positions]
  );

  // ── Fetch news ──────────────────────────────────────────
  const fetchNews = useCallback(
    async (showLoading = false) => {
      if (showLoading) setLoading(true);
      else setRefreshing(true);

      const tickers =
        portfolioTickers.length > 0 ? portfolioTickers.join(",") : "SPY,QQQ";

      const data = await apiFetch<NewsResponse>(
        `/api/news/portfolio?tickers=${encodeURIComponent(tickers)}&limit=30`
      );

      if (data && data.articles) {
        setArticles(data.articles);
        setError(false);
      } else {
        if (showLoading) setError(true);
      }

      setLoading(false);
      setRefreshing(false);
      setLastRefresh(new Date());
    },
    [portfolioTickers]
  );

  // Initial fetch
  useEffect(() => {
    fetchNews(true);
  }, [fetchNews]);

  // Auto-refresh every 60 seconds
  useEffect(() => {
    intervalRef.current = setInterval(() => {
      fetchNews(false);
    }, 60_000);

    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [fetchNews]);

  // ── Filtering ───────────────────────────────────────────
  const filtered = useMemo(() => {
    let items = articles;

    // Tab filter
    if (activeTab === "portfolio") {
      const held = new Set(portfolioTickers.map((t) => t.toUpperCase()));
      items = items.filter((a) =>
        a.tickers.some((t) => held.has(t.toUpperCase()))
      );
    } else if (activeTab === "macro") {
      // Macro = articles with no specific tickers, or broad market tickers
      const macroTickers = new Set([
        "SPY",
        "SPX",
        "QQQ",
        "DIA",
        "IWM",
        "VIX",
        "TLT",
        "DXY",
        "GLD",
        "USO",
      ]);
      items = items.filter(
        (a) =>
          a.tickers.length === 0 ||
          a.tickers.every((t) => macroTickers.has(t.toUpperCase()))
      );
    }

    // Ticker search
    if (tickerSearch.trim()) {
      const q = tickerSearch.trim().toUpperCase();
      items = items.filter(
        (a) =>
          a.tickers.some((t) => t.toUpperCase().includes(q)) ||
          a.title.toUpperCase().includes(q)
      );
    }

    return items;
  }, [articles, activeTab, portfolioTickers, tickerSearch]);

  // ── Render ──────────────────────────────────────────────
  const tabs: { id: FilterTab; label: string }[] = [
    { id: "all", label: "All" },
    { id: "portfolio", label: "Portfolio" },
    { id: "macro", label: "Macro" },
  ];

  return (
    <div className="min-h-screen p-6 max-w-5xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-blue-500/10 flex items-center justify-center">
            <Newspaper size={20} className="text-blue-400" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-text-primary">
              Market News
            </h1>
            <p className="text-xs text-text-tertiary">
              Latest headlines for your portfolio
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {lastRefresh && (
            <span className="text-xs text-text-tertiary font-mono hidden sm:inline">
              {lastRefresh.toLocaleTimeString("en-US", {
                hour: "2-digit",
                minute: "2-digit",
                hour12: true,
              })}
            </span>
          )}
          <button
            onClick={() => fetchNews(false)}
            disabled={refreshing}
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded border border-border text-text-secondary hover:text-text-primary hover:border-border transition-colors disabled:opacity-50"
          >
            <RefreshCw
              size={12}
              className={refreshing ? "animate-spin" : ""}
            />
            Refresh
          </button>
        </div>
      </div>

      {/* Filter bar */}
      <Card className="mb-4" padding="sm">
        <div className="flex items-center gap-3 flex-wrap">
          {/* Category tabs */}
          <div className="flex items-center gap-1.5">
            <Tag size={14} className="text-text-tertiary" />
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`text-xs px-3 py-1.5 rounded transition-all ${
                    active
                      ? "bg-blue-500/15 text-blue-400 border border-blue-500/30"
                      : "text-text-tertiary hover:text-text-secondary border border-transparent hover:border-border"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Ticker search */}
          <div className="ml-auto relative">
            <Search
              size={14}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-tertiary"
            />
            <input
              type="text"
              placeholder="Filter by ticker..."
              value={tickerSearch}
              onChange={(e) => setTickerSearch(e.target.value)}
              className="bg-bg-primary border border-border rounded px-3 py-1.5 pl-8 text-xs text-text-primary placeholder-text-tertiary w-44 focus:outline-none focus:border-blue-500/50 transition-colors font-mono"
            />
          </div>
        </div>
      </Card>

      {/* Result count */}
      {!loading && articles.length > 0 && (
        <div className="flex items-center justify-between mb-3 px-1">
          <span className="text-xs text-text-tertiary">
            Showing {filtered.length} of {articles.length} articles
          </span>
          <span className="text-xs text-text-tertiary font-mono flex items-center gap-1">
            <Clock size={11} />
            Auto-refreshes every 60s
          </span>
        </div>
      )}

      {/* Loading skeleton */}
      {loading && <LoadingSkeleton />}

      {/* Error / fallback */}
      {!loading && error && (
        <Card className="flex flex-col items-center justify-center py-16">
          <AlertCircle size={32} className="text-text-tertiary mb-3" />
          <p className="text-sm text-text-secondary font-medium mb-1">
            Add your Polygon API key for live news
          </p>
          <p className="text-xs text-text-tertiary text-center max-w-sm">
            Set <code className="text-text-secondary">POLYGON_API_KEY</code> in
            your backend environment to enable real-time market news.
          </p>
        </Card>
      )}

      {/* News feed */}
      {!loading && !error && articles.length > 0 && (
        <Card padding="none" className="overflow-hidden">
          <div className="divide-y divide-border">
            {filtered.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-text-tertiary">
                <Search size={32} className="mb-3 opacity-40" />
                <p className="text-sm">No articles match your filters</p>
                <p className="text-xs mt-1">
                  Try adjusting the category tab or ticker search
                </p>
              </div>
            ) : (
              filtered.map((article, idx) => (
                <ArticleRow key={`${article.url}-${idx}`} article={article} />
              ))
            )}
          </div>
        </Card>
      )}

      {/* Empty state when data loaded but no articles at all */}
      {!loading && !error && articles.length === 0 && (
        <Card className="flex flex-col items-center justify-center py-16">
          <Newspaper size={32} className="text-text-tertiary mb-3 opacity-40" />
          <p className="text-sm text-text-secondary">No articles found</p>
          <p className="text-xs text-text-tertiary mt-1">
            News will appear here once your backend returns results
          </p>
        </Card>
      )}
    </div>
  );
}
