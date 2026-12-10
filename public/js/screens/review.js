// Game Review (/review?game=<id>&narrate=1): chess.com-style summary + move-by-move step-through.
import { Chess } from '/js/vendor/chess.js';
import { Board, START_FEN } from '/js/board.js';
import { h, icon, avatar, toast, CLASSIFICATIONS, formatCoachText, coachVoicePill, openCoachTranscript } from '/js/ui.js';
import { formatScore } from '/js/engine.js';
import { reviewGame, winPct, KINDS } from '/js/analysis.js';
import { store } from '/js/store.js';
import { voice } from '/js/voice.js';
import { sound, soundForMove } from '/js/sound.js';
import { navigate, back, buildPath } from '/js/router.js';
import { getJSON, gameOutcome } from '/js/screens/home.js';
import {
  evalBar, renderMoveList, boardSettings, engineQueue, evaluateWith, plyOfFen, setKids, splitUci, colorCode, budget,
} from '/js/screens/game.js';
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
  if (!mine.length) return 'Not much happened in this game — play a few more moves next time and I will have plenty to say.';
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
  const word = (v) => (v >= 90 ? 'excellently' : v >= 80 ? 'well' : v >= 65 ? 'reasonably' : 'shakily');
  const worst = mine.filter((m) => BAD.has(m.kind) && m.kind !== 'inaccuracy').sort((a, b) => b.wpLoss - a.wpLoss)[0];
  const best = mine.filter((m) => m.kind === 'brilliant' || m.kind === 'great').sort((a, b) => (a.kind === 'brilliant' ? -1 : 1))[0];
  const oppBlunders = rv.moves.filter((m) => m.color !== me && (m.kind === 'blunder' || m.kind === 'mistake'));
  const parts = [];
  const opening = rv.opening?.name ? `the ${rv.opening.name}` : 'the opening';
  if (pOpen != null) {
    const books = mine.filter((m) => m.kind === 'book').length;
    parts.push(books >= 3 || pOpen >= 80 ? `You played ${opening} ${word(Math.max(pOpen, 80))}` : `${opening[0].toUpperCase() + opening.slice(1)} was ${pOpen >= 65 ? 'a little loose' : 'rough going'} for you`);
  }
  if (worst) {
    const lbl = moveLabel(start, worst.ply);
    const turned = outcome === 'loss' ? 'turned the game' : outcome === 'draw' ? 'cost you the win' : 'gave your opponent chances';
    const piece = pieceOf(worst.san);
    const what = piece === 'castling' ? `castling (${worst.san})` : `the ${piece} ${worst.kind === 'miss' ? 'move' : worst.kind} ${worst.san}`;
    parts.push(`${parts.length ? 'but ' : ''}${what} on move ${lbl.num} ${worst.kind === 'miss' ? `missed a chance to punish ${oppName}` : turned}${worst.best?.san ? ` — ${worst.best.san} was the move` : ''}.`);
  } else if (parts.length) {
    parts[parts.length - 1] += pMid != null && pMid >= 80 ? ' and kept a steady hand through the middlegame.' : '.';
  }
  const text = [parts.join(', ').replace(/\.,/g, ',')];
  if (best) text.push(`Your ${CLASSIFICATIONS[best.kind].label.toLowerCase()} ${best.san} on move ${moveLabel(start, best.ply).num} was the highlight.`);
  if (outcome === 'win' && oppBlunders.length) text.push(`You punished ${oppBlunders.length === 1 ? 'the big mistake' : `${oppBlunders.length} mistakes`} from ${oppName}.`);
  if (pEnd != null && phases.endgame.length >= 3) text.push(`In the endgame you played ${word(pEnd)}.`);
  text.push(`Overall ${acc.toFixed(1)}% accuracy — roughly a ${rating} performance.`);
  if (game.reason === 'timeout' && outcome === 'loss') text.push('Watch the clock next time — you lost on time.');
  return text.filter(Boolean).join(' ').replace(/\s+/g, ' ').replace(/\.\./g, '.');
}

/** Eval graph (White win% per ply) with classification dots; returns {el, setCursor(ply)}. */
function evalGraph(graph, moves, { height = 110, onPick, dots = true } = {}) {
  const W = 340;
  const H = height;
  const n = Math.max(1, graph.length - 1);
  const X = (i) => (i / n) * W;
  const Y = (wp) => (1 - Math.max(2, Math.min(98, wp)) / 100) * H;
  const el = svg('svg', { class: 'rv-graph', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', style: { height: `${height}px` } });
  const pts = graph.map((wp, i) => `${X(i).toFixed(1)},${Y(wp).toFixed(1)}`);
  el.append(svg('path', { class: 'w-area', d: `M0,${H} L${pts.join(' L')} L${W},${H} Z` }));
  el.append(svg('line', { class: 'mid', x1: 0, x2: W, y1: H / 2, y2: H / 2 }));
  if (dots) {
    moves.forEach((m, i) => {
      if (!['blunder', 'mistake', 'miss', 'brilliant', 'great'].includes(m.kind)) return;
      el.append(svg('circle', { cx: X(i + 1), cy: Y(graph[i + 1]), r: 3.2, fill: CLASSIFICATIONS[m.kind].color, stroke: '#1d1c1a', 'stroke-width': 1 }));
    });
  }
  const cursor = svg('line', { class: 'cursor', x1: 0, x2: 0, y1: 0, y2: H, visibility: 'hidden' });
  el.append(cursor);
  if (onPick) {
    el.addEventListener('click', (e) => {
      const r = el.getBoundingClientRect();
      const ply = Math.round(((e.clientX - r.left) / r.width) * n);
      onPick(Math.max(0, Math.min(n, ply)));
    });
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
  const anBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Analysis board' }, icon('analysis'));
  const header = h('header', { class: 'screen-header' }, backBtn, titleEl, h('div', { class: 'screen-header-right' }, anBtn));
  const content = h('div', { class: 'rv-content', style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } });
  root.append(h('div', { class: 'screen rv-screen' }, header, content));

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
    store.update('games', (list) => (list || []).map((g) => (g.id === game.id ? { ...g, review } : g)));
    game.review = review;
  }

  // A stored review is reused unless the Analysis-strength setting now asks for a deeper one.
  const cached = game.review && game.review.depth >= budget('review').depth && game.review.graph && game.review.kinds ? game.review : null;

  // ---------------------------------------------------------------- summary view
  function showSummary() {
    if (view) view();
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
        if (narrate) showStep({ ply: 0, narrateMode: true });
        else showSummary();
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
    const startBtn = h('button', { class: 'btn btn-primary', onclick: () => startReview(0) }, 'Start Review');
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
        if (narrate) { showStep({ ply: 0, narrateMode: true }); return; }
        startBtn.disabled = false;
        startBtn.textContent = 'Start Review';
        if (retryBtn) retryBtn.disabled = false;
      }).catch(() => {});
      view = () => { cleanupSum(); progressListeners.delete(upd); };
    } else view = cleanupSum;
  }

  function startReview(ply, { retryMode = false } = {}) {
    if (!rv) {
      toast('Still analysing — one moment');
      runAnalysis().then((res) => { if (res && !destroyed) showStep({ ply: ply || 0, retryMode }); }).catch(() => {});
      return;
    }
    showStep({ ply: ply || 0, retryMode });
  }

  // ---------------------------------------------------------------- step view
  function showStep({ ply = 0, narrateMode = false, retryMode = false } = {}) {
    if (view) view();
    titleEl.textContent = narrateMode ? 'Review with Coach' : 'Game Review';
    const moves = rv.moves;
    const n = moves.length;
    let cur = Math.max(0, Math.min(n, ply));
    let mode = 'browse'; // browse | best | retry
    let speakOn = narrateMode || false;
    let narrating = narrateMode;
    let narrateToken = 0;
    let stepToken = 0;
    const retryList = moves.filter((m) => m.color === me && RETRYABLE.has(m.kind)).map((m) => m.ply);

    const bar = evalBar();
    const boardEl = h('div', { class: 'play-board' });
    const boardRow = h('div', { class: 'play-board-row' }, bar.el, boardEl);
    const mini = evalGraph(rv.evalGraph, moves, { height: 34, onPick: (p) => { stopNarration(); go(p); } });
    mini.el.classList.add('rv-mini-graph');
    const moveList = h('div', { class: 'move-list play-moves' });
    const bubbleText = h('div', { class: 'rv-step-text' });
    const actions = h('div', { class: 'rv-step-actions' });
    let currentStepText = '';
    const stepAv = avatar(coach.avatar, 40);
    const stepPill = coachVoicePill({ voice, store, getText: () => currentStepText, label: coach.name || 'Coach Elias' });
    const unsubStep = voice.subscribe((st) => stepAv.classList.toggle('speaking', st.speaking && st.text === currentStepText));
    const panel = h('div', { class: 'rv-step-panel' }, h('div', { class: 'rv-step-bubble', dataset: { coachInline: '1' } }, stepAv, bubbleText), actions);
    const mkBtn = (ic, label, fn) => h('button', { class: 'play-bar-btn', onclick: fn }, icon(ic), h('span', label));
    const btnSummary = mkBtn('star', 'Summary', () => { stopNarration(); showSummary(); });
    const btnPrev = mkBtn('prev', 'Back', () => { stopNarration(); go(cur - 1); });
    const btnNext = mkBtn('next', 'Forward', () => { stopNarration(); go(cur + 1); });
    const btnKey = mkBtn('flame', 'Key move', () => { stopNarration(); nextKey(); });
    const btnPlay = mkBtn(narrating ? 'pause' : 'play', narrating ? 'Pause' : 'Narrate', () => toggleNarration());
    const btnSpeak = mkBtn(speakOn ? 'volume' : 'volume-off', 'Voice', () => {
      speakOn = !speakOn;
      btnSpeak.replaceChildren(icon(speakOn ? 'volume' : 'volume-off'), h('span', 'Voice'));
      btnSpeak.classList.toggle('on', speakOn);
      if (speakOn) voice.speak(bubbleText.textContent);
      else voice.stop();
    });
    btnSpeak.classList.toggle('on', speakOn);
    const barEl = h('div', { class: 'play-bar' }, btnSummary, btnPrev, btnNext, btnKey, btnPlay, btnSpeak);
    const step = h('div', { class: 'rv-step' }, h('div', { class: 'rv-step-main' }, boardRow, mini.el, moveList), panel, barEl);
    content.replaceChildren(step);

    const board = new Board(boardEl, {
      fen: cur ? moves[cur - 1].fenAfter : startFen, orientation: game.color, interactive: 'none', ...boardSettings(),
      onMove: (m) => onRetryMove(m),
    });
    bar.orient(game.color);
    requestAnimationFrame(() => board.resize());

    function setText(head, text, { kind = null, score = null, extra = null } = {}) {
      currentStepText = text || '';
      setKids(bubbleText,
        stepPill.el,
        head ? h('div', { class: 'rv-step-head' }, kind ? glyph(kind, 20) : null, h('span', head),
          score ? h('span', { class: `rv-step-eval${(score.mate != null ? score.mate > 0 : score.cp >= 0) ? ' white' : ''}` }, formatScore(score)) : null) : null,
        h('div', null, formatCoachText(text)),
        extra);
      panel.scrollTop = 0;
    }

    function speak(text) {
      if (speakOn) return voice.speak(text, { inline: true });
      return Promise.resolve();
    }

    function setActions(list) {
      setKids(actions, list.map((a) => a && h('button', { class: `btn btn-${a.kind || 'secondary'} btn-sm`, onclick: a.onClick, disabled: a.disabled }, a.label)));
    }

    function describe(i) {
      if (i === 0) {
        const s = game.review?.summary || summarize(rv, game, oppName);
        return { head: 'Game summary', text: s };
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
      if (m.color !== me) text = who + text.replace(/\byour\b/g, 'their').replace(/\bYou\b/g, 'They').replace(/\byou\b/g, 'them');
      return { head, text, kind: m.kind, score: m.evalAfter };
    }

    function render() {
      currentPly = cur;
      const m = cur ? moves[cur - 1] : null;
      bar.set(m ? m.evalAfter : moves[0]?.evalBefore);
      mini.setCursor(cur);
      renderMoveList(moveList, moves, { startFen, current: cur, onSelect: (i) => { stopNarration(); go(i); } });
      btnPrev.disabled = cur <= 0;
      btnNext.disabled = cur >= n;
      board.clearAnnotations();
      if (m) {
        board.setBadge(m.to || m.uci.slice(2, 4), m.kind);
        if (m.best?.uci && m.best.uci !== m.uci && !['best', 'book', 'brilliant', 'great'].includes(m.kind)) {
          board.setArrows([{ ...splitUci(m.best.uci), color: 'g' }]);
        }
      }
      const d = describe(cur);
      const bestLine = m && m.best?.san && m.best.uci !== m.uci && !GOOD_ENOUGH.has(m.kind)
        ? h('div', { class: 'rv-best-line', style: { marginTop: '6px' } }, 'Best was ', h('b', m.best.san), m.best.pv?.length > 1 ? ` (${pvSan(m.fenBefore, m.best.pv.slice(0, 5)).join(' ')})` : '')
        : null;
      setText(d.head, d.text, { kind: d.kind, score: d.score, extra: bestLine });
      const canRetry = m && m.color === me && RETRYABLE.has(m.kind);
      const canShowBest = !!(m && m.best?.pv?.length);
      const canShowWhy = !!(m && BAD.has(m.kind) && m.replyPv?.length);
      setActions([
        canShowBest ? { label: 'Watch best', onClick: () => playBest() } : null,
        canShowWhy ? { label: 'Watch why', onClick: () => playRefutation() } : null,
        canRetry ? { label: 'Retry', kind: 'primary', onClick: () => startRetry() } : null,
        retryMode && retryList.length ? { label: 'Next mistake', onClick: () => nextMistake() } : null,
      ].filter(Boolean));
    }

    function go(i, { animate = true } = {}) {
      if (i < 0 || i > n) return;
      stepToken++;
      mode = 'browse';
      board.setInteractive('none');
      const prev = cur;
      cur = i;
      if (i === prev + 1 && moves[i - 1]) {
        board.setPosition(moves[i - 1].fenBefore, { animate: false, lastMove: i > 1 ? [moves[i - 2].uci.slice(0, 2), moves[i - 2].uci.slice(2, 4)] : null });
        const mv = board.playMove(splitUci(moves[i - 1].uci), { animate });
        if (mv) sound.play(soundForMove(mv, board.game.inCheck()));
      } else {
        const m = moves[i - 1];
        board.setPosition(m ? m.fenAfter : startFen, { animate, lastMove: m ? [m.uci.slice(0, 2), m.uci.slice(2, 4)] : null });
      }
      render();
      if (speakOn && !narrating) speak(`${describe(cur).head}. ${describe(cur).text}`);
    }

    function nextKey() {
      const keys = rv.keyMoments || [];
      if (!keys.length) { toast('No key moments in this game'); return; }
      const nx = keys.find((k) => k > cur) ?? keys[0];
      go(nx);
    }

    function nextMistake() {
      const nx = retryList.find((p) => p > cur) ?? retryList[0];
      if (nx == null) return;
      go(nx, { animate: false });
      startRetry();
    }

    async function animateLine({ fen, pv, head, kind = 'best', score = null, lastMove = null, tone = 'good', maxPlies = 6, onReplay = null, autoBack = false } = {}) {
      if (!fen || !pv?.length) return;
      const token = ++stepToken;
      mode = 'best';
      board.clearAnnotations();
      board.setPosition(fen, { animate: true, lastMove });
      const sans = pvSan(fen, pv.slice(0, maxPlies));
      if (!sans.length) return;
      const chipEls = sans.map((s) => h('span', { class: 'rv-pv-chip' }, s));
      const chipsWrap = h('div', { class: 'rv-pv-chips' }, chipEls);
      if (!autoBack) {
        setText(head, '', { kind, score, extra: chipsWrap });
        setActions([
          onReplay ? { label: 'Replay', onClick: () => onReplay() } : null,
          { label: 'Back to game', kind: 'primary', onClick: () => go(cur, { animate: true }) },
        ].filter(Boolean));
      }
      await sleep(460);
      for (let idx = 0; idx < sans.length; idx++) {
        if (destroyed || token !== stepToken) return;
        const uci = pv[idx];
        const mObj = splitUci(uci);
        chipEls.forEach((el, k) => {
          el.classList.toggle('active', k === idx);
          el.classList.toggle('done', k < idx);
        });
        board.setArrows([{ from: mObj.from, to: mObj.to, color: tone === 'bad' ? 'r' : (idx === 0 ? 'g' : 'b') }]);
        board.pulse(mObj.from);
        await sleep(380);
        if (destroyed || token !== stepToken) return;
        board.setArrows([]);
        const mv = board.playMove(mObj, { animate: true });
        if (!mv) break;
        sound.play(soundForMove(mv, board.game.inCheck()));
        await sleep(idx === sans.length - 1 ? 900 : 680);
      }
      if (autoBack && !destroyed && token === stepToken) {
        const m = moves[cur - 1];
        if (m) {
          board.setPosition(m.fenAfter, { animate: true, lastMove: [m.uci.slice(0, 2), m.uci.slice(2, 4)] });
          board.setBadge(m.to || m.uci.slice(2, 4), m.kind);
          if (m.best?.uci && m.best.uci !== m.uci) board.setArrows([{ ...splitUci(m.best.uci), color: 'g' }]);
        }
        mode = 'browse';
      }
    }

    async function playBest() {
      const m = moves[cur - 1];
      if (!m?.best?.pv?.length) return;
      stopNarration();
      await animateLine({
        fen: m.fenBefore, pv: m.best.pv, head: 'Best line', kind: 'best', score: m.evalBefore,
        lastMove: cur > 1 ? [moves[cur - 2].uci.slice(0, 2), moves[cur - 2].uci.slice(2, 4)] : null,
        tone: 'good', maxPlies: 6, onReplay: () => playBest(),
      });
    }

    async function playRefutation() {
      const m = moves[cur - 1];
      if (!m?.replyPv?.length) return;
      stopNarration();
      await animateLine({
        fen: m.fenAfter, pv: m.replyPv, head: `Why ${m.san} slips`, kind: m.kind, score: m.evalAfter,
        lastMove: [m.uci.slice(0, 2), m.uci.slice(2, 4)],
        tone: 'bad', maxPlies: 4, onReplay: () => playRefutation(),
      });
    }

    function startRetry() {
      const m = moves[cur - 1];
      if (!m) return;
      stopNarration();
      stepToken++;
      mode = 'retry';
      board.clearAnnotations();
      board.setPosition(m.fenBefore, { animate: true, lastMove: cur > 1 ? [moves[cur - 2].uci.slice(0, 2), moves[cur - 2].uci.slice(2, 4)] : null });
      board.setInteractive(m.color === 'w' ? 'white' : 'black');
      setText('Find a better move', `You played ${m.san} here. Can you find something stronger for ${m.color === 'w' ? 'White' : 'Black'}?`, { kind: m.kind });
      speak(`You played ${m.san} here. Can you find something stronger?`);
      setActions([
        { label: 'Show best', onClick: () => { mode = 'browse'; playBest(); } },
        { label: 'Cancel', onClick: () => go(cur, { animate: true }) },
      ]);
    }

    async function onRetryMove({ from, to, promotion }) {
      if (mode !== 'retry') return false;
      const m = moves[cur - 1];
      const c = new Chess(m.fenBefore);
      let mv;
      try { mv = c.move({ from, to, promotion }); } catch { return false; }
      const uci = mv.from + mv.to + (mv.promotion || '');
      board.setInteractive('none');
      const token = stepToken;
      let kind = null;
      let ev = null;
      if (uci === m.best?.uci) kind = 'best';
      else if (uci === m.uci) kind = m.kind;
      else {
        setText('Checking…', `Let me look at ${mv.san}.`, {});
        try {
          ev = await q.run(() => evaluateWith(q, m.fenBefore, uci, { ...budget('move'), ply: m.ply }));
          kind = ev.kind;
        } catch {
          return false;
        }
      }
      if (destroyed || token !== stepToken) return false;
      // board will animate the attempted move after we return true; badge after that
      setTimeout(() => {
        if (destroyed || token !== stepToken) return;
        board.setBadge(to, kind);
        if (GOOD_ENOUGH.has(kind)) {
          sound.play('correct');
          const k = CLASSIFICATIONS[kind];
          const t = `Yes! ${mv.san} is ${kind === 'best' ? 'the best move' : `${['a', 'e', 'i', 'o', 'u'].includes(k.label[0].toLowerCase()) ? 'an' : 'a'} ${k.label.toLowerCase()} move`}.${kind !== 'best' && m.best?.san ? ` The engine's top choice was ${m.best.san}.` : ''}`;
          setText('Well found', t, { kind });
          speak(t);
          setActions([
            retryMode && retryList.some((p) => p !== cur) ? { label: 'Next mistake', kind: 'primary', onClick: () => nextMistake() } : null,
            { label: 'Continue review', kind: retryMode ? 'secondary' : 'primary', onClick: () => go(cur, { animate: true }) },
          ].filter(Boolean));
          mode = 'browse';
        } else {
          sound.play('wrong');
          const t = uci === m.uci ? `That's the move from the game — ${m.san} was ${CLASSIFICATIONS[m.kind].label.toLowerCase()}. Try another.` : `${mv.san} isn't better${ev?.explanation?.text ? ` — ${ev.explanation.text.replace(/^[A-Z][a-z]+ — /, '')}` : '.'} Try again.`;
          setText('Not quite', t, { kind });
          speak(t);
          setActions([
            { label: 'Try again', kind: 'primary', onClick: () => startRetry() },
            { label: 'Show best', onClick: () => playBest() },
          ]);
        }
      }, 220);
      return true;
    }

    // ---- narration
    function stopNarration() {
      if (!narrating) return;
      narrating = false;
      narrateToken++;
      voice.stop();
      btnPlay.replaceChildren(icon('play'), h('span', 'Narrate'));
    }
    function toggleNarration() {
      if (narrating) { stopNarration(); return; }
      narrating = true;
      speakOn = true;
      btnSpeak.replaceChildren(icon('volume'), h('span', 'Voice'));
      btnSpeak.classList.add('on');
      btnPlay.replaceChildren(icon('pause'), h('span', 'Pause'));
      runNarration(cur >= n ? 0 : cur);
    }
    async function say(text) {
      return voice.readPause(text, { inline: true });
    }
    async function runNarration(from) {
      const token = ++narrateToken;
      const alive = () => !destroyed && narrating && token === narrateToken;
      if (from === 0) {
        go(0, { animate: false });
        await say(describe(0).text);
        if (!alive()) return;
      }
      const keySet = new Set(rv.keyMoments || []);
      const notablePlies = [];
      for (let i = Math.max(1, from + (from === 0 ? 0 : 1)); i <= n; i++) {
        const m = moves[i - 1];
        if (keySet.has(i) || (m.color === me && (BAD.has(m.kind) || m.kind === 'brilliant' || m.kind === 'great'))) notablePlies.push(i);
      }
      if (notablePlies[0]) voice.prefetch(describe(notablePlies[0]).text);
      for (let i = Math.max(1, from + (from === 0 ? 0 : 1)); i <= n; i++) {
        if (!alive()) return;
        go(i);
        const m = moves[i - 1];
        const notable = keySet.has(i) || (m.color === me && (BAD.has(m.kind) || m.kind === 'brilliant' || m.kind === 'great'));
        if (notable) {
          const nextNotable = notablePlies.find((p) => p > i);
          if (nextNotable) voice.prefetch(describe(nextNotable).text);
          const d = describe(i);
          await sleep(450);
          if (!alive()) return;
          const speechPromise = say(`${d.head}. ${d.text}`);
          // Visually animate the better move right on the board while Elias explains a mistake/miss.
          if (BAD.has(m.kind) && m.best?.pv?.length && m.best.uci !== m.uci) {
            await animateLine({
              fen: m.fenBefore, pv: m.best.pv, head: 'Best line', kind: 'best',
              lastMove: i > 1 ? [moves[i - 2].uci.slice(0, 2), moves[i - 2].uci.slice(2, 4)] : null,
              tone: 'good', maxPlies: 3, autoBack: true,
            });
          }
          await speechPromise;
          if (!alive()) return;
          await sleep(450);
        } else {
          await sleep(m.kind === 'book' ? 550 : 900);
        }
      }
      if (!alive()) return;
      const end = `That's the game. ${retryList.length ? `You had ${retryList.length} moment${retryList.length > 1 ? 's' : ''} worth retrying — tap Retry on them to practise.` : 'Nicely done — no serious mistakes to retry.'}`;
      setText('End of review', end);
      await say(end);
      stopNarration();
    }

    go(cur, { animate: false });
    if (retryMode && retryList.length) {
      cur = retryList[0];
      go(cur, { animate: false });
      startRetry();
    } else if (narrateMode) {
      runNarration(0);
    }
    view = () => {
      stepPill.destroy();
      unsubStep();
      narrateToken++;
      stepToken++;
      narrating = false;
      voice.stop();
      q.cancel();
      board.destroy();
    };
  }

  function pvSan(fen, pv) {
    const c = new Chess(fen);
    const out = [];
    for (const uci of pv) {
      let mv = null;
      try { mv = c.move(splitUci(uci)); } catch { mv = null; }
      if (!mv) break;
      out.push(mv.san);
    }
    return out;
  }

  // ---------------------------------------------------------------- boot
  if (rv && narrate) showStep({ ply: 0, narrateMode: true });
  else showSummary();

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
