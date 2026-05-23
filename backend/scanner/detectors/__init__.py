"""
Detectors package — importing this triggers registration of every
@register-decorated detector class.

Add a new detector by:
  1. Creating its module with an `@register`-decorated class.
  2. Importing its package from here.

The runner imports this package at startup to force registration.
"""
from __future__ import annotations

# Technical-pattern section
from . import reference       # noqa: F401  price_above_200sma, price_below_200sma
from . import swing           # noqa: F401  bull_flag, vcp, head_and_shoulders, inverse_head_and_shoulders
from . import momentum        # noqa: F401  rs_new_high, can_slim
from . import day             # noqa: F401  rvol
from . import earnings        # noqa: F401  power_earnings_gap
from . import intelligence    # noqa: F401  insider_buying

# Fundamental section
from . import longterm        # noqa: F401  piotroski_f_score, fcf_yield, altman_z_score
