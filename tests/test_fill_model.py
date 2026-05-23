"""
test_fill_model.py — the paper-order fill-pricing contract.

If these tests break, paper P&L is lying. Trust starts here — every downstream
feature (portfolio P&L, agent evals, backtest harness) is built on the fill
price being a realistic proxy for what would have happened in the market.
"""
from __future__ import annotations

import math

import pytest

from backend.execution.fill_model import (
    DEFAULT_ATR_FRACTION,
    DEFAULT_BASE_SLIPPAGE_BPS,
    DEFAULT_MAKER_FEE,
    DEFAULT_TAKER_FEE,
    MAX_ADV_PARTICIPATION,
    FillResult,
    simulate_fill,
)


# ---------------------------------------------------------------------------
# Happy paths — market + limit fills in both directions
# ---------------------------------------------------------------------------

def test_market_buy_fills_above_reference_price():
    """A market buy should slip UP vs the bar close (adverse to the trader)."""
    bar = {"open": 100.0, "high": 101.0, "low": 99.5, "close": 100.0, "volume": 1_000_000}
    r = simulate_fill(
        side="buy", qty=100, order_price=100.0,
        bar=bar, order_type="market",
        adv=1_000_000, atr=2.0,
    )
    assert r.filled is True
    assert r.fill_price > 100.0, "buy must slip up"
    assert r.slippage_bps > 0
    assert r.filled_qty == 100


def test_market_sell_fills_below_reference_price():
    """A market sell should slip DOWN vs bar close."""
    bar = {"open": 100.0, "high": 101.0, "low": 99.5, "close": 100.0, "volume": 1_000_000}
    r = simulate_fill(
        side="sell", qty=100, order_price=100.0,
        bar=bar, order_type="market",
        adv=1_000_000, atr=2.0,
    )
    assert r.filled is True
    assert r.fill_price < 100.0, "sell must slip down"
    assert r.slippage_bps > 0


def test_limit_buy_fills_when_bar_low_touches():
    bar = {"open": 101.0, "high": 101.5, "low": 99.5, "close": 100.5, "volume": 1_000_000}
    r = simulate_fill(
        side="buy", qty=100, order_price=100.0,
        bar=bar, order_type="limit",
        adv=1_000_000, atr=2.0,
    )
    assert r.filled is True, f"limit buy @ 100 should fill when low=99.5; got {r}"
    # Limit BUY still pays slippage above the limit price.
    assert r.fill_price >= 100.0


def test_limit_sell_fills_when_bar_high_touches():
    bar = {"open": 99.0, "high": 100.5, "low": 98.5, "close": 99.5, "volume": 1_000_000}
    r = simulate_fill(
        side="sell", qty=100, order_price=100.0,
        bar=bar, order_type="limit",
        adv=1_000_000, atr=2.0,
    )
    assert r.filled is True
    assert r.fill_price <= 100.0


# ---------------------------------------------------------------------------
# Non-fills for limit orders
# ---------------------------------------------------------------------------

def test_limit_buy_does_not_fill_if_bar_never_dipped():
    bar = {"open": 105.0, "high": 106.0, "low": 104.0, "close": 105.5, "volume": 1_000_000}
    r = simulate_fill(
        side="buy", qty=100, order_price=100.0,
        bar=bar, order_type="limit",
        adv=1_000_000, atr=2.0,
    )
    assert r.filled is False
    assert "limit buy" in (r.reject_reason or "").lower()


def test_limit_sell_does_not_fill_if_bar_never_popped():
    bar = {"open": 95.0, "high": 96.0, "low": 94.0, "close": 95.5, "volume": 1_000_000}
    r = simulate_fill(
        side="sell", qty=100, order_price=100.0,
        bar=bar, order_type="limit",
        adv=1_000_000, atr=2.0,
    )
    assert r.filled is False
    assert "limit sell" in (r.reject_reason or "").lower()


# ---------------------------------------------------------------------------
# Determinism — same inputs must produce same outputs
# ---------------------------------------------------------------------------

def test_same_inputs_produce_same_fill():
    """Paper-trade UX must not change between refreshes. No hidden randomness."""
    bar = {"open": 100.0, "high": 101.0, "low": 99.5, "close": 100.0, "volume": 1_000_000}
    a = simulate_fill(side="buy", qty=100, order_price=100, bar=bar,
                      order_type="market", adv=2_000_000, atr=1.5)
    b = simulate_fill(side="buy", qty=100, order_price=100, bar=bar,
                      order_type="market", adv=2_000_000, atr=1.5)
    assert a == b, "fill model must be deterministic across calls"


# ---------------------------------------------------------------------------
# Slippage math — verify the components scale as documented
# ---------------------------------------------------------------------------

def test_higher_atr_produces_more_slippage():
    """A name with 2× the ATR should incur more slippage, all else equal."""
    bar = {"open": 100.0, "high": 101.0, "low": 99.5, "close": 100.0, "volume": 1_000_000}
    calm = simulate_fill(side="buy", qty=100, order_price=100, bar=bar,
                         order_type="market", adv=1_000_000, atr=1.0)
    spicy = simulate_fill(side="buy", qty=100, order_price=100, bar=bar,
                          order_type="market", adv=1_000_000, atr=4.0)
    assert spicy.slippage_bps > calm.slippage_bps


def test_larger_size_produces_more_slippage():
    """Bigger size relative to ADV → more slippage."""
    bar = {"open": 100.0, "high": 101.0, "low": 99.5, "close": 100.0, "volume": 1_000_000}
    small = simulate_fill(side="buy", qty=100, order_price=100, bar=bar,
                          order_type="market", adv=1_000_000, atr=2.0)
    big = simulate_fill(side="buy", qty=10_000, order_price=100, bar=bar,
                        order_type="market", adv=1_000_000, atr=2.0)
    assert big.slippage_bps > small.slippage_bps


def test_base_slippage_floor():
    """Even a flea-sized order gets ≥ base_slippage_bps (no free lunch)."""
    bar = {"open": 100.0, "high": 101.0, "low": 99.5, "close": 100.0, "volume": 1_000_000}
    r = simulate_fill(side="buy", qty=1, order_price=100, bar=bar,
                     order_type="market", adv=1_000_000_000, atr=2.0)
    assert r.slippage_bps >= DEFAULT_BASE_SLIPPAGE_BPS


# ---------------------------------------------------------------------------
# Fees
# ---------------------------------------------------------------------------

def test_market_order_charges_taker_fee():
    bar = {"open": 100.0, "high": 101.0, "low": 99.5, "close": 100.0, "volume": 1_000_000}
    r = simulate_fill(side="buy", qty=100, order_price=100, bar=bar,
                     order_type="market", adv=1_000_000, atr=2.0)
    # Fees = fill_price × qty × taker_fee. Allow slack for slippage on fill_price.
    expected = r.fill_price * 100 * DEFAULT_TAKER_FEE
    assert math.isclose(r.fees, expected, rel_tol=1e-6)


def test_limit_order_charges_maker_fee():
    bar = {"open": 100.0, "high": 101.0, "low": 99.5, "close": 100.0, "volume": 1_000_000}
    r = simulate_fill(side="buy", qty=100, order_price=100, bar=bar,
                     order_type="limit", adv=1_000_000, atr=2.0)
    expected = r.fill_price * 100 * DEFAULT_MAKER_FEE
    assert math.isclose(r.fees, expected, rel_tol=1e-6)
    assert r.fees > 0


def test_maker_fee_lower_than_taker_fee_same_order():
    bar = {"open": 100.0, "high": 101.0, "low": 99.5, "close": 100.0, "volume": 1_000_000}
    m = simulate_fill(side="buy", qty=100, order_price=100, bar=bar,
                     order_type="market", adv=1_000_000, atr=2.0)
    l = simulate_fill(side="buy", qty=100, order_price=100, bar=bar,
                     order_type="limit",  adv=1_000_000, atr=2.0)
    assert l.fees < m.fees


# ---------------------------------------------------------------------------
# ADV-participation rejection
# ---------------------------------------------------------------------------

def test_order_exceeding_adv_cap_is_rejected():
    bar = {"open": 100.0, "high": 101.0, "low": 99.5, "close": 100.0, "volume": 1_000_000}
    # 10% of a 1M ADV = 100k shares — well over the 5% cap.
    r = simulate_fill(
        side="buy", qty=100_000, order_price=100, bar=bar,
        order_type="market", adv=1_000_000, atr=2.0,
    )
    assert r.filled is False
    assert "ADV" in (r.reject_reason or "")


def test_order_at_adv_cap_fills():
    """Exactly at 5% ADV should still fill (inclusive boundary)."""
    bar = {"open": 100.0, "high": 101.0, "low": 99.5, "close": 100.0, "volume": 1_000_000}
    qty = MAX_ADV_PARTICIPATION * 1_000_000  # 50,000
    r = simulate_fill(
        side="buy", qty=qty, order_price=100, bar=bar,
        order_type="market", adv=1_000_000, atr=2.0,
    )
    assert r.filled is True


# ---------------------------------------------------------------------------
# Degenerate inputs
# ---------------------------------------------------------------------------

def test_invalid_side_rejected():
    r = simulate_fill(side="hold", qty=100, order_price=100, bar=None)
    assert r.filled is False
    assert "side" in (r.reject_reason or "").lower()


def test_zero_qty_rejected():
    r = simulate_fill(side="buy", qty=0, order_price=100, bar=None)
    assert r.filled is False


def test_negative_qty_rejected():
    r = simulate_fill(side="buy", qty=-10, order_price=100, bar=None)
    assert r.filled is False


def test_zero_price_rejected():
    r = simulate_fill(side="buy", qty=100, order_price=0, bar=None)
    assert r.filled is False


def test_market_order_fills_without_bar_data():
    """When live bar is unavailable, fall back to order_price with slippage only."""
    r = simulate_fill(
        side="buy", qty=100, order_price=100, bar=None,
        order_type="market", adv=1_000_000, atr=2.0,
    )
    assert r.filled is True
    assert r.fill_price > 100.0


def test_missing_adv_uses_default():
    bar = {"open": 100.0, "high": 101.0, "low": 99.5, "close": 100.0, "volume": 1_000_000}
    r = simulate_fill(side="buy", qty=100, order_price=100, bar=bar, order_type="market")
    assert r.filled is True


# ---------------------------------------------------------------------------
# Slippage attribution — the round-trip reality check
# ---------------------------------------------------------------------------

def test_slippage_dollars_equals_price_delta_times_qty():
    """slippage_dollars is the accountable cost — must reconcile with fill price."""
    bar = {"open": 100.0, "high": 101.0, "low": 99.5, "close": 100.0, "volume": 1_000_000}
    r = simulate_fill(side="buy", qty=500, order_price=100, bar=bar,
                     order_type="market", adv=1_000_000, atr=2.0)
    # For a buy, slippage $ = (fill_price - 100) × 500.
    expected = (r.fill_price - 100.0) * 500
    assert math.isclose(r.slippage_dollars, expected, rel_tol=1e-6, abs_tol=1e-6)


def test_as_dict_round_trip():
    """Serialized form should carry all the fields we care about."""
    bar = {"open": 100.0, "high": 101.0, "low": 99.5, "close": 100.0, "volume": 1_000_000}
    r = simulate_fill(side="buy", qty=100, order_price=100, bar=bar,
                     order_type="market", adv=1_000_000, atr=2.0)
    d = r.as_dict()
    assert set(d.keys()) == {
        "filled", "fill_price", "filled_qty", "slippage_bps",
        "slippage_dollars", "fees", "impact_bps", "reject_reason",
    }
