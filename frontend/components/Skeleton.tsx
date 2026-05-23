/**
 * Skeleton — shimmer loading placeholder. Cheap, dependency-free.
 * Use instead of "Loading..." spinners where we know the shape of the
 * data that's about to load (gives the UI structural continuity).
 */
"use client";

import { ReactNode } from "react";

interface SkeletonProps {
  className?: string;
  rounded?: "sm" | "md" | "lg" | "full" | "none";
}

export function Skeleton({ className = "", rounded = "md" }: SkeletonProps) {
  const r =
    rounded === "full" ? "rounded-full" :
    rounded === "lg" ? "rounded-lg" :
    rounded === "sm" ? "rounded-sm" :
    rounded === "none" ? "" : "rounded";
  return (
    <span
      className={`inline-block bg-white/[0.06] ${r} ${className} overflow-hidden relative`}
      aria-busy="true"
      aria-live="polite"
    >
      <style jsx>{`
        span::after {
          content: '';
          position: absolute;
          inset: 0;
          background: linear-gradient(
            90deg,
            transparent 0%,
            rgba(255, 255, 255, 0.05) 50%,
            transparent 100%
          );
          animation: shimmer 1.4s infinite;
        }
        @keyframes shimmer {
          0%   { transform: translateX(-100%); }
          100% { transform: translateX(100%); }
        }
      `}</style>
    </span>
  );
}

/** Multi-line text skeleton block. */
export function SkeletonLines({ count = 3, className = "" }: { count?: number; className?: string }) {
  return (
    <div className={`space-y-2 ${className}`}>
      {Array.from({ length: count }).map((_, i) => (
        <Skeleton
          key={i}
          className={`h-3 ${i === count - 1 ? "w-3/4" : "w-full"} block`}
        />
      ))}
    </div>
  );
}

/** Card-shaped skeleton with optional header row. */
export function SkeletonCard({ children }: { children?: ReactNode }) {
  return (
    <div className="bg-bg-card rounded-xl border border-white/[0.04] p-4 space-y-3">
      {children ?? (
        <>
          <Skeleton className="h-4 w-32 block" />
          <SkeletonLines count={3} />
        </>
      )}
    </div>
  );
}
