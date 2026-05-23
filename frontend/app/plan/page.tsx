"use client";

import { useState, useCallback, useMemo } from "react";
import { Card } from "@/components/ui/Card";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import {
  DB,
  FALLBACK_PRICES,
  tColor,
  type Category,
  type EntryData,
} from "@/lib/concentration";
import {
  Target,
  TrendingUp,
  Calculator,
  ArrowLeft,
  ArrowRight,
  Check,
  Sparkles,
  Zap,
  BarChart3,
  DollarSign,
  Activity,
  ChevronDown,
  ChevronUp,
} from "lucide-react";

// ─── Types ───────────────────────────────────────────────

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

type ActiveTab = "builder" | "tax" | "compound" | "monte-carlo";

// ─── Configuration ───────────────────────────────────────

const RISK_PROFILES = [
  { id: "conservative", label: "Conservative", desc: "Capital preservation, low volatility.", color: "#3b82f6" },
  { id: "moderate", label: "Moderate", desc: "Balanced growth and protection.", color: "#8b5cf6" },
  { id: "aggressive", label: "Aggressive", desc: "Max growth, higher drawdowns.", color: "#22c55e" },
  { id: "speculative", label: "Speculative", desc: "High-conviction concentrated bets.", color: "#f59e0b" },
];

const EXPERIENCE_LEVELS = [
  { id: "beginner", label: "New to investing", desc: "Learning the ropes." },
  { id: "intermediate", label: "1-3 years", desc: "Comfortable with basics." },
  { id: "advanced", label: "3-10 years", desc: "Active portfolio management." },
  { id: "expert", label: "10+ years", desc: "Professional-grade strategies." },
];

const THEMES = [
  "AI & Machine Learning",
  "Semiconductors",
  "Space Economy",
  "Cybersecurity",
  "Energy & Commodities",
  "Digital Assets",
  "Biotech & Healthcare",
  "Macro & Global",
  "Clean Energy",
  "Fintech",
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
  { id: "25k_100k", label: "$25K - $100K", desc: "Balanced diversification." },
  { id: "100k_500k", label: "$100K - $500K", desc: "Full institutional allocation." },
  { id: "500k_plus", label: "$500K+", desc: "Multi-strategy." },
];

// ─── Portfolio Generation Logic ──────────────────────────

function generatePortfolio(state: WizardState): GeneratedPosition[] {
  const positions: GeneratedPosition[] = [];
  const themes = state.themes;
  const isAggressive = state.riskProfile === "aggressive" || state.riskProfile === "speculative";
  const isConservative = state.riskProfile === "conservative";

  const themePositions: Record<string, GeneratedPosition[]> = {
    "AI & Machine Learning": [
      { symbol: "NVDA", name: "Nvidia Corp.", allocation: 12, type: "Core", theme: "AI & Semis", entryZone: "$114-$118", conviction: 95 },
      { symbol: "PLTR", name: "Palantir Tech.", allocation: 8, type: "Core", theme: "AI Platform", entryZone: "$72-$80", conviction: 88 },
      { symbol: "MSFT", name: "Microsoft", allocation: 6, type: "Core", theme: "AI Platform", entryZone: "$380-$400", conviction: 86 },
    ],
    "Semiconductors": [
      { symbol: "AVGO", name: "Broadcom Inc.", allocation: 8, type: "Core", theme: "Semis Infra", entryZone: "$165-$180", conviction: 87 },
      { symbol: "AMD", name: "AMD Inc.", allocation: 6, type: "Growth", theme: "AI Compute", entryZone: "$145-$160", conviction: 82 },
      { symbol: "MU", name: "Micron", allocation: 5, type: "Core", theme: "Memory", entryZone: "$85-$95", conviction: 80 },
    ],
    "Cybersecurity": [
      { symbol: "CRWD", name: "CrowdStrike", allocation: 7, type: "Core", theme: "Cybersecurity", entryZone: "$385-$410", conviction: 85 },
      { symbol: "PANW", name: "Palo Alto Networks", allocation: 5, type: "Growth", theme: "Cybersecurity", entryZone: "$175-$190", conviction: 80 },
    ],
    "Space Economy": [
      { symbol: "LMT", name: "Lockheed Martin", allocation: 5, type: "Core", theme: "Defense/Space", entryZone: "$440-$460", conviction: 78 },
      { symbol: "RKLB", name: "Rocket Lab", allocation: 4, type: "Satellite", theme: "Space Launch", entryZone: "$22-$26", conviction: 72 },
    ],
    "Energy & Commodities": [
      { symbol: "XOM", name: "ExxonMobil", allocation: 6, type: "Core", theme: "Energy", entryZone: "$105-$115", conviction: 79 },
      { symbol: "GLD", name: "SPDR Gold Trust", allocation: 5, type: "Core", theme: "Commodities", entryZone: "$215-$225", conviction: 82 },
    ],
    "Digital Assets": [
      { symbol: "COIN", name: "Coinbase", allocation: 6, type: "Growth", theme: "Crypto Infra", entryZone: "$150-$175", conviction: 78 },
      { symbol: "HOOD", name: "Robinhood", allocation: 4, type: "Satellite", theme: "Crypto Brokerage", entryZone: "$60-$68", conviction: 72 },
    ],
    "Biotech & Healthcare": [
      { symbol: "JNJ", name: "Johnson & Johnson", allocation: 6, type: "Core", theme: "Pharma", entryZone: "$150-$160", conviction: 80 },
      { symbol: "UNH", name: "UnitedHealth", allocation: 5, type: "Core", theme: "Health Insurance", entryZone: "$500-$530", conviction: 83 },
    ],
    "Macro & Global": [
      { symbol: "VOO", name: "S&P 500 ETF", allocation: 10, type: "Index", theme: "Broad Market", entryZone: "$500-$520", conviction: 90 },
      { symbol: "JPM", name: "JPMorgan Chase", allocation: 5, type: "Core", theme: "Financials", entryZone: "$220-$240", conviction: 82 },
    ],
    "Clean Energy": [
      { symbol: "SMR", name: "NuScale Power", allocation: 4, type: "Satellite", theme: "Nuclear", entryZone: "$18-$24", conviction: 70 },
      { symbol: "XOM", name: "ExxonMobil", allocation: 5, type: "Core", theme: "Energy Trans.", entryZone: "$105-$115", conviction: 76 },
    ],
    "Fintech": [
      { symbol: "HOOD", name: "Robinhood", allocation: 5, type: "Growth", theme: "Brokerage", entryZone: "$60-$68", conviction: 74 },
      { symbol: "COIN", name: "Coinbase", allocation: 4, type: "Satellite", theme: "Crypto Infra", entryZone: "$150-$175", conviction: 73 },
    ],
  };

  // Always include broad market anchor
  positions.push({
    symbol: "VOO",
    name: "S&P 500 ETF",
    allocation: isConservative ? 25 : isAggressive ? 10 : 15,
    type: "Index",
    theme: "Broad Market",
    entryZone: "$500-$520",
    conviction: 90,
  });

  // Add theme positions, dedup by symbol
  const seen = new Set<string>(["VOO"]);
  for (const theme of themes) {
    const tp = themePositions[theme];
    if (tp) {
      for (const pos of tp) {
        if (!seen.has(pos.symbol)) {
          seen.add(pos.symbol);
          positions.push({ ...pos });
        }
      }
    }
  }

  // Cash reserve
  positions.push({
    symbol: "CASH",
    name: "Cash / T-Bills",
    allocation: 0,
    type: "Reserve",
    theme: "Liquidity",
    entryZone: "-",
    conviction: 100,
  });

  // Normalize to 100%
  const cashIdx = positions.findIndex((p) => p.symbol === "CASH");
  const totalNonCash = positions.filter((p) => p.symbol !== "CASH").reduce((s, p) => s + p.allocation, 0);

  if (totalNonCash >= 95) {
    const scale = 90 / totalNonCash;
    for (const pos of positions) {
      if (pos.symbol !== "CASH") {
        pos.allocation = Math.round(pos.allocation * scale);
      }
    }
    positions[cashIdx].allocation = 100 - positions.filter((p) => p.symbol !== "CASH").reduce((s, p) => s + p.allocation, 0);
  } else {
    positions[cashIdx].allocation = 100 - totalNonCash;
  }

  return positions.sort((a, b) => {
    if (a.symbol === "CASH") return 1;
    if (b.symbol === "CASH") return -1;
    return b.allocation - a.allocation;
  });
}

// ─── Reusable: Radio Option ─────────────────────────────

function RadioOption({
  selected,
  label,
  desc,
  onClick,
}: {
  selected: boolean;
  label: string;
  desc: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`w-full text-left p-4 rounded-card border transition-all ${
        selected ? "border-profit bg-profit/5" : "border-border hover:border-text-tertiary"
      }`}
    >
      <div className="flex items-center gap-3">
        <div
          className={`w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 transition-all ${
            selected ? "border-profit" : "border-text-tertiary"
          }`}
        >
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

// ─── Reusable: Step Header ──────────────────────────────

function StepHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="mb-1">
      <p className="text-text-secondary text-xs uppercase tracking-wider mb-1">Portfolio Builder</p>
      <h2 className="font-heading text-2xl font-bold">{title}</h2>
      <p className="text-text-secondary text-sm mt-1">{subtitle}</p>
    </div>
  );
}

// ─── Wizard Steps ────────────────────────────────────────

function StepExperience({ value, onChange }: { value: string | null; onChange: (v: string) => void }) {
  return (
    <div className="space-y-4">
      <StepHeader title="What's your experience level?" subtitle="This shapes position sizing and complexity." />
      <div className="space-y-3">
        {EXPERIENCE_LEVELS.map((opt) => (
          <RadioOption key={opt.id} selected={value === opt.id} label={opt.label} desc={opt.desc} onClick={() => onChange(opt.id)} />
        ))}
      </div>
    </div>
  );
}

function StepRisk({ value, onChange }: { value: string | null; onChange: (v: string) => void }) {
  return (
    <div className="space-y-4">
      <StepHeader title="What's your risk tolerance?" subtitle="Determines allocation balance and hedge sizing." />
      <div className="space-y-3">
        {RISK_PROFILES.map((opt) => (
          <RadioOption key={opt.id} selected={value === opt.id} label={opt.label} desc={opt.desc} onClick={() => onChange(opt.id)} />
        ))}
      </div>
    </div>
  );
}

function StepThemes({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const toggle = (theme: string) => {
    onChange(value.includes(theme) ? value.filter((t) => t !== theme) : [...value, theme]);
  };
  return (
    <div className="space-y-4">
      <StepHeader title="Select your conviction themes" subtitle="Choose all that apply." />
      <div className="grid grid-cols-2 gap-3">
        {THEMES.map((theme) => {
          const sel = value.includes(theme);
          return (
            <button
              key={theme}
              onClick={() => toggle(theme)}
              className={`text-left p-4 rounded-card border transition-all ${
                sel ? "border-profit bg-profit/5" : "border-border hover:border-text-tertiary"
              }`}
            >
              <div className="flex items-center gap-2">
                <div className={`w-4 h-4 rounded flex items-center justify-center transition-all ${sel ? "bg-profit" : "border border-text-tertiary"}`}>
                  {sel && <Check size={10} className="text-black" />}
                </div>
                <span className="font-heading text-sm font-medium">{theme}</span>
              </div>
            </button>
          );
        })}
      </div>
      <p className="text-text-tertiary text-xs text-center">{value.length} themes selected</p>
    </div>
  );
}

function StepFramework({ value, onChange }: { value: string | null; onChange: (v: string) => void }) {
  return (
    <div className="space-y-4">
      <StepHeader title="Whose playbook inspires you?" subtitle="We blend their strategic DNA into your portfolio." />
      <div className="space-y-3">
        {FRAMEWORKS.map((opt) => (
          <RadioOption key={opt.id} selected={value === opt.id} label={opt.label} desc={opt.desc} onClick={() => onChange(opt.id)} />
        ))}
      </div>
    </div>
  );
}

function StepSize({ value, onChange }: { value: string | null; onChange: (v: string) => void }) {
  return (
    <div className="space-y-4">
      <StepHeader title="Portfolio size?" subtitle="Determines min position sizes." />
      <div className="space-y-3">
        {PORTFOLIO_SIZES.map((opt) => (
          <RadioOption key={opt.id} selected={value === opt.id} label={opt.label} desc={opt.desc} onClick={() => onChange(opt.id)} />
        ))}
      </div>
    </div>
  );
}

// ─── Allocation strip colors ─────────────────────────────

const STRIP_COLORS = [
  "#22c55e", "#3b82f6", "#8b5cf6", "#f59e0b", "#ef4444",
  "#06b6d4", "#f97316", "#10b981", "#ec4899", "#6366f1",
  "#14b8a6", "#a855f7", "#eab308", "#0ea5e9",
];

// ─── Portfolio Result View ──────────────────────────────

function PortfolioResult({
  state,
  positions,
  onBack,
  onActivate,
  activated,
}: {
  state: WizardState;
  positions: GeneratedPosition[];
  onBack: () => void;
  onActivate: () => void;
  activated: boolean;
}) {
  const riskLabel = RISK_PROFILES.find((r) => r.id === state.riskProfile)?.label ?? "";
  const frameworkLabel = FRAMEWORKS.find((f) => f.id === state.framework)?.label ?? "";
  const totalPositions = positions.filter((p) => p.symbol !== "CASH").length;
  const avgConviction = Math.round(
    positions.filter((p) => p.symbol !== "CASH").reduce((s, p) => s + p.conviction, 0) / Math.max(totalPositions, 1)
  );
  const cashAlloc = positions.find((p) => p.symbol === "CASH")?.allocation ?? 0;
  const themeCount = [...new Set(positions.map((p) => p.theme))].length;

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center gap-3">
        <div className="w-3 h-3 rounded-full bg-profit animate-pulse" />
        <span className="text-text-secondary text-xs uppercase tracking-wider">Portfolio Generated</span>
      </div>

      <div>
        <h2 className="font-heading text-2xl font-bold">Your Lumare Portfolio</h2>
        <p className="text-text-secondary text-sm mt-1">
          {totalPositions} positions &middot; {riskLabel.toLowerCase()} risk &middot; {frameworkLabel.toLowerCase()} framework
        </p>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-4 gap-3">
        {[
          { val: String(totalPositions), label: "Positions" },
          { val: String(themeCount), label: "Themes" },
          { val: `${avgConviction}%`, label: "Avg Conv.", cls: "text-profit" },
          { val: `${cashAlloc}%`, label: "Cash" },
        ].map((s) => (
          <Card key={s.label} padding="sm">
            <p className={`font-heading text-xl font-bold text-center ${s.cls ?? ""}`}>{s.val}</p>
            <p className="text-text-secondary text-[10px] text-center uppercase">{s.label}</p>
          </Card>
        ))}
      </div>

      {/* Allocation Strip */}
      <div>
        <p className="text-text-secondary text-[10px] uppercase tracking-widest mb-2">Allocation Strip</p>
        <div className="flex h-4 rounded-full overflow-hidden gap-px">
          {positions.map((p, i) => (
            <div
              key={p.symbol}
              style={{
                width: `${p.allocation}%`,
                backgroundColor: p.symbol === "CASH" ? "#333" : STRIP_COLORS[i % STRIP_COLORS.length],
              }}
              title={`${p.symbol} ${p.allocation}%`}
              className="transition-all hover:opacity-80"
            />
          ))}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2">
          {positions.filter((p) => p.symbol !== "CASH").map((p, i) => (
            <div key={p.symbol} className="flex items-center gap-1.5">
              <div className="w-2 h-2 rounded-full" style={{ backgroundColor: STRIP_COLORS[i % STRIP_COLORS.length] }} />
              <span className="font-mono text-[10px] text-text-secondary">{p.symbol} {p.allocation}%</span>
            </div>
          ))}
        </div>
      </div>

      {/* Positions */}
      <div>
        <p className="text-text-secondary text-[10px] uppercase tracking-widest mb-3">Positions & Entry Zones</p>
        <div className="space-y-3">
          {positions.map((pos) => (
            <Card key={pos.symbol} padding="md">
              <div className="flex items-start gap-4">
                <div
                  className="w-12 h-12 rounded-lg border border-border flex items-center justify-center shrink-0"
                  style={{ backgroundColor: pos.symbol !== "CASH" ? `${tColor(pos.symbol)}15` : "var(--bg-elevated)" }}
                >
                  <span className="font-mono text-xs font-bold" style={{ color: tColor(pos.symbol) }}>
                    {pos.symbol.length > 5 ? pos.symbol.slice(0, 4) : pos.symbol}
                  </span>
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="font-heading font-bold text-sm">{pos.symbol}</p>
                      <p className="text-text-secondary text-xs">{pos.name}</p>
                    </div>
                    <div className="text-right">
                      <p className="font-heading font-bold text-sm">{pos.allocation}%</p>
                      <p className="text-text-secondary text-xs">{pos.type}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2 mt-3">
                    <div className="bg-bg-elevated rounded-chip px-3 py-1.5">
                      <p className="text-text-tertiary text-[10px] uppercase">Theme</p>
                      <p className="font-mono text-xs font-medium">{pos.theme}</p>
                    </div>
                    <div className="bg-bg-elevated rounded-chip px-3 py-1.5">
                      <p className="text-text-tertiary text-[10px] uppercase">Entry Zone</p>
                      <p className="font-mono text-xs font-medium">{pos.entryZone}</p>
                    </div>
                    <div className="bg-bg-elevated rounded-chip px-3 py-1.5">
                      <p className="text-text-tertiary text-[10px] uppercase">Conviction</p>
                      <p className={`font-mono text-xs font-medium ${pos.conviction >= 85 ? "text-profit" : pos.conviction >= 70 ? "text-text-primary" : "text-text-secondary"}`}>
                        {pos.conviction}%
                      </p>
                    </div>
                  </div>
                  <div className="mt-2 h-1 bg-bg-elevated rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${pos.conviction}%`,
                        backgroundColor: pos.conviction >= 85 ? "#22c55e" : pos.conviction >= 70 ? "#3b82f6" : "var(--text-tertiary)",
                      }}
                    />
                  </div>
                </div>
              </div>
            </Card>
          ))}
        </div>
      </div>

      {/* Actions */}
      <div className="flex gap-3 sticky bottom-4">
        <button
          onClick={onBack}
          className="flex-1 flex items-center justify-center gap-2 py-3 rounded-card border border-border text-text-secondary hover:border-text-tertiary transition-colors"
        >
          <ArrowLeft size={16} />
          Back to Wizard
        </button>
        <button
          onClick={onActivate}
          disabled={activated}
          className={`flex-1 flex items-center justify-center gap-2 py-3 rounded-card font-heading font-semibold transition-colors ${
            activated
              ? "bg-profit/20 text-profit border border-profit/30 cursor-default"
              : "bg-white text-black hover:bg-gray-200"
          }`}
        >
          {activated ? (
            <>
              <Check size={16} />
              Portfolio Activated
            </>
          ) : (
            <>
              <Zap size={16} />
              Activate Portfolio
            </>
          )}
        </button>
      </div>
    </div>
  );
}

// ─── Wizard Container ───────────────────────────────────

function PortfolioBuilderWizard({
  onClose,
  onActivate,
  activated,
}: {
  onClose: () => void;
  onActivate: (positions: GeneratedPosition[]) => void;
  activated: boolean;
}) {
  const [step, setStep] = useState(0);
  const [state, setState] = useState<WizardState>({
    riskProfile: null,
    capitalRange: null,
    themes: [],
    framework: null,
    portfolioSize: null,
    experience: null,
  });
  const [generated, setGenerated] = useState<GeneratedPosition[] | null>(null);

  const TOTAL_STEPS = 5;

  const canNext = (() => {
    switch (step) {
      case 0: return !!state.experience;
      case 1: return !!state.riskProfile;
      case 2: return state.themes.length > 0;
      case 3: return !!state.framework;
      case 4: return !!state.portfolioSize;
      default: return false;
    }
  })();

  const handleNext = () => {
    if (step === 4) {
      const pos = generatePortfolio(state);
      setGenerated(pos);
      setStep(5);
    } else {
      setStep(step + 1);
    }
  };

  const handleBack = () => {
    if (step === 5) {
      setGenerated(null);
      setStep(4);
    } else if (step > 0) {
      setStep(step - 1);
    }
  };

  if (step === 5 && generated) {
    return (
      <div className="max-w-2xl mx-auto">
        <PortfolioResult
          state={state}
          positions={generated}
          onBack={handleBack}
          onActivate={() => onActivate(generated)}
          activated={activated}
        />
      </div>
    );
  }

  return (
    <div className="max-w-xl mx-auto">
      <div className="h-1 bg-bg-elevated rounded-full mb-6 overflow-hidden">
        <div
          className="h-full bg-white rounded-full transition-all duration-300"
          style={{ width: `${((step + 1) / TOTAL_STEPS) * 100}%` }}
        />
      </div>

      <div className="flex items-center justify-between mb-6">
        <button
          onClick={step === 0 ? onClose : handleBack}
          className="flex items-center gap-1 text-text-secondary text-sm hover:text-text-primary transition-colors"
        >
          <ArrowLeft size={14} />
          Back
        </button>
        <span className="text-text-tertiary text-sm font-mono">{step + 1} / {TOTAL_STEPS}</span>
      </div>

      <div className="mb-8">
        {step === 0 && <StepExperience value={state.experience} onChange={(v) => setState((s) => ({ ...s, experience: v }))} />}
        {step === 1 && <StepRisk value={state.riskProfile} onChange={(v) => setState((s) => ({ ...s, riskProfile: v }))} />}
        {step === 2 && <StepThemes value={state.themes} onChange={(v) => setState((s) => ({ ...s, themes: v }))} />}
        {step === 3 && <StepFramework value={state.framework} onChange={(v) => setState((s) => ({ ...s, framework: v }))} />}
        {step === 4 && <StepSize value={state.portfolioSize} onChange={(v) => setState((s) => ({ ...s, portfolioSize: v }))} />}
      </div>

      <button
        onClick={handleNext}
        disabled={!canNext}
        className={`w-full py-3.5 rounded-card font-heading font-semibold text-sm flex items-center justify-center gap-2 transition-all ${
          canNext ? "bg-white text-black hover:bg-gray-200" : "bg-bg-elevated text-text-tertiary cursor-not-allowed"
        }`}
      >
        {step === 4 ? (
          <>
            <Sparkles size={16} />
            Generate Portfolio
          </>
        ) : (
          <>
            Continue
            <ArrowRight size={14} />
          </>
        )}
      </button>
    </div>
  );
}

// ─── Shared input component ─────────────────────────────

function NumInput({
  label,
  value,
  onChange,
  prefix,
  suffix,
  min,
  max,
  step,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  prefix?: string;
  suffix?: string;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <div>
      <label className="text-text-secondary text-xs uppercase tracking-wider block mb-1.5">{label}</label>
      <div className="flex items-center gap-1 bg-bg-elevated border border-border rounded-card px-3 py-2">
        {prefix && <span className="text-text-tertiary text-sm">{prefix}</span>}
        <input
          type="number"
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          min={min}
          max={max}
          step={step}
          className="bg-transparent text-text-primary font-mono text-sm w-full outline-none"
        />
        {suffix && <span className="text-text-tertiary text-sm">{suffix}</span>}
      </div>
    </div>
  );
}

// ─── Tax Optimizer ──────────────────────────────────────

interface TaxPosition {
  symbol: string;
  costBasis: number;
  currentPrice: number;
  shares: number;
  holdingMonths: number;
}

function TaxOptimizer() {
  const [shortRate, setShortRate] = useState(37);
  const [longRate, setLongRate] = useState(20);
  const [positions, setPositions] = useState<TaxPosition[]>(() => {
    const symbols = ["NVDA", "MSFT", "AMZN", "TSLA", "CRWD", "RKLB", "GLD", "MU"];
    return symbols.map((s) => ({
      symbol: s,
      costBasis: FALLBACK_PRICES[s] ? Math.round(FALLBACK_PRICES[s] * 0.85) : 100,
      currentPrice: FALLBACK_PRICES[s] ?? 100,
      shares: 10,
      holdingMonths: s === "NVDA" || s === "MSFT" ? 14 : 8,
    }));
  });
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);

  const updatePos = (idx: number, field: keyof TaxPosition, val: number) => {
    setPositions((prev) => prev.map((p, i) => (i === idx ? { ...p, [field]: val } : p)));
  };

  const addPosition = () => {
    setPositions((prev) => [
      ...prev,
      { symbol: "NEW", costBasis: 100, currentPrice: 100, shares: 10, holdingMonths: 6 },
    ]);
  };

  const removePosition = (idx: number) => {
    setPositions((prev) => prev.filter((_, i) => i !== idx));
  };

  const analysis = useMemo(() => {
    const rows = positions.map((p) => {
      const unrealized = (p.currentPrice - p.costBasis) * p.shares;
      const isLongTerm = p.holdingMonths >= 12;
      const rate = isLongTerm ? longRate : shortRate;
      const taxLiability = unrealized > 0 ? unrealized * (rate / 100) : 0;
      return { ...p, unrealized, isLongTerm, rate, taxLiability };
    });

    const totalGains = rows.filter((r) => r.unrealized > 0).reduce((s, r) => s + r.unrealized, 0);
    const totalLosses = rows.filter((r) => r.unrealized < 0).reduce((s, r) => s + Math.abs(r.unrealized), 0);
    const grossTax = rows.reduce((s, r) => s + r.taxLiability, 0);
    const harvestCandidates = rows.filter((r) => r.unrealized < 0);
    const harvestableAmount = totalLosses;
    const offsetAmount = Math.min(harvestableAmount, totalGains);
    const avgGainRate = totalGains > 0
      ? rows.filter((r) => r.unrealized > 0).reduce((s, r) => s + r.rate * r.unrealized, 0) / totalGains
      : 0;
    const estimatedSavings = offsetAmount * (avgGainRate / 100);
    const netTax = Math.max(0, grossTax - estimatedSavings);

    return { rows, totalGains, totalLosses, grossTax, harvestCandidates, harvestableAmount, estimatedSavings, netTax };
  }, [positions, shortRate, longRate]);

  const fmt = (n: number) => {
    const sign = n >= 0 ? "" : "-";
    return `${sign}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <h2 className="font-heading text-xl font-bold">Tax Optimizer</h2>
        <p className="text-text-secondary text-sm mt-1">Analyze unrealized gains, estimate tax liability, and find harvesting opportunities.</p>
      </div>

      {/* Tax Rates */}
      <Card padding="md">
        <p className="text-text-secondary text-[10px] uppercase tracking-widest mb-3">Tax Rates</p>
        <div className="grid grid-cols-2 gap-4">
          <NumInput label="Short-term rate" value={shortRate} onChange={setShortRate} suffix="%" min={0} max={100} />
          <NumInput label="Long-term rate" value={longRate} onChange={setLongRate} suffix="%" min={0} max={100} />
        </div>
      </Card>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card padding="sm">
          <p className="text-text-secondary text-[10px] uppercase text-center">Total Gains</p>
          <p className="font-heading text-lg font-bold text-center text-profit font-mono">{fmt(analysis.totalGains)}</p>
        </Card>
        <Card padding="sm">
          <p className="text-text-secondary text-[10px] uppercase text-center">Total Losses</p>
          <p className="font-heading text-lg font-bold text-center text-loss font-mono">{fmt(-analysis.totalLosses)}</p>
        </Card>
        <Card padding="sm">
          <p className="text-text-secondary text-[10px] uppercase text-center">Gross Tax</p>
          <p className="font-heading text-lg font-bold text-center text-text-primary font-mono">{fmt(analysis.grossTax)}</p>
        </Card>
        <Card padding="sm">
          <p className="text-text-secondary text-[10px] uppercase text-center">Net Tax</p>
          <p className="font-heading text-lg font-bold text-center text-profit font-mono">{fmt(analysis.netTax)}</p>
        </Card>
      </div>

      {/* Harvest Opportunity */}
      {analysis.harvestCandidates.length > 0 && (
        <Card padding="md" className="border-profit/30">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-lg bg-profit/10 flex items-center justify-center shrink-0">
              <DollarSign size={18} className="text-profit" />
            </div>
            <div>
              <p className="font-heading font-bold text-sm">Tax-Loss Harvesting Opportunity</p>
              <p className="text-text-secondary text-xs mt-1">
                {analysis.harvestCandidates.length} position{analysis.harvestCandidates.length > 1 ? "s" : ""} with
                unrealized losses totaling {fmt(-analysis.harvestableAmount)}.
                Harvesting could offset gains and save an estimated <span className="text-profit font-semibold">{fmt(analysis.estimatedSavings)}</span> in taxes.
              </p>
              <div className="flex flex-wrap gap-2 mt-2">
                {analysis.harvestCandidates.map((c) => (
                  <span key={c.symbol} className="bg-loss/10 text-loss rounded-chip px-2 py-1 font-mono text-xs">
                    {c.symbol} {fmt(c.unrealized)}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* Positions Table */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <p className="text-text-secondary text-[10px] uppercase tracking-widest">Positions</p>
          <button
            onClick={addPosition}
            className="flex items-center gap-1 text-text-secondary text-xs hover:text-text-primary transition-colors"
          >
            <span className="text-lg leading-none">+</span> Add Position
          </button>
        </div>
        <div className="space-y-2">
          {analysis.rows.map((row, idx) => (
            <Card key={idx} padding="none" className="overflow-hidden">
              <button
                onClick={() => setExpandedIdx(expandedIdx === idx ? null : idx)}
                className="w-full flex items-center justify-between p-4 text-left"
              >
                <div className="flex items-center gap-3">
                  <div
                    className="w-10 h-10 rounded-lg border border-border flex items-center justify-center"
                    style={{ backgroundColor: `${tColor(row.symbol)}15` }}
                  >
                    <span className="font-mono text-xs font-bold" style={{ color: tColor(row.symbol) }}>{row.symbol}</span>
                  </div>
                  <div>
                    <p className="font-heading font-semibold text-sm">{row.symbol}</p>
                    <p className="text-text-tertiary text-xs">{row.shares} shares &middot; {row.isLongTerm ? "Long-term" : "Short-term"} ({row.holdingMonths}mo)</p>
                  </div>
                </div>
                <div className="flex items-center gap-4">
                  <div className="text-right">
                    <p className={`font-mono text-sm font-bold ${row.unrealized >= 0 ? "text-profit" : "text-loss"}`}>{fmt(row.unrealized)}</p>
                    <p className="text-text-tertiary text-xs">Tax: {fmt(row.taxLiability)}</p>
                  </div>
                  {expandedIdx === idx ? <ChevronUp size={14} className="text-text-tertiary" /> : <ChevronDown size={14} className="text-text-tertiary" />}
                </div>
              </button>
              {expandedIdx === idx && (
                <div className="px-4 pb-4 pt-0 border-t border-border">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-3">
                    <div>
                      <label className="text-text-tertiary text-[10px] uppercase block mb-1">Symbol</label>
                      <input
                        type="text"
                        value={positions[idx].symbol}
                        onChange={(e) => {
                          const val = e.target.value.toUpperCase();
                          setPositions((prev) => prev.map((p, i) => (i === idx ? { ...p, symbol: val, currentPrice: FALLBACK_PRICES[val] ?? p.currentPrice } : p)));
                        }}
                        className="bg-bg-elevated border border-border rounded-card px-3 py-2 font-mono text-sm w-full outline-none text-text-primary"
                      />
                    </div>
                    <NumInput label="Cost Basis" value={positions[idx].costBasis} onChange={(v) => updatePos(idx, "costBasis", v)} prefix="$" />
                    <NumInput label="Current Price" value={positions[idx].currentPrice} onChange={(v) => updatePos(idx, "currentPrice", v)} prefix="$" />
                    <NumInput label="Shares" value={positions[idx].shares} onChange={(v) => updatePos(idx, "shares", v)} min={0} />
                    <NumInput label="Holding (months)" value={positions[idx].holdingMonths} onChange={(v) => updatePos(idx, "holdingMonths", v)} min={0} />
                  </div>
                  <button
                    onClick={() => removePosition(idx)}
                    className="text-loss text-xs mt-3 hover:underline"
                  >
                    Remove position
                  </button>
                </div>
              )}
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}

// ─── Compound Calculator ────────────────────────────────

function CompoundCalculator() {
  const [initial, setInitial] = useState(10000);
  const [monthly, setMonthly] = useState(500);
  const [annualReturn, setAnnualReturn] = useState(10);
  const [years, setYears] = useState(20);

  const results = useMemo(() => {
    const monthlyRate = annualReturn / 100 / 12;
    const yearlyData: { year: number; balance: number; contributions: number; returns: number }[] = [];
    let balance = initial;
    let totalContributions = initial;

    for (let y = 1; y <= years; y++) {
      for (let m = 0; m < 12; m++) {
        balance = balance * (1 + monthlyRate) + monthly;
        totalContributions += monthly;
      }
      yearlyData.push({
        year: y,
        balance: Math.round(balance),
        contributions: Math.round(totalContributions),
        returns: Math.round(balance - totalContributions),
      });
    }

    const finalBalance = Math.round(balance);
    const finalContributions = Math.round(totalContributions);
    const totalReturns = finalBalance - finalContributions;

    return { finalBalance, finalContributions, totalReturns, yearlyData };
  }, [initial, monthly, annualReturn, years]);

  const fmt = (n: number) => `$${n.toLocaleString("en-US")}`;
  const maxBalance = results.yearlyData.length > 0 ? results.yearlyData[results.yearlyData.length - 1].balance : 1;

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <h2 className="font-heading text-xl font-bold">Compound Calculator</h2>
        <p className="text-text-secondary text-sm mt-1">Project long-term growth with compound interest.</p>
      </div>

      {/* Inputs */}
      <Card padding="md">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <NumInput label="Initial Investment" value={initial} onChange={setInitial} prefix="$" min={0} step={1000} />
          <NumInput label="Monthly Contribution" value={monthly} onChange={setMonthly} prefix="$" min={0} step={100} />
          <NumInput label="Annual Return" value={annualReturn} onChange={setAnnualReturn} suffix="%" min={-50} max={100} step={0.5} />
          <NumInput label="Time Horizon" value={years} onChange={setYears} suffix="yrs" min={1} max={50} />
        </div>
      </Card>

      {/* Summary */}
      <div className="grid grid-cols-3 gap-3">
        <Card padding="sm">
          <p className="text-text-secondary text-[10px] uppercase text-center">Final Value</p>
          <p className="font-heading text-lg font-bold text-center text-profit font-mono">{fmt(results.finalBalance)}</p>
        </Card>
        <Card padding="sm">
          <p className="text-text-secondary text-[10px] uppercase text-center">Contributions</p>
          <p className="font-heading text-lg font-bold text-center font-mono">{fmt(results.finalContributions)}</p>
        </Card>
        <Card padding="sm">
          <p className="text-text-secondary text-[10px] uppercase text-center">Total Returns</p>
          <p className={`font-heading text-lg font-bold text-center font-mono ${results.totalReturns >= 0 ? "text-profit" : "text-loss"}`}>
            {fmt(results.totalReturns)}
          </p>
        </Card>
      </div>

      {/* Growth Visualization */}
      <Card padding="md">
        <p className="text-text-secondary text-[10px] uppercase tracking-widest mb-4">Growth Curve</p>
        <div className="flex items-end gap-[2px] h-48">
          {results.yearlyData.map((d) => {
            const contribPct = (d.contributions / maxBalance) * 100;
            const returnsPct = (d.returns / maxBalance) * 100;
            return (
              <div key={d.year} className="flex-1 flex flex-col justify-end h-full group relative">
                <div className="absolute bottom-full mb-2 left-1/2 -translate-x-1/2 bg-bg-card border border-border rounded-card px-2 py-1 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none whitespace-nowrap z-10">
                  <p className="font-mono text-[10px] text-text-primary">Year {d.year}</p>
                  <p className="font-mono text-[10px] text-profit">{fmt(d.balance)}</p>
                </div>
                <div
                  className="w-full rounded-t-sm transition-all"
                  style={{ height: `${Math.max(returnsPct, 0)}%`, backgroundColor: "#22c55e" }}
                />
                <div
                  className="w-full transition-all"
                  style={{ height: `${contribPct}%`, backgroundColor: "#3b82f6" }}
                />
              </div>
            );
          })}
        </div>
        <div className="flex items-center justify-center gap-6 mt-3">
          <div className="flex items-center gap-1.5">
            <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: "#3b82f6" }} />
            <span className="text-text-secondary text-xs">Contributions</span>
          </div>
          <div className="flex items-center gap-1.5">
            <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: "#22c55e" }} />
            <span className="text-text-secondary text-xs">Returns</span>
          </div>
        </div>
      </Card>

      {/* Year-by-Year Table */}
      <Card padding="none">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-border">
                <th className="text-left text-text-tertiary text-[10px] uppercase tracking-wider px-4 py-3">Year</th>
                <th className="text-right text-text-tertiary text-[10px] uppercase tracking-wider px-4 py-3">Balance</th>
                <th className="text-right text-text-tertiary text-[10px] uppercase tracking-wider px-4 py-3">Contributions</th>
                <th className="text-right text-text-tertiary text-[10px] uppercase tracking-wider px-4 py-3">Returns</th>
              </tr>
            </thead>
            <tbody>
              {results.yearlyData.map((d) => (
                <tr key={d.year} className="border-b border-border/50 hover:bg-bg-elevated/50 transition-colors">
                  <td className="px-4 py-2.5 font-mono text-xs">{d.year}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-right font-semibold">{fmt(d.balance)}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-right text-text-secondary">{fmt(d.contributions)}</td>
                  <td className={`px-4 py-2.5 font-mono text-xs text-right ${d.returns >= 0 ? "text-profit" : "text-loss"}`}>{fmt(d.returns)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

// ─── Monte Carlo Simulation ─────────────────────────────

function MonteCarloSim() {
  const [initialCapital, setInitialCapital] = useState(50000);
  const [expectedReturn, setExpectedReturn] = useState(10);
  const [volatility, setVolatility] = useState(18);
  const [horizon, setHorizon] = useState(10);
  const [numSims, setNumSims] = useState(100);
  const [results, setResults] = useState<{
    percentiles: { p5: number[]; p10: number[]; p25: number[]; p50: number[]; p75: number[]; p90: number[]; p95: number[] };
    finalValues: number[];
  } | null>(null);

  const runSimulation = useCallback(() => {
    const mu = expectedReturn / 100;
    const sigma = volatility / 100;
    const dt = 1; // annual steps
    const allPaths: number[][] = [];

    // Box-Muller for normal random
    const randn = () => {
      let u = 0, v = 0;
      while (u === 0) u = Math.random();
      while (v === 0) v = Math.random();
      return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
    };

    for (let s = 0; s < numSims; s++) {
      const path = [initialCapital];
      for (let t = 1; t <= horizon; t++) {
        const prev = path[t - 1];
        const drift = (mu - 0.5 * sigma * sigma) * dt;
        const diffusion = sigma * Math.sqrt(dt) * randn();
        path.push(prev * Math.exp(drift + diffusion));
      }
      allPaths.push(path);
    }

    // Calculate percentiles at each time step
    const percentile = (arr: number[], p: number) => {
      const sorted = [...arr].sort((a, b) => a - b);
      const idx = Math.floor(sorted.length * (p / 100));
      return sorted[Math.min(idx, sorted.length - 1)];
    };

    const pKeys = [5, 10, 25, 50, 75, 90, 95] as const;
    const percentiles: Record<string, number[]> = { p5: [], p10: [], p25: [], p50: [], p75: [], p90: [], p95: [] };

    for (let t = 0; t <= horizon; t++) {
      const vals = allPaths.map((p) => p[t]);
      for (const pk of pKeys) {
        percentiles[`p${pk}`].push(percentile(vals, pk));
      }
    }

    const finalValues = allPaths.map((p) => p[horizon]);

    setResults({
      percentiles: percentiles as { p5: number[]; p10: number[]; p25: number[]; p50: number[]; p75: number[]; p90: number[]; p95: number[] },
      finalValues,
    });
  }, [initialCapital, expectedReturn, volatility, horizon, numSims]);

  const fmt = (n: number) => {
    if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `$${(n / 1_000).toFixed(0)}K`;
    return `$${Math.round(n).toLocaleString()}`;
  };

  const probProfit = results
    ? Math.round((results.finalValues.filter((v) => v > initialCapital).length / results.finalValues.length) * 100)
    : 0;

  // Visualization dimensions
  const VIS_H = 220;

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <h2 className="font-heading text-xl font-bold">Monte Carlo Simulation</h2>
        <p className="text-text-secondary text-sm mt-1">Run randomized simulations to visualize the cone of outcomes.</p>
      </div>

      {/* Inputs */}
      <Card padding="md">
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          <NumInput label="Initial Capital" value={initialCapital} onChange={setInitialCapital} prefix="$" min={0} step={5000} />
          <NumInput label="Expected Return" value={expectedReturn} onChange={setExpectedReturn} suffix="%" min={-50} max={100} step={0.5} />
          <NumInput label="Volatility" value={volatility} onChange={setVolatility} suffix="%" min={1} max={100} step={1} />
          <NumInput label="Time Horizon" value={horizon} onChange={setHorizon} suffix="yrs" min={1} max={50} />
          <NumInput label="Simulations" value={numSims} onChange={setNumSims} min={10} max={1000} step={10} />
        </div>
        <button
          onClick={runSimulation}
          className="mt-4 w-full py-3 rounded-card bg-white text-black font-heading font-semibold text-sm hover:bg-gray-200 transition-colors flex items-center justify-center gap-2"
        >
          <Activity size={16} />
          Run {numSims} Simulations
        </button>
      </Card>

      {results && (
        <>
          {/* Summary */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Card padding="sm">
              <p className="text-text-secondary text-[10px] uppercase text-center">Median (P50)</p>
              <p className="font-heading text-lg font-bold text-center font-mono">{fmt(results.percentiles.p50[horizon])}</p>
            </Card>
            <Card padding="sm">
              <p className="text-text-secondary text-[10px] uppercase text-center">Worst Case (P5)</p>
              <p className="font-heading text-lg font-bold text-center text-loss font-mono">{fmt(results.percentiles.p5[horizon])}</p>
            </Card>
            <Card padding="sm">
              <p className="text-text-secondary text-[10px] uppercase text-center">Best Case (P95)</p>
              <p className="font-heading text-lg font-bold text-center text-profit font-mono">{fmt(results.percentiles.p95[horizon])}</p>
            </Card>
            <Card padding="sm">
              <p className="text-text-secondary text-[10px] uppercase text-center">Prob. of Profit</p>
              <p className={`font-heading text-lg font-bold text-center font-mono ${probProfit >= 50 ? "text-profit" : "text-loss"}`}>{probProfit}%</p>
            </Card>
          </div>

          {/* Outcome Cone Visualization */}
          <Card padding="md">
            <p className="text-text-secondary text-[10px] uppercase tracking-widest mb-4">Outcome Cone ({numSims} simulations)</p>
            <div className="relative" style={{ height: VIS_H }}>
              {(() => {
                // Find global min/max for scaling
                const allVals = [
                  ...results.percentiles.p5,
                  ...results.percentiles.p95,
                ];
                const minVal = Math.min(...allVals) * 0.9;
                const maxVal = Math.max(...allVals) * 1.1;
                const range = maxVal - minVal || 1;
                const steps = horizon + 1;
                const stepW = 100 / (steps - 1);

                const toY = (val: number) => VIS_H - ((val - minVal) / range) * VIS_H;

                // Build band paths (using percentile pairs)
                const bands: { top: string; bottom: string; color: string; label: string }[] = [
                  { top: "p90", bottom: "p10", color: "rgba(59,130,246,0.08)", label: "P10-P90" },
                  { top: "p75", bottom: "p25", color: "rgba(59,130,246,0.15)", label: "P25-P75" },
                ];

                return (
                  <svg viewBox={`0 0 100 ${VIS_H}`} preserveAspectRatio="none" className="w-full h-full">
                    {/* P5-P95 band */}
                    <polygon
                      points={[
                        ...results.percentiles.p95.map((v, i) => `${i * stepW},${toY(v)}`),
                        ...results.percentiles.p5.map((v, i) => `${(steps - 1 - i) * stepW},${toY(v)}`).reverse(),
                      ].join(" ")}
                      fill="rgba(59,130,246,0.05)"
                    />
                    {bands.map((band) => {
                      const topVals = results.percentiles[band.top as keyof typeof results.percentiles];
                      const botVals = results.percentiles[band.bottom as keyof typeof results.percentiles];
                      return (
                        <polygon
                          key={band.label}
                          points={[
                            ...topVals.map((v, i) => `${i * stepW},${toY(v)}`),
                            ...[...botVals].reverse().map((v, i) => `${(steps - 1 - i) * stepW},${toY(v)}`),
                          ].join(" ")}
                          fill={band.color}
                        />
                      );
                    })}
                    {/* Median line */}
                    <polyline
                      points={results.percentiles.p50.map((v, i) => `${i * stepW},${toY(v)}`).join(" ")}
                      fill="none"
                      stroke="#3b82f6"
                      strokeWidth="0.5"
                    />
                    {/* Initial capital line */}
                    <line
                      x1="0"
                      y1={toY(initialCapital)}
                      x2="100"
                      y2={toY(initialCapital)}
                      stroke="var(--text-tertiary)"
                      strokeWidth="0.2"
                      strokeDasharray="1,1"
                    />
                  </svg>
                );
              })()}
              {/* Y-axis labels */}
              <div className="absolute top-0 left-0 text-[9px] font-mono text-text-tertiary">
                {fmt(Math.max(...results.percentiles.p95) * 1.1)}
              </div>
              <div className="absolute bottom-0 left-0 text-[9px] font-mono text-text-tertiary">
                {fmt(Math.min(...results.percentiles.p5) * 0.9)}
              </div>
            </div>
            <div className="flex items-center justify-between mt-2">
              <span className="text-text-tertiary text-[10px] font-mono">Year 0</span>
              <span className="text-text-tertiary text-[10px] font-mono">Year {horizon}</span>
            </div>
            <div className="flex items-center justify-center gap-6 mt-3">
              {[
                { label: "P10-P90", color: "rgba(59,130,246,0.15)" },
                { label: "P25-P75", color: "rgba(59,130,246,0.3)" },
                { label: "Median", color: "#3b82f6" },
              ].map((l) => (
                <div key={l.label} className="flex items-center gap-1.5">
                  <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: l.color }} />
                  <span className="text-text-secondary text-xs">{l.label}</span>
                </div>
              ))}
            </div>
          </Card>

          {/* Distribution Summary */}
          <Card padding="md">
            <p className="text-text-secondary text-[10px] uppercase tracking-widest mb-3">Final Value Distribution (Year {horizon})</p>
            <div className="space-y-2">
              {(["p5", "p10", "p25", "p50", "p75", "p90", "p95"] as const).map((k) => {
                const label = k.toUpperCase().replace("P", "P");
                const val = results.percentiles[k][horizon];
                const pct = ((val - initialCapital) / initialCapital) * 100;
                const maxFinal = results.percentiles.p95[horizon];
                const barW = Math.max(5, (val / maxFinal) * 100);
                return (
                  <div key={k} className="flex items-center gap-3">
                    <span className="text-text-tertiary text-xs font-mono w-8 text-right">{label}</span>
                    <div className="flex-1 h-5 bg-bg-elevated rounded-sm overflow-hidden relative">
                      <div
                        className="h-full rounded-sm transition-all"
                        style={{
                          width: `${barW}%`,
                          backgroundColor: k === "p50" ? "#3b82f6" : pct >= 0 ? "#22c55e20" : "#e0525220",
                        }}
                      />
                    </div>
                    <span className="font-mono text-xs w-20 text-right">{fmt(val)}</span>
                    <span className={`font-mono text-xs w-16 text-right ${pct >= 0 ? "text-profit" : "text-loss"}`}>
                      {pct >= 0 ? "+" : ""}{pct.toFixed(0)}%
                    </span>
                  </div>
                );
              })}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

// ─── Tab Navigation ─────────────────────────────────────

const TABS: { id: ActiveTab; label: string; icon: typeof Sparkles }[] = [
  { id: "builder", label: "Portfolio Builder", icon: Sparkles },
  { id: "tax", label: "Tax Optimizer", icon: DollarSign },
  { id: "compound", label: "Compound Calc", icon: Calculator },
  { id: "monte-carlo", label: "Monte Carlo", icon: BarChart3 },
];

// ─── Main Page ──────────────────────────────────────────

export default function PlanPage() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("builder");
  const [showWizard, setShowWizard] = useState(false);
  const [activated, setActivated] = useState(false);

  // Concentration localStorage keys
  const [, setConcentrationPositions] = useLocalStorage<Record<string, number>>("lumare:concentration:positions", {});
  const [, setConcentrationCategories] = useLocalStorage<Category[]>("lumare:concentration:categories", []);
  const [, setConcentrationEntries] = useLocalStorage<Record<string, EntryData>>("lumare:concentration:entries", {});

  const handleActivate = useCallback(
    (positions: GeneratedPosition[]) => {
      // Convert generated positions to concentration map format
      const posMap: Record<string, number> = {};
      const entryMap: Record<string, EntryData> = {};
      const catTickers: string[] = [];

      for (const pos of positions) {
        if (pos.symbol === "CASH") continue;
        // Only use symbols that exist in DB or FALLBACK_PRICES
        const knownSymbol = pos.symbol in DB || pos.symbol in FALLBACK_PRICES;
        if (!knownSymbol) continue;

        posMap[pos.symbol] = pos.allocation;
        catTickers.push(pos.symbol);

        // Parse entry zone for entry price
        const entryMatch = pos.entryZone.match(/\$([0-9,.]+)/);
        const entryPrice = entryMatch ? parseFloat(entryMatch[1].replace(",", "")) : FALLBACK_PRICES[pos.symbol] ?? 100;
        const currentPrice = FALLBACK_PRICES[pos.symbol] ?? entryPrice;

        entryMap[pos.symbol] = {
          shares: Math.max(1, Math.round(1000 / currentPrice)),
          entry: entryPrice,
          stop: Math.round(entryPrice * 0.88),
          target: Math.round(entryPrice * 1.3),
          note: `${pos.type} position. ${pos.theme}. Conviction: ${pos.conviction}%.`,
        };
      }

      // Group into categories
      const categories: Category[] = [];
      const core = catTickers.filter((t) => {
        const pos = positions.find((p) => p.symbol === t);
        return pos?.type === "Core" || pos?.type === "Index";
      });
      const growth = catTickers.filter((t) => {
        const pos = positions.find((p) => p.symbol === t);
        return pos?.type === "Growth";
      });
      const satellite = catTickers.filter((t) => {
        const pos = positions.find((p) => p.symbol === t);
        return pos?.type === "Satellite";
      });

      if (core.length > 0) categories.push({ id: "core", label: "Core Holdings", tickers: core });
      if (growth.length > 0) categories.push({ id: "growth", label: "Growth", tickers: growth });
      if (satellite.length > 0) categories.push({ id: "satellite", label: "Satellite", tickers: satellite });

      setConcentrationPositions(posMap);
      setConcentrationCategories(categories);
      setConcentrationEntries(entryMap);
      setActivated(true);
    },
    [setConcentrationPositions, setConcentrationCategories, setConcentrationEntries]
  );

  return (
    <div className="p-4 lg:p-8 max-w-7xl mx-auto animate-fade-in">
      {/* Header */}
      <header className="mb-6">
        <div className="flex items-center gap-3 mb-1">
          <Target size={20} className="text-emerald-500" />
          <h1 className="font-heading text-2xl font-bold">Plan</h1>
        </div>
        <p className="text-text-secondary text-sm">
          Portfolio builder, tax optimization, and projection modeling
        </p>
      </header>

      {/* Tab Navigation */}
      <div className="flex gap-1 mb-6 bg-bg-card border border-border rounded-card p-1 overflow-x-auto">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => {
                setActiveTab(tab.id);
                if (tab.id === "builder") setShowWizard(false);
              }}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-heading font-medium whitespace-nowrap transition-all ${
                active
                  ? "bg-bg-elevated text-text-primary"
                  : "text-text-tertiary hover:text-text-secondary"
              }`}
            >
              <Icon size={14} />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      {activeTab === "builder" && !showWizard && (
        <div className="space-y-6 animate-fade-in">
          {/* Builder CTA */}
          <Card
            className="border-profit/30 hover:border-profit/60 transition-colors cursor-pointer group"
            onClick={() => {
              setShowWizard(true);
              setActivated(false);
            }}
          >
            <div className="flex items-center gap-4">
              <div className="w-14 h-14 rounded-xl bg-profit/10 flex items-center justify-center group-hover:bg-profit/20 transition-colors">
                <Sparkles size={24} className="text-profit" />
              </div>
              <div className="flex-1">
                <h2 className="font-heading text-lg font-bold">Build New Portfolio</h2>
                <p className="text-text-secondary text-sm">
                  5-step wizard: experience, risk tolerance, themes, framework, and sizing. Generates a full allocation with entry zones.
                </p>
              </div>
              <ArrowRight size={20} className="text-text-tertiary group-hover:text-profit transition-colors" />
            </div>
          </Card>

          {/* Quick info cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Card>
              <div className="space-y-2">
                <div className="w-10 h-10 rounded-lg bg-profit/10 flex items-center justify-center">
                  <Target size={18} className="text-profit" />
                </div>
                <h3 className="font-heading font-semibold text-sm">Personalized Allocation</h3>
                <p className="text-text-secondary text-xs">Tailored to your risk profile, conviction themes, and preferred investment framework.</p>
              </div>
            </Card>
            <Card>
              <div className="space-y-2">
                <div className="w-10 h-10 rounded-lg bg-blue-500/10 flex items-center justify-center">
                  <Zap size={18} className="text-blue-500" />
                </div>
                <h3 className="font-heading font-semibold text-sm">One-Click Activate</h3>
                <p className="text-text-secondary text-xs">Push your generated portfolio directly into the Concentration Map for live tracking.</p>
              </div>
            </Card>
            <Card>
              <div className="space-y-2">
                <div className="w-10 h-10 rounded-lg bg-purple-500/10 flex items-center justify-center">
                  <BarChart3 size={18} className="text-purple-500" />
                </div>
                <h3 className="font-heading font-semibold text-sm">Entry Zones & Conviction</h3>
                <p className="text-text-secondary text-xs">Each position includes suggested entry ranges and conviction scores.</p>
              </div>
            </Card>
          </div>
        </div>
      )}

      {activeTab === "builder" && showWizard && (
        <PortfolioBuilderWizard
          onClose={() => setShowWizard(false)}
          onActivate={handleActivate}
          activated={activated}
        />
      )}

      {activeTab === "tax" && <TaxOptimizer />}
      {activeTab === "compound" && <CompoundCalculator />}
      {activeTab === "monte-carlo" && <MonteCarloSim />}
    </div>
  );
}
