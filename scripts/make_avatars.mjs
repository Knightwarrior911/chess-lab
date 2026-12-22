#!/usr/bin/env node
// Generates polished, studio-shaded editorial vector portrait SVG avatars for every bot
// in public/data/bots.json plus Coach Elias. Deterministic per-id (same id -> same portrait).
// Usage: node scripts/make_avatars.mjs
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BOTS_PATH = join(ROOT, 'public', 'data', 'bots.json');
const OUT_DIR = join(ROOT, 'public', 'img', 'bots');
const COACH_OUT = join(ROOT, 'public', 'img', 'coach.svg');

if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true });

// ---- deterministic RNG (mulberry32 seeded by FNV-1a) ----
function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
function mulberry32(seed) {
  let a = seed;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function shade(hex, pct) {
  const [r, g, b] = hexToRgb(hex);
  const f = (c) => Math.max(0, Math.min(255, Math.round(c + (pct > 0 ? (255 - c) * pct : c * pct))));
  return '#' + [f(r), f(g), f(b)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

// ---- curated studio palettes ----
const BG_STD = [
  ['#394b7a', '#1d253d'], ['#78384a', '#3b1a25'], ['#2e6463', '#163333'],
  ['#7a542d', '#3b2612'], ['#4d3d78', '#261d3d'], ['#2c597a', '#152c3d'],
  ['#754233', '#381e17'], ['#33634b', '#183326'], ['#6e3758', '#331829'],
  ['#575f31', '#2a2e16'], ['#344e73', '#192638'], ['#6b3e2e', '#331c15'],
];
const BG_LEGEND = [
  ['#3a3022', '#17130d'], ['#2a324a', '#121624'], ['#472830', '#1d0f14'],
  ['#243d39', '#0f1c1a'], ['#382b47', '#171120'], ['#423426', '#1c150f'],
];
const BG_ENGINE = [
  ['#1d2633', '#0b0f16'], ['#1b232e', '#0a0e14'], ['#212030', '#0c0c15'], ['#162629', '#091113'],
];

const SKINS = [
  { base: '#fad4b4', shadow: '#e4ae88', cheek: '#e88b7d' },
  { base: '#f0be92', shadow: '#d49a6a', cheek: '#df7d6e' },
  { base: '#dda272', shadow: '#bc7f50', cheek: '#cc6e5c' },
  { base: '#bf8052', shadow: '#9c6036', cheek: '#b35c4b' },
  { base: '#8f5934', shadow: '#6e3f20', cheek: '#944838' },
  { base: '#663c24', shadow: '#4a2815', cheek: '#783b2b' },
];

const HAIRS = [
  '#1c1816', '#2f231b', '#4b3424', '#6d472c', '#916236',
  '#b5884a', '#5a5b60', '#96989e', '#7a2b22', '#26252b',
];

const OUTFITS = [
  '#2f3b4c', '#3d4f3f', '#52343d', '#3e3552', '#4c3e2e',
  '#2d4952', '#45484d', '#5c3c2e', '#324034', '#2e3345',
];

function drawHairBack(kind, color, hi) {
  switch (kind) {
    case 'long':
      return `<path d="M27 56 C24 82 26 106 34 118 L94 118 C102 106 104 82 101 56 C99 27 86 16 64 16 C42 16 29 27 27 56 Z" fill="${color}"/>` +
        `<path d="M35 44 C33 68 34 94 39 112" stroke="${hi}" stroke-width="2.5" stroke-linecap="round" fill="none" opacity="0.22"/>`;
    case 'bob':
      return `<path d="M28 54 C26 74 30 88 38 92 L90 92 C98 88 102 74 100 54 C98 28 85 17 64 17 C43 17 30 28 28 54 Z" fill="${color}"/>`;
    case 'afro':
      return `<circle cx="64" cy="48" r="41" fill="${color}"/>` +
        `<circle cx="48" cy="27" r="14" fill="${hi}" opacity="0.14"/>`;
    case 'bun':
      return `<circle cx="64" cy="17" r="13" fill="${color}"/>` +
        `<path d="M56 14 A8 8 0 0 1 71 12" stroke="${hi}" stroke-width="2" fill="none" opacity="0.28" stroke-linecap="round"/>` +
        `<ellipse cx="64" cy="48" rx="34" ry="30" fill="${color}"/>`;
    case 'ponytail':
      return `<path d="M90 42 C106 46 111 68 104 92 C100 100 92 98 91 88 C94 74 92 58 86 52 Z" fill="${color}"/>` +
        `<ellipse cx="64" cy="47" rx="34" ry="29" fill="${color}"/>`;
    case 'headscarf':
      return `<path d="M26 56 C24 82 28 106 36 120 L92 120 C100 106 104 82 102 56 C100 26 85 16 64 16 C43 16 28 26 26 56 Z" fill="${color}"/>`;
    case 'curly':
      return `<g fill="${color}">` +
        `<circle cx="36" cy="40" r="13"/><circle cx="92" cy="40" r="13"/>` +
        `<circle cx="44" cy="26" r="14"/><circle cx="84" cy="26" r="14"/>` +
        `<circle cx="64" cy="22" r="15"/><circle cx="33" cy="54" r="10"/><circle cx="95" cy="54" r="10"/>` +
        `</g>`;
    default:
      return '';
  }
}

function drawHairFront(kind, color, hi) {
  switch (kind) {
    case 'bald':
      return `<path d="M46 29 C54 24 68 23 76 28" stroke="#fff" stroke-width="3" stroke-linecap="round" fill="none" opacity="0.22"/>`;
    case 'buzzed':
      return `<path d="M35 50 C35 28 48 20 64 20 C80 20 93 28 93 50 C90 38 78 33 64 33 C50 33 38 38 35 50 Z" fill="${color}" opacity="0.9"/>`;
    case 'short':
      return `<path d="M33 52 C31 30 45 17 65 17 C83 17 95 29 95 52 C91 40 83 34 74 33 C62 38 46 37 38 44 Z" fill="${color}"/>` +
        `<path d="M46 25 C56 21 71 21 81 26" stroke="${hi}" stroke-width="2.2" fill="none" opacity="0.28" stroke-linecap="round"/>`;
    case 'sidepart':
      return `<path d="M33 52 C32 28 46 16 65 17 C85 17 96 30 95 52 C91 39 81 32 70 31 C65 37 49 40 37 45 Z" fill="${color}"/>` +
        `<path d="M43 27 C55 22 72 22 83 28" stroke="${hi}" stroke-width="2.2" fill="none" opacity="0.28" stroke-linecap="round"/>`;
    case 'bob':
    case 'long':
    case 'ponytail':
    case 'bun':
      return `<path d="M34 50 C34 28 47 18 64 18 C81 18 94 28 94 50 C88 38 78 33 67 32 C60 39 46 41 36 47 Z" fill="${color}"/>` +
        `<path d="M47 25 C57 21 71 21 80 26" stroke="${hi}" stroke-width="2.2" fill="none" opacity="0.26" stroke-linecap="round"/>`;
    case 'curly':
      return `<g fill="${color}">` +
        `<circle cx="44" cy="31" r="8.5"/><circle cx="56" cy="27" r="9"/><circle cx="70" cy="27" r="9"/><circle cx="83" cy="31" r="8.5"/>` +
        `</g>`;
    case 'afro':
      return `<path d="M35 48 C36 27 48 19 64 19 C80 19 92 27 93 48 C88 37 77 32 64 32 C51 32 40 37 35 48 Z" fill="${color}"/>`;
    case 'headscarf':
      return `<path d="M32 54 C33 27 46 17 64 17 C82 17 95 27 96 54 C92 38 80 31 64 31 C48 31 36 38 32 54 Z" fill="${color}"/>` +
        `<path d="M35 80 C48 92 80 92 93 80 L95 104 L33 104 Z" fill="${shade(color, -0.15)}"/>`;
    default:
      return '';
  }
}

function drawOutfit(style, color, accent) {
  const dark = shade(color, -0.22);
  const light = shade(color, 0.14);
  if (style === 'blazer') {
    return `<path d="M12 128 L16 105 C18 95 32 89 48 88 L80 88 C96 89 110 95 112 105 L116 128 Z" fill="${color}"/>` +
      `<path d="M48 88 L64 114 L80 88 Z" fill="#eceae4"/>` +
      `<path d="M61 98 L67 98 L68 122 L64 128 L60 122 Z" fill="${accent}"/>` +
      `<path d="M46 88 L56 112 L42 108 Z M82 88 L72 112 L86 108 Z" fill="${dark}"/>` +
      `<path d="M22 104 C26 98 34 94 42 93" stroke="${light}" stroke-width="2" fill="none" opacity="0.4" stroke-linecap="round"/>`;
  }
  if (style === 'turtleneck') {
    return `<path d="M12 128 L16 106 C18 96 32 90 48 89 L80 89 C96 90 110 96 112 106 L116 128 Z" fill="${color}"/>` +
      `<rect x="51" y="81" width="26" height="14" rx="5" fill="${dark}"/>` +
      `<path d="M53 86 H75 M53 90 H75" stroke="${light}" stroke-width="1.2" opacity="0.35"/>`;
  }
  // crew sweater with crisp inner collar
  return `<path d="M12 128 L16 106 C18 95 32 89 48 88 L80 88 C96 89 110 95 112 106 L116 128 Z" fill="${color}"/>` +
    `<path d="M49 88 C54 98 74 98 79 88" fill="none" stroke="${dark}" stroke-width="4" stroke-linecap="round"/>` +
    `<path d="M51 88 C55 95 73 95 77 88" fill="none" stroke="#e8e6e0" stroke-width="2" stroke-linecap="round" opacity="0.8"/>` +
    `<path d="M24 105 C28 99 36 95 44 94" stroke="${light}" stroke-width="2" fill="none" opacity="0.35" stroke-linecap="round"/>`;
}

function drawEyes(expr, browColor) {
  const lx = 51.5, rx = 76.5, y = 55;
  let brows;
  if (expr === 'stern') {
    brows = `<path d="M44 47.5 L57 49.5 M84 47.5 L71 49.5" stroke="${browColor}" stroke-width="2.6" stroke-linecap="round"/>`;
  } else if (expr === 'smirk') {
    brows = `<path d="M44 48 Q51 45 57 47.5 M71 47 Q77.5 43.5 84 46.5" stroke="${browColor}" stroke-width="2.4" fill="none" stroke-linecap="round"/>`;
  } else {
    brows = `<path d="M44.5 47.5 Q51.5 44.5 57.5 47 M70.5 47 Q76.5 44.5 83.5 47.5" stroke="${browColor}" stroke-width="2.3" fill="none" stroke-linecap="round"/>`;
  }
  const eyePair =
    `<ellipse cx="${lx}" cy="${y}" rx="4.4" ry="3.8" fill="#ffffff"/>` +
    `<ellipse cx="${rx}" cy="${y}" rx="4.4" ry="3.8" fill="#ffffff"/>` +
    `<circle cx="${lx + 0.3}" cy="${y + 0.2}" r="2.7" fill="#231c17"/>` +
    `<circle cx="${rx + 0.3}" cy="${y + 0.2}" r="2.7" fill="#231c17"/>` +
    `<circle cx="${lx + 1.2}" cy="${y - 0.9}" r="1.05" fill="#ffffff"/>` +
    `<circle cx="${rx + 1.2}" cy="${y - 0.9}" r="1.05" fill="#ffffff"/>` +
    `<path d="M${lx - 4.7} ${y - 0.6} Q${lx} ${y - 4.4} ${lx + 4.7} ${y - 0.4}" stroke="#231c17" stroke-width="1.4" fill="none" stroke-linecap="round"/>` +
    `<path d="M${rx - 4.7} ${y - 0.4} Q${rx} ${y - 4.4} ${rx + 4.7} ${y - 0.6}" stroke="#231c17" stroke-width="1.4" fill="none" stroke-linecap="round"/>`;
  return brows + eyePair;
}

function drawMouth(expr) {
  if (expr === 'big-smile') {
    return `<path d="M54 71 Q64 80 74 71 Z" fill="#ffffff"/>` +
      `<path d="M53.5 70.8 Q64 80.5 74.5 70.8" stroke="#6e362c" stroke-width="2" fill="none" stroke-linecap="round"/>`;
  }
  if (expr === 'smirk') {
    return `<path d="M56 72.5 Q65 75.5 74 69.5" stroke="#6e362c" stroke-width="2.2" fill="none" stroke-linecap="round"/>`;
  }
  if (expr === 'stern') {
    return `<path d="M56 72.5 Q64 71.5 72 72.5" stroke="#6e362c" stroke-width="2.2" fill="none" stroke-linecap="round"/>`;
  }
  return `<path d="M55 71 Q64 77 73 71" stroke="#6e362c" stroke-width="2.2" fill="none" stroke-linecap="round"/>`;
}

function drawBeard(color) {
  return `<path d="M36 62 C36 77 48 88 64 88 C80 88 92 77 92 62 C88 69 80 74 72 73 C68 69 60 69 56 73 C48 74 40 69 36 62 Z" fill="${color}" opacity="0.93"/>`;
}

function drawMustache(color) {
  return `<path d="M53 68.5 C57 65 62 66.5 64 68 C66 66.5 71 65 75 68.5 C71 70 67 69.5 64 68.8 C61 69.5 57 70 53 68.5 Z" fill="${color}"/>`;
}

function drawGlasses(frameColor = '#222224') {
  return `<g>` +
    `<circle cx="51.5" cy="55" r="9.2" fill="#ffffff" fill-opacity="0.12" stroke="${frameColor}" stroke-width="2.1"/>` +
    `<circle cx="76.5" cy="55" r="9.2" fill="#ffffff" fill-opacity="0.12" stroke="${frameColor}" stroke-width="2.1"/>` +
    `<path d="M60.7 54.5 Q64 52.8 67.3 54.5" fill="none" stroke="${frameColor}" stroke-width="2"/>` +
    `<line x1="36" y1="53" x2="42.4" y2="54.5" stroke="${frameColor}" stroke-width="1.8"/>` +
    `<line x1="85.6" y1="54.5" x2="92" y2="53" stroke="${frameColor}" stroke-width="1.8"/>` +
    `<path d="M46.5 50.5 L50.5 54.5 M71.5 50.5 L75.5 54.5" stroke="#ffffff" stroke-width="1.3" opacity="0.35" stroke-linecap="round"/>` +
    `</g>`;
}

function drawLaurel() {
  const leaves = [];
  for (let i = 0; i < 6; i++) {
    const t = i / 5;
    const aL = Math.PI * (0.68 + t * 0.52);
    const lx = 64 + Math.cos(aL) * 49;
    const ly = 56 + Math.sin(aL) * 44;
    const rx = 128 - lx;
    const rotL = (t * 65 - 15).toFixed(0);
    const rotR = (-t * 65 + 15).toFixed(0);
    leaves.push(`<ellipse cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" rx="6.2" ry="2.6" fill="#d8b25a" opacity="0.72" transform="rotate(${rotL} ${lx.toFixed(1)} ${ly.toFixed(1)})"/>`);
    leaves.push(`<ellipse cx="${rx.toFixed(1)}" cy="${ly.toFixed(1)}" rx="6.2" ry="2.6" fill="#d8b25a" opacity="0.72" transform="rotate(${rotR} ${rx.toFixed(1)} ${ly.toFixed(1)})"/>`);
  }
  return `<g>${leaves.join('')}</g>`;
}

function makeEngineBot(id, rng) {
  const [bg1, bg2] = pick(rng, BG_ENGINE);
  const accent = pick(rng, ['#52b4ff', '#81b64c', '#ff6b57', '#f2c94c', '#b37fe6']);
  const metal = pick(rng, ['#353c47', '#3f4550', '#2d333d']);
  const metalHi = shade(metal, 0.25);
  const metalLo = shade(metal, -0.25);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
<defs>
  <radialGradient id="bg" cx="50%" cy="38%" r="68%"><stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/></radialGradient>
  <linearGradient id="head" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${metalHi}"/><stop offset="100%" stop-color="${metalLo}"/></linearGradient>
  <radialGradient id="glow" cx="50%" cy="46%" r="48%"><stop offset="0%" stop-color="${accent}" stop-opacity="0.34"/><stop offset="100%" stop-color="${accent}" stop-opacity="0"/></radialGradient>
</defs>
<rect width="128" height="128" fill="url(#bg)"/>
<circle cx="64" cy="56" r="52" fill="url(#glow)"/>
<circle cx="64" cy="56" r="46" fill="none" stroke="${accent}" stroke-opacity="0.22" stroke-width="1.2" stroke-dasharray="4 6"/>
<path d="M16 128 L22 104 C25 94 38 89 50 88 L78 88 C90 89 103 94 106 104 L112 128 Z" fill="${metalLo}"/>
<path d="M46 88 L64 104 L82 88 Z" fill="${metal}"/>
<circle cx="64" cy="109" r="5" fill="${accent}" opacity="0.9"/>
<rect x="55" y="79" width="18" height="13" rx="4" fill="${metalLo}"/>
<rect x="31" y="24" width="66" height="60" rx="18" fill="url(#head)" stroke="${metalHi}" stroke-width="1.5"/>
<rect x="25" y="45" width="7" height="18" rx="3.5" fill="${metal}"/>
<rect x="96" y="45" width="7" height="18" rx="3.5" fill="${metal}"/>
<rect x="39" y="45" width="50" height="17" rx="8.5" fill="#10141b"/>
<rect x="42" y="48.5" width="44" height="10" rx="5" fill="${accent}"/>
<rect x="44" y="49.8" width="40" height="3.5" rx="1.7" fill="#ffffff" opacity="0.45"/>
<circle cx="64" cy="33" r="3" fill="${accent}"/>
<line x1="48" y1="73" x2="80" y2="73" stroke="#10141b" stroke-width="3" stroke-linecap="round"/>
</svg>`;
}

// The human-like bots are characters, so their faces are chosen, not drawn at random.
const LOOKS = {
  maya: { skin: 2, hair: 'ponytail', hairColor: '#4b3424', outfit: 'crew', expr: 'big-smile' },
  jamal: { skin: 5, hair: 'buzzed', hairColor: '#1c1816', outfit: 'crew', expr: 'big-smile' },
  ellie: { skin: 0, hair: 'bob', hairColor: '#916236', outfit: 'turtleneck', expr: 'neutral', glasses: true },
  rohan: { skin: 3, hair: 'short', hairColor: '#1c1816', outfit: 'crew', expr: 'smirk' },
  sofia: { skin: 1, hair: 'long', hairColor: '#2f231b', outfit: 'turtleneck', expr: 'big-smile' },
  ben: { skin: 0, hair: 'sidepart', hairColor: '#b5884a', outfit: 'crew', expr: 'neutral', beard: true },
  hana: { skin: 1, hair: 'bob', hairColor: '#1c1816', outfit: 'crew', expr: 'smirk' },
  luis: { skin: 2, hair: 'short', hairColor: '#5a5b60', outfit: 'blazer', expr: 'neutral', mustache: true },
  nina: { skin: 0, hair: 'bun', hairColor: '#7a2b22', outfit: 'turtleneck', expr: 'stern' },
  arjun: { skin: 3, hair: 'sidepart', hairColor: '#1c1816', outfit: 'blazer', expr: 'neutral', glasses: true, beard: true },
  claire: { skin: 0, hair: 'long', hairColor: '#96989e', outfit: 'blazer', expr: 'smirk', glasses: true },
  erik: { skin: 0, hair: 'bald', hairColor: '#b5884a', outfit: 'turtleneck', expr: 'stern', beard: true },
};

function makeAvatar(id, { legend = false, engineBot = false } = {}) {
  const rng = mulberry32(fnv1a(id));
  if (engineBot) return makeEngineBot(id, rng);

  const [bg1, bg2] = pick(rng, legend ? BG_LEGEND : BG_STD);
  const look = LOOKS[id];
  const skin = look ? SKINS[look.skin] : pick(rng, SKINS);
  const hairColor = look?.hairColor || pick(rng, HAIRS);
  const hairHi = shade(hairColor, 0.4);
  const outfitColor = pick(rng, OUTFITS);
  const accentColor = legend ? '#d8b25a' : pick(rng, ['#81b64c', '#4ea5f0', '#e08b4f', '#c75b6a', '#6eb8a3']);
  const outfitStyle = look?.outfit || (legend ? 'blazer' : pick(rng, ['crew', 'turtleneck', 'blazer']));
  const hairKinds = legend
    ? ['short', 'sidepart', 'short', 'bald', 'curly', 'bob']
    : ['short', 'sidepart', 'bob', 'long', 'ponytail', 'bun', 'curly', 'afro', 'buzzed', 'bald', 'headscarf'];
  const hk = look?.hair || pick(rng, hairKinds);
  const expr = look?.expr || pick(rng, ['neutral', 'big-smile', 'smirk', 'stern']);
  const hasGlasses = look ? !!look.glasses : rng() < (legend ? 0.25 : 0.28);
  const hasEarrings = !legend && !look && rng() < 0.18;
  const facialRoll = rng();
  const hasBeard = look ? !!look.beard : (hk === 'short' || hk === 'sidepart' || hk === 'buzzed' || hk === 'bald' || hk === 'curly') && facialRoll < 0.28;
  const hasMustache = look ? !!look.mustache : !hasBeard && (hk === 'short' || hk === 'sidepart' || hk === 'bald') && facialRoll < 0.38;

  const browColor = hk === 'bald' ? '#4a3d33' : shade(hairColor, -0.1);
  const backHair = drawHairBack(hk, hairColor, hairHi);
  const frontHair = drawHairFront(hk, hairColor, hairHi);
  const ears = hk === 'long' || hk === 'bob' || hk === 'headscarf'
    ? ''
    : `<circle cx="34.5" cy="57" r="6" fill="${skin.shadow}"/><circle cx="93.5" cy="57" r="6" fill="${skin.shadow}"/>` +
      `<circle cx="35.5" cy="57" r="4.6" fill="${skin.base}"/><circle cx="92.5" cy="57" r="4.6" fill="${skin.base}"/>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
<defs>
  <radialGradient id="bg" cx="50%" cy="35%" r="72%"><stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/></radialGradient>
  <linearGradient id="face" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${skin.base}"/><stop offset="100%" stop-color="${skin.shadow}"/></linearGradient>
</defs>
<rect width="128" height="128" fill="url(#bg)"/>
<circle cx="64" cy="54" r="44" fill="#ffffff" opacity="0.05"/>
${legend ? drawLaurel() : ''}
${backHair}
${drawOutfit(outfitStyle, outfitColor, accentColor)}
<rect x="54.5" y="76" width="19" height="17" rx="7" fill="${skin.shadow}"/>
${ears}
<path d="M35 53 C35 31 47 22 64 22 C81 22 93 31 93 53 C93 73 80 86 64 86 C48 86 35 73 35 53 Z" fill="url(#face)"/>
<ellipse cx="45" cy="64" rx="5.5" ry="3.2" fill="${skin.cheek}" opacity="0.22"/>
<ellipse cx="83" cy="64" rx="5.5" ry="3.2" fill="${skin.cheek}" opacity="0.22"/>
<path d="M63.5 57 L62 63.5 Q64 65 66 63.5" fill="none" stroke="${skin.shadow}" stroke-width="1.8" stroke-linecap="round" opacity="0.85"/>
${hasBeard ? drawBeard(hairColor) : ''}
${drawEyes(expr, browColor)}
${!hasBeard ? drawMouth(hasMustache ? 'neutral' : expr) : '<path d="M57 73 Q64 76.5 71 73" stroke="#e9cfc0" stroke-width="1.8" fill="none" stroke-linecap="round" opacity="0.8"/>'}
${hasMustache ? drawMustache(hairColor) : ''}
${frontHair}
${hasGlasses ? drawGlasses(legend ? '#c9a24b' : '#232327') : ''}
${hasEarrings ? '<circle cx="34" cy="64" r="2.6" fill="#f0c869"/><circle cx="94" cy="64" r="2.6" fill="#f0c869"/>' : ''}
</svg>`;
}

function makeCoachAvatar() {
  // Coach Elias — iconic warm studio portrait: emerald backdrop with golden aura,
  // tailored charcoal blazer + sage tie + gold chess-pin, warm glasses, neat salt-and-pepper beard.
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
<defs>
  <radialGradient id="bg" cx="50%" cy="34%" r="72%">
    <stop offset="0%" stop-color="#3d6b47"/>
    <stop offset="65%" stop-color="#223b28"/>
    <stop offset="100%" stop-color="#142117"/>
  </radialGradient>
  <radialGradient id="rim" cx="50%" cy="42%" r="44%">
    <stop offset="0%" stop-color="#9be05c" stop-opacity="0.22"/>
    <stop offset="100%" stop-color="#9be05c" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="skin" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="#ecc098"/>
    <stop offset="100%" stop-color="#d29c70"/>
  </linearGradient>
</defs>
<rect width="128" height="128" fill="url(#bg)"/>
<circle cx="64" cy="54" r="52" fill="url(#rim)"/>
<circle cx="64" cy="54" r="45" fill="none" stroke="#9be05c" stroke-opacity="0.16" stroke-width="1.2"/>
${drawOutfit('blazer', '#31373d', '#81b64c')}
<circle cx="83" cy="107" r="3.4" fill="#f2c94c"/>
<rect x="54.5" y="76" width="19" height="17" rx="7" fill="#c99166"/>
<circle cx="34.5" cy="57" r="5.8" fill="#c99166"/><circle cx="93.5" cy="57" r="5.8" fill="#c99166"/>
<circle cx="35.5" cy="57" r="4.5" fill="#e5b68d"/><circle cx="92.5" cy="57" r="4.5" fill="#e5b68d"/>
<path d="M35 53 C35 31 47 22 64 22 C81 22 93 31 93 53 C93 73 80 86 64 86 C48 86 35 73 35 53 Z" fill="url(#skin)"/>
<ellipse cx="45" cy="63" rx="5.5" ry="3" fill="#df7a6b" opacity="0.2"/>
<ellipse cx="83" cy="63" rx="5.5" ry="3" fill="#df7a6b" opacity="0.2"/>
<path d="M63.5 57 L62 63.5 Q64 65 66 63.5" fill="none" stroke="#be885f" stroke-width="1.8" stroke-linecap="round"/>
<path d="M36 62 C36 78 48 89 64 89 C80 89 92 78 92 62 C88 69 80 74 72 73 C68 68.5 60 68.5 56 73 C48 74 40 69 36 62 Z" fill="#52565c"/>
<path d="M46 78 C54 83 74 83 82 78" stroke="#858a91" stroke-width="1.6" fill="none" opacity="0.45" stroke-linecap="round"/>
${drawEyes('neutral', '#45484d')}
<path d="M55.5 72.5 Q64 78 72.5 72.5" stroke="#f6e7dc" stroke-width="2" fill="none" stroke-linecap="round"/>
<path d="M33 52 C32 27 46 15 65 16 C85 16 96 29 95 52 C91 39 81 31 70 30 C64 36 48 39 37 44 Z" fill="#52565c"/>
<path d="M45 24 C56 19 72 20 82 26" stroke="#9ea3aa" stroke-width="2.4" fill="none" opacity="0.48" stroke-linecap="round"/>
${drawGlasses('#26221e')}
</svg>`;
}

// ---- run ----
const { bots } = JSON.parse(readFileSync(BOTS_PATH, 'utf8'));
let n = 0;
for (const b of bots) {
  const svg = makeAvatar(b.id, { legend: b.category === 'legends', engineBot: b.category === 'engine' });
  writeFileSync(join(OUT_DIR, `${b.id}.svg`), svg);
  n++;
}
writeFileSync(COACH_OUT, makeCoachAvatar());
console.log(`Wrote ${n} studio bot avatars to ${OUT_DIR} and 1 coach avatar to ${COACH_OUT}`);
