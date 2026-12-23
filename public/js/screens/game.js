// Game screen (/play): play a bot or Coach Elias, with clocks, hints, takebacks, eval bar,
// threat/suggestion arrows, live move feedback and a chess.com-style game-over flow.
// Also exports small helpers reused by review.js and analysis.js.
import { Chess } from '/js/vendor/chess.js';
import { Board, START_FEN } from '/js/board.js';
import { h, icon, toast, sheet, confirmDialog, avatar, badge, toggle, CLASSIFICATIONS, ARROW_PREFS, formatCoachText, coachVoicePill, openCoachTranscript } from '/js/ui.js';
import { onFeel } from '/js/human.js';
import { Engine, botMove, strengthFor, formatScore, fenProblem, searchBudget } from '/js/engine.js';
import { classify, winPct, reviewGame } from '/js/analysis.js';
import { explainMove, threats as threatsOf, describePosition, hints as hintsFor, HABITS } from '/js/explain.js';
import { bestShot, hanging, withTurn } from '/js/tactics.js';
import { store } from '/js/store.js';
import { voice } from '/js/voice.js';
import { sound, soundForMove } from '/js/sound.js';
import { navigate, back, buildPath } from '/js/router.js';
import { getJSON, estimateStrength } from '/js/screens/home.js';
import { pgnOf } from '/js/screens/me.js';

// ------------------------------------------------------------------ shared helpers

// Arrows are not per-game assists: they follow the saved switches in ARROW_PREFS (ui.js).
export const ASSISTS = ['hints', 'takebacks', 'eval', 'feedback'];
export const ASSIST_LABELS = { hints: 'Hints', takebacks: 'Takebacks', eval: 'Evaluation bar', feedback: 'Move feedback' };
const GOOD_KINDS = new Set(['brilliant', 'great', 'best', 'excellent', 'good', 'book']);
const BAD_KINDS = new Set(['inaccuracy', 'mistake', 'miss', 'blunder']);
const PIECE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const PIECE_NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

export const pick = (arr) => (arr && arr.length ? arr[Math.floor(Math.random() * arr.length)] : null);
export const sideOf = (fen) => (fen.split(' ')[1] === 'b' ? 'b' : 'w');
export const colorName = (c) => (c === 'w' ? 'white' : 'black');
export const colorCode = (name) => (name === 'black' ? 'b' : 'w');
/** replaceChildren that skips null/false (DOM would stringify them). */
export const setKids = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
export const splitUci = (uci) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
/** Engine search budget for this kind of search at the user's Analysis-strength setting. */
export const budget = (kind) => searchBudget(kind, store.get('settings.analysis'));

export async function copyText(text, label = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(label, { kind: 'good' });
  } catch {
    toast('Copy failed', { kind: 'bad' });
  }
}

/** Board options derived from the user's settings. */
export function boardSettings() {
  const s = store.get('settings') || {};
  return { showCoords: s.coords !== false, showLegal: s.legal !== false, autoQueen: !!s.autoQueen };
}

/** Evaluation bar: vertical, white fill from the bottom (flipped for black orientation). */
export function evalBar() {
  const fill = h('div', { class: 'eval-bar-fill' });
  const label = h('div', { class: 'eval-bar-score' });
  const el = h('div', { class: 'eval-bar play-eval-bar' }, fill, label);
  let last = null;
  let orient = 'white';
  function render() {
    el.classList.toggle('flipped', orient === 'black');
    if (!last) { fill.style.transform = 'scaleY(.5)'; label.textContent = ''; return; }
    const wp = last.mate != null ? (last.mate > 0 ? 100 : 0) : Math.max(4, Math.min(96, winPct(last, 'w')));
    fill.style.transform = `scaleY(${wp / 100})`;
    const whiteAhead = last.mate != null ? last.mate > 0 : last.cp >= 0;
    label.textContent = formatScore(last).replace(/^[+-]/, '');
    // label sits at the end of the side that is ahead
    const atBottom = (orient === 'white') === whiteAhead;
    label.className = `eval-bar-score ${whiteAhead ? 'on-light' : 'on-dark'} ${atBottom ? 'at-bottom' : 'at-top'}`;
  }
  return {
    el,
    set(score) { last = score || null; render(); },
    orient(o) { orient = o; render(); },
    get score() { return last; },
  };
}

function countPieces(fen) {
  const cur = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const ch of fen.split(' ')[0]) {
    const t = ch.toLowerCase();
    if (!(t in PIECE_VALUE) || t === 'k') continue;
    cur[ch === t ? 'b' : 'w'][t]++;
  }
  return cur;
}

/** Material on board for each colour and the pieces of each colour missing relative to `baseFen`. */
export function materialInfo(fen, baseFen = START_FEN) {
  const cur = countPieces(fen);
  const base = countPieces(baseFen);
  const captured = { w: [], b: [] }; // captured[c] = pieces of colour c that are missing
  for (const c of ['w', 'b']) {
    let promoted = 0;
    for (const t of ['n', 'b', 'r', 'q']) promoted += Math.max(0, cur[c][t] - base[c][t]);
    const missingP = Math.max(0, base[c].p - cur[c].p - promoted);
    for (let i = 0; i < missingP; i++) captured[c].push('p');
    for (const t of ['n', 'b', 'r', 'q']) for (let i = 0; i < Math.max(0, base[c][t] - cur[c][t]); i++) captured[c].push(t);
  }
  const value = (c) => Object.entries(cur[c]).reduce((s, [t, n]) => s + PIECE_VALUE[t] * n, 0);
  return { captured, diff: value('w') - value('b') };
}

/** Captured-pieces row for `color` (pieces that colour has taken) plus the material lead. */
export function capturedRow(fen, color, baseFen = START_FEN) {
  const { captured, diff } = materialInfo(fen, baseFen);
  const opp = color === 'w' ? 'b' : 'w';
  const imgs = captured[opp].map((t) => h('img', { src: `/img/pieces/cburnett/${opp}${t.toUpperCase()}.svg`, alt: t }));
  const mine = color === 'w' ? diff : -diff;
  return [...imgs, mine > 0 ? h('span', { class: 'player-strip-diff' }, `+${mine}`) : null].filter(Boolean);
}

/** Horizontal move list. plies: [{san, kind?}], startFen decides numbering. Reuses DOM on cursor-only changes. */
export function renderMoveList(el, plies, { startFen = START_FEN, current = plies.length, onSelect, showKinds = true } = {}) {
  const sig = `${startFen}|${showKinds ? 1 : 0}|${plies.map((p) => `${p.san}:${showKinds ? (p.kind || '') : ''}`).join(',')}`;
  el._mlSelect = onSelect;
  let target = null;
  if (el._mlSig === sig && Array.isArray(el._mlBtns)) {
    const prevIdx = el._mlCur;
    if (prevIdx > 0 && el._mlBtns[prevIdx - 1]) el._mlBtns[prevIdx - 1].classList.remove('current');
    if (current > 0 && el._mlBtns[current - 1]) {
      target = el._mlBtns[current - 1];
      target.classList.add('current');
    }
    el._mlCur = current;
  } else {
    const startBlack = sideOf(startFen) === 'b';
    let num = Number(startFen.split(' ')[5]) || 1;
    const nodes = [];
    const btns = [];
    plies.forEach((p, i) => {
      const white = startBlack ? i % 2 === 1 : i % 2 === 0;
      if (white) nodes.push(h('span', { class: 'move-num' }, `${num}.`));
      else if (i === 0) nodes.push(h('span', { class: 'move-num' }, `${num}...`));
      const k = showKinds && p.kind ? CLASSIFICATIONS[p.kind] : null;
      const node = h('button', {
        class: `move-san${i + 1 === current ? ' current' : ''}`,
        onclick: () => el._mlSelect && el._mlSelect(i + 1),
      }, k ? h('span', { class: 'move-kind', style: { color: k.color } }, k.glyph) : null, p.san);
      if (i + 1 === current) target = node;
      btns.push(node);
      nodes.push(node);
      if (!white) num++;
    });
    if (!plies.length) nodes.push(h('span', { class: 'move-num' }, 'No moves yet'));
    el.replaceChildren(...nodes);
    el._mlSig = sig;
    el._mlBtns = btns;
    el._mlCur = current;
  }
  const active = target;
  requestAnimationFrame(() => {
    if (active) {
      const left = active.offsetLeft - el.clientWidth / 2 + active.clientWidth / 2;
      el.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
    } else if (current === plies.length) {
      el.scrollLeft = el.scrollWidth;
    } else {
      el.scrollLeft = 0;
    }
  });
}

/** Engine result for a terminal position (no search possible). */
export function terminalScore(fen) {
  const c = new Chess(fen);
  if (c.isCheckmate()) return { mate: c.turn() === 'b' ? 1 : -1 };
  if (c.isDraw()) return { cp: 0 };
  return null;
}

/** Serial engine queue: one search at a time; cancel() discards everything queued/in flight. */
export function engineQueue() {
  const engine = Engine.shared();
  let chain = Promise.resolve();
  let epoch = 0;
  const cache = new Map(); // fen -> {depth, multipv, res}
  const q = {
    engine,
    get epoch() { return epoch; },
    run(fn) {
      const e = epoch;
      const p = chain.then(() => {
        if (e !== epoch) throw { cancelled: true };
        return fn(e);
      });
      chain = p.catch(() => {});
      return p;
    },
    cancel() {
      epoch++;
      engine.stop();
    },
    cached(fen, depth = 1, multipv = 1) {
      const c = cache.get(fen);
      return c && c.depth >= depth && c.multipv >= multipv ? c.res : null;
    },
    /** analyse with a per-fen cache (call inside run()). */
    async analyse(fen, { depth = 12, movetime, multipv = 1, onInfo } = {}) {
      const hit = q.cached(fen, depth, multipv);
      if (hit) return hit;
      const res = await engine.analyse(fen, { depth, movetime, multipv, onInfo });
      if (!res.lines.length) throw { cancelled: true };
      cache.set(fen, { depth, multipv, res });
      return res;
    },
  };
  return q;
}

let catalogMod = null;
let explorerMod = null;
let coursesIndexCache = null;
async function loadCatalogMod() {
  if (!catalogMod) catalogMod = await import('/js/catalog.js').catch(() => null);
  return catalogMod;
}
async function loadExplorerMod() {
  if (!explorerMod) explorerMod = await import('/js/explorer.js').catch(() => null);
  return explorerMod;
}
async function matchCourseForOpening(openingName) {
  if (!openingName) return null;
  if (!coursesIndexCache) coursesIndexCache = (await getJSON('/data/openings/courses/index.json')) || [];
  const base = openingName.split(':')[0].trim().toLowerCase();
  const hit = coursesIndexCache.find((c) => {
    const cn = c.name.toLowerCase();
    return cn === base || base.startsWith(cn) || cn.startsWith(base);
  });
  if (!hit) return null;
  return getJSON(`/data/openings/courses/${hit.id}.json`);
}
export async function isBook(fenAfter, ply) {
  if (ply > 30) return false;
  try {
    const mod = await loadCatalogMod();
    return mod ? await mod.isBookPosition(fenAfter) : false;
  } catch {
    return false;
  }
}

/** evaluateMove equivalent that reuses cached engine results (call inside q.run()). */
export async function evaluateWith(q, fenBefore, uci, { depth = 12, movetime, ply = 99, prevOpponentClass = null, prev = null } = {}) {
  const before = await q.analyse(fenBefore, { depth, movetime, multipv: 3 });
  const chess = new Chess(fenBefore);
  const mover = chess.turn();
  chess.move(splitUci(uci));
  const fenAfter = chess.fen();
  const terminal = terminalScore(fenAfter);
  const bl = before.lines[0];
  const best = { uci: bl.pv[0], san: bl.san[0], pv: bl.pv, score: bl.score };
  // Reuse the same search tree when the played move was already evaluated in multipv:
  // avoids asymmetric depth drift between `before` and `after` causing false inaccuracies.
  const matchedLine = before.lines.find((l) => l.pv?.[0] === uci) || null;
  let afterLine = null;
  let evalAfter = terminal;
  if (!terminal) {
    if (uci === best.uci && bl.pv?.length >= 2) {
      evalAfter = bl.score;
      afterLine = { score: bl.score, pv: bl.pv.slice(1) };
    } else {
      afterLine = (await q.analyse(fenAfter, { depth, movetime, multipv: 1 })).lines[0];
      evalAfter = afterLine.score;
      // If `before` already ranked this move in the same search tree with a better mover score,
      // prefer the consistent baseline so depth noise never fabricates a false mistake.
      if (matchedLine?.score && winPct(matchedLine.score, mover) > winPct(evalAfter, mover)) {
        evalAfter = matchedLine.score;
      }
    }
  }
  const book = await isBook(fenAfter, ply);
  const kind = classify({
    played: uci, best: best.uci, evalBefore: bl.score, evalAfter,
    secondBestEval: before.lines[1] ? before.lines[1].score : null, fenBefore, isBook: book, prevOpponentClass,
  });
  const wpLoss = Math.max(0, (winPct(bl.score, mover) - winPct(evalAfter, mover)) / 100);
  const explanation = explainMove({
    fenBefore, uci, kind, best, evalBefore: bl.score, evalAfter, color: mover,
    replyPv: afterLine?.pv || [], secondBest: before.lines[1] ? before.lines[1].score : null, prev,
  });
  return { kind, evalBefore: bl.score, evalAfter, best, wpLoss, explanation, fenBefore, fenAfter, replyPv: afterLine?.pv || [] };
}

/** Number of plies since the standard start implied by a FEN's move counters. */
export function plyOfFen(fen) {
  const parts = fen.split(' ');
  return ((Number(parts[5]) || 1) - 1) * 2 + (parts[1] === 'b' ? 1 : 0);
}

export function parseTc(tc) {
  if (!tc || tc === 'none') return null;
  const m = String(tc).match(/^(\d+(?:\.\d+)?)\+(\d+)$/);
  if (!m) return null;
  const base = Math.round(Number(m[1]) * 60000);
  if (!base) return null;
  return { base, inc: Number(m[2]) * 1000, label: `${m[1]}+${m[2]}` };
}

export function formatClock(ms) {
  const t = Math.max(0, ms);
  if (t < 10000) return `0:0${(t / 1000).toFixed(1)}`.replace(/^0:0(\d\d)/, '0:$1');
  const s = Math.ceil(t / 1000);
  const m = Math.floor(s / 60);
  if (m >= 60) return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

// FIDE 6.9: a flag fall loses unless the side with time left could not mate by any legal sequence.
function canForceMate(fen, color) {
  const own = [];
  const other = [];
  new Chess(fen).board().forEach((row, r) => row.forEach((x, f) => {
    if (x && x.type !== 'k') (x.color === color ? own : other).push({ type: x.type, dark: (r + f) % 2 === 1 });
  }));
  if (!own.length) return false;
  if (own.length >= 2 || own.some((x) => 'pqr'.includes(x.type))) return true;
  // A lone minor mates only with help from the other side's material boxing its own king in;
  // K+B vs K+B with both bishops on one colour is the exception.
  if (own[0].type === 'n') return other.length > 0;
  return other.some((x) => x.type !== 'b' || x.dark !== own[0].dark);
}

// ------------------------------------------------------------------ coach persona

const _lastPicked = new Map();
function pickFresh(key, list) {
  if (!list || !list.length) return '';
  if (list.length === 1) return list[0];
  const prev = _lastPicked.get(key);
  let choice = list[Math.floor(Math.random() * list.length)];
  if (choice === prev) choice = list[(list.indexOf(choice) + 1 + Math.floor(Math.random() * (list.length - 1))) % list.length];
  _lastPicked.set(key, choice);
  return choice;
}

function studentFirstName() {
  const raw = String(store.get('profile.name') || '').trim();
  if (!raw || raw.toLowerCase() === 'you' || raw.toLowerCase() === 'player') return '';
  return raw.split(/\s+/)[0].slice(0, 18);
}

// Good moves worth explaining every time, not just now and then.
const TACTIC_TAGS = new Set(['fork', 'skewer', 'discoveredAttack', 'doubleCheck', 'trappedPiece', 'deflection', 'attraction', 'capturingDefender', 'interference', 'intermezzo', 'stop', 'outpost']);

const COACH_CHAT = {
  intro: [
    "Pull up a chair{nameComma}! I'll play around {r} today and walk you through the big moments. Tap Hint anytime you want a nudge.",
    "Good to see you{nameComma}! I'm dialing my play to about {r} — play your natural game and I'll chime in whenever something really matters.",
    "Alright{nameComma}, let's get a great game going! I'll keep my strength near {r} and coach you through the turning points as we play.",
    "Welcome back{nameComma}! I'm set around {r} today. Take your time, trust your instincts, and ask me for a hint whenever you're stuck.",
  ],
  praiseBest: [
    "Oh, lovely — {san} is exactly what I was hoping you'd spot.",
    'Sharp eye! {san} is the exact move here.',
    'Yes! {san} hits the bullseye.',
    "Ooh, {san} — now you're making me work for it!",
    "Textbook! {san} is right on the money.",
    "Love {san} here — couldn't have played it better myself.",
  ],
  praiseGood: [
    'Clean and composed — {san} keeps everything humming.',
    'I like {san}, really steady chess.',
    'Nice practical move with {san}. Keep that rhythm going.',
    'Solid stuff — {san} keeps you right in the driver’s seat.',
  ],
  streak: [
    "{n} sharp moves in a row{nameComma} — you're really in the zone right now!",
    "That's {n} straight! You're reading the board so clearly today.",
    "Look at this run — {n} clean moves on the bounce. Love the focus!",
    "Whoa, {n} strong moves back-to-back — you're not giving me an inch!",
  ],
  comeback: [
    "There it is! {san} is miles cleaner — great bounce-back.",
    "Now we're talking! {san} fixes that right up.",
    "Boom — {san}! That's how you shake off a slip and stay sharp.",
    "Much better with {san}. Way to reset and find the right idea!",
  ],
  book: [
    'Right out of the grandmaster playbook — {san}!',
    'Classic theory with {san}. You clearly know your way around here.',
    'Textbook {san} — masters have trusted that move for generations.',
    '{san} is pure main-line chess. Very smooth.',
  ],
  continuePlay: [
    "Fair enough — let's keep the game rolling!",
    "Alright, let's play on and see where this goes.",
    "Love the fighting spirit — let's keep going!",
    "Got it, on we go. Stay sharp!",
  ],
  retryPrompt: [
    "No worries at all — let's rewind and give that another look. Check what I'm threatening first, or tap Hint if you want a clue.",
    "Fresh shot! Take a breath, scan my threats, and see if a cleaner move jumps out at you.",
    "Good call taking a second look. Pause for a second — which of your pieces can do more here?",
  ],
  win: [
    "What a game{nameComma} — you completely earned that win! Fancy walking through the highlights together?",
    "Bravo{nameComma}! You outplayed me there. Let's look back at your best moments.",
    "Tip of the hat to you{nameComma} — really crisp chess! Want to review how you sealed it?",
  ],
  loss: [
    "Great fight{nameComma}! Every tough game teaches us something — let's find the exact turning point together.",
    "That one slipped away at the end, but I loved a lot of your ideas{nameComma}. Let's review it and level up.",
    "Don't sweat it{nameComma} — you pushed me hard in there. Let's unpack the key moments together.",
  ],
  draw: [
    "A hard-fought draw{nameComma}! Neither of us blinked. Want to see where either side could've pushed for more?",
    "Deadlocked right to the finish — fair result{nameComma}. Let's walk through the sharp moments together.",
  ],
};

function fill(tpl, vars) {
  return String(tpl || '').replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
}

function coachBotFor(rating, coachInfo) {
  const engine = strengthFor(rating);
  return {
    id: 'coach',
    name: coachInfo?.name || 'Coach Elias',
    avatar: coachInfo?.avatar || '/img/coach.svg',
    elo: rating,
    engine,
    book: { type: 'explorer', depth: 10, minGames: 30 },
    chat: {},
  };
}

/** One-line conversational intention for the coach's own move (null when nothing worth saying). */
function coachIntention(fenBefore, mv, studentColor) {
  const after = new Chess(fenBefore);
  after.move({ from: mv.from, to: mv.to, promotion: mv.promotion });
  const piece = PIECE_NAME[mv.piece];
  const ply = plyOfFen(fenBefore);
  if (after.isCheckmate()) return null;
  if (mv.san.startsWith('O-O')) {
    return pickFresh('int_castle', [
      'Tucking my king away before the fireworks start.',
      "Safety first — I'm castling and getting my rooks connected.",
      'Getting my king out of the centre while I have the chance.',
    ]);
  }
  if (after.inCheck()) {
    return pickFresh('int_check', [
      `Check! Let's see how you sidestep my ${piece} on ${mv.to}.`,
      `Check from ${mv.to} — your king has to answer first.`,
      `Knocking on your king's door with ${mv.san}!`,
    ]);
  }
  if (mv.captured) {
    if (mv.captured === 'p') {
      return pickFresh('int_capp', [
        `I'll scoop up that pawn on ${mv.to}.`,
        `Trading off on ${mv.to} — let's open things up a bit.`,
        `Grabbing the pawn on ${mv.to}.`,
      ]);
    }
    return pickFresh('int_cap', [
      `Couldn't resist taking your ${PIECE_NAME[mv.captured]} on ${mv.to}.`,
      `I'm snapping off that ${PIECE_NAME[mv.captured]} on ${mv.to}.`,
    ]);
  }
  if (mv.promotion) return `Made it all the way across — promoting on ${mv.to}!`;
  const attacked = hanging(after.fen(), studentColor).filter((x) => after.attackers(x.square, mv.color).includes(mv.to));
  if (attacked.length) {
    const tgt = `${PIECE_NAME[attacked[0].piece] || 'piece'} on ${attacked[0].square}`;
    return pickFresh('int_eye', [
      `Heads up — my ${piece} now has eyes on your ${tgt}. Spotted it?`,
      `Careful! My ${piece} just took aim at your ${tgt}.`,
      `Quick test for you — notice my ${piece} staring at your ${tgt}?`,
    ]);
  }
  if ((mv.piece === 'n' || mv.piece === 'b') && /[18]/.test(mv.from) && ply < 24) {
    return pickFresh('int_dev', [
      `Bringing my ${piece} into the fight.`,
      `Developing my ${piece} toward the action — keeping the pieces flowing.`,
      `Getting my ${piece} off the back rank.`,
    ]);
  }
  if (mv.piece === 'p' && ['d4', 'e4', 'd5', 'e5', 'c4', 'c5'].includes(mv.to) && ply < 20) {
    return pickFresh('int_ctr', [
      `Staking my claim in the centre with ${mv.san}.`,
      `Fighting for central space with ${mv.san}.`,
    ]);
  }
  if (mv.piece === 'r' && ply > 16) {
    return pickFresh('int_rook', [
      `Sliding my rook over to ${mv.to} to claim the file.`,
      `Bringing the rook into play on ${mv.to}.`,
    ]);
  }
  if (mv.piece === 'k' && ply > 40) {
    return pickFresh('int_king', [
      "Endgame time — I'm marching my king into the battle!",
      'No hiding in the endgame — my king is joining the fight.',
    ]);
  }
  return null;
}

// ------------------------------------------------------------------ mountGame

/**
 * mountGame(root, opts) → cleanup()
 * opts: { bot: id|object, coach, color, mode, assist, tc, fen, moves, from, recordMode, embedded, onEnd(record) }
 */
export function mountGame(root, opts = {}) {
  let current = null;
  const start = (o) => {
    if (current) current.destroy();
    root.replaceChildren();
    current = createGame(root, o, { rematch: (next) => start(next) });
  };
  start(opts);
  return () => {
    if (current) current.destroy();
    current = null;
  };
}

function normalizeOpts(o) {
  const truthy = (v) => v === true || v === 1 || v === '1' || v === 'true';
  const coach = truthy(o.coach);
  const settings = store.get('settings') || {};
  let mode = coach ? 'coach' : (['challenge', 'friendly', 'custom'].includes(o.mode) ? o.mode : null);
  let assist;
  const list = Array.isArray(o.assist) ? o.assist : String(o.assist || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (mode === 'challenge') assist = [];
  else if (mode === 'friendly') assist = [...ASSISTS];
  else if (mode === 'coach') assist = ['hints', 'takebacks', settings.evalBar !== false ? 'eval' : null, 'feedback'].filter(Boolean);
  else if (o.assist != null && o.assist !== '') { mode = 'custom'; assist = list.filter((a) => ASSISTS.includes(a)); }
  else {
    mode = 'custom';
    assist = ['hints', 'takebacks', settings.evalBar !== false ? 'eval' : null, settings.moveFeedback !== false ? 'feedback' : null].filter(Boolean);
  }
  let color = o.color === 'white' || o.color === 'black' ? o.color : (Math.random() < 0.5 ? 'white' : 'black');
  let startFen = START_FEN;
  if (o.fen) {
    const f = String(o.fen).trim();
    const problem = fenProblem(f);
    if (!problem) startFen = new Chess(f).fen();
    else toast(`Can't start from that position (${problem}) — using the normal start`, { kind: 'bad' });
  }
  const moves = Array.isArray(o.moves) ? o.moves : String(o.moves || '').split(/\s+/).filter(Boolean);
  const tc = coach ? null : parseTc(o.tc);
  return { ...o, coach, mode, assist: new Set(assist), color, startFen, moves, tc, colorChoice: o.color || 'random' };
}

function createGame(root, rawOpts, { rematch }) {
  const o = normalizeOpts(rawOpts);
  const settings = store.get('settings') || {};
  const playerColor = colorCode(o.color);
  const botColor = playerColor === 'w' ? 'b' : 'w';
  const q = engineQueue();
  const timers = new Set();
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };
  const sleep = (ms) => new Promise((r) => later(r, ms));
  let destroyed = false;

  // ---- game state
  const chess = new Chess(o.startFen);
  const plies = []; // {san, uci, from, to, color, kind?, fenBefore}
  const fens = [o.startFen];
  const evals = []; // evals[i] = White-POV score for fens[i]
  for (const san of o.moves) {
    let mv = null;
    try { mv = chess.move(san); } catch { mv = null; }
    if (!mv) { toast(`Opening line stopped at illegal move ${san}`, { kind: 'bad' }); break; }
    plies.push({ san: mv.san, uci: mv.from + mv.to + (mv.promotion || ''), from: mv.from, to: mv.to, color: mv.color, captured: mv.captured || null, fenBefore: fens[fens.length - 1] });
    fens.push(chess.fen());
  }
  const presetCount = plies.length;
  if (chess.isGameOver()) {
    root.append(h('div', { class: 'screen' }, h('div', { class: 'screen-body empty-state' },
      h('h2', 'That position is already over'), h('button', { class: 'btn btn-primary', onclick: () => back('/bots') }, 'Back'))));
    return { destroy() {} };
  }

  let bot = null;
  let viewPly = plies.length;
  let phase = 'loading'; // loading | player | bot | coach | over
  let result = null; // {result, reason, winner}
  let record = null;
  let hintState = null; // {fen, level, list}
  let hintsUsed = 0;
  let takebacksUsed = 0;
  let liveRes = null; // {fen, res}
  let lastFeedback = null; // {ply, ev}
  let botMoodShown = null; // 'winning' | 'losing'
  let lastChatPly = -10;
  let prevBotKind = null;
  let coachSpokePly = -1;
  let toolAnno = null; // coach "What's the threat?" arrows for the current position
  let evalVisible = o.assist.has('eval');
  // Saved arrow switches (Settings, setup sheet and Options all write the same keys); Challenge shows none.
  const arrowOn = (key) => o.mode !== 'challenge' && store.get(`settings.${key}`) === true;
  let quickReview = null;
  let overSheet = null;
  let overUndo = null; // { recordId, prevBotRec, prevCoachState } for checkmate takeback rollback
  let exitedWithoutLoss = false;
  let reviewAbort = null;
  let plan = null; // { basePly, baseFen, baseLast, chess, plies, fens, cursor }
  let coachDemo = null; // active or last visual piece animation from coach suggestion
  let demoToken = 0;

  // clocks
  const clock = o.tc ? { w: o.tc.base, b: o.tc.base, running: null, last: 0 } : null;

  // ---- DOM
  const opp = { strip: null };
  const backBtn = h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => leave() }, icon('back'));
  const titleEl = h('div', { class: 'play-title-main' }, o.coach ? 'Play Coach' : 'Play');
  const subEl = h('div', { class: 'play-title-sub' });
  const header = o.embedded ? null : h('header', { class: 'screen-header' },
    backBtn,
    h('div', { class: 'screen-header-title play-title' }, titleEl, subEl),
    h('div', { class: 'screen-header-right' },
      o.coach ? h('button', { class: 'screen-header-btn', 'aria-label': 'Coach transcript', onclick: () => openCoachTranscript(voice) }, icon('history', 20)) : null,
      h('button', { class: 'screen-header-btn', 'aria-label': 'Flip board', onclick: () => flip() }, icon('flip'))));

  const mkStrip = () => {
    const av = h('div', { class: 'play-strip-avatar' });
    const name = h('span', { class: 'player-strip-name' });
    const rating = h('span', { class: 'player-strip-rating' });
    const extra = h('span', { class: 'play-strip-extra' });
    const captured = h('div', { class: 'player-strip-captured' });
    const clk = h('div', { class: 'player-strip-clock' });
    const el = h('div', { class: 'player-strip play-strip' }, av,
      h('div', { class: 'play-strip-info' }, h('div', { class: 'play-strip-line' }, name, rating, extra), captured), clk);
    if (!clock) clk.hidden = true;
    return { el, av, name, rating, extra, captured, clk };
  };
  const topStrip = mkStrip();
  const bottomStrip = mkStrip();
  const bar = evalBar();
  const boardEl = h('div', { class: 'play-board' });
  const boardRow = h('div', { class: 'play-board-row' }, bar.el, boardEl);
  const moveList = h('div', { class: 'move-list play-moves' });
  const coachTools = h('div', { class: 'play-coach-tools' });
  const feedbackEl = h('div', { class: 'play-feedback', hidden: true });
  const bubbleAvatar = h('div', { class: 'play-bubble-avatar' });
  const bubbleText = h('div', { class: 'play-bubble-text' });
  const demoBar = h('div', { class: 'play-demo-bar', hidden: true });
  const bubbleActions = h('div', { class: 'play-bubble-actions' });
  let currentBubbleText = '';
  const bubblePill = coachVoicePill({ voice, store, getText: () => currentBubbleText, label: o.coach ? 'Coach Elias' : 'Coach' });
  const unsubBubble = voice.subscribe((st) => {
    const av = bubbleAvatar.querySelector('.avatar');
    av?.classList.toggle('speaking', st.speaking && st.text === currentBubbleText);
  });
  const bubbleRow = h('div', { class: 'play-bubble-row', hidden: true, dataset: { coachInline: '1' } }, bubbleAvatar, h('div', { class: 'play-bubble' }, bubblePill.el, bubbleText, bubbleActions));
  const planTurnEl = h('span', { class: 'play-plan-turn' });
  const planBodyEl = h('div', { class: 'play-plan-body' });
  const planActionsEl = h('div', { class: 'play-plan-actions' });
  const planBanner = h('div', { class: 'play-plan-banner', hidden: true },
    h('div', { class: 'play-plan-head' },
      h('span', { class: 'play-plan-title' }, icon('compass', 16), h('span', 'Planning mode')),
      planTurnEl),
    planBodyEl,
    planActionsEl);

  const coachDock = o.coach ? h('div', { class: 'play-coach-dock' }, bubbleRow) : null;
  const chatArea = o.coach
    ? h('div', { class: 'play-chat play-chat-coach' }, coachTools, feedbackEl)
    : h('div', { class: 'play-chat' }, coachTools, feedbackEl, bubbleRow);

  const barBtn = (ic, label, fn) => {
    const b = h('button', { class: 'play-bar-btn', onclick: fn }, icon(ic), h('span', label));
    return b;
  };
  const btnOptions = barBtn('settings', 'Options', () => openOptions());
  const btnPlan = barBtn('compass', 'Plan', () => (plan ? exitPlan() : enterPlan()));
  const btnHint = barBtn('lightbulb', 'Hint', () => showHint());
  const btnTakeback = barBtn('undo', 'Takeback', () => (plan ? resetPlan() : takeback()));
  const btnPrev = barBtn('prev', 'Back', () => (plan ? planStep(plan.cursor - 1) : browse(viewPly - 1)));
  const btnNext = barBtn('next', 'Forward', () => (plan ? planStep(plan.cursor + 1) : browse(viewPly + 1)));
  const bottomBar = h('div', { class: 'play-bar' }, btnOptions, btnPlan,
    o.assist.has('hints') ? btnHint : null,
    o.assist.has('takebacks') ? btnTakeback : null,
    btnPrev, btnNext);

  if (o.coach) topStrip.el.classList.add('play-strip-compact');
  const screen = h('div', { class: `screen play-screen${o.coach ? ' is-coach' : ''}${o.embedded ? ' embedded' : ''}` },
    header,
    planBanner,
    coachDock,
    demoBar,
    h('div', { class: 'play-main' }, topStrip.el, boardRow, bottomStrip.el, moveList),
    chatArea,
    bottomBar);
  root.append(screen);

  const board = new Board(boardEl, {
    fen: fens[viewPly], orientation: o.color, interactive: 'none', ...boardSettings(),
    onMove: (m) => onUserMove(m),
  });
  if (plies.length) board.setLastMove(plies.at(-1).from, plies.at(-1).to);
  bar.orient(o.color);
  bar.el.hidden = !evalVisible;
  requestAnimationFrame(() => board.resize());

  // ---- visibility pause for clocks
  const onVis = () => { if (clock && clock.running) clock.last = performance.now(); };
  document.addEventListener('visibilitychange', onVis);

  // ---- bubble helpers
  let hintBubble = false;
  const bubbleEl = bubbleRow.querySelector('.play-bubble');
  const uprightPhone = window.matchMedia('(max-width: 699.98px) and (orientation: portrait)');
  // On an upright phone a choice of buttons sits under the board, within thumb reach, and leaves the dock to the text.
  function placeBubbleActions() {
    if (coachDock && uprightPhone.matches && bubbleActions.children.length > 1) chatArea.prepend(bubbleActions);
    else bubbleEl.append(bubbleActions);
  }
  uprightPhone.addEventListener('change', placeBubbleActions);
  function hideBubble() {
    bubbleRow.hidden = true;
    bubbleActions.replaceChildren();
    placeBubbleActions();
  }
  function resetHint() {
    hintState = null;
    btnHint.querySelector('span').textContent = 'Hint';
    if (hintBubble) { hideBubble(); hintBubble = false; }
  }
  function setBubble({ who = 'bot', text = '', kind = null, actions = [], items = null, speak = false } = {}) {
    if (destroyed) return;
    stopCoachDemo({ restore: false });
    hintBubble = false;
    if (!text) { hideBubble(); return; }
    bubbleRow.hidden = false;
    currentBubbleText = text;
    const isCoachSpeaker = who === 'coach' || o.coach || who === 'hint';
    bubblePill.el.hidden = !isCoachSpeaker;
    bubblePill.setLabel(who === 'hint' ? 'Coach Elias · Hint' : (bot?.name || 'Coach Elias'));
    bubbleAvatar.replaceChildren(
      who === 'hint' ? h('span', { class: 'play-hint-icon' }, icon('lightbulb', 22))
        : who === 'system' ? h('span', { class: 'play-hint-icon' }, icon('flag', 20))
          : avatar(who === 'coach' || o.coach ? (bot?.avatar || '/img/coach.svg') : bot?.avatar, 38));
    setKids(bubbleText,
      kind ? h('div', { class: 'play-bubble-kind' }, badge(kind)) : null,
      h('div', null, formatCoachText(text)),
      items ? h('div', { class: 'play-bubble-items' }, items.map((it) => h('div', { class: 'play-bubble-item' }, h('span', { class: 'muted' }, it.label), h('span', it.value)))) : null,
    );
    bubbleActions.replaceChildren(...actions.map((a) => h('button', { class: `btn btn-${a.kind || 'secondary'} btn-sm`, onclick: a.onClick }, a.label)));
    placeBubbleActions();
    bubbleRow.classList.remove('pop');
    void bubbleRow.offsetWidth;
    bubbleRow.classList.add('pop');
    chatArea.scrollTop = 0;
    if (coachDock) requestAnimationFrame(() => board.resize());
    if (speak) voice.speak(text, { inline: true });
  }

  function botSay(key, { force = false, prob = 1 } = {}) {
    if (o.coach || !bot?.chat) return;
    const lines = bot.chat[key];
    if (!lines || !lines.length) return;
    if (!force && (Math.random() > prob || plies.length - lastChatPly < 2)) return;
    lastChatPly = plies.length;
    setBubble({ who: 'bot', text: pick(lines) });
  }

  // ---- rendering
  function renderStrips() {
    const fen = plan ? plan.fens[plan.cursor] : fens[viewPly];
    const turn = plan ? plan.chess.turn() : chess.turn();
    const topColor = board.orientation === 'white' ? 'b' : 'w';
    const fill = (strip, color) => {
      const isBot = color === botColor;
      if (isBot) {
        strip.av.replaceChildren(avatar(bot?.avatar, 36));
        strip.name.textContent = bot?.name || '';
        strip.rating.textContent = bot?.elo ? `(${bot.elo})` : '';
        setKids(strip.extra,
          bot?.country ? h('span', { class: 'play-flag' }, bot.country) : null,
          !plan && phase === 'bot' ? h('span', { class: 'play-thinking' }, h('i'), h('i'), h('i')) : null);
      } else {
        strip.av.replaceChildren(avatar(null, 36));
        strip.name.textContent = store.get('profile.name') || 'You';
        const est = estimateStrength();
        strip.rating.textContent = est ? `(${est})` : '';
        strip.extra.replaceChildren();
      }
      strip.captured.replaceChildren(...capturedRow(fen, color, o.startFen));
      strip.el.classList.toggle('to-move', (plan ? !plan.chess.isGameOver() : phase !== 'over') && turn === color);
    };
    fill(topStrip, topColor);
    fill(bottomStrip, topColor === 'w' ? 'b' : 'w');
    renderClocks();
  }

  function renderClocks() {
    if (!clock) return;
    const topColor = board.orientation === 'white' ? 'b' : 'w';
    for (const [strip, c] of [[topStrip, topColor], [bottomStrip, topColor === 'w' ? 'b' : 'w']]) {
      strip.clk.textContent = formatClock(clock[c]);
      strip.clk.classList.toggle('low', clock[c] < Math.min(20000, o.tc.base / 6));
      strip.clk.classList.toggle('running', !plan && clock.running === c && phase !== 'over');
    }
  }

  function renderMoves() {
    if (plan) {
      renderMoveList(moveList, plan.plies, {
        startFen: plan.baseFen, current: plan.cursor,
        onSelect: (i) => planStep(i),
      });
      btnPrev.disabled = plan.cursor <= 0;
      btnNext.disabled = plan.cursor >= plan.plies.length;
      return;
    }
    renderMoveList(moveList, plies, {
      startFen: o.startFen, current: viewPly,
      onSelect: (i) => browse(i),
    });
    btnPrev.disabled = viewPly <= 0;
    btnNext.disabled = viewPly >= plies.length;
  }

  function renderPlanBanner() {
    planBanner.hidden = !plan;
    if (coachDock) coachDock.hidden = !!plan;
    screen.classList.toggle('planning', !!plan);
    if (!plan) return;

    const c = plan.chess;
    if (c.isCheckmate()) planTurnEl.textContent = `Checkmate (${c.turn() === 'w' ? 'Black' : 'White'} wins)`;
    else if (c.isStalemate()) planTurnEl.textContent = 'Stalemate';
    else if (c.isDraw()) planTurnEl.textContent = 'Draw';
    else planTurnEl.textContent = c.turn() === 'w' ? 'White to move' : 'Black to move';

    if (!plan.plies.length) {
      planBodyEl.replaceChildren(h('div', { class: 'play-plan-hint' }, 'Move either side to test variations. Your live game is paused safely.'));
    } else {
      const startParts = plan.baseFen.split(' ');
      let num = Number(startParts[5]) || 1;
      const startBlack = startParts[1] === 'b';
      const lineParts = [];
      plan.plies.forEach((p, idx) => {
        const isW = startBlack ? idx % 2 === 1 : idx % 2 === 0;
        if (isW) lineParts.push(`${num}.`);
        else if (idx === 0) lineParts.push(`${num}…`);
        lineParts.push(p.san);
        if (!isW) num++;
      });
      planBodyEl.replaceChildren(h('div', { class: 'play-plan-line' }, lineParts.join(' ')));
    }

    const canCommitFirst = plan.basePly === plies.length
      && phase === 'player'
      && plan.plies.length >= 1
      && plan.plies[0].color === playerColor;
    const firstMove = canCommitFirst ? plan.plies[0] : null;

    setKids(planActionsEl,
      h('button', { class: 'btn btn-secondary btn-sm', disabled: plan.plies.length === 0, onclick: () => resetPlan() }, icon('refresh', 15), 'Reset'),
      firstMove ? h('button', { class: 'btn btn-secondary btn-sm play-plan-commit', onclick: () => exitPlan({ playFirst: firstMove }) }, `Play ${firstMove.san}`) : null,
      h('button', { class: 'btn btn-primary btn-sm', onclick: () => exitPlan() }, 'Back to game'),
    );
  }

  function renderButtons() {
    const live = viewPly === plies.length;
    btnPlan.disabled = phase === 'loading' || phase === 'bot';
    btnPlan.classList.toggle('on', !!plan);
    btnPlan.querySelector('span').textContent = plan ? 'Live' : 'Plan';
    if (plan) {
      btnHint.disabled = true;
      btnTakeback.disabled = plan.plies.length === 0;
      btnTakeback.querySelector('span').textContent = 'Reset';
      for (const b of coachTools.querySelectorAll('button')) b.disabled = true;
      renderPlanBanner();
      return;
    }
    btnTakeback.querySelector('span').textContent = 'Takeback';
    btnHint.disabled = !(phase === 'player' && live);
    btnTakeback.disabled = !(phase !== 'loading' && canTakeback() > 0 && (phase !== 'over' || canTakebackAfterMate()));
    for (const b of coachTools.querySelectorAll('button')) b.disabled = !(phase === 'player' && live);
    renderPlanBanner();
  }

  function renderAll() {
    renderStrips();
    renderMoves();
    renderButtons();
    updateInteractive();
  }

  function updateInteractive() {
    if (coachDemo?.running || coachDemo?.holding) {
      board.setInteractive('none');
      return;
    }
    if (plan) {
      board.setInteractive(plan.chess.isGameOver() ? 'none' : 'both');
      return;
    }
    const live = viewPly === plies.length;
    board.setInteractive(phase === 'player' && live ? colorName(playerColor) : 'none');
  }

  // ---- coach visual line demonstration (calm, step-by-step playback that holds so you can study it)
  function renderDemoBar() {
    if (!coachDemo) {
      const wasVisible = !demoBar.hidden;
      demoBar.hidden = true;
      demoBar.replaceChildren();
      screen.classList.remove('demoing', 'demoing-bad');
      if (!o.coach && o.assist.has('feedback') && lastFeedback && phase !== 'over') {
        feedbackEl.hidden = false;
      }
      if (wasVisible) requestAnimationFrame(() => board.resize());
      return;
    }
    const wasHidden = demoBar.hidden;
    demoBar.hidden = false;
    const showing = coachDemo.running || coachDemo.holding;
    screen.classList.toggle('demoing', showing);
    screen.classList.toggle('demoing-bad', showing && coachDemo.tone === 'bad');
    if (showing && !o.coach) feedbackEl.hidden = true;
    const chips = coachDemo.steps.map((st, idx) => h('button', {
      type: 'button',
      class: `play-demo-chip${idx === coachDemo.activeIdx ? ' active' : ''}${idx < coachDemo.activeIdx ? ' done' : ''}`,
      onclick: () => jumpCoachDemo(idx),
    }, st.label));
    const ctrl = coachDemo.running
      ? h('div', { class: 'rv-demo-nav' },
          h('button', { class: 'play-demo-ctl', type: 'button', onclick: () => pauseCoachDemo() }, 'Pause'),
          h('button', { class: 'play-demo-ctl back', type: 'button', onclick: () => stopCoachDemo({ restore: true }) }, 'Back to game'))
      : h('div', { class: 'rv-demo-nav' },
          h('button', { class: 'play-demo-ctl', type: 'button', 'aria-label': 'Previous move', disabled: coachDemo.activeIdx <= 0, onclick: () => jumpCoachDemo(coachDemo.activeIdx - 1) }, icon('prev', 13)),
          h('button', { class: 'play-demo-ctl', type: 'button', 'aria-label': 'Next move', disabled: coachDemo.activeIdx >= coachDemo.steps.length - 1, onclick: () => jumpCoachDemo(coachDemo.activeIdx + 1) }, icon('next', 13)),
          h('button', { class: 'play-demo-ctl', type: 'button', onclick: () => animateCoachLine(coachDemo.opts) }, icon('play', 12), 'Replay'),
          h('button', { class: 'play-demo-ctl back', type: 'button', onclick: () => stopCoachDemo({ restore: true }) }, 'Back to game'));
    setKids(demoBar,
      h('div', { class: 'rv-demo-top' },
        h('span', { class: `play-demo-tag ${coachDemo.tone}` }, coachDemo.running ? h('i', { class: 'play-demo-dot' }) : null, coachDemo.title),
        ctrl),
      h('div', { class: 'play-demo-chips' }, chips),
    );
    if (wasHidden) requestAnimationFrame(() => board.resize());
  }

  function pauseCoachDemo() {
    if (!coachDemo) return;
    demoToken++;
    coachDemo.running = false;
    coachDemo.holding = true;
    renderDemoBar();
  }

  function jumpCoachDemo(idx) {
    if (!coachDemo || destroyed || plan) return;
    idx = Math.max(0, Math.min(coachDemo.steps.length - 1, idx));
    demoToken++;
    coachDemo.running = false;
    coachDemo.holding = true;
    const prevIdx = coachDemo.activeIdx;
    coachDemo.activeIdx = idx;
    const st = coachDemo.steps[idx];
    board.clearAnnotations();
    if (idx === prevIdx + 1 && board.fen === st.fenBefore) {
      const mv = board.playMove(splitUci(st.uci), { animate: true });
      if (mv) sound.play(soundForMove(mv, st.check));
    } else {
      board.setPosition(st.fenAfter, { animate: Math.abs(idx - prevIdx) <= 1, lastMove: [st.mv.from, st.mv.to] });
    }
    board.setArrows([{ from: st.mv.from, to: st.mv.to, color: coachDemo.tone === 'bad' ? 'r' : (idx === 0 ? 'g' : 'b'), opacity: 0.72 }]);
    renderDemoBar();
    updateInteractive();
  }

  function stopCoachDemo({ restore = true, keepBar = false } = {}) {
    const wasShowing = !!(coachDemo?.running || coachDemo?.holding);
    demoToken++;
    if (!keepBar) coachDemo = null;
    else if (coachDemo) { coachDemo.running = false; coachDemo.holding = false; coachDemo.activeIdx = -1; }
    renderDemoBar();
    if (restore && wasShowing && !plan && !destroyed) {
      const p = plies[viewPly - 1];
      board.setPosition(fens[viewPly], { animate: true, lastMove: p ? [p.from, p.to] : null });
      if (clock && clock.running) clock.last = performance.now();
      updateInteractive();
      refreshAnnotations();
    }
  }

  async function animateCoachLine(opts) {
    const {
      startFen, ucis = [], title = 'Better line', tone = 'good',
      lastMove = null, maxPlies = 4, autoRestore = false, delayMs = 0,
    } = opts || {};
    if (destroyed || plan || !startFen || !ucis?.length) return;
    voice.stop();
    const c = new Chess(startFen);
    const steps = [];
    let num = Number(startFen.split(' ')[5]) || 1;
    for (const uci of ucis.slice(0, maxPlies)) {
      let mv = null;
      try { mv = c.move(splitUci(uci)); } catch { mv = null; }
      if (!mv) break;
      const isW = mv.color === 'w';
      const prefix = isW ? `${num}.` : (steps.length === 0 ? `${num}…` : '');
      const fenBefore = steps.length ? steps[steps.length - 1].fenAfter : startFen;
      steps.push({ mv, uci, san: mv.san, fenBefore, fenAfter: c.fen(), label: `${prefix}${mv.san}`, check: c.inCheck() });
      if (!isW) num++;
    }
    if (!steps.length) return;

    const tk = ++demoToken;
    coachDemo = {
      running: true,
      holding: true,
      title,
      tone,
      steps,
      activeIdx: -1,
      opts: { startFen, ucis, title, tone, lastMove, maxPlies, autoRestore, delayMs: 0 },
    };
    renderDemoBar();
    updateInteractive();

    if (delayMs > 0) {
      await sleep(delayMs);
      if (destroyed || plan || tk !== demoToken) return;
    }

    board.clearAnnotations();
    board.setPosition(startFen, { animate: true, lastMove });
    await sleep(520);
    if (destroyed || plan || tk !== demoToken) return;

    for (let i = 0; i < steps.length; i++) {
      if (destroyed || plan || tk !== demoToken) return;
      const st = steps[i];
      coachDemo.activeIdx = i;
      renderDemoBar();
      const arrowColor = tone === 'bad' ? 'r' : (i === 0 ? 'g' : 'b');
      board.setArrows([{ from: st.mv.from, to: st.mv.to, color: arrowColor }]);
      board.pulse(st.mv.from);
      await sleep(500);
      if (destroyed || plan || tk !== demoToken) return;
      board.setArrows([]);
      board.playMove({ from: st.mv.from, to: st.mv.to, promotion: st.mv.promotion }, { animate: true });
      sound.play(soundForMove(st.mv, st.check));
      if (i < steps.length - 1) await sleep(1000);
    }

    if (destroyed || plan || tk !== demoToken) return;
    coachDemo.running = false;
    if (autoRestore) {
      await sleep(1100);
      if (destroyed || plan || tk !== demoToken) return;
      coachDemo.holding = false;
      coachDemo.activeIdx = -1;
      const p = plies[viewPly - 1];
      board.setPosition(fens[viewPly], { animate: true, lastMove: p ? [p.from, p.to] : null });
      if (clock && clock.running) clock.last = performance.now();
    } else {
      const lastSt = steps[steps.length - 1];
      board.setArrows([{ from: lastSt.mv.from, to: lastSt.mv.to, color: tone === 'bad' ? 'r' : 'b', opacity: 0.65 }]);
    }
    renderDemoBar();
    updateInteractive();
    if (autoRestore) refreshAnnotations();
  }

  // ---- planning mode (move either side freely without affecting the live game)
  function enterPlan() {
    if (plan || destroyed || phase === 'loading' || phase === 'bot') return;
    stopCoachDemo({ restore: false });
    voice.stop();
    const basePly = viewPly;
    const baseFen = fens[basePly];
    const prev = plies[basePly - 1];
    plan = {
      basePly,
      baseFen,
      baseLast: prev ? [prev.from, prev.to] : null,
      chess: new Chess(baseFen),
      plies: [],
      fens: [baseFen],
      cursor: 0,
    };
    board.clearAnnotations();
    board.setPosition(baseFen, { animate: false, lastMove: plan.baseLast });
    renderAll();
    requestAnimationFrame(() => board.resize());
  }

  function planStep(i) {
    if (!plan) return;
    i = Math.max(0, Math.min(plan.plies.length, i));
    if (i === plan.cursor) return;
    plan.cursor = i;
    plan.chess = new Chess(plan.fens[i]);
    const p = i > 0 ? plan.plies[i - 1] : null;
    board.setPosition(plan.fens[i], { animate: true, lastMove: p ? [p.from, p.to] : plan.baseLast });
    renderAll();
  }

  function resetPlan() {
    if (!plan) return;
    plan.plies = [];
    plan.fens = [plan.baseFen];
    plan.cursor = 0;
    plan.chess = new Chess(plan.baseFen);
    board.setPosition(plan.baseFen, { animate: true, lastMove: plan.baseLast });
    renderAll();
  }

  function exitPlan({ playFirst = null } = {}) {
    if (!plan) return;
    const targetPly = playFirst ? plies.length : viewPly;
    plan = null;
    viewPly = targetPly;
    const p = plies[viewPly - 1];
    board.setPosition(fens[viewPly], { animate: !playFirst, lastMove: p ? [p.from, p.to] : null });
    if (clock && clock.running) clock.last = performance.now();
    renderAll();
    refreshAnnotations();
    requestAnimationFrame(() => board.resize());
    if (playFirst && phase === 'player' && viewPly === plies.length) {
      const m = { from: playFirst.from, to: playFirst.to, promotion: playFirst.uci.slice(4) || undefined };
      const played = board.playMove(m, { animate: true });
      if (played) onUserMove(m);
    }
  }

  function refreshAnnotations() {
    if (destroyed || plan || coachDemo?.running) return;
    const live = viewPly === plies.length;
    if (!live) {
      board.clearAnnotations();
      const p = plies[viewPly - 1];
      if (p?.kind) board.setBadge(p.to, p.kind);
      return;
    }
    let arrows = [];
    let marks = [];
    if (hintState && hintState.fen === chess.fen() && hintState.level >= 0) {
      const hnt = hintState.list[hintState.level];
      arrows = hnt.arrows || [];
      marks = hnt.marks || [];
    } else if (phase === 'player' && toolAnno?.fen === chess.fen()) {
      arrows = toolAnno.arrows;
      marks = toolAnno.marks;
    } else if (phase === 'player') {
      if (liveRes?.fen === chess.fen()) {
        const [l1, l2] = liveRes.res.lines;
        if (arrowOn('arrowBest') && l1?.pv[0]) arrows.push({ ...splitUci(l1.pv[0]), color: 'g' });
        // Only when it is nearly as good as the best move (within 8% winning chance).
        if (arrowOn('arrowSecond') && l1 && l2?.pv[0] && Math.abs(winPct(l1.score, playerColor) - winPct(l2.score, playerColor)) < 8) {
          arrows.push({ ...splitUci(l2.pv[0]), color: 'b', opacity: arrowOn('arrowBest') ? 0.55 : 0.85 });
        }
      }
      if (arrowOn('arrowThreats')) {
        const t = threatsOf(chess.fen());
        arrows = arrows.concat(t.arrows || []);
        marks = marks.concat(t.marks || []);
      }
    } else if (lastFeedback && lastFeedback.ply === plies.length && (phase === 'bot' || phase === 'coach')) {
      const ev = lastFeedback.ev;
      if (phase === 'coach' && BAD_KINDS.has(ev.kind)) {
        if (ev.explanation?.arrows?.length) arrows.push(...ev.explanation.arrows);
        else if (ev.best?.uci) arrows.push({ ...splitUci(ev.best.uci), color: 'g' });
        if (ev.explanation?.marks?.length) marks.push(...ev.explanation.marks);
      } else if (arrowOn('arrowBest') && BAD_KINDS.has(ev.kind) && ev.best?.uci && (o.coach || ev.kind !== 'inaccuracy')) {
        arrows.push({ ...splitUci(ev.best.uci), color: 'g' });
      }
    }
    board.setArrows(arrows);
    board.setMarks(marks);
    const lp = plies[plies.length - 1];
    if (lp && lp.kind && lp.color === playerColor && plies.length === lastFeedback?.ply) board.setBadge(lp.to, lp.kind);
    else board.setBadge(null, null);
  }

  function browse(i) {
    if (i < 0 || i > plies.length || i === viewPly) return;
    stopCoachDemo({ restore: false });
    const prev = viewPly;
    viewPly = i;
    const p = plies[i - 1];
    if (i === prev + 1 && p && board.fen === fens[prev]) {
      const mv = board.playMove({ from: p.from, to: p.to, promotion: p.uci.slice(4) || undefined }, { animate: true });
      if (mv) sound.play(soundForMove(mv, board.game.inCheck()));
    } else {
      board.setPosition(fens[i], { animate: Math.abs(i - prev) <= 2, lastMove: p ? [p.from, p.to] : null });
    }
    if (evals[i]) bar.set(evals[i]);
    renderAll();
    refreshAnnotations();
  }

  function flip() {
    board.flip();
    bar.orient(board.orientation);
    renderStrips();
  }

  // ---- clocks
  let clockTimer = null;
  let lastTickSecond = null;
  function startClockFor(color) {
    if (!clock) return;
    clock.running = color;
    clock.last = performance.now();
    if (!clockTimer) clockTimer = setInterval(tickClock, 100);
    renderClocks();
  }
  function tickClock() {
    if (!clock || !clock.running || phase === 'over' || destroyed) return;
    const now = performance.now();
    if (plan || coachDemo?.running || coachDemo?.holding || phase === 'coach' || document.hidden) { clock.last = now; return; }
    clock[clock.running] -= now - clock.last;
    clock.last = now;
    if (clock.running === playerColor && clock[playerColor] < 10000) {
      const s = Math.ceil(clock[playerColor] / 1000);
      if (s !== lastTickSecond) { lastTickSecond = s; sound.play('tick'); }
    }
    if (clock[clock.running] <= 0) {
      clock[clock.running] = 0;
      const flagged = clock.running;
      const winner = flagged === 'w' ? 'b' : 'w';
      if (!canForceMate(chess.fen(), winner)) endGame({ winner: null, reason: 'timeout vs insufficient material' });
      else endGame({ winner, reason: 'timeout' });
    }
    renderClocks();
  }
  function afterMoveClock(mover) {
    if (!clock) return;
    const gamePlies = plies.length - presetCount;
    if (clock.running === mover) {
      clock[mover] -= performance.now() - clock.last;
      clock[mover] += o.tc.inc;
    } else if (gamePlies > 1) {
      clock[mover] += o.tc.inc;
    }
    if (gamePlies >= 1) startClockFor(mover === 'w' ? 'b' : 'w');
    else renderClocks();
  }

  // ---- opening awareness (live opening identification + Coach opening tips)
  let detectedOpening = null; // { eco, name, course }
  let announcedOpeningFamily = '';
  let announcedOutOfBook = false;
  let wasInBook = o.startFen === START_FEN;
  let openingGuideBtn = null;
  let goodStreak = 0;
  let justTookBack = false;
  // Which kinds of slip keep coming back: recent reviewed games plus this one.
  const slips = new Map();
  const pastSlips = Object.values(store.get('coach.mistakes') || {}).filter((m) => m?.cause && !m.fixed)
    .sort((a, b) => (b.gameDate || 0) - (a.gameDate || 0)).slice(0, 30)
    .reduce((n, m) => n.set(m.cause, (n.get(m.cause) || 0) + 1), new Map());

  function renderSubtitle() {
    if (!bot) return;
    const opTag = detectedOpening ? `${detectedOpening.name.split(':')[0]}${detectedOpening.eco ? ` (${detectedOpening.eco})` : ''}` : (o.from || null);
    subEl.textContent = [
      o.coach ? `Coach Elias · ${bot.elo}` : `${bot.elo}`,
      o.mode !== 'coach' ? o.mode[0].toUpperCase() + o.mode.slice(1) : null,
      o.tc ? o.tc.label : null,
      opTag,
    ].filter(Boolean).join(' · ');
    if (openingGuideBtn) openingGuideBtn.hidden = !(o.coach && o.startFen === START_FEN && plies.length >= 1 && plies.length <= 22);
  }

  async function syncOpeningAwareness({ speak = false, mover = null } = {}) {
    if (destroyed || o.startFen !== START_FEN || plies.length < 2 || plies.length > 24) {
      renderSubtitle();
      return;
    }
    try {
      const mod = await loadCatalogMod();
      if (!mod || destroyed) return;
      const sans = plies.map((p) => p.san);
      const id = await mod.identify(sans);
      const inBookNow = await mod.isBookPosition(chess.fen());
      if (destroyed) return;
      if (id) {
        const fam = id.name.split(':')[0].trim();
        let course = detectedOpening?.course || null;
        if (!course || detectedOpening?.name?.split(':')[0].trim() !== fam) {
          course = await matchCourseForOpening(id.name);
        }
        if (destroyed) return;
        detectedOpening = { eco: id.eco, name: id.name, course };
        renderSubtitle();
        if (o.coach && speak && phase !== 'coach' && plies.length >= 3 && fam !== announcedOpeningFamily) {
          announcedOpeningFamily = fam;
          const sideKey = colorName(playerColor);
          const idea = course?.ideas?.[sideKey]?.[0] || course?.plans?.[sideKey]?.[0] || course?.summary || '';
          const msg = idea
            ? `Aha — we've landed in the ${id.name}! Here's your compass for ${sideKey[0].toUpperCase() + sideKey.slice(1)}: ${idea}`
            : `Nice — we're playing the ${id.name} (${id.eco})! Keep bringing your pieces out smoothly, fight for the centre, and tuck your king away.`;
          coachSpokePly = plies.length;
          setBubble({ who: 'coach', text: msg, speak: true });
        }
      }
      if (o.coach && speak && phase !== 'coach' && wasInBook && !inBookNow && !announcedOutOfBook && plies.length >= 5) {
        announcedOutOfBook = true;
        const opName = detectedOpening?.name?.split(':')[0] || 'opening';
        const whoLeft = mover === playerColor ? "You've taken us" : "I'm taking us";
        const msg = `${whoLeft} off the ${opName} map — pure middlegame chess from here! Trust your instincts, coordinate your pieces, and always check for threats.`;
        if (coachSpokePly !== plies.length) {
          coachSpokePly = plies.length;
          setBubble({ who: 'coach', text: msg, speak: true });
        }
      }
      wasInBook = inBookNow;
    } catch { /* non-fatal */ }
  }

  async function coachOpeningGuide() {
    if (!o.coach || viewPly !== plies.length || destroyed) return;
    stopCoachDemo({ restore: true });
    voice.unlock();
    const fen = chess.fen();
    await syncOpeningAwareness({ speak: false });
    const exMod = await loadExplorerMod();
    let bookMoves = [];
    try {
      bookMoves = ((exMod && await exMod.lookup(fen)) || []).slice(0, 3);
    } catch { bookMoves = []; }
    if (destroyed || chess.fen() !== fen) return;

    const sideKey = colorName(playerColor);
    const opName = detectedOpening?.name || 'the opening';
    const course = detectedOpening?.course;
    const idea = course?.ideas?.[sideKey]?.[0] || course?.plans?.[sideKey]?.[0] || '';
    const arrows = [];
    const items = [];
    if (detectedOpening) items.push({ label: 'Opening', value: `${detectedOpening.name}${detectedOpening.eco ? ` (${detectedOpening.eco})` : ''}` });
    if (bookMoves.length) {
      const total = bookMoves.reduce((s, m) => s + m.n, 0);
      const moveSummary = bookMoves.map((m, i) => {
        if (i < 2 && m.uci) arrows.push({ ...splitUci(m.uci), color: i === 0 ? 'g' : 'b', opacity: i === 0 ? 0.85 : 0.65 });
        return `${m.san} (${Math.round((m.n / total) * 100)}%)`;
      }).join(', ');
      items.push({ label: 'Master book', value: moveSummary });
      resetHint();
      toolAnno = { fen, arrows, marks: [] };
      refreshAnnotations();
      const text = `Here's the playbook for ${opName}: masters usually reach for ${bookMoves.map((m) => m.san).join(', ')} here.${idea ? ` Keep this plan in mind: ${idea}` : ' Keep developing smoothly, claim the centre, and keep your king safe.'}`;
      setBubble({ who: 'coach', text, speak: true, items });
    } else {
      const text = `We're officially out of ${opName} theory now — and that's where the fun begins!${idea ? ` Stick with the core idea: ${idea}` : ' Lean on the basics: activate your pieces, guard your king, and watch what I threaten.'}`;
      setBubble({ who: 'coach', text, speak: true, items: items.length ? items : null });
    }
  }

  // ---- moves
  function pushMove(mv, fenBefore) {
    plies.push({ san: mv.san, uci: mv.from + mv.to + (mv.promotion || ''), from: mv.from, to: mv.to, color: mv.color, captured: mv.captured || null, fenBefore });
    fens.push(chess.fen());
    viewPly = plies.length;
    if (openingGuideBtn) openingGuideBtn.hidden = !(o.coach && o.startFen === START_FEN && plies.length >= 1 && plies.length <= 22);
  }

  function onUserMove({ from, to, promotion }) {
    if (destroyed) return false;
    if (plan) {
      if (plan.cursor < plan.plies.length) {
        plan.plies.length = plan.cursor;
        plan.fens.length = plan.cursor + 1;
      }
      let mv = null;
      try { mv = plan.chess.move({ from, to, promotion }); } catch { mv = null; }
      if (!mv) return false;
      plan.plies.push({ san: mv.san, uci: mv.from + mv.to + (mv.promotion || ''), from: mv.from, to: mv.to, color: mv.color });
      plan.fens.push(plan.chess.fen());
      plan.cursor = plan.plies.length;
      sound.play(soundForMove(mv, plan.chess.inCheck()));
      later(() => renderAll(), 0);
      return true;
    }
    if (phase !== 'player' || viewPly !== plies.length) return false;
    voice.unlock();
    const fenBefore = chess.fen();
    let mv = null;
    try { mv = chess.move({ from, to, promotion }); } catch { mv = null; }
    if (!mv) return false;
    pushMove(mv, fenBefore);
    // Board animates the move itself once we return true.
    later(() => afterPlayerMove(mv, fenBefore), 0);
    return true;
  }

  function checkEnd() {
    if (chess.isCheckmate()) { endGame({ winner: chess.turn() === 'w' ? 'b' : 'w', reason: 'checkmate' }); return true; }
    if (chess.isStalemate()) { endGame({ winner: null, reason: 'stalemate' }); return true; }
    if (chess.isInsufficientMaterial()) { endGame({ winner: null, reason: 'insufficient material' }); return true; }
    if (chess.isThreefoldRepetition()) { endGame({ winner: null, reason: 'repetition' }); return true; }
    if (chess.isDrawByFiftyMoves()) { endGame({ winner: null, reason: '50-move rule' }); return true; }
    return false;
  }

  let turnStart = 0; // when the bot's turn began: its thinking time counts from here
  function thinkDelay() {
    turnStart = Date.now();
    if (bot?.engine?.human) return sleep(150); // human bots decide their own pace once they have the move
    const range = bot?.engine?.thinkMs || [500, 1400];
    let ms = range[0] + Math.random() * Math.max(0, range[1] - range[0]);
    if (clock) ms = Math.min(ms, clock[botColor] / 40);
    return sleep(Math.max(150, ms));
  }

  async function afterPlayerMove(mv, fenBefore) {
    if (destroyed) return;
    stopCoachDemo({ restore: false });
    q.cancel();
    resetHint();
    lastFeedback = null;
    sound.play(soundForMove(mv, chess.inCheck()));
    afterMoveClock(playerColor);
    phase = 'bot';
    feedbackEl.hidden = true;
    renderAll();
    refreshAnnotations();
    if (checkEnd()) return;
    const epoch = q.epoch;
    const think = thinkDelay();
    const uci = mv.from + mv.to + (mv.promotion || '');
    const plyIndex = plies.length;
    const wantFeedback = o.coach || o.assist.has('feedback');
    const b = wantFeedback ? budget('move') : { depth: 8 };
    let ev = null;
    try {
      ev = await q.run(() => evaluateWith(q, fenBefore, uci, { ...b, ply: plyOfFen(fenBefore) + 1, prevOpponentClass: prevBotKind, prev: plies[plyIndex - 2] || null }));
    } catch {
      ev = null;
    }
    if (destroyed || epoch !== q.epoch || plies.length !== plyIndex) return;
    if (ev) {
      evals[plyIndex - 1] = ev.evalBefore;
      evals[plyIndex] = ev.evalAfter;
      if (viewPly === plies.length) bar.set(ev.evalAfter);
      if (wantFeedback) {
        plies[plyIndex - 1].kind = ev.kind;
        lastFeedback = { ply: plyIndex, ev };
        renderMoves();
        refreshAnnotations();
      }
    }
    if (o.coach && ev) {
      const paused = coachReact(mv, ev);
      if (paused) { syncOpeningAwareness({ speak: false, mover: playerColor }); return; }
      syncOpeningAwareness({ speak: true, mover: playerColor });
    } else if (ev) {
      if (o.assist.has('feedback')) showFeedback(ev, mv);
      reactToPlayer(ev);
      syncOpeningAwareness({ speak: false, mover: playerColor });
    }
    await think;
    if (destroyed || epoch !== q.epoch) return;
    await doBotMove();
  }

  function showFeedback(ev, mv) {
    const k = CLASSIFICATIONS[ev.kind];
    const bad = BAD_KINDS.has(ev.kind);
    const showText = bad || ev.kind === 'brilliant' || ev.kind === 'great';
    const actions = [];
    if (bad && ev.best?.pv?.length && ev.fenBefore) {
      const prevPly = plies[plies.length - 2];
      actions.push(h('button', {
        class: 'btn btn-secondary btn-sm',
        onclick: () => {
          if ((coachDemo?.running || coachDemo?.holding) && coachDemo.tone === 'good') {
            stopCoachDemo({ restore: true });
            return;
          }
          animateCoachLine({
            startFen: ev.fenBefore,
            ucis: ev.best.pv,
            title: `Better: ${ev.best.san || ''}`.trim(),
            tone: 'good',
            lastMove: prevPly ? [prevPly.from, prevPly.to] : null,
            maxPlies: 4,
          });
        },
      }, icon('play', 13), 'Show better'));
    }
    if (bad && ev.replyPv?.length && ev.fenAfter) {
      actions.push(h('button', {
        class: 'btn btn-secondary btn-sm',
        onclick: () => {
          if ((coachDemo?.running || coachDemo?.holding) && coachDemo.tone === 'bad') {
            stopCoachDemo({ restore: true });
            return;
          }
          animateCoachLine({
            startFen: ev.fenAfter,
            ucis: ev.replyPv,
            title: `Why ${mv.san} slips`,
            tone: 'bad',
            lastMove: [mv.from, mv.to],
            maxPlies: 3,
          });
        },
      }, icon('flag', 13), 'Show why'));
    }
    if (bad && (ev.kind === 'blunder' || ev.kind === 'mistake') && o.assist.has('takebacks')) {
      actions.push(h('button', { class: 'btn btn-secondary btn-sm', onclick: () => takeback() }, 'Take back'));
    }
    setKids(feedbackEl,
      h('div', { class: 'play-feedback-head' }, badge(ev.kind), h('span', { class: 'play-feedback-san' }, mv.san)),
      showText ? h('div', { class: 'play-feedback-text' }, ev.explanation.text) : null,
      actions.length ? h('div', { class: 'play-feedback-actions' }, actions) : null,
    );
    feedbackEl.style.setProperty('--fb-color', k?.color || 'var(--surface)');
    feedbackEl.hidden = false;
  }

  function reactToPlayer(ev) {
    if (ev.kind === 'blunder' || (ev.kind === 'mistake' && ev.wpLoss > 0.15)) botSay('blunderPlayer', { prob: 0.75 });
    else if (ev.kind === 'brilliant' || ev.kind === 'great') botSay('goodMovePlayer', { force: true });
    else if (ev.kind === 'best' && ev.wpLoss === 0 && Math.random() < 0.12) botSay('goodMovePlayer', { prob: 1 });
  }

  /** The habit behind a slip, said once, and named as a pattern when it keeps happening. */
  function habitNote(cause) {
    const habit = HABITS[cause];
    if (!habit) return '';
    const here = (slips.get(cause) || 0) + 1;
    slips.set(cause, here);
    if (here === 2) return ` That's twice this game: ${habit.name}. ${habit.tip}`;
    if (here > 2) return ` Same pattern again, ${habit.name}. Slow down on this one.`;
    return pastSlips.get(cause) >= 3 ? ` This one keeps coming up in your games: ${habit.name}. ${habit.tip}` : ` ${habit.tip}`;
  }

  /** Coach reaction to the student's move. Returns true when play pauses for a decision. */
  function coachReact(mv, ev) {
    const san = mv.san;
    const kind = ev.kind;
    if (BAD_KINDS.has(kind)) {
      goodStreak = 0;
      justTookBack = false;
      phase = 'coach';
      renderAll();
      refreshAnnotations();
      const text = ev.explanation.text + (kind === 'inaccuracy' ? '' : habitNote(ev.explanation.cause));
      const prevPly = plies[plies.length - 2];
      const prevLast = prevPly ? [prevPly.from, prevPly.to] : null;
      const hasBest = !!(ev.best?.pv?.length && ev.fenBefore && ev.best.uci !== (mv.from + mv.to + (mv.promotion || '')));
      const hasReply = !!(ev.replyPv?.length && ev.fenAfter);
      const watchBetter = () => {
        if ((coachDemo?.running || coachDemo?.holding) && coachDemo.tone === 'good') {
          stopCoachDemo({ restore: true });
          return;
        }
        animateCoachLine({
          startFen: ev.fenBefore, ucis: ev.best.pv, title: `Better: ${ev.best.san || ''}`.trim(),
          tone: 'good', lastMove: prevLast, maxPlies: 4, autoRestore: false,
        });
      };
      const watchWhy = () => {
        if ((coachDemo?.running || coachDemo?.holding) && coachDemo.tone === 'bad') {
          stopCoachDemo({ restore: true });
          return;
        }
        animateCoachLine({
          startFen: ev.fenAfter, ucis: ev.replyPv, title: `Why ${san} slips`,
          tone: 'bad', lastMove: [mv.from, mv.to], maxPlies: 3, autoRestore: false,
        });
      };
      const actions = [
        { label: 'Try again', kind: 'primary', onClick: () => { stopCoachDemo({ restore: false }); voice.stop(); takeback({ coach: true }); } },
        hasBest ? { label: 'Show better', kind: 'secondary', onClick: () => watchBetter() } : null,
        hasReply ? { label: 'Show why', kind: 'secondary', onClick: () => watchWhy() } : null,
        { label: 'Continue', kind: 'secondary', onClick: () => { stopCoachDemo({ restore: true }); voice.stop(); continueAfterCoach(); } },
      ].filter(Boolean);
      // Keep the board still with clear arrows while Elias explains; let the student tap Show better / Show why at their own pace.
      setBubble({ who: 'coach', kind, text, speak: true, actions });
      return true;
    }
    const isSharp = kind === 'brilliant' || kind === 'great' || kind === 'best' || kind === 'excellent';
    if (isSharp) goodStreak++;
    else goodStreak = 0;
    const fname = studentFirstName();
    const nameComma = fname ? `, ${fname}` : '';
    let text = null;
    if (kind === 'brilliant' || kind === 'great') {
      justTookBack = false;
      text = ev.explanation.text;
    } else if (justTookBack) {
      justTookBack = false;
      text = fill(pickFresh('comeback', COACH_CHAT.comeback), { san, nameComma });
    } else if (goodStreak >= 3 && (goodStreak === 3 || goodStreak % 3 === 0)) {
      text = fill(pickFresh('streak', COACH_CHAT.streak), { n: goodStreak, san, nameComma });
    } else if (TACTIC_TAGS.has(ev.explanation.tag) || (ev.explanation.tag && kind !== 'book' && Math.random() < 0.4)) {
      text = ev.explanation.text; // say what the move achieved, not just that it was good
    } else if (kind === 'book' && Math.random() < 0.35) {
      text = fill(pickFresh('book', COACH_CHAT.book), { san });
    } else if (kind === 'best' && Math.random() < 0.2) {
      text = fill(pickFresh('praiseBest', COACH_CHAT.praiseBest), { san });
    } else if ((kind === 'excellent' || kind === 'good') && Math.random() < 0.1) {
      text = fill(pickFresh('praiseGood', COACH_CHAT.praiseGood), { san });
    }
    if (text) {
      coachSpokePly = plies.length;
      setBubble({ who: 'coach', kind, text, speak: true });
    }
    return false;
  }

  async function continueAfterCoach() {
    if (phase !== 'coach') return;
    stopCoachDemo({ restore: true });
    phase = 'bot';
    setBubble({ who: 'coach', text: pickFresh('continue', COACH_CHAT.continuePlay) });
    renderAll();
    const epoch = q.epoch;
    await thinkDelay();
    if (destroyed || epoch !== q.epoch) return;
    doBotMove();
  }

  async function doBotMove() {
    if (destroyed || phase === 'over') return;
    phase = 'bot';
    renderStrips();
    const fen = chess.fen();
    const epoch = q.epoch;
    let res;
    try {
      res = await q.run(() => botMove(fen, bot, {
        plyCount: plyOfFen(fen), history: o.startFen === START_FEN ? plies.map((p) => p.san) : null,
        last: plies.at(-1) || null, clockMs: clock ? clock[botColor] : null,
      }));
      if (res.resign && !o.coach) {
        if (destroyed || epoch !== q.epoch || phase === 'over') return;
        botSay('losing', { force: true });
        endGame({ winner: playerColor, reason: 'resignation' });
        return;
      }
      if (res.thinkMs) await sleep(Math.max(0, res.thinkMs - (Date.now() - turnStart)));
    } catch (e) {
      if (e?.cancelled || destroyed || epoch !== q.epoch) return;
      console.error(e);
      // The engine died: play something sensible so the game never stalls.
      const m = onFeel(fen, chess.moves({ verbose: true }));
      res = { from: m.from, to: m.to, promotion: m.promotion };
    }
    if (destroyed || epoch !== q.epoch || chess.fen() !== fen || phase === 'over') return;
    stopCoachDemo({ restore: false });
    let mv = null;
    try { mv = chess.move({ from: res.from, to: res.to, promotion: res.promotion }); } catch { mv = null; }
    if (!mv) return;
    prevBotKind = null; // set again once the live analysis classifies this move
    pushMove(mv, fen);
    if (board.fen !== fen) {
      const prev = plies[plies.length - 2];
      board.setPosition(fen, { animate: false, lastMove: prev ? [prev.from, prev.to] : null });
    }
    board.playMove({ from: mv.from, to: mv.to, promotion: mv.promotion }, { animate: true });
    sound.play(soundForMove(mv, chess.inCheck()));
    afterMoveClock(botColor);
    phase = 'player';
    feedbackEl.hidden = !(o.assist.has('feedback') && lastFeedback);
    renderAll();
    refreshAnnotations();
    if (checkEnd()) return;
    if (o.coach) {
      syncOpeningAwareness({ speak: true, mover: botColor });
      const quiet = coachSpokePly !== plies.length - 1 && coachSpokePly !== plies.length;
      const plot = quiet ? threatQuestion(mv) : null;
      if (plot || (quiet && Math.random() < 0.3)) {
        const t = plot || coachIntention(fen, mv, playerColor);
        if (plot) coachSpokePly = plies.length;
        if (t) setBubble({ who: 'coach', text: t, speak: true });
      }
    } else {
      syncOpeningAwareness({ speak: false, mover: botColor });
      if (chess.inCheck()) botSay('check', { prob: 0.5 });
      else if (mv.captured && mv.captured !== 'p') botSay('capture', { prob: 0.45 });
      else if (mv.captured) botSay('capture', { prob: 0.15 });
    }
    startLive(mv, fen);
  }

  /** Under 1500, a real threat by the coach becomes a question, so spotting threats turns into a habit. */
  function threatQuestion(mv) {
    if ((store.get('coach.playRating') || 800) >= 1500 || chess.inCheck()) return null;
    const shot = bestShot(withTurn(chess.fen(), botColor));
    if (!shot || shot.value < 300) return null;
    const mine = shot.uci.slice(0, 2) === mv.to;
    return pickFresh('threat_q', [
      `Before you move: what is ${mine ? `my ${PIECE_NAME[mv.piece]} on ${mv.to}` : 'my last move'} up to?`,
      'Pause here. If it were my turn again, what would I play?',
      `${mv.san} comes with an idea. Find my threat first, then pick your move.`,
    ]);
  }

  /** Background analysis of the position the player has to move in. */
  function startLive(botMv, fenBeforeBot) {
    if (phase !== 'player' || destroyed) return;
    const fen = chess.fen();
    const epoch = q.epoch;
    const needSecond = o.coach || o.assist.has('feedback') || arrowOn('arrowSecond');
    const multipv = needSecond ? 2 : 1;
    const plyIndex = plies.length;
    q.run(() => q.analyse(fen, {
      ...budget('live'), multipv,
      onInfo: (info) => {
        if (info.multipv === 1 && info.depth >= 8 && epoch === q.epoch && viewPly === plyIndex && evalVisible) bar.set(info.score);
      },
    })).then((res) => {
      if (destroyed || epoch !== q.epoch || plies.length !== plyIndex) return;
      liveRes = { fen, res };
      const score = res.lines[0].score;
      evals[plyIndex] = score;
      if (viewPly === plyIndex) bar.set(score);
      // classify the bot's move for "miss" detection on the player's next move
      if (botMv && fenBeforeBot) {
        const prev = q.cached(fenBeforeBot, 1, 1);
        if (prev) {
          prevBotKind = classify({
            played: botMv.from + botMv.to + (botMv.promotion || ''), best: prev.lines[0].pv[0],
            evalBefore: prev.lines[0].score, evalAfter: score, secondBestEval: prev.lines[1]?.score ?? null, fenBefore: fenBeforeBot,
          });
        } else prevBotKind = null;
      }
      moodChat(score);
      refreshAnnotations();
    }).catch(() => {});
  }

  function moodChat(score) {
    if (o.coach) return;
    const wpBot = winPct(score, botColor);
    if (wpBot >= 85 && botMoodShown !== 'winning') { botMoodShown = 'winning'; botSay('winning', { prob: 0.8 }); }
    else if (wpBot <= 15 && botMoodShown !== 'losing') { botMoodShown = 'losing'; botSay('losing', { prob: 0.8 }); }
    else if (wpBot > 30 && wpBot < 70) botMoodShown = null;
  }

  // ---- assists
  async function showHint() {
    if (!o.assist.has('hints') || phase !== 'player' || viewPly !== plies.length) return;
    stopCoachDemo({ restore: true });
    voice.unlock();
    const fen = chess.fen();
    if (!hintState || hintState.fen !== fen) hintState = { fen, level: -1, list: null, pv: null };
    if (hintState.level >= 2) {
      const watchHint = hintState.pv?.length ? () => animateCoachLine({
        startFen: fen, ucis: hintState.pv, title: 'Suggested line', tone: 'good',
        lastMove: plies.length ? [plies.at(-1).from, plies.at(-1).to] : null, maxPlies: 4, autoRestore: true,
      }) : null;
      setBubble({
        who: o.coach ? 'coach' : 'hint', text: hintState.list[2].text,
        actions: watchHint ? [{ label: 'Watch line', kind: 'secondary', onClick: watchHint }] : [],
      });
      watchHint?.();
      return;
    }
    if (!hintState.list) {
      setBubble({ who: o.coach ? 'coach' : 'hint', text: 'Let me look at the position…' });
      const epoch = q.epoch;
      let res;
      try {
        res = await q.run(() => q.analyse(fen, { ...budget('hint'), multipv: 1 }));
      } catch {
        return;
      }
      if (destroyed || epoch !== q.epoch || chess.fen() !== fen || !hintState || hintState.fen !== fen) return;
      const l = res.lines[0];
      hintState.pv = l.pv || [];
      hintState.list = hintsFor(fen, { uci: l.pv[0], pv: l.pv, san: l.san[0], score: l.score, prev: plies.at(-1) || null });
    }
    hintState.level++;
    if (hintState.level === 0) {
      hintsUsed++;
      if (o.coach) store.update('coach.assists', (a) => ({ ...(a || {}), hints: ((a || {}).hints || 0) + 1 }));
    }
    const hnt = hintState.list[hintState.level];
    const watchHint = hintState.level >= 2 && hintState.pv?.length ? () => animateCoachLine({
      startFen: fen, ucis: hintState.pv, title: 'Suggested line', tone: 'good',
      lastMove: plies.length ? [plies.at(-1).from, plies.at(-1).to] : null, maxPlies: 4, autoRestore: true,
    }) : null;
    setBubble({
      who: o.coach ? 'coach' : 'hint', text: hnt.text, speak: o.coach,
      actions: watchHint ? [{ label: 'Watch line', kind: 'secondary', onClick: watchHint }] : [],
    });
    hintBubble = true;
    btnHint.querySelector('span').textContent = hintState.level >= 2 ? 'Hint 3/3' : `Hint ${hintState.level + 2}/3`;
    if (hintState.level === 0 && hnt.marks?.[0]) board.pulse(hnt.marks[0].square);
    refreshAnnotations();
    if (watchHint) {
      animateCoachLine({
        startFen: fen, ucis: hintState.pv, title: 'Suggested line', tone: 'good',
        lastMove: plies.length ? [plies.at(-1).from, plies.at(-1).to] : null, maxPlies: 4, autoRestore: true, delayMs: 350,
      });
    }
  }

  function canTakeback() {
    // returns how many plies a takeback would undo (0 = none)
    const n = chess.turn() === playerColor ? 2 : 1;
    if (plies.length - n < presetCount) return 0;
    const undone = plies.slice(plies.length - n);
    return undone.some((p) => p.color === playerColor) ? n : 0;
  }

  function canTakebackAfterMate() {
    return phase === 'over'
      && result?.reason === 'checkmate'
      && result?.outcome === 'loss'
      && (o.coach || o.assist.has('takebacks'))
      && canTakeback() > 0;
  }

  function takeback({ coach = false } = {}) {
    if (phase === 'loading') return;
    const fromMate = canTakebackAfterMate();
    if (phase === 'over' && !fromMate) return;
    if (!o.assist.has('takebacks') && !coach && !fromMate) return;
    stopCoachDemo({ restore: false });
    const n = canTakeback();
    if (!n) { toast('Nothing to take back'); return; }
    q.cancel();
    if (fromMate) {
      if (overSheet) { overSheet.close(); overSheet = null; }
      if (reviewAbort) { reviewAbort.abort(); reviewAbort = null; }
      quickReview = null;
      quickState = 'none';
      if (overUndo?.recordId) store.removeGame(overUndo.recordId);
      if (overUndo?.prevBotRec && bot?.id && !o.coach) {
        store.set(`bots.${bot.id}`, overUndo.prevBotRec);
      }
      if (overUndo?.prevCoachState && o.coach) {
        store.update('coach', (c) => ({
          ...(c || {}),
          playRating: overUndo.prevCoachState.playRating ?? 800,
          games: overUndo.prevCoachState.games ?? 0,
        }));
      }
      result = null;
      record = null;
      overUndo = null;
      coachTools.hidden = !o.coach;
    }
    for (let i = 0; i < n; i++) {
      chess.undo();
      plies.pop();
      fens.pop();
      evals.length = Math.min(evals.length, fens.length);
    }
    viewPly = plies.length;
    resetHint();
    lastFeedback = null;
    liveRes = null;
    prevBotKind = null;
    feedbackEl.hidden = true;
    takebacksUsed++;
    if (o.coach) store.update('coach.assists', (a) => ({ ...(a || {}), takebacks: ((a || {}).takebacks || 0) + 1 }));
    const p = plies[plies.length - 1];
    board.setPosition(chess.fen(), { animate: true, lastMove: p ? [p.from, p.to] : null });
    if (evals[plies.length]) bar.set(evals[plies.length]);
    phase = 'player';
    if (clock && plies.length - presetCount >= 1) startClockFor(playerColor);
    else if (clock) { clock.running = null; renderClocks(); }
    if (fromMate) {
      justTookBack = true;
      if (o.coach) {
        setBubble({ who: 'coach', text: "Checkmate taken back — let's rewind and see how you can defend that threat!", speak: true });
      } else {
        hideBubble();
        toast('Checkmate taken back — your move', { kind: 'info' });
      }
    } else if (coach) {
      justTookBack = true;
      setBubble({ who: 'coach', text: pickFresh('retry', COACH_CHAT.retryPrompt), speak: true });
    } else hideBubble();
    renderAll();
    refreshAnnotations();
    startLive();
  }

  async function coachThreat() {
    if (phase !== 'player' || viewPly !== plies.length) return;
    stopCoachDemo({ restore: true });
    const fen = chess.fen();
    const oppFen = withTurn(fen, botColor);
    resetHint();
    let line = null;
    if (!chess.inCheck()) {
      setBubble({ who: 'coach', text: "Good question to ask. Let me see what I'd do with a free move…" });
      const epoch = q.epoch;
      try {
        line = (await q.run(() => q.analyse(oppFen, { ...budget('hint'), multipv: 1 }))).lines[0];
      } catch { /* cancelled or not searchable: the static scan below still answers */ }
      if (destroyed || epoch !== q.epoch || phase !== 'player' || chess.fen() !== fen) return;
    }
    const t = threatsOf(fen, line);
    toolAnno = { fen, arrows: t.arrows || [], marks: t.marks || [] };
    refreshAnnotations();
    const playThreat = (delayMs) => animateCoachLine({
      startFen: oppFen, ucis: t.pv, title: "Opponent's threat", tone: 'bad',
      lastMove: plies.length ? [plies.at(-1).from, plies.at(-1).to] : null, maxPlies: Math.min(3, t.pv.length), autoRestore: true, delayMs,
    });
    const showThreatAnim = t.threatUci ? () => playThreat() : null;
    setBubble({
      who: 'coach', text: t.text, speak: true,
      actions: showThreatAnim ? [{ label: 'Watch threat', kind: 'secondary', onClick: showThreatAnim }] : [],
    });
    if (showThreatAnim) playThreat(320);
    store.update('coach.assists', (a) => ({ ...(a || {}), threats: ((a || {}).threats || 0) + 1 }));
  }

  function coachExplain() {
    if (viewPly !== plies.length) return;
    const fen = chess.fen();
    const score = evals[plies.length] || liveRes?.res.lines[0]?.score;
    const d = describePosition(fen, score, { color: playerColor, student: true });
    setBubble({ who: 'coach', text: d.text, speak: true, items: d.items });
    store.update('coach.assists', (a) => ({ ...(a || {}), explains: ((a || {}).explains || 0) + 1 }));
  }

  // ---- options
  function openOptions() {
    const live = phase !== 'over' && phase !== 'loading';
    const s = store.get('settings') || {};
    const rows = h('div', { class: 'stack play-options' },
      h('div', { class: 'grid-2' },
        h('button', { class: 'btn btn-secondary', disabled: !live, onclick: () => { sh.close(); resign(); } }, icon('flag', 20), 'Resign'),
        h('button', { class: 'btn btn-secondary', disabled: !live || phase !== 'player', onclick: () => { sh.close(); offerDraw(); } }, icon('handshake', 20), 'Offer draw')),
      live ? h('button', {
        class: 'btn btn-secondary btn-block',
        onclick: () => {
          sh.close();
          exitedWithoutLoss = true;
          back(o.coach ? '/coach' : '/bots');
        },
      }, icon('back', 18), 'Exit game (no loss)') : null,
      h('div', { class: 'grid-2' },
        h('button', { class: 'btn btn-secondary', onclick: () => { sh.close(); flip(); } }, icon('flip', 20), 'Flip board'),
        h('button', { class: 'btn btn-secondary', onclick: () => copyText(pgnOf(buildRecord(result || { result: '*', reason: '' })), 'PGN copied') }, icon('share', 20), 'Copy PGN')),
      ...(o.mode === 'challenge' ? [] : ARROW_PREFS.map(({ key, label }) => toggle(label, arrowOn(key), (v) => {
        store.set(`settings.${key}`, v);
        // The live search only asks for a second line when something needs it.
        if (v && key === 'arrowSecond' && phase === 'player' && !liveRes?.res.lines[1]) startLive();
        refreshAnnotations();
      }))),
      o.mode !== 'challenge' ? toggle('Evaluation bar', evalVisible, (v) => {
        evalVisible = v;
        bar.el.hidden = !v;
        requestAnimationFrame(() => board.resize());
        if (v && evals[viewPly]) bar.set(evals[viewPly]);
      }) : null,
      toggle('Sound', s.sound !== false, (v) => store.set('settings.sound', v)),
      toggle(o.coach ? 'Coach voice' : 'Voice', s.voice !== false, (v) => { store.set('settings.voice', v); if (!v) voice.stop(); }),
      h('div', { class: 'muted play-options-meta' }, [
        o.coach ? `Coach at ${bot?.elo}` : `${bot?.name} (${bot?.elo})`,
        o.mode === 'coach' ? null : o.mode[0].toUpperCase() + o.mode.slice(1),
        o.tc ? o.tc.label : 'No clock',
        o.from ? `From: ${o.from}` : null,
        hintsUsed ? `${hintsUsed} hint${hintsUsed > 1 ? 's' : ''}` : null,
        takebacksUsed ? `${takebacksUsed} takeback${takebacksUsed > 1 ? 's' : ''}` : null,
      ].filter(Boolean).join(' · ')),
    );
    const sh = sheet({ title: 'Options', body: rows });
  }

  async function resign() {
    if (phase === 'over' || phase === 'loading') return;
    const ok = await confirmDialog('Resign this game?', { ok: 'Resign', cancel: 'Keep playing' });
    if (!ok || phase === 'over' || destroyed) return;
    endGame({ winner: botColor, reason: 'resignation' });
  }

  async function offerDraw() {
    if (phase !== 'player') return;
    const fen = chess.fen();
    const epoch = q.epoch;
    setBubble({ who: o.coach ? 'coach' : 'bot', text: 'Let me think about that…' });
    let score = evals[plies.length];
    if (!score) {
      try {
        score = (await q.run(() => q.analyse(fen, { depth: 10, multipv: 1 }))).lines[0].score;
      } catch {
        return;
      }
    }
    if (destroyed || epoch !== q.epoch || chess.fen() !== fen || phase !== 'player') return;
    const botCp = score.mate != null ? (score.mate > 0 === (botColor === 'w') ? 10000 : -10000) : (botColor === 'w' ? score.cp : -score.cp);
    const fullmove = Number(fen.split(' ')[5]) || 1;
    const dead = chess.isInsufficientMaterial() || !(canForceMate(fen, 'w') || canForceMate(fen, 'b'));
    if (dead || (fullmove >= 30 && botCp <= 0)) {
      setBubble({ who: o.coach ? 'coach' : 'bot', text: o.coach ? 'A draw seems fair. Well played.' : 'Alright, I accept the draw.' });
      endGame({ winner: null, reason: 'agreement' });
    } else {
      const why = fullmove < 30 ? 'It is too early for a draw — let\'s play on.' : 'I think I still have chances here. Let\'s play on.';
      setBubble({ who: o.coach ? 'coach' : 'bot', text: o.coach ? `I'll decline. ${why}` : `No thanks. ${why}` });
    }
  }

  function leave() {
    if (phase !== 'over' && phase !== 'loading' && plies.length - presetCount >= 1 && plies.some((p, i) => i >= presetCount && p.color === playerColor)) {
      const sh = sheet({
        title: 'Leave this game?',
        body: h('p', { class: 'muted', style: { margin: 0, fontSize: '14px', lineHeight: '1.45' } },
          'You can leave right now without counting a loss, or resign if you want the result saved to your record.'),
        actions: [
          {
            label: 'Exit without loss',
            kind: 'primary',
            onClick: () => {
              sh.close();
              if (destroyed) return;
              exitedWithoutLoss = true;
              back(o.coach ? '/coach' : '/bots');
            },
          },
          {
            label: 'Resign & save game',
            kind: 'secondary',
            onClick: () => {
              sh.close();
              if (destroyed) return;
              endGame({ winner: botColor, reason: 'resignation', silent: true });
              back(o.coach ? '/coach' : '/bots');
            },
          },
          {
            label: 'Keep playing',
            kind: 'secondary',
            onClick: () => sh.close(),
          },
        ],
      });
      return;
    }
    back(o.coach ? '/coach' : '/bots');
  }

  // ---- end of game
  function buildRecord({ result: res, reason }) {
    const rec = {
      id: record?.id || `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      ms: record?.ms || Date.now(),
      mode: o.recordMode || (o.coach ? 'coach' : o.from ? 'opening' : 'bot'),
      opp: { id: bot?.id, name: bot?.name, elo: bot?.elo },
      color: colorName(playerColor),
      result: res,
      reason,
      moves: plies.map((p) => p.san),
      tc: o.tc ? o.tc.label : 'none',
    };
    if (o.startFen !== START_FEN) rec.startFen = o.startFen;
    if (o.from) rec.from = o.from;
    if (o.mode && o.mode !== 'coach') rec.assistMode = o.mode;
    if (hintsUsed) rec.hints = hintsUsed;
    if (takebacksUsed) rec.takebacks = takebacksUsed;
    if (hintsUsed || takebacksUsed) rec.assisted = true;
    return rec;
  }

  function saveRecord(rec) {
    store.update('games', (g) => [rec, ...(g || []).filter((x) => x.id !== rec.id)].slice(0, 500));
  }

  function endGame({ winner, reason, silent = false }) {
    if (phase === 'over' || destroyed) return;
    stopCoachDemo({ restore: false });
    if (plan) {
      plan = null;
      const lp = plies[plies.length - 1];
      viewPly = plies.length;
      board.setPosition(fens[viewPly], { animate: false, lastMove: lp ? [lp.from, lp.to] : null });
    }
    phase = 'over';
    q.cancel();
    if (clock) clock.running = null;
    clearInterval(clockTimer);
    clockTimer = null;
    const res = winner === 'w' ? '1-0' : winner === 'b' ? '0-1' : '1/2-1/2';
    const outcome = winner == null ? 'draw' : winner === playerColor ? 'win' : 'loss';
    const prevBotRec = (bot?.id && !o.coach) ? { w: 0, l: 0, d: 0, ...(store.get(`bots.${bot.id}`) || {}) } : null;
    const prevCoachState = o.coach ? { playRating: 800, games: 0, ...(store.get('coach') || {}) } : null;
    result = { result: res, reason, winner, outcome };
    record = buildRecord(result);
    overUndo = (outcome === 'loss' && reason === 'checkmate' && (o.coach || o.assist.has('takebacks')) && canTakeback() > 0)
      ? { recordId: record.id, prevBotRec, prevCoachState }
      : null;
    saveRecord(record);
    // bot record
    if (bot?.id && !o.coach) {
      store.update(`bots.${bot.id}`, (r) => {
        const x = { w: 0, l: 0, d: 0, ...(r || {}) };
        x[outcome === 'win' ? 'w' : outcome === 'loss' ? 'l' : 'd']++;
        x.last = Date.now();
        return x;
      });
    }
    if (o.coach) {
      const delta = outcome === 'win' ? 50 : outcome === 'draw' ? 10 : -40;
      store.update('coach', (c) => {
        const cur = { playRating: 800, games: 0, ...(c || {}) };
        return { ...cur, playRating: Math.max(250, Math.min(3200, (cur.playRating || 800) + delta)), games: (cur.games || 0) + 1 };
      });
    }
    sound.play('end');
    updateInteractive();
    renderAll();
    refreshAnnotations();
    feedbackEl.hidden = true;
    const endText = endLine(outcome);
    if (o.coach) setBubble({ who: 'coach', text: endText, speak: !silent });
    else if (endText) setBubble({ who: 'bot', text: endText });
    if (typeof o.onEnd === 'function') {
      try { o.onEnd(record); } catch (e) { console.error(e); }
    }
    if (silent) return;
    showOverPanel();
    later(() => showOverSheet(), 450);
    runQuickReview();
  }

  function endLine(outcome) {
    if (o.coach) {
      const delta = outcome === 'win' ? '+50' : outcome === 'draw' ? '+10' : '−40';
      const r = store.get('coach.playRating');
      const fname = studentFirstName();
      const nameComma = fname ? `, ${fname}` : '';
      return `${fill(pickFresh(`end_${outcome}`, COACH_CHAT[outcome]), { nameComma })} (Coach level ${delta} → ${r})`;
    }
    const key = outcome === 'win' ? 'loss' : outcome === 'loss' ? 'win' : 'draw'; // from the bot's view
    return pick(bot?.chat?.[key]) || '';
  }

  function resultTitle() {
    if (!result) return '';
    return result.outcome === 'win' ? 'You Won!' : result.outcome === 'loss' ? `${bot?.name || 'Opponent'} Won` : 'Draw';
  }
  function reasonText() {
    const r = result.reason;
    const map = {
      checkmate: 'by checkmate', resignation: 'by resignation', timeout: 'on time', stalemate: 'by stalemate',
      repetition: 'by repetition', 'insufficient material': 'by insufficient material', '50-move rule': 'by the 50-move rule',
      agreement: 'by agreement', 'timeout vs insufficient material': 'timeout vs insufficient material',
    };
    return map[r] || r;
  }

  function reviewPath(narrate) {
    return buildPath('/review', { game: record.id, narrate: narrate ? 1 : null });
  }
  function analysisPath() {
    return buildPath('/analysis', { fen: o.startFen !== START_FEN ? o.startFen : null, moves: plies.map((p) => p.san).join(' '), orient: colorName(playerColor) });
  }
  function doRematch() {
    const next = { ...rawOpts };
    next.color = o.colorChoice; // keep the side chosen at setup; only Random re-rolls
    if (o.coach) next.coach = true;
    rematch(next);
  }

  function overButtons(sh) {
    const close = () => sh && sh.close();
    const canUndoMate = canTakebackAfterMate();
    return [
      canUndoMate ? h('button', { class: 'btn btn-primary btn-block', onclick: () => { close(); takeback(); } }, icon('undo', 20), 'Take back & try again') : null,
      h('button', { class: `btn ${canUndoMate ? 'btn-secondary' : 'btn-primary'} btn-block`, onclick: () => { close(); navigate(reviewPath(o.coach)); } }, icon('star', 20), o.coach ? 'Review with Coach' : 'Game Review'),
      h('div', { class: 'grid-2' },
        h('button', { class: 'btn btn-secondary', onclick: () => { close(); doRematch(); } }, icon('refresh', 20), 'Rematch'),
        o.coach
          ? h('button', { class: 'btn btn-secondary', onclick: () => { close(); navigate(reviewPath(false)); } }, icon('analysis', 20), 'Review')
          : h('button', { class: 'btn btn-secondary', onclick: () => { close(); navigate(buildPath('/bots', { bot: bot?.id })); } }, icon('bot', 20), 'New bot')),
      h('div', { class: 'grid-2' },
        h('button', { class: 'btn btn-secondary', onclick: () => { close(); navigate(analysisPath()); } }, icon('analysis', 20), 'Analysis'),
        h('button', { class: 'btn btn-secondary', onclick: () => copyText(pgnOf(record), 'PGN copied') }, icon('share', 20), 'Copy PGN')),
    ].filter(Boolean);
  }

  function showOverPanel() {
    const canUndoMate = canTakebackAfterMate();
    const panel = h('div', { class: 'play-over-inline' },
      h('div', { class: 'play-over-inline-title' }, resultTitle(), h('span', { class: 'muted' }, ` ${reasonText()}`)),
      h('div', { class: 'play-over-inline-btns' },
        canUndoMate ? h('button', { class: 'btn btn-primary', onclick: () => takeback() }, icon('undo', 16), 'Take back') : null,
        h('button', { class: `btn ${canUndoMate ? 'btn-secondary' : 'btn-primary'}`, onclick: () => navigate(reviewPath(o.coach)) }, o.coach ? 'Review with Coach' : 'Game Review'),
        h('button', { class: 'btn btn-secondary', onclick: () => doRematch() }, 'Rematch'),
        h('button', { class: 'btn btn-secondary', onclick: () => showOverSheet() }, 'More')));
    feedbackEl.replaceChildren(panel);
    feedbackEl.style.setProperty('--fb-color', 'var(--green)');
    feedbackEl.hidden = false;
    coachTools.hidden = true;
  }

  const accEl = h('div', { class: 'play-over-acc' });
  function renderAcc() {
    if (!quickReview) {
      if (quickState === 'running') accEl.replaceChildren(h('div', { class: 'play-over-acc-wait' }, h('span', { class: 'spinner' }), 'Calculating accuracy…'));
      else accEl.replaceChildren();
      return;
    }
    const mine = quickReview.accuracy[colorName(playerColor)];
    const theirs = quickReview.accuracy[colorName(botColor)];
    accEl.replaceChildren(
      h('div', { class: 'play-over-acc-box' }, avatar(null, 30), h('div', h('div', { class: 'v' }, mine.toFixed(1)), h('div', { class: 'l' }, 'Your accuracy'))),
      h('div', { class: 'play-over-acc-box' }, avatar(bot?.avatar, 30), h('div', h('div', { class: 'v' }, theirs.toFixed(1)), h('div', { class: 'l' }, bot?.name || 'Opponent'))));
  }

  function showOverSheet() {
    if (destroyed || !result) return;
    if (overSheet) overSheet.close();
    renderAcc();
    const body = h('div', { class: 'play-over' },
      h('div', { class: `play-over-head ${result.outcome}` },
        h('div', { class: 'play-over-title' }, resultTitle()),
        h('div', { class: 'play-over-reason' }, reasonText()),
        h('div', { class: 'play-over-avatars' },
          h('div', { class: `play-over-player${result.outcome === 'win' ? ' won' : ''}` }, avatar(null, 56), h('span', store.get('profile.name') || 'You')),
          h('span', { class: 'play-over-score' }, result.result.replace('1/2', '½').replace('1/2', '½')),
          h('div', { class: `play-over-player${result.outcome === 'loss' ? ' won' : ''}` }, avatar(bot?.avatar, 56), h('span', bot?.name || '')))),
      o.coach ? h('div', { class: 'play-over-note' }, `Coach level is now ${store.get('coach.playRating')}.`) : null,
      accEl,
      h('div', { class: 'stack', style: { gap: '10px' } }),
    );
    const sh = sheet({ title: 'Game over', body });
    body.lastChild.append(...overButtons(sh));
    overSheet = sh;
  }

  let quickState = 'none';
  async function runQuickReview() {
    if (plies.length - presetCount < 2) return;
    quickState = 'running';
    const ctrl = new AbortController();
    reviewAbort = ctrl;
    try {
      const rv = await q.run(() => reviewGame({ moves: plies.map((p) => p.san), startFen: o.startFen, depth: 8, signal: ctrl.signal }));
      if (destroyed || ctrl.signal.aborted) return;
      quickReview = rv;
      renderAcc();
      // Store the quick summary so lists can show accuracy; /review upgrades it at depth 12.
      const games = store.get('games') || [];
      const g = games.find((x) => x.id === record.id);
      if (g && !(g.review && g.review.depth >= 12)) {
        store.update('games', (list) => list.map((x) => (x.id === record.id ? { ...x, review: { accuracy: rv.accuracy, counts: rv.counts, rating: rv.rating, depth: 8 } } : x)));
      }
    } catch {
      quickState = 'failed';
      if (!destroyed) renderAcc();
    }
  }

  // ---- coach tools
  if (o.coach) {
    openingGuideBtn = h('button', { class: 'chip play-tool', hidden: true, onclick: () => coachOpeningGuide() }, icon('book', 16), 'Opening guide');
    coachTools.append(
      openingGuideBtn,
      h('button', { class: 'chip play-tool', onclick: () => coachThreat() }, icon('search', 16), "What's the threat?"),
      h('button', { class: 'chip play-tool', onclick: () => coachExplain() }, icon('coach', 16), 'Explain position'));
  } else coachTools.hidden = true;

  // ---- boot
  (async () => {
    const data = await getJSON('/data/bots.json');
    if (destroyed) return;
    if (o.coach) {
      const rating = store.get('coach.playRating') || 800;
      bot = coachBotFor(rating, data?.coach);
    } else {
      const id = typeof o.bot === 'object' && o.bot ? o.bot.id : o.bot;
      bot = (typeof o.bot === 'object' && o.bot) || data?.bots?.find((b) => b.id === id) || null;
      if (!bot) {
        toast('Pick a bot to play', { kind: 'info' });
        navigate('/bots', { replace: true });
        return;
      }
    }
    titleEl.textContent = o.coach ? 'Play Coach' : `vs ${bot.name}`;
    renderSubtitle();
    if (plies.length >= 2) syncOpeningAwareness({ speak: false });
    phase = chess.turn() === playerColor ? 'player' : 'bot';
    renderAll();
    sound.play('start');
    if (o.coach) {
      const fname = studentFirstName();
      const nameComma = fname ? `, ${fname}` : '';
      setBubble({ who: 'coach', text: fill(pickFresh('intro', COACH_CHAT.intro), { r: bot.elo, nameComma }) + (o.from ? ` We're kicking off from the ${o.from}.` : ''), speak: true });
    } else {
      lastChatPly = plies.length;
      setBubble({ who: 'bot', text: pick(bot.chat?.intro) || `Hi, I'm ${bot.name}. Good luck!` });
    }
    Engine.shared().newGame();
    if (phase === 'bot') {
      await sleep(700);
      doBotMove();
    } else startLive();
  })();

  return {
    destroy() {
      if (destroyed) return;
      // Leaving mid-game without the in-app confirm (e.g. browser back): keep the game as unfinished (never counts as a loss).
      if (!exitedWithoutLoss && phase !== 'over' && phase !== 'loading' && plies.slice(presetCount).some((p) => p.color === playerColor) && !record) {
        saveRecord(buildRecord({ result: '*', reason: 'abandoned' }));
      }
      destroyed = true;
      stopCoachDemo({ restore: false });
      q.cancel();
      if (reviewAbort) reviewAbort.abort();
      for (const t of timers) clearTimeout(t);
      timers.clear();
      clearInterval(clockTimer);
      document.removeEventListener('visibilitychange', onVis);
      uprightPhone.removeEventListener('change', placeBubbleActions);
      bubblePill.destroy();
      unsubBubble();
      voice.stop();
      if (overSheet) overSheet.close();
      board.destroy();
    },
  };
}

export const routes = [
  {
    path: '/play', tab: 'bots', title: 'Play', hideTabbar: true,
    render(root, params, query) {
      return mountGame(root, { ...query });
    },
  },
];
