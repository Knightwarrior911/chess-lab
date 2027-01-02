// Openings: course library, course pages, Learn (guided line playback), Practice / Review (SM-2 spaced
// repetition per line), master-games Explorer and the full named-opening Catalog.
import { h, icon, toast, sheet, segmented, avatar, progressRing, formatCoachText, coachVoicePill } from '/js/ui.js';
import { Board, START_FEN } from '/js/board.js';
import { Chess } from '/js/vendor/chess.js';
import { store } from '/js/store.js';
import { voice } from '/js/voice.js';
import { sound, soundForMove } from '/js/sound.js';
import { navigate, frame, headerButton, buildPath } from '/js/router.js';
import { miniBoard } from '/js/mini.js';
import { getJSON, estimateStrength } from '/js/screens/home.js';
import { spokenSan, hints as explainHints } from '/js/explain.js';
import { loadCatalog, identify, search as searchCatalog } from '/js/catalog.js';
import { lookup, lookupWithState, summarizeExplorer, prefetch as prefetchExplorer } from '/js/explorer.js';
import { playBar, optionsSheet, moveTrail } from '/js/controls.js';
import { createPlanMode, createCoachLinePlayer } from '/js/plan.js';
import { engineQueue, evaluateWith, plyOfFen, splitUci, budget } from '/js/screens/game.js';
import { formatScore } from '/js/engine.js';

const DAY = 86400000;
const DUE_SLACK = 2 * 3600000; // a line reviewed at 9pm is due again by 7pm the next day

const FAMILIES = [
  { id: 'e4-e5', label: '1.e4 e5' },
  { id: 'sicilian', label: 'Sicilian' },
  { id: 'french', label: 'French' },
  { id: 'caro-kann', label: 'Caro-Kann' },
  { id: 'e4-other', label: 'Other 1.e4' },
  { id: 'd4-d5', label: '1.d4 d5' },
  { id: 'indian', label: 'Indian' },
  { id: 'd4-other', label: 'Other 1.d4' },
  { id: 'flank', label: 'Flank' },
];
const LEVELS = ['beginner', 'novice', 'intermediate', 'advanced', 'expert'];
const VOLUMES = [
  { id: 'A', name: 'Flank openings' },
  { id: 'B', name: 'Semi-open games' },
  { id: 'C', name: 'Open games & French' },
  { id: 'D', name: 'Closed games' },
  { id: 'E', name: 'Indian defences' },
];

// Session-scoped UI state so returning to a list keeps its filters.
const ui = {
  home: { q: '', side: 'all', family: 'all', level: 'all' },
  catalog: { q: '', volume: 'A', open: new Set() },
  learnMuted: false,
};

// ----------------------------------------------------------------- data ----

const loadIndex = async () => (await getJSON('/data/openings/courses/index.json')) || [];
const loadCourse = (id) => getJSON(`/data/openings/courses/${encodeURIComponent(id)}.json`);

async function coachAvatar() {
  return (await getJSON('/data/bots.json'))?.coach?.avatar || '/img/coach.svg';
}

/** Replays SAN moves from the start → [{fen, mv, check}] (index 0 = start position). */
function replay(sans) {
  const c = new Chess();
  const out = [{ fen: c.fen(), mv: null, check: false }];
  for (const san of sans) {
    let mv = null;
    try { mv = c.move(san); } catch { mv = null; }
    if (!mv) break;
    out.push({ fen: c.fen(), mv, check: c.inCheck() });
  }
  return out;
}

const fenCache = new Map();
function finalFen(sans) {
  const key = sans.join(' ');
  if (!fenCache.has(key)) {
    const steps = replay(sans);
    const last = steps[steps.length - 1];
    fenCache.set(key, { fen: last.fen, lastMove: last.mv ? [last.mv.from, last.mv.to] : null });
  }
  return fenCache.get(key);
}

const normSan = (s) => String(s || '').replace(/[+#!?]+$/g, '');
const sideName = (c) => (c === 'w' || c === 'white' ? 'White' : 'Black');
const shuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function moveText(sans, from = 0, to = sans.length) {
  const parts = [];
  for (let i = from; i < to; i++) {
    if (i % 2 === 0) parts.push(`${i / 2 + 1}.${sans[i]}`);
    else parts.push(i === from ? `${Math.floor(i / 2) + 1}...${sans[i]}` : sans[i]);
  }
  return parts.join(' ');
}

function fmtCount(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

function fmtDue(ms, now = Date.now()) {
  const diff = ms - now;
  if (diff <= 0) return 'now';
  if (diff < 3600000) return `in ${Math.max(1, Math.round(diff / 60000))} min`;
  if (diff < 20 * 3600000) return `in ${Math.round(diff / 3600000)} h`;
  const days = Math.round(diff / DAY);
  if (days <= 1) return 'tomorrow';
  if (days < 45) return `in ${days} days`;
  return `in ${Math.round(days / 30)} months`;
}

function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function settings() {
  return store.get('settings') || {};
}

function makeBoard(el, opts) {
  const s = settings();
  return new Board(el, { showCoords: s.coords !== false, showLegal: s.legal !== false, autoQueen: !!s.autoQueen, ...opts });
}

function playSound(step) {
  if (step?.mv) sound.play(soundForMove(step.mv, step.check));
}

// ------------------------------------------------------------- progress ----

const linePath = (cid, lid) => `openings.${cid}.lines.${lid}`;
const lineRec = (cid, lid) => store.get(linePath(cid, lid)) || null;

/** 'new' | 'seen' | 'learning' | 'due' | 'learned' */
function lineState(rec, now = Date.now()) {
  if (rec?.srs) {
    if (rec.srs.due <= now) return 'due';
    return rec.srs.reps >= 1 ? 'learned' : 'learning';
  }
  return rec?.seen ? 'seen' : 'new';
}
const STATE_LABEL = { new: 'New', seen: 'Seen', learning: 'Learning', due: 'Due', learned: 'Learned' };

function markSeen(cid, lid) {
  const rec = lineRec(cid, lid);
  if (rec?.seen) return;
  store.set(linePath(cid, lid), { ...(rec || {}), seen: true });
}

/** SM-2 update. q: 5 perfect, 3 one error, 1 two+ errors. Intervals 1d, 3d, then ×ease. */
function nextSrs(prev, q, now = Date.now()) {
  const s = prev ? { ...prev } : { reps: 0, ease: 2.5, interval: 0, due: 0 };
  const early = prev && prev.reps >= 1 && prev.due > now;
  if (q < 3) {
    s.reps = 0;
    s.interval = 1;
  } else if (early) {
    // Practising a line ahead of schedule keeps its interval: no inflated gaps from cramming.
    return { ...s, ease: Math.max(1.3, s.ease + (q === 5 ? 0 : -0.14) * 0.5) };
  } else {
    s.reps += 1;
    s.interval = s.reps === 1 ? 1 : s.reps === 2 ? 3 : Math.max(s.interval + 1, Math.round(s.interval * s.ease));
  }
  s.ease = Math.max(1.3, s.ease + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)));
  s.due = now + s.interval * DAY - DUE_SLACK;
  return s;
}

function recordLine(cid, lid, q) {
  const rec = lineRec(cid, lid) || {};
  const srs = nextSrs(rec.srs, q);
  store.set(linePath(cid, lid), { ...rec, seen: true, srs });
  return srs;
}

function courseProgress(cid, total, lineIds = null) {
  const lines = store.get(`openings.${cid}.lines`) || {};
  const now = Date.now();
  let learned = 0;
  let due = 0;
  let seen = 0;
  for (const [lid, rec] of Object.entries(lines)) {
    if (lineIds && !lineIds.has(lid)) continue;
    if (rec.seen || rec.srs) seen++;
    if (rec.srs?.reps >= 1) learned++;
    if (rec.srs?.due && rec.srs.due <= now) due++;
  }
  return { learned: Math.min(learned, total), due, seen, total, pct: total ? Math.round((Math.min(learned, total) / total) * 100) : 0 };
}

function allDue() {
  const now = Date.now();
  const out = [];
  let next = Infinity;
  for (const [cid, c] of Object.entries(store.get('openings') || {})) {
    for (const [lid, rec] of Object.entries(c?.lines || {})) {
      const due = rec?.srs?.due;
      if (!due) continue;
      if (due <= now) out.push({ cid, lid });
      else next = Math.min(next, due);
    }
  }
  return { due: out, next: next === Infinity ? null : next };
}

// --------------------------------------------------------- shared widgets ---

function stars(n, size = 12) {
  return h('span', { class: 'op-stars', 'aria-label': `Popularity ${n} of 5` },
    [1, 2, 3, 4, 5].map((i) => h('span', { class: i <= n ? 'on' : '' }, icon('star', size))));
}

function sideBadge(side) {
  return h('span', { class: `op-side op-side-${side}` }, h('span', { class: 'op-side-dot' }), side === 'white' ? 'White' : 'Black');
}

function progressBar(pct) {
  return h('div', { class: 'op-progress' }, h('div', { class: 'op-progress-fill', style: { width: `${pct}%` } }));
}

function levelLabel(l) {
  return l ? l[0].toUpperCase() + l.slice(1) : '';
}

/** Mini board rendered directly from index.json's opening moves (zero extra per-course fetches). */
function courseThumb(c, size) {
  const wrap = h('div', { class: 'op-thumb', style: { width: `${size}px`, height: `${size}px` } });
  const { fen, lastMove } = finalFen((c.first || '').split(' ').filter(Boolean));
  wrap.replaceChildren(miniBoard(fen, { orientation: c.side, size, lastMove }));
  return wrap;
}

/** Opening-puzzle slug for a course (manifest of puzzledb), or null. */
async function puzzleSlug(course) {
  const manifest = await getJSON('/data/puzzles/manifest.json');
  const slugs = (manifest?.openings || []).map((o) => o.slug);
  if (!slugs.length) return null;
  const cands = [slugify(course.name)];
  const main = course.lines?.[0]?.moves || (course.first || '').split(' ');
  const id = await identify(main.slice(0, 12));
  if (id) cands.push(slugify(id.name));
  const short = await identify(main.slice(0, 6));
  if (short) cands.push(slugify(short.name));
  let best = null;
  for (const s of slugs) {
    if (cands.some((c) => c === s || c.startsWith(`${s}-`)) && (!best || s.length > best.length)) best = s;
  }
  return best;
}

function coachBubble(avatarSrc) {
  let rawText = '';
  const av = avatar(avatarSrc, 40);
  const pill = coachVoicePill({ voice, store, getText: () => rawText, label: 'Coach Elias' });
  const unsub = voice.subscribe((st) => av.classList.toggle('speaking', st.speaking && st.text === rawText));
  const text = h('div', { class: 'op-bubble-text' });
  const kicker = h('div', { class: 'op-bubble-kicker' });
  const body = h('div', { class: 'op-bubble-body' });
  text.append(pill.el, kicker, body);
  const el = h('div', { class: 'op-bubble', dataset: { coachInline: '1' } }, av, text);
  return {
    el,
    set(k, t, kind = '') {
      rawText = t || '';
      kicker.textContent = k || '';
      kicker.hidden = !k;
      body.replaceChildren(formatCoachText(rawText));
      text.className = `op-bubble-text ${kind}`;
    },
    destroy() { pill.destroy(); unsub(); },
    get text() { return rawText; },
  };
}

// ================================================================== HOME ====

async function renderHome(root) {
  const f = frame(root, { title: 'Openings', back: false, bodyClass: 'op-home' });
  const index = await loadIndex();
  const st = ui.home;

  const input = h('input', {
    class: 'text-input op-search-input', type: 'search', placeholder: 'Search courses and 3,000+ openings',
    value: st.q, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search',
  });
  const clearBtn = h('button', { class: 'op-search-clear', 'aria-label': 'Clear search', hidden: !st.q }, icon('close', 18));
  const searchBar = h('div', { class: 'op-search' }, icon('search', 18), input, clearBtn);
  const results = h('div', { class: 'op-results' });
  const main = h('div', { class: 'op-home-main' });
  f.body.append(searchBar, results, main);

  // ---- main content
  const { due, next } = allDue();
  const started = index.filter((c) => {
    const o = store.get(`openings.${c.id}`);
    return o && (o.fav || Object.keys(o.lines || {}).length);
  });

  if (started.length || due.length) {
    main.append(h('a', { class: `card op-due ${due.length ? 'has-due' : ''}`, href: due.length ? '#/openings/review' : null },
      h('div', { class: 'op-due-icon' }, icon('refresh', 26)),
      h('div', { class: 'op-due-main' },
        h('div', { class: 'home-card-kicker' }, 'Due for review'),
        h('div', { class: 'op-due-title' }, due.length ? `${due.length} line${due.length === 1 ? '' : 's'} ready` : 'All caught up'),
        h('div', { class: 'home-card-sub' }, due.length ? 'Spaced repetition keeps your repertoire sharp' : next ? `Next review ${fmtDue(next)}` : 'Practise a line to schedule reviews')),
      due.length ? h('span', { class: 'btn btn-primary op-due-btn' }, 'Review') : null));
  }

  if (started.length) {
    main.append(h('div', { class: 'section-title' }, 'My openings'),
      h('div', { class: 'op-my' }, started
        .map((c) => ({ c, p: courseProgress(c.id, c.lines) }))
        .sort((a, b) => b.p.due - a.p.due || b.p.pct - a.p.pct)
        .map(({ c, p }) => h('a', { class: 'op-my-card', href: `#/openings/course/${c.id}` },
          courseThumb(c, 120),
          h('div', { class: 'op-my-name' }, c.name),
          progressBar(p.pct),
          h('div', { class: 'op-my-sub' }, `${p.learned}/${p.total} learned`, p.due ? h('span', { class: 'op-due-dot' }, `${p.due} due`) : null)))));
  }

  main.append(h('div', { class: 'op-links' },
    h('a', { class: 'op-link', href: '#/openings/explorer' }, h('span', { class: 'op-link-icon' }, icon('analysis', 22)), h('span', 'Explorer'), h('small', 'Master moves')),
    h('a', { class: 'op-link', href: '#/openings/catalog' }, h('span', { class: 'op-link-icon' }, icon('book', 22)), h('span', 'Catalog'), h('small', 'ECO A–E')),
    h('a', { class: 'op-link', href: '#/puzzles/custom?opening=' }, h('span', { class: 'op-link-icon' }, icon('puzzle', 22)), h('span', 'Puzzles'), h('small', 'By opening'))));

  // ---- filters
  const listTitle = h('div', { class: 'section-title' });
  const list = h('div', { class: 'op-courses' });
  const familyRow = h('div', { class: 'chip-row op-chips' });
  const levelRow = h('div', { class: 'chip-row op-chips' });
  const chipSet = (row, items, key) => {
    row.replaceChildren(...items.map((it) => h('button', {
      class: `chip${st[key] === it.id ? ' active' : ''}`,
      onclick: () => { st[key] = it.id; chipSet(row, items, key); renderList(); },
    }, it.label)));
  };
  chipSet(familyRow, [{ id: 'all', label: 'All families' }, ...FAMILIES], 'family');
  chipSet(levelRow, [{ id: 'all', label: 'All levels' }, ...LEVELS.filter((l) => index.some((c) => c.level === l)).map((l) => ({ id: l, label: levelLabel(l) }))], 'level');
  main.append(
    h('div', { class: 'section-title' }, 'Courses'),
    segmented([{ value: 'all', label: 'All' }, { value: 'white', label: 'For White' }, { value: 'black', label: 'For Black' }], st.side, (v) => { st.side = v; renderList(); }),
    familyRow, levelRow, listTitle, list);

  function courseCard(c) {
    const p = courseProgress(c.id, c.lines);
    return h('a', { class: 'card op-course', href: `#/openings/course/${c.id}` },
      courseThumb(c, 84),
      h('div', { class: 'op-course-main' },
        h('div', { class: 'op-course-name' }, c.name),
        h('div', { class: 'op-course-meta' }, sideBadge(c.side), h('span', { class: 'op-eco' }, c.eco), stars(c.popularity || 0)),
        h('div', { class: 'op-course-sub' }, `${levelLabel(c.level)} · ${c.lines} lines${c.traps ? ` · ${c.traps} trap${c.traps === 1 ? '' : 's'}` : ''}`),
        p.seen ? h('div', { class: 'op-course-prog' }, progressBar(p.pct), h('span', `${p.learned}/${p.total}`), p.due ? h('span', { class: 'op-due-dot' }, `${p.due} due`) : null) : null));
  }

  function renderList() {
    const rows = index
      .filter((c) => (st.side === 'all' || c.side === st.side) && (st.family === 'all' || c.family === st.family) && (st.level === 'all' || c.level === st.level))
      .sort((a, b) => (b.popularity || 0) - (a.popularity || 0) || a.name.localeCompare(b.name));
    listTitle.textContent = `${rows.length} course${rows.length === 1 ? '' : 's'}`;
    list.replaceChildren(...(rows.length ? rows.map(courseCard) : [h('div', { class: 'card empty-state op-empty' },
      h('div', { class: 'muted' }, 'No courses match these filters.'),
      h('button', { class: 'btn btn-secondary', onclick: () => { st.side = 'all'; st.family = 'all'; st.level = 'all'; navigate('/openings'); } }, 'Clear filters'))]));
  }
  renderList();

  // ---- search
  let searchSeq = 0;
  async function runSearch() {
    const q = input.value.trim();
    st.q = input.value;
    clearBtn.hidden = !q;
    main.hidden = !!q;
    if (!q) { results.replaceChildren(); return; }
    const seq = ++searchSeq;
    const ql = q.toLowerCase();
    const rank = (c) => {
      const name = c.name.toLowerCase();
      if (name.startsWith(ql)) return 4;
      if (name.includes(ql)) return 3;
      if (c.eco.toLowerCase().includes(ql) || c.family.includes(ql)) return 2;
      return String(c.summary || '').toLowerCase().includes(ql) ? 1 : 0;
    };
    const courses = index.map((c) => [c, rank(c)]).filter(([, r]) => r > 0)
      .sort((a, b) => b[1] - a[1] || (b[0].popularity || 0) - (a[0].popularity || 0)).map(([c]) => c);
    const cat = await searchCatalog(q);
    if (seq !== searchSeq) return;
    const total = cat.length;
    const shown = cat.slice(0, 60);
    results.replaceChildren(
      h('div', { class: 'section-title' }, `Courses (${courses.length})`),
      courses.length ? h('div', { class: 'op-courses' }, courses.map(courseCard)) : h('div', { class: 'muted op-none' }, 'No course matches — try the catalog results below.'),
      h('div', { class: 'section-title' }, `All named openings (${total})`),
      total ? h('div', { class: 'list' }, shown.map(catalogRow)) : h('div', { class: 'muted op-none' }, 'No named opening matches.'),
      ...(total > shown.length ? [h('a', { class: 'btn btn-ghost btn-block', href: `#${buildPath('/openings/catalog', { q })}` }, `See all ${total} in the catalog`)] : []));
  }
  let deb = 0;
  input.addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(runSearch, 160); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
  clearBtn.addEventListener('click', () => { input.value = ''; runSearch(); input.focus(); });
  if (st.q) runSearch();

  return () => { clearTimeout(deb); };
}

function catalogRow(e) {
  const [fam, ...rest] = e.name.split(':');
  return h('a', { class: 'list-item op-cat-row', href: `#${buildPath('/openings/explorer', { moves: e.moves.join(' ') })}` },
    h('span', { class: 'op-eco-tag' }, e.eco),
    h('div', { style: { minWidth: 0, flex: 1 } },
      h('div', { class: 'list-item-title' }, rest.length ? rest.join(':').trim() : fam),
      h('div', { class: 'list-item-sub op-ellipsis' }, rest.length ? `${fam} · ${moveText(e.moves)}` : moveText(e.moves))),
    h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
}

// ================================================================ COURSE ====

async function renderCourse(root, params) {
  const course = await loadCourse(params.id);
  if (!course) return notFound(root, 'Course not found');
  const cid = course.id;
  const favBtn = headerButton('star', () => {
    const fav = !store.get(`openings.${cid}.fav`);
    store.set(`openings.${cid}.fav`, fav);
    favBtn.classList.toggle('op-fav-on', fav);
    toast(fav ? 'Added to My openings' : 'Removed from My openings');
  }, 'Favourite');
  favBtn.classList.toggle('op-fav-on', !!store.get(`openings.${cid}.fav`));
  const f = frame(root, { title: course.name, back: '/openings', right: [favBtn], bodyClass: 'op-course-page' });
  const lines = course.lines || [];
  const traps = course.traps || [];
  const lineIds = new Set(lines.map((l) => l.id));
  const main = lines[0];
  const prog = courseProgress(cid, lines.length, lineIds);
  const cleanups = [];

  // ---- hero
  const mf = finalFen(main?.moves || []);
  f.body.append(h('div', { class: 'op-hero' },
    miniBoard(mf.fen, { orientation: course.side, size: 112, lastMove: mf.lastMove }),
    h('div', { class: 'op-hero-main' },
      h('div', { class: 'op-hero-name' }, course.name),
      h('div', { class: 'op-course-meta' }, sideBadge(course.side), h('span', { class: 'op-eco' }, course.eco)),
      h('div', { class: 'op-course-meta' }, h('span', { class: 'pill' }, levelLabel(course.level)), stars(course.popularity || 0, 13)),
      h('div', { class: 'op-hero-prog' }, progressBar(prog.pct), h('span', `${prog.learned}/${prog.total} lines learned`)))));

  // ---- primary actions
  const firstLine = lines.find((l) => lineState(lineRec(cid, l.id)) === 'new') || lines.find((l) => lineState(lineRec(cid, l.id)) === 'seen') || main;
  f.body.append(h('div', { class: 'grid-2 op-actions-main' },
    h('button', { class: 'btn btn-primary', onclick: () => firstLine && navigate(`/openings/learn/${cid}/${firstLine.id}`) }, icon('book', 20), 'Learn'),
    h('button', { class: 'btn btn-primary', onclick: () => navigate(`/openings/practice/${cid}`) }, icon('refresh', 20), prog.due ? `Practice (${prog.due})` : 'Practice')));

  const puzzleItem = h('a', { class: 'list-item', href: '#/puzzles/custom?opening=' },
    h('span', { class: 'op-li-icon' }, icon('puzzle', 20)),
    h('div', h('div', { class: 'list-item-title' }, 'Opening puzzles'), h('div', { class: 'list-item-sub' }, 'Tactics from games in this opening')),
    h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
  puzzleSlug(course).then((slug) => {
    if (slug) puzzleItem.setAttribute('href', `#/puzzles/custom?opening=${encodeURIComponent(slug)}`);
    else puzzleItem.querySelector('.list-item-sub').textContent = 'Browse puzzles by opening';
  }).catch(() => {});

  const gamesSection = h('div');
  f.body.append(h('div', { class: 'list op-actions-list' },
    h('a', { class: 'list-item op-spar-cta', href: `#/openings/spar/${cid}` },
      h('span', { class: 'op-li-icon op-spar-icon' }, icon('target', 20)),
      h('div',
        h('div', { class: 'list-item-title' }, 'Handle off-book surprises'),
        h('div', { class: 'list-item-sub' }, 'Coach throws unexpected replies so you never get bamboozled')),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 18))),
    h('a', { class: 'list-item', href: `#${buildPath('/play', { coach: 1, moves: (main?.moves || []).slice(0, 6).join(' '), from: course.name, color: course.side })}` },
      h('span', { class: 'op-li-icon' }, icon('coach', 20)),
      h('div', h('div', { class: 'list-item-title' }, 'Play this opening with Coach Elias'), h('div', { class: 'list-item-sub' }, 'Live move explanations from this opening')),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 18))),
    h('button', { class: 'list-item op-li-btn', onclick: () => playVsBotSheet(course) },
      h('span', { class: 'op-li-icon' }, icon('bot', 20)),
      h('div', h('div', { class: 'list-item-title' }, 'Play from here vs a bot'), h('div', { class: 'list-item-sub' }, 'Start a game after the opening moves')),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 18))),
    h('button', { class: 'list-item op-li-btn', onclick: () => { showModelGames(); gamesSection.scrollIntoView({ behavior: 'smooth', block: 'start' }); } },
      h('span', { class: 'op-li-icon' }, icon('trophy', 20)),
      h('div', h('div', { class: 'list-item-title' }, 'Model games'), h('div', { class: 'list-item-sub' }, 'Master games in this opening')),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 18))),
    puzzleItem,
    h('a', { class: 'list-item', href: `#${buildPath('/openings/explorer', { moves: (main?.moves || []).slice(0, 8).join(' ') })}` },
      h('span', { class: 'op-li-icon' }, icon('analysis', 20)),
      h('div', h('div', { class: 'list-item-title' }, 'Open in Explorer'), h('div', { class: 'list-item-sub' }, 'What masters play in this position')),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 18)))));

  // ---- about
  f.body.append(h('div', { class: 'section-title' }, 'About'), h('div', { class: 'card op-prose' }, h('p', course.summary)));
  if (course.history) {
    const hist = h('p', { class: 'op-clamp' }, course.history);
    const more = h('button', { class: 'op-more', onclick: () => { const open = hist.classList.toggle('op-clamp'); more.textContent = open ? 'Read more' : 'Show less'; } }, 'Read more');
    f.body.append(h('div', { class: 'section-title' }, 'History'), h('div', { class: 'card op-prose' }, hist, more));
  }

  // ---- ideas
  if (course.ideas) {
    const ideaList = h('ul', { class: 'op-bullets' });
    const showIdeas = (side) => ideaList.replaceChildren(...(course.ideas[side] || []).map((t) => h('li', t)));
    showIdeas(course.side);
    f.body.append(h('div', { class: 'section-title' }, 'Key ideas'), h('div', { class: 'card op-prose' },
      segmented([{ value: 'white', label: 'White' }, { value: 'black', label: 'Black' }], course.side, showIdeas), ideaList));
  }

  // ---- structure + key squares (interactive switcher across ALL lines & traps!)
  const structItems = [
    ...lines.map((l) => ({ id: l.id, name: l.name, moves: l.moves || [], idea: l.idea || course.structure || '', kind: 'line' })),
    ...traps.map((t) => ({ id: t.id, name: `Trap: ${t.name}`, moves: t.moves || [], idea: t.explain || '', kind: 'trap' })),
  ];
  if (structItems.length) {
    const boardEl = h('div', { class: 'op-struct-board' });
    const keys = course.keySquares || [];
    const ideaEl = h('p', { class: 'op-struct-idea' });
    const movesEl = h('div', { class: 'op-struct-moves muted' });
    const chipBar = h('div', { class: 'chip-row op-chips' });
    let activeIdx = 0;

    const board = makeBoard(boardEl, { fen: mf.fen, orientation: course.side, interactive: 'none' });
    const showStruct = (idx) => {
      activeIdx = idx;
      const it = structItems[idx];
      const pos = finalFen(it.moves);
      board.setPosition(pos.fen, { animate: true, lastMove: pos.lastMove });
      board.setMarks(keys.map((square) => ({ square, color: 'y' })));
      ideaEl.textContent = it.idea || course.structure || '';
      ideaEl.hidden = !ideaEl.textContent;
      movesEl.textContent = moveText(it.moves);
      chipBar.replaceChildren(...structItems.map((x, k) => h('button', {
        type: 'button',
        class: `chip${k === activeIdx ? ' active' : ''}`,
        onclick: () => showStruct(k),
      }, x.name)));
    };
    const card = h('div', { class: 'card op-prose op-struct' },
      structItems.length > 1 ? chipBar : null,
      boardEl,
      movesEl,
      keys.length ? h('div', { class: 'op-keys' }, h('span', { class: 'muted' }, 'Key squares'), keys.map((sq) => h('button', { class: 'chip op-key', onclick: () => board.pulse(sq) }, sq))) : null,
      ideaEl,
      course.structure && structItems[0]?.idea && structItems[0].idea !== course.structure ? h('p', { class: 'muted', style: { fontSize: '13px' } }, course.structure) : null);
    f.body.append(h('div', { class: 'section-title' }, 'Structure by line'), card);
    showStruct(0);
    cleanups.push(() => board.destroy());
  }

  // ---- lines (with a mini-board diagram for EVERY line!)
  const now = Date.now();
  function lineSnippet(l, all) {
    // Show where this line departs from the others rather than the shared opening moves.
    let div = 0;
    for (const o of all) {
      if (o === l) continue;
      let k = 0;
      while (k < l.moves.length && k < o.moves.length && l.moves[k] === o.moves[k]) k++;
      div = Math.max(div, k);
    }
    const from = Math.max(0, Math.min(div, l.moves.length - 1) - 1);
    const to = Math.min(l.moves.length, from + 8);
    return `${from ? '… ' : ''}${moveText(l.moves, from, to)}${to < l.moves.length ? ' …' : ''}`;
  }
  f.body.append(h('div', { class: 'section-title' }, `Lines (${lines.length})`), h('div', { class: 'list' }, lines.map((l, i) => {
    const rec = lineRec(cid, l.id);
    const state = lineState(rec, now);
    const sub = state === 'learned' || state === 'learning' ? `Next review ${fmtDue(rec.srs.due, now)}` : (l.idea || lineSnippet(l, lines));
    const lf = finalFen(l.moves || []);
    return h('div', { class: 'list-item op-line' },
      h('a', { class: 'op-line-main', href: `#/openings/learn/${cid}/${l.id}` },
        miniBoard(lf.fen, { orientation: course.side, size: 52, lastMove: lf.lastMove }),
        h('div', { style: { minWidth: 0, flex: 1 } },
          h('div', { class: 'list-item-title' }, `${i + 1}. ${l.name}`),
          h('div', { class: 'list-item-sub op-ellipsis' }, sub)),
        h('span', { class: `op-state op-state-${state}` }, STATE_LABEL[state])),
      h('button', { class: 'op-line-drill', 'aria-label': `Practice ${l.name}`, onclick: () => navigate(`/openings/practice/${cid}?line=${encodeURIComponent(l.id)}`) }, icon('refresh', 18)));
  })));

  // ---- traps (with a mini-board diagram for EVERY trap!)
  if (traps.length) {
    f.body.append(h('div', { class: 'section-title' }, `Traps (${traps.length})`), h('div', { class: 'list' }, traps.map((t) => {
      const tf = finalFen(t.moves || []);
      return h('a', { class: 'list-item', href: `#/openings/learn/${cid}/${t.id}` },
        miniBoard(tf.fen, { orientation: course.side, size: 52, lastMove: tf.lastMove }),
        h('div', { style: { minWidth: 0, flex: 1 } },
          h('div', { class: 'list-item-title' }, t.name),
          h('div', { class: 'list-item-sub op-clamp2' }, t.explain || moveText(t.moves))),
        h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
    })));
  }

  // ---- plans
  if (course.plans && (course.plans.white?.length || course.plans.black?.length)) {
    const sides = course.side === 'white' ? ['white', 'black'] : ['black', 'white'];
    f.body.append(h('div', { class: 'section-title' }, 'Plans'), h('div', { class: 'card op-prose' }, sides.filter((s) => course.plans[s]?.length).map((s) => [
      h('div', { class: 'op-sub-title' }, sideBadge(s), s === course.side ? h('span', { class: 'muted' }, 'your side') : null),
      h('ul', { class: 'op-bullets' }, course.plans[s].map((t) => h('li', t))),
    ])));
  }

  // ---- mistakes
  if (course.mistakes?.length) {
    f.body.append(h('div', { class: 'section-title' }, 'Common mistakes'), h('div', { class: 'card op-prose' },
      h('ul', { class: 'op-bullets op-bullets-warn' }, course.mistakes.map((t) => h('li', t)))));
  }

  // ---- model games
  f.body.append(h('div', { class: 'section-title' }, 'Model games'), gamesSection);
  let gamesLoaded = false;
  const loadBtn = h('button', { class: 'btn btn-secondary btn-block', onclick: () => showModelGames() }, 'Find master games');
  gamesSection.append(loadBtn);
  async function showModelGames() {
    if (gamesLoaded) return;
    gamesLoaded = true;
    gamesSection.replaceChildren(h('div', { class: 'card muted op-loading' }, 'Searching master games…'));
    const games = await findModelGames(course);
    if (!gamesSection.isConnected) return;
    if (!games.length) {
      gamesSection.replaceChildren(h('div', { class: 'card muted' }, 'No master games in the library match this opening yet.'));
      return;
    }
    let shown = 0;
    const listEl = h('div', { class: 'list' });
    const moreBtn = h('button', { class: 'btn btn-ghost btn-block', onclick: () => more() });
    const more = () => {
      listEl.append(...games.slice(shown, shown + 15).map(modelGameRow));
      shown = Math.min(games.length, shown + 15);
      moreBtn.hidden = shown >= games.length;
      moreBtn.textContent = `Show more (${games.length - shown})`;
    };
    gamesSection.replaceChildren(h('div', { class: 'op-games-note muted' }, `${games.length} game${games.length === 1 ? '' : 's'} — tap to guess the master's moves`), listEl, moreBtn);
    more();
  }

  f.body.append(h('div', { class: 'op-bottom-pad' }));
  return () => cleanups.forEach((fn) => fn());
}

function ecoInRange(eco, range) {
  if (!eco || !range) return false;
  return String(range).split(/[,;]\s*/).some((part) => {
    const [a, b = a] = part.split(/[-\u2013]/).map((s) => s.trim());
    return eco >= a && eco <= b;
  });
}

let masterGamesPoolPromise = null;
function loadMasterGamesPool() {
  if (!masterGamesPoolPromise) {
    masterGamesPoolPromise = (async () => {
      const idx = (await getJSON('/data/masters/index.json')) || [];
      return Promise.all(idx.map(async (col) => ({ col, games: (await getJSON(`/data/masters/${col.file}`)) || [] })));
    })().catch((e) => {
      masterGamesPoolPromise = null;
      throw e;
    });
  }
  return masterGamesPoolPromise;
}

async function findModelGames(course) {
  const files = await loadMasterGamesPool();
  const prefixes = [...(course.lines || []), ...(course.traps || [])].map((l) => l.moves.slice(0, Math.min(l.moves.length, 8)).join(' '));
  const first4 = (course.lines?.[0]?.moves || (course.first || '').split(' ')).slice(0, 4).join(' ');
  const nameKey = course.name.split(':')[0].toLowerCase();
  const seen = new Set();
  const out = [];
  for (const { col, games } of files) {
    for (const g of games) {
      if (!g?.moves) continue;
      const mv = g.moves;
      let score = 0;
      for (const p of prefixes) if (p && (mv === p || mv.startsWith(`${p} `))) score = Math.max(score, 3);
      if (!score && ecoInRange(g.eco, course.eco) && (mv === first4 || mv.startsWith(`${first4} `))) score = 2;
      if (!score && g.opening && g.opening.toLowerCase().startsWith(nameKey) && ecoInRange(g.eco, course.eco)) score = 1;
      if (!score) continue;
      const key = `${g.white}|${g.black}|${g.year}|${mv.slice(0, 80)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...g, col: col.id, score });
    }
  }
  return out.sort((a, b) => b.score - a.score || (b.year || 0) - (a.year || 0));
}

function shortName(n) {
  return String(n || '?').split(',')[0].trim();
}

function modelGameRow(g) {
  return h('div', { class: 'list-item op-game' },
    h('a', { class: 'op-game-main', href: `#/masters/${encodeURIComponent(g.col)}/${encodeURIComponent(g.id)}` },
      h('span', { class: 'op-game-result' }, g.result === '1/2-1/2' ? '½' : g.result || '*'),
      h('div', { style: { minWidth: 0 } },
        h('div', { class: 'list-item-title op-ellipsis' }, `${shortName(g.white)} – ${shortName(g.black)}`),
        h('div', { class: 'list-item-sub op-ellipsis' }, [g.event, g.year, g.eco].filter(Boolean).join(' · ')))),
    h('a', { class: 'op-line-drill', 'aria-label': 'Open in analysis', href: `#${buildPath('/analysis', { moves: g.moves })}` }, icon('analysis', 18)));
}

async function playVsBotSheet(course) {
  const data = await getJSON('/data/bots.json');
  const bots = (data?.bots || []).filter((b) => b.category !== 'legends').sort((a, b) => a.elo - b.elo);
  if (!bots.length) { toast('Bots are unavailable', { kind: 'bad' }); return; }
  const cats = Object.fromEntries((data.categories || []).map((c) => [c.id, c.name]));
  const target = estimateStrength() || store.get('coach.playRating') || 800;
  let bi = bots.reduce((best, b, i) => (Math.abs(b.elo - target) < Math.abs(bots[best].elo - target) ? i : best), 0);
  const lines = course.lines || [];
  let line = lines[0];
  let plies = Math.min(line.moves.length, 12);

  const botView = h('div', { class: 'op-bot' });
  const range = h('input', { class: 'range', type: 'range', min: 0, max: bots.length - 1, step: 1, value: bi });
  const renderBot = () => {
    const b = bots[bi];
    botView.replaceChildren(avatar(b.avatar, 52), h('div', { style: { flex: 1, minWidth: 0 } },
      h('div', { class: 'op-bot-name' }, `${b.name} `, h('span', { class: 'muted' }, `(${b.elo})`)),
      h('div', { class: 'list-item-sub' }, `${cats[b.category] || b.category}${b.style ? ` · ${b.style}` : ''}`)));
    range.value = bi;
  };
  range.addEventListener('input', () => { bi = Number(range.value); renderBot(); });
  const step = (d) => { bi = Math.max(0, Math.min(bots.length - 1, bi + d)); renderBot(); };

  const lineChips = h('div', { class: 'chip-row op-chips' });
  const pliesRange = h('input', { class: 'range', type: 'range', min: 1, step: 1 });
  const pliesLabel = h('div', { class: 'op-plies-label' });
  const renderLine = () => {
    lineChips.replaceChildren(...lines.map((l) => h('button', { class: `chip${l === line ? ' active' : ''}`, onclick: () => { line = l; plies = Math.min(l.moves.length, 12); renderLine(); } }, l.name)));
    pliesRange.max = line.moves.length;
    pliesRange.value = plies;
    pliesLabel.textContent = moveText(line.moves, 0, plies);
  };
  pliesRange.addEventListener('input', () => { plies = Number(pliesRange.value); pliesLabel.textContent = moveText(line.moves, 0, plies); });
  renderBot();
  renderLine();

  const s = sheet({
    title: 'Play from here',
    body: h('div', { class: 'stack op-sheet' },
      h('div', { class: 'field-label' }, 'Opponent'),
      botView,
      h('div', { class: 'row' }, h('button', { class: 'btn btn-secondary op-step', onclick: () => step(-1) }, '−'), range, h('button', { class: 'btn btn-secondary op-step', onclick: () => step(1) }, '+')),
      h('div', { class: 'field-label' }, 'Line'),
      lineChips,
      h('div', { class: 'field-label' }, 'Start after'),
      pliesRange,
      pliesLabel,
      h('div', { class: 'muted op-small' }, `You play ${sideName(course.side)}.`)),
    actions: [{
      label: 'Play', kind: 'primary', onClick: () => {
        s.close();
        navigate(buildPath('/play', { bot: bots[bi].id, moves: line.moves.slice(0, plies).join(' '), from: course.name, color: course.side }));
      },
    }],
  });
}

function notFound(root, text) {
  const f = frame(root, { title: 'Openings', back: '/openings' });
  f.body.append(h('div', { class: 'empty-state op-empty-page' }, h('h2', text), h('a', { class: 'btn btn-primary', href: '#/openings' }, 'All openings')));
}

// ================================================================= LEARN ====

function findLine(course, id) {
  const l = (course.lines || []).find((x) => x.id === id);
  if (l) return { ...l, kind: 'line' };
  const t = (course.traps || []).find((x) => x.id === id);
  return t ? { ...t, kind: 'trap' } : null;
}

/** Board, a strip under it and a scrolling panel; each screen appends its own controls to `body`. */
function boardScreen(root, { title, back, right = [], strip = h('div', { class: 'op-strip' }) }) {
  const { body } = frame(root, { title, back, right, bodyClass: 'op-play' });
  const boardEl = h('div', { class: 'op-board' });
  const panel = h('div', { class: 'op-panel' });
  body.append(h('div', { class: 'op-board-wrap' }, boardEl), strip, panel);
  return { body, boardEl, strip, panel };
}

function renderStrip(strip, sans, ply, onJump) {
  strip.replaceChildren(...sans.flatMap((san, i) => [
    i % 2 === 0 ? h('span', { class: 'op-strip-num' }, `${i / 2 + 1}.`) : null,
    h('button', { class: `op-strip-move${i === ply - 1 ? ' active' : ''}${i >= ply ? ' future' : ''}`, onclick: onJump ? () => onJump(i + 1) : null }, san),
  ].filter(Boolean)));
  const active = strip.querySelector('.active');
  if (active) strip.scrollLeft = Math.max(0, active.offsetLeft - strip.clientWidth / 2 + active.offsetWidth / 2);
  else strip.scrollLeft = 0;
}

async function renderLearn(root, params) {
  const course = await loadCourse(params.id);
  if (!course) return notFound(root, 'Course not found');
  const line = findLine(course, params.line);
  if (!line) return notFound(root, 'Line not found');
  const cid = course.id;
  const steps = replay(line.moves);
  const n = steps.length - 1;
  const sans = steps.slice(1).map((s) => s.mv.san);
  const coach = await coachAvatar();
  const studentColor = course.side === 'white' ? 'w' : 'b';

  const muteBtn = headerButton(ui.learnMuted ? 'volume-off' : 'volume', () => {
    ui.learnMuted = !ui.learnMuted;
    muteBtn.replaceChildren(icon(ui.learnMuted ? 'volume-off' : 'volume'));
    if (ui.learnMuted) voice.stop(); else speak(bubble.text);
  }, 'Coach voice');
  const planBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Plan moves', title: 'Plan mode' }, icon('compass', 20));
  const flipBtn = headerButton('flip', () => board.flip(), 'Flip board');
  const scr = boardScreen(root, { title: line.name, back: `/openings/course/${cid}`, right: [planBtn, flipBtn, muteBtn] });
  const board = makeBoard(scr.boardEl, { orientation: course.side, interactive: 'none' });
  const plan = createPlanMode({
    board,
    screenEl: root.firstElementChild,
    onEnter: () => { pause(); },
    onChange: (on) => { planBtn.classList.toggle('plan-active', on); },
    getState: () => ({
      fen: steps[ply]?.fen || START_FEN,
      lastMove: ply > 0 ? [steps[ply].mv.from, steps[ply].mv.to] : null,
    }),
  });
  planBtn.onclick = () => plan.toggle();
  const bubble = coachBubble(coach);
  const endActions = h('div', { class: 'op-end-actions' });
  const summaryEl = h('div');
  scr.panel.append(bubble.el, endActions, summaryEl);

  let ply = 0;
  let token = 0;
  let playing = false;
  let timer = 0;
  let finished = false;

  const playBtn = h('button', { class: 'op-ctl op-ctl-main', 'aria-label': 'Autoplay', onclick: () => (playing ? pause() : play()) }, icon('play'));
  const btn = (name, label, fn) => h('button', { class: 'op-ctl', 'aria-label': label, onclick: fn }, icon(name));
  scr.body.append(plan.el, h('div', { class: 'op-controls' },
    btn('first', 'Start', () => jump(0)),
    btn('prev', 'Previous move', () => jump(ply - 1)),
    playBtn,
    btn('next', 'Next move', () => { pause(); forward(); }),
    btn('last', 'End', () => jump(n))));

  function speak(text) {
    if (!text) return Promise.resolve();
    if (ui.learnMuted) return voice.readPause(text, { inline: true, minMs: 1400, msPerWord: 260, maxMs: 5500 });
    return voice.readPause(text, { inline: true });
  }

  function noteFor(p) {
    // p = number of plies played; the note keyed by ply index p-1 belongs to the move just made.
    if (p === 0) {
      return { k: line.kind === 'trap' ? 'Trap' : `${sideName(course.side)} repertoire`, t: line.kind === 'trap' ? `Watch how the ${line.name} unfolds. ${line.moves.length} moves.` : line.idea || `Let's learn the ${line.name}.`, speakIt: true };
    }
    const san = sans[p - 1];
    const color = (p - 1) % 2 === 0 ? 'w' : 'b';
    const label = `${Math.floor((p - 1) / 2) + 1}${color === 'w' ? '.' : '...'} ${san}`;
    const note = line.notes?.[String(p - 1)];
    if (note) return { k: label, t: note, speakIt: true };
    return { k: label, t: `${sideName(color)} plays ${spokenSan(san, color)}.`, speakIt: true, generic: true };
  }

  function show(p, { say = false } = {}) {
    const nt = noteFor(p);
    bubble.set(nt.k, nt.t, nt.generic ? 'op-generic' : '');
    renderStrip(scr.strip, sans, p, (to) => jump(to));
    if (p === 0 && course.keySquares?.length) {
      board.setMarks(course.keySquares.map((square) => ({ square, color: 'y' })));
    } else {
      board.setMarks([]);
    }
    endActions.replaceChildren();
    summaryEl.replaceChildren();
    const wrap = p === n ? showEnd() : '';
    // Prefetch upcoming 3 move notes so neural voice plays with zero buffering lag.
    if (!ui.learnMuted) {
      for (let k = p + 1; k <= Math.min(n, p + 3); k++) {
        const upcoming = noteFor(k);
        if (upcoming?.t) voice.prefetch(upcoming.t);
      }
    }
    return say ? speak(wrap ? `${nt.t} ${wrap}` : nt.t) : Promise.resolve();
  }

  /** End-of-line card + actions; returns the wrap-up text to speak. */
  function showEnd() {
    if (!finished) {
      finished = true;
      if (line.kind === 'line') markSeen(cid, line.id);
    }
    const list = line.kind === 'line' ? course.lines || [] : course.traps || [];
    const nextItem = list[list.findIndex((x) => x.id === line.id) + 1];
    const wrap = line.kind === 'trap' ? line.explain : line.idea;
    if (wrap) summaryEl.append(h('div', { class: 'op-summary-card' }, h('div', { class: 'op-bubble-kicker' }, line.kind === 'trap' ? 'Why it works' : 'The idea'), wrap));
    endActions.append(
      line.kind === 'line'
        ? h('button', { class: 'btn btn-primary', onclick: () => navigate(`/openings/practice/${cid}?line=${encodeURIComponent(line.id)}`) }, 'Practice this line')
        : h('button', { class: 'btn btn-primary', onclick: () => jump(0) }, 'Watch again'),
      nextItem
        ? h('button', { class: 'btn btn-secondary', onclick: () => navigate(`/openings/learn/${cid}/${nextItem.id}`, { replace: true }) }, line.kind === 'line' ? 'Next line' : 'Next trap')
        : h('button', { class: 'btn btn-secondary', onclick: () => navigate(`/openings/course/${cid}`) }, 'Course'));
    return wrap || '';
  }

  async function forward() {
    if (ply >= n) return false;
    const tk = ++token;
    const step = steps[ply + 1];
    const mine = step.mv.color === studentColor;
    board.setArrows([{ from: step.mv.from, to: step.mv.to, color: mine ? 'g' : 'b' }]);
    await sleep(playing ? 650 : 450);
    if (tk !== token) return false;
    board.setArrows([]);
    board.playMove({ from: step.mv.from, to: step.mv.to, promotion: step.mv.promotion });
    playSound(step);
    ply++;
    const spoken = show(ply, { say: true });
    if (playing) {
      await spoken;
      if (tk !== token || !playing) return true;
      if (ply >= n) { pause(); return true; }
      timer = setTimeout(() => { if (tk === token && playing) forward(); }, 450);
    }
    return true;
  }

  function jump(to) {
    pause();
    to = Math.max(0, Math.min(n, to));
    ++token;
    voice.stop();
    board.setArrows([]);
    const step = steps[to];
    board.setPosition(step.fen, { animate: Math.abs(to - ply) === 1, lastMove: step.mv ? [step.mv.from, step.mv.to] : null });
    if (to === ply + 1) playSound(step);
    ply = to;
    show(ply);
  }

  function play() {
    if (ply >= n) jump(0);
    playing = true;
    playBtn.replaceChildren(icon('pause'));
    voice.stop();
    forward();
  }
  function pause() {
    playing = false;
    clearTimeout(timer);
    playBtn.replaceChildren(icon('play'));
  }

  // Speak the intro, then autoplay the line (chess.com lesson style); any control tap takes over.
  const introToken = token;
  show(0, { say: true }).then(() => sleep(400)).then(() => {
    if (introToken === token && ply === 0 && !playing) play();
  });

  return () => {
    ++token;
    pause();
    plan.destroy();
    bubble.destroy();
    voice.stop();
    board.destroy();
  };
}

// ======================================================= PRACTICE ENGINE ====

/**
 * Drill a queue of lines. items: [{course, line}] — student plays course.side from memory.
 * Returns cleanup.
 */
async function practiceSession(root, { title, back, items: initialItems }) {
  const coach = await coachAvatar();
  let board = null;
  const flip = () => board.flip();
  const flipBtn = headerButton('flip', flip, 'Flip board');
  const muteBtn = headerButton(ui.learnMuted ? 'volume-off' : 'volume', () => {
    ui.learnMuted = !ui.learnMuted;
    muteBtn.replaceChildren(icon(ui.learnMuted ? 'volume-off' : 'volume'));
    if (ui.learnMuted) voice.stop(); else if (bubble.text) voice.speak(bubble.text, { inline: true });
  }, 'Coach voice');
  const status = h('div', { class: 'op-status' });
  const scr = boardScreen(root, { title, back, right: [flipBtn, muteBtn], strip: status });
  board = makeBoard(scr.boardEl, { interactive: 'none', onMove: (m) => onMove(m) });
  const canMove = () => steps.length > 0 && !busy && !doneLine && isStudentPly(idx);
  const trail = moveTrail({
    board,
    canBrowse: () => canMove() || doneLine,
    onView: (live) => { board.setInteractive(live && canMove() ? item.course.side : 'none'); syncBar(); },
  });
  const plan = createPlanMode({
    board,
    screenEl: root.firstElementChild,
    onChange: () => syncBar(),
    getState: () => (steps.length ? {
      fen: trail.live ? steps[idx].fen : trail.fen,
      lastMove: trail.last,
      canCommit: trail.live && canMove(),
      commitColor: sColor,
      onCommit: (mv) => { if (board.playMove(mv, { animate: true })) onMove(mv); },
    } : null),
  });
  const bubble = coachBubble(coach);
  const actions = h('div', { class: 'op-end-actions' });
  scr.panel.append(bubble.el, actions);
  const bar = playBar({
    plan,
    options: () => optionsSheet({
      buttons: [
        { icon: 'refresh', label: 'Restart line', run: () => startItem(cur) },
        { icon: 'next', label: 'Skip line', disabled: doneLine, run: () => skip() },
      ],
      flip,
      meta: item ? `${item.course.name} · ${item.line.name}` : '',
    }),
    hint: () => hint(),
    back: () => trail.view(trail.cur - 1),
    forward: () => trail.view(trail.cur + 1),
  });
  scr.body.append(trail.el, plan.el, bar.el);
  function syncBar() {
    bar.sync({
      plan: steps.length > 0,
      hint: trail.live && canMove(),
      hintLabel: hintLevel ? 'Hint 2/2' : 'Hint',
      back: trail.canBack,
      forward: trail.canForward,
    });
  }

  let items = initialItems;
  let cur = 0;
  let steps = [];
  let idx = 0;
  let errors = 0;
  let hintLevel = 0;
  let errorAtIdx = false;
  let busy = false;
  let doneLine = false;
  let item = null;
  let sColor = 'w';
  const results = [];
  const timers = new Set();
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };
  const clearTimers = () => { for (const t of timers) clearTimeout(t); timers.clear(); };

  const isStudentPly = (i) => (i % 2 === 0) === (sColor === 'w');
  const expected = () => steps[idx + 1]?.mv;

  function updateStatus() {
    const studentTotal = steps.slice(1).filter((s, i) => isStudentPly(i)).length;
    const studentDone = steps.slice(1, idx + 1).filter((s, i) => isStudentPly(i)).length;
    status.replaceChildren(
      h('div', { class: 'op-status-main' },
        h('div', { class: 'op-status-title op-ellipsis' }, item.line.name),
        h('div', { class: 'op-status-sub op-ellipsis' }, items.length > 1 ? `${item.course.name} · line ${cur + 1} of ${items.length}` : item.course.name)),
      h('div', { class: 'op-status-count' }, h('span', { class: 'op-dots' }, Array.from({ length: studentTotal }, (_, i) => h('i', { class: i < studentDone ? 'on' : '' }))),
        h('span', { class: `op-errs${errors ? ' bad' : ''}` }, errors ? `${errors} ✕` : '')));
  }

  function noteAt(i) {
    return item.line.notes?.[String(i)] || null;
  }

  function startItem(k) {
    clearTimers();
    if (plan.active) plan.exit();
    voice.stop();
    cur = k;
    item = items[k];
    sColor = item.course.side === 'white' ? 'w' : 'b';
    steps = replay(item.line.moves);
    idx = 0;
    errors = 0;
    hintLevel = 0;
    errorAtIdx = false;
    busy = false;
    doneLine = false;
    actions.replaceChildren();
    board.clearAnnotations();
    board.setInteractive('none');
    board.setOrientation(item.course.side);
    board.setPosition(START_FEN, { animate: false });
    trail.reset(START_FEN);
    syncBar();
    const yours = steps.slice(1).filter((s, i) => isStudentPly(i)).length;
    bubble.set(item.line.name, `Play the ${sideName(sColor)} moves from memory — ${yours} move${yours === 1 ? '' : 's'}.`);
    updateStatus();
    later(advance, 550);
  }

  function advance() {
    if (idx >= steps.length - 1) { complete(); return; }
    if (!isStudentPly(idx)) {
      const step = steps[idx + 1];
      board.playMove({ from: step.mv.from, to: step.mv.to, promotion: step.mv.promotion });
      trail.push(step.mv, step.fen);
      playSound(step);
      idx++;
      const note = noteAt(idx - 1);
      if (note) bubble.set(`${Math.floor((idx - 1) / 2) + 1}${step.mv.color === 'w' ? '.' : '...'} ${step.mv.san}`, note);
      updateStatus();
      later(advance, idx >= steps.length - 1 ? 350 : 380);
      return;
    }
    hintLevel = 0;
    errorAtIdx = false;
    board.setInteractive(item.course.side);
    syncBar();
    if (!noteAt(idx - 1) || idx === 0) bubble.set('Your move', idx === 0 ? `Play the first move of the ${item.line.name}.` : `${sideName(sColor)} to play. What's the book move?`);
    else bubble.el.querySelector('.op-bubble-kicker').textContent += ' — your move';
  }

  function onMove({ from, to, promotion }) {
    if (busy || doneLine) return false;
    const exp = expected();
    if (!exp) return false;
    const c = new Chess(steps[idx].fen);
    let mv = null;
    try { mv = c.move({ from, to, promotion }); } catch { mv = null; }
    if (!mv) return false;
    board.setInteractive('none');
    if (normSan(mv.san) === normSan(exp.san)) {
      busy = true;
      const step = steps[idx + 1];
      later(() => {
        board.clearAnnotations();
        trail.push(step.mv, step.fen, errorAtIdx ? null : 'best');
        syncBar();
        if (!errorAtIdx) board.setBadge(step.mv.to, 'best');
        playSound(step);
        idx++;
        const note = noteAt(idx - 1);
        bubble.set(errorAtIdx ? 'Got it' : 'Correct', note || (errorAtIdx ? `${mv.san} is the move. Keep going.` : `${mv.san} — that's the book move.`), errorAtIdx ? '' : 'op-good');
        updateStatus();
        later(() => { busy = false; board.setBadge(null); advance(); }, 420);
      }, 10);
      return true;
    }
    // Wrong move: let it land, mark it, then take it back and show the right move.
    busy = true;
    syncBar();
    const alt = altLine(mv.san);
    if (!alt) { errors++; errorAtIdx = true; }
    later(() => {
      board.setBadge(to, alt ? 'book' : 'miss');
      board.setMarks([{ square: to, color: alt ? 'y' : 'r' }]);
      sound.play(alt ? 'notify' : 'wrong');
      updateStatus();
      if (alt) bubble.set('Also in this course', `${mv.san} is the ${alt.name}, but here we're practising the ${item.line.name}. Play ${exp.san}.`);
      else {
        const why = noteAt(idx);
        const msg = why ? `${mv.san} isn't the move here. Play ${exp.san} — ${why}` : `${mv.san} isn't the move here. The book move is ${exp.san} — play it to continue.`;
        bubble.set('Not quite', msg, 'op-bad');
        if (!ui.learnMuted) voice.speak(`Not quite. The move is ${spokenSan(exp.san, sColor)}.`, { inline: true });
      }
    }, 10);
    later(() => {
      const prev = steps[idx];
      board.setBadge(null);
      board.setMarks([]);
      board.setPosition(prev.fen, { animate: true, lastMove: prev.mv ? [prev.mv.from, prev.mv.to] : null });
      board.setArrows([{ from: exp.from, to: exp.to, color: 'g' }]);
      busy = false;
      board.setInteractive(item.course.side);
      syncBar();
    }, 900);
    return true;
  }

  /** Another line of the same course reaching this position via the same moves and continuing with san. */
  function altLine(san) {
    const prefix = item.line.moves.slice(0, idx).map(normSan).join(' ');
    return (item.course.lines || []).find((l) => l.id !== item.line.id && l.moves.length > idx
      && l.moves.slice(0, idx).map(normSan).join(' ') === prefix && normSan(l.moves[idx]) === normSan(san)) || null;
  }

  function hint() {
    if (!canMove()) return;
    const exp = expected();
    if (!errorAtIdx) { errors++; errorAtIdx = true; updateStatus(); }
    hintLevel++;
    syncBar();
    if (hintLevel === 1) {
      board.setMarks([{ square: exp.from, color: 'b' }]);
      board.pulse(exp.from);
      const piece = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' }[exp.piece] || 'piece';
      bubble.set('Hint', exp.flags.includes('k') || exp.flags.includes('q') ? 'Think about your king\u2019s safety.' : `Move your ${piece} on ${exp.from}.`);
    } else {
      board.setArrows([{ from: exp.from, to: exp.to, color: 'g' }]);
      const why = noteAt(idx);
      bubble.set('Hint', why ? `Play ${exp.san} — ${why}` : `Play ${exp.san}.`);
    }
  }

  function complete() {
    doneLine = true;
    board.setInteractive('none');
    syncBar();
    const q = errors === 0 ? 5 : errors === 1 ? 3 : 1;
    const srs = recordLine(item.course.id, item.line.id, q);
    results.push({ item, errors, q, due: srs.due, skipped: false, moves: steps.slice(1).filter((s, i) => isStudentPly(i)).length });
    const title = q === 5 ? 'Perfect!' : q === 3 ? 'Line complete' : 'Keep practising';
    const text = `${q === 5 ? 'You played every move from memory.' : `${errors} mistake${errors === 1 ? '' : 's'} this time.`} Next review ${fmtDue(srs.due)}.`;
    bubble.set(title, text, q === 5 ? 'op-good' : q === 1 ? 'op-bad' : '');
    sound.play(q === 5 ? 'correct' : 'notify');
    if (!ui.learnMuted) voice.speak(`${title} ${q === 5 ? '' : `${errors} mistake${errors === 1 ? '' : 's'}.`}`, { inline: true });
    const last = cur >= items.length - 1;
    actions.replaceChildren(
      h('button', { class: 'btn btn-primary', onclick: () => (last ? summary() : startItem(cur + 1)) }, last ? 'Finish' : 'Next line'),
      q < 5 ? h('button', { class: 'btn btn-secondary', onclick: () => navigate(`/openings/learn/${item.course.id}/${item.line.id}`) }, 'Learn it') : h('button', { class: 'btn btn-secondary', onclick: () => startItem(cur) }, 'Again'));
  }

  function skip() {
    if (doneLine) return;
    results.push({ item, errors, q: null, skipped: true });
    if (cur >= items.length - 1) summary(); else startItem(cur + 1);
  }

  function summary() {
    clearTimers();
    voice.stop();
    board.setInteractive('none');
    const done = results.filter((r) => !r.skipped);
    const perfect = done.filter((r) => r.q === 5).length;
    const moves = done.reduce((a, r) => a + r.moves, 0);
    const errs = done.reduce((a, r) => a + r.errors, 0);
    const acc = moves ? (moves / (moves + errs)) * 100 : 0;
    const overlay = h('div', { class: 'op-summary' },
      h('div', { class: 'card op-sum-hero' },
        h('div', { class: 'op-sum-ring' }, progressRing(acc, 74), h('span', 'accuracy')),
        h('div', null,
          h('div', { class: 'home-card-kicker' }, 'Session complete'),
          h('div', { class: 'op-sum-title' }, `${done.length} line${done.length === 1 ? '' : 's'} practised`),
          h('div', { class: 'home-card-sub' }, `${perfect} perfect · ${done.length - perfect} with mistakes${results.length - done.length ? ` · ${results.length - done.length} skipped` : ''}`))),
      h('div', { class: 'section-title' }, 'Lines'),
      h('div', { class: 'list' }, results.map((r) => h('a', { class: 'list-item', href: `#/openings/learn/${r.item.course.id}/${r.item.line.id}` },
        h('span', { class: `op-res op-res-${r.skipped ? 'skip' : r.q}` }, r.skipped ? '–' : r.q === 5 ? '✓' : String(r.errors)),
        h('div', { style: { minWidth: 0, flex: 1 } },
          h('div', { class: 'list-item-title op-ellipsis' }, r.item.line.name),
          h('div', { class: 'list-item-sub op-ellipsis' }, r.skipped ? `${r.item.course.name} · skipped` : `${r.item.course.name} · ${r.q === 5 ? 'perfect' : `${r.errors} mistake${r.errors === 1 ? '' : 's'}`} · next ${fmtDue(r.due)}`)),
        h('span', { class: 'list-item-chevron' }, icon('chevron', 18))))),
      h('div', { class: 'stack op-sum-actions' },
        h('button', { class: 'btn btn-primary btn-block', onclick: () => {
          overlay.remove();
          items = shuffle(results.map((r) => r.item));
          results.length = 0;
          startItem(0);
        } }, 'Practise again'),
        h('a', { class: 'btn btn-secondary btn-block', href: `#${back}` }, 'Done')));
    scr.body.append(overlay);
  }

  startItem(0);

  return () => {
    clearTimers();
    plan.destroy();
    bubble.destroy();
    voice.stop();
    board.destroy();
  };
}

// ================================================================ PRACTICE ==

async function renderPractice(root, params, query) {
  const course = await loadCourse(params.id);
  if (!course) return notFound(root, 'Course not found');
  const lines = course.lines || [];
  let picked;
  if (query.line) {
    const l = lines.find((x) => x.id === query.line);
    if (!l) return notFound(root, 'Line not found');
    picked = [l];
  } else {
    const now = Date.now();
    const due = [];
    const fresh = [];
    for (const l of lines) {
      const st = lineState(lineRec(course.id, l.id), now);
      if (st === 'due') due.push(l);
      else if (st === 'new' || st === 'seen') fresh.push(l);
    }
    picked = [...shuffle(due), ...shuffle(fresh)];
    if (!picked.length) {
      picked = shuffle(lines);
      toast('Everything is learned — extra practice round');
    }
  }
  return practiceSession(root, {
    title: query.line ? 'Practice line' : `Practice · ${course.name}`,
    back: `/openings/course/${course.id}`,
    items: picked.map((line) => ({ course, line })),
  });
}

async function renderReview(root) {
  const { due, next } = allDue();
  const byCourse = new Map();
  for (const d of due) {
    if (!byCourse.has(d.cid)) byCourse.set(d.cid, []);
    byCourse.get(d.cid).push(d.lid);
  }
  const items = [];
  await Promise.all([...byCourse.keys()].map(async (cid) => {
    const course = await loadCourse(cid);
    if (!course) return;
    for (const lid of byCourse.get(cid)) {
      const line = (course.lines || []).find((l) => l.id === lid);
      if (line) items.push({ course, line });
    }
  }));
  if (!items.length) {
    const f = frame(root, { title: 'Review', back: '/openings' });
    f.body.append(h('div', { class: 'empty-state op-empty-page' },
      h('div', { class: 'op-big-icon' }, icon('check', 40)),
      h('h2', 'Nothing due'),
      h('p', { class: 'muted' }, next ? `Your next review is ${fmtDue(next)}.` : 'Practise lines in a course and they will come back here on a spaced-repetition schedule.'),
      h('a', { class: 'btn btn-primary', href: '#/openings' }, 'Browse courses')));
    return undefined;
  }
  return practiceSession(root, { title: `Review · ${items.length} due`, back: '/openings', items: shuffle(items) });
}

// ================================================================ EXPLORER ==

const EXPLORER_PRESETS = [
  { label: 'Italian', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4'] },
  { label: 'Sicilian', moves: ['e4', 'c5', 'Nf3', 'd6', 'd4'] },
  { label: 'Queen’s Gambit', moves: ['d4', 'd5', 'c4'] },
  { label: 'French', moves: ['e4', 'e6', 'd4', 'd5'] },
  { label: 'Caro-Kann', moves: ['e4', 'c6', 'd4', 'd5'] },
  { label: 'Ruy Lopez', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5'] },
  { label: 'London', moves: ['d4', 'd5', 'Bf4', 'Nf6', 'e3'] },
  { label: 'King’s Indian', moves: ['d4', 'Nf6', 'c4', 'g6', 'Nc3', 'Bg7'] },
];

async function renderExplorer(root, params, query) {
  const initial = (query.moves || '').split(/\s+/).filter(Boolean);
  let line = [];
  let states = [{ fen: START_FEN, last: null, check: false }];
  function loadLine(sans) {
    line = [];
    states = [{ fen: START_FEN, last: null, check: false }];
    const c = new Chess();
    for (const san of sans) {
      try {
        const mv = c.move(san);
        line.push(mv.san);
        states.push({ fen: c.fen(), last: mv, check: c.inCheck() });
      } catch { break; }
    }
  }
  loadLine(initial);
  let pos = line.length;
  let lastOpeningName = null;
  let showMasterArrows = true;
  let explorerFilter = 'all'; // 'all' | 'eligible'
  let evalResult = null; // { fen, score, bestSan }
  let dead = false;
  const q = engineQueue();

  const [courseIdx, coachAvSrc, pzMan] = await Promise.all([
    loadIndex().catch(() => []),
    coachAvatar().catch(() => '/img/coach.svg'),
    getJSON('/data/puzzles/manifest.json').catch(() => null),
  ]);
  const courseCache = new Map();
  async function findMatchingCourse(openingName) {
    if (!openingName || !courseIdx.length) return null;
    const base = openingName.split(':')[0].trim().toLowerCase();
    const hit = courseIdx.find((c) => {
      const cn = c.name.toLowerCase();
      return cn === base || base.startsWith(cn) || cn.startsWith(base);
    });
    if (!hit) return null;
    if (!courseCache.has(hit.id)) courseCache.set(hit.id, await loadCourse(hit.id).catch(() => null));
    return courseCache.get(hit.id) || null;
  }
  function findOpeningShard(openingName) {
    if (!openingName || !pzMan?.openings?.length) return null;
    const base = openingName.split(':')[0].toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    return pzMan.openings.find((op) => {
      const n = op.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      return base === n || base.startsWith(n) || n.startsWith(base.split(' ')[0]);
    }) || null;
  }

  const arrowsBtn = h('button', {
    class: 'screen-header-btn plan-active',
    'aria-label': 'Toggle master move arrows',
    title: 'Master arrows',
    onclick: () => {
      showMasterArrows = !showMasterArrows;
      arrowsBtn.classList.toggle('plan-active', showMasterArrows);
      refresh();
    },
  }, icon('compass', 20));
  const flipBtn = headerButton('flip', () => { board.flip(); refresh(); }, 'Flip board');
  const f = frame(root, { title: 'Opening Explorer', back: '/openings', right: [arrowsBtn, flipBtn], bodyClass: 'op-explorer' });

  const boardEl = h('div', { class: 'op-board' });
  const nameEl = h('div', { class: 'op-ex-name' });
  const strip = h('div', { class: 'op-strip' });
  const quickBar = h('div', { class: 'op-ex-quick' });
  const coachCard = h('div', { class: 'card op-ex-coach' });
  const table = h('div', { class: 'op-ex-table' });
  const evalBtn = h('button', { class: 'op-ctl op-ctl-wide', onclick: () => checkSoundness() }, icon('lightbulb', 17), h('span', 'Soundness'));
  const playCoach = h('a', { class: 'op-ctl op-ctl-wide op-ctl-main', href: '#/play?coach=1' }, icon('coach', 17), h('span', 'Spar Coach'));
  const analyse = h('a', { class: 'op-ctl op-ctl-wide', href: '#/analysis' }, icon('analysis', 17), h('span', 'Analyse'));
  const ctl = h('div', { class: 'op-controls op-ex-controls' },
    h('button', { class: 'op-ctl', 'aria-label': 'Reset', onclick: () => go(0) }, icon('refresh')),
    h('button', { class: 'op-ctl', 'aria-label': 'Back', onclick: () => go(pos - 1) }, icon('prev')),
    h('button', { class: 'op-ctl', 'aria-label': 'Forward', onclick: () => go(pos + 1) }, icon('next')),
    evalBtn,
    playCoach,
    analyse);

  f.body.append(h('div', { class: 'op-board-wrap' }, boardEl), nameEl, strip, ctl, quickBar, coachCard, table);
  const board = makeBoard(boardEl, { interactive: 'both', onMove: (m) => onMove(m) });

  const fenAt = (p) => states[p] || states[0];

  async function checkSoundness() {
    const cur = fenAt(pos);
    evalBtn.disabled = true;
    evalBtn.querySelector('span').textContent = 'Checking…';
    try {
      const res = await q.run(() => q.analyse(cur.fen, { depth: 13, movetime: 450, multipv: 1 }));
      if (dead || fenAt(pos).fen !== cur.fen) return;
      const top = res.lines[0];
      if (top) {
        evalResult = { fen: cur.fen, score: top.score, bestSan: top.san?.[0] || '' };
        refresh();
      }
    } catch { /* cancelled */ } finally {
      if (!dead) {
        evalBtn.disabled = false;
        evalBtn.querySelector('span').textContent = 'Soundness';
      }
    }
  }

  function renderQuickBar() {
    if (pos > 0) {
      quickBar.hidden = true;
      quickBar.replaceChildren();
      return;
    }
    quickBar.hidden = false;
    quickBar.replaceChildren(
      h('div', { class: 'op-ex-quick-lbl' }, 'Popular openings — tap to explore'),
      h('div', { class: 'wk-sit-filters' }, EXPLORER_PRESETS.map((p) => h('button', {
        class: 'chip',
        onclick: () => {
          loadLine(p.moves);
          pos = line.length;
          const cur = fenAt(pos);
          board.setPosition(cur.fen, { animate: true, lastMove: cur.last ? [cur.last.from, cur.last.to] : null });
          sound.play('move');
          refresh();
        },
      }, p.label))));
  }

  let seq = 0;
  async function refresh() {
    const s = ++seq;
    const cur = fenAt(pos);
    const activeMoves = line.slice(0, pos).join(' ');
    const sideToMove = cur.fen.split(' ')[1] === 'w' ? 'white' : 'black';
    renderStrip(strip, line, pos, (to) => go(to));
    renderQuickBar();
    analyse.setAttribute('href', `#${buildPath('/analysis', { moves: activeMoves, orient: board.orientation })}`);
    playCoach.setAttribute('href', `#${buildPath('/play', { coach: 1, moves: activeMoves || null, color: board.orientation, from: lastOpeningName || null })}`);
    table.replaceChildren(h('div', { class: 'op-ex-loading muted' }, 'Loading master games…'));
    const [exRes, id] = await Promise.all([lookupWithState(cur.fen), pos ? identify(line.slice(0, pos)).catch(() => null) : null]);
    if (dead || s !== seq) return;
    const rows = exRes.rows;
    const exMeta = exRes.meta || { games: 81807, sources: ['pgnmentor.com player game collections (CC0)'], maxPly: 20 };

    lastOpeningName = id?.name || null;
    playCoach.setAttribute('href', `#${buildPath('/play', { coach: 1, moves: activeMoves || null, color: board.orientation, from: lastOpeningName || null })}`);
    nameEl.replaceChildren(...(pos === 0
      ? [h('span', { class: 'muted' }, 'Starting position — tap an opening below or move a piece')]
      : id ? [h('span', { class: 'op-eco-tag' }, id.eco), h('span', { class: 'op-ex-title' }, id.name), id.ply < pos ? h('span', { class: 'muted op-small' }, `+${pos - id.ply}`) : null].filter(Boolean)
        : [h('span', { class: 'muted' }, 'Uncharted sideline — test soundness or spar Coach!')]));

    const summary = summarizeExplorer(rows, sideToMove, { filter: explorerFilter });
    const activeFilter = summary.filter === 'eligible' && summary.eligibleRows.length === 0 ? 'all' : summary.filter;
    const visibleRows = activeFilter === 'eligible' ? summary.eligibleRows : summary.allRows;

    // Visual master-move arrows on the board match the active filtered view!
    if (showMasterArrows && visibleRows.length) {
      const colors = ['g', 'b', 'y'];
      const ops = [0.82, 0.58, 0.42];
      board.setArrows(visibleRows.slice(0, 3).map((r, i) => ({ ...splitUci(r.uci), color: colors[i], opacity: ops[i] })));
    } else {
      board.setArrows([]);
    }

    // Match course + opening puzzle shard for Coach Elias Insight Card
    const [course, opShard] = await Promise.all([
      id?.name ? findMatchingCourse(id.name) : Promise.resolve(null),
      id?.name ? Promise.resolve(findOpeningShard(id.name)) : Promise.resolve(null),
    ]);
    if (dead || s !== seq) return;

    const evalTag = evalResult?.fen === cur.fen
      ? h('span', { class: 'pill' }, `Eval ${formatScore(evalResult.score)}${evalResult.bestSan ? ` · Best ${evalResult.bestSan}` : ''}`)
      : null;

    let insightText = '';
    if (pos === 0) {
      insightText = `Green arrow marks the #1 master choice, blue #2, yellow #3 across ${(exMeta.games || 81807).toLocaleString()} master games (up to ply ${exMeta.maxPly || 20}). Walk through any opening to see exact counts, check soundness, or spar with me!`;
    } else if (exRes.status === 'unavailable') {
      insightText = 'The master opening database could not be loaded right now (offline or unreachable). You can still check Stockfish Soundness or spar this position with me.';
    } else if (course && summary.topMove) {
      const plan = course.ideas?.[sideToMove]?.[0] || course.plans?.[sideToMove]?.[0] || course.summary || '';
      insightText = `${course.name}: ${plan} Masters most often play ${summary.topMove.san} (${summary.topMove.sharePct1}%, ${summary.topMove.n.toLocaleString()}/${summary.total.toLocaleString()} games).${summary.winRateText ? ` ${summary.winRateText}` : ''}`;
    } else if (rows?.length) {
      insightText = `${summary.summaryText} Tap Soundness to compare with Stockfish!`;
    } else {
      const maxPlyNote = pos > (exMeta.maxPly || 20) ? ` (master tree covers up to ply ${exMeta.maxPly || 20})` : '';
      insightText = `No master games in the ${(exMeta.games || 81807).toLocaleString()}-game database reach this position${maxPlyNote}. Tap Soundness to test if this idea holds up, or tap Spar Coach to play it out.`;
    }

    const coachLinks = [];
    if (course) {
      coachLinks.push(h('button', { class: 'btn btn-secondary btn-sm', onclick: () => navigate(`/openings/course/${course.id}`) }, icon('book', 14), 'Course'));
      coachLinks.push(h('button', { class: 'btn btn-secondary btn-sm', onclick: () => navigate(`/openings/spar/${course.id}`) }, icon('sparkles', 14), 'Surprises'));
    }
    if (opShard) {
      coachLinks.push(h('button', { class: 'btn btn-secondary btn-sm', onclick: () => navigate(buildPath('/coach/weaknesses/train', { opening: opShard.slug })) }, icon('target', 14), 'Opening drills'));
    }

    coachCard.replaceChildren(
      h('div', { class: 'op-ex-coach-top' },
        avatar(coachAvSrc, 36),
        h('div', { class: 'wk-cat-main' },
          h('div', { class: 'wk-cat-head' },
            h('span', { class: 'home-card-kicker', style: { margin: 0 } }, 'Coach Elias'),
            evalTag),
          h('div', { class: 'op-ex-coach-txt' }, formatCoachText(insightText)))),
      ...(coachLinks.length ? [h('div', { class: 'op-ex-coach-links' }, coachLinks)] : []));

    const srcDesc = exMeta.sources?.[0] || 'pgnmentor.com master collections (CC0)';
    if (exRes.status === 'unavailable') {
      table.replaceChildren(h('div', { class: 'op-ex-empty' },
        h('div', 'Master games database unavailable offline.'),
        h('div', { class: 'op-small muted' }, `Source: ${srcDesc}`),
        h('button', { class: 'btn btn-secondary btn-sm', onclick: () => refresh() }, icon('refresh', 14), 'Retry')));
      return;
    }

    if (!rows || !rows.length) {
      table.replaceChildren(h('div', { class: 'op-ex-empty' },
        h('div', `0 master games reached this position (ply ${pos}; database covers ${(exMeta.games || 81807).toLocaleString()} games up to ply ${exMeta.maxPly || 20}).`),
        h('div', { class: 'op-small muted' }, `Source: ${srcDesc}`),
        pos ? h('button', { class: 'btn btn-ghost', onclick: () => go(pos - 1) }, 'Step back') : null));
      return;
    }

    for (const top of rows.slice(0, 2)) {
      try {
        const tmp = new Chess(cur.fen);
        if (tmp.move(top.san)) prefetchExplorer(tmp.fen());
      } catch { /* ignore */ }
    }

    const showFilterToggle = summary.eligibleRows.length > 0 && summary.eligibleRows.length < summary.allRows.length;
    const metaStrip = h('div', { class: 'op-ex-meta' },
      h('div', { class: 'op-ex-source' },
        `${summary.total.toLocaleString()} master games here · DB: ${(exMeta.games || 81807).toLocaleString()} games (${srcDesc}, max ply ${exMeta.maxPly || 20})`),
      h('div', { class: 'op-ex-thresh' },
        summary.canCompareRates
          ? `Win-rate eligibility: ${summary.thresholdLabel} (${summary.eligibleRows.length} of ${summary.allRows.length} moves eligible)`
          : `Win-rate rankings suppressed: need ≥2 moves with ${summary.thresholdLabel}`),
      showFilterToggle ? segmented([
        { value: 'all', label: `All moves (${summary.allRows.length})` },
        { value: 'eligible', label: `Eligible ≥${summary.minGames.toLocaleString()} (${summary.eligibleRows.length})` },
      ], activeFilter, (v) => { explorerFilter = v; refresh(); }) : null);

    table.replaceChildren(
      metaStrip,
      h('div', { class: 'op-ex-head' }, h('span', 'Move'), h('span', 'Games'), h('span', 'White / Draw / Black')),
      ...visibleRows.map((r, i) => {
        const pw = r.denom ? (r.w / r.denom) * 100 : 0;
        const pd = r.denom ? (r.d / r.denom) * 100 : 0;
        const pb = r.denom ? Math.max(0, 100 - pw - pd) : 0;
        const seg = (cls, widthPct, labelPct) => h('span', { class: cls, style: { width: `${widthPct}%` } }, widthPct >= 15 ? `${labelPct}%` : '');
        const tags = [];
        if (i === 0 && r.rank === 1) tags.push(h('small', { class: 'op-ex-tag main' }, 'Main'));
        if (r.isLeader) tags.push(h('small', { class: 'op-ex-tag hot', title: `Highest ${summary.sideLabel} win rate among moves with ${summary.thresholdLabel}` }, `Top ≥${summary.minSharePct}%`));
        else if (!r.eligible && summary.canCompareRates) tags.push(h('small', { class: 'op-ex-tag low', title: `Below ${summary.minGames.toLocaleString()}-game eligibility threshold` }, 'Low n'));
        return h('button', { class: `op-ex-row${!r.eligible && summary.canCompareRates ? ' is-low-sample' : ''}`, onclick: () => playSan(r.san) },
          h('span', { class: 'op-ex-san' }, r.san, ...tags),
          h('span', { class: 'op-ex-n' }, r.n.toLocaleString(), h('small', `${r.sharePct1}%`)),
          h('div', { class: 'op-wdb-col' },
            h('span', { class: 'op-wdb' }, seg('w', pw, r.wPct), seg('d', pd, r.dPct), seg('b', pb, r.bPct)),
            h('span', { class: 'op-wdb-detail' }, `W ${r.wPct}% (${r.w.toLocaleString()}) · D ${r.dPct}% (${r.d.toLocaleString()}) · B ${r.bPct}% (${r.b.toLocaleString()})`)));
      }),
      h('div', { class: 'op-ex-foot muted' }, `Showing ${visibleRows.length} of ${summary.allRows.length} moves · ${summary.total.toLocaleString()} master games · Tap any move to play`));
  }

  function pushMoveState(mv, c) {
    if (line[pos] !== mv.san) {
      line = line.slice(0, pos).concat(mv.san);
      states = states.slice(0, pos + 1);
      states.push({ fen: c.fen(), last: mv, check: c.inCheck() });
    }
    pos++;
  }

  function onMove({ from, to, promotion }) {
    const c = new Chess(fenAt(pos).fen);
    let mv;
    try { mv = c.move({ from, to, promotion }); } catch { return false; }
    pushMoveState(mv, c);
    sound.play(soundForMove(mv, c.inCheck()));
    setTimeout(refresh, 0);
    return true;
  }

  function playSan(san) {
    const c = new Chess(fenAt(pos).fen);
    let mv;
    try { mv = c.move(san); } catch { return; }
    pushMoveState(mv, c);
    board.playMove({ from: mv.from, to: mv.to, promotion: mv.promotion });
    sound.play(soundForMove(mv, c.inCheck()));
    refresh();
  }

  function go(p) {
    p = Math.max(0, Math.min(line.length, p));
    if (p === pos) return;
    const cur = fenAt(p);
    board.setPosition(cur.fen, { animate: Math.abs(p - pos) === 1, lastMove: cur.last ? [cur.last.from, cur.last.to] : null });
    if (p === pos + 1 && cur.last) sound.play(soundForMove(cur.last, cur.check));
    pos = p;
    refresh();
  }

  const start = fenAt(pos);
  board.setPosition(start.fen, { animate: false, lastMove: start.last ? [start.last.from, start.last.to] : null });
  refresh();
  return () => { dead = true; ++seq; q.cancel(); board.destroy(); };
}

// ================================================================= CATALOG ==

async function renderCatalog(root, params, query) {
  const st = ui.catalog;
  if (query.q != null) st.q = query.q;
  const f = frame(root, { title: 'Opening catalog', back: '/openings', bodyClass: 'op-catalog' });
  const input = h('input', { class: 'text-input op-search-input', type: 'search', placeholder: 'Search by name, ECO or moves', value: st.q, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search' });
  const clearBtn = h('button', { class: 'op-search-clear', 'aria-label': 'Clear search', hidden: !st.q }, icon('close', 18));
  const volRow = h('div', { class: 'chip-row op-chips' });
  const content = h('div');
  f.body.append(h('div', { class: 'op-search' }, icon('search', 18), input, clearBtn), volRow, content);
  content.append(h('div', { class: 'muted op-loading' }, 'Loading catalog…'));
  const all = await loadCatalog();
  if (!content.isConnected) return undefined;

  // volume → family → entries
  const volumes = {};
  for (const e of all) {
    const v = e.eco[0];
    const fam = e.name.split(':')[0].trim();
    ((volumes[v] ||= new Map()).get(fam) || volumes[v].set(fam, []).get(fam)).push(e);
  }

  const renderVolRow = () => volRow.replaceChildren(...VOLUMES.map((v) => h('button', {
    class: `chip${st.volume === v.id && !st.q.trim() ? ' active' : ''}`,
    onclick: () => { st.volume = v.id; if (st.q) { st.q = ''; input.value = ''; clearBtn.hidden = true; } render(); },
  }, `${v.id} · ${v.name}`)));

  function familyBlock(fam, entries) {
    const key = `${entries[0].eco[0]}|${fam}`;
    const open = st.open.has(key);
    const ecos = entries.map((e) => e.eco).sort();
    const body = h('div', { class: 'op-fam-body' });
    const head = h('button', { class: `op-fam-head${open ? ' open' : ''}`, onclick: () => {
      if (st.open.has(key)) st.open.delete(key); else st.open.add(key);
      head.classList.toggle('open');
      fill();
    } },
    h('div', { style: { minWidth: 0, flex: 1 } },
      h('div', { class: 'op-fam-name' }, fam),
      h('div', { class: 'list-item-sub' }, `${ecos[0] === ecos[ecos.length - 1] ? ecos[0] : `${ecos[0]}–${ecos[ecos.length - 1]}`} · ${entries.length} line${entries.length === 1 ? '' : 's'}`)),
    h('span', { class: 'op-fam-chev' }, icon('chevron', 18)));
    const fill = () => body.replaceChildren(...(st.open.has(key) ? entries.map(catalogRow) : []));
    fill();
    return h('div', { class: 'op-fam' }, head, body);
  }

  function render() {
    renderVolRow();
    const q = st.q.trim().toLowerCase();
    if (q) {
      const hits = all.filter((e) => e.name.toLowerCase().includes(q) || e.eco.toLowerCase().startsWith(q) || moveText(e.moves).toLowerCase().includes(q) || e.moves.join(' ').toLowerCase().startsWith(q));
      const shown = hits.slice(0, 150);
      content.replaceChildren(
        h('div', { class: 'section-title' }, `${hits.length} result${hits.length === 1 ? '' : 's'}`),
        hits.length ? h('div', { class: 'list' }, shown.map(catalogRow)) : h('div', { class: 'muted op-none' }, 'No named opening matches.'),
        hits.length > shown.length ? h('div', { class: 'muted op-none' }, `Showing the first ${shown.length} — refine the search to see more.`) : null);
      return;
    }
    const vol = VOLUMES.find((v) => v.id === st.volume) || VOLUMES[0];
    const fams = [...(volumes[vol.id] || new Map()).entries()].sort((a, b) => a[1][0].eco.localeCompare(b[1][0].eco) || a[0].localeCompare(b[0]));
    content.replaceChildren(
      h('div', { class: 'section-title' }, `Volume ${vol.id} — ${vol.name} · ${fams.length} families`),
      h('div', { class: 'op-fams' }, fams.map(([fam, entries]) => familyBlock(fam, entries))));
  }

  let deb = 0;
  input.addEventListener('input', () => {
    clearTimeout(deb);
    deb = setTimeout(() => { st.q = input.value; clearBtn.hidden = !st.q; render(); }, 160);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
  clearBtn.addEventListener('click', () => { input.value = ''; st.q = ''; clearBtn.hidden = true; render(); });
  render();
  return () => clearTimeout(deb);
}

// ======================================================== DEVIATION SPAR ====

/**
 * Anti-bamboozle training (/openings/spar/:id):
 * Starts along the chosen opening course, then the opponent deliberately plays an
 * unexpected off-book move (from real Explorer sidelines or common practical surprises).
 * Coach Elias alerts you, explains the opening principle to fall back on, grades any
 * strong reply live with Stockfish, and offers Plan Mode, Hints, Show better, and Show why.
 */
async function renderSpar(root, params) {
  const course = await loadCourse(params.id);
  if (!course) return notFound(root, 'Course not found');
  const lines = course.lines || [];
  if (!lines.length) return notFound(root, 'No lines in this course');

  const coach = await coachAvatar();
  const sColor = course.side === 'white' ? 'w' : 'b';
  const oppColor = sColor === 'w' ? 'b' : 'w';
  const q = engineQueue();
  let dead = false;
  let round = 0;
  let phase = 'loading'; // loading | book | offbook | checking | wrong | follow | done
  let chess = new Chess(START_FEN);
  let lastMove = null;
  let followPliesLeft = 0;
  let expectedBookSan = '';
  let surpriseSan = '';
  let wrongState = null;
  let lastEval = null;
  let hintLevel = 0;
  let hintList = null;
  let timers = new Set();
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (!dead) fn(); }, ms); timers.add(t); };
  const clearTimers = () => { for (const t of timers) clearTimeout(t); timers.clear(); };

  const flip = () => board.flip();
  const alertBanner = h('div', { class: 'op-spar-banner', hidden: true });
  const scr = boardScreen(root, { title: `${course.name} · Surprises`, back: `/openings/course/${course.id}`, right: [headerButton('flip', flip, 'Flip board')], strip: alertBanner });
  const screenEl = root.firstElementChild;
  const board = makeBoard(scr.boardEl, { orientation: course.side, interactive: 'none', onMove: (m) => { onStudentMove(m); return false; } });
  const bubble = coachBubble(coach);
  const actions = h('div', { class: 'op-end-actions' });
  scr.panel.append(bubble.el, actions);

  const myTurn = () => phase === 'offbook' || phase === 'follow';
  const syncInteractive = () => board.setInteractive(myTurn() && trail.live ? course.side : 'none');
  const trail = moveTrail({
    board,
    canBrowse: () => myTurn() || phase === 'wrong' || phase === 'done',
    onView: () => { syncInteractive(); renderControls(); },
  });
  /** Put a chess.js move that has just been made on the board and in the move list. */
  const showMove = (mv, fen) => {
    trail.toLive();
    board.playMove({ from: mv.from, to: mv.to, promotion: mv.promotion }, { animate: true });
    trail.push(mv, fen);
  };
  const verdict = (square, kind) => { board.setBadge(square, kind); trail.mark(kind); };

  const demo = createCoachLinePlayer({
    board,
    screenEl,
    backLabel: 'Back to board',
    getRestoreState: () => ({ fen: trail.fen, lastMove: trail.last }),
    onStop: () => { syncInteractive(); renderControls(); },
  });

  const plan = createPlanMode({
    board,
    screenEl,
    onEnter: () => demo.stop({ restore: true }),
    onChange: () => renderControls(),
    getState: () => ({
      fen: !trail.live ? trail.fen : wrongState ? wrongState.fenBefore : chess.fen(),
      lastMove: trail.live ? lastMove : trail.last,
      canCommit: trail.live && (myTurn() || phase === 'wrong'),
      commitColor: sColor,
      onCommit: (mv) => {
        if (phase === 'wrong') revertWrong();
        onStudentMove(mv);
      },
    }),
  });
  const bar = playBar({
    plan,
    options: () => optionsSheet({ buttons: [{ icon: 'refresh', label: 'New surprise', run: () => startRound() }], flip, meta: `${course.name} · surprise ${round}` }),
    hint: () => doHint(),
    takeback: () => revertWrong(),
    back: () => { demo.stop({ restore: true }); trail.view(trail.cur - 1); },
    forward: () => { demo.stop({ restore: true }); trail.view(trail.cur + 1); },
  });
  scr.body.append(demo.el, trail.el, plan.el, bar.el);

  async function pickDeviationMove(c, expectedSan) {
    const legal = c.moves({ verbose: true });
    const nonBook = legal.filter((m) => normSan(m.san) !== normSan(expectedSan));
    if (!nonBook.length) return legal[0] || null;

    // 1. Prefer real off-book human/master sidelines from Explorer!
    try {
      const ex = await lookup(c.fen());
      const cands = (ex?.moves || [])
        .filter((m) => normSan(m.san) !== normSan(expectedSan))
        .map((m) => legal.find((l) => normSan(l.san) === normSan(m.san)))
        .filter(Boolean);
      if (cands.length) return cands[Math.floor(Math.random() * Math.min(4, cands.length))];
    } catch { /* explorer optional */ }

    // 2. Fallback: plausible amateur surprises (developing moves, pawn pushes, early queen/flank moves — never hanging a piece outright)
    const plausible = nonBook.filter((m) => !m.captured && (['p', 'n', 'b', 'q'].includes(m.piece)));
    const pool = plausible.length ? plausible : nonBook;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function principleTip(mv) {
    if (mv.piece === 'q') return 'Your opponent brought their queen out early — look for ways to develop your minor pieces with tempo by attacking her, without leaving pawns loose.';
    if (['a', 'h', 'g', 'f'].includes(mv.to[0]) && mv.piece === 'p') return 'A flank pawn push ignores the center! Strike in the center, develop smoothly, and prepare to castle.';
    if (mv.captured) return 'Check whether recapturing opens lines for your pieces or if you have a stronger in-between move.';
    const idea = course.ideas?.[course.side]?.[0];
    return idea
      ? `Don't memorize blindly — fall back on the ${course.name} principles: ${idea}`
      : 'When your opponent leaves theory, fall back on the golden rules: control the center, develop knights and bishops, and keep your king safe.';
  }

  async function startRound() {
    clearTimers();
    q.cancel();
    demo.stop({ restore: false });
    if (plan.active) plan.exit();
    voice.stop();

    const my = ++round; // a new surprise asked for mid-way ends this one
    const stale = () => dead || my !== round;
    phase = 'book';
    wrongState = null;
    lastEval = null;
    hintLevel = 0;
    hintList = null;
    followPliesLeft = 2;
    alertBanner.hidden = true;
    board.clearAnnotations();
    board.setInteractive('none');

    const line = lines[(round - 1) % lines.length];
    const steps = replay(line.moves);
    // Pick an opponent ply between ply 2 and ply 7 to deviate!
    const oppPlies = [];
    for (let p = 1; p < Math.min(steps.length - 1, 9); p++) {
      const mover = p % 2 === 0 ? 'w' : 'b';
      if (mover === oppColor && p >= 2) oppPlies.push(p);
    }
    const devPly = oppPlies.length ? oppPlies[Math.floor(Math.random() * oppPlies.length)] : Math.min(steps.length - 2, 2);

    chess = new Chess(START_FEN);
    lastMove = null;
    board.setPosition(START_FEN, { animate: false });
    trail.reset(START_FEN);
    bubble.set(`Surprise #${round} · ${line.name}`, 'Setting up your opening — watch closely for when your opponent leaves book…');
    renderControls();

    // Play the opening smoothly up to the deviation ply
    for (let p = 1; p <= devPly; p++) {
      await sleep(340);
      if (stale()) return;
      const st = steps[p];
      if (!st?.mv) break;
      chess.move({ from: st.mv.from, to: st.mv.to, promotion: st.mv.promotion });
      showMove(st.mv, chess.fen());
      lastMove = [st.mv.from, st.mv.to];
      sound.play(soundForMove(st.mv, chess.inCheck()));
    }

    if (stale()) return;
    expectedBookSan = steps[devPly + 1]?.mv?.san || '';
    const surprise = await pickDeviationMove(chess, expectedBookSan);
    if (stale() || !surprise) return;

    await sleep(450);
    if (stale()) return;
    const mv = chess.move({ from: surprise.from, to: surprise.to, promotion: surprise.promotion });
    showMove(mv, chess.fen());
    lastMove = [mv.from, mv.to];
    surpriseSan = mv.san;
    sound.play(soundForMove(mv, chess.inCheck()));
    board.setMarks([{ square: mv.to, color: 'o' }]);
    board.pulse(mv.to);

    alertBanner.hidden = false;
    alertBanner.replaceChildren(
      h('span', { class: 'op-spar-pill' }, 'Off-book!'),
      h('span', { class: 'op-spar-msg' }, expectedBookSan ? `Opponent played ${surpriseSan} instead of ${expectedBookSan}` : `Unexpected move: ${surpriseSan}`));

    phase = 'offbook';
    syncInteractive();
    q.warm(chess.fen());
    const intro = `Whoa — your opponent left the ${course.name} book with ${surpriseSan}${expectedBookSan ? ` instead of ${expectedBookSan}` : ''}! ${principleTip(mv)} How do you respond?`;
    bubble.set('Off-book surprise', intro);
    voice.speak(intro, { inline: true });
    renderControls();
  }

  async function onStudentMove({ from, to, promotion }) {
    if (!['offbook', 'follow'].includes(phase) || dead) return;
    demo.stop({ restore: false });
    const fenBefore = chess.fen();
    const uci = from + to + (promotion || '');
    const test = new Chess(fenBefore);
    let mv = null;
    try { mv = test.move({ from, to, promotion }); } catch { mv = null; }
    if (!mv) return;

    board.clearAnnotations();
    showMove(mv, test.fen());
    sound.play(soundForMove(mv, test.inCheck()));
    phase = 'checking';
    board.setInteractive('none');
    bubble.set('Checking…', `Evaluating ${mv.san} against the surprise…`);
    renderControls();
    const my = round;

    try {
      const ev = await q.run(() => evaluateWith(q, fenBefore, uci, { ...budget('live'), ply: plyOfFen(fenBefore) }));
      if (dead || my !== round) return;
      lastEval = ev;
      const good = ['brilliant', 'great', 'best', 'excellent', 'good', 'book'].includes(ev.kind);
      if (!good) {
        phase = 'wrong';
        verdict(to, ev.kind);
        sound.play('wrong');
        wrongState = { fenBefore, fenAfter: test.fen(), mv, ev };
        const txt = `${mv.san} got caught off guard! ${ev.explanation.fault}`;
        bubble.set('Tricky spot', txt, 'op-bad');
        voice.speak(txt, { inline: true });
        renderControls();
        return;
      }

      // Good principled response!
      chess = test;
      lastMove = [from, to];
      hintLevel = 0;
      hintList = null;
      verdict(to, ev.kind);
      sound.play('correct');

      if (followPliesLeft > 0 && !chess.isGameOver() && ev.replyPv?.length) {
        followPliesLeft--;
        const praise = `Great composure! ${mv.san} handles ${surpriseSan} well — ${ev.explanation?.text || 'solid principled play.'} Let's play one more move to lock in your position.`;
        bubble.set('Handled well!', praise, 'op-good');
        voice.speak(praise, { inline: true });
        later(() => {
          if (dead) return;
          const replyUci = ev.replyPv[0];
          const rm = splitUci(replyUci);
          let oppMv = null;
          try { oppMv = chess.move(rm); } catch { oppMv = null; }
          if (!oppMv) { phase = 'done'; renderControls(); return; }
          board.clearAnnotations();
          showMove(oppMv, chess.fen());
          lastMove = [oppMv.from, oppMv.to];
          sound.play(soundForMove(oppMv, chess.inCheck()));
          phase = 'follow';
          syncInteractive();
          q.warm(chess.fen());
          bubble.set('Follow through', `Opponent replies ${oppMv.san}. Keep developing and stay sharp!`);
          renderControls();
        }, 900);
      } else {
        phase = 'done';
        const doneMsg = `Well navigated! ${mv.san} leaves you with a healthy middlegame — you weren't bamboozled at all. Ready for another surprise?`;
        bubble.set('Crisis averted!', doneMsg, 'op-good');
        voice.speak(doneMsg, { inline: true });
        renderControls();
      }
    } catch {
      if (dead || my !== round) return;
      phase = 'offbook';
      board.setPosition(fenBefore, { animate: true, lastMove });
      trail.pop();
      syncInteractive();
      renderControls();
    }
  }

  function revertWrong() {
    if (!wrongState) return;
    demo.stop({ restore: false });
    const fen = wrongState.fenBefore;
    wrongState = null;
    board.clearAnnotations();
    board.setPosition(fen, { animate: true, lastMove });
    trail.pop();
    phase = 'offbook';
    syncInteractive();
    bubble.set('Try again', 'Take a breath — check center control, piece safety, and development.');
    renderControls();
  }

  async function doHint() {
    if (!myTurn() || dead) return;
    demo.stop({ restore: true });
    const fen = chess.fen();
    if (!hintList || hintList.fen !== fen) {
      bubble.set('Hint', 'Coach Elias is scanning the best principled reply…');
      try {
        const res = await q.run(() => q.analyse(fen, { ...budget('hint'), multipv: 1 }));
        if (dead || chess.fen() !== fen || !myTurn()) return;
        const l = res.lines[0];
        hintList = { fen, pv: l.pv || [], steps: explainHints(fen, { uci: l.pv[0], pv: l.pv, san: l.san[0] }) };
      } catch { return; }
    }
    const lv = Math.min(hintLevel, hintList.steps.length - 1);
    const st = hintList.steps[lv];
    hintLevel = Math.min(hintLevel + 1, 2);
    board.setMarks(st.marks || []);
    board.setArrows(st.arrows || []);
    if (st.marks?.[0]) board.pulse(st.marks[0].square);
    bubble.set(`Hint ${lv + 1}/3`, st.text);
    voice.speak(st.text, { inline: true });
    if (lv >= 2 && hintList.pv?.length && !plan.active) {
      demo.play({ startFen: fen, ucis: hintList.pv, title: 'Principled line', tone: 'good', lastMove, maxPlies: 4 });
    }
    renderControls();
  }

  function showBetter() {
    const ev = wrongState?.ev || lastEval;
    if (!ev?.best?.pv?.length) return;
    demo.play({ startFen: ev.fenBefore, ucis: ev.best.pv, title: `Better: ${ev.best.san}`, tone: 'good', lastMove, maxPlies: 4 });
  }

  function showWhy() {
    if (!wrongState?.ev?.replyPv?.length) return;
    demo.play({
      startFen: wrongState.fenAfter,
      ucis: wrongState.ev.replyPv,
      title: `Why ${wrongState.mv.san} slips`,
      tone: 'bad',
      lastMove: [wrongState.mv.from, wrongState.mv.to],
      maxPlies: 4,
    });
  }

  function renderControls() {
    const btn = (label, ic, kind, onclick) =>
      h('button', { class: `btn btn-${kind} btn-sm`, type: 'button', onclick }, icon(ic, 15), label);
    const nodes = phase === 'wrong' ? [
      btn('Take back', 'undo', 'primary', revertWrong),
      btn('Show better', 'play', 'secondary', showBetter),
      wrongState.ev.replyPv?.length ? btn('Show why', 'flag', 'secondary', showWhy) : null,
    ] : phase === 'done' ? [
      lastEval?.best?.pv?.length ? btn('Show better', 'play', 'secondary', showBetter) : null,
      btn('Next surprise', 'next', 'primary', () => startRound()),
    ] : [];
    actions.replaceChildren(...nodes.filter(Boolean));
    bar.sync({
      hint: myTurn() && trail.live,
      hintLabel: hintLevel ? `Hint ${hintLevel + 1}/3` : 'Hint',
      takeback: phase === 'wrong',
      back: trail.canBack,
      forward: trail.canForward,
    });
  }

  startRound();

  return () => {
    dead = true;
    clearTimers();
    q.cancel();
    demo.destroy();
    plan.destroy();
    bubble.destroy();
    voice.stop();
    board.destroy();
  };
}

// ================================================================== ROUTES ==

export const routes = [
  { path: '/openings', tab: 'openings', title: 'Openings', render: renderHome },
  { path: '/openings/course/:id', tab: 'openings', title: 'Opening course', render: renderCourse },
  { path: '/openings/learn/:id/:line', tab: 'openings', title: 'Learn', render: renderLearn, hideTabbar: true },
  { path: '/openings/practice/:id', tab: 'openings', title: 'Practice', render: renderPractice, hideTabbar: true },
  { path: '/openings/spar/:id', tab: 'openings', title: 'Handle Surprises', render: renderSpar, hideTabbar: true },
  { path: '/openings/review', tab: 'openings', title: 'Review', render: renderReview, hideTabbar: true },
  { path: '/openings/explorer', tab: 'openings', title: 'Explorer', render: renderExplorer },
  { path: '/openings/catalog', tab: 'openings', title: 'Opening catalog', render: renderCatalog },
];
