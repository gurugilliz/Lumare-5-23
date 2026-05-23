"""
scoring.py — composite scoring layer.

Combines the five canonical ScoreComponents + any `extras` into a single
composite score in [0, 1]. Weights are per-category so day-trading scanners
can emphasize volume/liquidity while swing scanners emphasize pattern
cleanliness. Weights are loaded from `config/weights.yaml` and validated
to sum to 1.0 within floating-point tolerance.

This layer does NOT:
  - threshold into grades (that's grader.py)
  - know anything about forward returns (that's calibrate.py)
  - mutate Detection objects (it returns a float; the Detection stays frozen)
"""
from __future__ import annotations

import math
from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml
from loguru import logger

from backend.scanner.base import Detection, ScoreComponents, VALID_CATEGORIES


_CONFIG_DIR = Path(__file__).resolve().parent / "config"
_WEIGHTS_PATH = _CONFIG_DIR / "weights.yaml"

# Canonical component names — scoring validates each config block carries
# all five and that weights sum to 1.0 (± tolerance).
_CANONICAL = (
    "pattern_cleanliness",
    "volume_profile",
    "trend_context",
    "relative_strength",
    "liquidity",
)
_WEIGHT_TOLERANCE = 1e-4


class WeightsConfigError(ValueError):
    """Raised when config/weights.yaml is malformed."""


@lru_cache(maxsize=1)
def _load_weights() -> dict[str, dict[str, float]]:
    """
    Weights layout (weights.yaml):

        swing:
          pattern_cleanliness: 0.35
          volume_profile:      0.20
          trend_context:       0.20
          relative_strength:   0.15
          liquidity:           0.10
          extras:
            # optional per-category extras with their own weights
            fundamental_quality: 0.05

    Constraint: sum(all numeric values in the category block) == 1.0
    within _WEIGHT_TOLERANCE. Includes `extras.*` if present.
    """
    if not _WEIGHTS_PATH.exists():
        raise WeightsConfigError(f"weights config missing: {_WEIGHTS_PATH}")

    with _WEIGHTS_PATH.open("r", encoding="utf-8") as f:
        raw = yaml.safe_load(f) or {}

    if not isinstance(raw, dict):
        raise WeightsConfigError("weights.yaml top level must be a mapping")

    normalized: dict[str, dict[str, float]] = {}
    for cat, block in raw.items():
        if cat not in VALID_CATEGORIES:
            raise WeightsConfigError(
                f"unknown category {cat!r} in weights.yaml. "
                f"Known: {sorted(VALID_CATEGORIES)}"
            )
        if not isinstance(block, dict):
            raise WeightsConfigError(f"weights.yaml[{cat}] must be a mapping")
        flat: dict[str, float] = {}
        for name in _CANONICAL:
            if name not in block:
                raise WeightsConfigError(
                    f"weights.yaml[{cat}] missing component {name!r}"
                )
            flat[name] = float(block[name])
        for k, v in (block.get("extras") or {}).items():
            flat[f"extras.{k}"] = float(v)
        total = sum(flat.values())
        if not math.isclose(total, 1.0, abs_tol=_WEIGHT_TOLERANCE):
            raise WeightsConfigError(
                f"weights.yaml[{cat}] sum={total:.6f} != 1.0"
            )
        normalized[cat] = flat

    for cat in VALID_CATEGORIES:
        if cat not in normalized:
            raise WeightsConfigError(
                f"weights.yaml missing category {cat!r}"
            )

    logger.debug(
        "loaded scoring weights for {} categories from {}",
        len(normalized), _WEIGHTS_PATH,
    )
    return normalized


def compute_score(detection: Detection) -> float:
    """
    Compute composite score for a Detection. Weights are looked up by the
    detection's category (derived from `scanner_id`).

    Returns a float in [0, 1]. Unknown `extras` keys (not in the weights
    config) are silently dropped so adding a new extra doesn't break live.
    """
    category = detection.scanner_id.split(".", 1)[0]
    weights = _load_weights()[category]
    c = detection.components

    # Canonical 5
    score = (
        weights["pattern_cleanliness"] * c.pattern_cleanliness
        + weights["volume_profile"]    * c.volume_profile
        + weights["trend_context"]     * c.trend_context
        + weights["relative_strength"] * c.relative_strength
        + weights["liquidity"]         * c.liquidity
    )

    # Extras — only those weighted by the config block count.
    for k, v in c.extras.items():
        wkey = f"extras.{k}"
        if wkey in weights:
            score += weights[wkey] * float(v)

    # Numerical safety — math.isclose guards don't round up past 1.0.
    return max(0.0, min(1.0, float(score)))


def _reload_for_tests() -> None:
    """Clear the weights cache so tests can swap the config."""
    _load_weights.cache_clear()
