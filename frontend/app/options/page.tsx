"use client";

import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import { Suspense } from "react";
import { usePriceStream } from "@/hooks/usePriceStream";
import { DB, tColor, tSector, FALLBACK_PRICES } from "@/lib/concentration";
import { useAppStore } from "@/store";
import { OptionsPicksBacktest } from "@/components/OptionsPicksBacktest";
import { OtmCallSuggestions } from "@/components/OtmCallSuggestions";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface OptionLeg {
  strike: number;
  bid: number;
  ask: number;
  volume: number;
  oi: number;
  iv: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
}

interface ChainData {
  calls: OptionLeg[];
  puts: OptionLeg[];
  strikes: number[];
}

interface SelectedLeg {
  strike: number;
  type: "call" | "put";
  side: "long" | "short";
  premium: number;
}

interface UnusualEntry {
  strike: number;
  type: "Call" | "Put";
  volume: number;
  oi: number;
  voiRatio: number;
  sentiment: "Bullish" | "Bearish" | "Neutral";
}

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const TICKERS = Object.keys(DB);
const R = 0.05; // risk-free rate

/* ------------------------------------------------------------------ */
/*  Black-Scholes math                                                 */
/* ------------------------------------------------------------------ */

function normalCdf(x: number): number {
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741,
        a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x) / Math.SQRT2;
  const t = 1.0 / (1.0 + p * ax);
  const y = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-ax * ax);
  return 0.5 * (1.0 + sign * y);
}

function normalPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

function bsPrice(S: number, K: number, T: number, r: number, sigma: number, isCall: boolean): number {
  if (T <= 0) return isCall ? Math.max(S - K, 0) : Math.max(K - S, 0);
  const sqrtT = Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r + (sigma * sigma) / 2) * T) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  if (isCall) return S * normalCdf(d1) - K * Math.exp(-r * T) * normalCdf(d2);
  return K * Math.exp(-r * T) * normalCdf(-d2) - S * normalCdf(-d1);
}

function bsDelta(S: number, K: number, T: number, sigma: number, isCall: boolean): number {
  if (T <= 0) return isCall ? (S > K ? 1 : 0) : (S < K ? -1 : 0);
  const d1 = (Math.log(S / K) + (R + (sigma * sigma) / 2) * T) / (sigma * Math.sqrt(T));
  return isCall ? normalCdf(d1) : normalCdf(d1) - 1;
}

function bsGamma(S: number, K: number, T: number, sigma: number): number {
  if (T <= 0) return 0;
  const d1 = (Math.log(S / K) + (R + (sigma * sigma) / 2) * T) / (sigma * Math.sqrt(T));
  return normalPdf(d1) / (S * sigma * Math.sqrt(T));
}

function bsTheta(S: number, K: number, T: number, sigma: number, isCall: boolean): number {
  if (T <= 0) return 0;
  const sqrtT = Math.sqrt(T);
  const d1 = (Math.log(S / K) + (R + (sigma * sigma) / 2) * T) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const term1 = -(S * normalPdf(d1) * sigma) / (2 * sqrtT);
  if (isCall) return (term1 - R * K * Math.exp(-R * T) * normalCdf(d2)) / 365;
  return (term1 + R * K * Math.exp(-R * T) * normalCdf(-d2)) / 365;
}

function bsVega(S: number, K: number, T: number, sigma: number): number {
  if (T <= 0) return 0;
  const d1 = (Math.log(S / K) + (R + (sigma * sigma) / 2) * T) / (sigma * Math.sqrt(T));
  return S * Math.sqrt(T) * normalPdf(d1) / 100;
}

/* ------------------------------------------------------------------ */
/*  Strike step                                                        */
/* ------------------------------------------------------------------ */

function strikeStepFor(price: number): number {
  if (price > 500) return 10;
  if (price > 200) return 5;
  if (price > 50) return 2.5;
  return 1;
}

/* ------------------------------------------------------------------ */
/*  Expirations                                                        */
/* ------------------------------------------------------------------ */

function generateExpirations(): { value: string; label: string; dte: number }[] {
  const now = new Date();
  const exps: { value: string; label: string; dte: number }[] = [];
  const dteTargets = [3, 10, 17, 24, 31, 45, 60, 90];
  for (const target of dteTargets) {
    const d = new Date(now.getTime() + target * 86_400_000);
    const dow = d.getDay();
    const diff = dow <= 5 ? 5 - dow : 0;
    d.setDate(d.getDate() + diff);
    const iso = d.toISOString().split("T")[0];
    const actualDte = Math.max(Math.ceil((d.getTime() - now.getTime()) / 86_400_000), 1);
    const label = `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} (${actualDte}d)`;
    exps.push({ value: iso, label, dte: actualDte });
  }
  return exps;
}

/* ------------------------------------------------------------------ */
/*  Seed-based pseudo-random for stable chain data                     */
/* ------------------------------------------------------------------ */

function seededRandom(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807 + 0) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

/* ------------------------------------------------------------------ */
/*  Chain generation                                                   */
/* ------------------------------------------------------------------ */

function generateChain(spot: number, step: number, dte: number, seed: number): ChainData {
  const rand = seededRandom(seed);
  const T = dte / 365;
  const atmStrike = Math.round(spot / step) * step;
  const strikes: number[] = [];
  for (let i = -15; i <= 15; i++) {
    strikes.push(parseFloat((atmStrike + i * step).toFixed(2)));
  }

  const calls: OptionLeg[] = [];
  const puts: OptionLeg[] = [];

  for (const K of strikes) {
    const moneyness = Math.abs(K - spot) / spot;
    // Volatility smile: OTM puts get higher IV
    const skew = K < spot ? 0.06 : -0.01;
    const baseIV = 0.30 + moneyness * 0.35 + skew;
    const iv = Math.max(0.10, baseIV + (rand() - 0.5) * 0.015);

    const callPrice = bsPrice(spot, K, T, R, iv, true);
    const putPrice = bsPrice(spot, K, T, R, iv, false);

    const spreadPct = 0.015 + moneyness * 0.06;
    const callMid = Math.max(callPrice, 0.01);
    const putMid = Math.max(putPrice, 0.01);

    const callBid = parseFloat(Math.max(callMid * (1 - spreadPct), 0.01).toFixed(2));
    const callAsk = parseFloat((callMid * (1 + spreadPct)).toFixed(2));
    const putBid = parseFloat(Math.max(putMid * (1 - spreadPct), 0.01).toFixed(2));
    const putAsk = parseFloat((putMid * (1 + spreadPct)).toFixed(2));

    // Volume & OI: ATM highest, tails lowest
    const proximity = Math.exp(-moneyness * 6);
    const callVol = Math.floor((300 + rand() * 9000) * proximity);
    const putVol = Math.floor((300 + rand() * 9000) * proximity);
    const callOI = Math.floor((2000 + rand() * 50000) * proximity);
    const putOI = Math.floor((2000 + rand() * 50000) * proximity);

    calls.push({
      strike: K,
      bid: callBid,
      ask: callAsk,
      volume: callVol,
      oi: callOI,
      iv: parseFloat((iv * 100).toFixed(1)),
      delta: parseFloat(bsDelta(spot, K, T, iv, true).toFixed(4)),
      gamma: parseFloat(bsGamma(spot, K, T, iv).toFixed(5)),
      theta: parseFloat(bsTheta(spot, K, T, iv, true).toFixed(3)),
      vega: parseFloat(Math.abs(bsVega(spot, K, T, iv)).toFixed(3)),
    });

    puts.push({
      strike: K,
      bid: putBid,
      ask: putAsk,
      volume: putVol,
      oi: putOI,
      iv: parseFloat((iv * 100).toFixed(1)),
      delta: parseFloat(bsDelta(spot, K, T, iv, false).toFixed(4)),
      gamma: parseFloat(bsGamma(spot, K, T, iv).toFixed(5)),
      theta: parseFloat(bsTheta(spot, K, T, iv, false).toFixed(3)),
      vega: parseFloat(Math.abs(bsVega(spot, K, T, iv)).toFixed(3)),
    });
  }

  return { calls, puts, strikes };
}

/* ------------------------------------------------------------------ */
/*  Max Pain calculation                                               */
/* ------------------------------------------------------------------ */

function calcMaxPain(chain: ChainData): number {
  let minPain = Infinity;
  let maxPainStrike = chain.strikes[Math.floor(chain.strikes.length / 2)];

  for (const testStrike of chain.strikes) {
    let totalPain = 0;
    for (let i = 0; i < chain.strikes.length; i++) {
      const K = chain.strikes[i];
      // Call pain: if testStrike > K, calls are ITM
      if (testStrike > K) {
        totalPain += (testStrike - K) * chain.calls[i].oi;
      }
      // Put pain: if testStrike < K, puts are ITM
      if (testStrike < K) {
        totalPain += (K - testStrike) * chain.puts[i].oi;
      }
    }
    if (totalPain < minPain) {
      minPain = totalPain;
      maxPainStrike = testStrike;
    }
  }
  return maxPainStrike;
}

/* ------------------------------------------------------------------ */
/*  Put/Call ratio                                                     */
/* ------------------------------------------------------------------ */

function calcPCRatio(chain: ChainData): number {
  const totalCallVol = chain.calls.reduce((s, c) => s + c.volume, 0);
  const totalPutVol = chain.puts.reduce((s, p) => s + p.volume, 0);
  return totalCallVol > 0 ? totalPutVol / totalCallVol : 1;
}

/* ------------------------------------------------------------------ */
/*  IV Rank (simulated)                                                */
/* ------------------------------------------------------------------ */

function calcIVRank(spot: number, chain: ChainData): { rank: number; current: number } {
  const atmIdx = Math.floor(chain.strikes.length / 2);
  const currentIV = chain.calls[atmIdx]?.iv ?? 30;
  // Simulate rank based on how current IV relates to a synthetic range
  const beta = DB[Object.keys(DB).find(t => FALLBACK_PRICES[t] && Math.abs(FALLBACK_PRICES[t] - spot) < spot * 0.05) ?? "NVDA"]?.beta ?? 1.0;
  const rank = Math.min(99, Math.max(1, Math.round(currentIV * 1.5 + beta * 10)));
  return { rank, current: currentIV };
}

/* ------------------------------------------------------------------ */
/*  Unusual activity detection                                         */
/* ------------------------------------------------------------------ */

function findUnusualActivity(chain: ChainData): UnusualEntry[] {
  const entries: UnusualEntry[] = [];

  for (let i = 0; i < chain.strikes.length; i++) {
    const call = chain.calls[i];
    const put = chain.puts[i];

    if (call.oi > 0 && call.volume > call.oi * 2) {
      const ratio = parseFloat((call.volume / call.oi).toFixed(1));
      entries.push({
        strike: call.strike,
        type: "Call",
        volume: call.volume,
        oi: call.oi,
        voiRatio: ratio,
        sentiment: ratio > 4 ? "Bullish" : ratio > 2.5 ? "Bullish" : "Neutral",
      });
    }

    if (put.oi > 0 && put.volume > put.oi * 2) {
      const ratio = parseFloat((put.volume / put.oi).toFixed(1));
      entries.push({
        strike: put.strike,
        type: "Put",
        volume: put.volume,
        oi: put.oi,
        voiRatio: ratio,
        sentiment: ratio > 4 ? "Bearish" : ratio > 2.5 ? "Bearish" : "Neutral",
      });
    }
  }

  return entries.sort((a, b) => b.volume - a.volume);
}

/* ------------------------------------------------------------------ */
/*  Strategy auto-detection                                            */
/* ------------------------------------------------------------------ */

function detectStrategy(legs: SelectedLeg[]): string {
  if (legs.length === 0) return "No Position";
  if (legs.length === 1) {
    const l = legs[0];
    return `Naked ${l.side === "long" ? "Long" : "Short"} ${l.type === "call" ? "Call" : "Put"}`;
  }
  if (legs.length === 2) {
    const [a, b] = legs;
    if (a.type === b.type) {
      if (a.type === "call") {
        return a.side !== b.side
          ? (a.strike < b.strike ? "Bull Call Spread" : "Bear Call Spread")
          : "Call Spread";
      }
      return a.side !== b.side
        ? (a.strike > b.strike ? "Bull Put Spread" : "Bear Put Spread")
        : "Put Spread";
    }
    if (a.strike === b.strike) return "Straddle";
    return "Strangle";
  }
  if (legs.length === 3) return "Custom 3-Leg";
  if (legs.length === 4) {
    const calls = legs.filter(l => l.type === "call");
    const puts = legs.filter(l => l.type === "put");
    if (calls.length === 2 && puts.length === 2) {
      const callStrikes = calls.map(c => c.strike).sort((a, b) => a - b);
      const putStrikes = puts.map(p => p.strike).sort((a, b) => a - b);
      if (callStrikes[0] === putStrikes[1]) return "Iron Butterfly";
      return "Iron Condor";
    }
    return "Custom 4-Leg";
  }
  return "Custom Strategy";
}

/* ------------------------------------------------------------------ */
/*  Payoff calculation                                                 */
/* ------------------------------------------------------------------ */

function computePayoff(legs: SelectedLeg[], priceAtExp: number): number {
  let pnl = 0;
  for (const leg of legs) {
    const intrinsic =
      leg.type === "call"
        ? Math.max(priceAtExp - leg.strike, 0)
        : Math.max(leg.strike - priceAtExp, 0);
    const mult = leg.side === "long" ? 1 : -1;
    pnl += mult * (intrinsic - leg.premium);
  }
  return pnl * 100;
}

/* ------------------------------------------------------------------ */
/*  Historical IV bars (simulated)                                     */
/* ------------------------------------------------------------------ */

function generateIVHistory(currentIV: number, seed: number): number[] {
  const rand = seededRandom(seed + 999);
  const bars: number[] = [];
  for (let i = 0; i < 20; i++) {
    bars.push(Math.max(10, currentIV + (rand() - 0.5) * 20));
  }
  return bars;
}

/* ------------------------------------------------------------------ */
/*  Formatting helpers                                                 */
/* ------------------------------------------------------------------ */

function fmtK(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return n.toLocaleString();
}

/* ------------------------------------------------------------------ */
/*  SVG Payoff Diagram                                                 */
/* ------------------------------------------------------------------ */

function PayoffDiagram({
  legs,
  spot,
  ivAdj,
  dteAdj,
  priceAdj,
}: {
  legs: SelectedLeg[];
  spot: number;
  ivAdj: number;
  dteAdj: number;
  priceAdj: number;
}) {
  const adjSpot = spot * (1 + priceAdj / 100);
  const range = adjSpot * 0.2;
  const minP = adjSpot - range;
  const maxP = adjSpot + range;
  const points = 50;
  const step = (maxP - minP) / points;

  const data = Array.from({ length: points + 1 }, (_, i) => {
    const price = minP + i * step;
    return { price, pnl: computePayoff(legs, price) };
  });

  const maxPnl = Math.max(...data.map(d => d.pnl), 1);
  const minPnl = Math.min(...data.map(d => d.pnl), -1);
  const pnlRange = maxPnl - minPnl || 1;

  const W = 500;
  const H = 200;
  const padX = 50;
  const padY = 20;
  const chartW = W - padX * 2;
  const chartH = H - padY * 2;

  const toX = (price: number) => padX + ((price - minP) / (maxP - minP)) * chartW;
  const toY = (pnl: number) => padY + ((maxPnl - pnl) / pnlRange) * chartH;

  const zeroY = toY(0);
  const pathPoints = data.map(d => `${toX(d.price).toFixed(1)},${toY(d.pnl).toFixed(1)}`).join(" ");

  // Green fill above zero, red below
  const profitPath = data.map(d => {
    const clampedPnl = Math.max(d.pnl, 0);
    return `${toX(d.price).toFixed(1)},${toY(clampedPnl).toFixed(1)}`;
  }).join(" ");

  const lossPath = data.map(d => {
    const clampedPnl = Math.min(d.pnl, 0);
    return `${toX(d.price).toFixed(1)},${toY(clampedPnl).toFixed(1)}`;
  }).join(" ");

  // Find breakevens
  const breakevens: number[] = [];
  for (let i = 1; i < data.length; i++) {
    if ((data[i - 1].pnl < 0 && data[i].pnl >= 0) || (data[i - 1].pnl >= 0 && data[i].pnl < 0)) {
      const ratio = Math.abs(data[i - 1].pnl) / (Math.abs(data[i - 1].pnl) + Math.abs(data[i].pnl));
      breakevens.push(data[i - 1].price + ratio * step);
    }
  }

  const actualMax = Math.max(...data.map(d => d.pnl));
  const actualMin = Math.min(...data.map(d => d.pnl));

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height: 200 }}>
      {/* Profit fill */}
      <polygon
        points={`${toX(minP).toFixed(1)},${zeroY.toFixed(1)} ${profitPath} ${toX(maxP).toFixed(1)},${zeroY.toFixed(1)}`}
        fill="#22c55e"
        fillOpacity={0.15}
      />
      {/* Loss fill */}
      <polygon
        points={`${toX(minP).toFixed(1)},${zeroY.toFixed(1)} ${lossPath} ${toX(maxP).toFixed(1)},${zeroY.toFixed(1)}`}
        fill="#e05252"
        fillOpacity={0.15}
      />
      {/* Zero line */}
      <line x1={padX} y1={zeroY} x2={W - padX} y2={zeroY} stroke="#333" strokeWidth={1} strokeDasharray="4,4" />
      {/* P&L curve */}
      <polyline points={pathPoints} fill="none" stroke="#8b5cf6" strokeWidth={2} />
      {/* Spot marker */}
      <line x1={toX(adjSpot)} y1={padY} x2={toX(adjSpot)} y2={H - padY} stroke="var(--text-tertiary)" strokeWidth={1} strokeDasharray="2,2" />
      <text x={toX(adjSpot)} y={padY - 4} fill="var(--text-secondary)" fontSize={9} textAnchor="middle" fontFamily="monospace">
        Spot
      </text>
      {/* Breakeven labels */}
      {breakevens.map((be, i) => (
        <g key={i}>
          <circle cx={toX(be)} cy={zeroY} r={3} fill="#8b5cf6" />
          <text x={toX(be)} y={zeroY - 8} fill="#8b5cf6" fontSize={8} textAnchor="middle" fontFamily="monospace">
            BE ${be.toFixed(0)}
          </text>
        </g>
      ))}
      {/* Max profit label */}
      <text x={W - padX} y={padY + 12} fill="#22c55e" fontSize={9} textAnchor="end" fontFamily="monospace">
        Max +${actualMax.toFixed(0)}
      </text>
      {/* Max loss label */}
      <text x={W - padX} y={H - padY - 4} fill="#e05252" fontSize={9} textAnchor="end" fontFamily="monospace">
        Max {actualMin < -99999 ? "Unlimited" : `-$${Math.abs(actualMin).toFixed(0)}`}
      </text>
      {/* X-axis labels */}
      <text x={padX} y={H - 4} fill="var(--text-tertiary)" fontSize={8} fontFamily="monospace">${minP.toFixed(0)}</text>
      <text x={W - padX} y={H - 4} fill="var(--text-tertiary)" fontSize={8} textAnchor="end" fontFamily="monospace">${maxP.toFixed(0)}</text>
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/*  Main Component                                                     */
/* ------------------------------------------------------------------ */

function OptionsLabInner() {
  const { priceMap, connected } = usePriceStream();
  const openAnalyze = useAppStore((s) => s.openAnalyze);

  const [symbol, setSymbol] = useState("NVDA");
  const [symbolOpen, setSymbolOpen] = useState(false);
  const [expOpen, setExpOpen] = useState(false);
  const [showGreeks, setShowGreeks] = useState(true);
  const [selectedLegs, setSelectedLegs] = useState<SelectedLeg[]>([]);

  // What-if sliders
  const [ivAdj, setIvAdj] = useState(0);      // -50 to +50 (% change)
  const [dteAdj, setDteAdj] = useState(0);     // -30 to +30 days
  const [priceAdj, setPriceAdj] = useState(0); // -20 to +20 (%)

  const EXPIRATIONS = useMemo(() => generateExpirations(), []);
  const [selectedExp, setSelectedExp] = useState(EXPIRATIONS[2]?.value ?? "");

  const expConfig = EXPIRATIONS.find(e => e.value === selectedExp) ?? EXPIRATIONS[2];
  const dte = useMemo(() => {
    const exp = new Date(selectedExp + "T16:00:00");
    return Math.max(Math.ceil((exp.getTime() - Date.now()) / 86_400_000), 1);
  }, [selectedExp]);

  // Live spot price
  const spot = useMemo(() => {
    const live = priceMap.get(symbol);
    if (live && live.price > 0) return live.price;
    return FALLBACK_PRICES[symbol] ?? 100;
  }, [priceMap, symbol]);

  const change24h = useMemo(() => {
    return priceMap.get(symbol)?.change_24h ?? 0;
  }, [priceMap, symbol]);

  const step = strikeStepFor(spot);
  const atmStrike = Math.round(spot / step) * step;

  // Stable seed based on symbol + expiration (changes only when these change)
  const seed = useMemo(() => {
    let h = 0;
    const s = symbol + selectedExp;
    for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    return Math.abs(h);
  }, [symbol, selectedExp]);

  const chain = useMemo(() => generateChain(spot, step, dte, seed), [spot, step, dte, seed]);
  const maxPain = useMemo(() => calcMaxPain(chain), [chain]);
  const pcRatio = useMemo(() => calcPCRatio(chain), [chain]);
  const ivInfo = useMemo(() => calcIVRank(spot, chain), [spot, chain]);
  const unusual = useMemo(() => findUnusualActivity(chain), [chain]);
  const ivHistory = useMemo(() => generateIVHistory(ivInfo.current, seed), [ivInfo.current, seed]);

  const strategyName = useMemo(() => detectStrategy(selectedLegs), [selectedLegs]);

  // Combined greeks for strategy
  const combinedGreeks = useMemo(() => {
    let delta = 0, gamma = 0, theta = 0, vega = 0;
    for (const leg of selectedLegs) {
      const idx = chain.strikes.indexOf(leg.strike);
      if (idx === -1) continue;
      const opt = leg.type === "call" ? chain.calls[idx] : chain.puts[idx];
      const mult = leg.side === "long" ? 1 : -1;
      delta += mult * opt.delta * 100;
      gamma += mult * opt.gamma * 100;
      theta += mult * opt.theta * 100;
      vega += mult * opt.vega * 100;
    }
    return { delta: parseFloat(delta.toFixed(1)), gamma: parseFloat(gamma.toFixed(2)), theta: parseFloat(theta.toFixed(1)), vega: parseFloat(vega.toFixed(1)) };
  }, [selectedLegs, chain]);

  // Click strike to add/remove leg
  const handleStrikeClick = useCallback((strike: number, type: "call" | "put") => {
    setSelectedLegs(prev => {
      const exists = prev.findIndex(l => l.strike === strike && l.type === type);
      if (exists >= 0) {
        return prev.filter((_, i) => i !== exists);
      }
      if (prev.length >= 4) return prev; // max 4 legs
      const idx = chain.strikes.indexOf(strike);
      if (idx === -1) return prev;
      const opt = type === "call" ? chain.calls[idx] : chain.puts[idx];
      const premium = (opt.bid + opt.ask) / 2;
      // Auto-determine side: first leg is long, alternating
      const side: "long" | "short" = prev.length % 2 === 0 ? "long" : "short";
      return [...prev, { strike, type, side, premium }];
    });
  }, [chain]);

  const toggleLegSide = useCallback((idx: number) => {
    setSelectedLegs(prev => prev.map((l, i) => i === idx ? { ...l, side: l.side === "long" ? "short" : "long" } : l));
  }, []);

  const removeLeg = useCallback((idx: number) => {
    setSelectedLegs(prev => prev.filter((_, i) => i !== idx));
  }, []);

  // Volume heatmap: max volume across chain for color scaling
  const maxVol = useMemo(() => {
    return Math.max(...chain.calls.map(c => c.volume), ...chain.puts.map(p => p.volume), 1);
  }, [chain]);

  const volBrightness = (vol: number) => {
    const ratio = vol / maxVol;
    if (ratio > 0.7) return "text-white";
    if (ratio > 0.4) return "text-[#ccc]";
    return "text-[#777]";
  };

  // IV percentile text
  const ivPercentile = useMemo(() => {
    const sorted = [...ivHistory].sort((a, b) => a - b);
    const below = sorted.filter(v => v < ivInfo.current).length;
    return Math.round((below / sorted.length) * 100);
  }, [ivHistory, ivInfo.current]);

  const tickerColor = tColor(symbol);

  return (
    <div className="min-h-screen bg-bg-primary">
      {/* Click-away layer */}
      {(symbolOpen || expOpen) && (
        <div className="fixed inset-0 z-40" onClick={() => { setSymbolOpen(false); setExpOpen(false); }} />
      )}

      {/* ================================================================ */}
      {/*  HEADER                                                          */}
      {/* ================================================================ */}
      <div className="border-b border-border bg-bg-card">
        <div className="max-w-[1800px] mx-auto px-5 py-5">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl font-heading font-bold text-white">Options Lab</h1>
              <p className="text-sm text-text-secondary mt-0.5">Analyze the chain, find the edge</p>
            </div>

            <div className="flex items-center gap-3">
              {/* Symbol selector */}
              <div className="relative">
                <button
                  onClick={() => { setSymbolOpen(!symbolOpen); setExpOpen(false); }}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-bg-card border border-[#222] text-sm text-white hover:border-[#444] transition-colors"
                >
                  <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: tickerColor }} />
                  <span className="font-heading font-bold">{symbol}</span>
                  <span className="font-mono text-[#aaa]">${spot.toFixed(2)}</span>
                  <span className={`text-xs font-mono ${change24h >= 0 ? "text-[#22c55e]" : "text-[#e05252]"}`}>
                    {change24h >= 0 ? "+" : ""}{change24h.toFixed(2)}%
                  </span>
                  <svg className="w-3.5 h-3.5 text-text-tertiary" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                </button>
                {symbolOpen && (
                  <div className="absolute top-full mt-1 right-0 bg-bg-card border border-[#222] rounded-xl shadow-2xl z-50 min-w-[280px] max-h-[400px] overflow-y-auto">
                    {TICKERS.map(t => {
                      const info = DB[t];
                      const lp = priceMap.get(t);
                      const p = lp?.price ?? FALLBACK_PRICES[t] ?? 0;
                      const c = lp?.change_24h ?? 0;
                      return (
                        <button
                          key={t}
                          onClick={() => { setSymbol(t); setSymbolOpen(false); setSelectedLegs([]); }}
                          className={`w-full text-left px-4 py-2.5 text-sm hover:bg-bg-elevated transition-colors flex items-center justify-between ${t === symbol ? "bg-bg-elevated" : ""}`}
                        >
                          <div className="flex items-center gap-2">
                            <div className="w-2 h-2 rounded-full" style={{ backgroundColor: info?.color ?? "#525252" }} />
                            <span className="font-heading text-white">{t}</span>
                            <span className="text-[10px] text-text-tertiary">{info?.sector}</span>
                          </div>
                          {p > 0 && (
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-text-secondary text-xs">${p.toFixed(2)}</span>
                              <span className={`font-mono text-[10px] ${c >= 0 ? "text-[#22c55e]" : "text-[#e05252]"}`}>
                                {c >= 0 ? "+" : ""}{c.toFixed(1)}%
                              </span>
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Expiration selector */}
              <div className="relative">
                <button
                  onClick={() => { setExpOpen(!expOpen); setSymbolOpen(false); }}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-bg-card border border-[#222] text-sm text-white hover:border-[#444] transition-colors"
                >
                  <span>{expConfig?.label ?? ""}</span>
                  <svg className="w-3.5 h-3.5 text-text-tertiary" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                </button>
                {expOpen && (
                  <div className="absolute top-full mt-1 right-0 bg-bg-card border border-[#222] rounded-xl shadow-2xl z-50 min-w-[200px]">
                    {EXPIRATIONS.map(e => (
                      <button
                        key={e.value}
                        onClick={() => { setSelectedExp(e.value); setExpOpen(false); setSelectedLegs([]); }}
                        className={`w-full text-left px-4 py-2.5 text-sm hover:bg-bg-elevated transition-colors ${e.value === selectedExp ? "text-white" : "text-text-secondary"}`}
                      >
                        {e.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Greeks toggle */}
              <button
                onClick={() => setShowGreeks(!showGreeks)}
                className={`px-3 py-2.5 rounded-xl border text-xs font-mono transition-colors ${showGreeks ? "bg-bg-elevated border-[#8b5cf6] text-[#8b5cf6]" : "border-[#222] text-text-tertiary hover:text-text-secondary"}`}
              >
                Greeks
              </button>

              {/* Connection dot */}
              <div className="flex items-center gap-1.5">
                <div className={`w-2 h-2 rounded-full ${connected ? "bg-[#22c55e]" : "bg-[#e05252]"}`} />
                <span className="text-[10px] text-text-tertiary">{connected ? "LIVE" : "OFFLINE"}</span>
              </div>
            </div>
          </div>

          {/* Info bar */}
          <div className="flex items-center gap-4 mt-3 text-[11px] text-text-tertiary">
            <span>{DB[symbol]?.theme ?? symbol}</span>
            <span>{tSector(symbol)}</span>
            <span>Beta {DB[symbol]?.beta?.toFixed(2) ?? "N/A"}</span>
            <span>ATM ${atmStrike.toFixed(2)}</span>
            <span>{dte} DTE</span>
          </div>
        </div>
      </div>

      <div className="max-w-[1800px] mx-auto px-5 py-6 space-y-6">

        {/* ================================================================ */}
        {/*  BEST OTM CALLS — real-data ranked suggestions                   */}
        {/* ================================================================ */}
        <OtmCallSuggestions />

        {/* ================================================================ */}
        {/*  CHAIN OVERVIEW CARDS                                            */}
        {/* ================================================================ */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Put/Call Ratio */}
          <div className="bg-bg-card rounded-xl p-5 border border-border">
            <div className="text-[10px] uppercase tracking-wider text-text-tertiary mb-2">Put/Call Ratio</div>
            <div className="flex items-end gap-3">
              <span className={`text-3xl font-mono font-bold ${pcRatio > 1 ? "text-[#e05252]" : pcRatio < 0.7 ? "text-[#22c55e]" : "text-white"}`}>
                {pcRatio.toFixed(2)}
              </span>
              <span className="text-xs text-text-tertiary mb-1">
                {pcRatio > 1.2 ? "Bearish skew" : pcRatio < 0.7 ? "Bullish skew" : "Neutral"}
              </span>
            </div>
            <div className="mt-3 flex gap-2">
              <div className="flex-1 h-1.5 rounded-full bg-bg-elevated overflow-hidden">
                <div className="h-full bg-[#22c55e] rounded-full" style={{ width: `${Math.min(100 / (1 + pcRatio), 100)}%` }} />
              </div>
              <div className="flex-1 h-1.5 rounded-full bg-bg-elevated overflow-hidden">
                <div className="h-full bg-[#e05252] rounded-full" style={{ width: `${Math.min((pcRatio * 100) / (1 + pcRatio), 100)}%` }} />
              </div>
            </div>
            <div className="flex justify-between text-[10px] text-text-tertiary mt-1">
              <span>Calls</span>
              <span>Puts</span>
            </div>
          </div>

          {/* Max Pain */}
          <div className="bg-bg-card rounded-xl p-5 border border-border">
            <div className="text-[10px] uppercase tracking-wider text-text-tertiary mb-2">Max Pain</div>
            <div className="flex items-end gap-3">
              <span className="text-3xl font-mono font-bold text-[#8b5cf6]">${maxPain.toFixed(2)}</span>
              <span className={`text-xs mb-1 ${spot > maxPain ? "text-[#e05252]" : "text-[#22c55e]"}`}>
                {spot > maxPain ? `$${(spot - maxPain).toFixed(2)} above` : `$${(maxPain - spot).toFixed(2)} below`}
              </span>
            </div>
            <div className="mt-3 h-1.5 rounded-full bg-bg-elevated relative">
              <div
                className="absolute top-0 h-full w-1 bg-[#8b5cf6] rounded-full"
                style={{ left: `${Math.min(Math.max(((maxPain - chain.strikes[0]) / (chain.strikes[chain.strikes.length - 1] - chain.strikes[0])) * 100, 0), 100)}%` }}
              />
              <div
                className="absolute top-0 h-full w-1 bg-white rounded-full"
                style={{ left: `${Math.min(Math.max(((spot - chain.strikes[0]) / (chain.strikes[chain.strikes.length - 1] - chain.strikes[0])) * 100, 0), 100)}%` }}
              />
            </div>
            <div className="flex justify-between text-[10px] text-text-tertiary mt-1">
              <span>${chain.strikes[0]?.toFixed(0)}</span>
              <span>${chain.strikes[chain.strikes.length - 1]?.toFixed(0)}</span>
            </div>
          </div>

          {/* IV Rank */}
          <div className="bg-bg-card rounded-xl p-5 border border-border">
            <div className="text-[10px] uppercase tracking-wider text-text-tertiary mb-2">IV Rank</div>
            <div className="flex items-end gap-3">
              <span className={`text-3xl font-mono font-bold ${ivInfo.rank > 70 ? "text-[#e05252]" : ivInfo.rank > 40 ? "text-[#f59e0b]" : "text-[#22c55e]"}`}>
                {ivInfo.rank}
              </span>
              <span className="text-xs text-text-tertiary mb-1">ATM IV: {ivInfo.current.toFixed(1)}%</span>
            </div>
            <div className="mt-3 h-1.5 rounded-full bg-bg-elevated overflow-hidden">
              <div
                className={`h-full rounded-full ${ivInfo.rank > 70 ? "bg-[#e05252]" : ivInfo.rank > 40 ? "bg-[#f59e0b]" : "bg-[#22c55e]"}`}
                style={{ width: `${ivInfo.rank}%` }}
              />
            </div>
            <div className="flex justify-between text-[10px] text-text-tertiary mt-1">
              <span>Low</span>
              <span>High</span>
            </div>
          </div>
        </div>

        {/* ================================================================ */}
        {/*  OPTIONS CHAIN TABLE                                             */}
        {/* ================================================================ */}
        <div className="bg-bg-card rounded-xl border border-border overflow-hidden">
          <div className="px-5 py-4 border-b border-border flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span className="text-sm font-heading font-bold text-white">Options Chain</span>
              <span className="text-[11px] text-text-tertiary">{symbol} &middot; {expConfig?.label} &middot; {dte} DTE</span>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-[10px] text-text-tertiary">Click strike to add to strategy</span>
              <span className="text-xs font-mono text-text-tertiary">Spot: ${spot.toFixed(2)}</span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-[11px] font-mono">
              <thead>
                <tr className="border-b border-border text-text-tertiary">
                  {/* Calls header */}
                  {showGreeks && <th className="px-2 py-2 text-right font-normal">Vega</th>}
                  {showGreeks && <th className="px-2 py-2 text-right font-normal">Theta</th>}
                  {showGreeks && <th className="px-2 py-2 text-right font-normal">Gamma</th>}
                  {showGreeks && <th className="px-2 py-2 text-right font-normal">Delta</th>}
                  <th className="px-2 py-2 text-right font-normal">IV</th>
                  <th className="px-2 py-2 text-right font-normal">OI</th>
                  <th className="px-2 py-2 text-right font-normal">Vol</th>
                  <th className="px-2 py-2 text-right font-normal">Ask</th>
                  <th className="px-2 py-2 text-right font-normal">Bid</th>
                  {/* Strike center */}
                  <th className="px-4 py-2 text-center font-heading font-bold text-white bg-bg-card">Strike</th>
                  {/* Puts header */}
                  <th className="px-2 py-2 text-right font-normal">Bid</th>
                  <th className="px-2 py-2 text-right font-normal">Ask</th>
                  <th className="px-2 py-2 text-right font-normal">Vol</th>
                  <th className="px-2 py-2 text-right font-normal">OI</th>
                  <th className="px-2 py-2 text-right font-normal">IV</th>
                  {showGreeks && <th className="px-2 py-2 text-right font-normal">Delta</th>}
                  {showGreeks && <th className="px-2 py-2 text-right font-normal">Gamma</th>}
                  {showGreeks && <th className="px-2 py-2 text-right font-normal">Theta</th>}
                  {showGreeks && <th className="px-2 py-2 text-right font-normal">Vega</th>}
                </tr>
                <tr className="border-b border-border">
                  <td colSpan={showGreeks ? 9 : 5} className="py-0.5 text-center text-[9px] text-[#22c55e] bg-[#22c55e]/5">CALLS</td>
                  <td className="bg-bg-card" />
                  <td colSpan={showGreeks ? 9 : 5} className="py-0.5 text-center text-[9px] text-[#e05252] bg-[#e05252]/5">PUTS</td>
                </tr>
              </thead>
              <tbody>
                {chain.strikes.map((strike, idx) => {
                  const call = chain.calls[idx];
                  const put = chain.puts[idx];
                  const isAtm = strike === atmStrike;
                  const callItm = strike < spot;
                  const putItm = strike > spot;
                  const isCallSelected = selectedLegs.some(l => l.strike === strike && l.type === "call");
                  const isPutSelected = selectedLegs.some(l => l.strike === strike && l.type === "put");

                  // Current price marker
                  const isNearSpot = Math.abs(strike - spot) < step * 0.5 && strike <= spot;
                  const nextStrike = chain.strikes[idx + 1];
                  const spotBetween = nextStrike && spot > strike && spot < nextStrike;

                  return (
                    <tr
                      key={strike}
                      className={`border-b border-[#111] hover:bg-[#161616] transition-colors ${isAtm ? "bg-[#151515]" : ""}`}
                    >
                      {/* CALL side */}
                      {showGreeks && <td className={`px-2 py-1.5 text-right text-[#666] ${callItm ? "bg-[#22c55e]/[0.03]" : ""} ${isCallSelected ? "bg-[#8b5cf6]/10" : ""}`}>{call.vega.toFixed(2)}</td>}
                      {showGreeks && <td className={`px-2 py-1.5 text-right text-[#e05252] ${callItm ? "bg-[#22c55e]/[0.03]" : ""} ${isCallSelected ? "bg-[#8b5cf6]/10" : ""}`}>{call.theta.toFixed(2)}</td>}
                      {showGreeks && <td className={`px-2 py-1.5 text-right text-[#666] ${callItm ? "bg-[#22c55e]/[0.03]" : ""} ${isCallSelected ? "bg-[#8b5cf6]/10" : ""}`}>{call.gamma.toFixed(4)}</td>}
                      {showGreeks && <td className={`px-2 py-1.5 text-right text-[#aaa] ${callItm ? "bg-[#22c55e]/[0.03]" : ""} ${isCallSelected ? "bg-[#8b5cf6]/10" : ""}`}>{call.delta.toFixed(3)}</td>}
                      <td className={`px-2 py-1.5 text-right text-text-secondary ${callItm ? "bg-[#22c55e]/[0.03]" : ""} ${isCallSelected ? "bg-[#8b5cf6]/10" : ""}`}>{call.iv.toFixed(1)}%</td>
                      <td className={`px-2 py-1.5 text-right text-[#666] ${callItm ? "bg-[#22c55e]/[0.03]" : ""} ${isCallSelected ? "bg-[#8b5cf6]/10" : ""}`}>{fmtK(call.oi)}</td>
                      <td className={`px-2 py-1.5 text-right ${volBrightness(call.volume)} ${callItm ? "bg-[#22c55e]/[0.03]" : ""} ${isCallSelected ? "bg-[#8b5cf6]/10" : ""}`}>{fmtK(call.volume)}</td>
                      <td
                        className={`px-2 py-1.5 text-right cursor-pointer hover:text-[#22c55e] ${callItm ? "bg-[#22c55e]/[0.03]" : ""} ${isCallSelected ? "bg-[#8b5cf6]/10 text-[#8b5cf6]" : "text-[#aaa]"}`}
                        onClick={() => handleStrikeClick(strike, "call")}
                      >
                        {call.ask.toFixed(2)}
                      </td>
                      <td
                        className={`px-2 py-1.5 text-right cursor-pointer hover:text-[#22c55e] ${callItm ? "bg-[#22c55e]/[0.03]" : ""} ${isCallSelected ? "bg-[#8b5cf6]/10 text-[#8b5cf6]" : "text-[#aaa]"}`}
                        onClick={() => handleStrikeClick(strike, "call")}
                      >
                        {call.bid.toFixed(2)}
                      </td>

                      {/* STRIKE center */}
                      <td className={`px-4 py-1.5 text-center font-heading bg-bg-card ${isAtm ? "text-white font-bold" : "text-[#aaa]"} ${spotBetween ? "border-b-2 border-b-[#8b5cf6]" : ""}`}>
                        {strike.toFixed(2)}
                        {isAtm && <span className="ml-1 text-[8px] text-text-tertiary">ATM</span>}
                      </td>

                      {/* PUT side */}
                      <td
                        className={`px-2 py-1.5 text-right cursor-pointer hover:text-[#e05252] ${putItm ? "bg-[#e05252]/[0.03]" : ""} ${isPutSelected ? "bg-[#8b5cf6]/10 text-[#8b5cf6]" : "text-[#aaa]"}`}
                        onClick={() => handleStrikeClick(strike, "put")}
                      >
                        {put.bid.toFixed(2)}
                      </td>
                      <td
                        className={`px-2 py-1.5 text-right cursor-pointer hover:text-[#e05252] ${putItm ? "bg-[#e05252]/[0.03]" : ""} ${isPutSelected ? "bg-[#8b5cf6]/10 text-[#8b5cf6]" : "text-[#aaa]"}`}
                        onClick={() => handleStrikeClick(strike, "put")}
                      >
                        {put.ask.toFixed(2)}
                      </td>
                      <td className={`px-2 py-1.5 text-right ${volBrightness(put.volume)} ${putItm ? "bg-[#e05252]/[0.03]" : ""} ${isPutSelected ? "bg-[#8b5cf6]/10" : ""}`}>{fmtK(put.volume)}</td>
                      <td className={`px-2 py-1.5 text-right text-[#666] ${putItm ? "bg-[#e05252]/[0.03]" : ""} ${isPutSelected ? "bg-[#8b5cf6]/10" : ""}`}>{fmtK(put.oi)}</td>
                      <td className={`px-2 py-1.5 text-right text-text-secondary ${putItm ? "bg-[#e05252]/[0.03]" : ""} ${isPutSelected ? "bg-[#8b5cf6]/10" : ""}`}>{put.iv.toFixed(1)}%</td>
                      {showGreeks && <td className={`px-2 py-1.5 text-right text-[#aaa] ${putItm ? "bg-[#e05252]/[0.03]" : ""} ${isPutSelected ? "bg-[#8b5cf6]/10" : ""}`}>{put.delta.toFixed(3)}</td>}
                      {showGreeks && <td className={`px-2 py-1.5 text-right text-[#666] ${putItm ? "bg-[#e05252]/[0.03]" : ""} ${isPutSelected ? "bg-[#8b5cf6]/10" : ""}`}>{put.gamma.toFixed(4)}</td>}
                      {showGreeks && <td className={`px-2 py-1.5 text-right text-[#e05252] ${putItm ? "bg-[#e05252]/[0.03]" : ""} ${isPutSelected ? "bg-[#8b5cf6]/10" : ""}`}>{put.theta.toFixed(2)}</td>}
                      {showGreeks && <td className={`px-2 py-1.5 text-right text-[#666] ${putItm ? "bg-[#e05252]/[0.03]" : ""} ${isPutSelected ? "bg-[#8b5cf6]/10" : ""}`}>{put.vega.toFixed(2)}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* ================================================================ */}
        {/*  UNUSUAL ACTIVITY FEED                                           */}
        {/* ================================================================ */}
        <div className="bg-bg-card rounded-xl border border-border overflow-hidden">
          <div className="px-5 py-4 border-b border-border flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-sm font-heading font-bold text-white">Unusual Activity</span>
              <span className="text-[10px] uppercase tracking-wider text-text-tertiary">Vol &gt; 2x OI</span>
            </div>
            <span className="text-[11px] text-text-tertiary font-mono">{unusual.length} alerts</span>
          </div>

          {unusual.length === 0 ? (
            <div className="px-5 py-8 text-center text-text-tertiary text-sm">No unusual activity detected in current chain</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] font-mono">
                <thead>
                  <tr className="border-b border-border text-text-tertiary">
                    <th className="px-4 py-2 text-left font-normal">Strike</th>
                    <th className="px-4 py-2 text-left font-normal">Type</th>
                    <th className="px-4 py-2 text-right font-normal">Volume</th>
                    <th className="px-4 py-2 text-right font-normal">OI</th>
                    <th className="px-4 py-2 text-right font-normal">V/OI</th>
                    <th className="px-4 py-2 text-left font-normal">Sentiment</th>
                  </tr>
                </thead>
                <tbody>
                  {unusual.slice(0, 12).map((u, i) => (
                    <tr key={i} className="border-b border-[#111] hover:bg-[#161616] transition-colors">
                      <td className="px-4 py-2 text-white">${u.strike.toFixed(2)}</td>
                      <td className={`px-4 py-2 ${u.type === "Call" ? "text-[#22c55e]" : "text-[#e05252]"}`}>{u.type}</td>
                      <td className="px-4 py-2 text-right text-white">{fmtK(u.volume)}</td>
                      <td className="px-4 py-2 text-right text-text-secondary">{fmtK(u.oi)}</td>
                      <td className="px-4 py-2 text-right text-[#f59e0b]">{u.voiRatio}x</td>
                      <td className="px-4 py-2">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] ${
                          u.sentiment === "Bullish" ? "bg-[#22c55e]/10 text-[#22c55e]" :
                          u.sentiment === "Bearish" ? "bg-[#e05252]/10 text-[#e05252]" :
                          "bg-[#555]/10 text-text-secondary"
                        }`}>
                          {u.sentiment}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* ================================================================ */}
        {/*  STRATEGY BUILDER + HISTORICAL IV                                */}
        {/* ================================================================ */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

          {/* Strategy Builder (2 cols) */}
          <div className="lg:col-span-2 bg-bg-card rounded-xl border border-border overflow-hidden">
            <div className="px-5 py-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-3">
                <span className="text-sm font-heading font-bold text-white">Strategy Builder</span>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-mono ${selectedLegs.length > 0 ? "bg-[#8b5cf6]/10 text-[#8b5cf6]" : "bg-bg-elevated text-text-tertiary"}`}>
                  {strategyName}
                </span>
              </div>
              {selectedLegs.length > 0 && (
                <button
                  onClick={() => setSelectedLegs([])}
                  className="text-[10px] text-text-tertiary hover:text-[#e05252] transition-colors"
                >
                  Clear All
                </button>
              )}
            </div>

            <div className="p-5">
              {selectedLegs.length === 0 ? (
                <div className="text-center py-12 text-text-tertiary">
                  <p className="text-sm mb-1">Click bid/ask prices in the chain to add legs</p>
                  <p className="text-[11px]">Up to 4 legs supported</p>
                </div>
              ) : (
                <div className="space-y-5">
                  {/* Legs table */}
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-text-tertiary mb-2">Legs</div>
                    <div className="space-y-1">
                      {selectedLegs.map((leg, i) => (
                        <div key={i} className="flex items-center gap-3 bg-bg-card rounded-lg px-3 py-2">
                          <button
                            onClick={() => toggleLegSide(i)}
                            className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold ${leg.side === "long" ? "bg-[#22c55e]/10 text-[#22c55e]" : "bg-[#e05252]/10 text-[#e05252]"}`}
                          >
                            {leg.side === "long" ? "BUY" : "SELL"}
                          </button>
                          <span className="text-white text-xs font-mono">${leg.strike.toFixed(2)}</span>
                          <span className={`text-[10px] ${leg.type === "call" ? "text-[#22c55e]" : "text-[#e05252]"}`}>
                            {leg.type.toUpperCase()}
                          </span>
                          <span className="text-text-secondary text-[10px] font-mono ml-auto">${leg.premium.toFixed(2)}</span>
                          <button onClick={() => removeLeg(i)} className="text-text-tertiary hover:text-[#e05252] text-xs">x</button>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Greeks summary */}
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-text-tertiary mb-2">Position Greeks</div>
                    <div className="grid grid-cols-4 gap-2">
                      {[
                        { label: "Delta", value: combinedGreeks.delta, color: combinedGreeks.delta > 0 ? "text-[#22c55e]" : "text-[#e05252]" },
                        { label: "Gamma", value: combinedGreeks.gamma, color: "text-white" },
                        { label: "Theta", value: combinedGreeks.theta, color: combinedGreeks.theta < 0 ? "text-[#e05252]" : "text-[#22c55e]" },
                        { label: "Vega", value: combinedGreeks.vega, color: "text-white" },
                      ].map(g => (
                        <div key={g.label} className="bg-bg-card rounded-lg p-3 text-center">
                          <div className="text-[10px] text-text-tertiary mb-1">{g.label}</div>
                          <div className={`text-sm font-mono ${g.color}`}>
                            {g.value >= 0 ? "+" : ""}{g.value.toFixed(1)}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Payoff diagram */}
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-text-tertiary mb-2">Payoff at Expiration</div>
                    <div className="bg-bg-card rounded-lg p-3">
                      <PayoffDiagram
                        legs={selectedLegs}
                        spot={spot}
                        ivAdj={ivAdj}
                        dteAdj={dteAdj}
                        priceAdj={priceAdj}
                      />
                    </div>
                  </div>

                  {/* What-if sliders */}
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-text-tertiary mb-3">What-If Scenarios</div>
                    <div className="grid grid-cols-3 gap-4">
                      <div>
                        <div className="flex justify-between text-[10px] text-text-tertiary mb-1">
                          <span>IV Change</span>
                          <span className="font-mono text-white">{ivAdj >= 0 ? "+" : ""}{ivAdj}%</span>
                        </div>
                        <input
                          type="range"
                          min={-50}
                          max={50}
                          value={ivAdj}
                          onChange={e => setIvAdj(parseInt(e.target.value))}
                          className="w-full h-1 bg-[#222] rounded-full appearance-none cursor-pointer accent-[#8b5cf6]"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-[10px] text-text-tertiary mb-1">
                          <span>DTE Adjust</span>
                          <span className="font-mono text-white">{dteAdj >= 0 ? "+" : ""}{dteAdj}d</span>
                        </div>
                        <input
                          type="range"
                          min={-30}
                          max={30}
                          value={dteAdj}
                          onChange={e => setDteAdj(parseInt(e.target.value))}
                          className="w-full h-1 bg-[#222] rounded-full appearance-none cursor-pointer accent-[#8b5cf6]"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-[10px] text-text-tertiary mb-1">
                          <span>Price Move</span>
                          <span className="font-mono text-white">{priceAdj >= 0 ? "+" : ""}{priceAdj}%</span>
                        </div>
                        <input
                          type="range"
                          min={-20}
                          max={20}
                          value={priceAdj}
                          onChange={e => setPriceAdj(parseInt(e.target.value))}
                          className="w-full h-1 bg-[#222] rounded-full appearance-none cursor-pointer accent-[#8b5cf6]"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Historical IV Chart (1 col) */}
          <div className="bg-bg-card rounded-xl border border-border overflow-hidden">
            <div className="px-5 py-4 border-b border-border">
              <span className="text-sm font-heading font-bold text-white">Historical IV</span>
            </div>
            <div className="p-5">
              <div className="text-[10px] uppercase tracking-wider text-text-tertiary mb-3">IV Percentile (20 bars)</div>

              {/* Bar chart */}
              <div className="flex items-end gap-[3px] h-[160px] mb-3">
                {ivHistory.map((iv, i) => {
                  const maxIV = Math.max(...ivHistory);
                  const height = (iv / maxIV) * 100;
                  const isCurrent = i === ivHistory.length - 1;
                  return (
                    <div
                      key={i}
                      className="flex-1 rounded-t-sm transition-all"
                      style={{
                        height: `${height}%`,
                        backgroundColor: isCurrent ? "#8b5cf6" : iv > ivInfo.current ? "#e05252" + "40" : "#22c55e" + "40",
                      }}
                    />
                  );
                })}
              </div>

              <div className="flex items-center justify-between text-[10px] text-text-tertiary mb-4">
                <span>20 bars ago</span>
                <span>Current</span>
              </div>

              {/* IV percentile statement */}
              <div className="bg-bg-card rounded-lg p-4 text-center">
                <div className="text-[10px] uppercase tracking-wider text-text-tertiary mb-2">Current Ranking</div>
                <p className="text-sm text-[#aaa]">
                  IV is in the <span className={`font-mono font-bold ${ivPercentile > 70 ? "text-[#e05252]" : ivPercentile > 40 ? "text-[#f59e0b]" : "text-[#22c55e]"}`}>{ivPercentile}th</span> percentile
                </p>
                <p className="text-[10px] text-text-tertiary mt-1">
                  {ivPercentile > 70 ? "Consider selling premium" : ivPercentile < 30 ? "Consider buying premium" : "IV is in a neutral range"}
                </p>
              </div>

              {/* IV term structure mini */}
              <div className="mt-5">
                <div className="text-[10px] uppercase tracking-wider text-text-tertiary mb-2">Term Structure</div>
                <div className="space-y-1.5">
                  {EXPIRATIONS.slice(0, 5).map(exp => {
                    const d = Math.max(Math.ceil((new Date(exp.value + "T16:00:00").getTime() - Date.now()) / 86_400_000), 1);
                    const iv = 25 + 8 * Math.exp(-d / 60) + ((seed % 100) / 100 - 0.5) * 3;
                    return (
                      <div key={exp.value} className="flex items-center gap-2">
                        <span className="text-[10px] text-text-tertiary w-16 shrink-0">{exp.label.split(" (")[0]}</span>
                        <div className="flex-1 h-1 bg-bg-elevated rounded-full overflow-hidden">
                          <div className="h-full bg-[#8b5cf6]/60 rounded-full" style={{ width: `${Math.min(iv / 50 * 100, 100)}%` }} />
                        </div>
                        <span className="text-[10px] font-mono text-[#aaa] w-10 text-right">{iv.toFixed(1)}%</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ================================================================ */}
      {/*  BACKTESTING                                                     */}
      {/* ================================================================ */}
      <div className="max-w-[1800px] mx-auto px-5 pb-10">
        <OptionsPicksBacktest />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Page export with Suspense wrapper                                  */
/* ------------------------------------------------------------------ */

export default function OptionsPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-bg-primary" />}>
      <OptionsLabInner />
    </Suspense>
  );
}
