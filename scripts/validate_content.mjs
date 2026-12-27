#!/usr/bin/env node
// Validates authored content (lessons, opening courses, bots) against CONTRACT.md.
// Usage: node scripts/validate_content.mjs [--engine] [--write-index] [paths...]
import { readFileSync, readdirSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { Chess, validateFen } from 'chess.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = join(ROOT, 'public', 'data');
const args = process.argv.slice(2);
const ENGINE = args.includes('--engine');
const WRITE_INDEX = args.includes('--write-index');
const targets = args.filter((a) => !a.startsWith('--')).map((p) => resolve(p));

const SQ = /^[a-h][1-8]$/;
const COLORS = new Set(['g', 'o', 'r', 'b', 'y', 'sel']);
const LEVELS = ['beginner', 'novice', 'intermediate', 'advanced', 'expert', 'master'];
const STEP_TYPES = new Set(['say', 'demo', 'find', 'quiz', 'squares', 'play']);
const GOALS = new Set(['mate', 'win', 'draw', 'promote', 'solid']);
const FAMILIES = new Set(['e4-e5', 'sicilian', 'french', 'caro-kann', 'e4-other', 'd4-d5', 'indian', 'd4-other', 'flank']);
const BOT_CATS = ['human', 'beginner', 'intermediate', 'advanced', 'expert', 'master', 'legends', 'engine'];

let errors = 0;
let warnings = 0;
const err = (file, msg) => { errors++; console.log(`ERROR ${file}: ${msg}`); };
const warn = (file, msg) => { warnings++; console.log(`warn  ${file}: ${msg}`); };
const rel = (p) => p.slice(ROOT.length + 1).replaceAll('\\', '/');
const readJSON = (p) => JSON.parse(readFileSync(p, 'utf8'));
const wanted = (p) => !targets.length || targets.some((t) => p === t || p.startsWith(t + '\\') || p.startsWith(t + '/'));
const list = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => join(dir, f)) : []);

function checkFen(file, where, fen) {
  if (typeof fen !== 'string') { err(file, `${where}: fen must be a string`); return null; }
  const v = validateFen(fen);
  if (!v.ok) { err(file, `${where}: invalid FEN "${fen}": ${v.error}`); return null; }
  try {
    const c = new Chess(fen);
    const kings = fen.split(' ')[0].replace(/[^kK]/g, '');
    if (kings.length !== 2 || !kings.includes('k') || !kings.includes('K')) { err(file, `${where}: FEN needs exactly one king per side`); return null; }
    // side not to move must not be in check
    const parts = fen.split(' ');
    parts[1] = parts[1] === 'w' ? 'b' : 'w';
    parts[3] = '-';
    try { if (new Chess(parts.join(' ')).inCheck()) { err(file, `${where}: side not to move is in check`); return null; } } catch { /* ignore */ }
    if (/[pP]/.test(fen.split(' ')[0].split('/')[0] + fen.split(' ')[0].split('/')[7])) { err(file, `${where}: pawn on first/last rank`); return null; }
    return c;
  } catch (e) { err(file, `${where}: ${e.message}`); return null; }
}

function playLine(file, where, chess, moves) {
  const c = new Chess(chess.fen());
  for (let i = 0; i < moves.length; i++) {
    try { c.move(moves[i]); } catch { err(file, `${where}: illegal move #${i} "${moves[i]}" in ${c.fen()}`); return null; }
  }
  return c;
}

function checkArrowsMarks(file, where, s) {
  for (const a of s.arrows || []) {
    if (!Array.isArray(a) || !SQ.test(a[0]) || !SQ.test(a[1]) || (a[2] && !COLORS.has(a[2]))) err(file, `${where}: bad arrow ${JSON.stringify(a)}`);
  }
  for (const m of s.marks || []) {
    if (!Array.isArray(m) || !SQ.test(m[0]) || (m[1] && !COLORS.has(m[1]))) err(file, `${where}: bad mark ${JSON.stringify(m)}`);
  }
}

const engineJobs = [];

function validateLesson(path, unitIds) {
  const file = rel(path);
  let L;
  try { L = readJSON(path); } catch (e) { err(file, `JSON parse: ${e.message}`); return null; }
  if (L.id !== basename(path, '.json')) err(file, `id "${L.id}" must equal file name`);
  if (!L.title) err(file, 'missing title');
  if (!LEVELS.includes(L.level)) err(file, `bad level "${L.level}"`);
  if (unitIds && !unitIds.has(L.unit)) err(file, `unit "${L.unit}" has no unit file`);
  if (!Array.isArray(L.steps) || !L.steps.length) { err(file, 'steps must be a non-empty array'); return L; }
  let board = null;
  L.steps.forEach((s, i) => {
    const where = `step ${i} (${s.t})`;
    if (!STEP_TYPES.has(s.t)) { err(file, `${where}: unknown step type`); return; }
    if (s.fen !== undefined) board = checkFen(file, where, s.fen) || board;
    if (!board) { err(file, `${where}: no board position yet (first step needs a fen)`); return; }
    checkArrowsMarks(file, where, s);
    if (s.t === 'say' && !s.say) err(file, `${where}: say step needs "say"`);
    if (s.t === 'demo') {
      if (!Array.isArray(s.moves) || !s.moves.length) { err(file, `${where}: demo needs moves`); return; }
      if (s.notes && s.notes.length !== s.moves.length) err(file, `${where}: notes length ${s.notes.length} != moves ${s.moves.length}`);
      const end = playLine(file, where, board, s.moves);
      if (end) board = end;
    }
    if (s.t === 'find') {
      if (!Array.isArray(s.line) || !s.line.length) { err(file, `${where}: find needs line`); return; }
      if (!s.say) warn(file, `${where}: find without prompt`);
      const end = playLine(file, where, board, s.line);
      for (const [k, alts] of Object.entries(s.accept || {})) {
        const idx = Number(k);
        if (idx % 2 !== 0) err(file, `${where}: accept index ${k} must be a student (even) index`);
        const pre = playLine(file, where, board, s.line.slice(0, idx));
        if (pre) for (const alt of alts) { try { new Chess(pre.fen()).move(alt); } catch { err(file, `${where}: accept alt "${alt}" illegal`); } }
      }
      if (ENGINE && end) engineJobs.push({ file, where, fen: board.fen(), san: s.line[0] });
      if (end) board = end;
    }
    if (s.t === 'quiz') {
      if (!s.q || !Array.isArray(s.choices) || s.choices.length < 2) err(file, `${where}: quiz needs q and ≥2 choices`);
      else if (!Number.isInteger(s.answer) || s.answer < 0 || s.answer >= s.choices.length) err(file, `${where}: answer index out of range`);
    }
    if (s.t === 'squares') {
      if (!Array.isArray(s.answer) || !s.answer.length || s.answer.some((q) => !SQ.test(q))) err(file, `${where}: squares answer must be square names`);
    }
    if (s.t === 'play') {
      if (!GOALS.has(s.goal)) err(file, `${where}: bad goal "${s.goal}"`);
      if (board.isGameOver()) err(file, `${where}: play position is already game over`);
    }
  });
  if (L.practice && (!Array.isArray(L.practice.themes) || !L.practice.themes.length)) err(file, 'practice.themes must be a non-empty array');
  return L;
}

function validateCourse(path) {
  const file = rel(path);
  let C;
  try { C = readJSON(path); } catch (e) { err(file, `JSON parse: ${e.message}`); return null; }
  if (C.id !== basename(path, '.json')) err(file, `id "${C.id}" must equal file name`);
  for (const k of ['name', 'summary']) if (!C[k]) err(file, `missing ${k}`);
  if (!['white', 'black'].includes(C.side)) err(file, `side must be white|black`);
  if (!FAMILIES.has(C.family)) err(file, `bad family "${C.family}"`);
  if (!LEVELS.includes(C.level)) err(file, `bad level "${C.level}"`);
  if (!Array.isArray(C.lines) || !C.lines.length) { err(file, 'lines must be non-empty'); return C; }
  const ids = new Set();
  for (const group of ['lines', 'traps']) {
    for (const [i, line] of (C[group] || []).entries()) {
      const where = `${group}[${i}] ${line.id}`;
      if (!line.id || ids.has(line.id)) err(file, `${where}: missing/duplicate id`);
      ids.add(line.id);
      if (!Array.isArray(line.moves) || !line.moves.length) { err(file, `${where}: needs moves`); continue; }
      playLine(file, where, new Chess(), line.moves);
      for (const k of Object.keys(line.notes || {})) {
        if (!/^\d+$/.test(k) || Number(k) >= line.moves.length) err(file, `${where}: note key ${k} out of range`);
      }
    }
  }
  return C;
}

function validateBots(path) {
  const file = rel(path);
  let B;
  try { B = readJSON(path); } catch (e) { err(file, `JSON parse: ${e.message}`); return; }
  const cats = new Set((B.categories || []).map((c) => c.id));
  for (const c of BOT_CATS) if (!cats.has(c)) err(file, `missing category ${c}`);
  const ids = new Set();
  for (const b of B.bots || []) {
    const where = `bot ${b.id}`;
    if (!b.id || ids.has(b.id)) err(file, `${where}: missing/duplicate id`);
    ids.add(b.id);
    if (!cats.has(b.category)) err(file, `${where}: unknown category`);
    if (!Number.isFinite(b.elo)) err(file, `${where}: elo`);
    if (!b.engine) err(file, `${where}: engine params`);
    else if (b.engine.uciElo && (b.engine.uciElo < 1320 || b.engine.uciElo > 3190)) err(file, `${where}: uciElo out of 1320–3190`);
    if (b.engine?.human && !(b.engine.elo >= 250 && b.engine.elo <= 2700)) err(file, `${where}: human elo out of 250–2700`);
    for (const line of [...(b.repertoire?.white || []), ...(b.repertoire?.black || [])]) {
      const c = new Chess();
      try { for (const san of line.split(' ')) if (c.move(san).san !== san) throw new Error(`${san} is not canonical SAN`); } catch (e) { err(file, `${where}: repertoire "${line}": ${e.message}`); }
    }
    if (b.avatar && !existsSync(join(ROOT, 'public', b.avatar))) err(file, `${where}: avatar ${b.avatar} missing`);
    if (!b.chat || !Array.isArray(b.chat.intro) || !b.chat.intro.length) err(file, `${where}: chat.intro`);
  }
  if (!B.coach) err(file, 'missing coach');
}

async function runEngineChecks() {
  if (!engineJobs.length) return;
  const require = createRequire(import.meta.url);
  const enginePath = require('stockfish').findEngine('lite-single');
  const { spawn } = await import('node:child_process');
  const sf = spawn(process.execPath, [enginePath], { stdio: 'pipe' });
  let buf = '';
  let waiter = null;
  sf.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (waiter) waiter(line);
    }
  });
  const send = (cmd) => sf.stdin.write(cmd + '\n');
  const until = (pred) => new Promise((res) => { const lines = []; waiter = (l) => { lines.push(l); if (pred(l)) { waiter = null; res(lines); } }; });
  send('uci'); await until((l) => l === 'uciok');
  send('setoption name MultiPV value 1');
  const score = async (fen, moveUci) => {
    send('ucinewgame'); send(`position fen ${fen}`);
    send(moveUci ? `go depth 14 searchmoves ${moveUci}` : 'go depth 14');
    const lines = await until((l) => l.startsWith('bestmove'));
    const info = lines.filter((l) => l.startsWith('info') && / score /.test(l)).pop() || '';
    const m = info.match(/score (cp|mate) (-?\d+)/);
    const best = lines.at(-1).split(' ')[1];
    if (!m) return { best, v: 0 };
    return { best, v: m[1] === 'mate' ? (Number(m[2]) > 0 ? 100000 - Number(m[2]) : -100000 - Number(m[2])) : Number(m[2]) };
  };
  for (const job of engineJobs) {
    const c = new Chess(job.fen);
    const mv = c.move(job.san);
    if (c.isCheckmate()) continue;
    const uci = mv.from + mv.to + (mv.promotion || '');
    const top = await score(job.fen);
    if (top.best === uci) continue;
    const played = await score(job.fen, uci);
    const loss = top.v - played.v;
    const keepsMate = top.v > 90000 && played.v > 90000;
    if (loss > 60 && !keepsMate) warn(job.file, `${job.where}: engine prefers ${top.best} (${top.v}) over ${job.san} (${played.v}), loss ${loss}cp`);
  }
  sf.kill();
}

// ---- run ----
const unitDir = join(DATA, 'lessons', 'units');
const units = list(unitDir).map((p) => { try { return readJSON(p); } catch (e) { err(rel(p), e.message); return null; } }).filter(Boolean);
const unitIds = new Set(units.map((u) => u.id));
const lessonFiles = list(join(DATA, 'lessons')).filter((p) => basename(p) !== 'index.json');
const lessons = new Map();
for (const p of lessonFiles) {
  if (!wanted(p)) continue;
  const L = validateLesson(p, unitIds);
  if (L) lessons.set(L.id, L);
}
for (const u of units) {
  const where = `lessons/units/${u.id}.json`;
  if (!LEVELS.includes(u.level)) err(where, `bad level "${u.level}"`);
  for (const id of u.lessons || []) if (!existsSync(join(DATA, 'lessons', id + '.json'))) err(where, `lesson ${id} file missing`);
}
const courseFiles = list(join(DATA, 'openings', 'courses')).filter((p) => basename(p) !== 'index.json');
const courses = [];
for (const p of courseFiles) {
  if (!wanted(p)) continue;
  const C = validateCourse(p);
  if (C) courses.push(C);
}
const botsPath = join(DATA, 'bots.json');
if (existsSync(botsPath) && wanted(botsPath)) validateBots(botsPath);

function validateDrill(file, d) {
  const where = `drill ${d.id || '?'}`;
  if (!d.id || !d.title) err(file, `${where}: missing id or title`);
  if (!GOALS.has(d.goal)) err(file, `${where}: bad goal "${d.goal}"`);
  const c = checkFen(file, where, d.fen);
  if (c && c.isGameOver()) err(file, `${where}: position is already game over`);
}

const drillsPath = join(DATA, 'drills.json');
if (existsSync(drillsPath) && wanted(drillsPath)) {
  const file = rel(drillsPath);
  const D = readJSON(drillsPath);
  if (!Array.isArray(D.drills) || !D.drills.length) err(file, 'drills must be a non-empty array');
  for (const d of D.drills || []) validateDrill(file, d);
}

const beatPath = join(DATA, 'beat1500.json');
if (wanted(beatPath)) {
  const file = rel(beatPath);
  const course = readJSON(beatPath);
  const rivals = new Set(readJSON(botsPath).bots.filter((b) => b.engine.human && b.elo > 1500).map((b) => b.id));
  const ids = new Set();
  for (const d of course.skills.flatMap((s) => s.drills)) {
    validateDrill(file, d);
    if (ids.has(d.id)) err(file, `drill ${d.id}: duplicate id`);
    ids.add(d.id);
    if (!d.description || !d.tip) err(file, `drill ${d.id}: missing description or tip`);
    if (!rivals.has(d.bot)) err(file, `drill ${d.id}: "${d.bot}" is not a human bot above 1500`);
  }
  for (const id of rivals) if (!course.scouting[id]) err(file, `no scouting note for ${id}`);
  for (const id of Object.keys(course.scouting)) if (!rivals.has(id)) err(file, `scouting note for "${id}", who is not a human bot above 1500`);
}

if (ENGINE) await runEngineChecks();

if (WRITE_INDEX && !targets.length) {
  const allLessons = lessonFiles.map((p) => { try { return readJSON(p); } catch { return null; } }).filter(Boolean);
  const byId = new Map(allLessons.map((l) => [l.id, l]));
  const index = {
    units: units.sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || a.id.localeCompare(b.id)).map((u) => ({
      id: u.id, title: u.title, level: u.level, description: u.description,
      lessons: (u.lessons || []).filter((id) => byId.has(id)).map((id) => {
        const l = byId.get(id);
        return {
          id, title: l.title, level: l.level, minutes: l.minutes || 5,
          summary: l.summary || '', steps: l.steps.length, practice: !!l.practice,
          hasPlay: (l.steps || []).some((s) => s.t === 'play'),
        };
      }),
    })),
  };
  writeFileSync(join(DATA, 'lessons', 'index.json'), JSON.stringify(index));
  const allCourses = courseFiles.map((p) => { try { return readJSON(p); } catch { return null; } }).filter(Boolean);
  const cidx = allCourses.map((c) => ({
    id: c.id, name: c.name, side: c.side, eco: c.eco, family: c.family, level: c.level, popularity: c.popularity || 3,
    summary: c.summary, first: c.lines[0].moves.slice(0, 6).join(' '), lines: c.lines.length, traps: (c.traps || []).length,
  })).sort((a, b) => b.popularity - a.popularity || a.name.localeCompare(b.name));
  mkdirSync(join(DATA, 'openings', 'courses'), { recursive: true });
  writeFileSync(join(DATA, 'openings', 'courses', 'index.json'), JSON.stringify(cidx));
  console.log(`index: ${index.units.length} units, ${allLessons.length} lessons, ${cidx.length} courses`);
}

console.log(`\n${lessons.size} lessons, ${courses.length} courses checked — ${errors} errors, ${warnings} warnings`);
process.exit(errors ? 1 : 0);
