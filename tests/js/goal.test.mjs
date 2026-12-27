// Rules for playing a position out to a goal (drills and lesson exercises).
import './helpers/setup.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { Chess } = await import('/js/vendor/chess.js');
const { goalAtGameEnd, goalAfterStudent, goalAfterReply } = await import('/js/goal.js');

const ok = (v) => (v ? v.ok : null);
const KP = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';

test('mate, stalemate and draws end a drill according to its goal', () => {
  const backRank = new Chess('6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1');
  backRank.move('Ra8#');
  assert.equal(ok(goalAtGameEnd('win', backRank, 'w')), true);
  assert.equal(ok(goalAtGameEnd('win', backRank, 'b')), false, 'the mated side failed');
  const stalemate = new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  assert.equal(ok(goalAtGameEnd('mate', stalemate, 'w')), false);
  assert.equal(ok(goalAtGameEnd('draw', stalemate, 'b')), true);
  assert.equal(goalAtGameEnd('mate', new Chess(KP), 'w'), null);
});

test('win: reached with a decisive score and material, lost after two dead-level moves in a row', () => {
  const start = new Chess(KP);
  const rookUp = new Chess('4k3/8/8/8/8/8/4P3/R3K3 b - - 0 1');
  const at = (over) => ok(goalAfterStudent('win', { chess: start, start, color: 'w', moves: 2, score: { cp: 200 }, prevScore: { cp: 200 }, startScore: { cp: 200 }, ...over }));
  assert.equal(at({}), null);
  assert.equal(at({ chess: rookUp, score: { cp: 620 } }), true);
  assert.equal(at({ score: { cp: 620 } }), null, 'a good score alone is not enough');
  assert.equal(at({ score: { mate: 6 }, moves: 4 }), true);
  assert.equal(at({ score: { cp: 10 } }), null, 'one level move can still be repaired');
  assert.equal(at({ score: { cp: 10 }, prevScore: { cp: -20 } }), false);
  assert.equal(at({ score: { cp: 10 }, prevScore: { cp: -20 }, startScore: { cp: 40 } }), null, 'it was never winning');
  assert.equal(at({ score: undefined }), null, 'no engine score, no verdict');
});

test('scores count for the student, whichever colour they play', () => {
  const start = new Chess('4k3/4p3/8/8/8/8/8/4K3 b - - 0 1');
  const chess = new Chess('r3k3/4p3/8/8/8/8/8/4K3 w - - 0 1');
  const args = { chess, start, color: 'b', moves: 2, prevScore: null, startScore: { cp: -200 } };
  assert.equal(ok(goalAfterStudent('win', { ...args, score: { cp: -700 } })), true);
  assert.equal(goalAfterStudent('win', { ...args, score: { cp: 700 } }), null);
});

test('promote: the new piece must survive the reply, and the last pawn must not fall', () => {
  const chess = new Chess('Q3k3/8/8/8/8/8/8/4K3 w - - 0 1');
  const base = { chess, color: 'w', moves: 1, maxMoves: 20, last: { to: 'a8', promotion: 'q' } };
  assert.equal(ok(goalAfterReply('promote', { ...base, reply: { to: 'e7' } })), true);
  assert.equal(ok(goalAfterReply('promote', { ...base, reply: { to: 'a8' } })), false);
  assert.equal(ok(goalAfterReply('promote', { ...base, last: { to: 'e2' }, reply: { to: 'e7' } })), false, 'no pawn left');
});

test('solid: fails on a real slip, allows for a start that was already worse, and is won by lasting', () => {
  const start = new Chess(KP);
  const at = (score, startScore, color = 'w') => ok(goalAfterStudent('solid', { chess: start, start, color, moves: 3, score, prevScore: null, startScore }));
  assert.equal(at({ cp: -140 }, { cp: 20 }), null, 'a small slip is allowed');
  assert.equal(at({ cp: -160 }, { cp: 20 }), false);
  assert.equal(at({ cp: 160 }, { cp: -20 }, 'b'), false, 'scores count for the side the student plays');
  assert.equal(at({ cp: -240 }, { cp: -120 }), null, 'a worse start gets the same room');
  assert.equal(at({ cp: -280 }, { cp: -120 }), false);
  assert.equal(at({ mate: -4 }, { cp: 0 }), false, 'walking into mate is a slip');
  assert.equal(at({ cp: -20 }, { cp: 300 }), null, 'losing an edge is not losing the game');
  const base = { chess: start, color: 'w', last: { to: 'e2' }, reply: { to: 'e7' }, maxMoves: 12 };
  assert.equal(goalAfterReply('solid', { ...base, moves: 11 }), null);
  assert.equal(ok(goalAfterReply('solid', { ...base, moves: 12 })), true);
  assert.equal(ok(goalAtGameEnd('solid', new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'), 'b')), true, 'a draw is fine');
});

test('running out of moves holds a draw but fails every other goal', () => {
  const base = { chess: new Chess(KP), color: 'w', last: { to: 'e2' }, reply: { to: 'e7' }, maxMoves: 10 };
  assert.equal(goalAfterReply('draw', { ...base, moves: 9 }), null);
  assert.equal(ok(goalAfterReply('draw', { ...base, moves: 10 })), true);
  assert.equal(ok(goalAfterReply('mate', { ...base, moves: 10 })), false);
});
