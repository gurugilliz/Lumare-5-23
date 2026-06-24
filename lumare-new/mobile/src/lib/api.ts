/**
 * Lumare Mobile API client — mirrors the web lib/api.ts.
 * All requests hit the same Railway FastAPI backend.
 */

import * as SecureStore from "expo-secure-store";

const BASE = process.env.EXPO_PUBLIC_API_URL ??
  "https://lumare-project-production.up.railway.app";

// ─── Auth (token in SecureStore — hardware-backed, unlike web localStorage) ──
// State-changing backend endpoints (orders, bot control, alerts) require a
// Bearer token since the 2026-06-10 security hardening. Reads stay public.

const TOKEN_KEY = "lumare_token";
let _tokenCache: string | null = null;

export async function getToken(): Promise<string | null> {
  if (_tokenCache) return _tokenCache;
  try {
    _tokenCache = await SecureStore.getItemAsync(TOKEN_KEY);
  } catch {
    _tokenCache = null;
  }
  return _tokenCache;
}

export async function setToken(token: string | null): Promise<void> {
  _tokenCache = token;
  try {
    if (token) await SecureStore.setItemAsync(TOKEN_KEY, token);
    else await SecureStore.deleteItemAsync(TOKEN_KEY);
  } catch {
    /* SecureStore unavailable (e.g. web preview) — cache-only session */
  }
}

export async function login(
  email: string,
  password: string
): Promise<{ ok: boolean; error?: string; user?: { id: string; email: string; name: string } }> {
  try {
    const res = await fetch(`${BASE}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, error: body?.detail ?? `Login failed (${res.status})` };
    await setToken(body.token);
    return { ok: true, user: body.user };
  } catch {
    return { ok: false, error: "Network error — backend unreachable" };
  }
}

export async function logout(): Promise<void> {
  const token = await getToken();
  if (token) {
    try {
      await fetch(`${BASE}/api/auth/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch { /* best-effort */ }
  }
  await setToken(null);
}

export async function isLoggedIn(): Promise<boolean> {
  return (await getToken()) != null;
}

export async function apiFetch<T>(path: string, options?: RequestInit): Promise<T | null> {
  try {
    const token = await getToken();
    const res = await fetch(`${BASE}${path}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options?.headers,
      },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

// ─── Types (shared with web) ──────────────────────────────

export interface PriceData {
  symbol: string;
  price: number;
  change_24h: number | null;
  volume_24h: number | null;
  high_24h: number | null;
  low_24h: number | null;
}

export interface RegimeData {
  symbol: string;
  regime: string | null;
  trigger_reason: string | null;
  adx_value: number | null;
  atr_percentile?: number | null;
  timestamp: string | null;
}

export interface MacroIndicator {
  key: string;
  label: string;
  value: number | null;
  unit: string;
  category: string;
  source?: string;
}

export interface SignalScore {
  symbol: string;
  composite_score: number;
  direction: string | null;
  regime: string | null;
  trade_eligible: boolean;
  eligibility_tier: string;
  explanation: string | null;
  component_scores?: Record<string, {
    raw_score: number;
    weight: number;
    weighted_score: number;
    signals: string[];
    confidence: number;
  }>;
  entry_price?: number | null;
  stop_price?: number | null;
  target_price?: number | null;
  r_r_ratio?: number | null;
  signals_active?: string[];
}

export interface BotStream {
  symbol: string;
  strategy: string;
  timeframe: string;
  score: number;
  regime: string;
  last_eval: string | null;
  trade_eligible: boolean;
  status: string;
}

export interface NewsItem {
  id: string;
  headline: string;
  source: string;
  url: string;
  timestamp: string;
  tickers: string[];
  sentiment: "Bullish" | "Bearish" | "Neutral";
  sentimentScore: number;
  category: string;
  breaking: boolean;
}

export interface OptionContract {
  symbol: string;
  expiration: string;
  dte: number;
  strike: number;
  type: "call" | "put";
  moneyness: "ITM" | "ATM" | "OTM";
  moneyness_pct: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  iv: number;
  iv_rank: number;
  bid: number;
  ask: number;
  mid: number;
  volume: number;
  open_interest: number;
  score: number;
  breakeven: number;
  intrinsic_value: number;
  time_value: number;
  days_until_worthless: number | null;
  decay_curve: Array<{ dte: number; value: number; pct_remaining: number }>;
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
}

// ─── API helpers ─────────────────────────────────────────

export const api = {
  apiFetch,
  health:     () => apiFetch<{ status: string }>("/api/health"),
  prices:     (symbols: string[]) =>
    apiFetch<{ prices: PriceData[] }>(`/api/markets/prices?symbols=${symbols.join(",")}`),
  regime:     (symbol = "SPY") =>
    apiFetch<RegimeData>(`/api/scoring/regime?symbol=${symbol}`),
  score:      (symbol: string, direction = "long") =>
    apiFetch<{ signal: SignalScore | null; message: string | null }>(
      `/api/scoring/compute/${symbol}?direction=${direction}`
    ),
  macro:      () => apiFetch<{ indicators: MacroIndicator[] }>("/api/macro/snapshot"),
  botStreams:  () => apiFetch<{ streams: BotStream[] }>("/api/bot/streams"),
  portfolio:  () => apiFetch<PortfolioSummary>("/api/portfolio/summary"),
  news:       (symbols?: string[]) =>
    apiFetch<{ items: NewsItem[]; total: number }>(
      `/api/news${symbols ? `?symbols=${symbols.join(",")}` : ""}&limit=50`
    ),
  congressional: (days = 30) =>
    apiFetch<{ trades: unknown[] }>(`/api/alpha/congressional?days=${days}`),
  options:    (symbol: string, bullish = true) =>
    apiFetch(`/api/options/analyze/${symbol.toUpperCase()}?bullish=${bullish}`),
  tickerSearch: (q: string) =>
    apiFetch<{ results: Array<{ symbol: string; name: string; type: string }> }>(
      `/api/tickers/search?q=${q}&limit=10`
    ),
  alerts: {
    list:    () => apiFetch<{ alerts: unknown[] }>("/api/alerts"),
    create:  (body: unknown) => apiFetch("/api/alerts", { method: "POST", body: JSON.stringify(body) }),
    delete:  (id: string) => apiFetch(`/api/alerts/${id}`, { method: "DELETE" }),
  },
};

export function formatCurrency(v: number | null | undefined): string {
  if (v == null) return "--";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD",
    minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(v);
}

export function formatPct(v: number | null | undefined, d = 2): string {
  if (v == null) return "--";
  return `${v >= 0 ? "+" : ""}${v.toFixed(d)}%`;
}
