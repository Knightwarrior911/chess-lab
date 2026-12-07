// Local-first progress store with debounced localStorage persistence and
// debounced cloud sync (private /api/state). See CONTRACT.md for the full
// state shape and the conflict-merge rules implemented in mergeStates().

const STORAGE_KEY = 'chesslab:v1';
const SAVE_DEBOUNCE_MS = 250;
const SYNC_DEBOUNCE_MS = 3000;
const MAX_GAMES = 500;

function defaultState() {
  return {
    v: 1,
    updatedAt: {},
    settings: {
      theme: 'light', sound: true, voice: true, voiceName: null, voiceRate: 1.0, captions: true,
      coords: true, legal: true, autoQueen: false, evalBar: true,
      boardTheme: 'green', moveFeedback: true,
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

function mergeById(a = {}, b = {}, tsOf) {
  const result = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const av = a[key];
    const bv = b[key];
    if (av == null) result[key] = bv;
    else if (bv == null) result[key] = av;
    else result[key] = tsOf(bv) > tsOf(av) ? bv : av;
  }
  return result;
}

// games: array of {id, ms, ...} — union by id, keep the newer entry, newest first.
function mergeGames(a = [], b = [], tsOf) {
  const byId = new Map();
  for (const item of a) byId.set(item.id, item);
  for (const item of b) {
    const existing = byId.get(item.id);
    if (!existing || tsOf(item) >= tsOf(existing)) byId.set(item.id, item);
  }
  return [...byId.values()].sort((x, y) => (y.ms || 0) - (x.ms || 0)).slice(0, MAX_GAMES);
}

// Per top-level section, the side with the newer updatedAt[section] wins
// wholesale — except games, lessons (id-keyed unions) and puzzles.log
// (merged into whichever puzzles section otherwise won).
function mergeStates(local, remote) {
  const result = { v: 1, updatedAt: {} };
  const sections = new Set([
    ...Object.keys(local || {}), ...Object.keys(remote || {}),
    'games', 'lessons', 'puzzles',
  ]);
  sections.delete('v');
  sections.delete('updatedAt');
  for (const section of sections) {
    const lu = local?.updatedAt?.[section] || 0;
    const ru = remote?.updatedAt?.[section] || 0;
    const localVal = local?.[section];
    const remoteVal = remote?.[section];
    if (section === 'games') {
      result.games = mergeGames(localVal || [], remoteVal || [], (g) => g.ms || 0);
    } else if (section === 'lessons') {
      result.lessons = mergeById(localVal || {}, remoteVal || {}, (l) => l.ms || 0);
    } else if (section === 'puzzles') {
      const winner = ru > lu ? (remoteVal || {}) : (localVal || {});
      result.puzzles = {
        ...winner,
        log: mergeById((localVal || {}).log || {}, (remoteVal || {}).log || {}, (e) => e.ms || 0),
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

function scheduleSync() {
  if (!signedInFlag) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => pushToServer(), SYNC_DEBOUNCE_MS);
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
  try {
    const response = await apiFetch('/api/state', {
      method: 'PUT',
      body: JSON.stringify({ state: current, etag }),
    });
    if (response.status === 409) {
      const data = await response.json();
      current = mergeStates(current, data.state || defaultState());
      etag = data.etag;
      persistLocalNow();
      notify();
      if (attempt < 3) return pushToServer(attempt + 1);
      status = 'error';
      notify();
      return;
    }
    if (!response.ok) throw new Error('sync failed');
    const data = await response.json();
    etag = data.etag;
    status = 'idle';
    notify();
  } catch {
    status = 'error';
    notify();
    scheduleSync();
  }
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
  }
}

checkSession();

export const store = {
  get: getPath,
  set: setPath,
  update(path, fn) {
    setPath(path, fn(getPath(path)));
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
    current = deepDefaults(defaultState(), JSON.parse(str));
    persistLocalNow();
    notify();
    scheduleSync();
  },
};
