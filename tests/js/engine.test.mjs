// Tests for public/js/engine.js: UCI wrapper, score normalisation, cancellation, strengthFor
// and botMove. Drives the real Stockfish binary over a node child_process transport (see
// helpers/engineTransport.mjs) injected via `Engine.shared({ transport })`, so this exercises the
// genuine UCI protocol rather than a mock.
import './helpers/setup.mjs';
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createNodeTransport } from './helpers/engineTransport.mjs';

const { Engine, scoreToWin, formatScore, strengthFor, botMove, fenProblem } = await import('/js/engine.js');
const { Chess } = await import('/js/vendor/chess.js');

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
// White Ra1, Kg1, pawns f2/g2/h2 vs black Kg8, pawns f7/g7/h7: 1.Ra8# is forced mate in 1.
const WHITE_MATE_IN_1 = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';
// Mirror image, black to move: 1...Ra1# is forced mate in 1.
const BLACK_MATE_IN_1 = 'r5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1';

Engine.resetShared();
const engine = Engine.shared({ transport: createNodeTransport() });
after(() => engine.destroy());
await engine.ready();

test('scoreToWin / formatScore are pure White-perspective helpers', () => {
  assert.equal(Math.round(scoreToWin({ cp: 0 })), 50);
  assert.ok(scoreToWin({ cp: 500 }) > 85);
  assert.ok(scoreToWin({ cp: -500 }) < 15);
  assert.equal(scoreToWin({ mate: 3 }), 100);
  assert.equal(scoreToWin({ mate: -2 }), 0);

  assert.equal(formatScore({ cp: 134 }), '+1.3');
  assert.equal(formatScore({ cp: -40 }), '-0.4');
  assert.equal(formatScore({ mate: 3 }), 'M3');
  assert.equal(formatScore({ mate: -2 }), '-M2');
});

test('analyse() returns a bestmove plus a SAN-annotated principal variation', async () => {
  const result = await engine.analyse(START_FEN, { depth: 10 });
  assert.ok(typeof result.bestmove === 'string' && result.bestmove.length >= 4);
  assert.ok(result.lines.length >= 1);
  const line = result.lines[0];
  assert.equal(line.multipv, 1);
  assert.ok(Array.isArray(line.pv) && line.pv.length > 0);
  assert.ok(Array.isArray(line.san) && line.san.length === line.pv.length);
  assert.ok(typeof line.score.cp === 'number' || typeof line.score.mate === 'number');
});

test('multipv > 1 returns several ranked lines', async () => {
  const result = await engine.analyse(START_FEN, { depth: 10, multipv: 3 });
  assert.ok(result.lines.length >= 2, 'expected at least 2 candidate lines from the opening position');
  const multipvs = result.lines.map((l) => l.multipv);
  assert.deepEqual(multipvs, [...multipvs].sort((a, b) => a - b));
});

test('mate scores are normalised to White perspective regardless of the mover', async () => {
  const whiteMates = await engine.analyse(WHITE_MATE_IN_1, { depth: 10 });
  assert.equal(whiteMates.bestmove, 'a1a8');
  assert.equal(whiteMates.lines[0].score.mate, 1);

  const blackMates = await engine.analyse(BLACK_MATE_IN_1, { depth: 10 });
  assert.equal(blackMates.bestmove, 'a8a1');
  // Black delivering mate must show up as a *negative* mate score from White's perspective.
  assert.equal(blackMates.lines[0].score.mate, -1);
});

test('a new analyse() cancels the in-flight one with {cancelled:true}', async () => {
  const first = engine.analyse(START_FEN, { depth: 22 });
  const firstOutcome = first.then(
    () => ({ resolved: true }),
    (err) => ({ rejected: err })
  );
  const second = await engine.analyse(START_FEN, { depth: 8 });
  const outcome = await firstOutcome;
  assert.deepEqual(outcome, { rejected: { cancelled: true } });
  assert.ok(second.bestmove);
});

test('strengthFor produces believable, monotone params across the rating range', () => {
  const beginner = strengthFor(300);
  assert.ok(beginner.depth >= 1 && beginner.depth <= 3);
  assert.ok(beginner.blunder > 0.25);
  assert.ok(beginner.temperature >= 300);

  const clubPlayer = strengthFor(1000);
  assert.ok(clubPlayer.depth > beginner.depth);
  assert.ok(clubPlayer.blunder < beginner.blunder);

  const rated = strengthFor(1800);
  assert.equal(rated.uciElo, 1800);
  assert.ok(rated.movetime > 0);

  const fullStrength = strengthFor(3000);
  assert.equal(fullStrength.full, true);
});

test('botMove: weak-mode bot returns a legal move from the start position', async () => {
  const bot = { id: 'test-weak', engine: { depth: 4, multipv: 4, temperature: 300, blunder: 0 } };
  const move = await botMove(START_FEN, bot, { plyCount: 0, history: [] });
  assert.equal(move.source, 'engine');
  assert.ok(move.uci && move.san && move.from && move.to);
  const chess = new Chess(START_FEN);
  assert.ok(chess.move({ from: move.from, to: move.to, promotion: move.promotion }));
});

test('botMove: a bot with seeMates never lets a forced mate in 1 slip, even with a high blunder rate', async () => {
  const bot = { id: 'test-blunderer', engine: { depth: 3, multipv: 6, temperature: 400, blunder: 0.4, seeMates: true } };
  for (let i = 0; i < 5; i++) {
    const move = await botMove(WHITE_MATE_IN_1, bot, { plyCount: 0, history: [] });
    assert.equal(move.uci, 'a1a8');
  }
});

test('botMove: full-strength bot plays through the engine, not the random/book path', async () => {
  const bot = { id: 'test-full', engine: { full: true, movetime: 200 } };
  const move = await botMove(START_FEN, bot, { plyCount: 0, history: [] });
  assert.equal(move.source, 'engine');
  assert.ok(move.uci.length >= 4);
});

test('botMove: uciElo bot uses UCI_LimitStrength and still returns a legal move', async () => {
  const bot = { id: 'test-elo', engine: { uciElo: 1500, movetime: 150 } };
  const move = await botMove(START_FEN, bot, { plyCount: 0, history: [] });
  assert.equal(move.source, 'engine');
  const chess = new Chess(START_FEN);
  assert.ok(chess.move({ from: move.from, to: move.to, promotion: move.promotion }));
});

test('impossible positions that validateFen accepts are refused before they reach Stockfish', async () => {
  // Side not to move in check, and touching kings: Stockfish 19 exits on both.
  for (const fen of ['4k3/8/8/8/8/8/8/4RK2 w - - 0 1', '8/8/8/8/8/3kK3/8/8 w - - 0 1']) {
    assert.ok(fenProblem(fen));
    await assert.rejects(engine.analyse(fen, { depth: 4 }), (e) => e.invalid === true);
  }
  assert.equal(fenProblem(START_FEN), null);
  // The engine is still usable afterwards.
  assert.ok((await engine.analyse(START_FEN, { depth: 4 })).bestmove);
});

test('depth and movetime combine: the search stops at the time cap when the depth is out of reach', async () => {
  const t0 = Date.now();
  const res = await engine.analyse(START_FEN, { depth: 60, movetime: 300 });
  assert.ok(res.bestmove);
  assert.ok(Date.now() - t0 < 3000);
});
