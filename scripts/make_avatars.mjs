#!/usr/bin/env node
// Generates flat-illustration portrait SVG avatars for every bot in public/data/bots.json
// plus the coach avatar. Deterministic per-id (same id -> same look every run).
// Usage: node scripts/make_avatars.mjs
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BOTS_PATH = join(ROOT, 'public', 'data', 'bots.json');
const OUT_DIR = join(ROOT, 'public', 'img', 'bots');
const COACH_OUT = join(ROOT, 'public', 'img', 'coach.svg');

if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true });

// ---- deterministic RNG from string seed (mulberry32 seeded by FNV-1a) ----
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
function pick(rng, arr) { return arr[Math.floor(rng() * arr.length)]; }
function range(rng, lo, hi) { return lo + rng() * (hi - lo); }

// ---- palettes ----
const BG_PALETTE = [
  '#5b6ee1', '#e0636e', '#5aa6a0', '#d99a3f', '#8b6fd9', '#4f9ddb',
  '#dd7a52', '#5fb088', '#c15b8f', '#a0a84e', '#5880c4', '#c76b45',
  '#468a7a', '#a35fc4', '#3f9ac2', '#d4546f',
];
const BG_PALETTE_LEGEND = [
  '#2c3454', '#4a3b63', '#5c3a2e', '#2e4a4a', '#3e2e54', '#4a3344',
  '#2e3a54', '#54402e', '#3a2e54', '#2e544a',
];
const BG_PALETTE_ENGINE = ['#1a1d24', '#14181f', '#1c2128', '#10141a'];

const SKIN_TONES = ['#ffe0bd', '#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#5c3a21'];
const HAIR_COLORS = ['#2b2118', '#4a3728', '#6b4a2f', '#8a5a2b', '#b8860b', '#1a1a1a', '#5c5c5c', '#c0c0c0', '#8b0000', '#333'];

function face(cx, cy, r, skin) {
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${skin}"/>`;
}

function hairStyle(kind, cx, cy, r, color) {
  switch (kind) {
    case 'bald':
      return '';
    case 'short':
      return `<path d="M ${cx - r} ${cy - r * 0.1} A ${r} ${r} 0 0 1 ${cx + r} ${cy - r * 0.1} L ${cx + r} ${cy - r * 0.5} A ${r} ${r} 0 0 0 ${cx - r} ${cy - r * 0.5} Z" fill="${color}"/>`;
    case 'buzzed':
      return `<path d="M ${cx - r * 1.02} ${cy - r * 0.15} A ${r} ${r} 0 0 1 ${cx + r * 1.02} ${cy - r * 0.15} L ${cx + r} ${cy - r * 0.42} A ${r} ${r} 0 0 0 ${cx - r} ${cy - r * 0.42} Z" fill="${color}" opacity="0.85"/>`;
    case 'bob':
      return `<path d="M ${cx - r * 1.08} ${cy + r * 0.35} A ${r * 1.08} ${r * 1.08} 0 0 1 ${cx + r * 1.08} ${cy + r * 0.35} L ${cx + r * 1.08} ${cy - r * 0.55} A ${r * 1.08} ${r * 1.08} 0 0 0 ${cx - r * 1.08} ${cy - r * 0.55} Z" fill="${color}"/>`;
    case 'long':
      return `<path d="M ${cx - r * 1.15} ${cy + r * 0.9} A ${r * 1.15} ${r * 1.15} 0 0 1 ${cx + r * 1.15} ${cy + r * 0.9} L ${cx + r * 1.1} ${cy - r * 0.6} A ${r * 1.1} ${r * 1.1} 0 0 0 ${cx - r * 1.1} ${cy - r * 0.6} Z" fill="${color}"/>`;
    case 'ponytail':
      return `<path d="M ${cx - r} ${cy - r * 0.1} A ${r} ${r} 0 0 1 ${cx + r} ${cy - r * 0.1} L ${cx + r} ${cy - r * 0.5} A ${r} ${r} 0 0 0 ${cx - r} ${cy - r * 0.5} Z" fill="${color}"/>` +
        `<ellipse cx="${cx + r * 1.15}" cy="${cy + r * 0.3}" rx="${r * 0.22}" ry="${r * 0.6}" fill="${color}" transform="rotate(20 ${cx + r * 1.15} ${cy + r * 0.3})"/>`;
    case 'bun':
      return `<path d="M ${cx - r} ${cy - r * 0.1} A ${r} ${r} 0 0 1 ${cx + r} ${cy - r * 0.1} L ${cx + r} ${cy - r * 0.5} A ${r} ${r} 0 0 0 ${cx - r} ${cy - r * 0.5} Z" fill="${color}"/>` +
        `<circle cx="${cx}" cy="${cy - r * 1.15}" r="${r * 0.3}" fill="${color}"/>`;
    case 'curly': {
      const base = `<path d="M ${cx - r * 1.02} ${cy - r * 0.08} A ${r * 1.02} ${r * 1.02} 0 0 1 ${cx + r * 1.02} ${cy - r * 0.08} L ${cx + r * 0.92} ${cy - r * 0.55} A ${r * 0.92} ${r * 0.92} 0 0 0 ${cx - r * 0.92} ${cy - r * 0.55} Z" fill="${color}"/>`;
      const bumps = [];
      const n = 7;
      for (let i = 0; i < n; i++) {
        const t = i / (n - 1);
        const ang = -Math.PI * 0.88 + t * Math.PI * 1.76;
        const px = cx + Math.cos(ang) * r * 1.0;
        const py = cy + Math.sin(ang) * r * 0.92 - r * 0.22;
        bumps.push(`<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${(r * 0.2).toFixed(1)}" fill="${color}"/>`);
      }
      return base + bumps.join('');
    }
    case 'afro':
      return `<circle cx="${cx}" cy="${cy - r * 0.25}" r="${r * 1.22}" fill="${color}"/>`;
    case 'mohawk':
      return `<path d="M ${cx - r * 0.14} ${cy - r * 1.05} L ${cx + r * 0.14} ${cy - r * 1.05} L ${cx + r * 0.1} ${cy - r * 0.2} L ${cx - r * 0.1} ${cy - r * 0.2} Z" fill="${color}"/>`;
    case 'bandana':
      return `<path d="M ${cx - r * 1.05} ${cy - r * 0.05} A ${r * 1.02} ${r * 1.02} 0 0 1 ${cx + r * 1.05} ${cy - r * 0.05} L ${cx + r * 1.0} ${cy - r * 0.42} A ${r} ${r} 0 0 0 ${cx - r * 1.0} ${cy - r * 0.42} Z" fill="${color}"/>`;
    case 'headscarf':
      return `<path d="M ${cx - r * 1.2} ${cy + r * 0.6} A ${r * 1.15} ${r * 1.15} 0 0 1 ${cx + r * 1.2} ${cy + r * 0.6} L ${cx + r * 1.1} ${cy - r * 0.6} A ${r * 1.08} ${r * 1.08} 0 0 0 ${cx - r * 1.1} ${cy - r * 0.6} Z" fill="${color}"/>`;
    default:
      return '';
  }
}

function eyes(rng, cx, cy, r, expression) {
  const dx = r * 0.38;
  const ey = cy - r * 0.05;
  const er = r * 0.09;
  if (expression === 'smirk') {
    return `<circle cx="${cx - dx}" cy="${ey}" r="${er}" fill="#2a2016"/><circle cx="${cx + dx}" cy="${ey}" r="${er}" fill="#2a2016"/>`;
  }
  if (expression === 'stern') {
    return `<rect x="${cx - dx - er}" y="${ey - er * 0.5}" width="${er * 2}" height="${er}" rx="${er * 0.3}" fill="#2a2016"/>` +
      `<rect x="${cx + dx - er}" y="${ey - er * 0.5}" width="${er * 2}" height="${er}" rx="${er * 0.3}" fill="#2a2016"/>`;
  }
  return `<circle cx="${cx - dx}" cy="${ey}" r="${er}" fill="#2a2016"/><circle cx="${cx + dx}" cy="${ey}" r="${er}" fill="#2a2016"/>`;
}

function mouth(cx, cy, r, expression) {
  const my = cy + r * 0.42;
  const w = r * 0.45;
  if (expression === 'big-smile') {
    return `<path d="M ${cx - w} ${my} Q ${cx} ${my + r * 0.35} ${cx + w} ${my}" stroke="#7a3b2e" stroke-width="${r * 0.08}" fill="none" stroke-linecap="round"/>`;
  }
  if (expression === 'smirk') {
    return `<path d="M ${cx - w * 0.6} ${my} Q ${cx + w * 0.3} ${my + r * 0.12} ${cx + w} ${my - r * 0.08}" stroke="#7a3b2e" stroke-width="${r * 0.08}" fill="none" stroke-linecap="round"/>`;
  }
  if (expression === 'stern') {
    return `<line x1="${cx - w * 0.6}" y1="${my}" x2="${cx + w * 0.6}" y2="${my}" stroke="#7a3b2e" stroke-width="${r * 0.08}" stroke-linecap="round"/>`;
  }
  return `<path d="M ${cx - w * 0.7} ${my} Q ${cx} ${my + r * 0.18} ${cx + w * 0.7} ${my}" stroke="#7a3b2e" stroke-width="${r * 0.08}" fill="none" stroke-linecap="round"/>`;
}

function accessory(kind, cx, cy, r, color) {
  switch (kind) {
    case 'glasses':
      return `<g fill="none" stroke="#222" stroke-width="${r * 0.05}">` +
        `<circle cx="${cx - r * 0.38}" cy="${cy - r * 0.05}" r="${r * 0.22}"/>` +
        `<circle cx="${cx + r * 0.38}" cy="${cy - r * 0.05}" r="${r * 0.22}"/>` +
        `<line x1="${cx - r * 0.16}" y1="${cy - r * 0.05}" x2="${cx + r * 0.16}" y2="${cy - r * 0.05}"/>` +
        `</g>`;
    case 'beard':
      return `<path d="M ${cx - r * 0.7} ${cy + r * 0.1} Q ${cx} ${cy + r * 1.1} ${cx + r * 0.7} ${cy + r * 0.1} L ${cx + r * 0.55} ${cy + r * 0.5} Q ${cx} ${cy + r * 0.85} ${cx - r * 0.55} ${cy + r * 0.5} Z" fill="${color}" opacity="0.92"/>`;
    case 'mustache':
      return `<path d="M ${cx - r * 0.35} ${cy + r * 0.3} Q ${cx} ${cy + r * 0.42} ${cx + r * 0.35} ${cy + r * 0.3} Q ${cx + r * 0.1} ${cy + r * 0.22} ${cx} ${cy + r * 0.3} Q ${cx - r * 0.1} ${cy + r * 0.22} ${cx - r * 0.35} ${cy + r * 0.3} Z" fill="${color}"/>`;
    case 'earrings':
      return `<circle cx="${cx - r * 1.0}" cy="${cy + r * 0.15}" r="${r * 0.07}" fill="#d4af37"/><circle cx="${cx + r * 1.0}" cy="${cy + r * 0.15}" r="${r * 0.07}" fill="#d4af37"/>`;
    case 'cap':
      return `<path d="M ${cx - r} ${cy - r * 0.15} A ${r} ${r} 0 0 1 ${cx + r} ${cy - r * 0.15} L ${cx + r} ${cy - r * 0.5} A ${r} ${r} 0 0 0 ${cx - r} ${cy - r * 0.5} Z" fill="${color}"/><ellipse cx="${cx + r * 0.9}" cy="${cy - r * 0.08}" rx="${r * 0.35}" ry="${r * 0.12}" fill="${color}"/>`;
    default:
      return '';
  }
}

// shoulders / body shape under the chin
function shoulders(cx, cy, r, color) {
  const w = r * 2.0;
  const top = cy + r * 0.85;
  return `<path d="M ${cx - w} 128 L ${cx - w} ${top + r * 0.3} Q ${cx - w} ${top} ${cx - w * 0.5} ${top} L ${cx + w * 0.5} ${top} Q ${cx + w} ${top} ${cx + w} ${top + r * 0.3} L ${cx + w} 128 Z" fill="${color}"/>`;
}

function svgHeader() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">`;
}

function makeAvatar(id, { legend = false, engineBot = false } = {}) {
  const rng = mulberry32(fnv1a(id));
  const cx = 64, cy = 54, r = 34;

  let bg;
  if (engineBot) bg = pick(rng, BG_PALETTE_ENGINE);
  else if (legend) bg = pick(rng, BG_PALETTE_LEGEND);
  else bg = pick(rng, BG_PALETTE);

  if (engineBot) {
    // robotic / geometric face: single visor eye, metallic plates, no skin tone
    const metal = pick(rng, ['#3a4048', '#454b54', '#2e3338']);
    const visorColor = pick(rng, ['#4ea5f0', '#e8534b', '#96bc4b', '#f2c94c']);
    const panelLines = [0, 1, 2].map((i) => {
      const y = cy - r * 0.6 + i * r * 0.5;
      return `<line x1="${cx - r * 0.9}" y1="${y}" x2="${cx + r * 0.9}" y2="${y}" stroke="#000" stroke-opacity="0.12" stroke-width="2"/>`;
    }).join('');
    const svg = `${svgHeader()}
<rect width="128" height="128" fill="${bg}"/>
${shoulders(cx, cy, r, metal)}
<rect x="${cx - r * 1.05}" y="${cy - r * 1.05}" width="${r * 2.1}" height="${r * 2.1}" rx="${r * 0.35}" fill="${metal}"/>
${panelLines}
<rect x="${cx - r * 0.75}" y="${cy - r * 0.12}" width="${r * 1.5}" height="${r * 0.3}" rx="${r * 0.15}" fill="${visorColor}" />
<rect x="${cx - r * 0.75}" y="${cy - r * 0.12}" width="${r * 1.5}" height="${r * 0.12}" rx="${r * 0.06}" fill="#fff" opacity="0.35"/>
<circle cx="${cx}" cy="${cy - r * 0.65}" r="${r * 0.06}" fill="${visorColor}"/>
</svg>`;
    return svg;
  }

  const skin = pick(rng, SKIN_TONES);
  const hairColor = pick(rng, HAIR_COLORS);
  const hairKinds = ['bald', 'short', 'buzzed', 'bob', 'long', 'ponytail', 'bun', 'curly', 'afro', 'mohawk', 'bandana', 'headscarf'];
  const hk = pick(rng, hairKinds);
  const expressions = ['neutral', 'big-smile', 'smirk', 'stern'];
  const expr = pick(rng, expressions);
  const accessories = ['none', 'none', 'glasses', 'earrings', 'none'];
  const acc = pick(rng, accessories);
  const facialHairChance = rng();
  const addBeard = facialHairChance < 0.22;
  const addMustache = !addBeard && facialHairChance < 0.3;
  const shoulderColor = pick(rng, BG_PALETTE).replace(/^#/, '#');
  const shoulderShade = `#${shoulderColor.slice(1)}`;

  let extra = '';
  if (legend) {
    // stylised laurel wreath behind the head, slightly desaturated palette already via BG_PALETTE_LEGEND
    const leafColor = '#c9a24b';
    const leaves = [];
    for (let i = 0; i < 5; i++) {
      const aL = Math.PI * 0.62 + i * 0.16;
      const aR = Math.PI * 0.38 - i * 0.16;
      const lx = cx - Math.cos(aL) * r * 1.25;
      const ly = cy + Math.sin(aL) * r * 1.25;
      const rx = cx - Math.cos(aR) * r * 1.25;
      const ry = cy + Math.sin(aR) * r * 1.25;
      leaves.push(`<ellipse cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" rx="5" ry="2.5" fill="${leafColor}" transform="rotate(${(i * 18 - 40).toFixed(0)} ${lx.toFixed(1)} ${ly.toFixed(1)})"/>`);
      leaves.push(`<ellipse cx="${rx.toFixed(1)}" cy="${ry.toFixed(1)}" rx="5" ry="2.5" fill="${leafColor}" transform="rotate(${(-i * 18 + 40).toFixed(0)} ${rx.toFixed(1)} ${ry.toFixed(1)})"/>`);
    }
    extra = leaves.join('');
  }

  const parts = [];
  parts.push(svgHeader());
  parts.push(`<rect width="128" height="128" fill="${bg}"/>`);
  if (legend) parts.push(extra);
  parts.push(shoulders(cx, cy, r, shoulderShade));
  // back-hair layers that sit behind the face (long/bob/ponytail/bun/headscarf already drawn after face normally;
  // for simplicity draw hair first for styles that go "behind", then face, then front details)
  const behindStyles = new Set(['long', 'bob', 'headscarf', 'afro']);
  if (behindStyles.has(hk)) parts.push(hairStyle(hk, cx, cy, r, hairColor));
  parts.push(face(cx, cy, r, skin));
  if (!behindStyles.has(hk)) parts.push(hairStyle(hk, cx, cy, r, hairColor));
  if (addBeard) parts.push(accessory('beard', cx, cy, r, hairColor));
  parts.push(eyes(rng, cx, cy, r, expr));
  if (!addBeard) parts.push(mouth(cx, cy, r, addMustache ? 'neutral' : expr));
  if (addMustache) parts.push(accessory('mustache', cx, cy, r, hairColor));
  if (acc === 'glasses') parts.push(accessory('glasses', cx, cy, r));
  if (acc === 'earrings') parts.push(accessory('earrings', cx, cy, r));
  parts.push('</svg>');
  return parts.join('\n');
}

function makeCoachAvatar() {
  const cx = 64, cy = 54, r = 36;
  const bg = '#2e5c45'; // distinct deep green, different from any bot palette family
  const skin = '#e0ac69';
  const hairColor = '#5c5c5c';
  const svg = `${svgHeader()}
<rect width="128" height="128" fill="${bg}"/>
${shoulders(cx, cy, r, '#3f7a5e')}
${hairStyle('short', cx, cy, r, hairColor)}
${face(cx, cy, r, skin)}
${accessory('beard', cx, cy, r, hairColor)}
${eyes(mulberry32(1), cx, cy, r, 'neutral')}
${accessory('glasses', cx, cy, r)}
<path d="M ${cx - r * 0.35} ${cy + r * 0.52} Q ${cx} ${cy + r * 0.64} ${cx + r * 0.35} ${cy + r * 0.52}" stroke="#2a2016" stroke-width="${r * 0.06}" fill="none" stroke-linecap="round"/>
<circle cx="${cx}" cy="${cy - r * 1.3}" r="${r * 0.14}" fill="#f2c94c"/>
</svg>`;
  return svg;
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
console.log(`Wrote ${n} bot avatars to ${OUT_DIR} and 1 coach avatar to ${COACH_OUT}`);
