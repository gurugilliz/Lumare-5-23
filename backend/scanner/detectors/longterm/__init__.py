"""
Long-horizon / fundamental detectors — quality, value, distress.

These are the "fundamental signals" section: multi-quarter to multi-year
edge, driven by financial-statement metrics rather than price geometry.
Every detector here has `time_horizon = "long"`.
"""
from __future__ import annotations

from . import piotroski_f_score   # noqa: F401
from . import fcf_yield           # noqa: F401
from . import altman_z_score      # noqa: F401
