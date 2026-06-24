"use client";

import { useState, useCallback, useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { clsx } from "clsx";
import { PUBLIC_LAUNCH_MODE, isLaunchVisible } from "@/lib/featureFlags";
import {
  LayoutDashboard,
  Search,
  Globe,
  ArrowLeftRight,
  MoreHorizontal,
  Briefcase,
  GitBranch,
  LayoutGrid,
  List,
  BookOpen,
  Bell,
  Calendar,
  Settings,
  X,
  Bot,
  Receipt,
  Home,
  Unlock,
  Layers,
  TrendingUp,
  Newspaper,
  Radio,
  ShieldAlert,
  BarChart3,
  Wallet,
} from "lucide-react";

interface TabItem {
  label: string;
  href: string;
  icon: React.ElementType;
}

// Primary bottom nav — always visible, the 5 most important routes
const tabs: TabItem[] = [
  { label: "Home",    href: "/",        icon: LayoutDashboard },
  { label: "Intel",   href: "/intel",   icon: Search },
  { label: "Options", href: "/options", icon: Layers },
  { label: "Macro",   href: "/macro",   icon: Globe },
  { label: "Trade",   href: "/trade",   icon: ArrowLeftRight },
];

// Everything else in the More sheet — organized by usage frequency
const moreLinks: TabItem[] = [
  { label: "Portfolio",   href: "/portfolio",   icon: Wallet },
  { label: "Bot",         href: "/bot",          icon: Bot },
  { label: "Charts",      href: "/charts",       icon: LayoutGrid },
  { label: "Watchlist",   href: "/watchlist",    icon: List },
  { label: "Flow",        href: "/flow",         icon: Radio },
  { label: "News",        href: "/news",         icon: Newspaper },
  { label: "Alpha",       href: "/alpha",        icon: TrendingUp },
  { label: "Screener",    href: "/screener",     icon: BarChart3 },
  { label: "Risk",        href: "/risk",         icon: ShieldAlert },
  { label: "Live",        href: "/live",         icon: Unlock },
  { label: "Correlations",href: "/correlations", icon: GitBranch },
  { label: "Alerts",      href: "/alerts",       icon: Bell },
  { label: "Calendar",    href: "/calendar",     icon: Calendar },
  { label: "Real Estate", href: "/realestate",   icon: Home },
  { label: "Taxes",       href: "/taxes",        icon: Receipt },
  { label: "Journal",     href: "/journal",      icon: BookOpen },
  { label: "Portfolio",   href: "/portfolio",    icon: Briefcase },
  { label: "Settings",    href: "/settings",     icon: Settings },
];

// Deduplicate moreLinks
const uniqueMoreLinks = moreLinks.filter(
  (link, idx, arr) => arr.findIndex((l) => l.href === link.href) === idx
);

// Launch mode — only the two shipped modules + settings as primary tabs, no "More" sheet
const launchTabs: TabItem[] = [
  { label: "Flow", href: "/flow", icon: Radio },
  { label: "Options", href: "/options", icon: Layers },
  { label: "Settings", href: "/settings", icon: Settings },
];

export function MobileNav() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  const visibleTabs = PUBLIC_LAUNCH_MODE ? launchTabs : tabs.filter((tab) => isLaunchVisible(tab.href));
  const visibleMoreLinks = PUBLIC_LAUNCH_MODE
    ? []
    : uniqueMoreLinks.filter((link) => isLaunchVisible(link.href));

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
    return () => { document.body.style.overflow = ""; };
  }, [open]);

  const moreActive = visibleMoreLinks.some((link) => pathname === link.href);

  return (
    <>
      {/* Bottom tab bar */}
      <nav className="fixed bottom-0 left-0 right-0 z-40 bg-bg-primary border-t border-border md:hidden">
        <div className="flex items-stretch h-16">
          {visibleTabs.map((tab) => {
            const Icon = tab.icon;
            const active = tab.href === "/"
              ? pathname === "/"
              : pathname.startsWith(tab.href);
            return (
              <Link
                key={tab.href}
                href={tab.href}
                className={clsx(
                  "flex-1 flex flex-col items-center justify-center gap-0.5 transition-colors min-w-0",
                  active
                    ? "text-text-primary"
                    : "text-text-tertiary hover:text-text-secondary"
                )}
              >
                <div className="relative">
                  <Icon size={20} strokeWidth={active ? 2.5 : 1.75} />
                  {active && (
                    <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-profit" />
                  )}
                </div>
                <span className="text-[9px] font-medium leading-none tracking-wide truncate">
                  {tab.label}
                </span>
              </Link>
            );
          })}

          {/* More button */}
          {visibleMoreLinks.length > 0 && (
            <button
              onClick={() => setOpen((v) => !v)}
              className={clsx(
                "flex-1 flex flex-col items-center justify-center gap-0.5 transition-colors",
                (open || moreActive) ? "text-text-primary" : "text-text-tertiary hover:text-text-secondary"
              )}
            >
              <div className="relative">
                {open ? <X size={20} strokeWidth={2} /> : <MoreHorizontal size={20} strokeWidth={1.75} />}
                {moreActive && !open && (
                  <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-profit" />
                )}
              </div>
              <span className="text-[9px] font-medium leading-none tracking-wide">More</span>
            </button>
          )}
        </div>
      </nav>

      {/* More sheet */}
      {open && visibleMoreLinks.length > 0 && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/60 md:hidden"
            onClick={close}
          />
          <div className="fixed bottom-16 left-0 right-0 z-50 bg-bg-secondary border-t border-border rounded-t-2xl md:hidden max-h-[70vh] overflow-y-auto">
            <div className="flex items-center justify-between px-4 py-3 border-b border-border">
              <span className="text-xs font-semibold text-text-secondary uppercase tracking-widest">All Pages</span>
              <button onClick={close} className="text-text-tertiary hover:text-text-primary p-1">
                <X size={16} />
              </button>
            </div>
            <div className="grid grid-cols-4 gap-0 p-2">
              {visibleMoreLinks.map((link) => {
                const Icon = link.icon;
                const active = link.href === "/"
                  ? pathname === "/"
                  : pathname.startsWith(link.href);
                return (
                  <Link
                    key={link.href}
                    href={link.href}
                    onClick={close}
                    className={clsx(
                      "flex flex-col items-center gap-1.5 p-3 rounded-xl transition-colors",
                      active
                        ? "bg-bg-elevated text-text-primary"
                        : "text-text-tertiary hover:text-text-primary hover:bg-bg-elevated"
                    )}
                  >
                    <Icon size={18} strokeWidth={active ? 2.5 : 1.75} />
                    <span className="text-[9px] font-medium leading-none text-center">{link.label}</span>
                  </Link>
                );
              })}
            </div>
          </div>
        </>
      )}
    </>
  );
}
