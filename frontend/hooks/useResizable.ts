"use client";

import { useState, useCallback, useRef } from "react";
import { useLocalStorage } from "./useLocalStorage";

/**
 * Hook for resizable panels. Persists the size in localStorage.
 * Returns [size, onMouseDown handler for the drag handle]
 */
export function useResizable(
  key: string,
  defaultSize: number,
  min: number,
  max: number,
  direction: "vertical" | "horizontal" = "vertical"
): [number, (e: React.MouseEvent) => void] {
  const [size, setSize] = useLocalStorage<number>(`lumare:resize:${key}`, defaultSize);
  const dragging = useRef(false);

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    dragging.current = true;
    const startPos = direction === "vertical" ? e.clientY : e.clientX;
    const startSize = size;

    const onMove = (ev: MouseEvent) => {
      if (!dragging.current) return;
      const delta = (direction === "vertical" ? ev.clientY : ev.clientX) - startPos;
      setSize(Math.max(min, Math.min(max, startSize + delta)));
    };

    const onUp = () => {
      dragging.current = false;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };

    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, [size, min, max, direction, setSize]);

  return [size, onMouseDown];
}
