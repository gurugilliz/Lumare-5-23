"""
discord_bot.py — Optional Discord bot that watches a channel for trade
annotations from your crew. When two or more distinct members post about
the SAME ticker within a time window, it fires a signal.fired notification.

Run standalone (NOT part of the FastAPI server):
    pip install "discord.py>=2.3"
    export DISCORD_BOT_TOKEN=...        # bot token from discord.com/developers
    export DISCORD_WATCHED_CHANNEL=...  # channel ID (enable developer mode → right-click channel → Copy ID)
    python -m backend.notifications.discord_bot

The bot joins your server (you must invite it first via the OAuth URL in
the developer portal with the "Read Messages" + "Send Messages" scopes),
listens to messages in the watched channel, and detects ticker mentions.

Recognized patterns (case-insensitive):
    $NVDA long
    /lumare trade AAPL short
    buying TSLA
    NVDA 200 calls

When 2+ DIFFERENT users mention the same ticker within DEDUPE_WINDOW
seconds, the bot posts a consensus message and fires a SIGNAL_FIRED event
through the notification engine (which will go to Discord again + SMS etc
per your subscriptions in config/notifications.json).

Config (env):
    DISCORD_BOT_TOKEN          required
    DISCORD_WATCHED_CHANNEL    required, channel ID
    DISCORD_CONSENSUS_COUNT    default 2 (how many distinct users = signal)
    DISCORD_CONSENSUS_WINDOW   default 3600 (seconds)
"""
from __future__ import annotations

import asyncio
import logging
import os
import re
import sys
import time
from collections import defaultdict
from pathlib import Path

# Allow running from repo root
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

logger = logging.getLogger("discord_bot")
logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")


# ---------------------------------------------------------------------------
# Ticker extraction
# ---------------------------------------------------------------------------

# $TICKER, plain TICKER in command-shaped messages, etc. Tightened to avoid
# matching every 1-5-letter word; requires either $ prefix or a trade verb
# nearby.
_TICKER_PATTERN = re.compile(
    r"(?:\$([A-Z]{1,6}(?:-USD)?)\b)"                                  # $NVDA or $BTC-USD
    r"|(?:/lumare\s+(?:trade|long|short|buy|sell)\s+([A-Z]{1,6}))"     # /lumare trade NVDA
    r"|(?:\b(?:long|short|buying|buy|sell|selling|watch)\s+([A-Z]{2,6})\b)",  # buying NVDA
    re.IGNORECASE,
)


def extract_tickers(text: str) -> list[str]:
    """Return uppercase tickers found in `text`."""
    found: list[str] = []
    for m in _TICKER_PATTERN.finditer(text):
        for group in m.groups():
            if group:
                found.append(group.upper())
                break
    # De-dupe preserving order
    seen: set[str] = set()
    out: list[str] = []
    for t in found:
        if t not in seen:
            seen.add(t)
            out.append(t)
    return out


# ---------------------------------------------------------------------------
# Consensus tracker
# ---------------------------------------------------------------------------

class ConsensusTracker:
    """Tracks {ticker: {user_id: last_mention_timestamp}} with TTL."""

    def __init__(self, window_seconds: int = 3600, min_users: int = 2):
        self.window = window_seconds
        self.min_users = min_users
        self._mentions: dict[str, dict[int, float]] = defaultdict(dict)
        self._fired: dict[str, float] = {}   # cooldown after consensus fires

    def record(self, ticker: str, user_id: int, message_text: str) -> tuple[bool, list[int]]:
        """
        Record a mention. Returns (fired, users_in_consensus).
        `fired` is True only when THIS mention brings the ticker across the
        min_users threshold within the window.
        """
        now = time.time()
        # Prune stale users
        fresh = {uid: t for uid, t in self._mentions[ticker].items() if now - t <= self.window}
        fresh[user_id] = now
        self._mentions[ticker] = fresh

        users = list(fresh.keys())
        if len(users) < self.min_users:
            return False, users

        # Don't re-fire within the window
        last = self._fired.get(ticker, 0)
        if now - last < self.window:
            return False, users

        self._fired[ticker] = now
        return True, users


# ---------------------------------------------------------------------------
# Bot
# ---------------------------------------------------------------------------

async def run_bot() -> None:
    try:
        import discord  # type: ignore
    except ImportError:
        logger.error(
            "discord.py not installed. Run: pip install \"discord.py>=2.3\""
        )
        sys.exit(1)

    token = os.getenv("DISCORD_BOT_TOKEN")
    channel_id_raw = os.getenv("DISCORD_WATCHED_CHANNEL")
    if not token or not channel_id_raw:
        logger.error(
            "Set DISCORD_BOT_TOKEN and DISCORD_WATCHED_CHANNEL in the environment."
        )
        sys.exit(1)

    try:
        watched_channel_id = int(channel_id_raw)
    except ValueError:
        logger.error("DISCORD_WATCHED_CHANNEL must be a numeric channel ID")
        sys.exit(1)

    min_users = int(os.getenv("DISCORD_CONSENSUS_COUNT", "2"))
    window_sec = int(os.getenv("DISCORD_CONSENSUS_WINDOW", "3600"))
    tracker = ConsensusTracker(window_seconds=window_sec, min_users=min_users)

    intents = discord.Intents.default()
    intents.message_content = True

    client = discord.Client(intents=intents)

    @client.event
    async def on_ready():
        logger.info("Discord bot logged in as %s; watching channel %s",
                    client.user, watched_channel_id)

    @client.event
    async def on_message(message):
        if message.author.bot:
            return
        if message.channel.id != watched_channel_id:
            return

        text = message.content or ""
        tickers = extract_tickers(text)
        if not tickers:
            return

        logger.info("Mention from %s: %s tickers=%s",
                    message.author.display_name, text[:80], tickers)

        try:
            from backend.notifications import send_event, Event, EventType
        except ImportError:
            send_event = None   # noqa: F841
            Event = None        # type: ignore
            EventType = None    # type: ignore

        for ticker in tickers:
            fired, users = tracker.record(ticker, message.author.id, text)
            if fired:
                # Post consensus message in-channel
                mentions = " ".join(f"<@{uid}>" for uid in users)
                await message.channel.send(
                    f"📡 **Consensus signal: {ticker}** — {len(users)} members posted "
                    f"within {window_sec // 60}m ({mentions})."
                )
                # Fire a Lumare notification event
                if send_event:
                    try:
                        send_event(Event(
                            type=EventType.SIGNAL_FIRED,
                            title=f"Discord consensus: {ticker}",
                            body=f"{len(users)} members in #{message.channel.name} posted "
                                 f"about {ticker} within {window_sec // 60}m.",
                            symbol=ticker,
                            severity="success",
                            url=f"/trade?symbol={ticker}",
                            meta={
                                "source": "discord_consensus",
                                "channel": str(message.channel.id),
                                "user_count": len(users),
                                "last_message": text[:200],
                            },
                        ))
                    except Exception as e:
                        logger.warning("Failed to emit notification: %s", e)

    await client.start(token)


if __name__ == "__main__":
    try:
        asyncio.run(run_bot())
    except KeyboardInterrupt:
        logger.info("shutting down")
