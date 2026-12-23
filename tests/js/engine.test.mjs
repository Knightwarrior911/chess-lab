// Tests for public/js/engine.js: UCI wrapper, score normalisation, cancellation, strengthFor
// and botMove. Drives the real Stockfish binary over a node child_process transport (see
// helpers/engineTransport.mjs) injected via `Engine.shared({ transport })`, so this exercises the
// genuine UCI protocol rather than a mock.
import './helpers/setup.mjs';
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createNodeTransport } from './helpers/engineTransport.mjs';

const { Engine, scoreToWin, formatScore, strengthFor, botMove, fenProblem } = await import('/js/engine.js');
const { humanLevel, humanMove } = await import('/js/human.js');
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

test('strengthFor: human play below 2000, UCI_Elo from there, full strength at the top', () => {
  assert.deepEqual(strengthFor(800), { human: true, elo: 800 });
  assert.equal(strengthFor(2100).uciElo, 2100);
  assert.equal(strengthFor(3000).full, true);
});

test('humanLevel: every step up in rating sees further, misjudges less and slips less', () => {
  let prev = humanLevel(250);
  for (let elo = 350; elo <= 2700; elo += 100) {
    const cur = humanLevel(elo);
    assert.ok(cur.vision > prev.vision && cur.noise < prev.noise && cur.lapse < prev.lapse, `elo ${elo}`);
    prev = cur;
  }
});

test('botMove: a human bot always plays a mate in one, at any rating', async () => {
  for (const elo of [250, 900, 1900]) {
    const move = await botMove(WHITE_MATE_IN_1, { id: 'h', engine: { human: true, elo } }, { plyCount: 40 });
    assert.equal(move.uci, 'a1a8');
  }
});

test('botMove: even a 250 bot does not just give its queen away for nothing', async () => {
  // Every queen move to the d-file or d5 pawn loses her to a pawn or rook; people at any level see that one.
  const fen = '3r2k1/pp3ppp/2p1p3/3p4/8/1Q3N2/PP3PPP/5RK1 w - - 0 20';
  for (let i = 0; i < 12; i++) {
    const move = await botMove(fen, { id: 'h', engine: { human: true, elo: 250 } }, { plyCount: 40 });
    assert.ok(!['b3d5', 'b3e6'].includes(move.uci), move.san);
  }
});

test('humanMove: a move that drops out of the lines once refuted is not played on its old, flattering score', async () => {
  const quiet = ['e2e4', 'd2d4', 'g1f3', 'c2c4', 'b1c3', 'e2e3', 'd2d3', 'c2c3', 'g2g3'];
  // g2g4 looks winning for two plies; from the third it is refuted and an eleventh move takes its slot.
  const search = {
    async analyse(fen, { onInfo }) {
      for (let depth = 1; depth <= 12; depth++) {
        const listed = depth < 3 ? ['g2g4', ...quiet] : [...quiet, 'h2h3'];
        listed.forEach((uci, i) => onInfo({ multipv: i + 1, depth, bound: false, score: { cp: uci === 'g2g4' ? 400 : 30 - i }, pv: [uci] }));
      }
      return { lines: [{ score: { cp: 30 } }] };
    },
  };
  for (const elo of [1800, 2100]) {
    for (let i = 0; i < 60; i++) {
      const { mv } = await humanMove(search, START_FEN, { human: true, elo }, { ply: 0 });
      assert.notEqual(mv.san, 'g4', `elo ${elo}`);
    }
  }
});

test('humanMove: a strong player never picks a move it can see losing a piece, however it misjudges', async () => {
  const listed = ['e2e4', 'd2d4', 'g1f3', 'c2c4', 'b1c3', 'e2e3', 'd2d3', 'c2c3', 'g2g3', 'g2g4'];
  const search = {
    async analyse(fen, { onInfo }) {
      for (let depth = 1; depth <= 12; depth++) listed.forEach((uci, i) => onInfo({ multipv: i + 1, depth, bound: false, score: { cp: i < 9 ? 10 : -160 }, pv: [uci] }));
      return { lines: [{ score: { cp: 10 } }] };
    },
  };
  for (let i = 0; i < 400; i++) assert.notEqual((await humanMove(search, START_FEN, { human: true, elo: 1500 }, {})).mv.san, 'g4');
});

test('botMove: a personal repertoire is followed while the game matches it, and dropped when it does not', async () => {
  const bot = { id: 'h', engine: { human: true, elo: 1200 }, repertoire: { white: ['d4 d5 Bf4'], black: [] } };
  const c = new Chess();
  assert.equal((await botMove(c.fen(), bot, { plyCount: 0, history: [] })).san, 'd4');
  c.move('d4'); c.move('d5');
  assert.equal((await botMove(c.fen(), bot, { plyCount: 2, history: c.history() })).san, 'Bf4');
  // A custom start has no history: the repertoire must not be consulted.
  assert.notEqual((await botMove(START_FEN, bot, { plyCount: 0, history: null })).source, 'repertoire');
});

test('botMove: a human bot that resigns only does so in a lost position', async () => {
  const bot = { id: 'h', engine: { human: true, elo: 1800, resigns: true } };
  let gaveUp = false;
  for (let i = 0; i < 12 && !gaveUp; i++) gaveUp = (await botMove('1r4k1/5ppp/8/8/8/8/1q3PPP/6K1 w - - 0 40', bot, { plyCount: 78 })).resign;
  assert.ok(gaveUp);
  for (let i = 0; i < 4; i++) assert.ok(!(await botMove(START_FEN, bot, { plyCount: 78 })).resign);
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
