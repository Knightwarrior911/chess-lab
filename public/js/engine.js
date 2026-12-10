// Engine — UCI wrapper around Stockfish for Chess Lab.
// All scores are from WHITE's perspective: { cp: number } or { mate: number } (mate > 0 = White mates).
import { Chess, validateFen } from '/js/vendor/chess.js';

const WORKER_URL = '/js/engine/stockfish-19-lite-single.js';
const STALL_MS = 20000; // a live search prints something at least every few seconds

/**
 * Why Stockfish cannot search this FEN, or null. Stockfish 19 exits on impossible positions,
 * which chess.js validateFen still accepts (side not to move in check, touching kings, …).
 */
export function fenProblem(fen) {
  const v = validateFen(fen);
  if (!v.ok) return v.error;
  const c = new Chess(fen);
  const idle = c.turn() === 'w' ? 'b' : 'w';
  const king = c.findPiece({ type: 'k', color: idle })[0];
  if (king && c.isAttacked(king, c.turn())) return 'The side that just moved is still in check (or the kings touch).';
  for (const color of ['w', 'b']) {
    const n = { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 };
    for (const row of c.board()) for (const x of row) if (x && x.color === color) n[x.type]++;
    const promoted = Math.max(0, n.q - 1) + Math.max(0, n.r - 2) + Math.max(0, n.b - 2) + Math.max(0, n.n - 2);
    if (n.p > 8 || promoted > 8 - n.p) return `${color === 'w' ? 'White' : 'Black'} has more pieces than a real game allows.`;
  }
  return null;
}

// Search budgets per Settings → Analysis strength. depth is the target; movetime caps slow phones.
// Measured against a deep full-net reference on 80 grandmaster positions: depth 10–12 picked a
// move costing >5% win chance in 6–9% of positions, ~1 s searches in about 1%.
const BUDGETS = {
  fast: { live: { depth: 12 }, move: { depth: 10 }, review: { depth: 12 }, hint: { depth: 12 }, analysis: { depth: 18 } },
  strong: {
    live: { depth: 20, movetime: 2500 }, move: { depth: 18, movetime: 1000 }, review: { depth: 18, movetime: 1000 },
    hint: { depth: 18, movetime: 1500 }, analysis: { depth: 24 },
  },
  deep: {
    live: { depth: 24, movetime: 5000 }, move: { depth: 22, movetime: 2500 }, review: { depth: 22, movetime: 2500 },
    hint: { depth: 22, movetime: 2500 }, analysis: { depth: 30 },
  },
};
export const ANALYSIS_LEVELS = ['fast', 'strong', 'deep'];
export function searchBudget(kind, level) {
  return (BUDGETS[level] || BUDGETS.strong)[kind];
}

function splitUci(uci) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined };
}

function sideToMove(fen) {
  return fen.split(' ')[1] === 'b' ? 'b' : 'w';
}

function withTurn(fen, color) {
  const parts = fen.split(' ');
  parts[1] = color;
  return parts.join(' ');
}

function normalizeScore(score, mover) {
  if (mover === 'w') return score;
  if (score.mate != null) return { mate: -score.mate };
  return { cp: -score.cp };
}

function parseInfoLine(line) {
  const pvMatch = line.match(/\bpv (.+)$/);
  if (!pvMatch) return null;
  const pv = pvMatch[1].trim().split(/\s+/);
  if (!pv.length || !pv[0]) return null;
  const depthMatch = line.match(/\bdepth (\d+)/);
  const multipvMatch = line.match(/\bmultipv (\d+)/);
  const cpMatch = line.match(/\bscore cp (-?\d+)/);
  const mateMatch = line.match(/\bscore mate (-?\d+)/);
  let score = null;
  if (mateMatch) score = { mate: parseInt(mateMatch[1], 10) };
  else if (cpMatch) score = { cp: parseInt(cpMatch[1], 10) };
  if (!score) return null;
  return {
    depth: depthMatch ? parseInt(depthMatch[1], 10) : 0,
    multipv: multipvMatch ? parseInt(multipvMatch[1], 10) : 1,
    score,
    pv,
    bound: /\b(lowerbound|upperbound)\b/.test(line),
  };
}

function pvToSan(fen, pv) {
  const chess = new Chess(fen);
  const sans = [];
  for (const uci of pv) {
    const { from, to, promotion } = splitUci(uci);
    let mv;
    try {
      mv = chess.move({ from, to, promotion });
    } catch {
      break;
    }
    if (!mv) break;
    sans.push(mv.san);
  }
  return sans;
}

function createWorkerTransport() {
  if (typeof Worker === 'undefined') {
    throw new Error('Worker is not available in this environment; pass a {transport} to new Engine()');
  }
  const worker = new Worker(WORKER_URL);
  let handler = null;
  let errorHandler = null;
  worker.onmessage = (ev) => {
    if (handler) handler(typeof ev.data === 'string' ? ev.data : String(ev.data));
  };
  worker.onerror = (ev) => {
    ev.preventDefault?.();
    if (errorHandler) errorHandler(ev);
  };
  return {
    send(cmd) {
      worker.postMessage(cmd);
    },
    onMessage(cb) {
      handler = cb;
    },
    onError(cb) {
      errorHandler = cb;
    },
    terminate() {
      worker.terminate();
    },
  };
}

export class Engine {
  static _shared = null;

  // opts: { transport } — transport is injected so tests (and future non-worker hosts) can drive a real UCI engine.
  // Engine.shared() with no args returns/creates the app-wide singleton; an opts object is only honored on first creation.
  static shared(opts) {
    if (!Engine._shared) Engine._shared = new Engine(opts);
    return Engine._shared;
  }

  static resetShared() {
    if (Engine._shared) Engine._shared.destroy();
    Engine._shared = null;
  }

  constructor({ transport } = {}) {
    this._factory = transport ? null : createWorkerTransport; // only self-made workers can be rebuilt
    this._transport = transport || createWorkerTransport();
    this._current = null; // in-flight search state
    this._readyWaiters = [];
    this._uciReadyResolve = null;
    this._watchdog = null;
    this._initPromise = this._init();
  }

  _init() {
    return new Promise((resolve) => {
      this._uciReadyResolve = resolve;
      this._transport.onMessage((line) => this._onLine(line));
      this._transport.onError?.(() => this._restart());
      this._transport.send('uci');
    });
  }

  // The engine died or went silent mid-search: fail the search and, for our own worker, start a
  // fresh one so later analyse() calls work instead of queueing forever behind a lost bestmove.
  _restart() {
    clearTimeout(this._watchdog);
    const state = this._current;
    this._current = null;
    if (state) state.reject({ crashed: true });
    if (!this._factory) return;
    const waiters = this._readyWaiters;
    this._readyWaiters = [];
    try { this._transport.terminate(); } catch { /* already gone */ }
    this._transport = this._factory();
    this._initPromise = this._init();
    this._initPromise.then(() => {
      for (const w of waiters) this._waitReady().then(w);
    });
  }

  // Armed while a search or an isready is outstanding; any engine output restarts the countdown.
  _settleWatchdog() {
    clearTimeout(this._watchdog);
    if (!this._destroyed && (this._current || this._readyWaiters.length)) this._watchdog = setTimeout(() => this._restart(), STALL_MS);
  }

  _onLine(rawLine) {
    const line = String(rawLine).trim();
    if (!line) return;
    this._settleWatchdog();
    if (line === 'uciok') {
      if (this._uciReadyResolve) {
        const resolve = this._uciReadyResolve;
        this._uciReadyResolve = null;
        resolve();
      }
      return;
    }
    if (line === 'readyok') {
      const waiter = this._readyWaiters.shift();
      this._settleWatchdog();
      if (waiter) waiter();
      return;
    }
    if (line.startsWith('info ') || line === 'info') {
      if (this._current) this._handleInfoLine(line);
      return;
    }
    if (line.startsWith('bestmove')) {
      this._handleBestmove(line);
      return;
    }
  }

  _handleInfoLine(line) {
    const info = parseInfoLine(line);
    if (!info) return;
    const state = this._current;
    const normalized = normalizeScore(info.score, state.mover);
    if (!info.bound) {
      state.linesByIdx.set(info.multipv, { depth: info.depth, score: normalized, pv: info.pv });
    }
    if (state.onInfo) {
      state.onInfo({ multipv: info.multipv, depth: info.depth, score: normalized, pv: info.pv, san: pvToSan(state.fen, info.pv) });
    }
  }

  _handleBestmove(line) {
    const state = this._current;
    this._current = null;
    this._settleWatchdog();
    if (!state) return; // stray bestmove (shouldn't normally happen)
    const match = line.match(/bestmove (\S+)/);
    const bestmove = match ? match[1] : null;
    if (state.cancelled) {
      state.reject({ cancelled: true });
      return;
    }
    // Lines are the latest exact report per multipv slot; a search stopped mid-iteration can leave
    // two slots reporting the same root move from different depths, so keep each move once.
    const seen = new Set();
    const lines = Array.from(state.linesByIdx.entries())
      .sort((a, b) => a[0] - b[0])
      .filter(([, l]) => !seen.has(l.pv[0]) && seen.add(l.pv[0]))
      .map(([, l], i) => ({ multipv: i + 1, depth: l.depth, score: l.score, pv: l.pv, san: pvToSan(state.fen, l.pv) }));
    state.resolve({ bestmove, lines });
  }

  _waitReady() {
    return new Promise((resolve) => {
      this._readyWaiters.push(resolve);
      this._settleWatchdog();
      this._transport.send('isready');
    });
  }

  async ready() {
    await this._initPromise;
    await this._waitReady();
  }

  _startSearch(fen, { depth, movetime, multipv, onInfo, uciElo }) {
    let resolve, reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const state = {
      fen,
      mover: sideToMove(fen),
      onInfo,
      linesByIdx: new Map(),
      cancelled: false,
      resolve,
      reject,
      promise,
    };
    this._current = state;
    this._settleWatchdog();
    this._transport.send(`setoption name MultiPV value ${multipv}`);
    if (uciElo) {
      this._transport.send('setoption name UCI_LimitStrength value true');
      this._transport.send(`setoption name UCI_Elo value ${Math.round(uciElo)}`);
    } else {
      this._transport.send('setoption name UCI_LimitStrength value false');
    }
    this._transport.send(`position fen ${fen}`);
    // depth and movetime combine (UCI stops at whichever comes first); neither → depth 14.
    const limits = [];
    if (depth != null) limits.push(`depth ${depth}`);
    if (movetime != null) limits.push(`movetime ${movetime}`);
    this._transport.send(`go ${limits.length ? limits.join(' ') : 'depth 14'}`);
    return promise;
  }

  async analyse(fen, { depth, movetime, multipv = 1, onInfo, uciElo } = {}) {
    const problem = fenProblem(fen);
    if (problem) throw { invalid: true, message: problem };
    await this._initPromise;
    // Serialize the cancel-previous + start-new setup phase so two overlapping analyse() calls
    // can never both see no in-flight search and race to set this._current.
    let searchPromise;
    this._lock = (this._lock || Promise.resolve()).then(async () => {
      if (this._current) {
        const prev = this._current;
        prev.cancelled = true;
        this._transport.send('stop');
        await prev.promise.catch(() => {});
      }
      await this._waitReady();
      searchPromise = this._startSearch(fen, { depth, movetime, multipv, onInfo, uciElo });
    });
    await this._lock;
    return searchPromise;
  }

  stop() {
    if (this._current) {
      this._current.cancelled = true;
      this._transport.send('stop');
    }
  }

  newGame() {
    this.stop();
    this._transport.send('ucinewgame');
  }

  destroy() {
    this._destroyed = true;
    this.stop();
    this._readyWaiters = [];
    clearTimeout(this._watchdog);
    this._transport.terminate();
  }
}

export function scoreToWin(score) {
  if (score.mate != null) return score.mate > 0 ? 100 : 0;
  const cp = score.cp;
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

export function formatScore(score) {
  if (score.mate != null) {
    const m = score.mate;
    return m > 0 ? `M${m}` : `-M${Math.abs(m)}`;
  }
  const v = score.cp / 100;
  const sign = v >= 0 ? '+' : '-';
  return `${sign}${Math.abs(v).toFixed(1)}`;
}

// --- bot move selection -------------------------------------------------

const PIECE_VALUES = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

function approxMoverCp(score, mover) {
  // Collapse {cp}|{mate} (White-perspective) into one comparable centipawn-ish
  // scale, then flip to the mover's own point of view.
  let cp;
  if (score.mate != null) {
    const m = score.mate;
    cp = m > 0 ? 10000 - (m - 1) * 10 : -10000 - (m + 1) * 10;
  } else {
    cp = score.cp;
  }
  return mover === 'w' ? cp : -cp;
}

function isMateInOneForMover(score, mover) {
  if (score.mate == null) return false;
  return mover === 'w' ? score.mate === 1 : score.mate === -1;
}

function weightedPick(items, weightFn) {
  const total = items.reduce((s, it) => s + Math.max(0, weightFn(it)), 0);
  if (total <= 0) return items[Math.floor(Math.random() * items.length)];
  let r = Math.random() * total;
  for (const it of items) {
    r -= Math.max(0, weightFn(it));
    if (r <= 0) return it;
  }
  return items[items.length - 1];
}

function buildMoveResult(fen, uci, source) {
  const { from, to, promotion } = splitUci(uci);
  const chess = new Chess(fen);
  const mv = chess.move({ from, to, promotion });
  return { uci, san: mv.san, from: mv.from, to: mv.to, promotion: mv.promotion, source };
}

async function getBookMoves(bot, fen) {
  const book = bot.book;
  if (!book || book.type === 'none') return null;
  let mod;
  try {
    mod = await import('/js/explorer.js');
  } catch {
    return null;
  }
  try {
    if (book.type === 'legend' && book.id) {
      const legend = mod.legendBook ? await mod.legendBook(book.id, fen) : null;
      if (legend && legend.length) return legend;
      return mod.lookup ? await mod.lookup(fen) : null;
    }
    if (book.type === 'explorer' && mod.lookup) {
      return await mod.lookup(fen);
    }
  } catch {
    return null;
  }
  return null;
}

// UCI_Elo is calibrated at 120s+1s (several seconds a move); 400 ms is fine for club levels, but
// master-level play needs more search or it plays well below its label.
export function strengthFor(elo) {
  if (elo >= 2900) return { full: true, movetime: 1500 };
  if (elo >= 2000) return { uciElo: Math.min(3190, Math.round(elo)), movetime: 1200 };
  if (elo >= 1320) return { uciElo: Math.round(elo), movetime: 400 };
  const lo = 250, hi = 1320;
  const t = Math.min(1, Math.max(0, (elo - lo) / (hi - lo)));
  const depth = Math.round(1 + t * 7);
  const multipv = elo < 600 ? 8 : elo < 1000 ? 6 : 4;
  const temperature = Math.round(400 + ((elo - 300) * (25 - 400)) / (1300 - 300));
  const blunder = Math.max(0, Math.min(0.4, 0.4 - ((elo - 250) / 1000) * 0.4));
  const thinkMs = [500 + Math.round((1 - t) * 1000), 1200 + Math.round((1 - t) * 1800)];
  return { depth, multipv, temperature: Math.max(15, temperature), blunder, thinkMs, seeMates: true };
}

export async function botMove(fen, bot, { plyCount = 0, history = [] } = {}) {
  const params = bot.engine || {};
  const mover = sideToMove(fen);

  if (bot.book && bot.book.type !== 'none' && plyCount < (bot.book.depth ?? 0)) {
    const moves = await getBookMoves(bot, fen);
    const minGames = bot.book.minGames || 0;
    const filtered = (moves || []).filter((m) => (m.n || 0) >= minGames);
    if (filtered.length) {
      const picked = weightedPick(filtered, (m) => m.n);
      try {
        const result = buildMoveResult(fen, picked.uci, 'book');
        return result;
      } catch {
        // fall through to engine if the book entry turns out illegal
      }
    }
  }

  const engine = Engine.shared();

  if (params.full) {
    const res = await engine.analyse(fen, { movetime: params.movetime ?? 1000, multipv: 1 });
    return buildMoveResult(fen, res.bestmove, 'engine');
  }

  if (params.uciElo) {
    const res = await engine.analyse(fen, { movetime: params.movetime ?? 400, multipv: 1, uciElo: params.uciElo });
    return buildMoveResult(fen, res.bestmove, 'engine');
  }

  // Weak mode: depth-limited multipv search, softmax-sampled by temperature, occasional blunders.
  const depth = params.depth || 6;
  const multipv = params.multipv || 6;
  const temperature = params.temperature ?? 400;
  const blunderProb = params.blunder ?? 0;
  const res = await engine.analyse(fen, { depth, multipv });
  const candidates = res.lines.map((l) => ({ uci: l.pv[0], score: l.score }));

  const hasMateIn1 = candidates.some((c) => isMateInOneForMover(c.score, mover));
  const allowBlunder = !(hasMateIn1 && params.seeMates !== false);

  if (allowBlunder && Math.random() < blunderProb) {
    const chess = new Chess(fen);
    const legal = chess.moves({ verbose: true });
    if (legal.length) {
      const m = legal[Math.floor(Math.random() * legal.length)];
      const uci = `${m.from}${m.to}${m.promotion || ''}`;
      return buildMoveResult(fen, uci, 'random');
    }
  }

  const bestCp = Math.max(...candidates.map((c) => approxMoverCp(c.score, mover)));
  const picked = weightedPick(candidates, (c) => Math.exp(-(bestCp - approxMoverCp(c.score, mover)) / Math.max(1, temperature)));
  return buildMoveResult(fen, picked.uci, 'engine');
}
