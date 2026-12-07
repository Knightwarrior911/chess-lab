# Chess Lab maintenance

- New to this project? Read `HANDOFF.md` first (full context, commands, gotchas, open work).
- Start every session by reading `STATE.md`; update its "Current state" and append to its session log before finishing.
- `CONTRACT.md` is the module/API/data contract; `docs/SCREENS.md` is the screen spec. Keep both accurate when you change an API, route or data format.
- Frontend: vanilla ES modules in `public/`, no build step, CSP `script-src 'self' 'wasm-unsafe-eval'` (no inline scripts or handlers). iOS Safari standalone at 390×844 is the target; verify UI changes there (local server: `.venv\Scripts\python scripts\admin.py serve`, http://127.0.0.1:8790).
- Python: `.venv\Scripts\python.exe`. Tests: `.venv\Scripts\python -m unittest test_app -v` and `npm run test:js` (real Stockfish via node). Content: `npm run validate -- --engine` then `node scripts/validate_content.mjs --write-index` after adding lessons or courses.
- Never print or commit `data/`, `.env.cloud`, the access code or the Blob token. The server stores only the SHA-256 of the access code.
- Server writes go through `state.save_state(state, etag)` with If-Match; the client merges on 409 (`store.js`). Never blind-overwrite the Blob.
- Coach text comes from `public/js/explain.js` (rule-based, spoken aloud by `voice.js`): concrete pieces/squares, one idea per sentence, no engine jargon.
- After changing any cached asset, bump `VERSION` in `public/sw.js` so installed home-screen apps pick it up.
