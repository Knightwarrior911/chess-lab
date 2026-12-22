// analysis.js — win% math, chess.com-style move classification, full-game review.
import { Chess } from '/js/vendor/chess.js';
import { Engine, scoreToWin } from '/js/engine.js';
import { explainMove } from '/js/explain.js';
import { see } from '/js/tactics.js';

export const KINDS = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'inaccuracy', 'mistake', 'miss', 'blunder'];
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

function splitUci(uci) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined };
}
function sideToMove(fen) {
  return fen.split(' ')[1] === 'b' ? 'b' : 'w';
}
function applyUci(fen, uci) {
  const chess = new Chess(fen);
  const { from, to, promotion } = splitUci(uci);
  chess.move({ from, to, promotion });
  return chess.fen();
}

// The engine cannot search a position with no legal moves; when a move itself ends the game,
// substitute the known outcome instead of asking it to analyse a dead position.
function terminalEval(fen) {
  const chess = new Chess(fen);
  if (chess.isCheckmate()) {
    // chess.turn() is whoever is now mated; the other side delivered it.
    return { mate: chess.turn() === 'b' ? 1 : -1 };
  }
  if (chess.isDraw()) {
    return { cp: 0 };
  }
  return null;
}

export function winPct(score, color) {
  const white = scoreToWin(score);
  return color === 'w' ? white : 100 - white;
}

function moverCp(score, mover) {
  if (!score || score.mate != null) return null;
  return mover === 'w' ? score.cp : -score.cp;
}

function moverMateOf(score, mover) {
  if (!score || score.mate == null) return null;
  return mover === 'w' ? score.mate : -score.mate;
}

function baseKindFromLoss(loss, { cpLoss = null, wpBest = 50, wpPlayed = 50, mateBefore = null, mateAfter = null } = {}) {
  // Forced mate before & still forced mate after (e.g. mate in 2 -> mate in 4): never a blunder or mistake.
  if (mateBefore != null && mateBefore > 0 && mateAfter != null && mateAfter > 0) {
    if (mateAfter <= mateBefore) return 'best';
    return mateAfter - mateBefore <= 1 ? 'excellent' : 'good';
  }
  if (loss <= 0) return 'best';
  // Already completely winning and still completely winning (+8 -> +5, or mate -> +6):
  if (wpBest >= 93 && wpPlayed >= 88) {
    if (mateBefore != null && mateBefore > 0 && mateAfter == null) return 'inaccuracy';
    return loss <= 0.03 ? 'excellent' : 'good';
  }
  // Already dead lost and still dead lost (-7 -> -9): don't spam "blunder" unless walking into immediate mate.
  if (wpBest <= 7 && wpPlayed <= 7) {
    if (mateAfter != null && mateAfter < 0 && mateAfter >= -2 && (mateBefore == null || mateBefore < -3)) return 'blunder';
    return loss <= 0.03 ? 'good' : 'inaccuracy';
  }
  // Guard against shallow-search centipawn noise in equal positions (e.g. 35cp diff crossing 5% win%).
  if (cpLoss != null && mateBefore == null && mateAfter == null) {
    if (cpLoss < 45) return loss <= 0.02 ? 'excellent' : 'good';
    if (loss <= 0.02) return 'excellent';
    if (loss <= 0.06 || cpLoss < 65) return 'good';
    if (loss <= 0.12 || cpLoss < 120) return 'inaccuracy';
    if (loss <= 0.22 || cpLoss < 220) return 'mistake';
    return 'blunder';
  }
  if (loss <= 0.02) return 'excellent';
  if (loss <= 0.06) return 'good';
  if (loss <= 0.12) return 'inaccuracy';
  if (loss <= 0.22) return 'mistake';
  return 'blunder';
}

function wpBucket(wp) {
  return wp < 40 ? 'losing' : wp > 60 ? 'winning' : 'drawn';
}

// A real sacrifice: a piece (not a pawn) is left where the opponent wins material by taking it,
// net of anything the move itself captured.
function isSacrifice(fenBefore, uci) {
  try {
    const chess = new Chess(fenBefore);
    const mv = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    if (mv.piece === 'p' && !mv.promotion) return false;
    const captured = mv.captured ? { p: 100, n: 320, b: 330, r: 500, q: 900 }[mv.captured] : 0;
    return see(chess.fen(), mv.to) - captured >= 150;
  } catch {
    return false;
  }
}

// Only-moves that any player finds (taking a free piece, the sole legal reply, mate in one)
// are not "great" — chess.com reserves that badge for hard-to-find moves.
const CAPTURE_VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
function isObvious(fenBefore, uci) {
  try {
    const chess = new Chess(fenBefore);
    if (chess.moves().length <= 2) return true;
    const mv = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    if (chess.isCheckmate()) return true;
    return !!mv.captured && see(fenBefore, mv.to) >= CAPTURE_VALUE[mv.captured] - 50;
  } catch {
    return false;
  }
}

export function classify({ played, best, evalBefore, evalAfter, secondBestEval, fenBefore, isBook, prevOpponentClass }) {
  const mover = sideToMove(fenBefore);
  const wpBest = winPct(evalBefore, mover);
  const wpPlayed = winPct(evalAfter, mover);
  const loss = Math.max(0, (wpBest - wpPlayed) / 100);
  const cpBefore = moverCp(evalBefore, mover);
  const cpAfter = moverCp(evalAfter, mover);
  const cpLoss = cpBefore != null && cpAfter != null ? Math.max(0, cpBefore - cpAfter) : null;
  const mateBefore = moverMateOf(evalBefore, mover);
  const mateAfter = moverMateOf(evalAfter, mover);

  let kind = played && best && played === best ? 'best' : baseKindFromLoss(loss, { cpLoss, wpBest, wpPlayed, mateBefore, mateAfter });

  if (kind === 'best' || kind === 'excellent') {
    const mateIn = evalBefore?.mate != null ? (mover === 'w' ? evalBefore.mate : -evalBefore.mate) : null;
    const matingSac = mateIn != null && mateIn >= 2;
    if (played && isSacrifice(fenBefore, played) && wpPlayed >= 50 && (wpBest < 97 || matingSac)) {
      kind = 'brilliant';
    } else {
      const onlyMove = secondBestEval != null && wpBest - winPct(secondBestEval, mover) >= 15;
      const b1 = wpBucket(wpBest), b2 = wpBucket(wpPlayed);
      const swing = (b1 === 'losing' && (b2 === 'drawn' || b2 === 'winning')) || (b1 === 'drawn' && b2 === 'winning');
      if ((onlyMove || swing) && wpBest < 92 && !(played && isObvious(fenBefore, played))) kind = 'great';
    }
  }

  if (isBook && kind !== 'blunder' && kind !== 'brilliant' && kind !== 'great') {
    kind = 'book';
  }

  if ((prevOpponentClass === 'mistake' || prevOpponentClass === 'blunder') && loss >= 0.1 && (loss <= 0.25 || wpPlayed >= 45) && kind !== 'brilliant' && kind !== 'great') {
    kind = 'miss';
  }

  return kind;
}

export async function evaluateMove(fenBefore, uci, { depth = 12, isBook } = {}) {
  const engine = Engine.shared();
  const before = await engine.analyse(fenBefore, { depth, multipv: 2 });
  const mover = sideToMove(fenBefore);
  const bestLine = before.lines[0];
  const secondLine = before.lines[1];
  const fenAfter = applyUci(fenBefore, uci);
  const terminal = terminalEval(fenAfter);
  const afterLine = terminal ? null : (await engine.analyse(fenAfter, { depth, multipv: 1 })).lines[0];
  const evalAfter = terminal || afterLine.score;

  const evalBefore = bestLine.score;
  const best = { uci: bestLine.pv[0], san: bestLine.san[0], pv: bestLine.pv, score: evalBefore };

  const kind = classify({
    played: uci,
    best: best.uci,
    evalBefore,
    evalAfter,
    secondBestEval: secondLine ? secondLine.score : null,
    fenBefore,
    isBook,
  });

  const wpLoss = Math.max(0, (winPct(evalBefore, mover) - winPct(evalAfter, mover)) / 100);
  const explanation = explainMove({
    fenBefore, uci, kind, best, evalBefore, evalAfter, color: mover,
    replyPv: afterLine?.pv || [], secondBest: secondLine ? secondLine.score : null,
  });

  return { kind, evalBefore, evalAfter, best, wpLoss, explanation };
}

function accuracyForMove(wpBefore, wpAfter) {
  const diff = Math.max(0, wpBefore - wpAfter);
  const acc = 103.1668 * Math.exp(-0.04354 * diff) - 3.1669;
  return Math.min(100, Math.max(0, acc));
}

function harmonicMean(arr) {
  if (!arr.length) return 100;
  const sum = arr.reduce((s, v) => s + 1 / Math.max(v, 0.1), 0);
  return arr.length / sum;
}

function computeAccuracy(moves) {
  const byColor = { white: [], black: [] };
  for (const m of moves) {
    const wpBefore = winPct(m.evalBefore, m.color);
    const wpAfter = winPct(m.evalAfter, m.color);
    byColor[m.color === 'w' ? 'white' : 'black'].push(accuracyForMove(wpBefore, wpAfter));
  }
  const weightedMean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 100);
  const combined = (arr) => (arr.length ? (harmonicMean(arr) + weightedMean(arr)) / 2 : 100);
  return {
    white: Math.round(combined(byColor.white) * 10) / 10,
    black: Math.round(combined(byColor.black) * 10) / 10,
  };
}

function computeCounts(moves) {
  const counts = { white: {}, black: {} };
  for (const kind of KINDS) {
    counts.white[kind] = 0;
    counts.black[kind] = 0;
  }
  for (const m of moves) {
    const side = m.color === 'w' ? 'white' : 'black';
    counts[side][m.kind] = (counts[side][m.kind] || 0) + 1;
  }
  return counts;
}

const ACC_RATING_ANCHORS = [
  [0, 100], [50, 400], [60, 800], [70, 1200], [80, 1600], [90, 2100], [95, 2700], [98, 3000], [100, 3200],
];
function ratingFromAccuracy(acc) {
  const pts = ACC_RATING_ANCHORS;
  if (acc <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (acc <= pts[i][0]) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
      const t = (acc - x0) / (x1 - x0);
      return Math.round(y0 + t * (y1 - y0));
    }
  }
  return pts[pts.length - 1][1];
}

function findKeyMoments(moves) {
  const notable = [];
  for (const m of moves) {
    const wpBeforeWhite = winPct(m.evalBefore, 'w');
    const wpAfterWhite = winPct(m.evalAfter, 'w');
    const swing = Math.abs(wpAfterWhite - wpBeforeWhite);
    if (['blunder', 'mistake', 'miss', 'brilliant', 'great'].includes(m.kind) || swing >= 15) {
      notable.push({ ply: m.ply, swing });
    }
  }
  notable.sort((a, b) => b.swing - a.swing);
  return notable.slice(0, 10).map((n) => n.ply).sort((a, b) => a - b);
}

export async function reviewGame({ moves, startFen = START_FEN, depth = 12, movetime, onProgress, signal } = {}) {
  const engine = Engine.shared();
  const chess = new Chess(startFen);
  const n = moves.length;
  const results = [];
  let prevAnalysis = await engine.analyse(chess.fen(), { depth: Math.min(depth, 10), movetime, multipv: 2 });
  let prevOpponentClass = null;
  let prevWasBook = true;
  let prevMove = null;
  const evalGraph = [winPct(prevAnalysis.lines[0].score, 'w')];

  let catalogMod = null;
  try {
    catalogMod = await import('/js/catalog.js');
  } catch {
    catalogMod = null;
  }

  for (let i = 0; i < n; i++) {
    if (signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }
    const san = moves[i];
    const fenBefore = chess.fen();
    const mover = chess.turn();
    const moveObj = chess.move(san);
    const uci = moveObj.from + moveObj.to + (moveObj.promotion || '');
    const fenAfter = chess.fen();

    const bestLineBefore = prevAnalysis.lines[0];
    const secondLineBefore = prevAnalysis.lines[1];
    const evalBefore = bestLineBefore.score;

    let isBook = false;
    if (catalogMod && i < 30 && catalogMod.isBookPosition) {
      try {
        isBook = await catalogMod.isBookPosition(fenAfter);
      } catch {
        isBook = false;
      }
    }

    const terminal = terminalEval(fenAfter);
    // Confirmed opening book moves don't need full deep multipv=2 search — keeps review fast with identical accuracy.
    const fastBook = isBook && prevWasBook && i < 16;
    const stepDepth = fastBook ? Math.min(depth, 8) : depth;
    const stepTime = fastBook && movetime ? Math.min(movetime, 200) : movetime;
    const stepMultipv = fastBook ? 1 : 2;
    const analysisAfter = terminal
      ? { lines: [{ score: terminal, pv: [], san: [] }] }
      : await engine.analyse(fenAfter, { depth: stepDepth, movetime: stepTime, multipv: stepMultipv });
    const evalAfter = analysisAfter.lines[0].score;
    prevWasBook = isBook;

    const best = { uci: bestLineBefore.pv[0], san: bestLineBefore.san[0], pv: bestLineBefore.pv };
    const kind = classify({
      played: uci,
      best: best.uci,
      evalBefore,
      evalAfter,
      secondBestEval: secondLineBefore ? secondLineBefore.score : null,
      fenBefore,
      isBook,
      prevOpponentClass,
    });

    const wpLoss = Math.max(0, (winPct(evalBefore, mover) - winPct(evalAfter, mover)) / 100);
    const explanation = explainMove({
      fenBefore, uci, kind, best, evalBefore, evalAfter, color: mover,
      replyPv: analysisAfter.lines[0].pv || [], secondBest: secondLineBefore ? secondLineBefore.score : null, prev: prevMove,
    });
    prevMove = moveObj;

    results.push({
      ply: i + 1,
      color: mover,
      san: moveObj.san,
      uci,
      fenBefore,
      fenAfter,
      evalBefore,
      evalAfter,
      best,
      replyPv: analysisAfter.lines[0].pv || [],
      kind,
      wpLoss,
      explanation,
    });

    evalGraph.push(winPct(evalAfter, 'w'));
    prevOpponentClass = kind;
    prevAnalysis = analysisAfter;
    if (onProgress) onProgress(i + 1, n);
  }

  const accuracy = computeAccuracy(results);
  const counts = computeCounts(results);
  const rating = { white: ratingFromAccuracy(accuracy.white), black: ratingFromAccuracy(accuracy.black) };
  const keyMoments = findKeyMoments(results);

  let opening = null;
  // Opening names come from move sequences from the standard start; a custom start has none.
  if (catalogMod && catalogMod.identify && new Chess(startFen).fen() === START_FEN) {
    try {
      opening = await catalogMod.identify(moves);
    } catch {
      opening = null;
    }
  }

  return { moves: results, accuracy, counts, rating, evalGraph, keyMoments, opening };
}
