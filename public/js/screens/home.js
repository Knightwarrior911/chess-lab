// Home: prioritized welcome and stable actions above the fold, reconciled 5-item Today checklist,
// due game retests, sample-qualified progress, optional compact coach note, and Play/Practice/Study directory.
import { h, icon, pieceUrl, formatCoachText, coachVoicePill } from '/js/ui.js';
import { store } from '/js/store.js';
import { voice } from '/js/voice.js';
import { miniBoard, sparkline } from '/js/mini.js';
import { Chess } from '/js/vendor/chess.js';
import { focusPlan, streakNow, solvedToday } from '/js/screens/puzzles.js';
import { nextGameRetest } from '/js/retest.js';

const cache = {};
export async function getJSON(url) {
  if (!cache[url]) cache[url] = fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return cache[url];
}

export function todayISO(d = new Date()) {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
}

const LEVEL_ORDER = ['beginner', 'novice', 'intermediate', 'advanced', 'expert', 'master'];
const levelRank = (id) => {
  const i = LEVEL_ORDER.indexOf(id);
  return i < 0 ? 99 : i;
};

/** True when a lesson has unfinished progress (advanced past step 1 or saved within-step selections). */
export function hasLessonProgress(entry) {
  if (!entry || entry.done) return false;
  if ((entry.step || 0) > 0) return true;
  const states = entry.stepStates;
  if (!states || typeof states !== 'object') return false;
  return Object.values(states).some((st) => st && (st.done || (Array.isArray(st.found) && st.found.length > 0) || (st.li || 0) > 0 || st.choice != null));
}

/** Ordered units + next recommended lesson, shared conceptually with Coach/Lesson resume rules. */
export function pickNextLessonFromIndex(index, progress = {}, lastLessonId = null) {
  const rawUnits = (index?.units || []).filter((u) => u && u.id && Array.isArray(u.lessons));
  const units = [...rawUnits].sort((a, b) => levelRank(a.level) - levelRank(b.level) || (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id, undefined, { numeric: true }));
  const all = [];
  for (const unit of units) {
    for (const l of unit.lessons) all.push({ ...l, unit });
  }
  const inProgress = all
    .filter((l) => hasLessonProgress(progress[l.id]))
    .sort((a, b) => (progress[b.id]?.ms || 0) - (progress[a.id]?.ms || 0))[0];
  if (inProgress) return inProgress;
  if (lastLessonId) {
    const li = all.findIndex((l) => l.id === lastLessonId);
    if (li >= 0) {
      const after = all.slice(li + 1).find((l) => !progress[l.id]?.done);
      if (after) return after;
    }
  }
  return all.find((l) => !progress[l.id]?.done) || null;
}

/** Eligible bot/coach games used for performance strength estimation (most recent 20). */
export function strengthGames() {
  return (store.get('games') || [])
    .filter((g) => (g.mode === 'bot' || g.mode === 'coach') && g.opp?.elo && g.result !== '*')
    .slice(0, 20);
}

/** Performance rating over the last 20 bot/coach games (FIDE-style linear approximation). */
export function estimateStrength() {
  const games = strengthGames();
  if (games.length < 3) return null;
  let score = 0;
  let opp = 0;
  for (const g of games) {
    opp += g.opp.elo;
    const won = (g.result === '1-0' && g.color === 'white') || (g.result === '0-1' && g.color === 'black');
    const draw = g.result === '1/2-1/2';
    score += won ? 1 : draw ? 0.5 : 0;
  }
  const p = score / games.length;
  return Math.max(100, Math.round(opp / games.length + 800 * (p - 0.5)));
}

export function gameOutcome(g) {
  if (g.result === '1/2-1/2') return 'draw';
  if (g.result === '*') return 'draw';
  const won = (g.result === '1-0' && g.color === 'white') || (g.result === '0-1' && g.color === 'black');
  return won ? 'win' : 'loss';
}

export function gameRow(g) {
  const out = gameOutcome(g);
  const acc = g.review?.accuracy?.[g.color];
  const date = new Date(g.ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return h('a', { class: 'list-item', href: `#/review?game=${encodeURIComponent(g.id)}` },
    h('span', { class: `game-row-result ${out}` }, out === 'win' ? 'W' : out === 'loss' ? 'L' : '½'),
    h('div', { style: { minWidth: 0 } },
      h('div', { class: 'list-item-title' }, `${g.opp?.name || 'Opponent'}${g.opp?.elo ? ` (${g.opp.elo})` : ''}`),
      h('div', { class: 'list-item-sub' }, [date, g.mode === 'coach' ? 'with Coach' : g.mode, g.reason, acc != null ? `${Math.round(acc)}% accuracy` : null].filter(Boolean).join(' · '))),
    h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
}

// ------------------------------------------------------------------ today's plan ---

const START = { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR', orientation: 'white', lastMove: null };

/** Position after `sans` from the standard start (or `fen`), for a board thumbnail. */
function positionAfter(sans, { fen, orientation = 'white' } = {}) {
  const c = fen ? new Chess(fen) : new Chess();
  let last = null;
  for (const san of sans) {
    try { last = c.move(san); } catch { break; }
  }
  return { fen: c.fen(), orientation, lastMove: last ? [last.from, last.to] : null };
}

async function lessonStep(today) {
  const index = await getJSON('/data/lessons/index.json');
  const progress = store.get('lessons') || {};
  const lastLessonId = store.get('coach.lastLesson') || null;
  const done = Object.values(progress).some((p) => p?.done && p.ms && todayISO(new Date(p.ms)) === today);
  const next = pickNextLessonFromIndex(index, progress, lastLessonId);

  if (!next) {
    return {
      done,
      href: '#/coach/drills',
      board: START,
      title: 'Play classic drills',
      meta: 'Drills · ~5 min',
      resumeText: 'All 180 lessons complete · Practice classic drills (~5 min)',
    };
  }
  const lesson = await getJSON(`/data/lessons/${next.id}.json`);
  const totalSteps = lesson?.steps?.length || next.steps || 0;
  const entry = progress[next.id];
  const inProg = hasLessonProgress(entry);
  const curStepNum = Math.min((entry?.step || 0) + 1, Math.max(1, totalSteps));
  // The first real position: not the start, and not two bare kings standing in for an empty board.
  const step = (inProg && lesson?.steps?.[entry?.step || 0]?.fen ? lesson.steps[entry?.step || 0] : null)
    || lesson?.steps.find((s) => s.fen && !s.fen.startsWith(START.fen) && s.fen.split(' ')[0].replace(/[^a-z]/gi, '').length > 2);
  const mins = next.minutes || 5;
  const stepTag = inProg && totalSteps ? `In progress · Step ${curStepNum}/${totalSteps}` : 'Lesson';
  return {
    done,
    inProgress: inProg,
    href: `#/lesson/${next.id}`,
    board: step ? { fen: step.fen, orientation: step.orient || 'white' } : START,
    title: next.title,
    meta: `${done ? 'Done today · Next: ' : ''}${stepTag} · ~${mins} min`,
    resumeText: inProg && totalSteps
      ? `Resuming: ${next.title} (step ${curStepNum} of ${totalSteps} · ~${mins} min)`
      : `Next lesson: ${next.title} · ~${mins} min`,
  };
}

async function puzzleStep(today) {
  const done = !!store.get('puzzles.daily')?.[today]?.ok;
  const step = {
    done,
    href: '#/puzzles/daily',
    board: START,
    title: 'Daily puzzle',
    meta: done ? 'Puzzle · Solved today · ~2 min' : 'Puzzle · ~2 min',
  };
  try {
    const { daily } = await import('/js/puzzledb.js');
    const p = await daily(today);
    const c = new Chess(p.fen);
    const m = c.move({ from: p.moves[0].slice(0, 2), to: p.moves[0].slice(2, 4), promotion: p.moves[0][4] });
    const white = c.turn() === 'w';
    step.board = { fen: c.fen(), orientation: white ? 'white' : 'black', lastMove: [m.from, m.to] };
    step.meta = done ? `Puzzle · Solved today (rated ${p.rating})` : `Puzzle · rated ${p.rating} · ~2 min`;
  } catch { /* offline before the first visit: the row still opens the puzzle screen */ }
  return step;
}

async function openingStep() {
  const now = Date.now();
  const due = [];
  let studied = 0;
  for (const [id, c] of Object.entries(store.get('openings') || {})) {
    for (const l of Object.values(c.lines || {})) {
      if (l.seen || l.srs) studied++;
      if (l.srs?.due && l.srs.due <= now) due.push(id);
    }
  }
  const index = (await getJSON('/data/openings/courses/index.json')) || [];
  const course = index.find((c) => c.id === (due[0] || 'italian-game'));
  const board = course ? positionAfter(course.first.split(' '), { orientation: course.side }) : START;
  if (due.length) {
    return {
      done: false,
      href: '#/openings/review',
      board,
      title: `Review ${due.length} opening line${due.length === 1 ? '' : 's'}`,
      meta: `Openings · ${course?.name || 'due today'} · ~3 min`,
    };
  }
  return studied ? {
    done: true,
    href: '#/openings',
    board,
    title: 'Openings up to date',
    meta: `Openings · ${studied} line${studied === 1 ? '' : 's'} studied · ~3 min`,
  } : {
    done: false,
    href: '#/openings',
    board,
    title: 'Learn an opening',
    meta: `Openings · ${index.length} courses · ~3 min`,
  };
}

async function gameStep(today) {
  const games = store.get('games') || [];
  const unreviewed = games.find((g) => !g.review && g.moves?.length >= 6);
  if (unreviewed) {
    const opp = unreviewed.opp?.name || 'your opponent';
    return {
      done: false,
      href: `#/review?game=${encodeURIComponent(unreviewed.id)}&narrate=1`,
      board: positionAfter(unreviewed.moves, { fen: unreviewed.startFen, orientation: unreviewed.color }),
      title: 'Review your last game',
      meta: `Game review · vs ${opp} · ~3 min`,
    };
  }
  const done = games.some((g) => g.ms && todayISO(new Date(g.ms)) === today);
  const bots = (await getJSON('/data/bots.json'))?.bots || [];
  if (games.length >= 2 && bots.length) {
    const target = estimateStrength() || store.get('coach.playRating') || 800;
    const bot = bots.filter((b) => b.category !== 'legends').reduce((best, b) => (Math.abs(b.elo - target) < Math.abs(best.elo - target) ? b : best));
    return {
      done,
      href: `#/bots?bot=${bot.id}`,
      board: START,
      title: `Play ${bot.name}`,
      meta: `Game · rated ${bot.elo} · ~10 min`,
    };
  }
  return {
    done,
    href: '#/play?coach=1',
    board: START,
    title: 'Play the coach',
    meta: `Game · level ${store.get('coach.playRating') || 800} · ~10 min`,
  };
}

const boardThumb = ({ fen, orientation, lastMove }) => miniBoard(fen, { orientation, lastMove, size: null });

const planRow = (s, isNext = false) => h('a', { class: `home-row${s.done ? ' done' : ''}${isNext ? ' is-next' : ''}`, href: s.href },
  boardThumb(s.board),
  h('div', { class: 'home-row-main' },
    h('div', { class: 'home-row-title' },
      h('span', s.title),
      isNext ? h('span', { class: 'home-next-pill' }, 'Next') : null),
    h('div', { class: 'home-row-sub' }, s.meta)),
  s.done ? h('span', { class: 'home-done', role: 'img', 'aria-label': 'Done' }, icon('check', 18)) : icon('chevron', 18));

function focusStep(today) {
  const { due, first } = focusPlan();
  const last = store.get('puzzles.focusHistory')?.at(-1);
  const done = !!last && todayISO(new Date(last.ms)) === today;
  return {
    done,
    href: '#/puzzles/focus',
    board: first || positionAfter(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6']),
    title: due ? 'Revisit your misses' : 'Five positions to solve',
    meta: done
      ? `${last.clean}/${last.total} without help · Last workout`
      : due
        ? `Focus · ${due} due · ~4 min`
        : 'Focus · Your level · ~4 min',
  };
}

/** One reconciled Today checklist: all 5 items remain visible in a fixed order so counts always match rows. */
async function todayPlan() {
  const today = todayISO();
  const [lesson, daily, openings, game] = await Promise.all([lessonStep(today), puzzleStep(today), openingStep(), gameStep(today)]);
  const focus = focusStep(today);
  const steps = [lesson, focus, daily, openings, game];
  const doneCount = steps.filter((s) => s.done).length;
  const nextIdx = steps.findIndex((s) => !s.done);
  const section = h('section', { class: 'home-section' },
    h('div', { class: 'home-section-head' },
      h('h2', 'Today'),
      h('span', { class: 'home-steps', role: 'img', 'aria-label': `${doneCount} of ${steps.length} items done` }, steps.map((s) => h('i', { class: s.done ? 'on' : '' }))),
      h('span', { class: 'home-count' }, `${doneCount} of ${steps.length} done`)),
    h('div', { class: 'home-rows' }, steps.map((s, i) => planRow(s, i === nextIdx))));
  return { section, lesson };
}

// ------------------------------------------------------------------ the rest of the page ---

function gameRetest() {
  const move = nextGameRetest(store.get('coach.mistakes'), store.get('games') || []);
  if (!move) return null;
  return h('section', { class: 'home-section' },
    h('div', { class: 'home-section-head' }, h('h2', 'From your games')),
    planRow({
      href: `#/coach/weaknesses/train?mistake=${encodeURIComponent(move.id)}`,
      board: { fen: move.fenBefore, orientation: move.color === 'w' ? 'white' : 'black', lastMove: move.lastMove },
      title: `Move ${move.moveNum} against ${move.oppName}`,
      meta: move.fixed ? 'Recall test · Solve again without help' : 'Find a better move, then try similar positions',
    }));
}

function focusProgress(sets) {
  if (!sets?.length) return null;
  const recent = sets.slice(-5);
  let reviewed = 0, recalled = 0, total = 0, clean = 0;
  for (const s of recent) {
    reviewed += s.reviewed;
    recalled += s.recalled;
    total += s.total;
    clean += s.clean;
  }
  return h('a', { class: 'home-row', href: '#/puzzles/focus' },
    h('div', { class: 'home-row-main' },
      h('div', { class: 'home-row-title' }, `Focus · ${clean}/${total} without help`),
      h('div', { class: 'home-row-sub' }, `${recent.length === 1 ? 'Last workout' : `Last ${recent.length} workouts`} · ${reviewed ? `${recalled}/${reviewed} reviews solved unaided` : 'No reviews yet'}`)),
    icon('chevron', 18));
}

function progress() {
  const p = store.get('puzzles') || {};
  const ratedHistory = p.history || [];
  const ratedCount = ratedHistory.length;
  const logEntries = Object.values(p.log || {});
  const logAttempted = logEntries.length;
  const logSolved = logEntries.filter((x) => x.ok).length;
  const eligibleGames = strengthGames();
  const strength = estimateStrength();
  const streak = streakNow();

  const stat = (href, label, value, sub, extra = null) => h('a', { class: 'home-stat', href },
    h('span', { class: 'home-stat-label' }, label),
    h('span', { class: 'home-stat-value' }, value),
    extra,
    h('span', { class: 'home-stat-sub' }, sub));

  const sparkPts = ratedHistory.slice(-30).map((x) => x[1]);
  const pzValue = ratedCount ? String(Math.round(p.rating?.r || 800)) : '—';
  const pzSub = ratedCount
    ? `${ratedCount} rated${ratedCount < 10 ? ' · prov.' : ' · all-time'}`
    : (logAttempted ? `${logSolved}/${logAttempted} unrated` : '0 rated puzzles');
  const strSub = strength
    ? `${eligibleGames.length} games${eligibleGames.length < 10 ? ' · prov.' : ' (last 20)'}`
    : `${eligibleGames.length}/3 games needed`;
  const streakSub = logAttempted
    ? `${solvedToday()} today · ${logSolved}/${logAttempted} solved`
    : `${solvedToday()} solved today`;

  return h('section', { class: 'home-section' },
    h('div', { class: 'home-section-head' },
      h('h2', 'Progress'),
      h('a', { class: 'home-link', href: '#/me' }, 'Full stats')),
    h('div', { class: 'home-stats' },
      stat('#/puzzles/stats', 'Puzzle rating', pzValue, pzSub, sparkPts.length > 1 ? sparkline(sparkPts, { width: 84, height: 15 }) : null),
      stat('#/me', 'Playing strength', strength ? String(strength) : '–', strSub),
      stat('#/puzzles', 'Streak', `${streak} day${streak === 1 ? '' : 's'}`, streakSub)),
    focusProgress(p.focusHistory) || []);
}

const TOOLS = [
  ['Play', [
    ['#/play?coach=1', 'coach', 'Coach game', 'Moves explained as you play'],
    ['#/bots', 'bot', 'Bots', 'From 250 to 3200'],
    ['#/play/friend', 'users', 'Play a friend', 'Live on two devices'],
    ['#/play/camera', 'camera', 'Real board', 'The camera follows your moves'],
  ]],
  ['Practice', [
    ['#/puzzles/rush/3', 'clock', 'Puzzle Rush', '3 minutes, 5 minutes or survival'],
    ['#/coach/drills', 'flag', 'Drills', 'Play key positions to a goal'],
    ['#/coach/weaknesses', 'target', 'Weakness Lab', 'Train what costs you games'],
  ]],
  ['Study', [
    ['#/masters', 'trophy', 'Master games', 'Guess the move, or watch'],
    ['#/openings/explorer', 'compass', 'Opening explorer', 'What masters play, move by move'],
    ['#/analysis', 'analysis', 'Analysis board', 'Any position, with the engine'],
  ]],
];

function tools() {
  return h('section', { class: 'home-tools' }, TOOLS.map(([title, items]) => h('div', { class: 'home-section' },
    h('div', { class: 'home-section-head' }, h('h2', title)),
    h('div', { class: 'home-rows' }, items.map(([href, ic, label, sub]) => h('a', { class: 'home-row', href },
      h('span', { class: 'home-row-icon' }, icon(ic, 20)),
      h('div', { class: 'home-row-main' },
        h('div', { class: 'home-row-title' }, label),
        h('div', { class: 'home-row-sub' }, sub)),
      icon('chevron', 18)))))));
}

function recentGames() {
  const games = (store.get('games') || []).slice(0, 4);
  if (!games.length) return null;
  return h('section', { class: 'home-section' },
    h('div', { class: 'home-section-head' }, h('h2', 'Recent games'), h('a', { class: 'home-link', href: '#/me/games' }, 'View all')),
    h('div', { class: 'home-rows' }, games.map((g) => {
      const out = gameOutcome(g);
      const acc = g.review?.accuracy?.[g.color];
      return h('a', { class: 'home-row', href: `#/review?game=${encodeURIComponent(g.id)}` },
        h('span', { class: `home-result ${out}` }, { win: 'Won', loss: 'Lost', draw: 'Drew' }[out]),
        h('div', { class: 'home-row-main' },
          h('div', { class: 'home-row-title' }, `${g.opp?.name || 'Opponent'}${g.opp?.elo ? ` (${g.opp.elo})` : ''}`),
          h('div', { class: 'home-row-sub' }, [new Date(g.ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), acc != null ? `${Math.round(acc)}% accuracy` : 'Tap to review'].filter(Boolean).join(' · '))),
        icon('chevron', 18));
    })));
}

/** Compact, collapsed-by-default optional coach note so it never competes with primary actions. */
async function coachNote() {
  const tips = await getJSON('/data/tips.json');
  if (!tips?.length) return null;
  let i = Math.floor(Date.now() / 86400000) % tips.length;
  const preview = h('span', { class: 'home-note-preview' }, tips[i]);
  const text = h('p', { class: 'home-note-text' }, formatCoachText(tips[i]));
  const pill = coachVoicePill({ voice, store, getText: () => tips[i], label: 'Coach Elias' });
  const details = h('details', { class: 'home-section home-note', dataset: { coachInline: '1' } },
    h('summary', { class: 'home-note-summary' },
      h('span', { class: 'home-note-title' }, 'Coach’s note'),
      preview,
      h('span', { class: 'home-note-chev' }, icon('chevron', 16))),
    h('div', { class: 'home-note-body' },
      pill.el,
      text,
      h('button', {
        class: 'home-link',
        type: 'button',
        onclick: () => {
          i = (i + 1) % tips.length;
          preview.textContent = tips[i];
          text.replaceChildren(formatCoachText(tips[i]));
          voice.stop();
        },
      }, 'Next note')));
  return { el: details, destroy: pill.destroy };
}

async function renderHome(root) {
  const name = store.get('profile.name');
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const lessonsState = store.get('lessons') || {};
  const hasAnyActivity = !!(
    store.get('games')?.length
    || store.get('puzzles.history')?.length
    || Object.keys(store.get('puzzles.log') || {}).length
    || store.get('puzzles.focusHistory')?.length
    || Object.values(lessonsState).some((l) => l?.done || hasLessonProgress(l))
  );

  const isDark = () => document.documentElement.dataset.theme === 'dark';
  const themeBtn = h('button', {
    class: 'screen-header-btn',
    'aria-label': 'Switch light or dark theme',
    onclick: () => {
      const next = isDark() ? 'light' : 'dark';
      store.set('settings.theme', next);
      themeBtn.replaceChildren(icon(next === 'dark' ? 'sun' : 'moon', 20));
    },
  }, icon(isDark() ? 'sun' : 'moon', 20));

  // Stable primary and secondary entry points above the fold: locations never jump across visits.
  const playBtn = h('a', { class: 'btn btn-primary home-action-btn', href: '#/play?coach=1' },
    icon('play', 17),
    h('span', 'Play a game'));
  const learnBtn = h('a', { class: 'btn btn-secondary home-action-btn', href: '#/coach' },
    icon('book', 17),
    h('span', 'Continue learning'));
  const resumeHint = h('div', { class: 'home-resume-hint' }, 'Loading your next lesson…');

  const lead = h('div', { class: 'home-lead' },
    h('div', { class: 'home-hello' }, !hasAnyActivity ? [
      h('h1', 'Welcome to Chess Lab'),
      h('p', 'Play with a coach who explains the moves, review mistakes, and practise what matters.'),
    ] : [
      h('h1', `${greet}${name && name !== 'You' ? `, ${name}` : ''}`),
      h('span', new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })),
    ]),
    h('div', { class: 'home-actions' }, playBtn, learnBtn),
    resumeHint);

  const plan = h('div', { class: 'home-plan', 'aria-busy': 'true' },
    h('div', { class: 'home-rows-skeleton home-skeleton' }));
  const noteSlot = h('div', { class: 'home-note-slot' });
  const side = h('div', { class: 'home-side' }, gameRetest() || [], progress(), recentGames() || [], noteSlot);

  root.append(h('div', { class: 'screen home' },
    h('header', { class: 'home-top' },
      h('div', { class: 'home-wordmark' }, h('img', { src: pieceUrl('wN'), alt: '' }), 'Chess Lab'),
      themeBtn,
      h('a', { href: '#/me', class: 'screen-header-btn', 'aria-label': 'Profile' }, icon('user', 21)),
      h('a', { href: '#/settings', class: 'screen-header-btn', 'aria-label': 'Settings' }, icon('settings', 21))),
    h('div', { class: 'screen-body home-body' }, lead, plan, side, tools())));

  let disposed = false;
  let note = null;
  todayPlan().then(({ section, lesson }) => {
    if (disposed) return;
    learnBtn.setAttribute('href', lesson.href);
    resumeHint.textContent = lesson.resumeText || '';
    plan.replaceChildren(section);
    plan.removeAttribute('aria-busy');
  }).catch((e) => {
    console.error(e);
    if (!disposed) {
      resumeHint.textContent = 'Open Coach lessons or start a game anytime.';
      plan.replaceChildren(h('p', { class: 'muted' }, 'Today’s checklist could not load. Everything below still works.'));
    }
  });
  coachNote().then((n) => {
    if (disposed) { n?.destroy(); return; }
    note = n;
    if (n) noteSlot.replaceChildren(n.el);
  });
  return () => { disposed = true; note?.destroy(); };
}

export const routes = [
  { path: '/', tab: 'home', title: 'Home', render: renderHome },
];
