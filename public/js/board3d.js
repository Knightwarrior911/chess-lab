// /js/board3d.js — Museum-grade real-time 3D Staunton wooden chess board & pieces.
// Powered by self-hosted Three.js + Bob-authored staunton.glb + procedural PBR wood textures.
// Zero idle GPU usage (renders strictly on demand), true 3D piece-mesh raycast picking,
// baked sculptural crevice shading, and smooth sliding / knight-hop / capture physics.

import { h, pieceUrl, CLASSIFICATIONS } from '/js/ui.js';
import { sound } from '/js/sound.js';

const SQ = 0.055;           // FIDE tournament 55 mm square
const BOARD_SPAN = SQ * 8;  // 0.440 m playing field
const HALF_BOARD = BOARD_SPAN / 2;
const FRAME_W = 0.036;      // thick chamfered walnut cabinet border
const FRAME_OUT = BOARD_SPAN + FRAME_W * 2; // 0.512 m total outer width
const BOARD_THICK = 0.028;

const PROMO_ORDER = ['q', 'n', 'r', 'b'];

// Singletons cached across screen navigations so opening any new game is instantaneous (0 ms).
let _threePromise = null;
let _glbPromise = null;
let _cachedThree = null;
let _cachedTemplates = null;
let _texCache = null;

// Ergonomic tournament viewing angles:
// - seated (default): ~65° down (polar 0.44) — full 3D depth with zero tall-piece occlusion,
//   razor-straight diagonals from the corner of your eye, and ~95% screen fill!
const CAMERA_PRESETS = {
  low:    { polar: 0.72, distMul: 0.90, fov: 33, lookZ: -0.004 },
  seated: { polar: 0.44, distMul: 0.89, fov: 32, lookZ: -0.006 },
  top:    { polar: 0.18, distMul: 0.89, fov: 31, lookZ: 0.0 },
};

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      if (existing.dataset.loaded === '1') return resolve();
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', reject, { once: true });
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.addEventListener('load', () => { s.dataset.loaded = '1'; resolve(); }, { once: true });
    s.addEventListener('error', reject, { once: true });
    document.head.appendChild(s);
  });
}

export function getCached3D() {
  if (_cachedThree && _cachedTemplates) return { THREE: _cachedThree, templates: _cachedTemplates };
  return null;
}

export function ensureThree() {
  if (_cachedThree) return Promise.resolve(_cachedThree);
  if (_threePromise) return _threePromise;
  _threePromise = (async () => {
    if (!window.THREE) await loadScript('/js/vendor/three.min.js');
    if (!window.THREE?.GLTFLoader) await loadScript('/js/vendor/GLTFLoader.js');
    _cachedThree = window.THREE;
    return _cachedThree;
  })();
  _threePromise.catch(() => { _threePromise = null; });
  return _threePromise;
}

/**
 * Bakes sculptural crevice ambient occlusion into vertex colors so collars,
 * crown bowls, bishop mitre slashes, rook battlements, and knight facial cuts
 * pop with crisp hand-carved depth even on light boxwood pieces!
 */
function prepareWoodGeometry(THREE, geo, type) {
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  const pos = geo.attributes.position;
  const nrm = geo.attributes.normal;
  const bb = geo.boundingBox;
  const minY = bb.min.y;
  const maxY = bb.max.y;
  const hSpan = Math.max(0.001, maxY - minY);

  // 1) Organic oblique lathe-grain UVs
  if (!geo.attributes.uv) {
    const uvs = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const theta = Math.atan2(x, z) / (Math.PI * 2) + 0.5;
      uvs[i * 2] = theta * 1.45 + x * 6.5;
      uvs[i * 2 + 1] = y * 10.0 + z * 5.0;
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }

  // 2) Sculptural crevice darkening (vertex color multiplier)
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const nx = nrm.getX(i), ny = nrm.getY(i), nz = nrm.getZ(i);
    const r = Math.hypot(x, z);
    const yn = (y - minY) / hSpan; // 0 = base, 1 = top finial

    // Base grounding + subtle downward under-collar occlusion
    let shade = 0.88 + 0.14 * Math.max(0, ny) - 0.19 * Math.max(0, -ny);
    // Gentle vertical warmth (slightly deeper near base, clearer silhouette at crown)
    shade *= 0.90 + 0.13 * Math.pow(yn, 0.7);

    // Piece-specific sculptural accents so EVERY silhouette reads from the corner of your eye on iPhone!
    if (type === 'K') {
      if (yn > 0.54 && yn < 0.70 && r < 0.012) shade *= 0.62;
      if (yn > 0.82 && yn < 0.91 && r < 0.0065) shade *= 0.56;
      if (yn >= 0.91 && ny < 0.35) shade *= 0.74;
    } else if (type === 'Q') {
      if (yn > 0.77 && r < 0.0125) shade *= 0.42;
      if (yn > 0.58 && yn < 0.72 && r < 0.0108) shade *= 0.64;
    } else if (type === 'B') {
      const radialDot = r > 0.0005 ? (x * nx + z * nz) / r : 0;
      if (yn > 0.66 && yn < 0.95 && radialDot < 0.36) shade *= 0.34;
      if (yn > 0.54 && yn < 0.66 && r < 0.0095) shade *= 0.64;
    } else if (type === 'R') {
      const radialDot = r > 0.0005 ? (x * nx + z * nz) / r : 0;
      if (yn > 0.70 && (r < 0.0108 || radialDot < 0.32)) shade *= 0.40;
      if (yn > 0.64 && yn < 0.74 && r < 0.012) shade *= 0.68;
    } else if (type === 'N') {
      if (yn > 0.46 && yn < 0.68 && ny < -0.18) shade *= 0.54;
      if (yn > 0.40 && r < 0.0074) shade *= 0.70;
      if (yn > 0.22 && yn < 0.34 && r < 0.0135) shade *= 0.72;
    } else if (type === 'P') {
      if (yn > 0.56 && yn < 0.72 && r < 0.0074) shade *= 0.64;
    }

    const s = Math.max(0.32, Math.min(1.04, shade));
    colors[i * 3]     = Math.min(1, s * 1.01);
    colors[i * 3 + 1] = Math.min(1, s * (0.94 + 0.06 * s));
    colors[i * 3 + 2] = Math.min(1, s * (0.86 + 0.14 * s));
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

export function ensureStauntonTemplates(THREE) {
  if (_cachedTemplates) return Promise.resolve(_cachedTemplates);
  if (_glbPromise) return _glbPromise;
  _glbPromise = new Promise((resolve, reject) => {
    const loader = new THREE.GLTFLoader();
    loader.load('/models/staunton.glb', (gltf) => {
      const templates = {};
      gltf.scene.traverse((obj) => {
        if (!obj.isMesh) return;
        const m = /^([KQRBNP])_(wood|felt)$/.exec(obj.name);
        if (!m) return;
        const [, type, part] = m;
        if (part === 'wood') prepareWoodGeometry(THREE, obj.geometry, type);
        else obj.geometry.computeVertexNormals();
        if (!templates[type]) templates[type] = {};
        templates[type][part] = obj.geometry;
      });
      _cachedTemplates = templates;
      resolve(templates);
    }, undefined, reject);
  });
  _glbPromise.catch(() => { _glbPromise = null; });
  return _glbPromise;
}

/** Eager background preload on app boot so opening any game shows 3D on frame 1 (zero 2D flash). */
export async function preload3D() {
  if (typeof window === 'undefined' || typeof window.WebGLRenderingContext === 'undefined') return null;
  try {
    const THREE = await ensureThree();
    const templates = await ensureStauntonTemplates(THREE);
    getSharedAssets(THREE);
    return { THREE, templates };
  } catch {
    return null;
  }
}

// ------------------------------------------------ procedural PBR wood -----

function seededRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeWoodTextures(THREE, {
  baseRgb, darkRgb, highlightRgb, streakCount = 48, poreAlpha = 0.08,
  roughBase = 92, roughVar = 26, seed = 42, repeat = 1, vertical = false,
  cathedral = false,
}) {
  const size = 512;
  const rand = seededRand(seed);
  const diffCanvas = document.createElement('canvas');
  diffCanvas.width = diffCanvas.height = size;
  const dctx = diffCanvas.getContext('2d');

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = bumpCanvas.height = size;
  const bctx = bumpCanvas.getContext('2d');

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = roughCanvas.height = size;
  const rctx = roughCanvas.getContext('2d');

  dctx.fillStyle = `rgb(${baseRgb[0]},${baseRgb[1]},${baseRgb[2]})`;
  dctx.fillRect(0, 0, size, size);
  bctx.fillStyle = 'rgb(128,128,128)';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = `rgb(${roughBase},${roughBase},${roughBase})`;
  rctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 16; i++) {
    const pos = rand() * size;
    const width = 20 + rand() * 76;
    const grad = vertical
      ? dctx.createLinearGradient(pos - width, 0, pos + width, 0)
      : dctx.createLinearGradient(0, pos - width, 0, pos + width);
    const col = i % 2 === 0 ? darkRgb : highlightRgb;
    const alpha = 0.09 + rand() * 0.16;
    grad.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},0)`);
    grad.addColorStop(0.5, `rgba(${col[0]},${col[1]},${col[2]},${alpha})`);
    grad.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`);
    dctx.fillStyle = grad;
    dctx.fillRect(0, 0, size, size);
  }

  if (cathedral) {
    for (let k = 0; k < 3; k++) {
      const cx = (0.2 + rand() * 0.6) * size;
      const cy = (0.15 + rand() * 0.7) * size;
      for (let ring = 1; ring <= 14; ring++) {
        const rx = ring * (26 + rand() * 5);
        const ry = ring * (7 + rand() * 2.5);
        const col = ring % 2 === 0 ? darkRgb : highlightRgb;
        const al = 0.08 + rand() * 0.11;
        dctx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},${al.toFixed(3)})`;
        dctx.lineWidth = 1.2 + rand() * 2.2;
        dctx.beginPath();
        dctx.ellipse(cx, cy, rx, ry, (rand() - 0.5) * 0.12, 0, Math.PI * 2);
        dctx.stroke();

        bctx.strokeStyle = 'rgba(92,92,92,0.38)';
        bctx.lineWidth = 1.1;
        bctx.beginPath();
        bctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        bctx.stroke();
      }
    }
  }

  for (let i = 0; i < streakCount; i++) {
    const y0 = (i / streakCount) * size + (rand() - 0.5) * 9;
    const amp = 3 + rand() * 14;
    const freq = (1 + Math.floor(rand() * 3)) * Math.PI * 2 / size;
    const phase = rand() * Math.PI * 2;
    const dark = rand() > 0.22;
    const col = dark ? darkRgb : highlightRgb;
    const lw = 0.9 + rand() * 3.4;
    const al = (dark ? 0.18 : 0.11) + rand() * 0.22;

    dctx.beginPath();
    bctx.beginPath();
    rctx.beginPath();
    for (let t = 0; t <= size; t += 12) {
      const off = Math.sin(t * freq + phase) * amp + Math.sin(t * freq * 2.3 + phase * 1.7) * (amp * 0.28);
      const px = vertical ? y0 + off : t;
      const py = vertical ? t : y0 + off;
      if (t === 0) { dctx.moveTo(px, py); bctx.moveTo(px, py); rctx.moveTo(px, py); }
      else { dctx.lineTo(px, py); bctx.lineTo(px, py); rctx.lineTo(px, py); }
    }
    dctx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},${al.toFixed(3)})`;
    dctx.lineWidth = lw;
    dctx.stroke();

    const bv = dark ? Math.max(36, 114 - Math.round(al * 105)) : 148;
    bctx.strokeStyle = `rgba(${bv},${bv},${bv},0.58)`;
    bctx.lineWidth = Math.max(0.8, lw * 0.85);
    bctx.stroke();

    const rv = dark
      ? Math.min(240, roughBase + Math.round(roughVar * (0.4 + rand() * 0.95)))
      : Math.max(36, roughBase - Math.round(roughVar * 0.5));
    rctx.strokeStyle = `rgba(${rv},${rv},${rv},0.58)`;
    rctx.lineWidth = Math.max(1.0, lw);
    rctx.stroke();
  }

  for (let i = 0; i < 900; i++) {
    const px = rand() * size;
    const py = rand() * size;
    const len = 6 + rand() * 26;
    const alpha = poreAlpha * (0.45 + rand() * 0.95);
    dctx.strokeStyle = `rgba(${darkRgb[0]},${darkRgb[1]},${darkRgb[2]},${alpha.toFixed(3)})`;
    dctx.lineWidth = 0.75;
    dctx.beginPath();
    dctx.moveTo(px, py);
    dctx.lineTo(vertical ? px : px + len, vertical ? py + len : py);
    dctx.stroke();

    bctx.strokeStyle = 'rgba(62,62,62,0.42)';
    bctx.lineWidth = 0.75;
    bctx.beginPath();
    bctx.moveTo(px, py);
    bctx.lineTo(vertical ? px : px + len, vertical ? py + len : py);
    bctx.stroke();
  }

  const map = new THREE.CanvasTexture(diffCanvas);
  map.encoding = THREE.sRGBEncoding;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(repeat, repeat);
  map.anisotropy = 4;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(repeat, repeat);
  bumpMap.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(repeat, repeat);

  return { map, bumpMap, roughnessMap };
}

function makeContactAOTexture(THREE) {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, size * 0.14, size / 2, size / 2, size * 0.5);
  g.addColorStop(0, 'rgba(16, 9, 3, 0.62)');
  g.addColorStop(0.55, 'rgba(16, 9, 3, 0.36)');
  g.addColorStop(0.82, 'rgba(16, 9, 3, 0.11)');
  g.addColorStop(1, 'rgba(16, 9, 3, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 2;
  return tex;
}

function makeCoordTexture(THREE, orientation = 'white') {
  const w = 1024, h = 1024;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  const pxPerM = w / FRAME_OUT;
  const playPx = BOARD_SPAN * pxPerM;
  const margin = (w - playPx) / 2;
  const sqPx = playPx / 8;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${Math.round(margin * 0.38)}px -apple-system, BlinkMacSystemFont, "SF Pro Text", Georgia, serif`;

  const files = orientation === 'white'
    ? ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    : ['h', 'g', 'f', 'e', 'd', 'c', 'b', 'a'];
  const ranks = orientation === 'white'
    ? ['8', '7', '6', '5', '4', '3', '2', '1']
    : ['1', '2', '3', '4', '5', '6', '7', '8'];

  const drawLabel = (ch, x, y) => {
    ctx.fillStyle = 'rgba(16, 8, 3, 0.60)';
    ctx.fillText(ch, x + 0.8, y + 1.1);
    ctx.fillStyle = 'rgba(232, 204, 148, 0.92)';
    ctx.fillText(ch, x, y);
  };

  for (let i = 0; i < 8; i++) {
    const fx = margin + (i + 0.5) * sqPx;
    drawLabel(files[i], fx, w - margin * 0.46);
    drawLabel(files[i], fx, margin * 0.46);

    const ry = margin + (i + 0.5) * sqPx;
    drawLabel(ranks[i], margin * 0.46, ry);
    drawLabel(ranks[i], w - margin * 0.46, ry);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.encoding = THREE.sRGBEncoding;
  tex.anisotropy = 4;
  return tex;
}

function buildStudioEnv(THREE, renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x261b14);

  const ceil = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 14),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.18, 1.08, 0.94), side: THREE.DoubleSide }),
  );
  ceil.position.set(0, 6, 0);
  ceil.rotation.x = Math.PI / 2;
  envScene.add(ceil);

  // Northlight studio window on left-front for crisp French-polish wood highlights
  const win = new THREE.Mesh(
    new THREE.PlaneGeometry(8.5, 6.5),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(3.1, 2.8, 2.38), side: THREE.DoubleSide }),
  );
  win.position.set(-7.5, 3.6, 3.6);
  win.lookAt(0, 0, 0);
  envScene.add(win);

  const fill = new THREE.Mesh(
    new THREE.PlaneGeometry(8, 6),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.95, 1.02, 1.12), side: THREE.DoubleSide }),
  );
  fill.position.set(7.5, 2.8, -2.5);
  fill.lookAt(0, 0, 0);
  envScene.add(fill);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(18, 18),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.28, 0.18, 0.11), side: THREE.DoubleSide }),
  );
  floor.position.set(0, -4, 0);
  floor.rotation.x = -Math.PI / 2;
  envScene.add(floor);

  const rt = pmrem.fromScene(envScene, 0.035);
  pmrem.dispose();
  return rt.texture;
}

function getSharedAssets(THREE) {
  if (_texCache) return _texCache;
  // World-Championship board luminance separation:
  // Mid-tone toasted Maple & warm Sienna-Walnut squares sit cleanly BETWEEN
  // luminous Ivory Boxwood white pieces and deep Ebonized Rosewood black pieces!
  const lightSq = makeWoodTextures(THREE, {
    baseRgb: [208, 172, 118], darkRgb: [158, 118, 68], highlightRgb: [228, 198, 152],
    streakCount: 54, poreAlpha: 0.085, roughBase: 92, roughVar: 26, seed: 101, cathedral: true,
  });
  const darkSq = makeWoodTextures(THREE, {
    baseRgb: [122, 72, 42], darkRgb: [68, 36, 18], highlightRgb: [162, 100, 60],
    streakCount: 58, poreAlpha: 0.125, roughBase: 82, roughVar: 30, seed: 202, cathedral: true,
  });
  const frameWood = makeWoodTextures(THREE, {
    baseRgb: [56, 29, 16], darkRgb: [24, 11, 5], highlightRgb: [94, 52, 30],
    streakCount: 62, poreAlpha: 0.12, roughBase: 86, roughVar: 30, seed: 303, repeat: 1.6, cathedral: true,
  });
  const boxwood = makeWoodTextures(THREE, {
    baseRgb: [242, 224, 184], darkRgb: [168, 126, 70], highlightRgb: [252, 240, 212],
    streakCount: 64, poreAlpha: 0.075, roughBase: 76, roughVar: 24, seed: 404, vertical: true,
  });
  const rosewood = makeWoodTextures(THREE, {
    baseRgb: [36, 18, 12], darkRgb: [12, 5, 3], highlightRgb: [94, 46, 24],
    streakCount: 62, poreAlpha: 0.09, roughBase: 54, roughVar: 24, seed: 505, vertical: true,
  });
  const tableWood = makeWoodTextures(THREE, {
    baseRgb: [54, 35, 24], darkRgb: [28, 17, 11], highlightRgb: [78, 52, 36],
    streakCount: 48, poreAlpha: 0.11, roughBase: 146, roughVar: 30, seed: 606, repeat: 2.2, cathedral: true,
  });
  const aoTex = makeContactAOTexture(THREE);
  _texCache = { lightSq, darkSq, frameWood, boxwood, rosewood, tableWood, aoTex };
  return _texCache;
}

// --------------------------------------------------------- helpers --------

function parseFenBoard(fen) {
  const placement = fen.split(' ')[0];
  const rows = placement.split('/');
  const map = new Map();
  for (let r = 0; r < 8; r++) {
    const rank = 8 - r;
    let file = 0;
    for (const ch of rows[r]) {
      if (ch >= '1' && ch <= '8') { file += Number(ch); continue; }
      const color = ch === ch.toUpperCase() ? 'w' : 'b';
      map.set(String.fromCharCode(97 + file) + rank, color + ch.toUpperCase());
      file++;
    }
  }
  return map;
}

function isLightSquare(square) {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  return (file + rank) % 2 === 1;
}

function isKnightMove(from, to) {
  const df = Math.abs(from.charCodeAt(0) - to.charCodeAt(0));
  const dr = Math.abs(Number(from[1]) - Number(to[1]));
  return (df === 1 && dr === 2) || (df === 2 && dr === 1);
}

function squareDist(a, b) {
  return Math.hypot(a.charCodeAt(0) - b.charCodeAt(0), Number(a[1]) - Number(b[1]));
}

function squareWorldXZ(square, orientation = 'white') {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  const col = orientation === 'white' ? file : 7 - file;
  const row = orientation === 'white' ? 7 - rank : rank;
  return {
    x: (col - 3.5) * SQ,
    z: (row - 3.5) * SQ,
    col,
    row,
  };
}

function worldXZToSquare(x, z, orientation = 'white') {
  if (Math.abs(x) > HALF_BOARD || Math.abs(z) > HALF_BOARD) return null;
  const col = Math.min(7, Math.max(0, Math.floor((x + HALF_BOARD) / SQ)));
  const row = Math.min(7, Math.max(0, Math.floor((z + HALF_BOARD) / SQ)));
  const file = orientation === 'white' ? col : 7 - col;
  const rank = orientation === 'white' ? 7 - row : row;
  return String.fromCharCode(97 + file) + (rank + 1);
}

function groupBy(arr, fn) {
  const out = {};
  for (const item of arr) (out[fn(item)] ||= []).push(item);
  return out;
}

function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
function easeOutQuart(t) { return 1 - Math.pow(1 - t, 4); }
function easeInOutQuad(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }

// ------------------------------------------------------------ Board3D -----

export class Board3D {
  constructor(ownerBoard, hostEl, { THREE, templates, angle = 'seated' }) {
    this.owner = ownerBoard;
    this.host = hostEl;
    this.THREE = THREE;
    this.templates = templates;
    this.angle = CAMERA_PRESETS[angle] ? angle : 'seated';

    this._pieceMap = new Map(); // square -> { group, woodMesh, ao, aoScale, code }
    this._animations = [];
    this._raf = 0;
    this._disposed = false;
    this._lastDrag = null;
    this._hoveredSq = null;
    this._coordMesh = null;
    this._coordTexWhite = null;
    this._coordTexBlack = null;
    this._promoOverlay = null;

    this._onPointerDown = this._onPointerDown.bind(this);
    this._tick = this._tick.bind(this);

    this._initDom();
    this._initScene();
    this._buildBoardMesh();
    this._buildMaterials();
    this._updateCamera();
    this._hardRebuild(parseFenBoard(this.owner.game.fen()));
    this.syncAnnotations();
    this.renderOnce();
  }

  _initDom() {
    this.root = h('div', { class: 'board3d-layer' });
    this.canvas = h('canvas', { class: 'board3d-canvas' });
    this.badgeHost = h('div', { class: 'board3d-badge-host' });
    this.promoHost = h('div', { class: 'board3d-promo-host' });
    this.root.append(this.canvas, this.badgeHost, this.promoHost);
    this.host.appendChild(this.root);
    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    // Expose lightweight handle on canvas for diagnostic/test inspection
    this.canvas._board3d = this;
  }

  _initScene() {
    const THREE = this.THREE;
    const w = this.host.clientWidth || 352;
    const hPx = this.host.clientHeight || w;

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    const isSmall = Math.min(window.innerWidth, window.innerHeight) < 650;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.0));
    this.renderer.setSize(w, hPx, false);
    this.renderer.outputEncoding = THREE.sRGBEncoding;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    // Balanced filmic exposure keeps white boxwood richly shaded (never blown-out white!)
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x211610);
    this.scene.fog = new THREE.FogExp2(0x211610, 0.12);
    this.scene.environment = buildStudioEnv(THREE, this.renderer);

    this.camera = new THREE.PerspectiveCamera(35, w / Math.max(1, hPx), 0.05, 6);

    // Side-angled warm window light casts crisp sculptural shadows across every collar, crown & face
    this.keyLight = new THREE.DirectionalLight(0xfff1dc, 1.24);
    this.keyLight.position.set(-0.78, 0.72, 0.36);
    this.keyLight.castShadow = true;
    const shadowRes = isSmall ? 1024 : 2048;
    this.keyLight.shadow.mapSize.set(shadowRes, shadowRes);
    this.keyLight.shadow.camera.near = 0.2;
    this.keyLight.shadow.camera.far = 2.6;
    const sd = 0.35;
    this.keyLight.shadow.camera.left = -sd;
    this.keyLight.shadow.camera.right = sd;
    this.keyLight.shadow.camera.top = sd;
    this.keyLight.shadow.camera.bottom = -sd;
    this.keyLight.shadow.bias = -0.00035;
    this.keyLight.shadow.normalBias = 0.0038;
    this.scene.add(this.keyLight);

    this.hemi = new THREE.HemisphereLight(0xf6efe4, 0x3b2416, 0.38);
    this.scene.add(this.hemi);

    // Warm rim light from back-right separates dark rosewood & light boxwood cleanly
    this.rim = new THREE.DirectionalLight(0xffdfb4, 0.72);
    this.rim.position.set(0.66, 0.50, -0.68);
    this.scene.add(this.rim);

    this.boardGroup = new THREE.Group();
    this.marksGroup = new THREE.Group();
    this.dotsGroup = new THREE.Group();
    this.arrowsGroup = new THREE.Group();
    this.piecesGroup = new THREE.Group();
    this.scene.add(this.boardGroup, this.marksGroup, this.dotsGroup, this.arrowsGroup, this.piecesGroup);

    this.raycaster = new THREE.Raycaster();
    this.boardPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.014);
  }

  _buildMaterials() {
    const THREE = this.THREE;
    const tex = getSharedAssets(THREE);

    this.matWhiteWood = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: tex.boxwood.map,
      bumpMap: tex.boxwood.bumpMap,
      bumpScale: 0.0005,
      roughnessMap: tex.boxwood.roughnessMap,
      roughness: 0.94,
      metalness: 0.02,
      clearcoat: 0.34,
      clearcoatRoughness: 0.26,
      envMapIntensity: 0.80,
    });

    this.matBlackWood = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: tex.rosewood.map,
      bumpMap: tex.rosewood.bumpMap,
      bumpScale: 0.00055,
      roughnessMap: tex.rosewood.roughnessMap,
      roughness: 0.88,
      metalness: 0.04,
      clearcoat: 0.54,
      clearcoatRoughness: 0.18,
      envMapIntensity: 1.08,
    });

    this.matFelt = new THREE.MeshStandardMaterial({
      color: 0x1a4d30,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.35,
    });

    this.aoGeo = new THREE.PlaneGeometry(SQ * 0.98, SQ * 0.98);
    this.aoTex = tex.aoTex;
  }

  _buildBoardMesh() {
    const THREE = this.THREE;
    const tex = getSharedAssets(THREE);

    const tableGeo = new THREE.PlaneGeometry(3.2, 3.2);
    const tableMat = new THREE.MeshStandardMaterial({
      map: tex.tableWood.map,
      bumpMap: tex.tableWood.bumpMap,
      bumpScale: 0.001,
      roughnessMap: tex.tableWood.roughnessMap,
      roughness: 0.95,
      metalness: 0.02,
      envMapIntensity: 0.50,
    });
    const table = new THREE.Mesh(tableGeo, tableMat);
    table.rotation.x = -Math.PI / 2;
    table.position.y = -BOARD_THICK - 0.0005;
    table.receiveShadow = true;
    this.boardGroup.add(table);

    const baseGeo = new THREE.BoxGeometry(FRAME_OUT, BOARD_THICK, FRAME_OUT);
    const frameMat = new THREE.MeshPhysicalMaterial({
      map: tex.frameWood.map,
      bumpMap: tex.frameWood.bumpMap,
      bumpScale: 0.0009,
      roughnessMap: tex.frameWood.roughnessMap,
      roughness: 0.92,
      metalness: 0.04,
      clearcoat: 0.34,
      clearcoatRoughness: 0.28,
      envMapIntensity: 0.80,
    });
    const base = new THREE.Mesh(baseGeo, frameMat);
    base.position.y = -BOARD_THICK / 2 - 0.0002;
    base.receiveShadow = true;
    base.castShadow = true;
    this.boardGroup.add(base);

    // Double ebony-and-brass marquetry pin-stripe framing the 64 inlaid squares
    const stripeMat = new THREE.MeshStandardMaterial({
      color: 0xd4b270,
      metalness: 0.78,
      roughness: 0.26,
      envMapIntensity: 1.0,
    });
    const ebonyMat = new THREE.MeshStandardMaterial({
      color: 0x160c06,
      roughness: 0.55,
      metalness: 0.05,
    });
    const mkFrameLines = (span, w, y, mat) => {
      const full = span + w * 2;
      const off = (span + w) / 2;
      [
        [full, w, 0, -off],
        [full, w, 0, off],
        [w, span, -off, 0],
        [w, span, off, 0],
      ].forEach(([bw, bd, bx, bz]) => {
        const m = new THREE.Mesh(new THREE.BoxGeometry(bw, 0.0014, bd), mat);
        m.position.set(bx, y, bz);
        m.receiveShadow = true;
        this.boardGroup.add(m);
      });
    };
    mkFrameLines(BOARD_SPAN, 0.0020, -0.0001, ebonyMat);
    mkFrameLines(BOARD_SPAN + 0.0040, 0.0026, -0.00005, stripeMat);
    mkFrameLines(BOARD_SPAN + 0.0092, 0.0016, -0.0001, ebonyMat);

    // Subtle inlaid wooden veneer joinery grid seams between the 64 individual squares!
    const seamMat = new THREE.MeshBasicMaterial({ color: 0x221208, transparent: true, opacity: 0.24, depthWrite: false });
    for (let i = 1; i < 8; i++) {
      const p = (i - 4) * SQ;
      const hLine = new THREE.Mesh(new THREE.PlaneGeometry(BOARD_SPAN, 0.0009), seamMat);
      hLine.rotation.x = -Math.PI / 2;
      hLine.position.set(0, 0.00022, p);
      const vLine = new THREE.Mesh(new THREE.PlaneGeometry(0.0009, BOARD_SPAN), seamMat);
      vLine.rotation.x = -Math.PI / 2;
      vLine.position.set(p, 0.00022, 0);
      this.boardGroup.add(hLine, vLine);
    }

    const sqGeo = new THREE.PlaneGeometry(SQ, SQ);
    const lightMat = new THREE.MeshPhysicalMaterial({
      map: tex.lightSq.map,
      bumpMap: tex.lightSq.bumpMap,
      bumpScale: 0.00045,
      roughnessMap: tex.lightSq.roughnessMap,
      roughness: 0.95,
      metalness: 0.02,
      clearcoat: 0.28,
      clearcoatRoughness: 0.30,
      envMapIntensity: 0.78,
    });
    const darkMat = new THREE.MeshPhysicalMaterial({
      map: tex.darkSq.map,
      bumpMap: tex.darkSq.bumpMap,
      bumpScale: 0.00055,
      roughnessMap: tex.darkSq.roughnessMap,
      roughness: 0.90,
      metalness: 0.03,
      clearcoat: 0.38,
      clearcoatRoughness: 0.24,
      envMapIntensity: 0.88,
    });

    const rand = seededRand(777);
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const isLight = (f + r) % 2 === 1;
        const g = sqGeo.clone();
        const uv = g.attributes.uv;
        const ox = rand() * 0.65;
        const oy = rand() * 0.65;
        const scale = 0.28 + rand() * 0.14;
        const rot90 = Math.floor(rand() * 2) === 1;
        for (let i = 0; i < uv.count; i++) {
          let u = uv.getX(i) * scale;
          let v = uv.getY(i) * scale;
          if (rot90) { const tmp = u; u = v; v = tmp; }
          uv.setXY(i, u + ox, v + oy);
        }
        const m = new THREE.Mesh(g, isLight ? lightMat : darkMat);
        m.rotation.x = -Math.PI / 2;
        m.position.set((f - 3.5) * SQ, 0.0, (3.5 - r) * SQ);
        m.receiveShadow = true;
        this.boardGroup.add(m);
      }
    }

    this._coordTexWhite = makeCoordTexture(THREE, 'white');
    this._coordTexBlack = makeCoordTexture(THREE, 'black');
    const coordGeo = new THREE.PlaneGeometry(FRAME_OUT, FRAME_OUT);
    const coordMat = new THREE.MeshBasicMaterial({
      map: this.owner.orientation === 'white' ? this._coordTexWhite : this._coordTexBlack,
      transparent: true,
      depthWrite: false,
    });
    this._coordMesh = new THREE.Mesh(coordGeo, coordMat);
    this._coordMesh.rotation.x = -Math.PI / 2;
    this._coordMesh.position.y = 0.0004;
    this.boardGroup.add(this._coordMesh);
  }

  // ------------------------------------------------------------- camera ---

  setAngle(angle) {
    if (!CAMERA_PRESETS[angle]) return;
    this.angle = angle;
    this._updateCamera();
    this.syncAnnotations();
    this.renderOnce();
  }

  _updateCamera() {
    const preset = CAMERA_PRESETS[this.angle] || CAMERA_PRESETS.seated;
    const w = this.host.clientWidth || 352;
    const hPx = this.host.clientHeight || w;
    const aspect = w / Math.max(1, hPx);

    this.camera.aspect = aspect;
    this.camera.fov = aspect < 0.9 ? preset.fov + 3 : preset.fov;
    this.camera.updateProjectionMatrix();

    // Tight edge-to-edge framing that fills ~95% of the canvas with minimal wasted top space!
    const vFovRad = (this.camera.fov * Math.PI) / 180;
    const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * aspect);
    const fitHalfW = (FRAME_OUT * 0.51) / Math.max(0.18, Math.sin(hFovRad / 2));
    const polar = preset.polar;
    const fitHalfH = ((FRAME_OUT * 0.51 * Math.cos(polar) + 0.056) / Math.max(0.18, Math.sin(vFovRad / 2)));
    const dist = Math.max(fitHalfW, fitHalfH) * preset.distMul;

    this.camera.position.set(0, Math.cos(polar) * dist, Math.sin(polar) * dist + preset.lookZ);
    this.camera.lookAt(0, 0.006, preset.lookZ);
    this.camera.updateMatrixWorld();
  }

  resize() {
    if (this._disposed) return;
    const w = this.host.clientWidth || 352;
    const hPx = this.host.clientHeight || w;
    if (!w || !hPx) return;
    this.renderer.setSize(w, hPx, false);
    this._updateCamera();
    this._updateBadgeScreenPos();
    this.renderOnce();
  }

  /** Projects a square (at height y) to viewport clientX/clientY for real-click E2E verification. */
  screenPointForSquare(square, y = 0.002) {
    const rect = this.canvas.getBoundingClientRect();
    const { x, z } = squareWorldXZ(square, this.owner.orientation);
    const v = new this.THREE.Vector3(x, y, z);
    v.project(this.camera);
    return {
      clientX: rect.left + (v.x * 0.5 + 0.5) * rect.width,
      clientY: rect.top + (-v.y * 0.5 + 0.5) * rect.height,
    };
  }

  // ------------------------------------------------------------- pieces ---

  _createPieceGroup(code, square = null) {
    const THREE = this.THREE;
    const color = code[0];
    const type = code[1];
    const tpl = this.templates[type] || this.templates.P;

    const group = new THREE.Group();
    group.userData = { code, type, color, square };

    const woodMesh = new THREE.Mesh(
      tpl.wood,
      color === 'w' ? this.matWhiteWood : this.matBlackWood,
    );
    woodMesh.castShadow = true;
    woodMesh.receiveShadow = true;
    woodMesh.userData = { square, code };
    group.add(woodMesh);

    if (tpl.felt) {
      const feltMesh = new THREE.Mesh(tpl.felt, this.matFelt);
      feltMesh.castShadow = false;
      feltMesh.receiveShadow = true;
      feltMesh.userData = { square, code };
      group.add(feltMesh);
    }

    // Heroic sideways 74° Knight profile facing toward center so snout, jaw, mane & ears read instantly!
    if (type === 'N') {
      const orient = this.owner.orientation;
      const facesUp = (color === 'w' && orient === 'white') || (color === 'b' && orient === 'black');
      const file = square ? (square.charCodeAt(0) - 97) : 1;
      const onLeftSide = orient === 'white' ? file < 4 : file >= 4;
      const turn = onLeftSide ? -1.29 : 1.29; // ~74 deg crisp equestrian side profile!
      group.rotation.y = (facesUp ? 0 : Math.PI) + (facesUp ? turn : -turn);
    }
    // Aim Bishop's wide diagonal mitre cut toward the player's viewing angle so the slash pops!
    if (type === 'B') {
      const orient = this.owner.orientation;
      const facesUp = (color === 'w' && orient === 'white') || (color === 'b' && orient === 'black');
      group.rotation.y = facesUp ? 2.48 : -0.68;
    }

    const aoMat = new THREE.MeshBasicMaterial({
      map: this.aoTex,
      transparent: true,
      opacity: 0.74,
      depthWrite: false,
    });
    const ao = new THREE.Mesh(this.aoGeo, aoMat);
    ao.rotation.x = -Math.PI / 2;
    ao.position.y = 0.00055;
    const aoScale = type === 'K' ? 0.92 : type === 'Q' ? 0.86 : type === 'P' ? 0.66 : 0.78;
    ao.scale.set(aoScale, aoScale, 1);

    this.piecesGroup.add(group);
    this.piecesGroup.add(ao);
    return { group, woodMesh, ao, aoScale, code };
  }

  _tagSquare(info, square) {
    info.group.userData.square = square;
    if (info.woodMesh) info.woodMesh.userData.square = square;
    for (const c of info.group.children) c.userData.square = square;
  }

  _removePieceObj(info) {
    this.piecesGroup.remove(info.group);
    this.piecesGroup.remove(info.ao);
    info.ao.material.dispose();
  }

  _placePieceObj(info, x, z, y = 0) {
    info.group.position.set(x, y, z);
    info.ao.position.set(x, 0.00055, z);
    const lift = Math.max(0, y);
    const s = info.aoScale * (1 + lift * 6.5);
    info.ao.scale.set(s, s, 1);
    info.ao.material.opacity = Math.max(0.18, 0.74 - lift * 6.2);
  }

  _settleAll() {
    for (const anim of this._animations) {
      if (anim.onFinish) anim.onFinish(true);
    }
    this._animations = [];
    for (const [sq, info] of this._pieceMap) {
      this._tagSquare(info, sq);
      const { x, z } = squareWorldXZ(sq, this.owner.orientation);
      this._placePieceObj(info, x, z, 0);
      info.group.rotation.x = 0;
      info.group.rotation.z = 0;
      info.group.scale.setScalar(1);
    }
  }

  _hardRebuild(newMap) {
    for (const info of this._pieceMap.values()) this._removePieceObj(info);
    this._pieceMap.clear();
    for (const anim of this._animations) {
      if (anim.onFinish) anim.onFinish(true);
    }
    this._animations = [];
    for (const [sq, code] of newMap) {
      const info = this._createPieceGroup(code, sq);
      const { x, z } = squareWorldXZ(sq, this.owner.orientation);
      this._placePieceObj(info, x, z, 0);
      this._pieceMap.set(sq, info);
    }
  }

  setOrientation(color) {
    if (this._coordMesh) {
      this._coordMesh.material.map = color === 'white' ? this._coordTexWhite : this._coordTexBlack;
      this._coordMesh.material.needsUpdate = true;
    }
    this._hardRebuild(parseFenBoard(this.owner.game.fen()));
    this.syncAnnotations();
    this.renderOnce();
  }

  setPosition(fen, { animate = true } = {}) {
    const newMap = parseFenBoard(fen);
    if (!animate) {
      this._hardRebuild(newMap);
      this.syncAnnotations();
      this.renderOnce();
      return;
    }
    this._diffAnimate(newMap);
  }

  _diffAnimate(newMap) {
    this._settleAll();
    const oldMap = this._pieceMap;
    const removed = [];
    const added = [];

    for (const [sq, info] of oldMap) {
      if (newMap.get(sq) !== info.code) removed.push({ sq, code: info.code, info });
    }
    for (const [sq, code] of newMap) {
      const info = oldMap.get(sq);
      if (!info || info.code !== code) added.push({ sq, code });
    }

    const slides = [];
    const removedByCode = groupBy(removed, (r) => r.code);
    const addedByCode = groupBy(added, (a) => a.code);
    for (const code of Object.keys(removedByCode)) {
      const rs = removedByCode[code];
      const as = addedByCode[code];
      if (!as || !as.length) continue;
      while (rs.length && as.length) {
        let bi = 0, bj = 0, bd = Infinity;
        for (let i = 0; i < rs.length; i++) {
          for (let j = 0; j < as.length; j++) {
            const d = squareDist(rs[i].sq, as[j].sq);
            if (d < bd) { bd = d; bi = i; bj = j; }
          }
        }
        const r = rs.splice(bi, 1)[0];
        const a = as.splice(bj, 1)[0];
        slides.push({ info: r.info, from: r.sq, to: a.sq, code });
        removed.splice(removed.indexOf(r), 1);
        added.splice(added.indexOf(a), 1);
      }
    }

    // Promotion pairing
    for (const r of removed.slice()) {
      if (r.code[1] !== 'P') continue;
      const color = r.code[0];
      const match = added.find((a) => a.code[0] === color && a.code[1] !== 'P' &&
        (a.sq[1] === '8' || a.sq[1] === '1') &&
        Math.abs(a.sq.charCodeAt(0) - r.sq.charCodeAt(0)) <= 1);
      if (match) {
        slides.push({ info: r.info, from: r.sq, to: match.sq, code: r.code, promoteTo: match.code });
        removed.splice(removed.indexOf(r), 1);
        added.splice(added.indexOf(match), 1);
      }
    }

    const nextMap = new Map();
    for (const [sq, info] of oldMap) {
      if (newMap.get(sq) === info.code) {
        this._tagSquare(info, sq);
        nextMap.set(sq, info);
      }
    }
    for (const s of slides) {
      this._tagSquare(s.info, s.to);
      nextMap.set(s.to, s.info);
    }
    for (const a of added) {
      const info = this._createPieceGroup(a.code, a.sq);
      const { x, z } = squareWorldXZ(a.sq, this.owner.orientation);
      this._placePieceObj(info, x, z, 0.024);
      info.group.scale.setScalar(0.68);
      nextMap.set(a.sq, info);
      this._addAnim(200, (t) => {
        const e = easeOutCubic(t);
        this._placePieceObj(info, x, z, 0.024 * (1 - e));
        info.group.scale.setScalar(0.68 + 0.32 * e);
      }, () => {
        this._placePieceObj(info, x, z, 0);
        info.group.scale.setScalar(1);
      });
    }
    this._pieceMap = nextMap;

    const drag = this._lastDrag;
    this._lastDrag = null;
    const isCastle = slides.length === 2 && slides.some((s) => s.code[1] === 'K') && slides.some((s) => s.code[1] === 'R');
    const isCapture = removed.length > 0 && slides.length > 0;

    slides.forEach((s, idx) => {
      const isJustDropped = drag && drag.info === s.info && drag.to === s.to;
      const from = isJustDropped ? { x: drag.x, z: drag.z } : squareWorldXZ(s.from, this.owner.orientation);
      const to = squareWorldXZ(s.to, this.owner.orientation);
      const dist = squareDist(s.from, s.to);
      const knight = s.code[1] === 'N';
      const hopCastle = isCastle && s.code[1] === 'R';

      const dur = isJustDropped
        ? 85
        : Math.max(175, Math.min(340, 135 + dist * 32)) + (hopCastle ? 40 : 0);
      const delay = hopCastle ? 80 : 0;

      if (!isJustDropped && !knight && !hopCastle && dist >= 1.0 && idx === 0) {
        sound.slide(dur * 0.9, dist);
      }

      const peakH = isJustDropped
        ? Math.max(0.006, drag.y || 0.018)
        : (knight ? 0.056 : hopCastle ? 0.044 : Math.min(0.0055, 0.0016 + dist * 0.0007));

      const baseYaw = s.info.group.rotation.y;
      const dx = to.x - from.x;
      const dz = to.z - from.z;

      this._addAnim(dur, (t) => {
        const e = isJustDropped ? easeOutCubic(t) : easeInOutQuad(t);
        const x = from.x + dx * e;
        const z = from.z + dz * e;
        const y = isJustDropped
          ? peakH * (1 - easeOutQuart(t))
          : (Math.sin(t * Math.PI) * peakH);

        this._placePieceObj(s.info, x, z, y);

        if (!isJustDropped && (knight || hopCastle || dist >= 2)) {
          const tiltAmt = (knight || hopCastle ? 0.14 : 0.04) * Math.sin(t * Math.PI * 1.1);
          s.info.group.rotation.z = -Math.sign(dx || 1) * Math.min(1, Math.abs(dx) / (SQ * 2)) * tiltAmt;
          s.info.group.rotation.x = Math.sign(dz || 0) * Math.min(1, Math.abs(dz) / (SQ * 2)) * tiltAmt;
        }
        if (t > 0.88) {
          const lt = (t - 0.88) / 0.12;
          const squish = 1 - Math.sin(lt * Math.PI) * 0.02;
          s.info.group.scale.set(1 + (1 - squish) * 0.5, squish, 1 + (1 - squish) * 0.5);
        }
      }, () => {
        this._placePieceObj(s.info, to.x, to.z, 0);
        s.info.group.rotation.set(0, baseYaw, 0);
        s.info.group.scale.setScalar(1);
        if (s.promoteTo) {
          const promoted = this._createPieceGroup(s.promoteTo, s.to);
          this._placePieceObj(promoted, to.x, to.z, 0.012);
          this._removePieceObj(s.info);
          this._pieceMap.set(s.to, promoted);
          this._addAnim(200, (pt) => {
            const pe = easeOutCubic(pt);
            this._placePieceObj(promoted, to.x, to.z, 0.012 * (1 - pe));
            promoted.group.scale.setScalar(1 + Math.sin(pt * Math.PI) * 0.12);
          }, () => {
            this._placePieceObj(promoted, to.x, to.z, 0);
            promoted.group.scale.setScalar(1);
          });
        }
      }, delay);
    });

    for (const r of removed) {
      this._tagSquare(r.info, null); // no longer pickable while sweeping off!
      const start = squareWorldXZ(r.sq, this.owner.orientation);
      const outSide = r.code[0] === 'w' ? -1 : 1;
      const targetX = start.x + (start.x >= 0 ? 0.16 : -0.16);
      const targetZ = start.z + outSide * 0.08;
      const info = r.info;
      this._addAnim(isCapture ? 270 : 170, (t) => {
        const e = easeOutCubic(t);
        const y = Math.sin(t * Math.PI) * 0.044;
        this._placePieceObj(info, start.x + (targetX - start.x) * e, start.z + (targetZ - start.z) * e, y);
        info.group.rotation.z = (start.x >= 0 ? -1 : 1) * e * 0.55;
        const sc = Math.max(0.01, 1 - Math.pow(t, 1.8));
        info.group.scale.setScalar(sc);
        info.ao.material.opacity = Math.max(0, 0.45 * (1 - t));
      }, () => {
        this._removePieceObj(info);
      }, isCapture ? 50 : 0);
    }

    this.syncAnnotations();
    this._kickLoop();
  }

  _addAnim(duration, update, onFinish, delay = 0) {
    this._animations.push({
      start: performance.now() + delay,
      duration,
      update,
      onFinish,
    });
    this._kickLoop();
  }

  _kickLoop() {
    if (this._raf || this._disposed) return;
    this._raf = requestAnimationFrame(this._tick);
  }

  _tick(now) {
    this._raf = 0;
    if (this._disposed) return;
    const still = [];
    for (const a of this._animations) {
      if (now < a.start) { still.push(a); continue; }
      const t = Math.min(1, (now - a.start) / Math.max(1, a.duration));
      a.update(t);
      if (t >= 1) a.onFinish?.(false);
      else still.push(a);
    }
    this._animations = still;
    this.renderOnce();
    if (this._animations.length > 0) this._kickLoop();
  }

  renderOnce() {
    if (this._disposed) return;
    this.renderer.render(this.scene, this.camera);
  }

  // --------------------------------------------------------- annotations --

  _clearGroup(group) {
    while (group.children.length) {
      const c = group.children.pop();
      c.geometry?.dispose?.();
      c.material?.dispose?.();
    }
  }

  syncAnnotations() {
    const THREE = this.THREE;
    const o = this.owner;
    const orient = o.orientation;

    // 1) High-contrast square highlights (last move, marks, selected, check) with crisp raised borders!
    this._clearGroup(this.marksGroup);
    const addSqFill = (sq, colorHex, opacity, y = 0.00065) => {
      const { x, z } = squareWorldXZ(sq, orient);
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(SQ * 0.99, SQ * 0.99),
        new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity, depthWrite: false }),
      );
      m.rotation.x = -Math.PI / 2;
      m.position.set(x, y, z);
      this.marksGroup.add(m);
    };
    const addSqBorder = (sq, colorHex, opacity = 0.94, thickness = 0.0036, y = 0.00135) => {
      const { x, z } = squareWorldXZ(sq, orient);
      const mat = new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity, depthWrite: false });
      const span = SQ * 0.97;
      const off = (span - thickness) / 2;
      [
        [span, thickness, 0, -off],
        [span, thickness, 0, off],
        [thickness, span - thickness * 2, -off, 0],
        [thickness, span - thickness * 2, off, 0],
      ].forEach(([bw, bd, ox, oz]) => {
        const bar = new THREE.Mesh(new THREE.PlaneGeometry(bw, bd), mat);
        bar.rotation.x = -Math.PI / 2;
        bar.position.set(x + ox, y, z + oz);
        this.marksGroup.add(bar);
      });
    };

    if (o._lastMove) {
      for (const sq of o._lastMove) {
        addSqFill(sq, isLightSquare(sq) ? 0xf7cf28 : 0xe4b618, 0.62, 0.00072);
        addSqBorder(sq, 0xffea75, 0.88, 0.0028, 0.0012);
      }
    }
    const markColors = {
      g: [0x6cc930, 0xa8f26b],
      o: [0xf7991e, 0xffca6b],
      r: [0xeb443b, 0xff8a82],
      b: [0x3b96eb, 0x8cc8ff],
      y: [0xf6c924, 0xffef8a],
      sel: [0xffe135, 0xfff5a8],
    };
    for (const mk of (o._marks || [])) {
      const [fillCol, rimCol] = markColors[mk.color] || markColors.y;
      addSqFill(mk.square, fillCol, 0.66, 0.00084);
      addSqBorder(mk.square, rimCol, 0.96, 0.0040, 0.00145);
    }
    if (o._selected) {
      addSqFill(o._selected, 0xffe033, 0.72, 0.00090);
      addSqBorder(o._selected, 0xfff8b8, 0.98, 0.0044, 0.00155);
    }
    if (o._checkSquare) {
      const { x, z } = squareWorldXZ(o._checkSquare, orient);
      const c = document.createElement('canvas');
      c.width = c.height = 128;
      const ctx = c.getContext('2d');
      const g = ctx.createRadialGradient(64, 64, 10, 64, 64, 62);
      g.addColorStop(0, 'rgba(242, 46, 36, 0.98)');
      g.addColorStop(0.55, 'rgba(224, 42, 32, 0.68)');
      g.addColorStop(1, 'rgba(224, 42, 32, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 128, 128);
      const tex = new THREE.CanvasTexture(c);
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(SQ * 1.24, SQ * 1.24),
        new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }),
      );
      m.rotation.x = -Math.PI / 2;
      m.position.set(x, 0.00095, z);
      this.marksGroup.add(m);
      addSqBorder(o._checkSquare, 0xff5a50, 0.95, 0.0038, 0.0015);
    }

    // 2) Crystal-clear legal move dots & glowing golden capture collars!
    this._clearGroup(this.dotsGroup);
    if (o._selected && o.showLegal) {
      const seen = new Set();
      for (const mv of (o._legalMoves || [])) {
        if (seen.has(mv.to)) continue;
        seen.add(mv.to);
        const isCap = !!mv.captured || (mv.flags && mv.flags.includes('e'));
        const { x, z } = squareWorldXZ(mv.to, orient);
        if (isCap) {
          const ring = new THREE.Mesh(
            new THREE.RingGeometry(SQ * 0.34, SQ * 0.48, 36),
            new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.92, depthWrite: false }),
          );
          ring.rotation.x = -Math.PI / 2;
          ring.position.set(x, 0.00135, z);
          this.dotsGroup.add(ring);
        } else {
          const rim = new THREE.Mesh(
            new THREE.CircleGeometry(SQ * 0.19, 24),
            new THREE.MeshBasicMaterial({ color: 0xfff6dc, transparent: true, opacity: 0.58, depthWrite: false }),
          );
          rim.rotation.x = -Math.PI / 2;
          rim.position.set(x, 0.0011, z);
          const dot = new THREE.Mesh(
            new THREE.CircleGeometry(SQ * 0.145, 24),
            new THREE.MeshBasicMaterial({ color: 0x1a110a, transparent: true, opacity: 0.68, depthWrite: false }),
          );
          dot.rotation.x = -Math.PI / 2;
          dot.position.set(x, 0.0012, z);
          this.dotsGroup.add(rim, dot);
        }
      }
    }

    // 3) Drag hover highlight frame
    if (this._hoveredSq) {
      addSqFill(this._hoveredSq, 0xfff2bf, 0.44, 0.00125);
      addSqBorder(this._hoveredSq, 0xffffff, 0.95, 0.0040, 0.00165);
    }

    // 4) High-visibility beveled 3D arrows with dark underside shadow (Coach / Hint / Engine / Analysis)
    this._clearGroup(this.arrowsGroup);
    const arrowHex = { g: 0x6ec92a, o: 0xff9b14, r: 0xf04438, b: 0x3498f0, y: 0xf7c926 };
    for (const a of (o._arrows || [])) {
      const col = arrowHex[a.color || 'g'] || 0x6ec92a;
      const mat = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: a.opacity ?? 0.94, depthWrite: false });
      const shMat = new THREE.MeshBasicMaterial({ color: 0x140b05, transparent: true, opacity: 0.34, depthWrite: false });
      const p1 = squareWorldXZ(a.from, orient);
      const p2 = squareWorldXZ(a.to, orient);
      const pts = isKnightMove(a.from, a.to)
        ? [p1, Math.abs(p2.x - p1.x) > Math.abs(p2.z - p1.z) ? { x: p2.x, z: p1.z } : { x: p1.x, z: p2.z }, p2]
        : [p1, p2];
      const y = 0.0058;
      const last = pts[pts.length - 1];
      const prev = pts[pts.length - 2];
      const dx = last.x - prev.x, dz = last.z - prev.z;
      const len = Math.hypot(dx, dz) || 1;
      const ux = dx / len, uz = dz / len;
      const headLen = SQ * 0.44;
      const headW = SQ * 0.42;
      const shaftW = SQ * 0.19;

      for (let i = 0; i < pts.length - 1; i++) {
        const a0 = pts[i];
        const b0 = i === pts.length - 2 ? { x: last.x - ux * headLen * 0.85, z: last.z - uz * headLen * 0.85 } : pts[i + 1];
        const sdx = b0.x - a0.x, sdz = b0.z - a0.z;
        const slen = Math.hypot(sdx, sdz);
        if (slen < 0.001) continue;
        const rotY = Math.atan2(sdx, sdz);
        const cx = (a0.x + b0.x) / 2, cz = (a0.z + b0.z) / 2;
        const sh = new THREE.Mesh(new THREE.PlaneGeometry(shaftW * 1.18, slen), shMat);
        sh.rotation.order = 'YXZ';
        sh.rotation.y = rotY;
        sh.rotation.x = -Math.PI / 2;
        sh.position.set(cx, 0.0022, cz);
        const bar = new THREE.Mesh(new THREE.BoxGeometry(shaftW, 0.0022, slen), mat);
        bar.position.set(cx, y, cz);
        bar.rotation.y = rotY;
        this.arrowsGroup.add(sh, bar);
      }
      const shape = new THREE.Shape();
      shape.moveTo(0, headLen * 0.54);
      shape.lineTo(-headW / 2, -headLen * 0.46);
      shape.lineTo(headW / 2, -headLen * 0.46);
      shape.closePath();
      const headGeo = new THREE.ShapeGeometry(shape);
      const hRotZ = -Math.atan2(ux, -uz);
      const hx = last.x - ux * headLen * 0.42, hz = last.z - uz * headLen * 0.42;
      const hSh = new THREE.Mesh(headGeo, shMat);
      hSh.rotation.x = -Math.PI / 2;
      hSh.rotation.z = hRotZ;
      hSh.position.set(hx, 0.0023, hz);
      const head = new THREE.Mesh(headGeo, mat);
      head.rotation.x = -Math.PI / 2;
      head.rotation.z = hRotZ;
      head.position.set(hx, y + 0.0006, hz);
      this.arrowsGroup.add(hSh, head);
    }

    this._updateBadgeScreenPos();
  }

  _updateBadgeScreenPos() {
    this.badgeHost.innerHTML = '';
    const b = this.owner._badge;
    if (!b) return;
    const k = CLASSIFICATIONS[b.kind];
    if (!k) return;
    const { x, z } = squareWorldXZ(b.square, this.owner.orientation);
    const v = new this.THREE.Vector3(x + SQ * 0.36, 0.055, z - SQ * 0.32);
    v.project(this.camera);
    const w = this.host.clientWidth || 352;
    const hPx = this.host.clientHeight || w;
    const sx = (v.x * 0.5 + 0.5) * w;
    const sy = (-v.y * 0.5 + 0.5) * hPx;
    const bs = Math.max(18, Math.round(Math.min(w, hPx) * 0.064));
    const wide = k.glyph.length > 1;
    this.badgeHost.appendChild(h('div', {
      class: 'sq-badge board3d-badge',
      style: {
        left: `${sx - bs / 2}px`,
        top: `${sy - bs / 2}px`,
        width: `${bs}px`,
        height: `${bs}px`,
        background: k.color,
        fontSize: `${Math.round(bs * (wide ? 0.46 : 0.56))}px`,
      },
    }, k.glyph));
  }

  /** Unmistakable multi-wave luminous gold hint beacon (1.8s glow + expanding rings). */
  pulse(square) {
    const THREE = this.THREE;
    const { x, z } = squareWorldXZ(square, this.owner.orientation);
    const fill = new THREE.Mesh(
      new THREE.PlaneGeometry(SQ * 0.98, SQ * 0.98),
      new THREE.MeshBasicMaterial({ color: 0xffdd33, transparent: true, opacity: 0.78, depthWrite: false }),
    );
    fill.rotation.x = -Math.PI / 2;
    fill.position.set(x, 0.0018, z);

    const ring1 = new THREE.Mesh(
      new THREE.RingGeometry(SQ * 0.34, SQ * 0.50, 36),
      new THREE.MeshBasicMaterial({ color: 0xfff078, transparent: true, opacity: 0.96, depthWrite: false }),
    );
    ring1.rotation.x = -Math.PI / 2;
    ring1.position.set(x, 0.0028, z);

    const ring2 = new THREE.Mesh(
      new THREE.RingGeometry(SQ * 0.30, SQ * 0.46, 36),
      new THREE.MeshBasicMaterial({ color: 0x6ec92a, transparent: true, opacity: 0.92, depthWrite: false }),
    );
    ring2.rotation.x = -Math.PI / 2;
    ring2.position.set(x, 0.0030, z);

    this.dotsGroup.add(fill, ring1, ring2);
    this._addAnim(1750, (t) => {
      const wave = 0.5 + 0.5 * Math.sin(t * Math.PI * 3.5);
      fill.material.opacity = (0.28 + 0.52 * wave) * (1 - t * 0.75);
      const s1 = 0.75 + Math.min(1, t * 1.6) * 0.85;
      ring1.scale.set(s1, s1, 1);
      ring1.material.opacity = Math.max(0, 0.95 * (1 - t * 1.4));
      const t2 = Math.max(0, (t - 0.28) / 0.72);
      const s2 = 0.72 + t2 * 0.92;
      ring2.scale.set(s2, s2, 1);
      ring2.material.opacity = t < 0.28 ? 0 : Math.max(0, 0.92 * (1 - t2));
    }, () => {
      for (const obj of [fill, ring1, ring2]) {
        this.dotsGroup.remove(obj);
        obj.geometry.dispose();
        obj.material.dispose();
      }
    });
  }

  // ---------------------------------------------------- 3D precision pick --

  _setRayFromClient(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera({ x: ndcX, y: ndcY }, this.camera);
    return true;
  }

  _hitPlane(clientX, clientY, plane = this.boardPlane) {
    if (!this._setRayFromClient(clientX, clientY)) return null;
    const hit = new this.THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(plane, hit)) return null;
    return { x: hit.x, z: hit.z, square: worldXZToSquare(hit.x, hit.z, this.owner.orientation) };
  }

  /**
   * Smart moveability-aware 3D piece + board picker (iPhone-thumb perfected!):
   * - Raycasts actual 3D piece meshes AND the board floor plane.
   * - When selecting a piece, skips blocked front-rank pieces (e.g. grazing King e1's cross
   *   when tapping Pawn e2!) and picks the actual movable friendly piece underneath/behind!
   * - When a piece IS selected, prioritizes legal capture targets & legal destination squares.
   * - Includes a small 9px touch-slop ring so small-screen thumbs never miss a pawn edge!
   */
  _pickSquare(clientX, clientY) {
    const o = this.owner;
    const game = o.game;
    const side = game.turn();
    const isMovableFriendly = (sq) => {
      if (!sq) return false;
      const p = game.get(sq);
      if (!p || p.color !== side || !o._canMoveColor(p.color)) return false;
      return game.moves({ square: sq }).length > 0;
    };

    const sampleAt = (cx, cy) => {
      if (!this._setRayFromClient(cx, cy)) return { hitSquares: [], planeSq: null };
      const meshes = [];
      for (const info of this._pieceMap.values()) {
        if (info.woodMesh && info.woodMesh.userData.square) meshes.push(info.woodMesh);
      }
      const hits = meshes.length ? this.raycaster.intersectObjects(meshes, false) : [];
      const hitSquares = [];
      for (const h of hits) {
        const sq = h.object?.userData?.square;
        if (sq && !hitSquares.includes(sq)) hitSquares.push(sq);
      }
      const planePt = new this.THREE.Vector3();
      const planeSq = this.raycaster.ray.intersectPlane(this.boardPlane, planePt)
        ? worldXZToSquare(planePt.x, planePt.z, o.orientation)
        : null;
      return { hitSquares, planeSq };
    };

    const { hitSquares, planeSq } = sampleAt(clientX, clientY);

    if (o._selected && o._legalMoves?.length) {
      const legalTos = new Set(o._legalMoves.map((m) => m.to));
      // 1) Tapping a capturable enemy piece mesh -> ALWAYS capture it!
      for (const sq of hitSquares) {
        if (legalTos.has(sq)) return sq;
      }
      // 2) Tapping the floor of a legal destination square
      if (planeSq && legalTos.has(planeSq)) return planeSq;
      // 3) Tapping the currently selected piece again -> deselect
      if (hitSquares[0] === o._selected || planeSq === o._selected) return o._selected;
      // 4) Switching selection to another movable friendly piece (skipping blocked Rank-1 tall tops!)
      for (const sq of hitSquares) {
        if (isMovableFriendly(sq)) return sq;
      }
      if (isMovableFriendly(planeSq)) return planeSq;
      return planeSq || hitSquares[0] || null;
    }

    // Nothing selected yet: prefer first hit friendly piece with actual legal moves,
    // or the board square directly under the finger if it holds a movable friendly piece!
    for (const sq of hitSquares) {
      if (isMovableFriendly(sq)) return sq;
    }
    if (isMovableFriendly(planeSq)) return planeSq;

    // Gentle 9px touch-slop ring so narrow iPhone thumbs never miss a pawn edge!
    if (o.interactive !== 'none') {
      const offsets = [[0, -9], [0, 9], [-9, 0], [9, 0]];
      for (const [ox, oy] of offsets) {
        const s = sampleAt(clientX + ox, clientY + oy);
        for (const sq of s.hitSquares) {
          if (isMovableFriendly(sq)) return sq;
        }
        if (isMovableFriendly(s.planeSq)) return s.planeSq;
      }
    }

    return planeSq || hitSquares[0] || null;
  }

  _onPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // CRITICAL: stop bubbling so the 2D board.js pointerdown listener NEVER fires a conflicting tap!
    e.preventDefault();
    e.stopPropagation();

    if (this.owner._busy || this.owner._promoPending) return;
    const sq = this._pickSquare(e.clientX, e.clientY);
    if (!sq) return;

    if (this.owner.onSquareTap) this.owner.onSquareTap(sq);
    if (this.owner.interactive === 'none') return;

    const game = this.owner.game;
    const sideToMove = game.turn();
    const piece = game.get(sq);

    if (this.owner._selected) {
      if (sq === this.owner._selected) {
        this.owner._clearSelection();
        this.syncAnnotations();
        this.renderOnce();
        return;
      }
      if (this.owner._legalMoves.some((m) => m.to === sq)) {
        this._submitMove(this.owner._selected, sq);
        return;
      }
      if (piece && this.owner._canMoveColor(piece.color) && piece.color === sideToMove) {
        this.owner._selectSquare(sq);
        this.syncAnnotations();
        this.renderOnce();
        this._beginDrag(e, sq);
        return;
      }
      this.owner._clearSelection();
      this.syncAnnotations();
      this.renderOnce();
      return;
    }

    if (!piece || !this.owner._canMoveColor(piece.color) || piece.color !== sideToMove) return;
    this.owner._selectSquare(sq);
    this.syncAnnotations();
    this.renderOnce();
    this._beginDrag(e, sq);
  }

  _beginDrag(e, square) {
    const info = this._pieceMap.get(square);
    if (!info) return;
    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    const origin = squareWorldXZ(square, this.owner.orientation);
    const startHit = this._hitPlane(startX, startY, this.boardPlane);
    const grabOffX = startHit ? (origin.x - startHit.x) : 0;
    const grabOffZ = startHit ? (origin.z - startHit.z) : 0;

    let dragging = false;
    let curX = origin.x;
    let curZ = origin.z;
    let lastX = origin.x;
    let lastZ = origin.z;
    const baseYaw = info.group.rotation.y;

    const onMove = (ev) => {
      if (ev.pointerId !== pointerId) return;
      const movePx = Math.hypot(ev.clientX - startX, ev.clientY - startY);
      if (!dragging) {
        if (movePx < 7) return;
        dragging = true;
        sound.pickup(info.code);
      }
      const h = this._hitPlane(ev.clientX, ev.clientY, this.boardPlane);
      if (!h) return;
      // Blend initial head-grab parallax smoothly to 0 so the piece base tracks directly under fingertip!
      const keep = Math.max(0, 1 - movePx / 32);
      const targetX = h.x + grabOffX * keep;
      const targetZ = h.z + grabOffZ * keep;
      const vx = Math.max(-0.04, Math.min(0.04, targetX - lastX));
      const vz = Math.max(-0.04, Math.min(0.04, targetZ - lastZ));
      lastX = curX;
      lastZ = curZ;
      curX = Math.max(-HALF_BOARD * 1.12, Math.min(HALF_BOARD * 1.12, targetX));
      curZ = Math.max(-HALF_BOARD * 1.12, Math.min(HALF_BOARD * 1.12, targetZ));

      this._placePieceObj(info, curX, curZ, 0.024);
      info.group.rotation.z = -vx * 4.8;
      info.group.rotation.x = vz * 4.8;
      this._hoveredSq = worldXZToSquare(curX, curZ, this.owner.orientation);
      this.syncAnnotations();
      this.renderOnce();
    };

    const onUp = (ev) => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      const hovered = this._hoveredSq;
      this._hoveredSq = null;
      if (!dragging) return;

      // Exact square where the piece base sits (fallback to pointer pick if off edge)
      const dropSq = hovered || worldXZToSquare(curX, curZ, this.owner.orientation) || this._pickSquare(ev.clientX, ev.clientY);
      info.group.rotation.set(0, baseYaw, 0);

      if (dropSq && dropSq !== square && this.owner._legalMoves.some((m) => m.to === dropSq)) {
        this._lastDrag = { info, to: dropSq, x: curX, z: curZ, y: 0.024 };
        this._submitMove(square, dropSq);
      } else {
        const sx = curX, sz = curZ;
        this._addAnim(140, (t) => {
          const e = easeOutCubic(t);
          this._placePieceObj(info, sx + (origin.x - sx) * e, sz + (origin.z - sz) * e, 0.024 * (1 - e));
        }, () => {
          this._placePieceObj(info, origin.x, origin.z, 0);
        });
        this.owner._clearSelection();
        this.syncAnnotations();
        this.renderOnce();
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  _submitMove(from, to) {
    const candidates = this.owner._legalMoves.filter((m) => m.to === to);
    if (!candidates.length) {
      this.owner._clearSelection();
      this.syncAnnotations();
      this.renderOnce();
      return;
    }
    const needsPromo = candidates.some((m) => m.promotion);
    if (needsPromo && !this.owner.autoQueen) {
      this._showPromo(from, to, (piece) => {
        if (!piece) { this._lastDrag = null; this._settleAll(); this.owner._clearSelection(); this.syncAnnotations(); this.renderOnce(); return; }
        this.owner._finalizeMove(from, to, piece);
      });
    } else {
      this.owner._finalizeMove(from, to, needsPromo ? 'q' : undefined);
    }
  }

  _showPromo(from, to, onChoose) {
    this.owner._promoPending = true;
    const color = this.owner.game.turn();
    const scrim = h('div', { class: 'board3d-promo-scrim' });
    const row = h('div', { class: 'board3d-promo-row' });
    const cleanup = () => {
      scrim.remove();
      row.remove();
      this.owner._promoPending = false;
      this._promoOverlay = null;
    };
    this._promoOverlay = cleanup;
    scrim.addEventListener('click', (ev) => { ev.stopPropagation(); cleanup(); onChoose(null); });
    PROMO_ORDER.forEach((p) => {
      const code = color + p.toUpperCase();
      row.appendChild(h('button', {
        class: 'board3d-promo-btn',
        type: 'button',
        'aria-label': `Promote to ${p}`,
        onclick: (ev) => { ev.stopPropagation(); cleanup(); onChoose(p); },
      }, h('img', { src: pieceUrl(code), alt: code })));
    });
    this.promoHost.append(scrim, row);
  }

  closePromo() {
    if (this._promoOverlay) this._promoOverlay();
  }

  destroy() {
    this._disposed = true;
    this.closePromo();
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    delete this.canvas._board3d;
    for (const info of this._pieceMap.values()) this._removePieceObj(info);
    this._pieceMap.clear();
    this._clearGroup(this.marksGroup);
    this._clearGroup(this.dotsGroup);
    this._clearGroup(this.arrowsGroup);
    this._coordTexWhite?.dispose?.();
    this._coordTexBlack?.dispose?.();
    this.matWhiteWood?.dispose?.();
    this.matBlackWood?.dispose?.();
    this.matFelt?.dispose?.();
    this.aoGeo?.dispose?.();
    this.renderer?.dispose?.();
    this.root.remove();
  }
}
