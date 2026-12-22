// strategy.js — the quiet half of chess: what a non-tactical move does for a position, what it
// damages, and what plan a position calls for. Pure functions; explain.js supplies the voice.
import {
  PIECE_VALUES, at, attackers, between, bestShot, colorWord, controls, fileOf, gridOf, hanging, kingSquare,
  materialBalance, opponentOf, pieceName, pieces, rankOf, realTargets, squareAt, withTurn,
} from '/js/tactics.js';

const HOME = { w: { n: ['b1', 'g1'], b: ['c1', 'f1'] }, b: { n: ['b8', 'g8'], b: ['c8', 'f8'] } };
const rel = (sq, color) => (color === 'w' ? rankOf(sq) : 9 - rankOf(sq));
const step = (color) => (color === 'w' ? 1 : -1);
const fileName = (f) => String.fromCharCode(97 + f);
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

export const isHomeMinor = (sq, type, color) => !!HOME[color][type]?.includes(sq);

export function isEndgame(g) {
  const weight = { w: 0, b: 0 };
  let queens = 0;
  for (const p of pieces(g)) {
    if (p.type === 'q') queens++;
    weight[p.color] += { n: 3, b: 3, r: 5, q: 9 }[p.type] || 0;
  }
  return (!queens && weight.w <= 13 && weight.b <= 13) || weight.w + weight.b <= 12;
}

const pawnsOf = (g, color) => pieces(g, color).filter((p) => p.type === 'p').map((p) => p.square);

export function pawnStructure(g, color) {
  const own = pawnsOf(g, color);
  const theirs = pawnsOf(g, opponentOf(color));
  const near = (sq, set) => set.filter((o) => Math.abs(fileOf(o) - fileOf(sq)) === 1);
  const ahead = (sq, o) => rel(o, color) > rel(sq, color);
  const isolated = own.filter((sq) => !near(sq, own).length);
  const doubled = [...new Set(own.map(fileOf))].filter((f) => own.filter((sq) => fileOf(sq) === f).length > 1);
  const passed = own.filter((sq) => !theirs.some((o) => Math.abs(fileOf(o) - fileOf(sq)) <= 1 && ahead(sq, o))
    && !own.some((o) => fileOf(o) === fileOf(sq) && ahead(sq, o)));
  const backward = own.filter((sq) => {
    if (rel(sq, color) > 4 || isolated.includes(sq) || near(sq, own).some((o) => !ahead(sq, o))) return false;
    const stop = squareAt(fileOf(sq), rankOf(sq) + step(color));
    return attackers(g, stop, opponentOf(color)).some((a) => at(g, a).type === 'p');
  });
  return { isolated, doubled, passed, backward };
}

const pawnless = (g, f, color) => !pawnsOf(g, color).some((sq) => fileOf(sq) === f);
export const openFile = (g, f) => pawnless(g, f, 'w') && pawnless(g, f, 'b');

/** A square in enemy territory that our pawn guards and no enemy pawn can ever attack. */
function isOutpost(g, sq, color) {
  const r = rel(sq, color);
  if (r < 4 || r > 6) return false;
  if (!attackers(g, sq, color).some((a) => at(g, a).type === 'p')) return false;
  return !pawnsOf(g, opponentOf(color)).some((o) => Math.abs(fileOf(o) - fileOf(sq)) === 1 && rel(o, color) > r);
}

// Squares the piece can really use: not blocked by its own side, not simply lost to a pawn.
function scope(g, sq) {
  const p = at(g, sq);
  return controls(g, sq).filter((t) => at(g, t)?.color !== p.color
    && !attackers(g, t, opponentOf(p.color)).some((a) => at(g, a).type === 'p')).length;
}

function kingZone(g, color) {
  const k = kingSquare(g, color);
  return k ? [k, ...controls(g, k)] : [];
}

const castledSide = (g, color) => {
  const k = kingSquare(g, color);
  if (!k || rel(k, color) > 2) return null;
  return fileOf(k) >= 6 ? 'king' : fileOf(k) <= 2 ? 'queen' : null;
};

function needsLuft(g, color) {
  const k = kingSquare(g, color);
  if (!k || rel(k, color) !== 1 || !castledSide(g, color)) return false;
  return controls(g, k).filter((s) => rel(s, color) === 2).every((s) => at(g, s)?.color === color);
}

// Line pieces of `color` whose ray runs towards `sq` with at most one piece in between.
function xrays(g, sq, color) {
  return pieces(g, color).filter((p) => 'brq'.includes(p.type)).filter((p) => {
    const aligned = fileOf(p.square) === fileOf(sq) || rankOf(p.square) === rankOf(sq) ? 'rq' : 'bq';
    if (!aligned.includes(p.type)) return false;
    const path = between(p.square, sq);
    const adjacent = Math.max(Math.abs(fileOf(p.square) - fileOf(sq)), Math.abs(rankOf(p.square) - rankOf(sq))) === 1;
    return (path.length || adjacent) && path.filter((s) => at(g, s)).length <= 1;
  });
}

/**
 * What a quiet move achieves. `mv` is a chess.js move from `fen`; `pv` starts with that move.
 * → {tag, text} where text completes "Nd5 ___", or null.
 */
export function quietPurpose(fen, mv, pv = [], prev = null) {
  const me = mv.color;
  const opp = opponentOf(me);
  const before = gridOf(fen);
  const after = gridOf(mv.after);
  const { from, to, piece } = mv;
  const f = fileOf(to);
  const end = isEndgame(after);
  const out = (tag, text) => ({ tag, text });

  // Trades: what is left on the board afterwards?
  if (mv.captured && mv.captured !== 'p') {
    const balance = materialBalance(before, me);
    const back = pv[1]?.slice(2, 4) === to ? pv[1].slice(0, 2) : null;
    const names = mv.captured === piece ? `${pieceName(piece)}s` : `your ${pieceName(piece)} for their ${pieceName(mv.captured)}`;
    let why = '';
    if (back && PIECE_VALUES[piece] - PIECE_VALUES[mv.captured] >= 150) return out('sacrifice', `sacrifices your ${pieceName(piece)} for the ${pieceName(mv.captured)}`);
    if (back && at(after, back)?.type === 'p' && pawnsOf(after, opp).some((s) => s !== back && fileOf(s) === f)) why = ` and leaves them with doubled ${fileName(f)}-pawns`;
    else if (balance >= 200) why = ', and every trade helps when you are ahead';
    else if (piece === 'n' && mv.captured === 'b' && pieces(after, me).filter((p) => p.type === 'b').length === 2) why = ' and keeps the bishop pair';
    else if (kingZone(after, me).includes(to)) why = ' and takes a piece away from your king';
    if (prev?.captured && prev.to === to) return out('recapture', `takes back on ${to}${why.replace(', and every trade helps when you are ahead', '')}`);
    if (!back) return out('trade', `takes the ${pieceName(mv.captured)} on ${to}${why.startsWith(',') ? '' : why}`);
    return out('trade', `trades ${names}${why}`);
  }

  // Prophylaxis: their best idea worked before this move and does not any more.
  const idea = attackers(before, kingSquare(before, me), opp).length ? null : bestShot(withTurn(fen, opp));
  if (idea && idea.value >= 200) {
    const left = attackers(after, kingSquare(after, opp), me).length ? null : bestShot(mv.after);
    if (!left || left.value < idea.value - 150) {
      const hit = at(before, idea.uci.slice(2, 4));
      return out('stop', idea.mate ? `stops ${idea.san.replace('#', '')}, which was threatening mate`
        : hit ? `deals with the threat to your ${pieceName(hit.type)} on ${idea.uci.slice(2, 4)}` : `stops ${idea.san}, which was going to hit two pieces at once`);
    }
  }

  // Chasing a piece that has to move.
  const kicked = realTargets(after, to).find((t) => t.piece !== 'k' && PIECE_VALUES[t.piece] > PIECE_VALUES[piece]);
  if (kicked && !attackers(after, to, opp).length) return out('chase', `hits the ${pieceName(kicked.piece)} on ${kicked.square}, so it has to move`);

  if (piece === 'n' || piece === 'b') {
    if (isOutpost(after, to, me)) return out('outpost', `plants your ${pieceName(piece)} on ${to}, where no pawn can ever chase it away`);
  }

  if (piece === 'r') {
    const other = pieces(after, me).find((p) => p.type === 'r' && p.square !== to);
    if (rel(to, me) === 7) return out('rookfile', 'puts your rook on the seventh rank, where it attacks pawns from the side');
    if (other && fileOf(other.square) === f && between(to, other.square).every((s) => !at(after, s)) && pawnless(after, f, me)) return out('rookfile', `doubles your rooks on the ${fileName(f)}-file`);
    const passer = pawnStructure(after, me).passed.find((p) => fileOf(p) === f && rel(p, me) > rel(to, me));
    if (passer) return out('rookfile', `gets your rook behind the passed pawn on ${passer}, where it pushes it all the way`);
    if (fileOf(from) !== f) {
      if (openFile(after, f)) return out('rookfile', `puts your rook on the open ${fileName(f)}-file`);
      if (pawnless(after, f, me)) {
        const prey = pawnsOf(after, opp).find((s) => fileOf(s) === f);
        return out('rookfile', `puts your rook on the half-open ${fileName(f)}-file${prey ? `, aiming at the pawn on ${prey}` : ''}`);
      }
      const big = pieces(after, opp).find((p) => (p.type === 'q' || p.type === 'k') && fileOf(p.square) === f);
      if (big) return out('rookfile', `lines your rook up with their ${pieceName(big.type)} on the ${fileName(f)}-file`);
    }
  }

  if (piece === 'p') {
    const passers = pawnStructure(after, me).passed;
    if (passers.includes(to) && rel(to, me) >= 5) return out('passer', `pushes your passed pawn to ${to}, ${8 - rel(to, me)} ${rel(to, me) === 7 ? 'step' : 'steps'} from queening`);
    if (mv.captured) {
      const fresh = pawnStructure(before, me).passed.length < passers.length ? passers.find((p) => !pawnStructure(before, me).passed.includes(p)) : null;
      if (fresh) return out('passer', `gives you a passed pawn on ${fresh}`);
      return out('trade', f >= 2 && f <= 5 && (fileOf(from) < 2 || fileOf(from) > 5) ? 'captures toward the centre' : `takes on ${to} and opens the ${fileName(fileOf(from))}-file`);
    }
    const breaks = controls(after, to).filter((s) => at(after, s)?.type === 'p' && at(after, s).color === opp);
    if (breaks.length && rel(to, me) >= 4) return out('break', `challenges the pawn on ${breaks[0]} and starts opening the position`);
    if (needsLuft(before, me) && !needsLuft(after, me)) return out('luft', 'gives your king an escape square, so back-rank mates are off the table');
    const push = squareAt(3, me === 'w' ? 4 : 5);
    if (f === 2 && rel(to, me) === 3 && !at(after, push) && pawnsOf(after, me).some((s) => fileOf(s) === 3 && rel(s, me) <= 3)) return out('centre', `gets ready to push your pawn to ${push}`);
    const freed = pieces(before, me).filter((p) => 'brq'.includes(p.type))
      .map((p) => ({ ...p, gain: scope(after, p.square) - scope(before, p.square) })).sort((a, b) => b.gain - a.gain)[0];
    if (freed?.gain >= 3) return out('opens', `opens a path for your ${pieceName(freed.type)} on ${freed.square}`);
    const guard = controls(after, to);
    const barred = pieces(after, opp).find((p) => (p.type === 'n' || p.type === 'b') && controls(after, p.square).some((s) => guard.includes(s) && rel(s, me) >= 4 && rel(s, me) <= 5 && !at(after, s)));
    if (barred && [0, 1, 6, 7].includes(f)) {
      const sq = controls(after, barred.square).find((s) => guard.includes(s) && !at(after, s));
      return out('restrain', `takes ${sq} away from their ${pieceName(barred.type)}`);
    }
    if (rel(to, me) >= 5 && f >= 1 && f <= 6) return out('space', `gains space and takes ${list(guard)} away from their pieces`);
    const bishop = pieces(after, me).find((p) => p.type === 'b' && isHomeMinor(p.square, 'b', me) && controls(after, p.square).includes(from));
    if (bishop && (f === 1 || f === 6)) return out('develop', `makes room for your bishop on ${from}`);
    const propped = guard.find((s) => at(after, s)?.color === me && at(after, s).type === 'p' && [3, 4].includes(fileOf(s)));
    if (propped) return out('centre', `gives your pawn on ${propped} solid support`);
  }

  if (piece === 'k') {
    if (end) {
      const goals = [...pawnStructure(after, me).passed, ...pawnStructure(after, opp).passed, ...pawnsOf(after, opp)];
      const dist = (a, b) => Math.max(Math.abs(fileOf(a) - fileOf(b)), Math.abs(rankOf(a) - rankOf(b)));
      const goal = goals.sort((a, b) => dist(from, a) - dist(from, b))[0];
      const theirs = kingSquare(after, opp);
      if (theirs && ((fileOf(theirs) === f && Math.abs(rankOf(theirs) - rankOf(to)) === 2) || (rankOf(theirs) === rankOf(to) && Math.abs(fileOf(theirs) - f) === 2))) return out('king', 'takes the opposition, so their king has to give way');
      if (goal && dist(to, goal) < dist(from, goal)) return out('king', `walks your king toward the pawn on ${goal}`);
      const centre = (s) => Math.max(Math.abs(fileOf(s) - 3.5), Math.abs(rankOf(s) - 4.5));
      if (centre(to) < centre(from)) return out('king', 'brings your king toward the action');
    }
    const line = xrays(before, from, opp).find((x) => !xrays(after, to, opp).some((y) => y.square === x.square));
    if (line) return out('kingsafe', `steps off the line of their ${pieceName(line.type)} on ${line.square}`);
    return null;
  }

  // Backing up something that was attacked and short of defenders.
  const propped = controls(after, to).find((s) => {
    const p = at(after, s);
    return p?.color === me && p.type !== 'k' && !attackers(before, s, me).length && attackers(after, s, opp).length;
  });
  if (propped) return out('defend', `protects your ${pieceName(at(after, propped).type)} on ${propped}`);

  const weak = pawnStructure(after, opp);
  const prey = controls(after, to).find((s) => (weak.isolated.includes(s) || weak.backward.includes(s)) && !controls(before, from).includes(s));
  if (prey) return out('target', `puts pressure on the weak pawn on ${prey}, which no other pawn can protect`);

  if (!end) {
    const zone = kingZone(after, opp);
    const aim = (g, s) => controls(g, s).filter((x) => zone.includes(x)).length;
    if (aim(after, to) >= 2 && aim(after, to) > aim(before, from)) return out('attack', `points your ${pieceName(piece)} at their king`);
  }

  if (isHomeMinor(from, piece, me)) return out('develop', `develops your ${pieceName(piece)}`);
  const gain = scope(after, to) - scope(before, from);
  if (gain >= 2) return out('activity', `gives your ${pieceName(piece)} more to do: it now covers ${scope(after, to)} useful squares instead of ${scope(before, from)}`);
  const helped = pieces(after, me).filter((p) => p.square !== to && 'brq'.includes(p.type))
    .map((p) => ({ ...p, gain: scope(after, p.square) - scope(before, p.square) })).sort((a, b) => b.gain - a.gain)[0];
  if (helped?.gain >= 3) return out('opens', `clears the way for your ${pieceName(helped.type)} on ${helped.square}`);
  const central = controls(after, to).filter((s) => ['d4', 'e4', 'd5', 'e5'].includes(s));
  if (central.length && !end) return out('centre', `keeps an eye on ${list(central)} in the centre`);
  return null;
}

/** What a move that loses no material still spoils. → {text, tag} completing "the trouble is that ___", or null. */
export function quietDamage(fen, mv, replyPv = []) {
  const me = mv.color;
  const opp = opponentOf(me);
  const before = gridOf(fen);
  const after = gridOf(mv.after);
  const end = isEndgame(after);
  const { from, to, piece } = mv;
  const castle = mv.isKingsideCastle() || mv.isQueensideCastle();
  const rights = (s) => { const c = s.split(' ')[2]; return me === 'w' ? /[KQ]/.test(c) : /[kq]/.test(c); };
  if (!castle && !end && rights(fen) && !rights(mv.after)) return { tag: 'king', text: 'you can no longer castle, so your king stays in the middle' };
  if (piece === 'k' && !castle && !end) {
    const cover = (g, k) => controls(g, k).filter((s) => at(g, s)?.color === me && at(g, s).type === 'p').length;
    if (rel(to, me) > rel(from, me) || cover(after, to) < cover(before, from)) return { tag: 'king', text: 'it leaves your king with less cover' };
  }

  if (piece === 'p') {
    const k = kingSquare(after, me);
    if (!end && castledSide(after, me) && Math.abs(fileOf(k) - fileOf(from)) <= 1 && rel(from, me) <= 3) return { tag: 'king', text: 'pushing the pawns in front of your king weakens its shelter' };
    const weakNow = pawnStructure(after, me);
    const was = pawnStructure(before, me);
    const isolated = weakNow.isolated.find((s) => !was.isolated.includes(s) && s !== to);
    if (isolated) return { tag: 'structure', text: `it leaves your pawn on ${isolated} isolated, with no pawn to protect it` };
    const backward = weakNow.backward.find((s) => !was.backward.includes(s));
    if (backward) return { tag: 'structure', text: `your pawn on ${backward} falls behind and becomes a target` };
  }
  if (piece === 'q' && !end && Number(fen.split(' ')[5]) <= 8 && !mv.captured) {
    const asleep = pieces(after, me).filter((p) => isHomeMinor(p.square, p.type, me)).length;
    if (asleep >= 3) return { tag: 'tempo', text: 'the queen comes out too early, and they can develop by chasing her' };
  }
  if ((piece === 'n' || piece === 'b') && !end && Number(fen.split(' ')[5]) <= 10 && !isHomeMinor(from, piece, me) && !mv.captured
    && !attackers(before, from, opp).length && pieces(after, me).filter((p) => isHomeMinor(p.square, p.type, me)).length >= 2) {
    return { tag: 'tempo', text: `it moves the same ${pieceName(piece)} again while other pieces are still at home` };
  }
  if (piece === 'b' && mv.captured === 'n' && replyPv[0]?.slice(2, 4) === to && pieces(before, me).filter((p) => p.type === 'b').length === 2) {
    return { tag: 'trade', text: 'it gives up your bishop pair without getting much back' };
  }
  const shut = pieces(after, me).filter((p) => p.square !== to && 'brq'.includes(p.type))
    .map((p) => ({ ...p, loss: scope(before, p.square) - scope(after, p.square) })).sort((a, b) => b.loss - a.loss)[0];
  if (shut?.loss >= 3) return { tag: 'activity', text: `it blocks your own ${pieceName(shut.type)} on ${shut.square}` };
  const loss = scope(before, from) - scope(after, to);
  if (piece !== 'p' && loss >= 3) return { tag: 'activity', text: `your ${pieceName(piece)} was better on ${from}, where it had ${loss} more squares` };
  return null;
}

/**
 * What should `color` be doing here? Ranked, concrete ideas: [{tag, text}] with text as an instruction
 * ("get your king castled"). Uses only the position, so it works before the engine has answered.
 */
export function plans(fen, color) {
  const g = gridOf(fen);
  const opp = opponentOf(color);
  const end = isEndgame(g);
  const ideas = [];
  const add = (score, tag, text) => ideas.push({ score, tag, text });
  const mine = pieces(g, color);
  const minor = (p) => p.type === 'n' || p.type === 'b';
  const balance = materialBalance(g, color);
  const own = pawnStructure(g, color);
  const their = pawnStructure(g, opp);

  const loose = hanging(fen, color).filter((x) => x.value >= 200)[0];
  if (loose) add(100, 'save', `look after your ${pieceName(loose.piece)} on ${loose.square} first, it is loose`);
  const free = hanging(fen, opp).filter((x) => x.value >= 200)[0];
  if (free) add(98, 'win', `go after the ${pieceName(free.piece)} on ${free.square}, it is not properly defended`);

  if (!end) {
    const rights = fen.split(' ')[2];
    const king = kingSquare(g, color);
    if ((color === 'w' ? /[KQ]/ : /[kq]/).test(rights) && [3, 4].includes(fileOf(king))) add(80, 'castle', 'get your king castled before the centre opens');
    const asleep = mine.filter((p) => isHomeMinor(p.square, p.type, color));
    if (asleep.length) add(60 + asleep.length * 5, 'develop', `bring out your ${pieceName(asleep[0].type)} from ${asleep[0].square}`);
    const theirKing = kingSquare(g, opp);
    if (Number(fen.split(' ')[5]) > 8 && [3, 4].includes(fileOf(theirKing)) && rel(theirKing, opp) === 1) add(72, 'attack', `open the centre while their king is still on ${theirKing}`);
    const mySide = castledSide(g, color);
    const theirSide = castledSide(g, opp);
    if (mySide && theirSide && mySide !== theirSide) add(74, 'attack', `throw your ${theirSide}side pawns at their king, because the kings are on opposite sides`);
  }

  if (own.passed.length) {
    const best = own.passed.slice().sort((a, b) => rel(b, color) - rel(a, color))[0];
    if (end || rel(best, color) >= 5) add(66 + rel(best, color) * 2, 'passer', `push the passed pawn on ${best}, with your ${end ? 'king and rook' : 'pieces'} behind it`.replace('king and rook', mine.some((p) => p.type === 'r') ? 'rook' : 'king'));
  }
  const danger = their.passed.slice().sort((a, b) => rel(b, opp) - rel(a, opp))[0];
  if (danger && rel(danger, opp) >= 4) {
    const stop = squareAt(fileOf(danger), rankOf(danger) + step(opp));
    if (!at(g, stop)) add(64 + rel(danger, opp) * 3, 'blockade', `put a piece on ${stop} to block their passed pawn`);
  }
  if (balance >= 250) add(70, 'trade', 'trade pieces, not pawns, since you are ahead in material');
  else if (balance <= -250) add(68, 'complicate', 'keep pieces on the board and look for complications, since you are behind');

  const target = [...their.backward, ...their.isolated].find((s) => pawnless(g, fileOf(s), color));
  if (target && mine.some((p) => p.type === 'r' || p.type === 'q')) add(58, 'target', `pile up on the weak pawn on ${target}, no other pawn can defend it`);
  for (const p of mine.filter((x) => x.type === 'n')) {
    const post = controls(g, p.square).find((s) => !at(g, s) && isOutpost(g, s, color) && !attackers(g, s, opp).length);
    if (post) { add(62, 'outpost', `jump your knight from ${p.square} to ${post}, where no pawn can chase it`); break; }
  }
  const open = [...Array(8).keys()].filter((f) => openFile(g, f) && !mine.some((p) => p.type === 'r' && fileOf(p.square) === f));
  const idleRook = mine.find((p) => p.type === 'r' && !pawnless(g, fileOf(p.square), color));
  if (open.length && idleRook) add(56, 'rookfile', `put your rook on the open ${fileName(open[0])}-file before they do`);
  if (end) {
    const k = kingSquare(g, color);
    if (rel(k, color) <= 2) add(76, 'king', 'march your king toward the centre, it is a strong piece now');
  }
  if (needsLuft(g, color) && pieces(g, opp).some((p) => p.type === 'r' || p.type === 'q')) add(40, 'luft', 'give your king an escape square when you have a quiet moment');

  const lazy = mine.filter((p) => (minor(p) || (p.type === 'r' && Number(fen.split(' ')[5]) >= 15)) && !isHomeMinor(p.square, p.type, color)).map((p) => ({ ...p, n: scope(g, p.square) })).sort((a, b) => a.n - b.n)[0];
  if (lazy && lazy.n <= 2) add(54, 'worst', `find a better square for your ${pieceName(lazy.type)} on ${lazy.square}, it is doing very little`);
  return ideas.sort((a, b) => b.score - a.score);
}

/** Structure facts for describePosition: isolated/doubled/passed/backward pawns of both sides in words. */
export function structureNotes(fen) {
  const g = gridOf(fen);
  const notes = [];
  for (const c of ['w', 'b']) {
    const s = pawnStructure(g, c);
    const who = colorWord(c);
    const many = (xs, word) => `${xs.length > 1 ? '' : 'a '}${word} pawn${xs.length > 1 ? 's' : ''}`;
    if (s.isolated.length) notes.push(`${who} has ${many(s.isolated, 'isolated').replace('a isolated', 'an isolated')} on ${list(s.isolated)}.`);
    if (s.doubled.length) notes.push(`${who} has doubled pawns on the ${list(s.doubled.map(fileName))}-file${s.doubled.length > 1 ? 's' : ''}.`);
    if (s.passed.length) notes.push(`${who} has ${many(s.passed, 'passed')} on ${list(s.passed)}.`);
    if (s.backward.length) notes.push(`${who} has ${many(s.backward, 'backward')} on ${list(s.backward)}.`);
  }
  return notes;
}
