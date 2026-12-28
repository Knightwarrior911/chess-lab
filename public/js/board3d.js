// /js/board3d.js — Heirloom photoreal 3D Staunton wooden chess board & pieces.
// Powered by self-hosted Three.js + Bob-authored staunton.glb & board_cabinet.glb +
// FBM domain-warped hardwood textures with true tangent-space RGB normal maps +
// Long-lens perspective keeps both back ranks at a similar scale.

import { h, pieceUrl, CLASSIFICATIONS } from '/js/ui.js';
import { sound } from '/js/sound.js';

const SQ = 0.055;           // FIDE tournament 55 mm square
const BOARD_SPAN = SQ * 8;  // 0.440 m playing field
const HALF_BOARD = BOARD_SPAN / 2;
const FRAME_OUT = BOARD_SPAN + 0.036; // plain frame used when the cabinet model is missing
// Tallest piece (King) apex height, read from staunton.glb's K_wood bounding box — keeps
// far-rank pieces (both armies) clear of the top/bottom edge at every camera angle.
const KING_APEX_H = 0.1063;
const VIEW_EDGE = HALF_BOARD + 0.002; // the playing field and a hairline of frame fill the view
const COORD_CELL = SQ * 0.27; // one "a-h"/"1-8" label, inside the corner of its edge square

const PROMO_ORDER = ['q', 'n', 'r', 'b'];

// Singletons cached across screen navigations so opening any new game is instantaneous (< 8 ms).
let _threePromise = null;
let _assetsPromise = null;
let _cachedThree = null;
let _cachedAssets = null;
let _texCache = null;
let _sharedMats = null;
let _tileGeos = null;
const _rendererPool = []; // up to 2 warm WebGLRenderer + PMREM slots (live board + Plan Mode)

// Long lens keeps the far rank readable.
export const CAMERA_PRESETS = {
  low:    { polar: 0.62, fov: 7, aspectH: 1.0 },
  seated: { polar: 0.44, fov: 7, aspectH: 1.0 },
  top:    { polar: 0.16, fov: 7, aspectH: 1.0 },
};

export function board3DAspectFor(angle = 'seated') {
  return (CAMERA_PRESETS[angle] || CAMERA_PRESETS.seated).aspectH;
}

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
  if (_cachedThree && _cachedAssets) {
    return { THREE: _cachedThree, templates: _cachedAssets.templates, cabinet: _cachedAssets.cabinet };
  }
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

function loadGLB(THREE, url) {
  return new Promise((resolve, reject) => {
    new THREE.GLTFLoader().load(url, resolve, undefined, reject);
  });
}

function applyBoxPlanarUVs(THREE, geo, scale = 3.2) {
  geo.computeVertexNormals();
  const pos = geo.attributes.position;
  const nrm = geo.attributes.normal;
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const ax = Math.abs(nrm.getX(i)), ay = Math.abs(nrm.getY(i)), az = Math.abs(nrm.getZ(i));
    if (ay >= ax && ay >= az) {
      uvs[i * 2] = (x + 0.3) * scale;
      uvs[i * 2 + 1] = (z + 0.3) * scale;
    } else if (ax >= az) {
      uvs[i * 2] = (z + 0.3) * scale;
      uvs[i * 2 + 1] = (y + 0.1) * scale * 2.4;
    } else {
      uvs[i * 2] = (x + 0.3) * scale;
      uvs[i * 2 + 1] = (y + 0.1) * scale * 2.4;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

/**
 * Prepares turned wooden Staunton geometry:
 * 1) Oblique wood-billet lathe UVs so organic wood rings sweep realistically across every curve.
 * 2) Subtle hand-rubbed wax crevice occlusion so carved collars, crowns, mitres, battlements,
 *    and horse jaws read clearly as genuine sculpted hardwood (never smooth plastic toys).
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

  if (!geo.attributes.uv) {
    const uvs = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const theta = Math.atan2(x, z) / (Math.PI * 2) + 0.5;
      // Diagonal timber grain slice across the turned billet + subtle ring warp
      uvs[i * 2] = theta * 1.15 + x * 7.2 + z * 2.4;
      uvs[i * 2 + 1] = y * 8.5 + x * 3.0;
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }

  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const nx = nrm.getX(i), ny = nrm.getY(i), nz = nrm.getZ(i);
    const r = Math.hypot(x, z);
    const yn = (y - minY) / hSpan;

    // Natural wood-turning shading + warm antiqued wax patina in carved crevices
    let shade = 0.84 + 0.17 * Math.max(0, ny) - 0.26 * Math.max(0, -ny);
    shade *= 0.86 + 0.16 * Math.pow(yn, 0.65);

    // Classic weighted heirloom Staunton base groove patina
    if (yn > 0.07 && yn < 0.14 && ny < 0.18) shade *= 0.72;

    if (type === 'K') {
      if (yn > 0.54 && yn < 0.70 && r < 0.012) shade *= 0.56;
      if (yn > 0.82 && yn < 0.91 && r < 0.0068) shade *= 0.50;
      if (yn >= 0.91 && ny < 0.35) shade *= 0.68;
    } else if (type === 'Q') {
      if (yn > 0.76 && r < 0.0128) shade *= 0.38;
      if (yn > 0.57 && yn < 0.72 && r < 0.011) shade *= 0.58;
    } else if (type === 'B') {
      const radialDot = r > 0.0005 ? (x * nx + z * nz) / r : 0;
      if (yn > 0.65 && yn < 0.95 && radialDot < 0.38) shade *= 0.30;
      if (yn > 0.53 && yn < 0.66 && r < 0.0098) shade *= 0.58;
    } else if (type === 'R') {
      const radialDot = r > 0.0005 ? (x * nx + z * nz) / r : 0;
      if (yn > 0.69 && (r < 0.011 || radialDot < 0.34)) shade *= 0.36;
      if (yn > 0.63 && yn < 0.74 && r < 0.0122) shade *= 0.62;
    } else if (type === 'N') {
      if (yn > 0.44 && yn < 0.70 && ny < -0.14) shade *= 0.48;
      if (yn > 0.38 && r < 0.0078) shade *= 0.62;
      if (yn > 0.21 && yn < 0.34 && r < 0.0138) shade *= 0.66;
    } else if (type === 'P') {
      if (yn > 0.55 && yn < 0.72 && r < 0.0078) shade *= 0.56;
    }

    const s = Math.max(0.28, Math.min(1.04, shade));
    colors[i * 3]     = Math.min(1, s * 1.02);
    colors[i * 3 + 1] = Math.min(1, s * (0.91 + 0.09 * s));
    colors[i * 3 + 2] = Math.min(1, s * (0.78 + 0.22 * s));
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

export function ensureStauntonTemplates(THREE) {
  if (_cachedAssets) return Promise.resolve(_cachedAssets);
  if (_assetsPromise) return _assetsPromise;
  _assetsPromise = (async () => {
    const [piecesGltf, cabinetGltf] = await Promise.all([
      loadGLB(THREE, '/models/staunton.glb'),
      loadGLB(THREE, '/models/board_cabinet.glb').catch(() => null),
    ]);
    const templates = {};
    piecesGltf.scene.traverse((obj) => {
      if (!obj.isMesh) return;
      const m = /^([KQRBNP])_(wood|felt)$/.exec(obj.name);
      if (!m) return;
      const [, type, part] = m;
      if (part === 'wood') prepareWoodGeometry(THREE, obj.geometry, type);
      else obj.geometry.computeVertexNormals();
      if (!templates[type]) templates[type] = {};
      templates[type][part] = obj.geometry;
    });
    const cabinet = {};
    if (cabinetGltf) {
      cabinetGltf.scene.traverse((obj) => {
        if (!obj.isMesh) return;
        applyBoxPlanarUVs(THREE, obj.geometry, 3.0);
        cabinet[obj.name] = obj.geometry;
      });
    }
    _cachedAssets = { templates, cabinet };
    return _cachedAssets;
  })();
  _assetsPromise.catch(() => { _assetsPromise = null; });
  return _assetsPromise;
}

export async function preload3D() {
  if (typeof window === 'undefined' || typeof window.WebGLRenderingContext === 'undefined') return null;
  try {
    const THREE = await ensureThree();
    const assets = await ensureStauntonTemplates(THREE);
    getSharedAssets(THREE);
    warmRendererPool(THREE, assets.templates, assets.cabinet);
    return { THREE, templates: assets.templates, cabinet: assets.cabinet };
  } catch {
    return null;
  }
}

// ------------------------ FBM Domain-Warped Photoreal Hardwood + RGB Normals

function hash2(ix, iy, seed) {
  let n = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function vnoise2(x, y, px, py, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const x0 = ((xi % px) + px) % px;
  const x1 = (x0 + 1) % px;
  const y0 = ((yi % py) + py) % py;
  const y1 = (y0 + 1) % py;
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
}

function fbmTile(u, v, fx, fy, seed) {
  let sum = 0, amp = 0.56, norm = 0;
  for (let o = 0; o < 3; o++) {
    const m = 1 << o;
    sum += vnoise2(u * fx * m, v * fy * m, fx * m, fy * m, seed + o * 17) * amp;
    norm += amp;
    amp *= 0.5;
  }
  return sum / norm;
}

function seededRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Generates genuinely organic domain-warped hardwood textures:
 * - Diffuse map: multi-octave FBM growth rings, earlywood/latewood color transition,
 *   stretched wood fibers, dark open pores, and subtle medullary flecks.
 * - True tangent-space RGB NormalMap (Sobel gradient from wood heightfield!) so studio light
 *   catches real tactile pores and grain ridges instead of looking like flat smooth plastic!
 * - Matched RoughnessMap: open pores are rougher/matte while dense latewood has warm satin sheen.
 */
function makePhotorealWood(THREE, {
  earlyRgb, lateRgb, poreRgb, ringFreq = 9.0, warp = 1.65,
  poreStrength = 0.22, roughBase = 0.38, roughSpan = 0.22,
  normalStrength = 2.4, seed = 42, repeat = 1, vertical = false,
  latheGrooves = 0, size = 128,
}) {
  const N = size;
  const diffC = document.createElement('canvas');
  diffC.width = diffC.height = N;
  const dctx = diffC.getContext('2d');
  const dImg = dctx.createImageData(N, N);

  const roughC = document.createElement('canvas');
  roughC.width = roughC.height = N;
  const rctx = roughC.getContext('2d');
  const rImg = rctx.createImageData(N, N);

  const normC = document.createElement('canvas');
  normC.width = normC.height = N;
  const nctx = normC.getContext('2d');
  const nImg = nctx.createImageData(N, N);

  const height = new Float32Array(N * N);

  for (let y = 0; y < N; y++) {
    const v0 = y / N;
    for (let x = 0; x < N; x++) {
      const u0 = x / N;
      const gAlong = vertical ? v0 : u0;  // axis along the wood fibers
      const gAcross = vertical ? u0 : v0; // axis across growth rings

      // Low-freq domain warp simulates organic knot bends & cathedral arches
      const w1 = fbmTile(gAlong, gAcross, 2, 4, seed);
      const w2 = fbmTile(gAlong + 0.31, gAcross + 0.17, 4, 8, seed + 53);
      const coord = gAcross * ringFreq + (w1 - 0.5) * warp * 2.4 + (w2 - 0.5) * warp * 0.65;

      // Sawtooth-rounded annual growth ring profile (real wood has sharp dark latewood lines!)
      const frac = coord - Math.floor(coord);
      const ring = Math.pow(Math.sin(frac * Math.PI), 0.55);
      const lateBand = Math.pow(Math.max(0, Math.sin(frac * Math.PI * 2 - 0.6)), 3.0);

      // Fine anisotropic wood fibers stretched 8:1 along grain
      const fiber = fbmTile(gAlong, gAcross, 4, 32, seed + 101);
      // Microscopic open wood pores (sharp dark pits stretched along fibers)
      const poreRaw = vnoise2(gAlong * 24, gAcross * 128, 24, 128, seed + 211);
      const pore = poreRaw > 0.84 ? ((poreRaw - 0.84) / 0.16) * poreStrength : 0;
      // Subtle broad tonal board/billet variation
      const blotch = fbmTile(gAlong, gAcross, 2, 2, seed + 307);

      // Optional micro lathe-turning rings on turned chess pieces!
      const lathe = latheGrooves > 0 ? Math.sin(v0 * Math.PI * 2 * latheGrooves) * 0.045 : 0;

      // Blend earlywood -> latewood -> dark pore
      const t = Math.max(0, Math.min(1, ring * 0.72 + lateBand * 0.34 + (fiber - 0.5) * 0.28 + (blotch - 0.5) * 0.22));
      let r = earlyRgb[0] + (lateRgb[0] - earlyRgb[0]) * t;
      let g = earlyRgb[1] + (lateRgb[1] - earlyRgb[1]) * t;
      let b = earlyRgb[2] + (lateRgb[2] - earlyRgb[2]) * t;

      if (pore > 0) {
        r = r * (1 - pore) + poreRgb[0] * pore;
        g = g * (1 - pore) + poreRgb[1] * pore;
        b = b * (1 - pore) + poreRgb[2] * pore;
      }
      if (lathe !== 0) {
        const lm = 1 + lathe;
        r *= lm; g *= lm; b *= lm;
      }

      const idx = (y * N + x) * 4;
      dImg.data[idx]     = Math.max(0, Math.min(255, Math.round(r)));
      dImg.data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      dImg.data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      dImg.data[idx + 3] = 255;

      // Heightfield for tangent-space RGB normal map (pores dip down, dense fibers rise slightly)
      const hVal = 0.5 + (fiber - 0.5) * 0.22 + (ring - 0.5) * 0.14 - pore * 0.95 + lathe * 1.4;
      height[y * N + x] = hVal;

      // Roughness: pores are rough/matte, dense satin latewood is smoother
      const rv = Math.max(0.14, Math.min(0.95, roughBase + (1 - ring) * roughSpan * 0.5 + pore * 0.45 + (fiber - 0.5) * 0.08));
      const rByte = Math.round(rv * 255);
      rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rByte;
      rImg.data[idx + 3] = 255;
    }
  }

  // Sobel 3x3 gradient -> true Tangent-Space RGB Normal Map!
  for (let y = 0; y < N; y++) {
    const ym = (y - 1 + N) % N, yp = (y + 1) % N;
    for (let x = 0; x < N; x++) {
      const xm = (x - 1 + N) % N, xp = (x + 1) % N;
      const tl = height[ym * N + xm], tc = height[ym * N + x], tr = height[ym * N + xp];
      const ml = height[y  * N + xm],                          mr = height[y  * N + xp];
      const bl = height[yp * N + xm], bc = height[yp * N + x], br = height[yp * N + xp];
      const dx = (tr + 2 * mr + br - tl - 2 * ml - bl) * normalStrength;
      const dy = (bl + 2 * bc + br - tl - 2 * tc - tr) * normalStrength;
      const dz = 1.0;
      const invLen = 1 / Math.hypot(dx, dy, dz);
      const idx = (y * N + x) * 4;
      nImg.data[idx]     = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
      nImg.data[idx + 1] = Math.round((-dy * invLen * 0.5 + 0.5) * 255);
      nImg.data[idx + 2] = Math.round(( dz * invLen * 0.5 + 0.5) * 255);
      nImg.data[idx + 3] = 255;
    }
  }

  dctx.putImageData(dImg, 0, 0);
  rctx.putImageData(rImg, 0, 0);
  nctx.putImageData(nImg, 0, 0);

  const map = new THREE.CanvasTexture(diffC);
  map.encoding = THREE.sRGBEncoding;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(repeat, repeat);
  map.anisotropy = 4;

  const normalMap = new THREE.CanvasTexture(normC);
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(repeat, repeat);
  normalMap.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(roughC);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(repeat, repeat);

  return { map, normalMap, roughnessMap };
}

function makeContactAOTexture(THREE) {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, size * 0.16, size / 2, size / 2, size * 0.5);
  g.addColorStop(0, 'rgba(14, 7, 2, 0.68)');
  g.addColorStop(0.54, 'rgba(14, 7, 2, 0.38)');
  g.addColorStop(0.82, 'rgba(14, 7, 2, 0.12)');
  g.addColorStop(1, 'rgba(14, 7, 2, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 2;
  return tex;
}

/** 4x4 label atlas: cells 0-7 are ranks from the far row down, cells 8-15 are files from the left. */
function makeCoordTexture(THREE, orientation = 'white') {
  const cell = 128;
  const c = document.createElement('canvas');
  c.width = c.height = cell * 4;
  const ctx = c.getContext('2d');
  ctx.font = `800 ${Math.round(cell * 0.88)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;

  const labels = orientation === 'white' ? '87654321abcdefgh' : '12345678hgfedcba';
  for (let i = 0; i < 16; i++) {
    // Far-left square is light; the near-left square is dark.
    const onLight = i < 8 ? i % 2 === 0 : i % 2 === 1;
    ctx.fillStyle = onLight ? '#5a3219' : '#f6e3bd';
    ctx.textAlign = i < 8 ? 'left' : 'right';
    ctx.fillText(labels[i], (i % 4 + (i < 8 ? 0.08 : 0.92)) * cell, (Math.floor(i / 4) + 0.77) * cell);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.encoding = THREE.sRGBEncoding;
  tex.anisotropy = 4;
  return tex;
}

/**
 * One quad per label: ranks bottom-left in the left column, files bottom-right in the near row.
 * 2D puts ranks top-left, but a standing piece leans up the screen and hides that corner.
 */
function makeCoordGeometry(THREE) {
  const pos = [], uv = [], idx = [];
  const inset = SQ * 0.02;
  for (let i = 0; i < 16; i++) {
    const k = i % 8;
    const x0 = i < 8 ? -HALF_BOARD + inset : -HALF_BOARD + (k + 1) * SQ - inset - COORD_CELL;
    const y0 = -HALF_BOARD + (i < 8 ? 7 - k : 0) * SQ + inset;
    const x1 = x0 + COORD_CELL, y1 = y0 + COORD_CELL;
    const u0 = (i % 4) / 4, v1 = 1 - Math.floor(i / 4) / 4;
    const u1 = u0 + 0.25, v0 = v1 - 0.25;
    pos.push(x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y1, 0);
    uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
    const o = i * 4;
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

function buildStudioEnv(THREE, renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x211711);

  const ceil = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 14),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.05, 0.96, 0.84), side: THREE.DoubleSide }),
  );
  ceil.position.set(0, 6, 0);
  ceil.rotation.x = Math.PI / 2;
  envScene.add(ceil);

  // Soft natural side window (gives organic satin sheen along turned wood curves)
  const win = new THREE.Mesh(
    new THREE.PlaneGeometry(8.5, 6.5),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.75, 2.48, 2.12), side: THREE.DoubleSide }),
  );
  win.position.set(-7.5, 3.8, 3.4);
  win.lookAt(0, 0, 0);
  envScene.add(win);

  const fill = new THREE.Mesh(
    new THREE.PlaneGeometry(8, 6),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.88, 0.94, 1.04), side: THREE.DoubleSide }),
  );
  fill.position.set(7.5, 2.8, -2.5);
  fill.lookAt(0, 0, 0);
  envScene.add(fill);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(18, 18),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.24, 0.15, 0.09), side: THREE.DoubleSide }),
  );
  floor.position.set(0, -4, 0);
  floor.rotation.x = -Math.PI / 2;
  envScene.add(floor);

  // Wider blur softens the hard-edged studio planes so clearcoat wood (frame, lip, brass)
  // catches smooth sheen instead of sparkling/banding across every stepped molding facet.
  const rt = pmrem.fromScene(envScene, 0.12);
  pmrem.dispose();
  return rt.texture;
}

function getSharedAssets(THREE) {
  if (_texCache) return _texCache;
  // Calm satin maple & walnut board squares: authentic real wood grain with ZERO glaring streaks!
  const lightSq = makePhotorealWood(THREE, {
    earlyRgb: [226, 200, 158], lateRgb: [198, 166, 122], poreRgb: [164, 130, 88],
    ringFreq: 5.5, warp: 1.4, poreStrength: 0.12, roughBase: 0.54, roughSpan: 0.12,
    normalStrength: 1.0, seed: 101,
  });
  const darkSq = makePhotorealWood(THREE, {
    earlyRgb: [118, 72, 43], lateRgb: [92, 54, 31], poreRgb: [72, 40, 22],
    ringFreq: 5.2, warp: 1.35, poreStrength: 0.14, roughBase: 0.58, roughSpan: 0.12,
    normalStrength: 0.95, seed: 202,
  });
  const frameWood = makePhotorealWood(THREE, {
    earlyRgb: [75, 42, 26], lateRgb: [49, 26, 16], poreRgb: [25, 13, 6],
    ringFreq: 7, warp: 1.3, poreStrength: 0.12, roughBase: 0.59, roughSpan: 0.14,
    normalStrength: 0.55, seed: 303, repeat: 1.5,
  });
  // Authentic hand-turned aged golden European Boxwood (silky natural grain, zero plastic grid!)
  const boxwood = makePhotorealWood(THREE, {
    earlyRgb: [248, 240, 222], lateRgb: [212, 190, 150], poreRgb: [150, 118, 76],
    ringFreq: 9.0, warp: 1.5, poreStrength: 0.12, roughBase: 0.42, roughSpan: 0.18,
    normalStrength: 0.92, seed: 404, vertical: true, latheGrooves: 0, size: 192,
  });
  // Dark walnut/rosewood — rich chocolate-espresso with visible grain, never flat silhouette-black.
  const rosewood = makePhotorealWood(THREE, {
    earlyRgb: [96, 58, 38], lateRgb: [48, 26, 16], poreRgb: [24, 12, 7],
    ringFreq: 9.5, warp: 1.7, poreStrength: 0.17, roughBase: 0.39, roughSpan: 0.18,
    normalStrength: 0.96, seed: 505, vertical: true, latheGrooves: 0, size: 192,
  });
  // Subtle dark espresso pedestal surface so any tiny margin around the cabinet fades seamlessly
  const tableWood = makePhotorealWood(THREE, {
    earlyRgb: [34, 22, 15], lateRgb: [22, 14, 9], poreRgb: [12, 7, 4],
    ringFreq: 9.0, warp: 1.6, poreStrength: 0.22, roughBase: 0.78, roughSpan: 0.16,
    normalStrength: 1.4, seed: 606, repeat: 5.5, size: 128,
  });
  const aoTex = makeContactAOTexture(THREE);
  const coordTexWhite = makeCoordTexture(THREE, 'white');
  const coordTexBlack = makeCoordTexture(THREE, 'black');
  _texCache = { lightSq, darkSq, frameWood, boxwood, rosewood, tableWood, aoTex, coordTexWhite, coordTexBlack };
  return _texCache;
}

function getMergedTileGeos(THREE) {
  if (_tileGeos) return _tileGeos;
  const base = new THREE.BoxGeometry(SQ - 0.0008, 0.0009, SQ - 0.0008);
  const bPos = base.attributes.position.array;
  const bNrm = base.attributes.normal.array;
  const bUv = base.attributes.uv.array;
  const bIdx = base.index.array;
  const vCount = base.attributes.position.count;
  const iCount = bIdx.length;

  const buildSet = (wantLight) => {
    const pos = new Float32Array(32 * vCount * 3);
    const nrm = new Float32Array(32 * vCount * 3);
    const uv = new Float32Array(32 * vCount * 2);
    const idx = new Uint32Array(32 * iCount);
    const rand = seededRand(wantLight ? 777 : 778);
    let slot = 0;
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        if (((f + r) % 2 === 1) !== wantLight) continue;
        const tx = (f - 3.5) * SQ;
        const ty = -0.00045;
        const tz = (3.5 - r) * SQ;
        const ox = rand() * 0.62;
        const oy = rand() * 0.62;
        const scale = 0.28 + rand() * 0.14;
        const vOff = slot * vCount;
        for (let i = 0; i < vCount; i++) {
          pos[(vOff + i) * 3]     = bPos[i * 3] + tx;
          pos[(vOff + i) * 3 + 1] = bPos[i * 3 + 1] + ty;
          pos[(vOff + i) * 3 + 2] = bPos[i * 3 + 2] + tz;
          nrm[(vOff + i) * 3]     = bNrm[i * 3];
          nrm[(vOff + i) * 3 + 1] = bNrm[i * 3 + 1];
          nrm[(vOff + i) * 3 + 2] = bNrm[i * 3 + 2];
          uv[(vOff + i) * 2]      = bUv[i * 2] * scale + ox;
          uv[(vOff + i) * 2 + 1]  = bUv[i * 2 + 1] * scale + oy;
        }
        const iOff = slot * iCount;
        for (let i = 0; i < iCount; i++) idx[iOff + i] = bIdx[i] + vOff;
        slot++;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    return g;
  };

  _tileGeos = {
    light: buildSet(true),
    dark: buildSet(false),
    aoGeo: new THREE.PlaneGeometry(SQ * 0.98, SQ * 0.98),
    tableGeo: new THREE.PlaneGeometry(3.2, 3.2),
    bedGeo: new THREE.PlaneGeometry(BOARD_SPAN + 0.001, BOARD_SPAN + 0.001),
    coordGeo: makeCoordGeometry(THREE),
  };
  base.dispose();
  return _tileGeos;
}

function getSharedMaterials(THREE) {
  if (_sharedMats) return _sharedMats;
  const tex = getSharedAssets(THREE);
  _sharedMats = {
    whiteWood: new THREE.MeshPhysicalMaterial({
      color: 0xffffff, vertexColors: true,
      map: tex.boxwood.map, normalMap: tex.boxwood.normalMap, normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: tex.boxwood.roughnessMap, roughness: 0.96, metalness: 0.01,
      clearcoat: 0.26, clearcoatRoughness: 0.34, envMapIntensity: 0.76,
    }),
    blackWood: new THREE.MeshPhysicalMaterial({
      color: 0xffffff, vertexColors: true,
      map: tex.rosewood.map, normalMap: tex.rosewood.normalMap, normalScale: new THREE.Vector2(0.62, 0.62),
      roughnessMap: tex.rosewood.roughnessMap, roughness: 0.92, metalness: 0.02,
      clearcoat: 0.42, clearcoatRoughness: 0.24, envMapIntensity: 1.02,
    }),
    felt: new THREE.MeshStandardMaterial({ color: 0x17482c, roughness: 0.96, metalness: 0.0, envMapIntensity: 0.30 }),
    table: new THREE.MeshStandardMaterial({
      map: tex.tableWood.map, normalMap: tex.tableWood.normalMap, normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: tex.tableWood.roughnessMap, roughness: 0.96, metalness: 0.01, envMapIntensity: 0.45,
    }),
    outer: new THREE.MeshPhysicalMaterial({
      map: tex.frameWood.map, normalMap: tex.frameWood.normalMap, normalScale: new THREE.Vector2(0.70, 0.70),
      roughnessMap: tex.frameWood.roughnessMap, roughness: 0.94, metalness: 0.02,
      clearcoat: 0.16, clearcoatRoughness: 0.48, envMapIntensity: 0.55,
    }),
    lip: new THREE.MeshPhysicalMaterial({
      color: 0xd8c3b0, map: tex.frameWood.map, normalMap: tex.frameWood.normalMap, normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: tex.frameWood.roughnessMap, roughness: 0.94, metalness: 0.01,
      clearcoat: 0.10, clearcoatRoughness: 0.58, envMapIntensity: 0.44,
    }),
    ebony: new THREE.MeshStandardMaterial({ color: 0x130904, roughness: 0.52, metalness: 0.04 }),
    brass: new THREE.MeshStandardMaterial({ color: 0xdab66b, metalness: 0.84, roughness: 0.3, envMapIntensity: 0.85 }),
    tileLight: new THREE.MeshPhysicalMaterial({
      map: tex.lightSq.map, normalMap: tex.lightSq.normalMap, normalScale: new THREE.Vector2(0.24, 0.24),
      roughnessMap: tex.lightSq.roughnessMap, roughness: 0.96, metalness: 0.0,
      clearcoat: 0.08, clearcoatRoughness: 0.62, envMapIntensity: 0.45,
    }),
    tileDark: new THREE.MeshPhysicalMaterial({
      map: tex.darkSq.map, normalMap: tex.darkSq.normalMap, normalScale: new THREE.Vector2(0.22, 0.22),
      roughnessMap: tex.darkSq.roughnessMap, roughness: 0.98, metalness: 0.0,
      clearcoat: 0.08, clearcoatRoughness: 0.66, envMapIntensity: 0.40,
    }),
  };
  return _sharedMats;
}

const contextLost = (slot) => slot.renderer.getContext().isContextLost();

function discardSlot(slot) {
  slot.coordMesh.material.dispose();
  slot.envMap.dispose();
  slot.renderer.dispose();
}

function acquireRendererSlot(THREE, w, hPx, cabinet = null) {
  let slot = _rendererPool.pop();
  while (slot && contextLost(slot)) { discardSlot(slot); slot = _rendererPool.pop(); }
  if (slot) {
    slot.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.0));
    slot.renderer.setSize(w, hPx, false);
    return slot;
  }
  const tex = getSharedAssets(THREE);
  const mats = getSharedMaterials(THREE);
  const geos = getMergedTileGeos(THREE);

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.0));
  renderer.setSize(w, hPx, false);
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const envMap = buildStudioEnv(THREE, renderer);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x160f0a);
  scene.environment = envMap;

  const camera = new THREE.PerspectiveCamera(14, w / Math.max(1, hPx), 0.7, 10);

  // True side-raking studio window light: carves deep 3D wood chiaroscuro on BOTH Rank 1 & Rank 8!
  const keyLight = new THREE.DirectionalLight(0xfff0d6, 1.38);
  keyLight.position.set(-1.08, 0.72, -0.14);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.near = 0.2;
  keyLight.shadow.camera.far = 2.6;
  const sd = 0.36;
  keyLight.shadow.camera.left = -sd;
  keyLight.shadow.camera.right = sd;
  keyLight.shadow.camera.top = sd;
  keyLight.shadow.camera.bottom = -sd;
  keyLight.shadow.bias = -0.0003;
  keyLight.shadow.normalBias = 0.0036;
  scene.add(keyLight);

  const hemi = new THREE.HemisphereLight(0xf6ede0, 0x2e1a0e, 0.34);
  scene.add(hemi);

  const rim = new THREE.DirectionalLight(0xffddb4, 0.78);
  rim.position.set(0.76, 0.52, -0.66);
  scene.add(rim);

  const boardGroup = new THREE.Group();
  const marksGroup = new THREE.Group();
  const dotsGroup = new THREE.Group();
  const arrowsGroup = new THREE.Group();
  const piecesGroup = new THREE.Group();
  scene.add(boardGroup, marksGroup, dotsGroup, arrowsGroup, piecesGroup);

  const table = new THREE.Mesh(geos.tableGeo, mats.table);
  table.rotation.x = -Math.PI / 2;
  table.position.y = -0.0322;
  table.receiveShadow = true;
  boardGroup.add(table);

  if (cabinet && cabinet.frame_outer) {
    const addCab = (geo, mat, cast = true) => {
      if (!geo) return;
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = cast;
      m.receiveShadow = true;
      boardGroup.add(m);
    };
    addCab(cabinet.frame_outer, mats.outer, true);
    addCab(cabinet.frame_lip, mats.lip, false);
    addCab(cabinet.inlay_ebony, mats.ebony, false);
    addCab(cabinet.inlay_brass, mats.brass, false);
    addCab(cabinet.feet, mats.ebony, true);
  } else {
    const base = new THREE.Mesh(new THREE.BoxGeometry(FRAME_OUT, 0.030, FRAME_OUT), mats.outer);
    base.position.y = -0.0155;
    base.receiveShadow = true;
    base.castShadow = true;
    boardGroup.add(base);
  }

  const bed = new THREE.Mesh(geos.bedGeo, mats.ebony);
  bed.rotation.x = -Math.PI / 2;
  bed.position.y = -0.00075;
  bed.receiveShadow = true;
  boardGroup.add(bed);

  const lightMesh = new THREE.Mesh(geos.light, mats.tileLight);
  lightMesh.receiveShadow = true;
  const darkMesh = new THREE.Mesh(geos.dark, mats.tileDark);
  darkMesh.receiveShadow = true;
  boardGroup.add(lightMesh, darkMesh);

  const coordMat = new THREE.MeshBasicMaterial({
    map: tex.coordTexWhite,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const coordMesh = new THREE.Mesh(geos.coordGeo, coordMat);
  coordMesh.rotation.x = -Math.PI / 2;
  coordMesh.position.y = 0.0021;
  // Labels stay readable over square highlights; arrows still pass over the labels.
  coordMesh.renderOrder = 1;
  arrowsGroup.renderOrder = 1;
  boardGroup.add(coordMesh);

  return { renderer, envMap, scene, camera, keyLight, hemi, rim, boardGroup, coordMesh, marksGroup, dotsGroup, arrowsGroup, piecesGroup };
}

function releaseRendererSlot(slot) {
  if (!slot) return;
  if (_rendererPool.length < 2 && !contextLost(slot)) _rendererPool.push(slot);
  else discardSlot(slot);
}

function warmRendererPool(THREE, templates, cabinet) {
  if (_rendererPool.length > 0) return;
  try {
    const slot = acquireRendererSlot(THREE, 360, 360, cabinet);
    const mats = getSharedMaterials(THREE);
    const tex = getSharedAssets(THREE);
    const geos = getMergedTileGeos(THREE);
    const dummies = [];
    for (const type of ['K', 'Q', 'R', 'B', 'N', 'P']) {
      const tpl = templates?.[type];
      if (!tpl?.wood) continue;
      const wM = new THREE.Mesh(tpl.wood, mats.whiteWood);
      wM.castShadow = wM.receiveShadow = true;
      const bM = new THREE.Mesh(tpl.wood, mats.blackWood);
      bM.castShadow = bM.receiveShadow = true;
      slot.piecesGroup.add(wM, bM);
      dummies.push(wM, bM);
      if (tpl.felt) {
        const f = new THREE.Mesh(tpl.felt, mats.felt);
        slot.piecesGroup.add(f);
        dummies.push(f);
      }
    }
    const ao = new THREE.Mesh(geos.aoGeo, new THREE.MeshBasicMaterial({ map: tex.aoTex, transparent: true, depthWrite: false }));
    ao.rotation.x = -Math.PI / 2;
    slot.piecesGroup.add(ao);
    dummies.push(ao);
    slot.camera.position.set(0, 1.5, 1.0);
    slot.camera.lookAt(0, 0, 0);
    // Execute 1 real offscreen frame so EVERY shader, shadow FBO, PMREM cubemap, and piece VBO is GPU-hot!
    slot.renderer.render(slot.scene, slot.camera);
    for (const d of dummies) slot.piecesGroup.remove(d);
    ao.material.dispose();
    _rendererPool.push(slot);
  } catch { /* ignore headless/software edge cases */ }
}

function uiColor(THREE, hex) {
  return new THREE.Color(hex).convertSRGBToLinear();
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
  constructor(ownerBoard, hostEl, { THREE, templates, cabinet = null, angle = 'seated' }) {
    this.owner = ownerBoard;
    this.host = hostEl;
    this.THREE = THREE;
    this.templates = templates;
    this.cabinet = cabinet;
    this.angle = CAMERA_PRESETS[angle] ? angle : 'seated';

    this._pieceMap = new Map();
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
    this._onContextLost = () => this.owner.restart3D(); // iOS takes the GPU back from apps in the background
    this._tick = this._tick.bind(this);

    this._initScene();
    this._initDom();
    this._buildMaterials();
    this._buildBoardMesh();
    this._updateCamera();
    this._hardRebuild(parseFenBoard(this.owner.game.fen()));
    this.syncAnnotations();
    this.renderOnce();
    requestAnimationFrame(() => { if (!this._disposed) this.renderOnce(); });
  }

  _initDom() {
    this.root = h('div', { class: 'board3d-layer' });
    this.badgeHost = h('div', { class: 'board3d-badge-host' });
    this.promoHost = h('div', { class: 'board3d-promo-host' });
    this.root.append(this.canvas, this.badgeHost, this.promoHost);
    this.host.appendChild(this.root);
    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    this.renderer.domElement.addEventListener('webglcontextlost', this._onContextLost);
    this.canvas._board3d = this;
  }

  _initScene() {
    const THREE = this.THREE;
    const w = this.host.clientWidth || 352;
    const hPx = this.host.clientHeight || w;

    this._slot = acquireRendererSlot(THREE, w, hPx, this.cabinet);
    this.renderer = this._slot.renderer;
    // The warm WebGL canvas is shared between screens, and WebKit shows nothing when such a canvas moves
    // from one screen to another. It stays out of the page: every frame is copied to this plain canvas.
    this.canvas = h('canvas', { class: 'board3d-canvas' });
    this._ctx = this.canvas.getContext('2d', { alpha: false });
    this.scene = this._slot.scene;
    this.camera = this._slot.camera;
    this.keyLight = this._slot.keyLight;
    this.hemi = this._slot.hemi;
    this.rim = this._slot.rim;
    this.boardGroup = this._slot.boardGroup;
    this._coordMesh = this._slot.coordMesh;
    this.marksGroup = this._slot.marksGroup;
    this.dotsGroup = this._slot.dotsGroup;
    this.arrowsGroup = this._slot.arrowsGroup;
    this.piecesGroup = this._slot.piecesGroup;

    this.raycaster = new THREE.Raycaster();
    this.boardPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  }

  _buildMaterials() {
    const THREE = this.THREE;
    const tex = getSharedAssets(THREE);
    const mats = getSharedMaterials(THREE);
    const geos = getMergedTileGeos(THREE);
    this.matWhiteWood = mats.whiteWood;
    this.matBlackWood = mats.blackWood;
    this.matFelt = mats.felt;
    this.aoGeo = geos.aoGeo;
    this.aoTex = tex.aoTex;
  }

  _buildBoardMesh() {
    const tex = getSharedAssets(this.THREE);
    this._coordTexWhite = tex.coordTexWhite;
    this._coordTexBlack = tex.coordTexBlack;
    if (this._coordMesh) {
      this._coordMesh.visible = this.owner.showCoords;
      this._coordMesh.material.map = this.owner.orientation === 'white' ? this._coordTexWhite : this._coordTexBlack;
      this._coordMesh.material.needsUpdate = true;
    }
  }

  // ------------------------------------------------------------- camera ---

  setAngle(angle) {
    if (!CAMERA_PRESETS[angle]) return;
    this.angle = angle;
    this.owner.layout(); // updates container natural 3D height too!
    this._updateCamera();
    this.syncAnnotations();
    this.renderOnce();
  }

  _updateCamera() {
    const preset = CAMERA_PRESETS[this.angle] || CAMERA_PRESETS.seated;
    const w = this.host.clientWidth || 352;
    const hPx = this.host.clientHeight || Math.round(w * preset.aspectH);
    const aspect = w / Math.max(1, hPx);

    this.camera.aspect = aspect;
    this.camera.fov = preset.fov;
    this.camera.updateProjectionMatrix();

    const polar = preset.polar;
    const sinP = Math.sin(polar);
    const cosP = Math.cos(polar);
    const vFovRad = (this.camera.fov * Math.PI) / 180;
    const tanV = Math.tan(vFovRad / 2);
    const tanH = tanV * aspect;

    // Extremities in view space: height on screen (up) and closeness to the camera (near).
    // The tallest point is a far-rank crown over its square centre; the lowest is the near edge.
    const crownZ = -HALF_BOARD + SQ / 2 - 0.008;
    const topUp = KING_APEX_H * sinP - crownZ * cosP;
    const topNear = KING_APEX_H * cosP + crownZ * sinP;
    const botUp = VIEW_EDGE * cosP;
    const botNear = VIEW_EDGE * sinP;
    // Closest camera that fits the width of the near edge and the full height.
    const dist = Math.max(
      VIEW_EDGE / (0.99 * tanH) + botNear,
      ((topUp + botUp) / (0.985 * tanV) + topNear + botNear) / 2,
    );
    // Aim so that the space above the crowns equals the space below the near edge.
    const dTop = dist - topNear;
    const dBot = dist - botNear;
    const aim = (topUp * dBot - botUp * dTop) / (dTop + dBot);
    const lookY = aim * sinP;
    const lookZ = -aim * cosP;

    this.camera.position.set(0, cosP * dist + lookY, sinP * dist + lookZ);
    this.camera.lookAt(0, lookY, lookZ);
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

    // Crisp 76° sideways Knight profile facing toward center so snout, jaw, mane & ears pop on BOTH sides!
    if (type === 'N') {
      const orient = this.owner.orientation;
      const facesUp = (color === 'w' && orient === 'white') || (color === 'b' && orient === 'black');
      const file = square ? (square.charCodeAt(0) - 97) : 1;
      const onLeftSide = orient === 'white' ? file < 4 : file >= 4;
      const turn = onLeftSide ? -1.32 : 1.32;
      group.rotation.y = (facesUp ? 0 : Math.PI) + (facesUp ? turn : -turn);
    }
    // Aim EVERY Bishop's diagonal mitre cut toward the player so Rank 1 & Rank 8 both show the notch!
    if (type === 'B') {
      group.rotation.y = -0.62;
    }

    const aoMat = new THREE.MeshBasicMaterial({
      map: this.aoTex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    const ao = new THREE.Mesh(this.aoGeo, aoMat);
    ao.rotation.x = -Math.PI / 2;
    ao.position.y = 0.00055;
    const aoScale = type === 'K' ? 0.94 : type === 'Q' ? 0.88 : type === 'P' ? 0.68 : 0.80;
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
    info.ao.material.opacity = Math.max(0.18, 0.78 - lift * 6.2);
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
    requestAnimationFrame(() => { if (!this._disposed) this.renderOnce(); });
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
      this._tagSquare(r.info, null);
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
    const frame = this.renderer.domElement;
    if (this.canvas.width !== frame.width || this.canvas.height !== frame.height) {
      this.canvas.width = frame.width;
      this.canvas.height = frame.height;
    }
    this._ctx.drawImage(frame, 0, 0);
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

    this._clearGroup(this.marksGroup);
    const uiMat = (colorHex, opacity) => new THREE.MeshBasicMaterial({
      color: uiColor(THREE, colorHex),
      transparent: true,
      opacity,
      depthWrite: false,
      toneMapped: false,
    });
    const addSqFill = (sq, colorHex, opacity, y = 0.00065) => {
      const { x, z } = squareWorldXZ(sq, orient);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(SQ * 0.99, SQ * 0.99), uiMat(colorHex, opacity));
      m.rotation.x = -Math.PI / 2;
      m.position.set(x, y, z);
      this.marksGroup.add(m);
    };
    const addSqBorder = (sq, colorHex, opacity = 0.94, thickness = 0.0038, y = 0.00145) => {
      const { x, z } = squareWorldXZ(sq, orient);
      const mat = uiMat(colorHex, opacity);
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
        addSqFill(sq, isLightSquare(sq) ? 0xf2c61f : 0xdca710, 0.56, 0.00072);
        addSqBorder(sq, 0xffe46b, 0.90, 0.0030, 0.00125);
      }
    }
    const markColors = {
      g: [0x2eb83b, 0x7eff7a],
      o: [0xf28713, 0xffc65c],
      r: [0xe0281e, 0xff6e66],
      b: [0x2684e6, 0x80c4ff],
      y: [0xf2be16, 0xffec73],
      sel: [0xffcc1a, 0xfff380],
    };
    for (const mk of (o._marks || [])) {
      const [fillCol, rimCol] = markColors[mk.color] || markColors.y;
      addSqFill(mk.square, fillCol, 0.68, 0.0011);
      addSqBorder(mk.square, rimCol, 0.98, 0.0048, 0.0018);
    }
    if (o._selected) {
      addSqFill(o._selected, 0xffcc1a, 0.68, 0.00095);
      addSqBorder(o._selected, 0xfff48a, 0.99, 0.0048, 0.00165);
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
        new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false }),
      );
      m.rotation.x = -Math.PI / 2;
      m.position.set(x, 0.00095, z);
      this.marksGroup.add(m);
      addSqBorder(o._checkSquare, 0xff3b30, 0.98, 0.0044, 0.0016);
    }

    this._clearGroup(this.dotsGroup);
    if (o._selected && o.showLegal) {
      const seen = new Set();
      for (const mv of (o._legalMoves || [])) {
        if (seen.has(mv.to)) continue;
        seen.add(mv.to);
        const isCap = !!mv.captured || (mv.flags && mv.flags.includes('e'));
        const { x, z } = squareWorldXZ(mv.to, orient);
        if (isCap) {
          // Vivid crimson capture highlight (zero ACES washout!) visible clearly around ANY enemy piece!
          const capFill = new THREE.Mesh(new THREE.PlaneGeometry(SQ * 0.99, SQ * 0.99), uiMat(0xd9261c, 0.62));
          capFill.rotation.x = -Math.PI / 2;
          capFill.position.set(x, 0.0010, z);
          this.dotsGroup.add(capFill);

          const bMat = uiMat(0xff382b, 0.99);
          const span = SQ * 0.97;
          const th = 0.0052;
          const off = (span - th) / 2;
          [
            [span, th, 0, -off],
            [span, th, 0, off],
            [th, span - th * 2, -off, 0],
            [th, span - th * 2, off, 0],
          ].forEach(([bw, bd, ox, oz]) => {
            const bar = new THREE.Mesh(new THREE.PlaneGeometry(bw, bd), bMat);
            bar.rotation.x = -Math.PI / 2;
            bar.position.set(x + ox, 0.00185, z + oz);
            this.dotsGroup.add(bar);
          });

          const ring = new THREE.Mesh(new THREE.RingGeometry(SQ * 0.37, SQ * 0.47, 36), uiMat(0xffe14d, 0.96));
          ring.rotation.x = -Math.PI / 2;
          ring.position.set(x, 0.0016, z);
          this.dotsGroup.add(ring);
        } else {
          // Crisp high-contrast emerald target dot with luminous ivory halo!
          const rim = new THREE.Mesh(new THREE.CircleGeometry(SQ * 0.21, 24), uiMat(0xfff8e6, 0.86));
          rim.rotation.x = -Math.PI / 2;
          rim.position.set(x, 0.00135, z);
          const dot = new THREE.Mesh(new THREE.CircleGeometry(SQ * 0.158, 24), uiMat(0x1f7a3d, 0.92));
          dot.rotation.x = -Math.PI / 2;
          dot.position.set(x, 0.00148, z);
          this.dotsGroup.add(rim, dot);
        }
      }
    }

    if (this._hoveredSq) {
      addSqFill(this._hoveredSq, 0xfff0a6, 0.48, 0.00125);
      addSqBorder(this._hoveredSq, 0xffffff, 0.96, 0.0042, 0.0017);
    }

    this._clearGroup(this.arrowsGroup);
    const arrowHex = { g: 0x3eb828, o: 0xf78c10, r: 0xe63529, b: 0x2684e6, y: 0xf2be16 };
    for (const a of (o._arrows || [])) {
      const col = arrowHex[a.color || 'g'] || 0x3eb828;
      const mat = uiMat(col, a.opacity ?? 0.94);
      const shMat = uiMat(0x140b05, 0.34);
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
      for (const sq of hitSquares) {
        if (legalTos.has(sq)) return sq;
      }
      if (planeSq && legalTos.has(planeSq)) return planeSq;
      if (hitSquares[0] === o._selected || planeSq === o._selected) return o._selected;
      for (const sq of hitSquares) {
        if (isMovableFriendly(sq)) return sq;
      }
      if (isMovableFriendly(planeSq)) return planeSq;
      return planeSq || hitSquares[0] || null;
    }

    for (const sq of hitSquares) {
      if (isMovableFriendly(sq)) return sq;
    }
    if (isMovableFriendly(planeSq)) return planeSq;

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
    this.renderer.domElement.removeEventListener('webglcontextlost', this._onContextLost);
    delete this.canvas._board3d;
    for (const info of this._pieceMap.values()) this._removePieceObj(info);
    this._pieceMap.clear();
    this._clearGroup(this.marksGroup);
    this._clearGroup(this.dotsGroup);
    this._clearGroup(this.arrowsGroup);
    releaseRendererSlot(this._slot);
    this._slot = null;
    this.root.remove();
  }
}
