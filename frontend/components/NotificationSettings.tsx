/**
 * NotificationSettings — menu for subscribing event types to alert channels.
 *
 * Shows which channels are wired (Discord, SMS, Stdout, Audit), lets you pick
 * which events go to which channel, and provides a one-click test send.
 *
 * Backend endpoints used:
 *   GET  /api/notifications/status   — channel wiring + current subscriptions
 *   PUT  /api/notifications/config   — update subscriptions
 *   POST /api/notifications/test     — fire a test event
 */
"use client";

import { useEffect, useState, useCallback } from "react";
import {
  MessageSquare, Send, CheckCircle2, XCircle, Loader2, RefreshCw,
  AlertCircle, Zap,
} from "lucide-react";
import { apiFetch, API_BASE } from "@/lib/api";
import { useToast } from "@/components/Toast";

interface ChannelsReady {
  discord: boolean;
  sms: boolean;
  stdout: boolean;
  audit: boolean;
}

interface NotifConfig {
  enabled: boolean;
  subscriptions: Record<string, string[]>;
  quiet_hours_utc: string | null;
  rate_limit_per_minute: number;
}

interface NotifStatus {
  config: NotifConfig;
  channels_ready: ChannelsReady;
  event_types: string[];
}

const CHANNEL_NAMES: Array<{ key: keyof ChannelsReady; label: string; setup: string }> = [
  { key: "discord", label: "Discord", setup: "Set DISCORD_WEBHOOK_URL in .env (Server Settings → Integrations → Webhooks)" },
  { key: "sms",     label: "SMS",     setup: "Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM, TWILIO_TO in .env" },
  { key: "stdout",  label: "Stdout",  setup: "Always on (server log)" },
  { key: "audit",   label: "Audit",   setup: "Always on (data/notifications.jsonl)" },
];

const EVENT_DESCRIPTIONS: Record<string, string> = {
  "order.filled":      "Paper or live fill confirmed",
  "order.rejected":    "Safety rail blocked an order",
  "signal.fired":      "Scanner surfaced a high-conviction setup",
  "signal.executed":   "Bot auto-placed a trade",
  "regime.changed":    "Market regime transitioned",
  "rail.breached":     "Daily loss cap or circuit breaker hit",
  "tv.alert":          "TradingView webhook fired",
  "system.error":      "Uncaught engine failure",
};

export function NotificationSettings() {
  const toast = useToast();
  const [status, setStatus] = useState<NotifStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<Record<string, boolean> | null>(null);
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await apiFetch<NotifStatus>("/api/notifications/status");
    if (res) setStatus(res);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const toggleChannel = useCallback(async (eventType: string, channel: string) => {
    if (!status) return;
    const current = status.config.subscriptions[eventType] ?? [];
    const next = current.includes(channel)
      ? current.filter(c => c !== channel)
      : [...current, channel];
    const newSubs = { ...status.config.subscriptions, [eventType]: next };
    setSaving(true);
    const res = await fetch(`${API_BASE}/api/notifications/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscriptions: newSubs }),
    });
    if (res.ok) {
      setStatus({ ...status, config: { ...status.config, subscriptions: newSubs } });
    }
    setSaving(false);
  }, [status]);

  const runTest = useCallback(async () => {
    setTesting(true);
    setTestResult(null);
    const res = await fetch(`${API_BASE}/api/notifications/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channel: "all",
        message: "Test from Lumare /notifications settings page.",
        severity: "info",
      }),
    });
    if (res.ok) {
      const data = await res.json();
      setTestResult(data.results);
      const anySuccess = Object.values(data.results as Record<string, boolean>).some(Boolean);
      if (anySuccess) {
        toast.success("Test notification sent", `Channels: ${Object.entries(data.results).filter(([, v]) => v).map(([k]) => k).join(", ")}`);
      } else {
        toast.warn("No channel delivered the test", "Check .env keys for Discord/SMS");
      }
    } else {
      toast.error("Test failed", `HTTP ${res.status}`);
    }
    setTesting(false);
  }, [toast]);

  if (loading) {
    return (
      <div className="bg-bg-card rounded-xl border border-white/[0.04] p-6 flex items-center justify-center gap-2">
        <Loader2 size={14} className="animate-spin text-white/40" />
        <span className="text-xs font-mono text-white/40">Loading notification settings…</span>
      </div>
    );
  }

  if (!status) {
    return (
      <div className="bg-bg-card rounded-xl border border-white/[0.04] p-6 text-xs text-amber-400">
        Unable to load notification settings — check API is running on port 8000.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Channel status */}
      <div className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3 border-b border-white/[0.04]">
          <div className="flex items-center gap-2">
            <MessageSquare size={14} className="text-[#8b5cf6]" />
            <h3 className="font-heading text-sm font-semibold text-white">Alert Channels</h3>
          </div>
          <div className="flex gap-2">
            <button
              onClick={runTest}
              disabled={testing}
              className="flex items-center gap-1 px-2 py-1 rounded bg-[#8b5cf6]/10 border border-[#8b5cf6]/30 text-[#8b5cf6] text-[11px] font-mono hover:bg-[#8b5cf6]/20 disabled:opacity-50 transition-colors"
            >
              {testing ? <Loader2 size={10} className="animate-spin" /> : <Send size={10} />}
              Send Test
            </button>
            <button
              onClick={load}
              className="p-1 rounded hover:bg-white/[0.06] text-white/40 hover:text-white transition-colors"
              title="Refresh"
            >
              <RefreshCw size={12} />
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4">
          {CHANNEL_NAMES.map(({ key, label, setup }) => {
            const ready = status.channels_ready[key];
            return (
              <div key={key} className="px-5 py-3 border-r border-white/[0.04] last:border-r-0">
                <div className="flex items-center gap-2 mb-0.5">
                  {ready ? (
                    <CheckCircle2 size={12} className="text-[#22c55e] flex-shrink-0" />
                  ) : (
                    <XCircle size={12} className="text-white/30 flex-shrink-0" />
                  )}
                  <span className="text-xs font-mono font-semibold text-white">{label}</span>
                </div>
                <p className="text-[10px] text-white/40 leading-tight">
                  {ready ? "ready" : "not configured"}
                </p>
                {!ready && (
                  <p className="text-[9px] text-white/30 mt-1 leading-snug" title={setup}>
                    {setup.slice(0, 40)}{setup.length > 40 ? "…" : ""}
                  </p>
                )}
                {testResult && testResult[key] != null && (
                  <p className={`text-[9px] font-mono mt-1 ${testResult[key] ? "text-[#22c55e]" : "text-[#e05252]"}`}>
                    {testResult[key] ? "✓ sent" : "✗ failed"}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Subscription matrix */}
      <div className="bg-bg-card rounded-xl border border-white/[0.04] overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3 border-b border-white/[0.04]">
          <div className="flex items-center gap-2">
            <Zap size={14} className="text-[#8b5cf6]" />
            <h3 className="font-heading text-sm font-semibold text-white">
              Event Subscriptions
            </h3>
            {saving && (
              <span className="text-[10px] font-mono text-white/40 flex items-center gap-1">
                <Loader2 size={9} className="animate-spin" /> saving…
              </span>
            )}
          </div>
        </div>
        <div>
          <div className="grid grid-cols-[1fr_auto_auto_auto_auto] gap-0 text-[9px] sm:text-[10px] font-mono uppercase tracking-wider text-white/40 px-3 sm:px-5 py-2 border-b border-white/[0.04]">
            <div>Event</div>
            <div className="px-1 sm:px-3 text-center w-11 sm:w-20">Disc</div>
            <div className="px-1 sm:px-3 text-center w-11 sm:w-20">SMS</div>
            <div className="px-1 sm:px-3 text-center w-11 sm:w-20">Out</div>
            <div className="px-1 sm:px-3 text-center w-11 sm:w-20">Audit</div>
          </div>
          {status.event_types.map(evt => {
            const subs = status.config.subscriptions[evt] ?? [];
            return (
              <div
                key={evt}
                className="grid grid-cols-[1fr_auto_auto_auto_auto] gap-0 px-3 sm:px-5 py-2 border-b border-white/[0.04] last:border-b-0 items-center text-xs"
              >
                <div className="min-w-0 pr-1">
                  <p className="font-mono text-white text-[11px] sm:text-xs truncate">{evt}</p>
                  <p className="text-[10px] text-white/40 truncate">{EVENT_DESCRIPTIONS[evt] ?? ""}</p>
                </div>
                {(["discord", "sms", "stdout", "audit"] as const).map(ch => {
                  const on = subs.includes(ch);
                  const channelReady = status.channels_ready[ch];
                  return (
                    <div key={ch} className="px-1 sm:px-3 text-center w-11 sm:w-20">
                      <button
                        onClick={() => toggleChannel(evt, ch)}
                        disabled={saving || (!channelReady && ch !== "audit" && ch !== "stdout")}
                        title={!channelReady ? "Channel not configured yet" : on ? "Click to unsubscribe" : "Click to subscribe"}
                        className={`w-7 h-7 sm:w-6 sm:h-6 rounded transition-colors text-xs ${
                          on
                            ? "bg-[#22c55e]/20 text-[#22c55e] border border-[#22c55e]/50"
                            : "bg-white/[0.03] text-white/30 border border-white/[0.06] hover:bg-white/[0.06]"
                        } disabled:opacity-30 disabled:cursor-not-allowed`}
                      >
                        {on ? "✓" : ""}
                      </button>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div className="flex items-start gap-2 px-5 py-3 border-t border-white/[0.04] bg-bg-card">
          <AlertCircle size={11} className="text-white/40 mt-0.5 flex-shrink-0" />
          <p className="text-[10px] text-white/50 leading-relaxed">
            Discord works immediately after setting <code className="font-mono text-white/70">DISCORD_WEBHOOK_URL</code> in <code className="font-mono text-white/70">.env</code>.
            Create a webhook: Discord server → Settings → Integrations → Webhooks → New Webhook → copy URL.
            SMS requires a Twilio account + phone number.
          </p>
        </div>
      </div>
    </div>
  );
}
