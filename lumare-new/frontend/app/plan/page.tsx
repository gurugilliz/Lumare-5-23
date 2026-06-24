"use client";

import { useState, useCallback, useMemo } from "react";
import { Card } from "@/components/ui/Card";
import {
  Target, PiggyBank, TrendingUp, Calculator, Calendar, Wallet,
  ArrowLeft, ArrowRight, Plus, Check, Sparkles, Save, Zap,
  Info, Edit2, X, ChevronDown, ChevronUp,
} from "lucide-react";

// ─── Disclaimer ──────────────────────────────────────────
const EDUCATIONAL_DISCLAIMER =
  "EDUCATIONAL SCENARIO — NOT FINANCIAL ADVICE. " +
  "Projections are modeled from your inputs, not predictions. Past returns do not guarantee future results.";

// ─── Monte Carlo ─────────────────────────────────────────

function runMonteCarlo(
  initialValue: number,
  annualContribution: number,
  expectedReturnPct: number,
  stdDevPct: number,
  years: number,
  iterations = 1000,
): { median: number[]; p5: number[]; p25: number[]; p75: number[]; p95: number[]; ruin: number } {
  const mu = expectedReturnPct / 100;
  const sigma = stdDevPct / 100;

  const allPaths: number[][] = [];
  let ruinCount = 0;

  for (let i = 0; i < iterations; i++) {
    const path: number[] = [initialValue];
    let v = initialValue;
    let ruined = false;
    for (let y = 0; y < years; y++) {
      // Box-Muller for standard normal
      const u1 = Math.max(1e-10, Math.random());
      const u2 = Math.random();
      const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      const r = mu + sigma * z;
      v = v * (1 + r) + annualContribution;
      if (v < 0 && !ruined) { ruined = true; ruinCount++; }
      path.push(Math.max(0, v));
    }
    allPaths.push(path);
  }

  const result = {
    median: [] as number[], p5: [] as number[], p25: [] as number[],
    p75: [] as number[], p95: [] as number[], ruin: ruinCount / iterations,
  };

  for (let y = 0; y <= years; y++) {
    const vals = allPaths.map((p) => p[y]).sort((a, b) => a - b);
    const n = vals.length;
    result.p5.push(vals[Math.floor(n * 0.05)]);
    result.p25.push(vals[Math.floor(n * 0.25)]);
    result.median.push(vals[Math.floor(n * 0.50)]);
    result.p75.push(vals[Math.floor(n * 0.75)]);
    result.p95.push(vals[Math.floor(n * 0.95)]);
  }

  return result;
}

// ─── Formatters ──────────────────────────────────────────

function fmtDollar(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

function fmtPct(n: number): string {
  return `${n.toFixed(1)}%`;
}

// ─── Compound Calculator ─────────────────────────────────

function CompoundCalculator() {
  const [initial, setInitial] = useState(10000);
  const [monthly, setMonthly] = useState(500);
  const [rate, setRate] = useState(8);
  const [years, setYears] = useState(20);

  const result = useMemo(() => {
    const r = rate / 100 / 12;
    const n = years * 12;
    const totalContributions = initial + monthly * n;
    let fv: number;
    if (r === 0) {
      fv = initial + monthly * n;
    } else {
      fv = initial * Math.pow(1 + r, n) + monthly * ((Math.pow(1 + r, n) - 1) / r);
    }
    const totalGains = fv - totalContributions;

    // Year-by-year for sparkline
    const byYear: { year: number; value: number; contributions: number }[] = [];
    for (let y = 0; y <= years; y++) {
      const ny = y * 12;
      const v =
        r === 0
          ? initial + monthly * ny
          : initial * Math.pow(1 + r, ny) + monthly * ((Math.pow(1 + r, ny) - 1) / r);
      byYear.push({ year: y, value: v, contributions: initial + monthly * ny });
    }

    return { fv, totalContributions, totalGains, byYear };
  }, [initial, monthly, rate, years]);

  const maxVal = result.byYear[result.byYear.length - 1]?.value ?? 1;

  return (
    <div className="space-y-5">
      <div className="bg-profit/5 border border-profit/20 rounded-lg p-3">
        <p className="text-[10px] text-text-tertiary uppercase tracking-widest">{EDUCATIONAL_DISCLAIMER}</p>
      </div>

      {/* Inputs */}
      <div className="grid grid-cols-2 gap-4">
        {[
          { label: "Initial Investment", value: initial, set: setInitial, prefix: "$", step: 1000 },
          { label: "Monthly Contribution", value: monthly, set: setMonthly, prefix: "$", step: 100 },
          { label: "Annual Return", value: rate, set: setRate, prefix: "", suffix: "%", step: 0.5 },
          { label: "Time Horizon", value: years, set: setYears, prefix: "", suffix: "yrs", step: 1 },
        ].map(({ label, value, set, prefix, suffix, step }) => (
          <div key={label}>
            <label className="text-text-secondary text-[10px] uppercase tracking-wider block mb-1">{label}</label>
            <div className="flex items-center gap-1">
              {prefix && <span className="font-mono text-text-tertiary text-sm">{prefix}</span>}
              <input
                type="number"
                value={value}
                onChange={(e) => set(parseFloat(e.target.value) || 0)}
                step={step}
                className="flex-1 bg-bg-elevated border border-border rounded px-2 py-1.5 font-mono text-sm text-text-primary focus:outline-none focus:border-white/30 transition-colors w-full"
              />
              {suffix && <span className="font-mono text-text-tertiary text-sm">{suffix}</span>}
            </div>
          </div>
        ))}
      </div>

      {/* Result summary */}
      <div className="grid grid-cols-3 gap-3">
        <Card padding="sm" className="text-center">
          <p className="font-mono text-xl font-bold text-profit">{fmtDollar(result.fv)}</p>
          <p className="text-text-secondary text-[10px] uppercase mt-1">Final Value</p>
        </Card>
        <Card padding="sm" className="text-center">
          <p className="font-mono text-xl font-bold">{fmtDollar(result.totalContributions)}</p>
          <p className="text-text-secondary text-[10px] uppercase mt-1">Contributions</p>
        </Card>
        <Card padding="sm" className="text-center">
          <p className="font-mono text-xl font-bold text-profit">{fmtDollar(result.totalGains)}</p>
          <p className="text-text-secondary text-[10px] uppercase mt-1">Gains</p>
        </Card>
      </div>

      {/* Growth chart */}
      <div>
        <p className="text-text-secondary text-[10px] uppercase tracking-widest mb-2">Growth Projection</p>
        <div className="relative h-40 bg-bg-elevated rounded-lg overflow-hidden border border-border px-1 pt-2 pb-6">
          <svg viewBox={`0 0 ${years} 100`} className="w-full h-full" preserveAspectRatio="none">
            {/* Contributions area */}
            <polyline
              points={result.byYear
                .map((d) => `${d.year},${100 - (d.contributions / maxVal) * 95}`)
                .join(" ")}
              fill="none"
              stroke="#555"
              strokeWidth="0.5"
              vectorEffect="non-scaling-stroke"
            />
            {/* Total value area */}
            <polyline
              points={result.byYear
                .map((d) => `${d.year},${100 - (d.value / maxVal) * 95}`)
                .join(" ")}
              fill="none"
              stroke="#22c55e"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <div className="absolute bottom-1 left-0 right-0 flex justify-between px-2">
            <span className="font-mono text-[9px] text-text-tertiary">Year 0</span>
            <span className="font-mono text-[9px] text-text-tertiary">Year {years}</span>
          </div>
        </div>
        <div className="flex gap-4 mt-2">
          <div className="flex items-center gap-1">
            <div className="w-3 h-0.5 bg-profit" />
            <span className="text-[10px] text-text-tertiary">Portfolio value</span>
          </div>
          <div className="flex items-center gap-1">
            <div className="w-3 h-0.5 bg-[#555]" />
            <span className="text-[10px] text-text-tertiary">Contributions only</span>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Monte Carlo Sim ─────────────────────────────────────

function MonteCarloSim() {
  const [portfolio, setPortfolio] = useState(50000);
  const [annualAdd, setAnnualAdd] = useState(12000);
  const [expectedReturn, setExpectedReturn] = useState(7);
  const [stdDev, setStdDev] = useState(15);
  const [years, setYears] = useState(20);
  const [ran, setRan] = useState(false);

  const [result, setResult] = useState<ReturnType<typeof runMonteCarlo> | null>(null);

  const run = useCallback(() => {
    const r = runMonteCarlo(portfolio, annualAdd, expectedReturn, stdDev, years);
    setResult(r);
    setRan(true);
  }, [portfolio, annualAdd, expectedReturn, stdDev, years]);

  const maxY = result ? Math.max(...result.p95) : 1;

  const toSvgY = (v: number) => 100 - (v / maxY) * 95;

  return (
    <div className="space-y-5">
      <div className="bg-profit/5 border border-profit/20 rounded-lg p-3">
        <p className="text-[10px] text-text-tertiary uppercase tracking-widest">{EDUCATIONAL_DISCLAIMER}</p>
      </div>

      <div className="grid grid-cols-2 gap-4">
        {[
          { label: "Portfolio Value", value: portfolio, set: setPortfolio, prefix: "$", step: 5000 },
          { label: "Annual Contribution", value: annualAdd, set: setAnnualAdd, prefix: "$", step: 1000 },
          { label: "Expected Return", value: expectedReturn, set: setExpectedReturn, suffix: "%", step: 0.5 },
          { label: "Std Deviation", value: stdDev, set: setStdDev, suffix: "%", step: 1 },
          { label: "Years", value: years, set: setYears, suffix: "yrs", step: 5 },
        ].map(({ label, value, set, prefix, suffix, step }) => (
          <div key={label}>
            <label className="text-text-secondary text-[10px] uppercase tracking-wider block mb-1">{label}</label>
            <div className="flex items-center gap-1">
              {prefix && <span className="font-mono text-text-tertiary text-sm">{prefix}</span>}
              <input
                type="number"
                value={value}
                onChange={(e) => set(parseFloat(e.target.value) || 0)}
                step={step}
                className="flex-1 bg-bg-elevated border border-border rounded px-2 py-1.5 font-mono text-sm text-text-primary focus:outline-none focus:border-white/30 transition-colors"
              />
              {suffix && <span className="font-mono text-text-tertiary text-sm">{suffix}</span>}
            </div>
          </div>
        ))}
      </div>

      <button
        onClick={run}
        className="w-full py-3 rounded-card bg-white text-black font-heading font-semibold text-sm hover:bg-gray-200 transition-colors flex items-center justify-center gap-2"
      >
        <TrendingUp size={15} />
        Run 1,000 Simulations
      </button>

      {ran && result && (
        <>
          {/* Outcome summary */}
          <div className="grid grid-cols-3 gap-3">
            <Card padding="sm" className="text-center">
              <p className="font-mono text-lg font-bold text-profit">{fmtDollar(result.median[years])}</p>
              <p className="text-text-secondary text-[10px] uppercase mt-1">Median</p>
            </Card>
            <Card padding="sm" className="text-center">
              <p className="font-mono text-lg font-bold">{fmtDollar(result.p5[years])}</p>
              <p className="text-text-secondary text-[10px] uppercase mt-1">5th Percentile</p>
            </Card>
            <Card padding="sm" className="text-center">
              <p className="font-mono text-lg font-bold">{fmtDollar(result.p95[years])}</p>
              <p className="text-text-secondary text-[10px] uppercase mt-1">95th Percentile</p>
            </Card>
          </div>

          {result.ruin > 0 && (
            <div className="bg-loss/10 border border-loss/20 rounded-lg p-3">
              <p className="text-loss text-xs font-mono">
                Ruin probability (portfolio → $0): {fmtPct(result.ruin * 100)}
              </p>
            </div>
          )}

          {/* Fan chart */}
          <div>
            <p className="text-text-secondary text-[10px] uppercase tracking-widest mb-2">Outcome Fan Chart</p>
            <div className="relative h-48 bg-bg-elevated rounded-lg overflow-hidden border border-border px-1 pt-2 pb-6">
              <svg viewBox={`0 0 ${years} 100`} className="w-full h-full" preserveAspectRatio="none">
                {/* P5-P95 fill */}
                <polygon
                  points={[
                    ...result.p95.map((v, i) => `${i},${toSvgY(v)}`),
                    ...[...result.p5].reverse().map((v, i) => `${years - i},${toSvgY(v)}`),
                  ].join(" ")}
                  fill="#22c55e"
                  fillOpacity="0.08"
                />
                {/* P25-P75 fill */}
                <polygon
                  points={[
                    ...result.p75.map((v, i) => `${i},${toSvgY(v)}`),
                    ...[...result.p25].reverse().map((v, i) => `${years - i},${toSvgY(v)}`),
                  ].join(" ")}
                  fill="#22c55e"
                  fillOpacity="0.15"
                />
                {/* P5 */}
                <polyline
                  points={result.p5.map((v, i) => `${i},${toSvgY(v)}`).join(" ")}
                  fill="none" stroke="#e05252" strokeWidth="0.5" vectorEffect="non-scaling-stroke"
                />
                {/* Median */}
                <polyline
                  points={result.median.map((v, i) => `${i},${toSvgY(v)}`).join(" ")}
                  fill="none" stroke="#22c55e" strokeWidth="1.5" vectorEffect="non-scaling-stroke"
                />
                {/* P95 */}
                <polyline
                  points={result.p95.map((v, i) => `${i},${toSvgY(v)}`).join(" ")}
                  fill="none" stroke="#22c55e" strokeWidth="0.5" strokeDasharray="2,2"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
              <div className="absolute bottom-1 left-0 right-0 flex justify-between px-2">
                <span className="font-mono text-[9px] text-text-tertiary">Year 0</span>
                <span className="font-mono text-[9px] text-text-tertiary">Year {years}</span>
              </div>
            </div>
            <div className="flex gap-4 mt-2">
              <div className="flex items-center gap-1"><div className="w-3 h-0.5 bg-profit" /><span className="text-[10px] text-text-tertiary">Median (50th pct)</span></div>
              <div className="flex items-center gap-1"><div className="w-3 h-1 rounded bg-profit/20" /><span className="text-[10px] text-text-tertiary">25th–75th pct</span></div>
              <div className="flex items-center gap-1"><div className="w-3 h-0.5 bg-loss" /><span className="text-[10px] text-text-tertiary">5th pct</span></div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Tax Optimizer ───────────────────────────────────────

interface TaxPosition {
  symbol: string;
  costBasis: number;
  currentValue: number;
  holdDays: number;
}

function TaxOptimizer() {
  const [positions, setPositions] = useState<TaxPosition[]>([
    { symbol: "NVDA", costBasis: 15000, currentValue: 12000, holdDays: 280 },
    { symbol: "BTC", costBasis: 8000, currentValue: 11000, holdDays: 400 },
    { symbol: "AAPL", costBasis: 5000, currentValue: 4500, holdDays: 90 },
    { symbol: "SPY", costBasis: 20000, currentValue: 23000, holdDays: 500 },
  ]);

  const [editing, setEditing] = useState<number | null>(null);
  const [newPos, setNewPos] = useState<TaxPosition>({ symbol: "", costBasis: 0, currentValue: 0, holdDays: 0 });

  const analysis = useMemo(() => {
    return positions.map((p) => {
      const gain = p.currentValue - p.costBasis;
      const gainPct = p.costBasis > 0 ? (gain / p.costBasis) * 100 : 0;
      const isLongTerm = p.holdDays >= 365;
      const federalRate = gain > 0
        ? (isLongTerm ? 0.15 : 0.22)  // simplified: 15% LT / 22% ST
        : 0;
      const taxImpact = gain > 0 ? gain * federalRate : 0;
      const harvestValue = gain < 0 ? Math.abs(gain) : 0; // losses can offset gains
      return { ...p, gain, gainPct, isLongTerm, taxImpact, harvestValue };
    });
  }, [positions]);

  const totalHarvestable = analysis.reduce((s, p) => s + p.harvestValue, 0);
  const totalGains = analysis.reduce((s, p) => s + Math.max(0, p.gain), 0);
  const estimatedTaxSaved = totalHarvestable * 0.22; // simplified ST offset

  return (
    <div className="space-y-5">
      <div className="bg-profit/5 border border-profit/20 rounded-lg p-3">
        <p className="text-[10px] text-text-tertiary uppercase tracking-widest">
          EDUCATIONAL TOOL — Consult a CPA before making tax decisions. Uses simplified 2024 US federal rates only.
        </p>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <Card padding="sm" className="text-center">
          <p className="font-mono text-lg font-bold text-loss">{fmtDollar(totalHarvestable)}</p>
          <p className="text-text-secondary text-[10px] uppercase mt-1">Harvestable Losses</p>
        </Card>
        <Card padding="sm" className="text-center">
          <p className="font-mono text-lg font-bold">{fmtDollar(totalGains)}</p>
          <p className="text-text-secondary text-[10px] uppercase mt-1">Realized Gains</p>
        </Card>
        <Card padding="sm" className="text-center">
          <p className="font-mono text-lg font-bold text-profit">{fmtDollar(estimatedTaxSaved)}</p>
          <p className="text-text-secondary text-[10px] uppercase mt-1">Est. Tax Saved</p>
        </Card>
      </div>

      {/* Positions table */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <p className="text-text-secondary text-[10px] uppercase tracking-widest">Positions</p>
          <button
            onClick={() => setEditing(-1)}
            className="flex items-center gap-1 text-xs text-text-secondary hover:text-text-primary transition-colors"
          >
            <Plus size={12} /> Add
          </button>
        </div>

        {editing === -1 && (
          <Card className="mb-3">
            <div className="grid grid-cols-2 gap-2 mb-3">
              {(["symbol", "costBasis", "currentValue", "holdDays"] as const).map((f) => (
                <div key={f}>
                  <label className="text-text-secondary text-[10px] block mb-1">
                    {f === "holdDays" ? "Hold Days" : f === "costBasis" ? "Cost Basis $" : f === "currentValue" ? "Current Value $" : "Symbol"}
                  </label>
                  <input
                    type={f === "symbol" ? "text" : "number"}
                    value={(newPos as unknown as Record<string, string | number>)[f]}
                    onChange={(e) => setNewPos((p) => ({ ...p, [f]: f === "symbol" ? e.target.value : parseFloat(e.target.value) || 0 }))}
                    className="w-full bg-bg-elevated border border-border rounded px-2 py-1 font-mono text-xs focus:outline-none focus:border-white/30"
                  />
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => {
                  if (newPos.symbol) {
                    setPositions((p) => [...p, newPos]);
                    setNewPos({ symbol: "", costBasis: 0, currentValue: 0, holdDays: 0 });
                    setEditing(null);
                  }
                }}
                className="px-3 py-1 bg-white text-black text-xs rounded font-heading font-semibold"
              >Save</button>
              <button onClick={() => setEditing(null)} className="px-3 py-1 border border-border text-xs rounded text-text-secondary">Cancel</button>
            </div>
          </Card>
        )}

        <div className="space-y-2">
          {analysis.map((p, i) => (
            <div key={p.symbol} className="flex items-center gap-3 py-2 border-b border-border last:border-0">
              <div className="w-12 font-mono text-sm font-bold">{p.symbol}</div>
              <div className="flex-1">
                <div className="flex items-center justify-between">
                  <span className={`font-mono text-sm ${p.gain < 0 ? "text-loss" : "text-profit"}`}>
                    {p.gain >= 0 ? "+" : ""}{fmtDollar(p.gain)} ({p.gainPct.toFixed(1)}%)
                  </span>
                  <span className="font-mono text-[10px] text-text-tertiary">
                    {p.isLongTerm ? "LT" : "ST"} · {p.holdDays}d
                  </span>
                </div>
                {p.harvestValue > 0 && (
                  <span className="text-[10px] text-amber-400">⚡ Harvest {fmtDollar(p.harvestValue)}</span>
                )}
              </div>
              <button
                onClick={() => setPositions((ps) => ps.filter((_, idx) => idx !== i))}
                className="text-text-tertiary hover:text-loss transition-colors p-1"
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ─── Financial Goals ─────────────────────────────────────

interface Goal {
  id: string;
  title: string;
  target: number;
  current: number;
  icon: keyof typeof GOAL_ICONS;
  color: string;
}

const GOAL_ICONS = { PiggyBank, Target, Wallet, TrendingUp, Calendar, Calculator };

const DEFAULT_GOALS: Goal[] = [
  { id: "emergency", title: "Emergency Fund", target: 30000, current: 0, icon: "PiggyBank", color: "#3b82f6" },
  { id: "fire", title: "Retirement (FIRE)", target: 2500000, current: 0, icon: "Target", color: "#22c55e" },
  { id: "realestate", title: "Real Estate Down Payment", target: 100000, current: 0, icon: "Wallet", color: "#8b5cf6" },
  { id: "portfolio", title: "Investment Portfolio", target: 500000, current: 0, icon: "TrendingUp", color: "#22c55e" },
];

function GoalCard({ goal, onUpdate }: { goal: Goal; onUpdate: (g: Goal) => void }) {
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(goal);
  const pct = goal.target > 0 ? Math.min((goal.current / goal.target) * 100, 100) : 0;
  const Icon = GOAL_ICONS[goal.icon];
  const remaining = Math.max(0, goal.target - goal.current);

  if (isEditing) {
    return (
      <Card>
        <div className="space-y-3">
          <input
            value={draft.title}
            onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
            className="w-full bg-bg-elevated border border-border rounded px-2 py-1.5 font-heading text-sm focus:outline-none focus:border-white/30"
            placeholder="Goal name"
          />
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] text-text-tertiary block mb-1">Current Amount</label>
              <input
                type="number"
                value={draft.current}
                onChange={(e) => setDraft((d) => ({ ...d, current: parseFloat(e.target.value) || 0 }))}
                className="w-full bg-bg-elevated border border-border rounded px-2 py-1 font-mono text-sm focus:outline-none focus:border-white/30"
              />
            </div>
            <div>
              <label className="text-[10px] text-text-tertiary block mb-1">Target Amount</label>
              <input
                type="number"
                value={draft.target}
                onChange={(e) => setDraft((d) => ({ ...d, target: parseFloat(e.target.value) || 0 }))}
                className="w-full bg-bg-elevated border border-border rounded px-2 py-1 font-mono text-sm focus:outline-none focus:border-white/30"
              />
            </div>
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => { onUpdate(draft); setIsEditing(false); }}
              className="px-3 py-1.5 bg-white text-black text-xs rounded font-heading font-semibold flex items-center gap-1"
            >
              <Check size={11} /> Save
            </button>
            <button onClick={() => setIsEditing(false)} className="px-3 py-1.5 border border-border text-xs rounded text-text-secondary">
              Cancel
            </button>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <Card className="group">
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Icon size={15} style={{ color: goal.color }} />
            <h3 className="font-heading font-semibold text-sm">{goal.title}</h3>
          </div>
          <button
            onClick={() => setIsEditing(true)}
            className="opacity-0 group-hover:opacity-100 transition-opacity p-1 text-text-tertiary hover:text-text-primary"
          >
            <Edit2 size={12} />
          </button>
        </div>

        <div className="flex items-baseline justify-between">
          <span className="font-mono text-sm font-bold">{fmtDollar(goal.current)}</span>
          <span className="font-mono text-xs text-text-tertiary">of {fmtDollar(goal.target)}</span>
        </div>

        <div className="h-2 bg-bg-elevated rounded-full overflow-hidden">
          <div
            className="h-full rounded-full transition-all"
            style={{ width: `${pct}%`, backgroundColor: goal.color }}
          />
        </div>

        <div className="flex items-center justify-between">
          <p className="text-text-tertiary text-[10px]">{pct.toFixed(1)}% complete</p>
          {remaining > 0 && (
            <p className="text-text-tertiary text-[10px]">{fmtDollar(remaining)} remaining</p>
          )}
          {pct >= 100 && <p className="text-profit text-[10px] font-medium">✓ Achieved</p>}
        </div>
      </div>
    </Card>
  );
}

// ─── Portfolio Builder Types ──────────────────────────────

interface WizardState {
  riskProfile: string | null;
  capitalRange: string | null;
  themes: string[];
  framework: string | null;
  portfolioSize: string | null;
  experience: string | null;
}

interface GeneratedPosition {
  symbol: string;
  name: string;
  allocation: number;
  type: "Core" | "Growth" | "Satellite" | "Index" | "Reserve";
  theme: string;
  entryZone: string;
  conviction: number;
}

const RISK_PROFILES = [
  { id: "conservative", label: "Conservative", desc: "Capital preservation, low volatility." },
  { id: "moderate", label: "Moderate", desc: "Balanced growth and protection." },
  { id: "aggressive", label: "Aggressive", desc: "Max growth, higher drawdowns." },
  { id: "speculative", label: "Speculative", desc: "High-conviction concentrated bets." },
];

const EXPERIENCE_LEVELS = [
  { id: "beginner", label: "New to investing", desc: "Learning the ropes." },
  { id: "intermediate", label: "1-3 years", desc: "Comfortable with basics." },
  { id: "advanced", label: "3-10 years", desc: "Active portfolio management." },
  { id: "expert", label: "10+ years", desc: "Professional-grade strategies." },
];

const THEMES = [
  "AI & Machine Learning", "Semiconductors", "Space Economy", "Cybersecurity",
  "Energy & Commodities", "Digital Assets", "Biotech & Healthcare", "Macro & Global",
  "Clean Energy", "Fintech",
];

const FRAMEWORKS = [
  { id: "druckenmiller", label: "Druckenmiller", desc: "Macro conviction, concentrated bets." },
  { id: "oneil", label: "O'Neil / CAN SLIM", desc: "Stage 2 leaders, breakouts." },
  { id: "burry", label: "Michael Burry", desc: "Deep value, contrarian." },
  { id: "dalio", label: "Ray Dalio", desc: "All-weather, balanced risk." },
  { id: "custom", label: "Custom Framework", desc: "Build your own." },
];

const PORTFOLIO_SIZES = [
  { id: "under25k", label: "Under $25K", desc: "Concentrated plays." },
  { id: "25k_100k", label: "$25K – $100K", desc: "Balanced diversification." },
  { id: "100k_500k", label: "$100K – $500K", desc: "Full institutional allocation." },
  { id: "500k_plus", label: "$500K+", desc: "Multi-strategy." },
];

function generatePortfolio(state: WizardState): GeneratedPosition[] {
  const positions: GeneratedPosition[] = [];
  const isAggressive = state.riskProfile === "aggressive" || state.riskProfile === "speculative";
  const isConservative = state.riskProfile === "conservative";

  const themeMap: Record<string, GeneratedPosition[]> = {
    "AI & Machine Learning": [
      { symbol: "NVDA", name: "Nvidia Corp.", allocation: 12, type: "Core", theme: "AI & Semis", entryZone: "See current chart", conviction: 90 },
      { symbol: "PLTR", name: "Palantir Tech.", allocation: 8, type: "Core", theme: "AI Platform", entryZone: "See current chart", conviction: 84 },
      { symbol: "MSFT", name: "Microsoft", allocation: 6, type: "Core", theme: "AI Platform", entryZone: "See current chart", conviction: 86 },
    ],
    "Semiconductors": [
      { symbol: "AVGO", name: "Broadcom Inc.", allocation: 8, type: "Core", theme: "Semis Infra", entryZone: "See current chart", conviction: 87 },
      { symbol: "AMD", name: "AMD Inc.", allocation: 6, type: "Growth", theme: "AI Compute", entryZone: "See current chart", conviction: 80 },
      { symbol: "TSM", name: "TSMC", allocation: 5, type: "Core", theme: "Foundry", entryZone: "See current chart", conviction: 90 },
    ],
    "Cybersecurity": [
      { symbol: "CRWD", name: "CrowdStrike", allocation: 7, type: "Core", theme: "Cybersecurity", entryZone: "See current chart", conviction: 85 },
      { symbol: "PANW", name: "Palo Alto Networks", allocation: 5, type: "Growth", theme: "Cybersecurity", entryZone: "See current chart", conviction: 80 },
    ],
    "Space Economy": [
      { symbol: "LMT", name: "Lockheed Martin", allocation: 5, type: "Core", theme: "Defense/Space", entryZone: "See current chart", conviction: 78 },
      { symbol: "RKLB", name: "Rocket Lab", allocation: 4, type: "Satellite", theme: "Space Launch", entryZone: "See current chart", conviction: 72 },
    ],
    "Energy & Commodities": [
      { symbol: "XOM", name: "ExxonMobil", allocation: 6, type: "Core", theme: "Energy", entryZone: "See current chart", conviction: 78 },
      { symbol: "GLD", name: "SPDR Gold Trust", allocation: 5, type: "Core", theme: "Commodities", entryZone: "See current chart", conviction: 82 },
    ],
    "Digital Assets": [
      { symbol: "BTC", name: "Bitcoin", allocation: 8, type: "Core", theme: "Digital Assets", entryZone: "See current chart", conviction: 85 },
      { symbol: "ETH", name: "Ethereum", allocation: 5, type: "Growth", theme: "DeFi/L1", entryZone: "See current chart", conviction: 78 },
      { symbol: "SOL", name: "Solana", allocation: 3, type: "Satellite", theme: "Alt L1", entryZone: "See current chart", conviction: 72 },
    ],
    "Biotech & Healthcare": [
      { symbol: "LLY", name: "Eli Lilly", allocation: 7, type: "Core", theme: "GLP-1 / Pharma", entryZone: "See current chart", conviction: 88 },
      { symbol: "ISRG", name: "Intuitive Surgical", allocation: 5, type: "Growth", theme: "MedTech", entryZone: "See current chart", conviction: 82 },
    ],
    "Macro & Global": [
      { symbol: "TLT", name: "20+ Year Treasury", allocation: 6, type: "Core", theme: "Duration", entryZone: "See current chart", conviction: 72 },
      { symbol: "EEM", name: "Emerging Markets", allocation: 4, type: "Satellite", theme: "EM Equity", entryZone: "See current chart", conviction: 65 },
    ],
    "Clean Energy": [
      { symbol: "ENPH", name: "Enphase Energy", allocation: 5, type: "Growth", theme: "Solar", entryZone: "See current chart", conviction: 74 },
      { symbol: "NEE", name: "NextEra Energy", allocation: 5, type: "Core", theme: "Renewables", entryZone: "See current chart", conviction: 79 },
    ],
    "Fintech": [
      { symbol: "SQ", name: "Block Inc.", allocation: 5, type: "Growth", theme: "Payments", entryZone: "See current chart", conviction: 74 },
      { symbol: "COIN", name: "Coinbase", allocation: 4, type: "Satellite", theme: "Crypto Infra", entryZone: "See current chart", conviction: 70 },
    ],
  };

  positions.push({
    symbol: "SPY", name: "S&P 500 ETF",
    allocation: isConservative ? 25 : isAggressive ? 10 : 15,
    type: "Index", theme: "Broad Market", entryZone: "See current chart", conviction: 90,
  });

  for (const theme of state.themes) {
    const tp = themeMap[theme];
    if (tp) tp.forEach((p) => positions.push({ ...p }));
  }

  positions.push({ symbol: "CASH", name: "Cash / T-Bills", allocation: 0, type: "Reserve", theme: "Liquidity", entryZone: "-", conviction: 100 });

  const cashIdx = positions.findIndex((p) => p.symbol === "CASH");
  const totalNonCash = positions.filter((p) => p.symbol !== "CASH").reduce((s, p) => s + p.allocation, 0);

  if (totalNonCash >= 95) {
    const scale = 90 / totalNonCash;
    positions.forEach((p) => { if (p.symbol !== "CASH") p.allocation = Math.round(p.allocation * scale); });
    positions[cashIdx].allocation = 100 - positions.filter((p) => p.symbol !== "CASH").reduce((s, p) => s + p.allocation, 0);
  } else {
    positions[cashIdx].allocation = 100 - totalNonCash;
  }

  return positions.sort((a, b) => (a.symbol === "CASH" ? 1 : b.symbol === "CASH" ? -1 : b.allocation - a.allocation));
}

// ─── Wizard ───────────────────────────────────────────────

function SelectOption({ value, label, desc, selected, onClick }: { value: string; label: string; desc: string; selected: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`w-full text-left p-4 rounded-card border transition-all ${selected ? "border-profit bg-profit/5" : "border-border hover:border-text-tertiary"}`}
    >
      <div className="flex items-center gap-3">
        <div className={`w-4 h-4 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${selected ? "border-profit" : "border-text-tertiary"}`}>
          {selected && <div className="w-2 h-2 rounded-full bg-profit" />}
        </div>
        <div>
          <p className="font-heading font-semibold text-sm">{label}</p>
          <p className="text-text-secondary text-xs">{desc}</p>
        </div>
      </div>
    </button>
  );
}

function PortfolioBuilderWizard({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [state, setState] = useState<WizardState>({ riskProfile: null, capitalRange: null, themes: [], framework: null, portfolioSize: null, experience: null });
  const [generated, setGenerated] = useState<GeneratedPosition[] | null>(null);

  const canNext = [
    !!state.experience, !!state.riskProfile, state.themes.length > 0, !!state.framework, !!state.portfolioSize,
  ][step] ?? false;

  const handleNext = () => {
    if (step === 4) { setGenerated(generatePortfolio(state)); setStep(5); }
    else setStep((s) => s + 1);
  };

  const stripColors = ["#22c55e", "#3b82f6", "#8b5cf6", "#f59e0b", "#ef4444", "#06b6d4", "#f97316", "#10b981", "#ec4899", "#6366f1", "#14b8a6"];

  if (step === 5 && generated) {
    const nonCash = generated.filter((p) => p.symbol !== "CASH");
    const avgConv = Math.round(nonCash.reduce((s, p) => s + p.conviction, 0) / nonCash.length);
    const cashAlloc = generated.find((p) => p.symbol === "CASH")?.allocation ?? 0;
    return (
      <div className="max-w-2xl mx-auto space-y-6 animate-fade-in">
        <div className="bg-amber-500/10 border border-amber-500/20 rounded-lg p-3">
          <p className="text-[10px] text-amber-400/80 uppercase tracking-widest">{EDUCATIONAL_DISCLAIMER}</p>
        </div>
        <div>
          <h2 className="font-heading text-2xl font-bold">Your Lumare Portfolio</h2>
          <p className="text-text-secondary text-sm mt-1">{nonCash.length} positions · {RISK_PROFILES.find((r) => r.id === state.riskProfile)?.label.toLowerCase()} risk</p>
        </div>
        <div className="grid grid-cols-4 gap-3">
          {[
            { label: "Positions", value: nonCash.length },
            { label: "Themes", value: [...new Set(nonCash.map((p) => p.theme))].length },
            { label: "Avg Conv.", value: `${avgConv}%`, color: "text-profit" },
            { label: "Cash", value: `${cashAlloc}%` },
          ].map(({ label, value, color }) => (
            <Card key={label} padding="sm" className="text-center">
              <p className={`font-heading text-xl font-bold ${color ?? ""}`}>{value}</p>
              <p className="text-text-secondary text-[10px] uppercase mt-1">{label}</p>
            </Card>
          ))}
        </div>
        <div>
          <p className="text-text-secondary text-[10px] uppercase tracking-widest mb-2">Allocation Strip</p>
          <div className="flex h-4 rounded-full overflow-hidden gap-px">
            {generated.map((p, i) => (
              <div key={p.symbol} style={{ width: `${p.allocation}%`, backgroundColor: p.symbol === "CASH" ? "#333" : stripColors[i % stripColors.length] }} title={`${p.symbol} ${p.allocation}%`} className="transition-all hover:opacity-80" />
            ))}
          </div>
        </div>
        <div className="space-y-3">
          {generated.map((pos) => (
            <Card key={pos.symbol} padding="md">
              <div className="flex items-start gap-4">
                <div className="w-12 h-12 rounded-lg bg-bg-elevated border border-border flex items-center justify-center shrink-0">
                  <span className="font-mono text-xs font-bold">{pos.symbol.length > 5 ? pos.symbol.slice(0, 4) : pos.symbol}</span>
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between">
                    <div><p className="font-heading font-bold text-sm">{pos.symbol}</p><p className="text-text-secondary text-xs">{pos.name}</p></div>
                    <div className="text-right"><p className="font-heading font-bold text-sm">{pos.allocation}%</p><p className="text-text-secondary text-xs">{pos.type}</p></div>
                  </div>
                  <div className="flex gap-2 mt-3">
                    <div className="bg-bg-elevated rounded-chip px-3 py-1.5"><p className="text-text-tertiary text-[10px] uppercase">Theme</p><p className="font-mono text-xs">{pos.theme}</p></div>
                    <div className="bg-bg-elevated rounded-chip px-3 py-1.5"><p className="text-text-tertiary text-[10px] uppercase">Entry</p><p className="font-mono text-xs">{pos.entryZone}</p></div>
                    <div className="bg-bg-elevated rounded-chip px-3 py-1.5"><p className="text-text-tertiary text-[10px] uppercase">Conv.</p><p className={`font-mono text-xs ${pos.conviction >= 85 ? "text-profit" : ""}`}>{pos.conviction}%</p></div>
                  </div>
                  <div className="mt-2 h-1 bg-bg-elevated rounded-full overflow-hidden">
                    <div className="h-full rounded-full" style={{ width: `${pos.conviction}%`, backgroundColor: pos.conviction >= 85 ? "#22c55e" : "#3b82f6" }} />
                  </div>
                </div>
              </div>
            </Card>
          ))}
        </div>
        <div className="flex gap-3 pb-4">
          <button onClick={onClose} className="flex-1 py-3 rounded-card border border-border text-text-secondary hover:border-text-tertiary transition-colors flex items-center justify-center gap-2">
            <Save size={15} /> Save & Exit
          </button>
          <button className="flex-1 py-3 rounded-card bg-white text-black font-heading font-semibold hover:bg-gray-200 transition-colors flex items-center justify-center gap-2">
            <Zap size={15} /> Activate Portfolio
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-xl mx-auto">
      <div className="h-1 bg-bg-elevated rounded-full mb-6 overflow-hidden">
        <div className="h-full bg-white rounded-full transition-all duration-300" style={{ width: `${((step + 1) / 5) * 100}%` }} />
      </div>
      <div className="flex items-center justify-between mb-6">
        <button onClick={step === 0 ? onClose : () => setStep((s) => s - 1)} className="flex items-center gap-1 text-text-secondary text-sm hover:text-text-primary transition-colors">
          <ArrowLeft size={14} /> Back
        </button>
        <span className="text-text-tertiary text-sm font-mono">{step + 1} / 5</span>
      </div>
      <div className="mb-8">
        {step === 0 && (
          <div className="space-y-4">
            <div><p className="text-text-secondary text-xs uppercase tracking-wider mb-1">Portfolio Builder</p><h2 className="font-heading text-2xl font-bold">What's your experience level?</h2></div>
            <div className="space-y-3">{EXPERIENCE_LEVELS.map((o) => <SelectOption key={o.id} value={o.id} label={o.label} desc={o.desc} selected={state.experience === o.id} onClick={() => setState((s) => ({ ...s, experience: o.id }))} />)}</div>
          </div>
        )}
        {step === 1 && (
          <div className="space-y-4">
            <div><p className="text-text-secondary text-xs uppercase tracking-wider mb-1">Portfolio Builder</p><h2 className="font-heading text-2xl font-bold">What's your risk tolerance?</h2></div>
            <div className="space-y-3">{RISK_PROFILES.map((o) => <SelectOption key={o.id} value={o.id} label={o.label} desc={o.desc} selected={state.riskProfile === o.id} onClick={() => setState((s) => ({ ...s, riskProfile: o.id }))} />)}</div>
          </div>
        )}
        {step === 2 && (
          <div className="space-y-4">
            <div><p className="text-text-secondary text-xs uppercase tracking-wider mb-1">Portfolio Builder</p><h2 className="font-heading text-2xl font-bold">Select your conviction themes</h2></div>
            <div className="grid grid-cols-2 gap-3">
              {THEMES.map((t) => (
                <button key={t} onClick={() => setState((s) => ({ ...s, themes: s.themes.includes(t) ? s.themes.filter((x) => x !== t) : [...s.themes, t] }))}
                  className={`text-left p-4 rounded-card border transition-all ${state.themes.includes(t) ? "border-profit bg-profit/5" : "border-border hover:border-text-tertiary"}`}>
                  <div className="flex items-center gap-2">
                    <div className={`w-4 h-4 rounded flex items-center justify-center ${state.themes.includes(t) ? "bg-profit" : "border border-text-tertiary"}`}>
                      {state.themes.includes(t) && <Check size={10} className="text-black" />}
                    </div>
                    <span className="font-heading text-sm font-medium">{t}</span>
                  </div>
                </button>
              ))}
            </div>
            <p className="text-text-tertiary text-xs text-center">{state.themes.length} themes selected</p>
          </div>
        )}
        {step === 3 && (
          <div className="space-y-4">
            <div><p className="text-text-secondary text-xs uppercase tracking-wider mb-1">Portfolio Builder</p><h2 className="font-heading text-2xl font-bold">Whose playbook inspires you?</h2></div>
            <div className="space-y-3">{FRAMEWORKS.map((o) => <SelectOption key={o.id} value={o.id} label={o.label} desc={o.desc} selected={state.framework === o.id} onClick={() => setState((s) => ({ ...s, framework: o.id }))} />)}</div>
          </div>
        )}
        {step === 4 && (
          <div className="space-y-4">
            <div><p className="text-text-secondary text-xs uppercase tracking-wider mb-1">Portfolio Builder</p><h2 className="font-heading text-2xl font-bold">Portfolio size?</h2></div>
            <div className="space-y-3">{PORTFOLIO_SIZES.map((o) => <SelectOption key={o.id} value={o.id} label={o.label} desc={o.desc} selected={state.portfolioSize === o.id} onClick={() => setState((s) => ({ ...s, portfolioSize: o.id }))} />)}</div>
          </div>
        )}
      </div>
      <button onClick={handleNext} disabled={!canNext}
        className={`w-full py-3.5 rounded-card font-heading font-semibold text-sm flex items-center justify-center gap-2 transition-all ${canNext ? "bg-white text-black hover:bg-gray-200" : "bg-bg-elevated text-text-tertiary cursor-not-allowed"}`}>
        {step === 4 ? <><Sparkles size={16} /> Generate Portfolio</> : <>Continue <ArrowRight size={14} /></>}
      </button>
    </div>
  );
}

// ─── Tool Modal ───────────────────────────────────────────

type ToolId = "compound" | "monte-carlo" | "tax";

function ToolModal({ tool, onClose }: { tool: ToolId; onClose: () => void }) {
  const titles: Record<ToolId, string> = {
    "compound": "Compound Calculator",
    "monte-carlo": "Monte Carlo Simulation",
    "tax": "Tax Optimizer",
  };
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto bg-bg-secondary border border-border rounded-card p-5 space-y-4">
        <div className="flex items-center justify-between sticky top-0 bg-bg-secondary pb-2 border-b border-border">
          <h3 className="font-heading text-lg font-bold">{titles[tool]}</h3>
          <button onClick={onClose} className="p-1 text-text-tertiary hover:text-text-primary transition-colors"><X size={18} /></button>
        </div>
        {tool === "compound" && <CompoundCalculator />}
        {tool === "monte-carlo" && <MonteCarloSim />}
        {tool === "tax" && <TaxOptimizer />}
      </div>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────

export default function PlanPage() {
  const [showBuilder, setShowBuilder] = useState(false);
  const [activeTool, setActiveTool] = useState<ToolId | null>(null);
  const [goals, setGoals] = useState<Goal[]>(DEFAULT_GOALS);
  const [addingGoal, setAddingGoal] = useState(false);
  const [newGoal, setNewGoal] = useState<Goal>({ id: "", title: "", target: 0, current: 0, icon: "Target", color: "#22c55e" });

  const updateGoal = useCallback((updated: Goal) => {
    setGoals((gs) => gs.map((g) => (g.id === updated.id ? updated : g)));
  }, []);

  if (showBuilder) {
    return (
      <div className="p-4 lg:p-8 max-w-7xl mx-auto animate-fade-in">
        <PortfolioBuilderWizard onClose={() => setShowBuilder(false)} />
      </div>
    );
  }

  const totalNetWorth = goals.reduce((s, g) => s + g.current, 0);
  const totalTarget = goals.reduce((s, g) => s + g.target, 0);
  const overallPct = totalTarget > 0 ? (totalNetWorth / totalTarget) * 100 : 0;

  return (
    <div className="p-4 lg:p-8 space-y-6 max-w-7xl mx-auto animate-fade-in">
      {activeTool && <ToolModal tool={activeTool} onClose={() => setActiveTool(null)} />}

      <header>
        <div className="flex items-center gap-3 mb-1">
          <Target size={20} className="text-profit" />
          <h1 className="font-heading text-2xl font-bold">Plan</h1>
        </div>
        <p className="text-text-secondary text-sm">
          Portfolio builder, goal tracking, and projection modeling
        </p>
      </header>

      {/* Portfolio Builder CTA */}
      <Card className="border-profit/30 hover:border-profit/60 transition-colors cursor-pointer group" onClick={() => setShowBuilder(true)}>
        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-xl bg-profit/10 flex items-center justify-center group-hover:bg-profit/20 transition-colors">
            <Sparkles size={24} className="text-profit" />
          </div>
          <div className="flex-1">
            <h2 className="font-heading text-lg font-bold">Portfolio Builder</h2>
            <p className="text-text-secondary text-sm">Create a personalized portfolio based on your risk profile, conviction themes, and investor framework.</p>
          </div>
          <ArrowRight size={20} className="text-text-tertiary group-hover:text-profit transition-colors" />
        </div>
      </Card>

      {/* Net Worth Quick Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <div className="flex items-center gap-2 mb-2"><Wallet size={14} className="text-profit" /><p className="text-text-secondary text-xs uppercase">Total Tracked</p></div>
          <p className="font-heading text-2xl font-bold font-mono">{totalNetWorth > 0 ? fmtDollar(totalNetWorth) : "--"}</p>
          <p className="text-text-tertiary text-[10px] mt-1">Sum of goal progress</p>
        </Card>
        <Card>
          <div className="flex items-center gap-2 mb-2"><Target size={14} className="text-blue-400" /><p className="text-text-secondary text-xs uppercase">Goals Progress</p></div>
          <p className="font-heading text-2xl font-bold font-mono">{overallPct > 0 ? fmtPct(overallPct) : "--"}</p>
          <p className="text-text-tertiary text-[10px] mt-1">Across all goals</p>
        </Card>
        <Card>
          <div className="flex items-center gap-2 mb-2"><TrendingUp size={14} className="text-profit" /><p className="text-text-secondary text-xs uppercase">Active Goals</p></div>
          <p className="font-heading text-2xl font-bold font-mono">{goals.length}</p>
          <p className="text-text-tertiary text-[10px] mt-1">Goals tracking</p>
        </Card>
        <Card>
          <div className="flex items-center gap-2 mb-2"><Calendar size={14} className="text-purple-400" /><p className="text-text-secondary text-xs uppercase">Completed</p></div>
          <p className="font-heading text-2xl font-bold font-mono">{goals.filter((g) => g.target > 0 && g.current >= g.target).length}</p>
          <p className="text-text-tertiary text-[10px] mt-1">Goals achieved</p>
        </Card>
      </div>

      {/* Financial Goals */}
      <section>
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-heading text-lg font-semibold">Financial Goals</h2>
          <button onClick={() => setAddingGoal(true)} className="flex items-center gap-1 text-sm text-text-secondary hover:text-text-primary transition-colors">
            <Plus size={14} /> Add Goal
          </button>
        </div>

        {addingGoal && (
          <Card className="mb-4">
            <div className="space-y-3">
              <h3 className="font-heading font-semibold text-sm">New Goal</h3>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] text-text-tertiary block mb-1">Goal Name</label>
                  <input
                    value={newGoal.title}
                    onChange={(e) => setNewGoal((g) => ({ ...g, title: e.target.value }))}
                    className="w-full bg-bg-elevated border border-border rounded px-2 py-1.5 font-heading text-sm focus:outline-none focus:border-white/30"
                    placeholder="e.g. Home Down Payment"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-text-tertiary block mb-1">Target Amount</label>
                  <input
                    type="number"
                    value={newGoal.target || ""}
                    onChange={(e) => setNewGoal((g) => ({ ...g, target: parseFloat(e.target.value) || 0 }))}
                    className="w-full bg-bg-elevated border border-border rounded px-2 py-1 font-mono text-sm focus:outline-none focus:border-white/30"
                    placeholder="100000"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-text-tertiary block mb-1">Current Amount</label>
                  <input
                    type="number"
                    value={newGoal.current || ""}
                    onChange={(e) => setNewGoal((g) => ({ ...g, current: parseFloat(e.target.value) || 0 }))}
                    className="w-full bg-bg-elevated border border-border rounded px-2 py-1 font-mono text-sm focus:outline-none focus:border-white/30"
                    placeholder="0"
                  />
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => {
                    if (newGoal.title) {
                      setGoals((gs) => [...gs, { ...newGoal, id: Date.now().toString() }]);
                      setNewGoal({ id: "", title: "", target: 0, current: 0, icon: "Target", color: "#22c55e" });
                      setAddingGoal(false);
                    }
                  }}
                  className="px-3 py-1.5 bg-white text-black text-xs rounded font-heading font-semibold flex items-center gap-1"
                >
                  <Check size={11} /> Save
                </button>
                <button onClick={() => setAddingGoal(false)} className="px-3 py-1.5 border border-border text-xs rounded text-text-secondary">Cancel</button>
              </div>
            </div>
          </Card>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {goals.map((goal) => (
            <GoalCard key={goal.id} goal={goal} onUpdate={updateGoal} />
          ))}
        </div>
      </section>

      {/* Planning Tools */}
      <section>
        <h2 className="font-heading text-lg font-semibold mb-4">Planning Tools</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {([
            { id: "compound" as ToolId, name: "Compound Calculator", desc: "Project growth with varying contributions and return rates. Computed from your inputs.", icon: Calculator },
            { id: "monte-carlo" as ToolId, name: "Monte Carlo Sim", desc: "1,000-run simulation of portfolio outcomes with confidence intervals. All math, no guessing.", icon: TrendingUp },
            { id: "tax" as ToolId, name: "Tax Optimizer", desc: "Identify tax-loss harvesting opportunities and analyze your realized gain/loss profile.", icon: Target },
          ]).map(({ id, name, desc, icon: Icon }) => (
            <Card
              key={id}
              className="hover:border-profit/40 transition-colors cursor-pointer group"
              onClick={() => setActiveTool(id)}
            >
              <div className="space-y-2">
                <Icon size={20} className="text-profit group-hover:scale-110 transition-transform" />
                <h3 className="font-heading font-semibold text-sm">{name}</h3>
                <p className="text-text-secondary text-xs">{desc}</p>
                <div className="flex items-center gap-1 text-profit text-[10px] group-hover:gap-2 transition-all">
                  <span>Open</span>
                  <ArrowRight size={10} />
                </div>
              </div>
            </Card>
          ))}
        </div>
      </section>
    </div>
  );
}
