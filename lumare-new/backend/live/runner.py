"""
runner.py — Live Trading Loop
Orchestrates the full pipeline: data → regime → signals → scoring → risk → execution.
Supports 'paper' mode (default) and 'live' mode (after validation).
"""

import asyncio
from datetime import datetime, timezone, timedelta
from typing import Optional, Dict, List
from dataclasses import dataclass, field

import pandas as pd
from loguru import logger

from backend.config.settings import SETTINGS, Settings, RegimeState
from backend.data.storage import Storage
from backend.data.aggregator import DataAggregator
from backend.core.regime_engine import RegimeClassifier
from backend.core.trend_engine import TrendEngine
from backend.core.momentum_engine import MomentumEngine
from backend.core.structure_engine import StructureEngine
from backend.core.flow_engine import FlowEngine
from backend.core.macro_engine import MacroEngine
from backend.core.scoring_engine import ScoringEngine
from backend.core.risk_engine import RiskEngine, TradeProposal as RiskTradeProposal, PortfolioState
from backend.core.account_ledger import AccountLedger
from backend.core.portfolio_engine import PortfolioEngine
from backend.core.equity_governor import EquityGovernor
from backend.execution.paper_simulator import PaperSimulator


@dataclass
class TradeProposal:
    symbol: str
    direction: str            # 'LONG' or 'SHORT'
    entry_price: float
    stop_price: float
    tp1_price: float
    tp2_price: float
    score: float
    regime: str
    signals: List[str]
    confidence: float
    risk_pct: float
    position_size: float
    leverage: float


@dataclass
class RunnerState:
    mode: str                 # 'paper' or 'live'
    running: bool = False
    paused: bool = False
    last_cycle: Optional[datetime] = None
    total_cycles: int = 0
    total_trades: int = 0
    current_regime: str = "UNKNOWN"
    daily_pnl: float = 0.0
    kill_switch: bool = False
    errors: List[str] = field(default_factory=list)


class LiveRunner:
    """
    Main trading loop that orchestrates the entire pipeline.

    Every cycle (aligned to 5M candle close):
    1. Fetch latest market data
    2. Classify regime
    3. Score signals for each instrument (long + short)
    4. Generate trade proposals if score >= 70
    5. Risk check proposals
    6. Execute approved trades
    7. Manage open positions (stops, TPs, trailing)
    8. Log everything, store snapshots
    """

    def __init__(
        self,
        mode: str = "paper",
        settings: Settings = None,
        storage: Storage = None,
        aggregator: DataAggregator = None,
        executor=None,
        initial_capital: float = 100_000.0,
    ):
        self.settings = settings or SETTINGS
        self.storage = storage or Storage(self.settings.db_path)

        # Engines
        self.aggregator = aggregator or DataAggregator(self.settings, self.storage)
        self.regime_engine = RegimeClassifier(
            confirmation_bars=self.settings.regime.regime_confirmation_bars,
        )
        self.trend_engine = TrendEngine(self.settings)
        self.momentum_engine = MomentumEngine(self.settings)
        self.structure_engine = StructureEngine(self.settings)
        self.flow_engine = FlowEngine(self.settings)
        self.macro_engine = MacroEngine(self.settings)
        # IMPORTANT: ScoringEngine signature is
        # (trend, momentum, structure, flow, macro, settings=None).
        # Passing settings first silently shifted every engine slot by
        # one — trend_engine became Settings, so .score() raised
        # AttributeError on every single cycle and every score
        # defaulted to the 0 fallback. Use keyword args.
        self.scoring_engine = ScoringEngine(
            trend_engine=self.trend_engine,
            momentum_engine=self.momentum_engine,
            structure_engine=self.structure_engine,
            flow_engine=self.flow_engine,
            macro_engine=self.macro_engine,
            settings=self.settings,
        )
        self.risk_engine = RiskEngine(self.settings, self.storage)
        # PortfolioEngine expects a SettingsProvider (.get(key, default));
        # the platform Settings dataclass doesn't implement that protocol and
        # has no portfolio.* section anyway — None makes _cfg fall through to
        # PortfolioEngine's own DEFAULT_SETTINGS (trailing-stop/breakeven/TP-
        # fraction defaults), which is the only config source that exists for
        # these keys.
        self.portfolio_engine = PortfolioEngine(None, self.storage, self.risk_engine)
        self.equity_governor = EquityGovernor()

        # Executor
        if executor:
            self.executor = executor
        else:
            self.executor = PaperSimulator(self.settings, initial_capital)

        self.state = RunnerState(mode=mode)
        # Persisted, restart-safe equity tracker — shared class with the
        # manual paper-trading API (backend/core/account_ledger.py) so both
        # paths feed RiskEngine.approve_trade from real history, not an
        # in-memory list that resets to a single seed value on every restart.
        self.ledger = AccountLedger(self.storage, account_id="live", starting_balance=initial_capital)

        # Maps PortfolioEngine position_id -> storage trade_id, so that when
        # manage_stops/manage_take_profits trigger a close we can update the
        # original OPEN trade row to CLOSED with realized PnL (rather than
        # losing the link between the two id spaces).
        self._open_position_trades: Dict[str, str] = {}
        # Accumulates PnL across partial TP exits (the trades table has one
        # row per trade_id — a position can close in 2-3 slices via
        # default_tp_fractions, so we sum them and only flip the row to
        # CLOSED with the *total* realized PnL once the position is flat.
        self._partial_realized_pnl: Dict[str, float] = {}

    async def run(self):
        """Main trading loop."""
        self.state.running = True
        logger.info(f"LiveRunner started in {self.state.mode.upper()} mode")

        try:
            while self.state.running:
                if self.state.paused:
                    await asyncio.sleep(5)
                    continue

                if self.state.kill_switch:
                    logger.warning("Kill switch active — skipping cycle")
                    await asyncio.sleep(60)
                    continue

                try:
                    await self._run_cycle()
                except Exception as e:
                    logger.error(f"Cycle error: {e}")
                    self.state.errors.append(f"{datetime.now(timezone.utc)}: {e}")
                    if len(self.state.errors) > 5:
                        logger.critical("Too many consecutive errors — activating kill switch")
                        self.state.kill_switch = True

                # Wait for next cycle (align to 5M candle close)
                await self._wait_for_next_candle()

        except asyncio.CancelledError:
            logger.info("LiveRunner cancelled")
        finally:
            self.state.running = False
            logger.info("LiveRunner stopped")

    async def _run_cycle(self):
        """Execute one complete trading cycle."""
        cycle_start = datetime.now(timezone.utc)
        self.state.total_cycles += 1

        logger.info(f"─── Cycle {self.state.total_cycles} @ {cycle_start.isoformat()} ───")

        for symbol in self.settings.instruments.crypto_pairs:
            try:
                await self._process_symbol(symbol)
            except Exception as e:
                logger.error(f"Error processing {symbol}: {e}")

        # Manage open positions
        try:
            await self._manage_positions()
        except Exception as e:
            logger.error(f"Position management error: {e}")

        # Store portfolio snapshot
        portfolio = self.executor.get_portfolio() if hasattr(self.executor, 'get_portfolio') else {}
        total_value = portfolio.get("total_value", self.ledger.total_equity)
        self.ledger.record_snapshot(
            total_equity=total_value,
            cash=portfolio.get("cash", 0),
            unrealized_pnl=portfolio.get("unrealized_pnl", 0),
            realized_pnl=portfolio.get("realized_pnl", 0),
            open_positions=list(portfolio.get("positions", {}).values()),
        )

        self.state.last_cycle = cycle_start
        self.state.errors.clear()  # Clear errors on successful cycle

        elapsed = (datetime.now(timezone.utc) - cycle_start).total_seconds()
        logger.info(f"Cycle completed in {elapsed:.1f}s | Portfolio: ${total_value:,.2f}")

    async def _process_symbol(self, symbol: str):
        """Full pipeline for a single symbol."""
        # 1. Fetch data
        snapshot = await self.aggregator.fetch_full_snapshot(symbol, "crypto")

        if not snapshot.candles.get("5M") is not None or snapshot.candles.get("5M", pd.DataFrame()).empty:
            logger.warning(f"No 5M data for {symbol}, skipping")
            return

        # Build market data dict for engines. Sub-engines expect
        # "timeframe_data" (keyed dict); other code uses "candles" — emit both.
        market_data = {
            "symbol": symbol,
            "candles": snapshot.candles,
            "timeframe_data": snapshot.candles,
            "last_price": snapshot.last_price or snapshot.candles["5M"]["close"].iloc[-1],
            "funding_rate": snapshot.funding_rate,
            "open_interest": snapshot.open_interest,
            "oi_change_pct": snapshot.oi_change_pct,
            "macro": snapshot.macro or {},
        }

        # 2. Regime classification
        regime_result = self.regime_engine.classify(market_data)
        self.state.current_regime = regime_result.state.value if hasattr(regime_result, 'state') else str(regime_result)

        regime_state = regime_result.state if hasattr(regime_result, 'state') else RegimeState.RISK_ON

        # Log regime — storage requires {timestamp, symbol, new_regime}
        try:
            self.storage.store_regime_change({
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "symbol": symbol,
                "new_regime": regime_state.value,
                "trigger_reason": "scheduled_cycle",
            })
        except Exception as exc:
            logger.debug(f"Regime log skipped: {exc}")

        # 3. CHAOTIC = no trading
        if regime_state == RegimeState.CHAOTIC:
            logger.warning(f"{symbol}: CHAOTIC regime — no trading")
            return

        # 3b. Guardrail — never stack a second position on a symbol that
        # already has one open (CLAUDE.md #3: no path may bypass limits).
        # Position management for existing positions happens elsewhere
        # (manage_stops/manage_take_profits via _manage_positions); this
        # method only originates NEW entries.
        if any(p.symbol == symbol for p in self.portfolio_engine.open_positions):
            logger.debug(f"{symbol}: position already open — skipping new-entry evaluation")
            return

        # 4. Score both directions — use score_best_direction for clean bidirectional logic
        from backend.core.asset_profiles import get_profile as _get_profile
        _profile = _get_profile(symbol)

        best_score_result = self.scoring_engine.score_best_direction(
            market_data, regime_state, _profile
        )

        if best_score_result is None:
            # Log the raw scores for diagnostics even when no trade fires
            for direction in ["long", "short"]:
                try:
                    raw = self.scoring_engine.score(market_data, regime_state, direction)
                    self.storage.store_signal_log({
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                        "symbol": symbol,
                        "timeframe": "5M",
                        "composite_score": float(raw.total_score),
                        "direction": direction.upper(),
                        "regime": regime_state.value,
                        "components": {k: v.raw_score for k, v in raw.component_scores.items()},
                        "action_taken": "EVALUATE",
                    })
                except Exception as exc:
                    logger.debug(f"Signal log skipped: {exc}")
            return

        direction = best_score_result.direction.upper()
        total_score = best_score_result.total_score

        # Log the winning signal
        try:
            self.storage.store_signal_log({
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "symbol": symbol,
                "timeframe": "5M",
                "composite_score": float(total_score),
                "direction": direction,
                "regime": regime_state.value,
                "components": {k: v.raw_score for k, v in best_score_result.component_scores.items()},
                "action_taken": "PROPOSE",
            })
        except Exception as exc:
            logger.debug(f"Signal log skipped: {exc}")

        # 5. Generate trade proposal
        proposal = self._generate_proposal(symbol, direction, market_data, best_score_result, regime_state)
        if not proposal:
            return

        score_result = best_score_result  # keep alias for rest of method

        # 6. Equity governor check
        eq_curve = pd.Series(self.ledger.equity_curve)
        gov_state = self.equity_governor.evaluate(eq_curve)
        if gov_state.size_modifier < 1.0:
            proposal.position_size *= gov_state.size_modifier
            proposal.risk_pct *= gov_state.size_modifier
            logger.info(f"EquityGovernor: size reduced to {gov_state.size_modifier:.0%} ({gov_state.regime})")

        # 7. Risk check
        # NOTE: approve_trade requires the TradeProposal/PortfolioState
        # dataclasses (it accesses .entry_price, .equity_curve, etc.) — passing
        # plain dicts here previously raised AttributeError on every signal,
        # silently caught by _process_symbol's try/except, so no live/paper-algo
        # trade ever cleared the risk gate. Build the real dataclasses instead.
        portfolio_dict = self._get_portfolio_state()
        risk_decision = self.risk_engine.approve_trade(
            RiskTradeProposal(
                symbol=symbol,
                direction=direction.lower(),
                entry_price=proposal.entry_price,
                stop_price=proposal.stop_price,
                conviction_score=total_score,
                regime=regime_state,
                leverage=proposal.leverage,
                asset_class="crypto",
            ),
            self.ledger.to_portfolio_state(list(portfolio_dict.get("positions", {}).values())),
        )

        # risk_decision is a RiskDecision dataclass; support both dict and dataclass
        approved = (
            risk_decision.approved
            if hasattr(risk_decision, "approved")
            else risk_decision.get("approved", False)
        )
        reason = (
            risk_decision.reason
            if hasattr(risk_decision, "reason")
            else risk_decision.get("reason", "unknown")
        )
        if not approved:
            logger.info(f"{symbol} {direction}: Risk REJECTED — {reason}")
            return

        # 8. Execute
        adjusted_size = (
            risk_decision.adjusted_size
            if hasattr(risk_decision, "adjusted_size")
            else risk_decision.get("adjusted_size", proposal.position_size)
        )
        order = self.executor.submit_order(
            symbol=symbol,
            side="BUY" if direction == "LONG" else "SELL",
            price=proposal.entry_price,
            quantity=adjusted_size,
            leverage=proposal.leverage,
        )

        if order.status.value not in ("REJECTED",):
            self.state.total_trades += 1
            try:
                self.storage.store_trade({
                    "trade_id": order.order_id,
                    "symbol": symbol,
                    "side": direction,  # storage requires LONG/SHORT
                    "entry_time": datetime.now(timezone.utc).isoformat(),
                    "entry_price": float(proposal.entry_price),
                    "quantity": float(adjusted_size),
                    "leverage": float(proposal.leverage),
                    "stop_loss": float(proposal.stop_price),
                    "take_profit": float(proposal.tp1_price),
                    "risk_pct": float(proposal.risk_pct),
                    "signal_score": int(total_score),
                    "regime": regime_state.value,
                    "status": "OPEN",
                    "strategy": "composite",
                    "timeframe": "5M",
                })
            except Exception as exc:
                logger.debug(f"Trade store skipped: {exc}")

            # Hand the position to PortfolioEngine so manage_stops/
            # manage_take_profits (called each cycle from _manage_positions)
            # can actually enforce the stop/TP levels we just computed —
            # otherwise they're just numbers stored alongside the trade that
            # nothing ever checks (CLAUDE.md #3: no path may bypass limits).
            try:
                position = self.portfolio_engine.add_position(
                    symbol=symbol,
                    direction=direction.lower(),
                    entry_price=float(proposal.entry_price),
                    position_size=float(adjusted_size),
                    stop_price=float(proposal.stop_price),
                    take_profit_prices=[float(proposal.tp1_price), float(proposal.tp2_price)],
                    conviction_score=float(total_score),
                    regime=regime_state.value,
                    asset_class="crypto",
                )
                self._open_position_trades[position.position_id] = order.order_id
            except Exception as exc:
                logger.warning(f"Failed to register position with PortfolioEngine: {exc}")

            logger.info(
                f"TRADE: {direction} {adjusted_size:.4f} {symbol} @ {proposal.entry_price:.2f} "
                f"(score={total_score:.0f}, regime={regime_state.value})"
                )

    def _generate_proposal(self, symbol: str, direction: str,
                           market_data: Dict, score_result: Dict,
                           regime: RegimeState) -> Optional[TradeProposal]:
        """Generate a trade proposal with entry, stop, and TP levels."""
        candles_5m = market_data["candles"].get("5M")
        if candles_5m is None or candles_5m.empty:
            return None

        last = candles_5m.iloc[-1]
        price = float(last["close"])

        # ATR for stop placement
        if len(candles_5m) >= 14:
            highs = candles_5m["high"].astype(float).values
            lows = candles_5m["low"].astype(float).values
            closes = candles_5m["close"].astype(float).values
            tr = []
            for i in range(1, len(candles_5m)):
                tr.append(max(highs[i] - lows[i], abs(highs[i] - closes[i-1]), abs(lows[i] - closes[i-1])))
            atr = float(pd.Series(tr[-14:]).mean())
        else:
            atr = price * 0.01  # Fallback 1%

        # Stop placement: structure-based + ATR buffer
        if direction == "LONG":
            stop = price - 1.5 * atr
            tp1 = price + 1.0 * atr
            tp2 = price + 2.0 * atr
        else:
            stop = price + 1.5 * atr
            tp1 = price - 1.0 * atr
            tp2 = price - 2.0 * atr

        # Position sizing
        total_score = score_result.get("total_score", 70)
        if total_score >= self.settings.trade.elevated_score:
            risk_pct = self.settings.trade.elevated_risk_pct
        else:
            risk_pct = self.settings.trade.standard_risk_pct

        portfolio_value = self.ledger.total_equity
        risk_amount = portfolio_value * risk_pct
        stop_distance = abs(price - stop)

        if stop_distance <= 0:
            return None

        position_size = risk_amount / stop_distance

        # Leverage calculation
        stop_pct = stop_distance / price
        lev_config = self.settings.leverage
        if stop_pct < lev_config.tight_stop_threshold:
            leverage = min(lev_config.tight_stop_max_leverage, lev_config.absolute_max_leverage)
        elif stop_pct < lev_config.medium_stop_threshold:
            leverage = min(lev_config.medium_stop_max_leverage, lev_config.absolute_max_leverage)
        else:
            leverage = min(lev_config.wide_stop_max_leverage, lev_config.absolute_max_leverage)

        return TradeProposal(
            symbol=symbol,
            direction=direction,
            entry_price=round(price, 8),
            stop_price=round(stop, 8),
            tp1_price=round(tp1, 8),
            tp2_price=round(tp2, 8),
            score=total_score,
            regime=regime.value,
            signals=score_result.get("signals_active", []),
            confidence=score_result.get("confidence", 0.5),
            risk_pct=risk_pct,
            position_size=round(position_size, 8),
            leverage=leverage,
        )

    async def _manage_positions(self):
        """
        Enforce stop-loss / take-profit / trailing-stop / breakeven on every
        PortfolioEngine-tracked position using live prices.

        PortfolioEngine.manage_stops/manage_take_profits already implement the
        correct trigger-detection, breakeven, trailing-stop, and partial-exit
        logic (see core/portfolio_engine.py) — they were instantiated here but
        never fed live data or invoked, so stop/TP prices were computed and
        stored with every trade but nothing ever enforced them. This wires
        them in: detect the trigger, submit the real closing order through the
        executor (so cash/positions actually update), and flip the stored
        trade row from OPEN to CLOSED with realized PnL.
        """
        open_positions = self.portfolio_engine.open_positions
        if not open_positions:
            return

        prices = getattr(self.executor, "_prices", {})
        market_data = {pos.symbol: prices[pos.symbol] for pos in open_positions
                       if prices.get(pos.symbol, 0) > 0}
        if not market_data:
            return

        events = self.portfolio_engine.manage_stops(market_data)
        events += self.portfolio_engine.manage_take_profits(market_data)

        for event in events:
            if event.get("type") not in ("stop_hit", "take_profit_hit"):
                continue  # stop_moved_breakeven / trailing_stop_updated carry no position to close

            symbol = event["symbol"]
            close_size = event["close_size"]
            exit_price = event["exit_price"]
            close_side = "SELL" if event["direction"] == "long" else "BUY"

            try:
                self.executor.submit_order(
                    symbol=symbol, side=close_side, price=exit_price,
                    quantity=close_size, leverage=1.0,
                )
            except Exception as exc:
                logger.warning(f"Failed to submit closing order for {symbol}: {exc}")
                continue

            position_id = event["position_id"]
            trade_id = self._open_position_trades.get(position_id)
            if trade_id:
                if event.get("remaining_size", 0) > 0:
                    # Partial exit (TP1/TP2 slice) — position is still open;
                    # accumulate PnL and leave the trade row OPEN.
                    self._partial_realized_pnl[trade_id] = (
                        self._partial_realized_pnl.get(trade_id, 0.0) + event["pnl"]
                    )
                else:
                    total_pnl = self._partial_realized_pnl.pop(trade_id, 0.0) + event["pnl"]
                    self._close_trade_record(trade_id, exit_price, total_pnl, event["reason"])
                    self._open_position_trades.pop(position_id, None)

            logger.info(
                f"{event['type'].upper()}: closed {close_size:.4f} {symbol} @ {exit_price:.4f} "
                f"({event['reason']}) PnL={event['pnl']:.2f}"
            )

    def _close_trade_record(self, trade_id: str, exit_price: float, pnl: float, reason: str):
        """
        Flip a stored OPEN trade row to CLOSED with realized PnL.

        store_trade is INSERT OR REPLACE keyed on trade_id — re-storing with
        only the close fields would null out entry_price/quantity/etc., so the
        existing row is fetched first and merged.
        """
        try:
            existing = next(
                (t for t in self.storage.get_open_trades() if t["trade_id"] == trade_id), None
            )
            if existing is None:
                return
            existing["exit_time"] = datetime.now(timezone.utc).isoformat()
            existing["exit_price"] = float(exit_price)
            existing["pnl"] = float(pnl)
            existing["status"] = "CLOSED"
            note = f"closed: {reason}"
            existing["notes"] = f"{existing['notes']}; {note}" if existing.get("notes") else note
            self.storage.store_trade(existing)
        except Exception as exc:
            logger.debug(f"Trade close-record update skipped: {exc}")

    def _get_portfolio_state(self) -> Dict:
        """Get current portfolio state for risk checks."""
        if hasattr(self.executor, 'get_portfolio'):
            return self.executor.get_portfolio()
        return {"total_value": self.ledger.total_equity, "positions": {}, "num_positions": 0}

    async def _wait_for_next_candle(self):
        """Wait until the next 5M candle close."""
        now = datetime.now(timezone.utc)
        minutes = now.minute
        next_5m = 5 - (minutes % 5)
        if next_5m == 0:
            next_5m = 5
        wait_seconds = next_5m * 60 - now.second
        wait_seconds = max(wait_seconds, 10)  # Minimum 10s wait
        logger.debug(f"Next cycle in {wait_seconds}s")
        await asyncio.sleep(wait_seconds)

    def stop(self):
        """Graceful shutdown."""
        self.state.running = False
        logger.info("LiveRunner stop requested")

    def pause(self):
        """Pause trading but keep monitoring."""
        self.state.paused = True
        logger.info("LiveRunner PAUSED")

    def resume(self):
        """Resume trading."""
        self.state.paused = False
        logger.info("LiveRunner RESUMED")

    def get_status(self) -> Dict:
        """Get runner status."""
        return {
            "mode": self.state.mode,
            "running": self.state.running,
            "paused": self.state.paused,
            "kill_switch": self.state.kill_switch,
            "total_cycles": self.state.total_cycles,
            "total_trades": self.state.total_trades,
            "current_regime": self.state.current_regime,
            "last_cycle": self.state.last_cycle.isoformat() if self.state.last_cycle else None,
            "portfolio_value": self.ledger.total_equity,
            "errors": self.state.errors[-5:],
            # Phase 2 stream data
            "stream_count": len(getattr(self, "_stream_states", {})),
            "streams": getattr(self, "_stream_states", {}),
            "any_mock_data": False,
        }


# ---------------------------------------------------------------------------
# Phase 2 — MultiStreamRunner
# 3 trade types (scalp/swing/position) × 6 symbols = 18 concurrent streams
# ---------------------------------------------------------------------------

@dataclass
class StreamState:
    """Per-stream state for one (symbol, strategy) combination."""
    symbol: str
    strategy: str       # scalp | swing | position
    timeframe: str      # 5M | 1H | 4H
    enabled: bool = True
    last_eval: Optional[datetime] = None
    last_regime: str = "UNKNOWN"
    last_score: float = 0.0
    trades_today: int = 0
    consecutive_losses: int = 0
    pnl_today: float = 0.0


class MultiStreamRunner(LiveRunner):
    """
    Phase 2 quant engine: 18 independent trade streams running concurrently.

    Stream layout (6 symbols × 3 strategies):
    ┌─────────┬────────┬────────────┬────────────────────────────────────────┐
    │ Symbol  │ Scalp  │   Swing    │   Position                             │
    │         │  5M    │    1H      │    4H                                  │
    ├─────────┼────────┼────────────┼────────────────────────────────────────┤
    │ SPY     │ long   │ long       │ long-only (index)                      │
    │ QQQ     │ long   │ long       │ long-only (index)                      │
    │ AAPL    │ L/S    │ L/S        │ L/S                                    │
    │ NVDA    │ L/S    │ L/S        │ L/S                                    │
    │ TSLA    │ L/S    │ L/S        │ L/S                                    │
    │ MSFT    │ L/S    │ L/S        │ L/S                                    │
    └─────────┴────────┴────────────┴────────────────────────────────────────┘

    Eval cadence:
    - Scalp: every 5M candle close (up to 78×/day during market hours)
    - Swing: every 1H candle close (6-7×/day)
    - Position: every 4H candle close (1-2×/day)

    Portfolio heat cap: 6% total across all streams.
    Max concurrent positions: 8 (prevents over-exposure).
    """

    # Candle intervals per strategy in minutes
    _STRATEGY_INTERVAL: dict[str, int] = {
        "scalp":    5,
        "swing":    60,
        "position": 240,
    }

    # Max trades per day per (symbol, strategy) — avoids overtrading
    _MAX_DAILY_TRADES: dict[str, int] = {
        "scalp":    4,
        "swing":    2,
        "position": 1,
    }

    # How often to re-run the full symbol scan (minutes)
    _SCAN_INTERVAL_MINUTES = 30

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)

        from backend.core.asset_profiles import (
            PHASE2_SYMBOLS, PHASE2_STRATEGIES, STRATEGY_TIMEFRAMES,
        )
        from backend.live.symbol_scanner import SymbolScanner
        from backend.live.daily_learner import DailyLearner

        # Dynamic symbol scanner — rotates active symbols based on market opportunities
        self._scanner = SymbolScanner(self)
        self._active_symbols: list[str] = list(PHASE2_SYMBOLS)  # seed, overwritten by scanner
        self._last_scan_time: datetime | None = None

        # End-of-day learning loop
        self._learner = DailyLearner(self.storage)
        self._last_learn_date: date | None = None

        # Direction lock: prevents scalp + swing from opposing each other on same symbol
        # Format: {symbol: "long" | "short" | None}
        self._symbol_direction_lock: dict[str, str | None] = {}

        # Build initial stream states from seed symbols
        self._stream_states: dict[str, StreamState] = {}
        for sym in PHASE2_SYMBOLS:
            for strat in PHASE2_STRATEGIES:
                key = f"{sym}:{strat}"
                tf = STRATEGY_TIMEFRAMES[strat]
                self._stream_states[key] = StreamState(
                    symbol=sym, strategy=strat, timeframe=tf,
                )

        # Track last candle close time per (symbol, timeframe)
        self._last_candle_close: dict[str, datetime] = {}

        logger.info(
            "MultiStreamRunner initialised: {} streams | SymbolScanner + DailyLearner active",
            len(self._stream_states),
        )

    async def run(self):
        """Main loop — evaluate streams on their respective cadences."""
        self.state.running = True
        logger.info("MultiStreamRunner started in {} mode — {} active streams",
                    self.state.mode.upper(), len(self._stream_states))

        try:
            while self.state.running:
                if self.state.paused or self.state.kill_switch:
                    await asyncio.sleep(10)
                    continue

                try:
                    await self._run_multi_cycle()
                except Exception as exc:
                    logger.error("Multi-cycle error: {}", exc)
                    self.state.errors.append(
                        f"{datetime.now(timezone.utc).isoformat()}: {exc}"
                    )
                    if len(self.state.errors) > 5:
                        self.state.kill_switch = True

                # Wait for next 5M close (smallest cadence)
                await self._wait_for_next_candle()

        except asyncio.CancelledError:
            logger.info("MultiStreamRunner cancelled")
        finally:
            self.state.running = False

    async def _run_multi_cycle(self):
        """Evaluate all streams that are due for a new candle."""
        now = datetime.now(timezone.utc)
        self.state.total_cycles += 1

        # Only trade during US market hours (9:45 AM – 3:45 PM ET)
        et_hour = (now.hour - 4) % 24  # rough UTC→ET
        et_minute = now.minute
        et_time = et_hour * 60 + et_minute
        market_open  = 9 * 60 + 45   # 9:45 AM ET
        market_close = 15 * 60 + 45  # 3:45 PM ET
        in_market_hours = market_open <= et_time <= market_close and now.weekday() < 5

        if not in_market_hours:
            # Outside market hours — run daily learning if today not done
            await self._maybe_run_daily_learning(now)
            return

        # ── Dynamic symbol scan every 30 minutes ──────────────────────────
        # Replaces hardcoded symbols with the best opportunities in the market
        should_scan = (
            self._last_scan_time is None or
            (now - self._last_scan_time).total_seconds() >= self._SCAN_INTERVAL_MINUTES * 60
        )
        if should_scan:
            try:
                rankings = await self._scanner.scan()
                new_symbols = [r.symbol for r in rankings]
                if new_symbols:
                    await self._update_active_symbols(new_symbols, now)
                    self._last_scan_time = now
                    logger.info("Scanner rotation: active symbols → {}", new_symbols[:8])
            except Exception as scan_exc:
                logger.warning("Symbol scan failed, keeping current set: {}", scan_exc)

        # Determine which streams need evaluation this cycle
        due_streams = self._get_due_streams(now)
        if not due_streams:
            return

        logger.info("Cycle {} — {} streams due for evaluation", self.state.total_cycles, len(due_streams))

        # Fetch market data for all unique symbols that need it
        unique_symbols = {s.symbol for s in due_streams}
        market_data_cache: dict[str, dict] = {}

        for sym in unique_symbols:
            try:
                data = await self._fetch_equity_data(sym)
                if data:
                    market_data_cache[sym] = data
            except Exception as exc:
                logger.warning("Data fetch failed for {}: {}", sym, exc)

        # Evaluate each due stream concurrently
        tasks = [
            self._evaluate_stream(stream, market_data_cache.get(stream.symbol))
            for stream in due_streams
        ]
        await asyncio.gather(*tasks, return_exceptions=True)

        # Update portfolio snapshot
        portfolio = self.executor.get_portfolio() if hasattr(self.executor, "get_portfolio") else {}
        total_value = portfolio.get("total_value", self.ledger.total_equity)
        self.ledger.record_snapshot(
            total_equity=total_value,
            cash=portfolio.get("cash", 0),
            unrealized_pnl=portfolio.get("unrealized_pnl", 0),
            realized_pnl=portfolio.get("realized_pnl", 0),
            open_positions=list(portfolio.get("positions", {}).values()),
        )

        self.state.last_cycle = now

    async def _update_active_symbols(self, new_symbols: list[str], now: datetime) -> None:
        """
        Rotate the active symbol set based on scanner rankings.
        - Add new high-conviction symbols
        - Remove symbols that dropped out of top N
        - Preserve open positions regardless of ranking
        """
        from backend.core.asset_profiles import PHASE2_STRATEGIES, STRATEGY_TIMEFRAMES

        # Keep symbols with open positions regardless of scanner output
        open_syms: set[str] = set()
        try:
            portfolio = self.executor.get_portfolio() if hasattr(self.executor, "get_portfolio") else {}
            for pos in portfolio.get("positions", []):
                open_syms.add(pos.get("symbol", "").upper())
        except Exception:
            pass

        # New active set = scanner top N + any with open positions
        target_syms = set(new_symbols[:self.scanner.TOP_N_ACTIVE]) | open_syms

        # Disable ALL current streams first (clean slate on each rotation)
        for stream in self._stream_states.values():
            if stream.symbol not in open_syms:
                stream.enabled = False

        # Re-enable or add the target symbols
        added = 0
        for sym in target_syms:
            for strat in PHASE2_STRATEGIES:
                key = f"{sym}:{strat}"
                if key not in self._stream_states:
                    tf = STRATEGY_TIMEFRAMES[strat]
                    self._stream_states[key] = StreamState(
                        symbol=sym, strategy=strat, timeframe=tf,
                    )
                    added += 1
                else:
                    # Re-enable if it was disabled
                    self._stream_states[key].enabled = True

        removed = sum(1 for s in self._stream_states.values() if not s.enabled)

        if added or removed:
            active = sum(1 for s in self._stream_states.values() if s.enabled)
            logger.info(
                "Symbol rotation: +{} added / {} disabled / {} active streams",
                added, removed, active
            )

        # Clear direction locks for symbols no longer active
        for sym in list(self._symbol_direction_lock.keys()):
            if sym not in target_syms:
                del self._symbol_direction_lock[sym]

    @property
    def scanner(self):
        return self._scanner

    async def _maybe_run_daily_learning(self, now: datetime) -> None:
        """Run the end-of-day learning loop once per day after 4:30 PM ET."""
        et_hour = (now.hour - 4) % 24
        et_minute = now.minute
        et_time = et_hour * 60 + et_minute
        after_close = et_time >= (16 * 60 + 30)  # 4:30 PM ET

        today = now.date()
        if after_close and self._last_learn_date != today:
            try:
                summary = self._learner.run_end_of_day(today)
                self._last_learn_date = today

                # Apply learned weights to the scoring engine
                weights = self._learner.get_current_weights()
                if hasattr(self.scoring_engine, "apply_learned_weights"):
                    self.scoring_engine.apply_learned_weights(weights)

                logger.info(
                    "Daily learning complete: WR={:.0%} | Insights: {}",
                    summary.get("win_rate", 0),
                    summary.get("insights", []),
                )
            except Exception as exc:
                logger.warning("Daily learning failed: {}", exc)

    def _get_due_streams(self, now: datetime) -> list:
        """Return streams whose candle interval has elapsed."""
        due = []
        for key, stream in self._stream_states.items():
            if not stream.enabled:
                continue
            interval_min = self._STRATEGY_INTERVAL[stream.strategy]
            if stream.last_eval is None:
                due.append(stream)
                continue
            elapsed = (now - stream.last_eval).total_seconds() / 60
            if elapsed >= interval_min:
                due.append(stream)
        return due

    async def _fetch_equity_data(self, symbol: str) -> dict:
        """Fetch multi-timeframe data for an equity symbol."""
        import yfinance as yf

        result = {}
        tf_map = {"5M": ("5m", "5d"), "15M": ("15m", "60d"), "1H": ("1h", "60d"), "4H": ("1h", "60d"), "1D": ("1d", "1y")}

        for tf, (yf_interval, period) in tf_map.items():
            try:
                ticker = yf.Ticker(symbol)
                raw = await asyncio.get_event_loop().run_in_executor(
                    None,
                    lambda t=ticker, i=yf_interval, p=period:
                    t.history(period=p, interval=i, auto_adjust=True, prepost=False)
                )
                if raw is not None and not raw.empty:
                    raw = raw.reset_index()
                    raw.columns = [c.lower() for c in raw.columns]
                    ts_col = "datetime" if "datetime" in raw.columns else "date"
                    df = pd.DataFrame({
                        "timestamp": pd.to_datetime(raw[ts_col], utc=True),
                        "open":   raw["open"].astype(float),
                        "high":   raw["high"].astype(float),
                        "low":    raw["low"].astype(float),
                        "close":  raw["close"].astype(float),
                        "volume": raw["volume"].astype(float),
                    }).dropna()
                    result[tf] = df
            except Exception as exc:
                logger.debug("TF {} fetch failed for {}: {}", tf, symbol, exc)

        if "4H" not in result and "1H" in result:
            # Resample 1H → 4H
            df_1h = result["1H"].set_index("timestamp")
            df_4h = df_1h.resample("4H").agg({
                "open": "first", "high": "max", "low": "min",
                "close": "last", "volume": "sum",
            }).dropna().reset_index()
            if not df_4h.empty:
                result["4H"] = df_4h

        return result

    async def _evaluate_stream(self, stream: StreamState, market_data: dict):
        """Evaluate one (symbol, strategy) stream and potentially place a trade."""
        from backend.core.asset_profiles import get_phase2_profile, STRATEGY_TIMEFRAMES
        from backend.core.regime_engine import RegimeState

        stream.last_eval = datetime.now(timezone.utc)

        if not market_data:
            return

        tf = STRATEGY_TIMEFRAMES[stream.strategy]
        candles = market_data.get(tf)
        if candles is None or len(candles) < 50:
            return

        # Daily trade limit
        if stream.trades_today >= self._MAX_DAILY_TRADES[stream.strategy]:
            return

        # Get profile for this (symbol, strategy)
        profile = get_phase2_profile(stream.symbol, stream.strategy)

        # Build market_data dict for scoring engine
        scoring_data = {
            "symbol": stream.symbol,
            "candles": market_data,
            "timeframe_data": market_data,
            "last_price": float(candles["close"].iloc[-1]),
            "macro": {},
        }

        # Regime classification
        try:
            regime_result = self.regime_engine.classify(scoring_data)
            regime_state = regime_result.state if hasattr(regime_result, "state") else RegimeState.RISK_ON
        except Exception:
            regime_state = RegimeState.RISK_ON

        stream.last_regime = regime_state.value

        # No trading in CHAOTIC
        if regime_state in (RegimeState.CHAOTIC,):
            return

        # Raise score threshold during RISK_OFF — only very high conviction shorts allowed
        effective_threshold = profile.score_threshold
        if regime_state == RegimeState.RISK_OFF:
            effective_threshold = max(profile.score_threshold, 75.0)

        # Score both directions
        try:
            best = self.scoring_engine.score_best_direction(scoring_data, regime_state, profile)
        except Exception as exc:
            logger.debug("Score failed {}/{}: {}", stream.symbol, stream.strategy, exc)
            return

        if best is None:
            return

        stream.last_score = float(best.total_score)

        # Check threshold — raised during RISK_OFF
        if best.total_score < effective_threshold:
            return

        # ── Direction Lock ────────────────────────────────────────────────────
        # Prevents scalp and swing from opening opposite positions on the same
        # symbol simultaneously. That's not a strategy — it's an accidental hedge.
        proposed_dir = best.direction.upper()
        locked_dir   = self._symbol_direction_lock.get(stream.symbol)

        if locked_dir and locked_dir != proposed_dir:
            logger.debug(
                "Direction lock blocked {}/{}: proposed={} locked={}",
                stream.symbol, stream.strategy, proposed_dir, locked_dir
            )
            return  # Don't create the opposing trade

        # Set direction lock for this symbol (all strategies must agree)
        self._symbol_direction_lock[stream.symbol] = proposed_dir

        # Portfolio heat check — max 8 concurrent positions
        portfolio = self._get_portfolio_state()
        num_open = portfolio.get("num_positions", 0)
        if num_open >= 8:
            logger.info("Max concurrent positions (8) reached — skipping {}/{}", stream.symbol, stream.strategy)
            return

        # Generate proposal using profile
        price = float(candles["close"].iloc[-1])
        highs = candles["high"].astype(float)
        lows  = candles["low"].astype(float)
        closes = candles["close"].astype(float)
        tr_vals = []
        for i in range(1, min(15, len(candles))):
            tr_vals.append(max(
                highs.iloc[i] - lows.iloc[i],
                abs(highs.iloc[i] - closes.iloc[i-1]),
                abs(lows.iloc[i]  - closes.iloc[i-1]),
            ))
        atr = float(pd.Series(tr_vals).mean()) if tr_vals else price * 0.005

        direction = best.direction.upper()
        stop_dist = atr * profile.stop_atr_mult
        tp_dist   = stop_dist * profile.rr_ratio

        if direction == "LONG":
            stop_price = price - stop_dist
            tp_price   = price + tp_dist
        else:
            stop_price = price + stop_dist
            tp_price   = price - tp_dist

        portfolio_value = self.ledger.total_equity
        risk_amount = portfolio_value * 0.01 * profile.risk_per_trade_mult
        position_size = risk_amount / stop_dist if stop_dist > 0 else 0
        if position_size <= 0:
            return

        # Risk engine approval — see _process_symbol for why this must be
        # the real TradeProposal/PortfolioState dataclasses, not plain dicts.
        risk_decision = self.risk_engine.approve_trade(
            RiskTradeProposal(
                symbol=stream.symbol,
                direction=direction.lower(),
                entry_price=price,
                stop_price=stop_price,
                conviction_score=float(best.total_score),
                regime=regime_state,
                leverage=1.0,
                asset_class="crypto",
            ),
            self.ledger.to_portfolio_state(list(portfolio.get("positions", {}).values())),
        )

        approved = (
            risk_decision.approved if hasattr(risk_decision, "approved")
            else risk_decision.get("approved", False)
        )
        if not approved:
            return

        # Execute
        adjusted_size = (
            risk_decision.adjusted_size if hasattr(risk_decision, "adjusted_size")
            else risk_decision.get("adjusted_size", position_size)
        )

        order = self.executor.submit_order(
            symbol=stream.symbol,
            side="BUY" if direction == "LONG" else "SELL",
            price=price,
            quantity=adjusted_size,
            leverage=1.0,
        )

        if hasattr(order, "status") and str(order.status.value) not in ("REJECTED",):
            self.state.total_trades += 1
            stream.trades_today += 1
            try:
                self.storage.store_trade({
                    "trade_id": order.order_id,
                    "symbol": stream.symbol,
                    "side": direction,
                    "entry_time": datetime.now(timezone.utc).isoformat(),
                    "entry_price": float(price),
                    "quantity": float(adjusted_size),
                    "leverage": 1.0,
                    "stop_loss": float(stop_price),
                    "take_profit": float(tp_price),
                    "risk_pct": float(0.01 * profile.risk_per_trade_mult),
                    "signal_score": int(best.total_score),
                    "regime": regime_state.value,
                    "status": "OPEN",
                    "strategy": stream.strategy,
                    "timeframe": tf,
                    # Store component scores for daily learning loop
                    "metadata": {
                        "component_scores": {
                            k: {"raw_score": cs.raw_score, "weight": cs.weight}
                            for k, cs in (best.component_scores or {}).items()
                        },
                        "scanner_rank": next(
                            (i for i, r in enumerate(self._scanner.last_rankings)
                             if r.symbol == stream.symbol), None
                        ),
                    },
                })
            except Exception as exc:
                logger.debug("Trade store skipped: {}", exc)

            logger.info(
                "TRADE [{}/{}]: {} {} {} @ {:.2f} | score={:.0f} | stop={:.2f} | tp={:.2f}",
                stream.symbol, stream.strategy, direction, adjusted_size,
                stream.symbol, price, best.total_score, stop_price, tp_price,
            )

    def get_status(self) -> Dict:
        """Extended status with per-stream detail, scanner state, learned weights."""
        base = super().get_status()
        # Add scanner + learner info
        base["scanner"] = {
            "last_scan": self._last_scan_time.isoformat() if self._last_scan_time else None,
            "active_symbols": [r.symbol for r in self._scanner.last_rankings[:8]],
            "top_opportunity": (
                {
                    "symbol": self._scanner.last_rankings[0].symbol,
                    "score": self._scanner.last_rankings[0].score,
                    "direction": self._scanner.last_rankings[0].direction,
                    "conviction": self._scanner.last_rankings[0].conviction,
                }
                if self._scanner.last_rankings else None
            ),
        }
        base["learned_weights"] = self._learner.get_current_weights()
        base["direction_locks"] = {k: v for k, v in self._symbol_direction_lock.items() if v}
        stream_summary = []
        for key, s in self._stream_states.items():
            stream_summary.append({
                "key": key,
                "symbol": s.symbol,
                "strategy": s.strategy,
                "timeframe": s.timeframe,
                "enabled": s.enabled,
                "last_score": round(s.last_score, 1),
                "last_regime": s.last_regime,
                "trades_today": s.trades_today,
                "last_eval": s.last_eval.isoformat() if s.last_eval else None,
            })
        base["streams"] = stream_summary
        base["stream_count"] = len(stream_summary)
        return base

    def reset_daily_counters(self):
        """Call at market open each day to reset per-stream trade counts."""
        for stream in self._stream_states.values():
            stream.trades_today = 0
            stream.pnl_today = 0.0
            stream.consecutive_losses = 0
        logger.info("Daily counters reset for all {} streams", len(self._stream_states))
