// explain.js — the coach's voice. Turns what tactics.js and strategy.js find on the board into
// concrete, spoken commentary: what a move does, why a mistake fails, and which habit prevents it.
import { Chess } from '/js/vendor/chess.js';
import { scoreToWin, formatScore } from '/js/engine.js';
import {
  PIECE_VALUES, at, attackers, bestShot, between, colorWord, fileOf, gridOf, hanging, kingSquare, materialBalance,
  opponentOf, pieceName, pieces, rankOf, readLine, realTargets, see, sideToMove, splitUci, tryMove, uciOf, withTurn,
} from '/js/tactics.js';
import { isEndgame, isHomeMinor, openFile, plans, quietDamage, quietPurpose, structureNotes } from '/js/strategy.js';

// --- words ---------------------------------------------------------------------

// Deterministic variety: same position → same wording, different positions → different wording.
function pick(list, seed) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return list[h % list.length];
}
function capitalize(s) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
const plain = (san) => san.replace(/[#]$/, '');
const the = (t) => `${pieceName(t.piece)} on ${t.square}`;

const FLIP = { your: 'their', Your: 'Their', their: 'your', Their: 'Your', yours: 'theirs', theirs: 'yours', you: 'they', You: 'They', they: 'you', They: 'You', them: 'you' };
/**
 * Commentary is written to the player who moved ("your knight", "their king"). This rewrites it for
 * the other side, so the same analysis can describe an opponent's move to the student.
 */
export function flipPerspective(text) {
  return text
    .replace(/\b(gives|leaves|lets|puts|keeps|catches|costs|gave|give|helps|for|behind|against|to|at|of|with|handed) you\b/g, '$1 \u0001')
    .replace(/\b(your|Your|their|Their|yours|theirs|you|You|they|They|them)\b/g, (w) => FLIP[w])
    .replace(/\u0001/g, 'them')
    .replace(/\b(You|you)'(d|ve|re|ll)\b/g, "$1'$2");
}

function moverMate(score, color) {
  if (!score || score.mate == null) return null;
  return color === 'w' ? score.mate : -score.mate;
}
function wp(score, color) {
  const w = scoreToWin(score);
  return color === 'w' ? w : 100 - w;
}

// --- tactics in words -------------------------------------------------------------

const SETUP = new Set(['deflection', 'attraction', 'capturingDefender', 'interference', 'clearance', 'intermezzo']);

// Verb phrase for one finding, after the SAN of the move that carries it.
function tacticVerb(f) {
  switch (f.tag) {
    case 'fork': return `forks their ${the(f.targets[0])} and ${the(f.targets[1])}`;
    case 'skewer': return `skewers their ${the(f.front)}, with the ${the(f.back)} stuck behind it`;
    case 'pin':
      if (f.cannotTake && !f.created) return `works because their ${the(f.pinned)} is pinned and cannot take back`;
      if (f.created) return `pins their ${the(f.pinned)} to the ${pieceName(f.to.piece)}`;
      return `piles up on their ${the(f.pinned)}, which is pinned to the king`;
    case 'doubleCheck': return 'gives double check, so only the king can move';
    case 'discoveredAttack':
      return f.check ? `uncovers a discovered check from your ${the(f.slider)}` : `uncovers an attack from your ${the(f.slider)} on their ${the(f.target)}`;
    case 'trappedPiece': return `traps their ${the(f.target)}, which has no safe square left`;
    case 'hangingPiece': return `wins the ${the(f.target)}, which nothing was protecting`;
    case 'deflection': return `drags their ${pieceName(f.guard.piece)} away from guarding ${f.duty}`;
    case 'attraction': return `lures their ${pieceName(f.lured.piece)} to ${f.lured.square}`;
    case 'capturingDefender': return `removes the ${the(f.guard)}, the piece defending ${f.duty}`;
    case 'interference': return `cuts their ${the(f.guard)} off from ${f.duty}`;
    case 'intermezzo': return `is an in-between move: the recapture on ${f.duty} can wait`;
    case 'clearance': return `clears ${f.opened} for your ${pieceName(f.by.piece)}`;
    case 'xRayAttack': return `hits ${f.duty} through their ${pieceName(f.through.piece)}, an x-ray attack`;
    case 'promotion': return f.promotion === 'q' ? `makes a new queen on ${f.square}` : `promotes to a ${pieceName(f.promotion)} on ${f.square}, better than a queen here`;
    case 'enPassant': return 'takes en passant';
    case 'advancedPawn': return `drives your pawn to ${f.square}, close to promotion`;
    default: return null;
  }
}

/** What the mover ends up with, from the material actually won along the line. */
function spoils(line) {
  const took = (t) => line.won.some((x) => x.piece === t);
  const d = line.delta;
  if (d >= 780 && took('q')) return 'the queen';
  if (d >= 780) return 'a decisive amount of material';
  if (took('q') && d >= 300) return d < 450 ? 'the queen for a rook' : 'the queen for a minor piece';
  if (d >= 420 && took('r')) return 'a rook';
  if (d >= 420) return 'a lot of material';
  if (d >= 240) return took('b') && !took('n') ? 'a bishop' : took('n') && !took('b') ? 'a knight' : 'a piece';
  if (d >= 140 && took('r')) return 'a rook for a minor piece';
  if (d >= 80) return 'a pawn';
  return null;
}

// Did the mover hand over material on purpose along the way?
function sacrificeIn(line) {
  const me = line.steps[0]?.color;
  if (!me || line.steps.length < 3) return null;
  const start = materialBalance(line.steps[0].before, me);
  for (let i = 2; i < line.steps.length; i += 2) {
    if (materialBalance(line.steps[i].after, me) - start <= -180) {
      const lost = line.steps.slice(0, i).filter((s) => s.color !== me && s.captured && s.captured !== 'p').sort((a, b) => PIECE_VALUES[b.captured] - PIECE_VALUES[a.captured])[0];
      if (lost) return { piece: lost.captured, square: lost.to, first: line.steps[1] === lost && lost.to === line.steps[0].to };
    }
  }
  return null;
}

/**
 * The tactic in a line as one verb phrase about its first move: "lures their king to h7, and then Ng5+
 * forks their king on h7 and queen on d8". Null when the line contains no real tactic. `decisive`: the evaluation
 * says the line wins even though no material has changed hands yet.
 */
function tacticStory(line, decisive = false) {
  const pays = line.delta >= 80 || !!line.mate || decisive;
  const short = line.steps.length < 3;
  const real = line.findings.filter((f) => {
    if ((f.tag === 'advancedPawn' || f.tag === 'enPassant') && (f.ply || (line.steps[0].captured && f.tag === 'advancedPawn'))) return false;
    if (f.proven) return pays || short;
    if (short) return f.ply === 0;
    return pays ? f.tag === 'fork' && f.ply <= 2 : f.tag === 'pin' && f.ply === 0;
  });
  if (!real.length) return null;
  // Prefer something the line cashes in; geometry alone only speaks when nothing better does.
  const main = real[0];
  const partner = real.find((f) => f !== main && f.tag !== main.tag && f.proven
    && SETUP.has(f.tag) !== SETUP.has(main.tag) && Math.abs(f.ply - main.ply) <= 2);
  const parts = partner ? [main, partner].sort((a, b) => a.ply - b.ply || (SETUP.has(a.tag) ? -1 : 1)) : [main];
  const [a, b] = parts;
  let text = a.ply === 0 ? tacticVerb(a) : a.tag === 'promotion' ? `clears the way for ${plain(a.san)}, a new ${pieceName(a.promotion)}`
    : `sets up ${plain(a.san)}, which ${tacticVerb(a)}`;
  if (b) text += b.ply === a.ply ? ` and ${tacticVerb(b)}` : `, and then ${plain(b.san)} ${tacticVerb(b)}`;
  return { tag: main.tag, text, ply: a.ply, parts };
}

function mateStory(line) {
  const by = line.mateBy;
  if (!by) return '';
  if (by.tag === 'backRankMate') return ', because the king is shut in on the back rank by its own pieces';
  if (by.tag === 'smotheredMate') return ', a smothered mate: the king is boxed in by its own pieces';
  if (by.helper) return `, with your ${the(by.helper)} backing up the ${pieceName(by.by)} on ${by.square}`;
  return '';
}

// --- why a move is good ---------------------------------------------------------------

function developPurpose(mv) {
  const after = gridOf(mv.after);
  const opp = opponentOf(mv.color);
  const prey = pieces(after, opp).find((p) => p.type === 'p' && attackers(after, p.square, mv.color).includes(mv.to) && !attackers(after, p.square, opp).length);
  if (prey) return ` and attacks the pawn on ${prey.square}`;
  if (mv.piece === 'n' && /^[cf][36]$/.test(mv.to)) return ' to its best square, eyeing the centre';
  if (mv.piece === 'b' && (mv.to === 'c4' || mv.to === 'c5')) return ` and aims at ${mv.color === 'w' ? 'f7' : 'f2'}, the weakest point near their king`;
  if (['b2', 'g2', 'b7', 'g7'].includes(mv.to)) return ' onto the long diagonal';
  return /^[b-g][3-6]$/.test(mv.to) ? ' to an active square' : '';
}

/**
 * Why is `mv` (a chess.js move from fenBefore) good? → {tag, text} where text completes "Nf3 ___", or null.
 * Written from the mover's side. `pv` should start with the move; `score` is the evaluation after it (White's view).
 */
function goodMoveReason(fenBefore, mv, pv, score, prev = null) {
  const color = mv.color;
  const before = gridOf(fenBefore);
  const after = gridOf(mv.after);
  const line = readLine(fenBefore, pv && pv[0] === uciOf(mv) ? pv : [uciOf(mv)], prev);
  if (mv.san.endsWith('#')) return { tag: 'mate', n: 1, text: `is checkmate${mateStory(line)}`, line };

  const story = tacticStory(line, !!score && wp(score, color) >= 80);
  const sac = sacrificeIn(line);
  const n = moverMate(score, color);
  if (n != null && n > 0) {
    const how = story ? `, and it ${story.text}` : line.mate && line.mateBy?.tag !== 'mateThreat' ? mateStory(line) : '';
    const end = story && line.mateBy?.tag !== 'mateThreat' ? mateStory(line).replace(', because', ', and') : '';
    return { tag: 'mate', n, text: `${sac ? `sacrifices ${sac.first ? 'your' : 'a'} ${pieceName(sac.piece)} and ` : ''}starts a forced mate in ${n}${how}${end}`, line, story };
  }
  if (mv.promotion) return { tag: 'promote', text: `promotes to a ${pieceName(mv.promotion)}`, line };

  const prize = spoils(line);
  if (story) {
    const named = story.parts.some((f) => f.tag === 'hangingPiece' || f.tag === 'promotion') && !sac;
    const gain = prize && !named ? `, winning ${prize}` : '';
    const lead = sac ? (sac.first ? `sacrifices your ${pieceName(sac.piece)}, because it ` : `is worth giving up a ${pieceName(sac.piece)} for: it `) : '';
    return { tag: story.tag, text: `${lead}${story.text}${gain}`, line, story };
  }
  // Taking back is only bookkeeping: say so instead of announcing a won piece.
  if (prev?.captured && prev.to === mv.to && mv.captured && line.delta <= PIECE_VALUES[prev.captured] + 60) {
    const quiet = quietPurpose(fenBefore, mv, pv, prev);
    return { ...(quiet?.tag === 'recapture' ? quiet : { tag: 'recapture', text: `takes back on ${mv.to}` }), line };
  }
  if (line.delta >= 80) {
    if (mv.captured && line.delta >= PIECE_VALUES[mv.captured] - 60) return { tag: 'wins', text: `wins the ${pieceName(mv.captured)} on ${mv.to}`, line };
    return { tag: 'wins', text: `${sac ? `gives up a ${pieceName(sac.piece)} for a moment but ` : ''}wins ${prize} by force`, line };
  }

  // Rescuing or defending material.
  const loose = hanging(fenBefore, color).filter((x) => x.value >= 200);
  if (loose.length) {
    const still = new Set(hanging(mv.after, color).map((x) => x.square));
    const moved = loose.find((x) => x.square === mv.from);
    if (moved && !still.has(mv.to)) return { tag: 'save', text: `gets your ${pieceName(moved.piece)} out of danger`, line };
    const fixed = loose.find((x) => x.square !== mv.from && !still.has(x.square));
    if (fixed && !mv.captured) return { tag: 'defend', text: `protects your ${pieceName(fixed.piece)} on ${fixed.square}`, line };
  }
  if (mv.isKingsideCastle() || mv.isQueensideCastle()) return { tag: 'castle', text: 'tucks your king away and brings your rook toward the centre', line };

  const fullmove = Number(fenBefore.split(' ')[5]) || 1;
  if (fullmove <= 12 && !mv.captured) {
    if (isHomeMinor(mv.from, mv.piece, color)) return { tag: 'develop', text: `develops your ${pieceName(mv.piece)}${developPurpose(mv)}`, line };
    if (mv.piece === 'p' && ['c', 'd', 'e'].includes(mv.to[0]) && [4, 5].includes(rankOf(mv.to)) && fullmove <= 6) {
      const freed = pieces(after, color).find((p) => p.type === 'b' && isHomeMinor(p.square, 'b', color) && attackers(before, mv.from, color).includes(p.square));
      return { tag: 'centre', text: `stakes a claim in the centre${freed ? ` and opens the way for your bishop on ${freed.square}` : ''}`, line };
    }
  }

  // A fresh threat of mate that they now have to answer.
  if (!mv.san.endsWith('+')) {
    const shot = bestShot(withTurn(mv.after, color));
    if (shot?.mate) return { tag: 'threat', text: `threatens ${plain(shot.san)} with checkmate`, line };
    const was = new Set(hanging(fenBefore, opponentOf(color)).map((x) => x.square));
    const fresh = hanging(mv.after, opponentOf(color)).find((x) => x.value >= 200 && !was.has(x.square));
    if (fresh) return { tag: 'threat', text: `attacks the ${pieceName(fresh.piece)} on ${fresh.square}, which needs an answer`, line };
  }
  const quiet = quietPurpose(fenBefore, mv, pv, prev);
  if (quiet?.tag === 'sacrifice' && line.steps[2]) quiet.text += `, with ${plain(line.steps[2].san)} to follow`;
  if (mv.san.endsWith('+')) return { tag: 'check', text: quiet && !['trade', 'activity', 'centre'].includes(quiet.tag) ? `comes with check and ${quiet.text}` : 'comes with check, so there is no time for anything else', line };
  return quiet ? { ...quiet, line } : null;
}

// --- why a move is bad -------------------------------------------------------------------

/** Habit that prevents each cause of a mistake; `cause` is stored so the coach can spot repeats. */
export const HABITS = {
  landed: { name: 'putting a piece where it can be taken', tip: 'Before you let go of a piece, count who can take it on its new square.' },
  guard: { name: 'moving a piece that was guarding something', tip: 'Before you move a piece, ask what it is protecting right now.' },
  opened: { name: 'opening a line for the other side', tip: 'When you move a piece, look at the line it leaves open behind it.' },
  ignored: { name: 'missing a threat that was already there', tip: 'After every move they make, ask what it threatens before you look at your own ideas.' },
  fork: { name: 'walking into double attacks', tip: 'Look for squares where one of their pieces could hit two of yours, and start with the checks.' },
  lineup: { name: 'leaving pieces lined up', tip: 'Watch for two of your pieces on one line when they have a bishop, rook or queen to aim at it.' },
  tactic: { name: 'missing their forcing replies', tip: 'Before you commit, look at every check and capture they will have next.' },
  backRank: { name: 'a trapped king on the back rank', tip: 'Give your king an escape square before the heavy pieces get in.' },
  king: { name: 'leaving your king short of cover', tip: 'Check your own king first: which checks do they have after this move?' },
  missed: { name: 'letting chances go by', tip: 'Before a normal move, scan checks, captures and threats for something stronger.' },
  quiet: { name: 'drifting without a plan', tip: 'When nothing is hanging, find your worst placed piece and improve it.' },
};

function diagnose({ fenBefore, mv, replyPv, evalAfter, bestLine, bestSan, bestReason }) {
  const me = mv.color;
  const opp = opponentOf(me);
  const before = gridOf(fenBefore);
  const after = gridOf(mv.after);
  const line = readLine(mv.after, replyPv || [], mv);
  const reply = line.steps[0] || null;
  const arrows = reply ? [{ from: reply.from, to: reply.to, color: 'r' }] : [];
  const out = (cause, text, square) => ({ cause, text, arrows, marks: square ? [{ square, color: 'r' }] : [] });
  const decisive = !!evalAfter && wp(evalAfter, opp) >= 80;
  const story = tacticStory(line, decisive);
  const tell = story ? flipPerspective(story.text) : null;

  // Was their idea already on the board before this move?
  const nullFen = withTurn(fenBefore, opp);
  const inCheck = attackers(before, kingSquare(before, me), opp).length > 0;
  const earlier = !inCheck && reply ? readLine(nullFen, replyPv) : null;
  const sameShot = !!earlier?.steps[0] && earlier.steps[0].captured === reply.captured && reply.to !== mv.to;

  const oppMate = moverMate(evalAfter, opp);
  if (oppMate != null && oppMate > 0) {
    const pattern = line.mateBy?.tag;
    const old = sameShot && earlier.steps[0].mate;
    const cause = pattern === 'backRankMate' ? 'backRank' : old ? 'ignored' : 'king';
    if (!reply) return out(cause, `it allows a forced mate in ${oppMate}`);
    if (oppMate === 1) {
      const how = pattern === 'backRankMate' ? ' because your king has no way off the back rank' : old ? ', and that was already the threat' : '';
      return out(cause, `it allows ${plain(reply.san)}, which is checkmate${how}`, kingSquare(after, me));
    }
    const sac = sacrificeIn(line);
    const how = pattern && pattern !== 'mateThreat' ? flipPerspective(mateStory(line)) : '';
    return out(cause, `it allows a forced mate in ${oppMate}, starting with ${reply.san}${sac ? (sac.first ? `, a ${pieceName(sac.piece)} sacrifice` : `, giving up a ${pieceName(sac.piece)} on the way`) : ''}${tell ? `, which ${tell}` : ''}${how}`, kingSquare(after, me));
  }

  // Net material: what they win, minus what this move had just taken.
  // A long line can end mid-fight with some of it won back, so the exchange on the spot counts as well.
  const took = mv.captured ? PIECE_VALUES[mv.captured] : 0;
  const grab = reply?.captured ? see(mv.after, reply.to) - took : 0;
  const net = Math.max(line.delta - took, grab >= 150 ? grab : 0);
  if (reply && net >= 80) {
    const prize = spoils({ ...line, delta: net });
    const big = line.won.slice().sort((a, b) => PIECE_VALUES[b.piece] - PIECE_VALUES[a.piece])[0];
    const victim = reply.captured ? { square: reply.to, piece: reply.captured } : big;
    const cost = prize ? `, and you lose ${prize}` : '';
    // A real tactic explains more than "it can be taken"; a free piece is already covered by the words below.
    const trick = story && !['hangingPiece', 'advancedPawn'].includes(story.tag) ? tell : null;
    if (victim && reply.to === mv.to && reply.captured) {
      if (trick) return out(story.tag === 'fork' ? 'fork' : 'landed', `${reply.san} takes on ${mv.to} and ${trick}${cost}`, mv.to);
      if (mv.captured) return out('landed', `you win a ${pieceName(mv.captured)}, but ${reply.san} takes your ${pieceName(reply.captured)} for it`, mv.to);
      const bare = !attackers(after, mv.to, me).length;
      if (bare) return out('landed', `your ${pieceName(reply.captured)} on ${mv.to} is unprotected, and ${reply.san} wins it for free`, mv.to);
      if (PIECE_VALUES[reply.captured] > PIECE_VALUES[reply.piece]) return out('landed', `your ${pieceName(reply.captured)} on ${mv.to} is worth more than the ${pieceName(reply.piece)} that takes it with ${reply.san}${cost}`, mv.to);
      return out('landed', `${mv.to} is attacked more often than it is defended, so ${reply.san} wins material${cost}`, mv.to);
    }
    if (sameShot && earlier.delta >= line.delta - 60) {
      return out('ignored', `${plain(reply.san)} was already a threat, and this does nothing about it${tell ? `: it ${tell}` : ''}${cost}`, victim?.square);
    }
    if (reply.captured && at(before, reply.to)?.color === me && attackers(before, reply.to, me).includes(mv.from) && !attackers(after, reply.to, me).includes(mv.to)) {
      return out('guard', `your ${pieceName(mv.piece)} was guarding the ${the(victim)}, and now ${reply.san} ${trick ? `takes it and ${trick}${cost}` : 'wins it'}`, reply.to);
    }
    const through = line.steps.find((s, i) => i % 2 === 0 && i <= 2 && between(s.from, s.to).includes(mv.from) && !between(s.from, s.to).includes(mv.to));
    if (through) {
      return out('opened', `moving your ${pieceName(mv.piece)} off ${mv.from} opens the line for their ${pieceName(through.piece)}, and ${reply.san} ${tell || 'hits hard'}${cost}`, victim?.square);
    }
    if (story) {
      const cause = story.tag === 'fork' ? 'fork' : ['pin', 'skewer', 'xRayAttack'].includes(story.tag) ? 'lineup' : 'tactic';
      const text = story.tag === 'fork' && story.ply === 0 ? `it walks into a fork: ${reply.san} ${tell.replace(/^forks/, 'hits')}` : `it allows ${reply.san}, which ${tell}`;
      return out(cause, `${text}${cost}`, victim?.square);
    }
    if (reply.captured) {
      return out('tactic', `${reply.san} takes your ${the(victim)}, and you cannot win it back`, victim.square);
    }
    return out('tactic', `after ${reply.san} you cannot save everything${cost}`, victim?.square);
  }

  // The balance only looks level because this move took something first: the tactic is still the reason.
  if (story && reply.to !== mv.to && !['hangingPiece', 'advancedPawn'].includes(story.tag)) {
    const prize = spoils(line);
    return out(story.tag === 'fork' ? 'fork' : ['pin', 'skewer', 'xRayAttack'].includes(story.tag) ? 'lineup' : 'tactic', `it allows ${reply.san}, which ${tell}${prize ? `, and you lose ${prize}` : ''}`);
  }

  // Nothing is lost by force: the mistake is what the move passed up, or what it spoils.
  if (bestLine && (bestLine.mate || bestLine.delta >= 140) && bestReason) return { ...out('missed', `nothing is lost, but it passes up ${bestSan}, which ${bestReason.text}`), saidBest: true };
  const damage = quietDamage(fenBefore, mv, replyPv);
  const replyMv = reply ? tryMove(new Chess(mv.after), replyPv[0]) : null;
  const theirs = replyMv ? goodMoveReason(mv.after, replyMv, replyPv, evalAfter, mv) : null;
  const news = theirs && !['trade', 'recapture'].includes(theirs.tag);
  if (decisive && news) return out('tactic', `it gives them time for ${reply.san}, which ${flipPerspective(theirs.text)}`);
  if (damage) return out(damage.tag === 'king' ? 'king' : 'quiet', damage.text);
  if (news) return out('quiet', `it gives them time for ${reply.san}, which ${flipPerspective(theirs.text)}`);
  if (theirs) return out('quiet', `the trade after ${reply.san} suits them better than you`);
  if (reply) return out('quiet', `it lets them play ${reply.san} without a fight`);
  return out('quiet', 'it lets your advantage slip');
}

const OPENERS = {
  best: [
    'Oh, lovely!',
    "That's the one!",
    'Spot on!',
    "Now you're talking.",
    'Textbook!',
    'Sharp eye!',
    'Nailed it.',
    "Couldn't have played it better myself.",
  ],
  excellent: [
    'Really nice.',
    'Very clean.',
    'Love that move.',
    'Strong choice.',
    'Super solid.',
    'Right on the money.',
  ],
  good: [
    'Solid stuff.',
    'Fair enough.',
    'Totally playable.',
    'Good practical choice.',
    'Makes good sense.',
    'Steady move.',
  ],
  book: [
    'Right out of the book!',
    'Classic theory.',
    'You know your lines!',
    'Main-line stuff.',
    'Tried and tested.',
  ],
  inaccuracy: [
    'Close, though not quite the sharpest.',
    'Not bad, just a touch hasty.',
    'You had a cleaner option here.',
    'A tiny slip there.',
    'Hmm, I think we can do a bit better.',
  ],
  mistake: [
    'Hold on — careful there.',
    'Ooh, that one gives too much away.',
    'Wait a second — let’s look closely at that.',
    'Ah, that’s a tricky slip.',
    'Careful — that one hurts.',
  ],
  blunder: [
    'Ouch — hold everything!',
    'Oh no, watch out!',
    'Whoa, stop the clock for a second!',
    'Ah, that one stings.',
    'Whoops — we missed something big there.',
  ],
};
const SHORT = { best: 'Best', excellent: 'Excellent', good: 'Good', book: 'Book', inaccuracy: 'Inaccuracy', mistake: 'Mistake', blunder: 'Blunder', miss: 'Missed win', great: 'Great move', brilliant: 'Brilliant' };


/**
 * Coach commentary for a played move.
 * replyPv (optional): engine best line from the position AFTER the played move (opponent to move) —
 * used to explain why a bad move fails. secondBest (optional): score of the second-best move before.
 * prev (optional): the opponent's move before this one, {to, captured}, so recaptures are called recaptures.
 * → { text, short, arrows, marks, tag, cause, lesson, fault }: cause/lesson (keys and tips of HABITS) and fault only
 * for bad moves. fault says what is wrong with the move without naming the better one, for a student about to retry.
 */
export function explainMove({ fenBefore, uci, kind, best, evalBefore, evalAfter, color, replyPv, secondBest, prev = null }) {
  const played = tryMove(new Chess(fenBefore), uci);
  if (!played) return { text: '', short: SHORT[kind] || kind, arrows: [], marks: [], tag: null, cause: null, lesson: null };
  const san = played.san;
  const moverColor = color || played.color;
  const seed = fenBefore + uci;
  const bestObj = best?.uci ? tryMove(new Chess(fenBefore), best.uci) : null;
  const bestSan = bestObj ? plain(bestObj.san) : best?.san;
  const isBest = !!bestObj && uciOf(bestObj) === uciOf(played);
  const bad = ['blunder', 'mistake', 'inaccuracy', 'miss'].includes(kind);
  const arrows = [];
  const marks = [];
  const parts = [];
  let cause = null;
  let fault = null;

  const reason = bad ? null : goodMoveReason(fenBefore, played, isBest ? best.pv : [uci, ...(replyPv || [])], isBest ? evalBefore : evalAfter, prev);
  const bestReason = bestObj && !isBest ? goodMoveReason(fenBefore, bestObj, best.pv || [best.uci], evalBefore, prev) : null;
  const showBest = () => { if (bestObj && !isBest) arrows.push({ from: bestObj.from, to: bestObj.to, color: 'g' }); };
  const bestPhrase = () => {
    if (!bestObj || isBest) return '';
    if (bestReason?.tag === 'mate' && bestReason.n === 1) return `${bestSan} would've been checkmate on the spot!`;
    if (bestReason) {
      return pick([
        `Instead, look at ${bestSan}: it ${bestReason.text}.`,
        `I'd have gone with ${bestSan} here. It ${bestReason.text}.`,
        `Next time look for ${bestSan}, which ${bestReason.text}.`,
        `You had ${bestSan} waiting on the board: it ${bestReason.text}.`,
      ], seed + 'bp');
    }
    return pick([
      `I'd have preferred ${bestSan} here.`,
      `${bestSan} would've kept things much tighter.`,
      `Next time, give ${bestSan} a look, it's stronger.`,
    ], seed + 'bs');
  };

  switch (kind) {
    case 'blunder':
    case 'mistake':
    case 'inaccuracy': {
      const why = diagnose({ fenBefore, mv: played, replyPv, evalAfter, bestLine: bestReason?.line, bestSan, bestReason });
      // A blunder is never just a missing plan: if no pattern has a name, the habit is checking their replies.
      cause = kind === 'blunder' && why.cause === 'quiet' ? 'tactic' : why.cause;
      if (kind !== 'inaccuracy') arrows.push(...why.arrows);
      marks.push(...why.marks);
      parts.push(pick(OPENERS[kind], seed), pick([
        `With ${san}, ${why.text}.`,
        `${san} has a problem: ${why.text}.`,
        `The trouble with ${san} is that ${why.text}.`,
      ], seed + 'w'));
      showBest();
      fault = why.saidBest ? `${san} loses nothing by force, but it lets a much stronger move go by.` : parts.join(' ');
      if (!why.saidBest) parts.push(bestPhrase());
      break;
    }
    case 'miss': {
      cause = 'missed';
      fault = `${san} lets a big chance go by. There is a much stronger move.`;
      const mate = moverMate(evalBefore, moverColor);
      if (mate != null && mate > 0 && bestSan) {
        parts.push(mate === 1
          ? `Ah, so close — you missed checkmate! ${bestSan} would have ended it right there.`
          : `Ooh, you missed a forced mate in ${mate} here. ${bestSan} ${bestReason?.text || 'starts the finish'}.`);
      } else {
        parts.push(pick([
          `They just handed you a golden opening, and ${san} lets them off the hook.`,
          `Your opponent left the door wide open, but ${san} lets them slip out.`,
          `You had a real shot to punish that last slip, though ${san} lets them breathe.`,
        ], seed + 'm'));
        if (bestObj) {
          parts.push(bestReason
            ? `${bestSan} would've punished it: it ${bestReason.text}.`
            : `${bestSan} was the knockout punch here.`);
        }
      }
      showBest();
      break;
    }
    case 'brilliant': {
      const offered = see(played.after, played.to) > 0 ? `your ${pieceName(played.piece)}` : 'material';
      const why = reason && !['wins', 'trade'].includes(reason.tag) ? (reason.story ? `it ${reason.story.text}` : `it ${reason.text}`) : null;
      parts.push(`Brilliant! What a shot — ${san} boldly sacrifices ${offered}.`);
      parts.push(why && !/sacrific/.test(why) ? `The point: ${why}.` : pick([
        "If they take it, they're in serious trouble.",
        'I love the courage here, and the follow-up is crushing.',
        "That's grandmaster-level imagination right there.",
      ], seed));
      arrows.push({ from: played.from, to: played.to, color: 'g' });
      break;
    }
    case 'great': {
      parts.push(pick([
        `Great find! ${san} ${reason ? `${reason.text}. It` : ''} was the one move that holds everything together.`,
        `What a clutch move! ${san} ${reason ? `${reason.text}. It` : ''} was the only way to stay on top.`,
      ], seed + 'g'));
      if (secondBest && evalBefore && wp(evalBefore, moverColor) - wp(secondBest, moverColor) >= 15) {
        parts.push('Anything else would have let the position slip right through your fingers.');
      }
      arrows.push({ from: played.from, to: played.to, color: 'g' });
      break;
    }
    case 'book': {
      parts.push(pick(OPENERS.book, seed), reason ? `${san} ${reason.text}.` : `${san} is a classic opening choice.`);
      break;
    }
    case 'best':
    case 'excellent':
    case 'good': {
      const fallback = {
        best: ['is the strongest move on the board', 'hits the bullseye here', 'keeps you firmly in control'],
        excellent: ['keeps your pieces humming nicely', 'is a really healthy, natural move', 'keeps the pressure right where you want it'],
        good: ['gets the job done', 'keeps you in the fight', 'is a sensible, practical move'],
      }[kind];
      parts.push(`${pick(OPENERS[kind], seed)} ${san} ${reason ? reason.text : pick(fallback, seed + 'f')}.`);
      if (kind === 'good' && bestObj && !isBest) {
        parts.push(bestReason
          ? `Even sharper was ${bestSan}: it ${bestReason.text}.`
          : `If you want to be picky, ${bestSan} had a bit more bite.`);
      }
      break;
    }
    default:
      parts.push(`${san}.`);
  }
  if (played.san.endsWith('#') && !parts.join(' ').includes('checkmate')) parts.push("And that's checkmate — game over!");
  return {
    text: capitalize(parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()),
    short: SHORT[kind] || kind, arrows, marks, tag: reason?.tag || bestReason?.tag || null, cause, lesson: cause ? HABITS[cause].tip : null, fault,
  };
}

// --- threats ----------------------------------------------------------------------------

/**
 * What does the opponent of the side to move threaten? `line` (optional) is the engine's best line
 * {pv, score} for the opponent if it could move now; without it a static scan finds mates, loose pieces and forks.
 */
export function threats(fen, line = null) {
  const mover = sideToMove(fen);
  const opponent = opponentOf(mover);
  const g = gridOf(fen);
  const king = kingSquare(g, mover);
  const checkers = king ? attackers(g, king, opponent) : [];
  if (checkers.length) {
    const names = checkers.map((sq) => `${pieceName(at(g, sq).type)} on ${sq}`).join(' and ');
    return {
      text: `First things first — you're in check from the ${names}. Get your king to safety before anything else.`,
      arrows: checkers.map((sq) => ({ from: sq, to: king, color: 'r' })),
      marks: [{ square: king, color: 'r' }], threatUci: null, pv: [],
    };
  }
  const nullFen = withTurn(fen, opponent);
  const show = (uci, text, marks = [], pv = [uci]) => ({ text, arrows: [{ ...splitUci(uci), promotion: undefined, color: 'r' }].map(({ from, to, color }) => ({ from, to, color })), marks, threatUci: uci, pv });
  const shot = bestShot(nullFen);
  if (shot?.mate) return show(shot.uci, `Red alert! If ${colorWord(opponent)} gets a free turn, ${plain(shot.san)} is checkmate. Let's shut that down right away.`);

  const read = line?.pv?.length ? readLine(nullFen, line.pv) : null;
  const first = read?.steps[0];
  if (first) {
    const mate = moverMate(line.score, opponent);
    const story = tacticStory(read);
    const tell = story ? flipPerspective(story.text) : null;
    if (mate > 0) return show(line.pv[0], `Careful! ${first.san} would start a forced mate in ${mate}${tell ? `: it ${tell}` : ''}. Deal with that first.`, [{ square: king, color: 'r' }], line.pv);
    if (read.delta >= 80) {
      const prize = spoils(read);
      const marks = (first.captured ? [first.to] : read.won.slice(0, 1).map((w) => w.square)).map((square) => ({ square, color: 'r' }));
      const what = tell ? `${first.san} ${tell}${prize ? `, and you'd lose ${prize}` : ''}`
        : first.captured ? `${first.san} takes your ${pieceName(first.captured)} on ${first.to}${prize ? `, and you'd be down ${prize}` : ''}`
          : `${first.san} would win ${prize}`;
      return show(line.pv[0], pick([
        `Here's what they want: ${what}.`,
        `Watch out: ${what}.`,
        `If they get a free move, ${what}.`,
      ], fen), marks, line.pv);
    }
    const mv = tryMove(new Chess(nullFen), line.pv[0]);
    const wish = goodMoveReason(nullFen, mv, line.pv, line.score);
    return {
      text: `Nothing is under real threat right now. ${wish ? `They'd like to play ${mv.san}, which ${flipPerspective(wish.text)}, so keep that in mind.` : 'You have time to improve your worst piece.'}`,
      arrows: [], marks: [], threatUci: null, pv: [],
    };
  }

  if (shot) {
    const to = shot.uci.slice(2, 4);
    const target = at(g, to);
    if (target) {
      const loose = hanging(fen, mover);
      return show(shot.uci, pick([
        `Heads up — your ${pieceName(target.type)} on ${to} is loose, and ${plain(shot.san)} is ready to snatch it.`,
        `Careful here — ${colorWord(opponent)} has eyes on your ${pieceName(target.type)} on ${to}. Make sure it's safe.`,
        `Watch your ${pieceName(target.type)} on ${to}. ${plain(shot.san)} would win material right now.`,
      ], fen), (loose.length ? loose.map((x) => x.square) : [to]).map((square) => ({ square, color: 'r' })));
    }
    const read1 = readLine(nullFen, [shot.uci]);
    const story = tacticStory(read1);
    if (story) return show(shot.uci, `Look at ${shot.san}: it ${flipPerspective(story.text)}. Stop that before it happens.`, realTargets(read1.steps[0].after, to).map((t) => ({ square: t.square, color: 'r' })));
  }
  return {
    text: pick([
      "You're safe for the moment — no immediate threats on the board, so focus on your own plan.",
      "Nothing's hanging right now. Take a breath and look for how to improve your worst piece.",
      "No urgent fire to put out here — you've got time to build your position.",
    ], fen),
    arrows: [], marks: [], threatUci: null, pv: [],
  };
}

// --- hints ---------------------------------------------------------------------------------

const IDEAS = {
  fork: 'Look closely — you can set up a fork, one move that hits two targets at once.',
  pin: 'Notice how their pieces line up? A pin is the key here.',
  skewer: 'Check the lines — there is a nasty skewer waiting here.',
  discoveredAttack: 'One of your pieces is standing in front of another. What happens when it steps aside? Think discovered attack.',
  doubleCheck: 'There is a double check in this position, and those are brutal.',
  trappedPiece: 'One of their pieces is running out of squares. Can you trap it?',
  deflection: 'One of their pieces has an important job. Can you drag it away?',
  attraction: 'Their king or queen would love to stay put. Can you lure it to a worse square?',
  capturingDefender: 'Something looks protected. What happens if you remove the defender?',
  interference: 'Two of their pieces rely on an open line between them. Can you block it?',
  intermezzo: "Don't recapture on autopilot. Is there an in-between move first?",
  clearance: 'One of your own pieces is in the way. Clear the square with tempo.',
  xRayAttack: 'Look through their piece, not just at it: an x-ray attack works here.',
  hangingPiece: "One of their pieces has no protection. Find it and take it, it's yours for free.",
  promotion: 'That pawn is close to promoting. Find the way to push it through.',
  enPassant: 'Remember the special pawn capture? En passant matters here.',
  promote: 'A pawn is one step from promoting!',
  wins: "You've got a chance to win material here. Look at what's loose.",
  save: 'Hold on — one of your pieces is in hot water. Rescue it first.',
  defend: 'Something in your camp is unprotected. Shore it up before attacking.',
  stop: 'Before your own plans: what are they threatening? Stop that first.',
  chase: 'You can kick one of their big pieces and gain time.',
  threat: 'Look for an active move that asks your opponent a tough question.',
  castle: "Your king's still sitting in the middle — think about king safety.",
  develop: 'You still have a piece asleep on the back rank — invite it to the party.',
  centre: 'Take charge of the centre squares here.',
  break: 'The pawns are locked up. Which pawn move opens the position for your pieces?',
  outpost: 'There is a square in their camp that no pawn can guard. Which piece belongs there?',
  passer: 'That passed pawn is itching to march — give it a push!',
  king: "It's endgame time — don't be shy, bring your king into the fight.",
  rookfile: 'Rooks love open highways — see a file you can grab?',
  luft: 'Your king could use some air before anything else happens.',
  trade: 'Think about which trade helps you most here.',
  target: 'One of their pawns is weak. Aim something at it.',
  attack: 'Bring another piece toward their king.',
  activity: 'Find your laziest piece and give it a job.',
  recapture: 'They just took something. Can you take back safely?',
  sacrifice: 'The strongest move here costs material. What would it open up?',
  advancedPawn: 'One of your pawns is close to promoting. Can it go further?',
  opens: 'One of your long-range pieces is blocked. Open its path.',
  check: "There's a sharp check available here — see which one causes real trouble.",
};

/** Three progressive hints for `best` = {uci, pv, score, prev}: the idea, the piece, the move with its reason. */
export function hints(fen, best) {
  const chess = new Chess(fen);
  const { from, to } = splitUci(best.uci);
  const piece = chess.get(from);
  const pieceLabel = piece ? pieceName(piece.type) : 'piece';
  const mv = tryMove(new Chess(fen), best.uci);
  const reason = mv ? goodMoveReason(fen, mv, best.pv || [best.uci], best.score, best.prev) : null;
  const story = reason?.story;

  let idea = IDEAS[story?.tag || reason?.tag];
  if (reason?.tag === 'mate') {
    idea = reason.n === 1 ? "Ooh — there's a checkmate right on the board! Can you spot it?"
      : `You've got a forced mate in ${reason.n} here. ${story ? IDEAS[story.tag] : 'Follow the forcing moves!'}`;
    if (reason.line.mateBy?.tag === 'backRankMate') idea += ' Look at their back rank.';
    if (reason.line.mateBy?.tag === 'smotheredMate') idea += " Their king is hemmed in by its own pieces, so think smothered mate.";
  }
  idea ||= pick([
    'Pause and scan the board — start with checks, captures, and threats.',
    "There's a really nice move hiding here. Check your forcing options first.",
    'Take a quick look at your most active pieces — one of them has a strong job to do.',
  ], fen);

  const nudge = pick([
    `Take a closer look at your ${pieceLabel} on ${from}.`,
    `What if you put your ${pieceLabel} on ${from} to work?`,
    `Your ${pieceLabel} on ${from} is the star of this position.`,
  ], fen + from);
  const reveal = mv
    ? (reason ? `I'd go with ${mv.san}. It ${reason.text}.` : `Try ${mv.san} here.`)
    : `Play ${best.san || best.uci} here.`;
  return [
    { text: idea, marks: [] },
    { text: nudge, marks: [{ square: from, color: 'y' }] },
    { text: reveal, marks: [{ square: from, color: 'y' }], arrows: [{ from, to, color: 'g' }] },
  ];
}

// --- position description --------------------------------------------------------------------

const COUNT = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];

// "White is up a rook for a bishop and a pawn"
function materialWords(g) {
  const diff = {};
  for (const p of pieces(g)) if (p.type !== 'k') diff[p.type] = (diff[p.type] || 0) + (p.color === 'w' ? 1 : -1);
  const value = materialBalance(g, 'w');
  const lead = value >= 0 ? 1 : -1;
  const say = (sign) => ['q', 'r', 'b', 'n', 'p'].filter((t) => Math.sign(diff[t] || 0) === sign)
    .map((t) => { const n = Math.abs(diff[t]); return n === 1 ? `a ${pieceName(t)}` : `${COUNT[n]} ${pieceName(t)}s`; }).join(' and ');
  const up = say(lead);
  const down = say(-lead);
  if (!up && !down) return 'Material is level right now.';
  if (Math.abs(value) < 50) return `Material is roughly level: ${say(1)} against ${say(-1)}.`;
  return `${value > 0 ? 'White' : 'Black'} is up ${up}${down ? ` for ${down}` : ''}.`;
}

function kingWords(fen, g) {
  return ['w', 'b'].map((color) => {
    const sq = kingSquare(g, color);
    const home = color === 'w' ? 'e1' : 'e8';
    const rights = (color === 'w' ? /[KQ]/ : /[kq]/).test(fen.split(' ')[2]);
    const back = sq && rankOf(sq) === (color === 'w' ? 1 : 8);
    const what = back && (fileOf(sq) >= 6 || (fileOf(sq) <= 2 && fileOf(sq) >= 1)) ? 'has castled or tucked the king away'
      : sq === home ? (rights ? 'can still castle' : 'has lost castling rights') : 'has a king out in the open';
    return `${colorWord(color)} ${what}`;
  }).join(', ');
}

/**
 * Plain-language read of a position: material, kings, structure, and what to do about it.
 * opts.color: whose plan to give (default: side to move); opts.student: address that side as "you". opts.best: {uci, pv} to name a concrete first step.
 */
export function describePosition(fen, score, { color = sideToMove(fen), best = null, student = false } = {}) {
  const g = gridOf(fen);
  const end = isEndgame(g);
  const value = materialBalance(g, 'w');
  const developed = (c) => pieces(g, c).filter((p) => (p.type === 'n' || p.type === 'b') && !isHomeMinor(p.square, p.type, c)).length;
  const [devW, devB] = [developed('w'), developed('b')];
  const kings = kingWords(fen, g);
  const structure = structureNotes(fen);
  const pair = ['w', 'b'].filter((c) => pieces(g, c).filter((p) => p.type === 'b').length >= 2);
  const files = [...Array(8).keys()].filter((f) => openFile(g, f)).map((f) => `${String.fromCharCode(97 + f)}-file`);
  const ideas = plans(fen, color).slice(0, 3);

  const items = [
    { label: 'Material', value: value === 0 ? 'Even' : `${value > 0 ? 'White' : 'Black'} +${(Math.abs(value) / 100).toFixed(1)}` },
    end ? null : { label: 'Development', value: `White ${devW}, Black ${devB} minor piece(s) developed` },
    { label: 'King safety', value: kings },
    { label: 'Pawn structure', value: structure.join(' ') || 'No significant pawn weaknesses.' },
    pair.length === 1 ? { label: 'Bishop pair', value: `${colorWord(pair[0])} has the bishop pair.` } : null,
    files.length ? { label: 'Open files', value: files.join(', ') } : null,
    ideas.length ? { label: 'Plan', value: ideas.map((x) => capitalize(x.text)).join('. ') + '.' } : null,
  ].filter(Boolean);

  const say = [materialWords(g)];
  if (!end) say.push(`${kings}.`);
  if (!end && Math.abs(devW - devB) >= 2) say.push(`${devW > devB ? 'White' : 'Black'} has more pieces out in the fight.`);
  say.push(...structure.slice(0, 2));
  if (score) {
    const w = Math.round(scoreToWin(score));
    const side = w >= 50 ? 'White' : 'Black';
    say.push(w >= 45 && w <= 55 ? `Overall, this is dead even (${formatScore(score)}) — it's anyone's game.`
      : w >= 72 || w <= 28 ? `${side} is clearly in the driver's seat here (${formatScore(score)}).`
        : `I'd give a slight edge to ${side} here (${formatScore(score)}).`);
  }
  if (ideas.length) say.push(`${student ? 'Your' : `${colorWord(color)}'s`} plan: ${ideas[0].text}.${ideas[1] ? ` After that, ${ideas[1].text}.` : ''}`);
  const mv = best?.uci && color === sideToMove(fen) ? tryMove(new Chess(fen), best.uci) : null;
  if (mv) {
    const why = goodMoveReason(fen, mv, best.pv || [best.uci], score);
    say.push(`I'd start with ${mv.san}${why ? `, which ${why.text}` : ''}.`);
  }
  return { text: say.join(' '), items, plans: ideas };
}

// --- speech -----------------------------------------------------------------

const PIECE_WORD = { N: 'knight', B: 'bishop', R: 'rook', Q: 'queen', K: 'king' };

export function spokenSan(san, color) {
  let s = san.replace(/[+#]+$/, '');
  const isMate = /#$/.test(san);
  const isCheck = !isMate && /\+$/.test(san);
  let spoken;

  if (s === 'O-O') {
    spoken = 'castles kingside';
  } else if (s === 'O-O-O') {
    spoken = 'castles queenside';
  } else {
    let promotion = null;
    const promoMatch = s.match(/=([NBRQ])$/);
    if (promoMatch) {
      promotion = promoMatch[1];
      s = s.slice(0, -2);
    }
    const pieceMatch = s.match(/^([NBRQK])/);
    const isCapture = s.includes('x');
    if (pieceMatch) {
      const pieceWord = PIECE_WORD[pieceMatch[1]];
      const rest = s.slice(1).replace('x', '');
      spoken = isCapture ? `${pieceWord} takes ${rest}` : `${pieceWord} to ${rest}`;
    } else if (isCapture) {
      const [file, dest] = s.split('x');
      spoken = `${file} takes ${dest}`;
    } else {
      spoken = s;
    }
    if (promotion) spoken += ` promoting to ${PIECE_WORD[promotion].toLowerCase()}`;
  }
  if (isMate) spoken += ' checkmate';
  else if (isCheck) spoken += ' check';
  return spoken;
}
