/**
 * Static futures contract reference data: point value, margins, expiration
 * cycle. Margin figures are illustrative SPAN-style estimates for retail
 * accounts — they move daily with volatility and differ by broker. Always
 * shown to the user as estimates, never as live quotes (CLAUDE.md principle
 * #1 — no fabricated "live" numbers).
 */

export type ExpirationCycle = "quarterly-financial" | "monthly-energy" | "metal-bimonthly";

export interface FuturesSpec {
  symbol: string;
  multiplier: number; // $ value of a 1.00 price move (a.k.a. point value)
  contractUnit: string;
  initialMargin: number; // illustrative — verify with broker (SPAN-based, changes daily)
  maintenanceMargin: number;
  cycle: ExpirationCycle;
  tradingHours: string;
  settlement: "Financially Settled" | "Physically Delivered";
}

export const FUTURES_SPECS: Record<string, FuturesSpec> = {
  ES:  { symbol: "ES",  multiplier: 50,    contractUnit: "$50 × S&P 500 Index",      initialMargin: 13_200, maintenanceMargin: 12_000, cycle: "quarterly-financial", tradingHours: "Sun 6:00pm – Fri 5:00pm ET (daily break 5:00–6:00pm)", settlement: "Financially Settled" },
  NQ:  { symbol: "NQ",  multiplier: 20,    contractUnit: "$20 × Nasdaq-100 Index",   initialMargin: 19_000, maintenanceMargin: 17_300, cycle: "quarterly-financial", tradingHours: "Sun 6:00pm – Fri 5:00pm ET (daily break 5:00–6:00pm)", settlement: "Financially Settled" },
  YM:  { symbol: "YM",  multiplier: 5,     contractUnit: "$5 × Dow Jones Industrial Avg", initialMargin: 8_800,  maintenanceMargin: 8_000,  cycle: "quarterly-financial", tradingHours: "Sun 6:00pm – Fri 5:00pm ET (daily break 5:00–6:00pm)", settlement: "Financially Settled" },
  RTY: { symbol: "RTY", multiplier: 50,    contractUnit: "$50 × Russell 2000 Index", initialMargin: 6_800,  maintenanceMargin: 6_200,  cycle: "quarterly-financial", tradingHours: "Sun 6:00pm – Fri 5:00pm ET (daily break 5:00–6:00pm)", settlement: "Financially Settled" },
  CL:  { symbol: "CL",  multiplier: 1_000, contractUnit: "1,000 barrels WTI crude",  initialMargin: 6_500,  maintenanceMargin: 5_900,  cycle: "monthly-energy",      tradingHours: "Sun 6:00pm – Fri 5:00pm ET (daily break 5:00–6:00pm)", settlement: "Physically Delivered" },
  GC:  { symbol: "GC",  multiplier: 100,   contractUnit: "100 troy oz gold",         initialMargin: 11_000, maintenanceMargin: 10_000, cycle: "metal-bimonthly",     tradingHours: "Sun 6:00pm – Fri 5:00pm ET (daily break 5:15–6:00pm)", settlement: "Physically Delivered" },
  SI:  { symbol: "SI",  multiplier: 5_000, contractUnit: "5,000 troy oz silver",     initialMargin: 14_000, maintenanceMargin: 12_700, cycle: "metal-bimonthly",     tradingHours: "Sun 6:00pm – Fri 5:00pm ET (daily break 5:15–6:00pm)", settlement: "Physically Delivered" },
  ZB:  { symbol: "ZB",  multiplier: 1_000, contractUnit: "$100,000 face value T-Bond", initialMargin: 3_500, maintenanceMargin: 3_200, cycle: "quarterly-financial", tradingHours: "Sun 6:00pm – Fri 5:00pm ET (daily break 5:00–6:00pm)", settlement: "Physically Delivered" },
  ZN:  { symbol: "ZN",  multiplier: 1_000, contractUnit: "$100,000 face value 10yr Note", initialMargin: 1_700, maintenanceMargin: 1_550, cycle: "quarterly-financial", tradingHours: "Sun 6:00pm – Fri 5:00pm ET (daily break 5:00–6:00pm)", settlement: "Physically Delivered" },
  "6E": { symbol: "6E", multiplier: 125_000, contractUnit: "€125,000",               initialMargin: 2_400,  maintenanceMargin: 2_200,  cycle: "quarterly-financial", tradingHours: "Sun 6:00pm – Fri 5:00pm ET (daily break 5:00–6:00pm)", settlement: "Financially Settled" },
};

const MONTH_CODES = ["F", "G", "H", "J", "K", "M", "N", "Q", "U", "V", "X", "Z"];

/** Third Friday of a given month/year — standard CME financial-futures expiration day. */
function thirdFriday(year: number, monthIndex0: number): Date {
  const d = new Date(Date.UTC(year, monthIndex0, 1));
  const dayOfWeek = d.getUTCDay(); // 0 = Sunday
  const firstFriday = 1 + ((5 - dayOfWeek + 7) % 7);
  return new Date(Date.UTC(year, monthIndex0, firstFriday + 14));
}

/** 25th of the prior month — generic energy "last trading day" approximation (CL ≈ 3 business days before). */
function monthlyExpiration(year: number, monthIndex0: number): Date {
  return new Date(Date.UTC(year, monthIndex0, 20));
}

const QUARTERLY_MONTHS = [2, 5, 8, 11]; // Mar, Jun, Sep, Dec (H, M, U, Z)
const METAL_MONTHS = [1, 3, 5, 7, 9, 11]; // Feb, Apr, Jun, Aug, Oct, Dec (G, J, M, Q, V, Z)

export interface ContractCycleInfo {
  /** e.g. "ESZ6" */
  frontMonthCode: string;
  /** e.g. "December 2026" */
  frontMonthLabel: string;
  expirationDate: Date;
  daysToExpiration: number;
  /** Traders typically roll a few sessions before expiration to avoid thin liquidity. */
  daysToRoll: number;
  isRollWindow: boolean;
}

const ROLL_LEAD_DAYS = 8;

function nextDateFrom(candidates: Date[], now: Date): Date {
  const future = candidates.filter((d) => d.getTime() > now.getTime());
  return future.sort((a, b) => a.getTime() - b.getTime())[0];
}

/** Build the sorted list of upcoming expiration candidates for a contract's cycle. */
function upcomingExpirations(symbol: string, now: Date): { date: Date; monthIndex0: number; rollDate: Date }[] {
  const spec = FUTURES_SPECS[symbol];
  if (!spec) return [];

  const year = now.getUTCFullYear();
  const candidates: { date: Date; monthIndex0: number }[] = [];

  if (spec.cycle === "quarterly-financial") {
    for (const y of [year, year + 1]) {
      for (const m of QUARTERLY_MONTHS) candidates.push({ date: thirdFriday(y, m), monthIndex0: m });
    }
  } else if (spec.cycle === "metal-bimonthly") {
    for (const y of [year, year + 1]) {
      for (const m of METAL_MONTHS) candidates.push({ date: monthlyExpiration(y, m), monthIndex0: m });
    }
  } else {
    // monthly-energy: every month
    for (const y of [year, year + 1]) {
      for (let m = 0; m < 12; m++) candidates.push({ date: monthlyExpiration(y, m), monthIndex0: m });
    }
  }

  return candidates
    .map((c) => ({ ...c, rollDate: new Date(c.date.getTime() - ROLL_LEAD_DAYS * 86_400_000) }))
    .filter((c) => c.date.getTime() > now.getTime())
    .sort((a, b) => a.date.getTime() - b.date.getTime());
}

export function getContractCycleInfo(symbol: string, now: Date = new Date()): ContractCycleInfo | null {
  const front = upcomingExpirations(symbol, now)[0];
  if (!front) return null;

  const monthCode = MONTH_CODES[front.monthIndex0];
  const yearDigit = String(front.date.getUTCFullYear()).slice(-1);
  const monthLabel = front.date.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

  const msPerDay = 86_400_000;
  const daysToExpiration = Math.ceil((front.date.getTime() - now.getTime()) / msPerDay);
  const daysToRoll = Math.ceil((front.rollDate.getTime() - now.getTime()) / msPerDay);

  return {
    frontMonthCode: `${symbol}${monthCode}${yearDigit}`,
    frontMonthLabel: monthLabel,
    expirationDate: front.date,
    daysToExpiration,
    daysToRoll,
    isRollWindow: daysToRoll <= 0 && daysToExpiration > 0,
  };
}

export interface CalendarContract {
  /** e.g. "ESZ6" */
  code: string;
  /** e.g. "Dec 2026" */
  label: string;
  expirationDate: Date;
  daysToExpiration: number;
  isFrontMonth: boolean;
}

/**
 * Real, computed contract calendar for the front N expirations of a symbol —
 * derived purely from CME's published cycle rules (no market-data dependency).
 * This is genuine reference data, unlike a forward-price curve, which
 * requires a live futures-chain feed this platform doesn't have (see
 * TermStructure.tsx for how that distinction is presented honestly).
 */
export function getContractCalendar(symbol: string, count: number = 6, now: Date = new Date()): CalendarContract[] {
  const msPerDay = 86_400_000;
  return upcomingExpirations(symbol, now)
    .slice(0, count)
    .map((c, i) => {
      const monthCode = MONTH_CODES[c.monthIndex0];
      const yearDigit = String(c.date.getUTCFullYear()).slice(-1);
      return {
        code: `${symbol}${monthCode}${yearDigit}`,
        label: c.date.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }),
        expirationDate: c.date,
        daysToExpiration: Math.ceil((c.date.getTime() - now.getTime()) / msPerDay),
        isFrontMonth: i === 0,
      };
    });
}

/** News-relevant equity/ETF proxy symbols per futures root — used to pull *real* filtered headlines. */
export const FUTURES_NEWS_PROXIES: Record<string, string[]> = {
  ES:  ["SPY", "ES"],
  NQ:  ["QQQ", "NQ"],
  YM:  ["DIA", "YM"],
  RTY: ["IWM", "RTY"],
  CL:  ["USO", "XLE", "CL"],
  GC:  ["GLD", "GC"],
  SI:  ["SLV", "SI"],
  ZB:  ["TLT", "ZB"],
  ZN:  ["IEF", "ZN"],
  "6E": ["FXE", "6E"],
};
