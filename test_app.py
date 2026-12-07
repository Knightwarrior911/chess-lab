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
import state  # noqa: E402

HEADERS = {"Origin": ORIGIN, "X-Chess-Request": "1"}


class AppTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.original = state.LOCAL_PATH
        state.LOCAL_PATH = Path(self.folder.name) / "state-v1.json.gz"
        self.client = chesslab.app.test_client()

    def tearDown(self):
        state.LOCAL_PATH = self.original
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


if __name__ == "__main__":
    unittest.main()
