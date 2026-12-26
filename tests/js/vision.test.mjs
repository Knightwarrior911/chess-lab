// The camera reader on drawn pictures: a small ray-caster puts cylinders on a chequered board, seen from an angle.
import './helpers/setup.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { Chess } = await import('/js/vendor/chess.js');
const V = await import('/js/vision.js');

const W = 640; const H = 480;
const HEIGHT = { p: 0.85, r: 1.05, n: 1.25, b: 1.4, q: 1.6, k: 1.9 };
const CAMERA = { x: 4.3, y: 11.5, z: 12 }; // White's side, about 58 degrees
const FOCAL = 620;

const unit = (v) => { const n = Math.hypot(...v); return v.map((a) => a / n); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const forward = unit([4 - CAMERA.x, 4 - CAMERA.y, -CAMERA.z]);
const right = unit([-forward[1], forward[0], 0]);
const down = cross(forward, right).map((v) => v * (cross(forward, right)[2] < 0 ? 1 : -1));

function toPixel(x, y) {
  const d = [x - CAMERA.x, y - CAMERA.y, -CAMERA.z];
  const dot = (a) => a[0] * d[0] + a[1] * d[1] + a[2] * d[2];
  return [W / 2 + FOCAL * dot(right) / dot(forward), H / 2 + FOCAL * dot(down) / dot(forward)];
}
const CORNERS = [toPixel(0, 0), toPixel(8, 0), toPixel(8, 8), toPixel(0, 8)];

/** Picture of a position. light = exposure; arm = square a hand rests on, reaching in from White's side. */
function picture(fen, { light = 1, arm = null, seed = 1 } = {}) {
  const men = [];
  fen.split(' ')[0].split('/').forEach((row, r) => {
    let f = 0;
    for (const ch of row) {
      if (ch > '0' && ch < '9') { f += Number(ch); continue; }
      men.push({ x: f + 0.5, y: r + 0.5, h: HEIGHT[ch.toLowerCase()], rgb: ch < 'a' ? [226, 208, 170] : [48, 38, 34] });
      f++;
    }
  });
  const data = new Uint8ClampedArray(W * H * 4);
  let n = seed;
  for (let v = 0; v < H; v++) {
    for (let u = 0; u < W; u++) {
      const ray = [0, 1, 2].map((i) => forward[i] + right[i] * (u - W / 2) / FOCAL + down[i] * (v - H / 2) / FOCAL);
      const reach = -CAMERA.z / ray[2];
      const gx = CAMERA.x + ray[0] * reach; const gy = CAMERA.y + ray[1] * reach;
      let rgb = gx < 0 || gy < 0 || gx >= 8 || gy >= 8 ? [92, 74, 58] : (Math.floor(gx) + Math.floor(gy)) % 2 ? [140, 92, 58] : [236, 216, 178];
      let near = Infinity;
      for (const m of men) {
        const ox = CAMERA.x - m.x; const oy = CAMERA.y - m.y;
        const a = ray[0] ** 2 + ray[1] ** 2; const b = ox * ray[0] + oy * ray[1];
        const disc = b * b - a * (ox * ox + oy * oy - 0.27 ** 2);
        if (disc < 0) continue;
        const enter = (-b - Math.sqrt(disc)) / a;
        const cap = (m.h - CAMERA.z) / ray[2]; // where the ray passes the height of the piece's top
        const t = Math.max(enter, cap);
        if (t < near && t < reach && t <= (-b + Math.sqrt(disc)) / a) { 
          near = t;
          const side = (CAMERA.x + ray[0] * t - m.x) / 0.27; // lit from the right
          rgb = m.rgb.map((c) => c * (cap > enter ? 1.02 : 0.72 + 0.2 * side));
        }
      }
      if (arm) {
        const t = (0.9 - CAMERA.z) / ray[2];
        const ax = CAMERA.x + ray[0] * t; const ay = CAMERA.y + ray[1] * t;
        if (Math.abs(ax - (arm.charCodeAt(0) - 96.5)) < 0.6 && ay > 8 - Number(arm[1])) rgb = [198, 142, 110];
      }
      n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
      const noise = ((n >>> 24) / 255 - 0.5) * 10;
      const p = (v * W + u) * 4;
      for (let c = 0; c < 3; c++) data[p + c] = rgb[c] * light + noise;
      data[p + 3] = 255;
    }
  }
  return { data, width: W, height: H };
}

const sample = V.makeSampler(CORNERS, W, H);
function reading(...sans) {
  const g = new Chess();
  const fens = [g.fen()];
  for (const s of sans) { g.move(s); fens.push(g.fen()); }
  const reader = new V.BoardReader(CORNERS, W, H);
  reader.calibrate(sample(picture(new Chess().fen())), new Chess().fen());
  reader.accept(sample(picture(g.fen(), { seed: 2 })), g.fen());
  return { g, fens, reader, judge: (fen, opts) => reader.judge(sample(picture(fen, { seed: 3, ...opts })), g.fen(), fens.at(-2) || null) };
}
const sans = (r) => [r.type, ...r.moves.map((m) => m.san)];
const after = (fen, ...moves) => { const g = new Chess(fen); for (const m of moves) g.move(m); return g.fen(); };

test('the board is found whichever corner comes first, and sideways boards are reported', () => {
  const image = picture(new Chess().fen());
  for (let r = 0; r < 4; r++) {
    const found = V.orient([0, 1, 2, 3].map((i) => CORNERS[(i + r) % 4]), image, new Chess().fen());
    assert.deepEqual(found.corners, CORNERS);
    assert.ok(found.accuracy > 0.95 && found.squaresOk);
  }
  assert.ok(Math.abs(V.cameraAngle(CORNERS, W, H) - 58) < 6);
  assert.equal(V.orderCorners([[0, 0], [10, 0], [5, 1], [5, 200]]), null);
});

test('a whole game is followed: never a wrong move, and any doubtful one is offered as a choice; captures, castling both ways, en passant, promotion', () => {
  const line = 'e4 c5 e5 d5 exd6 Nc6 dxe7 Bg4 exd8=Q+ Rxd8 Nf3 Nf6 Be2 Bd6 O-O O-O d3 Bxf3 Bxf3 Nd4 Bxb7 Rb8 Be4 Nxe4 dxe4 Bxh2+ Kxh2'.split(' ');
  const g = new Chess();
  const reader = new V.BoardReader(CORNERS, W, H);
  reader.calibrate(sample(picture(g.fen())), g.fen());
  let previous = null;
  const asked = [];
  line.forEach((san, i) => {
    const before = g.fen();
    g.move(san);
    const patches = sample(picture(g.fen(), { seed: i + 5 }));
    const read = reader.judge(patches, before, previous);
    if (read.type === 'unclear') {
      asked.push(san);
      assert.ok(read.suggestions.some((m) => m.san === san), `${san} not offered`);
    } else assert.deepEqual(sans(read), ['moves', san]);
    reader.accept(patches, g.fen());
    previous = before;
  });
  assert.ok(asked.length <= 2, `asked about ${asked}`);
});

test('two fast moves, a taken-back move and castling with the rook first', () => {
  const a = reading('e4', 'e5');
  assert.deepEqual(sans(a.judge(after(a.g.fen(), 'Nf3', 'Nc6'))), ['moves', 'Nf3', 'Nc6']);
  assert.deepEqual(sans(a.judge(a.fens.at(-2))), ['undo']);
  assert.deepEqual(sans(a.judge(a.g.fen())), ['same']);
  const b = reading('e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'Rf1');
  assert.deepEqual(sans(b.judge(after(b.fens.at(-2), 'O-O'))), ['replace', 'O-O']);
});

test('a change of light is not a move, and moves are still read after it', () => {
  const { g, judge } = reading('d4', 'd5');
  for (const light of [0.65, 1.35]) {
    assert.deepEqual(sans(judge(g.fen(), { light })), ['same']);
    assert.deepEqual(sans(judge(after(g.fen(), 'c4'), { light })), ['moves', 'c4']);
  }
});

test('half-made moves, illegal moves and resting hands are never read as moves', () => {
  const { g, judge } = reading('e4', 'e5');
  const start = g.fen().split(' ')[0];
  const lifted = `${start.replace('RNBQKBNR', 'RNBQKB1R')} w KQkq - 0 1`;
  const illegal = `${start.replace('RNBQKBNR', 'RNBQKB1R').replace('4P3/8', '4P3/4N3')} w KQkq - 0 1`; // Ng1-e3
  assert.equal(judge(lifted).type, 'unclear');
  assert.equal(judge(illegal).type, 'unclear');
  for (const arm of ['d4', 'f3', 'a3', 'e2']) {
    const r = judge(g.fen(), { arm });
    assert.ok(!r.moves.length || r.rim, `${arm}: ${sans(r)}`);
  }
});

test('StillDetector waits for motion to stop', () => {
  const s = new V.StillDetector();
  const fen = new Chess().fen();
  const pic = (o) => sample(picture(fen, o));
  assert.equal(s.feed(pic({ seed: 1 }), 0), 0);
  assert.equal(s.feed(pic({ seed: 2 }), 300), 300);
  assert.equal(s.feed(pic({ seed: 3, arm: 'e4' }), 400), 0);
  assert.equal(s.feed(pic({ seed: 4 }), 500), 0);
  assert.equal(s.feed(pic({ seed: 5 }), 1200), 700);
  s.reset();
  assert.equal(s.feed(pic({ seed: 5 }), 1500), 0);
  assert.equal(s.feed(pic({ seed: 5 }), 2200), 700);
});
