"""
regime_calibration.py — Data-driven calibration artifact for RegimeClassifier.

Fits from historical market data:
  - Per-transition confirmation windows (replaces single default N).
  - Empirical transition matrix P(s_{t+1} | s_t).
  - Fallback feature normalizers (replaces hardcoded /50, /3 scalars).

Artifact is JSON on disk; classifier auto-loads if present, falls back to
hardcoded defaults otherwise. No API change for callers.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass, asdict, field
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger(__name__)

DEFAULT_CALIBRATION_PATH = Path("config/regime_calibration.json")


@dataclass(frozen=True)
class FeatureNorm:
    """Empirical normalizer for a single feature: clamp(x / scale, 0, 1)."""
    scale: float  # typically the 90th percentile observed in training data

    def normalize(self, x: float) -> float:
        if self.scale <= 0:
            return 0.0
        return max(0.0, min(1.0, x / self.scale))


@dataclass(frozen=True)
class RegimeCalibration:
    """
    Frozen calibration artifact. Load once at classifier init.

    confirmation_bars_map keys are "FROM->TO" strings (flat form for JSON).
    """
    version: str
    generated_at: str
    ticker_universe: list[str]
    n_bars_analyzed: int
    default_confirmation_bars: int
    confirmation_bars_map: dict[str, int]           # "FROM->TO" -> int
    transition_counts: dict[str, int]               # "FROM->TO" -> count
    fallback_norms: dict[str, float]                # feature_name -> scale
    notes: str = ""

    # -- Lookup helpers --------------------------------------------------

    def confirmation_bars_for(self, from_state: str, to_state: str) -> int:
        key = f"{from_state}->{to_state}"
        return self.confirmation_bars_map.get(key, self.default_confirmation_bars)

    def norm_for(self, feature: str, fallback_scale: float) -> FeatureNorm:
        scale = self.fallback_norms.get(feature, fallback_scale)
        return FeatureNorm(scale=scale)

    # -- Persistence -----------------------------------------------------

    def save(self, path: Path | str = DEFAULT_CALIBRATION_PATH) -> None:
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("w", encoding="utf-8") as f:
            json.dump(asdict(self), f, indent=2, sort_keys=False)
        logger.info("RegimeCalibration written to %s", path)

    @classmethod
    def load(cls, path: Path | str = DEFAULT_CALIBRATION_PATH) -> "RegimeCalibration":
        path = Path(path)
        with path.open("r", encoding="utf-8") as f:
            data = json.load(f)
        return cls(**data)

    @classmethod
    def try_load(
        cls, path: Path | str = DEFAULT_CALIBRATION_PATH
    ) -> Optional["RegimeCalibration"]:
        """Return calibration if present and readable, else None (quiet)."""
        path = Path(path)
        if not path.exists():
            return None
        try:
            return cls.load(path)
        except (json.JSONDecodeError, TypeError, KeyError) as e:
            logger.warning("Failed to load RegimeCalibration from %s: %s", path, e)
            return None
