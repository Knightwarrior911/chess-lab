import hashlib
import os
from pathlib import Path
import tempfile
import unittest

ORIGIN = "http://127.0.0.1:8790"
CODE = "owner-code-for-tests"
os.environ.update(
    CHESS_STORE="local", CHESS_LOCAL_HTTP="1", CHESS_ORIGIN=ORIGIN,
    CHESS_ACCESS_HASH=hashlib.sha256(CODE.encode()).hexdigest(),
    CHESS_SESSION_SECRET="x" * 40,
)

import app as chesslab  # noqa: E402
import rooms  # noqa: E402
import state  # noqa: E402

HEADERS = {"Origin": ORIGIN, "X-Chess-Request": "1"}


class AppTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.original = state.LOCAL_PATH
        self.original_rooms = rooms.LOCAL_ROOMS_DIR
        state.LOCAL_PATH = Path(self.folder.name) / "state-v1.json.gz"
        rooms.LOCAL_ROOMS_DIR = Path(self.folder.name) / "rooms"
        rooms._MEM_ROOMS.clear()
        self.client = chesslab.app.test_client()

    def tearDown(self):
        state.LOCAL_PATH = self.original
        rooms.LOCAL_ROOMS_DIR = self.original_rooms
        rooms._MEM_ROOMS.clear()
        self.folder.cleanup()

    def login(self, code=CODE):
        return self.client.post("/api/login", json={"code": code}, headers=HEADERS, base_url=ORIGIN)

    def get(self, path):
        return self.client.get(path, base_url=ORIGIN)

    def put(self, path, body, headers=HEADERS):
        return self.client.put(path, json=body, headers=headers, base_url=ORIGIN)

    def test_login_ok_and_bad(self):
        self.assertEqual(self.get("/api/session").get_json(), {"signedIn": False})
        bad = self.login("wrong-code")
        self.assertEqual(bad.status_code, 401)
        self.assertEqual(self.get("/api/session").get_json(), {"signedIn": False})
        ok = self.login()
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(self.get("/api/session").get_json(), {"signedIn": True})
        self.assertEqual(self.client.post("/api/logout", headers=HEADERS, base_url=ORIGIN).status_code, 200)
        self.assertEqual(self.get("/api/session").get_json(), {"signedIn": False})

    def test_unknown_host_is_rejected(self):
        response = self.client.get("/api/health", base_url="http://evil.example")
        self.assertEqual(response.status_code, 400)

    def test_mutating_requires_app_origin_and_header(self):
        self.login()
        missing_header = self.client.put(
            "/api/state", json={"state": {}, "etag": None}, headers={"Origin": ORIGIN}, base_url=ORIGIN
        )
        self.assertEqual(missing_header.status_code, 403)
        wrong_origin = self.client.put(
            "/api/state", json={"state": {}, "etag": None},
            headers={"Origin": "http://other.example", "X-Chess-Request": "1"}, base_url=ORIGIN,
        )
        self.assertEqual(wrong_origin.status_code, 403)
        login_needs_header = self.client.post(
            "/api/login", json={"code": CODE}, headers={"Origin": ORIGIN}, base_url=ORIGIN
        )
        self.assertEqual(login_needs_header.status_code, 403)

    def test_state_requires_a_signed_in_owner(self):
        self.assertEqual(self.get("/api/state").status_code, 401)
        self.assertEqual(self.put("/api/state", {"state": {}, "etag": None}).status_code, 401)

    def test_state_create_update_conflict(self):
        self.login()
        empty = self.get("/api/state").get_json()
        self.assertEqual(empty, {"state": None, "etag": None})

        created = self.put("/api/state", {"state": {"v": 1, "hello": "world"}, "etag": None})
        self.assertEqual(created.status_code, 200)
        etag1 = created.get_json()["etag"]
        self.assertTrue(etag1)

        fetched = self.get("/api/state").get_json()
        self.assertEqual(fetched, {"state": {"v": 1, "hello": "world"}, "etag": etag1})

        updated = self.put("/api/state", {"state": {"v": 1, "hello": "there"}, "etag": etag1})
        self.assertEqual(updated.status_code, 200)
        etag2 = updated.get_json()["etag"]
        self.assertNotEqual(etag1, etag2)

        conflict = self.put("/api/state", {"state": {"v": 1, "hello": "stale"}, "etag": etag1})
        self.assertEqual(conflict.status_code, 409)
        body = conflict.get_json()
        self.assertEqual(body["state"], {"v": 1, "hello": "there"})
        self.assertEqual(body["etag"], etag2)

    def test_create_over_existing_also_conflicts(self):
        self.login()
        self.put("/api/state", {"state": {"v": 1}, "etag": None})
        again = self.put("/api/state", {"state": {"v": 1}, "etag": None})
        self.assertEqual(again.status_code, 409)

    def test_bad_input_is_400(self):
        self.login()
        self.assertEqual(self.put("/api/state", {"state": "not an object", "etag": None}).status_code, 400)

    def test_tts_validation_caching_and_origin_guard(self):
        # Requires Origin + X-Chess-Request header
        no_hdr = self.client.post("/api/tts", json={"text": "Hello"}, headers={"Origin": ORIGIN}, base_url=ORIGIN)
        self.assertEqual(no_hdr.status_code, 403)
        # Empty text rejected
        empty = self.client.post("/api/tts", json={"text": "   "}, headers=HEADERS, base_url=ORIGIN)
        self.assertEqual(empty.status_code, 400)
        # Stub synthesis so tests never touch network or audio
        orig = chesslab.synthesize_tts
        calls = []
        chesslab._tts_cache.clear()
        def fake_synth(text, voice_id, rate_str):
            calls.append((text, voice_id, rate_str))
            return b"ID3\x04fake-mp3-bytes"
        chesslab.synthesize_tts = fake_synth
        try:
            r1 = self.client.post(
                "/api/tts",
                json={"text": "Knight to f3.", "voice": "en-GB-RyanNeural", "rate": 1.15},
                headers=HEADERS,
                base_url=ORIGIN,
            )
            self.assertEqual(r1.status_code, 200)
            self.assertEqual(r1.mimetype, "audio/mpeg")
            self.assertEqual(r1.data, b"ID3\x04fake-mp3-bytes")
            self.assertIn("max-age=604800", r1.headers.get("Cache-Control", ""))
            self.assertEqual(calls, [("Knight to f3.", "en-GB-RyanNeural", "+15%")])
            # Repeat hits cache (both POST and GET streaming endpoint!)
            r2 = self.client.get(
                "/api/tts?t=Knight+to+f3.&v=en-GB-RyanNeural&r=1.15",
                headers={"Sec-Fetch-Site": "same-origin"},
                base_url=ORIGIN,
            )
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(r2.data, b"ID3\x04fake-mp3-bytes")
            self.assertEqual(len(calls), 1)
            # Cross-site GET rejected
            cross = self.client.get(
                "/api/tts?t=Hello",
                headers={"Sec-Fetch-Site": "cross-site"},
                base_url=ORIGIN,
            )
            self.assertEqual(cross.status_code, 403)
            # Unknown voice falls back safely to default
            r3 = self.client.post(
                "/api/tts",
                json={"text": "Castles kingside.", "voice": "invalid-voice", "rate": 5.0},
                headers=HEADERS,
                base_url=ORIGIN,
            )
            self.assertEqual(r3.status_code, 200)
            self.assertEqual(calls[-1], ("Castles kingside.", chesslab.DEFAULT_TTS_VOICE, "+40%"))
        finally:
            chesslab.synthesize_tts = orig
            chesslab._tts_cache.clear()

    def test_tts_stream_caches_only_on_full_completion(self):
        self.login()
        chesslab._tts_cache.clear()
        orig = chesslab.stream_tts_chunks

        def failing_stream(text, voice_id, rate_str):
            yield b"PART;"
            raise RuntimeError("synthesis dropped mid-stream")

        chesslab.stream_tts_chunks = failing_stream
        try:
            with self.assertRaises(Exception):
                resp = self.client.get(
                    "/api/tts?t=Hello&v=en-GB-RyanNeural&r=1.00",
                    headers={"Sec-Fetch-Site": "same-origin"},
                    base_url=ORIGIN,
                )
                resp.get_data()
            # A mid-stream failure must not leave a truncated entry cached.
            self.assertEqual(list(chesslab._tts_cache.values()), [])

            def ok_stream(text, voice_id, rate_str):
                yield b"PART;"
                yield b"MORE;"

            chesslab.stream_tts_chunks = ok_stream
            resp2 = self.client.get(
                "/api/tts?t=Hello&v=en-GB-RyanNeural&r=1.00",
                headers={"Sec-Fetch-Site": "same-origin"},
                base_url=ORIGIN,
            )
            self.assertEqual(resp2.get_data(), b"PART;MORE;")
            # Only a fully-received stream is cached, and the cached bytes are complete.
            self.assertEqual(list(chesslab._tts_cache.values()), [b"PART;MORE;"])
        finally:
            chesslab.stream_tts_chunks = orig
            chesslab._tts_cache.clear()

    def test_multiplayer_room_lifecycle(self):
        # Cross-origin POST rejected even though /api/rooms is open without owner login
        bad_origin = self.client.post("/api/rooms", json={"name": "Vinit"}, headers={"Origin": "https://evil.example", "X-Chess-Request": "1"}, base_url=ORIGIN)
        self.assertEqual(bad_origin.status_code, 403)

        # Create room without owner sign-in
        r_create = self.client.post(
            "/api/rooms",
            json={"name": "Vinit", "color": "white", "tc": "5+0", "allowTakebacks": True},
            headers=HEADERS,
            base_url=ORIGIN,
        )
        self.assertEqual(r_create.status_code, 200)
        c = r_create.get_json()
        code = c["code"]
        tok_w = c["token"]
        self.assertEqual(len(code), 6)
        self.assertEqual(c["color"], "w")
        self.assertEqual(c["room"]["status"], "waiting")
        self.assertNotIn("tokenHash", c["room"]["white"])

        # Unchanged or higher-version poll returns changed=False (monotonic guard against stale reads)
        r_poll = self.client.get(f"/api/rooms/{code}?v={c['room']['v']}", headers={"X-Room-Token": tok_w}, base_url=ORIGIN)
        self.assertEqual(r_poll.status_code, 200)
        self.assertFalse(r_poll.get_json()["changed"])
        r_ahead = self.client.get(f"/api/rooms/{code}?v={c['room']['v'] + 5}", headers={"X-Room-Token": tok_w}, base_url=ORIGIN)
        self.assertEqual(r_ahead.status_code, 200)
        self.assertFalse(r_ahead.get_json()["changed"])

        # Brother joins room as Black
        r_join = self.client.post(f"/api/rooms/{code}/join", json={"name": "Brother"}, headers=HEADERS, base_url=ORIGIN)
        self.assertEqual(r_join.status_code, 200)
        j = r_join.get_json()
        tok_b = j["token"]
        self.assertEqual(j["color"], "b")
        self.assertEqual(j["room"]["status"], "playing")

        # 3rd player cannot join full room
        r_full = self.client.post(f"/api/rooms/{code}/join", json={"name": "Intruder"}, headers=HEADERS, base_url=ORIGIN)
        self.assertEqual(r_full.status_code, 409)

        # Wrong-turn move rejected
        r_wrong_turn = self.client.post(
            f"/api/rooms/{code}/action",
            json={"type": "move", "uci": "e7e5", "san": "e5", "fenAfter": "rnbqkbnr/pppp1ppp/8/4p3/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 2"},
            headers={**HEADERS, "X-Room-Token": tok_b},
            base_url=ORIGIN,
        )
        self.assertEqual(r_wrong_turn.status_code, 409)

        # Invalid token rejected
        r_bad_tok = self.client.post(
            f"/api/rooms/{code}/action",
            json={"type": "resign"},
            headers={**HEADERS, "X-Room-Token": "wrong-token"},
            base_url=ORIGIN,
        )
        self.assertEqual(r_bad_tok.status_code, 403)

        # White plays 1. e4
        fen_e4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
        r_m1 = self.client.post(
            f"/api/rooms/{code}/action",
            json={"type": "move", "uci": "e2e4", "san": "e4", "fenAfter": fen_e4, "expectedPly": 0},
            headers={**HEADERS, "X-Room-Token": tok_w},
            base_url=ORIGIN,
        )
        self.assertEqual(r_m1.status_code, 200)
        self.assertEqual(r_m1.get_json()["room"]["turn"], "b")
        self.assertEqual(len(r_m1.get_json()["room"]["moves"]), 1)

        # Idempotent retry of same move after dropped mobile response succeeds without duplicating
        r_m1_dup = self.client.post(
            f"/api/rooms/{code}/action",
            json={"type": "move", "uci": "e2e4", "san": "e4", "fenAfter": fen_e4, "expectedPly": 0},
            headers={**HEADERS, "X-Room-Token": tok_w},
            base_url=ORIGIN,
        )
        self.assertEqual(r_m1_dup.status_code, 200)
        self.assertEqual(len(r_m1_dup.get_json()["room"]["moves"]), 1)
        self.assertEqual(r_m1_dup.get_json()["room"]["v"], r_m1.get_json()["room"]["v"])

        # Friendly takeback: White asks, Black accepts -> back to start position
        r_tb1 = self.client.post(f"/api/rooms/{code}/action", json={"type": "takeback_offer"}, headers={**HEADERS, "X-Room-Token": tok_w}, base_url=ORIGIN)
        self.assertEqual(r_tb1.status_code, 200)
        r_tb2 = self.client.post(f"/api/rooms/{code}/action", json={"type": "takeback_accept"}, headers={**HEADERS, "X-Room-Token": tok_b}, base_url=ORIGIN)
        self.assertEqual(r_tb2.status_code, 200)
        self.assertEqual(r_tb2.get_json()["room"]["moves"], [])
        self.assertEqual(r_tb2.get_json()["room"]["turn"], "w")

        # Draw offer + decline, then Black resigns
        self.client.post(f"/api/rooms/{code}/action", json={"type": "draw_offer"}, headers={**HEADERS, "X-Room-Token": tok_w}, base_url=ORIGIN)
        r_dec = self.client.post(f"/api/rooms/{code}/action", json={"type": "draw_decline"}, headers={**HEADERS, "X-Room-Token": tok_b}, base_url=ORIGIN)
        self.assertIsNone(r_dec.get_json()["room"]["drawOffer"])

        r_res = self.client.post(f"/api/rooms/{code}/action", json={"type": "resign"}, headers={**HEADERS, "X-Room-Token": tok_b}, base_url=ORIGIN)
        self.assertEqual(r_res.status_code, 200)
        self.assertEqual(r_res.get_json()["room"]["status"], "over")
        self.assertEqual(r_res.get_json()["room"]["result"], "1-0")

        # Rematch creates linked room with swapped colors; second player's simultaneous rematch returns same code cleanly
        r_rem = self.client.post(f"/api/rooms/{code}/action", json={"type": "rematch"}, headers={**HEADERS, "X-Room-Token": tok_w}, base_url=ORIGIN)
        self.assertEqual(r_rem.status_code, 200)
        rem = r_rem.get_json()
        self.assertEqual(rem["extra"]["rematchColor"], "b")
        self.assertEqual(rem["room"]["rematchCode"], rem["extra"]["rematchCode"])
        r_rem2 = self.client.post(f"/api/rooms/{code}/action", json={"type": "rematch"}, headers={**HEADERS, "X-Room-Token": tok_b}, base_url=ORIGIN)
        self.assertEqual(r_rem2.status_code, 200)
        self.assertEqual(r_rem2.get_json()["extra"]["rematchCode"], rem["extra"]["rematchCode"])
        self.assertIsNone(r_rem2.get_json()["extra"]["rematchToken"])


if __name__ == "__main__":
    unittest.main()
