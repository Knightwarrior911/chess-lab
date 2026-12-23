// Lesson player (/lesson/:id) plus the coach-section helpers shared by coach.js and masters.js:
// lesson index/progress helpers and PlaySession (play a position out against Stockfish with a goal).
import { h, icon, avatar, toast, confirmDialog, formatCoachText, coachVoicePill } from '/js/ui.js';
import { Board } from '/js/board.js';
import { Chess } from '/js/vendor/chess.js';
import { Engine, botMove, strengthFor } from '/js/engine.js';
import { hints as engineHints } from '/js/explain.js';
import { store } from '/js/store.js';
import { voice } from '/js/voice.js';
import { sound, soundForMove } from '/js/sound.js';
import { navigate, back, buildPath } from '/js/router.js';
import { getJSON } from '/js/screens/home.js';
import { createPlanMode } from '/js/plan.js';

// ------------------------------------------------------------------ shared helpers ---

export const LEVELS = [
  { id: 'beginner', name: 'Beginner', range: '0–600' },
  { id: 'novice', name: 'Novice', range: '600–1000' },
  { id: 'intermediate', name: 'Intermediate', range: '1000–1400' },
  { id: 'advanced', name: 'Advanced', range: '1400–1800' },
  { id: 'expert', name: 'Expert', range: '1800–2200' },
  { id: 'master', name: 'Master', range: '2200+' },
];
export const levelName = (id) => LEVELS.find((l) => l.id === id)?.name || (id ? id[0].toUpperCase() + id.slice(1) : '');
const levelRank = (id) => { const i = LEVELS.findIndex((l) => l.id === id); return i < 0 ? 99 : i; };

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Lesson index with units ordered Beginner → Master, then by unit id. */
export async function loadIndex() {
  const idx = await getJSON('/data/lessons/index.json');
  const units = (idx?.units || []).filter((u) => u && u.id && Array.isArray(u.lessons));
  return [...units].sort((a, b) => levelRank(a.level) - levelRank(b.level) || (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id, undefined, { numeric: true }));
}

/** Every lesson in path order: [{...lessonMeta, unit}] */
export function flatLessons(units) {
  const out = [];
  for (const u of units) for (const l of u.lessons) out.push({ ...l, unit: u });
  return out;
}

export function lessonProgress(id) {
  return (store.get('lessons') || {})[id] || null;
}

/** The lesson the student should do next: one in progress, else the first incomplete after the last lesson, else the first incomplete. */
export function nextLesson(units) {
  const all = flatLessons(units);
  const prog = store.get('lessons') || {};
  const inProgress = all.filter((l) => !prog[l.id]?.done && prog[l.id]?.step > 0).sort((a, b) => (prog[b.id].ms || 0) - (prog[a.id].ms || 0))[0];
  if (inProgress) return inProgress;
  const last = store.get('coach.lastLesson');
  const li = all.findIndex((l) => l.id === last);
  if (li >= 0) {
    const after = all.slice(li + 1).find((l) => !prog[l.id]?.done);
    if (after) return after;
  }
  return all.find((l) => !prog[l.id]?.done) || null;
}

export async function getCoach() {
  const bots = await getJSON('/data/bots.json');
  return bots?.coach || { id: 'coach', name: 'Coach Elias', avatar: '/img/coach.svg', bio: '' };
}

export function boardSettings() {
  const s = store.get('settings') || {};
  return { showCoords: s.coords !== false, showLegal: s.legal !== false, autoQueen: !!s.autoQueen };
}

/** Speak with safe timeout when voice is ON, or pause at a comfortable reading pace when muted. */
export function speakBounded(text, extraMs = 0) {
  if (!text) return Promise.resolve();
  return voice.readPause(text, { inline: true, extraMs });
}

export function sanMove(fen, san) {
  try {
    const c = new Chess(fen);
    const m = c.move(san);
    return m ? { move: m, fen: c.fen(), chess: c } : null;
  } catch { return null; }
}

export function moveSound(mv, chessAfter) {
  sound.play(soundForMove(mv, chessAfter.inCheck()));
}

const normSan = (s) => String(s || '').replace(/[+#!?]+$/g, '').trim();
const PIECE_VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
function materialAdv(chess, color) {
  let d = 0;
  for (const row of chess.board()) for (const p of row) if (p) d += (p.color === color ? 1 : -1) * PIECE_VAL[p.type];
  return d;
}
function cpFor(score, color) {
  if (!score) return 0;
  const white = score.mate != null ? (score.mate > 0 ? 1 : -1) * (10000 - Math.abs(score.mate) * 10) : score.cp;
  return color === 'w' ? white : -white;
}
const uciOf = (m) => m.from + m.to + (m.promotion || '');

export const GOAL_LABEL = { mate: 'Checkmate', win: 'Win', draw: 'Hold the draw', promote: 'Promote a pawn' };
function drawReason(c) {
  if (c.isStalemate()) return 'Stalemate';
  if (c.isInsufficientMaterial()) return 'Insufficient material';
  if (c.isThreefoldRepetition()) return 'Threefold repetition';
  return '50-move rule';
}

/**
 * PlaySession — the student plays `fen` (side to move) against Stockfish until `goal` is reached or failed.
 * goal: mate | win (mate, or eval ≥ +5 with decisive material) | draw (draw or survive maxMoves) | promote.
 * engine: {depth} → full-strength search at that depth; otherwise strengthFor(coach.playRating).
 */
export class PlaySession {
  constructor({ board, fen, goal = 'win', maxMoves = 40, engine = null, onStatus, onEnd, onMove }) {
    Object.assign(this, { board, startFen: fen, goal, maxMoves: maxMoves || 40, engineCfg: engine, onStatus, onEnd, onMoveCb: onMove });
    this.epoch = 0;
    this.dead = false;
    this.chess = new Chess(this.startFen);
    this.history = [];
    this.moves = 0;
    this.ended = false;
    this.busy = false;
    this.drawish = 0;
    this.hintLevel = 0;
    this.hintBest = null;
    this.startAdv = materialAdv(this.chess, this.student);
    this.startCp = null;
    this._baseBusy = false;
  }

  get student() { return this.startFen.split(' ')[1] === 'b' ? 'b' : 'w'; }

  start() {
    this.epoch++;
    try { Engine.shared().stop(); } catch { /* idle */ }
    this.chess = new Chess(this.startFen);
    this.history = [];
    this.moves = 0;
    this.ended = false;
    this.busy = false;
    this.drawish = 0;
    this.hintLevel = 0;
    this.hintBest = null;
    const st = this.student;
    this.startAdv = materialAdv(this.chess, st);
    this.startCp = null;
    this.board.setPosition(this.startFen, { animate: false });
    this.board.setOrientation(st === 'w' ? 'white' : 'black');
    this.board.clearAnnotations();
    this.board.onSquareTap = null;
    this.board.onMove = (m) => this._onStudentMove(m);
    this.board.setInteractive(st === 'w' ? 'white' : 'black');
    this._status();
    // Baseline eval for "the win slipped away" detection; cancelled cleanly if the student moves immediately.
    const ep = this.epoch;
    if (this.goal === 'win' || this.goal === 'promote') {
      this._baseBusy = true;
      Engine.shared().analyse(this.startFen, { depth: 8 }).then((r) => {
        if (ep === this.epoch && this.startCp == null) this.startCp = cpFor(r.lines[0]?.score, st);
      }).catch(() => {}).finally(() => {
        if (ep === this.epoch) this._baseBusy = false;
      });
    }
  }

  canUndo() {
    return !this.busy && Array.isArray(this.history) && this.history.length > 0;
  }

  undo() {
    if (!this.canUndo()) return false;
    this.epoch++;
    try { Engine.shared().stop(); } catch { /* idle */ }
    const snap = this.history.pop();
    this.chess = new Chess(snap.fen);
    this.moves = snap.moves;
    this.ended = false;
    this.busy = false;
    this.drawish = 0;
    this.hintLevel = 0;
    this.hintBest = null;
    this.board.clearAnnotations();
    this.board.setPosition(snap.fen, { animate: true, lastMove: snap.lastMove || null });
    this.board.setInteractive(this.student === 'w' ? 'white' : 'black');
    this._status();
    return true;
  }

  _status(extra) {
    this.onStatus?.({ moves: this.moves, maxMoves: this.maxMoves, thinking: this.busy, canUndo: this.canUndo(), text: extra || null });
  }

  _onStudentMove({ from, to, promotion }) {
    if (this.ended || this.busy || this.dead) return false;
    const prevFen = this.chess.fen();
    const prevLast = this.board._lastMove ? [...this.board._lastMove] : null;
    let mv;
    try { mv = this.chess.move({ from, to, promotion }); } catch { mv = null; }
    if (!mv) return false;
    this.history.push({ fen: prevFen, moves: this.moves, lastMove: prevLast });
    this.busy = true;
    this.board.clearAnnotations();
    this.hintLevel = 0;
    this.hintBest = null;
    if (this._baseBusy) {
      this._baseBusy = false;
      try { Engine.shared().stop(); } catch { /* idle */ }
    }
    const ep = this.epoch;
    setTimeout(() => { if (ep === this.epoch && !this.dead) this._afterStudent(mv, ep); }, 20);
    return true;
  }

  async _afterStudent(mv, ep) {
    const c = this.chess;
    const st = this.student;
    moveSound(mv, c);
    this.moves++;
    this.board.setInteractive('none');
    this.onMoveCb?.(mv);
    if (c.isCheckmate()) return this._finish(true, 'Checkmate!');
    if (c.isDraw()) {
      return this.goal === 'draw' ? this._finish(true, `${drawReason(c)} — you held the draw.`) : this._finish(false, `${drawReason(c)} — that's only a draw.`);
    }
    this._status();
    const fen = c.fen();
    const t0 = Date.now();
    let res;
    try {
      const depth = this.engineCfg?.depth || 8;
      res = await Engine.shared().analyse(fen, { depth: Math.max(1, Math.min(18, depth)) });
    } catch {
      if (ep === this.epoch && !this.dead && !this.ended) {
        this.busy = false;
        this.board.setInteractive(st === 'w' ? 'white' : 'black');
        this._status();
      }
      return;
    }
    if (ep !== this.epoch || this.dead) return;
    const sp = cpFor(res.lines[0]?.score, st);
    const myAdv = materialAdv(c, st);

    if (this.goal === 'win' && ((sp >= 500 && myAdv >= Math.max(4, this.startAdv + 3)) || (sp >= 750 && this.moves >= 4))) {
      return this._finish(true, 'Decisive advantage — that position is a clean win.');
    }
    let promoTo = null;
    if (this.goal === 'promote' && mv.promotion) promoTo = mv.to;
    if (this.goal === 'draw' && sp <= -500 && -myAdv >= Math.max(5, -this.startAdv + 3)) {
      return this._finish(false, 'Your opponent has broken through — that position is lost.');
    }
    if ((this.goal === 'win' || this.goal === 'promote') && this.startCp != null && this.startCp >= 150 && Math.abs(sp) <= 30 && res.lines[0]?.score?.mate == null) {
      this.drawish++;
      if (this.drawish >= 2) return this._finish(false, 'The win has slipped away — this is a draw now.');
    } else this.drawish = 0;

    // Opponent move: depth-limited best move, or a human-like move at the coach's playing strength.
    let reply;
    if (this.engineCfg?.depth) {
      reply = res.bestmove;
    } else {
      try {
        const bot = { engine: strengthFor(store.get('coach.playRating') || 800), book: { type: 'none' } };
        reply = (await botMove(fen, bot, { plyCount: 99 })).uci;
      } catch { return; }
      if (ep !== this.epoch || this.dead) return;
    }
    if (!reply || reply === '(none)') return;
    const wait = 450 - (Date.now() - t0);
    if (wait > 0) await sleep(wait);
    if (ep !== this.epoch || this.dead) return;
    const em = c.move({ from: reply.slice(0, 2), to: reply.slice(2, 4), promotion: reply[4] });
    this.board.playMove({ from: em.from, to: em.to, promotion: em.promotion });
    moveSound(em, c);
    if (c.isCheckmate()) return this._finish(false, 'You were checkmated.');
    if (c.isDraw()) {
      return this.goal === 'draw' ? this._finish(true, `${drawReason(c)} — you held the draw.`) : this._finish(false, `${drawReason(c)} — that's only a draw.`);
    }
    if (promoTo) {
      if (em.to === promoTo) return this._finish(false, 'You promoted, but the new piece was captured straight away.');
      return this._finish(true, 'Promoted — and the new piece is safe.');
    }
    if (this.goal === 'promote' && !c.board().some((row) => row.some((p) => p && p.type === 'p' && p.color === st))) {
      return this._finish(false, 'Your last pawn is gone, so there is nothing left to promote.');
    }
    if (this.moves >= this.maxMoves) {
      return this.goal === 'draw'
        ? this._finish(true, `You survived ${this.maxMoves} moves — draw secured.`)
        : this._finish(false, `Out of moves — the goal needed to be reached within ${this.maxMoves} moves.`);
    }
    this.busy = false;
    this.board.setInteractive(st === 'w' ? 'white' : 'black');
    this._status();
  }

  _finish(ok, reason) {
    this.ended = true;
    this.busy = false;
    this.board.setInteractive('none');
    sound.play(ok ? 'correct' : 'wrong');
    this.onEnd?.({ ok, reason, moves: this.moves });
  }

  /** Progressive hint for the student's current move → {text, level, fen, pv} (marks/arrows drawn on the board). */
  async hint() {
    if (this.ended || this.busy) return null;
    const ep = this.epoch;
    const fen = this.chess.fen();
    if (!this.hintBest) {
      let res;
      try { res = await Engine.shared().analyse(fen, { depth: 12 }); } catch { return null; }
      if (ep !== this.epoch || this.dead || this.chess.fen() !== fen) return null;
      this.hintBest = { uci: res.bestmove, pv: res.lines[0]?.pv || [res.bestmove] };
    }
    const list = engineHints(fen, this.hintBest);
    const level = Math.min(this.hintLevel, list.length - 1);
    const step = list[level];
    this.hintLevel = Math.min(this.hintLevel + 1, list.length - 1);
    this.board.setMarks(step.marks || []);
    this.board.setArrows(step.arrows || []);
    if (step.marks?.[0]) this.board.pulse(step.marks[0].square);
    return { ...step, level, fen, pv: this.hintBest.pv || [] };
  }

  /** Fetch the engine's best continuation from the current (or starting) position for visual playback. */
  async bestLine(useStart = false) {
    const fen = useStart ? this.startFen : this.chess.fen();
    if (!useStart && this.hintBest?.pv?.length) return { fen, pv: this.hintBest.pv };
    try {
      const res = await Engine.shared().analyse(fen, { depth: 11 });
      const pv = res.lines[0]?.pv || (res.bestmove ? [res.bestmove] : []);
      return pv.length ? { fen, pv } : null;
    } catch {
      return null;
    }
  }

  giveUp() {
    if (this.ended) return;
    this.epoch++;
    Engine.shared().stop();
    this._finish(false, 'You gave up on this one.');
  }

  destroy() {
    this.dead = true;
    this.epoch++;
    try { Engine.shared().stop(); } catch { /* engine never started */ }
    if (this.board) { this.board.onMove = null; }
  }
}

// ------------------------------------------------------------------ lesson player ---

const toArrows = (a) => (a || []).map(([from, to, color]) => ({ from, to, color: color || 'g' }));
const toMarks = (m) => (m || []).map(([square, color]) => ({ square, color: color || 'y' }));
const sideOf = (fen) => (fen.split(' ')[1] === 'b' ? 'black' : 'white');
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/** Board FEN at the start of each step and after it (steps without fen inherit the previous end position). */
function stepFens(steps) {
  const starts = [];
  let cur = START;
  for (const s of steps) {
    const start = s.fen || cur;
    starts.push(start);
    let end = start;
    if (s.t === 'demo' || s.t === 'find') {
      const seq = s.t === 'demo' ? s.moves : s.line;
      let f = start;
      for (const san of seq || []) { const r = sanMove(f, san); if (!r) break; f = r.fen; }
      end = f;
    }
    cur = end;
  }
  return starts;
}

function starsFor(stats) {
  const slips = stats.mistakes + stats.hints;
  if (slips === 0 && !stats.showMe) return 3;
  if (slips <= 3 && stats.showMe === 0) return 2;
  return 1;
}

export function starRow(n, size = 28) {
  return h('div', { class: 'stars' }, [0, 1, 2].map((i) => h('span', { class: `star${i < n ? ' on' : ''}` }, icon('star', size))));
}

async function renderLesson(root, { id }, query = {}) {
  const [lesson, units, coach] = await Promise.all([getJSON(`/data/lessons/${id}.json`), loadIndex(), getCoach()]);
  if (!lesson || !Array.isArray(lesson.steps) || !lesson.steps.length) {
    root.append(h('div', { class: 'screen' },
      h('header', { class: 'screen-header' },
        h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => back('/coach') }, icon('back')),
        h('div', { class: 'screen-header-title' }, 'Lesson')),
      h('div', { class: 'screen-body empty-state' }, h('h2', 'Lesson not found'),
        h('p', { class: 'muted' }, 'This lesson is not available yet.'),
        h('button', { class: 'btn btn-primary', onclick: () => navigate('/coach') }, 'Back to Coach'))));
    return;
  }
  const steps = lesson.steps;
  const starts = stepFens(steps);
  const unitPath = lesson.unit ? `/coach/unit/${lesson.unit}` : '/coach';
  const all = flatLessons(units);
  const nextMeta = (() => { const i = all.findIndex((l) => l.id === id); return i >= 0 ? all[i + 1] || null : null; })();

  // ---- DOM
  const titleEl = h('div', { class: 'screen-header-title' }, lesson.title);
  const planBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Plan moves', title: 'Plan mode' }, icon('compass', 20));
  const speakerBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Replay voice', onclick: () => replayVoice() }, icon('volume'));
  const restartBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Restart lesson', onclick: () => restartLesson() }, icon('refresh'));
  const header = h('header', { class: 'screen-header' },
    h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => back(unitPath) }, icon('back')),
    titleEl, h('div', { class: 'screen-header-right' }, planBtn, speakerBtn, restartBtn));
  const progFill = h('div', { class: 'lesson-progress-fill' });
  const progText = h('div', { class: 'lesson-progress-text' });
  const progress = h('div', { class: 'lesson-progress' }, h('div', { class: 'lesson-progress-bar' }, progFill), progText);
  const boardEl = h('div', { class: 'lesson-board' });
  const bubbleText = h('div', { class: 'lesson-bubble-text' });
  let spokenText = '';
  const coachAv = avatar(coach.avatar, 44);
  const voicePill = coachVoicePill({ voice, store, getText: () => spokenText, label: coach.name || 'Coach Elias' });
  const unsubVoice = voice.subscribe((st) => coachAv.classList.toggle('speaking', st.speaking && st.text === spokenText));
  const bubble = h('div', { class: 'lesson-bubble' }, voicePill.el, bubbleText);
  const coachRow = h('div', { class: 'lesson-coach', dataset: { coachInline: '1' } }, coachAv, bubble);
  const extra = h('div', { class: 'lesson-extra' });
  const actions = h('div', { class: 'lesson-actions' });
  const panel = h('div', { class: 'lesson-panel' }, coachRow, extra, actions);
  const screen = h('div', { class: 'screen lesson-screen' });
  const board = new Board(boardEl, { fen: starts[0], interactive: 'none', ...boardSettings() });
  const plan = createPlanMode({
    board,
    screenEl: screen,
    onChange: (on) => { planBtn.classList.toggle('plan-active', on); },
    getState: () => {
      if (finished) return null;
      const canPlay = !!(board.onMove && board._interactive && board._interactive !== 'none');
      const commitColor = board._interactive === 'white' ? 'w' : board._interactive === 'black' ? 'b' : null;
      const savedOnMove = board.onMove;
      return {
        fen: board.fen,
        lastMove: board._lastMove ? [...board._lastMove] : null,
        interactive: board._interactive,
        onMove: savedOnMove,
        canCommit: canPlay,
        commitColor,
        onCommit: (mv) => {
          if (savedOnMove) {
            const played = board.playMove({ from: mv.from, to: mv.to, promotion: mv.promotion }, { animate: true });
            if (played) savedOnMove(mv);
          }
        },
      };
    },
  });
  planBtn.onclick = () => plan.toggle();
  const stage = h('div', { class: 'lesson-stage' }, progress, plan.barEl, h('div', { class: 'lesson-board-wrap' }, boardEl), panel);
  screen.append(header, stage);
  root.append(screen);

  // ---- state
  const saved = lessonProgress(id);
  const stats = { mistakes: 0, hints: 0, showMe: 0, t0: Date.now() };
  let idx = 0;
  let token = 0;
  let play = null;
  let finished = false;
  const timers = new Set();
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };

  function say(text, { speak = true, kind = '' } = {}) {
    spokenText = text || '';
    bubbleText.replaceChildren(formatCoachText(spokenText));
    bubble.className = `lesson-bubble${kind ? ' ' + kind : ''}`;
    if (speak && spokenText) voice.speak(spokenText, { inline: true });
  }
  function replayVoice() { if (spokenText) voice.speak(spokenText, { inline: true }); }
  function setActions(...btns) { actions.replaceChildren(...btns.flat().filter(Boolean)); }
  const btn = (label, onclick, kind = 'secondary', extraCls = '') => h('button', { class: `btn btn-${kind} ${extraCls}`, onclick }, label);
  const nextBtn = (label = 'Next') => btn([label, icon('chevron', 18)], () => goStep(idx + 1), 'primary', 'lesson-next');

  function saveStep(i) {
    store.update(`lessons.${id}`, (old) => ({ ...(old || {}), done: !!old?.done, ms: Date.now(), step: i, best: old?.best || 0 }));
  }

  function updateProgress() {
    progFill.style.width = `${Math.round((idx / steps.length) * 100)}%`;
    progText.textContent = `${Math.min(idx + 1, steps.length)} / ${steps.length}`;
  }

  function orientFor(step, fen) {
    if (step.orient) return step.orient;
    if (step.t === 'find' || step.t === 'play') return sideOf(fen);
    return board.orientation;
  }

  function teardownStep() {
    token++;
    if (plan.active) plan.exit({ restoreBoard: false });
    for (const t of timers) clearTimeout(t);
    timers.clear();
    if (play) { play.destroy(); play = null; }
    try { Engine.shared().stop(); } catch { /* not started */ }
    board.onMove = null;
    board.onSquareTap = null;
    board.setInteractive('none');
    board.clearAnnotations();
    extra.replaceChildren();
    voice.stop();
  }

  function goStep(i) {
    teardownStep();
    if (i >= steps.length) return complete();
    idx = i;
    saveStep(i);
    updateProgress();
    const step = steps[i];
    const fen = starts[i];
    const prevFen = board.fen;
    board.setOrientation(orientFor(step, fen));
    if (prevFen !== fen) board.setPosition(fen, { animate: i > 0 });
    if (step.arrows) board.setArrows(toArrows(step.arrows));
    if (step.marks) board.setMarks(toMarks(step.marks));
    const run = RUNNERS[step.t] || RUNNERS.say;
    run(step, fen, token);
  }

  // ---- step runners
  const RUNNERS = {
    say(step) {
      say(step.say || step.text || '');
      setActions(nextBtn(idx === steps.length - 1 ? 'Finish' : 'Next'));
    },

    demo(step, fen, tk) {
      const fens = [fen];
      const lastMoves = [null];
      const sans = [];
      for (const san of step.moves || []) {
        const r = sanMove(fens.at(-1), san);
        if (!r) break;
        fens.push(r.fen); lastMoves.push([r.move.from, r.move.to]); sans.push(r.move);
      }
      const notes = step.notes || [];
      let pos = 0;
      let autoSeq = 0;
      let playing = false;
      const whiteFirst = fen.split(' ')[1] !== 'b';
      const moveStrip = h('div', { class: 'lesson-demo-moves' });
      const counter = h('span', { class: 'lesson-demo-count' });
      const renderStrip = () => {
        moveStrip.replaceChildren(...sans.map((m, k) => {
          const isWhite = (k % 2 === 0) === whiteFirst;
          const num = isWhite ? `${moveNo(fen, k)}. ` : k === 0 ? `${moveNo(fen, k)}… ` : '';
          return h('span', { class: `lesson-demo-san${k + 1 === pos ? ' current' : ''}`, onclick: () => { stopAuto(); voice.stop(); show(k + 1, true); if (pos >= sans.length) demoDone(); } }, num + m.san);
        }));
        counter.textContent = `${pos} / ${sans.length}`;
        const cur = moveStrip.querySelector('.current');
        if (cur) moveStrip.scrollLeft = cur.offsetLeft - moveStrip.clientWidth / 2 + cur.clientWidth / 2;
      };
      const show = (p, speakNote) => {
        const forward = p === pos + 1;
        pos = p;
        if (forward && sans[p - 1]) {
          board.playMove({ from: sans[p - 1].from, to: sans[p - 1].to, promotion: sans[p - 1].promotion });
          moveSound(sans[p - 1], new Chess(fens[p]));
        } else {
          board.setPosition(fens[p], { animate: true, lastMove: lastMoves[p] });
        }
        board.setArrows(p === 0 ? toArrows(step.arrows) : []);
        const note = p > 0 ? notes[p - 1] : null;
        if (note) say(note, { speak: speakNote });
        else if (p === 0) say(step.say || '', { speak: false });
        for (let k = p; k < Math.min(notes.length, p + 3); k++) {
          if (notes[k]) voice.prefetch(notes[k]);
        }
        renderStrip();
        prevB.disabled = p === 0;
        nextB.disabled = p >= sans.length;
        return note;
      };
      const stopAuto = () => { autoSeq++; playing = false; playB.replaceChildren(icon('play', 20)); };
      const alive = (my) => my === autoSeq && tk === token;
      const autoplay = async (fromStart) => {
        const my = ++autoSeq;
        playing = true;
        playB.replaceChildren(icon('pause', 20));
        if (fromStart) {
          show(0, false);
          for (let k = 0; k < Math.min(notes.length, 3); k++) if (notes[k]) voice.prefetch(notes[k]);
          say(step.say || '', { speak: false });
          await speakBounded(step.say, 250);
        }
        else if (pos >= sans.length) { show(0, false); await sleep(600); }
        while (alive(my) && pos < sans.length) {
          await sleep(550);
          if (!alive(my)) return;
          const note = show(pos + 1, false);
          await Promise.all([sleep(note ? 850 : 1050), note ? speakBounded(note) : null]);
        }
        if (alive(my)) { stopAuto(); demoDone(); }
      };
      const prevB = h('button', { class: 'btn btn-secondary lesson-icon-btn', 'aria-label': 'Previous move', onclick: () => { stopAuto(); voice.stop(); if (pos > 0) show(pos - 1, false); } }, icon('prev', 20));
      const nextB = h('button', { class: 'btn btn-secondary lesson-icon-btn', 'aria-label': 'Next move', onclick: () => { stopAuto(); if (pos < sans.length) show(pos + 1, true); if (pos >= sans.length) demoDone(); } }, icon('next', 20));
      const playB = h('button', { class: 'btn btn-secondary lesson-icon-btn', 'aria-label': 'Play or pause', onclick: () => { if (playing) { stopAuto(); voice.stop(); } else autoplay(false); } }, icon('pause', 20));
      const replayB = h('button', { class: 'btn btn-secondary lesson-icon-btn', 'aria-label': 'Replay demo', onclick: () => { voice.stop(); autoplay(true); } }, icon('refresh', 20));
      let doneShown = false;
      const next = nextBtn(idx === steps.length - 1 ? 'Finish' : 'Next');
      next.classList.add('pending');
      function demoDone() { if (doneShown) return; doneShown = true; next.classList.remove('pending'); }
      extra.append(h('div', { class: 'lesson-demo-bar' }, moveStrip, counter));
      setActions(h('div', { class: 'lesson-demo-ctrls' }, replayB, prevB, playB, nextB), next);
      renderStrip();
      prevB.disabled = true;
      say(step.say || '', { speak: false });
      autoplay(true);
    },

    find(step, fen, tk) {
      const line = step.line || [];
      const accept = step.accept || {};
      let li = 0;            // index into line of the student's next move
      let fails = 0;
      let hintLevel = 0;
      let curFen = fen;
      let lastMove = null;
      const student = sideOf(fen);
      const hintB = btn([icon('lightbulb', 18), 'Hint'], () => giveHint());
      const showB = btn('Show me', () => showMe(), 'secondary');
      showB.hidden = true;
      setActions(hintB, showB);
      say(step.say || 'Find the best move.');
      board.setInteractive(student);
      board.onMove = ({ from, to, promotion }) => {
        if (tk !== token) return false;
        const c = new Chess(curFen);
        let mv;
        try { mv = c.move({ from, to, promotion }); } catch { mv = null; }
        if (!mv) return false;
        const ok = [line[li], ...(accept[String(li)] || [])].map(normSan).includes(normSan(mv.san)) || c.isCheckmate();
        later(() => (ok ? right(mv, c) : wrong(mv, c)), 30);
        board.setInteractive('none');
        return true;
      };
      const expected = () => sanMove(curFen, line[li])?.move || null;
      function giveHint() {
        const m = expected();
        if (!m) return;
        stats.hints++;
        hintLevel++;
        if (hintLevel === 1) {
          say(step.hint || `Look for a strong ${pieceWord(m.piece)} move.`);
        } else if (hintLevel === 2) {
          board.setMarks([{ square: m.from, color: 'y' }]);
          board.pulse(m.from);
          say(`Use your ${pieceWord(m.piece)} on ${m.from}.`);
        } else {
          board.setMarks([{ square: m.from, color: 'y' }]);
          board.setArrows([{ from: m.from, to: m.to, color: 'g' }]);
          say(`Play ${m.san}.`);
          hintB.disabled = true;
        }
      }
      function right(mv, c) {
        if (tk !== token) return;
        moveSound(mv, c);
        sound.play('correct');
        board.clearAnnotations();
        board.setBadge(mv.to, 'best');
        curFen = c.fen();
        lastMove = [mv.from, mv.to];
        const altPlayed = normSan(mv.san) !== normSan(line[li]);
        if (c.isCheckmate() || li + 1 >= line.length) return solved();
        const reply = sanMove(curFen, line[li + 1]);
        if (altPlayed) {
          // The script was written for the main move: continue only if its reply and the next
          // expected student move (or an accepted alternative) are still legal here.
          const next = reply && li + 2 < line.length
            ? [line[li + 2], ...(accept[String(li + 2)] || [])].some((s) => sanMove(reply.fen, s))
            : !!reply;
          if (!next) return solved();
        }
        later(() => {
          if (tk !== token) return;
          board.setBadge(null);
          board.playMove({ from: reply.move.from, to: reply.move.to, promotion: reply.move.promotion });
          moveSound(reply.move, reply.chess);
          curFen = reply.fen;
          lastMove = [reply.move.from, reply.move.to];
          li += 2;
          if (li >= line.length) return solved();
          hintLevel = 0; hintB.disabled = false;
          say('Good. Now keep going — what is the follow-up?');
          board.setInteractive(student);
        }, 750);
      }
      function wrong(mv, c) {
        if (tk !== token) return;
        moveSound(mv, c);
        sound.play('wrong');
        board.setBadge(mv.to, 'miss');
        fails++;
        stats.mistakes++;
        say(step.no || 'Not quite. Have another look.', { kind: 'bad' });
        later(() => {
          if (tk !== token) return;
          board.setBadge(null);
          board.setPosition(curFen, { animate: true, lastMove });
          board.setInteractive(student);
          if (fails >= 2) showB.hidden = false;
        }, 950);
      }
      async function showMe() {
        stats.showMe++;
        board.setInteractive('none');
        hintB.disabled = true; showB.disabled = true;
        board.setPosition(curFen, { animate: false, lastMove });
        while (li < line.length && tk === token) {
          const r = sanMove(curFen, line[li]);
          if (!r) break;
          board.setArrows([{ from: r.move.from, to: r.move.to, color: li % 2 === 0 ? 'g' : 'o' }]);
          await sleep(700);
          if (tk !== token) return;
          board.playMove({ from: r.move.from, to: r.move.to, promotion: r.move.promotion });
          moveSound(r.move, r.chess);
          curFen = r.fen;
          lastMove = [r.move.from, r.move.to];
          li++;
          await sleep(650);
        }
        if (tk === token) solved(true);
      }
      function solved(shown = false) {
        board.setInteractive('none');
        board.setArrows([]);
        say(step.ok || (shown ? 'That is the idea — remember it for next time.' : 'Excellent — that is exactly right.'), { kind: shown ? '' : 'good' });
        setActions(nextBtn(idx === steps.length - 1 ? 'Finish' : 'Continue'));
      }
    },

    quiz(step) {
      say(step.q || step.say || '');
      let answered = false;
      const list = h('div', { class: 'lesson-choices' });
      (step.choices || []).forEach((choice, k) => {
        const b = h('button', { class: 'lesson-choice', onclick: () => {
          if (answered) return;
          answered = true;
          const ok = k === step.answer;
          b.classList.add(ok ? 'right' : 'wrong');
          list.children[step.answer]?.classList.add('right');
          for (const el of list.children) el.disabled = true;
          sound.play(ok ? 'correct' : 'wrong');
          if (!ok) stats.mistakes++;
          say(`${ok ? 'Correct! ' : 'Not quite. '}${step.explain || ''}`.trim(), { kind: ok ? 'good' : 'bad' });
          setActions(nextBtn(idx === steps.length - 1 ? 'Finish' : 'Next'));
        } }, h('span', { class: 'lesson-choice-key' }, 'ABCDEFG'[k]), h('span', choice));
        list.append(b);
      });
      extra.append(list);
      setActions();
    },

    squares(step, fen, tk) {
      const answer = new Set(step.answer || []);
      const found = new Set();
      let wrongSq = null;
      const count = h('div', { class: 'lesson-count' });
      const render = () => {
        board.setMarks([...[...found].map((square) => ({ square, color: 'g' })), ...(wrongSq ? [{ square: wrongSq, color: 'r' }] : [])]);
        count.textContent = `${found.size} / ${answer.size} found`;
      };
      say(step.say || 'Tap the squares.');
      extra.append(count);
      const hintB = btn([icon('lightbulb', 18), 'Hint'], () => {
        const left = [...answer].filter((s) => !found.has(s));
        if (!left.length) return;
        stats.hints++;
        board.pulse(left[0]);
        board.setMarks([...[...found].map((square) => ({ square, color: 'g' })), { square: left[0], color: 'y' }]);
        later(render, 1200);
      });
      setActions(hintB);
      render();
      board.onSquareTap = (sq) => {
        if (tk !== token || found.size === answer.size) return;
        if (answer.has(sq)) {
          if (found.has(sq)) return;
          found.add(sq);
          sound.play(found.size === answer.size ? 'correct' : 'move');
          render();
          if (found.size === answer.size) {
            say(step.ok || (answer.size > 1 ? 'That is all of them — well done!' : 'Exactly right!'), { kind: 'good' });
            setActions(nextBtn(idx === steps.length - 1 ? 'Finish' : 'Next'));
          }
        } else if (!found.has(sq)) {
          stats.mistakes++;
          sound.play('wrong');
          wrongSq = sq;
          render();
          later(() => { if (wrongSq === sq) { wrongSq = null; render(); } }, 650);
        }
      };
    },

    play(step, fen, tk) {
      const goal = step.goal || 'win';
      const info = h('div', { class: 'lesson-play-info' });
      extra.append(info);
      const intro = step.say || `${GOAL_LABEL[goal] || 'Play it out'}.`;
      const playing = () => setActions(
        btn([icon('lightbulb', 18), 'Hint'], async () => { const hnt = await play?.hint(); if (hnt) { stats.hints++; say(hnt.text); } }),
        btn([icon('refresh', 18), 'Restart'], () => { stats.mistakes++; begin(); }),
        btn([icon('flag', 18), 'Give up'], () => play?.giveUp(), 'ghost'),
      );
      const begin = () => {
        if (play) play.destroy();
        say(intro);
        playing();
        play = new PlaySession({
          board, fen, goal, maxMoves: step.maxMoves, engine: step.engine,
          onStatus: ({ moves, maxMoves, thinking }) => {
            if (tk !== token) return;
            info.replaceChildren(
              h('span', { class: 'pill lesson-goal' }, GOAL_LABEL[goal] || goal),
              h('span', { class: 'muted' }, `Move ${Math.min(moves + 1, maxMoves)} of ${maxMoves}`),
              ...(thinking ? [h('span', { class: 'lesson-thinking' }, 'Thinking…')] : []));
          },
          onEnd: ({ ok, reason }) => {
            if (tk !== token) return;
            if (ok) {
              say(`${reason} ${step.ok || 'Goal achieved — great technique.'}`, { kind: 'good' });
              setActions(nextBtn(idx === steps.length - 1 ? 'Finish' : 'Continue'));
            } else {
              stats.mistakes++;
              say(`${reason} ${step.no || 'Let us try that again.'}`, { kind: 'bad' });
              setActions(btn([icon('refresh', 18), 'Try again'], () => begin(), 'primary'),
                btn('Skip', () => { stats.showMe++; goStep(idx + 1); }, 'ghost'));
            }
          },
        });
        play.start();
      };
      begin();
    },
  };

  // ---- completion
  function complete() {
    finished = true;
    teardownStep();
    const stars = starsFor(stats);
    const prev = lessonProgress(id);
    store.set(`lessons.${id}`, { done: true, ms: Date.now(), step: 0, best: Math.max(stars, prev?.best || 0) });
    store.set('coach.lastLesson', id);
    sound.play('end');
    const secs = Math.round((Date.now() - stats.t0) / 1000);
    const praise = stars === 3 ? `Flawless! Three stars on ${lesson.title}.` : stars === 2 ? `Well done — ${lesson.title} complete. A couple of slips, but you have the idea.` : `${lesson.title} complete. It is worth a second pass to make it stick.`;
    const practice = lesson.practice && Array.isArray(lesson.practice.themes) && lesson.practice.themes.length ? lesson.practice : null;
    const practicePath = practice ? buildPath('/puzzles/practice', { themes: practice.themes.join(','), count: practice.count || 10, offset: practice.ratingOffset || 0, title: lesson.title }) : null;
    const view = h('div', { class: 'lesson-complete' },
      h('div', { class: 'lesson-complete-kicker' }, 'Lesson complete'),
      starRow(stars, 40),
      h('h2', { class: 'lesson-complete-title' }, lesson.title),
      h('div', { class: 'lesson-coach' }, avatar(coach.avatar, 44), h('div', { class: 'lesson-bubble good' }, h('div', { class: 'lesson-bubble-text' }, praise))),
      h('div', { class: 'lesson-complete-stats' },
        stat(`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`, 'Time'),
        stat(String(stats.mistakes), 'Mistakes'),
        stat(String(stats.hints + stats.showMe), 'Hints used')),
      (lesson.objectives?.length || lesson.summary) ? h('div', { class: 'card lesson-recap' },
        h('div', { class: 'section-title' }, 'What you learned'),
        lesson.summary ? h('p', { class: 'lesson-recap-summary' }, lesson.summary) : null,
        h('ul', { class: 'lesson-recap-list' }, (lesson.objectives || []).map((o) => h('li', icon('check', 16), h('span', o))))) : null,
      h('div', { class: 'lesson-complete-actions' },
        nextMeta ? h('button', { class: 'btn btn-primary btn-block', onclick: () => navigate(`/lesson/${nextMeta.id}`) }, `Next lesson: ${nextMeta.title}`) : null,
        practicePath ? h('button', { class: 'btn btn-secondary btn-block', onclick: () => navigate(practicePath) }, icon('puzzle', 18), `Practice puzzles (${practice.count || 10})`) : null,
        h('button', { class: 'btn btn-secondary btn-block', onclick: () => { stats.mistakes = stats.hints = stats.showMe = 0; stats.t0 = Date.now(); restore(); goStep(0); } }, icon('refresh', 18), 'Replay lesson'),
        h('button', { class: 'btn btn-ghost btn-block', onclick: () => navigate(unitPath) }, 'Back to course')));
    stage.hidden = true;
    restartBtn.hidden = true;
    screen.append(view);
    spokenText = praise + (nextMeta ? ` Next up: ${nextMeta.title}.` : '');
    voice.speak(spokenText, { inline: true });
  }
  const stat = (v, l) => h('div', { class: 'lesson-stat' }, h('div', { class: 'v' }, v), h('div', { class: 'l' }, l));
  function restore() {
    finished = false;
    screen.querySelector('.lesson-complete')?.remove();
    stage.hidden = false;
    restartBtn.hidden = false;
  }

  async function restartLesson() {
    if (finished) { restore(); }
    else if (idx > 0 && !(await confirmDialog('Restart this lesson from the beginning?', { ok: 'Restart' }))) return;
    stats.mistakes = stats.hints = stats.showMe = 0;
    stats.t0 = Date.now();
    goStep(0);
  }

  // ---- start (resume at the saved step)
  let startAt = 0;
  const qStep = Number(query.step);
  if (Number.isInteger(qStep) && qStep >= 0 && qStep < steps.length) startAt = qStep;
  else if (saved && !saved.done && saved.step > 0 && saved.step < steps.length) {
    startAt = saved.step;
    toast(`Resuming at step ${startAt + 1} of ${steps.length}`);
  }
  if (startAt > 0) board.setPosition(starts[startAt], { animate: false });
  goStep(startAt);

  return () => {
    plan.destroy();
    voicePill.destroy();
    unsubVoice();
    teardownStep();
    board.destroy();
  };
}

function pieceWord(t) { return { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' }[t] || 'piece'; }
function moveNo(fen, k) {
  const base = Number(fen.split(' ')[5]) || 1;
  const blackFirst = fen.split(' ')[1] === 'b';
  return base + Math.floor((k + (blackFirst ? 1 : 0)) / 2);
}

export const routes = [
  { path: '/lesson/:id', tab: 'coach', title: 'Lesson', hideTabbar: true, render: renderLesson },
];
