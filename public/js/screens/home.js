// Home dashboard.
import { h, icon, avatar, progressRing, formatCoachText, coachVoicePill } from '/js/ui.js';
import { store } from '/js/store.js';
import { voice } from '/js/voice.js';
import { navigate } from '/js/router.js';
import { miniBoard, sparkline } from '/js/mini.js';
import { Chess } from '/js/vendor/chess.js';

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

async function nextLesson() {
  const index = await getJSON('/data/lessons/index.json');
  if (!index) return null;
  const done = store.get('lessons') || {};
  let total = 0;
  let completed = 0;
  let next = null;
  for (const u of index.units) {
    for (const l of u.lessons) {
      total++;
      if (done[l.id]?.done) completed++;
      else if (!next) next = { ...l, unit: u };
    }
  }
  return { next, total, completed };
}

function dueOpenings() {
  const now = Date.now();
  let n = 0;
  for (const c of Object.values(store.get('openings') || {})) {
    for (const l of Object.values(c.lines || {})) if (l.srs?.due && l.srs.due <= now) n++;
  }
  return n;
}

async function dailyCard() {
  const date = todayISO();
  const solved = store.get('puzzles.daily')?.[date];
  const card = h('a', { class: 'card home-card', href: '#/puzzles/daily' });
  let board = h('div', { class: 'mini-board' });
  try {
    const { daily } = await import('/js/puzzledb.js');
    const p = await daily(date);
    const c = new Chess(p.fen);
    const m = p.moves[0];
    c.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] });
    board = miniBoard(c.fen(), { orientation: c.turn() === 'w' ? 'white' : 'black', lastMove: [m.slice(0, 2), m.slice(2, 4)] });
  } catch { /* data not available offline yet */ }
  card.append(board, h('div', { class: 'home-card-main' },
    h('div', { class: 'home-card-kicker' }, 'Daily Puzzle'),
    h('div', { class: 'home-card-title' }, new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })),
    h('div', { class: 'home-card-sub' }, solved ? (solved.ok ? 'Solved — come back tomorrow' : 'Attempted — try again') : 'One new puzzle every day'),
  ), h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
  return card;
}

async function lessonCard() {
  const info = await nextLesson();
  if (!info) return null;
  const pct = info.total ? Math.round((info.completed / info.total) * 100) : 0;
  const l = info.next;
  const coach = (await getJSON('/data/bots.json'))?.coach;
  return h('a', { class: 'card home-card', href: l ? `#/lesson/${l.id}` : '#/coach' },
    coach ? avatar(coach.avatar, 56) : null,
    h('div', { class: 'home-card-main' },
      h('div', { class: 'home-card-kicker' }, l ? 'Continue learning' : 'Course complete'),
      h('div', { class: 'home-card-title' }, l ? l.title : 'You finished every lesson'),
      h('div', { class: 'home-card-sub' }, l ? `${l.unit.title} · ${l.minutes || 5} min` : 'Keep sharpening with drills and master games')),
    progressRing(pct, 46));
}

async function botCard() {
  const data = await getJSON('/data/bots.json');
  if (!data) return null;
  const lastGame = (store.get('games') || []).find((g) => g.mode === 'bot');
  let bot = lastGame && data.bots.find((b) => b.id === lastGame.opp?.id);
  let kicker = 'Play again';
  if (!bot) {
    const target = estimateStrength() || store.get('coach.playRating') || 800;
    bot = data.bots.filter((b) => b.category !== 'legends').reduce((best, b) => (Math.abs(b.elo - target) < Math.abs(best.elo - target) ? b : best));
    kicker = 'Recommended bot';
  }
  const rec = store.get(`bots.${bot.id}`) || {};
  return h('a', { class: 'card home-card', href: `#/bots?bot=${bot.id}` },
    avatar(bot.avatar, 56),
    h('div', { class: 'home-card-main' },
      h('div', { class: 'home-card-kicker' }, kicker),
      h('div', { class: 'home-card-title' }, `${bot.name} (${bot.elo})`),
      h('div', { class: 'home-card-sub' }, rec.w || rec.l || rec.d ? `Your record: ${rec.w || 0}W ${rec.l || 0}L ${rec.d || 0}D` : bot.style || 'Ready when you are')),
    h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
}

async function tipCard(cleanups) {
  const tips = await getJSON('/data/tips.json');
  if (!tips?.length) return null;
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

async function renderHome(root) {
  const cleanups = [];
  const name = store.get('profile.name') || 'You';
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const body = h('div', { class: 'screen-body stack' });
  root.append(h('div', { class: 'screen' },
    h('div', { class: 'home-top' },
      h('div', { class: 'home-wordmark' }, h('img', { src: '/icons/icon-192.png', alt: '' }), 'Chess Lab'),
      h('div', { class: 'spacer' }),
      h('a', { href: '#/me', class: 'screen-header-btn', 'aria-label': 'Profile' }, icon('user')),
      h('a', { href: '#/settings', class: 'screen-header-btn', 'aria-label': 'Settings' }, icon('settings'))),
    body));

  const p = store.get('puzzles') || {};
  const hist = (p.history || []).slice(-30).map((x) => x[1]);
  const today = todayISO();
  const solvedToday = Object.values(p.log || {}).filter((x) => todayISO(new Date(x.ms)) === today).length;
  const strength = estimateStrength();
  body.append(
    h('div', { class: 'home-greeting' }, `${greet}${name && name !== 'You' ? `, ${name}` : ''}.`),
    h('div', { class: 'home-stats' },
      h('a', { class: 'home-stat', href: '#/puzzles/stats' }, h('span', { class: 'v' }, String(Math.round(p.rating?.r || 800))), h('span', { class: 'l' }, 'Puzzle rating'), sparkline(hist, { width: 90, height: 22 })),
      h('a', { class: 'home-stat', href: '#/puzzles' }, h('span', { class: 'v' }, h('span', { class: 'flame' }, icon('flame', 20)), String(p.streak?.cur || 0)), h('span', { class: 'l' }, 'Day streak'), h('span', { class: 'l' }, `${solvedToday} solved today`)),
      h('a', { class: 'home-stat', href: '#/me' }, h('span', { class: 'v' }, strength ? String(strength) : '—'), h('span', { class: 'l' }, 'Playing strength'), h('span', { class: 'l' }, strength ? 'last 20 games' : 'play 3 games'))),
  );

  const slots = {
    lesson: h('div'), daily: h('div'), bot: h('div'), openings: h('div'), tip: h('div'), games: h('div'),
  };
  body.append(slots.lesson, slots.daily, slots.bot, slots.openings, slots.tip, slots.games);

  const due = dueOpenings();
  slots.openings.replaceWith(h('a', { class: 'card home-card', href: due ? '#/openings/review' : '#/openings' },
    h('div', { class: 'medal-icon' }, icon('book', 30)),
    h('div', { class: 'home-card-main' },
      h('div', { class: 'home-card-kicker' }, 'Openings'),
      h('div', { class: 'home-card-title' }, due ? `${due} line${due === 1 ? '' : 's'} due for review` : 'Learn a new opening'),
      h('div', { class: 'home-card-sub' }, due ? 'Spaced repetition keeps your repertoire sharp' : 'Courses for every popular opening')),
    h('span', { class: 'list-item-chevron' }, icon('chevron', 18))));

  const games = (store.get('games') || []).slice(0, 5);
  slots.games.replaceWith(games.length
    ? h('div', null, h('div', { class: 'section-title' }, 'Recent games'), h('div', { class: 'list' }, games.map(gameRow)), h('a', { class: 'btn btn-ghost btn-block', href: '#/me/games' }, 'All games'))
    : h('div', { class: 'card home-card home-hero-cta' },
      avatar('/img/coach.svg', 54),
      h('div', { class: 'home-card-main' },
        h('div', { class: 'home-card-kicker' }, 'Get started'),
        h('div', { class: 'home-card-title' }, 'Play Coach Elias'),
        h('div', { class: 'home-card-sub' }, 'Live explanations in voice & visual text.')),
      h('button', { class: 'btn btn-primary btn-sm', onclick: () => navigate('/play?coach=1') }, 'Play')));

  const fill = async (key, fn) => {
    try {
      const node = await fn();
      if (node) slots[key].replaceWith(node); else slots[key].remove();
    } catch (e) { console.error(e); slots[key].remove(); }
  };
  fill('lesson', lessonCard);
  fill('daily', dailyCard);
  fill('bot', botCard);
  fill('tip', () => tipCard(cleanups));
  return () => { for (const fn of cleanups) fn(); };
}

export const routes = [
  { path: '/', tab: 'home', title: 'Home', render: renderHome },
];
