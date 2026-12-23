// Coach section: coach home (/coach), unit detail (/coach/unit/:id) and drills (/coach/drills).
import { h, icon, avatar, progressRing, segmented, toast, formatCoachText, coachVoicePill } from '/js/ui.js';
import { Board } from '/js/board.js';
import { Chess } from '/js/vendor/chess.js';
import { store } from '/js/store.js';
import { voice } from '/js/voice.js';
import { navigate, frame, headerButton, back, buildPath } from '/js/router.js';
import { miniBoard } from '/js/mini.js';
import { getJSON } from '/js/screens/home.js';
import {
  LEVELS, levelName, loadIndex, flatLessons, lessonProgress, nextLesson, getCoach, boardSettings,
  PlaySession, GOAL_LABEL, starRow, sleep, moveSound,
} from '/js/screens/lesson.js';
import { createPlanMode, createCoachLinePlayer } from '/js/plan.js';

// ----------------------------------------------------------------------- helpers ---

function unitStats(u) {
  const prog = store.get('lessons') || {};
  const done = u.lessons.filter((l) => prog[l.id]?.done).length;
  return { done, total: u.lessons.length, pct: u.lessons.length ? (done / u.lessons.length) * 100 : 0 };
}

function timeOfDay() {
  const hr = new Date().getHours();
  if (hr < 5) return 'Up late';
  if (hr < 12) return 'Good morning';
  if (hr < 17) return 'Good afternoon';
  if (hr < 22) return 'Good evening';
  return 'Burning the midnight oil';
}

// Lichess meta themes describe phase/length/outcome rather than a skill to practise.
const META_THEMES = new Set(['short', 'long', 'veryLong', 'oneMove', 'opening', 'middlegame', 'endgame', 'advantage', 'crushing', 'equality', 'master', 'masterVsMaster', 'superGM', 'mix', 'playerOfTheWeek']);

/** The 3 lowest-accuracy puzzle themes → [{key, acc, attempts}] (themes with ≥3 attempts preferred). */
export function weakestThemes(n = 3) {
  const themes = store.get('puzzles.themes') || {};
  const rows = Object.entries(themes)
    .filter(([k, v]) => !META_THEMES.has(k) && Array.isArray(v) && v[0] > 0)
    .map(([key, [attempts, solved]]) => ({ key, attempts, acc: solved / attempts }));
  const solid = rows.filter((r) => r.attempts >= 3);
  const pool = solid.length >= n ? solid : rows;
  return pool.sort((a, b) => a.acc - b.acc || b.attempts - a.attempts).slice(0, n);
}

async function themeNames() {
  const m = await getJSON('/data/puzzles/manifest.json');
  const map = {};
  for (const t of m?.themes || []) map[t.key] = t.name;
  return map;
}
const prettyTheme = (key, names) => names[key] || key.replace(/([A-Z])/g, ' $1').replace(/(\d)/g, ' $1').replace(/^./, (c) => c.toUpperCase()).trim();

function greeting(units, next, weak, names) {
  const tod = timeOfDay();
  const all = flatLessons(units);
  const prog = store.get('lessons') || {};
  const done = all.filter((l) => prog[l.id]?.done).length;
  const last = all.find((l) => l.id === store.get('coach.lastLesson'));
  const lastMs = last ? prog[last.id]?.ms || 0 : 0;
  let text;
  if (!all.length) text = `${tod}! My lessons are still being prepared — meanwhile, let's play a game or study some master games.`;
  else if (!next) text = `${tod}! You've completed every lesson I have so far — ${done} of them. Let's stay sharp with drills, master games, or a game against me.`;
  else if (done === 0 && !(prog[next.id]?.step > 0)) text = `${tod}! I'm Elias, your coach. Let's start at the very beginning with ${next.title} — it only takes about ${next.minutes || 5} minutes.`;
  else if (!prog[next.id]?.done && prog[next.id]?.step > 0) text = `${tod}! You're partway through ${next.title}. Shall we pick it up where we left off?`;
  else if (last && prog[last.id]?.done && Date.now() - lastMs < 36 * 3600e3) text = `${tod}! Great work on ${last.title}. Next up is ${next.title}.`;
  else text = `${tod}! Welcome back — you've finished ${done} of ${all.length} lessons. Ready for ${next.title}?`;
  const w = weak.find((t) => t.acc < 0.55 && t.attempts >= 3);
  if (w && next) text += ` And your ${prettyTheme(w.key, names).toLowerCase()} puzzles could use a little attention.`;
  return text;
}

let greetedThisSession = false;

// ----------------------------------------------------------------------- /coach ---

async function renderCoach(root) {
  const { body } = frame(root, { title: 'Coach', back: false, bodyClass: 'coach-home' });
  const [units, coach, names] = await Promise.all([loadIndex(), getCoach(), themeNames()]);
  const next = nextLesson(units);
  const weak = weakestThemes(3);
  const all = flatLessons(units);
  const prog = store.get('lessons') || {};
  const doneCount = all.filter((l) => prog[l.id]?.done).length;
  const text = greeting(units, next, weak, names);

  // Hero
  const heroAvatar = avatar(coach.avatar, 76);
  const heroPill = coachVoicePill({ voice, store, getText: () => text, label: 'Coach Elias' });
  const unsubHero = voice.subscribe((st) => heroAvatar.classList.toggle('speaking', st.speaking && st.text === text));
  body.append(h('div', { class: 'coach-hero', dataset: { coachInline: '1' } },
    h('div', { class: 'coach-hero-top' },
      heroAvatar,
      h('div', { class: 'coach-hero-id' },
        h('div', { class: 'coach-hero-name' }, coach.name),
        h('div', { class: 'coach-hero-sub' }, `${doneCount} of ${all.length} lessons complete`))),
    h('div', { class: 'coach-hero-bubble' }, heroPill.el, h('div', null, formatCoachText(text)))));
  if (!greetedThisSession) { greetedThisSession = true; voice.speak(text, { inline: true }); }

  // Continue learning
  if (next) {
    const p = prog[next.id];
    const total = next.steps || 0;
    const pct = p && !p.done && p.step > 0 && total ? (p.step / total) * 100 : 0;
    body.append(h('div', { class: 'section-title' }, 'Continue learning'),
      h('a', { class: 'card coach-continue', href: `#/lesson/${next.id}` },
        progressRing(pct, 52),
        h('div', { class: 'coach-continue-main' },
          h('div', { class: 'home-card-kicker' }, `${levelName(next.unit.level)} · ${next.unit.title}`),
          h('div', { class: 'home-card-title' }, next.title),
          h('div', { class: 'home-card-sub' }, [next.summary, `${next.minutes || 5} min`].filter(Boolean).join(' · '))),
        h('span', { class: 'btn btn-primary coach-continue-go' }, pct > 0 ? 'Resume' : 'Start')));
  }

  // Quick actions
  const lastGame = (store.get('games') || [])[0];
  const detectedCount = Object.keys(store.get('coach.mistakes') || {}).length;
  const weakSub = detectedCount
    ? `Fresh similar situations · ${detectedCount} patterns`
    : weak.length ? weak.map((t) => prettyTheme(t.key, names)).join(', ') : 'Train similar situations & themes';
  const tile = (ic, title, sub, onclick, cls = '') => h('button', { class: `coach-action ${cls}`, onclick },
    h('span', { class: 'coach-action-icon' }, icon(ic, 22)),
    h('span', { class: 'coach-action-title' }, title),
    h('span', { class: 'coach-action-sub' }, sub));
  body.append(h('div', { class: 'section-title' }, 'Train with Elias'),
    h('div', { class: 'coach-actions' },
      tile('coach', 'Play with Coach', `Adaptive · ${store.get('coach.playRating') || 800}`, () => navigate('/play?coach=1'), 'wide primary'),
      tile('analysis', 'Review last game', lastGame ? `vs ${lastGame.opp?.name || 'opponent'}` : 'No games yet', () => {
        if (!lastGame) { toast('Play a game first — then I can walk you through it.'); return; }
        navigate(buildPath('/review', { game: lastGame.id, narrate: 1 }));
      }, lastGame ? '' : 'dim'),
      tile('flag', 'Drills', 'Opening, middlegame & endgame', () => navigate('/coach/drills')),
      tile('trophy', 'Master Games', 'Train key turning points', () => navigate('/masters')),
      tile('target', 'Practice my weaknesses', weakSub, () => navigate('/coach/weaknesses'))));

  // Learning path
  body.append(h('div', { class: 'section-title' }, 'Learning path'));
  if (!units.length) body.append(h('div', { class: 'card muted' }, 'Lessons are on their way.'));
  const nextUnitIdx = next ? units.findIndex((u) => u.id === next.unit.id) : units.length;
  for (const lv of LEVELS) {
    const us = units.filter((u) => u.level === lv.id);
    if (!us.length) continue;
    const lessons = us.flatMap((u) => u.lessons);
    const lvDone = lessons.filter((l) => prog[l.id]?.done).length;
    body.append(h('div', { class: 'coach-level' },
      h('div', { class: 'coach-level-head' },
        h('span', { class: `coach-level-dot lv-${lv.id}` }),
        h('span', { class: 'coach-level-name' }, lv.name),
        h('span', { class: 'coach-level-range' }, lv.range),
        h('span', { class: 'spacer' }),
        h('span', { class: 'coach-level-count' }, `${lvDone}/${lessons.length}`)),
      h('div', { class: 'coach-units' }, us.map((u) => {
        const st = unitStats(u);
        const i = units.indexOf(u);
        const looksLocked = i > nextUnitIdx && st.done === 0;
        return h('a', { class: `coach-unit${looksLocked ? ' looks-locked' : ''}${st.done === st.total ? ' complete' : ''}`, href: `#/coach/unit/${u.id}` },
          progressRing(st.pct, 48),
          h('div', { class: 'coach-unit-main' },
            h('div', { class: 'coach-unit-title' }, u.title),
            h('div', { class: 'coach-unit-sub' }, `${st.done}/${st.total} lessons${u.description ? ' · ' + u.description : ''}`)),
          looksLocked ? h('span', { class: 'coach-unit-lock' }, icon('lock', 18)) : h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
      }))));
  }
  return () => { heroPill.destroy(); unsubHero(); };
}

// ----------------------------------------------------------------- /coach/unit/:id ---

async function renderUnit(root, { id }) {
  const f = frame(root, { title: 'Unit', back: '/coach', bodyClass: 'coach-unit-page' });
  const units = await loadIndex();
  let unit = units.find((u) => u.id === id);
  if (!unit) {
    const raw = await getJSON(`/data/lessons/units/${id}.json`);
    if (raw) {
      const metas = await Promise.all((raw.lessons || []).map(async (lid) => {
        const l = await getJSON(`/data/lessons/${lid}.json`);
        return l ? { id: l.id, title: l.title, level: l.level, minutes: l.minutes, summary: l.summary, steps: l.steps?.length || 0, practice: !!l.practice } : null;
      }));
      unit = { ...raw, lessons: metas.filter(Boolean) };
    }
  }
  if (!unit) {
    f.body.append(h('div', { class: 'empty-state' }, h('h2', 'Unit not found'), h('button', { class: 'btn btn-primary', onclick: () => navigate('/coach') }, 'Back to Coach')));
    return;
  }
  f.title(unit.title);
  const st = unitStats(unit);
  const prog = store.get('lessons') || {};
  const firstOpen = unit.lessons.find((l) => !prog[l.id]?.done);
  const minutes = unit.lessons.reduce((s, l) => s + (l.minutes || 5), 0);
  f.body.append(h('div', { class: 'card coach-unit-hero' },
    h('div', { class: 'row' },
      h('div', { style: { flex: 1, minWidth: 0 } },
        h('span', { class: `pill lv-pill lv-${unit.level}` }, levelName(unit.level)),
        h('h2', { class: 'coach-unit-hero-title' }, unit.title),
        h('div', { class: 'muted' }, `${unit.lessons.length} lessons · about ${minutes} min`)),
      progressRing(st.pct, 64)),
    unit.description ? h('p', { class: 'coach-unit-desc' }, unit.description) : null,
    h('button', { class: 'btn btn-primary btn-block', onclick: () => navigate(`/lesson/${(firstOpen || unit.lessons[0]).id}`) },
      st.done === 0 ? 'Start unit' : firstOpen ? 'Continue unit' : 'Review unit')));

  f.body.append(h('div', { class: 'section-title' }, 'Lessons'),
    h('div', { class: 'list coach-lessons' }, unit.lessons.map((l, k) => {
      const p = prog[l.id];
      const partial = p && !p.done && p.step > 0;
      return h('a', { class: `list-item coach-lesson${p?.done ? ' done' : ''}`, href: `#/lesson/${l.id}` },
        h('span', { class: 'coach-lesson-num' }, p?.done ? icon('check', 18) : String(k + 1)),
        h('div', { class: 'coach-lesson-main' },
          h('div', { class: 'list-item-title' }, l.title),
          l.summary ? h('div', { class: 'coach-lesson-summary' }, l.summary) : null,
          h('div', { class: 'list-item-sub' },
            [`${l.minutes || 5} min`, `${l.steps || 0} steps`, l.practice ? 'puzzle practice' : null, partial ? `in progress · step ${p.step + 1}/${l.steps}` : null].filter(Boolean).join(' · '))),
        p?.done && p.best ? starRow(p.best, 14) : h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
    })));
}

// ---------------------------------------------------------------- /coach/drills ---

const CATEGORIES = [
  { id: 'opening', name: 'Opening drills', short: 'Opening' },
  { id: 'middlegame', name: 'Middlegame drills', short: 'Middlegame' },
  { id: 'attack', name: 'Attacking drills', short: 'Attacking' },
  { id: 'defense', name: 'Defensive drills', short: 'Defensive' },
  { id: 'endgame', name: 'Endgame drills', short: 'Endgame' },
  { id: 'checkmate', name: 'Checkmate drills', short: 'Checkmate' },
];

function pieceCount(fen) { return (fen.split(' ')[0].match(/[a-zA-Z]/g) || []).length; }
function categorize(step, fen) {
  if (step.goal === 'mate') return 'checkmate';
  if (step.goal === 'draw') return pieceCount(fen) <= 12 ? 'endgame' : 'defense';
  if (pieceCount(fen) <= 12 || step.goal === 'promote') return 'endgame';
  if ((Number(fen.split(' ')[5]) || 1) <= 12 && pieceCount(fen) >= 26) return 'opening';
  return 'middlegame';
}

async function loadClassicDrills() {
  const classic = await getJSON('/data/drills.json');
  return (classic?.drills || []).map((d) => ({ ...d, key: d.id, source: 'classic', category: d.category || categorize(d, d.fen) }));
}

// Reads every lesson file (about 180), so only the "From lessons" tab and its drills wait for it.
let lessonDrillsPromise = null;
async function loadLessonDrills() {
  if (lessonDrillsPromise) return lessonDrillsPromise;
  lessonDrillsPromise = (async () => {
    const units = await loadIndex();
    const list = [];
    const candidates = flatLessons(units).filter((meta) => meta.hasPlay !== false);
    const lessons = await Promise.all(candidates.map(async (meta) => ({ meta, lesson: await getJSON(`/data/lessons/${meta.id}.json`) })));
    for (const { meta, lesson } of lessons) {
      if (!lesson?.steps) continue;
      let lastFen = null;
      lesson.steps.forEach((s, i) => {
        if (s.fen) lastFen = s.fen;
        if (s.t !== 'play') return;
        const fen = s.fen || lastFen;
        if (!fen) return;
        const n = lesson.steps.slice(0, i + 1).filter((x) => x.t === 'play').length;
        list.push({
          key: `${lesson.id}~${i}`, source: 'lesson', fen, goal: s.goal || 'win', maxMoves: s.maxMoves || 40, engine: s.engine || null,
          title: n > 1 ? `${lesson.title} (${n})` : lesson.title, description: s.say || '', category: categorize(s, fen),
          level: lesson.level || meta.unit.level, unit: meta.unit, lessonId: lesson.id,
        });
      });
    }
    return list;
  })().catch((err) => {
    lessonDrillsPromise = null;
    throw err;
  });
  return lessonDrillsPromise;
}

function drillResult(key) { return (store.get('coach.drills') || {})[key] || null; }

function resultText(d, r) {
  if (!r) return null;
  if (!r.ok) return { cls: 'tried', text: `Tried ${r.tries}×` };
  if (d.goal === 'draw') return { cls: 'ok', text: 'Held' };
  return { cls: 'ok', text: r.best ? `Best: ${r.best} moves` : 'Solved' };
}

function drillRow(d) {
  const r = resultText(d, drillResult(d.key));
  const side = d.fen.split(' ')[1] === 'b' ? 'black' : 'white';
  return h('a', { class: 'list-item coach-drill', href: `#${buildPath('/coach/drills', { play: d.key })}` },
    miniBoard(d.fen, { orientation: side, size: 64 }),
    h('div', { class: 'coach-drill-main' },
      h('div', { class: 'list-item-title' }, d.title),
      h('div', { class: 'coach-drill-desc' }, d.description || ''),
      h('div', { class: 'coach-drill-meta' },
        h('span', { class: `pill goal-${d.goal}` }, GOAL_LABEL[d.goal] || d.goal),
        d.level ? h('span', { class: 'coach-drill-level' }, levelName(d.level)) : null,
        h('span', { class: 'coach-drill-level' }, side === 'white' ? 'White' : 'Black'))),
    r ? h('span', { class: `coach-drill-result ${r.cls}` }, r.cls === 'ok' ? icon('check', 16) : null, r.text) : h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
}

let drillsTab = 'classic';
let drillsCat = 'all';
let drillsUnsolved = false;

async function renderDrills(root, params, query) {
  if (query.play) return renderDrillPlay(root, await (query.play.includes('~') ? loadLessonDrills() : loadClassicDrills()), query.play);
  const classicDrills = await loadClassicDrills();
  let lessonDrills = null;
  if (query.cat && CATEGORIES.some((c) => c.id === query.cat)) {
    drillsTab = 'classic';
    drillsCat = query.cat;
  }

  const f = frame(root, { title: 'Drills', back: '/coach', bodyClass: 'coach-drills' });
  const res = store.get('coach.drills') || {};
  const ring = h('div');
  const filterRow = h('div', { class: 'chip-row coach-drill-filters' });
  const content = h('div');
  f.body.append(
    h('div', { class: 'card coach-drills-hero' },
      h('div', { class: 'coach-drills-hero-text' },
        h('div', { class: 'home-card-title' }, 'Practical drills'),
        h('div', { class: 'home-card-sub' }, 'Play opening, middlegame & endgame positions out against Stockfish until you reach the goal.')),
      ring),
    h('div', { class: 'coach-drills-tabs' }, segmented([{ value: 'classic', label: 'Classic positions' }, { value: 'lessons', label: 'From lessons' }], drillsTab, (v) => { drillsTab = v; draw(); })),
    filterRow,
    content);

  function renderFilters() {
    filterRow.hidden = drillsTab !== 'classic';
    if (drillsTab !== 'classic') return;
    const catChips = [{ id: 'all', short: 'All' }, ...CATEGORIES].map((c) => h('button', {
      class: `chip${drillsCat === c.id ? ' active' : ''}`,
      onclick: () => { drillsCat = c.id; draw(); },
    }, c.short));
    catChips.push(h('button', {
      class: `chip${drillsUnsolved ? ' active' : ''}`,
      onclick: () => { drillsUnsolved = !drillsUnsolved; draw(); },
    }, 'Unsolved'));
    filterRow.replaceChildren(...catChips);
  }

  function middlegamePuzzlesBanner() {
    return h('a', {
      class: 'list-item coach-drill-cta',
      href: `#${buildPath('/puzzles/practice', { themes: 'middlegame', count: 15, title: 'Middlegame puzzles' })}`,
    },
    h('span', { class: 'coach-action-icon', style: { marginBottom: 0 } }, icon('puzzle', 20)),
    h('div', { class: 'coach-drill-main' },
      h('div', { class: 'list-item-title' }, 'Middlegame tactical puzzles'),
      h('div', { class: 'coach-drill-desc' }, '3,240 rated middlegame puzzles — sharpen tactics & calculation')),
    h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
  }

  function draw() {
    renderFilters();
    content.replaceChildren();
    const drills = (drillsTab === 'classic' ? classicDrills : lessonDrills) || [];
    ring.replaceChildren(progressRing(drills.length ? (drills.filter((d) => res[d.key]?.ok).length / drills.length) * 100 : 0, 56));
    if (drillsTab === 'classic') {
      const cats = drillsCat === 'all' ? CATEGORIES : CATEGORIES.filter((c) => c.id === drillsCat);
      let shownAny = false;
      for (const cat of cats) {
        const allCat = drills.filter((d) => d.category === cat.id);
        const ds = drillsUnsolved ? allCat.filter((d) => !res[d.key]?.ok) : allCat;
        if (!ds.length && !(cat.id === 'middlegame' && drillsCat === 'middlegame')) continue;
        shownAny = true;
        const done = allCat.filter((d) => res[d.key]?.ok).length;
        content.append(h('div', { class: 'section-title coach-drill-head' }, h('span', cat.name), h('span', { class: 'muted' }, `${done}/${allCat.length}`)));
        if (ds.length) content.append(h('div', { class: 'list' }, ds.map(drillRow)));
        if (cat.id === 'middlegame') content.append(h('div', { class: 'list', style: { marginTop: '8px' } }, middlegamePuzzlesBanner()));
      }
      if (!shownAny) {
        content.append(h('div', { class: 'card empty-state' },
          h('div', { class: 'muted' }, 'Every drill in this filter is already solved!'),
          h('button', { class: 'btn btn-secondary', onclick: () => { drillsUnsolved = false; draw(); } }, 'Show solved drills')));
      }
    } else if (!lessonDrills) {
      content.append(h('div', { class: 'card muted' }, 'Loading lesson drills…'));
      loadLessonDrills().then((list) => {
        lessonDrills = list;
        if (drillsTab === 'lessons') draw();
      }).catch(() => content.replaceChildren(h('div', { class: 'card muted' }, 'Could not load the lesson drills. Check your connection and try again.')));
    } else {
      if (!lessonDrills.length) content.append(h('div', { class: 'card muted' }, 'Play-it-out exercises from lessons will appear here as lessons are added.'));
      const byUnit = new Map();
      for (const d of lessonDrills) { if (!byUnit.has(d.unit.id)) byUnit.set(d.unit.id, []); byUnit.get(d.unit.id).push(d); }
      for (const ds of byUnit.values()) {
        const u = ds[0].unit;
        content.append(h('div', { class: 'section-title coach-drill-head' }, h('span', `${u.title}`), h('span', { class: 'muted' }, levelName(u.level))),
          h('div', { class: 'list' }, ds.map(drillRow)));
      }
    }
  }
  draw();
}

function renderDrillPlay(root, drills, key) {
  const d = drills.find((x) => x.key === key);
  const tabbar = document.getElementById('tabbar');
  if (tabbar) tabbar.hidden = true;
  if (!d) {
    const f = frame(root, { title: 'Drill', back: '/coach/drills' });
    f.body.append(h('div', { class: 'empty-state' }, h('h2', 'Drill not found'), h('button', { class: 'btn btn-primary', onclick: () => navigate('/coach/drills', { replace: true }) }, 'All drills')));
    return () => { if (tabbar) tabbar.hidden = false; };
  }
  const list = drills.filter((x) => x.source === d.source && (d.source === 'lesson' || x.category === d.category));
  const nextDrill = list[list.indexOf(d) + 1] || null;

  let currentText = '';
  let hintBusy = false;
  let demoToken = 0;
  let dead = false;

  const planHeaderBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Plan moves', title: 'Plan mode' }, icon('compass', 20));
  const header = h('header', { class: 'screen-header' },
    h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => back('/coach/drills') }, icon('back')),
    h('div', { class: 'screen-header-title' }, d.title),
    h('div', { class: 'screen-header-right' },
      planHeaderBtn,
      headerButton('flip', () => board.flip(), 'Flip board'),
      headerButton('volume', () => currentText && voice.speak(currentText, { inline: true }), 'Replay voice')));
  const info = h('div', { class: 'lesson-play-info' });
  const boardEl = h('div', { class: 'lesson-board' });
  const bubbleText = h('div', { class: 'lesson-bubble-text' });
  const drillPill = coachVoicePill({ voice, store, getText: () => currentText, label: 'Coach Elias' });
  const bubble = h('div', { class: 'lesson-bubble' }, drillPill.el, bubbleText);
  const actions = h('div', { class: 'lesson-actions' });
  const drillAv = avatar('/img/coach.svg', 44);
  const coachRow = h('div', { class: 'lesson-coach', dataset: { coachInline: '1' } }, drillAv, bubble);
  const unsubDrill = voice.subscribe((st) => drillAv.classList.toggle('speaking', st.speaking && st.text === currentText));
  const screenEl = h('div', { class: 'screen lesson-screen drill-screen' });
  const board = new Board(boardEl, { fen: d.fen, interactive: 'none', ...boardSettings() });
  const demoBarEl = h('div', { class: 'play-demo-bar', hidden: true });
  const demo = createCoachLinePlayer({
    board,
    screenEl,
    barEl: demoBarEl,
    backLabel: 'Back to drill',
    onStart: () => {
      if (plan.active) plan.exit({ restoreBoard: false });
    },
    getRestoreState: () => {
      if (!session?.chess) return null;
      return {
        fen: session.chess.fen(),
        lastMove: board._lastMove ? [...board._lastMove] : null,
        interactive: (!session.ended && !session.busy) ? (session.student === 'w' ? 'white' : 'black') : 'none',
      };
    },
  });
  const plan = createPlanMode({
    board,
    screenEl,
    onEnter: () => { demoToken++; demo.stop({ restore: false }); },
    onChange: (on) => {
      planHeaderBtn.classList.toggle('plan-active', on);
      if (on) {
        actions.replaceChildren(btn([icon('compass', 18), 'Back to drill'], () => plan.exit(), 'secondary'));
      } else if (!session.ended) {
        playing();
      }
    },
    getState: () => {
      if (!session?.chess || session.busy) return null;
      return {
        fen: session.chess.fen(),
        lastMove: board._lastMove ? [...board._lastMove] : null,
        interactive: session.ended ? 'none' : (session.student === 'w' ? 'white' : 'black'),
        onMove: (m) => session._onStudentMove(m),
        canCommit: !session.ended && !session.busy,
        commitColor: session.student,
        onCommit: (mv) => {
          const played = board.playMove({ from: mv.from, to: mv.to, promotion: mv.promotion }, { animate: true });
          if (played) session._onStudentMove(mv);
        },
      };
    },
  });
  planHeaderBtn.onclick = () => plan.toggle();
  screenEl.append(header,
    h('div', { class: 'lesson-stage' },
      h('div', { class: 'drill-goal' }, h('span', { class: `pill goal-${d.goal}` }, GOAL_LABEL[d.goal] || d.goal), h('span', { class: 'drill-goal-text' }, d.description || '')),
      demoBarEl,
      plan.barEl,
      h('div', { class: 'lesson-board-wrap' }, boardEl),
      h('div', { class: 'lesson-panel' }, coachRow, info, actions)));
  root.append(screenEl);
  const say = (text, kind = '', speak = true) => {
    currentText = text || '';
    bubbleText.replaceChildren(formatCoachText(currentText));
    bubble.className = `lesson-bubble${kind ? ' ' + kind : ''}`;
    if (speak) voice.speak(currentText, { inline: true });
  };
  const btn = (label, onclick, kind = 'secondary') => h('button', { class: `btn btn-${kind}`, onclick }, label);
  const intro = d.tip || (d.source === 'classic' ? `${GOAL_LABEL[d.goal]} — ${d.description}` : d.description) || `${GOAL_LABEL[d.goal]}.`;

  async function watchBestLine(fen, pv) {
    if (!fen || !pv?.length || dead) return;
    demo.play({
      startFen: fen,
      ucis: pv,
      title: 'Suggested line',
      tone: 'good',
      maxPlies: 4,
      autoRestore: false,
    });
  }

  let undoBtn = null;
  let hintBtn = null;

  const session = new PlaySession({
    board, fen: d.fen, goal: d.goal, maxMoves: d.maxMoves, engine: d.engine,
    onStatus: ({ moves, maxMoves, thinking, canUndo }) => {
      info.replaceChildren(...[
        h('span', { class: 'muted' }, `Move ${Math.min(moves + 1, maxMoves)} of ${maxMoves}`),
        thinking ? h('span', { class: 'lesson-thinking' }, 'Thinking…') : null,
      ].filter(Boolean));
      if (undoBtn) undoBtn.disabled = !canUndo;
      if (hintBtn) hintBtn.disabled = thinking || hintBusy;
    },
    onEnd: ({ ok, reason, moves }) => {
      demoToken++;
      demo.stop({ restore: false });
      const prev = drillResult(d.key) || { ok: false, best: null, tries: 0 };
      const best = ok && d.goal !== 'draw' ? (prev.best ? Math.min(prev.best, moves) : moves) : prev.best;
      store.set(`coach.drills.${d.key}`, { ok: prev.ok || ok, best, tries: (prev.tries || 0) + 1, ms: Date.now() });
      const record = ok && d.goal !== 'draw' && (!prev.best || moves < prev.best) && prev.ok ? ' A new personal best!' : '';
      say(`${reason}${ok ? record : ' Have another go — you will get it.'}`, ok ? 'good' : 'bad');
      const watchBtn = !ok ? btn([icon('play', 16), 'Watch line'], async () => {
        watchBtn.disabled = true;
        const line = await session.bestLine(true);
        watchBtn.disabled = false;
        if (line && !dead) watchBestLine(line.fen, line.pv, false);
      }) : null;
      actions.replaceChildren(...[
        watchBtn,
        btn([icon('refresh', 18), ok ? 'Again' : 'Try again'], () => begin(), ok ? 'secondary' : 'primary'),
        nextDrill ? btn(['Next drill', icon('chevron', 18)], () => navigate(buildPath('/coach/drills', { play: nextDrill.key }), { replace: true }), ok ? 'primary' : 'secondary') : btn('All drills', () => navigate('/coach/drills'), ok ? 'primary' : 'secondary'),
      ].filter(Boolean));
    },
  });
  const playing = () => {
    hintBtn = btn([icon('lightbulb', 18), 'Hint'], async () => {
      if (hintBusy || session.busy || session.ended) return;
      hintBusy = true;
      hintBtn.disabled = true;
      const x = await session.hint();
      hintBusy = false;
      if (dead) return;
      hintBtn.disabled = session.busy || session.ended;
      if (x) {
        say(x.text);
        if (x.level >= 2 && x.pv?.length) watchBestLine(x.fen, x.pv, true);
      }
    });
    undoBtn = btn([icon('undo', 18), 'Undo'], () => {
      demoToken++;
      demo.stop({ restore: false });
      if (session.undo()) say('Move taken back — try a stronger plan.', '', false);
    });
    undoBtn.disabled = !session.canUndo();
    actions.replaceChildren(
      hintBtn,
      btn([icon('compass', 18), 'Plan'], () => plan.toggle()),
      undoBtn,
      btn([icon('refresh', 18), 'Restart'], () => begin()),
      btn([icon('flag', 18), 'Give up'], () => { demoToken++; demo.stop({ restore: false }); if (plan.active) plan.exit({ restoreBoard: false }); session.giveUp(); }, 'ghost'));
  };
  function begin() { demoToken++; demo.stop({ restore: false }); if (plan.active) plan.exit({ restoreBoard: false }); hintBusy = false; say(intro); session.start(); playing(); }
  begin();

  return () => {
    dead = true;
    demoToken++;
    demo.destroy();
    plan.destroy();
    drillPill.destroy();
    unsubDrill();
    session.destroy();
    board.destroy();
    voice.stop();
  };
}

export const routes = [
  { path: '/coach', tab: 'coach', title: 'Coach', render: renderCoach },
  { path: '/coach/unit/:id', tab: 'coach', title: 'Unit', render: renderUnit },
  { path: '/coach/drills', tab: 'coach', title: 'Drills', render: renderDrills },
];
