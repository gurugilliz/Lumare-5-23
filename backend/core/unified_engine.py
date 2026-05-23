"""
unified_engine.py — Lumare Unified Signal Engine
=================================================
Single entry point. Routes to V1 engine (production scorer)
with asset profile adjustments.

V1 engine: 17 engines, backtested (PF 2.98, 59% WR on equities)
Asset profiles: per-asset tuning (crypto/equity/futures/options)
"""

import os
import sys
from typing import Optional

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from backend.core.asset_profiles import get_profile, classify_symbol, AssetProfile
from lumare_engine import analyze as v1_analyze
from backend.core.asset_profiles import get_profile, classify_symbol, AssetProfile

# Blake's regime engine — DO NOT CHANGE
try:
    from backend.core.regime_engine import RegimeClassifier, RegimeState
    _blake_regime = RegimeClassifier(confirmation_bars=3)
except ImportError:
    _blake_regime = None


def analyze_unified(ticker: str, timeframe: str = "1d") -> dict:
    """
    Unified analysis: runs v3 engine + applies asset profile rules.

    Flow:
    1. Classify asset type (crypto/equity/futures/options)
    2. Get the asset profile (tuned parameters)
    3. Run v3 probabilistic engine
    4. Apply profile-specific adjustments (score thresholds, stops, sizing)
    5. Return enriched output
    """
    # Step 1: Classify asset
    asset_class = classify_symbol(ticker)
    profile = get_profile(ticker)

    # Step 2: Run V1 engine (production scorer — backtested, proven)
    result = v1_analyze(ticker, timeframe)

    if result.get("signal") == "ERROR":
        return result

    # Step 3: Apply asset profile adjustments
    score = result.get("score", 0)
    raw_signal = result.get("signal", "NO TRADE")

    # Adjust signal based on profile thresholds
    if score >= 80:
        signal = "STRONG LONG" if result.get("bias") == "bullish" else "STRONG SHORT"
    elif score >= profile.score_threshold:
        signal = "LONG" if result.get("bias") == "bullish" else "SHORT"
    elif score >= profile.score_threshold - 10:
        signal = "WATCH"
    else:
        signal = "NO TRADE"

    # Check shorts allowed
    if "SHORT" in signal and not profile.allow_shorts:
        signal = "NO TRADE"

    # Short bonus threshold
    if "SHORT" in signal and score < profile.score_threshold + profile.short_threshold_bonus:
        signal = "WATCH" if score >= profile.score_threshold - 5 else "NO TRADE"

    # Adjust stops/targets based on profile ATR multipliers
    atr = result.get("atr", 0)
    entry = result.get("entry", 0)
    if atr > 0 and entry > 0:
        if result.get("bias") == "bullish":
            stop = entry - atr * profile.stop_atr_mult
            target1 = entry + atr * profile.stop_atr_mult * profile.rr_ratio
            target2 = entry + atr * profile.stop_atr_mult * profile.rr_ratio * 1.5
        elif result.get("bias") == "bearish":
            stop = entry + atr * profile.stop_atr_mult
            target1 = entry - atr * profile.stop_atr_mult * profile.rr_ratio
            target2 = entry - atr * profile.stop_atr_mult * profile.rr_ratio * 1.5
        else:
            stop = entry
            target1 = entry
            target2 = entry
    else:
        stop = result.get("stop", 0)
        target1 = result.get("target_1", 0)
        target2 = result.get("target_2", 0)

    risk = abs(entry - stop) if entry and stop else 0
    rr = round(abs(target1 - entry) / risk, 1) if risk > 0 else 0

    # Position sizing
    risk_mult = profile.risk_per_trade_mult
    if score >= 80:
        size_rec = f"Full position ({risk_mult:.0%} risk) — Grade A/B"
    elif score >= profile.score_threshold:
        size_rec = f"{'Half' if risk_mult < 1 else 'Standard'} position ({risk_mult * 0.75:.0%} risk) — Grade C"
    elif signal == "WATCH":
        size_rec = f"Starter only ({risk_mult * 0.25:.0%} risk) — Grade D"
    else:
        size_rec = "No position"

    # Enrich the result
    result.update({
        "signal": signal,
        "signal_label": signal,
        "stop": round(stop, 2),
        "target_1": round(target1, 2),
        "target_2": round(target2, 2),
        "target": round(target2, 2),
        "rr": f"{rr}:1",
        "rr_standard": rr,
        "position_size": size_rec,
        "asset_class": asset_class,
        "profile": {
            "name": profile.name,
            "asset_class": profile.asset_class,
            "regime_mode": profile.regime_mode,
            "score_threshold": profile.score_threshold,
            "stop_atr_mult": profile.stop_atr_mult,
            "rr_ratio": profile.rr_ratio,
            "risk_mult": profile.risk_per_trade_mult,
            "allow_shorts": profile.allow_shorts,
            "notes": profile.notes,
        },
    })

    return result


if __name__ == "__main__":
    import json
    ticker = sys.argv[1] if len(sys.argv) > 1 else "NVDA"
    tf = sys.argv[2] if len(sys.argv) > 2 else "1d"

    os.environ["PYTHONIOENCODING"] = "utf-8"
    result = analyze_unified(ticker, tf)

    if "error" not in result:
        print(f"\n{'='*60}")
        print(json.dumps({
            "ticker": result.get("ticker"),
            "asset_class": result.get("asset_class"),
            "profile": result.get("profile", {}).get("name"),
            "signal": result["signal"],
            "grade": result.get("grade"),
            "score": result.get("score"),
            "confidence": result.get("confidence"),
            "bias": result.get("bias"),
            "playbook": result.get("playbook"),
            "regime": result.get("regime"),
            "entry": result.get("entry"),
            "stop": result.get("stop"),
            "target": result.get("target"),
            "rr": result.get("rr"),
            "position_size": result.get("position_size"),
        }, indent=2))
