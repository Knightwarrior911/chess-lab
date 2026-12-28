// Home: the next thing to do on a real board position, the rest of today's plan, progress, and every tool.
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

/** Performance rating over the last 20 bot/coach games (FIDE-style linear approximation). */
export function estimateStrength() {
  const games = (store.get('games') || []).filter((g) => (g.mode === 'bot' || g.mode === 'coach') && g.opp?.elo && g.result !== '*').slice(0, 20);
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
  let next = null;
  let done = false;
  for (const unit of index?.units || []) {
    for (const l of unit.lessons) {
      const p = progress[l.id];
      if (!p?.done) next ||= { ...l, unit };
      else if (p.ms && todayISO(new Date(p.ms)) === today) done = true;
    }
  }
  if (!next) {
    return {
      done, href: '#/coach/drills', board: START, cta: 'Open drills',
      title: 'Play classic drills', text: 'Every lesson is complete. Play key positions out to keep your technique sharp.', meta: 'Drills',
    };
  }
  const lesson = await getJSON(`/data/lessons/${next.id}.json`);
  // The first real position: not the start, and not two bare kings standing in for an empty board.
  const step = lesson?.steps.find((s) => s.fen && !s.fen.startsWith(START.fen) && s.fen.split(' ')[0].replace(/[^a-z]/gi, '').length > 2);
  return {
    done, href: `#/lesson/${next.id}`, cta: progress[next.id]?.step > 0 ? 'Continue lesson' : 'Start lesson',
    board: step ? { fen: step.fen, orientation: step.orient || 'white' } : START,
    title: next.title, text: next.summary || next.unit.title, meta: `Lesson · ${next.minutes || 5} min`,
  };
}

async function puzzleStep(today) {
  const done = !!store.get('puzzles.daily')?.[today]?.ok;
  const step = {
    done, href: '#/puzzles/daily', board: START, cta: 'Solve', title: 'Daily puzzle', text: 'A fresh position every day.', meta: 'Puzzle',
  };
  try {
    const { daily } = await import('/js/puzzledb.js');
    const p = await daily(today);
    const c = new Chess(p.fen);
    const m = c.move({ from: p.moves[0].slice(0, 2), to: p.moves[0].slice(2, 4), promotion: p.moves[0][4] });
    const white = c.turn() === 'w';
    step.board = { fen: c.fen(), orientation: white ? 'white' : 'black', lastMove: [m.from, m.to] };
    step.text = `${white ? 'White' : 'Black'} to play. Find the best move.`;
    step.meta = `Puzzle · rated ${p.rating}`;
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
      done: false, href: '#/openings/review', board, cta: 'Review',
      title: `Review ${due.length} opening line${due.length === 1 ? '' : 's'}`, text: 'Due today. A short review keeps them in memory.', meta: `Openings · ${course?.name || 'due today'}`,
    };
  }
  return studied ? {
    done: true, href: '#/openings', board, cta: 'Browse openings', title: 'Openings up to date', text: 'Nothing is due for review.', meta: `Openings · ${studied} line${studied === 1 ? '' : 's'} studied`,
  } : {
    done: false, href: '#/openings', board, cta: 'Browse openings', title: 'Learn an opening', text: 'Pick a course for White or Black and learn it line by line.', meta: `Openings · ${index.length} courses`,
  };
}

async function gameStep(today) {
  const games = store.get('games') || [];
  const unreviewed = games.find((g) => !g.review && g.moves?.length >= 6);
  if (unreviewed) {
    const opp = unreviewed.opp?.name || 'your opponent';
    const verb = { win: 'won', loss: 'lost', draw: 'drew' }[gameOutcome(unreviewed)];
    return {
      done: false, href: `#/review?game=${encodeURIComponent(unreviewed.id)}&narrate=1`, cta: 'Review game',
      board: positionAfter(unreviewed.moves, { fen: unreviewed.startFen, orientation: unreviewed.color }),
      title: 'Review your last game', text: `You ${verb} against ${opp}. See where it turned.`, meta: 'Game review',
    };
  }
  const done = games.some((g) => g.ms && todayISO(new Date(g.ms)) === today);
  const bots = (await getJSON('/data/bots.json'))?.bots || [];
  if (games.length >= 2 && bots.length) {
    const target = estimateStrength() || store.get('coach.playRating') || 800;
    const bot = bots.filter((b) => b.category !== 'legends').reduce((best, b) => (Math.abs(b.elo - target) < Math.abs(best.elo - target) ? b : best));
    return {
      done, href: `#/bots?bot=${bot.id}`, board: START, cta: 'Play',
      title: `Play ${bot.name}`, text: 'An opponent at your current level.', meta: `Game · rated ${bot.elo}`,
    };
  }
  return {
    done, href: '#/play?coach=1', board: START, cta: 'Play',
    title: 'Play the coach', text: 'A full game, with the key moves explained as you go.', meta: `Game · level ${store.get('coach.playRating') || 800}`,
  };
}

const board = ({ fen, orientation, lastMove }) => miniBoard(fen, { orientation, lastMove, size: null });

const planRow = (s) => h('a', { class: `home-row${s.done ? ' done' : ''}`, href: s.href },
  board(s.board),
  h('div', { class: 'home-row-main' },
    h('div', { class: 'home-row-title' }, s.title),
    h('div', { class: 'home-row-sub' }, s.meta)),
  s.done ? h('span', { class: 'home-done', role: 'img', 'aria-label': 'Done' }, icon('check', 18)) : icon('chevron', 18));

function focusStep(today) {
  const { due, first } = focusPlan();
  const last = store.get('puzzles.focusHistory')?.at(-1);
  const done = !!last && todayISO(new Date(last.ms)) === today;
  return {
    done, href: '#/puzzles/focus', cta: 'Start workout',
    board: first || positionAfter(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6']),
    title: due ? 'Revisit your misses' : 'Five positions to solve',
    text: due ? 'Try from memory, then find the idea in a new position.' : 'Find the best move before asking for a hint.',
    meta: done ? `${last.clean}/${last.total} without help · Last workout` : due ? `Focus · ${due} due` : 'Focus · Your level',
  };
}

/** The one thing to do next, large; the other steps of the day as rows under it. */
async function todayPlan(firstVisit) {
  const today = todayISO();
  const [lesson, daily, openings, game] = await Promise.all([lessonStep(today), puzzleStep(today), openingStep(), gameStep(today)]);
  const focus = focusStep(today);
  // Start absolute beginners with the rules. Returning players retrieve before studying.
  const steps = firstVisit ? [lesson, focus, daily, openings, game] : [focus, lesson, daily, openings, game];
  const doneCount = steps.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done) || {
    href: '#/puzzles/rated', board: daily.board, cta: 'Solve puzzles', title: 'Today’s plan is done', text: 'Keep going with rated puzzles, or play another game.', meta: 'All steps complete',
  };
  return [
    h('a', { class: 'home-next', href: next.href },
      board(next.board),
      h('div', { class: 'home-next-main' },
        h('div', { class: 'home-next-meta' }, next.meta),
        h('h2', { class: 'home-next-title' }, next.title),
        h('p', { class: 'home-next-text' }, next.text),
        h('span', { class: 'home-cta' }, next.cta))),
    h('section', { class: 'home-section' },
      h('div', { class: 'home-section-head' },
        h('h2', 'Today'),
        h('span', { class: 'home-steps', role: 'img', 'aria-label': `${doneCount} of ${steps.length} steps done` }, steps.map((s) => h('i', { class: s.done ? 'on' : '' }))),
        h('span', { class: 'home-count' }, `${doneCount} of ${steps.length} done`)),
      h('div', { class: 'home-rows' }, steps.filter((s) => s !== next).map(planRow))),
  ];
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
  const strength = estimateStrength();
  const streak = streakNow();
  const stat = (href, label, value, sub) => h('a', { class: 'home-stat', href },
    h('span', { class: 'home-stat-label' }, label), h('span', { class: 'home-stat-value' }, value), h('span', { class: 'home-stat-sub' }, sub));
  const history = (p.history || []).slice(-30).map((x) => x[1]);
  return h('section', { class: 'home-section' },
    h('div', { class: 'home-section-head' }, h('h2', 'Progress')),
    h('div', { class: 'home-stats' },
      stat('#/puzzles/stats', 'Puzzle rating', String(Math.round(p.rating?.r || 800)), history.length > 1 ? sparkline(history, { width: 88, height: 18 }) : 'Not rated yet'),
      stat('#/me', 'Playing strength', strength ? String(strength) : '–', strength ? 'Last 20 games' : 'After 3 games'),
      stat('#/puzzles', 'Streak', `${streak} day${streak === 1 ? '' : 's'}`, `${solvedToday()} solved today`)),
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
          h('div', { class: 'home-row-sub' }, [new Date(g.ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), acc != null ? `${Math.round(acc)}% accuracy` : g.reason].filter(Boolean).join(' · '))),
        icon('chevron', 18));
    })));
}

/** The coach's note of the day, with voice and a way to the next one. */
async function coachNote() {
  const tips = await getJSON('/data/tips.json');
  if (!tips?.length) return null;
  let i = Math.floor(Date.now() / 86400000) % tips.length;
  const text = h('p', { class: 'home-note-text' }, formatCoachText(tips[i]));
  const pill = coachVoicePill({ voice, store, getText: () => tips[i], label: 'Coach’s note' });
  const el = h('section', { class: 'home-section home-note', dataset: { coachInline: '1' } }, pill.el, text,
    h('button', {
      class: 'home-link', type: 'button',
      onclick: () => {
        i = (i + 1) % tips.length;
        text.replaceChildren(formatCoachText(tips[i]));
        voice.stop();
      },
    }, 'Next note'));
  return { el, destroy: pill.destroy };
}

async function renderHome(root) {
  const name = store.get('profile.name');
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const firstVisit = !store.get('games')?.length && !store.get('puzzles.history')?.length
    && !store.get('puzzles.failed')?.length && !store.get('puzzles.focusHistory')?.length
    && !Object.keys(store.get('lessons') || {}).length;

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

  // The plan needs a few small files; blocks of the same size keep the page still until they arrive.
  const plan = h('div', { class: 'home-plan', 'aria-busy': 'true' },
    h('div', { class: 'home-next home-skeleton' }), h('div', { class: 'home-rows-skeleton home-skeleton' }));
  const side = h('div', { class: 'home-side' }, gameRetest() || [], progress(), recentGames() || []);
  root.append(h('div', { class: 'screen home' },
    h('header', { class: 'home-top' },
      h('div', { class: 'home-wordmark' }, h('img', { src: pieceUrl('wN'), alt: '' }), 'Chess Lab'),
      themeBtn,
      h('a', { href: '#/me', class: 'screen-header-btn', 'aria-label': 'Profile' }, icon('user', 21)),
      h('a', { href: '#/settings', class: 'screen-header-btn', 'aria-label': 'Settings' }, icon('settings', 21))),
    h('div', { class: 'screen-body home-body' },
      h('div', { class: 'home-hello' }, firstVisit ? [
        h('h1', 'Welcome to Chess Lab'),
        h('p', 'Lessons, puzzles, openings and full games, with a coach who explains the moves.'),
      ] : [
        h('h1', `${greet}${name && name !== 'You' ? `, ${name}` : ''}`),
        h('span', new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })),
      ]),
      plan, side, tools())));

  let disposed = false;
  let note = null;
  todayPlan(firstVisit).then((nodes) => {
    if (disposed) return;
    plan.replaceChildren(...nodes);
    plan.removeAttribute('aria-busy');
  }).catch((e) => {
    console.error(e);
    if (!disposed) plan.replaceChildren(h('p', { class: 'muted' }, 'Today’s plan could not load. Everything below still works.'));
  });
  coachNote().then((n) => {
    if (disposed) { n?.destroy(); return; }
    note = n;
    if (n) side.append(n.el);
  });
  return () => { disposed = true; note?.destroy(); };
}

export const routes = [
  { path: '/', tab: 'home', title: 'Home', render: renderHome },
];
