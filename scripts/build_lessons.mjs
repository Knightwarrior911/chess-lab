#!/usr/bin/env node
// Builds Coach lessons from compact specs (scripts/lessons/*.mjs). Exercises come from the verified
// Lichess puzzle shards in public/data/puzzles, so every `find` line is legal and engine-checked.
// Usage: node scripts/build_lessons.mjs [unitId…]   (then: node scripts/validate_content.mjs --engine --write-index)
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Chess } from 'chess.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUZ = join(ROOT, 'public', 'data', 'puzzles');
const OUT = join(ROOT, 'public', 'data', 'lessons');
const only = new Set(process.argv.slice(2));
const used = new Set(); // never reuse a puzzle across lessons

const shardCache = new Map();
function rows(path) {
  if (!shardCache.has(path)) shardCache.set(path, existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : []);
  return shardCache.get(path);
}
function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}

/** Candidate puzzles: rows [id, fen, moves, rating, themes, opening, popularity]. */
function candidates({ themes = [], rating = [400, 3000], opening = null, all = true }) {
  const out = [];
  const [lo, hi] = rating;
  const bands = [];
  for (let b = Math.max(400, Math.floor(lo / 100) * 100); b <= Math.min(3000, hi); b += 100) bands.push(b);
  const files = opening
    ? [join(PUZ, 'openings', `${opening}.json`)]
    : bands.map((b) => join(PUZ, 'themes', themes[0], `r${b}.json`));
  for (const f of files) {
    for (const r of rows(f)) {
      const tags = (r[4] || '').split(' ');
      if (r[3] < lo || r[3] > hi) continue;
      if (themes.length && (all ? !themes.every((t) => tags.includes(t)) : !themes.some((t) => tags.includes(t)))) continue;
      out.push(r);
    }
  }
  return out;
}

const COLOR = { w: 'White', b: 'Black' };
const PIECE = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const PRAISE = ['Well done.', 'Exactly right.', 'Nicely found.', "That's it.", 'Perfect.', 'Great work.'];

/** Puzzle row → {fen, line(SAN), firstMove} with the opponent's setup move already played. */
function puzzleToLine(r) {
  const c = new Chess(r[1]);
  const ucis = r[2].split(' ');
  const setup = ucis[0];
  c.move({ from: setup.slice(0, 2), to: setup.slice(2, 4), promotion: setup[4] });
  const fen = c.fen();
  const line = [];
  let first = null;
  for (const u of ucis.slice(1)) {
    const mv = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    if (!first) first = mv;
    line.push(mv.san);
  }
  return { fen, line, first, lastMove: [setup.slice(0, 2), setup.slice(2, 4)] };
}

function pickPuzzles(sel, n, maxPlies = 7) {
  const pool = candidates(sel)
    .filter((r) => !used.has(r[0]) && r[2].split(' ').length - 1 <= maxPlies && (r[6] ?? 90) >= 80)
    .sort((a, b) => hash(a[0]) - hash(b[0]));
  // Spread across the rating window: sort the first 8n by rating and take evenly.
  const head = pool.slice(0, Math.max(n * 8, n)).sort((a, b) => a[3] - b[3]);
  const picked = [];
  for (let i = 0; i < n && head.length; i++) {
    const idx = Math.min(head.length - 1, Math.floor((i * head.length) / n));
    const r = head.splice(idx, 1)[0];
    used.add(r[0]);
    picked.push(r);
  }
  return picked;
}

function fenFromLine(line, start) {
  const c = new Chess(start);
  for (const san of line.trim().split(/\s+/).filter(Boolean)) c.move(san);
  return c.fen();
}

function sq(list, color) {
  return (list || []).map((x) => (Array.isArray(x) ? x : [x, color]));
}

function buildLesson(unit, L, order) {
  const steps = [];
  for (const item of L.intro || []) {
    const s = typeof item === 'string' ? { say: item } : item;
    const step = { t: 'say', say: s.say };
    if (s.line !== undefined || s.fen) step.fen = s.line !== undefined ? fenFromLine(s.line, s.fen) : s.fen;
    if (!steps.length && !step.fen) step.fen = fenFromLine('', undefined);
    if (s.marks) step.marks = sq(s.marks, 'y');
    if (s.arrows) step.arrows = s.arrows.map((a) => (a.length === 2 ? [...a, 'g'] : a));
    if (s.orient) step.orient = s.orient;
    steps.push(step);
  }
  for (const d of L.demos || []) {
    const moves = d.moves.trim().split(/\s+/);
    const notes = moves.map((_, i) => (d.notes && d.notes[i] !== undefined ? d.notes[i] : null));
    steps.push({ t: 'demo', fen: d.fen || fenFromLine(d.from || '', undefined), say: d.say, moves, notes, ...(d.orient ? { orient: d.orient } : {}) });
  }
  for (const q of L.quiz || []) {
    const step = { t: 'quiz', q: q.q, choices: q.choices, answer: q.answer, explain: q.explain };
    if (q.line !== undefined || q.fen) step.fen = q.line !== undefined ? fenFromLine(q.line, q.fen) : q.fen;
    steps.push(step);
  }
  for (const p of L.plays || []) {
    steps.push({ t: 'play', fen: p.fen, say: p.say, goal: p.goal, maxMoves: p.maxMoves || 40, engine: p.engine || { depth: 10 } });
  }
  // Worked example: show the first puzzle's solution as a narrated demo.
  const sel = { themes: L.themes || [], rating: L.rating || [400, 3000], opening: L.opening || null, all: L.all !== false };
  const nFind = L.finds ?? 5;
  const picked = pickPuzzles(sel, nFind + (L.example === false ? 0 : 1), L.maxPlies);
  if (picked.length < Math.min(3, nFind)) throw new Error(`${L.id}: only ${picked.length} puzzles for ${JSON.stringify(sel)}`);
  if (L.example !== false && picked.length > 1) {
    const ex = puzzleToLine(picked.shift());
    const side = COLOR[ex.fen.split(' ')[1]];
    steps.push({
      t: 'demo', fen: ex.fen, say: L.exampleSay || `Here is an example from a real game. ${side} to move. Watch the idea.`,
      moves: ex.line, notes: ex.line.map((_, i) => (i === ex.line.length - 1 ? (L.exampleEnd || 'And that is the idea in action.') : null)),
      arrows: [[ex.first.from, ex.first.to, 'g']], orient: side.toLowerCase(),
    });
  }
  picked.forEach((r, i) => {
    const ex = puzzleToLine(r);
    const side = ex.fen.split(' ')[1];
    const prompt = L.prompt ? L.prompt(i) : L.task || 'Find the best move.';
    steps.push({
      t: 'find', fen: ex.fen, say: `${COLOR[side]} to move. ${prompt}`, line: ex.line,
      hint: `Look at your ${PIECE[ex.first.piece]} on ${ex.first.from}.`,
      ok: `${PRAISE[hash(r[0]) % PRAISE.length]} ${L.ok || ''}`.trim(),
      no: L.no || 'Not quite. Look again: checks, captures and threats first.',
    });
  });
  if (L.recap) steps.push({ t: 'say', say: L.recap });
  const lesson = {
    id: L.id, unit: unit.id, title: L.title, level: L.level || unit.level, minutes: L.minutes || 6,
    summary: L.summary, objectives: L.objectives || [], steps,
  };
  if (L.practice !== false) {
    lesson.practice = { themes: L.practiceThemes || (L.themes && L.themes.length ? L.themes : ['middlegame']), ratingOffset: L.ratingOffset || 0, count: 10 };
    if (L.opening) lesson.practice.opening = L.opening;
  }
  void order;
  return lesson;
}

const specDir = join(ROOT, 'scripts', 'lessons');
let total = 0;
for (const f of readdirSync(specDir).filter((x) => x.endsWith('.mjs')).sort()) {
  const { units } = await import(pathToFileURL(join(specDir, f)).href);
  for (const unit of units) {
    if (only.size && !only.has(unit.id)) continue;
    const ids = [];
    unit.lessons.forEach((L, i) => {
      const lesson = buildLesson(unit, L, i);
      writeFileSync(join(OUT, `${L.id}.json`), JSON.stringify(lesson, null, 1) + '\n');
      ids.push(L.id);
      total++;
    });
    const { lessons: _l, ...meta } = unit;
    writeFileSync(join(OUT, 'units', `${unit.id}.json`), JSON.stringify({ ...meta, lessons: ids }, null, 1) + '\n');
    console.log(`${unit.id}: ${ids.length} lessons`);
  }
}
console.log(`built ${total} lessons`);
