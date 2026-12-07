// Engine — UCI wrapper around Stockfish for Chess Lab.
// All scores are from WHITE's perspective: { cp: number } or { mate: number } (mate > 0 = White mates).
import { Chess } from '/js/vendor/chess.js';

const WORKER_URL = '/js/engine/stockfish-19-lite-single.js';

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
  worker.onmessage = (ev) => {
    if (handler) handler(typeof ev.data === 'string' ? ev.data : String(ev.data));
  };
  return {
    send(cmd) {
      worker.postMessage(cmd);
    },
    onMessage(cb) {
      handler = cb;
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
    this._transport = transport || createWorkerTransport();
    this._current = null; // in-flight search state
    this._readyWaiters = [];
    this._uciReadyResolve = null;
    this._initPromise = this._init();
  }

  _init() {
    return new Promise((resolve) => {
      this._uciReadyResolve = resolve;
      this._transport.onMessage((line) => this._onLine(line));
      this._transport.send('uci');
    });
  }

  _onLine(rawLine) {
    const line = String(rawLine).trim();
    if (!line) return;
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
    if (!state) return; // stray bestmove (shouldn't normally happen)
    const match = line.match(/bestmove (\S+)/);
    const bestmove = match ? match[1] : null;
    if (state.cancelled) {
      state.reject({ cancelled: true });
      return;
    }
    const lines = Array.from(state.linesByIdx.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([multipv, l]) => ({ multipv, depth: l.depth, score: l.score, pv: l.pv, san: pvToSan(state.fen, l.pv) }));
    state.resolve({ bestmove, lines });
  }

  _waitReady() {
    return new Promise((resolve) => {
      this._readyWaiters.push(resolve);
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
    this._transport.send(`setoption name MultiPV value ${multipv}`);
    if (uciElo) {
      this._transport.send('setoption name UCI_LimitStrength value true');
      this._transport.send(`setoption name UCI_Elo value ${Math.round(uciElo)}`);
    } else {
      this._transport.send('setoption name UCI_LimitStrength value false');
    }
    this._transport.send(`position fen ${fen}`);
    this._transport.send(movetime != null ? `go movetime ${movetime}` : `go depth ${depth}`);
    return promise;
  }

  async analyse(fen, { depth = 14, movetime, multipv = 1, onInfo, uciElo } = {}) {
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
    this.stop();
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

export function strengthFor(elo) {
  if (elo >= 2900) return { full: true, movetime: 1000 };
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
