"""
options_picker.py — ranks OTM call suggestions from REAL Polygon chain data.

This is the server-side engine behind the "Best OTM Calls" list on the options
tab. It replaces the old browser-side synthetic chain: every input here is a
real, fetched value (price, IV, Greeks, volume, OI), and every pick carries a
transparent 0-100 score with a component breakdown so the suggestion is
explainable and verifiable.

Scoring (0-100), each component normalised then weighted:
  liquidity     0.25  — volume + open interest depth (tradeable, tight markets)
  flow          0.25  — volume / open-interest ratio (fresh positioning today)
  delta_zone    0.20  — favours the "sweet spot" OTM delta (~0.15-0.40)
  value         0.15  — time value as a sane % of underlying (not lottery, not deep)
  iv_posture    0.15  — penalises chasing very rich IV on a long premium buy

A pick is only emitted if it is genuinely OTM (call strike > spot) and has the
real fields needed to score it. No mock, no fabrication.
"""
from __future__ import annotations

from datetime import date, datetime
from typing import Any, Optional

from loguru import logger

from backend.data.options_feed import OptionsFeed, OptionsDataUnavailable


def _clamp(x: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, x))


def _dte(expiry: str) -> int:
    try:
        d = datetime.strptime(expiry, "%Y-%m-%d").date()
        return max((d - date.today()).days, 0)
    except Exception:
        return 0


def score_otm_call(c: dict) -> Optional[dict]:
    """
    Score a single normalised OTM-call contract dict (from OptionsFeed).
    Returns the pick with score + breakdown, or None if it can't be scored
    from real data or isn't actually OTM.
    """
    strike = c.get("strike")
    spot = c.get("underlying_price")
    mid = c.get("mid")
    if strike is None or spot is None or mid is None or mid <= 0 or spot <= 0:
        return None
    # Must be a genuine OTM call
    if c.get("option_type") != "call" or strike <= spot:
        return None

    vol = c.get("volume") or 0
    oi = c.get("open_interest") or 0
    iv = c.get("iv")
    delta = c.get("delta")

    # ── liquidity: log-scaled volume + OI depth ───────────────────────
    #   ~5k vol and ~10k OI -> near full marks
    import math
    liq_vol = _clamp(math.log10(vol + 1) / math.log10(5000), 0, 1) if vol else 0.0
    liq_oi = _clamp(math.log10(oi + 1) / math.log10(10000), 0, 1) if oi else 0.0
    liquidity = 0.5 * liq_vol + 0.5 * liq_oi

    # ── flow: today's volume vs resting open interest ─────────────────
    voi = (vol / oi) if oi > 0 else (1.0 if vol > 0 else 0.0)
    flow = _clamp(voi / 2.0, 0, 1)          # V/OI of 2x -> full marks

    # ── delta zone: reward the OTM sweet spot ~0.15-0.40 ──────────────
    if delta is None:
        delta_zone = 0.4                     # unknown — neutral-ish
    else:
        d = abs(delta)
        if 0.15 <= d <= 0.40:
            delta_zone = 1.0
        elif d < 0.15:
            delta_zone = _clamp(d / 0.15)    # too far OTM (lottery)
        else:
            delta_zone = _clamp(1 - (d - 0.40) / 0.40)  # too deep / pricey
    delta_zone = _clamp(delta_zone)

    # ── value: time value as a % of spot (avoid both extremes) ────────
    intrinsic = max(spot - strike, 0.0)      # 0 for OTM calls
    time_value = max(mid - intrinsic, 0.0)
    tv_pct = time_value / spot               # premium as fraction of underlying
    # ideal band ~0.5%-4% of spot; triangular peak around 1.5%
    if tv_pct <= 0:
        value = 0.0
    elif tv_pct < 0.015:
        value = _clamp(tv_pct / 0.015)
    else:
        value = _clamp(1 - (tv_pct - 0.015) / 0.06)
    value = _clamp(value)

    # ── iv posture: don't pay up for the richest IV on a long buy ─────
    if iv is None:
        iv_posture = 0.5
    else:
        # iv is a decimal (0.37 = 37%). Penalise above ~80% vol.
        iv_posture = _clamp(1 - max(iv - 0.80, 0) / 0.80)

    breakdown = {
        "liquidity": round(liquidity, 4),
        "flow": round(flow, 4),
        "delta_zone": round(delta_zone, 4),
        "value": round(value, 4),
        "iv_posture": round(iv_posture, 4),
    }
    weights = {
        "liquidity": 0.25,
        "flow": 0.25,
        "delta_zone": 0.20,
        "value": 0.15,
        "iv_posture": 0.15,
    }
    score01 = sum(breakdown[k] * weights[k] for k in weights)
    score = round(score01 * 100, 1)

    breakeven = c.get("break_even_price")
    if breakeven is None:
        breakeven = round(strike + mid, 2)

    return {
        "ticker": c.get("underlying"),
        "option_ticker": c.get("ticker"),
        "option_type": "CALL",
        "is_otm": True,
        "strike": strike,
        "expiry": c.get("expiry"),
        "dte": _dte(c.get("expiry") or ""),
        "underlying_price": round(spot, 2),
        "mid_price": round(mid, 4),
        "bid": c.get("bid"),
        "ask": c.get("ask"),
        "delta": c.get("delta"),
        "gamma": c.get("gamma"),
        "theta": c.get("theta"),
        "vega": c.get("vega"),
        "iv": iv,
        "volume": vol,
        "open_interest": oi,
        "breakeven": breakeven,
        "score": score,
        "score_breakdown": breakdown,
        "score_weights": weights,
    }


async def generate_otm_call_picks(
    feed: OptionsFeed,
    universe: list[str],
    top_n: int = 7,
    min_dte: int = 7,
    max_dte: int = 60,
    min_score: float = 0.0,
    per_name_strike_pct: float = 0.20,   # scan strikes up to +20% OTM
) -> dict:
    """
    Generate the ranked Best OTM Calls list across a universe, from real data.

    Returns {"picks": [...], "errors": {sym: reason}, "generated_at": iso}.
    Raises OptionsDataUnavailable only if EVERY symbol fails (total outage),
    so a single de-listed/illiquid name doesn't kill the whole run.
    """
    from datetime import timezone
    today = date.today()
    exp_gte = today.isoformat()
    from datetime import timedelta
    exp_lte = (today + timedelta(days=max_dte)).isoformat()

    all_scored: list[dict] = []
    errors: dict[str, str] = {}
    successes = 0

    for sym in universe:
        try:
            chain = await feed.get_chain_snapshot(
                sym,
                contract_type="call",
                expiry_gte=exp_gte,
                expiry_lte=exp_lte,
                max_contracts=250,
            )
            successes += 1
            best_for_name: Optional[dict] = None
            for c in chain:
                dte = _dte(c.get("expiry") or "")
                if dte < min_dte or dte > max_dte:
                    continue
                spot = c.get("underlying_price")
                strike = c.get("strike")
                if not spot or not strike:
                    continue
                # within the OTM scan band
                if strike > spot * (1 + per_name_strike_pct):
                    continue
                pick = score_otm_call(c)
                if pick is None:
                    continue
                if best_for_name is None or pick["score"] > best_for_name["score"]:
                    best_for_name = pick
            if best_for_name and best_for_name["score"] >= min_score:
                all_scored.append(best_for_name)
        except OptionsDataUnavailable as exc:
            errors[sym] = str(exc)
        except Exception as exc:
            errors[sym] = f"unexpected: {exc}"
            logger.exception("options pick generation failed for {}", sym)

    if successes == 0:
        # Nothing came back at all — real data is entirely unavailable.
        raise OptionsDataUnavailable(
            "No options data returned for any symbol. "
            + (next(iter(errors.values()), "unknown error") if errors else "")
        )

    all_scored.sort(key=lambda p: p["score"], reverse=True)
    return {
        "picks": all_scored[:top_n],
        "errors": errors,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "universe_size": len(universe),
        "scored": len(all_scored),
    }
