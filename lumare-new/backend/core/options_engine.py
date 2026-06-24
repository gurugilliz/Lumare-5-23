"""
options_engine.py — Quant-grade options intelligence.

Provides:
  - Market-wide scan: top ITM/OTM calls & puts across 100+ liquid names
  - Symbol deep-dive: best 2 ITM + 2 OTM calls & puts for any ticker
  - Expiration analysis: best plays for a chosen expiration date
  - Best-expiration recommendation: optimal DTE for any ticker

Data source: yfinance options chains (free, comprehensive).
Scoring: IV rank × liquidity × signal alignment × timing quality.
"""

from __future__ import annotations

import asyncio
import math
import os
import sqlite3
import threading
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

import pandas as pd
from loguru import logger


# ---------------------------------------------------------------------------
# Black-Scholes Greeks — pure math, no scipy dependency
# ---------------------------------------------------------------------------

def _norm_cdf(x: float) -> float:
    """Standard normal CDF via error function (no scipy)."""
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def _norm_pdf(x: float) -> float:
    """Standard normal PDF."""
    return math.exp(-0.5 * x * x) / math.sqrt(2.0 * math.pi)


def compute_greeks(
    S: float,          # Current stock price
    K: float,          # Strike price
    T: float,          # Time to expiration in years (DTE / 365)
    sigma: float,      # Implied volatility (decimal, e.g. 0.30 = 30%)
    is_call: bool,
    r: float = 0.045,  # Risk-free rate (current ~4.5%)
) -> dict:
    """
    Full Black-Scholes Greeks + theta decay projection.

    Returns:
        delta  — directional exposure per $1 move (0 to 1 calls, -1 to 0 puts)
        gamma  — rate of delta change per $1 (always positive)
        theta  — daily dollar decay (negative = time hurts you)
        vega   — $ change per 1% IV move
        rho    — $ change per 1% interest rate move
        iv_pct — implied volatility as percentage
        intrinsic_value — max(0, S-K) for calls, max(0, K-S) for puts
        time_value      — option price - intrinsic value
        decay_curve     — list of {dte, value, pct_remaining} for deterioration chart
        breakeven       — stock price at which option breaks even at expiration
    """
    if T <= 0 or sigma <= 0 or S <= 0 or K <= 0:
        return _empty_greeks(S, K, is_call)

    try:
        d1 = (math.log(S / K) + (r + 0.5 * sigma ** 2) * T) / (sigma * math.sqrt(T))
        d2 = d1 - sigma * math.sqrt(T)

        nd1 = _norm_cdf(d1)
        nd2 = _norm_cdf(d2)
        npd1 = _norm_pdf(d1)

        discount = math.exp(-r * T)

        if is_call:
            price    = S * nd1 - K * discount * nd2
            delta    = nd1
            rho_val  = K * T * discount * nd2 / 100
        else:
            price    = K * discount * _norm_cdf(-d2) - S * _norm_cdf(-d1)
            delta    = nd1 - 1.0
            rho_val  = -K * T * discount * _norm_cdf(-d2) / 100

        gamma  = npd1 / (S * sigma * math.sqrt(T))
        # Theta: daily decay in $ (divide annualised by 365)
        theta_annual = (-(S * npd1 * sigma) / (2 * math.sqrt(T))
                        - r * K * discount * (nd2 if is_call else _norm_cdf(-d2)))
        theta  = theta_annual / 365
        vega   = S * npd1 * math.sqrt(T) / 100  # per 1% IV change

        # Intrinsic + time value
        intrinsic = max(0.0, (S - K) if is_call else (K - S))
        time_val  = max(0.0, price - intrinsic)

        # Breakeven at expiration
        breakeven = (K + price) if is_call else (K - price)

        # Theta decay curve — convex/non-uniform sampling, denser near expiry,
        # reflecting real theta acceleration into the final days. Decays the
        # *option value* toward intrinsic, not the full premium to $0 — an
        # ITM contract's floor at expiry is its intrinsic value, never zero.
        current_dte = max(1, int(T * 365))
        n_points = 12
        dte_targets = sorted(
            {round(current_dte * (1 - i / (n_points - 1)) ** 2) for i in range(n_points)},
            reverse=True,
        )
        if dte_targets[-1] != 0:
            dte_targets.append(0)

        decay_curve = []
        prev_val, prev_dte = price, current_dte
        for remaining in dte_targets:
            if remaining <= 0:
                val = intrinsic  # exact intrinsic floor at expiry — never extrapolated to $0
            else:
                T_rem = remaining / 365.0
                d1r = (math.log(S / K) + (r + 0.5 * sigma ** 2) * T_rem) / (sigma * math.sqrt(T_rem))
                d2r = d1r - sigma * math.sqrt(T_rem)
                disc_r = math.exp(-r * T_rem)
                if is_call:
                    val = S * _norm_cdf(d1r) - K * disc_r * _norm_cdf(d2r)
                else:
                    val = K * disc_r * _norm_cdf(-d2r) - S * _norm_cdf(-d1r)
                val = max(intrinsic, val)
            days_elapsed = max(1, prev_dte - remaining)
            decay_curve.append({
                "dte":           remaining,
                "value":         round(val, 2),
                "pct_remaining": round(val / price * 100, 1) if price > 0 else 0,
                "theta_impact":  round((prev_val - val) / days_elapsed, 3),
            })
            prev_val, prev_dte = val, remaining

        days_until_worthless = _days_until_worthless(decay_curve, intrinsic, time_val, current_dte)

        return {
            "delta":           round(delta, 4),
            "gamma":           round(gamma, 5),
            "theta":           round(theta, 4),      # $ per day (negative)
            "vega":            round(vega, 4),       # $ per 1% IV
            "rho":             round(rho_val, 4),
            "theoretical_price": round(price, 2),
            "intrinsic_value": round(intrinsic, 2),
            "time_value":      round(time_val, 2),
            "breakeven":       round(breakeven, 2),
            "days_until_worthless": days_until_worthless,
            "decay_curve":     decay_curve,
            "iv_pct":          round(sigma * 100, 1),
        }
    except (ValueError, ZeroDivisionError, OverflowError) as exc:
        logger.debug("Greeks computation failed S={} K={} T={}: {}", S, K, T, exc)
        return _empty_greeks(S, K, is_call)


def _empty_greeks(S: float, K: float, is_call: bool) -> dict:
    intrinsic = max(0.0, (S - K) if is_call else (K - S))
    return {
        "delta": 0.5 if is_call else -0.5,
        "gamma": 0.0, "theta": 0.0, "vega": 0.0, "rho": 0.0,
        "theoretical_price": intrinsic, "intrinsic_value": intrinsic,
        "time_value": 0.0, "breakeven": K, "days_until_worthless": None,
        "decay_curve": [], "iv_pct": 0.0,
    }


def _days_until_worthless(
    decay_curve: list[dict], intrinsic: float, time_value: float, current_dte: int,
) -> Optional[int]:
    """
    Days until this contract's *time value* (not intrinsic) has effectively
    decayed away — derived from the same convex decay_curve used for the
    chart, so the result can never exceed current_dte (the curve's own dte
    range is capped there) and never implies an ITM contract goes to $0.
    """
    if time_value <= 0.01 or not decay_curve:
        return None
    threshold = max(0.02, time_value * 0.05)
    for point in sorted(decay_curve, key=lambda p: p["dte"]):
        extrinsic = max(0.0, point["value"] - intrinsic)
        if extrinsic <= threshold:
            return min(point["dte"], current_dte)
    return current_dte


# ---------------------------------------------------------------------------
# IV history store — local, accumulating, per-symbol IV Rank
# ---------------------------------------------------------------------------
# No connected data source (yfinance included) exposes historical IV, so a
# genuine symbol-specific IV Rank/percentile isn't computable on day one.
# Instead of fabricating one, this store records one real ATM-ish IV sample
# per symbol per day as the app runs, and computes a true percentile rank
# once enough of a symbol's own history has accumulated. Below that minimum,
# callers must disclose "estimate only" — never present the fallback as real.

MIN_IV_HISTORY_SAMPLES = 5
IV_HISTORY_WINDOW_DAYS = 365

_IV_HISTORY_SCHEMA = """
CREATE TABLE IF NOT EXISTS iv_history (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol      TEXT    NOT NULL,
    sample_date TEXT    NOT NULL,
    atm_iv      REAL    NOT NULL,
    recorded_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE(symbol, sample_date)
);
CREATE INDEX IF NOT EXISTS idx_iv_history_symbol ON iv_history(symbol);
"""


class _IVHistoryStore:
    """Thread-safe SQLite store of each symbol's own daily ATM IV sample."""

    def __init__(self, db_path: str | None = None):
        self._db_path = db_path or os.path.join("data", "iv_history.db")
        self._local = threading.local()
        Path(self._db_path).parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _conn(self) -> sqlite3.Connection:
        if not hasattr(self._local, "conn") or self._local.conn is None:
            self._local.conn = sqlite3.connect(self._db_path, timeout=10)
            self._local.conn.row_factory = sqlite3.Row
            self._local.conn.execute("PRAGMA journal_mode=WAL")
            self._local.conn.execute("PRAGMA busy_timeout=5000")
        return self._local.conn

    def _init_schema(self) -> None:
        conn = self._conn()
        conn.executescript(_IV_HISTORY_SCHEMA)
        conn.commit()

    def record_sample(self, symbol: str, atm_iv: float) -> None:
        """Record today's representative ATM IV for symbol (idempotent per day)."""
        if atm_iv <= 0:
            return
        conn = self._conn()
        today = date.today().isoformat()
        conn.execute(
            "INSERT INTO iv_history (symbol, sample_date, atm_iv) VALUES (?, ?, ?) "
            "ON CONFLICT(symbol, sample_date) DO UPDATE SET atm_iv = excluded.atm_iv",
            (symbol, today, atm_iv),
        )
        conn.commit()

    def rank(self, symbol: str, current_iv: float) -> tuple[Optional[float], int]:
        """
        Percentile rank of current_iv against this symbol's own trailing
        stored history. Returns (rank_or_None, sample_count) — None means
        there isn't yet enough real history to compute a genuine rank.
        """
        conn = self._conn()
        cutoff = (date.today() - timedelta(days=IV_HISTORY_WINDOW_DAYS)).isoformat()
        rows = conn.execute(
            "SELECT atm_iv FROM iv_history WHERE symbol = ? AND sample_date >= ?",
            (symbol, cutoff),
        ).fetchall()
        samples = [r["atm_iv"] for r in rows]
        if len(samples) < MIN_IV_HISTORY_SAMPLES:
            return None, len(samples)
        lo, hi = min(samples), max(samples)
        if hi <= lo:
            return 50.0, len(samples)
        pct = (current_iv - lo) / (hi - lo) * 100
        return round(max(0.0, min(100.0, pct)), 1), len(samples)


_iv_history_store: Optional[_IVHistoryStore] = None


def _get_iv_history_store() -> _IVHistoryStore:
    global _iv_history_store
    if _iv_history_store is None:
        _iv_history_store = _IVHistoryStore()
    return _iv_history_store


# ---------------------------------------------------------------------------
# Scoring constants
# ---------------------------------------------------------------------------

OPTIMAL_DTE_MIN = 21
OPTIMAL_DTE_MAX = 60
HIGH_IV_RANK_THRESHOLD = 50.0   # sell premium above this
LOW_IV_RANK_THRESHOLD = 30.0    # buy premium below this

# Curated universe — 120 most liquid options markets
# Covers: broad indices, mega-caps, high-beta, sector leaders, popular retail
LIQUID_OPTIONS_UNIVERSE = [
    # Broad market ETFs (highest liquidity)
    "SPY", "QQQ", "IWM", "DIA", "GLD", "SLV", "TLT", "HYG", "XLF", "XLE",
    "XLK", "XLV", "XLU", "XLI", "XLP", "XLRE", "SMH", "ARKK", "SQQQ", "TQQQ",
    # Mega-caps
    "AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META", "TSLA", "BRK.B", "AVGO",
    "LLY", "JPM", "V", "UNH", "XOM", "MA", "JNJ", "PG", "COST", "HD", "MRK",
    # High-beta / high-IV favourites
    "AMD", "COIN", "PLTR", "SOFI", "RIVN", "LCID", "GME", "AMC", "MSTR",
    "HOOD", "RBLX", "SNAP", "UBER", "LYFT", "DASH", "ABNB", "ROKU",
    # Semiconductors
    "MU", "INTC", "QCOM", "TXN", "AMAT", "KLAC", "ASML", "ARM", "MRVL",
    # Financials
    "GS", "MS", "BAC", "C", "WFC", "BX", "KKR", "SCHW", "AXP",
    # Healthcare / biotech
    "ABBV", "PFE", "MRNA", "GILD", "BIIB", "REGN", "VRTX", "ISRG",
    # Energy
    "CVX", "COP", "SLB", "OXY", "MPC", "PSX",
    # Consumer / retail
    "NFLX", "DIS", "CMCSA", "NKE", "SBUX", "MCD", "AMGN", "BKNG",
    # Industrial / macro
    "CAT", "DE", "BA", "GE", "RTX", "LMT", "HON",
    # China / emerging
    "BABA", "JD", "PDD", "BIDU", "NIO",
]

# Asset-class taxonomy for the asset-class filter. Default Equities/ETFs/
# Bonds/Index buckets requested by the founder; anything not explicitly
# classified (including any arbitrary symbol a user types on /analyze)
# defaults to "equity" since most user-typed tickers are individual companies.
ASSET_CLASS_INDEX = {"SPY", "QQQ", "DIA", "IWM"}
ASSET_CLASS_BOND = {"TLT", "HYG"}
ASSET_CLASS_ETF = {
    "GLD", "SLV", "XLF", "XLE", "XLK", "XLV", "XLU", "XLI", "XLP", "XLRE",
    "SMH", "ARKK", "SQQQ", "TQQQ",
}


def _asset_class(symbol: str) -> str:
    sym = symbol.upper()
    if sym in ASSET_CLASS_INDEX:
        return "index"
    if sym in ASSET_CLASS_BOND:
        return "bond"
    if sym in ASSET_CLASS_ETF:
        return "etf"
    return "equity"


# ---------------------------------------------------------------------------
# Helper functions
# ---------------------------------------------------------------------------

def _dte(expiration: str) -> int:
    """Days to expiration from today."""
    exp_date = datetime.strptime(expiration, "%Y-%m-%d").date()
    return max(0, (exp_date - date.today()).days)


def _moneyness(strike: float, current: float, is_call: bool) -> float:
    """
    Signed moneyness as % from ATM.
    Positive = ITM for the option type, Negative = OTM.
    """
    if current <= 0:
        return 0.0
    pct = (current - strike) / current * 100
    return pct if is_call else -pct


def _approx_delta(moneyness_pct: float, iv: float, dte: int, is_call: bool) -> float:
    """
    Fast Black-Scholes delta approximation without needing the full model.
    Uses moneyness + IV + DTE to estimate d1.
    """
    if iv <= 0 or dte <= 0:
        return 0.5 if is_call else -0.5
    sigma_sqrt_t = iv * math.sqrt(dte / 365.0)
    if sigma_sqrt_t <= 0:
        return 1.0 if (moneyness_pct > 0 and is_call) else 0.0
    d1 = (moneyness_pct / 100.0) / sigma_sqrt_t + 0.5 * sigma_sqrt_t
    # Standard normal CDF approximation
    cdf = 0.5 * (1 + math.erf(d1 / math.sqrt(2)))
    return cdf if is_call else cdf - 1.0


LOW_OI_LIQUIDITY_GUARDRAIL = 50  # below this OI, too thin to trust regardless of spread


def _score_contract(
    row: pd.Series,
    current_price: float,
    is_call: bool,
    signal_bullish: bool,
    iv_rank: float,
    iv_rank_is_estimate: bool = True,
    iv_sample_days: int = 0,
) -> tuple[float, dict]:
    """
    Score a single options contract 0-100. Returns (total, breakdown) where
    breakdown explains exactly how each of the 4 weighted components landed
    on its points — surfaced to the UI so a user (especially a paying one)
    can see the reasoning behind a score instead of trusting a bare number.

    Components:
      - Signal alignment (0-35): Does the underlying signal match direction?
      - IV quality (0-25): Is IV priced right for entry?
      - Liquidity (0-25): OI + volume + tight spread
      - Timing quality (0-15): DTE in optimal zone (21-60 days)
    """
    strike = float(row.get("strike", 0) or 0)
    if strike <= 0 or current_price <= 0:
        return 0.0, {}

    dte = _dte(str(row.get("expiration", date.today())))
    iv = float(row.get("impliedVolatility", 0) or 0)
    import math as _math
    def _sf(v, d=0.0):
        try:
            f = float(v)
            return d if _math.isnan(f) or _math.isinf(f) else f
        except Exception:
            return d

    volume = _sf(row.get("volume"))
    oi     = _sf(row.get("openInterest"))
    bid    = _sf(row.get("bid"))
    ask    = _sf(row.get("ask"))
    mid    = (bid + ask) / 2 if (bid + ask) > 0 else _sf(row.get("lastPrice"))

    # 1. Signal alignment (0-35)
    direction_match = (is_call and signal_bullish) or (not is_call and not signal_bullish)
    signal_score = 35.0 if direction_match else 5.0
    signal_detail = (
        f"{'Call' if is_call else 'Put'} {'matches' if direction_match else 'opposes'} "
        f"the {'bullish' if signal_bullish else 'bearish'} direction you selected"
    )

    # 2. IV quality (0-25)
    # For buying options: low IV rank is better (cheap premium)
    # Below 30 IV rank = buy premium; above 50 = expensive, prefer spread
    # iv_rank is this symbol's own trailing-IV percentile once enough real
    # daily samples have accumulated (see _IVHistoryStore); below that
    # minimum it's a flat estimate, and iv_rank_is_estimate discloses which.
    if mid > 0 and iv > 0:
        if iv_rank < LOW_IV_RANK_THRESHOLD:
            iv_score = 25.0  # cheap vol — great for buying
            iv_tier = "cheap premium — favorable for buying"
        elif iv_rank < HIGH_IV_RANK_THRESHOLD:
            iv_score = 15.0  # fair vol
            iv_tier = "fair-priced premium"
        else:
            iv_score = 5.0   # expensive — buying is risky
            iv_tier = "expensive premium — buying is riskier here"
        if iv_rank_is_estimate:
            iv_detail = (
                f"IV rank {iv_rank:.0f} ({iv_tier}). Estimate only — insufficient trailing "
                f"IV history for this symbol yet ({iv_sample_days}/{MIN_IV_HISTORY_SAMPLES} days recorded)."
            )
        else:
            iv_detail = (
                f"IV rank {iv_rank:.0f} ({iv_tier}) — computed from {iv_sample_days} days "
                f"of this symbol's own trailing IV history."
            )
    else:
        iv_score = 0.0
        iv_detail = "No usable bid/ask or IV quote for this contract"

    # 3. Liquidity (0-25)
    liquidity_raw = min(oi, 50_000) / 50_000 * 12 + min(volume, 10_000) / 10_000 * 8
    spread_pct = (ask - bid) / max(mid, 0.01) if mid > 0 else 1.0
    if oi < LOW_OI_LIQUIDITY_GUARDRAIL:
        # Too thin to trust a tight spread alone — withhold the bonus so a
        # near-untraded contract can't buy its way to a high score on quote noise.
        spread_penalty = 0.0
    else:
        spread_penalty = max(0, 5 - spread_pct * 10)  # up to 5 pts for tight spread
    liquidity_score = min(25.0, liquidity_raw + spread_penalty)
    liquidity_detail = f"OI {oi:,.0f} · Vol {volume:,.0f} · spread {spread_pct * 100:.1f}%"
    if oi < LOW_OI_LIQUIDITY_GUARDRAIL:
        liquidity_detail += " — thin OI, spread bonus withheld"

    # 4. Timing quality (0-15)
    if OPTIMAL_DTE_MIN <= dte <= OPTIMAL_DTE_MAX:
        timing_score = 15.0
        timing_detail = f"{dte}d — inside the optimal {OPTIMAL_DTE_MIN}-{OPTIMAL_DTE_MAX}d theta/gamma window"
    elif dte < OPTIMAL_DTE_MIN:
        timing_score = max(0, 15.0 * (dte / OPTIMAL_DTE_MIN))
        timing_detail = f"{dte}d — short-dated, high gamma risk (below the {OPTIMAL_DTE_MIN}d window)"
    else:
        timing_score = max(0, 15.0 * (1 - (dte - OPTIMAL_DTE_MAX) / 120.0))
        timing_detail = f"{dte}d — longer-dated, smaller timing bonus (above the {OPTIMAL_DTE_MAX}d window)"

    total = signal_score + iv_score + liquidity_score + timing_score
    breakdown = {
        "signal_alignment": {"points": round(signal_score, 1), "max": 35.0, "detail": signal_detail},
        "iv_quality": {
            "points": round(iv_score, 1), "max": 25.0, "detail": iv_detail,
            "iv_rank_is_estimate": iv_rank_is_estimate, "iv_sample_days": iv_sample_days,
        },
        "liquidity": {"points": round(liquidity_score, 1), "max": 25.0, "detail": liquidity_detail},
        "timing": {"points": round(timing_score, 1), "max": 15.0, "detail": timing_detail},
    }
    return round(min(100.0, total), 1), breakdown


def _classify(moneyness_pct: float, is_call: bool) -> str:
    """
    ITM / ATM / OTM classification with realistic thresholds.
    ATM zone = ±1.5% — avoids eating the near-the-money options traders want.
    ITM calls: strike is 1.5%+ below current (delta > ~0.55)
    OTM calls: strike is 1.5%+ above current (delta < ~0.45)
    """
    if moneyness_pct > 1.5:
        return "ITM"
    if moneyness_pct < -1.5:
        return "OTM"
    return "ATM"


# ---------------------------------------------------------------------------
# Core fetch + score function
# ---------------------------------------------------------------------------

async def fetch_and_score_options(
    symbol: str,
    signal_bullish: bool = True,
    iv_rank: float = 40.0,
    expirations: Optional[list] = None,
) -> list[dict]:
    """
    Fetch options chain for symbol and score all contracts.
    Returns sorted list of scored option dicts.
    """
    try:
        import yfinance as yf
        ticker = yf.Ticker(symbol)
        current_price = await asyncio.get_event_loop().run_in_executor(
            None, lambda: ticker.fast_info.get("lastPrice") or ticker.fast_info.get("regularMarketPrice", 0)
        )
        if not current_price or current_price <= 0:
            hist = await asyncio.get_event_loop().run_in_executor(
                None, lambda: ticker.history(period="2d", interval="1d")
            )
            current_price = float(hist["Close"].iloc[-1]) if not hist.empty else 0
        if current_price <= 0:
            return []

        available_exp = await asyncio.get_event_loop().run_in_executor(
            None, lambda: ticker.options
        )
        if not available_exp:
            return []

        # Use provided expirations or filter to optimal DTE window
        target_exps = expirations if expirations else [
            exp for exp in available_exp
            if OPTIMAL_DTE_MIN <= _dte(exp) <= 120
        ][:6]  # cap at 6 expirations

        # Pass 1 — fetch each expiration's chain once, both to score contracts
        # below and to derive a representative ATM IV for this symbol's own
        # trailing IV-history sample (recorded once per call, used for every
        # contract from this symbol so iv_rank reflects the underlying, not
        # any single contract).
        chains = []
        for exp in target_exps:
            try:
                chain = await asyncio.get_event_loop().run_in_executor(
                    None, lambda e=exp: ticker.option_chain(e)
                )
                chains.append((exp, chain))
            except Exception as exc:
                logger.debug("Options chain failed {}/{}: {}", symbol, exp, exc)
                continue

        if not chains:
            return []

        representative_iv = 0.0
        try:
            _, near_chain = chains[0]
            calls0 = near_chain.calls
            if calls0 is not None and not calls0.empty:
                diffs = (calls0["strike"] - current_price).abs()
                representative_iv = float(calls0.loc[diffs.idxmin(), "impliedVolatility"] or 0)
        except Exception:
            representative_iv = 0.0

        iv_store = _get_iv_history_store()
        if representative_iv > 0:
            iv_store.record_sample(symbol, representative_iv)
        computed_rank, iv_sample_days = iv_store.rank(symbol, representative_iv or 0.3)
        iv_rank_is_estimate = computed_rank is None
        effective_iv_rank = computed_rank if computed_rank is not None else iv_rank
        asset_class = _asset_class(symbol)

        results = []
        for exp, chain in chains:
            for contract_type, df, is_call in [
                ("call", chain.calls, True),
                ("put", chain.puts, False),
            ]:
                if df is None or df.empty:
                    continue
                df = df.copy()
                df["expiration"] = exp
                # Fill NaN with 0 for numeric columns — yfinance returns NaN for
                # illiquid contracts and int(NaN) raises ValueError crashing the chain
                for col in ["volume", "openInterest", "bid", "ask", "lastPrice",
                            "impliedVolatility", "strike"]:
                    if col in df.columns:
                        df[col] = df[col].fillna(0)

                for _, row in df.iterrows():
                    strike = float(row.get("strike", 0) or 0)
                    if strike <= 0:
                        continue
                    iv_raw = float(row.get("impliedVolatility", 0.3) or 0.3)
                    mono = _moneyness(strike, current_price, is_call)
                    delta = _approx_delta(mono, iv_raw, _dte(exp), is_call)
                    score, score_breakdown = _score_contract(
                        row, current_price, is_call, signal_bullish,
                        effective_iv_rank, iv_rank_is_estimate, iv_sample_days,
                    )
                    bid = float(row.get("bid", 0))
                    ask = float(row.get("ask", 0))
                    last = float(row.get("lastPrice", 0))
                    mid = (bid + ask) / 2 if (bid + ask) > 0 else last
                    vol = int(row.get("volume", 0))
                    oi  = int(row.get("openInterest", 0))
                    # Compute full Black-Scholes Greeks
                    T_years = max(0.001, _dte(exp) / 365.0)
                    greeks = compute_greeks(
                        S=current_price, K=strike, T=T_years,
                        sigma=max(0.01, iv_raw), is_call=is_call,
                    )

                    results.append({
                        "symbol":          symbol,
                        "asset_class":     asset_class,
                        "expiration":      exp,
                        "dte":             _dte(exp),
                        "strike":          strike,
                        "type":            contract_type,
                        "moneyness":       _classify(mono, is_call),
                        "moneyness_pct":   round(mono, 2),
                        # Greeks (Black-Scholes)
                        "delta":           greeks["delta"],
                        "gamma":           greeks["gamma"],
                        "theta":           greeks["theta"],      # $ daily decay
                        "vega":            greeks["vega"],       # $ per 1% IV
                        "rho":             greeks["rho"],
                        "theoretical_price": greeks["theoretical_price"],
                        "intrinsic_value": greeks["intrinsic_value"],
                        "time_value":      greeks["time_value"],
                        "breakeven":       greeks["breakeven"],
                        "days_until_worthless": greeks["days_until_worthless"],
                        "decay_curve":     greeks["decay_curve"],
                        # Market data
                        "iv":              round(iv_raw * 100, 1),
                        "iv_rank":         round(effective_iv_rank, 1),
                        "iv_rank_is_estimate": iv_rank_is_estimate,
                        "bid":             round(bid, 2),
                        "ask":             round(ask, 2),
                        "mid":             round(mid, 2),
                        "volume":          vol,
                        "open_interest":   oi,
                        "last_price":      round(last, 2),
                        "current_price":   round(current_price, 2),
                        "score":           score,
                        "score_breakdown": score_breakdown,
                        "contract":        str(row.get("contractSymbol", "")),
                        "in_the_money":    bool(row.get("inTheMoney", False)),
                    })

        results.sort(key=lambda x: x["score"], reverse=True)
        return results

    except Exception as exc:
        logger.warning("fetch_and_score_options failed for {}: {}", symbol, exc)
        return []


# ---------------------------------------------------------------------------
# High-level analysis functions
# ---------------------------------------------------------------------------

async def get_top_market_picks(n_per_bucket: int = 5) -> dict:
    """
    Scan the liquid universe and return the best ITM + OTM calls & puts.
    Runs concurrently across 30 symbols (rate-limit safe).
    """
    # Scan top 60 most liquid symbols — fast enough for web requests
    # Full 120-symbol scan runs in background and caches results
    scan_symbols = LIQUID_OPTIONS_UNIVERSE[:60]

    async def _scan_one(sym: str) -> list:
        try:
            return await asyncio.wait_for(
                fetch_and_score_options(sym, signal_bullish=True),
                timeout=8.0
            )
        except Exception:
            return []

    # Parallel batches of 15 — fast enough without hammering yfinance
    all_contracts = []
    for i in range(0, len(scan_symbols), 15):
        batch = scan_symbols[i:i+15]
        results = await asyncio.gather(*[_scan_one(s) for s in batch], return_exceptions=True)
        for r in results:
            if isinstance(r, list):
                all_contracts.extend(r)

    def top_n(contracts, contract_type, moneyness, n):
        filtered = []
        for c in contracts:
            if c["type"] != contract_type or c["moneyness"] != moneyness:
                continue
            if c["score"] <= 20:
                continue
            if c["open_interest"] < 50:
                continue
            d = abs(c["delta"])
            if moneyness == "ITM" and not (0.55 <= d <= 0.92):
                continue
            if moneyness == "OTM" and not (0.15 <= d <= 0.55):
                continue
            filtered.append(c)
        filtered.sort(key=lambda x: x["score"], reverse=True)
        # Max 1 per symbol to ensure diversity
        seen, unique = set(), []
        for c in filtered:
            if c["symbol"] not in seen:
                seen.add(c["symbol"])
                unique.append(c)
        return unique[:n]

    itm_calls = top_n(all_contracts, "call", "ITM", n_per_bucket)
    otm_calls = top_n(all_contracts, "call", "OTM", n_per_bucket)
    itm_puts  = top_n(all_contracts, "put",  "ITM", n_per_bucket)
    otm_puts  = top_n(all_contracts, "put",  "OTM", n_per_bucket)

    # Best Trade of Day — single highest-scoring contract across entire scan
    all_top = sorted(
        [c for c in all_contracts if c["score"] > 30 and c["open_interest"] > 50],
        key=lambda x: x["score"], reverse=True
    )
    best_trade = all_top[0] if all_top else None

    return {
        "itm_calls":   itm_calls,
        "otm_calls":   otm_calls,
        "itm_puts":    itm_puts,
        "otm_puts":    otm_puts,
        "best_trade":  best_trade,
        "scanned":     len(scan_symbols),
        "contracts":   len(all_contracts),
    }


async def analyze_symbol(symbol: str, signal_bullish: bool = True) -> dict:
    """
    Deep analysis for a specific symbol.
    Returns best 2 ITM calls, 2 ITM puts, 2 OTM calls, 2 OTM puts.

    Quality filters:
    - ITM calls: delta 0.55-0.90 (meaningful leverage, not deep ITM junk)
    - OTM calls: delta 0.20-0.55 (real opportunity, not lottery tickets)
    - Mirror for puts (negative delta)
    """
    contracts = await fetch_and_score_options(symbol, signal_bullish=signal_bullish)
    if not contracts:
        return {"symbol": symbol, "error": "No options data available"}

    current_price = contracts[0]["current_price"] if contracts else 0

    def best_n(ct: str, mn: str, n: int = 2) -> list:
        """
        Filter by moneyness_pct ranges (not delta approximation).
        Delta approximation is unreliable for low-IV / short-dated options.
        Use actual price distance from current as the quality gate.
        """
        filtered = []
        for c in contracts:
            if c["type"] != ct or c["moneyness"] != mn:
                continue
            # Note: OI is often NaN/0 after hours — do NOT filter on it here.
            # The mid >= $0.10 gate below is sufficient to remove illiquid junk.
            mp = abs(c.get("moneyness_pct", 0))
            if mn == "ITM":
                # 1.5% to 25% in the money — meaningful leverage, not deep ITM
                if not (1.5 <= mp <= 25):
                    continue
            elif mn == "OTM":
                # 1.5% to 20% out of money — real opportunity, not lotteries
                if not (1.5 <= mp <= 20):
                    continue
            if c.get("mid", 0) < 0.10:  # skip near-worthless options
                continue
            filtered.append(c)
        # Sort by score descending, then by how close to ATM (better R:R)
        filtered.sort(key=lambda x: (-x["score"], abs(x.get("moneyness_pct", 0))))
        return filtered[:n]

    return {
        "symbol":          symbol,
        "current_price":   current_price,
        "itm_calls":       best_n("call", "ITM"),
        "otm_calls":       best_n("call", "OTM"),
        "itm_puts":        best_n("put",  "ITM"),
        "otm_puts":        best_n("put",  "OTM"),
        "all_expirations": sorted(set(c["expiration"] for c in contracts)),
    }


async def analyze_expiration(symbol: str, expiration: str, signal_bullish: bool = True) -> dict:
    """
    Best options plays for a specific expiration date.
    Returns top picks plus the overall best single trade.
    """
    contracts = await fetch_and_score_options(
        symbol, signal_bullish=signal_bullish, expirations=[expiration]
    )
    if not contracts:
        return {"symbol": symbol, "expiration": expiration, "error": "No data for expiration"}

    best_call = next((c for c in contracts if c["type"] == "call"), None)
    best_put  = next((c for c in contracts if c["type"] == "put"), None)
    best_overall = contracts[0] if contracts else None

    return {
        "symbol":       symbol,
        "expiration":   expiration,
        "dte":          _dte(expiration),
        "best_call":    best_call,
        "best_put":     best_put,
        "best_overall": best_overall,
        "all_picks":    contracts[:10],
    }


async def get_best_expiration(symbol: str, signal_bullish: bool = True) -> dict:
    """
    Find the optimal expiration for a given symbol.
    Scores each available expiration by aggregate contract quality.
    """
    try:
        import yfinance as yf
        ticker = yf.Ticker(symbol)
        available = await asyncio.get_event_loop().run_in_executor(
            None, lambda: ticker.options
        )
        if not available:
            return {"symbol": symbol, "error": "No expirations available"}

        exp_scores = {}
        for exp in available[:8]:
            dte_val = _dte(exp)
            if dte_val < 7:
                continue
            contracts = await asyncio.wait_for(
                fetch_and_score_options(symbol, signal_bullish=signal_bullish,
                                        expirations=[exp]),
                timeout=6.0
            )
            if contracts:
                avg_score = sum(c["score"] for c in contracts[:5]) / min(5, len(contracts))
                dte_quality = 1.0 if OPTIMAL_DTE_MIN <= dte_val <= OPTIMAL_DTE_MAX else 0.7
                exp_scores[exp] = avg_score * dte_quality

        if not exp_scores:
            return {"symbol": symbol, "error": "Could not score expirations"}

        best_exp = max(exp_scores, key=exp_scores.get)
        best_contracts = await fetch_and_score_options(
            symbol, signal_bullish=signal_bullish, expirations=[best_exp]
        )

        return {
            "symbol":          symbol,
            "best_expiration": best_exp,
            "best_dte":        _dte(best_exp),
            "score":           round(exp_scores[best_exp], 1),
            "reason":          _expiration_reason(_dte(best_exp)),
            "top_call":        next((c for c in best_contracts if c["type"] == "call"), None),
            "top_put":         next((c for c in best_contracts if c["type"] == "put"), None),
            "all_expirations": [
                {"expiration": e, "dte": _dte(e), "score": round(s, 1)}
                for e, s in sorted(exp_scores.items(), key=lambda x: x[1], reverse=True)
            ],
        }
    except Exception as exc:
        logger.warning("get_best_expiration failed for {}: {}", symbol, exc)
        return {"symbol": symbol, "error": str(exc)}


def _expiration_reason(dte: int) -> str:
    if dte < 7:
        return "High gamma — fast moves only, very risky"
    if dte <= 14:
        return "Short-term play — requires strong momentum signal"
    if dte <= 21:
        return "Weekly expiration — good for directional moves"
    if dte <= 45:
        return "Optimal theta/gamma balance — best risk/reward window"
    if dte <= 60:
        return "Sweet spot — maximum premium with time to be right"
    if dte <= 90:
        return "Longer-dated — larger moves needed, lower time decay risk"
    return "LEAPS territory — long-term conviction plays"
