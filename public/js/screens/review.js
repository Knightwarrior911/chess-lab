// Game Review (/review?game=<id>&narrate=1): chess.com-style summary + move-by-move step-through.
import { Chess } from '/js/vendor/chess.js';
import { Board, START_FEN } from '/js/board.js';
import { h, icon, avatar, toast, CLASSIFICATIONS, formatCoachText, coachVoicePill, openCoachTranscript } from '/js/ui.js';
import { formatScore } from '/js/engine.js';
import { reviewGame, winPct, KINDS } from '/js/analysis.js';
import { flipPerspective, HABITS } from '/js/explain.js';
import { store } from '/js/store.js';
import { voice } from '/js/voice.js';
import { sound, soundForMove } from '/js/sound.js';
import { navigate, back, buildPath } from '/js/router.js';
import { getJSON, gameOutcome } from '/js/screens/home.js';
import {
  evalBar, boardSettings, engineQueue, evaluateWith, plyOfFen, setKids, splitUci, colorCode, budget,
} from '/js/screens/game.js';
import { renderMoveList } from '/js/controls.js';
import { recordMistakesFromReview } from '/js/screens/weaknesses.js';
import { createPlanMode } from '/js/plan.js';
import { svg } from '/js/ui.js';

const memo = new Map(); // gameId -> full Review (session cache)
const BAD = new Set(['inaccuracy', 'mistake', 'miss', 'blunder']);
const RETRYABLE = new Set(['mistake', 'miss', 'blunder']);
const GOOD_ENOUGH = new Set(['brilliant', 'great', 'best', 'excellent', 'good', 'book']);
const PIECE_WORD = { N: 'knight', B: 'bishop', R: 'rook', Q: 'queen', K: 'king' };

// ------------------------------------------------------------------ helpers

function moveLabel(startFen, ply) {
  const startBlack = startFen.split(' ')[1] === 'b';
  const full = Number(startFen.split(' ')[5]) || 1;
  const idx = ply - 1 + (startBlack ? 1 : 0);
  const num = full + Math.floor(idx / 2);
  return { num, text: `${num}${idx % 2 === 0 ? '.' : '...'}` };
}

function pieceOf(san) {
  if (san.startsWith('O-O')) return 'castling';
  return PIECE_WORD[san[0]] || 'pawn';
}

function glyph(kind, size = 22) {
  const k = CLASSIFICATIONS[kind];
  return h('span', { class: 'rv-glyph', style: { background: k?.color, width: `${size}px`, height: `${size}px` } }, k?.glyph || '');
}

function moverAcc(m) {
  const diff = Math.max(0, winPct(m.evalBefore, m.color) - winPct(m.evalAfter, m.color));
  return Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * diff) - 3.1669));
}

function nonPawnMaterial(fen) {
  let n = 0;
  for (const ch of fen.split(' ')[0]) {
    const t = ch.toLowerCase();
    if (t === 'n' || t === 'b') n += 3;
    else if (t === 'r') n += 5;
    else if (t === 'q') n += 9;
  }
  return n;
}

/** Natural-language coach summary of the game for the player. */
export function summarize(rv, game, oppName) {
  const me = colorCode(game.color);
  const start = game.startFen || START_FEN;
  const mine = rv.moves.filter((m) => m.color === me);
  if (!mine.length) return "That one ended before we even warmed up — play a few more moves next time and I'll have plenty to dig into!";
  const outcome = gameOutcome(game);
  const acc = rv.accuracy[game.color];
  const rating = rv.rating[game.color];
  const phaseOf = (m) => (plyOfFen(m.fenBefore) < 20 ? 'opening' : nonPawnMaterial(m.fenBefore) <= 26 ? 'endgame' : 'middlegame');
  const phases = { opening: [], middlegame: [], endgame: [] };
  for (const m of mine) phases[phaseOf(m)].push(moverAcc(m));
  const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  const pOpen = avg(phases.opening);
  const pMid = avg(phases.middlegame);
  const pEnd = avg(phases.endgame);
  const word = (v) => (v >= 90 ? 'super cleanly' : v >= 80 ? 'really well' : v >= 65 ? 'solidly' : 'a bit shakily');
  const worst = mine.filter((m) => BAD.has(m.kind) && m.kind !== 'inaccuracy').sort((a, b) => b.wpLoss - a.wpLoss)[0];
  const best = mine.filter((m) => m.kind === 'brilliant' || m.kind === 'great').sort((a, b) => (a.kind === 'brilliant' ? -1 : 1))[0];
  const oppBlunders = rv.moves.filter((m) => m.color !== me && (m.kind === 'blunder' || m.kind === 'mistake'));
  const parts = [];
  const opening = rv.opening?.name ? `the ${rv.opening.name}` : 'the opening';
  if (pOpen != null) {
    const books = mine.filter((m) => m.kind === 'book').length;
    parts.push(books >= 3 || pOpen >= 80
      ? `You came out of ${opening} ${word(Math.max(pOpen, 80))}`
      : `${opening[0].toUpperCase() + opening.slice(1)} got ${pOpen >= 65 ? 'a little bumpy' : 'pretty rocky'} early on`);
  }
  if (worst) {
    const lbl = moveLabel(start, worst.ply);
    const turned = outcome === 'loss' ? 'flipped the game around' : outcome === 'draw' ? 'let the win slip away' : `handed ${oppName} a way back in`;
    const piece = pieceOf(worst.san);
    const what = piece === 'castling' ? `castling (${worst.san})` : `${worst.san}`;
    parts.push(`${parts.length ? 'though ' : ''}${what} on move ${lbl.num} ${worst.kind === 'miss' ? `missed a golden shot to punish ${oppName}` : turned}${worst.best?.san ? ` — ${worst.best.san} was the move to find` : ''}.`);
  } else if (parts.length) {
    parts[parts.length - 1] += pMid != null && pMid >= 80 ? ' and kept a really calm hand right through the middlegame.' : '.';
  }
  const text = [parts.join(', ').replace(/\.,/g, ',')];
  if (best) text.push(`Huge highlight on move ${moveLabel(start, best.ply).num} — your ${CLASSIFICATIONS[best.kind].label.toLowerCase()} ${best.san} was awesome!`);
  if (outcome === 'win' && oppBlunders.length) text.push(`Nice job making ${oppName} pay for ${oppBlunders.length === 1 ? 'their big slip' : `those ${oppBlunders.length} mistakes`}.`);
  if (pEnd != null && phases.endgame.length >= 3) text.push(`In the endgame you handled things ${word(pEnd)}.`);
  // The one habit that would have saved the most in this game.
  const cost = new Map();
  for (const m of mine) if (BAD.has(m.kind) && m.explanation?.cause) cost.set(m.explanation.cause, (cost.get(m.explanation.cause) || 0) + (m.wpLoss || 0));
  const habit = HABITS[[...cost].sort((a, b) => b[1] - a[1])[0]?.[0]];
  if (habit) text.push(`The one habit to take from this game: ${habit.tip}`);
  text.push(`All told, ${acc.toFixed(1)}% accuracy — playing around a ${rating} level!`);
  if (game.reason === 'timeout' && outcome === 'loss') text.push("Keep an eye on that clock next time — you had good chess in you before time ran out.");
  return text.filter(Boolean).join(' ').replace(/\s+/g, ' ').replace(/\.\./g, '.');
}

/** Eval graph (White win% per ply) with classification dots & touch scrubbing; returns {el, setCursor(ply)}. */
function evalGraph(graph, moves, { height = 110, onPick, dots = true, scrub = false } = {}) {
  const W = 340;
  const H = height;
  const n = Math.max(1, graph.length - 1);
  const X = (i) => (i / n) * W;
  const Y = (wp) => (1 - Math.max(2, Math.min(98, wp)) / 100) * H;
  const el = svg('svg', { class: `rv-graph${scrub ? ' scrub' : ''}`, viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', style: { height: `${height}px` } });
  const pts = graph.map((wp, i) => `${X(i).toFixed(1)},${Y(wp).toFixed(1)}`);
  el.append(svg('path', { class: 'w-area', d: `M0,${H} L${pts.join(' L')} L${W},${H} Z` }));
  el.append(svg('line', { class: 'mid', x1: 0, x2: W, y1: H / 2, y2: H / 2 }));
  if (dots) {
    moves.forEach((m, i) => {
      if (!['blunder', 'mistake', 'miss', 'brilliant', 'great'].includes(m.kind)) return;
      el.append(svg('circle', { cx: X(i + 1), cy: Y(graph[i + 1]), r: 3.2, fill: CLASSIFICATIONS[m.kind].color, stroke: 'var(--bg)', 'stroke-width': 1 }));
    });
  }
  const cursor = svg('line', { class: 'cursor', x1: 0, x2: 0, y1: 0, y2: H, visibility: 'hidden' });
  el.append(cursor);
  if (onPick) {
    const pickAt = (clientX, rect) => {
      const ply = Math.round(((clientX - rect.left) / Math.max(1, rect.width)) * n);
      return Math.max(0, Math.min(n, ply));
    };
    if (scrub) {
      let dragging = false;
      let lastPly = -1;
      let rect = null;
      el.addEventListener('pointerdown', (e) => {
        dragging = true;
        rect = el.getBoundingClientRect();
        el.setPointerCapture?.(e.pointerId);
        lastPly = pickAt(e.clientX, rect);
        onPick(lastPly);
      });
      el.addEventListener('pointermove', (e) => {
        if (!dragging || !rect) return;
        const p = pickAt(e.clientX, rect);
        if (p !== lastPly) { lastPly = p; onPick(p); }
      });
      const end = () => { dragging = false; rect = null; lastPly = -1; };
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
    } else {
      el.addEventListener('click', (e) => {
        const r = el.getBoundingClientRect();
        onPick(pickAt(e.clientX, r));
      });
    }
  }
  return {
    el,
    setCursor(ply) {
      cursor.setAttribute('x1', X(ply));
      cursor.setAttribute('x2', X(ply));
      cursor.setAttribute('visibility', 'visible');
    },
  };
}

// ------------------------------------------------------------------ screen

async function render(root, params, query) {
  const games = store.get('games') || [];
  const game = games.find((g) => g.id === query.game);
  const narrate = query.narrate === '1' || query.narrate === 'true';

  const backBtn = h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => back('/me/games') }, icon('back'));
  const titleEl = h('div', { class: 'screen-header-title', style: { marginRight: 0 } }, narrate ? 'Review with Coach' : 'Game Review');
  const planBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Plan moves', title: 'Plan mode', hidden: true }, icon('compass', 20));
  const flipBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Flip board', hidden: true }, icon('flip'));
  const anBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Analysis board' }, icon('analysis'));
  const header = h('header', { class: 'screen-header' }, backBtn, titleEl, h('div', { class: 'screen-header-right' }, planBtn, flipBtn, anBtn));
  const content = h('div', { class: 'rv-content', style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } });
  const screenEl = h('div', { class: 'screen rv-screen' }, header, content);
  root.append(screenEl);

  if (!game) {
    content.append(h('div', { class: 'screen-body empty-state' },
      h('h2', 'Game not found'), h('p', { class: 'muted' }, 'It may have been deleted or not synced yet.'),
      h('button', { class: 'btn btn-primary', onclick: () => navigate('/me/games') }, 'Game archive')));
    anBtn.hidden = true;
    return undefined;
  }

  const startFen = game.startFen || START_FEN;
  const me = colorCode(game.color);
  const data = await getJSON('/data/bots.json');
  const coach = data?.coach || { name: 'Coach Elias', avatar: '/img/coach.svg' };
  const oppBot = data?.bots?.find((b) => b.id === game.opp?.id) || (game.opp?.id === 'coach' ? coach : null);
  const oppName = game.opp?.name || 'Opponent';
  const myName = store.get('profile.name') || 'You';
  const whiteName = me === 'w' ? myName : oppName;
  const blackName = me === 'b' ? myName : oppName;
  const whiteAv = me === 'w' ? null : oppBot?.avatar;
  const blackAv = me === 'b' ? null : oppBot?.avatar;

  let destroyed = false;
  let rv = memo.get(game.id) || null;
  let ctrl = null;
  let view = null; // cleanup of the current view
  const q = engineQueue();
  const timers = new Set();
  const sleep = (ms) => new Promise((r) => { const t = setTimeout(() => { timers.delete(t); r(); }, ms); timers.add(t); });

  anBtn.addEventListener('click', () => navigate(buildPath('/analysis', {
    fen: game.startFen || null, moves: (game.moves || []).join(' '), orient: game.color, ply: currentPly ?? null,
  })));
  let currentPly = null;

  if (!(game.moves || []).length) {
    content.append(h('div', { class: 'screen-body empty-state' }, h('h2', 'No moves to review'), h('p', { class: 'muted' }, 'This game ended before any moves were played.')));
    return () => { destroyed = true; };
  }

  // ---------------------------------------------------------------- analysis run
  const progress = { done: 0, total: game.moves.length };
  const progressListeners = new Set();
  let analysisPromise = null;
  function runAnalysis() {
    if (rv) return Promise.resolve(rv);
    if (analysisPromise) return analysisPromise;
    ctrl = new AbortController();
    const rb = budget('review');
    analysisPromise = q.run(() => reviewGame({
      moves: game.moves, startFen, depth: rb.depth, movetime: rb.movetime, signal: ctrl.signal,
      onProgress: (i, n) => {
        progress.done = i;
        progress.total = n;
        for (const fn of progressListeners) fn();
      },
    })).then((res) => {
      if (destroyed) return null;
      rv = res;
      memo.set(game.id, res);
      saveSummary(res, rb.depth);
      return res;
    });
    analysisPromise.catch(() => {});
    return analysisPromise;
  }

  function saveSummary(res, depth) {
    const summary = summarize(res, game, oppName);
    const review = {
      accuracy: res.accuracy, counts: res.counts, rating: res.rating, depth,
      opening: res.opening ? { eco: res.opening.eco, name: res.opening.name } : null,
      summary, graph: res.evalGraph.map((x) => Math.round(x)), kinds: res.moves.map((m) => m.kind), keyMoments: res.keyMoments,
    };
    try { recordMistakesFromReview(game, res); } catch { /* non-fatal */ }
    store.update('games', (list) => (list || []).map((g) => (g.id === game.id ? { ...g, review } : g)));
    game.review = review;
  }

  // A stored review is reused unless the Analysis-strength setting now asks for a deeper one.
  const cached = game.review && game.review.depth >= budget('review').depth && game.review.graph && game.review.kinds ? game.review : null;

  // ---------------------------------------------------------------- summary view
  function showSummary() {
    if (view) view();
    flipBtn.hidden = true;
    flipBtn.onclick = null;
    screenEl.classList.remove('demoing', 'demoing-bad');
    currentPly = null;
    titleEl.textContent = narrate ? 'Review with Coach' : 'Game Review';
    const body = h('div', { class: 'screen-body stack rv-summary' });
    content.replaceChildren(body);
    const src = rv ? {
      accuracy: rv.accuracy, counts: rv.counts, rating: rv.rating, opening: rv.opening, graph: rv.evalGraph,
      moves: rv.moves, keyMoments: rv.keyMoments, summary: game.review?.summary || summarize(rv, game, oppName),
    } : cached ? {
      ...cached, moves: cached.kinds.map((kind, i) => ({ kind, san: game.moves[i], ply: i + 1 })),
    } : null;

    if (!src) {
      const bar = h('i');
      const txt = h('div', { class: 'rv-progress-text' }, 'Analysing your game…');
      const upd = () => {
        bar.style.width = `${Math.round((progress.done / Math.max(1, progress.total)) * 100)}%`;
        txt.textContent = `Analysing move ${progress.done} of ${progress.total}…`;
      };
      progressListeners.add(upd);
      upd();
      body.append(
        h('div', { class: 'rv-coach' }, avatar(coach.avatar, 44), h('div', { class: 'rv-coach-text' }, narrate
          ? `Let me go through your game against ${oppName}. Give me a moment to look at every move.`
          : 'Give me a moment — I\'m checking every move of your game.')),
        h('div', { class: 'card rv-progress' }, h('div', { class: 'rv-progress-bar' }, bar), txt),
      );
      runAnalysis().then((res) => {
        progressListeners.delete(upd);
        if (!res || destroyed) return;
        showSummary();
      }).catch((e) => {
        if (destroyed || e?.cancelled || e?.name === 'AbortError') return;
        console.error(e);
        txt.textContent = 'Analysis failed. Tap to retry.';
        txt.onclick = () => { analysisPromise = null; showSummary(); };
      });
      view = () => progressListeners.delete(upd);
      return;
    }

    // coach bubble
    const sumAv = avatar(coach.avatar, 44);
    const sumPill = coachVoicePill({ voice, store, getText: () => src.summary, label: coach.name || 'Coach Elias' });
    const unsubSum = voice.subscribe((st) => sumAv.classList.toggle('speaking', st.speaking && st.text === src.summary));
    body.append(h('div', { class: 'rv-coach', dataset: { coachInline: '1' } },
      sumAv,
      h('div', { class: 'rv-coach-text' }, sumPill.el, h('div', null, formatCoachText(src.summary)))));
    const cleanupSum = () => { sumPill.destroy(); unsubSum(); };
    view = cleanupSum;

    // players / accuracy / rating
    body.append(h('div', { class: 'card rv-players' },
      h('div', { class: 'rv-player' }, avatar(whiteAv, 44), h('span', { class: 'rv-player-name' }, whiteName)),
      h('span'),
      h('div', { class: 'rv-player' }, avatar(blackAv, 44), h('span', { class: 'rv-player-name' }, blackName)),
      h('div', { class: 'rv-acc white' }, src.accuracy.white.toFixed(1)),
      h('span', { class: 'rv-rowlabel' }, 'Accuracy'),
      h('div', { class: 'rv-acc black' }, src.accuracy.black.toFixed(1)),
      h('div', { class: 'rv-rating' }, String(src.rating.white)),
      h('span', { class: 'rv-rowlabel' }, 'Game rating'),
      h('div', { class: 'rv-rating' }, String(src.rating.black)),
    ));

    // graph
    const graph = evalGraph(src.graph, src.moves, { onPick: (ply) => startReview(ply) });
    body.append(h('div', { class: 'card', style: { padding: '8px' } }, graph.el));

    // counts table
    const counts = h('div', { class: 'card rv-counts' });
    for (const kind of KINDS) {
      const w = src.counts.white[kind] || 0;
      const b = src.counts.black[kind] || 0;
      const k = CLASSIFICATIONS[kind];
      counts.append(
        h('div', { class: `rv-count${w ? '' : ' zero'}`, style: w ? { color: k.color } : null }, String(w)),
        h('div', { class: 'rv-kind' }, glyph(kind), k.label),
        h('div', { class: `rv-count${b ? '' : ' zero'}`, style: b ? { color: k.color } : null }, String(b)),
      );
    }
    body.append(counts);

    if (src.opening?.name) {
      body.append(h('div', { class: 'card rv-opening' }, icon('book', 20), h('div', null,
        h('div', { style: { fontWeight: 700 } }, src.opening.name), src.opening.eco ? h('div', { class: 'muted', style: { fontSize: '12px' } }, src.opening.eco) : null)));
    }

    if (src.keyMoments?.length) {
      body.append(h('div', { class: 'section-title' }, 'Key moments'), h('div', { class: 'rv-moments' },
        src.keyMoments.map((ply) => {
          const m = src.moves[ply - 1];
          if (!m) return null;
          return h('button', { class: 'chip rv-moment', onclick: () => startReview(ply) }, glyph(m.kind, 18), `${moveLabel(startFen, ply).text} ${m.san}`);
        })));
    }

    const mistakes = (src.moves || []).filter((m, i) => (i % 2 === (startFen.split(' ')[1] === me ? 0 : 1)) && RETRYABLE.has(m.kind));
    if (mistakes.length) {
      const topSlip = mistakes.slice().sort((a, b) => (b.wpLoss || 0) - (a.wpLoss || 0))[0];
      const slipPly = topSlip?.ply || (src.moves.indexOf(topSlip) + 1);
      const mistakeId = `${game.id}:${slipPly}`;
      body.append(h('a', {
        class: 'card rv-practice-cta tap',
        href: `#${buildPath('/coach/weaknesses/train', { mistake: mistakeId })}`,
        style: { display: 'flex', alignItems: 'center', gap: '12px' },
      },
      h('span', { class: 'wk-cat-icon priority' }, icon('target', 19)),
      h('div', { style: { flex: 1, minWidth: 0 } },
        h('div', { class: 'list-item-title' }, 'Practice similar positions'),
        h('div', { class: 'list-item-sub' }, `Retest move ${moveLabel(startFen, slipPly).num} (${topSlip.san}) & drill fresh positions with spaced recall`)),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 18))));
    }
    const startBtn = h('button', { class: 'btn btn-primary', onclick: () => startReview(0, { coachVoice: narrate || store.get('settings.voice') !== false }) }, 'Start Coach Review');
    const retryBtn = mistakes.length ? h('button', { class: 'btn btn-secondary', onclick: () => startReview(null, { retryMode: true }) }, `Retry mistakes (${mistakes.length})`) : null;
    body.append(h('div', { class: 'rv-sticky' }, retryBtn, startBtn));
    if (!rv) {
      // summary came from the cache; analyse in the background for the step-through.
      const label = () => `Preparing… ${Math.round((progress.done / Math.max(1, progress.total)) * 100)}%`;
      startBtn.disabled = true;
      if (retryBtn) retryBtn.disabled = true;
      startBtn.textContent = label();
      const upd = () => { startBtn.textContent = label(); };
      progressListeners.add(upd);
      runAnalysis().then((res) => {
        progressListeners.delete(upd);
        if (!res || destroyed) return;
        startBtn.disabled = false;
        startBtn.textContent = 'Start Coach Review';
        if (retryBtn) retryBtn.disabled = false;
      }).catch((e) => {
        progressListeners.delete(upd);
        if (destroyed || e?.cancelled || e?.name === 'AbortError') return;
        analysisPromise = null;
        startBtn.disabled = false;
        startBtn.textContent = 'Retry analysis';
        startBtn.onclick = () => { analysisPromise = null; showSummary(); };
      });
      view = () => { cleanupSum(); progressListeners.delete(upd); };
    } else view = cleanupSum;
  }

  function startReview(ply, { retryMode = false, coachVoice = false } = {}) {
    if (!rv) {
      toast('Still analysing — one moment');
      runAnalysis().then((res) => { if (res && !destroyed) showStep({ ply: ply || 0, retryMode, coachVoice }); }).catch(() => {});
      return;
    }
    showStep({ ply: ply || 0, retryMode, coachVoice });
  }

  // ---------------------------------------------------------------- step view
  function showStep({ ply = 0, retryMode = false, coachVoice = false } = {}) {
    if (view) view();
    const moves = rv.moves;
    const n = moves.length;
    let cur = Math.max(0, Math.min(n, ply));
    let mode = 'browse'; // browse | demo | retry
    let speakOn = !!coachVoice;
    let walking = false;
    let walkToken = 0;
    let stepToken = 0;
    let demoReturnToRetry = false;
    let demoState = null; // { kind: 'best'|'why', running, title, tone, startFen, startLast, steps, activeIdx, replay }
    const retryList = moves.filter((m) => m.color === me && RETRYABLE.has(m.kind)).map((m) => m.ply);
    const keySet = new Set(rv.keyMoments || []);
    const notableList = [];
    for (let i = 1; i <= n; i++) {
      const m = moves[i - 1];
      if (keySet.has(i) || (m.color === me && (BAD.has(m.kind) || m.kind === 'brilliant' || m.kind === 'great'))) notableList.push(i);
    }

    const bar = evalBar();
    const boardEl = h('div', { class: 'play-board' });
    const boardRow = h('div', { class: 'play-board-row' }, bar.el, boardEl);
    const mini = evalGraph(rv.evalGraph, moves, { height: 26, scrub: true, onPick: (p) => { stopWalk(); go(p); } });
    mini.el.classList.add('rv-mini-graph');
    const moveList = h('div', { class: 'move-list play-moves' });
    const modeBanner = h('div', { class: 'rv-mode-banner', hidden: true });
    const bubbleBody = h('div', { class: 'rv-step-body' });
    const demoBar = h('div', { class: 'play-demo-bar rv-demo-bar', hidden: true });
    const bubbleText = h('div', { class: 'rv-step-text' }, bubbleBody, demoBar);
    const actions = h('div', { class: 'rv-step-actions' });
    let currentStepText = '';
    let currentStepSpeech = '';
    const stepAv = avatar(coach.avatar, 40);
    const stepPill = coachVoicePill({ voice, store, getText: () => currentStepSpeech || currentStepText, label: coach.name || 'Coach Elias' });
    const unsubStep = voice.subscribe((st) => stepAv.classList.toggle('speaking', st.speaking && (st.text === currentStepSpeech || st.text === currentStepText)));
    const panel = h('div', { class: 'rv-step-panel' }, h('div', { class: 'rv-step-bubble', dataset: { coachInline: '1' } }, stepAv, bubbleText), actions);
    const mkBtn = (ic, label, fn) => h('button', { class: 'play-bar-btn', onclick: fn }, icon(ic), h('span', label));
    const btnSummary = mkBtn('star', 'Summary', () => { stopWalk(); showSummary(); });
    const btnPrev = mkBtn('prev', 'Back', () => { stopWalk(); go(cur - 1); });
    const btnNext = mkBtn('next', 'Forward', () => { stopWalk(); go(cur + 1); });
    const btnWalk = mkBtn('play', 'Next key', () => { if (walking) stopWalk(); else walkToNextKey(); });
    const btnSpeak = mkBtn(speakOn ? 'volume' : 'volume-off', 'Voice', () => {
      voice.unlock();
      speakOn = !speakOn;
      btnSpeak.replaceChildren(icon(speakOn ? 'volume' : 'volume-off'), h('span', 'Voice'));
      btnSpeak.classList.toggle('on', speakOn);
      if (speakOn && (currentStepSpeech || currentStepText)) voice.speak(currentStepSpeech || currentStepText, { inline: true });
      else voice.stop();
    });
    btnSpeak.classList.toggle('on', speakOn);
    const barEl = h('div', { class: 'play-bar' }, btnSummary, btnPrev, btnNext, btnWalk, btnSpeak);
    const board = new Board(boardEl, {
      fen: cur ? moves[cur - 1].fenAfter : startFen, orientation: game.color, interactive: 'none', ...boardSettings(),
      onMove: (m) => onRetryMove(m),
    });
    const plan = createPlanMode({
      board,
      screenEl,
      backLabel: 'Back to review',
      onEnter: () => { stopWalk(); if (mode === 'demo') exitDemo({ animate: false }); },
      onChange: (on) => { planBtn.classList.toggle('plan-active', on); },
      getState: () => {
        const m = moves[cur - 1];
        const isRetry = mode === 'retry';
        const baseFen = isRetry ? m.fenBefore : (m ? m.fenAfter : startFen);
        const baseLast = isRetry
          ? (cur > 1 ? [moves[cur - 2].uci.slice(0, 2), moves[cur - 2].uci.slice(2, 4)] : null)
          : (m ? [m.uci.slice(0, 2), m.uci.slice(2, 4)] : null);
        return {
          fen: baseFen,
          lastMove: baseLast,
          canCommit: isRetry && board.interactive !== 'none',
          commitColor: isRetry ? m.color : null,
          onCommit: (mv) => { if (board.playMove(mv, { animate: true })) onRetryMove(mv); },
        };
      },
    });
    const step = h('div', { class: 'rv-step' }, h('div', { class: 'rv-step-main' }, mini.el, boardRow, moveList, modeBanner), plan.el, panel, barEl);
    content.replaceChildren(step);

    bar.orient(game.color);
    planBtn.hidden = false;
    planBtn.onclick = () => plan.toggle();
    flipBtn.hidden = false;
    flipBtn.onclick = () => { board.flip(); bar.orient(board.orientation); };
    requestAnimationFrame(() => board.resize(true));

    function updateHeader() {
      if (cur === 0) {
        titleEl.textContent = 'Game Review · Start';
        return;
      }
      const ki = notableList.indexOf(cur);
      titleEl.textContent = ki >= 0
        ? `Key moment ${ki + 1} of ${notableList.length}`
        : `Move ${moveLabel(startFen, cur).num} of ${Math.ceil(n / 2)}`;
    }

    function renderModeBanner() {
      if (mode === 'demo' && demoState) {
        moveList.hidden = true;
        modeBanner.hidden = false;
        modeBanner.className = `rv-mode-banner ${demoState.tone === 'bad' ? 'bad' : 'good'}`;
        const posTxt = demoState.activeIdx >= 0 ? `Step ${demoState.activeIdx + 1}/${demoState.steps.length}` : 'Starting position';
        setKids(modeBanner,
          h('span', { class: 'rv-mode-text' },
            demoState.running ? h('i', { class: 'play-demo-dot' }) : null,
            `${demoState.title} · ${posTxt}`),
          h('button', { class: 'rv-mode-back', type: 'button', onclick: () => exitDemo() }, demoReturnToRetry ? 'Back to try again' : `Back to move ${moveLabel(startFen, cur).num}`));
        return;
      }
      if (mode === 'retry') {
        moveList.hidden = true;
        modeBanner.hidden = false;
        modeBanner.className = 'rv-mode-banner retry';
        setKids(modeBanner,
          h('span', { class: 'rv-mode-text' }, `Your turn · Find a better move`),
          h('button', { class: 'rv-mode-back', type: 'button', onclick: () => go(cur, { animate: true, speakMove: false }) }, 'Cancel'));
        return;
      }
      moveList.hidden = false;
      modeBanner.hidden = true;
      modeBanner.replaceChildren();
    }

    function renderDemoBar() {
      if (!demoState) {
        demoBar.hidden = true;
        demoBar.replaceChildren();
        screenEl.classList.remove('demoing', 'demoing-bad');
        renderModeBanner();
        return;
      }
      demoBar.hidden = false;
      screenEl.classList.toggle('demoing', mode === 'demo');
      screenEl.classList.toggle('demoing-bad', mode === 'demo' && demoState.tone === 'bad');
      const chips = demoState.steps.map((st, idx) => h('button', {
        type: 'button',
        class: `play-demo-chip${idx === demoState.activeIdx ? ' active' : ''}${idx < demoState.activeIdx ? ' done' : ''}`,
        onclick: () => jumpDemoStep(idx),
      }, st.label));
      const atStart = demoState.activeIdx <= 0;
      const atEnd = demoState.activeIdx >= demoState.steps.length - 1;
      const navBtns = h('div', { class: 'rv-demo-nav' },
        h('button', {
          class: 'play-demo-ctl', type: 'button', 'aria-label': 'Previous step',
          disabled: demoState.running || atStart,
          onclick: () => jumpDemoStep(demoState.activeIdx - 1),
        }, icon('prev', 13)),
        h('button', {
          class: 'play-demo-ctl', type: 'button', 'aria-label': 'Next step',
          disabled: demoState.running || atEnd,
          onclick: () => jumpDemoStep(demoState.activeIdx + 1),
        }, icon('next', 13)),
        demoState.running
          ? h('button', { class: 'play-demo-ctl', type: 'button', onclick: () => pauseDemo() }, 'Pause')
          : h('button', { class: 'play-demo-ctl', type: 'button', onclick: () => demoState.replay?.() }, icon('play', 12), 'Replay'),
        h('button', { class: 'play-demo-ctl back', type: 'button', onclick: () => exitDemo() }, demoReturnToRetry ? 'Try again' : 'Back'),
      );
      setKids(demoBar,
        h('div', { class: 'rv-demo-top' },
          h('span', { class: `play-demo-tag ${demoState.tone}` }, demoState.running ? h('i', { class: 'play-demo-dot' }) : null, demoState.title),
          navBtns),
        h('div', { class: 'play-demo-chips' }, chips));
      renderModeBanner();
    }

    function restoreCurrentBoard(animate = true) {
      const m = moves[cur - 1];
      const targetFen = m ? m.fenAfter : startFen;
      if (board.fen !== targetFen) {
        board.setPosition(targetFen, { animate, lastMove: m ? [m.uci.slice(0, 2), m.uci.slice(2, 4)] : null });
      }
      board.clearAnnotations();
      if (m) {
        board.setBadge(m.to || m.uci.slice(2, 4), m.kind);
        if (m.best?.uci && m.best.uci !== m.uci && !['best', 'book', 'brilliant', 'great'].includes(m.kind)) {
          board.setArrows([{ ...splitUci(m.best.uci), color: 'g' }]);
        }
      }
    }

    function pauseDemo() {
      if (!demoState) return;
      stepToken++;
      demoState.running = false;
      renderDemoBar();
    }

    function exitDemo({ animate = true } = {}) {
      stepToken++;
      const goBackToRetry = demoReturnToRetry;
      demoReturnToRetry = false;
      demoState = null;
      if (goBackToRetry) {
        startRetry();
        return;
      }
      mode = 'browse';
      renderDemoBar();
      restoreCurrentBoard(animate);
      renderActions();
    }

    function jumpDemoStep(idx) {
      if (!demoState) return;
      idx = Math.max(0, Math.min(demoState.steps.length - 1, idx));
      stepToken++;
      demoState.running = false;
      const prevIdx = demoState.activeIdx;
      demoState.activeIdx = idx;
      const st = demoState.steps[idx];
      board.clearAnnotations();
      if (idx === prevIdx + 1 && board.fen === st.fenBefore) {
        const mv = board.playMove(splitUci(st.uci), { animate: true });
        if (mv) sound.play(soundForMove(mv, st.check));
      } else {
        board.setPosition(st.fenAfter, { animate: Math.abs(idx - prevIdx) <= 1, lastMove: [st.mv.from, st.mv.to] });
      }
      board.setArrows([{ from: st.mv.from, to: st.mv.to, color: demoState.tone === 'bad' ? 'r' : (idx === 0 ? 'g' : 'b'), opacity: 0.72 }]);
      renderDemoBar();
    }

    function setText(head, text, { kind = null, score = null, extra = null, speech = null } = {}) {
      currentStepText = text || '';
      currentStepSpeech = speech || (head && text ? `${head}. ${text}` : (text || head || ''));
      setKids(bubbleBody,
        stepPill.el,
        head ? h('div', { class: 'rv-step-head' }, kind ? glyph(kind, 20) : null, h('span', head),
          score ? h('span', { class: `rv-step-eval${(score.mate != null ? score.mate > 0 : score.cp >= 0) ? ' white' : ''}` }, formatScore(score)) : null) : null,
        text ? h('div', null, formatCoachText(text)) : null,
        extra);
      panel.scrollTop = 0;
    }

    function speak(text) {
      if (speakOn && text) return voice.speak(text, { inline: true });
      return Promise.resolve();
    }

    // Teach each habit once, at the first of my slips that shows it.
    const firstOfCause = new Map();
    for (const m of moves) {
      const cause = m.color === me && ['mistake', 'blunder', 'miss'].includes(m.kind) && m.explanation?.cause;
      if (cause && !firstOfCause.has(cause)) firstOfCause.set(cause, m.ply);
    }

    function describe(i) {
      if (i === 0) {
        const s = game.review?.summary || summarize(rv, game, oppName);
        return { head: 'Game overview', text: s, speech: s };
      }
      const m = moves[i - 1];
      const k = CLASSIFICATIONS[m.kind];
      const lbl = moveLabel(startFen, i).text;
      const who = m.color === me ? '' : `${oppName}: `;
      const PHRASE = {
        brilliant: 'brilliant', great: 'a great move', best: 'best', excellent: 'excellent', good: 'good', book: 'a book move',
        inaccuracy: 'an inaccuracy', mistake: 'a mistake', miss: 'a miss', blunder: 'a blunder',
      };
      const head = `${lbl} ${m.san} is ${PHRASE[m.kind] || k.label.toLowerCase()}`;
      let text = m.explanation?.text || '';
      if (m.color !== me) text = who + flipPerspective(text);
      else if (m.explanation?.lesson && firstOfCause.get(m.explanation.cause) === m.ply) text += ` ${m.explanation.lesson}`;
      return { head, text, kind: m.kind, score: m.evalAfter, speech: `${head}. ${text}`.trim() };
    }

    function nextNotableAfter(p) {
      return notableList.find((k) => k > p) ?? null;
    }

    function renderActions() {
      const m = cur ? moves[cur - 1] : null;
      const nxKey = nextNotableAfter(cur);
      const canRetry = !!(m && m.color === me && RETRYABLE.has(m.kind));
      const canShowBest = !!(m && m.best?.pv?.length && m.best.uci !== m.uci && !['best', 'book', 'brilliant', 'great'].includes(m.kind));
      const canShowWhy = !!(m && BAD.has(m.kind) && m.replyPv?.length);

      const tools = [];
      if (canShowBest) {
        const active = mode === 'demo' && demoState?.kind === 'best';
        tools.push(h('button', {
          class: `btn btn-secondary btn-sm${active ? ' rv-act-on' : ''}`,
          onclick: () => (active ? exitDemo() : playBest()),
        }, icon('play', 14), active ? 'Back to move' : 'Show better'));
      }
      if (canShowWhy) {
        const active = mode === 'demo' && demoState?.kind === 'why';
        tools.push(h('button', {
          class: `btn btn-secondary btn-sm${active ? ' rv-act-on bad' : ''}`,
          onclick: () => (active ? exitDemo() : playRefutation()),
        }, icon('flag', 14), active ? 'Back to move' : 'Show why'));
      }
      if (canRetry) {
        tools.push(h('button', {
          class: 'btn btn-secondary btn-sm',
          onclick: () => startRetry(),
        }, icon('refresh', 14), 'Try again'));
      }

      let primaryBtn = null;
      if (retryMode && retryList.length) {
        primaryBtn = h('button', { class: 'btn btn-primary btn-sm rv-act-next', onclick: () => nextMistake() }, ['Next mistake', icon('chevron', 16)]);
      } else if (cur === 0) {
        primaryBtn = h('button', {
          class: 'btn btn-primary btn-sm rv-act-next',
          onclick: () => (nxKey ? walkToNextKey() : go(1)),
        }, [nxKey ? 'Walk to first key moment' : 'First move', icon('chevron', 16)]);
      } else if (nxKey) {
        primaryBtn = h('button', {
          class: 'btn btn-primary btn-sm rv-act-next',
          onclick: () => walkToNextKey(),
        }, [walking ? 'Walking…' : 'Next key moment', icon('chevron', 16)]);
      } else if (cur < n) {
        primaryBtn = h('button', {
          class: 'btn btn-primary btn-sm rv-act-next',
          onclick: () => go(cur + 1),
        }, ['Next move', icon('chevron', 16)]);
      } else {
        primaryBtn = h('button', {
          class: 'btn btn-primary btn-sm rv-act-next',
          onclick: () => showSummary(),
        }, 'Back to summary');
      }

      setKids(actions,
        tools.length ? h('div', { class: 'rv-act-row' }, tools) : null,
        primaryBtn);
    }

    function render({ speakMove = true } = {}) {
      currentPly = cur;
      updateHeader();
      const m = cur ? moves[cur - 1] : null;
      bar.set(m ? m.evalAfter : moves[0]?.evalBefore);
      mini.setCursor(cur);
      renderMoveList(moveList, moves, { startFen, current: cur, onSelect: (i) => { stopWalk(); go(i); } });
      btnPrev.disabled = cur <= 0;
      btnNext.disabled = cur >= n;
      const nxKey = nextNotableAfter(cur);
      btnWalk.disabled = !walking && !nxKey && cur >= n;
      btnWalk.replaceChildren(icon(walking ? 'pause' : 'play'), h('span', walking ? 'Stop' : (nxKey ? 'Next key' : 'End')));
      btnWalk.classList.toggle('on', walking);

      board.clearAnnotations();
      if (m) {
        board.setBadge(m.to || m.uci.slice(2, 4), m.kind);
        if (m.best?.uci && m.best.uci !== m.uci && !['best', 'book', 'brilliant', 'great'].includes(m.kind)) {
          board.setArrows([{ ...splitUci(m.best.uci), color: 'g' }]);
        }
      }
      const d = describe(cur);
      setText(d.head, d.text, { kind: d.kind, score: d.score, speech: d.speech });
      renderModeBanner();
      renderActions();
      // Prefetch upcoming key moment audio so when user taps Next key it plays instantly!
      if (speakOn && nxKey) voice.prefetch(describe(nxKey).speech);
      if (speakMove && speakOn && !walking) speak(d.speech);
    }

    function go(i, { animate = true, speakMove = true } = {}) {
      if (i < 0 || i > n) return;
      stepToken++;
      demoReturnToRetry = false;
      demoState = null;
      mode = 'browse';
      renderDemoBar();
      board.setInteractive('none');
      const prev = cur;
      cur = i;
      const m = moves[i - 1];
      if (i === prev + 1 && m) {
        // Slide the existing piece directly when already on fenBefore (zero DOM teardown!).
        if (board.fen !== m.fenBefore) {
          board.setPosition(m.fenBefore, { animate: false, lastMove: i > 1 ? [moves[i - 2].uci.slice(0, 2), moves[i - 2].uci.slice(2, 4)] : null });
        }
        const mv = board.playMove(splitUci(m.uci), { animate });
        if (mv) sound.play(soundForMove(mv, board.game.inCheck()));
      } else {
        const smooth = animate && Math.abs(i - prev) <= 2;
        board.setPosition(m ? m.fenAfter : startFen, { animate: smooth, lastMove: m ? [m.uci.slice(0, 2), m.uci.slice(2, 4)] : null });
      }
      render({ speakMove });
    }

    function nextMistake() {
      stopWalk();
      const nx = retryList.find((p) => p > cur) ?? retryList[0];
      if (nx == null) return;
      go(nx, { animate: false, speakMove: false });
      startRetry();
    }

    // ---- calm, self-paced walkthrough: plays smoothly up to the next key moment and ALWAYS STOPS there!
    function stopWalk() {
      if (!walking) return;
      walking = false;
      walkToken++;
      render({ speakMove: false });
    }

    async function walkToNextKey() {
      voice.unlock();
      voice.stop();
      const target = nextNotableAfter(cur);
      if (!target) {
        if (cur < n) go(cur + 1);
        else toast('You reached the end of the game');
        return;
      }
      if (speakOn) voice.prefetch(describe(target).speech);
      const token = ++walkToken;
      walking = true;
      stepToken++;
      demoReturnToRetry = false;
      demoState = null;
      mode = 'browse';
      renderDemoBar();
      renderActions();
      btnWalk.replaceChildren(icon('pause'), h('span', 'Stop'));
      btnWalk.classList.add('on');

      // If the key moment is far away, jump smoothly to 2 moves before it so you see the exact lead-in!
      if (target - cur > 5) {
        go(target - 2, { animate: false, speakMove: false });
        await sleep(420);
      }

      while (!destroyed && walking && token === walkToken && cur < target) {
        const isFinal = cur + 1 === target;
        go(cur + 1, { animate: true, speakMove: false });
        if (isFinal) break;
        await sleep(460);
      }

      if (destroyed || token !== walkToken) return;
      // ALWAYS stop at the key moment and let Coach Elias explain cleanly while the board stays STILL!
      walking = false;
      render({ speakMove: true });
    }

    // ---- interactive step-by-step Coach line viewer (Show better / Show why)
    // Calm pacing + HOLDS on the final position so nothing disappears before you understand it!
    async function animateLine({ kind = 'best', fen, pv, title = 'Better line', lastMove = null, tone = 'good', maxPlies = 4 } = {}) {
      if (!fen || !pv?.length || destroyed) return;
      stopWalk();
      voice.stop(); // Never talk over visual line playback so audio & movement don't compete!
      const c = new Chess(fen);
      let num = Number(fen.split(' ')[5]) || 1;
      const steps = [];
      for (const uci of pv.slice(0, maxPlies)) {
        let mv = null;
        try { mv = c.move(splitUci(uci)); } catch { mv = null; }
        if (!mv) break;
        const isW = mv.color === 'w';
        const prefix = isW ? `${num}.` : (steps.length === 0 ? `${num}…` : '');
        const fenBefore = steps.length ? steps[steps.length - 1].fenAfter : fen;
        steps.push({ uci, mv, fenBefore, fenAfter: c.fen(), label: `${prefix}${mv.san}`, check: c.inCheck() });
        if (!isW) num++;
      }
      if (!steps.length) return;

      const token = ++stepToken;
      if (mode === 'retry') demoReturnToRetry = true;
      mode = 'demo';
      const replayFn = () => animateLine({ kind, fen, pv, title, lastMove, tone, maxPlies });
      demoState = { kind, running: true, title, tone, startFen: fen, startLast: lastMove, steps, activeIdx: -1, replay: replayFn };
      renderDemoBar();
      renderActions();

      // Step 1: orient cleanly on the starting position before any piece moves.
      board.clearAnnotations();
      board.setPosition(fen, { animate: true, lastMove });
      await sleep(550);
      if (destroyed || token !== stepToken) return;

      // Step 2: unhurried move-by-move glide (arrow preview → slide → absorb pause).
      for (let idx = 0; idx < steps.length; idx++) {
        if (destroyed || token !== stepToken) return;
        const st = steps[idx];
        demoState.activeIdx = idx;
        renderDemoBar();
        board.setArrows([{ from: st.mv.from, to: st.mv.to, color: tone === 'bad' ? 'r' : (idx === 0 ? 'g' : 'b') }]);
        board.pulse(st.mv.from);
        await sleep(520);
        if (destroyed || token !== stepToken) return;
        board.setArrows([]);
        const mv = board.playMove(splitUci(st.uci), { animate: true });
        if (!mv) break;
        sound.play(soundForMove(mv, st.check));
        if (idx < steps.length - 1) await sleep(1050);
      }

      if (destroyed || token !== stepToken) return;
      // Step 3: HOLD cleanly on the ending position so the user can study, tap any chip, step ‹/›, or return!
      demoState.running = false;
      const lastSt = steps[steps.length - 1];
      board.setArrows([{ from: lastSt.mv.from, to: lastSt.mv.to, color: tone === 'bad' ? 'r' : 'b', opacity: 0.65 }]);
      renderDemoBar();
    }

    function playBest() {
      const m = moves[cur - 1];
      if (!m?.best?.pv?.length) return;
      animateLine({
        kind: 'best', fen: m.fenBefore, pv: m.best.pv, title: `Better: ${m.best.san || ''}`.trim(),
        lastMove: cur > 1 ? [moves[cur - 2].uci.slice(0, 2), moves[cur - 2].uci.slice(2, 4)] : null,
        tone: 'good', maxPlies: 4,
      });
    }

    function playRefutation(override = null) {
      if (override?.pv?.length && override.fen) {
        animateLine({
          kind: 'why', fen: override.fen, pv: override.pv,
          title: `Why ${override.san || 'that'} slips`,
          lastMove: override.lastMove || null,
          tone: 'bad', maxPlies: 3,
        });
        return;
      }
      const m = moves[cur - 1];
      if (!m?.replyPv?.length) return;
      animateLine({
        kind: 'why', fen: m.fenAfter, pv: m.replyPv, title: `Why ${m.san} slips`,
        lastMove: [m.uci.slice(0, 2), m.uci.slice(2, 4)],
        tone: 'bad', maxPlies: 3,
      });
    }

    function startRetry() {
      const m = moves[cur - 1];
      if (!m) return;
      stopWalk();
      stepToken++;
      demoState = null;
      mode = 'retry';
      renderDemoBar();
      board.clearAnnotations();
      board.setPosition(m.fenBefore, { animate: true, lastMove: cur > 1 ? [moves[cur - 2].uci.slice(0, 2), moves[cur - 2].uci.slice(2, 4)] : null });
      board.setInteractive(m.color === 'w' ? 'white' : 'black');
      const retryPrompts = [
        `In the game you went with ${m.san}. Pause for a second — can you spot something stronger for ${m.color === 'w' ? 'White' : 'Black'}?`,
        `You tried ${m.san} here — let's rewind! What's a sharper idea for ${m.color === 'w' ? 'White' : 'Black'}?`,
        `Let's take ${m.san} back and look with fresh eyes. Can you find the cleaner move here?`,
      ];
      const retryPrompt = retryPrompts[m.ply % retryPrompts.length];
      setText('Your turn to fix it', retryPrompt, { kind: m.kind, speech: retryPrompt });
      speak(retryPrompt);
      setKids(actions,
        h('div', { class: 'rv-act-row' },
          m.best?.pv?.length ? h('button', { class: 'btn btn-secondary btn-sm', onclick: () => playBest() }, icon('play', 14), 'Show better') : null,
          m.replyPv?.length ? h('button', { class: 'btn btn-secondary btn-sm', onclick: () => playRefutation() }, icon('flag', 14), 'Show why') : null,
          h('button', { class: 'btn btn-secondary btn-sm', onclick: () => go(cur, { animate: true, speakMove: false }) }, 'Cancel')));
    }

    function onRetryMove({ from, to, promotion }) {
      if (mode !== 'retry') return false;
      const m = moves[cur - 1];
      const c = new Chess(m.fenBefore);
      let mv;
      try { mv = c.move({ from, to, promotion }); } catch { return false; }
      const uci = mv.from + mv.to + (mv.promotion || '');
      board.setInteractive('none');
      const token = stepToken;
      setTimeout(() => checkRetryMove(m, mv, uci, to, token), 20);
      return true;
    }

    function prevMoveOf(m) {
      const p = moves[m.ply - 2];
      return p ? new Chess(p.fenBefore).move(p.san) : null;
    }

    async function checkRetryMove(m, mv, uci, to, token) {
      sound.play(soundForMove(mv, board.game.inCheck()));
      let kind = null;
      let ev = null;
      if (uci === m.best?.uci) kind = 'best';
      else if (uci === m.uci) kind = m.kind;
      else {
        setText('Checking…', `Let me look at ${mv.san}.`, {});
        try {
          ev = await q.run(() => evaluateWith(q, m.fenBefore, uci, { ...budget('move'), ply: m.ply, prev: prevMoveOf(m) }));
          kind = ev.kind;
        } catch {
          if (!destroyed && token === stepToken) startRetry();
          return;
        }
      }
      if (destroyed || token !== stepToken) return;
      board.setBadge(to, kind);
      if (GOOD_ENOUGH.has(kind)) {
        sound.play('correct');
        const k = CLASSIFICATIONS[kind];
        const t = kind === 'best'
          ? `Boom — ${mv.san}! That's the exact move. Great eye!`
          : `Nice fix! ${mv.san} is ${['a', 'e', 'i', 'o', 'u'].includes(k.label[0].toLowerCase()) ? 'an' : 'a'} ${k.label.toLowerCase()} choice — much cleaner than the game.${m.best?.san ? ` My very top pick was ${m.best.san}.` : ''}`;
        setText('Nailed it', t, { kind, speech: t });
        speak(t);
        mode = 'browse';
        renderModeBanner();
        setKids(actions,
          h('div', { class: 'rv-act-row' },
            retryMode && retryList.some((p) => p !== cur) ? h('button', { class: 'btn btn-primary btn-sm', onclick: () => nextMistake() }, 'Next mistake') : null,
            h('button', { class: 'btn btn-secondary btn-sm', onclick: () => navigate(buildPath('/coach/weaknesses/train', { mistake: `${game.id}:${m.ply}` })) }, icon('target', 14), 'Practice pattern'),
            h('button', { class: `btn btn-${retryMode ? 'secondary' : 'primary'} btn-sm`, onclick: () => go(cur, { animate: true, speakMove: false }) }, 'Continue review')));
      } else {
        sound.play('wrong');
        const t = uci === m.uci
          ? `Aha, ${m.san} is the exact move from the game! Let's try a different idea.`
          : `Ooh, ${mv.san} still runs into trouble${ev?.explanation?.text ? ` — ${ev.explanation.text.replace(/^[A-Z][a-z]+ — /, '')}` : '.'} Give it another shot!`;
        setText('Not quite', t, { kind, speech: t });
        speak(t);
        const retryWhy = uci === m.uci
          ? (m.replyPv?.length ? { fen: m.fenAfter, pv: m.replyPv, san: m.san, lastMove: [m.uci.slice(0, 2), m.uci.slice(2, 4)] } : null)
          : (ev?.replyPv?.length && ev?.fenAfter ? { fen: ev.fenAfter, pv: ev.replyPv, san: mv.san, lastMove: [mv.from, mv.to] } : null);
        setKids(actions,
          h('div', { class: 'rv-act-row' },
            h('button', { class: 'btn btn-primary btn-sm', onclick: () => startRetry() }, 'Try again'),
            h('button', { class: 'btn btn-secondary btn-sm', onclick: () => playBest() }, icon('play', 14), 'Show better'),
            retryWhy ? h('button', { class: 'btn btn-secondary btn-sm', onclick: () => playRefutation(retryWhy) }, icon('flag', 14), 'Show why') : null));
      }
    }

    const onKey = (e) => {
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (mode === 'demo' && demoState) {
        if (e.key === 'ArrowLeft') { e.preventDefault(); jumpDemoStep(demoState.activeIdx - 1); return; }
        if (e.key === 'ArrowRight') { e.preventDefault(); jumpDemoStep(demoState.activeIdx + 1); return; }
        if (e.key === 'Escape') { e.preventDefault(); exitDemo(); return; }
      }
      if (e.key === 'ArrowLeft') { e.preventDefault(); stopWalk(); go(cur - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stopWalk(); go(cur + 1); }
      else if (e.key === 'Home') { e.preventDefault(); stopWalk(); go(0, { animate: false, speakMove: false }); }
      else if (e.key === 'End') { e.preventDefault(); stopWalk(); go(n, { animate: false, speakMove: false }); }
      else if (e.key === ' ') { e.preventDefault(); if (walking) stopWalk(); else walkToNextKey(); }
    };
    window.addEventListener('keydown', onKey);

    go(cur, { animate: false, speakMove: !retryMode });
    if (retryMode && retryList.length) {
      cur = retryList[0];
      go(cur, { animate: false, speakMove: false });
      startRetry();
    }
    view = () => {
      window.removeEventListener('keydown', onKey);
      plan.destroy();
      planBtn.hidden = true;
      planBtn.onclick = null;
      planBtn.classList.remove('plan-active');
      flipBtn.hidden = true;
      flipBtn.onclick = null;
      screenEl.classList.remove('demoing', 'demoing-bad');
      stepPill.destroy();
      unsubStep();
      walkToken++;
      stepToken++;
      walking = false;
      voice.stop();
      q.cancel();
      board.destroy();
    };
  }

  // ---------------------------------------------------------------- boot
  showSummary();

  return () => {
    destroyed = true;
    if (view) view();
    if (ctrl) ctrl.abort();
    q.cancel();
    for (const t of timers) clearTimeout(t);
    voice.stop();
  };
}

export const routes = [{ path: '/review', tab: 'home', title: 'Game Review', hideTabbar: true, render }];
