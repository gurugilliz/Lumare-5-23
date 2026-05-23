"""
universe.py — named symbol universes for scanner runs.

Definitions live in config/universes.yaml. The file is committed because
universe membership is a piece of reproducibility — "SP500 as of 2024-06"
drifts over time, but pinning a snapshot keeps historic calibration runs
reproducible.

v1 ships with:
  - `lumare7` — the 7 equities already in the tuning grid (SPY QQQ AAPL
    MSFT NVDA GOOGL TSLA). Small, fast, reliable.
  - `lumare_extended` — the full backend/config/settings.py equity list.
  - `sp500`, `russell1000` — placeholders; populated from a CSV snapshot
    before any serious calibration run, but ship empty so calls don't lie.
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

import yaml
from loguru import logger


_CONFIG_DIR = Path(__file__).resolve().parent / "config"
_UNIVERSES_PATH = _CONFIG_DIR / "universes.yaml"


class UniverseError(ValueError):
    pass


@lru_cache(maxsize=1)
def _load_universes() -> dict[str, list[str]]:
    if not _UNIVERSES_PATH.exists():
        raise UniverseError(f"universes config missing: {_UNIVERSES_PATH}")
    with _UNIVERSES_PATH.open("r", encoding="utf-8") as f:
        raw = yaml.safe_load(f) or {}
    if not isinstance(raw, dict):
        raise UniverseError("universes.yaml top level must be a mapping")
    out: dict[str, list[str]] = {}
    for name, members in raw.items():
        if members is None:
            out[name] = []
            continue
        if not isinstance(members, list):
            raise UniverseError(
                f"universes.yaml[{name}] must be a list of tickers, got {type(members).__name__}"
            )
        # Dedupe, uppercase, strip; keep order.
        seen: set[str] = set()
        cleaned: list[str] = []
        for t in members:
            u = str(t).strip().upper()
            if not u or u in seen:
                continue
            seen.add(u)
            cleaned.append(u)
        out[name] = cleaned
    logger.debug("loaded {} universes from {}", len(out), _UNIVERSES_PATH)
    return out


def resolve(universe: str) -> list[str]:
    """
    Return the ticker list for `universe`. Supports two special forms:
      - `custom:AAPL,MSFT,NVDA` → returns the inline list
      - any known name in universes.yaml

    Unknown names raise UniverseError. Empty universes also raise so a
    silent no-op can't masquerade as "scan found nothing."
    """
    if universe.startswith("custom:"):
        raw = universe[len("custom:"):]
        tickers = [t.strip().upper() for t in raw.split(",") if t.strip()]
        if not tickers:
            raise UniverseError("custom: universe must have at least one ticker")
        return tickers

    universes = _load_universes()
    if universe not in universes:
        raise UniverseError(
            f"unknown universe {universe!r}. Known: {sorted(universes)}"
        )
    members = universes[universe]
    if not members:
        raise UniverseError(
            f"universe {universe!r} is defined but empty. Populate "
            "config/universes.yaml before using it."
        )
    return members


def names() -> list[str]:
    return sorted(_load_universes().keys())


def _reload_for_tests() -> None:
    _load_universes.cache_clear()
