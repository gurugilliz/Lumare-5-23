"""
insider_buying — Insider cluster purchase detector (SEC Form 4).

v1 status note:
  The `insider_filings` adapter is a declared stub — it RAISES
  `DataNotAvailableError` on every call because we haven't chosen a Form 4
  data provider yet (SEC EDGAR full-text / OpenInsider / Finnhub / FMP are
  the obvious candidates). The runner correctly treats adapter errors as
  "no detection possible" for that (ticker, scanner) pair, NOT as a fake
  zero-detection scan.

  This detector is fully implemented so the moment the adapter returns
  real data, detections start producing automatically. No wiring change
  needed.

Detection rule when real data lands:
  1. CLUSTER: ≥ 2 insider open-market buys in the last 30 calendar days,
     OR
  2. SINGLE_BIG: 1 open-market buy ≥ $500,000 by a C-suite officer or
     director in the last 30 days.
  3. Ticker must be above its 200 SMA (don't chase busted trends).

Attribution:
  - Lakonishok & Lee (2001), "Are Insider Trades Informative?"
  - Jeng, Metrick, & Zeckhauser (2003).
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Any

import numpy as np
import pandas as pd

from backend.scanner.base import Anchor, Detection, ScoreComponents
from backend.scanner.registry import register as _register


_CLUSTER_MIN_BUYS        = 2
_SINGLE_BIG_USD_FLOOR    = 500_000
_CLUSTER_WINDOW_DAYS     = 30
_EXEC_ROLES              = {"CEO", "CFO", "COO", "PRESIDENT", "DIRECTOR", "CHAIRMAN"}
_MIN_HISTORY_BARS        = 250


@_register
class InsiderBuying:
    scanner_id:        str = "intelligence.insider_buying"
    category:          str = "intelligence"
    display_name:      str = "Insider Buying Tracker"
    attribution:       str | None = "Lakonishok & Lee (2001)"
    data_requirements: tuple[str, ...] = ("ohlcv_daily", "insider_filings")
    time_horizon:      str = "long"

    def detect(
        self, ticker: str, as_of: date, data: dict[str, Any],
    ) -> Detection | None:
        df: pd.DataFrame = data.get("ohlcv_daily")
        if df is None or df.empty:
            raise ValueError("insider_buying: empty OHLCV")
        if len(df) < _MIN_HISTORY_BARS:
            return None

        filings = data.get("insider_filings")
        if not filings or not isinstance(filings, dict):
            return None

        closes  = df["close"].astype(float).values
        volumes = df["volume"].astype(float).values
        n = len(closes)
        last_close = float(closes[-1])

        # 200 SMA trend gate
        sma200 = float(np.mean(closes[-200:]))
        if last_close < sma200:
            return None

        # filings payload shape (when the adapter is wired):
        #   {
        #     "ticker": str,
        #     "as_of": ISO date,
        #     "recent_buys": [
        #       {"filed_date": ISO, "role": "CEO", "shares": int,
        #        "price": float, "value_usd": float, "name": str},
        #       ...
        #     ]
        #   }
        buys = filings.get("recent_buys") or []
        window_start = as_of - timedelta(days=_CLUSTER_WINDOW_DAYS)
        recent: list[dict] = []
        for b in buys:
            fd = b.get("filed_date")
            if not fd:
                continue
            try:
                filed = pd.Timestamp(fd).date()
            except Exception:
                continue
            if filed < window_start or filed > as_of:
                continue
            recent.append(b)

        if not recent:
            return None

        cluster_hit = len(recent) >= _CLUSTER_MIN_BUYS
        big_buys = [
            b for b in recent
            if float(b.get("value_usd") or 0.0) >= _SINGLE_BIG_USD_FLOOR
            and (b.get("role") or "").upper() in _EXEC_ROLES
        ]
        single_big_hit = len(big_buys) >= 1
        if not (cluster_hit or single_big_hit):
            return None

        total_usd = sum(float(b.get("value_usd") or 0.0) for b in recent)
        distinct_roles = len({(b.get("role") or "").upper() for b in recent})

        # Components ----------------------------------------------------
        # pattern_cleanliness: signal strength — more buys, more distinct roles
        cluster_score = min(len(recent) / 5.0, 1.0)
        role_diversity_score = min(distinct_roles / 3.0, 1.0)
        pattern_cleanliness = 0.6 * cluster_score + 0.4 * role_diversity_score

        # volume_profile: price action around the cluster — are prices
        # supported (recent 10 days up from ~20 ago)?
        if n > 20:
            recent_move = float(closes[-1] / closes[-20] - 1.0)
            volume_profile = max(0.0, min((recent_move + 0.03) / 0.10, 1.0))
        else:
            volume_profile = 0.5

        # trend_context: price vs 200 SMA
        trend_context = min(max(0.0, (last_close / sma200 - 1.0) / 0.30), 1.0)

        # relative_strength: 3mo return proxy
        three_mo_bars = 63
        if n > three_mo_bars:
            three_mo_ret = float(closes[-1] / closes[-three_mo_bars] - 1.0)
        else:
            three_mo_ret = 0.0
        relative_strength = max(0.0, min((three_mo_ret + 0.05) / 0.25, 1.0))

        # liquidity
        dollar_vol_50 = float(np.mean(closes[-50:] * volumes[-50:])) if n >= 50 else 0.0
        liquidity = min(dollar_vol_50 / 5_000_000, 1.0)

        # Intelligence extra — signal_conviction: weighted by dollar size
        conviction = min(total_usd / 2_000_000, 1.0)

        last_date_pub = df.index[-1].date() if hasattr(df.index[-1], "date") else pd.Timestamp(df.index[-1]).date()

        anchors = [Anchor(label="current_close", date=last_date_pub, price=last_close)]
        # Up to 5 anchors for the largest buys so the geometry is reproducible.
        for b in sorted(recent, key=lambda x: float(x.get("value_usd") or 0), reverse=True)[:5]:
            try:
                bd = pd.Timestamp(b.get("filed_date")).date()
            except Exception:
                continue
            anchors.append(Anchor(
                label=f"buy_{(b.get('role') or 'insider').upper()[:6]}_{int(float(b.get('value_usd') or 0)//1000)}k",
                date=bd,
                price=float(b.get("price") or 0.0),
            ))

        return Detection(
            scanner_id=self.scanner_id,
            ticker=ticker.upper(),
            as_of=as_of,
            anchors=tuple(anchors),
            components=ScoreComponents(
                pattern_cleanliness=max(0.0, min(pattern_cleanliness, 1.0)),
                volume_profile=volume_profile,
                trend_context=trend_context,
                relative_strength=relative_strength,
                liquidity=liquidity,
                extras={"signal_conviction": conviction},
            ),
            metadata={
                "num_buys_30d":       len(recent),
                "total_usd_30d":      round(total_usd, 0),
                "distinct_roles":     distinct_roles,
                "cluster_hit":        cluster_hit,
                "single_big_hit":     single_big_hit,
                "note": (
                    f"{len(recent)} insider buys (${total_usd/1000:.0f}k total, "
                    f"{distinct_roles} roles) in last 30 days"
                ),
            },
        )
