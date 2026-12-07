// Smoke test for public/js/store.js: local get/set/update + the pull/merge
// conflict rules described in CONTRACT.md (section-level "newest updatedAt
// wins", except games/lessons/puzzles.log which union by id).
import assert from 'node:assert/strict';
import { test } from 'node:test';

class MemoryStorage {
  constructor() {
    this.data = new Map();
  }
  getItem(key) {
    return this.data.has(key) ? this.data.get(key) : null;
  }
  setItem(key, value) {
    this.data.set(key, String(value));
  }
  removeItem(key) {
    this.data.delete(key);
  }
  clear() {
    this.data.clear();
  }
}

function makeFetchStub(responses) {
  const calls = [];
  const stub = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    calls.push({ url, method, body: options.body ? JSON.parse(options.body) : undefined });
    const key = `${method} ${url}`;
    const handler = responses[key];
    if (!handler) throw new Error(`Unhandled fetch in test stub: ${key}`);
    const result = typeof handler === 'function' ? handler(calls) : handler;
    return { ok: result.status < 400, status: result.status, json: async () => result.body };
  };
  stub.calls = calls;
  return stub;
}

async function freshStore(localState, responses) {
  globalThis.localStorage = new MemoryStorage();
  if (localState) globalThis.localStorage.setItem('chesslab:v1', JSON.stringify(localState));
  globalThis.fetch = makeFetchStub(responses);
  // Cache-bust so each test gets its own module instance (fresh closure state).
  const mod = await import(`../../public/js/store.js?t=${Date.now()}-${Math.random()}`);
  return mod.store;
}

test('get/set/update stamp updatedAt and persist to localStorage', async () => {
  const store = await freshStore(null, { 'GET /api/session': { status: 200, body: { signedIn: false } } });
  assert.equal(store.get('puzzles.rating.r'), 800); // default shape

  store.set('settings.sound', false);
  assert.equal(store.get('settings.sound'), false);
  assert.ok(store.get('updatedAt.settings') > 0);

  store.update('puzzles.rating', (r) => ({ ...r, r: r.r + 50 }));
  assert.equal(store.get('puzzles.rating.r'), 850);

  // Local persistence is debounced 250ms.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const saved = JSON.parse(globalThis.localStorage.getItem('chesslab:v1'));
  assert.equal(saved.settings.sound, false);
  assert.equal(saved.puzzles.rating.r, 850);
});

test('signIn pulls remote state and merges per CONTRACT rules', async () => {
  const localState = {
    v: 1,
    updatedAt: { settings: 100, games: 200, lessons: 50, puzzles: 300 },
    settings: { sound: false },
    profile: { name: 'You' },
    games: [
      { id: 'g1', ms: 1000, result: '1-0' },
      { id: 'g2', ms: 2000, result: '0-1' },
    ],
    bots: {},
    coach: {},
    lessons: { 'u01-l01': { done: true, ms: 500 } },
    openings: {},
    masters: {},
    puzzles: { rating: { r: 900 }, log: { p1: { ms: 100, ok: true } } },
  };
  const remoteState = {
    v: 1,
    updatedAt: { settings: 150, games: 180, lessons: 400, puzzles: 300 },
    settings: { sound: true },
    profile: { name: 'You' },
    games: [
      { id: 'g2', ms: 2500, result: '1/2-1/2' }, // newer than local g2 (ms 2000) -> remote wins
      { id: 'g3', ms: 3000, result: '1-0' }, // only on remote -> included
    ],
    bots: {},
    coach: {},
    lessons: { 'u01-l02': { done: true, ms: 600 } }, // only on remote -> unioned in, not replacing u01-l01
    openings: {},
    masters: {},
    puzzles: { rating: { r: 850 }, log: { p2: { ms: 200, ok: false } } }, // tie on updatedAt -> local section wins, log still unions
  };

  const store = await freshStore(localState, {
    'GET /api/session': { status: 200, body: { signedIn: false } },
    'POST /api/login': { status: 200, body: { ok: true } },
    'GET /api/state': { status: 200, body: { state: remoteState, etag: 'etag-remote-1' } },
    'PUT /api/state': { status: 200, body: { etag: 'etag-remote-2' } },
  });

  const ok = await store.signIn('owner-code');
  assert.equal(ok, true);
  assert.equal(store.signedIn(), true);

  // settings: remote updatedAt (150) > local (100) -> remote wins wholesale.
  assert.equal(store.get('settings.sound'), true);

  // games: union by id, newer `ms` per entry wins.
  const games = store.get('games');
  assert.equal(games.length, 3);
  const byId = Object.fromEntries(games.map((g) => [g.id, g]));
  assert.equal(byId.g1.result, '1-0');
  assert.equal(byId.g2.result, '1/2-1/2'); // remote's g2 (ms 2500) beat local's (ms 2000)
  assert.equal(byId.g3.result, '1-0');

  // lessons: union by id, both sides' entries present.
  assert.equal(store.get('lessons.u01-l01').done, true);
  assert.equal(store.get('lessons.u01-l02').done, true);

  // puzzles: tie on updatedAt (300 == 300) -> local section wins as the base...
  assert.equal(store.get('puzzles.rating.r'), 900);
  // ...but puzzles.log always unions by id regardless.
  assert.ok(store.get('puzzles.log.p1'));
  assert.ok(store.get('puzzles.log.p2'));

  assert.equal(store.syncStatus(), 'idle');
});

test('a failed push keeps local data intact and reports an error status', async () => {
  const store = await freshStore(null, {
    'GET /api/session': { status: 200, body: { signedIn: false } },
    'POST /api/login': { status: 200, body: { ok: true } },
    'GET /api/state': { status: 200, body: { state: null, etag: null } },
    'PUT /api/state': () => {
      throw new Error('network down');
    },
  });

  await store.signIn('owner-code');
  store.set('settings.sound', false);
  await store.syncNow();

  assert.equal(store.syncStatus(), 'error');
  assert.equal(store.get('settings.sound'), false); // never lost, even though the push failed

  store.signOut(); // cancel the pending 3s retry so the test process can exit promptly
});
