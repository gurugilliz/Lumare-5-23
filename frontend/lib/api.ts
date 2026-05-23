/**
 * Lumare API client — shared utilities for all frontend pages.
 * Centralizes the API base URL, fetch helpers, and WebSocket connection.
 */

export const API_BASE =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export const WS_BASE =
  process.env.NEXT_PUBLIC_WS_URL || "ws://localhost:8000";

// ─── Typed Fetch ──────────────────────────────────────────

// ─── Global API health observer ───────────────────────────
// Simple pub/sub so any component can surface a banner when the API is down.
type ApiHealthListener = (up: boolean) => void;
const _apiHealthListeners: Set<ApiHealthListener> = new Set();
let _apiUp = true;
let _consecutiveFailures = 0;
const DOWN_THRESHOLD = 2;   // mark DOWN after 2 consecutive failures

function _setApiUp(up: boolean) {
  if (_apiUp === up) return;
  _apiUp = up;
  _apiHealthListeners.forEach(fn => {
    try { fn(up); } catch { /* ignore listener errors */ }
  });
}

export function subscribeApiHealth(fn: ApiHealthListener): () => void {
  _apiHealthListeners.add(fn);
  // Fire current state immediately
  try { fn(_apiUp); } catch { /* ignore */ }
  return () => { _apiHealthListeners.delete(fn); };
}

export function getApiHealth(): boolean { return _apiUp; }


/**
 * apiFetch — thin wrapper with:
 *  - exponential backoff retry for transient failures (network errors + 5xx)
 *  - global health tracking (sets API down after 2 consecutive failures)
 *  - sensible timeout
 *
 * Returns null on failure (legacy behavior). For richer error handling,
 * use apiFetchDetailed below.
 */
export async function apiFetch<T>(
  path: string,
  options?: RequestInit & { retries?: number; timeoutMs?: number },
): Promise<T | null> {
  const result = await apiFetchDetailed<T>(path, options);
  return result.ok ? result.data : null;
}


export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error?: string;
}


export async function apiFetchDetailed<T>(
  path: string,
  options?: RequestInit & { retries?: number; timeoutMs?: number },
): Promise<ApiResult<T>> {
  const maxRetries = options?.retries ?? 2;
  const timeoutMs = options?.timeoutMs ?? 30_000;
  const isGet = !options?.method || options.method.toUpperCase() === "GET";
  // Only retry idempotent requests. POST/PUT/DELETE: single attempt.
  const attemptsAllowed = isGet ? maxRetries + 1 : 1;

  let lastError = "";
  for (let attempt = 0; attempt < attemptsAllowed; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${API_BASE}${path}`, {
        ...options,
        signal: ctrl.signal,
        headers: {
          "Content-Type": "application/json",
          ...options?.headers,
        },
      });
      clearTimeout(t);

      if (res.ok) {
        _consecutiveFailures = 0;
        _setApiUp(true);
        const data = (await res.json()) as T;
        return { ok: true, status: res.status, data };
      }

      // 4xx is a caller issue — don't retry
      if (res.status >= 400 && res.status < 500) {
        _consecutiveFailures = 0;
        _setApiUp(true);
        let errText = `HTTP ${res.status}`;
        try {
          const body = await res.json();
          if (body?.detail) errText = body.detail;
        } catch { /* ignore */ }
        return { ok: false, status: res.status, data: null, error: errText };
      }

      // 5xx — treat as transient, retry with backoff
      lastError = `HTTP ${res.status}`;
    } catch (e: any) {
      clearTimeout(t);
      lastError = e?.name === "AbortError"
        ? "timeout"
        : (e?.message || "network error");
    }

    // Exponential backoff between attempts: 300, 900, 2700ms
    if (attempt < attemptsAllowed - 1) {
      const delay = 300 * Math.pow(3, attempt);
      await new Promise(r => setTimeout(r, delay));
    }
  }

  _consecutiveFailures++;
  if (_consecutiveFailures >= DOWN_THRESHOLD) _setApiUp(false);
  return { ok: false, status: 0, data: null, error: lastError };
}

// ─── Format Helpers ───────────────────────────────────────

export function formatCurrency(val: number | null | undefined): string {
  if (val == null) return "--";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(val);
}

export function formatNumber(
  val: number | null | undefined,
  decimals = 2
): string {
  if (val == null) return "--";
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(val);
}

export function formatVolume(val: number | null | undefined): string {
  if (val == null) return "--";
  if (val >= 1_000_000_000) return `${(val / 1_000_000_000).toFixed(1)}B`;
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return val.toFixed(0);
}

export function formatPct(val: number | null | undefined, decimals = 2): string {
  if (val == null) return "--";
  const sign = val >= 0 ? "+" : "";
  return `${sign}${val.toFixed(decimals)}%`;
}

// ─── Types ────────────────────────────────────────────────

export interface PriceData {
  symbol: string;
  price: number;
  change_24h: number | null;
  volume_24h: number | null;
  high_24h: number | null;
  low_24h: number | null;
  bid?: number | null;
  ask?: number | null;
  asset_class?: string;
  // Depth #4 — per-price provenance. Present on every WS broadcast.
  source?: string;            // "kraken" | "coingecko" | "mock" | "polygon" | ...
  fetched_at?: string;        // ISO-8601 UTC; when the price was pulled
}

export interface PortfolioSummary {
  total_equity: number | null;
  cash: number | null;
  unrealized_pnl: number | null;
  realized_pnl: number | null;
  total_pnl: number | null;
  portfolio_heat: number | null;
  open_positions: number;
  drawdown_pct: number | null;
  peak_equity: number | null;
  positions: PositionData[];
  timestamp: string | null;
}

export interface PositionData {
  symbol: string;
  direction: string | null;
  entry_price: number | null;
  current_price: number | null;
  quantity: number | null;
  unrealized_pnl: number | null;
  stop_loss: number | null;
  take_profit: number | null;
}

export interface TradeRecord {
  trade_id: string | null;
  symbol: string;
  side: string | null;
  entry_time: string | null;
  exit_time: string | null;
  entry_price: number | null;
  exit_price: number | null;
  quantity: number | null;
  pnl: number | null;
  pnl_pct: number | null;
  r_multiple: number | null;
  fees: number | null;
  status: string | null;
  signal_score: number | null;
  regime: string | null;
}

export interface SignalScore {
  symbol: string;
  timestamp: string | null;
  composite_score: number;
  trend_score: number | null;
  momentum_score: number | null;
  structure_score: number | null;
  flow_score: number | null;
  macro_score: number | null;
  direction: string | null;
  regime: string | null;
}

export interface MacroIndicator {
  key: string;
  label: string;
  value: number | null;
  unit: string;
  category: string;
  source?: string;
}

export interface RiskMetric {
  name: string;
  value: number | null;
  unit: string;
  limit: number | null;
  status: string;
}

export interface StressTestResult {
  scenario: string;
  market_impact: string;
  portfolio_impact: number | null;
  portfolio_impact_pct: number | null;
  description: string;
  survives: boolean;
}

// Blake collab stubs
export async function setUserPreference(key: string, value: unknown): Promise<void> {
  try {
    localStorage.setItem(`lumare:pref:${key}`, JSON.stringify(value));
  } catch {}
}

export async function getUserPreference<T>(key: string, defaultValue: T): Promise<T> {
  try {
    const stored = localStorage.getItem(`lumare:pref:${key}`);
    return stored ? JSON.parse(stored) : defaultValue;
  } catch {
    return defaultValue;
  }
}

