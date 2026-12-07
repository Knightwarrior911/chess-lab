// Coach section: coach home (/coach), unit detail (/coach/unit/:id) and drills (/coach/drills).
import { h, icon, avatar, progressRing, segmented, toast, formatCoachText, coachVoicePill } from '/js/ui.js';
import { Board } from '/js/board.js';
import { store } from '/js/store.js';
import { voice } from '/js/voice.js';
import { navigate, frame, headerButton, back, buildPath } from '/js/router.js';
import { miniBoard } from '/js/mini.js';
import { getJSON } from '/js/screens/home.js';
import {
  LEVELS, levelName, loadIndex, flatLessons, lessonProgress, nextLesson, getCoach, boardSettings,
  PlaySession, GOAL_LABEL, starRow,
} from '/js/screens/lesson.js';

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
  const weakPath = weak.length
    ? buildPath('/puzzles/practice', { themes: weak.map((t) => t.key).join(','), count: 15, title: 'Your weakest themes' })
    : buildPath('/puzzles/practice', { themes: 'hangingPiece,fork,mateIn1', count: 15, title: 'Tactics basics' });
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
      tile('flag', 'Drills', 'Practical positions', () => navigate('/coach/drills')),
      tile('trophy', 'Master Games', 'Guess the move', () => navigate('/masters')),
      tile('puzzle', 'Practice my weaknesses', weak.length ? weak.map((t) => prettyTheme(t.key, names)).join(', ') : 'Solve puzzles to find them', () => navigate(weakPath))));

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
  { id: 'checkmate', name: 'Checkmate drills' },
  { id: 'endgame', name: 'Endgame drills' },
  { id: 'attack', name: 'Attacking drills' },
  { id: 'defense', name: 'Defensive drills' },
  { id: 'opening', name: 'Opening drills' },
];

function pieceCount(fen) { return (fen.split(' ')[0].match(/[a-zA-Z]/g) || []).length; }
function categorize(step, fen) {
  if (step.goal === 'mate') return 'checkmate';
  if (step.goal === 'draw') return pieceCount(fen) <= 12 ? 'endgame' : 'defense';
  if (pieceCount(fen) <= 12 || step.goal === 'promote') return 'endgame';
  if ((Number(fen.split(' ')[5]) || 1) <= 12 && pieceCount(fen) >= 26) return 'opening';
  return 'attack';
}

let drillsCachePromise = null;
async function loadDrills() {
  if (drillsCachePromise) return drillsCachePromise;
  drillsCachePromise = (async () => {
    const [classic, units] = await Promise.all([getJSON('/data/drills.json'), loadIndex()]);
    const list = [];
    for (const d of classic?.drills || []) {
      list.push({ ...d, key: d.id, source: 'classic', category: d.category || categorize(d, d.fen) });
    }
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
  })();
  return drillsCachePromise;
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

async function renderDrills(root, params, query) {
  const drills = await loadDrills();
  if (query.play) return renderDrillPlay(root, drills, query.play);

  const f = frame(root, { title: 'Drills', back: '/coach', bodyClass: 'coach-drills' });
  const res = store.get('coach.drills') || {};
  const solved = drills.filter((d) => res[d.key]?.ok).length;
  const content = h('div');
  f.body.append(
    h('div', { class: 'card coach-drills-hero' },
      h('div', { class: 'coach-drills-hero-text' },
        h('div', { class: 'home-card-title' }, 'Practical drills'),
        h('div', { class: 'home-card-sub' }, 'Play key positions out against Stockfish until you reach the goal. Technique you can trust in your own games.')),
      progressRing(drills.length ? (solved / drills.length) * 100 : 0, 56)),
    h('div', { class: 'coach-drills-tabs' }, segmented([{ value: 'classic', label: 'Classic positions' }, { value: 'lessons', label: 'From lessons' }], drillsTab, (v) => { drillsTab = v; draw(); })),
    content);

  function draw() {
    content.replaceChildren();
    if (drillsTab === 'classic') {
      for (const cat of CATEGORIES) {
        const ds = drills.filter((d) => d.source === 'classic' && d.category === cat.id);
        if (!ds.length) continue;
        const done = ds.filter((d) => res[d.key]?.ok).length;
        content.append(h('div', { class: 'section-title coach-drill-head' }, h('span', cat.name), h('span', { class: 'muted' }, `${done}/${ds.length}`)),
          h('div', { class: 'list' }, ds.map(drillRow)));
      }
    } else {
      const lessonDrills = drills.filter((d) => d.source === 'lesson');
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

  const header = h('header', { class: 'screen-header' },
    h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => back('/coach/drills') }, icon('back')),
    h('div', { class: 'screen-header-title' }, d.title),
    h('div', { class: 'screen-header-right' }, headerButton('volume', () => voice.speak(bubbleText.textContent), 'Replay voice')));
  const info = h('div', { class: 'lesson-play-info' });
  const boardEl = h('div', { class: 'lesson-board' });
  const bubbleText = h('div', { class: 'lesson-bubble-text' });
  let currentText = '';
  const drillPill = coachVoicePill({ voice, store, getText: () => currentText, label: 'Coach Elias' });
  const bubble = h('div', { class: 'lesson-bubble' }, drillPill.el, bubbleText);
  const actions = h('div', { class: 'lesson-actions' });
  const drillAv = avatar('/img/coach.svg', 44);
  const coachRow = h('div', { class: 'lesson-coach', dataset: { coachInline: '1' } }, drillAv, bubble);
  const unsubDrill = voice.subscribe((st) => drillAv.classList.toggle('speaking', st.speaking && st.text === currentText));
  root.append(h('div', { class: 'screen lesson-screen drill-screen' }, header,
    h('div', { class: 'lesson-stage' },
      h('div', { class: 'drill-goal' }, h('span', { class: `pill goal-${d.goal}` }, GOAL_LABEL[d.goal] || d.goal), h('span', { class: 'drill-goal-text' }, d.description || '')),
      h('div', { class: 'lesson-board-wrap' }, boardEl),
      h('div', { class: 'lesson-panel' }, coachRow, info, actions))));

  const board = new Board(boardEl, { fen: d.fen, interactive: 'none', ...boardSettings() });
  const say = (text, kind = '', speak = true) => {
    currentText = text || '';
    bubbleText.replaceChildren(formatCoachText(currentText));
    bubble.className = `lesson-bubble${kind ? ' ' + kind : ''}`;
    if (speak) voice.speak(currentText, { inline: true });
  };
  const btn = (label, onclick, kind = 'secondary') => h('button', { class: `btn btn-${kind}`, onclick }, label);
  const intro = d.tip || (d.source === 'classic' ? `${GOAL_LABEL[d.goal]} — ${d.description}` : d.description) || `${GOAL_LABEL[d.goal]}.`;

  const session = new PlaySession({
    board, fen: d.fen, goal: d.goal, maxMoves: d.maxMoves, engine: d.engine,
    onStatus: ({ moves, maxMoves, thinking }) => info.replaceChildren(
      h('span', { class: 'muted' }, `Move ${Math.min(moves + 1, maxMoves)} of ${maxMoves}`),
      thinking ? h('span', { class: 'lesson-thinking' }, 'Thinking…') : null),
    onEnd: ({ ok, reason, moves }) => {
      const prev = drillResult(d.key) || { ok: false, best: null, tries: 0 };
      const best = ok && d.goal !== 'draw' ? (prev.best ? Math.min(prev.best, moves) : moves) : prev.best;
      store.set(`coach.drills.${d.key}`, { ok: prev.ok || ok, best, tries: (prev.tries || 0) + 1, ms: Date.now() });
      const record = ok && d.goal !== 'draw' && (!prev.best || moves < prev.best) && prev.ok ? ' A new personal best!' : '';
      say(`${reason}${ok ? record : ' Have another go — you will get it.'}`, ok ? 'good' : 'bad');
      actions.replaceChildren(
        btn([icon('refresh', 18), ok ? 'Again' : 'Try again'], () => begin(), ok ? 'secondary' : 'primary'),
        nextDrill ? btn(['Next drill', icon('chevron', 18)], () => navigate(buildPath('/coach/drills', { play: nextDrill.key }), { replace: true }), ok ? 'primary' : 'secondary') : btn('All drills', () => navigate('/coach/drills'), ok ? 'primary' : 'secondary'));
    },
  });
  const playing = () => actions.replaceChildren(
    btn([icon('lightbulb', 18), 'Hint'], async () => { const x = await session.hint(); if (x) say(x.text); }),
    btn([icon('refresh', 18), 'Restart'], () => begin()),
    btn([icon('flag', 18), 'Give up'], () => session.giveUp(), 'ghost'));
  function begin() { say(intro); playing(); session.start(); }
  begin();

  return () => {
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
