"""
test_provenance.py — the DataEnvelope contract.

If staleness math breaks, every freshness badge in the UI lies. Pure
unit tests — no IO.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from backend.data.provenance import (
    STALENESS_THRESHOLD_SECONDS,
    DataEnvelope,
    DataKind,
    unwrap,
    wrap,
)


def _fixed(seconds_ago: float) -> datetime:
    return datetime.now(timezone.utc) - timedelta(seconds=seconds_ago)


# ---------------------------------------------------------------------------
# Basic wrap / unwrap
# ---------------------------------------------------------------------------

def test_wrap_sets_fetched_at_to_now_by_default():
    env = wrap(42.0, source="yfinance:1m", kind=DataKind.INTRADAY_BAR_1M)
    age = env.age_seconds()
    assert 0 <= age < 2, f"freshly wrapped value should be ~0s old, got {age}"


def test_wrap_respects_explicit_fetched_at():
    past = _fixed(300)
    env = wrap(10, source="x", kind=DataKind.DAILY_BAR, fetched_at=past)
    assert 295 < env.age_seconds() < 310


def test_unwrap_returns_inner_value():
    env = wrap({"foo": 1}, source="x")
    assert unwrap(env) == {"foo": 1}


def test_unwrap_is_identity_for_unwrapped_values():
    assert unwrap(42) == 42
    assert unwrap("hello") == "hello"
    assert unwrap(None) is None


# ---------------------------------------------------------------------------
# Staleness math per kind
# ---------------------------------------------------------------------------

def test_intraday_price_stale_at_61_seconds():
    env = wrap(100.0, source="x", kind=DataKind.INTRADAY_PRICE,
               fetched_at=_fixed(61))
    assert env.is_stale() is True


def test_intraday_price_fresh_at_30_seconds():
    env = wrap(100.0, source="x", kind=DataKind.INTRADAY_PRICE,
               fetched_at=_fixed(30))
    assert env.is_stale() is False


def test_daily_bar_fresh_at_24h():
    env = wrap({}, source="x", kind=DataKind.DAILY_BAR,
               fetched_at=_fixed(24 * 3600))
    assert env.is_stale() is False


def test_daily_bar_stale_at_26h():
    env = wrap({}, source="x", kind=DataKind.DAILY_BAR,
               fetched_at=_fixed(26 * 3600))
    assert env.is_stale() is True


def test_default_kind_10_minute_threshold():
    fresh = wrap({}, source="x", fetched_at=_fixed(300))  # 5 min
    stale = wrap({}, source="x", fetched_at=_fixed(900))  # 15 min
    assert fresh.is_stale() is False
    assert stale.is_stale() is True


def test_age_is_never_negative():
    """Clock skew — if fetched_at somehow future, age clamps to 0."""
    future = datetime.now(timezone.utc) + timedelta(seconds=300)
    env = wrap(1.0, source="x", fetched_at=future)
    assert env.age_seconds() == 0.0


def test_staleness_with_explicit_now():
    """Caller-provided `now` lets tests / backfills work deterministically."""
    t0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=timezone.utc)
    env = wrap(1.0, source="x", kind=DataKind.INTRADAY_PRICE, fetched_at=t0)
    now = t0 + timedelta(seconds=30)
    assert env.age_seconds(now) == 30.0
    assert env.is_stale(now) is False
    stale_now = t0 + timedelta(seconds=90)
    assert env.is_stale(stale_now) is True


# ---------------------------------------------------------------------------
# JSON serialization contract
# ---------------------------------------------------------------------------

def test_as_dict_shape():
    env = wrap({"price": 100}, source="yfinance:1m",
               kind=DataKind.INTRADAY_BAR_1M)
    d = env.as_dict()
    assert set(d.keys()) == {
        "value", "source", "fetched_at", "kind",
        "as_of", "is_stale", "age_seconds", "metadata",
    }
    assert d["kind"] == "intraday_bar_1m"
    assert d["source"] == "yfinance:1m"


def test_as_dict_fetched_at_is_iso_utc():
    import re
    env = wrap(1, source="x")
    d = env.as_dict()
    # Matches ISO-8601 with +00:00 or Z.
    assert re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(\+00:00|Z)$",
                    d["fetched_at"]), d["fetched_at"]


def test_as_dict_round_trips_through_json():
    import json
    env = wrap(100.5, source="kraken:ticker", kind=DataKind.INTRADAY_PRICE,
               metadata={"note": "live"})
    payload = json.dumps(env.as_dict())
    loaded = json.loads(payload)
    assert loaded["value"] == 100.5
    assert loaded["source"] == "kraken:ticker"
    assert "is_stale" in loaded
    assert loaded["metadata"]["note"] == "live"


# ---------------------------------------------------------------------------
# Coverage for all listed kinds
# ---------------------------------------------------------------------------

def test_every_datakind_has_a_threshold():
    """Adding a new DataKind must include a staleness threshold — this
    test catches the omission at CI time."""
    for kind in DataKind:
        assert kind in STALENESS_THRESHOLD_SECONDS, (
            f"DataKind.{kind.name} is missing a staleness threshold"
        )
