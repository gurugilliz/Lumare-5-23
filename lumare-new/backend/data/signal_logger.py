"""
signal_logger.py — Log every options scanner recommendation to SQLite.

Records each recommendation at scan time so outcomes can be tracked
at expiry for forward performance measurement.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

_DB_PATH = Path(__file__).parent.parent.parent / "data" / "signal_log.db"
_lock = threading.Lock()


def _conn() -> sqlite3.Connection:
    c = sqlite3.connect(_DB_PATH, check_same_thread=False)
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("""
        CREATE TABLE IF NOT EXISTS signal_log (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            logged_at       TEXT NOT NULL,
            symbol          TEXT NOT NULL,
            contract_key    TEXT NOT NULL,
            option_type     TEXT NOT NULL,
            strike          REAL NOT NULL,
            expiry          TEXT NOT NULL,
            dte             INTEGER NOT NULL,
            entry_price     REAL,
            underlying_price REAL,
            score           REAL NOT NULL,
            iv_rank         REAL,
            delta           REAL,
            score_breakdown TEXT,
            outcome_price   REAL,
            outcome_pnl_pct REAL,
            outcome_win     INTEGER,
            outcome_at      TEXT,
            source          TEXT DEFAULT 'scanner'
        )
    """)
    c.commit()
    return c


def log_recommendation(rec: dict[str, Any], source: str = "scanner") -> int:
    """Persist one scanner recommendation. Returns the new row id."""
    now = datetime.now(timezone.utc).isoformat()
    breakdown = rec.get("score_breakdown")
    with _lock:
        c = _conn()
        cur = c.execute(
            """INSERT INTO signal_log
               (logged_at, symbol, contract_key, option_type, strike, expiry, dte,
                entry_price, underlying_price, score, iv_rank, delta, score_breakdown, source)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                now,
                rec.get("symbol", ""),
                rec.get("contract", rec.get("contract_key", "")),
                rec.get("option_type", ""),
                float(rec.get("strike", 0)),
                str(rec.get("expiry", "")),
                int(rec.get("dte", 0)),
                rec.get("lastPrice") or rec.get("entry_price"),
                rec.get("underlyingPrice") or rec.get("underlying_price"),
                float(rec.get("score", 0)),
                rec.get("iv_rank"),
                rec.get("delta"),
                json.dumps(breakdown) if breakdown else None,
                source,
            ),
        )
        row_id = cur.lastrowid
        c.commit()
        c.close()
    return row_id


def log_recommendations_bulk(recs: list[dict[str, Any]], source: str = "scanner") -> int:
    """Log a list of recommendations. Returns count inserted."""
    return sum(log_recommendation(r, source) for r in recs)


def get_open_signals(as_of: str | None = None) -> list[dict]:
    """Return all signals that have no outcome recorded yet and haven't expired."""
    today = as_of or datetime.now(timezone.utc).date().isoformat()
    with _lock:
        c = _conn()
        rows = c.execute(
            """SELECT * FROM signal_log
               WHERE outcome_at IS NULL AND expiry >= ?
               ORDER BY logged_at DESC""",
            (today,),
        ).fetchall()
        cols = [d[0] for d in c.description]
        c.close()
    return [dict(zip(cols, r)) for r in rows]


def record_outcome(signal_id: int, outcome_price: float, entry_price: float) -> None:
    """Mark a signal's outcome once the contract has expired or been closed."""
    if entry_price and entry_price > 0:
        pnl_pct = (outcome_price - entry_price) / entry_price * 100
    else:
        pnl_pct = None
    win = 1 if (pnl_pct is not None and pnl_pct > 0) else 0
    now = datetime.now(timezone.utc).isoformat()
    with _lock:
        c = _conn()
        c.execute(
            """UPDATE signal_log
               SET outcome_price=?, outcome_pnl_pct=?, outcome_win=?, outcome_at=?
               WHERE id=?""",
            (outcome_price, pnl_pct, win, now, signal_id),
        )
        c.commit()
        c.close()


def get_performance_summary() -> dict:
    """Aggregate stats over all resolved signals."""
    with _lock:
        c = _conn()
        row = c.execute("""
            SELECT
                COUNT(*) as total,
                SUM(outcome_win) as wins,
                AVG(outcome_pnl_pct) as avg_pnl,
                MIN(outcome_pnl_pct) as worst,
                MAX(outcome_pnl_pct) as best,
                AVG(score) as avg_score
            FROM signal_log WHERE outcome_at IS NOT NULL
        """).fetchone()

        by_bucket = c.execute("""
            SELECT
                CASE
                    WHEN score >= 90 THEN '90+'
                    WHEN score >= 85 THEN '85-90'
                    WHEN score >= 80 THEN '80-85'
                    ELSE '<80'
                END as bucket,
                COUNT(*) as total,
                SUM(outcome_win) as wins,
                AVG(outcome_pnl_pct) as avg_pnl
            FROM signal_log WHERE outcome_at IS NOT NULL
            GROUP BY bucket ORDER BY bucket DESC
        """).fetchall()
        c.close()

    total, wins, avg_pnl, worst, best, avg_score = row
    win_rate = (wins / total * 100) if total else None

    return {
        "total_signals": total or 0,
        "resolved": total or 0,
        "win_rate": round(win_rate, 1) if win_rate is not None else None,
        "avg_pnl_pct": round(avg_pnl, 2) if avg_pnl is not None else None,
        "best_pnl_pct": round(best, 2) if best is not None else None,
        "worst_pnl_pct": round(worst, 2) if worst is not None else None,
        "avg_score": round(avg_score, 1) if avg_score is not None else None,
        "by_score_bucket": [
            {"bucket": b[0], "total": b[1], "wins": b[2], "avg_pnl": round(b[3], 2) if b[3] else None}
            for b in by_bucket
        ],
    }
