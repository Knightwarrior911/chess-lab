// explain.js — the coach's brain. Rule-based (no LLM). Produces concrete, square/piece-specific
// commentary from SEE, attacker/defender maps, null-move threat detection and PV motif scanning.
import { Chess } from '/js/vendor/chess.js';
import { scoreToWin, formatScore } from '/js/engine.js';

const PIECE_VALUES = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
const PIECE_NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const DIRS = {
  b: [[1, 1], [1, -1], [-1, 1], [-1, -1]],
  r: [[1, 0], [-1, 0], [0, 1], [0, -1]],
  q: [[1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]],
};

function pieceName(type) {
  return PIECE_NAMES[type] || type;
}
function colorWord(c) {
  return c === 'w' ? 'White' : 'Black';
}
function splitUci(uci) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined };
}
function sideToMove(fen) {
  return fen.split(' ')[1] === 'b' ? 'b' : 'w';
}
function opponentOf(color) {
  return color === 'w' ? 'b' : 'w';
}
function withTurn(fen, color) {
  const parts = fen.split(' ');
  if (parts[1] !== color) parts[3] = '-'; // an en-passant square is only valid for the original side to move
  parts[1] = color;
  return parts.join(' ');
}
function fileOf(square) {
  return square.charCodeAt(0) - 97;
}
function rankOf(square) {
  return parseInt(square[1], 10);
}
function squareAt(file, rank) {
  return String.fromCharCode(97 + file) + rank;
}
function findKingSquare(chess, color) {
  const sq = chess.findPiece({ type: 'k', color });
  return sq[0] || null;
}
function tryMove(chess, uci) {
  const { from, to, promotion } = splitUci(uci);
  try {
    return chess.move({ from, to, promotion });
  } catch {
    return null;
  }
}

// --- SEE ------------------------------------------------------------------

// Exchange values: the king can only take last, and only when nothing recaptures (a king
// "capture" into a defended square is illegal, which the huge value makes a losing line).
const SEE_VALUES = { ...PIECE_VALUES, k: 20000 };

function leastValuableAttacker(chess, square, color) {
  const attackers = chess.attackers(square, color);
  if (!attackers.length) return null;
  let best = null;
  let bestValue = Infinity;
  for (const sq of attackers) {
    const piece = chess.get(sq);
    const v = SEE_VALUES[piece.type];
    if (v < bestValue) {
      bestValue = v;
      best = sq;
    }
  }
  return best;
}

// Static exchange evaluation for the side to move capturing on `square`, in centipawns.
// Verifies the initial capture is actually legal (so pinned pieces are not treated as free attackers).
export function see(fen, square) {
  const chess = new Chess(fen);
  const target = chess.get(square);
  if (!target) return 0;
  // Require at least one legal capture onto `square` so absolute pins / check obligations are respected.
  let legalCaps;
  try {
    legalCaps = chess.moves({ verbose: true }).filter((m) => m.to === square && m.captured);
  } catch {
    legalCaps = [];
  }
  if (!legalCaps.length) return 0;
  // Start with the least valuable LEGAL attacker on the first ply.
  legalCaps.sort((a, b) => SEE_VALUES[a.piece] - SEE_VALUES[b.piece]);
  const first = legalCaps[0];
  const gain = [PIECE_VALUES[target.type]];
  let side = chess.turn();
  let d = 1;
  gain[1] = SEE_VALUES[first.piece];
  chess.remove(first.from);
  chess.remove(square);
  chess.put({ type: first.piece, color: side }, square);
  side = opponentOf(side);
  while (true) {
    const attackerSq = leastValuableAttacker(chess, square, side);
    if (!attackerSq) break;
    const attackerPiece = chess.get(attackerSq);
    d++;
    // gain[d] is the value of the piece now occupying `square` (the attacker that just moved
    // in), i.e. what the *next* capturer would win — not the piece it just captured (that value
    // is already recorded at gain[d-1]).
    gain[d] = SEE_VALUES[attackerPiece.type];
    chess.remove(attackerSq);
    chess.remove(square);
    chess.put({ type: attackerPiece.type, color: attackerPiece.color }, square);
    side = opponentOf(side);
  }
  // Negamax resolve: each side along the capture chain may decline to recapture (stand pat),
  // so the net value at every ply is clamped at 0 relative to continuing.
  let result = 0;
  for (let i = d; i > 0; i--) {
    result = Math.max(0, gain[i - 1] - result);
  }
  return result;
}

export function hanging(fen, color) {
  const chess = new Chess(fen);
  const oppFen = withTurn(fen, opponentOf(color));
  const result = [];
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell || cell.color !== color || cell.type === 'k') continue;
      const value = see(oppFen, cell.square);
      if (value > 0) result.push({ square: cell.square, piece: cell.type, value });
    }
  }
  return result.sort((a, b) => b.value - a.value);
}

// What does the piece now sitting on `square` (of `color`) attack? Used for fork/discovered checks.
function attackedTargets(chess, square, color) {
  const tmp = new Chess(withTurn(chess.fen(), color));
  let moves;
  try {
    moves = tmp.moves({ square, verbose: true });
  } catch {
    moves = [];
  }
  return moves.filter((m) => m.captured).map((m) => ({ square: m.to, piece: m.captured }));
}

function attackedValuableTargets(chess, square, color) {
  return attackedTargets(chess, square, color).filter((t) => PIECE_VALUES[t.piece] >= 300 || t.piece === 'k');
}

function detectPinOrSkewer(chess, square, color) {
  const piece = chess.get(square);
  if (!piece) return null;
  const dirs = DIRS[piece.type];
  if (!dirs) return null;
  const f0 = fileOf(square), r0 = rankOf(square);
  for (const [df, dr] of dirs) {
    let f = f0 + df, r = r0 + dr;
    const hits = [];
    while (f >= 0 && f < 8 && r >= 1 && r <= 8) {
      const sq = squareAt(f, r);
      const cell = chess.get(sq);
      if (cell) {
        hits.push({ sq, cell });
        if (hits.length === 2) break;
      }
      f += df;
      r += dr;
    }
    if (hits.length === 2 && hits[0].cell.color !== color && hits[1].cell.color !== color) {
      const v1 = hits[0].cell.type === 'k' ? Infinity : PIECE_VALUES[hits[0].cell.type];
      const v2 = hits[1].cell.type === 'k' ? Infinity : PIECE_VALUES[hits[1].cell.type];
      if (v2 > v1) {
        return { type: 'pin', front: hits[0], back: hits[1] };
      }
      if (v1 > v2) {
        return { type: 'skewer', front: hits[0], back: hits[1] };
      }
    }
  }
  return null;
}

function isBackRankMate(chess) {
  const matedColor = chess.turn();
  const kingSq = findKingSquare(chess, matedColor);
  if (!kingSq) return false;
  const backRank = matedColor === 'w' ? 1 : 8;
  if (rankOf(kingSq) !== backRank) return false;
  const frontRank = matedColor === 'w' ? 2 : 7;
  const file = fileOf(kingSq);
  let total = 0, blocked = 0;
  for (const df of [-1, 0, 1]) {
    const f = file + df;
    if (f < 0 || f > 7) continue;
    total++;
    const cell = chess.get(squareAt(f, frontRank));
    if (cell && cell.color === matedColor) blocked++;
  }
  return total > 0 && blocked === total;
}

function detectTrappedPiece(chess) {
  const color = chess.turn();
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell || cell.color !== color || cell.type === 'p' || cell.type === 'k') continue;
      const attackedBy = chess.attackers(cell.square, opponentOf(color));
      if (!attackedBy.length) continue;
      let moves;
      try {
        moves = chess.moves({ square: cell.square, verbose: true });
      } catch {
        moves = [];
      }
      const hasSafe = moves.some((m) => {
        const copy = new Chess(chess.fen());
        try {
          copy.move({ from: m.from, to: m.to, promotion: m.promotion });
        } catch {
          return false;
        }
        const stillAttacked = copy.attackers(m.to, opponentOf(color)).some((a) => {
          const p = copy.get(a);
          return p && PIECE_VALUES[p.type] <= PIECE_VALUES[cell.type];
        });
        return !stillAttacked;
      });
      if (!hasSafe) return { square: cell.square, piece: cell.type };
    }
  }
  return null;
}

export function motifs(fen, pv) {
  if (!pv || !pv.length) return [];
  const chess = new Chess(fen);
  const found = new Set();

  for (const uci of pv) {
    const mover = chess.turn();
    const beforeFen = chess.fen();
    const moveObj = tryMove(chess, uci);
    if (!moveObj) break;
    const afterFen = chess.fen();

    if (moveObj.isPromotion()) found.add('promotion');

    if (chess.isCheckmate()) {
      found.add('mateThreat');
      if (isBackRankMate(chess)) found.add('backRankMate');
    } else if (chess.isCheck()) {
      const kingSq = findKingSquare(chess, chess.turn());
      const checkers = chess.attackers(kingSq, mover);
      if (checkers.length >= 2) found.add('doubleCheck');
      else if (checkers.length === 1 && !checkers.includes(moveObj.to)) found.add('discoveredAttack');
    }

    const forkTargets = attackedValuableTargets(chess, moveObj.to, mover);
    if (forkTargets.length >= 2) found.add('fork');

    if (['b', 'r', 'q'].includes(moveObj.piece)) {
      const ps = detectPinOrSkewer(chess, moveObj.to, mover);
      if (ps) found.add(ps.type);
    }

    if (!found.has('discoveredAttack')) {
      const beforeChess = new Chess(beforeFen);
      for (const row of chess.board()) {
        for (const cell of row) {
          if (!cell || cell.color !== mover || cell.square === moveObj.to) continue;
          if (!['b', 'r', 'q'].includes(cell.type)) continue;
          const after = attackedValuableTargets(chess, cell.square, mover);
          if (!after.length) continue;
          const before = attackedValuableTargets(beforeChess, cell.square, mover);
          if (after.length > before.length) {
            found.add('discoveredAttack');
            break;
          }
        }
      }
    }

    if (moveObj.captured) {
      const removedDefenderCheck = hanging(afterFen, opponentOf(mover));
      if (removedDefenderCheck.length) found.add('deflection');
    }

    const hangingAfter = hanging(afterFen, opponentOf(mover));
    if (hangingAfter.length) found.add('hangingPiece');
  }

  const trapped = detectTrappedPiece(chess);
  if (trapped) found.add('trappedPiece');

  return Array.from(found);
}

// --- material / structural description ------------------------------------

function materialCount(board) {
  const counts = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const row of board) {
    for (const cell of row) {
      if (cell && cell.type !== 'k') counts[cell.color][cell.type]++;
    }
  }
  return counts;
}
function materialValue(c) {
  return c.p * 100 + c.n * 320 + c.b * 330 + c.r * 500 + c.q * 900;
}
const HOME_MINOR = { w: new Set(['b1', 'c1', 'f1', 'g1']), b: new Set(['b8', 'c8', 'f8', 'g8']) };
function developmentScore(board, color) {
  let developed = 0;
  for (const row of board) {
    for (const cell of row) {
      if (cell && cell.color === color && (cell.type === 'n' || cell.type === 'b') && !HOME_MINOR[color].has(cell.square)) {
        developed++;
      }
    }
  }
  return developed;
}
function kingSafetyDescription(chess) {
  const parts = [];
  for (const color of ['w', 'b']) {
    const kingSq = findKingSquare(chess, color);
    const castledSquares = color === 'w' ? ['g1', 'c1'] : ['g8', 'c8'];
    const homeSq = color === 'w' ? 'e1' : 'e8';
    let desc;
    if (kingSq && castledSquares.includes(kingSq)) desc = 'has castled';
    else if (kingSq === homeSq) {
      const rights = chess.getCastlingRights(color);
      desc = rights.k || rights.q ? 'can still castle' : 'has lost castling rights';
    } else desc = 'king has moved';
    parts.push(`${colorWord(color)} ${desc}`);
  }
  return parts.join(', ');
}
function pawnsByFile(board, color) {
  const files = Array.from({ length: 8 }, () => []);
  for (const row of board) {
    for (const cell of row) {
      if (cell && cell.type === 'p' && cell.color === color) {
        files[fileOf(cell.square)].push(rankOf(cell.square));
      }
    }
  }
  return files;
}
function fileLetter(f) {
  return String.fromCharCode(97 + f);
}
function pawnStructureReport(chess) {
  const board = chess.board();
  const wFiles = pawnsByFile(board, 'w');
  const bFiles = pawnsByFile(board, 'b');
  const notes = [];
  const isolated = { w: [], b: [] };
  const doubled = { w: [], b: [] };
  for (let f = 0; f < 8; f++) {
    if (wFiles[f].length > 1) doubled.w.push(fileLetter(f));
    if (bFiles[f].length > 1) doubled.b.push(fileLetter(f));
    if (wFiles[f].length > 0 && (f === 0 || wFiles[f - 1].length === 0) && (f === 7 || wFiles[f + 1].length === 0)) isolated.w.push(fileLetter(f));
    if (bFiles[f].length > 0 && (f === 0 || bFiles[f - 1].length === 0) && (f === 7 || bFiles[f + 1].length === 0)) isolated.b.push(fileLetter(f));
  }
  const passed = { w: [], b: [] };
  for (let f = 0; f < 8; f++) {
    for (const rank of wFiles[f]) {
      const blockedBy = [f - 1, f, f + 1].some((ff) => ff >= 0 && ff < 8 && bFiles[ff].some((r) => r > rank));
      if (!blockedBy) passed.w.push(fileLetter(f) + rank);
    }
    for (const rank of bFiles[f]) {
      const blockedBy = [f - 1, f, f + 1].some((ff) => ff >= 0 && ff < 8 && wFiles[ff].some((r) => r < rank));
      if (!blockedBy) passed.b.push(fileLetter(f) + rank);
    }
  }
  const backward = { w: backwardPawns(chess, 'w'), b: backwardPawns(chess, 'b') };
  if (isolated.w.length) notes.push(`White has an isolated pawn on the ${isolated.w.join(', ')}-file.`);
  if (isolated.b.length) notes.push(`Black has an isolated pawn on the ${isolated.b.join(', ')}-file.`);
  if (doubled.w.length) notes.push(`White has doubled pawns on the ${doubled.w.join(', ')}-file.`);
  if (doubled.b.length) notes.push(`Black has doubled pawns on the ${doubled.b.join(', ')}-file.`);
  if (passed.w.length) notes.push(`White has a passed pawn on ${passed.w.join(', ')}.`);
  if (passed.b.length) notes.push(`Black has a passed pawn on ${passed.b.join(', ')}.`);
  if (backward.w.length) notes.push(`White has a backward pawn on ${backward.w.join(', ')}.`);
  if (backward.b.length) notes.push(`Black has a backward pawn on ${backward.b.join(', ')}.`);
  return { summary: notes.length ? notes.join(' ') : 'No significant pawn weaknesses.', notes, isolated, doubled, passed, backward };
}
function backwardPawns(chess, color) {
  const board = chess.board();
  const own = [];
  for (const row of board) for (const cell of row) if (cell && cell.type === 'p' && cell.color === color) own.push(cell.square);
  const opp = opponentOf(color);
  const dir = color === 'w' ? 1 : -1;
  const result = [];
  for (const sq of own) {
    const file = fileOf(sq), rank = rankOf(sq);
    const stopRank = rank + dir;
    if (stopRank < 1 || stopRank > 8) continue;
    const stopSq = squareAt(file, stopRank);
    const hasSupportPotential = own.some((o) => {
      const of_ = fileOf(o), orank = rankOf(o);
      return Math.abs(of_ - file) === 1 && (color === 'w' ? orank <= rank : orank >= rank);
    });
    const stopAttackedByEnemyPawn = chess.attackers(stopSq, opp).some((a) => chess.get(a)?.type === 'p');
    if (!hasSupportPotential && stopAttackedByEnemyPawn) result.push(sq);
  }
  return result;
}
function bishopPairReport(board) {
  const bishops = { w: [], b: [] };
  for (const row of board) for (const cell of row) if (cell && cell.type === 'b') bishops[cell.color].push(cell.square);
  const parts = [];
  if (bishops.w.length >= 2) parts.push('White has the bishop pair.');
  if (bishops.b.length >= 2) parts.push('Black has the bishop pair.');
  return parts.join(' ') || null;
}
function openFilesReport(board) {
  const files = Array.from({ length: 8 }, () => ({ w: 0, b: 0 }));
  for (const row of board) for (const cell of row) if (cell && cell.type === 'p') files[fileOf(cell.square)][cell.color]++;
  const open = [];
  for (let f = 0; f < 8; f++) if (files[f].w === 0 && files[f].b === 0) open.push(`${fileLetter(f)}-file`);
  return open;
}

export function describePosition(fen, score) {
  const chess = new Chess(fen);
  const board = chess.board();
  const mat = materialCount(board);
  const matDiff = materialValue(mat.w) - materialValue(mat.b);
  const devW = developmentScore(board, 'w');
  const devB = developmentScore(board, 'b');
  const kingSafety = kingSafetyDescription(chess);
  const pawnReport = pawnStructureReport(chess);
  const bishopPair = bishopPairReport(board);
  const openFiles = openFilesReport(board);

  const items = [
    { label: 'Material', value: matDiff === 0 ? 'Even' : `${matDiff > 0 ? 'White' : 'Black'} +${(Math.abs(matDiff) / 100).toFixed(1)}` },
    { label: 'Development', value: `White ${devW}, Black ${devB} minor piece(s) developed` },
    { label: 'King safety', value: kingSafety },
    { label: 'Pawn structure', value: pawnReport.summary },
  ];
  if (bishopPair) items.push({ label: 'Bishop pair', value: bishopPair });
  if (openFiles.length) items.push({ label: 'Open files', value: openFiles.join(', ') });

  const sentences = [];
  sentences.push(matDiff === 0
    ? 'Material is level right now.'
    : `${matDiff > 0 ? 'White' : 'Black'} is ahead by ${(Math.abs(matDiff) / 100).toFixed(1)} in material.`);
  sentences.push(`${kingSafety}.`);
  if (devW !== devB) {
    sentences.push(`${devW > devB ? 'White' : 'Black'} has more pieces out in the fight.`);
  }
  if (pawnReport.notes.length) sentences.push(pawnReport.summary);
  if (bishopPair) sentences.push(bishopPair);
  if (openFiles.length) {
    sentences.push(`Notice the open ${openFiles.join(' and ')} — that's prime real estate for the rooks.`);
  }
  if (score) {
    const wpVal = Math.round(scoreToWin(score));
    if (wpVal >= 45 && wpVal <= 55) {
      sentences.push(`Overall, this is dead even (${formatScore(score)}) — it's anyone's game.`);
    } else if (wpVal >= 72 || wpVal <= 28) {
      sentences.push(`${wpVal >= 50 ? 'White' : 'Black'} is clearly in the driver's seat here (${formatScore(score)}).`);
    } else {
      sentences.push(`I'd give a slight edge to ${wpVal >= 50 ? 'White' : 'Black'} here (${formatScore(score)}).`);
    }
  }
  return { text: sentences.join(' '), items };
}

// --- threats ----------------------------------------------------------------

export function threats(fen) {
  const mover = sideToMove(fen);
  const opponent = opponentOf(mover);
  const chess = new Chess(fen);
  if (chess.inCheck()) {
    const king = findKingSquare(chess, mover);
    const checkers = king ? chess.attackers(king, opponent) : [];
    const names = checkers.map((sq) => `${pieceName(chess.get(sq).type)} on ${sq}`).join(' and ');
    return {
      text: `First things first — you're in check from the ${names}. Get your king to safety before anything else.`,
      arrows: checkers.map((sq) => ({ from: sq, to: king, color: 'r' })),
      marks: king ? [{ square: king, color: 'r' }] : [],
    };
  }
  const nullFen = withTurn(fen, opponent);
  const nullChess = new Chess(nullFen);
  let mateThreat = null;
  for (const m of nullChess.moves({ verbose: true })) {
    const copy = new Chess(nullFen);
    try {
      copy.move({ from: m.from, to: m.to, promotion: m.promotion });
    } catch {
      continue;
    }
    if (copy.isCheckmate()) {
      mateThreat = m;
      break;
    }
  }

  const hangingPieces = hanging(fen, mover);
  let text, arrows = [], marks = [], threatUci = null;
  if (mateThreat) {
    text = `Red alert! If ${colorWord(opponent)} gets a free turn, ${mateThreat.san} is checkmate. Let's shut that down right away.`;
    arrows = [{ from: mateThreat.from, to: mateThreat.to, color: 'r' }];
    threatUci = mateThreat.from + mateThreat.to + (mateThreat.promotion || '');
  } else if (hangingPieces.length) {
    const h = hangingPieces[0];
    text = pick([
      `Heads up — your ${pieceName(h.piece)} on ${h.square} is loose, and ${colorWord(opponent)} is ready to snatch it.`,
      `Careful here — ${colorWord(opponent)} has eyes on your ${pieceName(h.piece)} on ${h.square}. Make sure it's safe.`,
      `Watch your ${pieceName(h.piece)} on ${h.square} — it's hanging right now and ${colorWord(opponent)} can win it.`,
    ], fen);
    marks = hangingPieces.map((hp) => ({ square: hp.square, color: 'r' }));
    const capturer = leastValuableAttacker(nullChess, h.square, opponent);
    if (capturer) {
      const capMove = nullChess.moves({ square: capturer, verbose: true }).find((m) => m.to === h.square);
      if (capMove) {
        arrows = [{ from: capMove.from, to: capMove.to, color: 'r' }];
        threatUci = capMove.from + capMove.to + (capMove.promotion || '');
      }
    }
  } else {
    text = pick([
      "You're safe for the moment — no immediate threats on the board, so focus on your own plan.",
      "Nothing's hanging right now. Take a breath and look for how to improve your worst piece.",
      "No urgent fire to put out here — you've got time to build your position.",
    ], fen);
  }
  return { text, arrows, marks, threatUci };
}

// --- hints -------------------------------------------------------------------

export function hints(fen, best) {
  const chess = new Chess(fen);
  const { from, to } = splitUci(best.uci);
  const piece = chess.get(from);
  const pieceLabel = piece ? pieceName(piece.type) : 'piece';
  const moveObj = tryMove(new Chess(fen), best.uci);
  const reason = moveObj ? goodMoveReason(fen, moveObj, best.pv || [best.uci], best.score) : null;

  let idea = pick([
    'Pause and scan the board — start with checks, captures, and threats.',
    "There's a really nice move hiding here. Check your forcing options first.",
    'Take a quick look at your most active pieces — one of them has a strong job to do.',
  ], fen);
  if (reason?.tag === 'mate') idea = reason.n === 1 ? "Ooh — there's a checkmate right on the board! Can you spot it?" : `You've got a forced mate in ${reason.n} here. Follow the forcing checks!`;
  else if (reason?.tag === 'fork') idea = 'Look closely — you can set up a fork hitting two targets at once.';
  else if (reason?.tag === 'pin') idea = 'Notice how their pieces line up? Look for a pin toward the king or queen.';
  else if (reason?.tag === 'skewer') idea = 'Check the lines — there is a nasty skewer waiting here.';
  else if (reason?.tag === 'wins') idea = "You've got a chance to win material here. Look at what's loose.";
  else if (reason?.tag === 'save') idea = "Hold on — one of your pieces is in hot water. Rescue it first.";
  else if (reason?.tag === 'defend') idea = "Something in your camp is unprotected. Shore it up before attacking.";
  else if (reason?.tag === 'threat') idea = 'Look for an active move that asks your opponent a tough question.';
  else if (reason?.tag === 'castle') idea = "Your king's still sitting in the middle — think about king safety.";
  else if (reason?.tag === 'develop') idea = 'You still have a piece asleep on the back rank — invite it to the party.';
  else if (reason?.tag === 'centre') idea = 'Take charge of the centre squares here.';
  else if (reason?.tag === 'passer') idea = "That passed pawn is itching to march — give it a push!";
  else if (reason?.tag === 'king') idea = "It's endgame time — don't be shy, bring your king into the fight.";
  else if (reason?.tag === 'rookfile') idea = 'Rooks love open highways — see an open file you can grab?';
  else if (moveObj?.san.includes('+')) idea = "There's a sharp check available here — see which one causes real trouble.";

  const nudge2 = pick([
    `Take a closer look at your ${pieceLabel} on ${from}.`,
    `What if you put your ${pieceLabel} on ${from} to work?`,
    `Your ${pieceLabel} on ${from} is the star of this position.`,
  ], fen + from);

  const reveal3 = moveObj
    ? (reason ? `I'd go with ${moveObj.san} — it ${reason.text}.` : `Try ${moveObj.san} here.`)
    : `Play ${best.san || best.uci} here.`;

  return [
    { text: idea, marks: [] },
    { text: nudge2, marks: [{ square: from, color: 'y' }] },
    { text: reveal3, marks: [{ square: from, color: 'y' }], arrows: [{ from, to, color: 'g' }] },
  ];
}

// --- move explanation ----------------------------------------------------------

function pvToSan(fen, pv) {
  const chess = new Chess(fen);
  const sans = [];
  for (const uci of pv || []) {
    const mv = tryMove(chess, uci);
    if (!mv) break;
    sans.push(mv.san);
  }
  return sans;
}

// Deterministic variety: same position → same wording, different positions → different wording.
function pick(list, seed) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return list[h % list.length];
}

function moverMate(score, color) {
  if (!score || score.mate == null) return null;
  return color === 'w' ? score.mate : -score.mate;
}

function wp(score, color) {
  const w = scoreToWin(score);
  return color === 'w' ? w : 100 - w;
}

function materialBalance(chess, color) {
  const m = materialCount(chess.board());
  return materialValue(m[color]) - materialValue(m[opponentOf(color)]);
}

function isEndgame(chess) {
  const m = materialCount(chess.board());
  const nonPawn = (c) => c.n * 3 + c.b * 3 + c.r * 5 + c.q * 9;
  return (m.w.q === 0 && m.b.q === 0 && nonPawn(m.w) <= 13 && nonPawn(m.b) <= 13) || nonPawn(m.w) + nonPawn(m.b) <= 12;
}

// Play a PV and report what each side captured. Plays up to maxPlies, extending while captures or
// checks are still happening so the material count settles.
function lineOutcome(fen, pv, color, maxPlies = 6) {
  const chess = new Chess(fen);
  const start = materialBalance(chess, color);
  const captures = [];
  let i = 0;
  for (; i < (pv || []).length; i++) {
    const mv = tryMove(chess, pv[i]);
    if (!mv) break;
    if (mv.captured) captures.push({ by: mv.color, piece: mv.captured, square: mv.to, san: mv.san, ply: i });
    if ((i + 1 >= maxPlies && !mv.captured && !chess.isCheck()) || i >= maxPlies + 4) { i++; break; }
  }
  return { delta: materialBalance(chess, color) - start, captures, mate: chess.isCheckmate(), plies: i };
}

function promotionWord(p) {
  return { q: 'queen', r: 'rook', b: 'bishop', n: 'knight' }[p] || 'queen';
}

function isPassed(chess, square, color) {
  const f = fileOf(square);
  const r = rankOf(square);
  const opp = opponentOf(color);
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell || cell.type !== 'p' || cell.color !== opp) continue;
      const cf = fileOf(cell.square);
      const cr = rankOf(cell.square);
      if (Math.abs(cf - f) <= 1 && (color === 'w' ? cr > r : cr < r)) return false;
    }
  }
  return true;
}

function fileIsOpen(chess, file) {
  for (let r = 1; r <= 8; r++) {
    const c = chess.get(squareAt(file, r));
    if (c && c.type === 'p') return false;
  }
  return true;
}

function isCastle(moveObj) {
  return moveObj.flags.includes('k') || moveObj.flags.includes('q');
}

function uciOf(moveObj) {
  return moveObj.from + moveObj.to + (moveObj.promotion || '');
}

/**
 * Why is `moveObj` (a chess.js move from fenBefore) good? Returns {tag, text} where text completes
 * "Nf3 ___" (e.g. "develops your knight to an active square"), or null when nothing specific stands out.
 * `pv` should start with the move itself; `score` is the evaluation after playing it (White's view).
 */
function goodMoveReason(fenBefore, moveObj, pv, score) {
  const color = moveObj.color;
  const opp = opponentOf(color);
  const after = new Chess(fenBefore);
  after.move({ from: moveObj.from, to: moveObj.to, promotion: moveObj.promotion });
  const afterFen = after.fen();
  const fullmove = parseInt(fenBefore.split(' ')[5], 10) || 1;

  if (after.isCheckmate()) return { tag: 'mate', n: 1, text: 'is checkmate' };
  const mate = moverMate(score, color);
  if (mate != null && mate > 0) return { tag: 'mate', n: mate, text: `starts a forced mate in ${mate}` };
  if (moveObj.promotion) return { tag: 'promote', text: `promotes to a ${promotionWord(moveObj.promotion)}` };

  // Material actually won along the principal variation.
  const line = pv && pv[0] === uciOf(moveObj) ? pv : [uciOf(moveObj)];
  const out = lineOutcome(fenBefore, line, color);
  const won = out.captures.filter((c) => c.by === color && c.ply <= 4);
  const forksNow = attackedValuableTargets(after, moveObj.to, color);
  if (out.delta >= 200 && won.length) {
    const big = won.reduce((a, b) => (PIECE_VALUES[b.piece] > PIECE_VALUES[a.piece] ? b : a));
    if (moveObj.captured && big.ply === 0) return { tag: 'wins', text: `wins the ${pieceName(big.piece)} on ${big.square}` };
    if (forksNow.length >= 2) return { tag: 'fork', text: `forks the ${forksNow.slice(0, 2).map((t) => `${pieceName(t.piece)} on ${t.square}`).join(' and ')}` };
    if (['b', 'r', 'q'].includes(moveObj.piece)) {
      const ps = detectPinOrSkewer(after, moveObj.to, color);
      if (ps) {
        return {
          tag: ps.type,
          text: ps.type === 'pin'
            ? `pins the ${pieceName(ps.front.cell.type)} on ${ps.front.sq} and wins material`
            : `skewers the ${pieceName(ps.front.cell.type)} on ${ps.front.sq} and wins the ${pieceName(ps.back.cell.type)} behind it`,
        };
      }
    }
    return { tag: 'wins', text: `wins the ${pieceName(big.piece)} on ${big.square}` };
  }
  if (moveObj.captured && out.delta >= 80) return { tag: 'wins', text: `wins a ${pieceName(moveObj.captured)}` };

  // Tactics that bite even without immediate material.
  const realForks = forksNow.filter((t) => t.piece === 'k' || see(withTurn(afterFen, color), t.square) > 0);
  if (realForks.length >= 2) return { tag: 'fork', text: `forks the ${realForks.slice(0, 2).map((t) => `${pieceName(t.piece)} on ${t.square}`).join(' and ')}` };
  if (['b', 'r', 'q'].includes(moveObj.piece)) {
    const ps = detectPinOrSkewer(after, moveObj.to, color);
    // Only pins/skewers that matter: the pinned piece is not a pawn and the piece behind is worth more.
    if (ps && ps.type === 'pin' && ps.front.cell.type !== 'p' && (ps.back.cell.type === 'k' || PIECE_VALUES[ps.back.cell.type] > PIECE_VALUES[ps.front.cell.type])) {
      return { tag: 'pin', text: `pins the ${pieceName(ps.front.cell.type)} on ${ps.front.sq} to the ${pieceName(ps.back.cell.type)}` };
    }
    if (ps && ps.type === 'skewer' && (ps.front.cell.type === 'k' || PIECE_VALUES[ps.front.cell.type] >= 500) && ps.back.cell.type !== 'p') {
      return { tag: 'skewer', text: `skewers the ${pieceName(ps.front.cell.type)} on ${ps.front.sq}` };
    }
  }

  // Rescuing or defending material.
  const hangBefore = hanging(fenBefore, color).filter((x) => x.value >= 200);
  if (hangBefore.length) {
    const stillHanging = new Set(hanging(afterFen, color).map((x) => x.square));
    const moved = hangBefore.find((x) => x.square === moveObj.from);
    if (moved && !stillHanging.has(moveObj.to)) return { tag: 'save', text: `gets your ${pieceName(moved.piece)} out of danger` };
    const fixed = hangBefore.find((x) => x.square !== moveObj.from && !stillHanging.has(x.square));
    if (fixed && !moveObj.captured) return { tag: 'defend', text: `protects your ${pieceName(fixed.piece)} on ${fixed.square}` };
  }

  if (isCastle(moveObj)) return { tag: 'castle', text: 'tucks your king away and connects your rooks' };

  // A fresh threat: if the mover could move again, would they mate or win material?
  if (!after.isCheck()) {
    let threatened = null;
    try {
      const nullFen = withTurn(afterFen, color);
      const nc = new Chess(nullFen);
      for (const m of nc.moves({ verbose: true })) {
        const copy = new Chess(nullFen);
        copy.move({ from: m.from, to: m.to, promotion: m.promotion });
        if (copy.isCheckmate()) { threatened = { mate: true, san: m.san }; break; }
      }
      if (!threatened) {
        const before = new Set(hanging(fenBefore, opp).map((x) => x.square));
        const fresh = hanging(afterFen, opp).find((x) => x.value >= 200 && !before.has(x.square));
        if (fresh) threatened = { piece: fresh.piece, square: fresh.square };
      }
    } catch { /* unusual position: skip the threat test */ }
    if (threatened?.mate) return { tag: 'threat', text: `threatens ${threatened.san.replace('#', '')} with checkmate` };
    if (threatened) return { tag: 'threat', text: `attacks the ${pieceName(threatened.piece)} on ${threatened.square}` };
  } else {
    const kingSq = findKingSquare(after, opp);
    const checkers = kingSq ? after.attackers(kingSq, color) : [];
    if (checkers.length >= 2) return { tag: 'check', text: 'is a double check, so only the king can move' };
    if (checkers.length === 1 && !checkers.includes(moveObj.to)) return { tag: 'check', text: 'uncovers a discovered check' };
    return { tag: 'check', text: 'gives check and keeps the initiative' };
  }

  // Opening principles.
  if (fullmove <= 12) {
    if ((moveObj.piece === 'n' || moveObj.piece === 'b') && HOME_MINOR[color].has(moveObj.from)) {
      const active = /^[b-g][3-6]$/.test(moveObj.to) || ['b2', 'g2', 'b7', 'g7'].includes(moveObj.to);
      return { tag: 'develop', text: `develops your ${pieceName(moveObj.piece)}${active ? ' to an active square' : ''}` };
    }
    if (moveObj.piece === 'p' && ['c', 'd', 'e'].includes(moveObj.to[0]) && [4, 5].includes(rankOf(moveObj.to))) {
      return { tag: 'centre', text: 'stakes a claim in the centre' };
    }
  }
  if (moveObj.piece === 'r' && fileOf(moveObj.from) !== fileOf(moveObj.to) && fileIsOpen(after, fileOf(moveObj.to))) {
    return { tag: 'rookfile', text: `puts your rook on the open ${moveObj.to[0]}-file` };
  }
  if (moveObj.piece === 'r' && rankOf(moveObj.to) === (color === 'w' ? 7 : 2)) {
    return { tag: 'rookfile', text: 'puts your rook on the seventh rank' };
  }
  if (moveObj.piece === 'p' && isPassed(after, moveObj.to, color) && (color === 'w' ? rankOf(moveObj.to) >= 5 : rankOf(moveObj.to) <= 4)) {
    return { tag: 'passer', text: 'pushes your passed pawn closer to promotion' };
  }
  if (moveObj.piece === 'k' && isEndgame(after)) {
    const centreDist = (sq) => Math.max(Math.abs(fileOf(sq) - 3.5), Math.abs(rankOf(sq) - 4.5));
    if (centreDist(moveObj.to) < centreDist(moveObj.from)) return { tag: 'king', text: 'brings your king toward the action' };
  }
  if (moveObj.captured && materialBalance(after, color) >= 200 && out.delta >= -50) {
    return { tag: 'trade', text: 'trades pieces while you are ahead, which brings you closer to a win' };
  }
  return null;
}

/** Why is the played move bad? Uses the opponent's best reply line (replyPv) from the position after it. */
function badMoveReason(fenBefore, moveObj, replyPv, evalAfter) {
  const color = moveObj.color;
  const opp = opponentOf(color);
  const oppName = colorWord(opp);
  const after = new Chess(fenBefore);
  after.move({ from: moveObj.from, to: moveObj.to, promotion: moveObj.promotion });
  const afterFen = after.fen();
  const arrows = [];
  const marks = [];

  const oppMate = moverMate(evalAfter, opp);
  const reply = replyPv?.length ? tryMove(new Chess(afterFen), replyPv[0]) : null;
  if (reply) arrows.push({ from: reply.from, to: reply.to, color: 'r' });

  if (oppMate != null && oppMate > 0) {
    if (oppMate === 1 && reply) return { text: `it allows ${reply.san.replace('#', '')}, which is checkmate`, arrows, marks };
    return { text: `it allows a forced mate in ${oppMate}${reply ? `, starting with ${reply.san}` : ''}`, arrows, marks };
  }

  // Concrete NET material loss across [playedMove, ...replyPv] starting from fenBefore
  // (so an equal trade like Nxe5 dxe5 computes delta = 0 instead of falsely claiming a lost knight!).
  const fullOut = lineOutcome(fenBefore, [uciOf(moveObj), ...(replyPv || [])], color, 7);
  const replyOut = lineOutcome(afterFen, replyPv || [], color, 6);
  const lost = replyOut.captures.filter((c) => c.by === opp);
  if (fullOut.delta <= -180 && lost.length) {
    const big = lost.reduce((a, b) => (PIECE_VALUES[b.piece] > PIECE_VALUES[a.piece] ? b : a));
    marks.push({ square: big.square, color: 'r' });
    if (reply) {
      const replyAfter = new Chess(afterFen);
      replyAfter.move({ from: reply.from, to: reply.to, promotion: reply.promotion });
      const forked = attackedValuableTargets(replyAfter, reply.to, opp);
      if (forked.length >= 2 && !reply.captured) {
        return { text: `it walks into a fork — ${reply.san} hits your ${forked.slice(0, 2).map((t) => `${pieceName(t.piece)} on ${t.square}`).join(' and ')}`, arrows, marks };
      }
      if (['b', 'r', 'q'].includes(reply.piece) && !reply.captured) {
        const ps = detectPinOrSkewer(replyAfter, reply.to, opp);
        if (ps) return { text: `${reply.san} ${ps.type === 'pin' ? 'pins' : 'skewers'} your ${pieceName(ps.front.cell.type)} on ${ps.front.sq}, and you lose material`, arrows, marks };
      }
      if (reply.captured && big.ply === 0) {
        const defenders = after.attackers(big.square, color).length;
        const where = big.square === moveObj.to
          ? (defenders === 0 ? `your ${pieceName(moveObj.piece)} on ${big.square} is unprotected` : `your ${pieceName(moveObj.piece)} on ${big.square} loses material on capture`)
          : (defenders === 0 ? `your ${pieceName(big.piece)} on ${big.square} is left undefended` : `your ${pieceName(big.piece)} on ${big.square} is under-defended`);
        return { text: `${where}, and ${oppName} wins material with ${reply.san}`, arrows, marks };
      }
      return { text: `after ${reply.san}, ${oppName} wins your ${pieceName(big.piece)}`, arrows, marks };
    }
    return { text: `it loses your ${pieceName(big.piece)}`, arrows, marks };
  }
  if (fullOut.delta <= -80 && lost.length && reply) return { text: `it drops a pawn after ${reply.san}`, arrows, marks };

  // Only cite static hanging pieces when no replyPv exists OR when net material along
  // [moveObj, ...replyPv] actually loses material (never on an equal trade like Nxe5 dxe5!).
  const hangBeforeSet = new Set(hanging(fenBefore, color).map((x) => x.square));
  const hangNow = hanging(afterFen, color).filter((x) => x.value >= 200 && (x.square === moveObj.to || !hangBeforeSet.has(x.square) || reply?.to === x.square));
  const pvConfirmsLoss = !replyPv?.length || fullOut.delta <= -120;
  if (hangNow.length && pvConfirmsLoss) {
    const hp = hangNow[0];
    const defenders = after.attackers(hp.square, color).length;
    marks.push({ square: hp.square, color: 'r' });
    return {
      text: defenders === 0
        ? `it leaves your ${pieceName(hp.piece)} on ${hp.square} undefended`
        : `it leaves your ${pieceName(hp.piece)} on ${hp.square} vulnerable to a profitable capture`,
      arrows,
      marks,
    };
  }

  const fullmove = parseInt(fenBefore.split(' ')[5], 10) || 1;
  if (moveObj.piece === 'q' && fullmove <= 8 && !moveObj.captured && !after.isCheck() && developmentScore(after.board(), color) <= 1) {
    return { text: 'bringing the queen out this early lets your opponent develop with tempo by attacking her', arrows, marks };
  }
  if (moveObj.piece === 'k' && !isEndgame(after) && !isCastle(moveObj)) {
    return { text: 'moving the king gives up castling and leaves it exposed', arrows, marks };
  }
  if (moveObj.piece === 'p' && !isEndgame(after)) {
    const king = findKingSquare(after, color);
    const castled = king && ['a', 'b', 'c', 'g', 'h'].includes(king[0]);
    if (castled && Math.abs(fileOf(king) - fileOf(moveObj.to)) <= 1 && Math.abs(rankOf(king) - rankOf(moveObj.from)) <= 2) {
      return { text: 'pushing the pawns in front of your king weakens its shelter', arrows, marks };
    }
  }
  if (reply) {
    const replyReason = goodMoveReason(afterFen, reply, replyPv, evalAfter);
    if (replyReason && !['trade'].includes(replyReason.tag)) {
      return { text: `it lets ${oppName} play ${reply.san}, which ${replyReason.text}`, arrows, marks };
    }
    return { text: `it gives ${oppName} the chance to play ${reply.san}`, arrows, marks };
  }
  return { text: 'it lets your advantage slip', arrows, marks };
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

function capitalize(s) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/**
 * Coach commentary for a played move.
 * replyPv (optional): engine best line from the position AFTER the played move (opponent to move) —
 * used to explain why a bad move fails. secondBest (optional): score of the second-best move before.
 */
export function explainMove({ fenBefore, uci, kind, best, evalBefore, evalAfter, color, replyPv, secondBest }) {
  const played = tryMove(new Chess(fenBefore), uci);
  if (!played) return { text: '', short: SHORT[kind] || kind, arrows: [], marks: [] };
  const san = played.san;
  const moverColor = color || played.color;
  const seed = fenBefore + uci;
  const bestObj = best?.uci ? tryMove(new Chess(fenBefore), best.uci) : null;
  const bestSan = bestObj?.san || best?.san;
  const isBest = !!bestObj && uciOf(bestObj) === uciOf(played);
  const arrows = [];
  const marks = [];
  const parts = [];

  const playedReason = goodMoveReason(fenBefore, played, isBest ? best.pv : [uci, ...(replyPv || [])], isBest ? evalBefore : evalAfter);
  const bestReason = bestObj && !isBest ? goodMoveReason(fenBefore, bestObj, best.pv || [best.uci], evalBefore) : null;
  const bestPhrase = () => {
    if (!bestObj || isBest) return '';
    arrows.push({ from: bestObj.from, to: bestObj.to, color: 'g' });
    if (bestReason?.tag === 'mate') {
      return bestReason.n === 1 ? `${bestSan} would've been checkmate on the spot!` : `${bestSan} ${bestReason.text}.`;
    }
    if (bestReason) {
      return pick([
        `Instead, ${bestSan} was much cleaner — it ${bestReason.text}.`,
        `I'd have gone with ${bestSan} here — it ${bestReason.text}.`,
        `Next time look for ${bestSan}: it ${bestReason.text}.`,
        `You had ${bestSan} waiting on the board — it ${bestReason.text}.`,
      ], seed + 'bp');
    }
    return pick([
      `I'd have preferred ${bestSan} here.`,
      `${bestSan} would've kept things much tighter.`,
      `Next time, give ${bestSan} a look — it's stronger.`,
    ], seed + 'bs');
  };

  switch (kind) {
    case 'blunder':
    case 'mistake':
    case 'inaccuracy': {
      const why = badMoveReason(fenBefore, played, replyPv, evalAfter);
      if (kind !== 'inaccuracy') arrows.push(...why.arrows);
      marks.push(...why.marks);
      const intro = pick([
        `With ${san}, ${why.text}.`,
        `${san} runs into trouble — ${why.text}.`,
        `The problem with ${san} is that ${why.text}.`,
      ], seed + 'w');
      parts.push(pick(OPENERS[kind], seed), intro);
      const bp = bestPhrase();
      if (bp) parts.push(bp);
      break;
    }
    case 'miss': {
      const mate = moverMate(evalBefore, moverColor);
      if (mate != null && mate > 0 && bestSan) {
        parts.push(mate === 1
          ? `Ah, so close — you missed checkmate! ${bestSan} would have ended it right there.`
          : `Ooh, you missed a forced mate in ${mate} here — ${bestSan} starts the finish.`);
        if (bestObj) arrows.push({ from: bestObj.from, to: bestObj.to, color: 'g' });
      } else {
        parts.push(pick([
          `They just handed you a golden opening, and ${san} lets them off the hook.`,
          `Your opponent left the door wide open, but ${san} lets them slip out.`,
          `You had a real shot to punish that last slip, though ${san} lets them breathe.`,
        ], seed + 'm'));
        if (bestObj) {
          arrows.push({ from: bestObj.from, to: bestObj.to, color: 'g' });
          parts.push(bestReason
            ? `${bestSan} would've punished it — it ${bestReason.text}.`
            : `${bestSan} was the knockout punch here.`);
        }
      }
      break;
    }
    case 'brilliant': {
      const c = new Chess(fenBefore);
      c.move({ from: played.from, to: played.to, promotion: played.promotion });
      const offered = see(c.fen(), played.to) > 0 ? `your ${pieceName(played.piece)}` : 'material';
      parts.push(`Brilliant! What a shot — ${san} boldly sacrifices ${offered}${playedReason && !['wins', 'trade'].includes(playedReason.tag) ? ` and ${playedReason.text}` : ''}.`);
      parts.push(pick([
        "If they take it, they're in serious trouble.",
        "I love the courage here — the attack that follows is crushing.",
        "That's grandmaster-level imagination right there.",
      ], seed));
      arrows.push({ from: played.from, to: played.to, color: 'g' });
      break;
    }
    case 'great': {
      parts.push(pick([
        `Great find! ${san} ${playedReason ? `${playedReason.text}, and it ` : ''}was the one move that holds everything together.`,
        `What a clutch move — ${san} ${playedReason ? `${playedReason.text}, and it ` : ''}was the only way to stay on top.`,
      ], seed + 'g'));
      if (secondBest && evalBefore && wp(evalBefore, moverColor) - wp(secondBest, moverColor) >= 15) {
        parts.push('Anything else would have let the position slip right through your fingers.');
      }
      arrows.push({ from: played.from, to: played.to, color: 'g' });
      break;
    }
    case 'book': {
      parts.push(pick(OPENERS.book, seed), playedReason && ['develop', 'centre', 'castle'].includes(playedReason.tag)
        ? `${san} ${playedReason.text}.`
        : `${san} is a classic opening choice.`);
      break;
    }
    case 'best':
    case 'excellent':
    case 'good': {
      const opener = pick(OPENERS[kind], seed);
      const fallback = {
        best: ['is the strongest move on the board', 'hits the bullseye here', 'keeps you firmly in control'],
        excellent: ['keeps your pieces humming nicely', 'is a really healthy, natural move', 'keeps the pressure right where you want it'],
        good: ['gets the job done', 'keeps you in the fight', 'is a sensible, practical move'],
      }[kind];
      parts.push(`${opener} ${san} ${playedReason ? playedReason.text : pick(fallback, seed + 'f')}.`);
      if (kind === 'good' && bestObj && !isBest) {
        parts.push(bestReason
          ? `Even sharper was ${bestSan} — it ${bestReason.text}.`
          : `If you want to be picky, ${bestSan} had a bit more bite.`);
      }
      break;
    }
    default:
      parts.push(`${san}.`);
  }

  // At most one principle, only where it genuinely applies.
  const afterChess = new Chess(fenBefore);
  afterChess.move({ from: played.from, to: played.to, promotion: played.promotion });
  if (afterChess.isCheckmate() && !parts.join(' ').includes('checkmate')) parts.push("And that's checkmate — game over!");
  else if (['good', 'inaccuracy'].includes(kind) && isEndgame(afterChess) && played.piece !== 'k' && (parseInt(fenBefore.split(' ')[5], 10) || 0) % 3 === 0) {
    const k = findKingSquare(afterChess, moverColor);
    if (k && rankOf(k) === (moverColor === 'w' ? 1 : 8)) {
      parts.push("Quick reminder — in the endgame your king isn't a bystander, march it toward the centre.");
    }
  }
  return { text: capitalize(parts.join(' ').replace(/\s+/g, ' ').trim()), short: SHORT[kind] || kind, arrows, marks };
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
