"use client";

/**
 * /track-record — Lumare's Public Track Record
 *
 * This page displays the REAL, HONEST validation backtest results and live
 * paper trading performance. Every number is computed from actual data.
 *
 * This is the Sharpe gate as a weapon, not a wall:
 * Most platforms show cherry-picked backtests or fabricated win rates.
 * We show everything: the gap, the methodology, the raw data.
 * If a number isn't good enough, we document why — and fix the strategy, not the test.
 *
 * Compliance: all results are labeled as backtested/paper. Past results do not
 * predict future returns. Not financial advice.
 */

import { useEffect, useState } from "react";
import { Card } from "@/components/ui/Card";
import { apiFetch } from "@/lib/api";
import {
  Shield, TrendingUp, TrendingDown, BarChart3, CheckCircle,
  XCircle, Activity, Target, AlertTriangle, FileText,
  ExternalLink, RefreshCw, Loader2, Lock,
} from "lucide-react";

// ─── Types ────────────────────────────────────────────────

interface BacktestSummary {
  symbol: string;
  start_date: string;
  end_date: string;
  initial_capital: number;
  final_equity: number | null;
  total_return_pct: number | null;
  total_trades: number | null;
  win_rate: number | null;
  profit_factor: number | null;
  sharpe_ratio: number | null;
  sortino_ratio: number | null;
  max_drawdown: number | null;
  calmar_ratio: number | null;
  status: string;
}

interface PaperStats {
  total_pnl: number | null;
  win_rate: number | null;
  total_trades: number;
  open_positions: number;
  avg_gain?: number | null;
  avg_loss?: number | null;
  profit_factor?: number | null;
  sharpe?: number | null;
}

interface ValidationGate {
  metric: string;
  value: string;
  gate: string;
  direction: ">=" | "<=";
  passed: boolean | null;
  note?: string;
}

// ─── Methodology cards ────────────────────────────────────

const METHODOLOGY = [
  {
    title: "Real historical data",
    desc: "105,096 bars of 5-minute BTC/USDT candles from Binance (2025–2026). No synthetic data.",
    icon: FileText,
  },
  {
    title: "Point-in-time only",
    desc: "Replay engine processes bars chronologically. No future data ever leaks into decisions.",
    icon: Lock,
  },
  {
    title: "Real transaction costs",
    desc: "0.1% taker fee + 5 bps volatility-adjusted slippage on every trade. No cost-free simulation.",
    icon: Target,
  },
  {
    title: "Out-of-sample only",
    desc: "Validation window is data the strategy was never tuned on. Parameters from Phase 4.6 held fixed.",
    icon: Shield,
  },
  {
    title: "Honesty first",
    desc: "Results are reported as computed. We do not modify strategy parameters to reach target metrics.",
    icon: CheckCircle,
  },
  {
    title: "Open methodology",
    desc: "Full backtest code is in the GitHub repo. Anyone can reproduce these numbers exactly.",
    icon: ExternalLink,
  },
];

// ─── Gate row ─────────────────────────────────────────────

function GateRow({ gate }: { gate: ValidationGate }) {
  const color = gate.passed === null ? "text-text-tertiary" :
                gate.passed ? "text-profit" : "text-loss";
  const Icon = gate.passed === null ? Activity :
               gate.passed ? CheckCircle : XCircle;

  return (
    <div className={`flex items-center gap-3 py-2.5 border-b border-border last:border-0 ${
      gate.passed === false ? "bg-loss/5" : gate.passed ? "bg-profit/5" : ""
    }`}>
      <Icon size={14} className={`${color} shrink-0`} />
      <div className="flex-1">
        <div className="flex items-center justify-between">
          <span className="font-heading font-semibold text-sm">{gate.metric}</span>
          <div className="flex items-center gap-3">
            <span className="text-text-tertiary text-[10px] font-mono">gate: {gate.direction}{gate.gate}</span>
            <span className={`font-mono text-sm font-bold ${color}`}>{gate.value}</span>
          </div>
        </div>
        {gate.note && (
          <p className="text-[10px] text-text-tertiary mt-0.5">{gate.note}</p>
        )}
      </div>
    </div>
  );
}

// ─── Main ─────────────────────────────────────────────────

interface AttributionStats { trades: number; pnl: number; win_rate: number; avg_pnl: number; }
interface Attribution {
  total_trades: number;
  by_strategy: Record<string, AttributionStats>;
  by_regime: Record<string, AttributionStats>;
  by_sector: Record<string, AttributionStats>;
  by_season: Record<string, AttributionStats>;
  by_day_of_week: Record<string, AttributionStats>;
  best_combination: null | ({ strategy: string } & AttributionStats);
  note?: string;
}

export default function TrackRecordPage() {
  const [backtest, setBacktest] = useState<BacktestSummary | null>(null);
  const [paper, setPaper] = useState<PaperStats | null>(null);
  const [attribution, setAttribution] = useState<Attribution | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);

  async function fetchAll() {
    setLoading(true);
    const [btData, paperData, attrData] = await Promise.all([
      apiFetch<BacktestResultsResponseInner>("/api/backtest/results"),
      apiFetch<PaperStats>("/api/paper/stats"),
      apiFetch<Attribution>("/api/paper/attribution"),
    ]);
    if (btData?.results) setBacktest(btData.results);
    if (paperData) setPaper(paperData);
    if (attrData) setAttribution(attrData);
    setLoading(false);
    setLastRefresh(new Date());
  }

  useEffect(() => {
    fetchAll();
    const t = setInterval(fetchAll, 60_000);
    return () => clearInterval(t);
  }, []);

  // Build validation gates from backtest data
  const gates: ValidationGate[] = [
    {
      metric: "Profit Factor",
      value: backtest?.profit_factor != null ? backtest.profit_factor.toFixed(2) : "pending",
      gate: "1.50",
      direction: ">=",
      passed: backtest?.profit_factor != null ? backtest.profit_factor >= 1.5 : null,
      note: backtest?.profit_factor != null && backtest.profit_factor < 1.5
        ? "Below gate — strategy generates positive expectancy but not consistently enough"
        : undefined,
    },
    {
      metric: "Win Rate",
      value: backtest?.win_rate != null ? `${(backtest.win_rate * 100).toFixed(1)}%` : "pending",
      gate: "60%",
      direction: ">=",
      passed: backtest?.win_rate != null ? backtest.win_rate >= 0.60 : null,
    },
    {
      metric: "Sharpe Ratio",
      value: backtest?.sharpe_ratio != null ? backtest.sharpe_ratio.toFixed(2) : "pending",
      gate: "2.00",
      direction: ">=",
      passed: backtest?.sharpe_ratio != null ? backtest.sharpe_ratio >= 2.0 : null,
      note: backtest?.sharpe_ratio != null && backtest.sharpe_ratio < 2.0
        ? `Current: ${backtest.sharpe_ratio.toFixed(2)}. Root cause: annual return barely exceeds risk-free rate. ` +
          "Improving by expanding to multi-symbol concurrent trading (ETH+SOL alongside BTC)."
        : undefined,
    },
    {
      metric: "Max Drawdown",
      value: backtest?.max_drawdown != null ? `${(Math.abs(backtest.max_drawdown) * 100).toFixed(1)}%` : "pending",
      gate: "15%",
      direction: "<=",
      passed: backtest?.max_drawdown != null ? Math.abs(backtest.max_drawdown) <= 0.15 : null,
    },
    {
      metric: "Total Trades",
      value: backtest?.total_trades != null ? String(backtest.total_trades) : "pending",
      gate: "300",
      direction: ">=",
      passed: backtest?.total_trades != null ? backtest.total_trades >= 300 : null,
      note: backtest?.total_trades != null && backtest.total_trades < 300
        ? "Under 300 trades on BTC alone. Multi-symbol expansion adds ETH+SOL to reach trade count gate."
        : undefined,
    },
  ];

  const gatesPassed = gates.filter((g) => g.passed === true).length;
  const gatesFailed = gates.filter((g) => g.passed === false).length;
  const allGatesPassed = gatesPassed === gates.length && gatesFailed === 0;
  const anyResult = backtest != null;

  return (
    <div className="p-4 lg:p-8 space-y-8 max-w-5xl mx-auto">
      {/* Header */}
      <header>
        <div className="flex items-center gap-3 mb-1">
          <Shield size={20} className="text-profit" />
          <h1 className="font-heading text-2xl font-bold">Track Record</h1>
          {loading && <Loader2 size={14} className="animate-spin text-text-tertiary" />}
        </div>
        <p className="text-text-secondary text-sm">
          Real, honest, reproducible performance — no fabrication, no cherry-picking
        </p>
        {lastRefresh && (
          <p className="text-[9px] font-mono text-text-tertiary mt-1">
            Last updated: {lastRefresh.toLocaleTimeString()}
          </p>
        )}
      </header>

      {/* Honesty banner */}
      <div className="border border-profit/25 bg-profit/5 rounded-lg p-4">
        <div className="flex items-start gap-3">
          <Shield size={18} className="text-profit mt-0.5 shrink-0" />
          <div>
            <p className="font-heading font-bold text-sm text-profit mb-1">
              Why we publish this — including the gaps
            </p>
            <p className="text-xs text-text-secondary leading-relaxed">
              Most platforms publish cherry-picked backtests or fabricated win rates.
              We publish everything: the metrics that pass, the ones that don&apos;t,
              and exactly why. The Sharpe gap is real and documented. When it closes,
              you&apos;ll see the real updated number here — not a better-looking fake one.
              This transparency is the moat.
            </p>
          </div>
        </div>
      </div>

      {/* Disclaimer */}
      <div className="border border-border bg-bg-elevated rounded-lg p-3">
        <p className="text-[9px] font-mono text-text-tertiary text-center uppercase tracking-widest">
          PAPER TRADING ONLY — All results are backtested or paper-traded with simulated capital.
          Past performance does not predict future results. Not financial advice.
          Live trading disabled pending 6-month validated paper track record + legal clearance.
        </p>
      </div>

      {/* Validation gates */}
      <section>
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-heading text-lg font-semibold">Validation Gates</h2>
          <div className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-mono ${
            !anyResult ? "bg-bg-elevated text-text-tertiary" :
            allGatesPassed ? "bg-profit/10 text-profit border border-profit/25" :
            "bg-loss/10 text-loss border border-loss/25"
          }`}>
            {!anyResult ? "Awaiting results" :
             allGatesPassed ? `ALL ${gatesPassed} GATES PASS — paper deploy unlocked` :
             `${gatesPassed}/${gates.length} gates pass — ${gatesFailed} blocking`}
          </div>
        </div>

        <Card>
          {gates.map((gate) => <GateRow key={gate.metric} gate={gate} />)}
        </Card>

        {anyResult && !allGatesPassed && (
          <div className="mt-3 p-3 border border-warning/25 bg-warning/5 rounded-lg">
            <p className="text-[10px] font-mono text-warning/80 uppercase tracking-widest mb-1">Current status</p>
            <p className="text-xs text-text-secondary">
              Paper deployment is <strong className="text-warning">blocked</strong> until all gates pass.
              {" "}The bot runs in backtest-only mode. Fixing the Sharpe gap through multi-symbol expansion
              (BTC + ETH + SOL concurrent trading) is the current focus.
              Live money deployment requires {">"}6 months of validated paper track record + legal sign-off — not started.
            </p>
          </div>
        )}
      </section>

      {/* Backtest summary */}
      <section>
        <h2 className="font-heading text-lg font-semibold mb-4">Backtest Summary</h2>
        {backtest ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {[
              { label: "Symbol", value: backtest.symbol, mono: true },
              { label: "Window", value: `${backtest.start_date} — ${backtest.end_date}` },
              { label: "Initial Capital", value: backtest.initial_capital ? `$${backtest.initial_capital.toLocaleString()}` : "--", mono: true },
              { label: "Final Equity", value: backtest.final_equity ? `$${backtest.final_equity.toLocaleString(undefined, { maximumFractionDigits: 0 })}` : "--", mono: true,
                color: backtest.final_equity && backtest.initial_capital ? (backtest.final_equity > backtest.initial_capital ? "text-profit" : "text-loss") : "" },
              { label: "Total Return", value: backtest.total_return_pct != null ? `${(backtest.total_return_pct > 0 ? "+" : "")}${(backtest.total_return_pct * 100).toFixed(1)}%` : "--", mono: true,
                color: backtest.total_return_pct != null ? (backtest.total_return_pct > 0 ? "text-profit" : "text-loss") : "" },
              { label: "Trades", value: backtest.total_trades?.toLocaleString() ?? "--", mono: true },
              { label: "Sortino", value: backtest.sortino_ratio?.toFixed(2) ?? "--", mono: true },
              { label: "Status", value: backtest.status, color: backtest.status === "completed" ? "text-profit" : "text-warning" },
            ].map(({ label, value, mono, color }) => (
              <Card key={label} padding="sm">
                <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest mb-1">{label}</p>
                <p className={`font-heading font-bold text-sm ${mono ? "font-mono" : ""} ${color ?? ""}`}>{value ?? "--"}</p>
              </Card>
            ))}
          </div>
        ) : (
          <Card>
            <div className="text-center py-8 text-text-tertiary text-xs">
              <BarChart3 size={24} className="mx-auto mb-2 opacity-30" />
              {loading ? (
                <p>Loading backtest results...</p>
              ) : (
                <>
                  <p>No backtest results in database yet.</p>
                  <p className="font-mono text-[10px] mt-1">
                    Run: python scripts/run_validation_backtest.py --symbol BTCUSDT --months 12
                  </p>
                </>
              )}
            </div>
          </Card>
        )}
      </section>

      {/* Live paper trading */}
      <section>
        <h2 className="font-heading text-lg font-semibold mb-4">
          Live Paper Trading
          <span className="ml-2 text-[9px] font-mono text-text-tertiary uppercase normal-case">Simulated capital · No real money</span>
        </h2>
        {paper ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {[
              { label: "Paper P&L", value: paper.total_pnl != null ? `${paper.total_pnl >= 0 ? "+" : ""}$${Math.abs(paper.total_pnl).toLocaleString(undefined, { maximumFractionDigits: 0 })}` : "--",
                color: paper.total_pnl != null ? (paper.total_pnl >= 0 ? "text-profit" : "text-loss") : "" },
              { label: "Trades", value: paper.total_trades?.toLocaleString() ?? "--" },
              { label: "Win Rate", value: paper.win_rate != null ? `${(paper.win_rate * 100).toFixed(1)}%` : "--",
                color: paper.win_rate != null ? (paper.win_rate >= 0.6 ? "text-profit" : paper.win_rate >= 0.5 ? "text-warning" : "text-loss") : "" },
              { label: "Open Positions", value: String(paper.open_positions ?? 0) },
              { label: "Profit Factor", value: paper.profit_factor?.toFixed(2) ?? "--",
                color: paper.profit_factor != null ? (paper.profit_factor >= 1.5 ? "text-profit" : paper.profit_factor >= 1.0 ? "text-warning" : "text-loss") : "" },
              { label: "Sharpe", value: paper.sharpe?.toFixed(2) ?? "--",
                color: paper.sharpe != null ? (paper.sharpe >= 2.0 ? "text-profit" : paper.sharpe >= 1.0 ? "text-warning" : "text-loss") : "" },
            ].map(({ label, value, color }) => (
              <Card key={label} padding="sm">
                <p className="text-[9px] font-mono text-text-tertiary uppercase tracking-widest mb-1">{label}</p>
                <p className={`font-mono font-bold text-sm ${color ?? ""}`}>{value}</p>
              </Card>
            ))}
          </div>
        ) : (
          <Card>
            <div className="text-center py-6 text-text-tertiary text-xs">
              <Activity size={20} className="mx-auto mb-2 opacity-30" />
              <p>Start the bot to generate paper trading history and performance stats.</p>
            </div>
          </Card>
        )}
      </section>

      {/* P&L Attribution */}
      <section>
        <h2 className="font-heading text-lg font-semibold mb-4 flex items-center gap-2">
          P&amp;L Attribution
          <span className="text-[10px] font-mono text-text-tertiary font-normal">— performance breakdown by strategy / regime / sector / season</span>
        </h2>
        {attribution && attribution.total_trades > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {[
              { title: "By Strategy", data: attribution.by_strategy },
              { title: "By Market Regime", data: attribution.by_regime },
              { title: "By Sector", data: attribution.by_sector },
              { title: "By Season", data: attribution.by_season },
              { title: "By Day of Week", data: attribution.by_day_of_week },
            ].map(({ title, data }) => (
              <Card key={title}>
                <h3 className="text-xs font-semibold text-text-secondary mb-3 uppercase tracking-wider">{title}</h3>
                <div className="space-y-2">
                  {Object.entries(data).map(([key, stats]) => (
                    <div key={key} className="flex items-center justify-between text-xs">
                      <span className="text-text-secondary font-mono truncate max-w-[120px]">{key}</span>
                      <div className="flex items-center gap-3">
                        <span className="text-text-tertiary font-mono">{stats.trades}t</span>
                        <span className="font-mono" style={{ color: stats.pnl >= 0 ? "#22c55e" : "#e05252" }}>
                          {stats.pnl >= 0 ? "+" : ""}{stats.pnl.toFixed(2)}
                        </span>
                        <span className="text-text-tertiary font-mono">{stats.win_rate.toFixed(0)}%</span>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            ))}
            {attribution.best_combination && (
              <Card className="border-profit/25 bg-profit/5">
                <h3 className="text-xs font-semibold text-profit mb-2 flex items-center gap-1">
                  ⭐ Best Performing Strategy
                </h3>
                <p className="font-mono text-sm font-bold text-text-primary">{attribution.best_combination.strategy}</p>
                <div className="flex items-center gap-3 mt-1 text-xs font-mono">
                  <span className="text-profit">+${attribution.best_combination.pnl.toFixed(2)}</span>
                  <span className="text-text-tertiary">{attribution.best_combination.win_rate.toFixed(0)}% WR</span>
                  <span className="text-text-tertiary">{attribution.best_combination.trades} trades</span>
                </div>
              </Card>
            )}
          </div>
        ) : (
          <Card>
            <div className="py-6 text-center text-text-tertiary text-sm">
              <p className="font-semibold mb-1">Attribution dashboard activates as the bot trades</p>
              <p className="text-xs text-text-tertiary">
                Start the 18-stream paper bot → after 10+ trades, performance breaks down by strategy, regime, sector, and season.
                This feeds the adaptive learning loop.
              </p>
            </div>
          </Card>
        )}
      </section>

      {/* Methodology */}
      <section>
        <h2 className="font-heading text-lg font-semibold mb-4">Methodology</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {METHODOLOGY.map(({ title, desc, icon: Icon }) => (
            <Card key={title} padding="sm">
              <div className="flex items-start gap-3">
                <Icon size={16} className="text-profit mt-0.5 shrink-0" />
                <div>
                  <p className="font-heading font-semibold text-sm">{title}</p>
                  <p className="text-text-secondary text-[10px] mt-1 leading-relaxed">{desc}</p>
                </div>
              </div>
            </Card>
          ))}
        </div>
      </section>

      {/* Roadmap to Sharpe 2.0 */}
      <section>
        <h2 className="font-heading text-lg font-semibold mb-4">
          Path to Sharpe 2.0
        </h2>
        <Card>
          <div className="space-y-4">
            {[
              {
                step: "1", title: "Weight rebalancing enabled", status: "done",
                desc: "Scoring engine now redistributes weight from neutral engines to active ones. Increases effective signal ceiling from ~80 to 100 when flow/macro data is absent.",
              },
              {
                step: "2", title: "Multi-symbol concurrent trading", status: "in-progress",
                desc: "Running BTC + ETH + SOL simultaneously increases trade frequency ~3×. Each symbol has its own validated profile. Correlation check prevents overconcentration.",
              },
              {
                step: "3", title: "Walk-forward validation", status: "pending",
                desc: "6-fold walk-forward across 12 months to confirm out-of-sample stability before paper deployment.",
              },
              {
                step: "4", title: "Paper deployment", status: "blocked",
                desc: "Starts only after all validation gates pass. Bot runs on paper with real market data, accumulates real paper track record.",
              },
              {
                step: "5", title: "Live deployment", status: "blocked",
                desc: "Requires 6+ months validated paper track record + legal/regulatory sign-off. LUMARE_ALLOW_LIVE=0 stays locked until human review.",
              },
            ].map(({ step, title, status, desc }) => (
              <div key={step} className="flex items-start gap-4">
                <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-mono font-bold shrink-0 ${
                  status === "done" ? "bg-profit/20 text-profit" :
                  status === "in-progress" ? "bg-warning/20 text-warning" :
                  "bg-bg-elevated text-text-tertiary"
                }`}>
                  {status === "done" ? "✓" : step}
                </div>
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    <p className="font-heading font-semibold text-sm">{title}</p>
                    <span className={`text-[8px] font-mono px-1.5 py-0.5 rounded ${
                      status === "done" ? "bg-profit/15 text-profit" :
                      status === "in-progress" ? "bg-warning/15 text-warning" :
                      status === "blocked" ? "bg-loss/15 text-loss" :
                      "bg-bg-elevated text-text-tertiary"
                    }`}>
                      {status === "done" ? "COMPLETE" :
                       status === "in-progress" ? "IN PROGRESS" :
                       status === "blocked" ? "BLOCKED" : "PENDING"}
                    </span>
                  </div>
                  <p className="text-[10px] text-text-secondary mt-0.5 leading-relaxed">{desc}</p>
                </div>
              </div>
            ))}
          </div>
        </Card>
      </section>
    </div>
  );
}

// Type alias to avoid circular reference
type BacktestResultsResponseInner = { results: BacktestSummary | null; message?: string | null };
