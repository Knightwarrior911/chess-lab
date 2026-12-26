// Local-first progress store with debounced localStorage persistence and
// debounced cloud sync (private /api/state). See CONTRACT.md for the full
// state shape and the conflict-merge rules implemented in mergeStates().

const STORAGE_KEY = 'chesslab:v1';
const SAVE_DEBOUNCE_MS = 250;
const SYNC_DEBOUNCE_MS = 3000;
const SYNC_BACKOFF_MAX_MS = 60000;
const MAX_GAMES = 500;
const KNOWN_SECTIONS = ['settings', 'profile', 'puzzles', 'games', 'bots', 'coach', 'lessons', 'openings', 'masters'];

function defaultState() {
  return {
    v: 1,
    updatedAt: {},
    resetAt: {},
    tombstones: { games: {} },
    settings: {
      theme: 'light', sound: true, voice: true, voiceName: null, voiceRate: 1.0, captions: true,
      coords: true, legal: true, autoQueen: false, evalBar: true,
      boardTheme: 'wood3d', board3dAngle: 'seated', moveFeedback: true,
    },
    profile: { name: 'You', createdAt: Date.now() },
    puzzles: {
      rating: { r: 800, rd: 350, vol: 0.06 },
      history: [], log: {}, failed: [], themes: {}, daily: {},
      streak: { cur: 0, best: 0, last: null },
      rush: { '3': 0, '5': 0, survival: 0 }, rushHistory: [],
    },
    games: [],
    bots: {},
    coach: { playRating: 800, games: 0, lastLesson: null, assists: {} },
    lessons: {},
    openings: {},
    masters: {},
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidBackup(data) {
  return isPlainObject(data)
    && data.v === 1
    && Array.isArray(data.games)
    && isPlainObject(data.settings)
    && isPlainObject(data.puzzles)
    && isPlainObject(data.lessons)
    && isPlainObject(data.openings);
}

// Fills in any keys missing from `data` (new fields added by other modules
// after a user's save) while letting `data` win wherever it has a value.
function deepDefaults(defaults, data) {
  if (!isPlainObject(data)) return defaults;
  const result = { ...defaults };
  for (const key of Object.keys(data)) {
    result[key] = isPlainObject(defaults[key]) && isPlainObject(data[key])
      ? deepDefaults(defaults[key], data[key])
      : data[key];
  }
  return result;
}

function loadInitial() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    return deepDefaults(defaultState(), JSON.parse(raw));
  } catch {
    return defaultState();
  }
}

// --- id-keyed merge helpers (puzzles.log, lessons: {id: entry}) -----------
//
// `floor` is a section-level reset timestamp (ms): entries whose own
// timestamp is at or before it are the "before the reset" data and are
// dropped from both sides, so a reset cannot be undone by a stale remote (or
// local) copy. `tombstone` is a per-id deletion-timestamp map for targeted
// deletes (e.g. one archived game) that a section-wide reset doesn't cover.

function mergeTombstones(a = {}, b = {}) {
  const result = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    result[key] = Math.max(a[key] || 0, b[key] || 0);
  }
  return result;
}

function mergeById(a = {}, b = {}, tsOf, floor = 0, tombstone = {}) {
  const result = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const av = a[key];
    const bv = b[key];
    const deadAt = Math.max(floor, tombstone[key] || 0);
    const aAlive = av != null && !(deadAt > 0 && tsOf(av) <= deadAt);
    const bAlive = bv != null && !(deadAt > 0 && tsOf(bv) <= deadAt);
    if (!aAlive && !bAlive) continue; // reset/deleted on both sides
    if (!bAlive) result[key] = av;
    else if (!aAlive) result[key] = bv;
    else result[key] = tsOf(bv) > tsOf(av) ? bv : av;
  }
  return result;
}

function gameDead(item, floor, tombstone, tsOf) {
  const deadAt = Math.max(floor, tombstone[item.id] || 0);
  return deadAt > 0 && tsOf(item) <= deadAt;
}

// On a tie, keep the richer copy instead of blindly letting remote win:
// fields only the losing side has (e.g. a `review` attached locally without
// bumping the game's own timestamp) survive instead of being discarded.
function mergeGameFields(local, remote) {
  const merged = { ...remote, ...local };
  if (merged.review === undefined) merged.review = remote.review;
  return merged;
}

// games: array of {id, ms, ...} — union by id, keep the newer entry, newest first.
function mergeGames(a = [], b = [], tsOf, floor = 0, tombstone = {}) {
  const byId = new Map();
  for (const item of a) {
    if (!gameDead(item, floor, tombstone, tsOf)) byId.set(item.id, item);
  }
  for (const item of b) {
    if (gameDead(item, floor, tombstone, tsOf)) continue;
    const existing = byId.get(item.id);
    if (!existing) { byId.set(item.id, item); continue; }
    const tb = tsOf(item);
    const te = tsOf(existing);
    if (tb > te) byId.set(item.id, item);
    else if (tb === te) byId.set(item.id, mergeGameFields(existing, item));
    // tb < te: existing (local) copy wins, nothing to do.
  }
  return [...byId.values()].sort((x, y) => (y.ms || 0) - (x.ms || 0)).slice(0, MAX_GAMES);
}

// Per top-level section, the side with the newer updatedAt[section] wins
// wholesale — except games, lessons (id-keyed unions) and puzzles.log
// (merged into whichever puzzles section otherwise won). resetAt/tombstones
// travel with the merge (max per key) and are what let a reset or a single
// delete win against a stale copy that still has the old data.
function mergeStates(local, remote) {
  const result = { v: 1, updatedAt: {} };
  const resetAt = mergeTombstones(local?.resetAt, remote?.resetAt);
  const tombstones = { games: mergeTombstones(local?.tombstones?.games, remote?.tombstones?.games) };
  result.resetAt = resetAt;
  result.tombstones = tombstones;
  const sections = new Set([
    ...Object.keys(local || {}), ...Object.keys(remote || {}),
    'games', 'lessons', 'puzzles',
  ]);
  sections.delete('v');
  sections.delete('updatedAt');
  sections.delete('resetAt');
  sections.delete('tombstones');
  for (const section of sections) {
    const lu = local?.updatedAt?.[section] || 0;
    const ru = remote?.updatedAt?.[section] || 0;
    const localVal = local?.[section];
    const remoteVal = remote?.[section];
    if (section === 'games') {
      result.games = mergeGames(localVal || [], remoteVal || [], (g) => g.ms || 0, resetAt.games || 0, tombstones.games);
    } else if (section === 'lessons') {
      result.lessons = mergeById(localVal || {}, remoteVal || {}, (l) => l.ms || 0, resetAt.lessons || 0);
    } else if (section === 'puzzles') {
      const winner = ru > lu ? (remoteVal || {}) : (localVal || {});
      result.puzzles = {
        ...winner,
        log: mergeById((localVal || {}).log || {}, (remoteVal || {}).log || {}, (e) => e.ms || 0, resetAt.puzzles || 0),
      };
    } else {
      result[section] = ru > lu
        ? (remoteVal !== undefined ? remoteVal : localVal)
        : (localVal !== undefined ? localVal : remoteVal);
    }
    result.updatedAt[section] = Math.max(lu, ru);
  }
  return result;
}

// --- store instance ---------------------------------------------------

let current = loadInitial();
let etag = null;
let signedInFlag = false;
let status = 'off';
let syncFailCount = 0;
const listeners = new Set();
let saveTimer = null;
let syncTimer = null;

function notify() {
  for (const fn of listeners) fn(current);
}

function persistLocalNow() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Storage full/unavailable (e.g. Safari private mode): keep running in memory.
  }
}

function persistLocal() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persistLocalNow, SAVE_DEBOUNCE_MS);
}

function backoffDelay() {
  return Math.min(SYNC_BACKOFF_MAX_MS, SYNC_DEBOUNCE_MS * 2 ** syncFailCount);
}

function scheduleSync(delayMs = SYNC_DEBOUNCE_MS) {
  if (!signedInFlag) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => pushToServer(), delayMs);
}

function flushNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  persistLocalNow();
  if (signedInFlag) {
    clearTimeout(syncTimer);
    syncTimer = null;
    pushToServer();
  }
}

function getPath(path) {
  return path.split('.').reduce((obj, key) => (obj == null ? undefined : obj[key]), current);
}

function setPath(path, value) {
  const keys = path.split('.');
  let obj = current;
  for (let i = 0; i < keys.length - 1; i++) {
    const key = keys[i];
    if (!isPlainObject(obj[key])) obj[key] = {};
    obj = obj[key];
  }
  obj[keys[keys.length - 1]] = value;
  current.updatedAt[keys[0]] = Date.now();
  persistLocal();
  notify();
  scheduleSync();
}

async function apiFetch(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.method && options.method !== 'GET') headers['X-Chess-Request'] = '1';
  if (options.body) headers['Content-Type'] = 'application/json';
  return fetch(path, { ...options, headers, credentials: 'same-origin' });
}

async function pushToServer(attempt = 0) {
  if (!signedInFlag) return;
  status = 'syncing';
  notify();
  let response;
  try {
    response = await apiFetch('/api/state', {
      method: 'PUT',
      body: JSON.stringify({ state: current, etag }),
    });
  } catch {
    // Network error: transient, back off and keep retrying.
    syncFailCount++;
    status = 'error';
    notify();
    scheduleSync(backoffDelay());
    return;
  }
  if (response.status === 401) {
    // Session expired/invalid: retrying the same request forever can't help.
    signedInFlag = false;
    status = 'error';
    clearTimeout(syncTimer);
    notify();
    return;
  }
  if (response.status === 409) {
    const data = await response.json().catch(() => ({}));
    current = mergeStates(current, data.state || defaultState());
    if (data.etag) etag = data.etag;
    persistLocalNow();
    notify();
    if (attempt < 3) return pushToServer(attempt + 1);
    syncFailCount++;
    status = 'error';
    notify();
    scheduleSync(backoffDelay());
    return;
  }
  if (response.status >= 500) {
    // Server-side/transient: back off and keep retrying.
    syncFailCount++;
    status = 'error';
    notify();
    scheduleSync(backoffDelay());
    return;
  }
  if (!response.ok) {
    // Other 4xx: a permanent client error: retrying the identical request won't help.
    status = 'error';
    notify();
    return;
  }
  const data = await response.json();
  etag = data.etag;
  syncFailCount = 0;
  status = 'idle';
  notify();
}

async function pullAndMerge() {
  status = 'syncing';
  notify();
  try {
    const response = await apiFetch('/api/state');
    const data = await response.json();
    if (data.state) {
      current = mergeStates(current, data.state);
      persistLocalNow();
    }
    etag = data.etag;
    await pushToServer();
  } catch {
    status = 'error';
    notify();
  }
}

async function checkSession() {
  try {
    const response = await apiFetch('/api/session');
    const data = await response.json();
    signedInFlag = !!data.signedIn;
    if (signedInFlag) await pullAndMerge();
  } catch {
    // Offline or server unreachable: stay local-only, never block startup.
    // (Re-tried on the next 'online' event or visibility change below.)
  }
}

checkSession();

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  // Coming back online (or re-opening a backgrounded tab) after an offline
  // launch must not leave sync permanently off for the rest of the session.
  window.addEventListener('online', () => {
    if (!signedInFlag) checkSession();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushNow();
    } else if (document.visibilityState === 'visible' && !signedInFlag) {
      checkSession();
    }
  });
  window.addEventListener('pagehide', flushNow);
}

export const store = {
  get: getPath,
  set: setPath,
  update(path, fn) {
    setPath(path, fn(getPath(path)));
  },
  /** Deletes one game by id and tombstones it so a later merge can't resurrect it. */
  removeGame(id) {
    const now = Date.now();
    current.games = (current.games || []).filter((g) => g.id !== id);
    current.tombstones = current.tombstones || { games: {} };
    current.tombstones.games = current.tombstones.games || {};
    current.tombstones.games[id] = now;
    current.updatedAt.games = now;
    persistLocal();
    notify();
    scheduleSync();
  },
  /** Wholesale-replaces a section (progress reset) and stamps a reset timestamp
   *  so union-merged sub-collections (games, lessons, puzzles.log) can't bring
   *  back pre-reset entries from a stale remote (or local) copy. */
  resetSection(section, value) {
    const now = Date.now();
    current[section] = value;
    current.updatedAt[section] = now;
    current.resetAt = current.resetAt || {};
    current.resetAt[section] = now;
    persistLocal();
    notify();
    scheduleSync();
  },
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  signedIn() {
    return signedInFlag;
  },
  async signIn(code) {
    try {
      const response = await apiFetch('/api/login', { method: 'POST', body: JSON.stringify({ code }) });
      if (!response.ok) return false;
      signedInFlag = true;
      await pullAndMerge();
      return true;
    } catch {
      return false;
    }
  },
  signOut() {
    signedInFlag = false;
    etag = null;
    status = 'off';
    clearTimeout(syncTimer);
    apiFetch('/api/logout', { method: 'POST' }).catch(() => {});
  },
  syncNow() {
    return pushToServer();
  },
  syncStatus() {
    return status;
  },
  exportJSON() {
    return JSON.stringify(current);
  },
  importJSON(str) {
    const parsed = JSON.parse(str);
    if (!isValidBackup(parsed)) {
      throw new Error('That is not a valid Chess Lab progress backup.');
    }
    const merged = deepDefaults(defaultState(), parsed);
    const now = Date.now();
    merged.updatedAt = merged.updatedAt || {};
    // Stamp every section as freshly changed so a later merge with an
    // older-but-not-yet-synced remote copy can't discard the import.
    for (const key of Object.keys(merged)) {
      if (key === 'v' || key === 'updatedAt' || key === 'resetAt' || key === 'tombstones') continue;
      merged.updatedAt[key] = now;
    }
    current = merged;
    persistLocalNow();
    notify();
    scheduleSync();
  },
};

export { mergeStates, defaultState, KNOWN_SECTIONS };
