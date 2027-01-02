// Weakness Lab (/coach/weaknesses):
// Pattern-diagnosis & situation-training platform. Analyses your games and puzzle history
// to pinpoint recurring blindspots, then trains you on FRESH, SIMILAR SITUATIONS across
// themes, skill areas, and trouble openings — with Coach Elias framing, mental checklists,
// live Stockfish alternative-move grading, Show better/why, Hints, and Plan Mode.
import { Chess } from '/js/vendor/chess.js';
import { Board, START_FEN } from '/js/board.js';
import {
  h, icon, avatar, badge, toast, segmented, sheet,
  CLASSIFICATIONS, formatCoachText, coachVoicePill,
} from '/js/ui.js';
import { store } from '/js/store.js';
import { gradeGameRetest } from '/js/retest.js';
import { voice } from '/js/voice.js';
import { sound, soundForMove } from '/js/sound.js';
import { navigate, frame, back, buildPath } from '/js/router.js';
import { reviewGame } from '/js/analysis.js';
import { hints as explainHints, explainMove } from '/js/explain.js';
import { motifs as detectMotifs, readLine } from '/js/tactics.js';
import * as db from '/js/puzzledb.js';
import { getJSON, estimateStrength } from '/js/screens/home.js';
import { openPuzzleAttemptsSheet } from '/js/screens/me.js';
import {
  boardSettings, engineQueue, evaluateWith, plyOfFen, splitUci, colorCode, budget,
} from '/js/screens/game.js';
import { playBar, optionsSheet, moveTrail } from '/js/controls.js';
import { createPlanMode, createCoachLinePlayer } from '/js/plan.js';

// ------------------------------------------------------------------ skill areas

export const WEAKNESS_CATEGORIES = [
  {
    id: 'hanging',
    title: 'Blunder Check & Piece Safety',
    short: 'Piece Safety',
    icon: 'flag',
    goal: 'Spot undefended pieces, loose defenders, and trapped pieces before committing.',
    checklist: 'Loose pieces · Attackers vs defenders · Escape squares',
    coachFocus: 'Before you commit a move, scan every undefended piece and count who attacks and defends the target square.',
    takeaway: 'Make a 2-second blunder check automatic before every move: is anything left undefended or trapped?',
    lesson: { id: 'u08-l02', title: 'The Blunder Check' },
    drillCat: 'middlegame',
    puzzleThemes: ['hangingPiece', 'capturingDefender', 'trappedPiece', 'oneMove'],
  },
  {
    id: 'defense',
    title: 'Defense & King Safety',
    short: 'Defense',
    icon: 'lock',
    goal: 'Read opponent threats, protect an exposed king, and find saving defensive moves.',
    checklist: 'What do they threaten? · Back rank · King shelter',
    coachFocus: 'Always ask what your opponent threatens next — stay calm and find the cleanest defensive resource.',
    takeaway: 'Strong defense starts by spotting your opponent’s threat one move early and neutralising it cleanly.',
    lesson: { id: 'u16-l03', title: 'Defensive Moves' },
    drillCat: 'middlegame',
    puzzleThemes: ['defensiveMove', 'exposedKing', 'equality', 'backRankMate', 'castling'],
  },
  {
    id: 'tactics',
    title: 'Forks, Pins & Tactics',
    short: 'Tactics',
    icon: 'sparkles',
    goal: 'Spot forks, pins, skewers, discovered attacks, and overloaded defenders.',
    checklist: 'Checks · Captures · Alignments & loose targets',
    coachFocus: 'Look for forcing moves — checks, captures, and double attacks — and check which enemy pieces are aligned or overloaded.',
    takeaway: 'Checks, captures, and alignments reveal almost every tactical strike before it happens.',
    lesson: { id: 'u09-l01', title: 'Knight Forks I' },
    drillCat: 'middlegame',
    puzzleThemes: ['fork', 'pin', 'skewer', 'discoveredAttack', 'discoveredCheck', 'deflection', 'doubleCheck', 'attraction', 'xRayAttack'],
  },
  {
    id: 'finishing',
    title: 'Checkmates & Finishing',
    short: 'Finishing',
    icon: 'target',
    goal: 'Spot forcing checkmate nets and punish opponent mistakes decisively.',
    checklist: 'Enemy king escapes · Forcing checks · Back-rank air',
    coachFocus: 'When the enemy king is cramped or your opponent slips, calculate forcing checks and mating nets first.',
    takeaway: 'Take away the king’s escape squares first — forcing checks turn an advantage into checkmate.',
    lesson: { id: 'u14-l01', title: 'Back-Rank Mate' },
    drillCat: 'checkmate',
    puzzleThemes: ['mateIn2', 'backRankMate', 'mateIn1', 'mateIn3', 'kingsideAttack', 'queensideAttack', 'smotheredMate', 'crushing'],
  },
  {
    id: 'opening',
    title: 'Opening Traps & Principles',
    short: 'Openings',
    icon: 'book',
    goal: 'Punish early tricks, guard f2/f7, and build healthy piece activity from move one.',
    checklist: 'Center control · Development · King safety · f2/f7',
    coachFocus: 'In the opening, punish greedy pawn grabs and uncastled kings while keeping your own pieces coordinated.',
    takeaway: 'Develop swiftly, watch f2/f7, and punish opponents who break opening principles.',
    lesson: { id: 'u06-l05', title: 'Common Opening Traps' },
    drillCat: 'opening',
    puzzleThemes: ['opening', 'attackingF2F7', 'castling', 'trappedPiece'],
  },
  {
    id: 'middlegame',
    title: 'Middlegame Plans & Calculation',
    short: 'Middlegame',
    icon: 'compass',
    goal: 'Find in-between moves, quiet killers, sacrifices, and crisp piece coordination.',
    checklist: 'In-between moves · Worst piece · Quiet threats',
    coachFocus: 'Don’t recapture on autopilot — check for in-between moves, quiet threats, and ways to activate your pieces.',
    takeaway: 'Pause before obvious recaptures: an in-between check or quiet move often wins on the spot.',
    lesson: { id: 'u13-l04', title: 'The In-Between Move' },
    drillCat: 'middlegame',
    puzzleThemes: ['intermezzo', 'quietMove', 'middlegame', 'clearance', 'interference', 'sacrifice', 'advantage'],
  },
  {
    id: 'endgame',
    title: 'Endgame Technique',
    short: 'Endgame',
    icon: 'crown',
    goal: 'Activate your king, race passed pawns, and convert rook and pawn endings cleanly.',
    checklist: 'King activity · Passed pawns · Opposition & races',
    coachFocus: 'In the endgame your king is a fighting piece — bring it forward and calculate pawn races accurately.',
    takeaway: 'Activate your king early and escort passed pawns — precision decides endgames.',
    lesson: { id: 'u17-l01', title: 'The Rule of the Square' },
    drillCat: 'endgame',
    puzzleThemes: ['endgame', 'rookEndgame', 'pawnEndgame', 'advancedPawn', 'promotion', 'bishopEndgame', 'knightEndgame', 'zugzwang'],
  },
];

// Curated concrete chess situations for targeted pattern training
export const SITUATION_LIBRARY = [
  // Piece Safety
  { key: 'hangingPiece', title: 'Spot Hanging Pieces', catId: 'hanging', cue: 'Scan every undefended piece on the board', intro: 'Pieces get left loose all the time in real games. Spot the unprotected target and win material cleanly.', takeaway: 'Scanning loose pieces for both sides immediately eliminates most free-piece blunders.' },
  { key: 'capturingDefender', title: 'Removing the Defender', catId: 'hanging', cue: 'Spot the piece doing all the defending', intro: 'When a target looks protected, check if you can simply eliminate its guardian first.', takeaway: 'A piece defended once is only as safe as its defender.' },
  { key: 'trappedPiece', title: 'Trapped Pieces', catId: 'hanging', cue: 'Count escape squares before it is too late', intro: 'Notice when a piece has run out of safe retreats — seal the exit and win it.', takeaway: 'Always count a piece’s retreat squares before pushing it deep into enemy territory.' },
  // Defense & King Safety
  { key: 'defensiveMove', title: 'Finding the Only Defense', catId: 'defense', cue: 'Name their threat, then stop it cleanly', intro: 'You are under pressure here! Pause, spot your opponent’s exact threat, and find the move that holds everything together.', takeaway: 'Great defenders stay calm, identify the real threat, and counter it directly.' },
  { key: 'exposedKing', title: 'Exposed King & Shelter', catId: 'defense', cue: 'Notice open lines pointing at the king', intro: 'A king without healthy pawn cover is always vulnerable. Look closely at the open lines around the king.', takeaway: 'Keep pawns intact around your castled king — and punish opponents who tear open theirs.' },
  { key: 'equality', title: 'Saving Tough Positions', catId: 'defense', cue: 'Look for counterplay, trades, or perpetuals', intro: 'Even when things look dicey, there is a resourceful move that saves the game. Find the lifesaver!', takeaway: 'Never panic in a worse spot — active counterplay and tactical resources save half-points.' },
  // Tactics
  { key: 'fork', title: 'Forks & Double Attacks', catId: 'tactics', cue: 'One move hitting two loose targets', intro: 'Look for a square where one piece attacks two enemy targets at once — especially checks paired with loose pieces.', takeaway: 'Loose pieces and exposed kings are magnets for knight, queen, and pawn forks.' },
  { key: 'pin', title: 'Pins & Pressure', catId: 'tactics', cue: 'Check lines with two pieces in a row', intro: 'Spot the piece frozen in front of its king or queen — pile pressure onto it or exploit what it can no longer guard.', takeaway: 'A pinned piece is only an illusion of a defender.' },
  { key: 'skewer', title: 'Skewers & X-Rays', catId: 'tactics', cue: 'Hit the big piece in front to win the one behind', intro: 'Look along ranks, files, and diagonals for a valuable piece lined up in front of another target.', takeaway: 'Checks along open files and diagonals frequently skewer a rook or queen behind the king.' },
  { key: 'discoveredAttack', title: 'Discovered Attacks', catId: 'tactics', cue: 'Move the front piece to unleash the one behind', intro: 'You have a hidden battery ready to fire — move the front piece with maximum tempo to unmask the attack.', takeaway: 'When a front piece moves with check or threat, the hidden piece behind it strikes for free.' },
  { key: 'deflection', title: 'Deflection & Overloading', catId: 'tactics', cue: 'Pull an overworked defender off its post', intro: 'One enemy piece is trying to do two jobs at once. Lure it away so the other square collapses!', takeaway: 'Overloaded defenders snap as soon as you force them to choose between two duties.' },
  // Finishing & Checkmates
  { key: 'backRankMate', title: 'Back-Rank Danger', catId: 'finishing', cue: 'Is the king boxed behind its own pawns?', intro: 'Watch that back rank! A king trapped behind its pawn wall is one heavy-piece check away from mate.', takeaway: 'Make loft (h3/h6) in quiet moments, and always check back-rank tactics before moving your rooks.' },
  { key: 'mateIn2', title: '2-Move Mating Nets', catId: 'finishing', cue: 'Check forcing moves that seal escape squares', intro: 'There is a forced checkmate in two moves here. Look at every forcing check and see where the king can run.', takeaway: 'Calculate every check to the end — the quietest first check is often the lethal one.' },
  { key: 'kingsideAttack', title: 'Kingside Attacks', catId: 'finishing', cue: 'Bring pieces toward the castled king', intro: 'Aim your pieces at the castled king and look for a forcing breakthrough before defenders arrive.', takeaway: 'Count attackers vs defenders around the castled king — when you outnumber them, strike!' },
  // Openings
  { key: 'opening', title: 'Opening Traps & Tactics', catId: 'opening', cue: 'Punish uncastled kings & early grabs', intro: 'A sharp opening position where one side got careless. Use development and forcing moves to punish it.', takeaway: 'Every extra tempo in the opening creates tactical chances against an uncastled king.' },
  { key: 'attackingF2F7', title: 'The Weak f2 / f7 Square', catId: 'opening', cue: 'Only the king guards f2 and f7 at the start', intro: 'The f2 and f7 squares start defended only by the king. Spot the tactical strike built around that weakness!', takeaway: 'Guard f2/f7 carefully in the opening, and punish opponents who leave it exposed.' },
  // Middlegame
  { key: 'intermezzo', title: 'In-Between Moves', catId: 'middlegame', cue: 'Check before recapturing automatically', intro: 'Resist the automatic recapture! Look for a sharp in-between check or threat that changes everything.', takeaway: 'Before recapturing, always pause one second to ask: do I have a stronger in-between move?' },
  { key: 'quietMove', title: 'Quiet Killer Moves', catId: 'middlegame', cue: 'Calm moves that create an unstoppable threat', intro: 'The winning move here is not a flashy check — find the quiet move your opponent simply cannot answer.', takeaway: 'Not every decisive tactic starts with a check; quiet moves that trap or threaten mate are deadly.' },
  // Endgames
  { key: 'rookEndgame', title: 'Rook Endgames', catId: 'endgame', cue: 'Keep rooks active & behind passed pawns', intro: 'Rook endgames are the most common endings in chess. Find the active move that seizes control.', takeaway: 'In rook endgames, rook activity and cutting off the enemy king outweigh an extra pawn.' },
  { key: 'pawnEndgame', title: 'King & Pawn Endings', catId: 'endgame', cue: 'Opposition, key squares & pawn races', intro: 'Every single tempo counts in a king-and-pawn ending. Calculate precisely and fight for key squares.', takeaway: 'In pawn endgames, calculate cleanly — one tempo decides who queens first.' },
  { key: 'advancedPawn', title: 'Passed Pawns & Promotion', catId: 'endgame', cue: 'Push and escort your passer to glory', intro: 'A far-advanced pawn ties down the entire enemy army. Find the crisp way to force it through!', takeaway: 'Passed pawns must be pushed — use tactics to clear their promotion square.' },
];

const CAT_BY_ID = Object.fromEntries(WEAKNESS_CATEGORIES.map((c) => [c.id, c]));
const SIT_BY_KEY = Object.fromEntries(SITUATION_LIBRARY.map((s) => [s.key, s]));
const LEGACY_CAT_MAP = { misses: 'finishing' };
const META_THEMES = new Set(['short', 'long', 'veryLong', 'oneMove', 'opening', 'middlegame', 'endgame', 'advantage', 'crushing', 'equality', 'master', 'masterVsMaster', 'superGM', 'mix', 'playerOfTheWeek']);

const DIFF_OFFSETS = { easier: -150, normal: 0, harder: 200 };
const DIFF_LABELS = { easier: 'Easier', normal: 'My Level', harder: 'Challenge' };
export const MIN_WEAKNESS_PUZZLE_ATTEMPTS = 5;
export const MIN_WEAKNESS_GAME_SLIPS = 2;

function normalizeCatId(id) {
  if (!id) return 'hanging';
  const mapped = LEGACY_CAT_MAP[id] || id;
  return CAT_BY_ID[mapped] ? mapped : 'hanging';
}

function nonPawnMaterial(fen) {
  let n = 0;
  for (const ch of fen.split(' ')[0]) {
    const t = ch.toLowerCase();
    if (t === 'n' || t === 'b') n += 3;
    else if (t === 'r') n += 5;
    else if (t === 'q') n += 9;
  }
  return n;
}

function moveNumOf(startFen, ply) {
  const startBlack = startFen.split(' ')[1] === 'b';
  const full = Number(startFen.split(' ')[5]) || 1;
  return full + Math.floor((ply - 1 + (startBlack ? 1 : 0)) / 2);
}

function clampR(r) { return Math.max(400, Math.min(3000, Math.round(r))); }

function targetTrainingRating(diff = 'normal') {
  const pz = store.get('puzzles.rating')?.r || null;
  const est = estimateStrength();
  const coachR = store.get('coach.playRating') || null;
  const base = pz || est || coachR || 900;
  return clampR(base + (DIFF_OFFSETS[diff] || 0));
}

function matchOpeningFromManifest(name, man) {
  if (!name || !man?.openings?.length) return null;
  const norm = String(name).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!norm) return null;
  // Exact or prefix match against the 40 opening puzzle shards
  let best = null;
  for (const op of man.openings) {
    const opNorm = op.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (norm === opNorm || norm.startsWith(opNorm) || opNorm.startsWith(norm.split(' ')[0] + ' ' + (norm.split(' ')[1] || ''))) {
      if (!best || opNorm.length > best.len) best = { ...op, len: opNorm.length };
    }
  }
  if (best) return { slug: best.slug, name: best.name };
  // Fuzzy keyword match for main families (e.g. "Sicilian", "Italian", "French", "Caro-Kann", "Ruy Lopez")
  const head = norm.split(' ')[0];
  if (head.length >= 4) {
    const hit = man.openings.find((op) => op.slug.startsWith(head));
    if (hit) return { slug: hit.slug, name: hit.name };
  }
  return null;
}

// What the coach says went wrong → skill area and the puzzle theme that trains it.
const CAUSE_AREA = {
  landed: ['hanging', 'hangingPiece'], guard: ['hanging', 'hangingPiece'], opened: ['hanging', 'discoveredAttack'],
  ignored: ['defense', 'defensiveMove'], backRank: ['defense', 'backRankMate'], king: ['defense', 'exposedKing'],
  fork: ['tactics', 'fork'], lineup: ['tactics', 'pin'], tactic: ['tactics', null],
};

/**
 * Classify a reviewed player mistake: skill area, motif tags and the cause (a HABITS key).
 * Motifs come from the line that matters: their refutation, or the chance that was missed.
 */
export function categorizeMistake(m, startFen = START_FEN) {
  const reply = m.replyPv?.length ? readLine(m.fenAfter, m.replyPv) : null;
  const missed = m.best?.pv?.length ? readLine(m.fenBefore, m.best.pv) : null;
  const mateFor = (line, color) => (line?.mate ? { mate: color === 'w' ? line.mate : -line.mate } : null);
  const cause = m.explanation?.cause || explainMove({
    fenBefore: m.fenBefore, uci: m.uci, kind: m.kind, best: m.best, replyPv: m.replyPv, color: m.color,
    evalBefore: m.evalBefore || mateFor(missed, m.color), evalAfter: m.evalAfter || mateFor(reply, m.color === 'w' ? 'b' : 'w'),
  }).cause;
  const tags = new Set(cause === 'missed' ? detectMotifs(m.fenBefore, m.best?.pv) : detectMotifs(m.fenAfter, m.replyPv));
  if (tags.has('promotion')) tags.add('advancedPawn');

  if (cause === 'missed') {
    if (missed?.mate) tags.add('mateIn2');
    return { category: missed?.mate ? 'finishing' : 'tactics', tags: [...tags], cause };
  }
  if (CAUSE_AREA[cause]) {
    const [category, theme] = CAUSE_AREA[cause];
    if (theme && !(cause === 'lineup' && tags.has('skewer'))) tags.add(theme);
    return { category, tags: [...tags], cause };
  }
  // No tactic behind it: the phase of the game says what to train.
  const phase = nonPawnMaterial(m.fenBefore) <= 22 ? 'endgame' : plyOfFen(m.fenBefore) < 18 && startFen === START_FEN ? 'opening' : 'middlegame';
  tags.add(phase);
  return { category: phase, tags: [...tags], cause };
}

/** Mistakes stored before causes existed were diagnosed without their motifs; redo a batch per visit, newest first. */
function refreshOldDiagnoses() {
  const old = Object.values(store.get('coach.mistakes') || {})
    .filter((m) => m?.fenBefore && m.playedUci && !m.cause)
    .sort((a, b) => (b.gameDate || 0) - (a.gameDate || 0)).slice(0, 40);
  if (!old.length) return;
  const games = new Map((store.get('games') || []).map((g) => [g.id, g]));
  store.update('coach.mistakes', (map) => {
    const next = { ...map };
    for (const m of old) {
      const d = categorizeMistake({
        kind: m.kind, color: m.color, uci: m.playedUci, fenBefore: m.fenBefore, fenAfter: m.fenAfter, replyPv: m.replyPv || [],
        best: { uci: m.bestUci, san: m.bestSan, pv: m.bestPv || [m.bestUci] },
      }, games.get(m.gameId)?.startFen || START_FEN);
      next[m.id] = { ...m, ...d, cause: d.cause || 'quiet' };
    }
    return next;
  });
}

/**
 * Extract mistake patterns from a full reviewGame() result and record them into
 * `coach.mistakes` for Weakness Lab's pattern diagnosis engine.
 */
export function recordMistakesFromReview(game, rv) {
  if (!game?.id || !rv?.moves?.length) return 0;
  const me = colorCode(game.color);
  const startFen = game.startFen || START_FEN;
  const openingName = rv.opening?.name || game.review?.opening?.name || game.from || null;
  const bad = rv.moves
    .filter((m) => m.color === me && ['blunder', 'mistake', 'miss'].includes(m.kind) && m.best?.uci && m.best.uci !== m.uci)
    .sort((a, b) => (b.wpLoss || 0) - (a.wpLoss || 0))
    .slice(0, 6);

  if (!bad.length) {
    store.update('coach.scannedGames', (s) => ({ ...(s || {}), [game.id]: Date.now() }));
    return 0;
  }

  const prevMoves = new Map();
  const c = new Chess(startFen);
  let last = null;
  for (let i = 0; i < (game.moves || []).length; i++) {
    prevMoves.set(i + 1, last);
    try {
      const mv = c.move(game.moves[i]);
      last = mv ? [mv.from, mv.to] : null;
    } catch {
      break;
    }
  }

  let added = 0;
  store.update('coach.mistakes', (prev) => {
    const map = { ...(prev || {}) };
    for (const m of bad) {
      const id = `${game.id}:${m.ply}`;
      const existing = map[id];
      const { category, tags, cause } = categorizeMistake(m, startFen);
      map[id] = {
        id,
        gameId: game.id,
        ply: m.ply,
        moveNum: moveNumOf(startFen, m.ply),
        oppName: game.opp?.name || 'Opponent',
        openingName,
        gameMode: game.mode || 'bot',
        gameDate: game.ms || Date.now(),
        color: me,
        fenBefore: m.fenBefore,
        fenAfter: m.fenAfter,
        lastMove: prevMoves.get(m.ply) || null,
        playedUci: m.uci,
        playedSan: m.san,
        kind: m.kind,
        wpLoss: Math.round((m.wpLoss || 0) * 100),
        bestUci: m.best.uci,
        bestSan: m.best.san,
        bestPv: (m.best.pv || [m.best.uci]).slice(0, 6),
        replyPv: (m.replyPv || []).slice(0, 5),
        explanation: m.explanation?.text || '',
        category,
        tags,
        cause,
        fixed: existing?.fixed || 0,
        lastTried: existing?.lastTried || 0,
      };
      if (!existing) added++;
    }
    const entries = Object.values(map);
    if (entries.length > 180) {
      entries.sort((a, b) => (b.gameDate || 0) - (a.gameDate || 0));
      return Object.fromEntries(entries.slice(0, 180).map((e) => [e.id, e]));
    }
    return map;
  });
  store.update('coach.scannedGames', (s) => ({ ...(s || {}), [game.id]: Date.now() }));
  return added;
}

// ------------------------------------------------------------------ pattern diagnosis

function allMistakes() {
  const gamesById = new Map((store.get('games') || []).map((g) => [g.id, g]));
  const map = store.get('coach.mistakes') || {};
  return Object.values(map)
    .filter((m) => m && m.fenBefore && m.bestUci && (!m.gameId || gamesById.has(m.gameId)))
    .map((m) => {
      const g = m.gameId ? gamesById.get(m.gameId) : null;
      return {
        ...m,
        category: normalizeCatId(m.category),
        openingName: m.openingName || g?.review?.opening?.name || g?.from || null,
      };
    })
    .sort((a, b) => (b.gameDate || 0) - (a.gameDate || 0));
}

function unreviewedGames() {
  const games = store.get('games') || [];
  const scanned = store.get('coach.scannedGames') || {};
  return games.filter((g) => (g.moves?.length || 0) >= 6 && !scanned[g.id]);
}

function labStatsFor(key) {
  const s = (store.get('coach.weaknessStats') || {})[key];
  if (!s || !s.tried) return { tried: 0, solved: 0, pct: null, provisional: false };
  return {
    tried: s.tried,
    solved: s.solved || 0,
    pct: Math.round(((s.solved || 0) / s.tried) * 100),
    provisional: s.tried < MIN_WEAKNESS_PUZZLE_ATTEMPTS,
  };
}

function puzzleTheme(tag) {
  if (tag === 'mateThreat') return 'mateIn2';
  if (tag === 'promotion') return 'advancedPawn';
  return tag;
}

/** Unique puzzle attempt records enriched with theme tags where stored in log, saved pack, or lab log. */
function taggedPuzzleAttempts() {
  const p = store.get('puzzles') || {};
  const log = p.log || {};
  const saved = p.saved || {};
  const labLog = store.get('coach.weaknessLog') || [];
  const byId = new Map();
  for (const [id, entry] of Object.entries(log)) {
    const themes = Array.isArray(entry?.themes) && entry.themes.length
      ? entry.themes
      : (saved[id]?.[3] ? String(saved[id][3]).split(' ').filter(Boolean) : []);
    byId.set(id, { id, ...entry, themes });
  }
  for (const item of Array.isArray(labLog) ? labLog : []) {
    if (!item?.id) continue;
    const prev = byId.get(item.id);
    if (!prev) {
      byId.set(item.id, { ...item, themes: Array.isArray(item.themes) ? item.themes : [] });
    } else if ((!prev.themes || !prev.themes.length) && Array.isArray(item.themes) && item.themes.length) {
      byId.set(item.id, { ...prev, themes: item.themes });
    }
  }
  return [...byId.values()];
}

export function buildDiagnostics(man) {
  refreshOldDiagnoses();
  const mistakes = allMistakes();
  const themeStats = store.get('puzzles.themes') || {};
  const games = store.get('games') || [];
  const scannedGamesMap = store.get('coach.scannedGames') || {};
  const reviewedGamesCount = games.filter((g) => g.review || scannedGamesMap[g.id]).length;
  const validThemes = new Set((man?.themes || []).map((t) => t.key));
  const themeMap = Object.fromEntries((man?.themes || []).map((t) => [t.key, t]));

  const puzzleEntries = taggedPuzzleAttempts();
  const taggedEntries = puzzleEntries.filter((e) => e.themes?.length > 0);
  const totalPuzzles = puzzleEntries.length;
  const solvedPuzzles = puzzleEntries.filter((e) => e.ok).length;

  // Count how many times each concrete motif/theme showed up in your actual games
  const gameMotifCounts = new Map();
  const gameOpeningCounts = new Map();
  for (const m of mistakes) {
    const tags = Array.isArray(m.tags) && m.tags.length ? m.tags : [CAT_BY_ID[m.category]?.puzzleThemes?.[0]].filter(Boolean);
    const seenForMistake = new Set();
    for (const rawTag of tags) {
      // Map internal motif tags to real Lichess puzzle theme keys
      const key = puzzleTheme(rawTag);
      if (validThemes.has(key) && !seenForMistake.has(key)) {
        seenForMistake.add(key);
        gameMotifCounts.set(key, (gameMotifCounts.get(key) || 0) + 1);
      }
    }
    if (m.openingName && (m.ply || 0) <= 22) {
      const matched = matchOpeningFromManifest(m.openingName, man);
      if (matched) {
        const cur = gameOpeningCounts.get(matched.slug) || { ...matched, count: 0 };
        cur.count++;
        gameOpeningCounts.set(matched.slug, cur);
      }
    }
  }

  // Build recurring blindspots radar: requires stated minimum puzzle sample (>=5) unless backed by a reviewed game slip.
  const blindspots = [];
  const provisionalThemes = [];
  const candidateThemeKeys = new Set([
    ...gameMotifCounts.keys(),
    ...Object.keys(themeStats).filter((k) => !META_THEMES.has(k) && validThemes.has(k)),
  ]);

  for (const key of candidateThemeKeys) {
    if (!validThemes.has(key) || META_THEMES.has(key)) continue;
    const gCount = gameMotifCounts.get(key) || 0;
    const pStat = themeStats[key];
    const pAttempts = Array.isArray(pStat) ? pStat[0] : 0;
    const pSolved = Array.isArray(pStat) ? pStat[1] : 0;
    const pAcc = pAttempts > 0 ? Math.round((pSolved / pAttempts) * 100) : null;
    const hasEnoughPuzzles = pAttempts >= MIN_WEAKNESS_PUZZLE_ATTEMPTS;

    const sit = SIT_BY_KEY[key];
    const cat = sit ? CAT_BY_ID[sit.catId] : (WEAKNESS_CATEGORIES.find((c) => c.puzzleThemes.includes(key)) || WEAKNESS_CATEGORIES[2]);
    const title = sit?.title || themeMap[key]?.name || key;

    if (gCount === 0 && !hasEnoughPuzzles) {
      if (pAttempts > 0 && pSolved < pAttempts) {
        provisionalThemes.push({
          key,
          title,
          catId: cat.id,
          pAttempts,
          pSolved,
          pAcc,
        });
      }
      continue;
    }
    if (gCount === 0 && (pAcc == null || pAcc >= 78)) continue;

    const lab = labStatsFor(`theme:${key}`);
    const confirmed = gCount >= MIN_WEAKNESS_GAME_SLIPS || hasEnoughPuzzles;
    const score = gCount * 22 + (hasEnoughPuzzles && pAcc != null ? Math.max(0, 82 - pAcc) * 0.9 : 0) - (lab.pct != null && !lab.provisional && lab.pct >= 80 ? 18 : 0);
    if (score <= 0) continue;

    const evidence = [];
    if (gCount > 0) evidence.push(`${gCount}× in ${Math.max(1, reviewedGamesCount)} reviewed game${reviewedGamesCount === 1 ? '' : 's'}`);
    if (pAttempts > 0) evidence.push(`${pSolved}/${pAttempts} puzzles (${pAcc}%, all-time${!hasEnoughPuzzles ? ', prov.' : ''})`);
    if (!confirmed) evidence.push(`Provisional (need ≥${MIN_WEAKNESS_GAME_SLIPS} slips or ≥${MIN_WEAKNESS_PUZZLE_ATTEMPTS} puzzles)`);

    blindspots.push({
      kind: 'theme',
      id: `theme:${key}`,
      key,
      title,
      cue: sit?.cue || themeMap[key]?.description || cat.goal,
      catId: cat.id,
      icon: cat.icon,
      gCount,
      pAttempts,
      pSolved,
      pAcc,
      confirmed,
      provisional: !confirmed,
      lab,
      evidence: evidence.join(' · '),
      score,
    });
  }

  // Add trouble openings matched to real opening puzzle shards
  for (const op of gameOpeningCounts.values()) {
    const lab = labStatsFor(`opening:${op.slug}`);
    const confirmed = op.count >= MIN_WEAKNESS_GAME_SLIPS;
    blindspots.push({
      kind: 'opening',
      id: `opening:${op.slug}`,
      slug: op.slug,
      title: `${op.name} Situations`,
      cue: `Fresh tactical & positional spots in the ${op.name}`,
      catId: 'opening',
      icon: 'book',
      gCount: op.count,
      pAttempts: 0,
      pSolved: 0,
      pAcc: null,
      confirmed,
      provisional: !confirmed,
      lab,
      evidence: `${op.count} early slip${op.count === 1 ? '' : 's'} in ${Math.max(1, reviewedGamesCount)} reviewed game${reviewedGamesCount === 1 ? '' : 's'} (all-time)${!confirmed ? ` · Provisional (<${MIN_WEAKNESS_GAME_SLIPS} slips)` : ''}`,
      score: op.count * 20 - (lab.pct != null && !lab.provisional && lab.pct >= 80 ? 15 : 0),
    });
  }
  blindspots.sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || b.score - a.score);
  provisionalThemes.sort((a, b) => (a.pAcc ?? 100) - (b.pAcc ?? 100) || b.pAttempts - a.pAttempts);

  // Rank the 7 core skill areas using unique puzzle counts (never double-counting overlapping theme tags on one puzzle!)
  const categories = WEAKNESS_CATEGORIES.map((cat) => {
    const catMistakes = mistakes.filter((m) => m.category === cat.id);
    const catThemeSet = new Set(cat.puzzleThemes.filter((tk) => validThemes.has(tk)));
    const subThemes = [];
    let maxSingleThemeAtt = 0;
    let maxSingleThemeSol = 0;

    for (const tk of cat.puzzleThemes) {
      if (!validThemes.has(tk)) continue;
      const v = themeStats[tk];
      const gCnt = gameMotifCounts.get(tk) || 0;
      const att = Array.isArray(v) ? v[0] : 0;
      const sol = Array.isArray(v) ? v[1] : 0;
      if (att > maxSingleThemeAtt) {
        maxSingleThemeAtt = att;
        maxSingleThemeSol = sol;
      }
      const acc = att > 0 ? Math.round((sol / att) * 100) : null;
      const enough = att >= MIN_WEAKNESS_PUZZLE_ATTEMPTS;
      subThemes.push({
        key: tk,
        gCnt,
        att,
        sol,
        acc,
        provisional: att > 0 && !enough,
        priority: gCnt * 18 + (enough && acc != null ? Math.max(0, 80 - acc) : 0),
      });
    }
    subThemes.sort((a, b) => b.priority - a.priority);

    let pAttempts = 0;
    let pSolved = 0;
    if (taggedEntries.length > 0) {
      const catEntries = taggedEntries.filter((e) => e.themes.some((t) => catThemeSet.has(t)));
      pAttempts = catEntries.length;
      pSolved = catEntries.filter((e) => e.ok).length;
    } else if (maxSingleThemeAtt > 0) {
      // Legacy theme-only fallback: use single largest sub-theme (never sum overlapping tags), capped by total logged puzzles if present.
      pAttempts = totalPuzzles > 0 ? Math.min(totalPuzzles, maxSingleThemeAtt) : maxSingleThemeAtt;
      pSolved = Math.min(pAttempts, maxSingleThemeSol);
    }

    const pAcc = pAttempts > 0 ? Math.round((pSolved / pAttempts) * 100) : null;
    const lab = labStatsFor(`cat:${cat.id}`);
    const confident = catMistakes.length >= MIN_WEAKNESS_GAME_SLIPS || pAttempts >= MIN_WEAKNESS_PUZZLE_ATTEMPTS;
    const provisional = !confident && (catMistakes.length > 0 || pAttempts > 0);
    const priority = confident
      ? catMistakes.length * 14 + (pAttempts >= MIN_WEAKNESS_PUZZLE_ATTEMPTS && pAcc != null ? Math.max(0, 80 - pAcc) * 0.75 : 0)
      : 0;

    return {
      ...cat,
      gameSlips: catMistakes.length,
      pAttempts,
      pSolved,
      pAcc,
      confident,
      provisional,
      lab,
      subThemes,
      priority,
    };
  });

  const ranked = categories.slice().sort((a, b) => b.priority - a.priority || b.gameSlips - a.gameSlips);
  const topFocus = ranked.filter((c) => c.confident && c.priority > 0).slice(0, 3);
  const confirmedBlindspots = blindspots.filter((b) => b.confirmed);
  const unreviewed = unreviewedGames();

  let briefing;
  if (confirmedBlindspots.length) {
    const topNames = confirmedBlindspots.slice(0, 2).map((b) => b.title);
    const pair = topNames.length === 2 ? `${topNames[0]} and ${topNames[1]}` : topNames[0];
    const srcParts = [];
    if (mistakes.length) srcParts.push(`${mistakes.length} slip${mistakes.length === 1 ? '' : 's'} across ${Math.max(1, reviewedGamesCount)} reviewed game${reviewedGamesCount === 1 ? '' : 's'}`);
    if (totalPuzzles) srcParts.push(`${solvedPuzzles}/${totalPuzzles} puzzles (all-time)`);
    const src = srcParts.length ? `From ${srcParts.join(' and ')}, your` : 'Your';
    briefing = `${src} confirmed recurring blindspots are ${pair}. I'll drill you on fresh, similar situations so these patterns become second nature.`;
  } else if (topFocus.length) {
    const names = topFocus.slice(0, 2).map((c) => c.short).join(' and ');
    briefing = `From your all-time sample (${solvedPuzzles}/${totalPuzzles} puzzles${mistakes.length ? `, ${mistakes.length} game slips` : ''}), your clearest focus areas are ${names}. Pick an area below to drill fresh situations at your level.`;
  } else if (totalPuzzles > 0 || mistakes.length > 0) {
    const sampleBits = [];
    if (totalPuzzles > 0) sampleBits.push(`${solvedPuzzles}/${totalPuzzles} puzzle${totalPuzzles === 1 ? '' : 's'} solved`);
    if (mistakes.length > 0) sampleBits.push(`${mistakes.length} slip in ${Math.max(1, reviewedGamesCount)} reviewed game${reviewedGamesCount === 1 ? '' : 's'}`);
    briefing = `Early data so far (${sampleBits.join(', ')} · all-time) — more data is needed before diagnosing weaknesses (requires ≥${MIN_WEAKNESS_PUZZLE_ATTEMPTS} attempts in a theme or ≥${MIN_WEAKNESS_GAME_SLIPS} game slips). Pick any skill area below for guided practice, or inspect your attempts so far.`;
  } else if (games.length >= 1) {
    briefing = `You have ${games.length} game${games.length === 1 ? '' : 's'} ready to scan for recurring patterns! Tap Scan patterns so I can check your moves — or jump into any skill area below right away.`;
  } else {
    briefing = `Welcome to Weakness Lab! Confident weakness labels appear once you have at least ${MIN_WEAKNESS_PUZZLE_ATTEMPTS} attempts in a theme or ${MIN_WEAKNESS_GAME_SLIPS} slips in reviewed games. Pick any skill area below to start guided training!`;
  }

  return {
    categories,
    ranked,
    topFocus,
    blindspots,
    confirmedBlindspots,
    provisionalThemes,
    mistakes,
    games,
    reviewedGamesCount,
    totalPuzzles,
    solvedPuzzles,
    unreviewed,
    briefing,
  };
}

// ------------------------------------------------------------------ Hub screen

async function renderWeaknessesHub(root, params, query) {
  if (query.mode === 'train') {
    return renderTrainer(root, params, query);
  }

  const f = frame(root, { title: 'Weakness Lab', back: '/coach', bodyClass: 'wk-hub' });
  const [man, botsData] = await Promise.all([db.manifest().catch(() => null), getJSON('/data/bots.json')]);
  const coach = botsData?.coach || { name: 'Coach Elias', avatar: '/img/coach.svg' };

  let dead = false;
  let scanning = false;
  let scanAbort = null;
  let hubPill = null;
  let unsubVoice = null;
  let sitFilter = 'all';
  let diff = store.get('coach.weaknessDiff') || 'normal';

  const content = h('div', { class: 'wk-content stack' });
  f.body.append(content);

  async function scanArchiveForPatterns(gamesToScan) {
    if (scanning || !gamesToScan.length) return;
    scanning = true;
    scanAbort = new AbortController();
    const batch = gamesToScan.slice(0, 12);
    const barFill = h('div', { class: 'wk-scan-fill' });
    const statusText = h('div', { class: 'wk-scan-status' }, `Scanning 1 of ${batch.length} games for recurring patterns…`);
    const stopBtn = h('button', {
      class: 'btn btn-ghost',
      onclick: () => { scanAbort?.abort(); },
    }, 'Stop');
    const scanBox = h('div', { class: 'card wk-scan-card' },
      h('div', { class: 'row' },
        h('span', { class: 'spinner' }),
        h('div', { style: { flex: 1, minWidth: 0 } },
          h('div', { class: 'list-item-title' }, 'Detecting your recurring patterns'),
          statusText),
        stopBtn),
      h('div', { class: 'wk-scan-bar' }, barFill));
    content.prepend(scanBox);

    const q = engineQueue();
    let totalFound = 0;
    try {
      for (let i = 0; i < batch.length; i++) {
        if (dead || scanAbort.signal.aborted) break;
        const g = batch[i];
        statusText.textContent = `Checking game ${i + 1} of ${batch.length} (vs ${g.opp?.name || 'Opponent'})…`;
        barFill.style.width = `${Math.round(((i + 0.2) / batch.length) * 100)}%`;
        const rv = await q.run(() => reviewGame({
          moves: g.moves,
          startFen: g.startFen || START_FEN,
          depth: 9,
          movetime: 260,
          signal: scanAbort.signal,
          onProgress: (done, total) => {
            if (!dead) barFill.style.width = `${Math.round(((i + done / Math.max(1, total)) / batch.length) * 100)}%`;
          },
        }));
        if (dead || scanAbort.signal.aborted) break;
        totalFound += recordMistakesFromReview(g, rv);
        if (!g.review) {
          store.update('games', (list) => (list || []).map((x) => (x.id === g.id ? {
            ...x,
            review: {
              accuracy: rv.accuracy, counts: rv.counts, rating: rv.rating, depth: 9,
              opening: rv.opening ? { eco: rv.opening.eco, name: rv.opening.name } : null,
              graph: rv.evalGraph.map((v) => Math.round(v)),
              kinds: rv.moves.map((m) => m.kind),
              keyMoments: rv.keyMoments,
            },
          } : x)));
        }
      }
      if (!dead) {
        toast(totalFound ? `Updated your weakness profile from ${batch.length} game${batch.length === 1 ? '' : 's'}` : 'Pattern scan complete — clean play!', { kind: 'good' });
      }
    } catch (e) {
      if (e?.name !== 'AbortError' && !dead) toast('Scan interrupted', { kind: 'bad' });
    } finally {
      q.cancel();
      scanning = false;
      scanAbort = null;
      if (!dead) draw();
    }
  }

  function masteryBar(lab) {
    if (!lab || lab.pct == null) return null;
    const tone = lab.provisional ? 'mid' : (lab.pct >= 75 ? 'good' : lab.pct >= 50 ? 'mid' : 'low');
    return h('div', { class: 'wk-mastery-wrap' },
      h('div', { class: 'wk-mastery-bar' },
        h('div', { class: `wk-mastery-fill ${tone}`, style: { width: `${Math.max(8, lab.pct)}%` } })),
      h('span', { class: 'wk-mastery-lbl' }, `Lab ${lab.solved}/${lab.tried} (${lab.pct}%${lab.provisional ? ' · prov.' : ''})`));
  }

  function openContributingSheet(diag) {
    const slips = diag.mistakes || [];
    const bodyNodes = [
      h('div', { class: 'muted', style: { fontSize: '13px', lineHeight: '1.42' } },
        `Window: All-time · ${diag.reviewedGamesCount} reviewed game${diag.reviewedGamesCount === 1 ? '' : 's'} (${slips.length} recorded slip${slips.length === 1 ? '' : 's'}) · ${diag.solvedPuzzles}/${diag.totalPuzzles} puzzles solved. Confident weakness diagnosis requires ≥${MIN_WEAKNESS_PUZZLE_ATTEMPTS} puzzle attempts in a theme or ≥${MIN_WEAKNESS_GAME_SLIPS} game slips.`),
    ];
    if (slips.length) {
      bodyNodes.push(
        h('div', { class: 'section-title', style: { marginTop: '6px' } }, `Reviewed game slips (${slips.length})`),
        h('div', { class: 'list' }, slips.slice(0, 40).map((m) => {
          const dateStr = m.gameDate ? new Date(m.gameDate).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
          return h('div', { class: 'list-item', style: { gap: '8px' } },
            h('div', { style: { flex: 1, minWidth: 0 } },
              h('div', { class: 'list-item-title' }, `Move ${m.moveNum} vs ${m.oppName} · played ${m.playedSan}`),
              h('div', { class: 'list-item-sub' }, [CLASSIFICATIONS[m.kind]?.label || m.kind, `best ${m.bestSan}`, dateStr].filter(Boolean).join(' · '))),
            m.gameId ? h('button', {
              class: 'btn btn-secondary btn-sm',
              type: 'button',
              onclick: () => { sh.close(); navigate(buildPath('/review', { game: m.gameId })); },
            }, 'Review') : null,
            h('button', {
              class: 'btn btn-primary btn-sm',
              type: 'button',
              onclick: () => { sh.close(); navigate(buildPath('/coach/weaknesses/train', { mistake: m.id })); },
            }, 'Retest'));
        })),
      );
    }
    bodyNodes.push(
      h('div', { class: 'section-title', style: { marginTop: '6px' } }, `Puzzle attempts (${diag.solvedPuzzles}/${diag.totalPuzzles})`),
      h('button', {
        class: 'btn btn-secondary btn-block',
        type: 'button',
        onclick: () => { sh.close(); openPuzzleAttemptsSheet({ title: 'Contributing puzzle attempts (all-time)' }); },
      }, icon('puzzle', 17), `Inspect all ${diag.totalPuzzles} puzzle attempts`),
    );
    const sh = sheet({ title: 'Contributing attempts', body: h('div', { class: 'stack' }, bodyNodes) });
  }

  function draw() {
    hubPill?.destroy();
    unsubVoice?.();
    const diag = buildDiagnostics(man);
    const targetR = targetTrainingRating(diff);

    // 1. Coach Diagnostic Hero + Difficulty + Primary Fresh-Situations CTA
    const coachAv = avatar(coach.avatar, 56);
    hubPill = coachVoicePill({ voice, store, getText: () => diag.briefing, label: 'Coach Elias' });
    unsubVoice = voice.subscribe((st) => coachAv.classList.toggle('speaking', st.speaking && st.text === diag.briefing));

    const diffRow = h('div', { class: 'wk-diff-row' },
      h('span', { class: 'wk-focus-lbl' }, `Level ~${targetR}`),
      segmented([
        { value: 'easier', label: 'Easier' },
        { value: 'normal', label: 'My Level' },
        { value: 'harder', label: 'Challenge' },
      ], diff, (v) => {
        diff = v;
        store.set('coach.weaknessDiff', v);
        draw();
      }));

    const focusLabel = diag.confirmedBlindspots.length
      ? `Train Similar Situations (${diag.confirmedBlindspots.slice(0, 2).map((b) => b.title.split(' ')[0]).join(' & ')})`
      : diag.topFocus.length
        ? `Train Similar Situations (${diag.topFocus.slice(0, 2).map((c) => c.short).join(' & ')})`
        : 'Start Guided Situation Drill';

    const scanStrip = diag.unreviewed.length ? h('div', { class: 'wk-sync-strip' },
      h('span', { class: 'wk-sync-text' }, `${diag.unreviewed.length} new game${diag.unreviewed.length === 1 ? '' : 's'} not scanned for patterns yet`),
      h('button', {
        class: 'btn btn-secondary btn-sm',
        onclick: () => scanArchiveForPatterns(diag.unreviewed),
      }, icon('search', 14), 'Scan patterns')) : null;

    const hero = h('div', { class: 'card wk-hero', dataset: { coachInline: '1' } },
      h('div', { class: 'wk-hero-top' },
        coachAv,
        h('div', { class: 'wk-hero-body' },
          hubPill.el,
          h('div', { class: 'wk-hero-text' }, formatCoachText(diag.briefing)))),
      diffRow,
      h('button', {
        class: 'btn btn-primary btn-block',
        onclick: () => navigate(buildPath('/coach/weaknesses/train', { cat: 'focus', diff })),
      }, icon('target', 19), h('span', focusLabel)),
      scanStrip);

    const totalRecords = diag.mistakes.length + diag.totalPuzzles;
    const sampleCard = h('div', { class: 'card wk-sample-card' },
      h('div', { class: 'wk-sample-main' },
        h('div', { class: 'wk-sample-title' }, `Sample & period · All-time`),
        h('div', { class: 'wk-sample-sub' },
          `${diag.reviewedGamesCount} reviewed game${diag.reviewedGamesCount === 1 ? '' : 's'} (${diag.mistakes.length} slip${diag.mistakes.length === 1 ? '' : 's'}) · ${diag.solvedPuzzles}/${diag.totalPuzzles} puzzles solved · Minimum for confident diagnosis: ≥${MIN_WEAKNESS_PUZZLE_ATTEMPTS} puzzle attempts or ≥${MIN_WEAKNESS_GAME_SLIPS} game slips.`)),
      totalRecords > 0 ? h('button', {
        class: 'btn btn-secondary btn-sm',
        type: 'button',
        onclick: () => openContributingSheet(diag),
      }, `Inspect (${totalRecords})`) : null);

    const provisionalNote = (!diag.blindspots.length && diag.provisionalThemes.length)
      ? h('div', { class: 'card wk-provisional-card' },
          h('div', { class: 'list-item-title' }, `Early signals · Provisional (more data needed)`),
          h('div', { class: 'list-item-sub' },
            `${diag.provisionalThemes.slice(0, 3).map((t) => `${t.title}: ${t.pSolved}/${t.pAttempts} (${t.pAcc}%)`).join(' · ')} — all-time. Need ≥${MIN_WEAKNESS_PUZZLE_ATTEMPTS} attempts before diagnosing a weakness.`))
      : null;

    // 2. Your Recurring Blindspots (Pattern Radar -> Fresh similar situations!)
    const radarSection = diag.blindspots.length ? [
      h('div', { class: 'section-title' }, 'Your recurring blindspots'),
      h('div', { class: 'wk-radar-grid' }, diag.blindspots.slice(0, 6).map((b) => h('button', {
        class: 'card wk-radar-card',
        onclick: () => navigate(buildPath('/coach/weaknesses/train', b.kind === 'opening'
          ? { opening: b.slug, diff }
          : { theme: b.key, diff })),
      },
      h('div', { class: 'wk-radar-top' },
        h('span', { class: `wk-cat-icon${b.confirmed ? ' priority' : ''}` }, icon(b.icon, 18)),
        h('div', { class: 'wk-cat-main' },
          h('div', { class: 'wk-cat-title' }, b.title),
          h('div', { class: 'wk-radar-ev' }, b.evidence)),
        h('span', { class: 'list-item-chevron' }, icon('chevron', 16))),
      h('div', { class: 'wk-cat-goal' }, b.cue),
      masteryBar(b.lab)))),
    ] : [];

    // 3. 7 Core Skill Areas (Train similar situations by area)
    const catCards = diag.ranked.map((c) => {
      const meta = [];
      if (c.gameSlips) meta.push(`${c.gameSlips} slip${c.gameSlips === 1 ? '' : 's'} in ${Math.max(1, diag.reviewedGamesCount)} game${diag.reviewedGamesCount === 1 ? '' : 's'}`);
      if (c.pAttempts > 0) meta.push(`Puzzles: ${c.pSolved}/${c.pAttempts} (${c.pAcc}%, all-time)`);
      if (c.lab?.tried) meta.push(`Lab: ${c.lab.solved}/${c.lab.tried}`);
      if (c.provisional) meta.push(`Provisional (need ≥${MIN_WEAKNESS_PUZZLE_ATTEMPTS} puzzles or ≥${MIN_WEAKNESS_GAME_SLIPS} slips)`);
      if (!meta.length) meta.push('No attempts yet · Fresh guided situations');
      const isTop = diag.topFocus.some((t) => t.id === c.id);
      return h('button', {
        class: `card wk-cat-card${isTop ? ' priority' : ''}`,
        onclick: () => navigate(buildPath('/coach/weaknesses/train', { cat: c.id, diff })),
      },
      h('span', { class: `wk-cat-icon${isTop ? ' priority' : ''}` }, icon(c.icon, 20)),
      h('div', { class: 'wk-cat-main' },
        h('div', { class: 'wk-cat-head' },
          h('span', { class: 'wk-cat-title' }, c.title),
          isTop ? h('span', { class: 'wk-priority-pill' }, 'Focus') : null,
          c.provisional ? h('span', { class: 'pill', style: { fontSize: '10.5px', padding: '1px 7px' } }, 'Provisional') : null),
        h('div', { class: 'wk-cat-goal' }, c.goal),
        h('div', { class: 'wk-cat-meta' }, meta.join(' · ')),
        masteryBar(c.lab)),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
    });

    // 4. Situation Library (pick any specific chess situation on demand!)
    const filterTabs = [
      { id: 'all', label: 'All' },
      { id: 'hanging', label: 'Safety' },
      { id: 'defense', label: 'Defense' },
      { id: 'tactics', label: 'Tactics' },
      { id: 'finishing', label: 'Mates' },
      { id: 'opening', label: 'Openings' },
      { id: 'middlegame', label: 'Middlegame' },
      { id: 'endgame', label: 'Endgame' },
    ];
    const filteredSits = sitFilter === 'all'
      ? SITUATION_LIBRARY
      : SITUATION_LIBRARY.filter((s) => s.catId === sitFilter);

    const sitFilterBar = h('div', { class: 'wk-sit-filters' }, filterTabs.map((t) => h('button', {
      class: `chip${sitFilter === t.id ? ' active' : ''}`,
      onclick: () => { sitFilter = t.id; draw(); },
    }, t.label)));

    const sitRows = h('div', { class: 'list' }, filteredSits.map((s) => {
      const cat = CAT_BY_ID[s.catId] || WEAKNESS_CATEGORIES[0];
      const lab = labStatsFor(`theme:${s.key}`);
      const pStat = (store.get('puzzles.themes') || {})[s.key];
      const pAtt = Array.isArray(pStat) ? pStat[0] : 0;
      const pSol = Array.isArray(pStat) ? pStat[1] : 0;
      const pAcc = pAtt > 0 ? Math.round((pSol / pAtt) * 100) : null;
      let statBadge = null;
      if (lab.tried > 0) {
        const cls = lab.provisional ? '' : (lab.pct < 55 ? 'low' : lab.pct < 80 ? 'mid' : 'good');
        statBadge = h('span', { class: `wk-acc-badge ${cls}` }, lab.provisional ? `Prov. ${lab.solved}/${lab.tried}` : `${lab.pct}% (${lab.solved}/${lab.tried})`);
      } else if (pAtt > 0) {
        const prov = pAtt < MIN_WEAKNESS_PUZZLE_ATTEMPTS;
        const cls = prov ? '' : (pAcc < 55 ? 'low' : pAcc < 80 ? 'mid' : 'good');
        statBadge = h('span', { class: `wk-acc-badge ${cls}` }, prov ? `Prov. ${pSol}/${pAtt}` : `${pAcc}% (${pSol}/${pAtt})`);
      }
      return h('button', {
        class: 'list-item wk-theme-row',
        onclick: () => navigate(buildPath('/coach/weaknesses/train', { theme: s.key, diff })),
      },
      h('span', { class: 'wk-cat-icon' }, icon(cat.icon, 17)),
      h('div', { class: 'wk-cat-main' },
        h('div', { class: 'list-item-title' }, s.title),
        h('div', { class: 'list-item-sub' }, s.cue)),
      statBadge,
      h('span', { class: 'list-item-chevron' }, icon('chevron', 16)));
    }));

    // 5. Clear separation from Game Review
    const reviewFooter = h('a', { class: 'card wk-review-note tap', href: '#/me/games' },
      h('span', { class: 'wk-cat-icon' }, icon('analysis', 18)),
      h('div', { class: 'wk-cat-main' },
        h('div', { class: 'list-item-title' }, 'Want to revisit exact moves from a game?'),
        h('div', { class: 'list-item-sub' }, 'Open your Game Archive & Game Review — Weakness Lab keeps focused on fresh similar situations.')),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 16)));

    content.replaceChildren(
      hero,
      sampleCard,
      ...(provisionalNote ? [provisionalNote] : []),
      ...radarSection,
      h('div', { class: 'section-title' }, 'Skill areas · All-time'),
      h('div', { class: 'wk-cat-list' }, catCards),
      h('div', { class: 'section-title' }, 'Train specific situations'),
      sitFilterBar,
      sitRows,
      reviewFooter,
    );
  }

  draw();
  return () => {
    dead = true;
    scanAbort?.abort();
    hubPill?.destroy();
    unsubVoice?.();
    voice.stop();
  };
}

// ------------------------------------------------------------------ Fresh Situation Builder

function recentSeenSet() {
  const arr = store.get('coach.weaknessSeen') || [];
  return new Set(Array.isArray(arr) ? arr : []);
}

function markSeen(id) {
  if (!id) return;
  store.update('coach.weaknessSeen', (prev) => {
    const list = Array.isArray(prev) ? prev.filter((x) => x !== id) : [];
    list.push(id);
    return list.slice(-320);
  });
}

function recordLabStat(keys, ok) {
  store.update('coach.weaknessStats', (prev) => {
    const map = { ...(prev || {}) };
    const now = Date.now();
    for (const k of keys.filter(Boolean)) {
      const cur = map[k] || { tried: 0, solved: 0, streak: 0, lastMs: 0 };
      map[k] = {
        tried: cur.tried + 1,
        solved: cur.solved + (ok ? 1 : 0),
        streak: ok ? (cur.streak || 0) + 1 : 0,
        lastMs: now,
      };
    }
    return map;
  });
}

async function fetchFreshPuzzles({ rating, theme = null, opening = null, count = 6, exclude }) {
  // Progressive difficulty: gently ramp from warm-up to stretch across the set!
  let list = await db.getPuzzles({ rating, spread: 180, theme, opening, count: count + 4, exclude });
  if (list.length < count && exclude?.size) {
    // Allow older puzzles only if the unseen pool was exhausted
    const more = await db.getPuzzles({ rating, spread: 240, theme, opening, count: count + 4 });
    const seen = new Set(list.map((p) => p.id));
    for (const p of more) if (!seen.has(p.id)) { seen.add(p.id); list.push(p); }
  }
  // Sort gently ascending by rating so the session ramps cleanly from warm-up to test
  return list.slice(0, count).sort((a, b) => (a.rating || 0) - (b.rating || 0));
}

async function buildSessionItems(query, man) {
  const diag = buildDiagnostics(man);
  const diff = query.diff || store.get('coach.weaknessDiff') || 'normal';
  const targetR = targetTrainingRating(diff);
  const exclude = recentSeenSet();
  const validThemes = new Set((man?.themes || []).map((t) => t.key));
  const themeMap = Object.fromEntries((man?.themes || []).map((t) => [t.key, t]));
  const themeStats = store.get('puzzles.themes') || {};
  const SESSION_LEN = 6;
  const items = [];

  // Backwards-compatible explicit archive mistake / archive route (never the default flow)
  if (query.mistake) {
    const target = diag.mistakes.find((m) => m.id === query.mistake);
    if (target) {
      const cat = CAT_BY_ID[target.category] || WEAKNESS_CATEGORIES[0];
      items.push({ type: 'mistake', cat, data: target, statKeys: [`cat:${cat.id}`] });
      const tk = target.tags?.map(puzzleTheme).find((k) => validThemes.has(k) && !META_THEMES.has(k))
        || cat.puzzleThemes.find((k) => validThemes.has(k));
      // The archived position can still be played without a connection.
      const fresh = tk ? await fetchFreshPuzzles({ rating: targetR, theme: tk, count: 5, exclude }) : [];
      for (const pz of fresh) {
        items.push({ type: 'situation', cat, sit: SIT_BY_KEY[tk] || null, themeInfo: themeMap[tk] || { key: tk, name: cat.short }, reason: `Similar to your ${cat.short.toLowerCase()} slip`, statKeys: [`cat:${cat.id}`, `theme:${tk}`], data: pz });
      }
      return { title: cat.short, subtitle: cat.goal, cat, items, diff, targetR };
    }
  }

  if (query.cat === 'archive') {
    const pick = diag.mistakes.slice(0, 6);
    for (const m of pick) {
      const cat = CAT_BY_ID[m.category] || WEAKNESS_CATEGORIES[0];
      items.push({ type: 'mistake', cat, data: m, statKeys: [`cat:${cat.id}`] });
    }
    return { title: 'Game Mistakes', subtitle: 'Retry mistakes from your archive.', cat: WEAKNESS_CATEGORIES[0], items, diff, targetR };
  }

  // 1. Trouble Opening situations (from the 40 opening puzzle shards!)
  if (query.opening) {
    const opInfo = (man?.openings || []).find((o) => o.slug === query.opening) || { slug: query.opening, name: query.opening.replace(/-/g, ' ') };
    const cat = CAT_BY_ID.opening;
    const pzList = await fetchFreshPuzzles({ rating: targetR, opening: opInfo.slug, count: SESSION_LEN, exclude });
    const radarHit = diag.blindspots.find((b) => b.kind === 'opening' && b.slug === opInfo.slug);
    for (const pz of pzList) {
      items.push({
        type: 'situation',
        cat,
        openingInfo: opInfo,
        sit: {
          title: `${opInfo.name}`,
          cue: `Apply ${opInfo.name} ideas · Watch development & tactics`,
          intro: `Fresh ${opInfo.name} position! Watch their last move carefully and find the principled, punishing continuation.`,
          takeaway: `Recognizing typical tactics in the ${opInfo.name} turns early chaos into easy points.`,
        },
        reason: radarHit ? radarHit.evidence : `${opInfo.name} pattern drill`,
        statKeys: ['cat:opening', `opening:${opInfo.slug}`],
        data: pz,
      });
    }
    return { title: `${opInfo.name}`, subtitle: `Fresh situations in the ${opInfo.name}`, cat, items, diff, targetR };
  }

  // 2. Specific situation theme (e.g. fork, defensiveMove, backRankMate, hangingPiece, etc.)
  if (query.theme) {
    const tk = query.theme;
    const sit = SIT_BY_KEY[tk] || null;
    const info = themeMap[tk] || { key: tk, name: sit?.title || tk, description: sit?.cue || '' };
    const cat = sit ? CAT_BY_ID[sit.catId] : (WEAKNESS_CATEGORIES.find((c) => c.puzzleThemes.includes(tk)) || WEAKNESS_CATEGORIES[2]);
    const radarHit = diag.blindspots.find((b) => b.kind === 'theme' && b.key === tk);
    const stat = themeStats[tk];
    const acc = Array.isArray(stat) && stat[0] >= 2 ? Math.round((stat[1] / stat[0]) * 100) : null;
    const pzList = await fetchFreshPuzzles({ rating: targetR, theme: tk, count: SESSION_LEN, exclude });
    for (const pz of pzList) {
      items.push({
        type: 'situation',
        cat,
        sit,
        themeInfo: info,
        themeAcc: acc,
        reason: radarHit ? radarHit.evidence : (acc != null ? `${acc}% puzzle accuracy` : `${cat.short} pattern`),
        statKeys: [`cat:${cat.id}`, `theme:${tk}`],
        data: pz,
      });
    }
    return { title: sit?.title || info.name, subtitle: sit?.cue || info.description || cat.goal, cat, items, diff, targetR };
  }

  // 3. Personalized Coach Focus OR Specific Skill Area — 100% FRESH SIMILAR SITUATIONS!
  const isFocus = !query.cat || query.cat === 'focus';
  const queue = []; // { cat, theme?, opening?, reason }

  if (isFocus && diag.blindspots.length) {
    // Pull directly from the user's top recurring blindspots (game motifs + trouble openings + weak themes)
    for (const b of diag.blindspots.slice(0, 3)) {
      const cat = CAT_BY_ID[b.catId] || WEAKNESS_CATEGORIES[0];
      if (b.kind === 'opening') {
        queue.push({ cat, opening: { slug: b.slug, name: b.title.replace(/ Situations$/, '') }, reason: b.evidence });
      } else {
        queue.push({ cat, theme: b.key, reason: b.evidence });
      }
    }
  } else {
    const cats = isFocus
      ? (diag.topFocus.length ? diag.topFocus : diag.ranked.slice(0, 3))
      : [CAT_BY_ID[normalizeCatId(query.cat)] || WEAKNESS_CATEGORIES[0]];

    for (const c of cats) {
      const catDiag = diag.categories.find((x) => x.id === c.id);
      const rankedSubs = (catDiag?.subThemes || [])
        .map((s) => s.key)
        .filter((k) => validThemes.has(k));
      const pool = rankedSubs.length ? rankedSubs : c.puzzleThemes.filter((k) => validThemes.has(k));
      const pickN = cats.length === 1 ? 3 : 2;
      for (const tk of pool.slice(0, pickN)) {
        const hit = diag.blindspots.find((b) => b.kind === 'theme' && b.key === tk);
        queue.push({ cat: c, theme: tk, reason: hit ? hit.evidence : `Fresh ${c.short.toLowerCase()} situation` });
      }
      // If training Openings and the user has trouble openings, weave one in!
      if (c.id === 'opening') {
        const opHit = diag.blindspots.find((b) => b.kind === 'opening');
        if (opHit) queue.unshift({ cat: c, opening: { slug: opHit.slug, name: opHit.title.replace(/ Situations$/, '') }, reason: opHit.evidence });
      }
    }
  }

  const perBucket = Math.max(2, Math.ceil(SESSION_LEN / Math.max(1, queue.length)) + 1);
  const fetched = await Promise.all(queue.slice(0, 4).map(async (qItem) => {
    const list = await fetchFreshPuzzles({
      rating: targetR,
      theme: qItem.theme || null,
      opening: qItem.opening?.slug || null,
      count: perBucket,
      exclude,
    });
    const tk = qItem.theme;
    const stat = tk ? themeStats[tk] : null;
    const acc = Array.isArray(stat) && stat[0] >= 2 ? Math.round((stat[1] / stat[0]) * 100) : null;
    return list.map((pz) => ({
      type: 'situation',
      cat: qItem.cat,
      sit: tk ? (SIT_BY_KEY[tk] || null) : (qItem.opening ? {
        title: qItem.opening.name,
        cue: `Apply ${qItem.opening.name} ideas · Watch tactics & king safety`,
        intro: `Fresh ${qItem.opening.name} situation — watch their move and punish any slip!`,
        takeaway: `Drilling typical ${qItem.opening.name} positions sharpens your instincts right out of the opening.`,
      } : null),
      themeInfo: tk ? (themeMap[tk] || { key: tk, name: tk }) : null,
      openingInfo: qItem.opening || null,
      themeAcc: acc,
      reason: qItem.reason,
      statKeys: [`cat:${qItem.cat.id}`, tk ? `theme:${tk}` : (qItem.opening ? `opening:${qItem.opening.slug}` : null)].filter(Boolean),
      data: pz,
    }));
  }));

  // Interleave across selected patterns so every session stays varied and fresh
  const seenIds = new Set();
  for (let i = 0; items.length < SESSION_LEN && fetched.some((arr) => i < arr.length); i++) {
    for (const arr of fetched) {
      if (arr[i] && !seenIds.has(arr[i].data.id) && items.length < SESSION_LEN) {
        seenIds.add(arr[i].data.id);
        items.push(arr[i]);
      }
    }
  }

  const mainCat = isFocus ? (diag.topFocus[0] || WEAKNESS_CATEGORIES[0]) : (CAT_BY_ID[normalizeCatId(query.cat)] || WEAKNESS_CATEGORIES[0]);
  return {
    title: isFocus ? 'Weakness Drill' : mainCat.title,
    subtitle: isFocus ? 'Fresh similar situations matched to your patterns' : mainCat.goal,
    cat: mainCat,
    items,
    diff,
    targetR,
  };
}

// ------------------------------------------------------------------ Coach-Guided Situation Trainer

async function renderTrainer(root, params, query = {}) {
  const [man, botsData] = await Promise.all([db.manifest().catch(() => null), getJSON('/data/bots.json')]);
  const coach = botsData?.coach || { name: 'Coach Elias', avatar: '/img/coach.svg' };
  const session = await buildSessionItems(query, man);

  if (!session.items.length) {
    const f = frame(root, { title: 'Weakness Lab', back: '/coach/weaknesses' });
    f.body.append(h('div', { class: 'empty-state' },
      h('h2', 'No situations available for this filter'),
      h('p', { class: 'muted' }, 'Try switching difficulty or picking another skill area.'),
      h('button', { class: 'btn btn-primary', onclick: () => navigate('/coach/weaknesses') }, 'Back to Weakness Lab')));
    return;
  }

  let dead = false;
  let idx = 0;
  let solvedCount = 0;
  let phase = 'loading'; // 'loading' | 'intro' | 'play' | 'checking' | 'wrong' | 'done'
  let currentItem = null;
  let chess = null;
  let userColor = 'w';
  let puzzleMoveIdx = 0;
  let currentLastMove = null;
  let wrongAttempt = null; // { fenBefore, fenAfter, mv, replyPv, explanation }
  let assistedOrMissed = false;
  let hintLevel = 0;
  let hintData = null;
  let coachText = '';
  const timers = new Set();
  const q = engineQueue();
  const later = (fn, ms) => {
    const id = setTimeout(() => { timers.delete(id); if (!dead) fn(); }, ms);
    timers.add(id);
  };

  const titleEl = h('div', { class: 'screen-header-title' }, session.title);
  const progPill = h('span', { class: 'pill' }, `1/${session.items.length}`);
  const flipBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Flip board' }, icon('flip', 20));
  const header = h('header', { class: 'screen-header' },
    h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => back('/coach/weaknesses') }, icon('back')),
    titleEl,
    h('div', { class: 'screen-header-right' }, progPill, flipBtn));

  const focusBanner = h('div', { class: 'wk-focus-banner' });
  const checklistEl = h('div', { class: 'wk-checklist-bar' });
  const coachAv = avatar(coach.avatar, 42);
  const voicePill = coachVoicePill({ voice, store, getText: () => coachText, label: 'Coach Elias' });
  const bubbleText = h('div', { class: 'play-bubble-text' });
  const bubbleBadges = h('div', { class: 'wk-bubble-badges' });
  const coachDock = h('div', { class: 'wk-coach-dock', dataset: { coachInline: '1' } },
    coachAv,
    h('div', { class: 'wk-coach-main' },
      h('div', { class: 'wk-coach-head' }, voicePill.el, bubbleBadges),
      bubbleText));
  const unsubVoice = voice.subscribe((st) => coachAv.classList.toggle('speaking', st.speaking && st.text === coachText));

  const boardEl = h('div', { class: 'lesson-board' });
  const actionsEl = h('div', { class: 'wk-actions' });
  const screenEl = h('div', { class: 'screen wk-train-screen' });

  const board = new Board(boardEl, {
    interactive: 'none',
    ...boardSettings(),
    autoQueen: false,
    onMove: (m) => { handleUserMove(m); return false; },
  });
  const flip = () => board.flip();
  flipBtn.onclick = flip;

  const trail = moveTrail({
    board,
    canBrowse: () => ['play', 'wrong', 'done'].includes(phase),
    onView: () => { syncInteractive(); renderControls(); },
  });

  const demo = createCoachLinePlayer({
    board,
    screenEl,
    backLabel: 'Back to board',
    getRestoreState: () => ({ fen: trail.fen, lastMove: trail.last }),
    onStop: () => { syncInteractive(); renderControls(); },
  });

  const plan = createPlanMode({
    board,
    screenEl,
    onEnter: () => demo.stop({ restore: true }),
    onChange: () => renderControls(),
    getState: () => {
      if (!chess) return null;
      return {
        fen: !trail.live ? trail.fen : wrongAttempt ? wrongAttempt.fenBefore : chess.fen(),
        lastMove: trail.live ? currentLastMove : trail.last,
        canCommit: trail.live && (phase === 'play' || phase === 'wrong'),
        commitColor: userColor,
        onCommit: (mv) => {
          if (phase === 'wrong') revertWrong({ speak: false });
          handleUserMove(mv);
        },
      };
    },
  });

  const bar = playBar({
    plan,
    options: () => optionsSheet({ flip, meta: [session.title, `Situation ${idx + 1} of ${session.items.length}`].join(' · ') }),
    hint: () => doHint(),
    takeback: () => revertWrong(),
    back: () => { demo.stop({ restore: true }); trail.view(trail.cur - 1); },
    forward: () => { demo.stop({ restore: true }); trail.view(trail.cur + 1); },
  });

  screenEl.append(
    header,
    focusBanner,
    checklistEl,
    coachDock,
    h('div', { class: 'wk-board-wrap' }, boardEl),
    demo.el,
    trail.el,
    actionsEl,
    plan.el,
    bar.el,
  );
  root.append(screenEl);

  function syncInteractive() {
    board.setInteractive(phase === 'play' && trail.live ? (userColor === 'w' ? 'white' : 'black') : 'none');
  }
  /** Classify the move just made, on the board and in the move list. */
  function verdict(square, kind) {
    board.setBadge(square, kind);
    trail.mark(kind);
  }

  function setCoach(text, { speak = true, kind = null, tag = null } = {}) {
    coachText = text || '';
    bubbleText.replaceChildren(formatCoachText(coachText));
    bubbleBadges.replaceChildren(...[
      kind ? badge(kind) : null,
      tag ? h('span', { class: 'pill' }, tag) : null,
    ].filter(Boolean));
    if (speak && coachText) voice.speak(coachText, { inline: true });
  }

  function renderBanner(item) {
    const cat = item.cat;
    const isMistake = item.type === 'mistake';
    const sitTitle = item.sit?.title || item.themeInfo?.name || item.openingInfo?.name || cat.short;
    const sub = isMistake
      ? `Move ${item.data.moveNum} vs ${item.data.oppName}`
      : (item.reason || `${DIFF_LABELS[session.diff] || 'My Level'} · ~${item.data?.rating || session.targetR}`);
    focusBanner.replaceChildren(
      h('span', { class: 'wk-fb-icon' }, icon(cat.icon, 16)),
      h('div', { class: 'wk-fb-text' },
        h('b', isMistake ? `Improving: ${cat.short}` : `Pattern: ${sitTitle}`),
        h('span', sub)));
    const cue = item.sit?.cue || cat.checklist;
    checklistEl.replaceChildren(
      h('span', { class: 'wk-cl-k' }, 'Checklist:'),
      h('span', { class: 'wk-cl-v' }, cue));
  }

  function loadItem(i) {
    if (i >= session.items.length) {
      showSummary();
      return;
    }
    idx = i;
    q.cancel();
    demo.stop({ restore: false });
    if (plan.active) plan.exit();
    for (const id of timers) clearTimeout(id);
    timers.clear();

    currentItem = session.items[i];
    progPill.textContent = `${i + 1}/${session.items.length}`;
    wrongAttempt = null;
    assistedOrMissed = false;
    hintLevel = 0;
    hintData = null;
    renderBanner(currentItem);
    board.clearAnnotations();

    if (currentItem.type === 'mistake') {
      const m = currentItem.data;
      chess = new Chess(m.fenBefore);
      userColor = m.color;
      currentLastMove = m.lastMove;
      board.setOrientation(userColor === 'w' ? 'white' : 'black');
      board.setPosition(m.fenBefore, { animate: false, lastMove: currentLastMove });
      trail.reset(m.fenBefore, currentLastMove);
      phase = 'play';
      syncInteractive();
      q.warm(m.fenBefore);
      setCoach(
        `${userColor === 'w' ? 'White' : 'Black'} to move. What does your opponent threaten? Find a stronger move than the one you played.`,
        { speak: true, tag: m.fixed ? 'Recall test' : 'Your game' },
      );
      renderControls();
    } else {
      const pz = currentItem.data;
      chess = new Chess(pz.fen);
      puzzleMoveIdx = 0;
      userColor = chess.turn() === 'w' ? 'b' : 'w';
      currentLastMove = null;
      board.setOrientation(userColor === 'w' ? 'white' : 'black');
      board.setPosition(pz.fen, { animate: false });
      trail.reset(pz.fen);
      board.setInteractive('none');
      phase = 'intro';
      const sitName = currentItem.sit?.title || currentItem.themeInfo?.name || currentItem.cat.short;
      const introBody = currentItem.sit?.intro || currentItem.cat.coachFocus;
      const reasonLead = currentItem.reason && /in your games|slip/i.test(currentItem.reason)
        ? `Similar to a pattern from your games (${currentItem.reason}) — `
        : '';
      setCoach(
        `${reasonLead}${sitName}: ${introBody} Watch their move, then find the best response!`,
        { speak: true, tag: `~${pz.rating}` },
      );
      renderControls();
      later(() => playPuzzleOpponent(), 520);
    }
  }

  function playPuzzleOpponent() {
    if (dead || !currentItem || currentItem.type === 'mistake') return;
    const u = currentItem.data.moves[puzzleMoveIdx];
    const m = splitUci(u);
    let mv = null;
    try { mv = chess.move(m); } catch { mv = null; }
    if (!mv) { loadItem(idx + 1); return; }
    trail.toLive();
    board.playMove(m, { animate: true });
    trail.push(mv, chess.fen());
    currentLastMove = [m.from, m.to];
    sound.play(soundForMove(mv, chess.inCheck()));
    puzzleMoveIdx++;
    phase = 'play';
    syncInteractive();
    renderControls();
  }

  // Score the first attempt once, even if the player takes back, asks for a hint
  // on an early ply, sees the line, or leaves before finishing the position.
  function recordAttempt(clean) {
    const item = currentItem;
    if (item.type === 'mistake') {
      store.update('coach.mistakes', (map) => {
        const m = map[item.data.id];
        if (m) map[m.id] = gradeGameRetest(m, clean);
        return map;
      });
    } else {
      recordPuzzleThemeResult(item.data, clean);
    }
    recordLabStat(item.statKeys || [`cat:${item.cat.id}`], clean);
    if (clean) solvedCount++;
  }

  function markAssisted() {
    if (assistedOrMissed || phase === 'done') return;
    assistedOrMissed = true;
    recordAttempt(false);
  }

  function finishSituationSuccess(mv, customMsg = null) {
    phase = 'done';
    board.setInteractive('none');
    verdict(mv.to, 'best');
    sound.play('correct');
    const clean = !assistedOrMissed;
    if (clean) recordAttempt(true);
    markSeen(currentItem.data.id);
    const takeaway = currentItem.sit?.takeaway || currentItem.cat.takeaway;
    const msg = customMsg || `Nailed it with ${mv.san}! ${takeaway}`;
    setCoach(msg, { speak: true, kind: 'best', tag: clean ? 'Clean solve ✓' : 'Solved' });
    renderControls();
  }

  async function handleUserMove({ from, to, promotion }) {
    if (phase !== 'play' || dead || !chess) return;
    demo.stop({ restore: false });
    const uci = from + to + (promotion || '');
    const fenBefore = chess.fen();
    const test = new Chess(fenBefore);
    let mv = null;
    try { mv = test.move({ from, to, promotion }); } catch { mv = null; }
    if (!mv) return;

    board.clearAnnotations();
    board.playMove({ from, to, promotion }, { animate: true });
    trail.push(mv, test.fen());
    sound.play(soundForMove(mv, test.inCheck()));

    if (currentItem.type === 'mistake') {
      const m = currentItem.data;
      if (uci === m.bestUci || test.isCheckmate()) {
        chess = test;
        currentLastMove = [from, to];
        finishMistakeSuccess(mv, m.explanation ? `Boom — ${mv.san}! You nailed it. Last time ${m.playedSan} slipped because ${m.explanation[0].toLowerCase() + m.explanation.slice(1)}` : `Spot on! ${mv.san} fixes that cleanly.`);
        return;
      }
      if (uci === m.playedUci) {
        markAssisted();
        phase = 'wrong';
        board.setInteractive('none');
        verdict(to, m.kind);
        sound.play('wrong');
        wrongAttempt = { fenBefore, fenAfter: test.fen(), mv, replyPv: m.replyPv || [], explanation: m.explanation };
        setCoach(`Aha — ${m.playedSan} is the exact slip from your game! ${m.explanation || `Look for a cleaner plan — ${m.bestSan} was much stronger.`}`, { speak: true, kind: m.kind });
        renderControls();
        return;
      }
      phase = 'checking';
      board.setInteractive('none');
      setCoach(`Checking ${mv.san}…`, { speak: false });
      renderControls();
      try {
        const ev = await q.run(() => evaluateWith(q, fenBefore, uci, { ...budget('live'), ply: plyOfFen(fenBefore) }));
        if (dead) return;
        const good = ['brilliant', 'great', 'best', 'excellent', 'good', 'book'].includes(ev.kind);
        if (good) {
          chess = test;
          currentLastMove = [from, to];
          finishMistakeSuccess(mv, `Nice fix! ${mv.san} (${CLASSIFICATIONS[ev.kind]?.label}) sidesteps the trouble completely.${ev.best?.san && ev.best.san !== mv.san ? ` Top pick was ${ev.best.san}.` : ''}`);
        } else {
          markAssisted();
          phase = 'wrong';
          verdict(to, ev.kind);
          sound.play('wrong');
          wrongAttempt = { fenBefore, fenAfter: test.fen(), mv, replyPv: ev.replyPv || [], explanation: ev.explanation?.text || '' };
          setCoach(`Not quite — ${mv.san} still leaves trouble. ${ev.explanation.fault || 'Give it another look, or tap Show why or Show better.'}`, { speak: true, kind: ev.kind });
          renderControls();
        }
      } catch {
        if (dead) return;
        phase = 'play';
        board.setPosition(fenBefore, { animate: true, lastMove: currentLastMove });
        trail.pop();
        syncInteractive();
        renderControls();
      }
      return;
    }

    // Fresh similar situation item: exact line OR live Stockfish grading for valid alternatives + concrete explanations!
    const pz = currentItem.data;
    const expected = pz.moves[puzzleMoveIdx];
    if (uci === expected || test.isCheckmate()) {
      chess = test;
      currentLastMove = [from, to];
      verdict(to, 'best');
      puzzleMoveIdx++;
      hintLevel = 0;
      hintData = null;
      if (test.isCheckmate() || puzzleMoveIdx >= pz.moves.length) {
        finishSituationSuccess(mv);
        return;
      }
      phase = 'intro';
      board.setInteractive('none');
      setCoach(`Sharp — ${mv.san} keeps the pressure on! Watch how they respond…`, { speak: false });
      renderControls();
      later(() => playPuzzleOpponent(), 440);
      return;
    }

    // Alternative move: ask Stockfish so we never unfairly punish an equally winning move,
    // and so wrong moves get Coach Elias's concrete explanation + immediate Show why!
    phase = 'checking';
    board.setInteractive('none');
    setCoach(`Checking ${mv.san}…`, { speak: false });
    renderControls();
    try {
      const ev = await q.run(() => evaluateWith(q, fenBefore, uci, { depth: 11, movetime: 320, ply: plyOfFen(fenBefore) }));
      if (dead) return;
      const alsoStrong = ['brilliant', 'great', 'best', 'excellent'].includes(ev.kind) && (ev.wpLoss || 0) <= 0.04;
      if (alsoStrong) {
        chess = test;
        currentLastMove = [from, to];
        const expSan = (() => {
          try { return new Chess(fenBefore).move(splitUci(expected))?.san || null; } catch { return null; }
        })();
        const takeaway = currentItem.sit?.takeaway || currentItem.cat.takeaway;
        finishSituationSuccess(mv, `Great eye — ${mv.san} works cleanly too!${expSan ? ` The main tactical line was ${expSan} (tap Show better to compare).` : ''} ${takeaway}`);
        return;
      }
      markAssisted();
      phase = 'wrong';
      verdict(to, ev.kind || 'mistake');
      sound.play('wrong');
      wrongAttempt = { fenBefore, fenAfter: test.fen(), mv, replyPv: ev.replyPv || [], explanation: ev.explanation?.text || '' };
      const whyBit = ev.explanation.fault
        ? ev.explanation.fault
        : `There's a sharper idea hiding here — check your checklist (${currentItem.sit?.cue || currentItem.cat.checklist}).`;
      setCoach(`${mv.san} misses the punch here. ${whyBit}`, { speak: true, kind: ev.kind || 'mistake' });
      renderControls();
    } catch {
      if (dead) return;
      markAssisted();
      phase = 'wrong';
      verdict(to, 'miss');
      sound.play('wrong');
      wrongAttempt = { fenBefore, fenAfter: test.fen(), mv, replyPv: [], explanation: '' };
      setCoach(`Not quite with ${mv.san} — check your checklist, try again, or tap Show better.`, { speak: true, kind: 'mistake' });
      renderControls();
    }
  }

  function finishMistakeSuccess(mv, text) {
    phase = 'done';
    board.setInteractive('none');
    verdict(mv.to, 'best');
    sound.play('correct');
    if (!assistedOrMissed) recordAttempt(true);
    const fixed = store.get('coach.mistakes')?.[currentItem.data.id]?.fixed || 0;
    const tag = assistedOrMissed ? 'Practice · Try tomorrow' : fixed >= 2 ? 'Recalled twice' : 'Retest tomorrow';
    setCoach(text, { speak: true, kind: 'best', tag });
    renderControls();
  }

  function recordPuzzleThemeResult(pz, ok) {
    if (!pz?.id) return;
    const now = Date.now();
    const themes = Array.isArray(pz.themes) ? pz.themes.slice(0, 12) : [];
    const movesStr = Array.isArray(pz.moves) ? pz.moves.join(' ') : null;
    store.update('puzzles.themes', (th) => {
      const m = { ...(th || {}) };
      for (const k of themes) {
        const [a, s] = m[k] || [0, 0];
        m[k] = [a + 1, s + (ok ? 1 : 0)];
      }
      return m;
    });
    if (!store.get('puzzles.log')?.[pz.id]) {
      store.update('puzzles.log', (log) => ({
        ...(log || {}),
        [pz.id]: {
          ms: now,
          ok,
          r: Math.round(store.get('puzzles.rating.r') || 800),
          t: 0,
          mode: 'weakness',
          pr: pz.rating,
          themes,
          fen: pz.fen || null,
          moves: movesStr,
          opening: pz.opening || null,
        },
      }));
    }
    store.update('coach.weaknessLog', (arr) => {
      const list = Array.isArray(arr) ? arr.slice() : [];
      list.push({ id: pz.id, ms: now, ok, mode: 'weakness', pr: pz.rating, themes, fen: pz.fen || null, moves: movesStr });
      return list.length > 300 ? list.slice(-300) : list;
    });
  }

  function revertWrong({ speak = true } = {}) {
    if (!wrongAttempt) return;
    demo.stop({ restore: false });
    const fen = wrongAttempt.fenBefore;
    wrongAttempt = null;
    board.clearAnnotations();
    board.setPosition(fen, { animate: true, lastMove: currentLastMove });
    trail.pop();
    phase = 'play';
    syncInteractive();
    if (speak) setCoach(`Fresh look — remember: ${currentItem.sit?.cue || currentItem.cat.checklist}.`, { speak: false });
    renderControls();
  }

  function doHint() {
    if (phase !== 'play' || !chess || !currentItem) return;
    markAssisted();
    demo.stop({ restore: true });
    const fen = chess.fen();
    const expectedUci = currentItem.type === 'mistake' ? currentItem.data.bestUci : currentItem.data.moves[puzzleMoveIdx];
    const pv = currentItem.type === 'mistake' ? currentItem.data.bestPv : currentItem.data.moves.slice(puzzleMoveIdx);
    if (!hintData || hintData.fen !== fen) {
      hintData = { fen, list: explainHints(fen, { uci: expectedUci, pv }) || [], pv };
    }
    const step = hintData.list[Math.min(hintLevel, hintData.list.length - 1)] || { text: 'Look closely at forcing checks and captures.' };
    const lv = hintLevel;
    hintLevel = Math.min(hintLevel + 1, 2);
    board.setMarks(step.marks || []);
    board.setArrows(step.arrows || []);
    if (step.marks?.[0]) board.pulse(step.marks[0].square);
    setCoach(step.text, { speak: true, tag: `Hint ${lv + 1}/3` });
    if (lv >= 2 && pv?.length) {
      demo.play({ startFen: fen, ucis: pv, title: 'Coach line', tone: 'good', lastMove: currentLastMove, maxPlies: 4 });
    }
    renderControls();
  }

  function showBetter() {
    if (!currentItem) return;
    markAssisted();
    if (currentItem.type === 'mistake') {
      const m = currentItem.data;
      demo.play({
        startFen: m.fenBefore,
        ucis: m.bestPv || [m.bestUci],
        title: `Better: ${m.bestSan}`,
        tone: 'good',
        lastMove: m.lastMove,
        maxPlies: 5,
      });
    } else {
      const pz = currentItem.data;
      const startFen = wrongAttempt ? wrongAttempt.fenBefore : chess.fen();
      const ucis = pz.moves.slice(puzzleMoveIdx);
      demo.play({
        startFen,
        ucis: ucis.length ? ucis : pz.moves.slice(1),
        title: 'Best line',
        tone: 'good',
        lastMove: currentLastMove,
        maxPlies: 5,
      });
    }
  }

  function showWhy() {
    if (!currentItem) return;
    markAssisted();
    if (wrongAttempt?.replyPv?.length) {
      demo.play({
        startFen: wrongAttempt.fenAfter,
        ucis: wrongAttempt.replyPv,
        title: `Why ${wrongAttempt.mv.san} slips`,
        tone: 'bad',
        lastMove: [wrongAttempt.mv.from, wrongAttempt.mv.to],
        maxPlies: 4,
      });
    } else if (currentItem.type === 'mistake' && currentItem.data.replyPv?.length) {
      const m = currentItem.data;
      demo.play({
        startFen: m.fenAfter,
        ucis: m.replyPv,
        title: `Why ${m.playedSan} slipped`,
        tone: 'bad',
        lastMove: [m.playedUci.slice(0, 2), m.playedUci.slice(2, 4)],
        maxPlies: 4,
      });
    }
  }

  function renderControls() {
    const btn = (label, ic, kind, onclick) =>
      h('button', { class: `btn btn-${kind}`, type: 'button', onclick }, ic ? icon(ic, 16) : null, h('span', label));
    const mistake = currentItem?.type === 'mistake' ? currentItem.data : null;
    const hasWhy = !!(wrongAttempt?.replyPv?.length || mistake?.replyPv?.length);
    let nodes;
    if (phase === 'play') {
      nodes = [
        mistake && hasWhy ? btn(`Why ${mistake.playedSan}?`, 'flag', 'ghost', showWhy) : null,
        btn('Show solution', 'play', 'ghost', showBetter),
      ];
    } else if (phase === 'wrong') {
      nodes = [
        btn('Take back', 'undo', 'primary', () => revertWrong()),
        btn('Show better', 'play', 'secondary', showBetter),
        hasWhy ? btn('Show why', 'flag', 'secondary', showWhy) : null,
      ];
    } else if (phase === 'done') {
      nodes = [
        btn('Show better', 'play', 'secondary', showBetter),
        hasWhy ? btn(mistake ? `Why ${mistake.playedSan}?` : 'Show why', 'flag', 'secondary', showWhy) : null,
        btn(idx >= session.items.length - 1 ? 'Finish session' : 'Next situation', 'next', 'primary', () => loadItem(idx + 1)),
      ];
    } else {
      nodes = [h('span', { class: 'wk-wait' }, phase === 'checking' ? 'Checking your move…' : 'Watch your opponent’s move…')];
    }
    actionsEl.replaceChildren(...nodes.filter(Boolean));
    bar.sync({
      plan: !!chess,
      hint: phase === 'play' && trail.live,
      hintLabel: hintLevel ? `Hint ${hintLevel + 1}/3` : 'Hint',
      takeback: phase === 'wrong',
      back: trail.canBack,
      forward: trail.canForward,
    });
  }

  function showSummary() {
    demo.stop({ restore: false });
    if (plan.active) plan.exit();
    voice.stop();
    root.replaceChildren();
    const f = frame(root, { title: 'Session Complete', back: '/coach/weaknesses' });
    const catsWorked = [...new Set(session.items.map((x) => x.cat.short))];
    const mainCat = session.cat || session.items[0]?.cat || WEAKNESS_CATEGORIES[0];
    const mainLab = labStatsFor(`cat:${mainCat.id}`);
    const pct = Math.round((solvedCount / Math.max(1, session.items.length)) * 100);
    const msg = query.mistake
      ? `${solvedCount} of ${session.items.length} without help. ${mainCat.takeaway}`
      : pct >= 80
      ? `Sharp work! You nailed ${solvedCount} of ${session.items.length} fresh ${catsWorked.join(' & ')} situations cleanly. That pattern is starting to stick!`
      : `Solid training session — ${solvedCount} of ${session.items.length} clean solves across ${catsWorked.join(' & ')}. Keep drilling this checklist and watch those slips vanish in real games.`;
    voice.speak(msg);
    sound.play('end');
    f.body.append(h('div', { class: 'stack' },
      h('div', { class: 'card wk-sum-card' },
        h('div', { class: 'home-card-kicker' }, session.title),
        h('div', { class: 'wk-sum-score' }, `${solvedCount}/${session.items.length}`),
        h('div', { class: 'wk-sum-sub' }, `Areas trained: ${catsWorked.join(' · ')}${mainLab.pct != null ? ` · Lab mastery: ${mainLab.pct}%` : ''}`),
        h('p', { class: 'muted', style: { margin: '8px 0 0', fontSize: '14px', lineHeight: '1.45' } }, msg)),
      h('div', { class: 'card wk-takeaway-card' },
        h('div', { class: 'home-card-kicker' }, 'Habit to carry into your next game'),
        h('div', { class: 'wk-takeaway-text' }, mainCat.takeaway)),
      h('button', { class: 'btn btn-primary btn-block', onclick: () => navigate(buildPath('/coach/weaknesses/train', { ...query, _: Date.now() }), { replace: true }) }, icon('refresh', 18), 'Train 6 fresh situations'),
      mainCat.lesson ? h('button', {
        class: 'btn btn-secondary btn-block',
        onclick: () => navigate(`/lesson/${mainCat.lesson.id}`),
      }, icon('book', 18), `Study lesson: ${mainCat.lesson.title}`) : null,
      mainCat.drillCat ? h('button', {
        class: 'btn btn-secondary btn-block',
        onclick: () => navigate(buildPath('/coach/drills', { cat: mainCat.drillCat })),
      }, icon('flag', 18), `Play live ${mainCat.drillCat} drills`) : null,
      h('button', { class: 'btn btn-ghost btn-block', onclick: () => navigate('/coach/weaknesses', { replace: true }) }, 'Back to Weakness Lab')));
  }

  loadItem(0);

  return () => {
    dead = true;
    q.cancel();
    for (const id of timers) clearTimeout(id);
    timers.clear();
    demo.destroy();
    plan.destroy();
    voicePill.destroy();
    unsubVoice();
    voice.stop();
    board.destroy();
  };
}

export const routes = [
  { path: '/coach/weaknesses', tab: 'coach', title: 'Weakness Lab', render: renderWeaknessesHub },
  { path: '/coach/weaknesses/train', tab: 'coach', title: 'Weakness Training', render: renderTrainer, hideTabbar: true },
];
