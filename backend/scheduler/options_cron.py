"""
options_cron.py — daily jobs that make the options backtest self-sustaining.

Two jobs run on a daily cadence (configurable, opt-in):

1. run_daily_pick_log_once  — generate the Best OTM Calls from REAL Polygon
   data and auto-log each into options_picks_log (deduped per
   ticker/strike/expiry/type per day). This is the link between "how the
   options tab formulates suggestions" and the verifiable track record.

2. run_daily_pnl_resolve_once — for every still-open pick, pull the contract's
   latest real price from Polygon and record a daily mark (unrealized P&L).
   When a pick reaches expiry, settle it from the real underlying close:
   WIN / LOSS / EXPIRED-worthless, with final P&L %.

No mock data: if Polygon is unreachable the jobs log the failure and leave
state untouched rather than inventing prices.
"""
from __future__ import annotations

import asyncio
import json
import os
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Optional

from loguru import logger

from backend.data.options_feed import build_option_ticker, OptionsDataUnavailable

CRON_CONFIG_PATH = Path("config/options_cron.json")

DEFAULT_OPTIONS_CRON_CONFIG: dict[str, Any] = {
    "enabled": False,                 # opt-in
    "interval_hours": 24,             # run daily
    "top_n": 7,                       # picks logged per run
    "min_dte": 7,
    "max_dte": 60,
    "min_score": 60.0,                # only log reasonably-scored picks
    "universe": None,                 # None -> backend default optionable set
    "auto_log": True,                 # job 1
    "auto_resolve": True,             # job 2
    "notes": (
        "Daily options pick logger + P&L resolver. When enabled, logs the "
        "engine's Best OTM Calls each day from real Polygon data and marks "
        "open picks daily, settling them at expiry. Opt-in."
    ),
}

_cron_task: Optional[asyncio.Task] = None
_stop_event: Optional[asyncio.Event] = None


# ─── Config ────────────────────────────────────────────────

def load_options_cron_config() -> dict[str, Any]:
    if CRON_CONFIG_PATH.exists():
        try:
            cfg = json.loads(CRON_CONFIG_PATH.read_text())
            return {**DEFAULT_OPTIONS_CRON_CONFIG, **cfg}
        except Exception:
            logger.warning("options_cron config unreadable; using defaults")
    else:
        save_options_cron_config(DEFAULT_OPTIONS_CRON_CONFIG)
    return dict(DEFAULT_OPTIONS_CRON_CONFIG)


def save_options_cron_config(patch: dict[str, Any]) -> dict[str, Any]:
    CRON_CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    current = {}
    if CRON_CONFIG_PATH.exists():
        try:
            current = json.loads(CRON_CONFIG_PATH.read_text())
        except Exception:
            current = {}
    merged = {**DEFAULT_OPTIONS_CRON_CONFIG, **current, **patch}
    CRON_CONFIG_PATH.write_text(json.dumps(merged, indent=2))
    return merged


# ─── DB helpers ────────────────────────────────────────────

def _db_path(engine) -> str:
    if engine is not None and hasattr(engine, "settings") and hasattr(engine.settings, "db_path"):
        return engine.settings.db_path
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    return os.path.join(root, "data", "lumare.db")


def _conn(engine):
    import sqlite3
    db = _db_path(engine)
    os.makedirs(os.path.dirname(db), exist_ok=True)
    c = sqlite3.connect(db, timeout=30.0)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA journal_mode=WAL")
    _migrate(c)
    return c


def _migrate(conn) -> None:
    """Ensure the table + daily-mark columns exist (idempotent)."""
    conn.execute("""
        CREATE TABLE IF NOT EXISTS options_picks_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            pick_id TEXT NOT NULL UNIQUE, ticker TEXT NOT NULL, option_type TEXT NOT NULL,
            is_otm INTEGER NOT NULL DEFAULT 1, strike REAL NOT NULL, expiry TEXT NOT NULL,
            dte_at_log INTEGER NOT NULL, score REAL NOT NULL, mid_price REAL NOT NULL,
            underlying_price REAL NOT NULL, delta REAL, gamma REAL, theta REAL, vega REAL,
            iv REAL, iv_rank REAL, volume INTEGER, open_interest INTEGER, breakeven REAL,
            score_breakdown TEXT,
            logged_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
            status TEXT NOT NULL DEFAULT 'OPEN', exit_price REAL, exit_underlying_price REAL,
            resolved_at TEXT, pnl_pct REAL, notes TEXT
        )
    """)
    cols = {r[1] for r in conn.execute("PRAGMA table_info(options_picks_log)").fetchall()}
    for ddl_col, ddl in [
        ("source", "ALTER TABLE options_picks_log ADD COLUMN source TEXT"),
        ("option_ticker", "ALTER TABLE options_picks_log ADD COLUMN option_ticker TEXT"),
        ("last_mark_price", "ALTER TABLE options_picks_log ADD COLUMN last_mark_price REAL"),
        ("last_mark_pnl_pct", "ALTER TABLE options_picks_log ADD COLUMN last_mark_pnl_pct REAL"),
        ("last_marked_at", "ALTER TABLE options_picks_log ADD COLUMN last_marked_at TEXT"),
    ]:
        if ddl_col not in cols:
            conn.execute(ddl)
    conn.commit()


# ─── Job 1: generate + auto-log today's picks ──────────────

async def run_daily_pick_log_once(engine, config: Optional[dict] = None) -> dict:
    from backend.core.options_picker import generate_otm_call_picks
    import uuid

    cfg = {**load_options_cron_config(), **(config or {})}
    if engine is None or getattr(engine, "options_feed", None) is None:
        raise OptionsDataUnavailable("Engine/options feed not initialized")

    from backend.api.app import _OPTIONS_UNIVERSE  # canonical default list
    universe = cfg.get("universe") or _OPTIONS_UNIVERSE

    result = await generate_otm_call_picks(
        engine.options_feed, universe,
        top_n=int(cfg.get("top_n", 7)),
        min_dte=int(cfg.get("min_dte", 7)),
        max_dte=int(cfg.get("max_dte", 60)),
        min_score=float(cfg.get("min_score", 0.0)),
    )

    today = date.today().isoformat()
    conn = _conn(engine)
    logged, skipped = 0, 0
    try:
        for p in result["picks"]:
            # Dedupe: same contract already logged today?
            exists = conn.execute(
                """SELECT 1 FROM options_picks_log
                   WHERE ticker=? AND strike=? AND expiry=? AND option_type=?
                     AND substr(logged_at,1,10)=? LIMIT 1""",
                (p["ticker"], p["strike"], p["expiry"], "CALL", today),
            ).fetchone()
            if exists:
                skipped += 1
                continue
            conn.execute(
                """INSERT INTO options_picks_log
                   (pick_id, ticker, option_type, is_otm, strike, expiry, dte_at_log,
                    score, mid_price, underlying_price, delta, gamma, theta, vega,
                    iv, volume, open_interest, breakeven, score_breakdown,
                    source, option_ticker)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    f"opt-{uuid.uuid4().hex[:12]}", p["ticker"], "CALL", 1,
                    p["strike"], p["expiry"], p["dte"], p["score"], p["mid_price"],
                    p["underlying_price"], p.get("delta"), p.get("gamma"),
                    p.get("theta"), p.get("vega"), p.get("iv"), p.get("volume"),
                    p.get("open_interest"), p.get("breakeven"),
                    json.dumps(p.get("score_breakdown")), "auto-cron",
                    p.get("option_ticker"),
                ),
            )
            logged += 1
        conn.commit()
    finally:
        conn.close()

    out = {"logged": logged, "skipped_duplicates": skipped,
           "scored": result.get("scored"), "errors": result.get("errors"),
           "generated_at": result.get("generated_at")}
    logger.info("options pick-log run: logged={} skipped={}", logged, skipped)
    return out


# ─── Job 2: daily mark + settle at expiry ──────────────────

async def run_daily_pnl_resolve_once(engine, config: Optional[dict] = None) -> dict:
    if engine is None or getattr(engine, "options_feed", None) is None:
        raise OptionsDataUnavailable("Engine/options feed not initialized")
    feed = engine.options_feed

    conn = _conn(engine)
    try:
        open_rows = [dict(r) for r in conn.execute(
            "SELECT * FROM options_picks_log WHERE status='OPEN'"
        ).fetchall()]
    finally:
        conn.close()

    today = date.today()
    marked, settled, errors = 0, 0, {}

    for row in open_rows:
        try:
            opt_ticker = row.get("option_ticker") or build_option_ticker(
                row["ticker"], row["expiry"], "call", row["strike"]
            )
            expiry = datetime.strptime(row["expiry"], "%Y-%m-%d").date()
            entry = row["mid_price"]

            if today >= expiry:
                # Settle from the REAL underlying close on the expiry date.
                under_close = await feed.get_underlying_close_on(row["ticker"], row["expiry"])
                if under_close is None:
                    # Close not posted yet (e.g. resolver ran on expiry day before
                    # the official close). Leave OPEN and settle on a later run —
                    # never fabricate a settlement value.
                    errors[row["pick_id"]] = "awaiting underlying close to settle"
                    continue
                intrinsic = max(under_close - row["strike"], 0.0)
                pnl_pct = ((intrinsic - entry) / entry * 100) if entry else None
                if intrinsic <= 0:
                    status = "EXPIRED"                 # finished worthless
                    pnl_pct = -100.0
                elif pnl_pct is not None and pnl_pct > 0:
                    status = "WIN"
                else:
                    status = "LOSS"                    # ITM but below premium paid
                c = _conn(engine)
                try:
                    c.execute(
                        """UPDATE options_picks_log
                           SET status=?, exit_price=?, exit_underlying_price=?,
                               resolved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'), pnl_pct=?
                           WHERE pick_id=?""",
                        (status, round(intrinsic, 4), under_close, pnl_pct, row["pick_id"]),
                    )
                    c.commit()
                finally:
                    c.close()
                settled += 1
            else:
                # Still open — record a daily mark from the real contract price.
                mark = await feed.get_contract_prev_close(opt_ticker)
                if mark is None:
                    snap = await feed.get_contract_snapshot(row["ticker"], opt_ticker)
                    mark = snap.get("mid") if snap else None
                if mark is None:
                    continue
                pnl_pct = ((mark - entry) / entry * 100) if entry else None
                c = _conn(engine)
                try:
                    c.execute(
                        """UPDATE options_picks_log
                           SET last_mark_price=?, last_mark_pnl_pct=?,
                               last_marked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
                           WHERE pick_id=?""",
                        (round(mark, 4), pnl_pct, row["pick_id"]),
                    )
                    c.commit()
                finally:
                    c.close()
                marked += 1
        except OptionsDataUnavailable as exc:
            errors[row["pick_id"]] = str(exc)
        except Exception as exc:
            errors[row["pick_id"]] = f"unexpected: {exc}"
            logger.exception("resolve failed for {}", row.get("pick_id"))

    logger.info("options pnl-resolve run: marked={} settled={} errors={}", marked, settled, len(errors))
    return {"marked": marked, "settled": settled, "errors": errors,
            "open_before": len(open_rows)}


# ─── Loop / lifecycle ──────────────────────────────────────

async def _cron_loop() -> None:
    global _stop_event
    assert _stop_event is not None
    await asyncio.sleep(45)   # let the server settle
    from backend.api import app as _appmod

    while not _stop_event.is_set():
        cfg = load_options_cron_config()
        interval = max(3600, int(cfg.get("interval_hours", 24) * 3600))
        if cfg.get("enabled"):
            engine = getattr(_appmod, "_engine", None)
            if cfg.get("auto_resolve", True):
                try:
                    await run_daily_pnl_resolve_once(engine, cfg)
                except Exception:
                    logger.exception("options_cron resolve tick failed")
            if cfg.get("auto_log", True):
                try:
                    await run_daily_pick_log_once(engine, cfg)
                except Exception:
                    logger.exception("options_cron pick-log tick failed")
        try:
            await asyncio.wait_for(_stop_event.wait(), timeout=interval)
        except asyncio.TimeoutError:
            pass


def start_options_cron() -> None:
    global _cron_task, _stop_event
    if _cron_task is not None and not _cron_task.done():
        return
    _stop_event = asyncio.Event()
    _cron_task = asyncio.create_task(_cron_loop())
    logger.info("options_cron started (disabled by default — enable in config/options_cron.json)")


async def stop_options_cron() -> None:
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
    logger.info("options_cron stopped")
