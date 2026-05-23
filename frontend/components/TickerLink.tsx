/**
 * TickerLink — wraps a ticker symbol so every click carries context forward
 * to /trade?symbol=X. Kills hub-and-spoke dead ends.
 *
 * Use anywhere a ticker is rendered: tables, cards, position rows, alerts.
 */
"use client";

import Link from "next/link";
import { ReactNode } from "react";

interface TickerLinkProps {
  symbol: string;
  /** What to render. Defaults to the bare symbol in mono font. */
  children?: ReactNode;
  /** Where to route. Default: /trade (persistent VerdictCard). */
  destination?: "trade" | "intel";
  className?: string;
  /** Stop propagation so parent rows with their own onClick don't also fire. */
  stopPropagation?: boolean;
  title?: string;
}

export function TickerLink({
  symbol,
  children,
  destination = "trade",
  className = "",
  stopPropagation = true,
  title,
}: TickerLinkProps) {
  const href = `/${destination}?symbol=${encodeURIComponent(symbol)}`;
  return (
    <Link
      href={href}
      onClick={(e) => {
        if (stopPropagation) e.stopPropagation();
      }}
      title={title ?? `Open ${symbol} in ${destination}`}
      className={`hover:underline decoration-[#8b5cf6]/50 underline-offset-2 transition-colors ${className}`}
      data-testid={`ticker-link-${symbol}`}
    >
      {children ?? <span className="font-mono">{symbol}</span>}
    </Link>
  );
}
