# Chess Lab — handoff for the next AI

You are picking up a finished, deployed v1. Read this file fully, then `STATE.md` (live status + session log), `AGENTS.md` (rules), `CONTRACT.md` (module APIs, data formats, state shape) and `docs/SCREENS.md` (screen/route spec) before changing anything.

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
- `public/` = the whole app, static, served by the Vercel CDN. Vanilla ES modules, **no build step**, CSP `script-src 'self' 'wasm-unsafe-eval'` (no inline scripts/handlers, no external CDNs).
- `app.py` + `state.py` = Flask API only: `/api/health`, `/api/session`, `/api/login`, `/api/logout`, `/api/state` (GET/PUT with If-Match on the Blob; 409 returns server state for client merge). Security: exact host/Origin, `X-Chess-Request: 1` header on writes, signed `__Host-chess` cookie.
- Progress is local-first in `localStorage['chesslab:v1']` (`public/js/store.js`), synced to the Blob when signed in.
- Engine: Stockfish 19 lite single-threaded WASM (`public/js/engine/`), run in a Worker on the phone.
- Key modules: `board.js` (board, arrows, badges), `engine.js` (UCI wrapper, `botMove`, `strengthFor`), `analysis.js` (classification, `evaluateMove`, `reviewGame`), `explain.js` (rule-based coach text — the "coach brain"), `voice.js` (speechSynthesis), `puzzledb.js`, `explorer.js`, `catalog.js`, `router.js` (`frame()` helper), `main.js` (dynamic screen loading).
- Screens: `public/js/screens/{home,me,bots,game,review,analysis,coach,lesson,masters,puzzles,openings}.js`, CSS in `public/css/screens/`.

## 4. Data
| Path | Content | Source / builder |
|---|---|---|
| `public/data/puzzles/` | ~132k puzzles, 27 rating bands, 73 themes (`manifest.json` lists each theme's existing `bands`), 40 opening shards, `daily.json` | Lichess puzzle DB (CC0), `scripts/build_puzzles.py` |
| `public/data/openings/catalog.json` | 3,865 named openings | lichess chess-openings TSVs, `scripts/build_openings.py` |
| `public/data/openings/courses/` | 59 courses (277 lines, 65 traps) + `index.json` | hand-authored JSON |
| `public/data/explorer/` | master-games tree (81,807 games, 256 shards) | pgnmentor PGNs, `scripts/build_masters.py` |
| `public/data/legends/`, `public/data/masters/` | 29 legend opening books; 3,490 master games in 30 collections (`famous.json` = 10 classics) | same |
| `public/data/lessons/` | 32 units / 180 lessons + `index.json` | see §5 |
| `public/data/bots.json`, `public/img/bots/` | 79 bots + Coach Elias, SVG avatars | `scripts/make_avatars.mjs` |
| `public/data/tips.json`, `public/data/drills.json` | coach tips, drill positions | hand-authored |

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
.venv\Scripts\python -m unittest test_app -v       # 7 server tests
npm run test:js                                    # 60 JS tests (real Stockfish via node)
node scripts/validate_content.mjs --engine         # lessons, courses, bots (must be 0 errors / 0 warnings)
git add -A; git commit -m "..."; git push
npx vercel@latest deploy --prod --yes              # deploy (git push does not auto-deploy reliably)
```
Release checklist: bump `VERSION` in `public/sw.js` when cached assets change, run the three checks above, commit, push, deploy, then curl `/`, `/data/puzzles/manifest.json`, `/api/health` on production.

## 7. Gotchas already hit (don't repeat)
- `.vercelignore` / `.gitignore` must use root-anchored `/data/`; a bare `data/` silently excluded `public/data` from git and the deployment.
- `.env.cloud` has CRLF line endings. When scripting env values: `tr -d '\r\n'`, and add with `npx vercel@latest env add NAME production --value "$v" --force --sensitive`. Piping via stdin stored broken values.
- Vercel edge may serve a stale `/sw.js` briefly after deploy; `?x=1` shows the new one.
- `puzzledb.getPuzzles({theme})` only fetches bands listed in `manifest.themes[].bands` (some themes have gaps).
- Browser testing must be **silent**: the owner does not want sound on this machine. In test tabs, set `store.set('settings.sound', false)` and `store.set('settings.voice', false)` and stub `speechSynthesis.speak`.
- **Usage limits:** spawning many parallel subagents hit the account's 5-hour usage window twice. Work sequentially or with at most 1–2 agents; prefer cheap generator scripts over mass hand-authoring.

## 8. Quality notes / open work (prioritised)
1. Verify on the real iPhone: coach voice (enhanced voice recommended in iOS settings), layout, PWA install, offline behaviour.
2. Coach text (`explain.js`) is rule-based; improve variety and coverage using real samples (`reviewGame` over `famous.json` games plus bot-vs-bot games; pattern in `.scratch/integrator/samples.mjs`, a local ignored folder). Keep tests in `tests/js/explain.test.mjs` updated.
3. Generated lessons have shorter teaching text than hand-authored ones; enrich specs (more `intro`, `demos`, `quiz`, `plays`) and rebuild.
4. 16 opening-course lines were truncated at an illegal move during authoring; review lines under ~10 plies and extend them with correct theory.
5. Full end-to-end play-throughs of every bot tier, drills and master-game guessing on a phone have not been done by a human yet.

## 9. Owner preferences
- Concise, evidence-first reporting; state what was verified and what was not.
- Clean chess.com-like UI, no emoji in UI chrome.
- Never expose secrets in output; never commit `data/` or `.env*`.
- Update `STATE.md` (current state + session log) at the end of every session.
