# Chess Lab

A private, single-owner chess trainer modelled on the chess.com app's offline features, hosted like `recomp-lab`: static app on the Vercel CDN, a small Flask API for progress backup in private Supabase storage, owner access code, iPhone home-screen app. No online multiplayer.

## Sections

- **Coach** — Coach Elias (one expert coach) teaches a curriculum from the rules to master strategy: narrated lessons with arrows, find-the-move, quizzes, tap-the-squares and play-it-out-vs-Stockfish steps; endless themed puzzle practice after each lesson; a coach game where he comments on every move by voice and text (classification badge, best-move arrow, take back & retry, hints, "what's the threat?", "explain position"); narrated game reviews; drills; master games (guess the move).
- **Bots** — ~80 bots from 250 to 3200 in Beginner → Engine tiers plus 29 legend bots that play from each legend's real opening repertoire. Challenge / Friendly / Custom assists, clocks, hints, takebacks, eval bar, chat. chess.com-style Game Review (accuracy, estimated rating, Brilliant…Blunder counts, eval graph, retry mistakes) and an analysis board with engine lines and a master-games explorer.
- **Real board** — two people play on a real chessboard, a fixed camera (phone or webcam) watches it and every move appears in the app; the game is saved for review. All on the device; no picture is stored or sent.
- **Puzzles** — ~130k Lichess puzzles (CC0) in rating bands and 70+ themes: rated (Glicko-2), Puzzle Rush (3 min, 5 min, survival), themes/custom difficulty, daily puzzle, mistake review, opening puzzles, stats.
- **Openings** — 59 courses covering every popular opening for both colours (lines with spoken notes, traps, plans), learn mode, practice from memory with spaced repetition, review queue, master-games explorer (~82k games) and the full named-opening catalogue (3,865 lines).

Engine: Stockfish 19 lite (single-threaded WASM, GPLv3) running on the phone.

## Layout

| Path | What |
| --- | --- |
| `public/` | The whole app (no build step). `js/` modules, `css/`, `data/` (puzzles, explorer, legends, masters, openings, lessons, bots) |
| `app.py`, `state.py` | Flask API: `/api/login`, `/api/logout`, `/api/session`, `/api/state` (GET/PUT with If-Match) |
| `scripts/` | `admin.py` (secrets/init/serve), data builders (`build_puzzles.py`, `build_openings.py`, `build_masters.py`), `validate_content.mjs`, icon/avatar generators |
| `CONTRACT.md`, `docs/SCREENS.md` | Module APIs, data formats, screen spec |

## Local development

```powershell
py -3 -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt chess zstandard requests Pillow
npm install
.venv\Scripts\python scripts\admin.py secrets   # once: .env.cloud + data/owner-access.txt
.venv\Scripts\python scripts\admin.py serve     # http://127.0.0.1:8790
.venv\Scripts\python -m unittest test_app -v
npm run test:js
node scripts/validate_content.mjs --engine      # lessons, courses, bots
node scripts/validate_content.mjs --write-index # after adding lessons/courses
```

Rebuilding data downloads the Lichess puzzle database (311 MB), the Lichess opening TSVs and pgnmentor player PGNs into `scripts/data_cache/`.

## Deployment

Vercel project `chess-lab` (framework Flask, region `bom1`), storage in Supabase (`~/app-storage/README.md`). Production env: `APP_STORE_URL`, `APP_STORE_ANON`, `APP_STORE_KEY`, `CHESS_ORIGIN` (exact production origin), `CHESS_ACCESS_HASH`, `CHESS_SESSION_SECRET` — values in ignored `.env.cloud`. Deploy with `npx vercel@latest deploy --prod --yes`. Bump `VERSION` in `public/sw.js` on every release.

On iPhone: open the URL in Safari → Share → Add to Home Screen. Progress lives on the device; Settings → Cloud backup → sign in with the access code (in ignored `data/owner-access.txt`) to back it up.
