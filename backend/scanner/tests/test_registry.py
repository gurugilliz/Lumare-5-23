"""Tests for the detector registry."""
from __future__ import annotations

import pytest

from backend.scanner.base import (
    Anchor, Detection, ScoreComponents,
)
from backend.scanner import registry


def _sample_components() -> ScoreComponents:
    return ScoreComponents(
        pattern_cleanliness=0.5, volume_profile=0.5, trend_context=0.5,
        relative_strength=0.5, liquidity=0.5,
    )


def test_registry_populated_from_detectors_package():
    # Importing the detectors package triggers registration.
    from backend.scanner import detectors  # noqa: F401
    ids = list(registry._iter_ids())
    assert "reference.price_above_200sma" in ids


def test_registry_get_unknown_raises():
    with pytest.raises(KeyError):
        registry.get("does.not.exist")


def test_registry_catalog_returns_stable_schema():
    from backend.scanner import detectors  # noqa: F401
    cat = registry.catalog()
    assert cat, "catalog should not be empty after import"
    for entry in cat:
        assert set(entry.keys()) == {
            "scanner_id", "category", "display_name",
            "attribution", "data_requirements", "time_horizon",
        }
        assert entry["time_horizon"] in ("short", "medium", "long")


def test_registry_rejects_duplicate_ids():
    from backend.scanner import detectors  # noqa: F401
    class Dup:
        scanner_id = "reference.price_above_200sma"
        category = "reference"
        display_name = "dup"
        attribution = None
        data_requirements = ("ohlcv_daily",)
        time_horizon = "medium"
        def detect(self, ticker, as_of, data):  # pragma: no cover
            return None
    with pytest.raises(ValueError):
        registry.register(Dup)


def test_registry_rejects_mismatched_category():
    class BadCat:
        scanner_id = "swing.fakey"
        category = "momentum"   # mismatch vs scanner_id prefix
        display_name = "bad cat"
        attribution = None
        data_requirements = ("ohlcv_daily",)
        time_horizon = "medium"
        def detect(self, ticker, as_of, data):  # pragma: no cover
            return None
    with pytest.raises(ValueError):
        registry.register(BadCat)


def test_registry_rejects_unknown_time_horizon():
    class BadHorizon:
        scanner_id = "swing.bad_horizon"
        category = "swing"
        display_name = "bad horizon"
        attribution = None
        data_requirements = ("ohlcv_daily",)
        time_horizon = "forever"   # not a canonical tier
        def detect(self, ticker, as_of, data):  # pragma: no cover
            return None
    with pytest.raises(ValueError):
        registry.register(BadHorizon)


def test_catalog_by_horizon_groups_correctly():
    from backend.scanner import detectors  # noqa: F401
    grouped = registry.catalog_by_horizon()
    assert set(grouped.keys()) >= {"short", "medium", "long"}
    # day.rvol is the short detector we shipped
    assert any(e["scanner_id"] == "day.rvol" for e in grouped["short"])
    # longterm detectors in the long bucket
    assert any(e["scanner_id"].startswith("longterm.") for e in grouped["long"])
