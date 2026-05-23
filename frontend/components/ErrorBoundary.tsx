/**
 * ErrorBoundary — catches runtime errors in the React tree, shows a calm
 * fallback + "Retry" button instead of a blank page.
 *
 * React 18 requires class components for ErrorBoundary.
 */
"use client";

import React, { Component, ErrorInfo, ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
  /** Where in the tree this boundary sits — used in the fallback copy */
  label?: string;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // eslint-disable-next-line no-console
    console.error("[ErrorBoundary]", this.props.label ?? "root", error, info);
  }

  reset = () => {
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (!this.state.hasError) return this.props.children;

    if (this.props.fallback) return this.props.fallback;

    return (
      <div className="min-h-[300px] flex items-center justify-center p-8">
        <div className="max-w-md bg-bg-card rounded-xl border border-[#e05252]/30 px-6 py-5 space-y-3">
          <div className="flex items-center gap-2">
            <AlertTriangle size={16} className="text-[#e05252]" />
            <h3 className="font-heading text-sm font-bold text-white">
              Something crashed{this.props.label ? ` in ${this.props.label}` : ""}
            </h3>
          </div>
          <p className="text-xs text-white/60 font-mono leading-relaxed break-all">
            {this.state.error?.message ?? "Unknown error"}
          </p>
          <div className="flex gap-2">
            <button
              onClick={this.reset}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-mono bg-[#8b5cf6]/15 border border-[#8b5cf6]/40 text-[#8b5cf6] hover:bg-[#8b5cf6]/25 transition-colors"
            >
              <RefreshCw size={11} /> Retry
            </button>
            <button
              onClick={() => window.location.reload()}
              className="px-3 py-1.5 rounded text-xs font-mono bg-white/[0.06] border border-white/[0.1] text-white/70 hover:bg-white/[0.1] transition-colors"
            >
              Reload page
            </button>
          </div>
          <p className="text-[10px] text-white/30 font-mono leading-relaxed">
            The rest of the app is unaffected. Other tabs still work.
          </p>
        </div>
      </div>
    );
  }
}
