# Chess Lab — build contract (shared by every module)

Private single-owner chess-training PWA for an iPhone (Safari → Add to Home Screen), a clean reverse-engineering of the chess.com app's **offline** features: **Coach**, **Bots**, **Puzzles**, **Openings**. No online multiplayer. Same hosting pattern as `C:\Users\vinit\recomp-lab` (Flask on Vercel `bom1`, private Vercel Blob snapshot, owner access code), except the whole app shell + data is static in `public/` (Vercel CDN) and Flask only serves `/api/*` (progress sync).

Repo: `C:\Users\vinit\chess-lab` (git, branch `master`). Node 24 and `node_modules` (chess.js 1.4.0, stockfish 19.0.1) installed; Python venv `.venv` (Flask, python-chess, zstandard, requests).

## Hard rules
- **No build step.** Vanilla ES modules, `<script type="module" src="/js/main.js">`. Imports use absolute paths (`/js/board.js`). CSP: `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; media-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`. No inline scripts, no inline event handlers, no external CDNs/fonts at runtime.
- Must work in **iOS Safari 17+ standalone** at a 390×844 viewport, one-handed, touch only (no hover-dependent UI, no right-click). Inputs ≥16px font (avoid focus zoom). Respect safe-area insets.
- chess.js: `import { Chess, validateFen, SQUARES } from '/js/vendor/chess.js'`. Note chess.js only writes an en-passant square in FEN when an ep capture is legal.
- Stockfish: `new Worker('/js/engine/stockfish-19-lite-single.js')` (UCI over postMessage; `.wasm` sits next to it). Single-threaded, no COOP/COEP needed.
- Each module owns only its files (listed per owner below). Do not edit files you do not own; if you need a change in another module, work around it in your own file and note it in your final report.
- Clean, chess.com-like dark UI. No emoji in UI chrome. Text glyphs for move classifications (`!!`, `!`, `★`, `?!`, `?`, `??`) are fine.

## Design tokens (chess.com dark theme look) — defined in `public/css/app.css`
```
--bg:#302e2b; --bg-deep:#262421; --panel:#262522; --surface:#3c3a37; --surface-2:#454341; --line:#4b4847;
--text:#ffffff; --text-2:#c3c2c1; --muted:#989795;
--green:#81b64c; --green-dark:#45753c; --green-text:#ffffff;   /* primary button: green with 4px darker bottom border */
--board-light:#ebecd0; --board-dark:#739552; --hl-light:#f5f682; --hl-dark:#b9ca43; --sel:rgba(255,255,51,.5);
--arrow-g:#96bc4b; --arrow-o:#ffaa00; --arrow-r:#e8534b; --arrow-b:#4ea5f0; --arrow-y:#f2c94c;
--c-brilliant:#26c2a3; --c-great:#749bbf; --c-best:#81b64c; --c-excellent:#81b64c; --c-good:#95b776; --c-book:#d5a47d;
--c-inaccuracy:#f7c631; --c-mistake:#ffa459; --c-miss:#ff7769; --c-blunder:#fa412d;
--radius:10px; --font: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
```
Classification badge glyphs: brilliant `!!`, great `!`, best `★`, excellent `✓`, good `✓` (lighter), book `▤` (or "B"), inaccuracy `?!`, mistake `?`, miss `✕`, blunder `??`.

## File ownership
| Owner | Files |
|---|---|
| Infra | `app.py`, `state.py`, `scripts/admin.py`, `test_app.py`, `requirements.txt`, `vercel.json`, `.vercelignore`, `.gitignore`, `public/manifest.webmanifest`, `public/sw.js`, `public/icons/*`, `public/js/store.js`, `public/js/voice.js` |
| BoardUI | `public/js/board.js`, `public/js/sound.js`, `public/js/ui.js`, `public/css/app.css`, `public/img/pieces/**`, `public/dev/board.html`, `public/dev/board-dev.js` |
| Engine | `public/js/engine.js`, `public/js/analysis.js`, `public/js/explain.js`, `tests/js/*.test.mjs` (engine/analysis/explain tests) |
| Data | `scripts/build_*.py`, `scripts/data_cache/` (gitignored downloads), `public/data/puzzles/**`, `public/data/openings/catalog.json`, `public/data/explorer/**`, `public/data/legends/**`, `public/data/masters/**`, `public/js/catalog.js`, `public/js/explorer.js`, `public/js/puzzledb.js` |
| Bots content | `public/data/bots.json`, `public/img/bots/*.svg`, `public/img/coach.svg` |
| Lessons content (4 owners by unit range) | `public/data/lessons/<lessonId>.json`, `public/data/lessons/units/<unitId>.json` |
| Openings content (2 owners) | `public/data/openings/courses/<courseId>.json` |
| Shell (wave 2) | `public/index.html`, `public/js/main.js`, `public/js/router.js`, `public/js/screens/home.js`, `public/js/screens/me.js`, `public/css/screens/shell.css`, `public/css/screens/phone.css` (phones only, loaded last), `public/data/tips.json` |
| Play (wave 2) | `public/js/screens/bots.js`, `public/js/screens/game.js`, `public/js/screens/review.js`, `public/js/screens/analysis.js`, `public/js/plan.js`, `public/js/controls.js`, `public/js/goal.js`, `public/css/screens/play.css` |
| Coach (wave 2) | `public/js/screens/coach.js`, `public/js/screens/lesson.js`, `public/js/screens/masters.js`, `public/css/screens/coach.css`, `public/data/drills.json` |
| Puzzles (wave 2) | `public/js/screens/puzzles.js`, `public/js/glicko.js`, `public/css/screens/puzzles.css` |
| Openings (wave 2) | `public/js/screens/openings.js`, `public/css/screens/openings.css` |
| Integrator (me) | `CONTRACT.md`, `README.md`, `STATE.md`, `AGENTS.md`, `package.json`, `scripts/validate_content.mjs`, `public/data/lessons/index.json`, `public/data/openings/courses/index.json` (generated by validator `--write-index`) |

## Module APIs

### `/js/ui.js` (BoardUI)
```js
export function h(tag, attrs?, ...children)     // hyperscript: attrs {class, style, onclick, dataset, ...}; children strings/nodes/arrays/null
export function toast(text, {kind:'info'|'good'|'bad', ms=2200}?)
export function sheet({title, body:Node, actions:[{label, kind:'primary'|'secondary'|'danger', onClick}]}) → {close()}   // bottom sheet
export function confirmDialog(text, {ok='OK', cancel='Cancel'}?) → Promise<boolean>
export function segmented(options:[{value,label}], value, onChange) → Node
export function toggle(label, checked, onChange) → Node
export function avatar(src, size=40) → Node
export function badge(kind) → Node   // move-classification pill with glyph + color
export function progressRing(pct, size) → Node
export function icon(name) → SVG Node  // inline-SVG icon set: home, coach, bot, puzzle, book, user, back, flip, hint, undo, redo, play, pause, settings, star, flame, trophy, clock, check, close, chevron, mic, volume, volume-off, lightbulb, analysis, share, search, lock, refresh, flag, handshake, first, prev, next, last
export function pieceUrl(code) → '/img/pieces/cburnett/wK.svg'   // the only place that knows where the pieces are
export function sideKing(side) → Node                            // king(s) for a 'white' | 'black' | 'random' colour choice
export const CLASSIFICATIONS  // { brilliant:{label:'Brilliant', glyph:'!!', color:'var(--c-brilliant)'}, great, best, excellent, good, book, inaccuracy, mistake, miss, blunder }
```
CSS component classes in app.css: `.btn` `.btn-primary` (chess.com green, chunky bottom border) `.btn-secondary` `.btn-ghost` `.card` `.list` `.list-item` `.chip` `.chip.active` `.screen` `.screen-header` (back button + title) `.tabbar` `.pill` `.muted` `.grid-2` `.stat` `.eval-bar` `.move-list` `.player-strip` `.coach-bubble`.

### `/js/board.js` (BoardUI)
```js
export class Board {
  constructor(el, {
    fen = startFEN, orientation = 'white', interactive = 'white'|'black'|'both'|'none',
    showCoords = true, showLegal = true, animationMs = 160, autoQueen = false,
    onMove: ({from, to, promotion}) => boolean | Promise<boolean>,  // called on user move attempt that is LEGAL in current fen; return false to snap back
    onSquareTap?: (square) => void,   // for tap-squares exercises (fires in interactive 'none' too)
  })
  get fen()
  setPosition(fen, {animate = true, lastMove = null /* [from,to] */} = {})
  playMove({from, to, promotion}, {animate = true}) // programmatic move from current position; updates lastMove highlight; returns chess.js move or null
  setOrientation(color); flip(); get orientation()
  setInteractive(mode)
  setArrows([{from, to, color: 'g'|'o'|'r'|'b'|'y', opacity?}])   // replaces all arrows; knight moves drawn as L-shaped arrows like chess.com
  setMarks([{square, color: 'g'|'o'|'r'|'b'|'y'|'sel'}])          // translucent square fills
  setBadge(square, kind | null)        // classification badge (top-right corner of square) — one badge at a time
  pulse(square)                         // brief hint pulse
  setLastMove(from, to)
  clearAnnotations()                    // arrows + marks + badge
  resize()                              // called on window resize automatically
  destroy()
}
export const START_FEN
```
`setOverlay(board, onPosition)` stacks a second board on top (plan mode); it follows the orientation, and `onPosition` fires when the board underneath changes.
2D and 3D: every `Board` puts a 2D | 3D switch in the `.screen-header-right` of its screen, as soon as it is on the page; a new board screen only needs that header. `board3DOn()` and `setBoard3D(on)` read and set it (`settings.boardTheme`, with the last 2D colours kept in `settings.last2dBoardTheme`); nothing else should write those keys except the theme picker in Settings. `board3d.js` draws on a WebGL canvas that is shared between screens and never enters the page, and copies each frame to the visible 2D canvas: WebKit shows an empty board when a used WebGL canvas moves to another screen.
Pieces: one set for the whole app (cburnett, identical to Lichess), at `/img/pieces/cburnett/{wK,wQ,wR,wB,wN,wP,bK,...}.svg`; always build the address with `pieceUrl(code)`. Tap-to-move and drag-to-move both supported; promotion picker overlay (unless autoQueen). Coordinates inside edge squares like chess.com.

### Playing screens: `/js/controls.js`, `/js/plan.js`, `/js/goal.js` (Play)
Every playing mode offers the same things in the same place. Build new modes from these, never a private copy.
```js
// controls.js
export function playBar({plan, options, hint, takeback, back, forward}) → {el, sync({hint, takeback, back, forward, hintLabel})}   // plan = createPlanMode(); leave a handler out to drop that button
export function showVerdict(card, {kind, title, san, text, note, actions})   // the card after a move: badge, reason, Show better / Show why / Take back
export function optionsSheet({buttons, flip, toggles, meta})                 // the Options sheet
export function renderMoveList(...) ; export function moveTrail({board, canBrowse, onView})   // move list; list plus back/forward through what was played
// plan.js
export function createPlanMode({board, screenEl, backLabel, getState, onEnter, onExit, onChange}) → {el, enter, exit({playFirst}), toggle, step, reset, active, plies, cursor, fen, destroy}
   // getState() → {fen, lastMove, canCommit?, commitColor?, onCommit?(move)}
export function createCoachLinePlayer(...)                                   // a demonstrated line, with Pause / Replay / Back
// goal.js — rules for playing a position out to 'mate' | 'win' | 'draw' | 'promote' | 'solid' (last maxMoves without falling 1.5 pawns behind)
export const GOAL_LABEL ; export function goalAtGameEnd / goalAfterStudent / goalAfterReply → {ok, ...} | null
```
- Plan mode has its **own board laid over the live one**. It never moves, locks or restores the live board, so it can open at any moment (opponent thinking, hint loading, after the end) and leaving it cannot freeze anything. A planned move is played only if the position is still the one it was planned on.
- Plan and demonstrations open under the board, in place of the text and buttons there. The board never moves or resizes.
- Exceptions on purpose: Puzzle Rush has no help; opening practice and master games have no Takeback (nothing is on the board to take back); puzzles have no evaluation bar or arrows (they would give the answer away); the analysis board has no Plan (it already moves both sides freely).

### `/js/sound.js` (BoardUI)
`export const sound = { play(kind), setEnabled(bool), unlock() }` kinds: `move capture check castle promote start end illegal correct wrong notify tick`. Synthesised with WebAudio (no copyrighted samples). `export function soundForMove(chessJsMove, inCheckAfter)` → kind.

### `/js/engine.js` (Engine)
All scores are **from White's perspective**: `{cp: number}` or `{mate: number}` (mate > 0 = White mates).
```js
export class Engine {
  static shared()                              // app-wide singleton (lazy init)
  async ready()
  async analyse(fen, {depth, movetime, multipv = 1, onInfo}) → { bestmove: uci, lines: [{multipv, depth, score, pv: [uci], san: [san]}] }
     // depth and movetime combine (stops at the first); neither → depth 14.
     // a new analyse() call cancels any in-flight one (rejects it with {cancelled:true});
     // impossible FENs reject with {invalid:true, message}; a dead/stalled worker rejects with {crashed:true} and is rebuilt
  stop()
  newGame()
}
export function scoreToWin(score) → 0..100   // White win% (lichess formula 50+50*(2/(1+exp(-0.00368208*cp))-1); mate → 100/0)
export function formatScore(score) → '+1.3' | '-0.4' | 'M3' | '-M2'
export async function botMove(fen, bot, {plyCount, history /* SAN[] */}) → {uci, san, from, to, promotion, source:'book'|'engine'|'random'}
export function fenProblem(fen) → string | null   // why Stockfish cannot search this FEN (validateFen + side not to move in check, touching kings, piece counts)
export function searchBudget(kind /* 'live'|'move'|'review'|'hint'|'analysis' */, level /* 'fast'|'strong'|'deep' */) → {depth, movetime?}
```
`bot` is a bots.json bot object. `bot.engine` params semantics:
- `uciElo` (1320–3190): use `UCI_LimitStrength true` + `UCI_Elo`, search `movetime` (default 400 ms).
- `human: true, elo` (every bot below 2000, the coach below 2000, all `human` category bots): `/js/human.js` `humanMove()`. One multi-line search records each root move's score per depth; the bot plays what a player of that `elo` would have seen (calculation depth, misjudgement, occasional lapse). `safe` in `LEVELS` is the depth every candidate is always checked to: a move seen to lose more than 1.3 pawns there is never played (fractions blend two depths; 0 = no check). A root move that leaves the listed lines is worth at most the worst line still listed, never its earlier score. Judge changes by blunder rate next to real players of the same rating, not by match results alone plus its `traits` (`attack`, `trade`, `quiet`, `pawns`, `queen`, about -1.5…1.5). `speed` scales thinking time. `resigns: true` lets it resign when about a queen down after move 20. A mate in one is always played.
- `bot.repertoire` (`{white: ["d4 d5 Bf4"], black: [...]}`, canonical SAN) is followed before the book while the game matches a line. `botMove` returns `{uci, san, from, to, promotion, source, thinkMs?, resign?}`.
- `full: true` → full strength, `movetime` (default 1000).
- `depth: n` → full strength, fixed depth (the opponent in drills and lesson exercises).
- `thinkMs: [min, max]` artificial delay range (applied by caller UI, not engine.js).
- `bot.book = {type: 'explorer'|'legend'|'none', id?, depth: plies, minGames}`: while `plyCount < depth`, choose a book move weighted by game count (legend book first, then explorer), ignoring moves with fewer than `minGames` games; fall back to engine when out of book.

### `/js/analysis.js` (Engine)
```js
export function winPct(score, color) → 0..100 for that color
export function classify({ played, best, evalBefore, evalAfter, secondBestEval, fenBefore, isBook, prevOpponentClass }) → kind
export async function evaluateMove(fenBefore, uci, {depth = 12, isBook}) → { kind, evalBefore, evalAfter, best: {uci, san, pv: [uci], score}, wpLoss, explanation }   // live coach feedback; explanation from explain.js
export async function reviewGame({ moves /* SAN[] */, startFen = START, depth = 12, onProgress(i, n), signal }) → Review
// Review = { moves: [{ ply, color, san, uci, fenBefore, fenAfter, evalBefore, evalAfter, best: {uci, san, pv}, kind, wpLoss, explanation }],
//            accuracy: {white, black}, counts: {white: {kind: n}, black: {...}}, rating: {white, black},
//            evalGraph: [White win% per ply incl. start], keyMoments: [ply indexes], opening: {eco, name} | null }
export const KINDS = ['brilliant','great','best','excellent','good','book','inaccuracy','mistake','miss','blunder']
```
Classification (expected points = win%/100 for the mover, loss = best − played): best = engine top move (or loss ≤ 0.0); excellent ≤ .02; good ≤ .05; inaccuracy ≤ .10; mistake ≤ .20; blunder > .20; **miss** = opponent just erred (their move was mistake/blunder) and the mover failed to punish (loss ≥ .10 relative to best) without the move itself being a blunder in absolute terms; **great** = only good move (best and second-best is ≥ .15 worse) or turns losing→drawn / drawn→winning; **brilliant** = best/excellent move that sacrifices material (moved piece left en prise by SEE or material given up in the PV) while resulting position ≥ 50% for mover and not already ≥ 97% before; **book** = position after the move is in the openings catalog/explorer and ply ≤ 30. Accuracy per move = 103.1668·exp(−0.04354·(wpBefore−wpAfter)) − 3.1669 (clamped 0–100), game accuracy = harmonic/weighted mean like lichess. Rating estimate = monotone map from accuracy (e.g. 50%→400 … 95%→2700).

### `/js/tactics.js`, `/js/strategy.js`, `/js/explain.js` (Engine) — the coach's brain (rule-based, no LLM)
```js
// tactics.js — what is on the board
export function see(fen, square) → number                       // exchange value for the side to move capturing on square (pins and king legality respected)
export function hanging(fen, color) → [{square, piece, value}]
export function readLine(fen, pv, prev?) → { steps, delta, mate, mateBy, findings: [{tag, ply, san, proven, …squares}], won, lost }
   // tactics in a line for the side to move, best explanation first; proven = the line itself cashes it in
export function motifs(fen, pv) → string[]                      // Lichess theme keys + mateThreat, hangingPiece
export function bestShot(fen) → {uci, san, value, mate} | null  // strongest immediate shot, static
// strategy.js — quiet moves
export function quietPurpose(fen, move, pv, prev?) → {tag, text} | null
export function quietDamage(fen, move, replyPv) → {tag, text} | null
export function plans(fen, color) → [{score, tag, text}]
// explain.js — words
export function explainMove({ fenBefore, uci, kind, best, evalBefore, evalAfter, color, replyPv, secondBest, prev }) → { text, short, arrows, marks, tag, cause, lesson, fault }
   // prev = the move before, {to, captured}. cause = key of HABITS (bad moves only), lesson = its tip
   // fault = what is wrong with the move without naming the better one (use it wherever the student may try again)
export const HABITS                                              // cause → {name, tip}
export function threats(fen, line?) → { text, arrows, marks, threatUci, pv }   // line = engine {pv, score} for the null-move position; static scan without it
export function describePosition(fen, score?, {color, student, best}?) → { text, items: [{label, value}], plans }
export function hints(fen, {uci, pv, score, prev}) → [ {text, marks}, {text, marks}, {text, marks, arrows} ]
export function flipPerspective(text) → string                   // mover's view → opponent's view
export function spokenSan(san) → 'knight to f3' | …
```
Text is written to the player who moved ("your knight", "their king"). Text style: warm, concrete pieces and squares, one idea per sentence. `coach.mistakes[id].cause` stores the cause, so the coach can name habits that repeat.

### `/js/store.js` (Infra) — local-first progress with cloud sync
```js
export const store = {
  get(path /* 'puzzles.rating' */), set(path, value), update(path, fn /* old => new */),
  subscribe(fn) → unsubscribe, 
  signedIn(): boolean, signIn(code) → Promise<boolean>, signOut(),
  syncNow() → Promise, syncStatus(): 'off'|'idle'|'syncing'|'error',
  exportJSON() → string, importJSON(str)
}
```
Persists to `localStorage['chesslab:v1']` (debounced 250 ms). Every `set/update` stamps `updatedAt[topLevelSection] = Date.now()`. When signed in, debounced (3 s) `PUT /api/state` with `{state, etag}` and on app start `GET /api/state`; on 409 the server returns `{state, etag}` and the client merges (per top-level section newest `updatedAt` wins, except `puzzles.log`, `games` and `lessons` which union by id keeping the newer entry) then retries. State shape (owners may add keys under their section; never rename):
```js
{ v: 1, updatedAt: {section: ms},
  settings: { sound: true, voice: true, voiceName: null, voiceRate: 1.0, captions: true, coords: true, legal: true, autoQueen: false, evalBar: true, boardTheme: 'green', moveFeedback: true, analysis: 'strong' /* fast|strong|deep */, arrowBest: false, arrowSecond: false, arrowThreats: false /* in-game arrows, all modes but Challenge */ },
  profile: { name: 'You', createdAt },
  puzzles: { rating: {r: 800, rd: 350, vol: 0.06}, history: [[ms, r]], log: { [id]: {ms, ok: bool, r: ratingAfter, t: seconds, mode} },
             failed: [id], themes: { [theme]: [attempts, solved] }, daily: { [yyyy-mm-dd]: {id, ok} }, streak: {cur, best, last},
             focusHistory: [{ms, total, clean, reviewed, recalled}], // last 30 completed workouts, oldest first
             rush: { '3': best, '5': best, survival: best }, rushHistory: [[ms, mode, score]] },
  games: [ { id, ms, mode: 'bot'|'coach'|'opening'|'drill', opp: {id, name, elo}, color, result: '1-0'|'0-1'|'1/2-1/2'|'*', reason, startFen?, moves: [SAN], tc?, review?: {accuracy: {white, black}, counts, rating} } ],   // newest first, cap 500
  bots: { [botId]: { w, l, d, last } },
  coach: { playRating: 800 /* 250–3200 */, games: 0, lastLesson: null, assists: {...} },
  lessons: { [lessonId]: { done: bool, ms, step, best } },
  openings: { [courseId]: { lines: { [lineId]: { seen: bool, srs: {reps, ease, interval, due} } }, fav: bool } },
  masters: { [gameId]: { ms, score, total } }
}
```

### `/js/voice.js` (Infra) — coach voice & visual text events
```js
export const voice = {
  NEURAL_VOICES,                    // curated HD neural voices served by POST /api/tts
  unlock(),                         // call inside the first user gesture (unlocks WebAudio + speechSynthesis for iOS)
  speak(text, {interrupt = true, onend, inline = false, forceCaption = false}) → Promise<void>,
  readPause(text, {inline = true, minMs, msPerWord, maxMs, extraMs}) → Promise<void>, // speaks when enabled; waits reading time when muted
  prefetch(text),                   // warms neural audio cache for upcoming steps
  subscribe(fn) → unsubscribe,      // live {speaking, loading, enabled, captions, text, source, inline, forceCaption}
  get state(), get history(),
  stop(), dismissCaption(), get speaking(), get enabled(),
  voices() → [{id, name, lang, quality, style}], setVoice(idOrName), setRate(r), setEnabled(bool), setCaptions(bool),
  canListen: boolean, listen({onResult(text, final), onEnd}) → stop()
}
```
Uses `POST /api/tts` (Microsoft Edge Neural voices via `edge-tts`, default `en-US-AndrewMultilingualNeural`) with WebAudio playback + in-memory & Cache API caching, falling back seamlessly to best English `speechSynthesis` when offline. Always emits visual text state even when muted so inline bubbles and the live caption bar keep silent readers in sync.

### `/js/catalog.js`, `/js/explorer.js`, `/js/puzzledb.js` (Data)
```js
// catalog.js — every named opening (lichess chess-openings, CC0)
export async function loadCatalog() → [{eco, name, moves: [SAN]}]
export async function identify(sanMoves) → {eco, name, ply} | null     // longest catalog prefix of the game's moves (also matches transpositions by position)
export async function isBookPosition(fen) → boolean
export async function search(query) → [{eco, name, moves}]
// explorer.js — master-games opening tree
export function positionKey(fen) → first 3 FEN fields joined by ' ' (placement side castling)
export function fnv1a(str) → uint32 (FNV-1a 32-bit over UTF-8)
export async function lookup(fen) → [{uci, san, n, w, d, b}] | null     // sorted by n desc; shard = (fnv1a(key) & 255) as 2-digit lowercase hex: /data/explorer/{xx}.json
export async function legendBook(legendId, fen) → [{uci, san, n}] | null
export async function meta() → {games, sources, maxPly}
// puzzledb.js — lichess puzzle DB (CC0) sample
export async function manifest() → {total, themes: [{key, name, description, count}], bands: [...], openings: [...]}
export async function getPuzzles({ rating, spread = 100, theme = null, opening = null, count = 20, exclude = Set<id> }) → [Puzzle]
export async function getPuzzle(id) → Puzzle | null   // optional; may search loaded shards only
export async function daily(dateISO) → Puzzle
// Puzzle = { id, fen, moves: [uci], rating, themes: [key], opening: string|null, popularity }
// Lichess semantics: fen is BEFORE the opponent's move; moves[0] is the opponent's move the app auto-plays; the user then plays moves[1], moves[3], ...; any move that delivers checkmate is also accepted as correct.
```
Data files: `/data/puzzles/manifest.json`, `/data/puzzles/rated/r{band}.json`, `/data/puzzles/themes/{theme}/r{band}.json`, `/data/puzzles/daily.json` (rows are compact arrays; puzzledb.js hides the format). `/data/openings/catalog.json`. `/data/explorer/meta.json` + `/data/explorer/{xx}.json` (`{key: [[uci, n, w, d, b], ...]}`). `/data/legends/index.json` (`[{id, name, years, games, style, bio}]`) + `/data/legends/{id}.json` (`{book: {key: [[uci, n]]}}`). `/data/masters/index.json` (`[{id, name, description, count, file}]`) + collection files (`[{id, white, black, event, site, year, result, eco, opening, whiteElo, blackElo, moves: 'SAN SAN …'}]`).

### `/js/vision.js` (Real board) — reads a real chessboard from a fixed camera
```js
export function orderCorners(points) → clockwise corners | null
export function orient(corners, imageData, fen) → {corners /* a8 h8 h1 a1 */, accuracy, wrong, squaresOk}  // which way round the board lies
export function makeSampler(corners, width, height) → sample(imageData) → patches
export class StillDetector { feed(patches, now) → ms without movement; reset() }
export class BoardReader { constructor(corners, w, h); calibrate(patches, fen) → {accuracy, wrong}; accept(patches, fen);
  judge(patches, fen, previousFen) → {type: 'same'|'moves'|'replace'|'undo'|'unclear'|'shifted', moves, suggestions, changed, margin, rim} }
```
Pieces are not recognised by shape: the position is known, so a still picture only has to pick the legal move that explains it. A doubtful picture is `unclear` (the screen asks) and never a guess. The game state belongs to the screen (`/js/screens/camera.js`), which calls `accept` once screen and board agree. An unfinished game is kept in `localStorage['chesslab:cameraGame']`; finished ones go to `store.games` with `mode: 'friend'`. `getUserMedia` needs https or 127.0.0.1.

## Content schemas

### Bots — `/data/bots.json`
```json
{ "categories": [{"id":"beginner","name":"Beginner","range":[250,800],"description":"..."}],
  "bots": [{ "id":"martin","name":"...","category":"beginner","elo":250,"country":"GB","avatar":"/img/bots/martin.svg",
    "bio":"...","style":"...",
    "engine": {"human":true,"elo":450,"traits":{"queen":1.5},"speed":0.7},  // or {"uciElo":2100,"movetime":1200,"thinkMs":[..]} / {"full":true,"movetime":1500,"thinkMs":[..]}
    "repertoire": {"white":["e4 e5 Qh5"],"black":["e4 e5 Nf3 Qf6"]},  // optional
    "book": {"type":"explorer","depth":4,"minGames":50},
    "chat": {"intro":["..."],"goodMovePlayer":["..."],"blunderPlayer":["..."],"capture":["..."],"check":["..."],"winning":["..."],"losing":["..."],"win":["..."],"loss":["..."],"draw":["..."]}
  }],
  "coach": {"id":"coach","name":"Coach Elias","avatar":"/img/coach.svg","bio":"..."} }
```
Categories (ids fixed): `human` 450–2100 (characters with habits and repertoires), `beginner` 250–800, `intermediate` 850–1350, `advanced` 1400–1900, `expert` 2000–2350, `master` 2400–2800, `legends` (style bots playing legend books: `book.type = "legend"`, `book.id` = legend id from `/data/legends/index.json`), `engine` 2900–3200 (full strength levels).

### Lessons — `/data/lessons/units/<unitId>.json` + `/data/lessons/<lessonId>.json`
Unit file: `{"id":"u01","title":"...","level":"beginner","order":1,"description":"...","lessons":["u01-l01", ...]}`.
Levels: `beginner` (0–600) `novice` (600–1000) `intermediate` (1000–1400) `advanced` (1400–1800) `expert` (1800–2200) `master` (2200+).
Lesson file:
```json
{ "id":"u05-l03","unit":"u05","title":"The Knight Fork","level":"novice","minutes":6,
  "summary":"one line","objectives":["..."],
  "steps":[ STEP, ... ],
  "practice": {"themes":["fork"], "ratingOffset":0, "count":10}
}
```
`practice` (optional) launches endless puzzles of those lichess theme keys near the user's puzzle rating after the lesson.
STEP types (`fen` optional → keeps the board from the previous step; when present must be a full legal FEN; for `find`/`play` the side to move is the student):
- `{"t":"say","fen":"…","say":"what the coach says (spoken + shown)","arrows":[["e2","e4","g"]],"marks":[["e4","y"]],"orient":"white"}`
- `{"t":"demo","fen":"…","say":"intro","moves":["e4","e5","Nf3"],"notes":["after e4 …", null, "after Nf3 …"],"arrows":[...]}` — auto-plays SAN moves with per-move narration (`notes` same length as `moves`, null allowed).
- `{"t":"find","fen":"…","say":"prompt","line":["Nc7+","Kd8","Nxa8"],"accept":{"0":["Nc7+","Ne7"]},"hint":"…","ok":"why it works","no":"nudge when wrong"}` — student plays indexes 0,2,4…; app auto-replies 1,3,5…; `accept` gives alternative correct SAN per student index; any checkmating move is always accepted.
- `{"t":"quiz","fen":"…","q":"question","choices":["…","…","…"],"answer":1,"explain":"…"}`
- `{"t":"squares","fen":"…","say":"Tap every square the knight attacks","answer":["d5","f5"]}` — order-free tap exercise.
- `{"t":"play","fen":"…","say":"Checkmate the lone king","goal":"mate|win|draw|promote","maxMoves":30,"engine":{"depth":10}}` — play it out vs Stockfish (`win` = mate or eval ≥ +5 for the student; `draw` = draw or survive `maxMoves`; `promote` = promote a pawn).
Arrow/mark colors: `g` green, `o` orange, `r` red, `b` blue, `y` yellow.

### Opening courses — `/data/openings/courses/<id>.json`
```json
{ "id":"italian-game","name":"Italian Game","side":"white","eco":"C50–C54","family":"e4-e5","level":"beginner","popularity":5,
  "summary":"…","history":"…","ideas":{"white":["…"],"black":["…"]},"structure":"…","keySquares":["d5","f7"],
  "lines":[{"id":"main","name":"Giuoco Piano","moves":["e4","e5","Nf3","Nc6","Bc4","Bc5","c3","Nf6","d4"],"notes":{"4":"note shown after ply index 4 (0-based)"},"idea":"…"}],
  "traps":[{"id":"…","name":"…","moves":[…],"notes":{…},"explain":"…"}],
  "plans":{"white":["…"],"black":["…"]},"mistakes":["…"] }
```
`side` = the side the course trains (practice: student plays that side's moves). `family`: `e4-e5`, `sicilian`, `french`, `caro-kann`, `e4-other`, `d4-d5`, `indian`, `d4-other`, `flank`.

## Validation
`node scripts/validate_content.mjs [--engine] [paths…]` checks lessons, courses and bots (schema, FEN legality, SAN legality along each line, squares, answer indexes); `--engine` also verifies `find` first moves are within 60 cp of Stockfish's best (or keep a forced mate). `--write-index` regenerates `/data/lessons/index.json` and `/data/openings/courses/index.json`.
