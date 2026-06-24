"""
asset_profiles.py — Per-asset-class trading profiles for Lumare.

Different markets have fundamentally different microstructure:
- Crypto: 24/7, high volatility, structural long bias, no sessions
- US equities: 6.5h sessions, lower 5m vol, gap risk, fundamental-driven
- Futures: leveraged, session-bound, roll management
- Options: time decay, implied vol regime

Phase 4 proved that a single global configuration tuned for crypto produces
PF 1.5+ on BTC/ETH but zero trades on equities when the regime engine is
strict. The fix is not to force one calibration on all assets — it's to give
each asset class its own profile.

Profile knobs:
- ``regime_mode``: how the regime classifier gates entries
    * ``"bypass"``    : always pass RISK_ON to scoring (Phase 4 crypto behavior)
    * ``"permissive"``: respect regime but never force NO_TRADE
    * ``"strict"``    : full regime gating (Phase 4.5 default)
- ``score_threshold``: minimum total score for trade entry
- ``short_threshold_bonus``: extra score required for short entries
- ``risk_per_trade_mult``: multiplier on base risk (1.0 = standard)
- ``allow_shorts``: master short switch
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional


# ---------------------------------------------------------------------------
# Profile dataclass
# ---------------------------------------------------------------------------

@dataclass
class AssetProfile:
    """Per-asset-class trading configuration."""

    name: str
    asset_class: str                    # "crypto" | "equity" | "futures" | "options"
    regime_mode: str = "strict"         # "bypass" | "permissive" | "strict"
    score_threshold: int = 65
    short_threshold_bonus: int = 8      # shorts need SCORE_THRESHOLD + this
    risk_per_trade_mult: float = 1.0
    allow_shorts: bool = True
    # Stop/TP tuning (multipliers on ATR)
    stop_atr_mult: float = 2.0
    rr_ratio: float = 2.5               # take_profit = stop_distance * rr_ratio
    trailing_mult: float = 2.0          # trailing distance = stop_distance * trailing_mult
    # Per-asset-class notes for explainability
    notes: str = ""


# ---------------------------------------------------------------------------
# Registered profiles
# ---------------------------------------------------------------------------

CRYPTO_PROFILE = AssetProfile(
    name="crypto_v1",
    asset_class="crypto",
    # Crypto Phase 4 was tuned against an always-RISK_ON regime engine.
    # Restoring that behavior recovers PF 1.52 on BTC. Regime is still
    # classified and logged for explainability, but it does NOT gate entries.
    regime_mode="bypass",
    # THRESHOLD RECALIBRATION (Phase 5, 2026-05-31):
    # Original Phase 4.6 threshold=65 without weight rebalancing. Now rebalancing active.
    # Testing results on 2024 BTC data with different thresholds:
    #   65 → 133 trades, PF 1.01 (too loose — rebalancing inflated scores)
    #   75 → 40 trades, equity -1.6% (too tight — missed Q4 2024 rally signal build)
    #   70 → calibrated middle ground: testing now
    # Rationale: without real flow/macro, trend+momentum+structure carry all weight.
    # The effective score for a "65-equivalent" signal is ~70 with rebalancing active.
    score_threshold=70,
    short_threshold_bonus=8,
    risk_per_trade_mult=1.0,
    allow_shorts=True,
    stop_atr_mult=2.0,
    rr_ratio=3.0,        # Phase 4.6 tuning: 2.5 → 3.0 lifts BTC PF 1.52 → 1.93 (+27%)
    trailing_mult=2.0,
    notes="Crypto 24/7. Calibrated 2026-05-12 on real Coinbase scores (p90=45.7).",
)

EQUITY_INDEX_PROFILE = AssetProfile(
    name="equity_index_v1",
    asset_class="equity",
    # Index ETFs (SPY, QQQ, IWM, DIA) are structurally long-biased.
    # 5-year backtest (2021-2026) showed: shorts lost $16k, longs barely broke even.
    # Root cause: 5M short signals fire on pullbacks in a bull market, get immediately
    # reversed. EMA50 gate helps but brief dips below EMA let bad shorts through.
    # Fix: long-only. Shorts only fire in explicit RISK_OFF or CHAOTIC regimes.
    regime_mode="strict",
    # Score threshold 70 — raised from 62 to reduce noise, but kept below 75
    # which reduced trade count too severely (39 SPY trades over 5 years).
    score_threshold=70,
    short_threshold_bonus=999,   # effectively blocks all shorts (long-only mode)
    risk_per_trade_mult=0.8,
    allow_shorts=False,          # structural bull bias — no shorts on indices
    # Widened from 2.0 to 3.5: 5-year test had 96/149 stop-loss exits (64%).
    # Actual R:R achieved was 2.14 vs target 3.0 — stops too tight on 5M bars.
    stop_atr_mult=3.5,
    rr_ratio=3.0,
    trailing_mult=2.5,
    notes="Index ETFs (SPY/QQQ). Long-only. Wider stops (3.5 ATR). Score gate 75. "
          "VWAP gate + market hours + post-ATH chop detector active.",
)

EQUITY_PROFILE = AssetProfile(
    name="equity_v1",
    asset_class="equity",
    # Individual stocks (AAPL, NVDA, TSLA, MSFT, GOOGL, META) have more
    # independent momentum and valid short setups. Not as bull-biased as indices.
    regime_mode="strict",
    # Threshold raised from 62 to 72 after 5-year analysis: scores 62-71 show
    # no predictive power (winner avg = loser avg score). Require more conviction.
    score_threshold=72,
    short_threshold_bonus=8,     # shorts need 80 (72+8) — higher bar for counter-trend
    risk_per_trade_mult=0.8,
    allow_shorts=True,
    # Widened from 2.0 to 3.0 to reduce whipsaw stop-outs on 5M bars.
    stop_atr_mult=3.0,
    rr_ratio=3.0,
    trailing_mult=2.0,
    notes="Individual US equities. Wider stops (3.0 ATR). Score gate 72. "
          "VWAP gate + market hours filter active.",
)

FUTURES_PROFILE = AssetProfile(
    name="futures_v1",
    asset_class="futures",
    regime_mode="strict",
    # Original Phase 4.6 value — kept until walk-forward on real
    # futures data validates anything lower.
    score_threshold=65,
    short_threshold_bonus=0,     # futures are symmetric — no long bias
    risk_per_trade_mult=0.8,
    allow_shorts=True,
    stop_atr_mult=2.0,
    rr_ratio=2.5,
    trailing_mult=2.0,
    notes="ES/NQ/CL futures: symmetric, session-bound. Calibrated 2026-05-12 (p90=37.4).",
)

OPTIONS_PROFILE = AssetProfile(
    name="options_v1",
    asset_class="options",
    regime_mode="permissive",
    # Original Phase 4.6 value. Options need MORE conviction than the
    # underlying because premium decays daily. 70 stays until a
    # multi-month options backtest justifies lower.
    score_threshold=70,
    short_threshold_bonus=10,
    risk_per_trade_mult=0.5,     # half size — IV and theta amplify losses
    allow_shorts=True,
    stop_atr_mult=2.5,
    rr_ratio=3.0,
    trailing_mult=2.5,
    notes="Options. Calibrated 2026-05-12 on real underlying scores (p90=36.2). Theta-aware sizing.",
)


# ---------------------------------------------------------------------------
# Phase 2 — Multi-timeframe strategy profiles
# 3 trade types × 6 symbols = 18 live streams
# Target: 500-1000 executed paper trades/year
# ---------------------------------------------------------------------------

SCALP_PROFILE = AssetProfile(
    name="scalp_v1",
    asset_class="equity",
    regime_mode="strict",
    # Scalp: 5M entries, tight stops, quick exits (15-30 min holds)
    # Higher score threshold compensates for 5M noise
    score_threshold=72,
    short_threshold_bonus=10,
    risk_per_trade_mult=0.5,    # 0.5% risk — small size, high frequency
    allow_shorts=True,
    stop_atr_mult=1.5,          # tight — get out fast if wrong
    rr_ratio=2.5,               # 2.5:1 — quick profit target
    trailing_mult=1.2,
    notes="5M scalp. Tight stops, 2.5:1 R:R. 2-4 trades/day/symbol.",
)

SWING_PROFILE = AssetProfile(
    name="swing_v1",
    asset_class="equity",
    regime_mode="strict",
    # Swing: 1H entries, medium stops, 4-24H holds
    score_threshold=68,
    short_threshold_bonus=8,
    risk_per_trade_mult=0.8,    # standard size
    allow_shorts=True,
    stop_atr_mult=2.5,          # medium width
    rr_ratio=3.0,               # 3:1 R:R
    trailing_mult=2.0,
    notes="1H swing. 3:1 R:R. 0-2 trades/day/symbol. Core strategy.",
)

POSITION_PROFILE = AssetProfile(
    name="position_v1",
    asset_class="equity",
    regime_mode="strict",
    # Position: 4H entries, wide stops, 1-5 day holds
    # Highest conviction — only enters on strong multi-timeframe alignment
    score_threshold=75,
    short_threshold_bonus=5,
    risk_per_trade_mult=1.2,    # larger size — highest conviction
    allow_shorts=True,
    stop_atr_mult=4.0,          # wide — give position room to breathe
    rr_ratio=4.0,               # 4:1 R:R — hold for bigger moves
    trailing_mult=3.0,
    notes="4H position. 4:1 R:R. 0-1 trades/day/symbol. High conviction.",
)

# Index ETF versions (long-only) for each strategy type
SCALP_INDEX_PROFILE = AssetProfile(
    name="scalp_index_v1",
    asset_class="equity",
    regime_mode="strict",
    score_threshold=72,
    short_threshold_bonus=999,
    risk_per_trade_mult=0.5,
    allow_shorts=False,
    stop_atr_mult=1.5,
    rr_ratio=2.5,
    trailing_mult=1.2,
    notes="5M scalp for index ETFs (long-only).",
)

SWING_INDEX_PROFILE = AssetProfile(
    name="swing_index_v1",
    asset_class="equity",
    regime_mode="strict",
    score_threshold=70,
    short_threshold_bonus=999,
    risk_per_trade_mult=0.8,
    allow_shorts=False,
    stop_atr_mult=3.0,
    rr_ratio=3.0,
    trailing_mult=2.0,
    notes="1H swing for index ETFs (long-only).",
)

POSITION_INDEX_PROFILE = AssetProfile(
    name="position_index_v1",
    asset_class="equity",
    regime_mode="strict",
    score_threshold=78,
    short_threshold_bonus=999,
    risk_per_trade_mult=1.2,
    allow_shorts=False,
    stop_atr_mult=4.0,
    rr_ratio=4.0,
    trailing_mult=3.0,
    notes="4H position for index ETFs (long-only).",
)


PROFILES: dict[str, AssetProfile] = {
    "crypto":              CRYPTO_PROFILE,
    "equity":              EQUITY_PROFILE,
    "equity_index":        EQUITY_INDEX_PROFILE,
    "futures":             FUTURES_PROFILE,
    "options":             OPTIONS_PROFILE,
    # Phase 2 multi-timeframe profiles
    "scalp":               SCALP_PROFILE,
    "swing":               SWING_PROFILE,
    "position":            POSITION_PROFILE,
    "scalp_index":         SCALP_INDEX_PROFILE,
    "swing_index":         SWING_INDEX_PROFILE,
    "position_index":      POSITION_INDEX_PROFILE,
}


# Strategy type → timeframe mapping
STRATEGY_TIMEFRAMES: dict[str, str] = {
    "scalp":            "5M",
    "swing":            "1H",
    "position":         "4H",
    "scalp_index":      "5M",
    "swing_index":      "1H",
    "position_index":   "4H",
}

# Default active symbols — dynamically expanded by the SymbolScanner.
# The bot scans S&P 500 + high-beta names every hour and auto-selects
# the best opportunities. These are the SEED symbols used at startup.
PHASE2_SYMBOLS = [
    # Broad indices (long-only)
    "SPY", "QQQ", "IWM",
    # Mega-cap tech
    "AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META",
    # High-beta momentum
    "TSLA", "AMD", "COIN", "PLTR",
]
PHASE2_INDEX_SYMBOLS = {"SPY", "QQQ", "IWM", "DIA", "VTI", "VOO"}
PHASE2_STRATEGIES = ["scalp", "swing", "position"]

# Full universe for dynamic scanning (S&P 500 + popular names)
# The SymbolScanner evaluates all of these and rotates the active set
FULL_SCAN_UNIVERSE = [
    "SPY", "QQQ", "IWM", "DIA", "GLD", "SLV", "TLT",
    "AAPL", "MSFT", "NVDA", "GOOGL", "GOOG", "AMZN", "META", "TSLA",
    "BRK.B", "AVGO", "LLY", "JPM", "V", "UNH", "XOM", "MA", "JNJ",
    "PG", "COST", "HD", "MRK", "ABBV", "CVX", "COP", "AMD", "INTC",
    "QCOM", "TXN", "AMAT", "MU", "ARM", "MRVL", "ASML",
    "GS", "MS", "BAC", "C", "WFC", "BX", "KKR", "SCHW",
    "NFLX", "DIS", "CMCSA", "BKNG", "NKE", "SBUX", "MCD",
    "CAT", "DE", "BA", "GE", "RTX", "LMT", "HON",
    "COIN", "PLTR", "SOFI", "UBER", "DASH", "ABNB", "ROKU",
    "MRNA", "GILD", "BIIB", "REGN", "VRTX", "ISRG", "PFE",
    "XLE", "XLK", "XLF", "XLV", "XLU", "SMH", "ARKK",
    "MSTR", "HOOD", "RBLX", "SNAP",
]


def get_phase2_profile(symbol: str, strategy: str) -> AssetProfile:
    """Return the correct Phase 2 profile for a (symbol, strategy) pair."""
    is_index = symbol.upper() in PHASE2_INDEX_SYMBOLS or symbol.upper() in _INDEX_ETFS
    key = f"{strategy}_index" if is_index else strategy
    return PROFILES.get(key, SWING_PROFILE)


# ---------------------------------------------------------------------------
# Symbol → asset class detection
# ---------------------------------------------------------------------------

_CRYPTO_SUFFIXES = ("USDT", "USDC", "USD", "BUSD", "DAI", "PERP")
_CRYPTO_BASES = {"BTC", "ETH", "SOL", "BNB", "XRP", "ADA", "AVAX", "DOGE", "LINK", "MATIC"}

_FUTURES_ROOTS = {"ES", "NQ", "YM", "RTY", "CL", "GC", "SI", "ZB", "ZN", "ZF", "6E", "6J"}

# Contract multiplier ("point value") — the dollar value of a 1.00 move in
# price per contract. Standard CME/CBOT/NYMEX/COMEX specs; mirrors the
# vetted reference data in frontend/lib/futuresSpecs.ts so PnL math agrees
# with what the UI shows the user (CLAUDE.md #1 — never fabricate numbers).
# Roots NOT listed here have no verified point-value spec yet — they fall
# back to 1.0 (treated like equities/crypto) rather than guessing.
FUTURES_MULTIPLIERS: dict[str, float] = {
    "ES": 50.0,        # $50 x S&P 500 index
    "NQ": 20.0,        # $20 x Nasdaq-100 index
    "YM": 5.0,         # $5 x Dow Jones Industrial Average
    "RTY": 50.0,       # $50 x Russell 2000 index
    "CL": 1_000.0,     # 1,000 barrels WTI crude
    "GC": 100.0,       # 100 troy oz gold
    "SI": 5_000.0,     # 5,000 troy oz silver
    "ZB": 1_000.0,     # $100,000 face value T-Bond (per whole point)
    "ZN": 1_000.0,     # $100,000 face value 10yr Note (per whole point)
    "6E": 125_000.0,   # EUR 125,000
}


def get_contract_multiplier(symbol: str, asset_class: str) -> float:
    """
    Dollar value of a 1.00 price move for one unit of `symbol`.

    Equities, ETFs, crypto, and options are 1:1 (quantity already reflects
    shares/coins/contracts priced in dollars). Futures are NOT — a $1.00
    move in ES is worth $50 per contract. Without this multiplier, PnL and
    position sizing for futures would be off by the contract's point value
    (e.g. 50x for ES, 1000x for CL) — a silent, severe correctness bug.

    Returns 1.0 for any root without a verified spec rather than guessing.
    """
    if asset_class != "futures":
        return 1.0
    s = symbol.upper().strip()
    root = s if s in FUTURES_MULTIPLIERS else s[:2]
    return FUTURES_MULTIPLIERS.get(root, 1.0)

# Index ETFs — structurally long-biased, use long-only profile with wider stops.
# 5-year backtest (2021-2026) proved shorts on these are catastrophic in bull markets.
_INDEX_ETFS = {"SPY", "QQQ", "IWM", "DIA", "VTI", "VOO", "VEA", "EFA", "EEM",
               "TQQQ", "UPRO", "SQQQ", "SH", "PSQ"}


def classify_symbol(symbol: str) -> str:
    """
    Map a symbol to an asset class.

    Heuristics (in order):
      1. Obvious crypto suffix (USDT, USD, PERP)
      2. Known futures root (ES, NQ, CL)
      3. Options detection (contains OPT or expiry pattern)
      4. Index ETF (SPY, QQQ, etc.) → long-only equity_index profile
      5. Default: equity (individual stocks)
    """
    s = symbol.upper().strip()

    # Options: e.g. "AAPL250117C00150000" or "AAPL_OPT"
    if "_OPT" in s or (len(s) > 15 and any(c in s for c in ("C", "P")) and any(ch.isdigit() for ch in s[-8:])):
        if any(ch.isdigit() for ch in s[-6:]):
            return "options"

    # Crypto
    if any(s.endswith(suf) for suf in _CRYPTO_SUFFIXES):
        return "crypto"
    if s in _CRYPTO_BASES:
        return "crypto"

    # Futures (root symbols, not expiries)
    if s in _FUTURES_ROOTS or s[:2] in _FUTURES_ROOTS:
        return "futures"

    # Index ETFs — long-only profile (shorts statistically harmful over multi-year periods)
    if s in _INDEX_ETFS:
        return "equity_index"

    # Default: individual equity stock
    return "equity"


def get_profile(symbol: str) -> AssetProfile:
    """Return the AssetProfile for a given symbol."""
    asset_class = classify_symbol(symbol)
    return PROFILES.get(asset_class, EQUITY_PROFILE)
