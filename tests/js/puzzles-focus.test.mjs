// Regression tests for the Focus Workout (/puzzles/focus): selection of what to train
// (focusPlan()) and the session bookkeeping that decides what counts as recalled/clean
// (createFocusSession()). Pure logic only — no board/DOM rendering is exercised here.
import './helpers/setup.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

// The hash router subscribes at import; no board or DOM is needed here.
globalThis.location = { hash: '#/' };
globalThis.window = { addEventListener() {} };
globalThis.localStorage = { getItem: () => null, setItem() {} };

const { Chess } = await import('/js/vendor/chess.js');
const { store, defaultState } = await import('/js/store.js');
const { focusPlan, createFocusSession } = await import('/js/screens/puzzles.js');

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const AFTER_E4_BLACK_TO_MOVE = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1'; // b to move → opponent's next setup move is Black's

function setupMove(fen, uci) {
  const c = new Chess(fen);
  c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  return c.fen();
}

function packed(fen, moves, rating, themes) {
  return [fen, moves.join(' '), rating, themes.join(' '), '', 0];
}

/** Resets puzzles state to defaults plus whatever this test needs. */
function freshPuzzles(overrides = {}) {
  store.resetSection('puzzles', { ...defaultState().puzzles, ...overrides });
}

test('a brand-new player with no history gets no due count, no board and no guessed theme', () => {
  freshPuzzles();
  assert.deepEqual(focusPlan(), { due: 0, first: null, theme: null });
});

test('an overdue miss drives the due count, the targeted theme, and the ready-to-play board', () => {
  const now = Date.now();
  freshPuzzles({
    saved: { p1: packed(START, ['e2e4'], 1200, ['fork', 'middlegame']) },
    reviewState: { p1: { n: 0, due: now - 1000 } },
    failed: ['p1'],
  });
  const plan = focusPlan();
  assert.equal(plan.due, 1);
  assert.equal(plan.theme, 'Fork');
  assert.deepEqual(plan.first, { fen: setupMove(START, 'e2e4'), orientation: 'black' });
});

test('the most overdue miss is offered first, regardless of insertion order', () => {
  const now = Date.now();
  freshPuzzles({
    saved: {
      recent: packed(START, ['e2e4'], 1200, ['fork']), // became due 1s ago
      stale: packed(AFTER_E4_BLACK_TO_MOVE, ['e7e5'], 1200, ['pin']), // became due 5s ago — more overdue
    },
    reviewState: {
      recent: { n: 0, due: now - 1000 },
      stale: { n: 0, due: now - 5000 },
    },
    failed: ['recent', 'stale'],
  });
  const plan = focusPlan();
  assert.equal(plan.due, 2);
  assert.deepEqual(plan.first, { fen: setupMove(AFTER_E4_BLACK_TO_MOVE, 'e7e5'), orientation: 'white' });
});

test('a tie between missed themes breaks alphabetically, for a deterministic target', () => {
  const now = Date.now();
  freshPuzzles({
    saved: {
      a: packed(START, ['e2e4'], 1200, ['pin']),
      b: packed(AFTER_E4_BLACK_TO_MOVE, ['e7e5'], 1200, ['fork']),
    },
    reviewState: { a: { n: 0, due: now - 1000 }, b: { n: 0, due: now - 1000 } },
    failed: ['a', 'b'],
  });
  assert.equal(focusPlan().theme, 'Fork');
});

test('due misses tagged only with non-tactical labels do not invent a tactical target', () => {
  const now = Date.now();
  freshPuzzles({
    saved: { p1: packed(START, ['e2e4'], 1200, ['middlegame', 'short']) },
    reviewState: { p1: { n: 0, due: now - 1000 } },
    failed: ['p1'],
  });
  const plan = focusPlan();
  assert.equal(plan.due, 1, 'still counts as due');
  assert.equal(plan.theme, null, 'phases/lengths are not a tactical motif to target');
});

test('with nothing due, the weakest practiced tactical theme (with enough attempts) is targeted', () => {
  freshPuzzles({ themes: { fork: [10, 2], pin: [10, 8], endgame: [10, 1] } });
  const plan = focusPlan();
  assert.equal(plan.due, 0);
  assert.equal(plan.first, null);
  assert.equal(plan.theme, 'Fork', 'lowest accuracy among tactical themes wins; endgame is not tactical');
});

test('an accuracy tie among practiced themes breaks toward the one tried more', () => {
  freshPuzzles({ themes: { fork: [5, 2], skewer: [10, 4] } }); // both 40% solved
  assert.equal(focusPlan().theme, 'Skewer');
});

test('themes with too few attempts are ignored, so a sparse sample never drives the target', () => {
  freshPuzzles({ themes: { fork: [2, 0] } });
  assert.equal(focusPlan().theme, null);
});

test('a specific mating pattern takes priority over the line length', () => {
  freshPuzzles({
    saved: { mate: packed(START, ['e2e4'], 800, ['mate', 'mateIn1', 'smotheredMate']) },
    failed: ['mate'],
  });
  assert.equal(focusPlan().theme, 'Smothered Mate');
});

test('a missed mating pattern also targets fresh practice', () => {
  freshPuzzles({ themes: { mate: [8, 1], backRankMate: [5, 1] } });
  assert.equal(focusPlan().theme, 'Back Rank Mate');
});

test('a focus session only credits an unaided due solve as recalled, and tracks clean/assisted/missed', () => {
  freshPuzzles();
  const dueIds = new Set(['due1']);
  const session = createFocusSession(dueIds);

  // Puzzle 1 (due): solved clean, unaided on the first try → recalled.
  session.onResult({ id: 'due1', fen: START, moves: ['e2e4'], themes: ['fork'], rating: 1200 }, { ok: true, hinted: false, t: 4 });
  session.onSolved({ id: 'due1' }, { clean: true, replay: false });

  // Puzzle 2 (fresh): wrong on the only (first) attempt, solved after retrying → assisted, not recalled.
  session.onResult({ id: 'fresh1', fen: START, moves: ['e2e4'], themes: ['pin'] }, { ok: false, hinted: false, t: 2 });
  session.onSolved({ id: 'fresh1' }, { clean: false, replay: false });

  // Puzzle 3 (fresh): never solved (solution shown) → missed.
  session.onResult({ id: 'fresh2', fen: START, moves: ['e2e4'], themes: ['skewer'] }, { ok: false, hinted: false, t: 1 });

  const summary = session.finish();
  assert.deepEqual(summary, { total: 3, clean: 1, assisted: 1, missed: 1, reviewed: 1, recalled: 1 });
});

test('a hinted solve on a due puzzle never counts as recalled, matching "hinted never rewarded"', () => {
  freshPuzzles();
  const session = createFocusSession(new Set(['due1']));
  session.onResult({ id: 'due1', fen: START, moves: ['e2e4'], themes: ['fork'] }, { ok: true, hinted: true, t: 3 });
  session.onSolved({ id: 'due1' }, { clean: false, replay: false });
  const summary = session.finish();
  assert.equal(summary.recalled, 0);
  assert.equal(summary.assisted, 1);
});

test('finishing a session with at least one result persists a focusHistory summary (last 30 kept)', () => {
  freshPuzzles();
  const session = createFocusSession(new Set());
  session.onResult({ id: 'x', themes: ['fork'] }, { ok: true, hinted: false, t: 2 });
  session.onSolved({ id: 'x' }, { clean: true, replay: false });
  session.finish();
  const hist = store.get('puzzles.focusHistory');
  assert.equal(hist.length, 1);
  assert.equal(hist[0].total, 1);
  assert.equal(hist[0].clean, 1);
  assert.equal(hist[0].reviewed, 0);
  assert.equal(hist[0].recalled, 0);
  assert.ok(Number.isFinite(hist[0].ms));
});

test('an empty session (nothing attempted) persists nothing', () => {
  freshPuzzles();
  const session = createFocusSession(new Set());
  session.finish();
  assert.equal(store.get('puzzles.focusHistory'), undefined);
});

test('a replayed (retry) solve of an already-resolved puzzle is not double-counted', () => {
  freshPuzzles();
  const session = createFocusSession(new Set(['due1']));
  session.onResult({ id: 'due1', themes: ['fork'] }, { ok: true, hinted: false, t: 2 });
  session.onSolved({ id: 'due1' }, { clean: true, replay: false });
  session.onSolved({ id: 'due1' }, { clean: true, replay: true }); // user hit Retry afterwards
  const summary = session.finish();
  assert.equal(summary.total, 1);
  assert.equal(summary.clean, 1);
  assert.equal(summary.recalled, 1);
});
