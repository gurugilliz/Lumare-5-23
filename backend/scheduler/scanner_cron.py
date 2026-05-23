"""
scanner_cron.py — Background scanner that fires notifications on its own.

Runs `analyze_unified` across a configured universe every N minutes. When a
signal's score meets the threshold AND hasn't fired a notification in the
dedupe window, it emits a `signal.fired` Event — which hits Discord / SMS /
audit via the notification engine.

This is what closes the loop: engine → scanner → notification → your phone.

Config: config/scanner_cron.json (auto-created with safe defaults; disabled).
Dedupe: data/cron_dedupe.json (records last-fired time per (symbol, signal_label)).

Lifecycle:
  - start_scanner_cron() called from FastAPI lifespan startup.
  - Returns a task handle; stop_scanner_cron() cancels on shutdown.
  - Config reloaded on every tick so toggling enabled takes effect without
    restarting the server.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
from dataclasses import dataclass
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger(__name__)

CRON_CONFIG_PATH = Path("config/scanner_cron.json")
CRON_DEDUPE_PATH = Path("data/cron_dedupe.json")
CRON_LOG_PATH = Path("data/cron_runs.jsonl")

DEFAULT_CRON_CONFIG: dict[str, Any] = {
    "enabled": False,                  # default OFF — opt-in
    "interval_minutes": 15,            # run every 15 min
    "universe": "default",             # uses universes defined in api/app.py
    "custom_symbols": None,            # "AAPL,NVDA,..." overrides universe if set
    "min_score": 65.0,                 # higher bar for proactive notifications
    "dedupe_hours": 24.0,              # don't re-notify same (sym,signal) within 24h
    "quiet_hours_utc": None,           # "22:00-06:00" to mute overnight (optional)
    "timeframe": "1d",
    # --- AUTO-EXECUTE ---
    # When enabled, the cron will auto-stage PAPER orders for qualifying
    # signals. Still passes through safety_rails (per-trade cap, daily loss
    # cap, circuit breaker). Requires auto_execute_min_score to be met
    # (separate from notify min_score; usually higher).
    "auto_execute_paper": False,
    "auto_execute_min_score": 75.0,
    "auto_execute_size_usd": 1000.0,   # notional per trade (qty computed from price)
    "notes": (
        "Proactive signal scanner. When enabled, posts signal.fired events to "
        "your notification channels (Discord/SMS) each time a setup scores at "
        "or above min_score. Respects dedupe_hours so you don't spam. "
        "Set auto_execute_paper=true to also auto-place paper trades for "
        "signals scoring >= auto_execute_min_score (safety-rails enforced)."
    ),
}


# ---------------------------------------------------------------------------
# Config / dedupe IO
# ---------------------------------------------------------------------------

def load_cron_config() -> dict[str, Any]:
    """Read the cron config; create with safe defaults if missing."""
    if not CRON_CONFIG_PATH.exists():
        CRON_CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        with CRON_CONFIG_PATH.open("w", encoding="utf-8") as f:
            json.dump(DEFAULT_CRON_CONFIG, f, indent=2)
        return dict(DEFAULT_CRON_CONFIG)
    try:
        with CRON_CONFIG_PATH.open("r", encoding="utf-8") as f:
            cfg = json.load(f)
        for k, v in DEFAULT_CRON_CONFIG.items():
            cfg.setdefault(k, v)
        return cfg
    except (json.JSONDecodeError, OSError) as e:
        logger.warning("scanner_cron config read failed: %s — defaults", e)
        return dict(DEFAULT_CRON_CONFIG)


def save_cron_config(patch: dict[str, Any]) -> dict[str, Any]:
    cfg = load_cron_config()
    cfg.update({k: v for k, v in patch.items() if v is not None})
    CRON_CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    with CRON_CONFIG_PATH.open("w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)
    return cfg


def _load_dedupe() -> dict[str, str]:
    if not CRON_DEDUPE_PATH.exists():
        return {}
    try:
        with CRON_DEDUPE_PATH.open("r", encoding="utf-8") as f:
            return json.load(f)
    except (json.JSONDecodeError, OSError):
        return {}


def _save_dedupe(dedupe: dict[str, str]) -> None:
    CRON_DEDUPE_PATH.parent.mkdir(parents=True, exist_ok=True)
    with CRON_DEDUPE_PATH.open("w", encoding="utf-8") as f:
        json.dump(dedupe, f, indent=2)


def _append_run_log(summary: dict[str, Any]) -> None:
    CRON_LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    with CRON_LOG_PATH.open("a", encoding="utf-8") as f:
        f.write(json.dumps(summary, default=str) + "\n")


# ---------------------------------------------------------------------------
# Core scan
# ---------------------------------------------------------------------------

# Universe definitions mirror app.py's _UNIVERSES.
_UNIVERSES: dict[str, list[str]] = {
    "equities": ["SPY", "QQQ", "IWM", "DIA", "NVDA", "AAPL", "MSFT", "META", "TSLA", "AMZN", "GOOGL", "AMD"],
    "etfs": ["SPY", "QQQ", "IWM", "DIA", "TLT", "GLD", "XLE", "XLK", "XLF", "XLV"],
    "crypto": ["BTC-USD", "ETH-USD", "SOL-USD", "AVAX-USD"],
    "leveraged": ["SOXL", "TQQQ", "SPXL", "UPRO"],
    "default": ["SPY", "QQQ", "NVDA", "AAPL", "MSFT", "META", "TSLA", "AMZN", "GOOGL", "AMD", "SOXL", "BTC-USD", "ETH-USD"],
}


def _resolve_symbols(cfg: dict[str, Any]) -> list[str]:
    custom = cfg.get("custom_symbols")
    if custom:
        if isinstance(custom, str):
            return [s.strip().upper() for s in custom.split(",") if s.strip()]
        if isinstance(custom, list):
            return [str(s).upper() for s in custom if s]
    return _UNIVERSES.get(cfg.get("universe", "default"), _UNIVERSES["default"])


def _is_quiet_hour(cfg: dict[str, Any]) -> bool:
    """Check if current UTC hour falls inside 'HH:MM-HH:MM' quiet window."""
    qh = cfg.get("quiet_hours_utc")
    if not qh or "-" not in qh:
        return False
    try:
        start, end = [x.strip() for x in qh.split("-", 1)]
        sh, sm = [int(x) for x in start.split(":")]
        eh, em = [int(x) for x in end.split(":")]
        now = datetime.now(timezone.utc)
        now_min = now.hour * 60 + now.minute
        s_min = sh * 60 + sm
        e_min = eh * 60 + em
        if s_min <= e_min:
            return s_min <= now_min < e_min
        # Wraps midnight (e.g. 22:00-06:00)
        return now_min >= s_min or now_min < e_min
    except Exception:
        return False


async def _score_one(symbol: str, timeframe: str) -> dict[str, Any]:
    """Run analyze_unified in the executor pool."""
    try:
        from backend.core.unified_engine import analyze_unified
    except ImportError as e:
        return {"symbol": symbol, "error": f"engine import failed: {e}"}

    loop = asyncio.get_event_loop()
    try:
        res = await loop.run_in_executor(None, analyze_unified, symbol, timeframe)
        if res.get("signal") == "ERROR":
            return {"symbol": symbol, "error": res.get("error", "analyze error")}
        return {
            "symbol": symbol,
            "signal": res.get("signal"),
            "score": res.get("score"),
            "grade": res.get("grade"),
            "bias": res.get("bias"),
            "entry": res.get("entry"),
            "stop": res.get("stop"),
            "target": res.get("target"),
            "regime": res.get("regime"),
            "playbook": res.get("playbook"),
        }
    except Exception as e:
        return {"symbol": symbol, "error": str(e)[:200]}


async def run_scanner_once(config: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    """
    Execute one scan cycle: score universe, fire notifications for new hits,
    update dedupe. Returns summary dict for logging / API responses.

    This is public so `POST /api/scanner/cron/run-now` can trigger it on demand
    regardless of enabled state (useful for testing the wiring).
    """
    cfg = config or load_cron_config()
    started = datetime.now(timezone.utc)
    symbols = _resolve_symbols(cfg)
    timeframe = cfg.get("timeframe", "1d")

    results = await asyncio.gather(*[_score_one(s, timeframe) for s in symbols])
    errors = [r for r in results if r.get("error")]
    scored = [r for r in results if not r.get("error")]

    min_score = float(cfg.get("min_score", 65.0) or 65.0)
    qualifying = [
        r for r in scored
        if isinstance(r.get("score"), (int, float)) and r["score"] >= min_score
    ]
    qualifying.sort(key=lambda r: r["score"], reverse=True)

    # Dedupe: only notify if (symbol, signal_label) hasn't fired within window
    dedupe = _load_dedupe()
    now = datetime.now(timezone.utc)
    window = timedelta(hours=float(cfg.get("dedupe_hours", 24.0)))
    fired: list[dict[str, Any]] = []
    suppressed: list[str] = []

    for r in qualifying:
        key = f"{r['symbol']}::{r.get('signal')}"
        last = dedupe.get(key)
        if last:
            try:
                last_dt = datetime.fromisoformat(last.replace("Z", "+00:00"))
                if now - last_dt < window:
                    suppressed.append(key)
                    continue
            except Exception:
                pass
        fired.append(r)
        dedupe[key] = now.isoformat()

    _save_dedupe(dedupe)

    # Emit notification events (only if not in quiet hours, or if overriding severity is high)
    in_quiet = _is_quiet_hour(cfg)
    sent: list[str] = []
    if fired and not in_quiet:
        try:
            from backend.notifications import send_event, Event, EventType
            for r in fired:
                ev = Event(
                    type=EventType.SIGNAL_FIRED,
                    title=f"{r.get('signal','?')} {r['symbol']} · score {r.get('score')}",
                    body=(
                        f"{r.get('bias','?')} · grade {r.get('grade','?')}"
                        + (f" · entry ${r['entry']:.2f}" if isinstance(r.get('entry'), (int, float)) else "")
                        + (f" · stop ${r['stop']:.2f}" if isinstance(r.get('stop'), (int, float)) else "")
                        + (f" · target ${r['target']:.2f}" if isinstance(r.get('target'), (int, float)) else "")
                        + (f" · playbook {r.get('playbook')}" if r.get('playbook') else "")
                    ),
                    symbol=r["symbol"],
                    severity="success" if "LONG" in str(r.get("signal","")) else "warn",
                    url=f"/trade?symbol={r['symbol']}",
                    meta={
                        "score": r.get("score"),
                        "grade": r.get("grade"),
                        "bias": r.get("bias"),
                        "playbook": r.get("playbook"),
                        "source": "scanner_cron",
                    },
                )
                send_event(ev)
                sent.append(r["symbol"])
        except Exception as exc:
            logger.warning("scanner_cron notify failed: %s", exc)

    # --- AUTO-EXECUTE (opt-in; passes safety rails) ------------------------
    auto_executed: list[dict[str, Any]] = []
    auto_blocked: list[dict[str, Any]] = []
    if cfg.get("auto_execute_paper") and fired:
        auto_min = float(cfg.get("auto_execute_min_score", 75.0) or 75.0)
        size_usd = float(cfg.get("auto_execute_size_usd", 1000.0) or 1000.0)

        # Lazy-import to avoid circular dep at module load time.
        try:
            from backend.api.app import (
                _append_paper_order, _load_paper_orders, _yf,
            )
            from backend.execution.safety_rails import (
                check_order as _rails_check, OrderProposal, RailViolation,
            )
            import yfinance as _yfmod
            import uuid as _uuid

            for r in fired:
                score = r.get("score")
                if not isinstance(score, (int, float)) or score < auto_min:
                    continue
                sig = str(r.get("signal") or "").upper()
                is_long = "LONG" in sig
                is_short = "SHORT" in sig
                if not (is_long or is_short):
                    continue  # skip WATCH / ambiguous

                entry = r.get("entry")
                if not isinstance(entry, (int, float)) or entry <= 0:
                    # Skip if no entry — live price fetch next for fill, but
                    # we use entry for size calc to be predictable.
                    continue

                qty = round(size_usd / entry, 4)
                if qty <= 0:
                    continue

                # Fetch live price for the fill
                try:
                    yf_sym = _yf(r["symbol"])
                    hist = _yfmod.Ticker(yf_sym).history(period="1d", interval="1m", auto_adjust=True)
                    fill_price = float(hist["Close"].iloc[-1]) if not hist.empty else float(entry)
                except Exception:
                    fill_price = float(entry)

                side = "buy" if is_long else "sell"

                # Safety rails check
                try:
                    _rails_check(
                        OrderProposal(
                            symbol=r["symbol"], side=side, qty=qty,
                            estimated_fill_price=fill_price, mode="paper",
                        ),
                        todays_orders=_load_paper_orders(),
                    )
                except RailViolation as rv:
                    auto_blocked.append({
                        "symbol": r["symbol"], "reason": rv.reason, "rail": rv.rail,
                    })
                    try:
                        from backend.notifications import send_event, Event, EventType
                        send_event(Event(
                            type=EventType.ORDER_REJECTED,
                            title=f"Auto-exec blocked: {r['symbol']}",
                            body=f"Rail '{rv.rail}' rejected auto {side.upper()} {qty} {r['symbol']} — {rv.reason}",
                            symbol=r["symbol"], severity="warn",
                            meta={"rail": rv.rail, "source": "scanner_cron_auto"},
                        ))
                    except Exception:
                        pass
                    continue

                order_id = _uuid.uuid4().hex[:12]
                now_iso = datetime.now(timezone.utc).isoformat()
                order = {
                    "id": order_id,
                    "symbol": r["symbol"].upper(),
                    "side": side,
                    "qty": qty,
                    "order_type": "market",
                    "requested_entry": entry,
                    "fill_price": round(fill_price, 4),
                    "stop": r.get("stop"),
                    "target": r.get("target"),
                    "status": "FILLED",
                    "mode": "paper",
                    "source": "scanner_cron_auto",
                    "signal_score": score,
                    "signal_label": r.get("signal"),
                    "notes": f"Auto-executed via scanner_cron @ score {score}",
                    "created_at": now_iso,
                    "filled_at": now_iso,
                    "notional": round(fill_price * qty, 2),
                }
                _append_paper_order(order)
                auto_executed.append(order)

                # Fire an executed-event so it hits Discord/SMS differently from fired.
                try:
                    from backend.notifications import send_event, Event, EventType
                    send_event(Event(
                        type=EventType.SIGNAL_EXECUTED,
                        title=f"[AUTO] {side.upper()} {qty} {r['symbol']} · score {score}",
                        body=f"Auto-staged paper order @ ${fill_price:.2f}  ·  notional ${order['notional']:,.2f}",
                        symbol=r["symbol"],
                        severity="success",
                        url=f"/trade?symbol={r['symbol']}",
                        meta={
                            "id": order_id, "score": score, "size_usd": size_usd,
                            "source": "scanner_cron_auto",
                        },
                    ))
                except Exception:
                    pass
                logger.info("[scanner_cron_auto] FILLED %s %s %s @ %.4f (id=%s)",
                            side.upper(), qty, r["symbol"], fill_price, order_id)
        except Exception as exc:
            logger.warning("scanner_cron auto-execute failed: %s", exc)

    summary = {
        "started_at": started.isoformat(),
        "finished_at": datetime.now(timezone.utc).isoformat(),
        "universe": cfg.get("universe"),
        "custom_symbols": cfg.get("custom_symbols"),
        "symbols_scanned": len(symbols),
        "scored_ok": len(scored),
        "errors": len(errors),
        "qualifying": len(qualifying),
        "notified": len(sent),
        "suppressed_by_dedupe": len(suppressed),
        "auto_executed": len(auto_executed),
        "auto_blocked": len(auto_blocked),
        "in_quiet_hours": in_quiet,
        "min_score": min_score,
        "top_signals": [
            {k: r.get(k) for k in ("symbol", "signal", "score", "grade")}
            for r in qualifying[:10]
        ],
    }
    _append_run_log(summary)
    logger.info(
        "[scanner_cron] scanned=%d qualified=%d notified=%d suppressed=%d errors=%d quiet=%s",
        len(symbols), len(qualifying), len(sent), len(suppressed), len(errors), in_quiet,
    )
    return summary


# ---------------------------------------------------------------------------
# Lifecycle
# ---------------------------------------------------------------------------

_cron_task: Optional[asyncio.Task] = None
_stop_event: Optional[asyncio.Event] = None


async def _cron_loop() -> None:
    """Main loop: reload config each tick, sleep interval, run scan if enabled."""
    global _stop_event
    assert _stop_event is not None

    # Initial delay so we don't fire during server boot
    await asyncio.sleep(30)

    while not _stop_event.is_set():
        cfg = load_cron_config()
        interval = max(60, int(cfg.get("interval_minutes", 15) * 60))

        if cfg.get("enabled"):
            try:
                await run_scanner_once(cfg)
            except Exception:
                logger.exception("scanner_cron tick failed")

        # Sleep but wake up on stop
        try:
            await asyncio.wait_for(_stop_event.wait(), timeout=interval)
        except asyncio.TimeoutError:
            pass


def start_scanner_cron() -> None:
    """Start the background cron. Safe to call once from FastAPI lifespan."""
    global _cron_task, _stop_event
    if _cron_task is not None and not _cron_task.done():
        return
    _stop_event = asyncio.Event()
    _cron_task = asyncio.create_task(_cron_loop())
    logger.info("scanner_cron started (disabled by default — flip enabled in config/scanner_cron.json)")


async def stop_scanner_cron() -> None:
    """Signal the cron to stop and wait for it to finish."""
    global _cron_task, _stop_event
    if _stop_event is not None:
        _stop_event.set()
    if _cron_task is not None:
        try:
            await asyncio.wait_for(_cron_task, timeout=5.0)
        except asyncio.TimeoutError:
            _cron_task.cancel()
        _cron_task = None
    _stop_event = None
    logger.info("scanner_cron stopped")


def get_cron_status() -> dict[str, Any]:
    """Runtime + config + dedupe state for the API."""
    cfg = load_cron_config()
    dedupe = _load_dedupe()
    running = bool(_cron_task and not _cron_task.done())

    # Last run summary from the jsonl log
    last_run: Optional[dict[str, Any]] = None
    if CRON_LOG_PATH.exists():
        try:
            with CRON_LOG_PATH.open("r", encoding="utf-8") as f:
                lines = [ln.strip() for ln in f if ln.strip()]
            if lines:
                last_run = json.loads(lines[-1])
        except Exception:
            pass

    return {
        "running": running,
        "config": cfg,
        "dedupe_entries": len(dedupe),
        "last_run": last_run,
    }
