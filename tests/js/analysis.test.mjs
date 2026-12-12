// Tests for public/js/analysis.js: win% math, chess.com-style classification, and the engine-
// backed evaluateMove/reviewGame pipeline (driven through the same real-Stockfish node transport
// used by engine.test.mjs).
import './helpers/setup.mjs';
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createNodeTransport } from './helpers/engineTransport.mjs';

const { Engine } = await import('/js/engine.js');
const { winPct, classify, evaluateMove, reviewGame, KINDS } = await import('/js/analysis.js');

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

Engine.resetShared();
const engine = Engine.shared({ transport: createNodeTransport() });
after(() => engine.destroy());
await engine.ready();

test('winPct mirrors scoreToWin for White and flips it for Black', () => {
  assert.equal(Math.round(winPct({ cp: 0 }, 'w')), 50);
  assert.equal(Math.round(winPct({ cp: 0 }, 'b')), 50);
  const white = winPct({ cp: 300 }, 'w');
  const black = winPct({ cp: 300 }, 'b');
  assert.ok(white > 50);
  assert.ok(Math.abs(white + black - 100) < 0.001);
});

test('classify: the engine top move is "best"', () => {
  const kind = classify({
    played: 'e2e4',
    best: 'e2e4',
    evalBefore: { cp: 20 },
    evalAfter: { cp: 25 },
    secondBestEval: { cp: 10 },
    fenBefore: START_FEN,
    isBook: false,
  });
  assert.equal(kind, 'best');
});

test('classify: hanging the queen for nothing is a "blunder"', () => {
  const kind = classify({
    played: 'd1h5',
    best: 'g1f3',
    evalBefore: { cp: 20 },
    evalAfter: { cp: -900 },
    secondBestEval: { cp: 15 },
    fenBefore: START_FEN,
    isBook: false,
  });
  assert.equal(kind, 'blunder');
});

test('classify: a known theory move in the opening is "book"', () => {
  const kind = classify({
    played: 'g1f3',
    best: 'g1f3',
    evalBefore: { cp: 30 },
    evalAfter: { cp: 20 },
    secondBestEval: { cp: 25 },
    fenBefore: START_FEN,
    isBook: true,
  });
  assert.equal(kind, 'book');
});

test('classify: failing to punish the opponent\'s last blunder is a "miss"', () => {
  const kind = classify({
    played: 'a2a3',
    best: 'd1h5',
    evalBefore: { cp: 150 },
    evalAfter: { cp: 0 },
    secondBestEval: { cp: 100 },
    fenBefore: START_FEN,
    isBook: false,
    prevOpponentClass: 'blunder',
  });
  assert.equal(kind, 'miss');
});

test('classify: a best move that leaves the moved piece hanging for a winning position is "brilliant"', () => {
  // White Nf2, Ke1 vs black Ke8, pawn f5. Nf2-e4 walks the knight straight onto a square the f5
  // pawn can capture for free — a genuine sacrifice — while the supplied eval stays winning.
  const fenBefore = '4k3/8/8/5p2/8/8/5N2/4K3 w - - 0 1';
  const kind = classify({
    played: 'f2e4',
    best: 'f2e4',
    evalBefore: { cp: 50 },
    evalAfter: { cp: 60 },
    secondBestEval: { cp: 10 },
    fenBefore,
    isBook: false,
  });
  assert.equal(kind, 'brilliant');
});

test('evaluateMove flags a real hung queen via the live engine', async () => {
  // White King e1, Queen f1 vs black King e8, Knight d5 (attacks f4). Qf1-f4 hangs the queen to Nxf4.
  const fenBefore = '4k3/8/8/3n4/8/8/8/4KQ2 w - - 0 1';
  const result = await evaluateMove(fenBefore, 'f1f4', { depth: 12 });
  assert.ok(['blunder', 'mistake'].includes(result.kind), `expected a bad classification, got ${result.kind}`);
  assert.ok(result.wpLoss > 0.1);
  assert.notEqual(result.best.uci, 'f1f4');
  assert.ok(result.explanation && result.explanation.text.length > 0);
});

test('evaluateMove handles a move that delivers checkmate without crashing', async () => {
  // White Ra1, Kg1, pawns f2/g2/h2 vs black Kg8, pawns f7/g7/h7: 1.Ra8# is forced mate in 1.
  const fenBefore = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';
  const result = await evaluateMove(fenBefore, 'a1a8', { depth: 12 });
  assert.equal(result.kind, 'best');
  assert.equal(result.evalAfter.mate, 1);
  assert.ok(result.explanation.text.length > 0);
});

test('reviewGame handles a game that ends in checkmate on the last move', async () => {
  // Fool's mate: the fastest possible checkmate.
  const moves = ['f3', 'e5', 'g4', 'Qh4'];
  const review = await reviewGame({ moves, startFen: START_FEN, depth: 8 });
  assert.equal(review.moves.length, 4);
  assert.equal(review.moves[3].san, 'Qh4#');
  assert.equal(review.moves[3].evalAfter.mate, -1);
});

test('reviewGame analyses a short real game and returns a full Review shape', async () => {
  const moves = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5'];
  const review = await reviewGame({ moves, startFen: START_FEN, depth: 10 });

  assert.equal(review.moves.length, moves.length);
  for (const m of review.moves) {
    assert.ok(KINDS.includes(m.kind), `unexpected kind ${m.kind}`);
    assert.ok(m.fenBefore && m.fenAfter && m.uci && m.san);
    assert.ok(typeof m.wpLoss === 'number');
    assert.ok(m.explanation && typeof m.explanation.text === 'string');
  }

  assert.ok(review.accuracy.white >= 0 && review.accuracy.white <= 100);
  assert.ok(review.accuracy.black >= 0 && review.accuracy.black <= 100);
  assert.ok(review.rating.white > 0 && review.rating.black > 0);
  assert.equal(review.evalGraph.length, moves.length + 1);
  assert.ok(Array.isArray(review.keyMoments));
  assert.ok(review.opening === null || (typeof review.opening.eco === 'string' && typeof review.opening.name === 'string'));
});

test('reviewGame reports an AbortError when the signal fires mid-review', async () => {
  const controller = new AbortController();
  const moves = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6'];
  const reviewPromise = reviewGame({
    moves,
    startFen: START_FEN,
    depth: 10,
    onProgress: (i) => {
      if (i === 1) controller.abort();
    },
    signal: controller.signal,
  });
  await assert.rejects(reviewPromise, (err) => err.name === 'AbortError');
});

test('classify: small cp drift (<45cp) and already-decided (+8 -> +5) positions are never false blunders/inaccuracies', () => {
  const drift = classify({
    played: 'd2d3',
    best: 'd2d4',
    evalBefore: { cp: 30 },
    evalAfter: { cp: -10 },
    secondBestEval: { cp: 20 },
    fenBefore: START_FEN,
    isBook: false,
  });
  assert.ok(['good', 'excellent'].includes(drift), `40cp drift should not be an inaccuracy, got ${drift}`);

  const winningStill = classify({
    played: 'a2a3',
    best: 'd1h5',
    evalBefore: { cp: 800 },
    evalAfter: { cp: 550 },
    secondBestEval: { cp: 700 },
    fenBefore: START_FEN,
    isBook: false,
  });
  assert.ok(['good', 'excellent'].includes(winningStill), `staying +5.5 winning should not be blunder/mistake, got ${winningStill}`);

  const slowerMate = classify({
    played: 'a2a3',
    best: 'd1h5',
    evalBefore: { mate: 2 },
    evalAfter: { mate: 4 },
    secondBestEval: { mate: 3 },
    fenBefore: START_FEN,
    isBook: false,
  });
  assert.ok(['good', 'excellent'].includes(slowerMate), `mate in 4 instead of mate in 2 should not be a blunder, got ${slowerMate}`);
});
