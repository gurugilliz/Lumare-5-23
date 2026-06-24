"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useCallback } from "react";
import { clsx } from "clsx";
import { useAppStore } from "@/store";
import { apiFetch } from "@/lib/api";
import { getCurrentUser, logout, type User } from "@/lib/auth";
import { isLaunchVisible } from "@/lib/featureFlags";
import {
  LayoutDashboard, Search, Globe, ArrowLeftRight, Users, Shield,
  Store, AlertTriangle, Calculator, Settings, ChevronLeft, ChevronRight,
  CandlestickChart, Layers, Grid3X3, List, Filter, Newspaper, BookOpen,
  Calendar, Bell, LayoutGrid, Activity, Database, Briefcase, GitBranch,
  Bot, Receipt, Home, Zap, Wifi, WifiOff, TrendingUp, TrendingDown,
  Keyboard, Unlock, LogIn, LogOut, UserCircle,
} from "lucide-react";

// ─── Navigation Config ────────────────────────────────────

interface NavItem {
  label: string;
  href: string;
  icon: React.ElementType;
  hotkey?: string;
}

const primaryNav: NavItem[] = [
  { label: "Home", href: "/", icon: LayoutDashboard, hotkey: "G H" },
  { label: "Intel", href: "/intel", icon: Search, hotkey: "G I" },
  { label: "Macro", href: "/macro", icon: Globe, hotkey: "G M" },
  { label: "Trade", href: "/trade", icon: ArrowLeftRight, hotkey: "G T" },
  { label: "Live", href: "/live", icon: Unlock, hotkey: "G L" },
  { label: "Charts", href: "/charts", icon: LayoutGrid, hotkey: "G C" },
  { label: "Futures", href: "/futures", icon: CandlestickChart },
  { label: "Options", href: "/options", icon: Layers },
  { label: "Tape", href: "/tape", icon: Activity },
];

const secondaryNav: NavItem[] = [
  { label: "Heatmap", href: "/heatmap", icon: Grid3X3 },
  { label: "Screener", href: "/screener", icon: Filter },
  { label: "Watchlist", href: "/watchlist", icon: List },
  { label: "Flow", href: "/flow", icon: Database },
  { label: "News", href: "/news", icon: Newspaper },
];

const tertiaryNav: NavItem[] = [
  { label: "Portfolio", href: "/portfolio", icon: Briefcase },
  { label: "Bot", href: "/bot", icon: Bot, hotkey: "G B" },
  { label: "Risk", href: "/risk", icon: AlertTriangle },
  { label: "Plan", href: "/plan", icon: Calculator, hotkey: "G P" },
  { label: "Copy", href: "/copy", icon: Users },
  { label: "Alpha", href: "/alpha", icon: Shield },
  { label: "Marketplace", href: "/marketplace", icon: Store },
  { label: "Real Estate", href: "/realestate", icon: Home },
  { label: "Correlations", href: "/correlations", icon: GitBranch },
  { label: "Taxes", href: "/taxes", icon: Receipt },
  { label: "Journal", href: "/journal", icon: BookOpen },
  { label: "Backtest", href: "/backtest", icon: Activity },
  { label: "Calendar", href: "/calendar", icon: Calendar },
  { label: "Alerts", href: "/alerts", icon: Bell },
];

const bottomNav: NavItem[] = [
  { label: "Track Record", href: "/track-record", icon: Shield },
  { label: "Settings", href: "/settings", icon: Settings },
];

const ALL_NAV = [...primaryNav, ...secondaryNav, ...tertiaryNav, ...bottomNav];

// ─── Hotkeys sheet ────────────────────────────────────────

const GLOBAL_HOTKEYS = [
  { key: "⌘K", desc: "Open Lumare AI" },
  { key: "G H", desc: "Go to Home" },
  { key: "G I", desc: "Go to Intel" },
  { key: "G M", desc: "Go to Macro" },
  { key: "G T", desc: "Go to Trade" },
  { key: "G C", desc: "Go to Charts" },
  { key: "G B", desc: "Go to Bot" },
  { key: "G P", desc: "Go to Plan" },
  { key: "?", desc: "Show this help" },
  { key: "Esc", desc: "Close modals / blur" },
];

function HotkeysSheet({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-bg-secondary border border-border rounded-card p-5 w-full max-w-sm space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Keyboard size={16} className="text-text-secondary" />
            <h3 className="font-heading font-semibold text-sm">Keyboard Shortcuts</h3>
          </div>
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary transition-colors text-xs">
            Esc
          </button>
        </div>
        <div className="space-y-1">
          {GLOBAL_HOTKEYS.map(({ key, desc }) => (
            <div key={key} className="flex items-center justify-between py-1.5 border-b border-border last:border-0">
              <span className="text-sm text-text-secondary">{desc}</span>
              <kbd className="font-mono text-[10px] bg-bg-elevated border border-border rounded px-2 py-1 text-text-tertiary">
                {key}
              </kbd>
            </div>
          ))}
        </div>
        <p className="text-[10px] text-text-tertiary text-center">
          "G" shortcuts require two keystrokes (G then the letter)
        </p>
      </div>
    </div>
  );
}

// ─── Regime Badge ─────────────────────────────────────────

const REGIME_STYLE: Record<string, { color: string; bg: string; dot: string }> = {
  RISK_ON:   { color: "text-profit", bg: "bg-profit/10", dot: "bg-profit" },
  RISK_OFF:  { color: "text-loss", bg: "bg-loss/10", dot: "bg-loss" },
  RANGE:     { color: "text-blue-400", bg: "bg-blue-500/10", dot: "bg-blue-400" },
  TREND:     { color: "text-cyan-400", bg: "bg-cyan-500/10", dot: "bg-cyan-400" },
  EXPANSION: { color: "text-yellow-400", bg: "bg-yellow-500/10", dot: "bg-yellow-400" },
  CHAOTIC:   { color: "text-warning", bg: "bg-warning/10", dot: "bg-warning" },
};

function RegimeBadge({ regime, compact }: { regime: string | null; compact: boolean }) {
  if (!regime) return null;
  const style = REGIME_STYLE[regime] ?? REGIME_STYLE.RISK_ON;
  return (
    <div className={clsx("flex items-center gap-1.5 rounded-chip px-2 py-1", style.bg)}>
      <span className={clsx("w-1.5 h-1.5 rounded-full animate-pulse shrink-0", style.dot)} />
      {!compact && (
        <span className={clsx("font-mono text-[9px] font-bold uppercase tracking-wider", style.color)}>
          {regime}
        </span>
      )}
    </div>
  );
}

// ─── Nav Link ─────────────────────────────────────────────

function NavLink({ item, expanded, active }: { item: NavItem; expanded: boolean; active: boolean }) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      className={clsx(
        "group flex items-center gap-3 px-3 py-2 rounded-button transition-colors duration-150 relative",
        "hover:bg-bg-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/20",
        active ? "bg-bg-elevated text-text-primary" : "text-text-secondary hover:text-text-primary"
      )}
      title={!expanded ? item.label : undefined}
    >
      {/* Active indicator */}
      {active && (
        <span className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-5 rounded-r bg-white" />
      )}
      <Icon
        size={16}
        strokeWidth={active ? 2 : 1.5}
        className="shrink-0 transition-all"
      />
      {expanded && (
        <>
          <span className="text-sm font-body truncate flex-1">{item.label}</span>
          {item.hotkey && (
            <kbd className="hidden group-hover:inline font-mono text-[9px] text-text-tertiary bg-bg-elevated border border-border rounded px-1 py-0.5">
              {item.hotkey}
            </kbd>
          )}
        </>
      )}
    </Link>
  );
}

// ─── Connection Status ────────────────────────────────────

function ConnectionStatus({ expanded }: { expanded: boolean }) {
  const [connected, setConnected] = useState<boolean | null>(null);

  useEffect(() => {
    async function check() {
      const res = await apiFetch<{ status: string }>("/api/health");
      setConnected(res?.status === "ok" || res?.status === "degraded");
    }
    check();
    const t = setInterval(check, 30_000);
    return () => clearInterval(t);
  }, []);

  if (connected === null) return null;

  return (
    <div className={clsx("flex items-center gap-1.5 px-3 py-1", expanded ? "" : "justify-center")}>
      {connected ? (
        <Wifi size={11} className="text-profit shrink-0" />
      ) : (
        <WifiOff size={11} className="text-loss shrink-0" />
      )}
      {expanded && (
        <span className={clsx("font-mono text-[9px]", connected ? "text-profit" : "text-loss")}>
          {connected ? "LIVE" : "OFFLINE"}
        </span>
      )}
    </div>
  );
}

// ─── Account widget (sign in / sign out) ──────────────────
// Always-visible auth entry point. Without this, a logged-out user hits
// "you must sign in" walls on every order with no way to actually sign in.

function AccountWidget({ expanded }: { expanded: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<User | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getCurrentUser()
      .then((u) => { if (!cancelled) setUser(u); })
      .finally(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, [pathname]); // re-check on navigation (e.g. after returning from /login)

  if (!loaded) return null;

  if (!user) {
    return (
      <Link
        href="/login"
        className={clsx(
          "flex items-center gap-3 px-3 py-2 w-full rounded-button transition-colors",
          "bg-accent/10 text-accent hover:bg-accent/20",
          !expanded && "justify-center"
        )}
        title={!expanded ? "Sign in" : undefined}
      >
        <LogIn size={15} strokeWidth={1.75} className="shrink-0" />
        {expanded && <span className="text-sm font-medium">Sign in</span>}
      </Link>
    );
  }

  return (
    <div className={clsx("flex items-center gap-2 px-3 py-2", !expanded && "justify-center")}>
      <UserCircle size={16} className="shrink-0 text-text-secondary" />
      {expanded && (
        <>
          <span className="text-xs text-text-secondary truncate flex-1" title={user.email}>
            {user.name || user.email}
          </span>
          <button
            onClick={async () => { await logout(); setUser(null); router.push("/login"); }}
            className="text-text-tertiary hover:text-loss transition-colors shrink-0"
            title="Sign out"
          >
            <LogOut size={14} />
          </button>
        </>
      )}
    </div>
  );
}

// ─── Main Sidebar ─────────────────────────────────────────

export function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const expanded = useAppStore((s) => s.sidebarExpanded);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);

  const [regime, setRegime] = useState<string | null>(null);
  const [showHotkeys, setShowHotkeys] = useState(false);

  // Fetch regime
  useEffect(() => {
    async function fetchRegime() {
      const data = await apiFetch<{ regime: string }>("/api/scoring/regime?symbol=BTCUSDT");
      if (data?.regime) setRegime(data.regime);
    }
    fetchRegime();
    const t = setInterval(fetchRegime, 60_000);
    return () => clearInterval(t);
  }, []);

  // Global keyboard shortcuts
  const pendingG = useRef(false);
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const gMap: Record<string, string> = {
      h: "/", i: "/intel", m: "/macro", t: "/trade",
      c: "/charts", b: "/bot", p: "/plan",
    };

    function handleKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement).tagName.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;

      const key = e.key.toLowerCase();

      // Show hotkeys sheet
      if (key === "?" && !e.ctrlKey && !e.metaKey) {
        setShowHotkeys((s) => !s);
        return;
      }

      // Escape: close hotkeys
      if (key === "escape") {
        setShowHotkeys(false);
        return;
      }

      // G-prefix navigation
      if (pendingG.current) {
        pendingG.current = false;
        if (pendingTimer.current) clearTimeout(pendingTimer.current);
        if (gMap[key]) {
          e.preventDefault();
          router.push(gMap[key]);
        }
        return;
      }

      if (key === "g" && !e.ctrlKey && !e.metaKey) {
        pendingG.current = true;
        // Clear if no second key within 1s
        pendingTimer.current = setTimeout(() => {
          pendingG.current = false;
        }, 1000);
      }
    }

    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("keydown", handleKey);
      if (pendingTimer.current) clearTimeout(pendingTimer.current);
    };
  }, [router]);

  const visiblePrimary = primaryNav.filter((item) => isLaunchVisible(item.href));
  const visibleSecondary = secondaryNav.filter((item) => isLaunchVisible(item.href));
  const visibleTertiary = tertiaryNav.filter((item) => isLaunchVisible(item.href));
  const visibleBottom = bottomNav.filter((item) => isLaunchVisible(item.href));

  return (
    <>
      {showHotkeys && <HotkeysSheet onClose={() => setShowHotkeys(false)} />}

      <aside
        className={clsx(
          "hidden lg:flex flex-col h-screen sticky top-0 border-r border-border bg-bg-primary transition-all duration-200",
          expanded ? "w-56" : "w-14"
        )}
      >
        {/* Logo + regime */}
        <div className="flex items-center h-14 px-3 border-b border-border gap-2">
          {expanded ? (
            <>
              <span className="font-heading text-base font-bold tracking-tight text-text-primary flex-1">
                LUMARE
              </span>
              <RegimeBadge regime={regime} compact={false} />
            </>
          ) : (
            <div className="flex flex-col items-center gap-1 mx-auto">
              <span className="font-heading text-base font-bold text-text-primary">L</span>
              <RegimeBadge regime={regime} compact={true} />
            </div>
          )}
        </div>

        {/* Navigation */}
        <nav className="flex-1 px-1.5 py-3 overflow-y-auto scrollbar-thin space-y-px">
          {visiblePrimary.length > 0 && (
            <>
              {expanded && (
                <p className="px-3 pt-0.5 pb-1.5 text-[9px] font-mono text-text-tertiary uppercase tracking-widest">
                  Trading
                </p>
              )}
              {visiblePrimary.map((item) => (
                <NavLink key={item.href} item={item} expanded={expanded} active={pathname === item.href} />
              ))}
            </>
          )}

          {visiblePrimary.length > 0 && visibleSecondary.length > 0 && (
            <div className="my-2 mx-2 border-t border-border" />
          )}

          {visibleSecondary.length > 0 && (
            <>
              {expanded && (
                <p className="px-3 pt-0.5 pb-1.5 text-[9px] font-mono text-text-tertiary uppercase tracking-widest">
                  Research
                </p>
              )}
              {visibleSecondary.map((item) => (
                <NavLink key={item.href} item={item} expanded={expanded} active={pathname === item.href} />
              ))}
            </>
          )}

          {visibleSecondary.length > 0 && visibleTertiary.length > 0 && (
            <div className="my-2 mx-2 border-t border-border" />
          )}

          {visibleTertiary.length > 0 && (
            <>
              {expanded && (
                <p className="px-3 pt-0.5 pb-1.5 text-[9px] font-mono text-text-tertiary uppercase tracking-widest">
                  Portfolio & Tools
                </p>
              )}
              {visibleTertiary.map((item) => (
                <NavLink key={item.href} item={item} expanded={expanded} active={pathname === item.href} />
              ))}
            </>
          )}
        </nav>

        {/* Status + Bottom */}
        <div className="border-t border-border px-1.5 pt-2 pb-2 space-y-px">
          {/* Account — sign in / sign out */}
          <AccountWidget expanded={expanded} />

          {/* Connection status */}
          <ConnectionStatus expanded={expanded} />

          {/* Hotkeys hint */}
          {expanded && (
            <button
              onClick={() => setShowHotkeys(true)}
              className="flex items-center gap-2 px-3 py-1.5 w-full rounded-button text-text-tertiary hover:text-text-secondary hover:bg-bg-elevated transition-colors text-xs"
            >
              <Keyboard size={14} />
              <span>Keyboard shortcuts</span>
              <kbd className="ml-auto font-mono text-[9px] bg-bg-elevated border border-border rounded px-1 py-0.5">?</kbd>
            </button>
          )}

          {visibleBottom.map((item) => (
            <NavLink key={item.href} item={item} expanded={expanded} active={pathname === item.href} />
          ))}

          {/* Collapse toggle */}
          <button
            onClick={toggleSidebar}
            className={clsx(
              "flex items-center gap-3 px-3 py-2 w-full rounded-button",
              "text-text-tertiary hover:text-text-secondary hover:bg-bg-elevated transition-colors"
            )}
            title={expanded ? "Collapse sidebar" : "Expand sidebar"}
          >
            {expanded ? <ChevronLeft size={15} strokeWidth={1.5} /> : <ChevronRight size={15} strokeWidth={1.5} />}
            {expanded && <span className="text-xs">Collapse</span>}
          </button>
        </div>
      </aside>
    </>
  );
}
