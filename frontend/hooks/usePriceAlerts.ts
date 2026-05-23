"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import type { PriceData } from "@/lib/api";
import type { WatchlistItem } from "@/lib/concentration";

export interface PriceAlert {
  id: string;
  ticker: string;
  currentPrice: number;
  alertPrice: number;
  direction: "above" | "below";
  timestamp: number;
}

const FIRED_KEY = "lumare:alerts:fired";

function getFiredAlerts(): Set<string> {
  try {
    const stored = localStorage.getItem(FIRED_KEY);
    return stored ? new Set(JSON.parse(stored)) : new Set();
  } catch {
    return new Set();
  }
}

function saveFiredAlert(key: string) {
  try {
    const fired = getFiredAlerts();
    fired.add(key);
    localStorage.setItem(FIRED_KEY, JSON.stringify([...fired]));
  } catch {
    // ignore
  }
}

export function usePriceAlerts(
  watchlist: WatchlistItem[],
  priceMap: Map<string, PriceData>
) {
  const [activeAlerts, setActiveAlerts] = useState<PriceAlert[]>([]);
  const permissionRef = useRef(false);

  // Request notification permission on first use
  useEffect(() => {
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      Notification.requestPermission().then((p) => {
        permissionRef.current = p === "granted";
      });
    } else if (typeof Notification !== "undefined") {
      permissionRef.current = Notification.permission === "granted";
    }
  }, []);

  // Check for alert crossings
  useEffect(() => {
    const fired = getFiredAlerts();
    const newAlerts: PriceAlert[] = [];

    for (const item of watchlist) {
      if (!item.alert) continue;
      const data = priceMap.get(item.ticker);
      if (!data) continue;

      const price = data.price;
      const alertKey = `${item.ticker}:${item.alert}`;

      if (fired.has(alertKey)) continue;

      let triggered = false;
      let direction: "above" | "below" = "above";

      if (price >= item.alert) {
        triggered = true;
        direction = "above";
      } else if (price <= item.alert * 0.98) {
        // Alert when price drops to within 2% below alert level
        triggered = true;
        direction = "below";
      }

      if (triggered) {
        saveFiredAlert(alertKey);
        const alert: PriceAlert = {
          id: `${alertKey}:${Date.now()}`,
          ticker: item.ticker,
          currentPrice: price,
          alertPrice: item.alert,
          direction,
          timestamp: Date.now(),
        };
        newAlerts.push(alert);

        // Browser notification
        if (permissionRef.current) {
          try {
            new Notification(`Lumare: ${item.ticker} Alert`, {
              body: `${item.ticker} is at $${price.toFixed(2)} (alert: $${item.alert})`,
              icon: "/favicon.ico",
            });
          } catch {
            // ignore
          }
        }
      }
    }

    if (newAlerts.length > 0) {
      setActiveAlerts((prev) => [...newAlerts, ...prev].slice(0, 10));
    }
  }, [watchlist, priceMap]);

  const dismissAlert = useCallback((id: string) => {
    setActiveAlerts((prev) => prev.filter((a) => a.id !== id));
  }, []);

  // Auto-dismiss after 10 seconds
  useEffect(() => {
    if (activeAlerts.length === 0) return;
    const timer = setTimeout(() => {
      const now = Date.now();
      setActiveAlerts((prev) => prev.filter((a) => now - a.timestamp < 10_000));
    }, 10_000);
    return () => clearTimeout(timer);
  }, [activeAlerts]);

  return { activeAlerts, dismissAlert };
}
