"use client";

import { T, css, tColor } from "@/lib/concentration";
import type { PriceAlert } from "@/hooks/usePriceAlerts";

interface AlertToastProps {
  alerts: PriceAlert[];
  onDismiss: (id: string) => void;
  onSelectTicker?: (ticker: string) => void;
}

export function AlertToast({ alerts, onDismiss, onSelectTicker }: AlertToastProps) {
  if (alerts.length === 0) return null;

  return (
    <div style={{
      position: "fixed", bottom: 20, right: 20, zIndex: 200,
      display: "flex", flexDirection: "column", gap: 8, maxWidth: 320,
    }}>
      {alerts.map((alert) => {
        const color = tColor(alert.ticker);
        const isAbove = alert.direction === "above";
        return (
          <div key={alert.id} style={{
            ...css.card, padding: "12px 16px",
            borderLeft: `3px solid ${isAbove ? T.profit : "#f59e0b"}`,
            boxShadow: "0 8px 32px rgba(0,0,0,0.5)",
            cursor: onSelectTicker ? "pointer" : undefined,
            animation: "slideUp 300ms ease-out",
          }}
            onClick={() => onSelectTicker?.(alert.ticker)}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                  <div style={{ width: 6, height: 6, borderRadius: "50%", background: color }} />
                  <span style={{ fontSize: 13, fontWeight: 700, ...css.mono, color }}>
                    {alert.ticker}
                  </span>
                  <span style={{
                    fontSize: 9, fontWeight: 700, padding: "1px 5px", borderRadius: 4,
                    background: (isAbove ? T.profit : "#f59e0b") + "18",
                    color: isAbove ? T.profit : "#f59e0b",
                  }}>
                    ALERT
                  </span>
                </div>
                <div style={{ fontSize: 11, color: T.textSecond }}>
                  ${alert.currentPrice.toFixed(2)}
                  <span style={{ color: T.textTert }}> {"\u2014"} target was </span>
                  ${alert.alertPrice.toFixed(2)}
                </div>
              </div>
              <button onClick={(e) => { e.stopPropagation(); onDismiss(alert.id); }} style={{
                background: "none", border: "none", color: T.textTert,
                fontSize: 14, cursor: "pointer", padding: "0 2px",
              }}>{"\u00D7"}</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
