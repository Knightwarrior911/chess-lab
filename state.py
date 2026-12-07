"""Single-owner progress storage: one gzipped JSON document.

Cloud: a private Vercel Blob written with conditional (If-Match) writes, the
same wire protocol as recomp-lab's state.py. Local development: a file under
data/ selected explicitly with CHESS_STORE=local. Missing progress is not an
error here (a fresh install has none yet) — only a version mismatch is.
"""

import gzip
import hashlib
import json
import os
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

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


def _credentials():
    token = os.environ.get("BLOB_READ_WRITE_TOKEN", "")
    parts = token.split("_")
    if len(parts) < 5 or not parts[3].isalnum():
        raise StorageError("Private cloud storage is not configured.")
    return token, parts[3]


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
    token, store_id = _credentials()
    url = f"https://{store_id.lower()}.private.blob.vercel-storage.com/{STATE_PATH}?cache=0"
    try:
        with urlopen(Request(url, headers={"Authorization": f"Bearer {token}"}), timeout=15) as response:
            etag = response.headers.get("ETag")
            raw = response.read()
    except HTTPError as exc:
        if exc.code == 404:
            return None, None
        raise StorageError("Unable to read private cloud progress.") from exc
    except (URLError, TimeoutError, OSError) as exc:
        raise StorageError("Unable to read private cloud progress.") from exc
    if not etag:
        raise StorageError("Cloud storage returned no version tag.")
    return raw, etag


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
    token, _ = _credentials()
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/octet-stream",
        "x-api-version": "12",
        "x-vercel-blob-access": "private",
        "x-content-type": "application/gzip",
        "x-add-random-suffix": "0",
        "x-allow-overwrite": "1" if etag else "0",
        "x-cache-control-max-age": "60",
    }
    if etag:
        headers["x-if-match"] = etag
    url = "https://vercel.com/api/blob/?" + urlencode({"pathname": STATE_PATH})
    try:
        with urlopen(Request(url, data=payload, headers=headers, method="PUT"), timeout=15) as response:
            result = json.load(response)
    except HTTPError as exc:
        try:
            code = json.loads(exc.read()).get("error", {}).get("code")
        except (ValueError, AttributeError):
            code = None
        if exc.code == 412 or code == "precondition_failed":
            raise StateConflict("Another request changed your progress. Reload before retrying.") from exc
        raise StorageError("Unable to save private cloud progress.") from exc
    except (URLError, TimeoutError, OSError) as exc:
        raise StorageError("Unable to save private cloud progress.") from exc
    if not result.get("etag"):
        raise StorageError("Cloud storage did not confirm the saved version.")
    return result["etag"]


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
