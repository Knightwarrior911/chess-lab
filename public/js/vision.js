// Reads a real chessboard from a fixed camera. Pure maths on pixels, no DOM, so it runs under node --test.
//
// Pieces are never recognised by shape. The position is always known, so each still picture only has to answer
// "which legal move explains what changed?". Per square there are two clues: how much it changed since the last
// agreed picture, and whether it now looks empty, white or black (learned from squares whose content is known).
//
// Squares are indexed as in a FEN: 0 = a8, 7 = h8, 63 = h1. Board coordinates: x 0..8 from the a-file, y 0..8
// from the 8th rank down. Corners are always given in the order a8, h8, h1, a1, in picture pixels.
import { Chess } from '/js/vendor/chess.js';

const GRID = 8;                    // samples per square side
const PATCH = GRID * GRID * 3;
const INSET = 0.08;                // part of the square left out at each edge
const PIECE_HEIGHT = { p: 0.85, r: 1.05, n: 1.25, b: 1.4, q: 1.6, k: 1.9 }; // in squares
const PIECE_RADIUS = 0.27;
const EMPTY = 0; const WHITE = 1; const BLACK = 2;
const FEATURES = 5;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const median = (list) => {
  const s = [...list].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : 0;
};
const shadeOf = (i) => ((i >> 3) + i) & 1; // 0 light, 1 dark
export const squareName = (i) => 'abcdefgh'[i & 7] + (8 - (i >> 3));

// ------------------------------------------------------------------ geometry

/** 3x3 homography (row-major, h33 = 1) taking board coordinates to picture pixels. */
export function homography(corners) {
  const src = [[0, 0], [8, 0], [8, 8], [0, 8]];
  const m = [];
  src.forEach(([x, y], i) => {
    const [u, v] = corners[i];
    m.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  });
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < 1e-9) return null;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const k = m[r][c] / m[c][c];
      for (let j = c; j < 9; j++) m[r][j] -= k * m[c][j];
    }
  }
  return [...m.map((row, i) => row[8] / row[i]), 1];
}

export function project(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

/** Four corners in any order → clockwise in the picture; null unless they form a usable convex shape. */
export function orderCorners(points) {
  const cx = points.reduce((s, p) => s + p[0], 0) / 4;
  const cy = points.reduce((s, p) => s + p[1], 0) / 4;
  const out = [...points].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const [a, b, c] = [out[i], out[(i + 1) % 4], out[(i + 2) % 4]];
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) <= 0) return null;
    area += (a[0] * b[1] - b[0] * a[1]) / 2;
  }
  return area > 4000 ? out : null;
}

/** Focal length in pixels from the perspective of the square board; an ordinary phone lens when seen from straight above. */
function focalLength(H, width, height) {
  const [a, b] = [0, 1].map((j) => [H[j] - (width / 2) * H[6 + j], H[3 + j] - (height / 2) * H[6 + j], H[6 + j]]);
  const across = a[0] * b[0] + a[1] * b[1]; const diff = (a[0] ** 2 + a[1] ** 2 - b[0] ** 2 - b[1] ** 2) / 2;
  const g = -(across * a[2] * b[2] + diff * (a[2] ** 2 - b[2] ** 2) / 2) / (across ** 2 + diff ** 2 || 1);
  const side = Math.max(width, height);
  const size = (a[0] ** 2 + a[1] ** 2 + b[0] ** 2 + b[1] ** 2) / 2;
  if (Math.hypot(across, diff) < size * 0.04 || g <= 0) return 0.8 * side;
  return clamp(1 / Math.sqrt(g), 0.5 * side, 1.4 * side);
}

/** Where the camera stands, in board units (z = height). */
function cameraPosition(H, width, height) {
  const f = focalLength(H, width, height);
  const col = (j) => [(H[j] - (width / 2) * H[6 + j]) / f, (H[3 + j] - (height / 2) * H[6 + j]) / f, H[6 + j]];
  const [a, b, t] = [col(0), col(1), col(2)];
  const scale = 2 / (Math.hypot(...a) + Math.hypot(...b));
  const s = t[2] < 0 ? -scale : scale;
  const r1 = a.map((v) => v * s); const r2 = b.map((v) => v * s); const T = t.map((v) => v * s);
  const r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
  const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  return { x: -dot(r1, T), y: -dot(r2, T), z: Math.max(3, Math.abs(dot(r3, T))) };
}

/** How steeply the camera looks at the middle of the board, in degrees (90 = straight down). */
export function cameraAngle(corners, width, height) {
  const H = homography(corners);
  if (!H) return 0;
  const c = cameraPosition(H, width, height);
  return Math.atan2(c.z, Math.hypot(c.x - 4, c.y - 4)) * 180 / Math.PI;
}

// ------------------------------------------------------------------ pixels

// Cells just outside the board, after the 64 squares: an arm reaching in always crosses them.
const RIM = [];
for (let y = -1; y <= 8; y++) for (let x = -1; x <= 8; x++) if (x < 0 || y < 0 || x > 7 || y > 7) RIM.push([x, y]);
const CELLS = 64 + RIM.length;

/** Returns sample(imageData) → Float32Array with an 8x8 RGB patch for each of the 64 squares, then the rim. */
export function makeSampler(corners, width, height) {
  const H = homography(corners);
  if (!H) return null;
  const SUB = 2;
  const offsets = new Int32Array(CELLS * GRID * GRID * SUB * SUB);
  const step = (1 - 2 * INSET) / (GRID * SUB);
  let n = 0;
  for (let s = 0; s < CELLS; s++) {
    const [col, row] = s < 64 ? [s & 7, s >> 3] : RIM[s - 64];
    for (let cell = 0; cell < GRID * GRID; cell++) {
      for (let k = 0; k < SUB * SUB; k++) {
        const gx = (cell % GRID) * SUB + (k % SUB); const gy = ((cell / GRID) | 0) * SUB + ((k / SUB) | 0);
        const [u, v] = project(H, col + INSET + (gx + 0.5) * step, row + INSET + (gy + 0.5) * step);
        offsets[n++] = (clamp(Math.round(v), 0, height - 1) * width + clamp(Math.round(u), 0, width - 1)) * 4;
      }
    }
  }
  return ({ data }) => {
    const out = new Float32Array(CELLS * PATCH);
    let o = 0;
    for (let i = 0; i < out.length; i += 3) {
      let r = 0; let g = 0; let b = 0;
      for (let k = 0; k < SUB * SUB; k++) { const p = offsets[o++]; r += data[p]; g += data[p + 1]; b += data[p + 2]; }
      out[i] = r / 4; out[i + 1] = g / 4; out[i + 2] = b / 4;
    }
    return out;
  };
}

/** Per-channel exposure change between two pictures, taken from the typical square so moved pieces do not count,
 *  leaving out burnt-out highlights. */
function exposure(from, to) {
  return [0, 1, 2].map((c) => {
    const ratios = [];
    for (let s = 0; s < 64; s++) {
      let a = 0; let b = 0;
      for (let i = s * PATCH + c, e = (s + 1) * PATCH; i < e; i += 3) if (from[i] < 245 && to[i] < 245) { a += from[i]; b += to[i]; }
      if (a) ratios.push((b + PATCH) / (a + PATCH));
    }
    return median(ratios) || 1;
  });
}

function patchDistance(a, sa, b, sb, gain) {
  let sum = 0;
  for (let i = 0; i < PATCH; i += 3) {
    const p = sa * PATCH + i; const q = sb * PATCH + i;
    // Overexposed highlights stop at 255 whatever the gain.
    const off = (c) => Math.abs(Math.min(255, a[p + c] * gain[c]) - Math.min(255, b[q + c]));
    sum += Math.max(off(0), off(1), off(2));
  }
  return sum / (GRID * GRID);
}

const NO_GAIN = [1, 1, 1];

/** Change per square (or per cell, rim included) between two pictures, exposure removed. */
export function changes(from, to, cells = 64) {
  const gain = exposure(from, to);
  return Float32Array.from({ length: cells }, (_, s) => patchDistance(from, s, to, s, gain));
}

/** Brightness and colour of the middle of the square, its contrast and its edges. */
function features(patches, s) {
  const L = new Float32Array(GRID * GRID);
  let light = 0; let red = 0; let green = 0; let mid = 0;
  for (let k = 0; k < L.length; k++) {
    const p = s * PATCH + k * 3;
    L[k] = (patches[p] + 2 * patches[p + 1] + patches[p + 2]) / 4;
    const x = k % GRID; const y = (k / GRID) | 0;
    if (x < 2 || x > 5 || y < 2 || y > 5) continue;
    mid++; light += L[k];
    red += patches[p] - patches[p + 2];
    green += patches[p + 1] - (patches[p] + patches[p + 2]) / 2;
  }
  const mean = L.reduce((a, b) => a + b, 0) / L.length;
  const contrast = Math.sqrt(L.reduce((a, b) => a + (b - mean) ** 2, 0) / L.length);
  let edges = 0;
  for (let k = 0; k < L.length; k++) {
    if (k % GRID) edges += Math.abs(L[k] - L[k - 1]);
    if (k >= GRID) edges += Math.abs(L[k] - L[k - GRID]);
  }
  return [light / mid, red / mid, green / mid, contrast * 1.5, edges / L.length * 1.5];
}

/** Waits for hands to leave: feed() returns how long (ms) nothing on or around the board has moved. */
export class StillDetector {
  constructor() {
    this.noise = 1.5;
    this.base = null;
    this.since = 0;
  }

  reset() {
    this.base = null;
    this.since = 0;
  }

  feed(patches, now) {
    if (this.base) {
      const d = changes(this.base, patches, CELLS);
      this.noise += (clamp(median(d), 0.3, 6) - this.noise) * 0.05; // the typical cell shows sensor noise, not hands
      if (Math.max(...d) < Math.max(5, this.noise * 3.5)) return now - this.since;
    }
    this.base = patches;
    this.since = now;
    return 0;
  }
}

// ------------------------------------------------------------------ positions

function boardOf(fen) {
  const out = [];
  for (const ch of fen.split(' ')[0]) {
    if (ch === '/') continue;
    if (ch >= '1' && ch <= '8') for (let k = 0; k < Number(ch); k++) out.push('');
    else out.push(ch);
  }
  return out;
}
const kindOf = (piece) => (!piece ? EMPTY : piece < 'a' ? WHITE : BLACK);

/** What each kind of square content looks like, on light and on dark squares. */
class Looks {
  constructor() { this.groups = Array.from({ length: 6 }, () => null); }

  static samples(patches, board, skip = -1) {
    const lists = Array.from({ length: 6 }, () => []);
    for (let s = 0; s < 64; s++) if (s !== skip) lists[shadeOf(s) * 3 + kindOf(board[s])].push(features(patches, s));
    return lists;
  }

  learn(lists, weight = 1) {
    this.groups = lists.map((list, g) => {
      const old = this.groups[g];
      if (list.length < 2) return old;
      const mean = Array.from({ length: FEATURES }, (_, f) => list.reduce((a, x) => a + x[f], 0) / list.length);
      const spread = mean.map((m, f) => list.reduce((a, x) => a + (x[f] - m) ** 2, 0) / list.length + 36);
      if (!old) return { mean, spread };
      return { mean: mean.map((v, f) => old.mean[f] + (v - old.mean[f]) * weight), spread: spread.map((v, f) => old.spread[f] + (v - old.spread[f]) * weight) };
    });
    return this;
  }

  /** Support for [empty, white, black] on square s: 0 for the best match, down to -1. */
  read(f, s) {
    const cost = [0, 1, 2].map((k) => {
      const g = this.groups[shadeOf(s) * 3 + k];
      if (!g) return 1e6;
      const fit = (shade, edge = shade) => {
        // A shadow darkens the square and its colour alike, and its border adds contrast but few edges.
        // It may also only clip a corner and leave the middle bright.
        const border = (g.mean[0] * (1 - edge) * 0.6) ** 2;
        return f.reduce((a, v, i) => {
          const spread = g.spread[i] + (i === 3 ? border : i === 4 ? border / 6 : 0);
          return a + ((v - g.mean[i] * (i < 3 ? shade : 1)) ** 2) / spread + Math.log(spread);
        }, 0) / 2;
      };
      return k === EMPTY ? Math.min(fit(1), ...[0.85, 0.7, 0.55, 0.42].flatMap((shade) => [fit(shade) + 0.5, fit(1, shade) + 0.5])) : fit(1);
    });
    const best = Math.min(...cost);
    return cost.map((c) => Math.max(-1, (best - c) / 6));
  }
}

/** Follows one game. Give it still pictures with judge(); it never changes the game by itself. */
export class BoardReader {
  constructor(corners, width, height) {
    this.camera = cameraPosition(homography(corners), width, height);
    this.cover = new Map();
    this.looks = null;
    this.ref = null;       // the last picture whose position is known…
    this.refBoard = null;  // …and that position
    this.threshold = 12;
  }

  /** Learn from a picture of a known position. Returns {accuracy 0..1, wrong: [square names]}. */
  calibrate(patches, fen) {
    const board = boardOf(fen);
    this.looks = new Looks().learn(Looks.samples(patches, board));
    this.ref = patches;
    this.refBoard = board;
    // The weakest difference between a piece and an empty square of the same colour sets what counts as a change.
    const gaps = [];
    for (const kind of [WHITE, BLACK]) {
      for (const shade of [0, 1]) {
        const d = [];
        for (let a = 0; a < 64; a++) {
          if (kindOf(board[a]) !== kind || shadeOf(a) !== shade) continue;
          for (let b = 0; b < 64; b++) if (!board[b] && shadeOf(b) === shade) d.push(patchDistance(patches, a, patches, b, NO_GAIN));
        }
        if (d.length) gaps.push(d.sort((a, b) => a - b)[d.length >> 2]);
      }
    }
    this.threshold = clamp(Math.min(...gaps, 60) * 0.5, 4.5, 16);
    const wrong = [];
    for (let s = 0; s < 64; s++) {
      const seen = new Looks().learn(Looks.samples(patches, board, s)).read(features(patches, s), s);
      if (seen[kindOf(board[s])] < 0) wrong.push(squareName(s));
    }
    return { accuracy: 1 - wrong.length / 64, wrong };
  }

  /** The picture shows this position: use it as the new reference. */
  accept(patches, fen) {
    const board = boardOf(fen);
    if (this.looks) {
      const gain = exposure(this.ref, patches);
      const g = (gain[0] + 2 * gain[1] + gain[2]) / 4;
      for (const group of this.looks.groups) if (group) group.mean = group.mean.map((v) => v * g);
      this.looks.learn(Looks.samples(patches, board), 0.4);
    }
    this.ref = patches;
    this.refBoard = board;
  }

  /**
   * Something new lies across the edge of the board: an arm, or a captured piece put down there. The tops of the
   * pieces that moved also stick out over the edge; those cells do not count.
   */
  rimTouched(patches, board, moved) {
    const d = changes(this.ref, patches, CELLS);
    return RIM.some(([col, row], i) => d[64 + i] > Math.max(this.threshold, 12)
      && !moved.some((s) => this.hidesCell(board[s], s, col, row) || this.hidesCell(this.refBoard[s], s, col, row)));
  }

  /** How much of square t a piece standing on s hides from the camera, 0..1. */
  hides(piece, s, t) {
    return s === t ? 0 : this.hidesCell(piece, s, t & 7, t >> 3);
  }

  hidesCell(piece, s, col, row) {
    if (!piece || Math.max(Math.abs((s & 7) - col), Math.abs((s >> 3) - row)) > 3) return 0;
    const key = `${piece.toLowerCase()}${s},${col},${row}`;
    if (this.cover.has(key)) return this.cover.get(key);
    const { x, y, z } = this.camera;
    const sx = (s & 7) + 0.5; const sy = (s >> 3) + 0.5;
    const k = z / (z - Math.min(PIECE_HEIGHT[piece.toLowerCase()], z * 0.8));
    const ex = x + (sx - x) * k; const ey = y + (sy - y) * k; // where the top of the piece lands on the board
    const len2 = (ex - sx) ** 2 + (ey - sy) ** 2;
    let hit = 0;
    for (let i = 0; i < 25; i++) {
      const px = col + 0.18 + (i % 5) * 0.16; const py = row + 0.18 + ((i / 5) | 0) * 0.16;
      const along = len2 ? clamp(((px - sx) * (ex - sx) + (py - sy) * (ey - sy)) / len2, 0, 1) : 0;
      if (Math.hypot(px - sx - along * (ex - sx), py - sy - along * (ey - sy)) < PIECE_RADIUS) hit++;
    }
    this.cover.set(key, hit / 25);
    return hit / 25;
  }

  /** How well a position explains the picture. */
  score(board, seen) {
    const moved = [];
    for (let s = 0; s < 64; s++) if (board[s] !== this.refBoard[s]) moved.push(s);
    let total = 0;
    let fits = true;
    let odd = 0;   // squares that look like something else
    let loose = 0; // squares that changed but still look right
    let blind = 0; // how much of the worst square of the move is hidden
    for (let t = 0; t < 64; t++) {
      const look = seen.look[t][kindOf(board[t])];
      if (moved.includes(t)) {
        let hidden = 0;
        for (let s = 0; s < 64; s++) if (board[s]) hidden = Math.max(hidden, this.hides(board[s], s, t));
        blind = Math.max(blind, hidden);
        const vis = 1 - 0.7 * hidden;
        total += vis * (seen.change[t] + 1.5 * look);
        // Every square of the move has to agree, as far as the pieces in front let it be seen.
        const swap = kindOf(board[t]) === kindOf(this.refBoard[t]); // one piece replaced by another of its colour
        if (hidden < 0.5) {
          if (!swap && seen.change[t] < -hidden) fits = false;
          else if (look <= -0.95) odd++;
        }
      } else {
        let spill = 0;
        for (const s of moved) spill = Math.max(spill, this.hides(board[s], s, t), this.hides(this.refBoard[s], s, t));
        const clear = 1 - Math.min(1, spill * 2.5);
        total += clear * (1.5 * look - seen.change[t]);
        if (clear > 0.4 && seen.change[t] > 0.15) {
          if (look < -0.25) odd++;   // something else happened here: a hand, or another piece
          else loose++;              // a piece nudged inside its square
        }
      }
    }
    return { total, fits: fits && loose <= 3, odd, moved, blind };
  }

  /**
   * What happened since the reference picture? fen = position on screen; previousFen = the one before the last move.
   * → {type, moves: [{from, to, promotion, san}], suggestions: [moves], changed: [square names], rim}
   *   same    the board shows fen
   *   moves   play these one or two moves
   *   replace the last move was read too early (castling rook first, a piece slid further): undo it, play moves[0]
   *   undo    the last move was taken back
   * rim = something new also lies across the board's edge, so wait longer before believing it.
   *   unclear no legal move fits well enough; shifted  most of the picture changed (camera moved)
   */
  judge(patches, fen, previousFen = null) {
    const raw = changes(this.ref, patches);
    const gain = exposure(patches, this.ref);
    const normal = patches.map((v, i) => v * gain[i % 3]);
    const seen = {
      change: Array.from(raw, (d) => clamp((d - this.threshold) / (this.threshold * 0.8), -1, 1)),
      look: Array.from({ length: 64 }, (_, s) => this.looks.read(features(normal, s), s)),
    };
    const changed = [...raw.keys()].filter((s) => seen.change[s] > 0).map(squareName);
    const options = [];
    const add = (type, moves, position, cost) => {
      const board = boardOf(position);
      options.push({ type, moves, cost, board, ...this.score(board, seen) });
    };
    const lifted = (m) => seen.change[(8 - Number(m.from[1])) * 8 + m.from.charCodeAt(0) - 97] > 0;
    const legal = (f) => new Chess(f).moves({ verbose: true })
      .filter((m) => (!m.promotion || m.promotion === 'q'))
      .map((m) => ({ from: m.from, to: m.to, promotion: m.promotion, san: m.san, after: m.after }));

    add('same', [], fen, 0);
    for (const m of legal(fen)) {
      add('moves', [m], m.after, 0.3);
      if (lifted(m)) for (const r of legal(m.after)) if (lifted(r)) add('moves', [m, r], r.after, 1.2);
    }
    if (previousFen) {
      add('undo', [], previousFen, 0.6);
      for (const m of legal(previousFen)) if (m.after !== fen) add('replace', [m], m.after, 0.9);
    }
    for (const o of options) o.total -= o.cost;
    options.sort((a, b) => b.total - a.total);
    const [best, second] = options;
    const strip = (o) => o.moves.map(({ from, to, promotion, san }) => ({ from, to, promotion, san }));
    const suggestions = options.filter((o) => o.type === 'moves' && o.moves.length === 1).slice(0, 3).map((o) => strip(o)[0]);
    const margin = best.total - (second?.total ?? -Infinity);
    // When the squares that decide it are hidden behind other pieces, be surer or ask.
    // One odd-looking square (a shadow, a glare) is forgiven only for a clear winner.
    const need = best.odd > 1 ? Infinity : best.odd ? 3 : 1.2;
    if (best.fits && margin > need + 1.5 * Math.max(best.blind, second?.blind || 0)) return { type: best.type, moves: strip(best), suggestions, changed, margin, rim: this.rimTouched(patches, best.board, best.moved) };
    return { type: changed.length >= 24 ? 'shifted' : 'unclear', moves: [], suggestions, changed, margin };
  }
}

/**
 * Which way round is the board? Tries the four rotations of clockwise corners against a known position with White
 * and Black at opposite ends. Returns {corners in a8, h8, h1, a1 order, accuracy, wrong, squaresOk}, best first pick.
 */
export function orient(corners, imageData, fen) {
  const { width, height } = imageData;
  const board = boardOf(fen);
  let best = null;
  for (let r = 0; r < 4; r++) {
    const turned = [0, 1, 2, 3].map((i) => corners[(i + r) % 4]);
    const patches = makeSampler(turned, width, height)(imageData);
    const { accuracy, wrong } = new BoardReader(turned, width, height).calibrate(patches, fen);
    const light = [0, 1, 2].map((k) => median([...board.keys()].filter((s) => kindOf(board[s]) === k).map((s) => features(patches, s)[0])));
    const shade = [0, 1].map((c) => median([...board.keys()].filter((s) => !board[s] && shadeOf(s) === c).map((s) => features(patches, s)[0])));
    const score = accuracy + (light[WHITE] > light[BLACK] ? 0.5 : 0);
    if (!best || score > best.score) best = { score, corners: turned, accuracy, wrong, squaresOk: shade[0] > shade[1] };
  }
  return best;
}
