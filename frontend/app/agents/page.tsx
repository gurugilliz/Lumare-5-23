"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import Link from "next/link";
import { Card } from "@/components/ui/Card";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { usePriceStream } from "@/hooks/usePriceStream";
import { apiFetch, API_BASE } from "@/lib/api";
import { OrderTicket, type OrderPrefill } from "@/components/OrderTicket";
import {
  DB, tColor, tSector, fmt$, fmtPct, FALLBACK_PRICES,
  DEFAULT_POS, DEFAULT_ENTRIES, DEFAULT_CATS,
  calculateConcentration,
  type Category, type EntryData,
} from "@/lib/concentration";
import {
  Bot, Sparkles, Send, Loader2, AlertTriangle,
  Shield, Target, Brain, Zap, Network, BarChart3,
  Copy, Check, Info, Trash2, History, TrendingUp, ExternalLink,
  Calendar, Play, Power, Lightbulb, XCircle, TestTube2,
} from "lucide-react";

// ─── Types ───────────────────────────────────────────────
// The backend owns each agent's system prompt (see `_AGENT_PROMPTS` in
// backend/api/app.py, routed by `agent_id`). The frontend only knows each
// agent's identity + display info.
interface AgentConfig {
  id: string;
  name: string;
  description: string;
  /** Plain-English summary of the system prompt the BACKEND uses for this
   *  agent. Surfaced via the `Info` button so users can audit what they're
   *  sending their portfolio to. Kept in sync with backend/api/app.py. */
  role: string;
  icon: typeof Bot;
  color: string;
  autoRun?: boolean;
}

/** Per-tool record captured during a Phase-1 agent turn. Populated by
 *  backend's `_dispatch_tool` and surfaced to the user so they can audit
 *  what live data the agent actually consulted vs hallucinated. */
interface ToolTraceEntry {
  name: string;
  input: Record<string, any>;
  output_summary: string;
  error?: boolean;
}

/** Phase-4 action — a successful mutation performed during an agent run.
 *  Today this is only paper-order placements; Phase 5 may add live orders,
 *  alerts, etc. Extracted from tool_trace on the backend and surfaced here
 *  so the UI can render an "Order placed" banner without re-parsing. */
interface AgentAction {
  type: "paper_order";
  symbol?: string;
  side?:   string;
  qty?:    number;
  rationale?: string;
  summary?:   string;
}

interface AgentMessage {
  id: string;
  agentId: string;
  role: "user" | "assistant";
  content: string;
  timestamp: number;
  /** `error` == true when this assistant message represents an error, not
   *  real AI output. Lets the UI render it differently + offer a retry. */
  error?: boolean;
  /** Tickers the backend extracted from this message — feeds the ticker-
   *  chip renderer and the "Stage this trade" plan lookup. */
  mentioned_tickers?: string[];
  /** Ordered list of tool calls this agent made on this turn. */
  tool_trace?: ToolTraceEntry[];
  /** Phase-4 — real actions the agent took (e.g. paper orders placed). */
  actions_taken?: AgentAction[];
}

interface AgentRun {
  agentId: string;
  status: "idle" | "running" | "done" | "error";
  lastRun: number | null;
  lastOutput: string | null;
}

// ─── Agent-output parsers ────────────────────────────────
// Agents emit free-form text but with conventions they share:
//   • $TICKER   — stock symbols always prefixed with $
//   • ENTRY:    — entry price (sometimes "Entry", "entry @", etc.)
//   • STOP:     — stop price
//   • TARGET 1: / TARGET: / T1:  — profit target
//   • R:R       — risk/reward ratio (optional)
// These regexes are intentionally lenient — agents phrase things
// differently; we pick the FIRST match to power the Stage-Order button.

interface ExtractedPlan {
  ticker:  string | null;
  side:    "buy" | "sell";
  entry:   number | null;
  stop:    number | null;
  target:  number | null;
  rr:      string | null;
}

const _priceRe = (label: string) =>
  new RegExp(`${label}[^\\n]*?\\$?\\s*(\\d+(?:,\\d{3})*(?:\\.\\d+)?)`, "i");

function parsePrice(src: string | null | undefined): number | null {
  if (!src) return null;
  const cleaned = src.replace(/,/g, "");
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : null;
}

function extractPlan(
  text: string,
  mentionedTickers: string[] | undefined,
): ExtractedPlan | null {
  if (!text) return null;

  // ENTRY: $201.68  /  Entry 201.68  /  entry @ $201.68
  const entryMatch = text.match(_priceRe("entry"));
  const stopMatch  = text.match(_priceRe("stop"));
  const targetMatch =
    text.match(_priceRe("target\\s*1")) ||
    text.match(_priceRe("target")) ||
    text.match(_priceRe("t1"));
  const rrMatch = text.match(/r[\/: ]?r[:\s]*?(\d+(?:\.\d+)?\s*[:/]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?)/i);

  const entry  = parsePrice(entryMatch?.[1] ?? null);
  const stop   = parsePrice(stopMatch?.[1] ?? null);
  const target = parsePrice(targetMatch?.[1] ?? null);

  if (entry == null && stop == null && target == null) return null;

  // Prefer a $TICKER that's adjacent to the "TRADE:" / "SYMBOL:" header
  // if present; otherwise first mentioned ticker.
  const tradeHeaderMatch = text.match(/(?:trade|symbol|ticker)[:\s]+\$?([A-Z]{1,6})/i);
  const tickerFromHeader = tradeHeaderMatch?.[1]?.toUpperCase() ?? null;
  const ticker = tickerFromHeader ?? (mentionedTickers && mentionedTickers[0]) ?? null;

  // Direction heuristic — default LONG. Flip to SHORT if the text mentions
  // "SHORT", "sell short", "bearish" near the ENTRY line.
  const directionHint = text.match(/\b(short|bearish|sell short)\b/i);
  const side: "buy" | "sell" = directionHint ? "sell" : "buy";

  return {
    ticker,
    side,
    entry,
    stop,
    target,
    rr: rrMatch?.[1]?.trim() ?? null,
  };
}

// Render a message body with clickable $TICKER chips. Splits on $SYM
// tokens (uppercase, 1-6 chars) and wraps each with a Link to /trade.
function renderMessageBody(content: string): React.ReactNode {
  // Match tokens like "$NVDA" or "$BTC" (uppercase, 1-6 chars).
  const re = /\$([A-Z]{1,6})(?=\b)/g;
  const out: React.ReactNode[] = [];
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  let keyCounter = 0;
  while ((m = re.exec(content)) !== null) {
    if (m.index > lastIdx) out.push(content.slice(lastIdx, m.index));
    const ticker = m[1];
    const color = tColor(ticker) || "#8b5cf6";
    out.push(
      <Link
        key={`t-${keyCounter++}`}
        href={`/trade?symbol=${encodeURIComponent(ticker)}`}
        className="inline-flex items-center font-mono font-bold hover:underline"
        style={{ color }}
        onClick={(e) => e.stopPropagation()}
      >
        ${ticker}
      </Link>,
    );
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < content.length) out.push(content.slice(lastIdx));
  return out;
}

// ─── Agent Definitions ───────────────────────────────────
// Order matches backend _AGENT_PROMPTS; `role` strings are short
// plain-English summaries of each agent's backend instructions so the UI
// can expose "what is this agent actually configured to do?" via Info.
const AGENTS: AgentConfig[] = [
  {
    id: "orchestrator",
    name: "Orchestrator",
    description: "Coordinates the other 5 specialists for composite answers",
    role: "Decomposes multi-part requests (e.g. 'find a trade and tell me if it's safe'), routes sub-questions via `delegate_to(agent_id, query)` to the right specialist, synthesizes a single composite answer. Max 4 delegations per turn. Every claim is attributed to the specialist that produced it.",
    icon: Network,
    color: "#06b6d4",
    autoRun: false,
  },
  {
    id: "strategy-builder",
    name: "Strategy Builder",
    description: "Design complete trading strategies with explicit rules",
    role: "Produces full STRATEGY docs: thesis, setup, entry trigger, ATR-based stop, 2:1 and 3:1 targets, position size, management + invalidation rules.",
    icon: Brain,
    color: "#3b82f6",
    autoRun: false,
  },
  {
    id: "portfolio-analyst",
    name: "Portfolio Analyst",
    description: "Deep diagnostic of your actual holdings",
    role: "Cites your real positions + weights. Ranks concentration / beta / correlation / sector risks. Gives surgical rebalance actions (e.g. 'Trim NVDA 28% → 22%').",
    icon: Shield,
    color: "#22c55e",
    autoRun: true,
  },
  {
    id: "market-scanner",
    name: "Market Scanner",
    description: "Scans every position for setups and warnings",
    role: "Emits one line per ticker: `$SYM — Weinstein stage — setup or warning — urgency 1-5`, then a ranked top-3 actions-this-week list.",
    icon: Target,
    color: "#f59e0b",
    autoRun: true,
  },
  {
    id: "trade-planner",
    name: "Trade Planner",
    description: "Plans ONE high-conviction trade with full mechanics",
    role: "Picks the single best setup from your book and fills in entry / stop / T1 / T2 / R:R / position size / timeframe / invalidation / edge rationale. Will say 'no tradeable setup' honestly.",
    icon: Zap,
    color: "#8b5cf6",
  },
  {
    id: "risk-monitor",
    name: "Risk Monitor",
    description: "Threat matrix + protective actions",
    role: "Ranks threats CRITICAL / ELEVATED / BACKGROUND, reports total portfolio heat, estimates max-drawdown-if-all-stops-hit, suggests a hedge when heat > 8%.",
    icon: AlertTriangle,
    color: "#ec4899",
    autoRun: true,
  },
  {
    id: "value-trader",
    name: "Value Trader",
    description: "Market Profile: only-buy-below-VAL / target POC / target VAH",
    role: "Computes Value Area (VAL / POC / VAH) via volume-weighted bar distribution. Only buys below VAL, targets POC after reclaim, then VAH. Scans universes for names currently 'on sale' below their recent value area. Cites exact levels on every recommendation.",
    icon: BarChart3,
    color: "#14b8a6",
    autoRun: false,
  },
];

const AGENTS_BY_ID: Record<string, AgentConfig> = Object.fromEntries(
  AGENTS.map((a) => [a.id, a]),
);

// ─── Helpers ─────────────────────────────────────────────
function buildPortfolioContext(
  positions: Record<string, number>,
  entries: Record<string, EntryData>,
  prices: Record<string, number>,
  allTickers: string[],
  coreCapital: number,
) {
  const calc = calculateConcentration(positions, entries, prices, allTickers, coreCapital, 15);

  const positionLines = allTickers
    .filter(t => positions[t] > 0)
    .sort((a, b) => (positions[b] || 0) - (positions[a] || 0))
    .map(t => {
      const e = entries[t] || { shares: 0, entry: 0, stop: 0, target: 0 };
      const px = prices[t] || 0;
      const pnlPct = e.entry > 0 ? ((px - e.entry) / e.entry * 100).toFixed(1) : "N/A";
      return `${t}: ${positions[t]}% ($${fmt$(positions[t] / 100 * coreCapital)}) | Entry $${e.entry} | Now $${px} | P&L ${pnlPct}% | Sector: ${tSector(t)} | Beta: ${DB[t]?.beta ?? "?"}`;
    }).join("\n");

  return `PORTFOLIO SNAPSHOT:
Capital: $${coreCapital.toLocaleString()}
Deployed: ${calc.deployed}%
Mag 7: ${calc.totalMag7.toFixed(1)}%
Beta: ${calc.portBeta.toFixed(2)}
Total P&L: ${fmt$(calc.totalPnL)}
Positions (${allTickers.length}):
${positionLines}

Sectors: ${calc.sectors.map(s => `${s.sector} ${s.pct.toFixed(1)}%`).join(", ")}
Alerts: ${calc.alerts.map(a => a.title).join("; ")}`;
}

// ─── Page ────────────────────────────────────────────────
export default function AgentsPage() {
  const { priceMap, connected } = usePriceStream();
  const [positions] = useLocalStorage<Record<string, number>>("lumare:concentration:positions", DEFAULT_POS);
  const [entries] = useLocalStorage<Record<string, EntryData>>("lumare:concentration:entries", DEFAULT_ENTRIES);
  const [categories] = useLocalStorage<Category[]>("lumare:concentration:categories", DEFAULT_CATS);
  const [coreCapital] = useLocalStorage<number>("lumare:concentration:capital", 98400);

  const [activeAgent, setActiveAgent] = useState<string>("orchestrator");
  const [messages, setMessages] = useLocalStorage<AgentMessage[]>("lumare:agents:messages", []);
  const [runs, setRuns] = useLocalStorage<AgentRun[]>("lumare:agents:runs",
    AGENTS.map(a => ({ agentId: a.id, status: "idle" as const, lastRun: null, lastOutput: null }))
  );
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [expandedAgents, setExpandedAgents] = useState<Set<string>>(new Set(["portfolio-analyst"]));
  const [aiAvailable, setAiAvailable] = useState<boolean | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Probe backend once on mount so we can surface "AI unavailable" UP FRONT
  // instead of after the user sends their first message.
  useEffect(() => {
    let alive = true;
    apiFetch<{ ai_available: boolean }>("/api/agent/roster")
      .then((r) => { if (alive) setAiAvailable(r?.ai_available ?? false); })
      .catch(() => { if (alive) setAiAvailable(false); });
    return () => { alive = false; };
  }, []);

  const allTickers = useMemo(() => [...new Set(categories.flatMap(c => c.tickers))], [categories]);
  const prices = useMemo(() => {
    const r: Record<string, number> = { ...FALLBACK_PRICES };
    priceMap.forEach((d, s) => { r[s] = d.price; });
    return r;
  }, [priceMap]);

  const portfolioContext = useMemo(
    () => buildPortfolioContext(positions, entries, prices, allTickers, coreCapital),
    [positions, entries, prices, allTickers, coreCapital]
  );

  // Guarded lookup — if activeAgent ever drifts (bad localStorage, deleted
  // agent id) fall back to the first registered agent instead of crashing
  // the page with a non-null assertion.
  const agent = AGENTS_BY_ID[activeAgent] ?? AGENTS[0];
  useEffect(() => {
    if (!AGENTS_BY_ID[activeAgent]) setActiveAgent(AGENTS[0].id);
  }, [activeAgent]);

  const agentMessages = messages.filter(m => m.agentId === agent.id);
  const agentRun = runs.find(r => r.agentId === agent.id);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [agentMessages.length]);

  // Abort controller + timeout so a hung backend can't leave the UI stuck
  // in "thinking…" forever. 60s is generous for Claude Sonnet on a large
  // portfolio context; tune if we see false-positive timeouts in logs.
  const AGENT_TIMEOUT_MS = 60_000;

  const sendMessage = useCallback(async (text: string) => {
    if (!text.trim() || loading) return;
    setInput("");
    setLoading(true);

    const targetAgent = agent.id;
    const userMsg: AgentMessage = {
      id: `${Date.now()}-user`,
      agentId: targetAgent,
      role: "user",
      content: text,
      timestamp: Date.now(),
    };
    setMessages(prev => [...prev, userMsg]);

    setRuns(prev => prev.map(r =>
      r.agentId === targetAgent ? { ...r, status: "running" as const } : r
    ));

    const history = agentMessages.slice(-10).map(m => ({ role: m.role, content: m.content }));
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), AGENT_TIMEOUT_MS);

    const appendError = (msg: string) => {
      const errMsg: AgentMessage = {
        id: `${Date.now()}-error`,
        agentId: targetAgent,
        role: "assistant",
        content: msg,
        timestamp: Date.now(),
        error: true,
      };
      setMessages(prev => [...prev, errMsg]);
      setRuns(prev => prev.map(r =>
        r.agentId === targetAgent ? { ...r, status: "error" as const } : r
      ));
    };

    try {
      const resp = await apiFetch<{
        response: string;
        ai_available: boolean;
        mentioned_tickers?: string[];
        agent_id?: string;
        tool_trace?: ToolTraceEntry[];
        actions_taken?: AgentAction[];
      }>("/api/agent/strategy", {
        method: "POST",
        body: JSON.stringify({
          message: text,
          portfolio_context: portfolioContext,
          history,
          agent_id: targetAgent,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!resp || !resp.response) {
        appendError(
          resp && (resp as any).ai_available === false
            ? "AI is offline. Ensure ANTHROPIC_API_KEY is set in .env and restart the backend."
            : "Empty response from backend. Check server logs."
        );
        return;
      }

      const assistantMsg: AgentMessage = {
        id: `${Date.now()}-assistant`,
        agentId: targetAgent,
        role: "assistant",
        content: resp.response,
        timestamp: Date.now(),
        mentioned_tickers: resp.mentioned_tickers,
        tool_trace: resp.tool_trace,
        actions_taken: resp.actions_taken,
      };
      setMessages(prev => [...prev, assistantMsg]);
      setRuns(prev => prev.map(r =>
        r.agentId === targetAgent
          ? { ...r, status: "done" as const, lastRun: Date.now(), lastOutput: assistantMsg.content.slice(0, 200) }
          : r
      ));
    } catch (exc: any) {
      clearTimeout(timeoutId);
      if (exc?.name === "AbortError") {
        appendError(`Agent request timed out after ${AGENT_TIMEOUT_MS / 1000}s. Retry, or check backend logs for stalls.`);
      } else {
        appendError(`Connection error — ${exc?.message ?? "is the backend running?"}`);
      }
    } finally {
      setLoading(false);
    }
  }, [agent.id, agentMessages, portfolioContext, loading, setMessages, setRuns]);

  // Default queries per agent — kept local so we can fire them with the
  // right agent_id regardless of which agent is currently active. (The old
  // implementation routed through setActiveAgent + a 100ms timeout, which
  // broke parallel runs because only the last setActiveAgent won.)
  const DEFAULT_QUERIES: Record<string, string> = {
    "orchestrator": "Give me the best trade in my book right now, fully vetted. Check signals, draft a plan with entry/stop/target, and verify it fits within risk limits.",
    "strategy-builder": "Look at my portfolio and suggest a comprehensive trading strategy for the current market conditions. Include entry/exit rules, position sizing, risk management, and which of my positions to adjust.",
    "portfolio-analyst": "Deep dive into my portfolio. Analyze concentration risk, sector exposure, correlation risk, beta exposure, and give me specific rebalancing recommendations with exact % changes.",
    "market-scanner": "Scan every position in my portfolio. For each one, tell me: current Weinstein stage, whether it's near support/resistance, any divergences, and if there's a trade setup forming. Rank them by urgency.",
    "trade-planner": "What's the single best trade setup in my portfolio right now? Give me the full plan: entry price, stop loss (with ATR reasoning), target (with structure reasoning), position size based on my capital, R:R ratio, and what would invalidate the trade.",
    "risk-monitor": "Full risk audit. Check: total portfolio heat, correlated positions, positions near stops, overall beta, drawdown risk from a 10% market correction. Give me a threat matrix ranked by severity.",
    "value-trader": "Scan lumare_extended on the 1D timeframe for names currently trading below their Value Area Low. For the top 3, give me VAL / POC / VAH levels, distance below VAL, and specific reclaim targets.",
  };

  const runAutoAnalysis = useCallback((agentId: string) => {
    if (!AGENTS_BY_ID[agentId]) return;
    setActiveAgent(agentId);
    const q = DEFAULT_QUERIES[agentId] ?? "Analyze my portfolio.";
    setTimeout(() => sendMessage(q), 100);
  }, [sendMessage]);

  // Track which agents are currently running so we can show inline
  // spinners on their cards during a parallel Run-All pass. Separate from
  // the single-agent `loading` state because Run-All fires many at once.
  const [runningAgents, setRunningAgents] = useState<Set<string>>(new Set());

  // Parallelized Run-All: fire every autoRun agent concurrently.
  // `sendMessage` keys by `agent.id` captured at call time, so concurrent
  // invocations safely append to their own chats. We intentionally do NOT
  // setActiveAgent in this path — the user stays on whatever they picked
  // and gets per-card spinners to signal what's running.
  const runAllAutorun = useCallback(async () => {
    const targets = AGENTS.filter((a) => a.autoRun).map((a) => a.id);
    if (targets.length === 0) return;

    setRunningAgents(new Set(targets));
    setRuns((prev) => prev.map((r) =>
      targets.includes(r.agentId) ? { ...r, status: "running" as const } : r,
    ));

    await Promise.all(targets.map(async (id) => {
      const q = DEFAULT_QUERIES[id] ?? "Analyze my portfolio.";
      try {
        const resp = await apiFetch<{
          response: string;
          ai_available: boolean;
          mentioned_tickers?: string[];
          tool_trace?: ToolTraceEntry[];
          actions_taken?: AgentAction[];
        }>("/api/agent/strategy", {
          method: "POST",
          body: JSON.stringify({
            message: q,
            portfolio_context: portfolioContext,
            history: [],
            agent_id: id,
          }),
        });
        const now = Date.now();
        if (resp?.response) {
          setMessages((prev) => [...prev,
            { id: `${now}-user-${id}`, agentId: id, role: "user", content: q, timestamp: now },
            { id: `${now}-asst-${id}`, agentId: id, role: "assistant", content: resp.response, timestamp: now + 1, mentioned_tickers: resp.mentioned_tickers, tool_trace: resp.tool_trace, actions_taken: resp.actions_taken },
          ]);
          setRuns((prev) => prev.map((r) =>
            r.agentId === id
              ? { ...r, status: "done" as const, lastRun: now, lastOutput: resp.response.slice(0, 200) }
              : r,
          ));
        } else {
          setRuns((prev) => prev.map((r) =>
            r.agentId === id ? { ...r, status: "error" as const } : r,
          ));
        }
      } catch {
        setRuns((prev) => prev.map((r) =>
          r.agentId === id ? { ...r, status: "error" as const } : r,
        ));
      } finally {
        setRunningAgents((prev) => { const n = new Set(prev); n.delete(id); return n; });
      }
    }));
  }, [portfolioContext, setMessages, setRuns]);

  // First-visit auto-kick: when AI is ready AND we have a portfolio, and
  // the currently-selected agent is autoRun and has no prior messages
  // yet, fire its default query once. Keyed by `hasAutoRun` so remounts
  // don't re-trigger. Does NOT fire for manual-only agents.
  const hasAutoRun = useRef(false);
  useEffect(() => {
    if (hasAutoRun.current) return;
    if (aiAvailable !== true) return;
    if (!agent.autoRun) return;
    if (agentMessages.length > 0) return;
    hasAutoRun.current = true;
    const q = DEFAULT_QUERIES[agent.id] ?? "Analyze my portfolio.";
    setTimeout(() => sendMessage(q), 400);
  }, [aiAvailable, agent, agentMessages.length, sendMessage]);

  const clearChat = useCallback(() => {
    setMessages(prev => prev.filter(m => m.agentId !== agent.id));
  }, [agent.id, setMessages]);

  // Cap stored messages so localStorage doesn't grow without bound. We
  // keep the 200 most-recent messages ACROSS all agents — rough estimate
  // of ~500KB at 2.5KB/msg, well under the ~5MB localStorage quota.
  const MAX_STORED_MESSAGES = 200;
  useEffect(() => {
    if (messages.length > MAX_STORED_MESSAGES) {
      setMessages(messages.slice(messages.length - MAX_STORED_MESSAGES));
    }
  }, [messages, setMessages]);

  // Copy-to-clipboard for a single message + for the full conversation.
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyToClipboard = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1500);
    } catch {
      /* clipboard API blocked — silently ignore */
    }
  }, []);

  const copyConversation = useCallback(() => {
    const formatted = agentMessages.map((m) => {
      const who = m.role === "user" ? "You" : agent.name;
      const ts = new Date(m.timestamp).toLocaleString();
      return `[${ts}] ${who}:\n${m.content}\n`;
    }).join("\n");
    copyToClipboard(`conv-${agent.id}`, formatted);
  }, [agentMessages, agent, copyToClipboard]);

  // Retry last errored message for this agent.
  const lastErrorIdx = [...agentMessages].reverse().findIndex((m) => m.role === "assistant" && m.error);
  const lastUserBeforeError = lastErrorIdx >= 0
    ? agentMessages[agentMessages.length - 1 - lastErrorIdx - 1]
    : null;
  const retryLastFailed = useCallback(() => {
    if (!lastUserBeforeError || lastUserBeforeError.role !== "user") return;
    // Drop the error bubble, then re-send the user message.
    setMessages((prev) => {
      const lastError = [...prev].reverse().find((m) => m.agentId === agent.id && m.error);
      if (!lastError) return prev;
      return prev.filter((m) => m.id !== lastError.id);
    });
    setTimeout(() => sendMessage(lastUserBeforeError.content), 50);
  }, [lastUserBeforeError, agent.id, setMessages, sendMessage]);

  // Run-history drawer visibility (per-page, not persisted).
  const [historyOpen, setHistoryOpen] = useState(false);
  // Phase 3 — Schedules drawer (background cron configuration).
  const [schedulesOpen, setSchedulesOpen] = useState(false);
  // Phase 5 — Recommendations drawer (portfolio-copilot queue).
  const [recommendationsOpen, setRecommendationsOpen] = useState(false);
  // Depth #2 — Evals drawer (agent backtest / track-record).
  const [evalsOpen, setEvalsOpen] = useState(false);

  // Order-ticket wire — any message with an extractable plan gets a
  // Stage-Order button that prefills the existing OrderTicket modal.
  const [orderTicketOpen, setOrderTicketOpen] = useState(false);
  const [orderPrefill, setOrderPrefill] = useState<OrderPrefill | null>(null);
  const stagePlan = useCallback((msg: AgentMessage) => {
    const plan = extractPlan(msg.content, msg.mentioned_tickers);
    if (!plan || !plan.ticker) return;
    setOrderPrefill({
      symbol: plan.ticker,
      side: plan.side,
      entry: plan.entry,
      stop: plan.stop,
      target: plan.target,
      signal_score: null,
      signal_label: null,
      source: "agents_page",
    });
    setOrderTicketOpen(true);
  }, []);

  // Starter prompts per agent — the backend already has default queries
  // via `runAutoAnalysis`, but surfacing 3 clickable prompts makes the
  // empty state useful instead of a blank chat.
  const starterPrompts: Record<string, string[]> = {
    "orchestrator": [
      "Find me a trade and tell me if it's safe",
      "Audit my portfolio end-to-end",
      "Is NVDA a buy right now, fully vetted?",
    ],
    "strategy-builder": [
      "Build me a swing strategy for my top position",
      "What would a defensive strategy look like right now?",
      "Write a systematic rules set I can backtest",
    ],
    "portfolio-analyst": [
      "Where is my concentration risk worst?",
      "Suggest rebalancing with specific % changes",
      "What's my beta-adjusted exposure?",
    ],
    "market-scanner": [
      "Scan my positions for breakout setups",
      "Which of my holdings is at support?",
      "Rank my positions by urgency this week",
    ],
    "trade-planner": [
      "Best single trade in my portfolio right now",
      "Give me a paper-trade plan for NVDA",
      "What setup has the cleanest R:R today?",
    ],
    "risk-monitor": [
      "Full portfolio risk audit",
      "What happens in a 10% SPY drawdown?",
      "Which positions are near their stops?",
    ],
    "value-trader": [
      "Find names trading below Value Area Low",
      "What's NVDA's value area on the daily?",
      "Which of my positions are above VAH (overextended)?",
    ],
  };

  return (
    <div className="p-4 lg:p-8 max-w-7xl mx-auto animate-fade-in">
      {/* Header — honest copy: these are AI agents you invoke (not
          autonomous background workers). Chip wording matches what's
          actually happening: prices feed the portfolio context, AI
          availability is a separate check. */}
      <header className="flex items-center justify-between mb-6">
        <div>
          <div className="flex items-center gap-3 mb-1">
            <Bot size={20} className="text-blue-500" />
            <h1 className="font-heading text-2xl font-bold">AI Agents</h1>
          </div>
          <p className="text-text-secondary text-sm">
            Specialized AI analysts. Every run reads your live portfolio + the agent&apos;s server-side role.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {/* Depth #2 — agent eval / backtest drawer trigger. */}
          <button onClick={() => setEvalsOpen(true)}
            className="text-[10px] font-mono px-2 py-1 rounded bg-bg-elevated text-text-secondary hover:text-text-primary transition-colors flex items-center gap-1"
            title="Replay agents against historical bars and score their calls">
            <TestTube2 size={11} /> Evals
          </button>
          {/* Phase 5 — portfolio-copilot recommendations drawer trigger. */}
          <button onClick={() => setRecommendationsOpen(true)}
            className="text-[10px] font-mono px-2 py-1 rounded bg-bg-elevated text-text-secondary hover:text-text-primary transition-colors flex items-center gap-1"
            title="Review pending agent recommendations">
            <Lightbulb size={11} /> Recommendations
          </button>
          {/* Phase 3 — background scheduler drawer trigger. */}
          <button onClick={() => setSchedulesOpen(true)}
            className="text-[10px] font-mono px-2 py-1 rounded bg-bg-elevated text-text-secondary hover:text-text-primary transition-colors flex items-center gap-1"
            title="Configure scheduled agent runs">
            <Calendar size={11} /> Schedules
          </button>
          {connected && (
            <span className="text-[9px] font-mono px-2 py-0.5 rounded bg-profit/10 text-profit font-bold"
                  title="WebSocket price stream is active; portfolio context is up-to-date.">
              PRICES FRESH
            </span>
          )}
          {aiAvailable === true && (
            <span className="text-[9px] font-mono px-2 py-0.5 rounded bg-blue-500/10 text-blue-400 font-bold">
              AI READY · CLAUDE
            </span>
          )}
          {aiAvailable === false && (
            <span className="text-[9px] font-mono px-2 py-0.5 rounded bg-amber-500/10 text-amber-400 font-bold flex items-center gap-1">
              <AlertTriangle size={10} /> AI OFFLINE — CHECK BACKEND / API KEY
            </span>
          )}
          {aiAvailable === null && (
            <span className="text-[9px] font-mono px-2 py-0.5 rounded bg-white/[0.04] text-text-tertiary font-bold flex items-center gap-1">
              <Loader2 size={10} className="animate-spin" /> CHECKING AI
            </span>
          )}
        </div>
      </header>

      <div className="grid grid-cols-12 gap-6">
        {/* Agent List — Left Panel */}
        <div className="col-span-4 space-y-2">
          {AGENTS.map(a => {
            const Icon = a.icon;
            const run = runs.find(r => r.agentId === a.id);
            const isActive = agent.id === a.id;
            const msgCount = messages.filter(m => m.agentId === a.id && m.role === "assistant").length;
            // Card is "running" if it's in runningAgents (parallel) OR the
            // single-agent loading is firing for this agent.
            const isRunning = runningAgents.has(a.id) || (loading && isActive);

            return (
              <button key={a.id} onClick={() => setActiveAgent(a.id)}
                className={`w-full text-left p-4 rounded-card border transition-all ${
                  isActive ? "border-blue-500/30 bg-blue-500/5" : "border-border hover:border-border/80 bg-bg-card"
                }`}>
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
                    style={{ background: a.color + "18" }}>
                    <Icon size={16} style={{ color: a.color }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between">
                      <p className="font-heading text-sm font-semibold">{a.name}</p>
                      {isRunning && <Loader2 size={12} className="animate-spin text-blue-400" />}
                      {!isRunning && run?.status === "done" && <span className="w-2 h-2 rounded-full bg-profit" />}
                      {!isRunning && run?.status === "error" && <span className="w-2 h-2 rounded-full bg-loss" />}
                    </div>
                    <p className="text-text-tertiary text-xs mt-0.5 line-clamp-1">{a.description}</p>
                    <div className="flex items-center gap-3 mt-2">
                      {msgCount > 0 && (
                        <span className="text-[10px] text-text-tertiary font-mono">
                          {msgCount} response{msgCount === 1 ? "" : "s"}
                        </span>
                      )}
                      {run?.lastRun && (
                        <span className="text-[9px] text-text-tertiary font-mono"
                              title={new Date(run.lastRun).toLocaleString()}>
                          {new Date(run.lastRun).toLocaleTimeString()}
                        </span>
                      )}
                      <button onClick={(e) => { e.stopPropagation(); runAutoAnalysis(a.id); }}
                        disabled={isRunning || aiAvailable === false}
                        className="ml-auto text-[10px] font-semibold px-2 py-0.5 rounded bg-bg-elevated text-text-secondary hover:text-text-primary transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
                        {isRunning ? "Running…" : "Run"}
                      </button>
                    </div>
                  </div>
                </div>
              </button>
            );
          })}

          {/* Run All — parallelized. Disables itself + shows progress chip
              "(running N/M)" so the user can see how far along it is. */}
          {(() => {
            const total = AGENTS.filter((a) => a.autoRun).length;
            const inFlight = AGENTS.filter((a) => a.autoRun && runningAgents.has(a.id)).length;
            const busy = inFlight > 0;
            return (
              <button onClick={runAllAutorun}
                disabled={busy || aiAvailable === false}
                className="w-full flex items-center justify-center gap-2 py-3 rounded-card border border-border text-text-secondary hover:border-blue-500/30 hover:text-blue-400 transition-all text-sm disabled:opacity-50 disabled:cursor-not-allowed">
                {busy
                  ? <><Loader2 size={14} className="animate-spin" /> Running {inFlight}/{total} agents…</>
                  : <><Sparkles size={14} /> Run all auto-agents ({total})</>}
              </button>
            );
          })()}
        </div>

        {/* Chat Panel — Right */}
        <div className="col-span-8 flex flex-col" style={{ height: "calc(100vh - 160px)" }}>
          {/* Agent Header */}
          <div className="flex items-center justify-between px-5 py-3 border-b border-border bg-bg-card rounded-t-card">
            <div className="flex items-center gap-3 min-w-0">
              {(() => { const Icon = agent.icon; return <Icon size={16} style={{ color: agent.color }} />; })()}
              <div className="min-w-0">
                <p className="font-heading text-sm font-semibold">{agent.name}</p>
                <p className="text-text-tertiary text-[10px] truncate">{agent.description}</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {/* Info popover — click to reveal the agent's backend role. */}
              <AgentInfoPopover agent={agent} />
              {/* Run history — quick audit of prior runs for this agent.
                  Backed by the same `messages` store so it's always in
                  sync with what the user sees in the chat. */}
              <button onClick={() => setHistoryOpen((o) => !o)}
                title="Run history"
                className={`text-[10px] px-2 py-1 rounded text-text-tertiary hover:text-text-secondary transition-colors flex items-center gap-1 ${
                  historyOpen ? "bg-blue-500/10 text-blue-400" : "bg-bg-elevated"
                }`}>
                <History size={11} /> History
              </button>
              {agentMessages.length > 0 && (
                <>
                  <button onClick={copyConversation}
                    title="Copy entire conversation"
                    className="text-[10px] px-2 py-1 rounded bg-bg-elevated text-text-tertiary hover:text-text-secondary transition-colors flex items-center gap-1">
                    {copiedId === `conv-${agent.id}` ? <Check size={11} /> : <Copy size={11} />}
                    Copy all
                  </button>
                  <button onClick={clearChat}
                    title="Clear this agent's chat"
                    className="text-[10px] px-2 py-1 rounded bg-bg-elevated text-text-tertiary hover:text-loss transition-colors flex items-center gap-1">
                    <Trash2 size={11} /> Clear
                  </button>
                </>
              )}
              <button onClick={() => runAutoAnalysis(agent.id)}
                disabled={loading || aiAvailable === false}
                className="text-[10px] px-2 py-1 rounded bg-blue-500/10 text-blue-400 hover:bg-blue-500/20 transition-colors font-semibold disabled:opacity-40 disabled:cursor-not-allowed">
                Analyze
              </button>
            </div>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 bg-bg-primary">
            {agentMessages.length === 0 && (
              <div className="flex flex-col items-center justify-center h-full text-center">
                {(() => { const Icon = agent.icon; return <Icon size={32} style={{ color: agent.color + "44" }} />; })()}
                <p className="text-text-tertiary text-sm mt-4">
                  Click &quot;Analyze&quot; or ask a question to start.
                </p>
                <p className="text-text-tertiary text-xs mt-1">
                  This agent reads your live portfolio snapshot on every run.
                </p>
                {/* Starter prompts — honest, agent-specific */}
                <div className="mt-5 flex flex-wrap gap-2 justify-center max-w-md">
                  {(starterPrompts[agent.id] ?? []).map((p) => (
                    <button key={p} onClick={() => setInput(p)}
                      className="text-[10px] font-mono px-2.5 py-1.5 rounded-full border border-border text-text-secondary hover:text-text-primary hover:border-blue-500/40 transition-colors">
                      {p}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {agentMessages.map(msg => {
              const isError = msg.role === "assistant" && msg.error;
              const isAssistant = msg.role === "assistant" && !isError;
              // Structured trade plan extracted from this message (entry/
              // stop/target). Only render when at least one field is found.
              const plan = isAssistant ? extractPlan(msg.content, msg.mentioned_tickers) : null;
              return (
                <div key={msg.id} id={msg.id} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                  <div className={`max-w-[85%] rounded-xl px-4 py-3 relative group ${
                    msg.role === "user"
                      ? "bg-blue-500/10 border border-blue-500/20"
                      : isError
                      ? "bg-amber-500/5 border border-amber-500/30"
                      : "bg-bg-card border border-border"
                  }`}>
                    {isError && (
                      <div className="flex items-center gap-1.5 text-[10px] font-mono text-amber-400 uppercase tracking-wider mb-1.5">
                        <AlertTriangle size={11} /> Error
                      </div>
                    )}

                    {/* Render body. Assistant messages get $TICKER → Link
                        chips inline. User messages stay plain text. */}
                    <p className="text-sm leading-relaxed whitespace-pre-wrap">
                      {isAssistant ? renderMessageBody(msg.content) : msg.content}
                    </p>

                    {/* Phase 4 — actions banner. If this turn STAGED any
                        orders, surface them prominently with a link into
                        the orders page. Distinct from the trade-plan
                        extraction block (that's a STATIC plan; this is a
                        REAL order that already hit the broker API). */}
                    {isAssistant && msg.actions_taken && msg.actions_taken.length > 0 && (
                      <div className="mt-3 rounded-lg border p-3 space-y-2"
                           style={{ background: "#22c55e10", borderColor: "#22c55e40" }}>
                        <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-widest text-profit">
                          <Check size={12} /> {msg.actions_taken.length} ORDER{msg.actions_taken.length === 1 ? "" : "S"} STAGED
                          <span className="text-text-tertiary normal-case tracking-normal">· paper</span>
                        </div>
                        {msg.actions_taken.map((a, i) => {
                          const color = a.symbol ? tColor(a.symbol) || "#22c55e" : "#22c55e";
                          return (
                            <div key={i} className="text-xs font-mono flex items-center gap-2 flex-wrap">
                              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                a.side === "sell" ? "bg-loss/15 text-loss" : "bg-profit/15 text-profit"
                              }`}>
                                {(a.side || "?").toUpperCase()}
                              </span>
                              <span className="font-bold" style={{ color }}>
                                {a.qty ?? "?"} {a.symbol ?? "?"}
                              </span>
                              {a.summary && (
                                <span className="text-text-tertiary text-[10px]">{a.summary}</span>
                              )}
                              {a.rationale && (
                                <span className="text-text-tertiary text-[10px] italic w-full block pl-1">
                                  “{a.rationale}”
                                </span>
                              )}
                            </div>
                          );
                        })}
                        <Link href="/trade" className="inline-flex items-center gap-1 text-[10px] font-mono text-profit hover:underline">
                          View in orders → <ExternalLink size={10} />
                        </Link>
                      </div>
                    )}

                    {/* Tool-trace — what live-data tools this agent
                        actually called on this turn. Absent when the
                        agent answered purely from context. Present = the
                        numbers in the body are backed by real API data. */}
                    {isAssistant && msg.tool_trace && msg.tool_trace.length > 0 && (
                      <ToolTracePanel trace={msg.tool_trace} />
                    )}

                    {/* Mentioned tickers — backend-extracted, shown as a
                        discrete pill row below the body when present.
                        Redundant with inline $TICKER chips but useful as
                        a quick-glance summary. */}
                    {isAssistant && msg.mentioned_tickers && msg.mentioned_tickers.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-2.5 pt-2 border-t border-white/[0.04]">
                        <span className="text-[9px] font-mono uppercase tracking-widest text-text-tertiary self-center mr-1">
                          Tickers
                        </span>
                        {msg.mentioned_tickers.slice(0, 12).map((t) => {
                          const color = tColor(t) || "#8b5cf6";
                          return (
                            <Link key={t} href={`/trade?symbol=${encodeURIComponent(t)}`}
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-mono font-semibold hover:opacity-80 transition-opacity"
                              style={{ color, backgroundColor: `${color}15`, border: `1px solid ${color}30` }}>
                              ${t}
                            </Link>
                          );
                        })}
                      </div>
                    )}

                    {/* Structured trade plan + Stage-Order action. Fires
                        when the agent's output contains parseable ENTRY /
                        STOP / TARGET fields — common for trade-planner &
                        strategy-builder agents. */}
                    {plan && (plan.entry != null || plan.stop != null || plan.target != null) && (
                      <div className="mt-3 pt-3 border-t border-white/[0.04] space-y-2">
                        <div className="flex items-center gap-2">
                          <TrendingUp size={12} className="text-blue-400" />
                          <span className="text-[10px] font-mono uppercase tracking-widest text-blue-400">
                            Extracted plan
                          </span>
                          {plan.ticker && (
                            <span className="text-[10px] font-mono font-bold"
                                  style={{ color: tColor(plan.ticker) || "#8b5cf6" }}>
                              ${plan.ticker}
                            </span>
                          )}
                          <span className={`text-[9px] font-mono px-1.5 py-0.5 rounded uppercase ${
                            plan.side === "buy"
                              ? "bg-profit/15 text-profit"
                              : "bg-loss/15 text-loss"
                          }`}>
                            {plan.side === "buy" ? "Long" : "Short"}
                          </span>
                        </div>
                        <div className="grid grid-cols-4 gap-2 text-[10px] font-mono">
                          <div>
                            <p className="text-text-tertiary uppercase tracking-wider text-[9px]">Entry</p>
                            <p className="text-profit font-bold mt-0.5">{plan.entry != null ? fmt$(plan.entry) : "—"}</p>
                          </div>
                          <div>
                            <p className="text-text-tertiary uppercase tracking-wider text-[9px]">Stop</p>
                            <p className="text-loss font-bold mt-0.5">{plan.stop != null ? fmt$(plan.stop) : "—"}</p>
                          </div>
                          <div>
                            <p className="text-text-tertiary uppercase tracking-wider text-[9px]">Target</p>
                            <p className="text-blue-400 font-bold mt-0.5">{plan.target != null ? fmt$(plan.target) : "—"}</p>
                          </div>
                          <div>
                            <p className="text-text-tertiary uppercase tracking-wider text-[9px]">R:R</p>
                            <p className="text-yellow-400 font-bold mt-0.5">{plan.rr ?? "—"}</p>
                          </div>
                        </div>
                        {plan.ticker && (
                          <button onClick={() => stagePlan(msg)}
                            className="text-[10px] font-mono font-bold px-2.5 py-1.5 rounded bg-profit/15 text-profit border border-profit/30 hover:bg-profit/25 transition-colors inline-flex items-center gap-1.5">
                            Stage this trade <ExternalLink size={10} />
                          </button>
                        )}
                      </div>
                    )}

                    <div className="flex items-center justify-between mt-2 gap-2">
                      <p className="text-[9px] text-text-tertiary font-mono">
                        {new Date(msg.timestamp).toLocaleTimeString()}
                      </p>
                      {isAssistant && (
                        <button onClick={() => copyToClipboard(msg.id, msg.content)}
                          title="Copy message"
                          className="opacity-0 group-hover:opacity-100 text-[10px] font-mono text-text-tertiary hover:text-text-primary transition-all flex items-center gap-1">
                          {copiedId === msg.id ? <Check size={10} /> : <Copy size={10} />}
                          {copiedId === msg.id ? "Copied" : "Copy"}
                        </button>
                      )}
                    </div>
                    {isError && lastUserBeforeError && msg.id === agentMessages[agentMessages.length - 1]?.id && (
                      <button onClick={retryLastFailed}
                        className="mt-2 text-[10px] font-mono font-bold px-2 py-1 rounded bg-amber-500/10 text-amber-400 hover:bg-amber-500/20 transition-colors">
                        Retry →
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {loading && (
              <div className="flex justify-start">
                <div className="bg-bg-card border border-border rounded-xl px-4 py-3">
                  <div className="flex items-center gap-2">
                    <Loader2 size={14} className="animate-spin text-blue-400" />
                    <span className="text-sm text-text-secondary">{agent.name} is thinking...</span>
                  </div>
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          {/* Run-history drawer. Lists prior ASSISTANT messages for this
              agent as one-liners, newest first. Clicking a row scrolls the
              chat to that message via the anchor id. */}
          {historyOpen && (
            <div className="border-t border-border bg-bg-card px-5 py-3 max-h-[240px] overflow-y-auto">
              <div className="flex items-center justify-between mb-2">
                <p className="text-[10px] font-mono uppercase tracking-widest text-text-tertiary">
                  {agent.name} · run history ({agentMessages.filter(m => m.role === "assistant").length})
                </p>
                <button onClick={() => setHistoryOpen(false)}
                  className="text-[10px] font-mono text-text-tertiary hover:text-text-secondary">
                  Close
                </button>
              </div>
              {agentMessages.filter(m => m.role === "assistant").length === 0 ? (
                <p className="text-xs text-text-tertiary">No runs yet.</p>
              ) : (
                <ul className="space-y-1">
                  {agentMessages
                    .filter(m => m.role === "assistant")
                    .slice(-20)
                    .reverse()
                    .map((m) => (
                      <li key={m.id}
                          onClick={() => document.getElementById(m.id)?.scrollIntoView({ behavior: "smooth", block: "center" })}
                          className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-white/[0.03] cursor-pointer group">
                        <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${m.error ? "bg-amber-400" : "bg-profit"}`} />
                        <span className="text-[10px] text-text-tertiary font-mono tabular-nums">
                          {new Date(m.timestamp).toLocaleTimeString()}
                        </span>
                        <span className="text-xs text-text-secondary truncate flex-1 group-hover:text-text-primary">
                          {m.error ? "⚠ " : ""}{m.content.slice(0, 120).replace(/\n+/g, " ")}
                        </span>
                      </li>
                    ))}
                </ul>
              )}
            </div>
          )}

          {/* Input */}
          <div className="px-5 py-3 border-t border-border bg-bg-card rounded-b-card">
            <div className="flex gap-3">
              <input
                value={input}
                onChange={e => setInput(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(input); } }}
                placeholder={aiAvailable === false ? "AI offline — configure ANTHROPIC_API_KEY" : `Ask ${agent.name}...`}
                disabled={loading || aiAvailable === false}
                className="flex-1 bg-bg-elevated border border-border rounded-lg px-4 py-2.5 text-sm text-text-primary placeholder-text-tertiary outline-none focus:border-blue-500/30 transition-colors disabled:opacity-50"
              />
              <button onClick={() => sendMessage(input)} disabled={loading || !input.trim() || aiAvailable === false}
                className="px-4 py-2.5 rounded-lg bg-blue-500/10 border border-blue-500/20 text-blue-400 hover:bg-blue-500/20 transition-colors disabled:opacity-30">
                {loading ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Order-ticket modal — fires when Stage-this-trade is clicked on a
          message with an extractable plan. Shared with the /trade page's
          order ticket, so paper/live toggle + safety rails are identical. */}
      <OrderTicket
        open={orderTicketOpen}
        onClose={() => setOrderTicketOpen(false)}
        prefill={orderPrefill}
      />

      {/* Phase 3 — Schedules drawer. Renders a right-hand slide-over that
          lists every scheduled agent run, its last-run timestamp, and the
          last 50 log entries. Opened via the Calendar button in the page
          header above. */}
      <SchedulesDrawer
        open={schedulesOpen}
        onClose={() => setSchedulesOpen(false)}
        validAgentIds={AGENTS.map((a) => a.id)}
      />

      {/* Phase 5 — portfolio-copilot recommendations drawer. Lists pending /
          accepted / dismissed recommendations logged by agents, with
          accept + dismiss affordances per row. */}
      <RecommendationsDrawer
        open={recommendationsOpen}
        onClose={() => setRecommendationsOpen(false)}
      />

      {/* Depth #2 — agent-evals drawer. Lets users run a backtest-the-agent
          pass against a chosen as-of date and score the actions that come
          out. Persisted history surfaces hit-rate and avg-R per agent. */}
      <EvalsDrawer
        open={evalsOpen}
        onClose={() => setEvalsOpen(false)}
        agents={AGENTS.map((a) => ({ id: a.id, name: a.name }))}
      />
    </div>
  );
}

// ─── Tool-Trace panel ────────────────────────────────────
// Shows which live-data tools the agent actually consulted on this turn.
// Collapsed by default so the chat stays clean; click the chip to expand.
function ToolTracePanel({ trace }: { trace: ToolTraceEntry[] }) {
  const [open, setOpen] = useState(false);
  if (!trace || trace.length === 0) return null;

  const errorCount = trace.filter((t) => t.error).length;

  return (
    <div className="mt-2.5 pt-2 border-t border-white/[0.04]">
      <button onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 text-[10px] font-mono text-text-tertiary hover:text-text-secondary transition-colors">
        <span className="text-blue-400">🔧</span>
        <span className="uppercase tracking-widest">
          {trace.length} {trace.length === 1 ? "check" : "checks"}
        </span>
        {errorCount > 0 && (
          <span className="text-amber-400">· {errorCount} failed</span>
        )}
        <span className="text-text-tertiary">{open ? "hide" : "show"}</span>
      </button>
      {open && (
        <ol className="mt-2 space-y-1 pl-4">
          {trace.map((t, i) => (
            <li key={i} className="text-[10px] font-mono flex items-baseline gap-2">
              <span className="text-text-tertiary flex-shrink-0">{i + 1}.</span>
              <span className={`font-semibold flex-shrink-0 ${t.error ? "text-amber-400" : "text-blue-400"}`}>
                {t.name}
              </span>
              {Object.keys(t.input).length > 0 && (
                <span className="text-text-tertiary flex-shrink-0">
                  ({Object.entries(t.input)
                    .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
                    .join(", ")})
                </span>
              )}
              <span className={`truncate ${t.error ? "text-amber-400" : "text-text-secondary"}`}>
                → {t.output_summary}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// ─── Phase 5 — Recommendations types + drawer ─────────────

type RecStatus = "pending" | "accepted" | "dismissed";
type RecType   = "rebalance" | "watchlist_add" | "journal_entry" | "alert" | "generic";

interface Recommendation {
  id: string;
  type: RecType;
  agent_id: string;
  title: string;
  rationale: string;
  payload: Record<string, any>;
  source: string;
  created_at: string;
  status: RecStatus;
  resolved_at?: string | null;
  resolved_by?: string | null;
}

interface RecommendationsResponse {
  recommendations: Recommendation[];
  stats: { pending: number; accepted: number; dismissed: number; total: number };
}

function RecommendationsDrawer({
  open, onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [data, setData] = useState<RecommendationsResponse | null>(null);
  const [tab, setTab]   = useState<RecStatus>("pending");
  const [loading, setLoading] = useState(false);
  const [acting, setActing]   = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await apiFetch<RecommendationsResponse>(
        `/api/agent/recommendations?status=${tab}&limit=100`,
      );
      if (r) setData(r);
      else setError("Failed to load recommendations.");
    } catch (e: any) {
      setError(e?.message ?? "load failed");
    } finally {
      setLoading(false);
    }
  }, [tab]);

  useEffect(() => { if (open) load(); }, [open, load]);

  const act = useCallback(async (id: string, action: "accept" | "dismiss") => {
    setActing(id);
    try {
      await fetch(`${API_BASE}/api/agent/recommendations/${encodeURIComponent(id)}/${action}`, {
        method: "POST",
      });
      await load();
    } finally {
      setActing(null);
    }
  }, [load]);

  if (!open) return null;

  const recs = data?.recommendations ?? [];

  return (
    <div className="fixed inset-0 z-[200] flex items-start justify-end bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="h-full w-[600px] max-w-[95vw] bg-bg-card border-l border-white/[0.08] shadow-2xl overflow-y-auto"
           onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 bg-bg-card border-b border-white/[0.06] px-5 py-3 flex items-center justify-between z-10">
          <div className="flex items-center gap-2">
            <Lightbulb size={16} className="text-blue-400" />
            <h2 className="font-heading text-base font-semibold">Recommendations</h2>
            {data && (
              <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-profit/10 text-profit">
                {data.stats.pending} pending
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button onClick={load} disabled={loading}
              className="text-[10px] px-2 py-1 rounded bg-bg-elevated text-text-tertiary hover:text-text-secondary transition-colors disabled:opacity-40">
              {loading ? <Loader2 size={11} className="animate-spin" /> : "Refresh"}
            </button>
            <button onClick={onClose}
              className="text-[10px] px-2 py-1 rounded bg-bg-elevated text-text-tertiary hover:text-text-secondary">
              Close
            </button>
          </div>
        </div>

        <div className="p-5 space-y-4">
          {/* Status tabs */}
          <div className="inline-flex bg-bg-card border border-white/[0.06] rounded-lg overflow-hidden">
            {(["pending", "accepted", "dismissed"] as RecStatus[]).map((s) => (
              <button key={s} onClick={() => setTab(s)}
                className={`px-3 py-1.5 text-[11px] font-mono uppercase tracking-wider transition-colors ${
                  tab === s
                    ? "bg-blue-500/15 text-blue-400"
                    : "text-text-tertiary hover:text-text-secondary"
                }`}>
                {s}
                {data && (
                  <span className="ml-1 text-[9px] text-text-tertiary/60">
                    {data.stats[s]}
                  </span>
                )}
              </button>
            ))}
          </div>

          {error && (
            <div className="bg-red-500/5 border border-red-500/25 rounded-md px-3 py-2 text-xs text-red-400 flex items-start gap-2">
              <AlertTriangle size={13} className="flex-shrink-0 mt-0.5" /> {error}
            </div>
          )}

          {recs.length === 0 ? (
            <p className="text-xs text-text-tertiary italic pt-4">
              No {tab} recommendations.
              {tab === "pending" && " Ask portfolio-analyst to audit, or value-trader to find below-value names — new recs will queue up here."}
            </p>
          ) : (
            <ul className="space-y-2">
              {recs.map((r) => (
                <RecommendationRow key={r.id} rec={r}
                  onAccept={() => act(r.id, "accept")}
                  onDismiss={() => act(r.id, "dismiss")}
                  busy={acting === r.id} />
              ))}
            </ul>
          )}

          <p className="text-[10px] text-text-tertiary leading-relaxed pt-3 border-t border-white/[0.04]">
            <strong>How this works.</strong> Agents queue portfolio suggestions here
            instead of executing them. <span className="text-profit">Accept</span> to
            action (future: auto-applies watchlist adds, journal saves, etc.);
            <span className="text-loss"> Dismiss</span> to discard. Record stays in
            the audit log either way.
          </p>
        </div>
      </div>
    </div>
  );
}


function RecommendationRow({
  rec, onAccept, onDismiss, busy,
}: {
  rec: Recommendation;
  onAccept: () => void;
  onDismiss: () => void;
  busy: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const isPending = rec.status === "pending";
  const typeColor: Record<RecType, string> = {
    rebalance:     "#3b82f6",
    watchlist_add: "#8b5cf6",
    journal_entry: "#f59e0b",
    alert:         "#ec4899",
    generic:       "#6b7280",
  };
  const c = typeColor[rec.type] ?? "#6b7280";
  const ts = new Date(rec.created_at);

  return (
    <li className="bg-bg-card border border-white/[0.06] rounded-lg p-3 space-y-2">
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[9px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded"
                  style={{ color: c, backgroundColor: `${c}18`, border: `1px solid ${c}33` }}>
              {rec.type.replace("_", " ")}
            </span>
            <span className="text-[10px] font-mono text-text-tertiary">
              {rec.agent_id}
            </span>
            <span className="text-[10px] font-mono text-text-tertiary/60">
              {ts.toLocaleString()}
            </span>
          </div>
          <p className="text-sm font-heading font-semibold mt-1">{rec.title}</p>
        </div>
        {isPending && (
          <div className="flex items-center gap-1 flex-shrink-0">
            <button onClick={onAccept} disabled={busy}
              title="Accept" aria-label="Accept"
              className="p-1.5 rounded bg-profit/10 text-profit hover:bg-profit/20 transition-colors disabled:opacity-50">
              {busy ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
            </button>
            <button onClick={onDismiss} disabled={busy}
              title="Dismiss" aria-label="Dismiss"
              className="p-1.5 rounded bg-loss/10 text-loss hover:bg-loss/20 transition-colors disabled:opacity-50">
              <XCircle size={12} />
            </button>
          </div>
        )}
        {!isPending && (
          <span className={`text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded flex-shrink-0 ${
            rec.status === "accepted" ? "bg-profit/10 text-profit" : "bg-bg-elevated text-text-tertiary"
          }`}>
            {rec.status}
          </span>
        )}
      </div>

      <p className="text-xs text-text-secondary leading-relaxed whitespace-pre-wrap">
        {rec.rationale}
      </p>

      {rec.type === "rebalance" && Array.isArray(rec.payload?.changes) && rec.payload.changes.length > 0 && (
        <div className="bg-bg-card border border-white/[0.04] rounded p-2 space-y-1">
          <p className="text-[9px] font-mono uppercase tracking-widest text-text-tertiary">Changes</p>
          {rec.payload.changes.map((ch: any, i: number) => (
            <div key={i} className="flex items-center gap-2 text-xs font-mono">
              <span className={`text-[10px] font-bold uppercase tracking-wider ${
                ch.action === "trim" ? "text-loss" : "text-profit"
              }`}>
                {ch.action}
              </span>
              <span className="font-bold" style={{ color: tColor(ch.symbol) || "#8b5cf6" }}>
                ${ch.symbol}
              </span>
              <span className={ch.action === "trim" ? "text-loss" : "text-profit"}>
                {ch.action === "trim" ? "−" : "+"}{ch.pct_delta}pp
              </span>
              <span className="text-text-tertiary text-[10px] truncate">{ch.reason}</span>
            </div>
          ))}
          {typeof rec.payload.net_delta === "number" && (
            <p className="text-[9px] font-mono text-text-tertiary pt-1">
              Net delta: {rec.payload.net_delta >= 0 ? "+" : ""}{rec.payload.net_delta}pp
            </p>
          )}
        </div>
      )}

      {rec.type === "watchlist_add" && rec.payload?.symbol && (
        <div className="flex items-center gap-2 text-xs">
          <Link href={`/trade?symbol=${encodeURIComponent(rec.payload.symbol)}`}
                onClick={(e) => e.stopPropagation()}
                className="font-mono font-bold"
                style={{ color: tColor(rec.payload.symbol) || "#8b5cf6" }}>
            ${rec.payload.symbol}
          </Link>
          <span className="text-text-tertiary text-[10px]">→ add to watchlist</span>
        </div>
      )}

      {rec.type === "journal_entry" && (
        <button onClick={() => setExpanded((e) => !e)}
          className="text-[10px] font-mono text-text-tertiary hover:text-text-secondary">
          {expanded ? "Hide" : "Preview"} journal body
        </button>
      )}
      {rec.type === "journal_entry" && expanded && (
        <div className="bg-bg-card border border-white/[0.04] rounded p-2 text-xs text-text-secondary max-h-[200px] overflow-y-auto whitespace-pre-wrap">
          {rec.payload?.body ?? "(empty)"}
        </div>
      )}
    </li>
  );
}


// ─── Phase 3 — Schedules types + drawer ───────────────────

interface AgentSchedule {
  id: string;
  agent_id: string;
  interval_minutes: number;
  prompt: string;
  enabled: boolean;
  quiet_hours_utc?: string | null;
  /** Phase 4 — opt-in: if true AND agent_id is order-capable, background
   *  runs can place paper orders via the place_paper_order tool. */
  allow_trading?: boolean;
}

interface AgentScheduleRun {
  schedule_id: string;
  agent_id: string;
  started_at: string;
  finished_at?: string;
  status: "ok" | "error";
  severity?: "critical" | "elevated" | "success" | "info";
  reason?: string;
  tickers?: string[];
  notified?: boolean;
  tool_calls?: number;
  response_head?: string;
  error?: string;
}

interface AgentSchedulesResponse {
  enabled: boolean;
  schedules: AgentSchedule[];
  last_run_per_schedule: Record<string, string>;
  running: boolean;
  recent_runs: AgentScheduleRun[];
  valid_agent_ids: string[];
  /** Phase 4 — which agent IDs are allowed to place orders. Used by the
   *  UI to enable the "Allow trading" toggle only for those schedules. */
  order_capable_agents?: string[];
}

// ─── Depth #2 — Agent eval drawer ─────────────────────────
// Surfaces the backtest-the-agent harness: run an agent against a historical
// as-of date, see the actions it produced scored against forward bars.

interface PlanScoreJson {
  outcome:      "stop" | "target" | "timeout" | "invalid";
  entry_price:  number;
  exit_price:   number;
  hold_bars:    number;
  pnl:          number;
  pnl_pct:      number;
  r_multiple:   number | null;
  note:         string | null;
}

interface EvalAction {
  symbol?: string;
  side?:   string;
  qty?:    number;
  score?:  {
    kind?:         "plan" | "return";
    plan_score?:   PlanScoreJson;
    return_score?: {
      entry_price:   number;
      windows:       Record<string, number>;
      max_favorable: number;
      max_adverse:   number;
    };
    skipped?: boolean;
    reason?:  string;
    symbol?:  string;
  };
}

interface EvalRow {
  eval_id:          string;
  agent_id:         string;
  as_of_date:       string;
  message:          string;
  horizon_days:     number;
  created_at:       string;
  elapsed_ms:       number;
  iterations:       number;
  tool_calls_count: number;
  lookahead_flags:  string[];
  actions:          EvalAction[];
  aggregate: {
    n:             number;
    n_targets:     number;
    n_stops:       number;
    n_timeouts:    number;
    n_invalid:     number;
    hit_rate:      number | null;
    avg_r:         number | null;
    avg_pnl_pct:   number;
    total_pnl_pct: number;
  };
  response: string;
}

interface EvalsListResponse {
  evals:    EvalRow[];
  by_agent: Record<string, {
    runs:          number;
    total_actions: number;
    total_targets: number;
    total_stops:   number;
    hit_rate:      number | null;
  }>;
  count: number;
}

function EvalsDrawer({
  open, onClose, agents,
}: {
  open: boolean;
  onClose: () => void;
  agents: { id: string; name: string }[];
}) {
  const [data, setData]       = useState<EvalsListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter]   = useState<string>("");    // agent_id filter
  const [running, setRunning] = useState(false);
  const [runErr, setRunErr]   = useState<string | null>(null);
  const [newAgent, setNewAgent] = useState<string>(agents[0]?.id ?? "");
  const [newMsg,   setNewMsg]   = useState<string>(
    "Find the best candidate in SPY / QQQ / IWM based on value. Output a full plan with entry, stop, target.",
  );
  const [newAsOf, setNewAsOf]   = useState<string>(() => {
    // default: 90 days ago (enough forward window to score)
    const d = new Date();
    d.setDate(d.getDate() - 90);
    return d.toISOString().slice(0, 10);
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = filter ? `?agent_id=${encodeURIComponent(filter)}&limit=50` : "?limit=50";
      const r = await apiFetch<EvalsListResponse>(`/api/agent/evals${q}`);
      if (r) setData(r);
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => { if (open) load(); }, [open, load]);

  const runEval = useCallback(async () => {
    setRunning(true);
    setRunErr(null);
    try {
      const asOfIso = newAsOf + "T00:00:00Z";
      const res = await fetch(`${API_BASE}/api/agent/eval`, {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({
          agent_id:     newAgent,
          message:      newMsg,
          as_of_date:   asOfIso,
          horizon_days: 60,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await load();
    } catch (e: any) {
      setRunErr(e?.message ?? "eval failed");
    } finally {
      setRunning(false);
    }
  }, [newAgent, newMsg, newAsOf, load]);

  if (!open) return null;

  const evals = data?.evals ?? [];
  const byAgent = data?.by_agent ?? {};

  return (
    <div className="fixed inset-0 z-[200] flex items-start justify-end bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="h-full w-[720px] max-w-[95vw] bg-bg-card border-l border-white/[0.08] shadow-2xl overflow-y-auto"
           onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 bg-bg-card border-b border-white/[0.06] px-5 py-3 flex items-center justify-between z-10">
          <div className="flex items-center gap-2">
            <TestTube2 size={16} className="text-emerald-400" />
            <h2 className="font-heading text-base font-semibold">Agent Evals</h2>
            <span className="text-[9px] font-mono text-white/40">
              backtest-the-agent
            </span>
          </div>
          <button onClick={onClose}
            className="text-[11px] px-2 py-1 rounded bg-bg-elevated text-text-tertiary hover:text-text-primary transition-colors">
            Close
          </button>
        </div>

        {/* Run form */}
        <div className="px-5 py-4 border-b border-white/[0.04] space-y-2">
          <div className="text-[10px] font-mono uppercase tracking-widest text-white/40">Run a new eval</div>
          <div className="flex items-center gap-2">
            <select value={newAgent} onChange={(e) => setNewAgent(e.target.value)}
              className="text-xs bg-bg-elevated border border-white/[0.06] rounded px-2 py-1.5 flex-shrink-0 min-w-[150px]">
              {agents.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
            <input type="date" value={newAsOf}
              onChange={(e) => setNewAsOf(e.target.value)}
              className="text-xs bg-bg-elevated border border-white/[0.06] rounded px-2 py-1.5" />
            <button onClick={runEval} disabled={running || !newAgent}
              className="ml-auto text-xs font-mono px-3 py-1.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 hover:bg-emerald-500/20 transition-colors disabled:opacity-40 flex items-center gap-1.5">
              {running ? <Loader2 size={11} className="animate-spin" /> : <Play size={11} />}
              Run
            </button>
          </div>
          <textarea value={newMsg}
            onChange={(e) => setNewMsg(e.target.value)}
            rows={2}
            placeholder="The eval prompt — what do you want to ask the agent?"
            className="w-full text-xs bg-bg-elevated border border-white/[0.06] rounded px-2 py-1.5 font-mono resize-none" />
          {runErr && <div className="text-xs text-red-400 font-mono">{runErr}</div>}
        </div>

        {/* Per-agent roll-up strip */}
        {Object.keys(byAgent).length > 0 && (
          <div className="px-5 py-3 border-b border-white/[0.04] flex gap-3 overflow-x-auto">
            {Object.entries(byAgent).map(([aid, stats]) => (
              <button key={aid}
                onClick={() => setFilter(filter === aid ? "" : aid)}
                className={`flex-shrink-0 text-[10px] font-mono px-2 py-1.5 rounded border transition-colors
                  ${filter === aid
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                    : "bg-bg-elevated border-white/[0.06] text-white/60 hover:text-white"}`}>
                <div className="font-semibold">{aid}</div>
                <div className="text-[9px] mt-0.5 text-white/40">
                  {stats.runs} runs · {stats.total_actions} actions
                  {stats.hit_rate !== null && (
                    <> · hit {(stats.hit_rate * 100).toFixed(0)}%</>
                  )}
                </div>
              </button>
            ))}
            {filter && (
              <button onClick={() => setFilter("")}
                className="flex-shrink-0 text-[10px] font-mono px-2 py-1.5 rounded bg-bg-elevated text-white/40 hover:text-white">
                clear
              </button>
            )}
          </div>
        )}

        {/* Eval list */}
        <div className="px-5 py-3">
          {loading && <div className="text-xs text-white/40 font-mono">loading…</div>}
          {!loading && evals.length === 0 && (
            <div className="text-xs text-white/40 leading-relaxed">
              No evals yet. Pick an agent + date, then hit <b className="text-white/70">Run</b>.
              Evals clip the agent&apos;s data access to the as-of date, then score
              every action it took against subsequent bars.
            </div>
          )}
          <div className="space-y-2">
            {evals.map((r) => <EvalRowCard key={r.eval_id} row={r} />)}
          </div>
        </div>
      </div>
    </div>
  );
}

function EvalRowCard({ row }: { row: EvalRow }) {
  const [expanded, setExpanded] = useState(false);
  const agg = row.aggregate;
  const hit = agg.hit_rate == null ? "—" : `${(agg.hit_rate * 100).toFixed(0)}%`;
  const avgR = agg.avg_r == null ? "—" : `${agg.avg_r >= 0 ? "+" : ""}${agg.avg_r.toFixed(2)}R`;
  const date = row.as_of_date.slice(0, 10);
  const hasFlags = row.lookahead_flags && row.lookahead_flags.length > 0;

  return (
    <div className="bg-bg-card border border-white/[0.05] rounded-lg overflow-hidden">
      <button onClick={() => setExpanded((x) => !x)}
        className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-white/[0.02] transition-colors">
        <span className="font-mono text-white/70">{row.agent_id}</span>
        <span className="text-[10px] font-mono text-white/40">as-of {date}</span>
        <span className="ml-auto flex items-center gap-3 text-[10px] font-mono">
          <span className="text-white/40">{agg.n} act</span>
          <span className={agg.n_targets > agg.n_stops ? "text-emerald-400" : "text-white/50"}>
            {agg.n_targets}✓ / {agg.n_stops}✗
          </span>
          <span className="text-white/60">hit {hit}</span>
          <span className={`${(agg.avg_r ?? 0) >= 0 ? "text-emerald-400" : "text-red-400"}`}>
            {avgR}
          </span>
          {hasFlags && (
            <span className="text-amber-400" title={`Tools with lookahead risk: ${row.lookahead_flags.join(", ")}`}>
              <AlertTriangle size={10} />
            </span>
          )}
        </span>
      </button>
      {expanded && (
        <div className="px-3 py-3 border-t border-white/[0.04] space-y-3 text-xs">
          <div>
            <div className="text-[9px] uppercase tracking-widest text-white/40 mb-1">Prompt</div>
            <div className="text-white/70 font-mono text-[11px] whitespace-pre-wrap">{row.message}</div>
          </div>
          {row.response && (
            <div>
              <div className="text-[9px] uppercase tracking-widest text-white/40 mb-1">Response</div>
              <div className="text-white/60 text-[11px] whitespace-pre-wrap line-clamp-6 leading-relaxed">
                {row.response.length > 800 ? row.response.slice(0, 800) + "…" : row.response}
              </div>
            </div>
          )}
          {hasFlags && (
            <div className="border border-amber-500/20 bg-amber-500/5 rounded px-2 py-1.5">
              <div className="text-[9px] uppercase tracking-widest text-amber-400 mb-0.5">
                Lookahead flags
              </div>
              <div className="text-[11px] font-mono text-amber-300/80">
                {row.lookahead_flags.join(", ")}
              </div>
              <div className="text-[10px] text-amber-400/60 mt-0.5">
                These tools fetched data during the run without clipping to the as-of
                date — scores may be contaminated.
              </div>
            </div>
          )}
          <div>
            <div className="text-[9px] uppercase tracking-widest text-white/40 mb-1">
              Actions ({row.actions.length})
            </div>
            <div className="space-y-1">
              {row.actions.length === 0 && (
                <div className="text-white/30 text-[11px] italic">
                  Agent made no actionable calls.
                </div>
              )}
              {row.actions.map((a, i) => <ActionRow key={i} a={a} />)}
            </div>
          </div>
          <div className="text-[9px] font-mono text-white/30">
            {row.iterations} iters · {row.tool_calls_count} tools · {row.elapsed_ms}ms
          </div>
        </div>
      )}
    </div>
  );
}

function ActionRow({ a }: { a: EvalAction }) {
  const score = a.score;
  if (!score) {
    return (
      <div className="text-[11px] font-mono text-white/40">
        {a.side?.toUpperCase()} {a.qty} {a.symbol} — no score
      </div>
    );
  }
  if (score.skipped) {
    return (
      <div className="text-[11px] font-mono text-white/40">
        {a.side?.toUpperCase()} {a.qty} {a.symbol} — skipped ({score.reason})
      </div>
    );
  }
  if (score.kind === "plan" && score.plan_score) {
    const ps = score.plan_score;
    const color =
      ps.outcome === "target" ? "text-emerald-400" :
      ps.outcome === "stop"   ? "text-red-400"    :
      "text-white/50";
    return (
      <div className="flex items-center gap-2 text-[11px] font-mono">
        <span className="text-white/70 w-20 truncate">{(a.side ?? "").toUpperCase()} {a.symbol}</span>
        <span className={`${color} uppercase font-semibold w-16`}>{ps.outcome}</span>
        <span className="text-white/50 w-16">{ps.hold_bars} bars</span>
        <span className={color}>
          {ps.r_multiple != null ? `${ps.r_multiple >= 0 ? "+" : ""}${ps.r_multiple.toFixed(2)}R` : "—"}
        </span>
        <span className="text-white/40 ml-auto">
          {ps.pnl_pct >= 0 ? "+" : ""}{(ps.pnl_pct * 100).toFixed(2)}%
        </span>
      </div>
    );
  }
  if (score.kind === "return" && score.return_score) {
    const w = score.return_score.windows;
    return (
      <div className="flex items-center gap-2 text-[11px] font-mono">
        <span className="text-white/70 w-20 truncate">{(a.side ?? "").toUpperCase()} {a.symbol}</span>
        <span className="text-white/40">fwd</span>
        {["5", "20", "60"].map((k) => (
          <span key={k} className={w[k] != null && w[k] >= 0 ? "text-emerald-400/80" : "text-red-400/80"}>
            {w[k] != null ? `${(w[k] * 100).toFixed(1)}%` : "—"}
          </span>
        ))}
      </div>
    );
  }
  return <div className="text-[11px] text-white/40">unknown score</div>;
}

function SchedulesDrawer({
  open, onClose, validAgentIds,
}: {
  open: boolean;
  onClose: () => void;
  validAgentIds: string[];
}) {
  const [cfg, setCfg] = useState<AgentSchedulesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await apiFetch<AgentSchedulesResponse>("/api/agent/schedules");
      if (r) setCfg(r);
      else setError("Failed to load schedules.");
    } catch (e: any) {
      setError(e?.message ?? "load failed");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (open) load(); }, [open, load]);

  const saveConfig = useCallback(async (next: AgentSchedulesResponse) => {
    setSaving(true);
    setError(null);
    try {
      const body = {
        enabled:   next.enabled,
        schedules: next.schedules.map((s) => ({
          id: s.id, agent_id: s.agent_id, interval_minutes: s.interval_minutes,
          prompt: s.prompt, enabled: s.enabled, quiet_hours_utc: s.quiet_hours_utc ?? null,
          allow_trading: !!s.allow_trading,
        })),
      };
      const r = await fetch(`${API_BASE}/api/agent/schedules`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        const detail = await r.json().catch(() => ({ detail: `HTTP ${r.status}` }));
        throw new Error(typeof detail?.detail === "string" ? detail.detail : `HTTP ${r.status}`);
      }
      await load();
    } catch (e: any) {
      setError(e?.message ?? "save failed");
    } finally {
      setSaving(false);
    }
  }, [load]);

  const runNow = useCallback(async (sid: string) => {
    setRunningId(sid);
    try {
      await fetch(`${API_BASE}/api/agent/schedules/${encodeURIComponent(sid)}/run-now`, {
        method: "POST",
      });
      await load();
    } finally {
      setRunningId(null);
    }
  }, [load]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[200] flex items-start justify-end bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="h-full w-[560px] max-w-[95vw] bg-bg-card border-l border-white/[0.08] shadow-2xl overflow-y-auto"
           onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 bg-bg-card border-b border-white/[0.06] px-5 py-3 flex items-center justify-between z-10">
          <div className="flex items-center gap-2">
            <Calendar size={16} className="text-blue-400" />
            <h2 className="font-heading text-base font-semibold">Agent Schedules</h2>
            <span className="text-[9px] font-mono uppercase tracking-widest text-text-tertiary">
              Phase 3
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={load} disabled={loading}
              className="text-[10px] px-2 py-1 rounded bg-bg-elevated text-text-tertiary hover:text-text-secondary transition-colors disabled:opacity-40">
              {loading ? <Loader2 size={11} className="animate-spin" /> : "Refresh"}
            </button>
            <button onClick={onClose}
              className="text-[10px] px-2 py-1 rounded bg-bg-elevated text-text-tertiary hover:text-text-secondary">
              Close
            </button>
          </div>
        </div>

        <div className="p-5 space-y-5">
          {error && (
            <div className="bg-red-500/5 border border-red-500/25 rounded-md px-3 py-2 text-xs text-red-400 flex items-start gap-2">
              <AlertTriangle size={13} className="flex-shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {cfg && (
            <>
              {/* Master switch */}
              <div className="bg-bg-card border border-white/[0.06] rounded-lg p-4 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-heading text-sm font-semibold">Master switch</p>
                    <p className="text-xs text-text-secondary mt-0.5">
                      When off, no scheduled agent ever fires — independent of per-schedule toggles.
                    </p>
                  </div>
                  <button onClick={() => saveConfig({ ...cfg, enabled: !cfg.enabled })}
                    disabled={saving}
                    className={`relative w-11 h-6 rounded-full transition-colors flex-shrink-0 ${
                      cfg.enabled ? "bg-profit" : "bg-bg-elevated"
                    }`}
                    title="Toggle master switch">
                    <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                      cfg.enabled ? "translate-x-[22px]" : "translate-x-0.5"
                    }`} />
                  </button>
                </div>
                <div className="flex items-center gap-2 text-[10px] font-mono text-text-tertiary">
                  <span className={`w-1.5 h-1.5 rounded-full ${cfg.running ? "bg-profit" : "bg-text-tertiary"}`} />
                  {cfg.running ? "Loop running" : "Loop idle"}
                </div>
              </div>

              {/* Schedules list */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-[10px] font-mono uppercase tracking-widest text-text-tertiary">
                    Schedules · {cfg.schedules.length}
                  </p>
                </div>

                {cfg.schedules.map((s, idx) => {
                  const lastRunIso = cfg.last_run_per_schedule[s.id];
                  const lastRun = lastRunIso ? new Date(lastRunIso) : null;
                  return (
                    <div key={s.id} className="bg-bg-card border border-white/[0.06] rounded-lg p-4 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-heading text-sm font-semibold">{s.id}</span>
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-400">
                              {s.agent_id}
                            </span>
                            <span className="text-[10px] font-mono text-text-tertiary">
                              every {s.interval_minutes}m
                            </span>
                          </div>
                          {lastRun && (
                            <p className="text-[10px] font-mono text-text-tertiary mt-1">
                              last run {lastRun.toLocaleString()}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2 flex-shrink-0">
                          <button onClick={() => runNow(s.id)}
                            disabled={runningId === s.id}
                            title="Run now"
                            className="text-[10px] font-mono px-2 py-1 rounded bg-blue-500/10 text-blue-400 hover:bg-blue-500/20 transition-colors flex items-center gap-1 disabled:opacity-50">
                            {runningId === s.id ? <Loader2 size={11} className="animate-spin" /> : <Play size={11} />}
                            Run
                          </button>
                          <button onClick={() => {
                            const next = { ...cfg };
                            next.schedules = next.schedules.map((x, i) =>
                              i === idx ? { ...x, enabled: !x.enabled } : x,
                            );
                            saveConfig(next);
                          }}
                            disabled={saving}
                            title={s.enabled ? "Disable" : "Enable"}
                            className={`relative w-9 h-5 rounded-full transition-colors flex-shrink-0 ${
                              s.enabled ? "bg-profit" : "bg-bg-elevated"
                            }`}>
                            <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                              s.enabled ? "translate-x-[18px]" : "translate-x-0.5"
                            }`} />
                          </button>
                        </div>
                      </div>

                      {/* Editable fields */}
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1">
                          <span className="text-[9px] font-mono uppercase tracking-widest text-text-tertiary">Agent</span>
                          <select value={s.agent_id}
                            onChange={(e) => {
                              const next = { ...cfg };
                              next.schedules = next.schedules.map((x, i) =>
                                i === idx ? { ...x, agent_id: e.target.value } : x,
                              );
                              setCfg(next);
                            }}
                            onBlur={() => saveConfig(cfg)}
                            className="w-full bg-bg-card border border-white/[0.08] rounded px-2 py-1 text-xs font-mono">
                            {validAgentIds.filter((aid) => aid !== "orchestrator" || s.agent_id === "orchestrator")
                              .concat(s.agent_id === "orchestrator" ? [] : ["orchestrator"])
                              .filter((v, i, arr) => arr.indexOf(v) === i)
                              .map((aid) => <option key={aid} value={aid} className="bg-bg-card">{aid}</option>)}
                          </select>
                        </label>
                        <label className="space-y-1">
                          <span className="text-[9px] font-mono uppercase tracking-widest text-text-tertiary">Interval (min)</span>
                          <input type="number" min={5} value={s.interval_minutes}
                            onChange={(e) => {
                              const v = parseInt(e.target.value, 10);
                              const next = { ...cfg };
                              next.schedules = next.schedules.map((x, i) =>
                                i === idx ? { ...x, interval_minutes: Number.isFinite(v) ? Math.max(5, v) : x.interval_minutes } : x,
                              );
                              setCfg(next);
                            }}
                            onBlur={() => saveConfig(cfg)}
                            className="w-full bg-bg-card border border-white/[0.08] rounded px-2 py-1 text-xs font-mono" />
                        </label>
                      </div>

                      <label className="block space-y-1">
                        <span className="text-[9px] font-mono uppercase tracking-widest text-text-tertiary">Prompt</span>
                        <textarea value={s.prompt}
                          onChange={(e) => {
                            const next = { ...cfg };
                            next.schedules = next.schedules.map((x, i) =>
                              i === idx ? { ...x, prompt: e.target.value } : x,
                            );
                            setCfg(next);
                          }}
                          onBlur={() => saveConfig(cfg)}
                          rows={2}
                          className="w-full bg-bg-card border border-white/[0.08] rounded px-2 py-1 text-xs font-mono leading-relaxed resize-y" />
                      </label>

                      {/* Phase 4 — Allow background trading. Only offered
                          for order-capable agents (trade-planner /
                          orchestrator). Off by default. Even when on:
                          paper only, $5k/call cap, 10/hour rate limit,
                          all safety rails still apply. */}
                      {cfg.order_capable_agents?.includes(s.agent_id) && (
                        <div className="flex items-start justify-between gap-3 pt-2 border-t border-white/[0.04]">
                          <div className="flex-1 min-w-0">
                            <p className="text-[10px] font-mono uppercase tracking-widest text-amber-400">
                              Allow background trading
                            </p>
                            <p className="text-[10px] text-text-tertiary mt-0.5 leading-snug">
                              If ON, this schedule can stage paper trades autonomously.
                              Paper only · $5k/call · rate-limited · all safety rails apply.
                            </p>
                          </div>
                          <button onClick={() => {
                            const next = { ...cfg };
                            next.schedules = next.schedules.map((x, i) =>
                              i === idx ? { ...x, allow_trading: !x.allow_trading } : x,
                            );
                            saveConfig(next);
                          }}
                            disabled={saving}
                            title={s.allow_trading ? "Disable background trading" : "Enable background trading"}
                            className={`relative w-9 h-5 rounded-full transition-colors flex-shrink-0 ${
                              s.allow_trading ? "bg-amber-500" : "bg-bg-elevated"
                            }`}>
                            <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                              s.allow_trading ? "translate-x-[18px]" : "translate-x-0.5"
                            }`} />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Recent runs log */}
              <div className="space-y-2">
                <p className="text-[10px] font-mono uppercase tracking-widest text-text-tertiary">
                  Recent runs · {cfg.recent_runs.length}
                </p>
                {cfg.recent_runs.length === 0 ? (
                  <p className="text-xs text-text-tertiary italic">No runs logged yet. Enable a schedule or use Run now.</p>
                ) : (
                  <ul className="space-y-1 bg-bg-card border border-white/[0.04] rounded-lg p-2 max-h-[260px] overflow-y-auto">
                    {cfg.recent_runs.map((r, i) => {
                      const ts = new Date(r.started_at);
                      const sev = r.severity ?? "info";
                      const sevColor =
                        sev === "critical" ? "#e05252" :
                        sev === "elevated" ? "#f59e0b" :
                        sev === "success"  ? "#22c55e" : "#6b7280";
                      return (
                        <li key={i} className="flex items-baseline gap-2 text-[10px] font-mono px-2 py-1 rounded hover:bg-white/[0.02]">
                          <span className="w-1.5 h-1.5 rounded-full flex-shrink-0 mt-1"
                                style={{ background: sevColor }} />
                          <span className="text-text-tertiary tabular-nums flex-shrink-0">
                            {ts.toLocaleTimeString()}
                          </span>
                          <span className="font-semibold flex-shrink-0" style={{ color: sevColor }}>
                            {r.schedule_id}
                          </span>
                          {r.notified && (
                            <span className="text-[8px] font-bold text-yellow-400 flex-shrink-0 uppercase tracking-wider">
                              notified
                            </span>
                          )}
                          <span className="text-text-secondary truncate">
                            {r.error ? `err: ${r.error}` : (r.reason || "—")}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <p className="text-[10px] text-text-tertiary leading-relaxed">
                <strong>Note:</strong> CRITICAL / ELEVATED findings (and Portfolio Heat &gt; 8%) fire
                an <code>agent.alert</code> event through the notifications engine,
                hitting Discord / SMS / audit per your notification config.
                Routine findings are audit-only.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Agent Info Popover ──────────────────────────────────
// Reveals an agent's backend role + data-sent summary. Mounted in the
// chat header so users can audit what each agent does before firing it.
function AgentInfoPopover({ agent }: { agent: AgentConfig }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Click-outside to close
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((o) => !o)}
        title="What does this agent do?"
        className="text-[10px] px-2 py-1 rounded bg-bg-elevated text-text-tertiary hover:text-text-secondary transition-colors flex items-center gap-1">
        <Info size={11} /> Info
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 z-50 w-[340px] bg-bg-card border border-white/[0.08] rounded-xl shadow-2xl p-4 text-xs font-body space-y-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
                 style={{ background: agent.color + "22" }}>
              {(() => { const Icon = agent.icon; return <Icon size={14} style={{ color: agent.color }} />; })()}
            </div>
            <div>
              <p className="font-heading text-sm font-semibold">{agent.name}</p>
              <p className="text-[10px] text-text-tertiary font-mono">{agent.id}</p>
            </div>
          </div>
          <div>
            <p className="text-[9px] font-mono uppercase tracking-widest text-text-tertiary mb-1">Role</p>
            <p className="text-xs leading-relaxed text-text-primary">{agent.role}</p>
          </div>
          <div>
            <p className="text-[9px] font-mono uppercase tracking-widest text-text-tertiary mb-1">Data sent on every run</p>
            <ul className="text-xs leading-relaxed text-text-secondary space-y-0.5 list-disc pl-4">
              <li>Your portfolio snapshot (positions, weights, P&amp;L, sectors)</li>
              <li>Up to 10 prior messages in this chat</li>
              <li>The agent_id routes to a specialized backend system prompt</li>
            </ul>
            <p className="text-[10px] text-text-tertiary mt-2">
              Your message + portfolio are forwarded to Anthropic Claude. Payload is plaintext in transit.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
