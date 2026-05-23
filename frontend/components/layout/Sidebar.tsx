"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { clsx } from "clsx";
import { useAppStore } from "@/store";
import {
  LayoutDashboard,
  Search,
  Globe,
  ArrowLeftRight,
  Users,
  Shield,
  Store,
  AlertTriangle,
  Calculator,
  Settings,
  ChevronLeft,
  ChevronRight,
  CandlestickChart,
  Layers,
  Grid3X3,
  List,
  Filter,
  Newspaper,
  BookOpen,
  Calendar,
  Bell,
  LayoutGrid,
  Activity,
  PieChart,
  Bot,
  Wallet,
  TrendingUp,
  DollarSign,
  Building,
  BarChart3,
  Briefcase,
} from "lucide-react";

interface NavItem {
  label: string;
  href: string;
  icon: React.ElementType;
}

// CORE — the 4 decision-making dashboards that answer "what should I do?".
const primaryNav: NavItem[] = [
  { label: "Discover", href: "/discover", icon: Search },
  { label: "Trade", href: "/trade", icon: ArrowLeftRight },
  { label: "Portfolio", href: "/concentration", icon: PieChart },
  { label: "Analyze", href: "/intel", icon: BarChart3 },
];

// MARKETS — passive surfaces for scanning and browsing.
// `/flow` removed (fake dark-pool data). `/scanner` belongs here alongside
// other filters/browsers.
const secondaryNav: NavItem[] = [
  { label: "Charts", href: "/charts", icon: LayoutGrid },
  { label: "Watchlist", href: "/watchlist", icon: List },
  { label: "Screener", href: "/screener", icon: Filter },
  { label: "Scanner", href: "/scanner", icon: Search },
  { label: "Heatmap", href: "/heatmap", icon: Grid3X3 },
  { label: "Options", href: "/options", icon: Layers },
  { label: "Futures", href: "/futures", icon: CandlestickChart },
];

// TOOLS — specialized workflows + setup.
// `/alpha` merged into `/discover` (redirected), `/correlations` merged
// into `/intel` (redirected). Both routes still resolve for bookmarks.
const tertiaryNav: NavItem[] = [
  { label: "AI Agents", href: "/agents", icon: Bot },
  { label: "Hedge", href: "/hedge", icon: Shield },
  { label: "News", href: "/news", icon: Newspaper },
  { label: "Macro", href: "/macro", icon: Globe },
  { label: "Journal", href: "/journal", icon: BookOpen },
  { label: "Calendar", href: "/calendar", icon: Calendar },
  { label: "Alerts", href: "/alerts", icon: Bell },
  { label: "Risk", href: "/risk", icon: AlertTriangle },
  { label: "Plan", href: "/plan", icon: Calculator },
  { label: "Brokers", href: "/brokers", icon: Briefcase },
  // Phase 9 scaffold — Taxes page exists but backend isn't wired yet.
  // { label: "Taxes", href: "/taxes", icon: DollarSign },
  { label: "Settings", href: "/settings", icon: Settings },
];

const bottomNav: NavItem[] = [];

function NavLink({
  item,
  expanded,
  active,
}: {
  item: NavItem;
  expanded: boolean;
  active: boolean;
}) {
  const Icon = item.icon;

  return (
    <Link
      href={item.href}
      className={clsx(
        "flex items-center gap-3 px-3 py-2 rounded-button transition-colors duration-150",
        "hover:bg-bg-elevated",
        active
          ? "bg-bg-elevated text-text-primary"
          : "text-text-secondary hover:text-text-primary"
      )}
      title={!expanded ? item.label : undefined}
    >
      <Icon size={18} strokeWidth={1.5} className="shrink-0" />
      {expanded && (
        <span className="text-sm font-body truncate">{item.label}</span>
      )}
    </Link>
  );
}

export function Sidebar() {
  const pathname = usePathname();
  const expanded = useAppStore((s) => s.sidebarExpanded);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);

  return (
    <aside
      className={clsx(
        "hidden lg:flex flex-col h-screen sticky top-0 border-r border-border bg-bg-primary transition-all duration-200",
        expanded ? "w-56" : "w-16"
      )}
    >
      {/* Logo */}
      <div className="flex items-center h-14 px-4 border-b border-border">
        {expanded ? (
          <span className="font-heading text-lg font-semibold tracking-tight text-text-primary">
            LUMARE
          </span>
        ) : (
          <span className="font-heading text-lg font-bold text-text-primary mx-auto">
            L
          </span>
        )}
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-2 py-3 space-y-0.5 overflow-y-auto scrollbar-thin">
        {expanded && (
          <p className="px-3 py-1 text-[10px] font-mono text-text-tertiary uppercase tracking-wider">
            Core
          </p>
        )}
        {primaryNav.map((item) => (
          <NavLink
            key={item.href}
            item={item}
            expanded={expanded}
            active={pathname === item.href}
          />
        ))}

        {secondaryNav.length > 0 && (
          <>
            <div className="my-2 border-t border-border" />
            {expanded && (
              <p className="px-3 py-1 text-[10px] font-mono text-text-tertiary uppercase tracking-wider">
                Markets
              </p>
            )}
            {secondaryNav.map((item) => (
              <NavLink
                key={item.href}
                item={item}
                expanded={expanded}
                active={pathname === item.href}
              />
            ))}
          </>
        )}
        {tertiaryNav.length > 0 && (
          <>
            <div className="my-2 border-t border-border" />
            {expanded && (
              <p className="px-3 py-1 text-[10px] font-mono text-text-tertiary uppercase tracking-wider">
                Tools
              </p>
            )}
            {tertiaryNav.map((item) => (
              <NavLink
                key={item.href}
                item={item}
                expanded={expanded}
                active={pathname === item.href}
              />
            ))}
          </>
        )}
      </nav>

      {/* Bottom section */}
      <div className="px-2 py-3 border-t border-border space-y-0.5">
        {/* Toggle button */}
        <button
          onClick={toggleSidebar}
          className="flex items-center gap-3 px-3 py-2 w-full rounded-button text-text-tertiary hover:text-text-secondary hover:bg-bg-elevated transition-colors duration-150"
        >
          {expanded ? (
            <ChevronLeft size={18} strokeWidth={1.5} />
          ) : (
            <ChevronRight size={18} strokeWidth={1.5} />
          )}
          {expanded && <span className="text-sm">Collapse</span>}
        </button>
      </div>
    </aside>
  );
}
