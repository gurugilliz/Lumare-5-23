"""
reference detectors — trivial detectors used to prove the framework end-to-end.

They also act as calibration anchors: `price_above_200sma` pairs with
`price_below_200sma` as a symmetry canary — if the bullish calibrates
monotonic but the bearish doesn't (or vice versa), the framework is
treating long/short asymmetrically.
"""
from __future__ import annotations

from . import price_above_200sma  # noqa: F401
from . import price_below_200sma  # noqa: F401
