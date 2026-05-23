/**
 * Shared concentration calculation logic.
 * Used by both the full /concentration page and the dashboard widget.
 */

// ─── Design tokens ────────────────────────────────────────────────────────────
export const T = {
  bgPrimary:   "#080808",
  bgCard:      "#111111",
  bgElevated:  "#1a1a1a",
  bgDeep:      "var(--bg-card)",
  textPrimary: "#ffffff",
  textSecond:  "#888888",
  textTert:    "#555555",
  border:      "#1e1e1e",
  borderHover: "#2a2a2a",
  profit:      "#22c55e",
  loss:        "#e05252",
  accent:      "#3b82f6",
};

// ─── Sector palette ───────────────────────────────────────────────────────────
export const SEC: Record<string, string> = {
  "Technology":             "#3b82f6",
  "Communication":          "#8b5cf6",
  "Consumer Discretionary": "#f59e0b",
  "Consumer Staples":       "#22c55e",
  "Financials":             "#ec4899",
  "Industrials":            "#f97316",
  "Defense":                "#6b7280",
  "Energy":                 "#a855f7",
  "Healthcare":             "#14b8a6",
  "ETF":                    "#60a5fa",
  "Commodity":              "#d4d4d4",
  "Crypto":                 "#818cf8",
  "Custom":                 "#525252",
};

// ─── Interfaces ───────────────────────────────────────────────────────────────
export interface TickerInfo {
  color: string;
  theme: string;
  sector: string;
  beta: number;
}

export interface Category {
  id: string;
  label: string;
  tickers: string[];
}

export interface EntryData {
  shares: number;
  entry: number;
  stop: number;
  target: number;
  note: string;
}

export interface WatchlistItem {
  ticker: string;
  note: string;
  alert: number | null;
}

// ─── ETF look-through weights (stockanalysis.com Jan–Mar 2026) ────────────────
export const ETF_W: Record<string, Record<string, number>> = {
  VOO: { NVDA:7.83,AAPL:6.46,MSFT:5.39,AMZN:3.92,GOOGL:5.96,META:2.63,TSLA:2.04,MU:0.80,WMT:0.88,CRWD:0.35,LMT:0.40,AVGO:2.64,JPM:1.34,XOM:1.01 },
  QQQ: { NVDA:8.55,AAPL:7.63,MSFT:5.58,AMZN:4.58,GOOGL:5.10,META:3.71,TSLA:3.82,MU:0.60,CRWD:0.55,AVGO:2.80 },
};

export const MAG7 = ["NVDA","AAPL","MSFT","AMZN","GOOGL","META","TSLA"];

// ─── Ticker database ──────────────────────────────────────────────────────────
export const DB: Record<string, TickerInfo> = {
  NVDA: { color:"#60a5fa", theme:"AI infrastructure",      sector:"Technology",             beta:1.87 },
  AAPL: { color:"#86efac", theme:"Consumer hardware",       sector:"Technology",             beta:1.20 },
  MSFT: { color:"#4ade80", theme:"Cloud & AI",              sector:"Technology",             beta:0.90 },
  AMZN: { color:"#fbbf24", theme:"Cloud / e-commerce",      sector:"Consumer Discretionary", beta:1.15 },
  GOOGL:{ color:"#a78bfa", theme:"Search & AI",             sector:"Communication",          beta:1.06 },
  META: { color:"#f472b6", theme:"Social & VR",             sector:"Communication",          beta:1.28 },
  TSLA: { color:"#fb923c", theme:"EV / energy / autonomy",  sector:"Consumer Discretionary", beta:2.30 },
  VOO:  { color:"#93c5fd", theme:"S&P 500 ETF",             sector:"ETF",                    beta:1.00 },
  QQQ:  { color:"#6ee7b7", theme:"Nasdaq 100 ETF",          sector:"ETF",                    beta:1.10 },
  WMT:  { color:"#86efac", theme:"Consumer staples",        sector:"Consumer Staples",       beta:0.51 },
  CRWD: { color:"#818cf8", theme:"Cybersecurity",           sector:"Technology",             beta:1.35 },
  RKLB: { color:"#fdba74", theme:"Space launch",            sector:"Industrials",            beta:2.14 },
  LMT:  { color:"#9ca3af", theme:"Defense prime",           sector:"Defense",                beta:0.20 },
  KTOS: { color:"#d1d5db", theme:"Defense tech / drones",   sector:"Defense",                beta:1.15 },
  MU:   { color:"#34d399", theme:"Memory semiconductors",   sector:"Technology",             beta:1.61 },
  GLD:  { color:"#e5e7eb", theme:"Gold ETF hedge",          sector:"Commodity",              beta:0.10 },
  COIN: { color:"#818cf8", theme:"Crypto exchange",         sector:"Crypto",                 beta:3.71 },
  HOOD: { color:"#4ade80", theme:"Retail brokerage",        sector:"Financials",             beta:2.20 },
  PLTR: { color:"#c084fc", theme:"AI / data analytics",     sector:"Technology",             beta:2.80 },
  PANW: { color:"#7dd3fc", theme:"Cybersecurity",           sector:"Technology",             beta:1.25 },
  AVGO: { color:"#fca5a5", theme:"Semiconductors",          sector:"Technology",             beta:1.30 },
  AMD:  { color:"#f87171", theme:"Semiconductors",          sector:"Technology",             beta:1.68 },
  BKSY: { color:"#93c5fd", theme:"Satellite imagery",       sector:"Industrials",            beta:1.60 },
  PL:   { color:"#6ee7b7", theme:"Satellite data",          sector:"Industrials",            beta:1.50 },
  DOCN: { color:"#7dd3fc", theme:"SMB cloud",               sector:"Technology",             beta:1.40 },
  SMR:  { color:"#d8b4fe", theme:"Small modular reactor",   sector:"Energy",                 beta:2.50 },
  JPM:  { color:"#fcd34d", theme:"Investment banking",       sector:"Financials",             beta:1.10 },
  XOM:  { color:"#d1d5db", theme:"Oil & gas",               sector:"Energy",                 beta:0.80 },
  JNJ:  { color:"#f9a8d4", theme:"Pharma / medtech",        sector:"Healthcare",             beta:0.55 },
  UNH:  { color:"#6ee7b7", theme:"Health insurance",        sector:"Healthcare",             beta:0.78 },
};

// ─── Utility functions ────────────────────────────────────────────────────────
export const tColor  = (t: string) => DB[t]?.color  || "#525252";
export const tTheme  = (t: string) => DB[t]?.theme  || "Custom";
export const tSector = (t: string) => DB[t]?.sector || "Custom";
export const tBeta   = (t: string) => DB[t]?.beta   ?? 1.0;
export const genId   = () => Math.random().toString(36).slice(2, 8);

export const fmt$ = (n: number | null | undefined, compact = true) => {
  if (n == null || isNaN(n)) return "\u2014";
  const abs = Math.abs(n);
  if (compact && abs >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (compact && abs >= 1_000)     return `$${(n / 1_000).toFixed(1)}K`;
  return `$${Math.round(n).toLocaleString()}`;
};

export const fmtPct = (n: number | null | undefined, sign = true) =>
  n == null ? "\u2014" : `${sign && n >= 0 ? "+" : ""}${n.toFixed(2)}%`;

export const fmtBeta = (b: number | null | undefined) => b?.toFixed(2) ?? "\u2014";

// ─── Correlation (beta-estimated) ─────────────────────────────────────────────
export function approxCorr(tA: string, tB: string): number {
  if (tA === tB) return 1.0;
  const bA = tBeta(tA), bB = tBeta(tB);
  const sA = tSector(tA), sB = tSector(tB);
  const betaBase = 1 - Math.min(1, Math.abs(bA - bB) / 3);
  const secPrem  = sA === sB ? 0.25 : 0;
  const etfBonus = (sA === "ETF" || sB === "ETF") ? 0.15 : 0;
  const lowBeta  = Math.min(bA, bB) < 0.5 ? -0.3 : 0;
  return Math.min(0.99, Math.max(0.01, betaBase * 0.6 + secPrem + etfBonus + lowBeta));
}

export function corrColor(c: number): string {
  if (c >= 0.85) return T.loss;
  if (c >= 0.65) return "#f59e0b";
  if (c >= 0.40) return T.accent;
  return T.profit;
}

// ─── Shared style primitives ──────────────────────────────────────────────────
export const css = {
  card:     { background: T.bgCard,     border: `1px solid ${T.border}`, borderRadius: 12 },
  elevated: { background: T.bgElevated, border: `1px solid ${T.border}`, borderRadius: 10 },
  label:    { fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase" as const, color: T.textTert },
  mono:     { fontFamily: "var(--font-mono, 'Space Mono','DM Mono',monospace)" },
  heading:  { fontFamily: "var(--font-heading, 'Space Grotesk','DM Sans',sans-serif)" },
};

// ─── Default data ─────────────────────────────────────────────────────────────
export const DEFAULT_CATS: Category[] = [
  { id: "etf",     label: "ETF Anchors",    tickers: ["VOO", "QQQ"] },
  { id: "mag7",    label: "Mag 7 Direct",   tickers: ["NVDA", "MSFT", "META", "AMZN", "TSLA"] },
  { id: "defense", label: "Defense & Space", tickers: ["RKLB", "LMT", "KTOS"] },
  { id: "other",   label: "Other Core",     tickers: ["WMT", "CRWD", "MU", "GLD"] },
];

export const DEFAULT_POS: Record<string, number> = {
  VOO:18,QQQ:12,NVDA:10,MSFT:8,META:8,AMZN:6,TSLA:4,
  WMT:6,CRWD:6,RKLB:5,LMT:5,KTOS:5,MU:5,GLD:5,
};

export const DEFAULT_ENTRIES: Record<string, EntryData> = {
  VOO:  { shares:9,  entry:498, stop:440, target:610,  note:"Core S&P anchor. Add on QQQ confirmation." },
  QQQ:  { shares:11, entry:530, stop:460, target:660,  note:"Nasdaq 100 growth layer." },
  NVDA: { shares:30, entry:162, stop:128, target:235,  note:"AI infra supercycle. Hold through volatility." },
  MSFT: { shares:11, entry:348, stop:295, target:455,  note:"Azure AI growth. Near 55mo EMA support." },
  META: { shares:8,  entry:508, stop:440, target:690,  note:"23x PE \u2014 cheap for 30%+ earnings growth." },
  AMZN: { shares:15, entry:185, stop:150, target:240,  note:"AWS + ads flywheel." },
  TSLA: { shares:12, entry:220, stop:185, target:340,  note:"Robotaxi / energy optionality play." },
  WMT:  { shares:25, entry:118, stop:102, target:148,  note:"Defensive consumer. AI commerce pivot." },
  CRWD: { shares:8,  entry:348, stop:280, target:490,  note:"ARR growth story. Buy the dip." },
  RKLB: { shares:51, entry:58,  stop:43,  target:95,   note:"$1.85B backlog +73% YoY. Neutron wildcard." },
  LMT:  { shares:5,  entry:595, stop:530, target:720,  note:"Defense backlog. Patriot expansion." },
  KTOS: { shares:45, entry:65,  stop:47,  target:100,  note:"Drone / hypersonics. 20% rev growth '26." },
  MU:   { shares:33, entry:90,  stop:70,  target:135,  note:"17x trailing, 4x fwd. AI memory cycle." },
  GLD:  { shares:15, entry:262, stop:232, target:310,  note:"Macro hedge. Rates + geopolitical risk." },
};

export const DEFAULT_CAP = 98400;

export const DEFAULT_WATCHLIST: WatchlistItem[] = [
  { ticker: "PLTR", note: "Pullback to $78\u201385",  alert: 78  },
  { ticker: "HOOD", note: "Entry $62\u201366",         alert: 66  },
  { ticker: "COIN", note: "BTC holds $65k+",           alert: 158 },
  { ticker: "BKSY", note: "Alert above $30",           alert: 30  },
  { ticker: "DOCN", note: "Wait for $78\u201382 dip",  alert: 82  },
];

// ─── Fallback prices (used when backend is offline) ───────────────────────────
export const FALLBACK_PRICES: Record<string, number> = {
  VOO:519,QQQ:558,NVDA:175,MSFT:365,META:537,AMZN:196,TSLA:248,
  WMT:124,CRWD:372,RKLB:65,LMT:617,KTOS:72,MU:98,GLD:275,
  COIN:175,HOOD:70,PLTR:90,BKSY:23,DOCN:87,PL:25,SMR:22,
  AAPL:222,GOOGL:165,AMD:112,AVGO:195,JPM:235,XOM:108,
};

// ─── Pure calculation function ────────────────────────────────────────────────
export interface ConcentrationCalc {
  mag7: { ticker: string; direct: number; viaVOO: number; viaQQQ: number; total: number; dollars: number }[];
  totalMag7: number;
  totalAlloc: number;
  deployed: number;
  pnlRows: {
    ticker: string; pct: number; price: number; cost: number; mktVal: number;
    pnlDollar: number; pnlPct: number; shares: number; entry: number; stop: number; target: number;
  }[];
  totalPnL: number;
  sectors: { sector: string; pct: number; tickers: { ticker: string; pct: number }[] }[];
  portBeta: number;
  driftAlerts: { ticker: string; drift: number; direction: string }[];
  corrMatrix: number[][];
  matT: string[];
  alerts: { type: string; title: string; body: string }[];
}

export function calculateConcentration(
  positions: Record<string, number>,
  entries: Record<string, EntryData>,
  prices: Record<string, number>,
  allTickers: string[],
  coreCapital: number,
  driftPct: number
): ConcentrationCalc {
  const voo = positions.VOO || 0, qqq = positions.QQQ || 0;

  // Mag 7 look-through
  const mag7 = MAG7.map(ticker => {
    const direct = positions[ticker] || 0;
    const viaVOO = voo * (ETF_W.VOO[ticker] || 0) / 100;
    const viaQQQ = qqq * (ETF_W.QQQ[ticker] || 0) / 100;
    const total = direct + viaVOO + viaQQQ;
    return { ticker, direct, viaVOO, viaQQQ, total, dollars: Math.round(total / 100 * coreCapital) };
  }).sort((a, b) => b.total - a.total);
  const totalMag7 = mag7.reduce((s, x) => s + x.total, 0);

  const totalAlloc = allTickers.reduce((s, t) => s + (positions[t] || 0), 0);
  const deployed = Math.min(totalAlloc, 100);

  // P&L
  const pnlRows = allTickers.map(ticker => {
    const e = entries[ticker] || {} as EntryData;
    const pct = positions[ticker] || 0;
    const px = prices[ticker] || e.entry || 0;
    const cost = (e.shares || 0) * (e.entry || 0);
    const mktVal = (e.shares || 0) * px;
    const pnlDollar = mktVal - cost;
    const pnlPct = cost > 0 ? (pnlDollar / cost) * 100 : 0;
    return { ticker, pct, price: px, cost, mktVal, pnlDollar, pnlPct,
      shares: e.shares || 0, entry: e.entry || 0, stop: e.stop || 0, target: e.target || 0 };
  }).filter(r => r.shares > 0).sort((a, b) => b.pnlDollar - a.pnlDollar);
  const totalPnL = pnlRows.reduce((s, r) => s + r.pnlDollar, 0);

  // Sector
  const secMap: Record<string, { pct: number; tickers: { ticker: string; pct: number }[] }> = {};
  allTickers.forEach(t => {
    const pct = positions[t] || 0; if (!pct) return;
    const sec = tSector(t);
    if (!secMap[sec]) secMap[sec] = { pct: 0, tickers: [] };
    secMap[sec].pct += pct; secMap[sec].tickers.push({ ticker: t, pct });
  });
  const sectors = Object.entries(secMap).map(([sector, d]) => ({ sector, ...d })).sort((a, b) => b.pct - a.pct);

  // Portfolio beta
  const portBeta = totalAlloc > 0
    ? allTickers.reduce((s, t) => s + (positions[t] || 0) / 100 * tBeta(t) * (100 / Math.max(totalAlloc, 1)), 0)
    : 0;

  // Drift alerts
  const driftAlerts = allTickers.map(ticker => {
    const e = entries[ticker] || {} as EntryData;
    if (!e.entry || !e.shares) return null;
    const px = prices[ticker] || e.entry;
    const drift = Math.abs(((px - e.entry) / e.entry) * 100);
    return drift >= driftPct ? { ticker, drift, direction: px > e.entry ? "up" : "down" } : null;
  }).filter((d): d is { ticker: string; drift: number; direction: string } => d !== null);

  // Correlation matrix (first 10 tickers)
  const matT = allTickers.slice(0, 20);
  const corrMatrix = matT.map(a => matT.map(b => approxCorr(a, b)));

  // Alerts
  const alerts: { type: string; title: string; body: string }[] = [];
  const nvda = mag7.find(x => x.ticker === "NVDA")?.total || 0;
  const techPct = sectors.find(s => s.sector === "Technology")?.pct || 0;
  if (nvda > 18)        alerts.push({ type: "warning", title: `NVDA ${nvda.toFixed(1)}% \u2014 elevated`, body: "Direct + ETF look-through exceeds 18%. Consider trimming direct position." });
  if (totalMag7 > 60)   alerts.push({ type: "warning", title: `Mag 7 ${totalMag7.toFixed(1)}% \u2014 overconcentrated`, body: "Over 60% in 7 names. A sector rotation hits hard here. Target <55%." });
  else if (totalMag7 > 50) alerts.push({ type: "info", title: `Mag 7 ${totalMag7.toFixed(1)}% \u2014 approaching limit`, body: "Nearing concentration limits. Don\u2019t add more without trimming elsewhere." });
  if (techPct > 60)     alerts.push({ type: "warning", title: `Technology ${techPct.toFixed(1)}% \u2014 sector heavy`, body: "Single-sector concentration. Consider defense, commodity, or consumer staples as a hedge." });
  if (portBeta > 1.5)   alerts.push({ type: "info", title: `Portfolio beta ${portBeta.toFixed(2)} \u2014 high volatility`, body: `Your book moves ~${portBeta.toFixed(1)}\u00D7 the market. GLD, LMT, WMT reduce beta.` });
  if (totalAlloc > 100) alerts.push({ type: "warning", title: `Over-allocated ${totalAlloc}% \u2014 exceeds budget`, body: "Total position weights exceed 100%. Reduce to redeploy correctly." });
  driftAlerts.forEach(d => {
    alerts.push({ type: "info",
      title: `${d.ticker} drifted ${d.drift.toFixed(1)}% ${d.direction === "up" ? "\u2191" : "\u2193"} from entry`,
      body: `Price has moved ${d.direction === "up" ? "above" : "below"} your entry by ${d.drift.toFixed(1)}%. Review sizing.` });
  });
  if (alerts.length === 0) alerts.push({ type: "success", title: "Concentration looks healthy", body: `Mag 7 at ${totalMag7.toFixed(1)}%, beta ${portBeta.toFixed(2)}, sectors diversified.` });

  return { mag7, totalMag7, totalAlloc, deployed, pnlRows, totalPnL, sectors, portBeta, driftAlerts, corrMatrix, matT, alerts };
}
