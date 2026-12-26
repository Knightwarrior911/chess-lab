// /js/board3d.js — Museum-grade real-time 3D Staunton wooden chess board & pieces.
// Powered by self-hosted Three.js + Bob-authored staunton.glb + procedural PBR wood textures.
// Lazy-loaded ONLY when 3D board theme is active; zero idle GPU usage (renders strictly on demand).

import { h, pieceUrl, CLASSIFICATIONS } from '/js/ui.js';
import { sound, soundForMove } from '/js/sound.js';

const SQ = 0.055;           // FIDE tournament 55 mm square
const BOARD_SPAN = SQ * 8;  // 0.440 m playing field
const HALF_BOARD = BOARD_SPAN / 2;
const FRAME_W = 0.036;      // thick chamfered walnut cabinet border
const FRAME_OUT = BOARD_SPAN + FRAME_W * 2; // 0.512 m total outer width
const BOARD_THICK = 0.028;

const PROMO_ORDER = ['q', 'n', 'r', 'b'];

// Singletons cached across screen navigations so opening a new game is instantaneous.
let _threePromise = null;
let _glbPromise = null;
let _texCache = null;

const CAMERA_PRESETS = {
  low:    { polar: 0.96, distMul: 0.92, fov: 34, lookZ: 0.018 },
  seated: { polar: 0.76, distMul: 0.93, fov: 35, lookZ: 0.012 },
  top:    { polar: 0.32, distMul: 0.92, fov: 33, lookZ: 0.0 },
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

export function ensureThree() {
  if (_threePromise) return _threePromise;
  _threePromise = (async () => {
    if (!window.THREE) await loadScript('/js/vendor/three.min.js');
    if (!window.THREE?.GLTFLoader) await loadScript('/js/vendor/GLTFLoader.js');
    return window.THREE;
  })();
  _threePromise.catch(() => { _threePromise = null; });
  return _threePromise;
}

export function ensureStauntonTemplates(THREE) {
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
        obj.geometry.computeVertexNormals();
        // Generate organic lathe-grain cylindrical UVs for wood parts (Bob GLB omits UVs).
        if (part === 'wood' && !obj.geometry.attributes.uv) {
          const pos = obj.geometry.attributes.position;
          const uvs = new Float32Array(pos.count * 2);
          for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
            const theta = Math.atan2(x, z) / (Math.PI * 2) + 0.5;
            // Subtle oblique grain cut through the turned billet so rings wrap organically!
            const u = theta * 1.4 + x * 6.5;
            const v = y * 9.5 + z * 5.0;
            uvs[i * 2] = u;
            uvs[i * 2 + 1] = v;
          }
          obj.geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
        }
        if (!templates[type]) templates[type] = {};
        templates[type][part] = obj.geometry;
      });
      resolve(templates);
    }, undefined, reject);
  });
  _glbPromise.catch(() => { _glbPromise = null; });
  return _glbPromise;
}

// ------------------------------------------------ procedural PBR wood -----

function seededRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Generates seamless cathedral hardwood diffuse + bump + roughness maps on canvas. */
function makeWoodTextures(THREE, {
  baseRgb, darkRgb, highlightRgb, streakCount = 42, poreAlpha = 0.08,
  roughBase = 92, roughVar = 26, seed = 42, repeat = 1, vertical = false,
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

  // Base fill
  dctx.fillStyle = `rgb(${baseRgb[0]},${baseRgb[1]},${baseRgb[2]})`;
  dctx.fillRect(0, 0, size, size);
  bctx.fillStyle = 'rgb(128,128,128)';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = `rgb(${roughBase},${roughBase},${roughBase})`;
  rctx.fillRect(0, 0, size, size);

  // Soft broad tonal bands (heartwood / sapwood warmth)
  for (let i = 0; i < 14; i++) {
    const pos = rand() * size;
    const width = 22 + rand() * 72;
    const grad = vertical
      ? dctx.createLinearGradient(pos - width, 0, pos + width, 0)
      : dctx.createLinearGradient(0, pos - width, 0, pos + width);
    const col = i % 2 === 0 ? darkRgb : highlightRgb;
    const alpha = 0.07 + rand() * 0.14;
    grad.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},0)`);
    grad.addColorStop(0.5, `rgba(${col[0]},${col[1]},${col[2]},${alpha})`);
    grad.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`);
    dctx.fillStyle = grad;
    dctx.fillRect(0, 0, size, size);
  }

  // Organic wavy cathedral grain streaks
  for (let i = 0; i < streakCount; i++) {
    const y0 = (i / streakCount) * size + (rand() - 0.5) * 9;
    const amp = 3 + rand() * 14;
    const freq = (1 + Math.floor(rand() * 3)) * Math.PI * 2 / size;
    const phase = rand() * Math.PI * 2;
    const dark = rand() > 0.25;
    const col = dark ? darkRgb : highlightRgb;
    const lw = 0.9 + rand() * 3.2;
    const al = (dark ? 0.14 : 0.09) + rand() * 0.20;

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

    const bv = dark ? Math.max(40, 118 - Math.round(al * 95)) : 145;
    bctx.strokeStyle = `rgba(${bv},${bv},${bv},0.55)`;
    bctx.lineWidth = Math.max(0.8, lw * 0.85);
    bctx.stroke();

    const rv = dark
      ? Math.min(235, roughBase + Math.round(roughVar * (0.4 + rand() * 0.9)))
      : Math.max(40, roughBase - Math.round(roughVar * 0.45));
    rctx.strokeStyle = `rgba(${rv},${rv},${rv},0.55)`;
    rctx.lineWidth = Math.max(1.0, lw);
    rctx.stroke();
  }

  // Fine natural wood pore micro-fibers (gives crisp close-up satin realism)
  for (let i = 0; i < 620; i++) {
    const px = rand() * size;
    const py = rand() * size;
    const len = 8 + rand() * 28;
    const alpha = poreAlpha * (0.4 + rand() * 0.9);
    dctx.strokeStyle = `rgba(${darkRgb[0]},${darkRgb[1]},${darkRgb[2]},${alpha.toFixed(3)})`;
    dctx.lineWidth = 0.7;
    dctx.beginPath();
    dctx.moveTo(px, py);
    dctx.lineTo(vertical ? px : px + len, vertical ? py + len : py);
    dctx.stroke();

    bctx.strokeStyle = 'rgba(70,70,70,0.35)';
    bctx.lineWidth = 0.7;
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
  g.addColorStop(0, 'rgba(18, 10, 4, 0.58)');
  g.addColorStop(0.55, 'rgba(18, 10, 4, 0.34)');
  g.addColorStop(0.82, 'rgba(18, 10, 4, 0.10)');
  g.addColorStop(1, 'rgba(18, 10, 4, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 2;
  return tex;
}

/** Crisp engraved coordinate border canvas for a wooden tournament frame. */
function makeCoordTexture(THREE, orientation = 'white') {
  const w = 1024, h = 1024;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  // Map outer frame span (FRAME_OUT = 0.512) -> 1024 px
  const pxPerM = w / FRAME_OUT;
  const playPx = BOARD_SPAN * pxPerM;
  const margin = (w - playPx) / 2;
  const sqPx = playPx / 8;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${Math.round(margin * 0.37)}px -apple-system, BlinkMacSystemFont, "SF Pro Text", Georgia, serif`;

  const files = orientation === 'white'
    ? ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    : ['h', 'g', 'f', 'e', 'd', 'c', 'b', 'a'];
  const ranks = orientation === 'white'
    ? ['8', '7', '6', '5', '4', '3', '2', '1']
    : ['1', '2', '3', '4', '5', '6', '7', '8'];

  const drawLabel = (ch, x, y) => {
    // Subtle dark recessed shadow + warm satin brass/maple ink
    ctx.fillStyle = 'rgba(18, 9, 4, 0.55)';
    ctx.fillText(ch, x + 0.8, y + 1.1);
    ctx.fillStyle = 'rgba(229, 200, 144, 0.90)';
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

/** Builds a warm procedural studio room environment (window key + warm ceiling + wood bounce). */
function buildStudioEnv(THREE, renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x281e17);

  // Warm soft ceiling panel
  const ceil = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 14),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.35, 1.24, 1.08), side: THREE.DoubleSide }),
  );
  ceil.position.set(0, 6, 0);
  ceil.rotation.x = Math.PI / 2;
  envScene.add(ceil);

  // Large bright northlight window on the left-front (gives iconic satin French-polish streaks!)
  const win = new THREE.Mesh(
    new THREE.PlaneGeometry(9, 7),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(3.6, 3.25, 2.75), side: THREE.DoubleSide }),
  );
  win.position.set(-7.5, 3.6, 3.8);
  win.lookAt(0, 0, 0);
  envScene.add(win);

  // Subtle cool-neutral fill card on right side so rosewood curves never go dead black
  const fill = new THREE.Mesh(
    new THREE.PlaneGeometry(8, 6),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.05, 1.12, 1.22), side: THREE.DoubleSide }),
  );
  fill.position.set(7.5, 2.8, -2.5);
  fill.lookAt(0, 0, 0);
  envScene.add(fill);

  // Warm mahogany floor bounce
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(18, 18),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.32, 0.21, 0.13), side: THREE.DoubleSide }),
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
  const lightSq = makeWoodTextures(THREE, {
    baseRgb: [232, 203, 156], darkRgb: [184, 144, 92], highlightRgb: [248, 231, 198],
    streakCount: 44, poreAlpha: 0.065, roughBase: 84, roughVar: 24, seed: 101,
  });
  const darkSq = makeWoodTextures(THREE, {
    baseRgb: [104, 60, 35], darkRgb: [52, 26, 13], highlightRgb: [148, 88, 52],
    streakCount: 52, poreAlpha: 0.11, roughBase: 78, roughVar: 28, seed: 202,
  });
  const frameWood = makeWoodTextures(THREE, {
    baseRgb: [64, 35, 20], darkRgb: [30, 15, 8], highlightRgb: [102, 58, 34],
    streakCount: 56, poreAlpha: 0.11, roughBase: 86, roughVar: 28, seed: 303, repeat: 1.6,
  });
  const boxwood = makeWoodTextures(THREE, {
    baseRgb: [229, 198, 146], darkRgb: [176, 134, 80], highlightRgb: [247, 229, 194],
    streakCount: 56, poreAlpha: 0.055, roughBase: 70, roughVar: 24, seed: 404, vertical: true,
  });
  const rosewood = makeWoodTextures(THREE, {
    baseRgb: [64, 31, 19], darkRgb: [24, 10, 6], highlightRgb: [122, 60, 33],
    streakCount: 58, poreAlpha: 0.085, roughBase: 58, roughVar: 24, seed: 505, vertical: true,
  });
  const tableWood = makeWoodTextures(THREE, {
    baseRgb: [66, 45, 31], darkRgb: [40, 26, 17], highlightRgb: [92, 65, 46],
    streakCount: 44, poreAlpha: 0.10, roughBase: 144, roughVar: 30, seed: 606, repeat: 2.2,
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
    this.owner = ownerBoard; // logical owner Board (holds chess.js game state)
    this.host = hostEl;
    this.THREE = THREE;
    this.templates = templates;
    this.angle = CAMERA_PRESETS[angle] ? angle : 'seated';
    this._yaw = 0; // gentle subtle user orbit around board center (radians)
    this._pitchOff = 0;

    this._pieceMap = new Map(); // square -> { group, code, ao, shadowBase }
    this._animations = [];
    this._raf = 0;
    this._disposed = false;
    this._lastDrag = null; // { from, group, x, z, y, px, pz }
    this._hoveredSq = null;
    this._coordMesh = null;
    this._coordTexWhite = null;
    this._coordTexBlack = null;
    this._promoOverlay = null;
    this._badgeEl = null;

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
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isSmall ? 2.0 : 2.0));
    this.renderer.setSize(w, hPx, false);
    this.renderer.outputEncoding = THREE.sRGBEncoding;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.16;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x211610);
    this.scene.fog = new THREE.FogExp2(0x211610, 0.14);
    this.scene.environment = buildStudioEnv(THREE, this.renderer);

    this.camera = new THREE.PerspectiveCamera(35, w / Math.max(1, hPx), 0.05, 6);

    // Warm northlight window key light (left-front-above) — casts rich architectural shadows across the wood.
    this.keyLight = new THREE.DirectionalLight(0xfff0d6, 1.72);
    this.keyLight.position.set(-0.74, 0.78, 0.42);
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

    // Balanced cool-warm studio ambient fill (keeps shadow depth crisp without crushing rosewood detail)
    this.hemi = new THREE.HemisphereLight(0xf6efe4, 0x3b2416, 0.40);
    this.scene.add(this.hemi);

    // Warm back-right rim light so dark rosewood collars, crowns, and knight ears gleam sharply
    this.rim = new THREE.DirectionalLight(0xffdfb4, 0.78);
    this.rim.position.set(0.64, 0.52, -0.68);
    this.scene.add(this.rim);

    // Layer groups
    this.boardGroup = new THREE.Group();
    this.marksGroup = new THREE.Group();
    this.dotsGroup = new THREE.Group();
    this.arrowsGroup = new THREE.Group();
    this.piecesGroup = new THREE.Group();
    this.scene.add(this.boardGroup, this.marksGroup, this.dotsGroup, this.arrowsGroup, this.piecesGroup);

    this.raycaster = new THREE.Raycaster();
    this.boardPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  }

  _buildMaterials() {
    const THREE = this.THREE;
    const tex = getSharedAssets(THREE);

    this.matWhiteWood = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: tex.boxwood.map,
      bumpMap: tex.boxwood.bumpMap,
      bumpScale: 0.00045,
      roughnessMap: tex.boxwood.roughnessMap,
      roughness: 0.92, // multiplied by roughnessMap (~0.22–0.38 effective!)
      metalness: 0.02,
      clearcoat: 0.44,
      clearcoatRoughness: 0.22,
      envMapIntensity: 0.92,
    });

    this.matBlackWood = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: tex.rosewood.map,
      bumpMap: tex.rosewood.bumpMap,
      bumpScale: 0.00055,
      roughnessMap: tex.rosewood.roughnessMap,
      roughness: 0.88, // multiplied by roughnessMap (~0.18–0.34 effective!)
      metalness: 0.04,
      clearcoat: 0.56,
      clearcoatRoughness: 0.17,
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

    // Rich walnut tabletop beneath the chessboard
    const tableGeo = new THREE.PlaneGeometry(3.2, 3.2);
    const tableMat = new THREE.MeshStandardMaterial({
      map: tex.tableWood.map,
      bumpMap: tex.tableWood.bumpMap,
      bumpScale: 0.001,
      roughnessMap: tex.tableWood.roughnessMap,
      roughness: 0.95,
      metalness: 0.02,
      envMapIntensity: 0.55,
    });
    const table = new THREE.Mesh(tableGeo, tableMat);
    table.rotation.x = -Math.PI / 2;
    table.position.y = -BOARD_THICK - 0.0005;
    table.receiveShadow = true;
    this.boardGroup.add(table);

    // Solid thick beveled walnut cabinet base
    const baseGeo = new THREE.BoxGeometry(FRAME_OUT, BOARD_THICK, FRAME_OUT);
    const frameMat = new THREE.MeshPhysicalMaterial({
      map: tex.frameWood.map,
      bumpMap: tex.frameWood.bumpMap,
      bumpScale: 0.0009,
      roughnessMap: tex.frameWood.roughnessMap,
      roughness: 0.92,
      metalness: 0.04,
      clearcoat: 0.36,
      clearcoatRoughness: 0.28,
      envMapIntensity: 0.85,
    });
    const base = new THREE.Mesh(baseGeo, frameMat);
    base.position.y = -BOARD_THICK / 2 - 0.0002;
    base.receiveShadow = true;
    base.castShadow = true;
    this.boardGroup.add(base);

    // Thin satin brass inlay pin-stripe framing the 64 squares
    const stripeMat = new THREE.MeshStandardMaterial({
      color: 0xc9a86a,
      metalness: 0.78,
      roughness: 0.28,
      envMapIntensity: 1.0,
    });
    const stripeW = 0.0028;
    const stripeSpan = BOARD_SPAN + stripeW * 2;
    const mkBar = (w, d, x, z) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.0014, d), stripeMat);
      m.position.set(x, -0.0001, z);
      m.receiveShadow = true;
      this.boardGroup.add(m);
    };
    mkBar(stripeSpan, stripeW, 0, -(BOARD_SPAN + stripeW) / 2);
    mkBar(stripeSpan, stripeW, 0, (BOARD_SPAN + stripeW) / 2);
    mkBar(stripeW, BOARD_SPAN, -(BOARD_SPAN + stripeW) / 2, 0);
    mkBar(stripeW, BOARD_SPAN, (BOARD_SPAN + stripeW) / 2, 0);

    // 64 individually textured wooden squares (subtle per-square UV offset + rotation so grain NEVER tiles!)
    const sqGeo = new THREE.PlaneGeometry(SQ, SQ);
    const lightMat = new THREE.MeshPhysicalMaterial({
      map: tex.lightSq.map,
      bumpMap: tex.lightSq.bumpMap,
      bumpScale: 0.00045,
      roughnessMap: tex.lightSq.roughnessMap,
      roughness: 0.94,
      metalness: 0.02,
      clearcoat: 0.34,
      clearcoatRoughness: 0.26,
      envMapIntensity: 0.85,
    });
    const darkMat = new THREE.MeshPhysicalMaterial({
      map: tex.darkSq.map,
      bumpMap: tex.darkSq.bumpMap,
      bumpScale: 0.00055,
      roughnessMap: tex.darkSq.roughnessMap,
      roughness: 0.90,
      metalness: 0.03,
      clearcoat: 0.42,
      clearcoatRoughness: 0.22,
      envMapIntensity: 0.92,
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

    // Soft brass-engraved coordinates overlay on top of the walnut frame border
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
    this._yaw = 0;
    this._pitchOff = 0;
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

    // Compute tight exact distance so the whole walnut board frame fills the viewport width cleanly!
    const vFovRad = (this.camera.fov * Math.PI) / 180;
    const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * aspect);
    const fitHalfW = (FRAME_OUT * 0.54) / Math.max(0.18, Math.sin(hFovRad / 2));
    const polar = Math.max(0.20, Math.min(1.16, preset.polar + this._pitchOff));
    const fitHalfH = ((FRAME_OUT * 0.54 * Math.cos(polar) + 0.09) / Math.max(0.18, Math.sin(vFovRad / 2)));
    const dist = Math.max(fitHalfW, fitHalfH) * preset.distMul;

    const x = Math.sin(this._yaw) * Math.sin(polar) * dist;
    const y = Math.cos(polar) * dist;
    const z = Math.cos(this._yaw) * Math.sin(polar) * dist;

    this.camera.position.set(x, y, z + preset.lookZ);
    this.camera.lookAt(0, preset.lookZ, -0.008);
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

  // ------------------------------------------------------------- pieces ---

  _createPieceGroup(code, square = null) {
    const THREE = this.THREE;
    const color = code[0];
    const type = code[1];
    const tpl = this.templates[type] || this.templates.P;

    const group = new THREE.Group();
    group.userData = { code, type, color };

    const woodMesh = new THREE.Mesh(
      tpl.wood,
      color === 'w' ? this.matWhiteWood : this.matBlackWood,
    );
    woodMesh.castShadow = true;
    woodMesh.receiveShadow = true;
    group.add(woodMesh);

    if (tpl.felt) {
      const feltMesh = new THREE.Mesh(tpl.felt, this.matFelt);
      feltMesh.castShadow = false;
      feltMesh.receiveShadow = true;
      group.add(feltMesh);
    }

    // Classic grandmaster 3/4 Knight angle (shows iconic horse head, snout, mane & ears clearly!)
    if (type === 'N') {
      const orient = this.owner.orientation;
      const facesUp = (color === 'w' && orient === 'white') || (color === 'b' && orient === 'black');
      const file = square ? (square.charCodeAt(0) - 97) : 1;
      const onLeftSide = orient === 'white' ? file < 4 : file >= 4;
      const turnInward = onLeftSide ? -0.58 : 0.58; // ~33 deg heroic 3/4 profile toward board center
      group.rotation.y = (facesUp ? 0 : Math.PI) + (facesUp ? turnInward : -turnInward);
    }
    // Slight angled Bishop mitre cleft so the signature diagonal cut catches studio light!
    if (type === 'B') {
      group.rotation.y = color === 'w' ? -0.85 : 2.3;
    }

    // Grounded soft contact AO disc (tracks piece XZ and gently expands when lifted)
    const aoMat = new THREE.MeshBasicMaterial({
      map: this.aoTex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const ao = new THREE.Mesh(this.aoGeo, aoMat);
    ao.rotation.x = -Math.PI / 2;
    ao.position.y = 0.00055;
    const aoScale = type === 'K' ? 0.92 : type === 'Q' ? 0.86 : type === 'P' ? 0.68 : 0.78;
    ao.scale.set(aoScale, aoScale, 1);

    this.piecesGroup.add(group);
    this.piecesGroup.add(ao);
    return { group, ao, aoScale, code };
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
    info.ao.material.opacity = Math.max(0.18, 0.72 - lift * 6.2);
  }

  _settleAll() {
    for (const anim of this._animations) {
      if (anim.onFinish) anim.onFinish(true);
    }
    this._animations = [];
    for (const [sq, info] of this._pieceMap) {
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
      if (newMap.get(sq) === info.code) nextMap.set(sq, info);
    }
    for (const s of slides) {
      nextMap.set(s.to, s.info);
    }
    for (const a of added) {
      const info = this._createPieceGroup(a.code, a.sq);
      const { x, z } = squareWorldXZ(a.sq, this.owner.orientation);
      this._placePieceObj(info, x, z, 0.025);
      info.group.scale.setScalar(0.65);
      nextMap.set(a.sq, info);
      this._addAnim(220, (t) => {
        const e = easeOutCubic(t);
        this._placePieceObj(info, x, z, 0.025 * (1 - e));
        info.group.scale.setScalar(0.65 + 0.35 * e);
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

    // Animate sliding / hopping pieces with tactile weight & micro-settle!
    slides.forEach((s, idx) => {
      const isJustDropped = drag && drag.info === s.info && drag.to === s.to;
      const from = isJustDropped ? { x: drag.x, z: drag.z } : squareWorldXZ(s.from, this.owner.orientation);
      const to = squareWorldXZ(s.to, this.owner.orientation);
      const dist = squareDist(s.from, s.to);
      const knight = s.code[1] === 'N';
      const hopCastle = isCastle && s.code[1] === 'R';

      const dur = isJustDropped
        ? 95
        : Math.max(190, Math.min(360, 145 + dist * 34)) + (hopCastle ? 45 : 0);
      const delay = hopCastle ? 85 : 0;

      // Subtle felt-on-lacquer whisper timed to the actual slide!
      if (!isJustDropped && !knight && !hopCastle && dist >= 1.0 && idx === 0) {
        sound.slide(dur * 0.9, dist);
      }

      const peakH = isJustDropped
        ? Math.max(0.008, drag.y || 0.02)
        : (knight ? 0.056 : hopCastle ? 0.044 : Math.min(0.0065, 0.0018 + dist * 0.0008));

      const baseYaw = s.info.group.rotation.y;
      const dx = to.x - from.x;
      const dz = to.z - from.z;

      this._addAnim(dur, (t) => {
        const e = isJustDropped ? easeOutCubic(t) : easeInOutQuad(t);
        const x = from.x + dx * e;
        const z = from.z + dz * e;
        // Parabolic lift for knight/castle; subtle micro-glide hover for sliding pieces
        const y = isJustDropped
          ? peakH * (1 - easeOutQuart(t))
          : (Math.sin(t * Math.PI) * peakH);

        this._placePieceObj(s.info, x, z, y);

        // Subtle forward pitch tilt conveying real mass/inertia
        if (!isJustDropped && (knight || hopCastle || dist >= 2)) {
          const tiltAmt = (knight || hopCastle ? 0.14 : 0.045) * Math.sin(t * Math.PI * 1.1);
          s.info.group.rotation.z = -Math.sign(dx || 1) * Math.min(1, Math.abs(dx) / (SQ * 2)) * tiltAmt;
          s.info.group.rotation.x = Math.sign(dz || 0) * Math.min(1, Math.abs(dz) / (SQ * 2)) * tiltAmt;
        }
        // Damped micro-settle scale kiss right on landing
        if (t > 0.88) {
          const lt = (t - 0.88) / 0.12;
          const squish = 1 - Math.sin(lt * Math.PI) * 0.022;
          s.info.group.scale.set(1 + (1 - squish) * 0.6, squish, 1 + (1 - squish) * 0.6);
        }
      }, () => {
        this._placePieceObj(s.info, to.x, to.z, 0);
        s.info.group.rotation.set(0, baseYaw, 0);
        s.info.group.scale.setScalar(1);
        if (s.promoteTo) {
          const promoted = this._createPieceGroup(s.promoteTo);
          this._placePieceObj(promoted, to.x, to.z, 0.012);
          this._removePieceObj(s.info);
          this._pieceMap.set(s.to, promoted);
          this._addAnim(220, (pt) => {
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

    // Captured pieces sweep gracefully outward off the board with a slight tumble
    for (const r of removed) {
      const start = squareWorldXZ(r.sq, this.owner.orientation);
      const outSide = r.code[0] === 'w' ? -1 : 1;
      const targetX = start.x + (start.x >= 0 ? 0.16 : -0.16);
      const targetZ = start.z + outSide * 0.08;
      const startScale = 1;
      const info = r.info;
      this._addAnim(isCapture ? 290 : 180, (t) => {
        const e = easeOutCubic(t);
        const y = Math.sin(t * Math.PI) * 0.045;
        this._placePieceObj(info, start.x + (targetX - start.x) * e, start.z + (targetZ - start.z) * e, y);
        info.group.rotation.z = (start.x >= 0 ? -1 : 1) * e * 0.55;
        const sc = Math.max(0.01, startScale * (1 - Math.pow(t, 1.8)));
        info.group.scale.setScalar(sc);
        info.ao.material.opacity = Math.max(0, 0.45 * (1 - t));
      }, () => {
        this._removePieceObj(info);
      }, isCapture ? 55 : 0);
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

    // 1) Square highlights (last move, marks, selected, check)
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

    if (o._lastMove) {
      for (const sq of o._lastMove) {
        addSqFill(sq, isLightSquare(sq) ? 0xf1d45f : 0xc5a833, 0.42);
      }
    }
    const markColors = { g: 0x6ba638, o: 0xee9522, r: 0xd9443c, b: 0x3b93df, y: 0xe6b830, sel: 0xf6de58 };
    for (const mk of (o._marks || [])) {
      addSqFill(mk.square, markColors[mk.color] || 0xf6de58, 0.45, 0.00072);
    }
    if (o._selected) addSqFill(o._selected, 0xf6de58, 0.50, 0.00075);
    if (o._checkSquare) {
      const { x, z } = squareWorldXZ(o._checkSquare, orient);
      const c = document.createElement('canvas');
      c.width = c.height = 128;
      const ctx = c.getContext('2d');
      const g = ctx.createRadialGradient(64, 64, 10, 64, 64, 62);
      g.addColorStop(0, 'rgba(235, 58, 46, 0.92)');
      g.addColorStop(0.5, 'rgba(220, 48, 38, 0.55)');
      g.addColorStop(1, 'rgba(220, 48, 38, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 128, 128);
      const tex = new THREE.CanvasTexture(c);
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(SQ * 1.18, SQ * 1.18),
        new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }),
      );
      m.rotation.x = -Math.PI / 2;
      m.position.set(x, 0.0008, z);
      this.marksGroup.add(m);
    }

    // 2) Legal move dots / capture rings
    this._clearGroup(this.dotsGroup);
    if (o._selected && o.showLegal) {
      const seen = new Set();
      for (const mv of (o._legalMoves || [])) {
        if (seen.has(mv.to)) continue;
        seen.add(mv.to);
        const isCap = !!mv.captured || (mv.flags && mv.flags.includes('e'));
        const { x, z } = squareWorldXZ(mv.to, orient);
        const geo = isCap
          ? new THREE.RingGeometry(SQ * 0.36, SQ * 0.45, 32)
          : new THREE.CircleGeometry(SQ * 0.145, 24);
        const m = new THREE.Mesh(
          geo,
          new THREE.MeshBasicMaterial({ color: isCap ? 0x20150d : 0x1a120c, transparent: true, opacity: isCap ? 0.36 : 0.34, depthWrite: false }),
        );
        m.rotation.x = -Math.PI / 2;
        m.position.set(x, 0.0009, z);
        this.dotsGroup.add(m);
      }
    }

    // 3) 3D Hover square highlight while dragging
    if (this._hoveredSq) {
      addSqFill(this._hoveredSq, 0xfff3d1, 0.28, 0.00095);
    }

    // 4) Raised sleek 3D arrows (Coach / Engine / Analysis)
    this._clearGroup(this.arrowsGroup);
    const arrowHex = { g: 0x72b832, o: 0xf59718, r: 0xe6453e, b: 0x3596e8, y: 0xebc028 };
    for (const a of (o._arrows || [])) {
      const col = arrowHex[a.color || 'g'] || 0x72b832;
      const mat = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: a.opacity ?? 0.90, depthWrite: false });
      const p1 = squareWorldXZ(a.from, orient);
      const p2 = squareWorldXZ(a.to, orient);
      const pts = isKnightMove(a.from, a.to)
        ? [p1, Math.abs(p2.x - p1.x) > Math.abs(p2.z - p1.z) ? { x: p2.x, z: p1.z } : { x: p1.x, z: p2.z }, p2]
        : [p1, p2];
      const y = 0.0046;
      const last = pts[pts.length - 1];
      const prev = pts[pts.length - 2];
      const dx = last.x - prev.x, dz = last.z - prev.z;
      const len = Math.hypot(dx, dz) || 1;
      const ux = dx / len, uz = dz / len;
      const headLen = SQ * 0.40;
      const headW = SQ * 0.36;
      const shaftW = SQ * 0.16;

      for (let i = 0; i < pts.length - 1; i++) {
        const a0 = pts[i];
        const b0 = i === pts.length - 2 ? { x: last.x - ux * headLen * 0.85, z: last.z - uz * headLen * 0.85 } : pts[i + 1];
        const sdx = b0.x - a0.x, sdz = b0.z - a0.z;
        const slen = Math.hypot(sdx, sdz);
        if (slen < 0.001) continue;
        const bar = new THREE.Mesh(new THREE.BoxGeometry(shaftW, 0.0018, slen), mat);
        bar.position.set((a0.x + b0.x) / 2, y, (a0.z + b0.z) / 2);
        bar.rotation.y = Math.atan2(sdx, sdz);
        this.arrowsGroup.add(bar);
      }
      // Arrowhead triangle
      const shape = new THREE.Shape();
      shape.moveTo(0, headLen * 0.52);
      shape.lineTo(-headW / 2, -headLen * 0.48);
      shape.lineTo(headW / 2, -headLen * 0.48);
      shape.closePath();
      const headGeo = new THREE.ShapeGeometry(shape);
      const head = new THREE.Mesh(headGeo, mat);
      head.rotation.x = -Math.PI / 2;
      head.rotation.z = -Math.atan2(ux, -uz);
      head.position.set(last.x - ux * headLen * 0.42, y + 0.0005, last.z - uz * headLen * 0.42);
      this.arrowsGroup.add(head);
    }

    // 5) Move classification badge projected cleanly onto 2D overlay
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
    const { x, z } = squareWorldXZ(square, this.owner.orientation);
    const ring = new this.THREE.Mesh(
      new this.THREE.RingGeometry(SQ * 0.30, SQ * 0.46, 32),
      new this.THREE.MeshBasicMaterial({ color: 0xffe05a, transparent: true, opacity: 0.9, depthWrite: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(x, 0.0025, z);
    this.dotsGroup.add(ring);
    this._addAnim(720, (t) => {
      const s = 0.75 + t * 0.72;
      ring.scale.set(s, s, 1);
      ring.material.opacity = 0.9 * (1 - t);
    }, () => {
      this.dotsGroup.remove(ring);
      ring.geometry.dispose();
      ring.material.dispose();
    });
  }

  // ------------------------------------------------------------- pointer ---

  _hitBoard(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera({ x: ndcX, y: ndcY }, this.camera);
    const hit = new this.THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.boardPlane, hit)) return null;
    return { x: hit.x, z: hit.z, square: worldXZToSquare(hit.x, hit.z, this.owner.orientation) };
  }

  _onPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (this.owner._busy || this.owner._promoPending) return;
    const hit = this._hitBoard(e.clientX, e.clientY);
    if (!hit || !hit.square) return;

    const sq = hit.square;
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
    let dragging = false;
    let curX = origin.x;
    let curZ = origin.z;
    let lastX = origin.x;
    let lastZ = origin.z;
    const baseYaw = info.group.rotation.y;

    const onMove = (ev) => {
      if (ev.pointerId !== pointerId) return;
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
        dragging = true;
        sound.pickup(info.code);
      }
      const h = this._hitBoard(ev.clientX, ev.clientY);
      if (!h) return;
      const vx = Math.max(-0.04, Math.min(0.04, h.x - lastX));
      const vz = Math.max(-0.04, Math.min(0.04, h.z - lastZ));
      lastX = curX;
      lastZ = curZ;
      curX = Math.max(-HALF_BOARD * 1.12, Math.min(HALF_BOARD * 1.12, h.x));
      curZ = Math.max(-HALF_BOARD * 1.12, Math.min(HALF_BOARD * 1.12, h.z));

      this._placePieceObj(info, curX, curZ, 0.026);
      // Tactile weighted inertia tilt while sliding through the air!
      info.group.rotation.z = -vx * 5.2;
      info.group.rotation.x = vz * 5.2;
      this._hoveredSq = h.square;
      this.syncAnnotations();
      this.renderOnce();
    };

    const onUp = (ev) => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      this._hoveredSq = null;
      if (!dragging) return;

      const h = this._hitBoard(ev.clientX, ev.clientY);
      const dropSq = h?.square;
      info.group.rotation.set(0, baseYaw, 0);

      if (dropSq && dropSq !== square && this.owner._legalMoves.some((m) => m.to === dropSq)) {
        this._lastDrag = { info, to: dropSq, x: curX, z: curZ, y: 0.026 };
        this._submitMove(square, dropSq);
      } else {
        // Gentle weighted return back onto its square
        const sx = curX, sz = curZ;
        this._addAnim(150, (t) => {
          const e = easeOutCubic(t);
          this._placePieceObj(info, sx + (origin.x - sx) * e, sz + (origin.z - sz) * e, 0.026 * (1 - e));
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
    scrim.addEventListener('click', () => { cleanup(); onChoose(null); });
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
