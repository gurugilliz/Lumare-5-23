"""
engine.py — Lumare notification bus.

Event flow:
    caller → send_event(Event(...)) → NotificationEngine → active channels

Channels (pluggable):
  - DiscordWebhook: POSTs to a webhook URL. Free. Works the moment a URL is set.
  - TwilioSMS:      Sends SMS. Requires TWILIO_* env vars.
  - StdoutLog:      Always on. Prints events to the server log (audit trail).
  - JsonlAudit:     Always on. Appends events to data/notifications.jsonl.

Subscription config lives in config/notifications.json. Each event type maps
to a list of channel names. Example:
  {
    "subscriptions": {
      "order.filled":    ["discord", "sms"],
      "signal.fired":    ["discord"],
      "rail.blocked":    ["discord", "sms"],
      "regime.changed":  ["discord"]
    }
  }

Env vars:
  DISCORD_WEBHOOK_URL      — e.g. https://discord.com/api/webhooks/...
  TWILIO_ACCOUNT_SID       — Twilio credentials
  TWILIO_AUTH_TOKEN
  TWILIO_FROM              — e.g. +14155551234 (your Twilio number)
  TWILIO_TO                — your phone, e.g. +19175551234
"""
from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone
from enum import Enum
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger(__name__)

CONFIG_PATH = Path("config/notifications.json")
AUDIT_PATH = Path("data/notifications.jsonl")

# ---------------------------------------------------------------------------
# Event schema
# ---------------------------------------------------------------------------

class EventType(str, Enum):
    ORDER_FILLED       = "order.filled"         # paper or live fill confirmed
    ORDER_REJECTED     = "order.rejected"       # safety rail blocked an order
    SIGNAL_FIRED       = "signal.fired"         # scanner picked a high-conviction setup
    SIGNAL_EXECUTED    = "signal.executed"      # bot auto-placed a trade
    REGIME_CHANGED     = "regime.changed"       # market regime transitioned
    RAIL_BREACHED      = "rail.breached"        # daily loss cap / circuit breaker
    TV_ALERT           = "tv.alert"             # TradingView webhook received
    SYSTEM_ERROR       = "system.error"         # uncaught engine failure
    AGENT_ALERT        = "agent.alert"          # Phase 3 — scheduled agent found something worth telling you


@dataclass
class Event:
    """Everything the channels need to render + route a notification."""
    type: EventType
    title: str
    body: str
    symbol: Optional[str] = None
    severity: str = "info"           # "info" | "success" | "warn" | "error"
    url: Optional[str] = None        # deep-link back into Lumare (e.g. /trade?symbol=SPY)
    meta: dict[str, Any] = field(default_factory=dict)
    timestamp: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())


DEFAULT_CONFIG: dict[str, Any] = {
    "enabled": True,
    "subscriptions": {
        EventType.ORDER_FILLED.value:    ["discord", "stdout", "audit"],
        EventType.ORDER_REJECTED.value:  ["discord", "stdout", "audit"],
        EventType.SIGNAL_FIRED.value:    ["discord", "audit"],
        EventType.SIGNAL_EXECUTED.value: ["discord", "sms", "stdout", "audit"],
        EventType.REGIME_CHANGED.value:  ["audit"],
        EventType.RAIL_BREACHED.value:   ["discord", "sms", "stdout", "audit"],
        EventType.TV_ALERT.value:        ["discord", "audit"],
        EventType.SYSTEM_ERROR.value:    ["discord", "stdout", "audit"],
        # Agent alerts default to the same routing as safety-rail breaches
        # (loud + persistent) because Phase 3 agents only fire AGENT_ALERT
        # when they find CRITICAL/ELEVATED conditions — routine findings
        # go to audit-only via a separate call path.
        EventType.AGENT_ALERT.value:     ["discord", "sms", "stdout", "audit"],
    },
    "quiet_hours_utc": None,   # e.g. "22:00-06:00" to mute non-critical events overnight
    "rate_limit_per_minute": 30,
    "notes": "Subscribe event types to channel names. Channels are: discord, sms, stdout, audit.",
}


def _load_config() -> dict[str, Any]:
    if not CONFIG_PATH.exists():
        CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        with CONFIG_PATH.open("w", encoding="utf-8") as f:
            json.dump(DEFAULT_CONFIG, f, indent=2)
        return dict(DEFAULT_CONFIG)
    try:
        with CONFIG_PATH.open("r", encoding="utf-8") as f:
            cfg = json.load(f)
        for k, v in DEFAULT_CONFIG.items():
            cfg.setdefault(k, v)
        return cfg
    except (json.JSONDecodeError, OSError) as e:
        logger.warning("Failed to read %s: %s — using defaults", CONFIG_PATH, e)
        return dict(DEFAULT_CONFIG)


def save_config(updates: dict[str, Any]) -> dict[str, Any]:
    cfg = _load_config()
    cfg.update(updates)
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    with CONFIG_PATH.open("w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)
    return cfg


# ---------------------------------------------------------------------------
# Channel implementations
# ---------------------------------------------------------------------------

SEVERITY_COLORS_DECIMAL = {
    "info":    0x8B5CF6,  # purple
    "success": 0x22C55E,  # green
    "warn":    0xF59E0B,  # amber
    "error":   0xE05252,  # red
}


def _discord_send(event: Event) -> bool:
    """Post a Discord embed. Returns True on success."""
    url = os.getenv("DISCORD_WEBHOOK_URL")
    if not url:
        logger.debug("Discord webhook URL not set, skipping")
        return False
    try:
        import httpx
    except ImportError:
        logger.warning("httpx not installed — install for Discord notifications")
        return False

    color = SEVERITY_COLORS_DECIMAL.get(event.severity, 0x8B5CF6)
    embed: dict[str, Any] = {
        "title": event.title[:256],
        "description": event.body[:4000],
        "color": color,
        "timestamp": event.timestamp,
        "footer": {"text": f"Lumare · {event.type.value}"},
    }
    if event.symbol:
        embed.setdefault("fields", []).append(
            {"name": "Symbol", "value": f"`{event.symbol}`", "inline": True}
        )
    for k, v in list(event.meta.items())[:5]:
        embed.setdefault("fields", []).append(
            {"name": str(k)[:256], "value": str(v)[:1024], "inline": True}
        )
    if event.url:
        embed["url"] = event.url

    payload = {"username": "Lumare", "embeds": [embed]}

    try:
        with httpx.Client(timeout=10.0) as client:
            r = client.post(url, json=payload)
        return r.status_code in (200, 204)
    except Exception as exc:
        logger.warning("Discord send failed: %s", exc)
        return False


def _sms_send(event: Event) -> bool:
    """Send SMS via Twilio. Returns True on success."""
    sid = os.getenv("TWILIO_ACCOUNT_SID")
    token = os.getenv("TWILIO_AUTH_TOKEN")
    from_ = os.getenv("TWILIO_FROM")
    to = os.getenv("TWILIO_TO")
    if not all([sid, token, from_, to]):
        logger.debug("Twilio not fully configured, skipping SMS")
        return False
    try:
        from twilio.rest import Client  # type: ignore
    except ImportError:
        logger.warning("twilio package not installed — run: pip install twilio")
        return False

    # Keep message compact (SMS charges per segment, 160 chars each)
    body = f"[Lumare] {event.title}\n{event.body}"[:320]
    try:
        Client(sid, token).messages.create(body=body, from_=from_, to=to)
        return True
    except Exception as exc:
        logger.warning("Twilio send failed: %s", exc)
        return False


def _stdout_send(event: Event) -> bool:
    logger.info("[NOTIFY %s] %s — %s", event.severity.upper(), event.title, event.body)
    return True


def _audit_send(event: Event) -> bool:
    AUDIT_PATH.parent.mkdir(parents=True, exist_ok=True)
    rec = {**asdict(event), "type": event.type.value}
    try:
        with AUDIT_PATH.open("a", encoding="utf-8") as f:
            f.write(json.dumps(rec, default=str) + "\n")
        return True
    except OSError as exc:
        logger.warning("Audit write failed: %s", exc)
        return False


CHANNELS: dict[str, Any] = {
    "discord": _discord_send,
    "sms":     _sms_send,
    "stdout":  _stdout_send,
    "audit":   _audit_send,
}


# ---------------------------------------------------------------------------
# Engine
# ---------------------------------------------------------------------------

class NotificationEngine:
    """Routes events to subscribed channels, rate-limits, and audits."""

    def __init__(self) -> None:
        self._recent_sends: list[float] = []  # for rate limiting

    def _rate_limit_ok(self, cfg: dict[str, Any]) -> bool:
        import time
        cap = int(cfg.get("rate_limit_per_minute", 30) or 30)
        now = time.time()
        cutoff = now - 60
        self._recent_sends = [t for t in self._recent_sends if t >= cutoff]
        if len(self._recent_sends) >= cap:
            return False
        self._recent_sends.append(now)
        return True

    def send(self, event: Event) -> dict[str, bool]:
        """Dispatch event to all subscribed channels. Returns per-channel result."""
        cfg = _load_config()
        if not cfg.get("enabled", True):
            return {"(disabled)": False}
        if not self._rate_limit_ok(cfg):
            logger.warning("Notification rate limit hit; dropping event %s", event.type.value)
            return {"(rate_limited)": False}

        subs = cfg.get("subscriptions", {})
        channels = subs.get(event.type.value, ["audit"])
        results: dict[str, bool] = {}
        for ch in channels:
            fn = CHANNELS.get(ch)
            if fn is None:
                results[ch] = False
                continue
            try:
                results[ch] = bool(fn(event))
            except Exception as exc:
                logger.warning("Channel %s threw: %s", ch, exc)
                results[ch] = False
        return results


# Process-wide singleton — pragmatic for now.
_engine: Optional[NotificationEngine] = None


def get_engine() -> NotificationEngine:
    global _engine
    if _engine is None:
        _engine = NotificationEngine()
    return _engine


def send_event(event: Event) -> dict[str, bool]:
    """Convenience — same as get_engine().send(event). Never raises."""
    try:
        return get_engine().send(event)
    except Exception as exc:
        logger.warning("send_event failed: %s", exc)
        return {"(error)": False}


# ---------------------------------------------------------------------------
# Public helpers for config UI
# ---------------------------------------------------------------------------

def get_status() -> dict[str, Any]:
    """What's configured, what channels are enabled, last audit entry."""
    cfg = _load_config()
    channel_status = {
        "discord":  bool(os.getenv("DISCORD_WEBHOOK_URL")),
        "sms":      all(os.getenv(k) for k in ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN",
                                                "TWILIO_FROM", "TWILIO_TO")),
        "stdout":   True,
        "audit":    True,
    }
    return {
        "config": cfg,
        "channels_ready": channel_status,
        "event_types": [e.value for e in EventType],
    }
