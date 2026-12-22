// human.js — bots that play like people. One engine search records how every candidate looks at each
// depth; the bot then plays what somebody of its rating would have *seen*: it calculates only so far,
// misjudges a little, overlooks things now and then, and leans towards its own habits.
import { Chess } from '/js/vendor/chess.js';
import {
  PIECE_VALUES, at, attackers, controls, fileOf, gridOf, kingSquare, materialBalance, opponentOf, rankOf, see, uciOf,
} from '/js/tactics.js';

// How a rating shows up in play. Anchors are interpolated; tuned by matches against Stockfish's UCI_Elo.
// vision: plies calculated reliably · noise: misjudgement in centipawns · lapse: chance per move of
// playing on feel without checking the reply · mate: longest mate noticed.
const LEVELS = [
  { elo: 250, vision: 1, noise: 190, lapse: 0.42, mate: 1 },
  { elo: 600, vision: 1.6, noise: 135, lapse: 0.26, mate: 1 },
  { elo: 1000, vision: 2.8, noise: 90, lapse: 0.13, mate: 2 },
  { elo: 1400, vision: 4.5, noise: 58, lapse: 0.06, mate: 2 },
  { elo: 1800, vision: 6.5, noise: 36, lapse: 0.025, mate: 3 },
  { elo: 2200, vision: 9, noise: 20, lapse: 0.008, mate: 4 },
  { elo: 2700, vision: 13, noise: 9, lapse: 0, mate: 8 },
];

export function humanLevel(elo) {
  const e = Math.max(LEVELS[0].elo, Math.min(LEVELS.at(-1).elo, elo));
  const i = Math.max(1, LEVELS.findIndex((l) => l.elo >= e));
  const [a, b] = [LEVELS[i - 1], LEVELS[i]];
  const t = (e - a.elo) / (b.elo - a.elo);
  const mix = (k) => a[k] + (b[k] - a[k]) * t;
  return { vision: mix('vision'), noise: mix('noise'), lapse: mix('lapse'), mate: Math.round(mix('mate')) };
}

function gaussian() {
  return Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
}

// Mover's view in centipawns; a mate further away than this player can see is just "looks great/awful".
function valueOf(score, mover, mateVision) {
  if (score.mate == null) return Math.max(-1500, Math.min(1500, mover === 'w' ? score.cp : -score.cp));
  const n = mover === 'w' ? score.mate : -score.mate;
  if (n > 0) return n <= mateVision ? 5000 - n * 10 : 900;
  return -n <= mateVision ? -5000 - n * 10 : -900;
}

/**
 * How much a move appeals before any calculation, in centipawns: what catches a human eye, plus the
 * habits in `traits` (attack, trade, quiet, pawns, queen: about -1.5…1.5 each; 0 or missing = neutral).
 */
export function appeal(fen, mv, { traits = {}, last = null } = {}) {
  const me = mv.color;
  const opp = opponentOf(me);
  const before = gridOf(fen);
  const after = gridOf(mv.after);
  const forward = (sq) => (me === 'w' ? rankOf(sq) : 9 - rankOf(sq));
  const fullmove = Number(fen.split(' ')[5]) || 1;
  const t = { attack: 0, trade: 0, quiet: 0, pawns: 0, queen: 0, ...traits };
  let s = 0;
  if (mv.captured) {
    s += last?.to === mv.to && last.captured ? 45 : 14;
    if (mv.captured !== 'p' && Math.abs(PIECE_VALUES[mv.captured] - PIECE_VALUES[mv.piece]) <= 20) s += 28 * t.trade;
  }
  if (/[+#]$/.test(mv.san)) s += 14 + 16 * t.attack;
  if (mv.isKingsideCastle() || mv.isQueensideCastle()) s += 40;
  const king = kingSquare(after, opp);
  if (king && mv.piece !== 'k') {
    const zone = [king, ...controls(after, king)];
    const aim = (g, sq) => controls(g, sq).filter((x) => zone.includes(x)).length;
    s += Math.min(3, Math.max(0, aim(after, mv.to) - aim(before, mv.from))) * (3 + 12 * t.attack);
  }
  if (mv.piece === 'p') s += 14 * t.pawns + (fullmove <= 12 && fileOf(mv.to) >= 2 && fileOf(mv.to) <= 5 ? 8 : 0);
  if ('nb'.includes(mv.piece) && forward(mv.from) === 1 && fullmove <= 14) s += 22;
  if (mv.piece === 'q' && fullmove <= 8 && !mv.captured) s += -18 + 40 * t.queen;
  // Going backwards is the move people forget to look at.
  if (mv.piece !== 'p' && mv.piece !== 'k' && !mv.captured && forward(mv.to) < forward(mv.from)) s -= 16;
  if (!mv.captured && !mv.san.endsWith('+')) s += 10 * t.quiet;
  // A piece they are attacking right now gets noticed.
  const p = at(before, mv.from);
  if (p.type !== 'p' && p.type !== 'k' && attackers(before, mv.from, opp).some((a) => PIECE_VALUES[at(before, a).type] < PIECE_VALUES[p.type])) s += 30;
  return s;
}

const pickBy = (items, weight) => {
  let r = Math.random() * items.reduce((n, x) => n + weight(x), 0);
  for (const x of items) if ((r -= weight(x)) <= 0) return x;
  return items.at(-1);
};

// A lapse: an ordinary-looking move played without asking what the reply is. Never a self-evident giveaway.
function onFeel(fen, moves, ctx) {
  const me = moves[0].color;
  const start = materialBalance(gridOf(fen), me);
  const plausible = moves.filter((mv) => {
    const lands = see(mv.after, mv.to); // what they win by simply taking the piece that just moved
    return lands - (mv.captured ? PIECE_VALUES[mv.captured] : 0) <= 60
      && materialBalance(gridOf(mv.after), me) >= start;
  });
  return pickBy(plausible.length ? plausible : moves, (mv) => Math.exp(appeal(fen, mv, ctx) / 22));
}

/** Seconds a person would spend here: instant recaptures, long looks when several moves seem close. */
function thinkTime({ gap, legal, recapture, speed = 1, clockMs }) {
  let ms = legal === 1 ? 350 : recapture ? 700 : 1100 + 2600 * Math.exp(-gap / 45);
  ms *= (0.65 + Math.random() * 0.8) * speed;
  if (Math.random() < 0.07 && legal > 3) ms *= 1.9; // the occasional long think
  return Math.round(Math.max(250, clockMs != null ? Math.min(ms, clockMs / 25) : ms));
}

/**
 * Pick a human move. params: {human: true, elo, traits?, speed?, resigns?}; ctx: {last: {to, captured}, clockMs, ply}.
 * → {mv (chess.js move), thinkMs, resign}
 */
export async function humanMove(engine, fen, params, { last = null, clockMs = null, ply = 0 } = {}) {
  const chess = new Chess(fen);
  const moves = chess.moves({ verbose: true });
  const me = chess.turn();
  const { traits, speed } = params;
  const level = humanLevel(params.elo);
  // Short of time, people see less and slip more.
  const hurry = clockMs != null && clockMs < 20000 ? (clockMs < 8000 ? 2 : 1) : 0;
  const vision = Math.max(1, level.vision - hurry);
  const lapse = Math.min(0.5, level.lapse * (1 + hurry * 0.7));

  const mate1 = moves.find((m) => m.san.endsWith('#'));
  if (moves.length === 1 || mate1) return { mv: mate1 || moves[0], thinkMs: thinkTime({ gap: 200, legal: moves.length, speed, clockMs }), resign: false };

  // seen: uci → value at each depth, from one multi-line search.
  const seen = new Map();
  const depth = Math.min(16, Math.ceil(vision) + 3);
  const res = await engine.analyse(fen, {
    depth, movetime: params.elo >= 2000 ? 1000 : 600, multipv: Math.min(moves.length, params.elo < 1200 ? 16 : 10),
    onInfo: (info) => {
      const row = seen.get(info.pv[0]) || [];
      row[info.depth] = info.score;
      seen.set(info.pv[0], row);
    },
  });
  const best = valueOf(res.lines[0].score, me, 99);
  const resign = !!params.resigns && ply > 40 && best <= -700 && Math.random() < 0.4; // about a queen down

  const recapture = !!last?.captured && moves.some((m) => m.to === last.to && m.captured);
  if (Math.random() < lapse) {
    return { mv: onFeel(fen, moves, { traits, last }), thinkMs: thinkTime({ gap: 60, legal: moves.length, recapture, speed, clockMs }), resign };
  }

  // Careless when it is already decided, sharp when it matters.
  const noise = level.noise * (1 + Math.min(1, Math.abs(best) / 700)) * (1 + hurry * 0.4);
  const swayed = Math.min(1, level.noise / 45); // strong players do not play a move because it looks nice
  const scored = [];
  for (const mv of moves) {
    const row = seen.get(uciOf(mv));
    if (!row) continue;
    // This move got looked at this deeply, and no deeper.
    const reach = Math.max(1, Math.round(vision + gaussian() * Math.min(2, 0.35 * vision)));
    let score = null;
    for (let d = Math.min(reach, row.length - 1); d >= 0 && !score; d--) score = row[d];
    score ||= row.find(Boolean);
    scored.push({ mv, value: valueOf(score, me, level.mate) + gaussian() * noise + appeal(fen, mv, { traits, last }) * Math.max(0.25, swayed) });
  }
  scored.sort((a, b) => b.value - a.value);
  const gap = scored.length > 1 ? scored[0].value - scored[1].value : 200;
  return { mv: scored[0].mv, thinkMs: thinkTime({ gap, legal: moves.length, recapture, speed, clockMs }), resign };
}

/** Next move from a personal repertoire ({white: ['e4 e5 f4', …], black: […]}) when the game still follows it. */
export function repertoireMove(repertoire, history) {
  const lines = repertoire?.[history.length % 2 ? 'black' : 'white'] || [];
  const next = lines.map((l) => l.split(' ')).filter((l) => l.length > history.length && history.every((san, i) => l[i] === san)).map((l) => l[history.length]);
  return next.length ? next[Math.floor(Math.random() * next.length)] : null;
}
