// Puzzles: home, rated (Glicko-2), Puzzle Rush, themes/custom, daily, review mistakes, practice, stats.
// One shared solving view (Solver) with lichess semantics: moves[0] is the opponent's move, auto-played;
// the student plays moves[1], [3], ...; any checkmating move is accepted.
import { h, svg, icon, toast, segmented, sheet, confirmDialog, formatCoachText, coachVoicePill } from '/js/ui.js';
import { Board } from '/js/board.js';
import { Chess } from '/js/vendor/chess.js';
import { store } from '/js/store.js';
import { sound, soundForMove } from '/js/sound.js';
import { voice } from '/js/voice.js';
import { hints as explainHints } from '/js/explain.js';
import * as db from '/js/puzzledb.js';
import * as glicko from '/js/glicko.js';
import { navigate, frame, headerButton, buildPath, back } from '/js/router.js';
import { miniBoard, sparkline, lineChart } from '/js/mini.js';
import { todayISO } from '/js/screens/home.js';
import { engineQueue, evaluateWith, budget } from '/js/screens/game.js';
import { playBar, showVerdict, optionsSheet, moveTrail } from '/js/controls.js';
import { createPlanMode, createCoachLinePlayer } from '/js/plan.js';

// ------------------------------------------------------------ constants ---

const DAY = 86400000;
const MIN_R = 400;
const MAX_R = 3000;
const clampR = (r) => Math.max(MIN_R, Math.min(MAX_R, Math.round(r)));
const DIFFS = [
  { value: 'easiest', label: 'Easiest', off: -600 },
  { value: 'easier', label: 'Easier', off: -300 },
  { value: 'normal', label: 'Normal', off: 0 },
  { value: 'harder', label: 'Harder', off: 300 },
  { value: 'hardest', label: 'Hardest', off: 600 },
];
const DIFF_OFF = Object.fromEntries(DIFFS.map((d) => [d.value, d.off]));
const RUSH = {
  3: { label: '3 Minutes', short: '3 min', ms: 180000, desc: 'Solve as many as you can in 3 minutes. Three mistakes and you are out.' },
  5: { label: '5 Minutes', short: '5 min', ms: 300000, desc: 'Solve as many as you can in 5 minutes. Three mistakes and you are out.' },
  survival: { label: 'Survival', short: 'Survival', ms: 0, desc: 'No clock. Puzzles get harder until you make three mistakes.' },
};
const MATES = ['mateIn1', 'mateIn2', 'mateIn3', 'mateIn4', 'mateIn5'];
const DUE_CAP = 3; // focus workout: at most this many due misses before topping up with fresh puzzles
const FOCUS_SIZE = 5; // focus workout: total positions per session
const THEME_GROUPS = [
  ['tactics', 'Tactics'], ['mates', 'Checkmates'], ['phases', 'Game phases'], ['lengths', 'Puzzle length'], ['special', 'Goals & origin'],
];
const PHASES = new Set(['opening', 'middlegame', 'endgame']);
const LENGTHS = ['oneMove', 'short', 'long', 'veryLong'];
const SPECIAL = new Set(['advantage', 'crushing', 'equality', 'master', 'masterVsMaster', 'superGM']);
function themeGroup(key) {
  if (key === 'mate' || /^mateIn\d$/.test(key) || /Mate$/.test(key)) return 'mates';
  if (PHASES.has(key) || /Endgame$/.test(key)) return 'phases';
  if (LENGTHS.includes(key)) return 'lengths';
  if (SPECIAL.has(key)) return 'special';
  return 'tactics';
}
const FAMILIES = [
  ['e4-e5', 'Open games', ['italian-game', 'ruy-lopez', 'scotch-game', 'philidor-defense', 'four-knights-game', 'kings-gambit-accepted', 'kings-gambit-declined', 'vienna-game', 'russian-game', 'petrovs-defense', 'bishops-opening', 'kings-pawn-game', 'center-game']],
  ['sicilian', 'Sicilian', ['sicilian-defense']],
  ['french', 'French', ['french-defense']],
  ['caro-kann', 'Caro-Kann', ['caro-kann-defense']],
  ['e4-other', 'Semi-open games', ['scandinavian-defense', 'pirc-defense', 'modern-defense', 'alekhine-defense', 'nimzowitsch-defense', 'owen-defense']],
  ['d4-d5', 'Closed games', ['queens-pawn-game', 'queens-gambit-declined', 'queens-gambit-accepted', 'slav-defense', 'semi-slav-defense']],
  ['indian', 'Indian defences', ['indian-defense', 'kings-indian-defense', 'nimzo-indian-defense', 'benoni-defense']],
  ['d4-other', 'Other queen\'s pawn', ['dutch-defense', 'englund-gambit', 'horwitz-defense']],
  ['flank', 'Flank openings', ['english-opening', 'zukertort-opening', 'nimzo-larsen-attack', 'bird-opening', 'vant-kruijs-opening', 'hungarian-opening']],
];

// --------------------------------------------------------------- helpers ---

const P = () => store.get('puzzles') || {};
const curRating = () => P().rating || { r: 800, rd: 350, vol: 0.06 };
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const sideName = (c) => (c === 'w' ? 'White' : 'Black');
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `\u2212${-n}` : '\u00b10');
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

function excludeSet(extra) {
  const s = new Set(Object.keys(P().log || {}));
  if (extra) for (const id of extra) s.add(id);
  return s;
}

function shiftISO(iso, days) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return todayISO(d);
}

export function streakNow() {
  const s = P().streak || {};
  const today = todayISO();
  return s.last === today || s.last === shiftISO(today, -1) ? s.cur || 0 : 0;
}

function bumpStreak() {
  store.update('puzzles.streak', (s) => {
    const today = todayISO();
    if (s?.last === today) return s;
    const cur = s?.last === shiftISO(today, -1) ? (s.cur || 0) + 1 : 1;
    return { cur, best: Math.max(s?.best || 0, cur), last: today };
  });
}

function ratingAtDayStart() {
  const hist = P().history || [];
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  let r = null;
  for (const [ms, v] of hist) { if (ms < start.getTime()) r = v; else break; }
  if (r != null) return r;
  return hist.length ? 800 : Math.round(curRating().r);
}

export function solvedToday() {
  const today = todayISO();
  return Object.values(P().log || {}).filter((x) => x.ok && todayISO(new Date(x.ms)) === today).length;
}

let manifestCache = null;
async function loadManifest() {
  if (!manifestCache) manifestCache = await db.manifest();
  return manifestCache;
}
function themeInfo(man, key) {
  return man?.themes?.find((t) => t.key === key) || { key, name: key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()), description: '', count: 0 };
}

function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
const GENERIC = new Set(['defense', 'defence', 'game', 'opening', 'attack', 'variation', 'system']);
/** Map an opening query (manifest slug, course id or opening name) to a manifest opening entry. */
function matchOpening(man, q) {
  const list = man?.openings || [];
  const s = slugify(q);
  if (!s) return null;
  const exact = list.find((o) => o.slug === s || slugify(o.name) === s);
  if (exact) return exact;
  const qt = new Set(s.split('-'));
  let best = null;
  let bestN = 0;
  for (const o of list) {
    const core = o.slug.split('-').filter((t) => !GENERIC.has(t));
    if (!core.length || !core.every((t) => qt.has(t))) continue;
    if (core.length > bestN) { best = o; bestN = core.length; }
  }
  return best;
}

function packPuzzle(p) { return [p.fen, p.moves.join(' '), p.rating, (p.themes || []).join(' '), p.opening || '', p.popularity || 0]; }
function unpackPuzzle(id, a) {
  if (!a) return null;
  return { id, fen: a[0], moves: a[1].split(' '), rating: a[2], themes: a[3] ? a[3].split(' ') : [], opening: a[4] || null, popularity: a[5] || 0 };
}

const uciMove = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });

function lineSan(p) {
  const c = new Chess(p.fen);
  const out = [];
  for (const u of p.moves) {
    try { out.push(c.move(uciMove(u)).san); } catch { break; }
  }
  return out;
}

function analysisPath(p) {
  const userWhite = p.fen.split(' ')[1] === 'b';
  return buildPath('/analysis', { fen: p.fen, moves: lineSan(p).join(' '), orient: userWhite ? 'white' : 'black' });
}

function puzzleStartFen(p) {
  const c = new Chess(p.fen);
  try { c.move(uciMove(p.moves[0])); } catch { /* keep */ }
  return c.fen();
}

// ------------------------------------------------------- persistence ---

/** Record a first-attempt result in log / theme stats / streak / failed queue (preserving full attempt context). */
function recordAttempt(p, { ok, t, mode, ratingAfter, themes = true, failedQueue = true }) {
  const entry = {
    ms: Date.now(),
    ok,
    r: Math.round(ratingAfter ?? curRating().r),
    t: Math.round(t || 0),
    mode,
    pr: p.rating,
    themes: Array.isArray(p.themes) ? p.themes.slice(0, 12) : [],
    fen: p.fen || null,
    moves: Array.isArray(p.moves) ? p.moves.join(' ') : null,
    opening: p.opening || null,
  };
  store.update('puzzles.log', (log) => { const l = log || {}; l[p.id] = entry; return l; });
  if (themes && p.themes?.length) {
    store.update('puzzles.themes', (th) => {
      const m = th || {};
      for (const k of p.themes) {
        const [a, s] = m[k] || [0, 0];
        m[k] = [a + 1, s + (ok ? 1 : 0)];
      }
      return m;
    });
  }
  if (ok) bumpStreak();
  else if (failedQueue) addFailed(p);
}

function addFailed(p) {
  store.update('puzzles.saved', (s) => { const m = s || {}; m[p.id] = packPuzzle(p); return m; });
  store.update('puzzles.reviewState', (r) => { const m = r || {}; m[p.id] = { n: 0, due: Date.now() }; return m; });
  store.update('puzzles.failed', (f) => {
    const list = (f || []).filter((id) => id !== p.id);
    list.push(p.id);
    return list.length > 500 ? list.slice(-500) : list;
  });
}

function removeFailed(id) {
  store.update('puzzles.failed', (f) => (f || []).filter((x) => x !== id));
  store.update('puzzles.saved', (s) => { const m = s || {}; delete m[id]; return m; });
  store.update('puzzles.reviewState', (r) => { const m = r || {}; delete m[id]; return m; });
}

/** Spaced review: two correct solves at least a day apart remove a puzzle from the queue. */
function reviewResult(p, ok) {
  const now = Date.now();
  const st = P().reviewState?.[p.id] || { n: 0, due: 0 };
  if (!ok) {
    store.update('puzzles.reviewState', (r) => { const m = r || {}; m[p.id] = { n: 0, due: now }; return m; });
    if (!P().saved?.[p.id]) store.update('puzzles.saved', (s) => { const m = s || {}; m[p.id] = packPuzzle(p); return m; });
    return 'Still in your review queue.';
  }
  if (now < (st.due || 0)) return 'Solved early — it counts once it is due again.';
  const n = (st.n || 0) + 1;
  if (n >= 2) { removeFailed(p.id); return 'Mastered — removed from your mistakes.'; }
  store.update('puzzles.reviewState', (r) => { const m = r || {}; m[p.id] = { n, due: now + DAY }; return m; });
  return 'Nice. Solve it once more tomorrow to clear it.';
}

function reviewQueue() {
  const p = P();
  const now = Date.now();
  const items = (p.failed || []).map((id) => {
    const pz = unpackPuzzle(id, p.saved?.[id]);
    const st = p.reviewState?.[id] || { n: 0, due: 0 };
    return pz ? { pz, n: st.n || 0, due: st.due || 0, isDue: (st.due || 0) <= now } : null;
  }).filter(Boolean);
  return items;
}

// -------------------------------------------------------------- focus ---
// Focus workout (/puzzles/focus): up to DUE_CAP due misses from the spaced-review queue (most
// overdue first), topped up with fresh puzzles aimed at the tactical theme those misses — or,
// with nothing due yet, the weakest practiced tactical theme — point to, near the player's own
// rating. A brand-new player with no due misses and no theme history gets a varied mixed set.

function isTacticalTheme(key) {
  const group = themeGroup(key);
  return group === 'tactics' || (group === 'mates' && key !== 'mate');
}

// Prefer the mechanism (e.g. a smothered mate) over the length of the line.
function patternKeys(p) {
  const keys = (p.themes || []).filter(isTacticalTheme);
  const specific = keys.filter((k) => !/^mateIn\d$/.test(k));
  return specific.length ? specific : keys;
}

/** The tactical theme shared by the most of this session's due misses, or null. */
function missThemeFocus(dueItems) {
  const counts = {};
  for (const { pz } of dueItems) {
    for (const k of patternKeys(pz)) {
      counts[k] = (counts[k] || 0) + 1;
    }
  }
  const keys = Object.keys(counts);
  if (!keys.length) return null;
  keys.sort((a, b) => counts[b] - counts[a] || a.localeCompare(b));
  return keys[0];
}

/** The tactical theme with the lowest solve rate, among those tried enough to mean something. */
function weakestTacticalTheme(minAttempts = 3) {
  let best = null;
  let bestAcc = Infinity;
  let bestAttempts = 0;
  for (const [k, pair] of Object.entries(P().themes || {})) {
    if (!isTacticalTheme(k)) continue;
    const [a, s] = pair;
    if (a < minAttempts) continue;
    const acc = s / a;
    if (acc < bestAcc || (acc === bestAcc && a > bestAttempts)) { best = k; bestAcc = acc; bestAttempts = a; }
  }
  return best;
}

/** Due queue (most overdue first) plus the tactical theme this session should target. */
function focusTarget() {
  const due = reviewQueue().filter((x) => x.isDue).sort((a, b) => a.due - b.due);
  const theme = missThemeFocus(due.slice(0, DUE_CAP)) || weakestTacticalTheme();
  return { due, theme };
}

function dueBoard(p) {
  return { fen: puzzleStartFen(p), orientation: p.fen.split(' ')[1] === 'w' ? 'black' : 'white' };
}

/**
 * Quick, synchronous summary for Home: how many misses are due, the first one ready to play
 * (board position right after the puzzle's setup move, and which side the student plays), and
 * the short name of what a session would train. Mirrors the /puzzles/focus route's own
 * targeting so the preview never promises a different workout than opening it would start.
 */
export function focusPlan() {
  const { due, theme } = focusTarget();
  return {
    due: due.length,
    first: due.length ? dueBoard(due[0].pz) : null,
    theme: theme ? themeInfo(manifestCache, theme).name : null,
  };
}

/** Pattern cue shown with every attempt's feedback: tied to this specific puzzle's own motif
 *  (not just the session's overall target), so it stays useful even on an off-theme fresh pick. */
function motifCue(p) {
  const [key] = patternKeys(p);
  const info = key && themeInfo(manifestCache, key);
  return info?.description ? `${info.name}: ${info.description}` : 'Before you move, check for forcing moves: checks, captures and threats.';
}

function nextPracticeSuggestion(themeKey, remainingDue) {
  if (remainingDue > 0) {
    return { href: '#/puzzles/review', label: `Review ${remainingDue} more due mistake${remainingDue === 1 ? '' : 's'}` };
  }
  if (themeKey) {
    return { href: '#' + buildPath('/puzzles/custom', { theme: themeKey }), label: `Practice ${themeInfo(manifestCache, themeKey).name} puzzles` };
  }
  return { href: '#/puzzles/rated', label: 'Keep solving rated puzzles' };
}

/**
 * Tracks one focus session's outcomes through the existing recall rules: due misses only pass
 * (and only count toward "recalled") on an unaided solve once actually due, exactly the spaced-
 * review contract in reviewResult(); fresh puzzles log and score like any other practice mode via
 * recordAttempt(). A hint, a wrong move or "Show solution" never counts as a pass or clears a due
 * miss early — there is no separate reward path here, only the ones already used elsewhere.
 */
export function createFocusSession(dueIds) {
  let total = 0;
  let clean = 0;
  let assisted = 0;
  let reviewed = 0;
  let recalled = 0;
  return {
    onResult(p, { ok, hinted, t }) {
      total++;
      const independent = ok && !hinted;
      if (independent) clean++;
      let review = '';
      if (dueIds.has(p.id)) {
        reviewed++;
        if (independent) recalled++;
        review = reviewResult(p, independent);
      } else {
        recordAttempt(p, { ok: independent, t, mode: 'focus' });
      }
      return { note: [motifCue(p), review].filter(Boolean).join(' ') };
    },
    onSolved(p, { clean: isClean, replay }) {
      if (!replay && !isClean) assisted++;
    },
    /** Closes out the last puzzle and, once anything at all was attempted, persists a
     *  {ms, total, clean, reviewed, recalled} summary (last 30 kept) for Home to show. */
    finish() {
      if (total > 0) {
        store.update('puzzles.focusHistory', (h0) => {
          const arr = h0 || [];
          arr.push({ ms: Date.now(), total, clean, reviewed, recalled });
          return arr.length > 30 ? arr.slice(-30) : arr;
        });
      }
      return { total, clean, assisted, missed: total - clean - assisted, reviewed, recalled };
    },
  };
}

function applyRated(p, ok, t) {
  const prev = curRating();
  const hist = P().history || [];
  const lastMs = hist.length ? hist[hist.length - 1][0] : 0;
  const after = glicko.update(glicko.decay(prev, lastMs), p.rating, ok ? 1 : 0);
  store.set('puzzles.rating', after);
  store.update('puzzles.history', (hh) => {
    const arr = hh || [];
    arr.push([Date.now(), Math.round(after.r)]);
    if (arr.length > 3000) arr.splice(0, arr.length - 3000);
    return arr;
  });
  recordAttempt(p, { ok, t, mode: 'rated', ratingAfter: after.r });
  return Math.round(after.r) - Math.round(prev.r);
}

// ------------------------------------------------------------ sources ---

/** Endless stream near a (changing) target; keeps a prefetched queue and drops it when the target moves. */
function makeStream(paramsFn, { batch = 10 } = {}) {
  const seen = new Set();
  let queue = [];
  let qKey = null;
  let loading = null;
  const keyOf = (q) => `${q.theme || ''}|${q.opening || ''}|${Math.round(q.rating / 75)}`;
  function refill() {
    const q = paramsFn();
    const k = keyOf(q);
    if (k !== qKey) { queue = []; qKey = k; loading = null; }
    if (queue.length >= 3) return Promise.resolve();
    if (loading) return loading;
    const job = db.getPuzzles({ rating: q.rating, spread: q.spread || 100, theme: q.theme || null, opening: q.opening || null, count: batch, exclude: excludeSet(seen) })
      .then((list) => {
        if (qKey !== k) return;
        const have = new Set(queue.map((x) => x.id));
        for (const x of list) if (!have.has(x.id) && !seen.has(x.id)) queue.push(x);
      })
      .catch((e) => console.error(e))
      .finally(() => { if (loading === job) loading = null; });
    loading = job;
    return job;
  }
  return {
    async next() {
      for (let i = 0; i < 3; i++) {
        const pending = refill();
        if (!queue.length) await pending;
        const x = queue.shift();
        if (x) { seen.add(x.id); refill(); return x; }
      }
      return null;
    },
    prefetch() { refill(); },
  };
}

function listSource(list) {
  let i = 0;
  return { async next() { return list[i++] || null; }, prefetch() {}, remaining: () => list.length - i };
}

// ------------------------------------------------------------- Solver ---

const BAD_KINDS = new Set(['inaccuracy', 'mistake', 'miss', 'blunder']);

/**
 * Shared solving view, with the same bar, verdict card and demonstrations as a bot game. cfg:
 *  title, backTo, onBack, headerRight[], topBar (node), source {next, prefetch},
 *  rush (bool: no help, auto-advance), hintFails (rated: hint = failed),
 *  onStart(p), onResult(p, {ok, t, hinted}) → {delta?, note?} | void  (once per puzzle, first attempt)
 *  onSolved(p, {clean}), onDone(ok) (rush), onEmpty(), nextLabel(), noNext, doneExtras(p) → nodes
 */
class Solver {
  constructor(root, cfg) {
    this.cfg = cfg;
    this.timers = new Set();
    this.disposed = false;
    this.paused = false;
    this.phase = 'loading'; // loading | intro | play | reply | wrong | solution | done | over | empty
    this.wrong = null; // {fen, last, mv, fenAfter, ev}
    const s = store.get('settings') || {};
    this.titleEl = h('div', { class: 'screen-header-title' }, cfg.title || 'Puzzle');
    const header = h('header', { class: 'screen-header' },
      h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => (cfg.onBack ? cfg.onBack() : back(cfg.backTo || '/puzzles')) }, icon('back')),
      this.titleEl,
      h('div', { class: 'screen-header-right' }, cfg.headerRight || [], headerButton('flip', () => this.board.flip(), 'Flip board')));
    this.dot = h('span', { class: 'pz-dot' });
    this.statusText = h('span', { class: 'pz-status-text' }, 'Loading puzzle\u2026');
    this.timerEl = h('span', { class: 'pz-timer' }, icon('clock', 15), h('span', '0:00'));
    this.status = h('div', { class: 'pz-status' }, this.dot, this.statusText, h('div', { class: 'spacer' }), this.timerEl);
    this.boardEl = h('div', { class: 'pz-board' });
    this.feedback = h('div', { class: 'pz-feedback' });
    this.controls = h('div', { class: 'pz-controls' });
    this.el = h('div', { class: `screen pz-screen${cfg.rush ? ' rush' : ''}` });
    this.board = new Board(this.boardEl, {
      interactive: 'none', showCoords: s.coords !== false, showLegal: s.legal !== false,
      // Never auto-queen on the puzzle board: a forced queen would make the
      // user's correct underpromotion move (e.g. e8=N) register as wrong.
      autoQueen: false,
      onMove: (m) => { this.onUserMove(m); return false; },
    });
    this.el.append(...[header, cfg.topBar, this.status, this.boardEl].filter(Boolean));
    if (!cfg.rush) this.addHelp();
    this.el.append(this.feedback, this.controls);
    if (!cfg.rush) this.el.append(this.plan.el, this.bar.el);
    root.append(this.el);
    this.renderControls();
  }

  /** Everything Rush goes without: move list, plan mode, demonstrations, bottom bar, engine verdicts. */
  addHelp() {
    const { board, el: screenEl } = this;
    this.q = engineQueue();
    this.trail = moveTrail({
      board,
      canBrowse: () => ['play', 'wrong', 'done'].includes(this.phase),
      onView: () => { this.syncInteractive(); this.renderControls(); },
    });
    this.demo = createCoachLinePlayer({
      board,
      screenEl,
      backLabel: 'Back to puzzle',
      getRestoreState: () => ({ fen: this.trail.fen, lastMove: this.trail.last }),
      onStop: () => {
        if (this.wrong && this.trail.live) this.board.setBadge(this.wrong.mv.to, this.wrongKind());
        this.syncInteractive();
        this.renderControls();
      },
    });
    this.plan = createPlanMode({
      board,
      screenEl,
      backLabel: 'Back to puzzle',
      onEnter: () => this.demo.stop({ restore: true }),
      onChange: () => this.renderControls(),
      getState: () => {
        if (!this.chess || this.phase === 'loading' || this.phase === 'empty') return null;
        // On the latest position, plan from before a wrong move; while looking back, from what is shown.
        const { live } = this.trail;
        return {
          fen: !live ? this.trail.fen : this.wrong ? this.wrong.fen : this.chess.fen(),
          lastMove: !live ? this.trail.last : this.wrong ? this.wrong.last : this.last,
          canCommit: live && (this.phase === 'play' || this.phase === 'wrong'),
          commitColor: this.userColor,
          onCommit: (mv) => {
            if (this.phase === 'wrong') this.takeBack();
            this.onUserMove(mv);
          },
        };
      },
    });
    this.bar = playBar({
      plan: this.plan,
      options: () => optionsSheet({
        flip: () => this.board.flip(),
        buttons: this.p ? [{ icon: 'analysis', label: 'Analyse', disabled: this.phase !== 'done', run: () => navigate(analysisPath(this.p)) }] : [],
        meta: 'The evaluation bar and arrows stay off in puzzles: they would give the answer away.',
      }),
      hint: () => this.hint(),
      takeback: () => this.takeBack(),
      back: () => { this.demo.stop({ restore: true }); this.trail.view(this.trail.cur - 1); },
      forward: () => { this.demo.stop({ restore: true }); this.trail.view(this.trail.cur + 1); },
    });
    screenEl.append(this.trail.el, this.demo.el);
  }

  later(fn, ms) {
    const id = setTimeout(() => { this.timers.delete(id); if (!this.disposed) fn(); }, ms);
    this.timers.add(id);
  }

  clearTimers() {
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
  }

  dispose() {
    this.disposed = true;
    this.clearTimers();
    clearInterval(this.tick);
    this.q?.cancel();
    this.demo?.destroy();
    this.plan?.destroy();
    this.hintPill?.destroy();
    this.hintPill = null;
    voice.stop();
    this.board.destroy();
  }

  async loadNext() {
    this.clearTimers();
    clearInterval(this.tick);
    this.q?.cancel();
    this.demo?.stop({ restore: false });
    if (this.plan?.active) this.plan.exit();
    this.phase = 'loading';
    this.statusText.textContent = 'Loading puzzle\u2026';
    this.board.setInteractive('none');
    this.feedback.replaceChildren();
    this.renderControls();
    let p = null;
    try { p = await this.cfg.source.next(); } catch (e) { console.error(e); }
    if (this.disposed) return;
    if (!p) { this.phase = 'empty'; this.cfg.onEmpty ? this.cfg.onEmpty() : this.showEmpty(); return; }
    this.start(p);
  }

  showEmpty() {
    this.statusText.textContent = 'No puzzles left';
    this.feedback.replaceChildren(h('div', { class: 'pz-banner neutral' }, h('div', { class: 'pz-banner-title' }, 'No more puzzles here'),
      h('div', { class: 'pz-banner-sub' }, 'You have solved everything available for this selection. Try another theme or difficulty.')));
    this.controls.replaceChildren(h('button', { class: 'btn btn-primary', onclick: () => navigate('/puzzles') }, 'Back to puzzles'));
  }

  start(p, { replay = false } = {}) {
    this.clearTimers();
    clearInterval(this.tick);
    this.p = p;
    this.idx = 0;
    this.chess = new Chess(p.fen);
    this.last = null;
    this.wrong = null;
    this.hintLevel = 0;
    this.hintText = '';
    this.attemptFailed = false;
    this.attemptHinted = false;
    this.replay = replay;
    if (!replay) { this.resolved = false; this.result = null; this.hinted = false; this.elapsed = 0; }
    this.tStart = 0;
    this.userColor = this.chess.turn() === 'w' ? 'b' : 'w';
    this.board.setInteractive('none');
    this.board.clearAnnotations();
    this.board.setOrientation(this.userColor === 'w' ? 'white' : 'black');
    this.board.setPosition(p.fen, { animate: false });
    this.trail?.reset(p.fen);
    this.dot.className = `pz-dot ${this.userColor === 'w' ? 'white' : 'black'}`;
    this.phase = 'intro';
    this.setStatus(`${sideName(this.userColor)} to move`);
    this.timerEl.lastChild.textContent = replay ? fmtTime(this.elapsed) : '0:00';
    this.renderFeedback();
    this.renderControls();
    if (!replay) this.cfg.onStart?.(p, this);
    this.cfg.source?.prefetch?.();
    this.later(() => this.playOpponent(), 500);
  }

  setStatus(text, kind = '') {
    this.statusText.textContent = text;
    this.status.className = `pz-status ${kind}`;
  }

  syncInteractive() {
    const mine = !this.paused && this.phase === 'play' && this.trail?.live !== false;
    this.board.setInteractive(mine ? (this.userColor === 'w' ? 'white' : 'black') : 'none');
  }

  setPaused(on) {
    this.paused = !!on;
    if (this.tStart) this.tStart = Date.now() - this.elapsed * 1000;
    this.el.classList.toggle('is-paused', this.paused);
    this.syncInteractive();
  }

  applyMove(uci, kind = null) {
    const m = uciMove(uci);
    let res;
    try { res = this.chess.move(m); } catch { return null; }
    this.trail?.toLive();
    this.board.playMove(m);
    this.last = [m.from, m.to];
    this.trail?.push(res, this.chess.fen(), kind);
    sound.play(soundForMove(res, this.chess.inCheck()));
    return res;
  }

  playOpponent() {
    this.board.setBadge(null, null);
    const res = this.applyMove(this.p.moves[this.idx]);
    if (!res) { console.warn('bad puzzle line', this.p.id); this.loadNext(); return; }
    this.idx++;
    this.userTurn();
  }

  userTurn() {
    this.phase = 'play';
    this.syncInteractive();
    if (!this.cfg.rush) this.q.warm(this.chess.fen());
    if (!this.tStart) {
      this.tStart = Date.now() - this.elapsed * 1000;
      clearInterval(this.tick);
      this.tick = setInterval(() => {
        // Thinking in plan mode or while paused does not count.
        if (this.plan?.active || this.paused) { this.tStart = Date.now() - this.elapsed * 1000; return; }
        this.elapsed = (Date.now() - this.tStart) / 1000;
        this.timerEl.lastChild.textContent = fmtTime(this.elapsed);
      }, 250);
    }
    this.renderFeedback();
    this.renderControls();
  }

  stopTimer() {
    if (this.tStart) this.elapsed = (Date.now() - this.tStart) / 1000;
    clearInterval(this.tick);
    this.timerEl.lastChild.textContent = fmtTime(this.elapsed);
  }

  resolve(ok) {
    if (this.resolved) return;
    this.resolved = true;
    const t = this.tStart ? (Date.now() - this.tStart) / 1000 : this.elapsed;
    const res = this.cfg.onResult?.(this.p, { ok, t, hinted: this.hinted }) || {};
    this.result = { ok, delta: res.delta, note: res.note };
  }

  onUserMove({ from, to, promotion }) {
    if (this.phase !== 'play') return;
    const uci = from + to + (promotion || '');
    const expected = this.p.moves[this.idx];
    const test = new Chess(this.chess.fen());
    let mv;
    try { mv = test.move({ from, to, promotion }); } catch { return; }
    const mate = test.isCheckmate();
    this.demo?.stop({ restore: true });
    this.board.setArrows([]);
    this.board.setMarks([]);
    this.hintText = '';
    this.hintLevel = 0;
    if (uci === expected || mate) {
      this.q.cancel();
      this.applyMove(uci, 'best');
      this.board.setBadge(to, 'best');
      this.idx++;
      if (mate || this.idx >= this.p.moves.length) { this.complete(); return; }
      this.phase = 'reply';
      this.board.setInteractive('none');
      this.renderFeedback();
      this.renderControls();
      this.later(() => this.playOpponent(), 420);
      return;
    }
    // Wrong move: show it with its badge, then wait for the student (or move on in Rush).
    this.wrong = { fen: this.chess.fen(), last: this.last, mv, fenAfter: test.fen(), ev: null };
    this.board.playMove({ from, to, promotion });
    this.trail?.push(mv, test.fen(), 'miss');
    sound.play(soundForMove(mv, test.inCheck()));
    this.board.setBadge(to, 'miss');
    this.board.setInteractive('none');
    this.later(() => sound.play('wrong'), 120);
    this.attemptFailed = true;
    this.resolve(false);
    this.setStatus('Incorrect', 'bad');
    if (this.cfg.rush) {
      this.phase = 'over';
      this.stopTimer();
      this.renderControls();
      this.later(() => this.cfg.onDone?.(false), 650);
      return;
    }
    this.phase = 'wrong';
    this.renderFeedback();
    this.renderControls();
    this.judgeWrong(this.wrong, uci);
  }

  /** The engine says how bad the wrong move was, and why, as it does after a move in a bot game. */
  async judgeWrong(wrong, uci) {
    let ev;
    try { ev = await this.q.run(() => evaluateWith(this.q, wrong.fen, uci, budget('live'))); } catch { return; }
    if (this.disposed || this.wrong !== wrong) return;
    wrong.ev = ev;
    this.trail.mark(this.wrongKind());
    if (this.trail.live && !this.demo.active) this.board.setBadge(wrong.mv.to, this.wrongKind());
    this.renderFeedback();
    this.renderControls();
  }

  wrongKind() {
    return this.wrong.ev?.kind || 'miss';
  }

  wrongText() {
    const { ev, mv } = this.wrong;
    if (!ev) return 'That is not the move. Take it back and look again.';
    return BAD_KINDS.has(ev.kind) ? ev.explanation.fault : `${mv.san} is playable, but there is something stronger here.`;
  }

  /** Take the wrong move back and try again. */
  takeBack() {
    if (this.phase !== 'wrong') return;
    const { fen, last } = this.wrong;
    this.q.cancel();
    this.demo.stop({ restore: false });
    this.wrong = null;
    this.board.clearAnnotations();
    this.board.setPosition(fen, { animate: true, lastMove: last });
    this.trail.pop();
    this.setStatus(`${sideName(this.userColor)} to move`);
    this.userTurn();
  }

  complete() {
    this.phase = 'done';
    this.stopTimer();
    this.board.setInteractive('none');
    const clean = !this.attemptFailed && !this.attemptHinted;
    this.resolve(!this.hinted);
    sound.play('correct');
    this.cfg.onSolved?.(this.p, { clean, replay: this.replay });
    if (this.cfg.rush) {
      this.setStatus('Correct', 'good');
      this.renderControls();
      this.later(() => this.cfg.onDone?.(true), 380);
      return;
    }
    this.solvedClean = clean;
    this.shownSolution = false;
    this.setStatus(clean ? 'Correct!' : 'Solved', 'good');
    this.renderFeedback();
    this.renderControls();
  }

  /** Three steps, as in a game: the idea, the piece, the move. */
  hint() {
    if (this.phase !== 'play' || !this.trail.live) return;
    if (!this.hinted && this.cfg.hintFails && !this.resolved) {
      this.hinted = true;
      this.resolve(false);
      toast('Hint used, so this puzzle counts as a miss', { kind: 'bad' });
    }
    this.hinted = true;
    this.attemptHinted = true;
    const line = this.p.moves.slice(this.idx);
    const step = explainHints(this.chess.fen(), { uci: line[0], pv: line })[Math.min(this.hintLevel, 2)];
    this.hintLevel = Math.min(this.hintLevel + 1, 3);
    this.board.setMarks(step.marks || []);
    this.board.setArrows(step.arrows || []);
    if (step.marks?.[0]) this.board.pulse(step.marks[0].square);
    this.hintText = step.text;
    voice.speak(step.text, { inline: true });
    this.renderFeedback();
    this.renderControls();
  }

  showBetter() {
    this.demo.play({
      startFen: this.wrong.fen, ucis: this.p.moves.slice(this.idx), title: 'Solution', tone: 'good', lastMove: this.wrong.last, maxPlies: 9,
    });
  }

  showWhy() {
    const { fenAfter, mv, ev } = this.wrong;
    this.demo.play({ startFen: fenAfter, ucis: ev.replyPv, title: `Why ${mv.san} slips`, tone: 'bad', lastMove: [mv.from, mv.to], maxPlies: 3 });
  }

  /** Give up: play the solution out on the board. */
  showSolution() {
    if (this.phase !== 'play') return;
    this.resolve(false);
    this.attemptFailed = true;
    this.board.setArrows([]);
    this.board.setMarks([]);
    this.hintText = '';
    this.phase = 'solution';
    this.board.setInteractive('none');
    this.stopTimer();
    this.setStatus('Solution', 'neutral');
    this.renderFeedback();
    this.renderControls();
    const step = () => {
      if (this.phase !== 'solution') return;
      if (this.idx >= this.p.moves.length || this.chess.isGameOver()) { this.finishSolution(); return; }
      const u = this.p.moves[this.idx];
      const { from, to } = uciMove(u);
      const mine = this.idx % 2 === 1;
      this.board.setBadge(null, null);
      if (mine) this.board.setArrows([{ from, to, color: 'g' }]);
      this.later(() => {
        this.board.setArrows([]);
        if (!this.applyMove(u, mine ? 'best' : null)) { this.finishSolution(); return; }
        if (mine) this.board.setBadge(to, 'best');
        this.idx++;
        this.later(step, 650);
      }, mine ? 650 : 0);
    };
    this.later(step, 250);
  }

  finishSolution() {
    this.phase = 'done';
    this.solvedClean = false;
    this.shownSolution = true;
    this.setStatus('Solution shown', 'neutral');
    this.renderFeedback();
    this.renderControls();
  }

  themeChips() {
    const man = manifestCache;
    return h('div', { class: 'pz-themes' }, (this.p.themes || []).map((k) => h('a', {
      class: 'chip', href: '#' + buildPath('/puzzles/custom', { theme: k }),
    }, themeInfo(man, k).name)));
  }

  renderFeedback() {
    if (this.cfg.rush) return;
    this.hintPill?.destroy();
    this.hintPill = null;
    const res = this.replay ? null : this.result;
    const delta = res?.delta == null ? null : h('span', { class: `pz-delta ${res.delta >= 0 ? 'up' : 'down'}` }, signed(res.delta));
    const note = res?.note ? h('div', { class: 'pz-note' }, res.note) : null;
    const card = h('div', { class: 'play-feedback' });
    if (this.phase === 'wrong') {
      showVerdict(card, { kind: this.wrongKind(), san: this.wrong.mv.san, extra: delta, text: this.wrongText(), note });
    } else if (this.phase === 'done') {
      const title = this.shownSolution ? 'Solution' : this.solvedClean ? 'Correct!' : this.attemptHinted && !this.attemptFailed ? 'Solved with a hint' : 'Solved';
      showVerdict(card, {
        kind: this.shownSolution ? null : 'best', title,
        extra: [delta, h('span', { class: 'pz-meta' }, `Puzzle ${this.p.rating}`)],
        note: [this.themeChips(), note],
      });
    } else if (this.phase === 'solution') {
      showVerdict(card, { title: 'Watch the solution', extra: delta });
    } else if (this.hintText) {
      const txt = this.hintText;
      this.hintPill = coachVoicePill({ voice, store, getText: () => txt, label: 'Coach Elias · Hint' });
      this.feedback.replaceChildren(h('div', { class: 'play-bubble-row', dataset: { coachInline: '1' } },
        h('div', { class: 'play-bubble-avatar' }, h('span', { class: 'play-hint-icon' }, icon('lightbulb', 22))),
        h('div', { class: 'play-bubble' }, this.hintPill.el, h('div', { class: 'play-bubble-text' }, formatCoachText(txt)))));
      return;
    } else {
      this.feedback.replaceChildren(h('div', { class: 'pz-prompt' }, ...[
        h('span', this.phase === 'intro' ? 'Watch your opponent\u2019s move\u2026' : `Find the best move for ${sideName(this.userColor)}.`),
        res && !res.ok ? h('span', { class: 'pz-note' }, delta, 'Counted as a miss. Finish it for practice.') : null,
      ].filter(Boolean)));
      return;
    }
    this.feedback.replaceChildren(card);
  }

  renderControls() {
    const c = this.cfg;
    if (c.rush) return;
    const btn = (label, ic, kind, onclick) => h('button', { class: `btn btn-${kind}`, type: 'button', onclick }, ic ? icon(ic, 16) : null, h('span', label));
    const next = (kind) => (c.noNext ? null : btn(c.nextLabel?.() || 'Next', 'next', kind, () => (c.onNext ? c.onNext() : this.loadNext())));
    let nodes = [];
    if (this.phase === 'play') {
      nodes = [btn('Show solution', 'play', 'ghost', () => this.showSolution())];
    } else if (this.phase === 'wrong') {
      nodes = [
        btn('Take back', 'undo', 'primary', () => this.takeBack()),
        btn('Show better', 'play', 'secondary', () => this.showBetter()),
        BAD_KINDS.has(this.wrong.ev?.kind) && this.wrong.ev.replyPv.length ? btn('Show why', 'flag', 'secondary', () => this.showWhy()) : null,
        next('secondary'),
      ];
    } else if (this.phase === 'done') {
      nodes = [
        btn('Retry', 'refresh', 'secondary', () => { this.start(this.p, { replay: true }); this.setStatus('Try again (unrated)'); }),
        btn('Analyse', 'analysis', 'secondary', () => navigate(analysisPath(this.p))),
        ...(c.doneExtras ? c.doneExtras(this.p) : []),
        next('primary'),
      ];
    }
    this.controls.replaceChildren(...nodes.filter(Boolean));
    this.bar.sync({
      plan: !['loading', 'empty'].includes(this.phase),
      hint: this.phase === 'play' && this.trail.live,
      hintLabel: this.hintLevel ? `Hint ${Math.min(this.hintLevel + 1, 3)}/3` : 'Hint',
      takeback: this.phase === 'wrong',
      back: this.trail.canBack,
      forward: this.trail.canForward,
    });
  }
}

// ----------------------------------------------------------- components ---

function statTile(label, value, sub) {
  return h('div', { class: 'card stat' }, h('div', { class: 'stat-value' }, value), h('div', { class: 'stat-label' }, label), sub ? h('div', { class: 'pz-sub' }, sub) : null);
}

function calendarIcon(size = 20) {
  return svg('svg', { class: 'icon', width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
    svg('path', { d: 'M4 6.5A1.5 1.5 0 0 1 5.5 5h13A1.5 1.5 0 0 1 20 6.5v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-12Z' }),
    svg('path', { d: 'M4 10h16M8 3v4M16 3v4' }));
}

/** 30-day calendar ending today; tap a day to open its daily puzzle. */
function dailyCalendar({ selected = null, onPick, compact = false } = {}) {
  const daily = P().daily || {};
  const today = todayISO();
  const days = [];
  for (let i = 29; i >= 0; i--) days.push(shiftISO(today, -i));
  const first = new Date(`${days[0]}T12:00:00`);
  const lead = (first.getDay() + 6) % 7; // Monday-first grid
  const cells = [];
  if (!compact) for (const d of ['M', 'T', 'W', 'T', 'F', 'S', 'S']) cells.push(h('div', { class: 'pz-cal-dow' }, d));
  if (!compact) for (let i = 0; i < lead; i++) cells.push(h('div'));
  for (const iso of days) {
    const st = daily[iso];
    const cls = ['pz-cal-day', st ? (st.ok ? 'ok' : 'tried') : '', iso === today ? 'today' : '', iso === selected ? 'sel' : ''].join(' ');
    cells.push(h('button', { class: cls, 'aria-label': iso, onclick: () => onPick?.(iso) },
      h('span', String(Number(iso.slice(8)))),
      st?.ok ? h('span', { class: 'pz-cal-mark' }, icon('check', 10)) : null));
  }
  const solved = days.filter((d) => daily[d]?.ok).length;
  return h('div', { class: `pz-cal ${compact ? 'compact' : ''}` },
    h('div', { class: 'pz-cal-grid' }, cells),
    h('div', { class: 'pz-cal-foot muted' }, `${solved} of last 30 days solved`));
}

function openCalendarSheet(selected) {
  const s = sheet({
    title: 'Daily puzzles',
    body: dailyCalendar({ selected, onPick: (iso) => { s.close(); navigate(buildPath('/puzzles/daily', { date: iso }), { replace: true }); } }),
  });
}

function barRow(label, value, max, right, onclick, kind = '') {
  return h(onclick ? 'button' : 'div', { class: 'pz-bar-row', onclick },
    h('div', { class: 'pz-bar-label' }, label),
    h('div', { class: 'pz-bar' }, h('div', { class: `pz-bar-fill ${kind}`, style: { width: `${max ? Math.max(2, (value / max) * 100) : 0}%` } })),
    h('div', { class: 'pz-bar-right' }, right));
}

function histogram(bins, { height = 120, width = 340 } = {}) {
  const el = svg('svg', { class: 'pz-hist', viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none' });
  const keys = Object.keys(bins).map(Number).sort((a, b) => a - b);
  if (!keys.length) {
    el.append(svg('text', { x: width / 2, y: height / 2, 'text-anchor': 'middle' }, 'Solve some puzzles first'));
    return el;
  }
  const lo = keys[0];
  const hi = keys[keys.length - 1];
  const n = (hi - lo) / 100 + 1;
  const max = Math.max(...Object.values(bins));
  const bw = width / n;
  for (let i = 0; i < n; i++) {
    const k = lo + i * 100;
    const v = bins[k] || 0;
    const bh = (v / max) * (height - 22);
    el.append(svg('rect', { class: 'bar', x: i * bw + 1, y: height - 16 - bh, width: Math.max(1, bw - 2), height: bh, rx: 2 }));
    if (n <= 12 || i % Math.ceil(n / 8) === 0) el.append(svg('text', { x: i * bw + bw / 2, y: height - 3, 'text-anchor': 'middle' }, String(k)));
  }
  return el;
}

// ------------------------------------------------------------------ home ---

async function renderHome(root) {
  const { body } = frame(root, { title: 'Puzzles', back: false, right: [headerButton('analysis', () => navigate('/puzzles/stats'), 'Stats')] });
  body.classList.add('pz-home');
  const p = P();
  const r = Math.round(curRating().r);
  const today = r - ratingAtDayStart();
  const hist = (p.history || []).slice(-30).map((x) => x[1]);
  const streak = streakNow();
  const queue = reviewQueue();
  const due = queue.filter((q) => q.isDue).length;
  const dailyToday = p.daily?.[todayISO()];

  const ratingCard = h('a', { class: 'card pz-rating-card', href: '#/puzzles/stats' },
    h('div', { class: 'pz-rating-main' },
      h('div', { class: 'pz-kicker' }, 'Puzzle rating'),
      h('div', { class: 'pz-rating-big' }, String(r), (p.history || []).length ? h('span', { class: `pz-delta ${today >= 0 ? 'up' : 'down'}` }, signed(today)) : null),
      h('div', { class: 'pz-sub' }, (p.history || []).length ? 'today' : 'Provisional — solve rated puzzles to settle it')),
    sparkline(hist, { width: 110, height: 44 }));
  const streakRow = h('div', { class: 'pz-streak-row' },
    h('div', { class: 'pz-streak' }, h('span', { class: 'flame' }, icon('flame', 22)), h('b', String(streak)), h('span', 'day streak')),
    h('div', { class: 'pz-streak' }, h('b', String(solvedToday())), h('span', 'solved today')),
    h('div', { class: 'pz-streak' }, h('b', String(p.streak?.best || 0)), h('span', 'best streak')));

  const solveBtn = h('a', { class: 'btn btn-primary btn-block pz-solve-btn', href: '#/puzzles/rated' }, icon('puzzle', 22), h('span', 'Solve Puzzles'));

  const rushTiles = h('div', { class: 'pz-rush-tiles' }, Object.entries(RUSH).map(([k, m]) => h('a', { class: 'pz-rush-tile', href: `#/puzzles/rush/${k}` },
    h('span', { class: 'pz-rush-icon' }, icon(k === 'survival' ? 'flame' : 'clock', 22)),
    h('span', { class: 'pz-rush-name' }, m.short),
    h('span', { class: 'pz-rush-best' }, `Best ${p.rush?.[k] || 0}`))));

  const dailyCardEl = h('div', { class: 'card pz-daily-card' });
  const dailyHead = h('a', { class: 'pz-daily-head', href: '#/puzzles/daily' },
    h('div', { class: 'mini-board' }),
    h('div', { class: 'pz-daily-main' },
      h('div', { class: 'pz-kicker' }, 'Daily puzzle'),
      h('div', { class: 'pz-daily-title' }, new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })),
      h('div', { class: 'pz-sub' }, dailyToday ? (dailyToday.ok ? 'Solved — see you tomorrow' : 'Attempted — try again') : 'A new puzzle every day')),
    h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
  dailyCardEl.append(dailyHead, dailyCalendar({ compact: true, onPick: (iso) => navigate(buildPath('/puzzles/daily', { date: iso })) }));
  db.daily(todayISO()).then((dp) => {
    if (!dp || !dailyHead.isConnected) return;
    const fen = puzzleStartFen(dp);
    const m = dp.moves[0];
    dailyHead.firstChild.replaceWith(miniBoard(fen, { orientation: fen.split(' ')[1] === 'w' ? 'white' : 'black', size: 76, lastMove: [m.slice(0, 2), m.slice(2, 4)] }));
  }).catch(() => {});

  const train = h('div', { class: 'list' },
    listLink('#/puzzles/focus', 'target', 'Focus workout', due ? `${Math.min(due, DUE_CAP)} to review, then new positions` : 'Five positions near your level'),
    listLink('#/puzzles/themes', 'puzzle', 'Themes & custom', 'Pick a tactic, mate pattern or difficulty'),
    listLink('#/puzzles/review', 'refresh', 'Review mistakes', queue.length ? `${queue.length} puzzle${queue.length === 1 ? '' : 's'} · ${due} due now` : 'No mistakes to review', due ? h('span', { class: 'pz-count' }, String(due)) : null),
    listLink('#/puzzles/stats', 'analysis', 'Stats', 'Rating history, themes, rush scores'));

  const mates = h('div', { class: 'pz-mate-chips' }, MATES.map((k, i) => h('a', { class: 'pz-mate-chip', href: '#' + buildPath('/puzzles/custom', { theme: k }) }, h('span', 'Mate in'), h('b', String(i + 1)))));

  const openings = h('div', { class: 'chip-row' });
  loadManifest().then((man) => {
    openings.replaceChildren(...(man.openings || []).slice(0, 10).map((o) => h('a', { class: 'chip', href: '#' + buildPath('/puzzles/custom', { opening: o.slug }) }, o.name)),
      h('a', { class: 'chip active', href: '#/puzzles/themes?tab=openings' }, 'All openings'));
  });

  body.append(
    ratingCard, streakRow, solveBtn,
    h('div', { class: 'section-title' }, 'Puzzle Rush'), rushTiles,
    h('div', { class: 'section-title' }, 'Daily'), dailyCardEl,
    h('div', { class: 'section-title' }, 'Train'), train,
    h('div', { class: 'section-title' }, 'Checkmate patterns'), mates,
    h('div', { class: 'section-title' }, 'Opening puzzles'), openings,
  );
}

function listLink(href, ic, title, sub, right = null) {
  return h('a', { class: 'list-item', href },
    h('span', { class: 'pz-list-icon' }, icon(ic, 20)),
    h('div', { class: 'pz-list-main' }, h('div', { class: 'list-item-title' }, title), h('div', { class: 'list-item-sub' }, sub)),
    right, h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
}

// ----------------------------------------------------------------- rated ---

function renderRated(root) {
  const rEl = h('span', { class: 'pz-top-rating' }, String(Math.round(curRating().r)));
  const dEl = h('span', { class: 'pz-delta' });
  const sess = { ok: 0, bad: 0 };
  const sessEl = h('span', { class: 'pz-session' });
  const streakEl = h('span', { class: 'pz-top-streak' });
  const update = (delta) => {
    rEl.textContent = String(Math.round(curRating().r));
    if (delta != null) { dEl.textContent = signed(delta); dEl.className = `pz-delta ${delta >= 0 ? 'up' : 'down'}`; }
    sessEl.replaceChildren(h('span', { class: 'ok' }, icon('check', 14), String(sess.ok)), h('span', { class: 'bad' }, icon('close', 14), String(sess.bad)));
    streakEl.replaceChildren(h('span', { class: 'flame' }, icon('flame', 16)), String(streakNow()));
  };
  update(null);
  const top = h('div', { class: 'pz-top' }, h('span', { class: 'pz-top-label' }, 'Rating'), rEl, dEl, h('span', { class: 'spacer' }), sessEl, streakEl);
  loadManifest();
  const solver = new Solver(root, {
    title: 'Puzzles', backTo: '/puzzles', topBar: top, hintFails: true,
    source: makeStream(() => ({ rating: clampR(curRating().r) })),
    onResult: (p, { ok, t }) => {
      const delta = applyRated(p, ok, t);
      if (ok) sess.ok++; else sess.bad++;
      update(delta);
      return { delta };
    },
  });
  solver.loadNext();
  return () => solver.dispose();
}

// ------------------------------------------------------------------ rush ---

function rushTarget(i) {
  return clampR(400 + 40 * i + 1.5 * i * i + (Math.random() * 50 - 25));
}

function rushSource() {
  const seen = new Set();
  let i = 0;
  let pre = null;
  async function fetchFor(k) {
    const target = rushTarget(k);
    const theme = k < 6 ? (Math.random() < 0.5 ? 'oneMove' : 'short') : target > 2600 ? 'short' : ['short', 'short', 'mateIn2'][Math.floor(Math.random() * 3)];
    let list = await db.getPuzzles({ rating: target, spread: 60, theme, count: 4, exclude: excludeSet(seen) });
    if (!list.length) list = await db.getPuzzles({ rating: target, spread: 100, count: 4, exclude: excludeSet(seen) });
    return list.find((x) => !seen.has(x.id)) || null;
  }
  return {
    async next() {
      const k = i++;
      const p = pre && pre.k === k ? await pre.promise : await fetchFor(k);
      if (p) seen.add(p.id);
      pre = { k: i, promise: fetchFor(i).catch(() => null) };
      return p;
    },
    prefetch() {},
  };
}

function renderRush(root, params) {
  const mode = RUSH[params.mode] ? params.mode : '3';
  const M = RUSH[mode];
  let solver = null;
  let clock = null;

  const startScreen = () => {
    root.replaceChildren();
    const { body } = frame(root, { title: `Puzzle Rush`, back: '/puzzles' });
    const hist = (P().rushHistory || []).filter((x) => x[1] === mode).slice(-8).reverse();
    body.append(h('div', { class: 'pz-rush-start stack' },
      h('div', { class: 'pz-rush-hero' }, h('span', { class: 'pz-rush-hero-icon' }, icon(mode === 'survival' ? 'flame' : 'clock', 40)),
        h('div', { class: 'pz-rush-hero-title' }, M.label), h('div', { class: 'pz-sub' }, M.desc)),
      h('div', { class: 'grid-2' }, statTile('Best score', String(P().rush?.[mode] || 0)), statTile('Runs played', String((P().rushHistory || []).filter((x) => x[1] === mode).length))),
      h('button', { class: 'btn btn-primary btn-block', onclick: run }, h('span', 'Start')),
      h('div', { class: 'segmented-wrap' }, segmented(Object.entries(RUSH).map(([k, m]) => ({ value: k, label: m.short })), mode, (v) => navigate(`/puzzles/rush/${v}`, { replace: true }))),
      hist.length ? h('div', null, h('div', { class: 'section-title' }, 'Recent runs'), h('div', { class: 'list' }, hist.map(([ms, , sc]) => h('div', { class: 'list-item' },
        h('div', { class: 'pz-list-main' }, h('div', { class: 'list-item-title' }, `${sc} solved`), h('div', { class: 'list-item-sub' }, new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))),
        sc >= (P().rush?.[mode] || 0) && sc > 0 ? h('span', { class: 'pill' }, 'Best') : null)))) : null));
  };

  function run() {
    root.replaceChildren();
    let score = 0;
    let strikes = 0;
    let remainingMs = M.ms;
    let clockStarted = false;
    let lastTickAt = 0;
    let paused = false;
    let confirmingQuit = false;
    let ended = false;
    const results = [];
    const clockEl = h('span', { class: 'pz-rush-clock' }, M.ms ? fmtTime(M.ms / 1000) : 'Survival');
    const scoreEl = h('span', { class: 'pz-rush-score' }, '0');
    const strikeEls = [0, 1, 2].map(() => h('span', { class: 'pz-strike' }, icon('close', 16)));
    const tiles = h('div', { class: 'pz-rush-strip' });
    const top = h('div', { class: 'pz-top pz-rush-top' },
      h('span', { class: 'pz-rush-clock-wrap' }, M.ms ? icon('clock', 18) : icon('flame', 18), clockEl),
      h('span', { class: 'spacer' }), scoreEl, h('span', { class: 'spacer' }),
      h('span', { class: 'pz-strikes' }, strikeEls));
    const topWrap = h('div', { class: 'pz-topbar' }, top, tiles);
    const updateClockUI = () => {
      if (!M.ms) return;
      clockEl.textContent = paused ? `${fmtTime(Math.ceil(remainingMs / 1000))} (paused)` : fmtTime(Math.ceil(remainingMs / 1000));
      clockEl.classList.toggle('low', remainingMs < 10000);
    };
    const end = (why) => {
      if (ended) return;
      ended = true;
      clearInterval(clock);
      solver?.dispose();
      solver = null;
      const prevBest = P().rush?.[mode] || 0;
      store.update('puzzles.rush', (r) => ({ ...(r || {}), [mode]: Math.max(prevBest, score) }));
      store.update('puzzles.rushHistory', (h0) => { const a = h0 || []; a.push([Date.now(), mode, score]); return a.length > 300 ? a.slice(-300) : a; });
      sound.play('end');
      endScreen(why, score, prevBest, results);
    };
    solver = new Solver(root, {
      title: `Rush · ${M.short}`, rush: true, topBar: topWrap, source: rushSource(),
      onBack: async () => {
        if (ended || confirmingQuit) return;
        confirmingQuit = true;
        if (clockStarted && M.ms && !paused) {
          const now = Date.now();
          remainingMs = Math.max(0, remainingMs - (now - lastTickAt));
          lastTickAt = now;
        }
        paused = true;
        solver?.setPaused(true);
        updateClockUI();
        const timeNote = M.ms
          ? `Clock paused at ${fmtTime(Math.ceil(remainingMs / 1000))} (board hidden while paused; current score: ${score}). `
          : `Current score: ${score}. `;
        const quit = await confirmDialog(
          `${timeNote}Quit this run? Your current score will not be saved.`,
          { title: 'Quit Puzzle Rush?', ok: 'Quit run', cancel: 'Keep going' },
        );
        confirmingQuit = false;
        if (ended) return;
        if (quit) {
          ended = true;
          clearInterval(clock);
          solver?.dispose();
          solver = null;
          navigate('/puzzles');
          return;
        }
        lastTickAt = Date.now();
        paused = false;
        solver?.setPaused(false);
        updateClockUI();
      },
      onStart: () => {
        if (!clockStarted && M.ms) {
          clockStarted = true;
          lastTickAt = Date.now();
          clock = setInterval(() => {
            if (paused || ended) { lastTickAt = Date.now(); return; }
            const now = Date.now();
            remainingMs = Math.max(0, remainingMs - (now - lastTickAt));
            lastTickAt = now;
            updateClockUI();
            if (remainingMs <= 0) end('time');
          }, 120);
        }
      },
      onResult: (p, { ok, t }) => {
        if (!P().log?.[p.id]) recordAttempt(p, { ok, t, mode: `rush-${mode}`, themes: false, failedQueue: false });
        results.push({ p, ok });
        if (ok) score++; else strikes++;
        scoreEl.textContent = String(score);
        strikeEls.forEach((el, i) => el.classList.toggle('on', i < strikes));
        tiles.append(h('span', { class: `pz-rush-tile-sm ${ok ? 'ok' : 'bad'}` }, ok ? String(p.rating) : icon('close', 12)));
        tiles.scrollLeft = tiles.scrollWidth;
      },
      onDone: () => { if (strikes >= 3) end('strikes'); else solver?.loadNext(); },
      onEmpty: () => end('empty'),
    });
    sound.play('start');
    solver.loadNext();
  }

  const endScreen = (why, score, prevBest, results) => {
    root.replaceChildren();
    const { body } = frame(root, { title: 'Puzzle Rush', back: '/puzzles' });
    const best = Math.max(prevBest, score);
    body.append(h('div', { class: 'stack' },
      h('div', { class: 'card pz-rush-result' },
        h('div', { class: 'pz-kicker' }, why === 'time' ? 'Time\u2019s up' : why === 'strikes' ? 'Three strikes' : 'Run over'),
        h('div', { class: 'pz-rush-final' }, String(score)),
        score > prevBest && score > 0 ? h('div', { class: 'pz-newbest' }, icon('trophy', 18), 'New personal best!') : h('div', { class: 'pz-sub' }, `Best ${best}`),
        h('div', { class: 'pz-sub' }, `${M.label} · ${results.length} puzzles · ${results.filter((x) => !x.ok).length} mistakes`)),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn-secondary', style: { flex: 1 }, onclick: () => navigate('/puzzles') }, 'Done'),
        h('button', { class: 'btn btn-primary', style: { flex: 2 }, onclick: run }, icon('refresh', 18), h('span', 'Play again'))),
      results.length ? h('div', null, h('div', { class: 'section-title' }, 'Puzzles'), h('div', { class: 'list' }, results.map(({ p, ok }, i) => h('a', { class: 'list-item', href: '#' + analysisPath(p) },
        h('span', { class: `pz-res-icon ${ok ? 'ok' : 'bad'}` }, icon(ok ? 'check' : 'close', 16)),
        h('div', { class: 'pz-list-main' }, h('div', { class: 'list-item-title' }, `${i + 1}. Rating ${p.rating}`), h('div', { class: 'list-item-sub' }, (p.themes || []).slice(0, 3).map((k) => themeInfo(manifestCache, k).name).join(' · '))),
        h('span', { class: 'list-item-chevron' }, icon('analysis', 18)))))) : null));
  };

  loadManifest();
  startScreen();
  return () => { clearInterval(clock); solver?.dispose(); };
}

// --------------------------------------------------------------- themes ---

async function renderThemes(root, params, query) {
  const { body } = frame(root, { title: 'Themes & Custom', back: '/puzzles' });
  const man = await loadManifest();
  let tab = query.tab === 'openings' ? 'openings' : 'themes';
  let diff = P().prefs?.diff || 'normal';
  let q = '';
  const stats = P().themes || {};
  const r = Math.round(curRating().r);
  const content = h('div');
  const diffNote = h('div', { class: 'pz-sub pz-diff-note' });
  const setDiffNote = () => { diffNote.textContent = `Puzzles around ${clampR(r + DIFF_OFF[diff])} · unrated`; };
  setDiffNote();
  const search = h('input', { class: 'text-input', type: 'search', placeholder: 'Search themes', 'aria-label': 'Search themes', autocomplete: 'off' });
  search.addEventListener('input', () => { q = search.value.trim().toLowerCase(); draw(); });
  const href = (extra) => '#' + buildPath('/puzzles/custom', { ...extra, diff: diff === 'normal' ? null : diff });

  function themeTile(t) {
    const [a, s] = stats[t.key] || [0, 0];
    return h('a', { class: 'pz-theme-tile', href: href({ theme: t.key }) },
      h('div', { class: 'pz-theme-name' }, t.name),
      h('div', { class: 'pz-theme-desc' }, t.description),
      h('div', { class: 'pz-theme-foot' }, a ? h('span', { class: 'pz-acc' }, `${pct(s, a)}% (${s}/${a}${a < 5 ? ' · prov.' : ''})`) : h('span', { class: 'muted' }, `${t.count.toLocaleString()} puzzles`)));
  }

  function draw() {
    search.parentElement.hidden = tab !== 'themes';
    if (tab === 'themes') {
      const themes = (man.themes || []).filter((t) => !q || t.name.toLowerCase().includes(q) || t.key.toLowerCase().includes(q) || ` ${(t.description || '').toLowerCase()}`.includes(` ${q}`));
      const nodes = [];
      if (!q) nodes.push(h('a', { class: 'card pz-mixed', href: href({}) }, h('span', { class: 'pz-list-icon' }, icon('puzzle', 22)), h('div', { class: 'pz-list-main' }, h('div', { class: 'list-item-title' }, 'Mixed'), h('div', { class: 'list-item-sub' }, 'All themes at your chosen difficulty')), h('span', { class: 'list-item-chevron' }, icon('chevron', 18))));
      for (const [g, label] of THEME_GROUPS) {
        const list = themes.filter((t) => themeGroup(t.key) === g);
        if (g === 'mates') list.sort((x, y) => (MATES.indexOf(x.key) + 1 || 99) - (MATES.indexOf(y.key) + 1 || 99) || x.name.localeCompare(y.name));
        else if (g === 'lengths') list.sort((x, y) => LENGTHS.indexOf(x.key) - LENGTHS.indexOf(y.key));
        else list.sort((x, y) => x.name.localeCompare(y.name));
        if (!list.length) continue;
        nodes.push(h('div', { class: 'section-title' }, label), h('div', { class: 'pz-theme-grid' }, list.map(themeTile)));
      }
      if (!themes.length) nodes.push(h('div', { class: 'empty-state pz-empty' }, h('p', { class: 'muted' }, `No theme matches \u201c${q}\u201d.`)));
      content.replaceChildren(...nodes);
    } else {
      const byslug = new Map((man.openings || []).map((o) => [o.slug, o]));
      const used = new Set();
      const nodes = [];
      for (const [, label, slugs] of FAMILIES) {
        const list = slugs.map((s) => byslug.get(s)).filter(Boolean);
        list.forEach((o) => used.add(o.slug));
        if (list.length) nodes.push(h('div', { class: 'section-title' }, label), h('div', { class: 'list' }, list.map((o) => openingRow(o))));
      }
      const rest = (man.openings || []).filter((o) => !used.has(o.slug));
      if (rest.length) nodes.push(h('div', { class: 'section-title' }, 'Other'), h('div', { class: 'list' }, rest.map((o) => openingRow(o))));
      content.replaceChildren(...nodes);
    }
  }
  const openingRow = (o) => h('a', { class: 'list-item', href: href({ opening: o.slug }) },
    h('div', { class: 'pz-list-main' }, h('div', { class: 'list-item-title' }, o.name), h('div', { class: 'list-item-sub' }, `${o.count.toLocaleString()} puzzles`)),
    h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));

  body.append(
    segmented([{ value: 'themes', label: 'Themes' }, { value: 'openings', label: 'Openings' }], tab, (v) => { tab = v; draw(); }),
    h('div', { class: 'section-title' }, 'Difficulty'),
    segmented(DIFFS.map((d) => ({ value: d.value, label: d.label })), diff, (v) => { diff = v; store.update('puzzles.prefs', (p) => ({ ...(p || {}), diff: v })); setDiffNote(); draw(); }),
    diffNote,
    h('div', { class: 'pz-search' }, search),
    content);
  draw();
}

// --------------------------------------------------------------- custom ---

async function renderCustom(root, params, query) {
  const man = await loadManifest();
  let diff = DIFF_OFF[query.diff] != null ? query.diff : (P().prefs?.diff || 'normal');
  const theme = query.theme && man.themes.some((t) => t.key === query.theme) ? query.theme : null;
  const opening = query.opening ? matchOpening(man, query.opening) : null;
  if (query.opening && !opening) {
    const { body } = frame(root, { title: 'Opening puzzles', back: '/puzzles/themes?tab=openings' });
    body.append(h('div', { class: 'empty-state pz-empty' }, h('h2', 'No puzzle set for this opening'),
      h('p', { class: 'muted' }, `There are no puzzles tagged \u201c${query.opening}\u201d yet. Pick a related opening instead.`),
      h('a', { class: 'btn btn-primary', href: '#/puzzles/themes?tab=openings' }, 'Browse opening puzzles')));
    return;
  }
  const title = opening ? opening.name : theme ? themeInfo(man, theme).name : 'Mixed puzzles';
  const sess = { ok: 0, bad: 0 };
  const sessEl = h('span', { class: 'pz-session' });
  const drawSess = () => sessEl.replaceChildren(h('span', { class: 'ok' }, icon('check', 14), String(sess.ok)), h('span', { class: 'bad' }, icon('close', 14), String(sess.bad)));
  drawSess();
  const diffSel = h('select', { class: 'pz-diff-select', 'aria-label': 'Difficulty' }, DIFFS.map((d) => h('option', { value: d.value, selected: d.value === diff }, d.label)));
  const target = () => clampR(curRating().r + DIFF_OFF[diff]);
  const targetEl = h('span', { class: 'pz-sub' }, `~${target()}`);
  diffSel.addEventListener('change', () => {
    diff = diffSel.value;
    targetEl.textContent = `~${target()}`;
    store.update('puzzles.prefs', (p) => ({ ...(p || {}), diff }));
    toast(`Next puzzle: ${DIFFS.find((d) => d.value === diff).label.toLowerCase()}`);
  });
  const top = h('div', { class: 'pz-top' }, diffSel, targetEl, h('span', { class: 'spacer' }), sessEl);
  const solver = new Solver(root, {
    title, backTo: opening ? '/puzzles/themes?tab=openings' : '/puzzles/themes', topBar: top,
    source: makeStream(() => ({ rating: target(), theme, opening: opening?.slug, spread: opening ? 150 : 100 })),
    onResult: (p, { ok, t, hinted }) => {
      const good = ok && !hinted;
      if (good) sess.ok++; else sess.bad++;
      drawSess();
      recordAttempt(p, { ok: good, t, mode: 'custom' });
    },
  });
  solver.loadNext();
  return () => solver.dispose();
}

// ---------------------------------------------------------------- daily ---

async function renderDaily(root, params, query) {
  const today = todayISO();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(query.date || '') && query.date <= today ? query.date : today;
  loadManifest();
  const label = new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: date.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric' });
  const stEl = h('span', { class: 'pill' });
  const drawSt = () => {
    const st = P().daily?.[date];
    stEl.textContent = st ? (st.ok ? 'Solved' : 'Attempted') : date === today ? 'Today' : 'Not tried';
    stEl.className = `pill ${st?.ok ? 'pz-pill-ok' : ''}`;
  };
  drawSt();
  const nav = (d) => navigate(buildPath('/puzzles/daily', { date: d }), { replace: true });
  const prevBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Previous day', onclick: () => nav(shiftISO(date, -1)) }, icon('prev', 20));
  const nextBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Next day', disabled: date >= today, onclick: () => nav(shiftISO(date, 1)) }, icon('next', 20));
  const top = h('div', { class: 'pz-top' }, prevBtn, h('span', { class: 'pz-daily-date' }, label), nextBtn, h('span', { class: 'spacer' }), stEl);
  const p = await db.daily(date);
  const solver = new Solver(root, {
    title: 'Daily Puzzle', backTo: '/puzzles', topBar: top, noNext: true,
    headerRight: [h('button', { class: 'screen-header-btn', 'aria-label': 'Calendar', onclick: () => openCalendarSheet(date) }, calendarIcon())],
    source: listSource(p ? [p] : []),
    onResult: (pz, { ok, t, hinted }) => {
      if (!P().log?.[pz.id]) recordAttempt(pz, { ok: ok && !hinted, t, mode: 'daily' });
      store.update('puzzles.daily', (d) => { const m = d || {}; if (!m[date]) m[date] = { id: pz.id, ok: false, clean: ok && !hinted }; return m; });
      drawSt();
    },
    onSolved: (pz, { clean }) => {
      store.update('puzzles.daily', (d) => { const m = d || {}; m[date] = { ...(m[date] || { id: pz.id, clean }), ok: true }; return m; });
      drawSt();
    },
    doneExtras: () => [h('button', { class: 'btn btn-primary', onclick: () => openCalendarSheet(date) }, calendarIcon(18), h('span', 'Calendar'))],
    onEmpty: () => {
      solver.feedback.replaceChildren(h('div', { class: 'pz-banner neutral' }, h('div', { class: 'pz-banner-title' }, 'Daily puzzles are not available offline yet')));
    },
  });
  solver.loadNext();
  return () => solver.dispose();
}

// --------------------------------------------------------------- review ---

function renderReview(root) {
  let solver = null;
  const listScreen = () => {
    solver?.dispose();
    solver = null;
    root.replaceChildren();
    const { body } = frame(root, { title: 'Review mistakes', back: '/puzzles' });
    const items = reviewQueue().sort((a, b) => a.due - b.due);
    const due = items.filter((x) => x.isDue);
    if (!items.length) {
      body.append(h('div', { class: 'empty-state pz-empty' }, h('span', { class: 'pz-big-icon' }, icon('check', 40)), h('h2', 'No mistakes to review'),
        h('p', { class: 'muted' }, 'Puzzles you miss land here. Solve each correctly twice, a day apart, to clear it.'),
        h('a', { class: 'btn btn-primary', href: '#/puzzles/rated' }, 'Solve puzzles')));
      return;
    }
    const now = Date.now();
    body.append(
      h('div', { class: 'grid-2' }, statTile('Due now', String(due.length)), statTile('In queue', String(items.length), 'two correct solves a day apart clear one')),
      h('div', { class: 'pz-review-actions' },
        due.length ? h('button', { class: 'btn btn-primary btn-block', onclick: () => solve(due.map((x) => x.pz)) }, `Review ${due.length} due`)
          : h('button', { class: 'btn btn-secondary btn-block', onclick: () => solve(items.map((x) => x.pz)) }, 'Nothing due — practise early')),
      h('div', { class: 'section-title' }, 'Missed puzzles'),
      h('div', { class: 'list' }, items.map((x) => h('button', { class: 'list-item pz-review-item', onclick: () => solve([x.pz]) },
        miniBoard(puzzleStartFen(x.pz), { size: 54, orientation: x.pz.fen.split(' ')[1] === 'w' ? 'black' : 'white' }),
        h('div', { class: 'pz-list-main' },
          h('div', { class: 'list-item-title' }, `Rating ${x.pz.rating}`),
          h('div', { class: 'list-item-sub' }, (x.pz.themes || []).slice(0, 3).map((k) => themeInfo(manifestCache, k).name).join(' · '))),
        h('span', { class: `pill ${x.isDue ? 'pz-pill-due' : ''}` }, x.isDue ? (x.n ? `${x.n}/2 · due` : 'Due') : `${x.n}/2 · ${Math.max(1, Math.round((x.due - now) / 3600000))}h`)))),
    );
  };
  const solve = (list) => {
    root.replaceChildren();
    const src = listSource(list);
    const total = list.length;
    let done = 0;
    let cleared = 0;
    const progEl = h('span', { class: 'pz-sub' });
    const bar = h('div', { class: 'pz-progress-fill' });
    const drawProg = () => { progEl.textContent = `${Math.min(done + 1, total)} of ${total}`; bar.style.width = `${pct(done, total)}%`; };
    drawProg();
    const top = h('div', { class: 'pz-top pz-progress-top' }, h('span', { class: 'pz-top-label' }, 'Review'), h('div', { class: 'pz-progress' }, bar), progEl);
    solver = new Solver(root, {
      title: 'Review mistakes', onBack: listScreen, topBar: top, source: src,
      nextLabel: () => (src.remaining() > 0 ? 'Next' : 'Finish'),
      onStart: () => drawProg(),
      onResult: (p, { ok, hinted }) => {
        done++;
        const before = (P().failed || []).length;
        const note = reviewResult(p, ok && !hinted);
        if ((P().failed || []).length < before) cleared++;
        bar.style.width = `${pct(done, total)}%`;
        return { note };
      },
      onEmpty: () => {
        solver.dispose();
        solver = null;
        root.replaceChildren();
        const { body } = frame(root, { title: 'Review mistakes', back: '/puzzles' });
        body.append(h('div', { class: 'empty-state pz-empty' }, h('span', { class: 'pz-big-icon' }, icon('trophy', 40)), h('h2', 'Review complete'),
          h('p', { class: 'muted' }, `${done} reviewed · ${cleared} cleared from your mistakes`),
          h('button', { class: 'btn btn-primary', onclick: listScreen }, 'Back to review list')));
      },
    });
    solver.loadNext();
  };
  loadManifest().then(() => { if (!solver && root.isConnected) listScreen(); });
  listScreen();
  return () => solver?.dispose();
}

// ----------------------------------------------------------------- focus ---

async function renderFocus(root) {
  await loadManifest();
  const { due, theme } = focusTarget();
  const dueTop = due.slice(0, DUE_CAP).map((x) => x.pz);
  const dueIds = new Set(dueTop.map((p) => p.id));
  const rating = clampR(curRating().r);
  const exclude = excludeSet(P().failed);
  const list = [...dueTop];
  // Do not stretch a sparse motif hundreds of points above the player's level.
  // Fill the remaining slots from the mixed pool instead.
  for (const target of theme ? [theme, null] : [null]) {
    const picks = await db.getPuzzles({ rating, spread: 120, theme: target, count: FOCUS_SIZE - list.length, exclude });
    for (const p of picks) {
      if (exclude.has(p.id) || Math.abs(p.rating - rating) > 300) continue;
      list.push(p);
      exclude.add(p.id);
    }
    if (list.length === FOCUS_SIZE) break;
  }
  const total = list.length;

  const progEl = h('span', { class: 'pz-sub' });
  const bar = h('div', { class: 'pz-progress-fill' });
  let done = 0;
  const top = h('div', { class: 'pz-top pz-progress-top' }, h('span', { class: 'pz-top-label' }, 'Focus'), h('div', { class: 'pz-progress' }, bar), progEl);

  const session = createFocusSession(dueIds);
  const src = listSource(list);
  const solver = new Solver(root, {
    title: 'Focus Workout', backTo: '/puzzles', topBar: top, source: src,
    nextLabel: () => (src.remaining() > 0 ? 'Next' : 'Finish'),
    onStart: () => { progEl.textContent = `${done + 1} / ${total}`; },
    onResult: (p, r) => {
      bar.style.width = `${pct(++done, total)}%`;
      return session.onResult(p, r);
    },
    onSolved: session.onSolved,
    onEmpty: () => {
      const s = session.finish();
      solver.dispose();
      root.replaceChildren();
      const { body } = frame(root, { title: 'Focus Workout', back: '/puzzles' });
      if (!s.total) {
        body.append(h('div', { class: 'empty-state pz-empty' }, h('h2', 'No puzzles available'),
          h('p', { class: 'muted' }, 'Could not put together a focused set right now \u2014 check your connection, or solve mixed puzzles instead.'),
          h('a', { class: 'btn btn-primary', href: '#/puzzles/rated' }, 'Solve puzzles')));
        return;
      }
      const next = nextPracticeSuggestion(theme, reviewQueue().filter((x) => x.isDue).length);
      body.append(h('div', { class: 'stack' },
        h('div', { class: 'card pz-rush-result' },
          h('div', { class: 'pz-kicker' }, 'Focus workout complete'),
          h('div', { class: 'pz-rush-final' }, `${s.clean}/${s.total}`),
          h('div', { class: 'pz-sub' }, 'independent first solves')),
        h('div', { class: 'grid-2' },
          statTile('Assisted', String(s.assisted), 'hint or retry'),
          statTile('Missed', String(s.missed), 'skipped or shown')),
        s.reviewed ? h('div', { class: 'grid-2' },
          statTile('Due reviewed', String(s.reviewed)),
          statTile('Recalled', String(s.recalled), 'unaided')) : null,
        h('a', { class: 'btn btn-primary btn-block', href: next.href }, next.label),
        h('button', { class: 'btn btn-secondary btn-block', onclick: () => navigate('/puzzles') }, 'Done')));
    },
  });
  solver.loadNext();
  return () => solver.dispose();
}

// ------------------------------------------------------------- practice ---

async function renderPractice(root, params, query) {
  const man = await loadManifest();
  const valid = new Set((man.themes || []).map((t) => t.key));
  const wanted = String(query.themes || '').split(',').map((s) => s.trim()).filter(Boolean);
  const themes = wanted.filter((k) => valid.has(k));
  const count = Math.max(1, Math.min(50, parseInt(query.count, 10) || 10));
  const offset = Math.max(-1200, Math.min(1200, parseInt(query.offset, 10) || 0));
  const title = (query.title || '').slice(0, 60) || (themes.length ? themes.map((k) => themeInfo(man, k).name).join(' & ') : 'Practice');
  const rating = clampR(curRating().r + offset);
  // Build the set up front: interleave themes so each gets a turn.
  const seen = excludeSet();
  let list = [];
  const per = themes.length ? Math.ceil(count / themes.length) + 2 : count + 2;
  const chunks = themes.length
    ? await Promise.all(themes.map((t) => db.getPuzzles({ rating, spread: 150, theme: t, count: per, exclude: seen })))
    : [await db.getPuzzles({ rating, spread: 150, count: per, exclude: seen })];
  const ids = new Set();
  for (let i = 0; list.length < count && chunks.some((c) => i < c.length); i++) {
    for (const c of chunks) if (c[i] && !ids.has(c[i].id) && list.length < count) { ids.add(c[i].id); list.push(c[i]); }
  }
  const total = list.length;
  let done = 0;
  let cur = 0;
  let ok = 0;
  const progEl = h('span', { class: 'pz-sub' });
  const okEl = h('span', { class: 'pz-session' });
  const bar = h('div', { class: 'pz-progress-fill' });
  const draw = () => {
    progEl.textContent = `${Math.max(1, cur)} / ${total}`;
    bar.style.width = `${pct(done, total)}%`;
    okEl.replaceChildren(h('span', { class: 'ok' }, icon('check', 14), String(ok)));
  };
  draw();
  const top = h('div', { class: 'pz-top pz-progress-top' }, h('div', { class: 'pz-progress' }, bar), progEl, okEl);
  const backTo = '/coach';
  const src = listSource(list);
  const finish = () => {
    solver.dispose();
    root.replaceChildren();
    const { body } = frame(root, { title, back: backTo });
    const stars = ok === total ? 3 : ok >= total * 0.66 ? 2 : ok >= total * 0.33 ? 1 : 0;
    const line = `Lesson practice complete. You solved ${ok} of ${total} cleanly.`;
    voice.speak(line);
    sound.play('end');
    body.append(h('div', { class: 'stack pz-practice-end' },
      h('div', { class: 'card pz-rush-result' },
        h('div', { class: 'pz-kicker' }, 'Lesson practice complete'),
        h('div', { class: 'pz-stars' }, [0, 1, 2].map((i) => h('span', { class: i < stars ? 'on' : '' }, icon('star', 34)))),
        h('div', { class: 'pz-rush-final' }, `${ok}/${total}`),
        h('div', { class: 'pz-sub' }, ok === total ? 'Flawless — this pattern is yours.' : ok >= total * 0.66 ? 'Strong work. A few more reps will lock it in.' : 'Keep at it — review the misses and try another set.')),
      h('button', { class: 'btn btn-primary btn-block', onclick: () => navigate(buildPath('/puzzles/practice', { ...query, _: Date.now() }), { replace: true }) }, icon('refresh', 18), h('span', 'Practice again')),
      h('button', { class: 'btn btn-secondary btn-block', onclick: () => back(backTo) }, 'Done'),
      (P().failed || []).length ? h('a', { class: 'btn btn-ghost btn-block', href: '#/puzzles/review' }, 'Review mistakes') : null));
  };
  const solver = new Solver(root, {
    title, backTo, topBar: top, source: src,
    nextLabel: () => (src.remaining() > 0 ? 'Next' : 'Finish'),
    onStart: () => { cur++; draw(); },
    onResult: (p, r) => {
      const good = r.ok && !r.hinted;
      done++;
      if (good) ok++;
      draw();
      recordAttempt(p, { ok: good, t: r.t, mode: 'practice' });
    },
    onEmpty: () => (total ? finish() : solver.showEmpty()),
  });
  if (wanted.length && !themes.length) toast('Practice themes not found — using mixed puzzles');
  solver.loadNext();
  return () => solver.dispose();
}

// ---------------------------------------------------------------- stats ---

async function renderStats(root) {
  const { body } = frame(root, { title: 'Puzzle stats', back: '/puzzles' });
  const man = await loadManifest();
  const p = P();
  const rating = curRating();
  const log = Object.values(p.log || {});
  const okList = log.filter((x) => x.ok);
  const hist = p.history || [];
  const peak = hist.reduce((m, x) => Math.max(m, x[1]), Math.round(rating.r));
  const avgT = okList.length ? okList.reduce((s, x) => s + (x.t || 0), 0) / okList.length : 0;
  const allAvgT = log.length ? log.reduce((s, x) => s + (x.t || 0), 0) / log.length : 0;

  const chartBox = h('div', { class: 'card pz-chart-card' });
  let range = 'all';
  const drawChart = () => {
    const from = range === 'all' ? 0 : Date.now() - (range === '30' ? 30 : 90) * DAY;
    let pts = hist.filter((x) => x[0] >= from);
    if (pts.length > 300) { const step = pts.length / 300; pts = Array.from({ length: 300 }, (_, i) => pts[Math.floor(i * step)]).concat([pts[pts.length - 1]]); }
    chartBox.replaceChildren(lineChart(pts.map((x, i) => [i, x[1]]), { height: 160 }),
      h('div', { class: 'pz-sub pz-chart-foot' }, pts.length ? `${pts.length} rated puzzles · ${new Date(pts[0][0]).toLocaleDateString()} – ${new Date(pts[pts.length - 1][0]).toLocaleDateString()}` : 'Solve rated puzzles to see your rating history'));
  };
  drawChart();

  const MIN_STAT_SAMPLE = 5;
  const themeStats = Object.entries(p.themes || {}).filter(([, [a]]) => a > 0);
  const themeBox = h('div', { class: 'card pz-bars' });
  let sort = 'weak';
  const drawThemes = () => {
    const rows = themeStats.slice().sort((x, y) => {
      const [axN, axS] = x[1];
      const [ayN, ayS] = y[1];
      const ax = axS / axN;
      const ay = ayS / ayN;
      if (sort === 'weak') {
        // Keep confirmed samples (>=5 attempts) ahead of provisional low-data rows.
        const xConf = axN >= MIN_STAT_SAMPLE ? 0 : 1;
        const yConf = ayN >= MIN_STAT_SAMPLE ? 0 : 1;
        return xConf - yConf || ax - ay || ayN - axN;
      }
      if (sort === 'strong') {
        const xConf = axN >= MIN_STAT_SAMPLE ? 0 : 1;
        const yConf = ayN >= MIN_STAT_SAMPLE ? 0 : 1;
        return xConf - yConf || ay - ax || ayN - axN;
      }
      return ayN - axN;
    }).slice(0, 25);
    themeBox.replaceChildren(...(rows.length ? rows.map(([k, [a, s]]) => {
      const isProv = a < MIN_STAT_SAMPLE;
      const tone = isProv ? '' : pct(s, a) < 50 ? 'low' : pct(s, a) < 75 ? 'mid' : '';
      return barRow(
        `${themeInfo(man, k).name}${isProv ? ' (prov.)' : ''}`,
        s,
        a,
        `${pct(s, a)}% · ${s}/${a}`,
        () => navigate(buildPath('/puzzles/custom', { theme: k })),
        tone,
      );
    }) : [h('div', { class: 'muted pz-empty-line' }, 'Theme accuracy appears after a few puzzles.')]));
  };
  drawThemes();

  const modes = {};
  for (const x of log) {
    const m = (x.mode || 'rated').startsWith('rush') ? 'rush' : x.mode || 'rated';
    modes[m] ||= [0, 0];
    modes[m][0]++;
    if (x.ok) modes[m][1]++;
  }
  const modeNames = { rated: 'Rated', custom: 'Themes & custom', practice: 'Lesson practice', daily: 'Daily', rush: 'Puzzle Rush', focus: 'Focus workout', weakness: 'Weakness Lab' };
  const maxMode = Math.max(1, ...Object.values(modes).map((v) => v[0]));

  const bins = {};
  for (const x of okList) if (x.pr) { const b = Math.floor(x.pr / 100) * 100; bins[b] = (bins[b] || 0) + 1; }
  const hardest = okList.reduce((m, x) => Math.max(m, x.pr || 0), 0);

  const rushHist = (p.rushHistory || []).slice(-10).reverse();
  const weakest = themeStats.filter(([, [a]]) => a >= MIN_STAT_SAMPLE).sort((x, y) => x[1][1] / x[1][0] - y[1][1] / y[1][0]).slice(0, 3).map(([k]) => k);
  const ratedProv = hist.length < 10 || Math.round(rating.rd) >= 110;

  body.append(
    h('div', { class: 'stat-grid' },
      statTile('Rating', hist.length ? String(Math.round(rating.r)) : '800', `\u00b1${Math.round(rating.rd)} RD · ${hist.length} rated (all-time)${ratedProv ? ' · Provisional' : ''} · peak ${peak}`),
      statTile('Solved', `${okList.length} / ${log.length}`, log.length ? `${pct(okList.length, log.length)}% (${okList.length} of ${log.length} · all-time${log.length < 10 ? ' · prov.' : ''})` : '0 attempted · all-time'),
      statTile('Average time', log.length ? fmtTime(avgT || allAvgT) : '—', okList.length ? `${okList.length} solved (all-time)` : `${log.length} tried`),
      statTile('Streak', String(streakNow()), `best ${p.streak?.best || 0} day${(p.streak?.best || 0) === 1 ? '' : 's'}`)),
    h('div', { class: 'section-title' }, 'Rating history'),
    segmented([{ value: '30', label: '30 days' }, { value: '90', label: '90 days' }, { value: 'all', label: 'All' }], range, (v) => { range = v; drawChart(); }),
    chartBox,
    h('div', { class: 'section-title' }, 'Accuracy by theme · All-time'),
    h('div', { class: 'pz-sub', style: { marginBottom: '6px' } }, `Shows solved/attempted first tries. Themes with fewer than ${MIN_STAT_SAMPLE} attempts are marked provisional.`),
    segmented([{ value: 'weak', label: 'Weakest' }, { value: 'strong', label: 'Strongest' }, { value: 'most', label: 'Most played' }], sort, (v) => { sort = v; drawThemes(); }),
    themeBox,
    weakest.length ? h('a', { class: 'btn btn-secondary btn-block pz-weak-btn', href: '#/coach/weaknesses' }, icon('target', 18), h('span', 'Open Weakness Lab')) : null,
    h('div', { class: 'section-title' }, 'Puzzle Rush · All-time'),
    h('div', { class: 'stat-grid pz-grid-3' }, Object.entries(RUSH).map(([k, m]) => statTile(m.short, String(p.rush?.[k] || 0), 'best'))),
    rushHist.length ? h('div', { class: 'list pz-rush-hist' }, rushHist.map(([ms, m, sc]) => h('div', { class: 'list-item' },
      h('div', { class: 'pz-list-main' }, h('div', { class: 'list-item-title' }, `${RUSH[m]?.label || m}`), h('div', { class: 'list-item-sub' }, new Date(ms).toLocaleDateString())),
      h('b', String(sc))))) : null,
    h('div', { class: 'section-title' }, 'By mode · All-time'),
    h('div', { class: 'card pz-bars' }, Object.keys(modes).length ? Object.entries(modes).map(([m, [a, s]]) => barRow(modeNames[m] || m, a, maxMode, `${s}/${a} (${pct(s, a)}%)`)) : h('div', { class: 'muted pz-empty-line' }, 'No puzzles yet.')),
    h('div', { class: 'section-title' }, 'Ratings of solved puzzles'),
    h('div', { class: 'card' }, histogram(bins), hardest ? h('div', { class: 'pz-sub pz-chart-foot' }, `Hardest solved: ${hardest}`) : null),
  );
}

// ---------------------------------------------------------------- routes ---

export const routes = [
  { path: '/puzzles', tab: 'puzzles', title: 'Puzzles', render: renderHome },
  { path: '/puzzles/rated', tab: 'puzzles', title: 'Puzzles', render: renderRated, hideTabbar: true },
  { path: '/puzzles/rush/:mode', tab: 'puzzles', title: 'Puzzle Rush', render: renderRush, hideTabbar: true },
  { path: '/puzzles/themes', tab: 'puzzles', title: 'Puzzle Themes', render: renderThemes },
  { path: '/puzzles/custom', tab: 'puzzles', title: 'Custom Puzzles', render: renderCustom, hideTabbar: true },
  { path: '/puzzles/daily', tab: 'puzzles', title: 'Daily Puzzle', render: renderDaily, hideTabbar: true },
  { path: '/puzzles/review', tab: 'puzzles', title: 'Review Mistakes', render: renderReview, hideTabbar: true },
  { path: '/puzzles/focus', tab: 'puzzles', title: 'Focus Workout', render: renderFocus, hideTabbar: true },
  { path: '/puzzles/stats', tab: 'puzzles', title: 'Puzzle Stats', render: renderStats },
  { path: '/puzzles/practice', tab: 'puzzles', title: 'Practice', render: renderPractice, hideTabbar: true },
];
