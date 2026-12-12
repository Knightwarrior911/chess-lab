"""Owner-private Flask API (Vercel or local). The app shell + content live as
static files in public/, served directly by the Vercel CDN in production;
this process only answers /api/*. For local development, scripts/admin.py
serve turns on CHESS_LOCAL_HTTP so this same app also serves public/.
"""

from collections import OrderedDict
from datetime import timedelta
import asyncio
import hashlib
import hmac
import mimetypes
import os
from pathlib import Path
import queue
import threading
from urllib.parse import urlparse

from flask import Flask, Response, abort, jsonify, request, send_from_directory, session, stream_with_context
from werkzeug.exceptions import HTTPException

import state
import rooms

try:
    import edge_tts
except ImportError:  # pragma: no cover - optional in bare environments
    edge_tts = None

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"
LOCAL_HTTP = os.environ.get("CHESS_LOCAL_HTTP") == "1" and not os.environ.get("VERCEL")
STATE_BODY_LIMIT = 5 * 1024 * 1024
SMALL_BODY_LIMIT = 8 * 1024
OPEN_PATHS = {"/api/health", "/api/login", "/api/session", "/api/logout", "/api/tts"}
DEFAULT_TTS_VOICE = "en-GB-RyanNeural"
ALLOWED_TTS_VOICES = {
    "en-GB-RyanNeural",
    "en-US-GuyNeural",
    "en-US-ChristopherNeural",
    "en-US-JennyNeural",
    "en-GB-SoniaNeural",
}
# Map legacy slower multilingual voices to fast single-language neural voices.
LEGACY_VOICE_MAP = {
    "en-US-AndrewMultilingualNeural": "en-US-GuyNeural",
    "en-US-BrianMultilingualNeural": "en-US-ChristopherNeural",
    "en-US-EmmaMultilingualNeural": "en-US-JennyNeural",
    "en-AU-WilliamNeural": "en-GB-RyanNeural",
}
TTS_MAX_CHARS = 900
TTS_CACHE_MAX = 96
_tts_cache: "OrderedDict[tuple[str, str, str], bytes]" = OrderedDict()
MIME_OVERRIDES = {
    ".wasm": "application/wasm",
    ".webmanifest": "application/manifest+json",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".mjs": "text/javascript",
    ".js": "text/javascript",
}
PLACEHOLDER_HTML = (
    "<!doctype html><html><head><meta charset=\"utf-8\">"
    "<title>Chess Lab</title></head><body style=\"background:#302e2b;color:#fff;"
    "font:16px -apple-system,sans-serif;display:grid;place-items:center;"
    "min-height:100dvh;margin:0\">"
    "<p>Chess Lab — public/index.html has not been built yet.</p>"
    "</body></html>"
)

app = Flask(__name__, static_folder=None)
app.config.update(
    SECRET_KEY=os.environ.get("CHESS_SESSION_SECRET"),
    SESSION_COOKIE_NAME="chess-local" if LOCAL_HTTP else "__Host-chess",
    SESSION_COOKIE_SECURE=not LOCAL_HTTP,
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_PATH="/",
    SESSION_REFRESH_EACH_REQUEST=False,
    PERMANENT_SESSION_LIFETIME=timedelta(days=180),
)


def configured_origins():
    origins = {os.environ.get("CHESS_ORIGIN", "").rstrip("/")}
    for key in ("VERCEL_URL", "VERCEL_PROJECT_PRODUCTION_URL"):
        if os.environ.get(key):
            origins.add("https://" + os.environ[key])
    return {origin for origin in origins if origin}


def owner_configured():
    return len(os.environ.get("CHESS_ACCESS_HASH", "")) == 64 and len(app.config.get("SECRET_KEY") or "") >= 32


@app.before_request
def protect():
    origins = configured_origins()
    if request.host not in {urlparse(origin).netloc for origin in origins}:
        return jsonify(ok=False, error="Unrecognized host."), 400
    if not owner_configured():
        return jsonify(ok=False, error="Owner access is not configured."), 503
    request.max_content_length = STATE_BODY_LIMIT if request.path == "/api/state" else SMALL_BODY_LIMIT
    if request.method in ("POST", "PUT"):
        origin = request.headers.get("Origin", "")
        if origin not in origins or urlparse(origin).netloc != request.host:
            return jsonify(ok=False, error="Request must come from this app."), 403
        if request.headers.get("X-Chess-Request") != "1":
            return jsonify(ok=False, error="Invalid app request."), 403
    if request.path in OPEN_PATHS or request.path.startswith("/api/rooms") or not request.path.startswith("/api/"):
        return None
    if not session.get("owner"):
        return jsonify(ok=False, error="Sign in to your private app."), 401
    return None


@app.after_request
def security_headers(response):
    if "Cache-Control" not in response.headers:
        response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; "
        "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; "
        "media-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
    )
    if not LOCAL_HTTP:
        response.headers["Strict-Transport-Security"] = "max-age=31536000"
    return response


@app.errorhandler(state.StorageError)
def storage_error(error):
    return jsonify(ok=False, error=str(error)), 409 if isinstance(error, state.StateConflict) else 503


@app.errorhandler(rooms.RoomError)
def room_error(error):
    return jsonify(ok=False, error=str(error)), error.status


@app.errorhandler(ValueError)
def bad_input(error):
    return jsonify(ok=False, error=str(error)), 400


@app.errorhandler(Exception)
def unexpected_error(error):
    if isinstance(error, HTTPException):
        return error
    return jsonify(ok=False, error="Unable to complete this request."), 500


def json_body():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        raise ValueError("Expected a JSON object body.")
    return payload


# ---- auth -------------------------------------------------------------

@app.get("/api/health")
def health():
    return jsonify(ok=True, app="chess-lab")


@app.get("/api/session")
def session_info():
    return jsonify(signedIn=bool(session.get("owner")))


@app.post("/api/login")
def login():
    body = json_body()
    code = body.get("code", "")
    if not isinstance(code, str) or not code or len(code) > 128:
        return jsonify(ok=False, error="Enter your access code."), 401
    candidate = hashlib.sha256(code.encode()).hexdigest()
    if not hmac.compare_digest(candidate, os.environ.get("CHESS_ACCESS_HASH", "")):
        return jsonify(ok=False, error="That access code was not recognized."), 401
    session.clear()
    session["owner"] = True
    session.permanent = True
    return jsonify(ok=True)


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify(ok=True)


# ---- progress sync ------------------------------------------------------

@app.get("/api/state")
def get_state():
    value, etag = state.load_state()
    return jsonify(state=value, etag=etag)


@app.put("/api/state")
def put_state():
    body = json_body()
    value = body.get("state")
    etag = body.get("etag")
    if not isinstance(value, dict):
        raise ValueError("state must be an object")
    if etag is not None and not isinstance(etag, str):
        raise ValueError("etag must be a string or null")
    try:
        new_etag = state.save_state(value, etag)
    except state.StateConflict:
        current, current_etag = state.load_state()
        return jsonify(state=current, etag=current_etag), 409
    return jsonify(etag=new_etag)


# ---- neural coach voice (TTS) -------------------------------------------

def _normalize_tts_params(raw_text, raw_voice, raw_rate):
    if not isinstance(raw_text, str):
        raise ValueError("text must be a string")
    text = " ".join(raw_text.split()).strip()
    if not text:
        raise ValueError("text must not be empty")
    if len(text) > TTS_MAX_CHARS:
        text = text[:TTS_MAX_CHARS].rsplit(" ", 1)[0] or text[:TTS_MAX_CHARS]

    voice_id = raw_voice or DEFAULT_TTS_VOICE
    if isinstance(voice_id, str):
        voice_id = LEGACY_VOICE_MAP.get(voice_id, voice_id)
    if not isinstance(voice_id, str) or voice_id not in ALLOWED_TTS_VOICES:
        voice_id = DEFAULT_TTS_VOICE

    try:
        rate_val = float(raw_rate if raw_rate is not None else 1.0)
    except (TypeError, ValueError):
        rate_val = 1.0
    rate_val = max(0.7, min(1.4, rate_val))
    pct = int(round((rate_val - 1.0) * 100))
    rate_str = f"{pct:+d}%"
    return text, voice_id, rate_str


async def _synthesize_edge_tts(text: str, voice_id: str, rate_str: str) -> bytes:
    comm = edge_tts.Communicate(text, voice=voice_id, rate=rate_str)
    chunks = []
    async for msg in comm.stream():
        if msg.get("type") == "audio" and msg.get("data"):
            chunks.append(msg["data"])
    return b"".join(chunks)


def synthesize_tts(text: str, voice_id: str, rate_str: str) -> bytes:
    if edge_tts is None:
        raise RuntimeError("Neural TTS engine is not installed.")
    return asyncio.run(_synthesize_edge_tts(text, voice_id, rate_str))


def stream_tts_chunks(text: str, voice_id: str, rate_str: str):
    """Yields MP3 chunks immediately as Edge TTS generates them (cuts time-to-first-audio ~3x)."""
    if edge_tts is None:
        raise RuntimeError("Neural TTS engine is not installed.")
    q: "queue.Queue[bytes | Exception | None]" = queue.Queue()

    def runner():
        async def produce():
            comm = edge_tts.Communicate(text, voice=voice_id, rate=rate_str)
            async for msg in comm.stream():
                if msg.get("type") == "audio" and msg.get("data"):
                    q.put(msg["data"])

        try:
            asyncio.run(produce())
        except Exception as exc:
            q.put(exc)
        finally:
            q.put(None)

    threading.Thread(target=runner, daemon=True).start()
    while True:
        item = q.get()
        if item is None:
            break
        if isinstance(item, Exception):
            raise item
        yield item


def _cache_put(cache_key, audio: bytes):
    if not audio:
        return
    _tts_cache[cache_key] = audio
    _tts_cache.move_to_end(cache_key)
    while len(_tts_cache) > TTS_CACHE_MAX:
        _tts_cache.popitem(last=False)


@app.get("/api/tts")
def tts_stream():
    # Reject cross-site hotlinking while allowing same-origin iOS Safari <audio> playback.
    sfs = request.headers.get("Sec-Fetch-Site", "")
    if sfs and sfs not in ("same-origin", "none"):
        return jsonify(ok=False, error="Request must come from this app."), 403
    ref = request.headers.get("Referer", "")
    if ref and urlparse(ref).netloc != request.host:
        return jsonify(ok=False, error="Request must come from this app."), 403

    text, voice_id, rate_str = _normalize_tts_params(
        request.args.get("t", ""),
        request.args.get("v") or DEFAULT_TTS_VOICE,
        request.args.get("r", "1.0"),
    )
    cache_key = (voice_id, rate_str, text)
    cached = _tts_cache.get(cache_key)
    if cached is not None:
        _tts_cache.move_to_end(cache_key)
        resp = Response(cached, mimetype="audio/mpeg")
        resp.headers["Cache-Control"] = "private, max-age=604800"
        return resp

    # Wait for the first chunk before committing HTTP 200 so errors return 503 cleanly.
    gen = stream_tts_chunks(text, voice_id, rate_str)
    try:
        first = next(gen)
    except Exception:
        return jsonify(ok=False, error="Neural voice is temporarily unavailable."), 503

    def generate():
        collected = [first]
        yield first
        completed = False
        try:
            for chunk in gen:
                collected.append(chunk)
                yield chunk
            completed = True
        finally:
            # Only cache a fully-received stream: a client that stops reading
            # early (aborted <audio>) or a synthesis failure mid-stream must
            # not poison the cache with truncated audio.
            if completed:
                _cache_put(cache_key, b"".join(collected))

    resp = Response(stream_with_context(generate()), mimetype="audio/mpeg")
    resp.headers["Cache-Control"] = "private, max-age=604800"
    return resp


@app.post("/api/tts")
def tts():
    body = json_body()
    text, voice_id, rate_str = _normalize_tts_params(
        body.get("text", ""),
        body.get("voice") or DEFAULT_TTS_VOICE,
        body.get("rate", 1.0),
    )
    cache_key = (voice_id, rate_str, text)
    audio = _tts_cache.get(cache_key)
    if audio is not None:
        _tts_cache.move_to_end(cache_key)
    else:
        try:
            audio = synthesize_tts(text, voice_id, rate_str)
        except Exception:
            return jsonify(ok=False, error="Neural voice is temporarily unavailable."), 503
        if not audio:
            return jsonify(ok=False, error="Neural voice returned no audio."), 503
        _cache_put(cache_key, audio)

    resp = Response(audio, mimetype="audio/mpeg")
    resp.headers["Cache-Control"] = "private, max-age=604800"
    return resp


# ---- live 2-player multiplayer rooms ------------------------------------

@app.post("/api/rooms")
def api_room_create():
    body = json_body()
    code, token, color, room = rooms.create_room(
        name=body.get("name", "Player 1"),
        color=body.get("color", "random"),
        tc_id=body.get("tc", "10+0"),
        allow_takebacks=body.get("allowTakebacks", True),
    )
    return jsonify(
        ok=True, code=code, token=token, color=color,
        room=rooms.public_room(room, token), serverNow=rooms.now_ms(),
    )


@app.get("/api/rooms/<code>")
def api_room_get(code):
    room, _etag = rooms.load_room(code)
    if room is None:
        return jsonify(ok=False, error="Room not found."), 404
    token = request.headers.get("X-Room-Token") or ""
    since = request.args.get("v", type=int)
    ts = rooms.now_ms()
    if since is not None and int(room.get("v", 0)) <= since:
        return jsonify(ok=True, changed=False, serverNow=ts)
    return jsonify(
        ok=True, changed=True,
        room=rooms.public_room(room, token), serverNow=ts,
    )


@app.post("/api/rooms/<code>/join")
def api_room_join(code):
    body = json_body()
    token = request.headers.get("X-Room-Token") or body.get("token") or None
    norm_code, out_token, color, room = rooms.join_room(
        code, name=body.get("name", "Friend"), token=token,
    )
    return jsonify(
        ok=True, code=norm_code, token=out_token, color=color,
        room=rooms.public_room(room, out_token), serverNow=rooms.now_ms(),
    )


@app.post("/api/rooms/<code>/action")
def api_room_action(code):
    body = json_body()
    token = request.headers.get("X-Room-Token") or body.get("token") or ""
    room, extra = rooms.apply_action(code, token, body)
    return jsonify(
        ok=True,
        room=rooms.public_room(room, token),
        extra=extra or {},
        serverNow=rooms.now_ms(),
    )


# ---- local static hosting (dev only; production is served by the CDN) ----

if LOCAL_HTTP:
    @app.get("/")
    def local_index():
        index = PUBLIC / "index.html"
        if index.is_file():
            return send_from_directory(PUBLIC, "index.html")
        return Response(PLACEHOLDER_HTML, mimetype="text/html")

    @app.get("/<path:filename>")
    def local_static(filename):
        full = (PUBLIC / filename).resolve()
        if PUBLIC != full and PUBLIC not in full.parents:
            abort(404)
        if not full.is_file():
            abort(404)
        mimetype = MIME_OVERRIDES.get(full.suffix) or mimetypes.guess_type(filename)[0]
        return send_from_directory(PUBLIC, filename, mimetype=mimetype)
