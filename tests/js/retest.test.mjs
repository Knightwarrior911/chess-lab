import test from 'node:test';
import assert from 'node:assert/strict';
import { gradeGameRetest, nextGameRetest } from '../../public/js/retest.js';

const day = 86400000;
const games = [{ id: 'one' }];
const miss = { gameId: 'one', fenBefore: '4k3/8/8/8/3n4/8/7P/R3K3 w - - 0 11', bestUci: 'a1a4', wpLoss: 30 };

test('a replay cannot clear a game mistake before the next day or postpone the due test', () => {
  const first = gradeGameRetest(miss, true, day);
  const early = gradeGameRetest(first, true, 2 * day - 1);
  assert.equal(early.fixed, 1);
  assert.equal(nextGameRetest({ early }, games, 2 * day - 1), null);
  assert.equal(nextGameRetest({ early }, games, 2 * day), early);
  const learned = gradeGameRetest(early, true, 2 * day);
  assert.equal(learned.fixed, 2);
  assert.equal(nextGameRetest({ learned }, games, 10 * day), null);
});

test('help or a wrong move resets recall even if the player reopens the position', () => {
  const assisted = gradeGameRetest({ ...miss, fixed: 1 }, false, day);
  assert.equal(gradeGameRetest(assisted, true, day + 100).fixed, 0);
  assert.equal(gradeGameRetest(assisted, true, 2 * day).fixed, 1);
});

test('home favours due recall over a new blunder and ignores deleted games', () => {
  const prior = { ...miss, fixed: 1, lastTried: day };
  const deleted = { ...prior, gameId: 'gone', wpLoss: 99 };
  const newMiss = { ...miss, wpLoss: 85 };
  assert.equal(nextGameRetest({ deleted, newMiss, prior }, games, 2 * day), prior);
  assert.equal(nextGameRetest({ deleted, newMiss, prior }, games, day), newMiss);
  assert.equal(nextGameRetest({ deleted }, games), null);
});
