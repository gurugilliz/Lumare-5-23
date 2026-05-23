"use client";

import { useState, useRef, useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { usePriceStream } from "@/hooks/usePriceStream";
import { useAppStore } from "@/store";
import { DB } from "@/lib/concentration";
import { apiFetch } from "@/lib/api";
import { useTheme } from "@/hooks/useTheme";
import {
  User, Settings, Bell, Wifi, WifiOff, ChevronDown,
  LogOut, Moon, Sun, HelpCircle, ExternalLink, Search, BarChart3,
} from "lucide-react";

const PAGE_TITLES: Record<string, string> = {
  "/": "Command Center",
  "/intel": "Intel",
  "/trade": "Trade",
  "/concentration": "Portfolio",
  "/agents": "AI Agents",
  "/charts": "Charts",
  "/watchlist": "Watchlist",
  "/screener": "Screener",
  "/heatmap": "Heatmap",
  "/news": "News",
  "/options": "Options",
  "/futures": "Futures",
  "/journal": "Journal",
  "/calendar": "Calendar",
  "/alerts": "Alerts",
  "/risk": "Risk",
  "/plan": "Plan",
  "/macro": "Macro",
};

interface DataHealthSource {
  name:        string;
  fetched_at:  string | null;
  age_seconds: number | null;
  is_stale:    boolean;
  threshold_s: number | null;
  note?:       string;
}

interface DataHealthResponse {
  status:    "ok" | "degraded";
  timestamp: string;
  sources:   DataHealthSource[];
}

export function TopBar() {
  const pathname = usePathname();
  const { connected } = usePriceStream();
  const { theme, toggle: toggleTheme } = useTheme();
  const openAnalyze = useAppStore(s => s.openAnalyze);
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLDivElement>(null);
  // Depth #4 — poll /api/health/data every 15s to show feed staleness at a glance.
  const [dataHealth, setDataHealth] = useState<DataHealthResponse | null>(null);
  const [healthOpen, setHealthOpen] = useState(false);
  const healthRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const load = async () => {
      const r = await apiFetch<DataHealthResponse>("/api/health/data");
      if (r) setDataHealth(r);
    };
    load();
    const id = setInterval(load, 15_000);
    return () => clearInterval(id);
  }, []);

  const searchResults = searchQuery.length >= 1
    ? Object.keys(DB).filter(t => t.startsWith(searchQuery.toUpperCase())).slice(0, 6)
    : [];

  const pageTitle = PAGE_TITLES[pathname] || "Lumare";

  // Close menu on click outside
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    if (menuOpen) document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [menuOpen]);

  // Close feed-health popover on click outside
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (healthRef.current && !healthRef.current.contains(e.target as Node)) {
        setHealthOpen(false);
      }
    }
    if (healthOpen) document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [healthOpen]);

  return (
    <div className="h-12 border-b border-border bg-bg-primary flex items-center justify-between px-4 lg:px-6 shrink-0 sticky top-0 z-40">
      {/* Left: page title + quick analyze search */}
      <div className="flex items-center gap-3">
        <h2 className="font-heading text-sm font-semibold text-text-primary">
          {pageTitle}
        </h2>

        {/* Quick analyze search */}
        <div className="relative" ref={searchRef}>
          <button onClick={() => setSearchOpen(o => !o)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-bg-elevated/50 border border-border hover:border-blue-500/30 transition-colors text-text-tertiary hover:text-text-secondary text-xs">
            <Search size={12} />
            <span className="hidden sm:inline font-mono">Analyze...</span>
            <kbd className="hidden sm:inline text-[9px] bg-bg-card px-1 rounded text-text-tertiary">/</kbd>
          </button>
          {searchOpen && (
            <div className="absolute left-0 top-full mt-1 w-64 bg-bg-card border border-border rounded-lg shadow-xl z-50 overflow-hidden">
              <input autoFocus value={searchQuery}
                onChange={e => setSearchQuery(e.target.value.toUpperCase())}
                onKeyDown={e => {
                  if (e.key === "Escape") { setSearchOpen(false); setSearchQuery(""); }
                  if (e.key === "Enter" && searchQuery.trim()) {
                    openAnalyze(searchQuery.trim());
                    setSearchOpen(false); setSearchQuery("");
                  }
                }}
                placeholder="Ticker..."
                className="w-full px-3 py-2.5 bg-transparent text-sm font-mono outline-none placeholder:text-text-tertiary border-b border-border" />
              {searchResults.map(t => (
                <button key={t} onClick={() => { openAnalyze(t); setSearchOpen(false); setSearchQuery(""); }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-bg-elevated transition-colors text-left">
                  <BarChart3 size={11} className="text-blue-400" />
                  <span className="font-mono font-bold">{t}</span>
                  <span className="text-text-tertiary ml-auto">Analyze</span>
                </button>
              ))}
              {searchQuery.length >= 1 && searchResults.length === 0 && (
                <button onClick={() => { openAnalyze(searchQuery.trim()); setSearchOpen(false); setSearchQuery(""); }}
                  className="w-full px-3 py-2 text-xs text-text-secondary hover:bg-bg-elevated text-left">
                  Analyze <span className="font-mono font-bold">{searchQuery}</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Right: status + profile */}
      <div className="flex items-center gap-3">
        {/* Depth #4 — per-feed freshness. Click the dot to see each source
            with its age + staleness threshold. Degraded = any source stale. */}
        <div className="relative" ref={healthRef}>
          <button
            onClick={() => setHealthOpen(o => !o)}
            className="flex items-center gap-1.5 px-1.5 py-1 rounded hover:bg-bg-elevated transition-colors"
            title="Data feed health"
          >
            <span
              className="inline-block w-1.5 h-1.5 rounded-full"
              style={{
                backgroundColor:
                  !dataHealth            ? "var(--text-tertiary)"   :
                  dataHealth.status === "ok" ? "#22c55e" :
                  "#f59e0b",
              }}
            />
            <span className="text-[10px] font-mono text-text-tertiary hidden sm:inline">
              FEED
            </span>
          </button>
          {healthOpen && dataHealth && (
            <div className="absolute right-0 top-full mt-1 w-72 bg-bg-card border border-border rounded-lg shadow-xl z-50 overflow-hidden">
              <div className="px-3 py-2 border-b border-border flex items-center justify-between">
                <span className="text-[10px] font-mono uppercase tracking-widest text-text-tertiary">
                  Data freshness
                </span>
                <span className={`text-[10px] font-mono ${
                  dataHealth.status === "ok" ? "text-profit" : "text-amber-400"
                }`}>
                  {dataHealth.status.toUpperCase()}
                </span>
              </div>
              <div className="divide-y divide-border/50 max-h-80 overflow-y-auto">
                {dataHealth.sources.length === 0 && (
                  <div className="px-3 py-2 text-[11px] text-text-tertiary">
                    No sources reporting yet.
                  </div>
                )}
                {dataHealth.sources.map((s) => (
                  <div key={s.name} className="px-3 py-2 flex items-center gap-2 text-[11px] font-mono">
                    <span
                      className="inline-block w-1.5 h-1.5 rounded-full flex-shrink-0"
                      style={{
                        backgroundColor:
                          s.age_seconds === null ? "var(--text-tertiary)"   :
                          s.is_stale              ? "#f59e0b" :
                          "#22c55e",
                      }}
                    />
                    <span className="text-text-secondary truncate flex-1">{s.name}</span>
                    <span className="text-text-tertiary text-[10px]">
                      {s.age_seconds === null
                        ? "—"
                        : s.age_seconds < 60
                        ? `${Math.floor(s.age_seconds)}s`
                        : s.age_seconds < 3600
                        ? `${Math.floor(s.age_seconds / 60)}m`
                        : `${Math.floor(s.age_seconds / 3600)}h`}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Connection status */}
        <div className="flex items-center gap-1.5">
          {connected ? (
            <>
              <Wifi size={13} className="text-profit" />
              <span className="text-[10px] font-mono text-profit">LIVE</span>
            </>
          ) : (
            <>
              <WifiOff size={13} className="text-text-tertiary" />
              <span className="text-[10px] font-mono text-text-tertiary">OFFLINE</span>
            </>
          )}
        </div>

        {/* Theme toggle — dark ↔ light. Persists to localStorage. */}
        <button
          onClick={toggleTheme}
          className="p-1.5 rounded-lg hover:bg-bg-elevated transition-colors text-text-tertiary hover:text-text-primary"
          title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          aria-label="Toggle theme"
        >
          {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
        </button>

        {/* Alerts shortcut */}
        <Link href="/alerts"
          className="p-1.5 rounded-lg hover:bg-bg-elevated transition-colors text-text-tertiary hover:text-text-primary">
          <Bell size={15} />
        </Link>

        {/* Profile dropdown */}
        <div className="relative" ref={menuRef}>
          <button onClick={() => setMenuOpen(o => !o)}
            className="flex items-center gap-2 p-1.5 rounded-lg hover:bg-bg-elevated transition-colors">
            <div className="w-7 h-7 rounded-full bg-blue-500/20 border border-blue-500/30 flex items-center justify-center">
              <User size={14} className="text-blue-400" />
            </div>
            <ChevronDown size={12} className={`text-text-tertiary transition-transform ${menuOpen ? "rotate-180" : ""}`} />
          </button>

          {menuOpen && (
            <div className="absolute right-0 top-full mt-1 w-56 bg-bg-card border border-border rounded-card shadow-xl z-50 overflow-hidden animate-fade-in">
              {/* User info */}
              <div className="px-4 py-3 border-b border-border">
                <p className="font-heading text-sm font-semibold">Nate</p>
                <p className="text-text-tertiary text-xs">Personal Account</p>
              </div>

              {/* Tools */}
              <div className="py-1">
                <p className="px-4 py-1 text-[9px] font-mono text-text-tertiary uppercase tracking-wider">Tools</p>
                {[
                  { label: "Trade", href: "/trade" },
                  { label: "Charts", href: "/charts" },
                  { label: "Watchlist", href: "/watchlist" },
                  { label: "Screener", href: "/screener" },
                  { label: "AI Agents", href: "/agents" },
                  { label: "Heatmap", href: "/heatmap" },
                ].map(item => (
                  <Link key={item.href} href={item.href} onClick={() => setMenuOpen(false)}
                    className="flex items-center gap-3 px-4 py-2 text-xs text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition-colors">
                    <ExternalLink size={11} />
                    {item.label}
                  </Link>
                ))}
              </div>

              <div className="border-t border-border py-1">
                <p className="px-4 py-1 text-[9px] font-mono text-text-tertiary uppercase tracking-wider">More</p>
                {[
                  { label: "Options", href: "/options" },
                  { label: "Futures", href: "/futures" },
                  { label: "Journal", href: "/journal" },
                  { label: "Calendar", href: "/calendar" },
                  { label: "Macro", href: "/macro" },
                  { label: "Risk", href: "/risk" },
                  { label: "Plan", href: "/plan" },
                ].map(item => (
                  <Link key={item.href} href={item.href} onClick={() => setMenuOpen(false)}
                    className="flex items-center gap-3 px-4 py-2 text-xs text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition-colors">
                    <ExternalLink size={11} />
                    {item.label}
                  </Link>
                ))}
              </div>

              <div className="border-t border-border py-1">
                {[
                  { label: "Settings", href: "/settings" },
                ].map(item => (
                  <Link key={item.href} href={item.href} onClick={() => setMenuOpen(false)}
                    className="flex items-center gap-3 px-4 py-2 text-xs text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition-colors">
                    <Settings size={11} />
                    {item.label}
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
