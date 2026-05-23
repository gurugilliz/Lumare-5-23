"use client";

import { useState, useEffect, useRef, useCallback } from "react";

/**
 * Generic localStorage persistence hook.
 * SSR-safe: reads from localStorage in useEffect, not during initial render.
 */
export function useLocalStorage<T>(
  key: string,
  defaultValue: T
): [T, (value: T | ((prev: T) => T)) => void] {
  const [state, setState] = useState<T>(defaultValue);
  const mounted = useRef(false);

  // Hydrate from localStorage after mount
  useEffect(() => {
    try {
      const stored = localStorage.getItem(key);
      if (stored !== null) {
        setState(JSON.parse(stored));
      }
    } catch {
      // Ignore parse errors, use default
    }
    mounted.current = true;
  }, [key]);

  // Persist to localStorage on every state change (after initial hydration)
  useEffect(() => {
    if (!mounted.current) return;
    try {
      localStorage.setItem(key, JSON.stringify(state));
    } catch {
      // Ignore quota errors
    }
  }, [key, state]);

  const setValue = useCallback(
    (value: T | ((prev: T) => T)) => {
      setState(value);
    },
    []
  );

  return [state, setValue];
}
