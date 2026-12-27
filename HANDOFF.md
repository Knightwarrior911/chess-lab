# Chess Lab — handoff for the next AI

You are picking up a deployed app at **v10** (service worker `VERSION = 'v10'`; Settings shows "Chess Lab v10" at the bottom, read from the `?v=` on `main.js` in `index.html`). Read this file fully, then `STATE.md` (live status + session log), `AGENTS.md` (rules), `CONTRACT.md` (module APIs, data formats, state shape) and `docs/SCREENS.md` (screen/route spec) before changing anything.

## 1. What it is
A private, single-owner chess trainer for the owner's iPhone (Safari → Add to Home Screen), modelled on the chess.com app's offline features. Four sections only: **Coach**, **Bots**, **Puzzles**, **Openings**. No online multiplayer. The owner wants it exhaustive, "endless", clean chess.com-dark UI, chess.com-style hints/arrows/move classifications, and a spoken coach voice.

Sibling project with the same hosting pattern: `C:\Users\vinit\recomp-lab` (MacroFactor-style app). Do not modify it.

## 2. Where things are
| Item | Value |
|---|---|
| Local repo | `C:\Users\vinit\chess-lab` (Windows; bash available) |
| GitHub | private `Knightwarrior911/chess-lab`, branch `master` (`gh` is logged in) |
| Production | https://chess-lab-khaki.vercel.app |
| Vercel | project `chess-lab`, scope `knightwarrior911s-projects`, framework Flask, region `bom1`; CLI logged in as `knightwarrior911` |
| Blob | private store `chess-history` (`store_PVc303Xulr0lnmM3`, bom1, Production only); object `chess/state-v1.json.gz` |
| Production env | `BLOB_READ_WRITE_TOKEN`, `CHESS_ORIGIN`, `CHESS_ACCESS_HASH`, `CHESS_SESSION_SECRET` |
| Secrets (ignored, never print/commit) | `data/owner-access.txt` (owner sign-in code), `.env.cloud` (hash, session secret, Blob token, origin) |

## 3. Architecture (short)
- `public/` = the whole app, static, served by the Vercel CDN. Vanilla ES modules, **no build step**, CSP `script-src 'self' 'wasm-unsafe-eval'` (no inline scripts/handlers, no external CDNs; `media-src 'self' data: blob:` for coach audio).
- `app.py` + `state.py` = Flask API only: `/api/health`, `/api/session`, `/api/login`, `/api/logout`, `/api/state` (GET/PUT with If-Match on the Blob; 409 returns server state for client merge), `/api/tts` (see below). Security: exact host/Origin, `X-Chess-Request: 1` header on writes, signed `__Host-chess` cookie. `vercel.json` sets `maxDuration: 30` for `app.py`.
- Progress is local-first in `localStorage['chesslab:v1']` (`public/js/store.js`), synced to the Blob when signed in. Merges respect deletions and section resets (`tombstones`, `resetAt`); use `store.removeGame(id)` / `store.resetSection(section, value)` instead of raw writes. Import validates the backup and asks first. Sync stops on 401/4xx, backs off on 5xx, re-checks the session on `online`/`visibilitychange`, and flushes on `pagehide`.
- Engine: Stockfish 19 lite single-threaded WASM (`public/js/engine/`), run in a Worker on the phone.
  - `analyse()` accepts `depth` and `movetime` together (stops at whichever comes first) and refuses positions Stockfish cannot search (`fenProblem(fen)`: side not to move in check, touching kings, impossible piece counts). Stockfish 19 *exits* on those, which used to hang every later search.
  - A watchdog (20 s without engine output while a search or `isready` is pending) or a worker error rejects the search with `{crashed:true}` and rebuilds the worker.
  - Search budgets come from `searchBudget(kind, settings.analysis)` (`fast` | `strong` default | `deep`; kinds `live`, `move`, `review`, `hint`, `analysis`); screens call `budget(kind)` from `game.js`. Strong = depth 18–20 capped at 1–2.5 s. Measured on 80 grandmaster positions against a 10 s full-net reference: the old depth 10/12 recommended a move losing >5% win chance in 9%/6% of positions, ~1 s searches in about 1%. The 99 MB full net was not better than lite at equal time.
  - Play strength: `strengthFor(elo)` uses `UCI_Elo` with 400 ms below 2000, 1200 ms for 2000–2899 (UCI_Elo is calibrated at 120s+1s, so short searches play below the label), full strength at 2900+. Master/legend/engine bots in `bots.json` use `movetime: 1200`. Coach level (`coach.playRating`) runs 250–3200 and can be set in Settings → Coach strength.
- **Coach voice** (`public/js/voice.js` + `/api/tts` in `app.py`):
  - Neural TTS through `edge-tts` (in `requirements.txt`). `GET /api/tts` streams MP3 chunks with HTTP caching; `POST /api/tts` returns the whole MP3. Server keeps an in-memory LRU (96 entries), caps text at 900 chars, and only allows voices in `ALLOWED_TTS_VOICES` (default `en-GB-RyanNeural`; `LEGACY_VOICE_MAP` maps old ids).
  - `/api/tts` is in `OPEN_PATHS`: no sign-in needed (host/Origin checks still apply).
  - Client voices (`NEURAL_VOICES`): Ryan (default, "Elias"), Guy, Christopher, Sonia, Jenny. Playback uses one shared, gesture-unlocked `<audio>` element; `play()` is called synchronously inside the user gesture on iOS.
  - If the stream has not started playing within 3.8 s, it falls back to on-device `speechSynthesis` (gender-matched via `scoreDeviceVoice`). Settings also offers an explicit `Instant (0 ms · On-Device)` voice.
  - Captions/coach text render even when audio is off; `Speaking` shows only after `onplaying`/`onstart`, otherwise `Tap to hear`. `readPause` waits for playback to finish; lessons, openings and review prefetch upcoming lines.
- UI: default **Warm Light** theme with Soft Dark / Auto (`settings.theme`, applied in `main.js` `resolveTheme`); separate board themes (`settings.boardTheme`). Home is a 4-step daily flow (Learn → Warm up → Openings → Play) plus a 6-tool Explore directory. Play Coach commentary sits in a dock directly above the board (`.play-coach-dock` in `game.js`).
- Service worker (`public/sw.js`): precaches every app module, CSS file and core data file (`tests/js/sw.test.mjs` fails if a module is missing from the list); network-first for HTML and app JS/CSS, cache for data/engine, never caches `/api/`. `main.js` reloads the page on `controllerchange` so a new deploy takes over.
- Key modules: `board.js` (board, arrows, badges), `engine.js` (UCI wrapper, `botMove`, `strengthFor`, `fenProblem`, `searchBudget`), `analysis.js` (classification, `evaluateMove`, `reviewGame`), `explain.js` (rule-based coach text — the "coach brain"; `see()` values the king at 20000 so it never "recaptures" into a defended square), `voice.js` (neural TTS + device fallback), `sound.js`, `ui.js`, `puzzledb.js`, `explorer.js`, `catalog.js`, `router.js` (`frame()` helper), `main.js` (dynamic screen loading, theme, SW registration).
- Screens: `public/js/screens/{home,me,bots,game,review,analysis,coach,lesson,masters,puzzles,openings}.js`, CSS in `public/css/screens/`.

## 4. Data
| Path | Content | Source / builder |
|---|---|---|
| `public/data/puzzles/` | ~132k puzzles, 27 rating bands, 73 themes (`manifest.json` lists each theme's existing `bands`), 40 opening shards, `daily.json` | Lichess puzzle DB (CC0), `scripts/build_puzzles.py` |
| `public/data/openings/catalog.json` | 3,865 named openings | lichess chess-openings TSVs, `scripts/build_openings.py` |
| `public/data/openings/courses/` | 59 courses (277 lines, 65 traps) + `index.json` | hand-authored JSON |
| `public/data/explorer/` | master-games tree (81,807 games, 256 shards) | pgnmentor PGNs, `scripts/build_masters.py` |
| `public/data/legends/`, `public/data/masters/` | 29 legend opening books; 3,490 master games in 30 collections (`famous.json` = 10 classics) | same |
| `public/data/lessons/` | 32 units / 180 lessons + `index.json` (includes `hasPlay` per lesson so drills load without fetching every lesson) | see §5 |
| `public/data/bots.json`, `public/img/bots/`, `public/img/coach.svg` | 91 bots + Coach Elias, studio-style SVG avatars | `scripts/make_avatars.mjs` |
| `public/data/tips.json` | coach tips | hand-authored |
| `public/data/beat1500.json` | 25 drills in 5 skills against the human bots above 1500, plus a plan per bot | positions from real games and Lichess puzzles, checked by `validate_content.mjs` |
| `public/data/drills.json` | 42 validated classic drills across 5 categories | hand-authored, checked by `validate_content.mjs` |

Downloads for rebuilding go to ignored `scripts/data_cache/` (puzzle DB is 311 MB).

## 5. Lessons — how to add/edit
- Hand-authored units: u01–u05, u09–u10, u17, u25–u26 (JSON edited directly).
- Generated units: u06–u08, u11–u16, u18–u24, u27–u32 from specs in `scripts/lessons/{a_fundamentals,b_tactics,c_endgames,d_strategy}.mjs` via `scripts/build_lessons.mjs`. Exercises are real Lichess puzzles (legal + engine-verified); intros/demos/quizzes/play positions come from the spec.
- After any lesson/course change:
  ```
  node scripts/build_lessons.mjs            # only if specs changed (rebuilds all generated units deterministically)
  node scripts/validate_content.mjs --engine
  node scripts/validate_content.mjs --write-index
  ```
- All `say`/notes text is spoken by TTS: plain sentences, moves in prose, no SAN/symbols.

## 6. Commands
```powershell
.venv\Scripts\python scripts\admin.py serve        # local app + API at http://127.0.0.1:8790 (local store in data/)
.venv\Scripts\python -m unittest test_app -v       # 9 server tests (incl. /api/tts streaming cache)
npm run test:js                                    # 107 JS tests (real Stockfish via node, store merge, voice, SW precache list)
node scripts/validate_content.mjs --engine         # lessons, courses, bots (must be 0 errors / 0 warnings)
git add -A; git commit -m "..."; git push
npx vercel@latest deploy --prod --yes              # deploy (git push does not auto-deploy reliably)
```
Release checklist: when cached assets change, bump `VERSION` in `public/sw.js` **and** the `?v=N` query strings in both `public/index.html` and the `sw.js` precache list (all 10 now; the Settings footer shows this number). Run the three checks above, commit, push, deploy, then curl `/`, `/data/puzzles/manifest.json`, `/api/health` on production.

## 7. Gotchas already hit (don't repeat)
- `.vercelignore` / `.gitignore` must use root-anchored `/data/`; a bare `data/` silently excluded `public/data` from git and the deployment.
- `.env.cloud` has CRLF line endings. When scripting env values: `tr -d '\r\n'`, and add with `npx vercel@latest env add NAME production --value "$v" --force --sensitive`. Piping via stdin stored broken values.
- Vercel edge may serve a stale `/sw.js` briefly after deploy; `?x=1` shows the new one.
- `puzzledb.getPuzzles({theme})` only fetches bands listed in `manifest.themes[].bands` (some themes have gaps).
- Browser testing must be **silent**: the owner does not want sound on this machine. In test tabs, set `store.set('settings.sound', false)` and `store.set('settings.voice', false)`, stub `speechSynthesis.speak`, and stub `HTMLMediaElement.prototype.play` (neural voice plays through `<audio>`).
- **Usage limits:** spawning many parallel subagents hit the account's 5-hour usage window twice. Work sequentially or with at most 1–2 agents; prefer cheap generator scripts over mass hand-authoring.
- `*MultilingualNeural` edge-tts voices took 11–20 s per request on Vercel versus about 1.3 s for single-language voices (`en-GB-RyanNeural`, `en-US-GuyNeural`). Keep the voice list single-language.
- iOS audio: never set `audio.muted = true` in the unlock path (it caused silent "Speaking"), never call `speechSynthesis.cancel()` immediately before `speak()` (iOS drops the utterance), and start playback synchronously inside the tap handler.
- Cache busting: CSS/JS were once served stale after deploys; that is why app assets are network-first, `no-cache` headers are set in `vercel.json`, and `index.html` carries `?v=N`.
- Stockfish 19 terminates on impossible FENs that `validateFen` accepts. Every FEN entry point (Analysis load/URL/PGN header, Bots "Start from Position", `/play?fen=`) uses `fenProblem()`; keep it that way for new ones.
- `/api/tts` must only cache a stream that completed; a cut-off stream used to be cached and served for 7 days.
- Headless browser checks: `tab.addInitScript` needs a string; stub `HTMLMediaElement.prototype.play`, `speechSynthesis.speak` and set `window.AudioContext = undefined` there, before the app loads. Board squares have no DOM nodes; click by coordinates from `.board-promo-layer`'s rect, and re-read the rect after every move (the board shifts when the coach bubble resizes).
- In-game arrows are a saved preference (`settings.arrowBest` / `arrowSecond` / `arrowThreats`, `ARROW_PREFS` in `ui.js`), not a per-game assist. Settings → Arrows, the setup sheet and the in-game Options sheet all write the same keys, and `refreshAnnotations()` in `game.js` is the only place game arrows are drawn; route any new arrow through `arrowOn(key)`. Per-game arrow assists (v9) reset on every new game and were overridden by Friendly mode, which is why arrows "came back" after being switched off. Explicit requests (third Hint tap, "What's the threat?") still draw their arrow.

## 8. Quality notes / open work (prioritised)
1. Verify on the real iPhone: coach latency at Analysis strength Strong (each move waits for a ~1 s search on top of the bot's think time; review takes about 1 s per move), neural coach voice (start latency, fallback to the on-device voice, no silent "Speaking"), Warm Light and Soft Dark layouts, PWA install, offline launch after one online visit, update-on-deploy reload.
2. `/api/tts` is unauthenticated, so anyone who can reach the host can use it as a TTS proxy (900 chars per request). Consider requiring the owner session or adding rate limiting if abuse appears.
3. Coach text (`explain.js`) is rule-based; improve variety and coverage using real samples (`reviewGame` over `famous.json` games plus bot-vs-bot games; pattern in `.scratch/integrator/samples.mjs`, a local ignored folder). Keep tests in `tests/js/explain.test.mjs` updated.
4. Generated lessons have shorter teaching text than hand-authored ones; enrich specs (more `intro`, `demos`, `quiz`, `plays`) and rebuild.
5. 16 opening-course lines were truncated at an illegal move during authoring; review lines under ~10 plies and extend them with correct theory.
6. Full end-to-end play-throughs of every bot tier, drills, the Home daily flow and master-game guessing on a phone have not been done by a human yet.

## 9. Owner preferences
- Concise, evidence-first reporting; state what was verified and what was not.
- Clean chess.com-like UI, no emoji in UI chrome. Default theme is Warm Light.
- Never expose secrets in output; never commit `data/` or `.env*`.
- Update `STATE.md` (current state + session log) at the end of every session.
