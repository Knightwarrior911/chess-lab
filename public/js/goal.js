// /js/goal.js — rules for playing a position out to a goal (drills and lesson exercises).
// Pure functions: the game screen asks them after every move whether the goal is reached or gone.

export const GOAL_LABEL = { mate: 'Checkmate', win: 'Win', draw: 'Hold the draw', promote: 'Promote a pawn', solid: 'Stay solid' };

/** A 'solid' drill fails once the student stands this much (centipawns) below level, or below a start that was already worse. */
const SOLID_DROP = 150;

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

function materialLead(chess, color) {
  let d = 0;
  for (const row of chess.board()) for (const p of row) if (p) d += (p.color === color ? 1 : -1) * VALUE[p.type];
  return d;
}

/** White-POV engine score → centipawns for `color` (mates count as ±10000 less the distance). */
function cpFor(score, color) {
  if (!score) return null;
  const white = score.mate != null ? (score.mate > 0 ? 1 : -1) * (10000 - Math.abs(score.mate) * 10) : score.cp;
  return color === 'w' ? white : -white;
}

function drawReason(c) {
  if (c.isStalemate()) return 'Stalemate';
  if (c.isInsufficientMaterial()) return 'Insufficient material';
  if (c.isThreefoldRepetition()) return 'Threefold repetition';
  return '50-move rule';
}

/** The game itself is over: checkmate or a draw. → {ok, text} | null */
export function goalAtGameEnd(goal, chess, color) {
  if (chess.isCheckmate()) return chess.turn() === color ? { ok: false, text: 'You were checkmated.' } : { ok: true, text: 'Checkmate!' };
  if (!chess.isDraw()) return null;
  return goal === 'draw' || goal === 'solid'
    ? { ok: true, text: `${drawReason(chess)}: you held the draw.` }
    : { ok: false, text: `${drawReason(chess)}: that is only a draw.` };
}

/**
 * After the student's move. start: chess.js at the starting position; score and startScore: engine scores now
 * and at the start; prevScore: after the student's previous move; moves: how many the student has made.
 * → {ok, text} | null
 */
export function goalAfterStudent(goal, { chess, start, color, score, prevScore, startScore, moves }) {
  const cp = cpFor(score, color);
  if (cp == null) return null;
  const lead = materialLead(chess, color);
  const startLead = materialLead(start, color);
  if (goal === 'win' && ((cp >= 500 && lead >= Math.max(4, startLead + 3)) || (cp >= 750 && moves >= 4))) {
    return { ok: true, text: 'Decisive advantage: that position is a clean win.' };
  }
  if (goal === 'solid' && cp < Math.min(0, cpFor(startScore, color) ?? 0) - SOLID_DROP) {
    return { ok: false, text: 'That move let your opponent take over.' };
  }
  if (goal === 'draw' && cp <= -500 && -lead >= Math.max(5, -startLead + 3)) {
    return { ok: false, text: 'Your opponent has broken through, and that position is lost.' };
  }
  // A won position that reads dead level after two of the student's moves in a row will not be won any more.
  const level = (s) => s && s.mate == null && Math.abs(s.cp) <= 30;
  if ((goal === 'win' || goal === 'promote') && (cpFor(startScore, color) ?? 0) >= 150 && level(score) && level(prevScore)) {
    return { ok: false, text: 'The win has slipped away. This is a draw now.' };
  }
  return null;
}

/** After the opponent's reply. last: the student's move before it. → {ok, text} | null */
export function goalAfterReply(goal, { chess, color, last, reply, moves, maxMoves }) {
  if (goal === 'promote') {
    if (last?.promotion) {
      return reply.to === last.to
        ? { ok: false, text: 'You promoted, but the new piece was captured straight away.' }
        : { ok: true, text: 'Promoted, and the new piece is safe.' };
    }
    if (!chess.findPiece({ type: 'p', color }).length) return { ok: false, text: 'Your last pawn is gone, so there is nothing left to promote.' };
  }
  if (moves < maxMoves) return null;
  if (goal === 'solid') return { ok: true, text: `${maxMoves} moves without a serious mistake. That is how these games are won.` };
  return goal === 'draw'
    ? { ok: true, text: `You survived ${maxMoves} moves, so the draw is secured.` }
    : { ok: false, text: `Out of moves. The goal had to be reached within ${maxMoves} moves.` };
}
