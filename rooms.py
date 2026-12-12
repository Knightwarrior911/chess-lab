"""Live 2-player multiplayer room storage & game-state transitions.

Uses the existing private Vercel Blob store (`chess/rooms/<CODE>.json`) in cloud
production with conditional writes (`x-if-match`) and `x-cache-control-max-age: 0`
so both iPhones always read fresh moves. Locally (CHESS_STORE=local), stores rooms
under `data/rooms/<CODE>.json` with atomic replacement.
"""

import hashlib
import hmac
import json
import os
from pathlib import Path
import random
import re
import secrets
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import state

ROOT = Path(__file__).resolve().parent
LOCAL_ROOMS_DIR = ROOT / "data" / "rooms"
START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

# Warm-instance cache so rapid reads never regress to an older Vercel Blob edge copy.
_MEM_ROOMS = {}
_MEM_ROOMS_MAX = 64
_LOCAL_LOCK = threading.Lock()

# Unambiguous uppercase alphanumeric alphabet (no 0/O, 1/I/L)
CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
CODE_RE = re.compile(r"^[A-Z2-9]{6}$")
UCI_RE = re.compile(r"^[a-h][1-8][a-h][1-8][qrbn]?$")

TIME_CONTROLS = {
    "none": {"id": "none", "label": "No clock", "baseMs": 0, "incMs": 0},
    "3+0": {"id": "3+0", "label": "3 min", "baseMs": 3 * 60_000, "incMs": 0},
    "5+0": {"id": "5+0", "label": "5 min", "baseMs": 5 * 60_000, "incMs": 0},
    "5+3": {"id": "5+3", "label": "5 | 3", "baseMs": 5 * 60_000, "incMs": 3_000},
    "10+0": {"id": "10+0", "label": "10 min", "baseMs": 10 * 60_000, "incMs": 0},
    "10+5": {"id": "10+5", "label": "10 | 5", "baseMs": 10 * 60_000, "incMs": 5_000},
    "15+10": {"id": "15+10", "label": "15 | 10", "baseMs": 15 * 60_000, "incMs": 10_000},
    "30+0": {"id": "30+0", "label": "30 min", "baseMs": 30 * 60_000, "incMs": 0},
}


class RoomError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def now_ms():
    return int(time.time() * 1000)


def normalize_code(raw):
    code = re.sub(r"[^A-Za-z0-9]", "", str(raw or "")).upper()
    if not CODE_RE.match(code):
        raise RoomError("Enter a valid 6-character room code.", 400)
    return code


def clean_name(raw, fallback="Player"):
    name = " ".join(str(raw or "").split()).strip()[:24]
    return name or fallback


def _hash_token(token):
    return hashlib.sha256(str(token or "").encode("utf-8")).hexdigest()


def _blob_path(code):
    return f"chess/rooms/{code}.json"


def _local_path(code):
    return LOCAL_ROOMS_DIR / f"{code}.json"


def _cache_set(code, room, etag):
    if len(_MEM_ROOMS) >= _MEM_ROOMS_MAX and code not in _MEM_ROOMS:
        _MEM_ROOMS.pop(next(iter(_MEM_ROOMS)), None)
    _MEM_ROOMS[code] = (json.loads(json.dumps(room)), etag)


def load_room(code):
    """Return (room_dict, etag) or (None, None) if missing. Never regresses behind warm cache."""
    code = normalize_code(code)
    if state._local():
        path = _local_path(code)
        if not path.exists():
            return None, None
        raw = path.read_bytes()
        return json.loads(raw.decode("utf-8")), hashlib.sha256(raw).hexdigest()

    token, store_id = state._credentials()
    cb = secrets.token_hex(6)
    url = f"https://{store_id.lower()}.private.blob.vercel-storage.com/{_blob_path(code)}?cache=0&cb={cb}"
    blob_room, blob_etag = None, None
    try:
        with urlopen(Request(url, headers={
            "Authorization": f"Bearer {token}",
            "Cache-Control": "no-store, no-cache, max-age=0",
            "Pragma": "no-cache",
        }), timeout=12) as resp:
            blob_etag = resp.headers.get("ETag")
            blob_room = json.loads(resp.read().decode("utf-8"))
    except HTTPError as exc:
        if exc.code != 404:
            raise state.StorageError("Unable to read live room.") from exc
    except (URLError, TimeoutError, OSError) as exc:
        raise state.StorageError("Unable to read live room.") from exc

    cached = _MEM_ROOMS.get(code)
    if blob_room is None:
        return (json.loads(json.dumps(cached[0])), cached[1]) if cached else (None, None)
    if cached and int(cached[0].get("v", 0)) > int(blob_room.get("v", 0)):
        return json.loads(json.dumps(cached[0])), cached[1]
    _cache_set(code, blob_room, blob_etag)
    return blob_room, blob_etag


def save_room(code, room, etag=None):
    """Create (etag=None) or conditionally overwrite (etag!=None) a room."""
    code = normalize_code(code)
    payload = json.dumps(room, separators=(",", ":"), allow_nan=False).encode("utf-8")
    if state._local():
        with _LOCAL_LOCK:
            path = _local_path(code)
            path.parent.mkdir(parents=True, exist_ok=True)
            current = path.read_bytes() if path.exists() else None
            current_etag = hashlib.sha256(current).hexdigest() if current is not None else None
            if etag != current_etag:
                raise state.StateConflict("Room updated simultaneously — retrying.")
            tmp = path.with_suffix(f".{secrets.token_hex(4)}.tmp")
            tmp.write_bytes(payload)
            os.replace(tmp, path)
            return hashlib.sha256(payload).hexdigest()

    token, _ = state._credentials()
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/octet-stream",
        "x-api-version": "12",
        "x-vercel-blob-access": "private",
        "x-content-type": "application/json",
        "x-add-random-suffix": "0",
        "x-allow-overwrite": "1" if etag else "0",
        "x-cache-control-max-age": "0",
    }
    if etag:
        headers["x-if-match"] = etag
    url = "https://vercel.com/api/blob/?" + urlencode({"pathname": _blob_path(code)})
    try:
        with urlopen(Request(url, data=payload, headers=headers, method="PUT"), timeout=12) as resp:
            result = json.load(resp)
    except HTTPError as exc:
        try:
            err_code = json.loads(exc.read()).get("error", {}).get("code")
        except (ValueError, AttributeError):
            err_code = None
        if exc.code == 412 or err_code == "precondition_failed":
            raise state.StateConflict("Room updated simultaneously.") from exc
        raise state.StorageError("Unable to save live room.") from exc
    except (URLError, TimeoutError, OSError) as exc:
        raise state.StorageError("Unable to save live room.") from exc
    new_etag = result.get("etag")
    _cache_set(code, room, new_etag)
    return new_etag


def _generate_code():
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(6))


def player_color_for(room, token):
    if not token:
        return None
    cand = _hash_token(token)
    for c, key in (("w", "white"), ("b", "black")):
        seat = room.get(key)
        if seat and seat.get("tokenHash") and hmac.compare_digest(cand, seat["tokenHash"]):
            return c
    return None


def public_room(room, token=None):
    """Strip secret token hashes before returning a room to any client."""
    out = {k: v for k, v in room.items() if k not in ("white", "black")}
    out["white"] = {"name": room["white"]["name"]} if room.get("white") else None
    out["black"] = {"name": room["black"]["name"]} if room.get("black") else None
    out["yourColor"] = player_color_for(room, token)
    return out


def create_room(*, name="You", color="random", tc_id="10+0", allow_takebacks=True):
    tc = TIME_CONTROLS.get(str(tc_id or "10+0"), TIME_CONTROLS["10+0"])
    seat_color = color if color in ("white", "black") else random.choice(["white", "black"])
    token = secrets.token_urlsafe(18)
    ts = now_ms()
    seat = {"name": clean_name(name, "Player 1"), "tokenHash": _hash_token(token)}
    clock = {"w": tc["baseMs"], "b": tc["baseMs"], "turnStartedAt": None} if tc["baseMs"] > 0 else None

    for _ in range(5):
        code = _generate_code()
        room = {
            "code": code,
            "v": 1,
            "createdAt": ts,
            "updatedAt": ts,
            "status": "waiting",
            "tc": tc,
            "allowTakebacks": bool(allow_takebacks),
            "white": seat if seat_color == "white" else None,
            "black": seat if seat_color == "black" else None,
            "moves": [],
            "fen": START_FEN,
            "turn": "w",
            "clock": clock,
            "result": None,
            "reason": None,
            "drawOffer": None,
            "takebackOffer": None,
            "rematchCode": None,
        }
        try:
            save_room(code, room, etag=None)
            return code, token, ("w" if seat_color == "white" else "b"), room
        except state.StateConflict:
            continue
    raise state.StorageError("Could not allocate a room code. Try again.")


def _mutate(code, fn):
    """Optimistic concurrency read-modify-write loop on a room."""
    for attempt in range(5):
        room, etag = load_room(code)
        if room is None:
            raise RoomError("Room not found. Check the code and try again.", 404)
        extra = fn(room)
        if isinstance(extra, dict) and extra.get("_noop"):
            extra = {k: v for k, v in extra.items() if k != "_noop"}
            return room, extra
        room["v"] = int(room.get("v", 1)) + 1
        room["updatedAt"] = now_ms()
        try:
            save_room(code, room, etag=etag)
            return room, extra
        except state.StateConflict:
            _MEM_ROOMS.pop(code, None)
            time.sleep(0.12 * (attempt + 1))
            continue
    raise state.StateConflict("Room is busy — please try again.")


def join_room(code, *, name="Friend", token=None):
    code = normalize_code(code)
    # Fast-path reconnect if caller already holds a valid seat token
    room, _ = load_room(code)
    if room is None:
        raise RoomError("Room not found. Check the code and try again.", 404)
    existing_color = player_color_for(room, token)
    if existing_color:
        return code, token, existing_color, room

    new_token = secrets.token_urlsafe(18)

    def _assign(r):
        if r.get("white") and r.get("black"):
            raise RoomError("This room already has two players.", 409)
        seat_key = "white" if not r.get("white") else "black"
        r[seat_key] = {"name": clean_name(name, "Friend"), "tokenHash": _hash_token(new_token)}
        r["status"] = "playing"
        return "w" if seat_key == "white" else "b"

    updated, assigned_color = _mutate(code, _assign)
    return code, new_token, assigned_color, updated


def _apply_clock_tick(room, mover, ts):
    clock = room.get("clock")
    if not clock:
        return False
    started = clock.get("turnStartedAt")
    if started is not None:
        elapsed = max(0, ts - int(started))
        clock[mover] = max(0, int(clock[mover]) - elapsed)
        if clock[mover] <= 0:
            clock["turnStartedAt"] = None
            room["status"] = "over"
            room["result"] = "0-1" if mover == "w" else "1-0"
            room["reason"] = "timeout"
            return True
    return False


def apply_action(code, token, payload):
    code = normalize_code(code)
    action = str(payload.get("type") or "").strip()
    if action not in ("move", "resign", "draw_offer", "draw_accept", "draw_decline",
                      "takeback_offer", "takeback_accept", "takeback_decline",
                      "claim_timeout", "rematch"):
        raise RoomError("Unsupported room action.", 400)

    def _run(r):
        me = player_color_for(r, token)
        if not me:
            raise RoomError("You are not a player in this room.", 403)
        opp = "b" if me == "w" else "w"
        ts = now_ms()

        if action == "rematch":
            if r["status"] != "over":
                raise RoomError("Finish the current game before starting a rematch.", 400)
            if r.get("rematchCode"):
                return {"rematchCode": r["rematchCode"], "rematchToken": None, "_noop": True}
            # Swap colors in the new room!
            my_name = r["white"]["name"] if me == "w" else r["black"]["name"]
            new_color = "black" if me == "w" else "white"
            tc_id = (r.get("tc") or {}).get("id", "10+0")
            new_code, new_tok, new_c, _new_room = create_room(
                name=my_name, color=new_color, tc_id=tc_id, allow_takebacks=r.get("allowTakebacks", True)
            )
            r["rematchCode"] = new_code
            return {"rematchCode": new_code, "rematchToken": new_tok, "rematchColor": new_c}

        if r["status"] != "playing":
            raise RoomError("This game is not currently active.", 409)

        if action == "move":
            uci = str(payload.get("uci") or "").strip().lower()
            san = str(payload.get("san") or "").strip()[:16]
            fen_after = str(payload.get("fenAfter") or "").strip()[:120]
            expected_ply = payload.get("expectedPly")
            # Idempotent retry: if a mobile client retried after a dropped response and this exact move already landed, succeed cleanly.
            if (
                isinstance(expected_ply, int)
                and len(r["moves"]) == expected_ply + 1
                and r["moves"][-1].get("uci") == uci
                and r["moves"][-1].get("color") == me
            ):
                return {"_noop": True}
            if r["turn"] != me:
                raise RoomError("It is not your turn.", 409)
            if not UCI_RE.match(uci) or not san or len(fen_after.split()) < 4:
                raise RoomError("Invalid move payload.", 400)
            if _apply_clock_tick(r, me, ts):
                return {"timedOut": True}
            # Add increment after a move (only once clocks have started, i.e. after 2 plies)
            clock = r.get("clock")
            if clock:
                if len(r["moves"]) >= 1:
                    if clock.get("turnStartedAt") is not None:
                        clock[me] = int(clock[me]) + int((r.get("tc") or {}).get("incMs", 0))
                    clock["turnStartedAt"] = ts
            r["moves"].append({
                "uci": uci,
                "san": san,
                "from": uci[:2],
                "to": uci[2:4],
                "color": me,
                "fenBefore": r["fen"],
                "ms": ts,
            })
            r["fen"] = fen_after
            r["turn"] = opp
            r["drawOffer"] = None
            r["takebackOffer"] = None
            over = payload.get("gameOver")
            if isinstance(over, dict) and over.get("result") in ("1-0", "0-1", "1/2-1/2"):
                r["status"] = "over"
                r["result"] = over["result"]
                r["reason"] = str(over.get("reason") or "game over")[:40]
                if clock:
                    clock["turnStartedAt"] = None
            return {}

        if action == "resign":
            r["status"] = "over"
            r["result"] = "0-1" if me == "w" else "1-0"
            r["reason"] = "resignation"
            r["drawOffer"] = None
            r["takebackOffer"] = None
            if r.get("clock"):
                r["clock"]["turnStartedAt"] = None
            return {}

        if action == "draw_offer":
            r["drawOffer"] = me
            return {}

        if action == "draw_accept":
            if r.get("drawOffer") != opp:
                raise RoomError("No draw offer to accept.", 409)
            r["status"] = "over"
            r["result"] = "1/2-1/2"
            r["reason"] = "agreement"
            r["drawOffer"] = None
            r["takebackOffer"] = None
            if r.get("clock"):
                r["clock"]["turnStartedAt"] = None
            return {}

        if action == "draw_decline":
            if r.get("drawOffer") == opp:
                r["drawOffer"] = None
            return {}

        if action == "takeback_offer":
            if not r.get("allowTakebacks"):
                raise RoomError("Takebacks are disabled for this game.", 400)
            if not r["moves"]:
                raise RoomError("No moves to take back.", 400)
            r["takebackOffer"] = me
            return {}

        if action == "takeback_accept":
            if r.get("takebackOffer") != opp:
                raise RoomError("No takeback request to accept.", 409)
            if not r["moves"]:
                r["takebackOffer"] = None
                return {}
            # Pop back until it is the requester's turn again (1 or 2 plies)
            popped = r["moves"].pop()
            if popped["color"] != opp and r["moves"]:
                popped = r["moves"].pop()
            r["fen"] = popped.get("fenBefore") or START_FEN
            r["turn"] = popped["color"]
            r["takebackOffer"] = None
            r["drawOffer"] = None
            if r.get("clock"):
                r["clock"]["turnStartedAt"] = ts if len(r["moves"]) >= 2 else None
            return {}

        if action == "takeback_decline":
            if r.get("takebackOffer") == opp:
                r["takebackOffer"] = None
            return {}

        if action == "claim_timeout":
            active = r["turn"]
            if active == me:
                raise RoomError("It is your own clock running.", 400)
            if not _apply_clock_tick(r, active, ts):
                raise RoomError("Opponent still has time remaining.", 409)
            return {}

        return {}

    updated, extra = _mutate(code, _run)
    return updated, extra
