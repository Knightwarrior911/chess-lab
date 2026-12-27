"""Single-owner progress storage: one gzipped JSON document.

Cloud: a private file in Supabase (cloudstore.py) with conditional writes; replaced
versions are kept there. Local development: a file under
data/ selected explicitly with CHESS_STORE=local. Missing progress is not an
error here (a fresh install has none yet) — only a version mismatch is.
"""

import gzip
import hashlib
import json
import os
from pathlib import Path

import cloudstore

ROOT = Path(__file__).resolve().parent
STATE_PATH = "chess/state-v1.json.gz"
LOCAL_PATH = ROOT / "data" / "state-v1.json.gz"
SCHEMA = 1


class StorageError(RuntimeError):
    pass


class StateConflict(StorageError):
    pass


def _local():
    return os.environ.get("CHESS_STORE") == "local" and not os.environ.get("VERCEL")


def _decode(raw):
    try:
        return json.loads(gzip.decompress(raw))
    except (OSError, ValueError) as exc:
        raise StorageError("Stored progress has an unsupported format.") from exc


def load_raw():
    """Return (gzipped bytes, etag), or (None, None) when nothing is stored yet."""
    if _local():
        if not LOCAL_PATH.exists():
            return None, None
        raw = LOCAL_PATH.read_bytes()
        return raw, hashlib.sha256(raw).hexdigest()
    try:
        return cloudstore.read(STATE_PATH)
    except cloudstore.StoreError as exc:
        raise StorageError("Unable to read private cloud progress.") from exc


def load_state():
    """Return (state dict or None, etag or None)."""
    raw, etag = load_raw()
    if raw is None:
        return None, None
    return _decode(raw), etag


def save_state(value, etag=None):
    """Create once (etag None, nothing stored yet) or replace exactly the version read."""
    payload = gzip.compress(json.dumps(value, separators=(",", ":"), allow_nan=False).encode())
    if _local():
        LOCAL_PATH.parent.mkdir(parents=True, exist_ok=True)
        current = LOCAL_PATH.read_bytes() if LOCAL_PATH.exists() else None
        current_etag = hashlib.sha256(current).hexdigest() if current is not None else None
        if etag != current_etag:
            raise StateConflict("Progress changed while saving. Reload before retrying.")
        tmp = LOCAL_PATH.with_suffix(".tmp")
        tmp.write_bytes(payload)
        os.replace(tmp, LOCAL_PATH)
        return hashlib.sha256(payload).hexdigest()
    try:
        return cloudstore.write(STATE_PATH, payload, etag)
    except cloudstore.StoreConflict as exc:
        raise StateConflict("Another request changed your progress. Reload before retrying.") from exc
    except cloudstore.StoreError as exc:
        raise StorageError("Unable to save private cloud progress.") from exc


def initial_state():
    """Default state, v1 — matches public/js/store.js's defaultState()."""
    return {
        "v": SCHEMA,
        "updatedAt": {},
        "settings": {
            "sound": True, "voice": True, "voiceName": None, "voiceRate": 1.0,
            "coords": True, "legal": True, "autoQueen": False, "evalBar": True,
            "boardTheme": "green", "moveFeedback": True,
        },
        "profile": {"name": "You", "createdAt": None},
        "puzzles": {
            "rating": {"r": 800, "rd": 350, "vol": 0.06},
            "history": [], "log": {}, "failed": [], "themes": {}, "daily": {},
            "streak": {"cur": 0, "best": 0, "last": None},
            "rush": {"3": 0, "5": 0, "survival": 0}, "rushHistory": [],
        },
        "games": [],
        "bots": {},
        "coach": {"playRating": 800, "games": 0, "lastLesson": None, "assists": {}},
        "lessons": {},
        "openings": {},
        "masters": {},
    }
