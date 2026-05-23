/**
 * useTheme — runtime light/dark mode controller.
 *
 * Stores the active theme in localStorage under `lumare:theme` and
 * writes it to the `<html data-theme="...">` attribute. The CSS-
 * variable system in `globals.css` responds to that attribute, so a
 * toggle is a single DOM write — no re-render, no flash.
 *
 * A companion inline script in `layout.tsx` reads the same localStorage
 * key BEFORE React hydrates, which is what prevents a dark→light flash
 * on first paint when the user has selected light mode.
 */
"use client";

import { useEffect, useState, useCallback } from "react";

export type Theme = "dark" | "light";

const STORAGE_KEY = "lumare:theme";
const DEFAULT: Theme = "dark";

function readStoredTheme(): Theme {
  if (typeof window === "undefined") return DEFAULT;
  try {
    const v = window.localStorage.getItem(STORAGE_KEY);
    return v === "light" || v === "dark" ? v : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

function applyTheme(t: Theme) {
  if (typeof document === "undefined") return;
  if (t === "dark") {
    // Remove the attribute entirely for the default case; keeps the
    // DOM clean and matches the "no attribute = dark" convention in
    // globals.css.
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", "light");
  }
}

export function useTheme(): {
  theme: Theme;
  setTheme: (t: Theme) => void;
  toggle: () => void;
} {
  // Start from whatever the pre-hydration script applied; re-sync on mount.
  const [theme, setThemeState] = useState<Theme>(DEFAULT);

  useEffect(() => {
    const stored = readStoredTheme();
    setThemeState(stored);
    applyTheme(stored);
  }, []);

  const setTheme = useCallback((t: Theme) => {
    setThemeState(t);
    applyTheme(t);
    try { window.localStorage.setItem(STORAGE_KEY, t); } catch {}
  }, []);

  const toggle = useCallback(() => {
    setTheme(theme === "dark" ? "light" : "dark");
  }, [theme, setTheme]);

  return { theme, setTheme, toggle };
}
