"""
registry.py — central catalog of registered detectors.

Detectors register themselves via the `@register` decorator at class-definition
time. The registry is a module-level dict keyed by scanner_id; lookups are
ordered by category → name for deterministic API output.

Import side effects: any module that imports a decorated detector class
triggers registration. The runner imports `backend.scanner.detectors` to
pull every detector package into scope (see detectors/__init__.py).
"""
from __future__ import annotations

from typing import Iterable

from loguru import logger

from backend.scanner.base import Detector, VALID_CATEGORIES, VALID_TIME_HORIZONS


# scanner_id → Detector INSTANCE. Instances are cheap (protocol says
# detectors are stateless across detect() calls) so we instantiate once
# and reuse.
_REGISTRY: dict[str, Detector] = {}


def register(cls: type[Detector]) -> type[Detector]:
    """
    Class decorator. Instantiates the class (zero-arg ctor expected) and
    registers the instance under its scanner_id. Enforces:

      - scanner_id is unique
      - scanner_id starts with a known category
      - `category` field matches the scanner_id prefix
      - instance satisfies the Detector protocol
    """
    inst = cls()

    if not isinstance(inst, Detector):
        raise TypeError(
            f"{cls.__name__} does not satisfy the Detector protocol"
        )

    sid = inst.scanner_id
    if not sid or "." not in sid:
        raise ValueError(
            f"{cls.__name__}.scanner_id must be 'category.name', got {sid!r}"
        )
    category = sid.split(".", 1)[0]
    if category not in VALID_CATEGORIES:
        raise ValueError(
            f"{cls.__name__}.scanner_id uses unknown category {category!r}. "
            f"Known: {sorted(VALID_CATEGORIES)}"
        )
    if inst.category != category:
        raise ValueError(
            f"{cls.__name__}.category={inst.category!r} doesn't match "
            f"scanner_id prefix {category!r}"
        )

    # `time_horizon` is optional on the class; default to "medium". When set,
    # must be one of the canonical tiers.
    horizon = getattr(inst, "time_horizon", None)
    if horizon is None:
        horizon = "medium"
        try:
            setattr(inst, "time_horizon", horizon)
        except Exception:
            pass
    elif horizon not in VALID_TIME_HORIZONS:
        raise ValueError(
            f"{cls.__name__}.time_horizon={horizon!r} not in "
            f"{sorted(VALID_TIME_HORIZONS)}"
        )

    if sid in _REGISTRY:
        raise ValueError(f"duplicate scanner_id: {sid!r}")

    _REGISTRY[sid] = inst
    logger.debug("registered detector {}", sid)
    return cls


def get(scanner_id: str) -> Detector:
    if scanner_id not in _REGISTRY:
        raise KeyError(
            f"no detector registered with scanner_id={scanner_id!r}. "
            f"Known: {sorted(_REGISTRY)}"
        )
    return _REGISTRY[scanner_id]


def all_detectors() -> list[Detector]:
    """Every registered detector, sorted by scanner_id for determinism."""
    return [_REGISTRY[k] for k in sorted(_REGISTRY.keys())]


def by_category(category: str) -> list[Detector]:
    if category != "all" and category not in VALID_CATEGORIES:
        raise ValueError(
            f"unknown category {category!r}. Known: {sorted(VALID_CATEGORIES)}"
        )
    dets = all_detectors()
    if category == "all":
        return dets
    return [d for d in dets if d.category == category]


def catalog() -> list[dict]:
    """
    Flat catalog for the API `/scanner/catalog` endpoint. One dict per
    registered detector. Stable field order so callers can display the table
    in registration-order-independent ways.
    """
    out = []
    for d in all_detectors():
        out.append({
            "scanner_id":        d.scanner_id,
            "category":          d.category,
            "display_name":      d.display_name,
            "attribution":       d.attribution,
            "data_requirements": list(d.data_requirements),
            "time_horizon":      getattr(d, "time_horizon", "medium"),
        })
    return out


def catalog_by_horizon() -> dict[str, list[dict]]:
    """
    Catalog grouped by time_horizon. Useful for Livermore-style UI tabs.
    Always returns exactly the three canonical keys (short/medium/long)
    so the frontend doesn't have to handle unexpected horizon strings.
    """
    out: dict[str, list[dict]] = {"short": [], "medium": [], "long": []}
    for entry in catalog():
        horizon = entry.get("time_horizon", "medium")
        if horizon not in out:
            # Defensive — register() already validates, but keep the UI
            # contract safe even if someone bypasses the decorator.
            horizon = "medium"
        out[horizon].append(entry)
    return out


# ---------------------------------------------------------------------------
# Test-only helpers — the registry is process-global so tests need a reset.
# ---------------------------------------------------------------------------

def _reset_for_tests() -> None:
    """Clear the registry. ONLY for tests; do not call from live code."""
    _REGISTRY.clear()


def _iter_ids() -> Iterable[str]:
    return iter(_REGISTRY.keys())
