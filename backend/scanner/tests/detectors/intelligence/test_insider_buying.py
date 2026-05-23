"""
Unit tests for intelligence.insider_buying.

The live adapter raises DataNotAvailableError because we haven't chosen a
provider yet. These tests inject synthetic adapter payloads so the detector
logic itself is exercised + we're ready to go the moment a provider lands.
"""
from __future__ import annotations

from datetime import date, timedelta

from backend.scanner.detectors.intelligence.insider_buying import InsiderBuying
from backend.scanner.tests.fixtures.synth import steady_uptrend


def _filings(buys: list[dict], ticker: str = "TEST", as_of: date = date(2023, 6, 15)) -> dict:
    return {"ticker": ticker, "as_of": as_of.isoformat(), "recent_buys": buys}


def test_insider_buying_fires_on_cluster():
    det = InsiderBuying()
    df = steady_uptrend()
    as_of = date(2023, 6, 15)
    buys = [
        {"filed_date": (as_of - timedelta(days=2)).isoformat(),
         "role": "CEO", "value_usd": 250_000, "price": 120.0, "shares": 2083, "name": "Alice"},
        {"filed_date": (as_of - timedelta(days=10)).isoformat(),
         "role": "CFO", "value_usd": 175_000, "price": 118.0, "shares": 1483, "name": "Bob"},
        {"filed_date": (as_of - timedelta(days=20)).isoformat(),
         "role": "DIRECTOR", "value_usd": 85_000, "price": 115.0, "shares": 739, "name": "Carol"},
    ]
    r = det.detect("TEST", as_of, {"ohlcv_daily": df, "insider_filings": _filings(buys)})
    assert r is not None
    assert r.metadata["cluster_hit"] is True
    assert r.metadata["num_buys_30d"] == 3


def test_insider_buying_fires_on_single_big():
    det = InsiderBuying()
    df = steady_uptrend()
    as_of = date(2023, 6, 15)
    buys = [
        {"filed_date": (as_of - timedelta(days=3)).isoformat(),
         "role": "CEO", "value_usd": 1_250_000, "price": 120.0, "shares": 10416, "name": "Alice"},
    ]
    r = det.detect("TEST", as_of, {"ohlcv_daily": df, "insider_filings": _filings(buys)})
    assert r is not None
    assert r.metadata["single_big_hit"] is True


def test_insider_buying_no_fire_on_single_small_buy():
    det = InsiderBuying()
    df = steady_uptrend()
    as_of = date(2023, 6, 15)
    buys = [
        {"filed_date": (as_of - timedelta(days=5)).isoformat(),
         "role": "DIRECTOR", "value_usd": 30_000, "price": 120.0, "shares": 250, "name": "Dave"},
    ]
    r = det.detect("TEST", as_of, {"ohlcv_daily": df, "insider_filings": _filings(buys)})
    assert r is None


def test_insider_buying_no_fire_on_stale_buys():
    det = InsiderBuying()
    df = steady_uptrend()
    as_of = date(2023, 6, 15)
    buys = [
        {"filed_date": (as_of - timedelta(days=60)).isoformat(),  # outside 30d window
         "role": "CEO", "value_usd": 1_000_000, "price": 120.0, "shares": 8333, "name": "Alice"},
    ]
    r = det.detect("TEST", as_of, {"ohlcv_daily": df, "insider_filings": _filings(buys)})
    assert r is None


def test_insider_buying_no_fire_without_filings():
    det = InsiderBuying()
    df = steady_uptrend()
    r = det.detect("TEST", date(2023, 6, 15), {"ohlcv_daily": df, "insider_filings": None})
    assert r is None
