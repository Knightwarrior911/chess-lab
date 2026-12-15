// Home dashboard — guided daily training plan + clear discovery of all training tools.
import { h, icon, avatar, progressRing, formatCoachText, coachVoicePill } from '/js/ui.js';
import { store } from '/js/store.js';
import { voice } from '/js/voice.js';
import { navigate } from '/js/router.js';
import { miniBoard, sparkline } from '/js/mini.js';
import { Chess } from '/js/vendor/chess.js';
import { streakNow, solvedToday } from '/js/screens/puzzles.js';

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

async function nextLessonInfo() {
  const index = await getJSON('/data/lessons/index.json');
  if (!index) return null;
  const done = store.get('lessons') || {};
  const today = todayISO();
  let total = 0;
  let completed = 0;
  let doneToday = false;
  let next = null;
  for (const u of index.units) {
    for (const l of u.lessons) {
      total++;
      if (done[l.id]?.done) {
        completed++;
        if (done[l.id].ms && todayISO(new Date(done[l.id].ms)) === today) doneToday = true;
      } else if (!next) {
        next = { ...l, unit: u };
      }
    }
  }
  return { next, total, completed, doneToday };
}

function dueOpeningsCount() {
  const now = Date.now();
  let n = 0;
  let studied = 0;
  for (const c of Object.values(store.get('openings') || {})) {
    for (const l of Object.values(c.lines || {})) {
      if (l.seen || l.srs) studied++;
      if (l.srs?.due && l.srs.due <= now) n++;
    }
  }
  return { due: n, studied };
}

function planStepRow({ num, done, isNext, href, kicker, title, sub, thumb }) {
  return h('a', { class: `plan-step${done ? ' done' : ''}${isNext ? ' next' : ''}`, href },
    h('span', { class: 'plan-num' }, done ? icon('check', 15) : String(num)),
    h('div', { class: 'plan-step-main' },
      h('div', { class: 'plan-step-kicker' }, kicker),
      h('div', { class: 'plan-step-title' }, title),
      h('div', { class: 'plan-step-sub' }, sub)),
    thumb ? h('div', { class: 'plan-step-thumb' }, thumb) : null,
    h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
}

async function buildDailyPlan() {
  const today = todayISO();
  const [lessonInfo, botsData] = await Promise.all([nextLessonInfo(), getJSON('/data/bots.json')]);
  const dailyState = store.get('puzzles.daily')?.[today];
  const dailySolved = !!dailyState?.ok;
  const { due, studied } = dueOpeningsCount();
  const games = store.get('games') || [];
  const playedToday = games.some((g) => g.ms && todayISO(new Date(g.ms)) === today);
  const lastUnreviewed = games.find((g) => !g.review && g.moves?.length >= 6);

  // Build daily puzzle mini-board thumbnail
  let dailyThumb = null;
  try {
    const { daily } = await import('/js/puzzledb.js');
    const dp = await daily(today);
    const c = new Chess(dp.fen);
    const m = dp.moves[0];
    c.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] });
    dailyThumb = miniBoard(c.fen(), { orientation: c.turn() === 'w' ? 'white' : 'black', size: 52, lastMove: [m.slice(0, 2), m.slice(2, 4)] });
  } catch { /* offline */ }

  // Step 1: Learn
  const l = lessonInfo?.next;
  const pct = lessonInfo?.total ? Math.round((lessonInfo.completed / lessonInfo.total) * 100) : 0;
  const s1Done = !!lessonInfo?.doneToday;
  const s1 = {
    num: 1, done: s1Done,
    href: l ? `#/lesson/${l.id}` : '#/coach/drills',
    kicker: l ? 'Step 1 · Learn' : 'Step 1 · Master',
    title: l ? l.title : 'Practice classic drills',
    sub: l ? `${l.unit.title} · ${l.minutes || 5} min` : 'Every lesson complete — keep technique sharp',
    thumb: progressRing(pct, 42),
  };

  // Step 2: Tactics Warm-Up
  const s2 = {
    num: 2, done: dailySolved,
    href: dailySolved ? '#/puzzles/rated' : '#/puzzles/daily',
    kicker: 'Step 2 · Tactics warm-up',
    title: dailySolved ? 'Daily puzzle solved — keep solving' : 'Solve today’s Daily Puzzle',
    sub: dailySolved ? 'Jump into rated puzzles to build your streak' : 'Quick tactical warm-up before you play',
    thumb: dailyThumb,
  };

  // Step 3: Opening Repertoire
  const s3Done = studied > 0 && due === 0;
  const s3 = {
    num: 3, done: s3Done,
    href: due > 0 ? '#/openings/review' : '#/openings',
    kicker: 'Step 3 · Openings',
    title: due > 0 ? `Review ${due} due opening line${due === 1 ? '' : 's'}` : studied > 0 ? 'Repertoire up to date' : 'Pick your first opening',
    sub: due > 0 ? 'Spaced repetition locks lines into memory' : studied > 0 ? `${studied} lines studied · browse 59 courses` : 'Guided courses for White and Black',
  };

  // Step 4: Play & Review
  let playTitle = 'Play a guided game with Coach Elias';
  let playSub = `Adaptive (${store.get('coach.playRating') || 800}) · live voice & text explanations`;
  let playHref = '#/play?coach=1';
  let playThumb = avatar('/img/coach.svg', 44);
  if (lastUnreviewed) {
    playTitle = `Review your game vs ${lastUnreviewed.opp?.name || 'opponent'}`;
    playSub = 'Walk through key moments with Coach Elias';
    playHref = `#/review?game=${encodeURIComponent(lastUnreviewed.id)}&narrate=1`;
  } else if (games.length >= 2 && botsData?.bots?.length) {
    const target = estimateStrength() || store.get('coach.playRating') || 800;
    const recBot = botsData.bots.filter((b) => b.category !== 'legends')
      .reduce((best, b) => (Math.abs(b.elo - target) < Math.abs(best.elo - target) ? b : best));
    if (recBot) {
      playTitle = `Play ${recBot.name} (${recBot.elo})`;
      playSub = recBot.style || 'Matched to your current strength';
      playHref = `#/bots?bot=${recBot.id}`;
      playThumb = avatar(recBot.avatar, 44);
    }
  }
  const s4 = {
    num: 4, done: playedToday && !lastUnreviewed,
    href: playHref,
    kicker: lastUnreviewed ? 'Step 4 · Review' : 'Step 4 · Play',
    title: playTitle,
    sub: playSub,
    thumb: playThumb,
  };

  const steps = [s1, s2, s3, s4];
  const doneCount = steps.filter((s) => s.done).length;
  const firstPending = steps.find((s) => !s.done);
  if (firstPending) firstPending.isNext = true;

  return h('div', { class: 'plan-card' },
    h('div', { class: 'plan-head' },
      h('div', null,
        h('div', { class: 'plan-head-title' }, 'Today’s training flow'),
        h('div', { class: 'plan-head-sub' }, 'Learn → Warm up → Openings → Play')),
      h('span', { class: 'plan-badge' }, `${doneCount}/4 done`)),
    ...steps.map(planStepRow));
}

async function tipCard(cleanups, isDisposed) {
  const tips = await getJSON('/data/tips.json');
  if (!tips?.length || isDisposed()) return null;
  const day = Math.floor(Date.now() / 86400000);
  let i = day % tips.length;
  const text = h('div', { class: 'tip-text' }, formatCoachText(tips[i]));
  const av = avatar('/img/coach.svg', 42);
  const pill = coachVoicePill({ voice, store, getText: () => tips[i], label: 'Coach Elias · Tip' });
  const unsub = voice.subscribe((st) => av.classList.toggle('speaking', st.speaking && st.text === tips[i]));
  cleanups.push(() => { pill.destroy(); unsub(); });
  return h('div', { class: 'card tip-card', dataset: { coachInline: '1' } },
    av,
    h('div', { style: { flex: 1, minWidth: 0 } },
      pill.el,
      text,
      h('div', { class: 'tip-actions' },
        h('button', {
          class: 'btn btn-ghost btn-sm',
          onclick: () => {
            i = (i + 1) % tips.length;
            text.replaceChildren(formatCoachText(tips[i]));
            voice.stop();
          },
        }, icon('refresh', 15), 'Next tip'))));
}

function exploreDirectory() {
  const tiles = [
    { href: '#/play/friend', ic: 'users', tone: 'blue', title: 'Play a Friend', sub: 'Live 2-player on iPhones' },
    { href: '#/coach/weaknesses', ic: 'target', tone: 'amber', title: 'Weakness Lab', sub: 'Train similar situations & weak areas' },
    { href: '#/coach/drills', ic: 'flag', tone: '', title: 'Practical Drills', sub: 'Opening, middlegame & endgame' },
    { href: '#/puzzles/rush/3', ic: 'flame', tone: 'amber', title: 'Puzzle Rush', sub: '3 min, 5 min & survival' },
    { href: '#/masters', ic: 'trophy', tone: 'gold', title: 'Master Games', sub: 'Train turning points & classics' },
    { href: '#/openings/explorer', ic: 'compass', tone: 'blue', title: 'Explorer', sub: 'Master arrows & opening plans' },
    { href: '#/analysis', ic: 'analysis', tone: 'purple', title: 'Analysis Lab', sub: 'Test ideas live with Coach' },
    { href: '#/play?coach=1', ic: 'coach', tone: '', title: 'Play Coach', sub: 'Live move explanations' },
  ];
  return h('div', { class: 'explore-grid' }, tiles.map((t) =>
    h('a', { class: 'explore-tile', href: t.href },
      h('span', { class: `explore-icon ${t.tone}` }, icon(t.ic, 20)),
      h('div', { class: 'explore-main' },
        h('div', { class: 'explore-title' }, t.title),
        h('div', { class: 'explore-sub' }, t.sub)))));
}

async function renderHome(root) {
  const cleanups = [];
  let disposed = false;
  const name = store.get('profile.name') || 'You';
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const dateLabel = new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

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

  const body = h('div', { class: 'screen-body stack' });
  root.append(h('div', { class: 'screen' },
    h('div', { class: 'home-top' },
      h('div', { class: 'home-wordmark' }, h('img', { src: '/icons/icon-192.png', alt: '' }), 'Chess Lab'),
      h('div', { class: 'spacer' }),
      themeBtn,
      h('a', { href: '#/me', class: 'screen-header-btn', 'aria-label': 'Profile' }, icon('user')),
      h('a', { href: '#/settings', class: 'screen-header-btn', 'aria-label': 'Settings' }, icon('settings'))),
    body));

  const p = store.get('puzzles') || {};
  const hist = (p.history || []).slice(-30).map((x) => x[1]);
  const strength = estimateStrength();

  const planSlot = h('div', { class: 'card muted', style: { textAlign: 'center' } }, 'Loading your training plan…');
  const tipSlot = h('div');
  const games = (store.get('games') || []).slice(0, 4);

  body.append(
    h('div', { class: 'home-greeting-row' },
      h('div', { class: 'home-greeting' }, `${greet}${name && name !== 'You' ? `, ${name}` : ''}`),
      h('div', { class: 'home-date-sub' }, dateLabel)),
    h('div', { class: 'home-stats' },
      h('a', { class: 'home-stat', href: '#/puzzles/stats' }, h('span', { class: 'v' }, String(Math.round(p.rating?.r || 800))), h('span', { class: 'l' }, 'Puzzle rating'), sparkline(hist, { width: 84, height: 20 })),
      h('a', { class: 'home-stat', href: '#/puzzles' }, h('span', { class: 'v' }, h('span', { class: 'flame' }, icon('flame', 19)), String(streakNow())), h('span', { class: 'l' }, 'Day streak'), h('span', { class: 'l' }, `${solvedToday()} solved today`)),
      h('a', { class: 'home-stat', href: '#/me' }, h('span', { class: 'v' }, strength ? String(strength) : '—'), h('span', { class: 'l' }, 'Strength'), h('span', { class: 'l' }, strength ? 'last 20 games' : 'play 3 games'))),
    planSlot,
    tipSlot,
    h('div', { class: 'section-title' }, 'Explore all tools'),
    exploreDirectory(),
  );
  if (games.length) {
    body.append(h('div', null,
      h('div', { class: 'section-title' }, 'Recent games'),
      h('div', { class: 'list' }, games.map(gameRow)),
      h('a', { class: 'btn btn-ghost btn-block', href: '#/me/games', style: { marginTop: '4px' } }, 'View full game archive')));
  }

  buildDailyPlan().then((node) => { if (!disposed && node && planSlot.isConnected) planSlot.replaceWith(node); }).catch(() => {});
  tipCard(cleanups, () => disposed).then((node) => {
    if (disposed) return;
    if (node && tipSlot.isConnected) tipSlot.replaceWith(node); else tipSlot.remove();
  }).catch(() => { if (!disposed) tipSlot.remove(); });

  return () => { disposed = true; for (const fn of cleanups) fn(); };
}

export const routes = [
  { path: '/', tab: 'home', title: 'Home', render: renderHome },
];
