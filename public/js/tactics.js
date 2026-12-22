// tactics.js — what is really happening on the board: exchanges, loose pieces, and which tactic a
// line of moves contains. Pure functions over FEN/UCI; explain.js turns the findings into words.
import { Chess } from '/js/vendor/chess.js';

export const PIECE_VALUES = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
const RANKED = { ...PIECE_VALUES, k: 20000 }; // the king outranks everything as a target
const PIECE_NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const DIAGONALS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const STRAIGHTS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const RAYS = { b: DIAGONALS, r: STRAIGHTS, q: [...DIAGONALS, ...STRAIGHTS] };
const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KING = RAYS.q;

export const pieceName = (type) => PIECE_NAMES[type] || type;
export const colorWord = (c) => (c === 'w' ? 'White' : 'Black');
export const opponentOf = (c) => (c === 'w' ? 'b' : 'w');
export const splitUci = (uci) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
export const uciOf = (mv) => mv.from + mv.to + (mv.promotion || '');
export const sideToMove = (fen) => (fen.split(' ')[1] === 'b' ? 'b' : 'w');
export const fileOf = (sq) => sq.charCodeAt(0) - 97;
export const rankOf = (sq) => sq.charCodeAt(1) - 48;
export const squareAt = (file, rank) => String.fromCharCode(97 + file) + rank;

export function withTurn(fen, color) {
  const parts = fen.split(' ');
  if (parts[1] !== color) parts[3] = '-'; // an en-passant square is only valid for the original side to move
  parts[1] = color;
  return parts.join(' ');
}

export function tryMove(chess, uci) {
  try {
    return chess.move(splitUci(uci));
  } catch {
    return null;
  }
}

// --- grid: 64 cells, index = file + 8 * (rank - 1) ---------------------------

const idx = (sq) => fileOf(sq) + 8 * (rankOf(sq) - 1);
const sqOf = (i) => squareAt(i & 7, (i >> 3) + 1);
const onBoard = (f, r) => f >= 0 && f < 8 && r >= 0 && r < 8;

export function gridOf(fen) {
  const g = new Array(64).fill(null);
  let f = 0;
  let r = 7;
  for (const ch of fen.split(' ', 1)[0]) {
    if (ch === '/') { r--; f = 0; } else if (ch <= '8') f += ch.charCodeAt(0) - 48;
    else {
      const type = ch.toLowerCase();
      g[f + 8 * r] = { type, color: ch === type ? 'b' : 'w' };
      f++;
    }
  }
  return g;
}

export const at = (g, sq) => g[idx(sq)];

/** Every piece as {square, type, color}; optionally one colour only. */
export function pieces(g, color) {
  const out = [];
  for (let i = 0; i < 64; i++) if (g[i] && (!color || g[i].color === color)) out.push({ square: sqOf(i), type: g[i].type, color: g[i].color });
  return out;
}

export function kingSquare(g, color) {
  for (let i = 0; i < 64; i++) if (g[i]?.type === 'k' && g[i].color === color) return sqOf(i);
  return null;
}

/** Squares of `color` pieces attacking `sq` (geometry only; pins are ignored). */
export function attackers(g, sq, color) {
  const f = fileOf(sq);
  const r = rankOf(sq) - 1;
  const out = [];
  const pr = r + (color === 'w' ? -1 : 1);
  for (const pf of [f - 1, f + 1]) {
    if (!onBoard(pf, pr)) continue;
    const c = g[pf + 8 * pr];
    if (c && c.color === color && c.type === 'p') out.push(squareAt(pf, pr + 1));
  }
  for (const [steps, type] of [[KNIGHT, 'n'], [KING, 'k']]) {
    for (const [df, dr] of steps) {
      if (!onBoard(f + df, r + dr)) continue;
      const c = g[f + df + 8 * (r + dr)];
      if (c && c.color === color && c.type === type) out.push(squareAt(f + df, r + dr + 1));
    }
  }
  for (const [dirs, type] of [[DIAGONALS, 'b'], [STRAIGHTS, 'r']]) {
    for (const [df, dr] of dirs) {
      let x = f + df;
      let y = r + dr;
      while (onBoard(x, y)) {
        const c = g[x + 8 * y];
        if (c) {
          if (c.color === color && (c.type === type || c.type === 'q')) out.push(squareAt(x, y + 1));
          break;
        }
        x += df;
        y += dr;
      }
    }
  }
  return out;
}

/** Squares a piece controls: empty or occupied by either side. */
export function controls(g, sq) {
  const p = at(g, sq);
  if (!p) return [];
  const f = fileOf(sq);
  const r = rankOf(sq) - 1;
  const out = [];
  if (p.type === 'p') {
    const y = r + (p.color === 'w' ? 1 : -1);
    for (const x of [f - 1, f + 1]) if (onBoard(x, y)) out.push(squareAt(x, y + 1));
  } else if (p.type === 'n' || p.type === 'k') {
    for (const [df, dr] of p.type === 'n' ? KNIGHT : KING) if (onBoard(f + df, r + dr)) out.push(squareAt(f + df, r + dr + 1));
  } else {
    for (const [df, dr] of RAYS[p.type]) {
      let x = f + df;
      let y = r + dr;
      while (onBoard(x, y)) {
        out.push(squareAt(x, y + 1));
        if (g[x + 8 * y]) break;
        x += df;
        y += dr;
      }
    }
  }
  return out;
}

/** Squares strictly between two aligned squares ([] when not aligned). */
export function between(a, b) {
  const df = fileOf(b) - fileOf(a);
  const dr = rankOf(b) - rankOf(a);
  if ((df && dr && Math.abs(df) !== Math.abs(dr)) || (!df && !dr)) return [];
  const n = Math.max(Math.abs(df), Math.abs(dr));
  const out = [];
  for (let i = 1; i < n; i++) out.push(squareAt(fileOf(a) + Math.sign(df) * i, rankOf(a) + Math.sign(dr) * i));
  return out;
}

function shifted(g, from, to) {
  const n = g.slice();
  n[idx(to)] = n[idx(from)];
  n[idx(from)] = null;
  return n;
}

// Would `color`'s king be attacked after from→to? (covers pins, unanswered checks and king captures)
function leavesKingHanging(g, from, to, color) {
  const n = shifted(g, from, to);
  const k = kingSquare(n, color);
  return !!k && attackers(n, k, opponentOf(color)).length > 0;
}

function cheapestCapturer(g, sq, color) {
  const list = attackers(g, sq, color).sort((a, b) => RANKED[at(g, a).type] - RANKED[at(g, b).type]);
  return list.find((from) => !leavesKingHanging(g, from, sq, color)) || null;
}

function exchange(g, sq, side) {
  const target = at(g, sq);
  if (!target) return 0;
  const from = cheapestCapturer(g, sq, side);
  if (!from) return 0;
  return Math.max(0, PIECE_VALUES[target.type] - exchange(shifted(g, from, sq), sq, opponentOf(side)));
}

/** Static exchange evaluation for the side to move capturing on `square`, in centipawns (0 = nothing to gain). */
export function see(fen, square) {
  return exchange(gridOf(fen), square, sideToMove(fen));
}

function loose(g, color) {
  const opp = opponentOf(color);
  const out = [];
  for (const p of pieces(g, color)) {
    if (p.type === 'k') continue;
    const value = exchange(g, p.square, opp);
    if (value > 0) out.push({ square: p.square, piece: p.type, value });
  }
  return out.sort((a, b) => b.value - a.value);
}

/** Pieces of `color` the opponent could win by capturing right now. */
export function hanging(fen, color) {
  return loose(gridOf(fen), color);
}

export function materialBalance(g, color) {
  let sum = 0;
  for (const c of g) if (c) sum += c.color === color ? PIECE_VALUES[c.type] : -PIECE_VALUES[c.type];
  return sum;
}

function isDefended(g, sq) {
  const { color } = at(g, sq);
  if (attackers(g, sq, color).length) return true;
  // a defender standing behind the attacking line piece still recaptures
  return attackers(g, sq, opponentOf(color)).some((a) => {
    if (!RAYS[at(g, a).type]) return false;
    const n = g.slice();
    n[idx(a)] = null;
    return attackers(n, sq, color).length > 0;
  });
}

function inBadSpot(g, sq) {
  const p = at(g, sq);
  const hitters = attackers(g, sq, opponentOf(p.color));
  return hitters.length > 0 && (!isDefended(g, sq) || hitters.some((a) => RANKED[at(g, a).type] < RANKED[p.type]));
}

// Attacked, and every legal move still loses it.
function isTrapped(g, sq) {
  const p = at(g, sq);
  if (!p || p.type === 'p' || p.type === 'k' || !inBadSpot(g, sq) || absolutePin(g, sq)) return false;
  const king = kingSquare(g, p.color);
  if (king && attackers(g, king, opponentOf(p.color)).length) return false;
  for (const to of controls(g, sq)) {
    const c = at(g, to);
    if (c?.color === p.color || leavesKingHanging(g, sq, to, p.color)) continue;
    if (c && PIECE_VALUES[c.type] >= PIECE_VALUES[p.type]) return false;
    if (!inBadSpot(shifted(g, sq, to), to)) return false;
  }
  return true;
}

/** Line through `sq` that pins it to its own king: {pinner, king, line} or null. */
export function absolutePin(g, sq) {
  const p = at(g, sq);
  const king = p && kingSquare(g, p.color);
  if (!king || king === sq) return null;
  const n = g.slice();
  n[idx(sq)] = null;
  for (const a of attackers(n, king, opponentOf(p.color))) {
    const line = between(a, king);
    if (line.includes(sq)) return { pinner: a, king, line: [a, ...line] };
  }
  return null;
}

// First two enemy pieces on each ray from a line piece: the raw material of pins and skewers.
function lineups(g, sq) {
  const p = at(g, sq);
  const out = [];
  for (const [df, dr] of RAYS[p?.type] || []) {
    const hits = [];
    let x = fileOf(sq) + df;
    let y = rankOf(sq) - 1 + dr;
    while (onBoard(x, y) && hits.length < 2) {
      const c = g[x + 8 * y];
      if (c) {
        if (c.color === p.color) break;
        hits.push({ square: squareAt(x, y + 1), piece: c.type });
      }
      x += df;
      y += dr;
    }
    if (hits.length === 2) out.push({ front: hits[0], back: hits[1] });
  }
  return out;
}

/** Enemy pieces that the piece on `sq` attacks and that it is worth attacking (bigger, or free to take). */
export function realTargets(g, sq) {
  const p = at(g, sq);
  if (!p) return [];
  return controls(g, sq)
    .filter((t) => { const c = at(g, t); return c && c.color !== p.color && c.type !== 'p'; })
    .map((t) => ({ square: t, piece: at(g, t).type }))
    .filter((t) => RANKED[t.piece] > RANKED[p.type]
      || (!isDefended(g, t.square) && !attackers(g, sq, at(g, t.square).color).includes(t.square)))
    .sort((a, b) => RANKED[b.piece] - RANKED[a.piece]);
}

// --- reading a line ------------------------------------------------------------

const MAX_PLIES = 10;

function replay(fen, pv) {
  const chess = new Chess(fen);
  const steps = [];
  let before = gridOf(fen);
  for (const uci of pv || []) {
    if (steps.length >= MAX_PLIES) break;
    const mv = tryMove(chess, uci);
    if (!mv) break;
    const after = gridOf(mv.after);
    steps.push({
      san: mv.san, from: mv.from, to: mv.to, piece: mv.piece, captured: mv.captured || null, promotion: mv.promotion || null,
      color: mv.color, castle: mv.isKingsideCastle() || mv.isQueensideCastle(), enPassant: mv.isEnPassant(),
      check: /[+#]$/.test(mv.san), mate: mv.san.endsWith('#'), before, after, fenAfter: mv.after,
    });
    before = after;
  }
  return steps;
}

function kingBoxed(g, king, color) {
  const opp = opponentOf(color);
  const near = KING.map(([df, dr]) => [fileOf(king) + df, rankOf(king) - 1 + dr]).filter(([f, r]) => onBoard(f, r)).map(([f, r]) => squareAt(f, r + 1));
  return { near, own: near.filter((s) => at(g, s)?.color === color), hit: near.filter((s) => attackers(g, s, opp).length) };
}

function matePattern(s) {
  const loser = opponentOf(s.color);
  const king = kingSquare(s.after, loser);
  const checkers = attackers(s.after, king, s.color);
  const { near, own } = kingBoxed(s.after, king, loser);
  const base = { king, by: s.piece, square: s.to };
  if (checkers.length === 1 && at(s.after, checkers[0]).type === 'n' && own.length === near.length) return { ...base, tag: 'smotheredMate' };
  const back = loser === 'w' ? 1 : 8;
  const front = near.filter((q) => rankOf(q) === (loser === 'w' ? 2 : 7));
  if (rankOf(king) === back && checkers.length && checkers.every((c) => rankOf(c) === back && 'rq'.includes(at(s.after, c).type))
    && front.every((q) => own.includes(q) && !attackers(s.after, q, s.color).length)) return { ...base, tag: 'backRankMate' };
  const helper = near.includes(s.to) ? attackers(s.after, s.to, s.color)[0] : null;
  return { ...base, tag: 'mateThreat', helper: helper ? { square: helper, piece: at(s.after, helper).type } : null };
}

const WEIGHT = {
  hangingPiece: 90, doubleCheck: 92, discoveredAttack: 84, fork: 83, skewer: 82, trappedPiece: 80, deflection: 79, attraction: 79,
  capturingDefender: 77, interference: 76, intermezzo: 81, clearance: 68, pin: 70, xRayAttack: 62, promotion: 72, enPassant: 50, advancedPawn: 45,
};

/**
 * Read a line of moves for the side to move in `fen`. `prev` (optional) is the move that led to `fen`,
 * {to, captured}: it is what makes a recapture, or a move played instead of one, recognisable.
 * → { steps, delta (net centipawns won by that side once captures settle), mate (moves to mate | null),
 *     mateBy (pattern), findings: [{tag, ply, san, proven, …squares}] best explanation first, won: [captures] }
 * A finding is `proven` when the line itself cashes it in; unproven ones are only geometry on the board.
 */
export function readLine(fen, pv, prev = null) {
  const steps = replay(fen, pv);
  const me = sideToMove(fen);
  const opp = opponentOf(me);
  const found = [];
  const add = (tag, ply, data = {}, proven = true) => {
    const known = found.findIndex((f) => f.tag === tag && f.ply === ply);
    if (known >= 0 && (found[known].proven || !proven)) return;
    const finding = { tag, ply, san: steps[ply].san, from: steps[ply].from, to: steps[ply].to, piece: steps[ply].piece, proven, ...data };
    if (known >= 0) found[known] = finding; // the line has now cashed in what was only geometry before
    else found.push(finding);
  };

  for (let i = 0; i < steps.length; i += 2) {
    const s = steps[i];
    const reply = steps[i + 1];
    const next = steps[i + 2];
    const prevOpp = steps[i - 1];
    const prevMe = steps[i - 2];
    const theirKing = kingSquare(s.after, opp);

    if (s.promotion) add('promotion', i, { promotion: s.promotion, square: s.to });
    if (s.enPassant) add('enPassant', i);
    if (s.piece === 'p' && !s.promotion && (me === 'w' ? rankOf(s.to) >= 6 : rankOf(s.to) <= 3)) add('advancedPawn', i, { square: s.to });

    if (s.check && theirKing) {
      const checkers = attackers(s.after, theirKing, me);
      if (checkers.length >= 2) add('doubleCheck', i, { king: theirKing });
      else if (checkers.length && checkers[0] !== s.to && !s.castle) {
        add('discoveredAttack', i, { check: true, slider: { square: checkers[0], piece: at(s.after, checkers[0]).type }, target: { square: theirKing, piece: 'k' } });
      }
    }

    // Fork: one piece hits two things worth hitting, and it cannot simply be taken.
    if (s.piece !== 'k' && !s.mate && !inBadSpot(s.after, s.to)) {
      const targets = realTargets(s.after, s.to);
      if (targets.length >= 2) {
        const cashed = !!next && next.from === s.to && targets.some((t) => t.square === next.to || t.square === reply?.from);
        const hit = cashed ? targets.find((t) => t.square === next.to || t.square === reply.from) : null;
        const pair = hit ? [hit, ...targets.filter((t) => t !== hit)].slice(0, 2).sort((a, b) => RANKED[b.piece] - RANKED[a.piece]) : targets.slice(0, 2);
        add('fork', i, { targets: pair }, cashed);
      }
    }

    // Free piece on the first move.
    const evens = i === 0 && prev?.captured && prev.to === s.to && PIECE_VALUES[prev.captured] >= PIECE_VALUES[s.captured] - 20; // only taking back
    if (i === 0 && s.captured && s.captured !== 'p' && !evens && !isDefended(s.before, s.to)) add('hangingPiece', i, { target: { square: s.to, piece: s.captured } });

    // Pins: created by this move, or already there and the reason a defender cannot act.
    for (const p of pieces(s.after, opp)) {
      if (p.type === 'k') continue;
      const pin = absolutePin(s.after, p.square);
      if (!pin) continue;
      const created = pin.pinner === s.to || !absolutePin(s.before, p.square);
      const victim = { square: p.square, piece: p.type };
      const front = { pinned: victim, to: { square: pin.king, piece: 'k' }, pinner: pin.pinner, created };
      const frozen = controls(s.after, p.square).find((t) => {
        const c = at(s.after, t);
        return c?.color === me && !pin.line.includes(t) && (RANKED[c.type] > RANKED[p.type] || !isDefended(s.after, t));
      });
      const stuck = attackers(s.after, p.square, me).some((a) => pin.line.includes(a)
        && (RANKED[p.type] > RANKED[at(s.after, a).type] || (!isDefended(s.after, p.square) && p.type !== 'p')));
      if (frozen) add('pin', i, { ...front, cannotTake: { square: frozen, piece: at(s.after, frozen).type } });
      else if (stuck) add('pin', i, front);
      else if (created && p.type !== 'p') add('pin', i, front, false);
    }

    for (const l of lineups(s.after, s.to)) {
      if (RANKED[l.front.piece] > RANKED[l.back.piece] && l.back.piece !== 'p' && !inBadSpot(s.after, s.to)
        && (l.front.piece === 'k' || RANKED[l.front.piece] > RANKED[s.piece])) add('skewer', i, l, false);
      else if (l.back.piece === 'q' && l.front.piece !== 'p' && RANKED[s.piece] < RANKED.q && !inBadSpot(s.after, s.to)) {
        add('pin', i, { pinned: l.front, to: l.back, pinner: s.to, created: true }, false);
      }
    }

    // A move that leaves something with no way out.
    if (!s.check) {
      const gone = pieces(s.after, opp).find((p) => PIECE_VALUES[p.type] >= 300 && isTrapped(s.after, p.square) && !isTrapped(s.before, p.square));
      if (gone) add('trappedPiece', i, { target: { square: gone.square, piece: gone.type } }, !!next && next.captured === gone.type);
    }

    if (!prevMe) continue;
    // From here on: patterns recognised by how the previous move pays off now.
    const j = i - 2;
    const target = s.captured && !s.enPassant ? { square: s.to, piece: s.captured } : null; // en passant lands on an empty square
    const path = between(s.from, s.to);

    if (target && s.to !== prevOpp.to && s.to !== prevMe.to && s.from !== prevMe.to && path.includes(prevMe.from) && !prevMe.castle) {
      add('discoveredAttack', j, { slider: { square: s.from, piece: s.piece }, target });
    }
    if (target && RAYS[s.piece] && !s.mate && prevOpp.to !== s.to && path.includes(prevOpp.from)
      && RANKED[prevOpp.piece] > RANKED[target.piece] && inBadSpot(prevOpp.after, s.to)) {
      add('skewer', j, { front: { square: prevOpp.from, piece: prevOpp.piece }, back: target });
    }
    if (target && target.piece !== 'p') {
      const home = prevOpp.to === s.to ? prevOpp.from : s.to;
      if (isTrapped(prevOpp.before, home)) add('trappedPiece', j, { target: { square: home, piece: target.piece } });
    }
    const prevTook = prevMe.captured ? PIECE_VALUES[prevMe.captured] : 0;
    // Deflection: the piece that answered our last move was guarding this square.
    if ((target ? RANKED[target.piece] <= RANKED[s.piece] : s.promotion || (s.mate && prevOpp.to === prevMe.to))
      && prevTook < PIECE_VALUES[prevMe.piece] + (prevMe.piece === 'k' ? 1 : 0)
      && s.to !== prevOpp.to && s.to !== prevMe.to && (prevOpp.to === prevMe.to || prevMe.check)
      && controls(prevOpp.before, prevOpp.from).includes(s.to) && !controls(prevOpp.after, prevOpp.to).includes(s.to)) {
      add('deflection', j, { guard: { square: prevOpp.from, piece: prevOpp.piece }, duty: s.to, target });
    }
    // Attraction: they had to take, and now the bigger piece stands where we can hit it.
    if (prevOpp.to === prevMe.to && 'kqr'.includes(prevOpp.piece) && attackers(s.after, prevOpp.to, me).includes(s.to)
      && (prevOpp.piece === 'k' || next?.to === prevOpp.to)) {
      add('attraction', j, { lured: { square: prevOpp.to, piece: prevOpp.piece } });
    }
    // Removing the guard.
    if (prevMe.captured && !prevMe.check && prevMe.to !== s.from && prevOpp.to !== s.to && s.to !== prevMe.to
      && (s.mate || (target && s.piece !== 'k' && !isDefended(prevOpp.after, s.to)))
      && attackers(prevMe.before, s.to, opp).includes(prevMe.to)) {
      add('capturingDefender', j, { guard: { square: prevMe.to, piece: prevMe.captured }, duty: s.to, target });
    }
    // In-between move: we could have recaptured at once, but inserted something first.
    const taken = steps[i - 3] || prev;
    if (target && taken?.captured && taken.to === s.to && (prevMe.check || prevMe.captured) && prevMe.to !== s.to && prevOpp.to !== s.to
      && attackers(prevMe.before, s.to, me).includes(s.from) && !attackers(prevMe.after, s.to, opp).includes(prevOpp.from)) {
      add('intermezzo', j, { duty: s.to });
    }
    // Interference: a piece landed on the line between a guard and what it guarded.
    if (target && s.to !== prevOpp.to && s.to !== prevMe.to && !isDefended(prevOpp.after, s.to)) {
      for (const [blockSq, g] of [[prevMe.to, prevMe.before], [prevOpp.to, prevMe.after]]) {
        const cut = attackers(g, s.to, opp).find((d) => RAYS[at(g, d).type] && between(d, s.to).includes(blockSq));
        if (cut) { add('interference', j, { guard: { square: cut, piece: at(g, cut).type }, duty: s.to, target }); break; }
      }
    }
    if (!target && RAYS[s.piece] && !prevMe.promotion && prevMe.to !== s.from && prevMe.to !== s.to && (s.to === prevMe.from || path.includes(prevMe.from))
      && (!prevMe.captured || inBadSpot(prevMe.after, prevMe.to))) {
      add('clearance', j, { opened: prevMe.from, by: { square: s.from, piece: s.piece, to: s.to } });
    }
    if (target && prevOpp.to === s.to && prevMe.to === s.to && prevOpp.piece !== 'k' && path.includes(prevOpp.from)) {
      add('xRayAttack', j, { through: { square: prevOpp.from, piece: prevOpp.piece }, duty: s.to });
    }
  }

  // Score the line where the captures settle; if it stops on a capture, allow for the recapture.
  const start = materialBalance(gridOf(fen), me);
  let end = steps.length;
  for (let i = 5; i < steps.length; i++) {
    if (!steps[i].captured && !steps[i].check && !steps[i + 1]?.captured) { end = i + 1; break; }
  }
  const last = steps[end - 1];
  let delta = last ? materialBalance(last.after, me) - start : 0;
  if (last?.captured && !last.mate) delta += (last.color === me ? -1 : 1) * exchange(last.after, last.to, opponentOf(last.color));
  const final = steps.at(-1);
  const mate = final?.mate && final.color === me ? Math.ceil(steps.length / 2) : null;

  // An unproven pattern can still be the reason, but a pattern the line cashes in explains more.
  const rank = (f) => WEIGHT[f.tag] - f.ply * 3 - (f.proven ? 0 : 25);
  found.sort((a, b) => rank(b) - rank(a));
  return {
    steps, delta, mate, mateBy: mate ? matePattern(final) : null, findings: found,
    won: steps.slice(0, end).filter((s) => s.captured && s.color === me).map((s) => ({ piece: s.captured, square: s.to })),
    lost: steps.slice(0, end).filter((s) => s.captured && s.color === opp).map((s) => ({ piece: s.captured, square: s.to })),
  };
}

/** Lichess-style theme keys present in the line for the side that starts it. */
export function motifs(fen, pv) {
  if (!pv?.length) return [];
  const line = readLine(fen, pv);
  const tags = new Set(line.findings.map((f) => f.tag));
  if (line.mate) {
    tags.add('mateThreat');
    tags.add(line.mateBy.tag);
  }
  const last = line.steps.at(-1);
  if (last && !last.mate) {
    const mover = sideToMove(fen);
    const left = loose(last.after, opponentOf(mover)).filter((x) => x.value >= 200);
    if (last.color === mover && left.length) tags.add('hangingPiece');
  }
  return [...tags];
}

/**
 * The strongest thing `fen`'s side to move could do at once: mate, a winning capture or a fork.
 * → {uci, san, value, mate} or null. Static and cheap; an engine line is better when one is available.
 */
export function bestShot(fen) {
  const chess = new Chess(fen);
  const me = chess.turn();
  const g = gridOf(fen);
  let best = null;
  for (const m of chess.moves({ verbose: true })) {
    if (m.san.endsWith('#')) return { uci: uciOf(m), san: m.san, value: 10000, mate: true };
    const after = gridOf(m.after);
    let value = 0;
    if (m.captured) value = Math.max(0, PIECE_VALUES[m.captured] - exchange(after, m.to, opponentOf(me)));
    else if (m.promotion) value = attackers(after, m.to, opponentOf(me)).length ? 0 : 800;
    if (m.piece !== 'k' && !inBadSpot(after, m.to)) {
      const t = realTargets(after, m.to);
      // They can save only one target; a fork without check gives them a move, so count the smaller one.
      if (t.length >= 2) value += Math.max(0, PIECE_VALUES[t[1].piece] - (isDefended(after, t[1].square) ? PIECE_VALUES[m.piece] : 0));
    }
    if (value > (best?.value || 0)) best = { uci: uciOf(m), san: m.san, value, mate: false };
  }
  return best && best.value >= 80 && at(g, best.uci.slice(0, 2)) ? best : null;
}
