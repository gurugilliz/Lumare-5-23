"""
broker_store.py — Encrypted at-rest storage for broker API credentials.

Users paste an API key + secret via the /brokers UI. We encrypt with Fernet
(symmetric AES-128 in CBC + HMAC) and persist to `data/brokers.json`. The
encryption key is bound to this install:

  1. If `LUMARE_ENCRYPTION_KEY` env var is set, use it.
  2. Else, generate one lazily and stash it at `data/.enc_key` (chmod 0600).

Never print or log the raw secret. Only the key_id prefix is surfaced to the
frontend so the user can confirm which account is connected.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Optional

from cryptography.fernet import Fernet, InvalidToken
from loguru import logger


REPO_ROOT = Path(__file__).resolve().parent.parent.parent
DATA_DIR = REPO_ROOT / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)

STORE_PATH = DATA_DIR / "brokers.json"
KEY_PATH = DATA_DIR / ".enc_key"


def _load_or_create_fernet() -> Fernet:
    env_key = os.getenv("LUMARE_ENCRYPTION_KEY", "").strip()
    if env_key:
        try:
            return Fernet(env_key.encode())
        except Exception:
            logger.warning("LUMARE_ENCRYPTION_KEY in env is invalid; falling back to disk key")

    if KEY_PATH.exists():
        raw = KEY_PATH.read_bytes().strip()
        try:
            return Fernet(raw)
        except Exception:
            logger.error("Stored enc key at {} is corrupt; generating a new one — existing broker creds will be lost", KEY_PATH)

    new_key = Fernet.generate_key()
    KEY_PATH.write_bytes(new_key)
    try:
        # Restrict perms on POSIX; no-op on Windows.
        os.chmod(KEY_PATH, 0o600)
    except OSError:
        pass
    return Fernet(new_key)


_fernet: Optional[Fernet] = None


def _get_fernet() -> Fernet:
    global _fernet
    if _fernet is None:
        _fernet = _load_or_create_fernet()
    return _fernet


def _load_store() -> dict[str, Any]:
    if not STORE_PATH.exists():
        return {}
    try:
        return json.loads(STORE_PATH.read_text(encoding="utf-8"))
    except Exception as exc:
        logger.error("broker store read failed: {}", exc)
        return {}


def _save_store(data: dict[str, Any]) -> None:
    STORE_PATH.write_text(json.dumps(data, indent=2), encoding="utf-8")


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def set_credentials(broker: str, *, key_id: str, secret: str, paper: bool = True) -> None:
    """Encrypt + persist credentials for `broker` (e.g. 'alpaca')."""
    f = _get_fernet()
    payload = json.dumps({"key_id": key_id, "secret": secret, "paper": bool(paper)})
    token = f.encrypt(payload.encode()).decode()
    store = _load_store()
    store[broker] = {
        "token": token,
        "key_id_masked": _mask(key_id),
        "paper": bool(paper),
    }
    _save_store(store)
    logger.info("broker '{}' credentials stored (paper={})", broker, paper)


def get_credentials(broker: str) -> Optional[dict[str, Any]]:
    """Decrypt + return credentials for `broker`, or None."""
    store = _load_store()
    entry = store.get(broker)
    if not entry:
        return None
    f = _get_fernet()
    try:
        decoded = f.decrypt(entry["token"].encode()).decode()
        return json.loads(decoded)
    except (InvalidToken, Exception) as exc:
        logger.error("broker '{}' decrypt failed: {}", broker, exc)
        return None


def delete_credentials(broker: str) -> bool:
    """Remove credentials for `broker`. Returns True if something was deleted."""
    store = _load_store()
    if broker in store:
        del store[broker]
        _save_store(store)
        logger.info("broker '{}' credentials deleted", broker)
        return True
    return False


def list_connected() -> list[dict[str, Any]]:
    """Return a list of connected brokers WITHOUT secrets."""
    store = _load_store()
    return [
        {
            "broker": name,
            "key_id_masked": entry.get("key_id_masked"),
            "paper": entry.get("paper", True),
        }
        for name, entry in store.items()
    ]


def _mask(key: str) -> str:
    """Keep first 4 + last 4 chars, mask the middle."""
    if not key:
        return ""
    if len(key) <= 8:
        return "*" * len(key)
    return f"{key[:4]}…{key[-4:]}"
