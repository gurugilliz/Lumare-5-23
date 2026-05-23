"""
agent_cron.py — scheduled agent runs (Phase 3).

Runs configured agents on an interval with the Phase-1 tool-use loop,
parses their output for severity markers, and routes CRITICAL / ELEVATED
findings into the existing notifications engine.

Architectural parity with `scanner_cron.py`:
  - Opt-in: default config disabled; user flips `enabled: true` per schedule.
  - Config reloaded each tick so toggles take effect without restart.
  - Dedupe: we key by (schedule_id, severity_summary_hash, UTC-day) so the
    same "heat is 8.2%" finding doesn't fire twice in one day.
  - Lifecycle hooks start/stop from FastAPI lifespan.

Agent output → severity mapping:
  * Lines starting with **CRITICAL** → severity="error", always notify.
  * Lines starting with **ELEVATED** → severity="warn", notify.
  * Lines with "A+" grade detected → severity="success", notify.
  * Neither → severity="info", audit-only (no push notification).

Config: `config/agent_schedules.json`
    {
      "enabled": true,
      "schedules": [
        {"id": "morning-risk", "agent_id": "risk-monitor",
         "interval_minutes": 60, "prompt": "...", "enabled": true,
         "universe_context": "lumare7", "quiet_hours_utc": "22:00-06:00"},
        ...
      ]
    }

State: `data/agent_schedules_state.json` — {schedule_id: last_run_iso, ...}
Log:   `data/agent_cron_runs.jsonl` — one line per scheduled run
Dedupe:`data/agent_cron_dedupe.json` — {schedule_id: {day: [sig_hash]}}
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
from dataclasses import dataclass, field
from datetime import datetime, date, timezone, timedelta
from pathlib import Path
from typing import Any, Optional

from loguru import logger


# ---------------------------------------------------------------------------
# Paths + defaults
# ---------------------------------------------------------------------------

CONFIG_PATH  = Path("config/agent_schedules.json")
STATE_PATH   = Path("data/agent_schedules_state.json")
DEDUPE_PATH  = Path("data/agent_cron_dedupe.json")
LOG_PATH     = Path("data/agent_cron_runs.jsonl")


def _default_schedule(schedule_id: str, agent_id: str, every_minutes: int,
                      prompt: str) -> dict[str, Any]:
    return {
        "id":               schedule_id,
        "agent_id":         agent_id,
        "interval_minutes": every_minutes,
        "prompt":           prompt,
        "enabled":          False,           # OFF by default — user opts in
        "quiet_hours_utc":  None,            # optional "22:00-06:00"
    }


DEFAULT_CONFIG: dict[str, Any] = {
    "enabled": False,                     # master switch — default OFF
    "notes": (
        "Scheduled agent runs. Each schedule fires its agent via the same "
        "tool-using loop /api/agent/strategy uses. Output is parsed for "
        "CRITICAL / ELEVATED severity markers; findings at those levels "
        "fire an AGENT_ALERT event through the notifications engine "
        "(Discord / SMS / audit). Routine info-level findings are "
        "audit-only — no push spam."
    ),
    "schedules": [
        _default_schedule(
            "morning-risk-check", "risk-monitor", 60,
            "Full risk audit. Report any CRITICAL positions-at-stop, "
            "daily-loss-cap risk, or correlation spikes.",
        ),
        _default_schedule(
            "setup-hunt", "market-scanner", 30,
            "Scan every position for developing setups. Flag any A+ or "
            "urgency-5 situations.",
        ),
        _default_schedule(
            "daily-orchestrator", "orchestrator", 240,
            "Give me a daily executive summary: best trade right now, "
            "biggest portfolio risk, any CRITICAL findings.",
        ),
    ],
}


# ---------------------------------------------------------------------------
# Config + state IO
# ---------------------------------------------------------------------------

def load_config() -> dict[str, Any]:
    if not CONFIG_PATH.exists():
        CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        save_config(DEFAULT_CONFIG)
        return dict(DEFAULT_CONFIG)
    try:
        raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        # Merge — protect against field renames + provide defaults for
        # schedules that don't carry every key.
        merged = dict(DEFAULT_CONFIG)
        merged.update(raw)
        if "schedules" not in merged or not isinstance(merged["schedules"], list):
            merged["schedules"] = list(DEFAULT_CONFIG["schedules"])
        return merged
    except Exception as exc:
        logger.warning("agent_cron: config load failed, using defaults: {}", exc)
        return dict(DEFAULT_CONFIG)


def save_config(cfg: dict[str, Any]) -> None:
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(json.dumps(cfg, indent=2), encoding="utf-8")


def _load_state() -> dict[str, str]:
    if not STATE_PATH.exists():
        return {}
    try:
        return json.loads(STATE_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}


def _save_state(state: dict[str, str]) -> None:
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    STATE_PATH.write_text(json.dumps(state, indent=2), encoding="utf-8")


def _load_dedupe() -> dict[str, dict[str, list[str]]]:
    if not DEDUPE_PATH.exists():
        return {}
    try:
        return json.loads(DEDUPE_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}


def _save_dedupe(d: dict[str, dict[str, list[str]]]) -> None:
    DEDUPE_PATH.parent.mkdir(parents=True, exist_ok=True)
    DEDUPE_PATH.write_text(json.dumps(d, indent=2), encoding="utf-8")


def _log_run(entry: dict[str, Any]) -> None:
    LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    with LOG_PATH.open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry, default=str) + "\n")


# ---------------------------------------------------------------------------
# Severity parser
# ---------------------------------------------------------------------------

@dataclass
class Severity:
    """Parsed severity summary for a scheduled agent's output."""
    level:    str            # "critical" | "elevated" | "info" | "success"
    reason:   str            # short one-line summary for the notification body
    highlights: list[str] = field(default_factory=list)
    # Tickers mentioned in the CRITICAL/ELEVATED section (for alert routing)
    tickers:   list[str] = field(default_factory=list)


_CRIT_RE   = re.compile(r"\*?\*?CRITICAL[^\n]*", re.IGNORECASE)
_ELEV_RE   = re.compile(r"\*?\*?ELEVATED[^\n]*", re.IGNORECASE)
# `\bA\+` — note NO trailing \b because `+` is a non-word character and
# there's no word-boundary between `+` and a trailing space. Match A+
# followed by end-of-string OR a non-alphanumeric.
_APLUS_RE  = re.compile(r"\bA\+(?![A-Za-z0-9])")
_TICKER_RE = re.compile(r"\$([A-Z]{1,6})\b")
_HEAT_RE   = re.compile(r"(?:portfolio\s+heat|total\s+heat)[:\s]+(\d+(?:\.\d+)?)\s*%", re.IGNORECASE)


def parse_severity(text: str) -> Severity:
    """
    Classify an agent's output for alert routing.

    Rules (first match wins):
      1. Explicit "CRITICAL" marker → critical
      2. Portfolio heat > 8% → critical (risk-monitor's own threshold)
      3. Explicit "ELEVATED" marker → elevated
      4. Explicit "A+" grade mentioned → success (a high-conviction setup)
      5. Otherwise → info (audit-only)
    """
    if not text:
        return Severity(level="info", reason="empty response")

    crit_hits = _CRIT_RE.findall(text)
    elev_hits = _ELEV_RE.findall(text)
    aplus_hits = _APLUS_RE.findall(text)
    all_tickers = list({m for m in _TICKER_RE.findall(text)})

    # Heat check — risk monitor speaks "TOTAL PORTFOLIO HEAT: 9.4%"
    heat_match = _HEAT_RE.search(text)
    heat_pct   = float(heat_match.group(1)) if heat_match else None

    if crit_hits:
        return Severity(
            level="critical",
            reason=crit_hits[0][:140].strip().lstrip("*").strip(),
            highlights=[h[:140].strip().lstrip("*").strip() for h in crit_hits[:3]],
            tickers=all_tickers[:10],
        )

    if heat_pct is not None and heat_pct > 8.0:
        return Severity(
            level="critical",
            reason=f"Portfolio heat {heat_pct:.1f}% exceeds the 8% hedge threshold",
            highlights=[f"Heat {heat_pct:.1f}%"],
            tickers=all_tickers[:10],
        )

    if elev_hits:
        return Severity(
            level="elevated",
            reason=elev_hits[0][:140].strip().lstrip("*").strip(),
            highlights=[h[:140].strip().lstrip("*").strip() for h in elev_hits[:3]],
            tickers=all_tickers[:10],
        )

    if aplus_hits:
        return Severity(
            level="success",
            reason="A+ grade setup detected",
            tickers=all_tickers[:10],
        )

    return Severity(level="info", reason="routine run, nothing to escalate")


def _sig_hash(sev: Severity) -> str:
    key = f"{sev.level}|{sev.reason}|{','.join(sorted(sev.tickers))}"
    return hashlib.sha1(key.encode("utf-8")).hexdigest()[:12]


# ---------------------------------------------------------------------------
# Run one schedule
# ---------------------------------------------------------------------------

async def run_schedule_once(schedule: dict[str, Any], portfolio_context: str = "") -> dict[str, Any]:
    """
    Execute a single scheduled agent run. Logs the result + fires a
    notification event if the parsed severity warrants it.

    Phase 4 safety: scheduled runs NEVER place orders by default. To allow
    a schedule to stage paper trades automatically, set
    `"allow_trading": true` on the schedule. Even then, the per-agent
    notional cap + system-wide rate limit still apply.

    Returns a summary dict suitable for an /agents UI history view.
    """
    # Late import to avoid a cycle with backend/api/app.py at module load.
    from backend.api.app import (
        _run_agent_with_tools, _agent_can_trade, _ORDER_CAPABLE_AGENTS,
    )

    started_at = datetime.now(timezone.utc)
    sched_id   = schedule.get("id", "unknown")
    agent_id   = schedule.get("agent_id", "")
    prompt     = schedule.get("prompt", "")

    # Default: background runs DON'T place trades, even for trade-planner /
    # orchestrator. User has to explicitly opt a schedule in.
    allow_trading_on_this_schedule = bool(schedule.get("allow_trading", False))

    # Fence agent trade capability at the contextvar level. This overrides
    # _run_agent_with_tools' per-agent default so the order tool isn't
    # even offered to the LLM for background runs.
    trade_cap_token = _agent_can_trade.set(
        allow_trading_on_this_schedule and agent_id.lower() in _ORDER_CAPABLE_AGENTS
    )

    try:
        result = await _run_agent_with_tools(
            agent_id=agent_id,
            message=prompt,
            portfolio_context=portfolio_context,
            history=[],
            allow_delegation=(agent_id == "orchestrator"),
            max_iterations=6,
        )
        response = result.get("response", "")
        tool_trace = result.get("tool_trace", [])
    except Exception as exc:
        logger.exception("agent_cron: {} failed", sched_id)
        _agent_can_trade.reset(trade_cap_token)
        entry = {
            "schedule_id": sched_id,
            "agent_id":    agent_id,
            "started_at":  started_at.isoformat(),
            "finished_at": datetime.now(timezone.utc).isoformat(),
            "status":      "error",
            "error":       str(exc)[:500],
        }
        _log_run(entry)
        return entry

    # Reached only on happy path — reset the trade-capability fence here.
    _agent_can_trade.reset(trade_cap_token)

    sev = parse_severity(response)

    # Dedupe: don't re-fire the same severity+reason in the same UTC day.
    fired = False
    today_key = started_at.date().isoformat()
    sh = _sig_hash(sev)
    dedupe = _load_dedupe()
    already_fired = dedupe.setdefault(sched_id, {}).setdefault(today_key, [])
    should_notify = sev.level in ("critical", "elevated", "success")
    if should_notify and sh not in already_fired:
        _fire_agent_alert(schedule, sev, response)
        already_fired.append(sh)
        _save_dedupe(dedupe)
        fired = True

    finished_at = datetime.now(timezone.utc)
    entry = {
        "schedule_id":  sched_id,
        "agent_id":     agent_id,
        "started_at":   started_at.isoformat(),
        "finished_at":  finished_at.isoformat(),
        "duration_s":   round((finished_at - started_at).total_seconds(), 2),
        "status":       "ok",
        "severity":     sev.level,
        "reason":       sev.reason,
        "tickers":      sev.tickers,
        "notified":     fired,
        "tool_calls":   len(tool_trace),
        "response_head": response[:400],
    }
    _log_run(entry)

    state = _load_state()
    state[sched_id] = finished_at.isoformat()
    _save_state(state)

    return entry


def _fire_agent_alert(schedule: dict[str, Any], sev: Severity, body: str) -> None:
    """Route a severity finding through the existing notification engine."""
    try:
        from backend.notifications import send_event, Event, EventType
    except Exception as exc:
        logger.debug("agent_cron: notification engine unavailable: {}", exc)
        return
    severity_map = {
        "critical": "error",
        "elevated": "warn",
        "success":  "success",
        "info":     "info",
    }
    send_event(Event(
        type=EventType.AGENT_ALERT,
        title=f"[{schedule.get('agent_id')}] {sev.reason[:100]}",
        body=body[:2000],
        severity=severity_map.get(sev.level, "info"),
        url="/agents",
        meta={
            "schedule_id": schedule.get("id"),
            "agent_id":    schedule.get("agent_id"),
            "severity":    sev.level,
            "tickers":     sev.tickers,
            "highlights":  sev.highlights,
        },
    ))


# ---------------------------------------------------------------------------
# Interval loop
# ---------------------------------------------------------------------------

_cron_task: Optional[asyncio.Task] = None


async def _cron_loop():
    logger.info("agent_cron: loop started")
    while True:
        try:
            cfg = load_config()
            if not cfg.get("enabled", False):
                await asyncio.sleep(30)
                continue

            now = datetime.now(timezone.utc)
            state = _load_state()
            schedules = cfg.get("schedules", [])

            for sched in schedules:
                if not sched.get("enabled", False):
                    continue
                sid = sched.get("id")
                if not sid:
                    continue
                interval_min = float(sched.get("interval_minutes", 60))
                last_iso = state.get(sid)
                due = True
                if last_iso:
                    try:
                        last = datetime.fromisoformat(last_iso)
                        if (now - last).total_seconds() < interval_min * 60:
                            due = False
                    except Exception:
                        due = True
                # Quiet-hours gate (UTC "HH:MM-HH:MM" window).
                if due and sched.get("quiet_hours_utc"):
                    if _in_quiet_window(now, sched["quiet_hours_utc"]):
                        due = False
                if due:
                    logger.info("agent_cron: firing schedule {}", sid)
                    try:
                        await run_schedule_once(sched)
                    except Exception as exc:
                        logger.warning("agent_cron: run {} failed: {}", sid, exc)
            # Sleep a short fixed interval; per-schedule intervals are enforced
            # via the `due` check above.
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            break
        except Exception as exc:
            logger.warning("agent_cron: tick failed: {}", exc)
            await asyncio.sleep(30)
    logger.info("agent_cron: loop stopped")


def _in_quiet_window(now: datetime, window: str) -> bool:
    try:
        start_s, end_s = window.split("-")
        sh, sm = [int(x) for x in start_s.split(":")]
        eh, em = [int(x) for x in end_s.split(":")]
        cur_min = now.hour * 60 + now.minute
        start_min = sh * 60 + sm
        end_min   = eh * 60 + em
        if start_min <= end_min:
            return start_min <= cur_min < end_min
        # wraps midnight
        return cur_min >= start_min or cur_min < end_min
    except Exception:
        return False


def start_agent_cron() -> None:
    global _cron_task
    if _cron_task and not _cron_task.done():
        return
    _cron_task = asyncio.create_task(_cron_loop())


async def stop_agent_cron() -> None:
    global _cron_task
    if _cron_task:
        _cron_task.cancel()
        try:
            await _cron_task
        except asyncio.CancelledError:
            pass
        _cron_task = None


def get_status() -> dict[str, Any]:
    cfg = load_config()
    state = _load_state()
    last_log: Optional[str] = None
    try:
        if LOG_PATH.exists():
            # Read last line without loading the whole file into memory.
            with LOG_PATH.open("rb") as f:
                f.seek(0, 2)
                sz = f.tell()
                if sz > 0:
                    chunk = min(sz, 4096)
                    f.seek(-chunk, 2)
                    last_log = f.read().decode("utf-8", errors="ignore").strip().splitlines()[-1]
    except Exception:
        pass
    return {
        "enabled":       cfg.get("enabled", False),
        "schedules":     cfg.get("schedules", []),
        "last_run_per_schedule": state,
        "running":       _cron_task is not None and not _cron_task.done(),
        "last_log_entry": last_log,
    }


def load_recent_log(limit: int = 50) -> list[dict[str, Any]]:
    """Tail the log file, newest first."""
    if not LOG_PATH.exists():
        return []
    try:
        with LOG_PATH.open("r", encoding="utf-8") as f:
            lines = f.readlines()[-limit:]
        out: list[dict[str, Any]] = []
        for line in reversed(lines):
            line = line.strip()
            if not line:
                continue
            try:
                out.append(json.loads(line))
            except Exception:
                continue
        return out
    except Exception:
        return []
