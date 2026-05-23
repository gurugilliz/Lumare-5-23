/**
 * KeyboardShortcuts — global keyboard handlers.
 *
 *   /          Focus the "Analyze..." search box (top bar)
 *   Esc        Close any open modal (dispatches a global 'lumare:close-modal')
 *   g t        Jump to /trade
 *   g j        Jump to /journal
 *   g b        Jump to /bot
 *   g n        Jump to /notifications
 *   g w        Jump to /watchlist
 *   g d        Jump to /discover
 *
 * Ignores keypresses while an input/textarea/contenteditable is focused
 * (except Esc, which always fires to dismiss).
 */
"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

function isEditable(el: Element | null): boolean {
  if (!el) return false;
  const tag = (el.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if ((el as HTMLElement).isContentEditable) return true;
  return false;
}

export function KeyboardShortcuts() {
  const router = useRouter();

  useEffect(() => {
    let leader = false;   // true after pressing 'g' (go-to leader key)
    let leaderTimer: ReturnType<typeof setTimeout> | null = null;

    const resetLeader = () => {
      leader = false;
      if (leaderTimer) { clearTimeout(leaderTimer); leaderTimer = null; }
    };

    const onKey = (e: KeyboardEvent) => {
      // Esc always works, even in inputs
      if (e.key === "Escape") {
        window.dispatchEvent(new CustomEvent("lumare:close-modal"));
        resetLeader();
        return;
      }

      // Ignore if modifier keys (except plain) or typing in an input
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditable(document.activeElement)) return;

      // "/" focuses the analyze search in TopBar
      if (e.key === "/") {
        e.preventDefault();
        const search =
          document.querySelector<HTMLInputElement>('input[placeholder*="Analyze" i]') ||
          document.querySelector<HTMLInputElement>('input[type="search"]') ||
          document.querySelector<HTMLInputElement>('input[placeholder*="search" i]');
        search?.focus();
        search?.select();
        resetLeader();
        return;
      }

      // Go-to prefix ('g') then a letter to navigate
      if (!leader) {
        if (e.key === "g") {
          leader = true;
          leaderTimer = setTimeout(resetLeader, 1200);
          return;
        }
      } else {
        const map: Record<string, string> = {
          t: "/trade",
          j: "/journal",
          // b → /bot removed (page cut as mock-only)
          n: "/notifications",
          w: "/watchlist",
          d: "/discover",
          a: "/alerts",
          i: "/intel",
          m: "/macro",
          p: "/portfolio",
          s: "/scanner",    // repurpose: scanner shortcut
          g: "/agents",     // "g" for AI agents
        };
        const dest = map[e.key.toLowerCase()];
        if (dest) {
          e.preventDefault();
          router.push(dest);
        }
        resetLeader();
        return;
      }
    };

    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (leaderTimer) clearTimeout(leaderTimer);
    };
  }, [router]);

  return null;
}
