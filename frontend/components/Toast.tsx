/**
 * Toast — global feedback surface for user actions.
 *
 * Usage (any client component):
 *   import { useToast } from "@/components/Toast";
 *   const toast = useToast();
 *   toast.success("Order filled", "BUY 10 SPY @ $710.05");
 *   toast.error("Failed", err.message);
 *   toast.info("Scanning...", "13 tickers");
 *
 * Mount <ToastContainer /> once in app/layout.tsx (already done).
 */
"use client";

import { create } from "zustand";
import { useEffect } from "react";
import { CheckCircle2, XCircle, Info, AlertTriangle, X } from "lucide-react";

export type ToastSeverity = "success" | "error" | "warn" | "info";

interface Toast {
  id: number;
  severity: ToastSeverity;
  title: string;
  body?: string;
  timeout: number;
  createdAt: number;
}

interface ToastStore {
  toasts: Toast[];
  push: (t: Omit<Toast, "id" | "createdAt">) => number;
  dismiss: (id: number) => void;
}

let _toastId = 0;

const useToastStore = create<ToastStore>((set) => ({
  toasts: [],
  push: (t) => {
    const id = ++_toastId;
    set(s => ({ toasts: [...s.toasts, { ...t, id, createdAt: Date.now() }] }));
    return id;
  },
  dismiss: (id) =>
    set(s => ({ toasts: s.toasts.filter(x => x.id !== id) })),
}));

export function useToast() {
  const push = useToastStore(s => s.push);
  const dismiss = useToastStore(s => s.dismiss);
  return {
    success: (title: string, body?: string, timeoutMs = 4000) =>
      push({ severity: "success", title, body, timeout: timeoutMs }),
    error: (title: string, body?: string, timeoutMs = 6000) =>
      push({ severity: "error", title, body, timeout: timeoutMs }),
    warn: (title: string, body?: string, timeoutMs = 5000) =>
      push({ severity: "warn", title, body, timeout: timeoutMs }),
    info: (title: string, body?: string, timeoutMs = 3500) =>
      push({ severity: "info", title, body, timeout: timeoutMs }),
    dismiss,
  };
}

const SEVERITY_STYLES: Record<ToastSeverity, { color: string; icon: React.FC<any> }> = {
  success: { color: "#22c55e", icon: CheckCircle2 },
  error:   { color: "#e05252", icon: XCircle },
  warn:    { color: "#f59e0b", icon: AlertTriangle },
  info:    { color: "#8b5cf6", icon: Info },
};

function ToastItem({ toast }: { toast: Toast }) {
  const dismiss = useToastStore(s => s.dismiss);
  const { color, icon: Icon } = SEVERITY_STYLES[toast.severity];

  useEffect(() => {
    if (toast.timeout <= 0) return;
    const id = setTimeout(() => dismiss(toast.id), toast.timeout);
    return () => clearTimeout(id);
  }, [toast.id, toast.timeout, dismiss]);

  return (
    <div
      className="pointer-events-auto flex items-start gap-3 rounded-lg border backdrop-blur px-4 py-3 shadow-2xl animate-[slide-in_0.2s_ease-out]"
      style={{
        backgroundColor: "rgba(15, 15, 15, 0.95)",
        borderColor: `${color}66`,
        minWidth: "280px",
        maxWidth: "420px",
      }}
      role="status"
    >
      <Icon size={16} style={{ color }} className="flex-shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0">
        <p className="font-mono text-sm font-semibold text-white leading-tight">
          {toast.title}
        </p>
        {toast.body && (
          <p className="text-[11px] font-mono text-white/70 mt-0.5 leading-snug break-words">
            {toast.body}
          </p>
        )}
      </div>
      <button
        onClick={() => dismiss(toast.id)}
        className="flex-shrink-0 p-0.5 rounded hover:bg-white/[0.08] text-white/40 hover:text-white transition-colors"
        aria-label="Dismiss"
      >
        <X size={13} />
      </button>
    </div>
  );
}

export function ToastContainer() {
  const toasts = useToastStore(s => s.toasts);
  return (
    <>
      {/* Keyframe style kept here so it ships with the component */}
      <style jsx global>{`
        @keyframes slide-in {
          from { transform: translateX(10%); opacity: 0; }
          to { transform: translateX(0); opacity: 1; }
        }
      `}</style>
      <div
        className="fixed z-[200] pointer-events-none flex flex-col gap-2 top-4 right-4 left-4 sm:left-auto sm:max-w-md"
        aria-live="polite"
      >
        {toasts.map(t => <ToastItem key={t.id} toast={t} />)}
      </div>
    </>
  );
}
