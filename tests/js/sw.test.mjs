// Smoke test for public/sw.js: the precache list must not silently drift from
// the actual app module/CSS files, so an offline launch never 404s on a
// module the shell needs. Parses sw.js and index.html as text (no Service
// Worker/fetch environment required) for a fast, deterministic check.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(fileURLToPath(import.meta.url), '../../..');
const PUBLIC = path.join(ROOT, 'public');

function precacheUrls() {
  const src = readFileSync(path.join(PUBLIC, 'sw.js'), 'utf8');
  const match = src.match(/const PRECACHE_URLS = \[([\s\S]*?)\n\];/);
  assert.ok(match, 'PRECACHE_URLS array not found in public/sw.js');
  return [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

function jsFilesIn(dir, prefix) {
  return readdirSync(path.join(PUBLIC, 'js', dir), { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.js'))
    .map((e) => `${prefix}${e.name}`);
}

test('every app JS module (excluding engine/vendor, handled separately) is precached', () => {
  const urls = precacheUrls();
  const cached = new Set(urls.map((u) => u.split('?')[0])); // strip ?v=N so main.js?v=6 matches /js/main.js
  const required = [...jsFilesIn('.', '/js/'), ...jsFilesIn('screens', '/js/screens/')];
  const missing = required.filter((p) => !cached.has(p));
  assert.deepEqual(missing, [], `public/sw.js PRECACHE_URLS is missing: ${missing.join(', ')}`);
});

test('every stylesheet index.html links is precached at the same version', () => {
  const urls = new Set(precacheUrls());
  const html = readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const hrefs = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1]);
  assert.ok(hrefs.length > 0, 'index.html has no stylesheet links to compare against');
  for (const href of hrefs) assert.ok(urls.has(href), `public/sw.js PRECACHE_URLS is missing stylesheet ${href}`);
});

test('the entry-point script is precached at the same version index.html requests', () => {
  const urls = new Set(precacheUrls());
  const html = readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const match = html.match(/<script type="module" src="([^"]+)">/);
  assert.ok(match, 'index.html has no module entry-point script tag');
  assert.ok(urls.has(match[1]), `public/sw.js PRECACHE_URLS is missing entry point ${match[1]}`);
});

test('core app data needed for an offline launch is precached', () => {
  const urls = new Set(precacheUrls());
  const expected = [
    '/data/lessons/index.json',
    '/data/bots.json',
    '/data/puzzles/manifest.json',
    '/data/openings/courses/index.json',
    '/data/tips.json',
    '/data/drills.json',
    '/data/beat1500.json',
  ];
  for (const p of expected) assert.ok(urls.has(p), `public/sw.js PRECACHE_URLS is missing data file ${p}`);
});
