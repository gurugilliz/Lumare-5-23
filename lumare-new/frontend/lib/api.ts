/**
 * Lumare API client — shared utilities for all frontend pages.
 * Centralizes the API base URL, fetch helpers, and WebSocket connection.
 */

// Use relative paths — Next.js rewrites proxy /api/* to Railway.
// Same-origin requests pass the Content Security Policy.
export const API_BASE = "";

// WebSocket must connect directly to Railway — Vercel serverless cannot
// upgrade HTTP connections to WebSocket. The CSP allows wss://*.railway.app.
const _RAILWAY_WS = "wss://lumare-project-production.up.railway.app";
export const WS_BASE =
  typeof window !== "undefined" && window.location.hostname !== "localhost"
    ? _RAILWAY_WS
    : "ws://localhost:8000";

// ─── Typed Fetch ──────────────────────────────────────────

/** Attach the session token (set by lib/auth.ts on login) to every request.
 *  State-changing backend endpoints now require it; reads ignore it. */
function authHeader(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const token = localStorage.getItem("lumare_token");
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// ─── API health tracking ──────────────────────────────────
// Every apiFetch reports success/failure here so the UI can show an honest
// "connection lost — data may be stale" banner instead of silently freezing
// on last-known values during a backend outage (CLAUDE.md #5; audit G8).

export interface ApiHealth {
  lastSuccess: number | null;   // epoch ms of last 2xx response
  lastFailure: number | null;   // epoch ms of last network/HTTP failure
  consecutiveFailures: number;
  online: boolean;              // false after 3+ consecutive failures
}

const _health: ApiHealth = {
  lastSuccess: null,
  lastFailure: null,
  consecutiveFailures: 0,
  online: true,
};

type HealthListener = (h: ApiHealth) => void;
const _healthListeners = new Set<HealthListener>();

function _reportHealth(ok: boolean) {
  const now = Date.now();
  if (ok) {
    _health.lastSuccess = now;
    _health.consecutiveFailures = 0;
    if (!_health.online) _health.online = true;
  } else {
    _health.lastFailure = now;
    _health.consecutiveFailures += 1;
    if (_health.consecutiveFailures >= 3) _health.online = false;
  }
  for (const cb of _healthListeners) cb({ ..._health });
}

export function getApiHealth(): ApiHealth {
  return { ..._health };
}

export function subscribeApiHealth(cb: HealthListener): () => void {
  _healthListeners.add(cb);
  return () => _healthListeners.delete(cb);
}

// ─── Typed error-aware fetch ──────────────────────────────
// apiFetch keeps its historical `T | null` contract (≈17 pages depend on
// it), but routes through apiFetchResult, which distinguishes a network
// failure from an HTTP error from a legitimately-empty body. New code
// should prefer apiFetchResult.

export interface ApiResult<T> {
  data: T | null;
  error: string | null;   // human-readable; null on success
  status: number | null;  // HTTP status; null on network failure
}

export async function apiFetchResult<T>(
  path: string,
  options?: RequestInit
): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...authHeader(),
        ...options?.headers,
      },
    });
    if (!res.ok) {
      _reportHealth(res.status < 500);  // 4xx = server reachable; 5xx = outage-ish
      let detail = `HTTP ${res.status}`;
      try {
        const body = await res.json();
        if (body?.detail) detail = String(body.detail);
      } catch { /* non-JSON error body */ }
      return { data: null, error: detail, status: res.status };
    }
    _reportHealth(true);
    return { data: (await res.json()) as T, error: null, status: res.status };
  } catch {
    _reportHealth(false);
    return { data: null, error: "Network error — backend unreachable", status: null };
  }
}

export async function apiFetch<T>(
  path: string,
  options?: RequestInit
): Promise<T | null> {
  const result = await apiFetchResult<T>(path, options);
  return result.data;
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

export interface ComponentScore {
  raw_score: number;
  weight: number;
  weighted_score: number;
  signals: string[];
  confidence: number;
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
  // Extended fields from ScoringResult
  total_score?: number;
  confidence?: number;
  trade_eligible?: boolean;
  eligibility_tier?: "NO_TRADE" | "STANDARD" | "ELEVATED";
  signals_active?: string[];
  explanation?: string;
  component_scores?: Record<string, ComponentScore>;
  // Trade levels (from risk engine + profile)
  entry_price?: number | null;
  stop_price?: number | null;
  target_price?: number | null;
  r_r_ratio?: number | null;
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

// ─── Orchestrator API ────────────────────────────────────

export async function orchestratorQuery(params: {
  query: string;
  user_id?: string;
  symbol?: string;
  symbols?: string[];
  context?: Record<string, unknown>;
  session_id?: string;
  category_hint?: string;
}) {
  return apiFetch<{
    request_id: string;
    routing: { category: string; confidence: number; adapters_used: string[]; slm_handled: boolean };
    policy: { allowed: boolean; reason: string | null; severity: string };
    blocks: Array<{ type: string; title: string | null; data: Record<string, unknown>; severity?: string; source?: string }>;
    latency_ms: number;
    timestamp: string;
  }>("/api/orchestrator/query", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

export async function getUserProfile(userId = "default") {
  return apiFetch<{
    user_id: string;
    preferences: Record<string, unknown>;
    signal_stats: { total_signals: number; wins: number; losses: number; win_rate: number };
    risk_tolerance: string;
    experience_level: string;
    favorite_symbols: string[];
  }>(`/api/orchestrator/memory/profile?user_id=${userId}`);
}

export async function setUserPreference(key: string, value: unknown, userId = "default") {
  return apiFetch("/api/orchestrator/memory/preferences", {
    method: "POST",
    body: JSON.stringify({ user_id: userId, key, value }),
  });
}

export async function getAuditLog(userId = "default", limit = 50) {
  return apiFetch<{ decisions: Array<Record<string, unknown>> }>(
    `/api/orchestrator/audit?user_id=${userId}&limit=${limit}`
  );
}
