"""
scoring.py — Score an agent's actionable calls against forward bars.

Given an action ("BUY SPY qty=10 stop=$630 target=$670") and the bars
that followed the agent's decision, return a structured score:

    - For plans with stop AND target: walk forward bar-by-bar, close
      on the first bar whose high/low crossed stop or target; record
      exit price, R-multiple, hold days. Uses the same check-exit
      logic as the live position monitor for consistency.

    - For plans without stops (e.g. watchlist adds): compute simple
      forward returns at {5, 20, 60} bar windows.

All pure functions — no IO. Callers supply the forward bars as a list
of OHLC dicts; the harness is responsible for fetching them.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal, Optional

from backend.execution.position_monitor import (
    check_exit,
    compute_r_multiple,
    compute_realized_pnl,
)


# ---------------------------------------------------------------------------
# Result shapes
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class PlanScore:
    """Score for an entry plan (had stop + target or at least one of them)."""
    outcome:      Literal["stop", "target", "timeout", "invalid"]
    entry_price:  float
    exit_price:   float
    hold_bars:    int              # bars held before exit (or max_bars if timeout)
    pnl:          float            # realized per share × qty (qty=1 if unknown)
    pnl_pct:      float
    r_multiple:   Optional[float]  # None if no stop at entry
    note:         Optional[str]    # populated when outcome == "invalid"


@dataclass(frozen=True)
class ReturnScore:
    """Score for a directional call with no stop/target — just forward returns."""
    entry_price:     float
    windows:         dict[int, float]   # {bars: return_pct}
    max_favorable:   float              # best excursion in the max window
    max_adverse:     float              # worst excursion in the max window
    note:            Optional[str]


# ---------------------------------------------------------------------------
# Plan scoring — walks forward bars, closes on stop/target
# ---------------------------------------------------------------------------

def score_plan(
    *,
    side:         str,                              # "buy" | "sell"
    entry_price:  float,
    stop:         Optional[float],
    target:       Optional[float],
    forward_bars: list[dict[str, Any]],             # chronological [earliest, ..., latest]
    qty:          float = 1.0,
    max_bars:     int   = 60,                       # timeout if neither hits
) -> PlanScore:
    """
    Walk forward_bars one at a time. On each bar, check if stop or target
    was crossed using :func:`backend.execution.position_monitor.check_exit`
    (same logic as the live monitor). Close at the first crossing.

    If neither level ever hits within ``max_bars``, mark outcome="timeout"
    and use the last bar's close as the exit price.
    """
    if entry_price <= 0:
        return PlanScore(
            outcome="invalid", entry_price=entry_price, exit_price=0.0,
            hold_bars=0, pnl=0.0, pnl_pct=0.0, r_multiple=None,
            note="entry_price <= 0",
        )
    if not forward_bars:
        return PlanScore(
            outcome="invalid", entry_price=entry_price, exit_price=entry_price,
            hold_bars=0, pnl=0.0, pnl_pct=0.0, r_multiple=None,
            note="no forward bars supplied",
        )
    if stop is None and target is None:
        return PlanScore(
            outcome="invalid", entry_price=entry_price, exit_price=entry_price,
            hold_bars=0, pnl=0.0, pnl_pct=0.0, r_multiple=None,
            note="plan has no stop or target — use score_returns instead",
        )

    capped = forward_bars[:max_bars]
    for i, bar in enumerate(capped, start=1):
        evt = check_exit(side=side, stop=stop, target=target, bar=bar)
        if evt is not None:
            pnl = compute_realized_pnl(
                side=side, entry_price=entry_price, exit_price=evt.exit_price,
                qty=qty, fees=0.0,
            )
            r_mul = compute_r_multiple(
                side=side, entry_price=entry_price, exit_price=evt.exit_price,
                stop=stop,
            )
            return PlanScore(
                outcome=evt.reason,
                entry_price=entry_price,
                exit_price=evt.exit_price,
                hold_bars=i,
                pnl=pnl["pnl"],
                pnl_pct=pnl["pnl_pct"],
                r_multiple=r_mul,
                note=None,
            )

    # Timeout — close at the last bar's close.
    last = capped[-1]
    try:
        exit_px = float(last.get("close"))
    except (TypeError, ValueError):
        exit_px = entry_price
    pnl = compute_realized_pnl(
        side=side, entry_price=entry_price, exit_price=exit_px,
        qty=qty, fees=0.0,
    )
    r_mul = compute_r_multiple(
        side=side, entry_price=entry_price, exit_price=exit_px, stop=stop,
    )
    return PlanScore(
        outcome="timeout",
        entry_price=entry_price,
        exit_price=exit_px,
        hold_bars=len(capped),
        pnl=pnl["pnl"],
        pnl_pct=pnl["pnl_pct"],
        r_multiple=r_mul,
        note=f"timeout after {len(capped)} bars",
    )


# ---------------------------------------------------------------------------
# Return scoring — for calls without stops
# ---------------------------------------------------------------------------

def score_returns(
    *,
    side:         str,
    entry_price:  float,
    forward_bars: list[dict[str, Any]],
    windows:      tuple[int, ...] = (5, 20, 60),
) -> ReturnScore:
    """
    Compute forward returns at specific bar counts.

    Positive return = direction was right. For a short ("sell") call, we
    flip the sign — a price drop after a short is a WIN for the agent.
    """
    if entry_price <= 0 or not forward_bars:
        return ReturnScore(
            entry_price=entry_price, windows={}, max_favorable=0.0, max_adverse=0.0,
            note="invalid inputs (zero price or no bars)",
        )

    sgn = 1.0 if side.lower().strip() == "buy" else -1.0
    win_scores: dict[int, float] = {}
    for w in windows:
        if len(forward_bars) >= w:
            try:
                close_w = float(forward_bars[w - 1].get("close"))
            except (TypeError, ValueError):
                continue
            win_scores[w] = sgn * (close_w - entry_price) / entry_price

    # Max excursion within the largest requested window.
    max_w = max(windows) if windows else len(forward_bars)
    window_slice = forward_bars[:max_w]
    favs: list[float] = []
    advs: list[float] = []
    for b in window_slice:
        try:
            hi = float(b.get("high"))
            lo = float(b.get("low"))
        except (TypeError, ValueError):
            continue
        if sgn > 0:
            favs.append((hi - entry_price) / entry_price)
            advs.append((lo - entry_price) / entry_price)
        else:
            favs.append((entry_price - lo) / entry_price)
            advs.append((entry_price - hi) / entry_price)

    return ReturnScore(
        entry_price=entry_price,
        windows=win_scores,
        max_favorable=max(favs) if favs else 0.0,
        max_adverse=min(advs) if advs else 0.0,
        note=None,
    )


# ---------------------------------------------------------------------------
# Aggregate — roll up a list of plan scores
# ---------------------------------------------------------------------------

def aggregate_plan_scores(scores: list[PlanScore]) -> dict[str, Any]:
    """
    Roll up multiple plan scores into a single summary for the eval
    result.

    Returns
    -------
    dict with:
        n, n_targets, n_stops, n_timeouts, n_invalid,
        hit_rate (targets / (targets + stops)),
        avg_r (mean R-multiple across plans that have R),
        avg_pnl_pct,
        total_pnl_pct  (sum — proxy for portfolio-scale impact)
    """
    n = len(scores)
    if n == 0:
        return {
            "n": 0, "n_targets": 0, "n_stops": 0, "n_timeouts": 0, "n_invalid": 0,
            "hit_rate": None, "avg_r": None, "avg_pnl_pct": 0.0, "total_pnl_pct": 0.0,
        }
    n_tgt  = sum(1 for s in scores if s.outcome == "target")
    n_stop = sum(1 for s in scores if s.outcome == "stop")
    n_to   = sum(1 for s in scores if s.outcome == "timeout")
    n_inv  = sum(1 for s in scores if s.outcome == "invalid")
    rs     = [s.r_multiple for s in scores if s.r_multiple is not None]
    pnls   = [s.pnl_pct for s in scores if s.outcome != "invalid"]

    hit_rate = (n_tgt / (n_tgt + n_stop)) if (n_tgt + n_stop) > 0 else None
    avg_r    = (sum(rs) / len(rs)) if rs else None
    avg_pnl  = (sum(pnls) / len(pnls)) if pnls else 0.0
    total    = sum(pnls)

    return {
        "n": n,
        "n_targets":  n_tgt,
        "n_stops":    n_stop,
        "n_timeouts": n_to,
        "n_invalid":  n_inv,
        "hit_rate":     round(hit_rate, 4) if hit_rate is not None else None,
        "avg_r":        round(avg_r, 4)    if avg_r    is not None else None,
        "avg_pnl_pct":  round(avg_pnl, 6),
        "total_pnl_pct": round(total, 6),
    }
