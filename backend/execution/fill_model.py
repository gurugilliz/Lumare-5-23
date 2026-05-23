"""
fill_model.py — Deterministic paper-fill pricing model.

Pure-function core used by the paper-order API endpoint (and anywhere else
a realistic fill price is needed without spinning up the full stateful
``PaperSimulator``). Given an order proposal + the current OHLCV bar +
optional ADV/ATR context, returns a ``FillResult`` describing what would
actually fill, at what price, with how much slippage + fees.

Design goals
------------
1. **Deterministic.** Same inputs → same output. Paper-trade UX should
   not change between refreshes, so the random-noise component from
   ``PaperSimulator`` is dropped here. (Backtests that want stochastic
   fills continue to use ``PaperSimulator`` directly.)
2. **No app state.** No settings singleton reads inside the math — caller
   passes the fee/slippage config explicitly. Easier to test; easier to
   override for edge cases (e.g. per-broker schedules later).
3. **Fail soft.** Missing ADV → assume 1M (typical retail-liquid). Missing
   ATR → assume 2% of price. Bar may be ``None`` for market orders (then
   we fill at the supplied ``order_price`` with slippage).
4. **Bar-aware for limit orders.** A limit BUY only fills if the bar's low
   touched the limit; a limit SELL only fills if the bar's high touched
   it. Market orders always fill.

Slippage model (basis points, additive)
---------------------------------------
    base + vol_component + size_component
      base             — ``base_slippage_bps`` (default 5bps)
      vol_component    — 0.5 × base × (atr/price / 0.02)
                         so a 4% ATR doubles the vol piece vs 2% ATR.
      size_component   — ``sqrt(qty / adv) × 10``
                         a 1% ADV order adds ~1bp; a 5% ADV order adds ~2.2bp.

Fills in the adverse direction: BUY fills above ``order_price``, SELL below.

Fees
----
    ``fees = fill_price × qty × fee_rate``
Where ``fee_rate`` is the maker fee for limit orders, taker fee for market.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Optional


# ---------------------------------------------------------------------------
# Defaults — mirror backend.config.settings.ExecutionConfig / BacktestConfig
# so fill math remains consistent with PaperSimulator even when called via
# the pure-function path.
# ---------------------------------------------------------------------------

DEFAULT_BASE_SLIPPAGE_BPS = 5.0
DEFAULT_TAKER_FEE         = 0.001      # 0.1%
DEFAULT_MAKER_FEE         = 0.0005     # 0.05%
DEFAULT_ADV               = 1_000_000  # shares — if caller didn't supply
DEFAULT_ATR_FRACTION      = 0.02       # 2% of price — if caller didn't supply
MAX_ADV_PARTICIPATION     = 0.05       # reject orders > 5% of ADV


@dataclass(frozen=True)
class FillResult:
    """What actually filled, with full attribution."""
    filled:           bool
    fill_price:       float       # final executed price (incl. slippage)
    filled_qty:       float       # may be < requested qty if capped
    slippage_bps:     float       # positive = adverse to trader
    slippage_dollars: float       # slippage_bps × notional / 10_000
    fees:             float       # dollars; signed positive (cost to trader)
    impact_bps:       float       # informational — estimated market impact
    reject_reason:    Optional[str]  # populated when filled=False

    def as_dict(self) -> dict[str, Any]:
        return {
            "filled":            self.filled,
            "fill_price":        round(self.fill_price, 6),
            "filled_qty":        round(self.filled_qty, 8),
            "slippage_bps":      round(self.slippage_bps, 3),
            "slippage_dollars":  round(self.slippage_dollars, 4),
            "fees":              round(self.fees, 4),
            "impact_bps":        round(self.impact_bps, 3),
            "reject_reason":     self.reject_reason,
        }


def simulate_fill(
    *,
    side:        str,                       # "buy" | "sell"
    qty:         float,
    order_price: float,                     # limit price, or reference for market
    bar:         Optional[dict[str, Any]],  # {"open","high","low","close","volume"}
    order_type:  str                = "market",     # "market" | "limit"
    adv:         Optional[float]    = None,         # average daily volume
    atr:         Optional[float]    = None,         # average true range
    base_slippage_bps: float        = DEFAULT_BASE_SLIPPAGE_BPS,
    taker_fee:   float              = DEFAULT_TAKER_FEE,
    maker_fee:   float              = DEFAULT_MAKER_FEE,
    max_adv_participation: float    = MAX_ADV_PARTICIPATION,
) -> FillResult:
    """
    Compute a deterministic realistic fill for a single paper order.

    Returns a :class:`FillResult`. Check ``.filled`` before consuming the
    fill price; rejected fills include a human-readable ``reject_reason``.
    """
    s = side.lower().strip()
    if s not in ("buy", "sell"):
        return FillResult(
            filled=False, fill_price=0.0, filled_qty=0.0,
            slippage_bps=0.0, slippage_dollars=0.0, fees=0.0, impact_bps=0.0,
            reject_reason=f"invalid side: {side!r}",
        )
    if qty <= 0:
        return FillResult(
            filled=False, fill_price=0.0, filled_qty=0.0,
            slippage_bps=0.0, slippage_dollars=0.0, fees=0.0, impact_bps=0.0,
            reject_reason=f"qty must be > 0 (got {qty})",
        )
    if order_price <= 0:
        return FillResult(
            filled=False, fill_price=0.0, filled_qty=0.0,
            slippage_bps=0.0, slippage_dollars=0.0, fees=0.0, impact_bps=0.0,
            reject_reason=f"order_price must be > 0 (got {order_price})",
        )

    ot  = order_type.lower().strip()
    adv_eff = float(adv) if adv and adv > 0 else DEFAULT_ADV

    # ADV participation check — applied to BOTH market and limit orders.
    # (A trader cannot escape liquidity by tagging an order "market".)
    if qty > max_adv_participation * adv_eff:
        return FillResult(
            filled=False, fill_price=0.0, filled_qty=0.0,
            slippage_bps=0.0, slippage_dollars=0.0, fees=0.0, impact_bps=0.0,
            reject_reason=(
                f"qty {qty:,.0f} exceeds {max_adv_participation*100:.1f}% "
                f"of ADV ({adv_eff:,.0f})"
            ),
        )

    # ── Limit-order bar-touch check ───────────────────────────────────
    # For a LIMIT BUY, we need the bar to have traded AT OR BELOW the
    # limit. For a LIMIT SELL, at or above. Market orders skip this.
    if ot == "limit" and bar is not None:
        try:
            hi = float(bar.get("high"))  # type: ignore[arg-type]
            lo = float(bar.get("low"))   # type: ignore[arg-type]
        except (TypeError, ValueError):
            hi = lo = float(order_price)
        if s == "buy" and lo > order_price:
            return FillResult(
                filled=False, fill_price=0.0, filled_qty=0.0,
                slippage_bps=0.0, slippage_dollars=0.0, fees=0.0, impact_bps=0.0,
                reject_reason=(
                    f"limit buy ${order_price:.4f} not touched — "
                    f"bar low ${lo:.4f}"
                ),
            )
        if s == "sell" and hi < order_price:
            return FillResult(
                filled=False, fill_price=0.0, filled_qty=0.0,
                slippage_bps=0.0, slippage_dollars=0.0, fees=0.0, impact_bps=0.0,
                reject_reason=(
                    f"limit sell ${order_price:.4f} not touched — "
                    f"bar high ${hi:.4f}"
                ),
            )

    # ── Reference price for slippage math ─────────────────────────────
    # Market orders slip off the bar close if we have one, else off the
    # supplied order_price. Limit orders always slip off the limit price.
    if ot == "market" and bar is not None:
        try:
            ref_price = float(bar.get("close", order_price))  # type: ignore[arg-type]
            if ref_price <= 0:
                ref_price = order_price
        except (TypeError, ValueError):
            ref_price = order_price
    else:
        ref_price = order_price

    # ── Slippage computation ──────────────────────────────────────────
    vol_fraction = (
        float(atr) / ref_price if (atr and atr > 0 and ref_price > 0)
        else DEFAULT_ATR_FRACTION
    )
    vol_component  = 0.5 * base_slippage_bps * (vol_fraction / DEFAULT_ATR_FRACTION)
    size_component = math.sqrt(qty / max(adv_eff, 1.0)) * 10.0
    slippage_bps   = max(0.0, base_slippage_bps + vol_component + size_component)

    # Buy pays up; sell gives up.
    if s == "buy":
        fill_price = ref_price * (1.0 + slippage_bps / 10_000.0)
    else:
        fill_price = ref_price * (1.0 - slippage_bps / 10_000.0)

    notional         = fill_price * qty
    slippage_dollars = abs(fill_price - ref_price) * qty
    fee_rate         = taker_fee if ot == "market" else maker_fee
    fees             = notional * fee_rate
    impact_bps       = math.sqrt(qty / max(adv_eff, 1.0)) * 100.0

    return FillResult(
        filled=True,
        fill_price=fill_price,
        filled_qty=float(qty),
        slippage_bps=slippage_bps,
        slippage_dollars=slippage_dollars,
        fees=fees,
        impact_bps=impact_bps,
        reject_reason=None,
    )
